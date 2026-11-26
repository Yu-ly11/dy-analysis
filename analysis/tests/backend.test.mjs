import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { openDatabase } from '../server/db.ts';
import { getPairingToken, saveModelConfig, getModelConfig, publicModelConfig } from '../server/settings.ts';
import { createWorkbenchServer } from '../server/index.ts';
import { projectRoot } from '../server/media.ts';

const sample = (id, time, likes = 1) => ({ aweme_id: id, desc: `素材-${id}`, _updatedAt: time, _collectedAt: time, _batchId: 'collection-1', author: { sec_uid: 'author-1', nickname: '测试作者' }, statistics: { digg_count: likes } });
const result = { model: 'test-model', promptVersion: 'contract-only', report: { headline: '仅供存储契约测试' }, artifacts: {} };
async function fixture(t) {
  const parent = path.join(projectRoot, 'test-output'); await mkdir(parent, { recursive: true });
  const directory = await mkdtemp(path.join(parent, 'backend-'));
  const store = openDatabase(directory);
  t.after(async () => { store.close(); if (directory.startsWith(parent + path.sep)) await rm(directory, { recursive: true, force: true }); });
  return store;
}

test('SQLite同步修订幂等、跨来源旧记录保护、缺失字段保留、批次关联与分页', async t => {
  const store = await fixture(t);
  const at = Date.now();
  const change = { kind: 'video', id: 'v1', revision: 1, data: sample('v1', at, 10) };
  assert.equal(store.sync('source-A', [change]).updated, 1);
  assert.equal(store.sync('source-A', [change]).ignored, 1);
  store.sync('source-A', [{ ...change, revision: 3, data: sample('v1', at + 100, 87) }]);
  store.sync('source-A', [{ ...change, revision: 2, data: sample('v1', at + 50, 22) }]);
  assert.equal(store.getVideo('v1').likes, 87);
  store.sync('source-B', [{ ...change, revision: 99, data: sample('v1', at - 100, 2) }]);
  assert.equal(store.getVideo('v1').likes, 87);
  store.sync('source-A', [{ ...change, revision: 4, data: { aweme_id: 'v1', _updatedAt: at + 200, statistics: { digg_count: null }, localMediaPath: '../../secret' } }]);
  assert.equal(store.getVideo('v1').likes, 87);
  assert.equal(store.getVideo('v1').localMediaPath, null);
  store.sync('source-A', [{ kind: 'batch', id: 'collection-1', revision: 5, data: { id: 'collection-1', label: '采集批次', videoIds: ['v1'] } }, { kind: 'video', id: 'v2', revision: 6, data: sample('v2', at + 300, 100) }]);
  assert.equal(store.listVideos({ batchId: 'collection-1' }).total, 2);
  assert.equal(store.listVideos({ sort: 'oldest' }).items[0].id, 'v1');
  assert.equal(store.listVideos({ sort: 'likes', limit: 1 }).items[0].id, 'v2');
  assert.equal(store.listVideos({ search: '素材-%' }).total, 0, '搜索通配符应按原文处理');
  const reopened = openDatabase(store.dataDir);
  assert.equal(reopened.listVideos().total, 2); reopened.close();
});

test('租约恢复隔离旧执行代次，任务完成幂等且每次重新分析生成新版本', async t => {
  const store = await fixture(t); store.upsertEntity('video', 'v', sample('v', Date.now()));
  const batch = store.createAnalysis(['v']);
  assert.throws(() => store.createAnalysis(['v']), /执行|处理|任务/);
  const old = store.claimNextJob();
  store.db.prepare('UPDATE jobs SET lease_until=? WHERE id=?').run(Date.now() - 1, old.id);
  const active = store.claimNextJob();
  assert.equal(active.id, old.id); assert.equal(active.attempt, old.attempt + 1);
  assert.equal(store.updateJob(old.id, { stage: 'old' }, old.attempt), false);
  assert.equal(store.failJob(old.id, '旧执行错误', old.attempt), false);
  assert.throws(() => store.completeJob(old.id, result, old.attempt), /租约/);
  const first = store.completeJob(active.id, result, active.attempt);
  assert.equal(store.completeJob(active.id, result, active.attempt).id, first.id);
  store.createAnalysis(['v']); const next = store.claimNextJob(); store.completeJob(next.id, result, next.attempt);
  assert.deepEqual(store.analysesForVideo('v').map(a => a.version), [2, 1]);
  assert.ok(store.eventsSince(0).length >= 5);
});

test('模型Key加密落盘、不回填和空值保留，显式清除后移除', async t => {
  const store = await fixture(t);
  const secret = 'only-in-test-secret-123';
  saveModelConfig(store, { baseUrl: 'https://example.com/v1', model: 'vision-test', apiKey: secret });
  assert.equal(getModelConfig(store).apiKey, secret);
  assert.equal(publicModelConfig(store).hasKey, true);
  assert.ok(!JSON.stringify(publicModelConfig(store)).includes(secret));
  assert.ok(!JSON.stringify(store.getSetting('model')).includes(secret));
  saveModelConfig(store, { apiKey: '' }); assert.equal(getModelConfig(store).apiKey, secret);
  saveModelConfig(store, { clearKey: true }); assert.equal(publicModelConfig(store).hasKey, false);
});
test('工作台移除可恢复且后续同步不会把已移除视频重新推回，分析历史保留', async t => {
  const store = await fixture(t); const at = Date.now(); store.upsertEntity('video', 'v', sample('v', at));
  store.createAnalysis(['v']); const job = store.claimNextJob(); store.completeJob(job.id, result, job.attempt);
  store.hideVideos(['v']);
  assert.equal(store.listVideos().total, 0); assert.equal(store.listVideos({ status: 'hidden' }).total, 1);
  assert.throws(() => store.createAnalysis(['v']), /恢复/);
  store.sync('source-A', [{ kind: 'video', id: 'v', revision: 1, data: sample('v', at + 100, 55) }]);
  assert.equal(store.listVideos().total, 0);
  store.hideVideos(['v'], true);
  assert.equal(store.listVideos().total, 1); assert.equal(store.getVideo('v').likes, 55);
  assert.equal(store.analysesForVideo('v').length, 1);
});

test('彻底删除视频级联清理分析产物并物理清理磁盘媒体文件夹', async t => {
  const store = await fixture(t);
  const at = Date.now();
  store.upsertEntity('video', 'v-del', sample('v-del', at));
  store.createAnalysis(['v-del']);
  const job = store.claimNextJob();
  store.completeJob(job.id, result, job.attempt);

  const { mkdirSync, writeFileSync, existsSync } = await import('node:fs');
  const mediaDir = path.join(store.dataDir, 'media', 'v-del');
  mkdirSync(mediaDir, { recursive: true });
  writeFileSync(path.join(mediaDir, 'source.mp4'), 'fake-video');
  assert.equal(existsSync(mediaDir), true);

  const res = store.deleteVideos(['v-del']);
  assert.equal(res.ok, true);
  assert.equal(res.count, 1);
  assert.equal(store.getVideo('v-del'), null);
  assert.equal(store.analysesForVideo('v-del').length, 0);
  assert.equal(existsSync(mediaDir), false, '媒体目录应被物理删除释放磁盘空间');
});

test('HTTP同步配对、来源限制、真实上传校验、媒体Range和持久事件重放', { timeout: 45000 }, async t => {
  const store = await fixture(t);
  const app = createWorkbenchServer({ store, port: 4192, startWorker: false });
  app.server.listen(4192, '127.0.0.1'); await once(app.server, 'listening');
  t.after(() => app.close());
  const url = 'http://127.0.0.1:4192';
  const post = (route, body, headers = {}) => fetch(url + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const token = getPairingToken(store);
  const record = { sourceId: 'http-source', changes: [{ kind: 'video', id: 'v-http', revision: 1, data: sample('v-http', Date.now()) }] };
  assert.equal((await post('/api/sync', record)).status, 401);
  assert.equal((await post('/api/sync', record, { Authorization: `Bearer ${token}` })).status, 200);
  assert.equal((await post('/api/sync', record, { Authorization: `Bearer ${token}`, Origin: 'https://evil.example' })).status, 403);
  assert.equal((await fetch(url + '/api/settings/connection', { headers: { Origin: 'https://evil.example' } })).status, 403);
  const invalid = await fetch(url + '/api/videos/upload', { method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-File-Name': 'broken.mp4' }, body: 'this is not a video' });
  assert.equal(invalid.status, 400);
  const uploaded = await fetch(url + '/api/videos/upload', { method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-File-Name': 'real.mp4' }, body: await readFile(path.join(projectRoot, 'tests/fixtures/media/sample.mp4')) });
  assert.equal(uploaded.status, 201); const video = (await uploaded.json()).video;
  assert.ok(video.durationMs > 2900 && video.coverUrl.startsWith('/media/'));
  const range = await fetch(url + '/media/' + video.localMediaPath, { headers: { Range: 'bytes=0-63' } });
  assert.equal(range.status, 206); assert.equal((await range.arrayBuffer()).byteLength, 64);
  const before = store.latestEventId(); store.addEvent('verification.marker', { value: 1 });
  const abort = new AbortController();
  const events = await fetch(url + '/api/events', { headers: { 'Last-Event-ID': String(before) }, signal: abort.signal });
  const reader = events.body.getReader(); let content = ''; const start = Date.now();
  while (!content.includes('verification.marker') && Date.now() - start < 4000) { const data = await reader.read(); if (data.done) break; content += new TextDecoder().decode(data.value); }
  abort.abort(); assert.match(content, /verification.marker/);
  assert.ok(!JSON.stringify(store.dashboard()).includes(token));
});

test('单视频仿写分镜入库、回溯、删除及分析任务批次清理', async t => {
  const store = await fixture(t);
  store.upsertEntity('video', 'v-script-test', sample('v-script-test', Date.now()));

  // 1. 保存仿写脚本
  const saved1 = store.saveVideoScript({
    videoId: 'v-script-test',
    title: '降噪耳机脚本v1',
    topic: '降噪耳机',
    sellingPoints: '40dB降噪',
    tone: '口播',
    targetAudience: '打工人',
    hookTechnique: '痛点提问',
    coreAngle: '办公室噪音',
    estimatedDurationSec: 40,
    scenes: [{ id: 's1', 画面: '工位', 台词: '好吵', durationSec: 3 }],
  });
  assert.ok(saved1.id);
  assert.equal(saved1.title, '降噪耳机脚本v1');

  // 2. 保存第二个版本
  const saved2 = store.saveVideoScript({
    videoId: 'v-script-test',
    title: '降噪耳机脚本v2',
    topic: '降噪耳机2',
    sellingPoints: '长续航',
    tone: '搞笑',
    targetAudience: '学生',
    hookTechnique: '反转',
    coreAngle: '室友打呼',
    estimatedDurationSec: 35,
    scenes: [{ id: 's1', 画面: '宿舍', 台词: '呼噜声震天', durationSec: 4 }],
  });

  // 3. 历史版本列表倒序
  const scripts = store.scriptsForVideo('v-script-test');
  assert.equal(scripts.length, 2);
  assert.equal(scripts[0].id, saved2.id);
  assert.equal(scripts[1].id, saved1.id);

  // 4. 删除版本
  store.deleteVideoScript(saved1.id);
  assert.equal(store.scriptsForVideo('v-script-test').length, 1);
  assert.equal(store.getVideoScript(saved1.id), null);

  // 5. 批次与任务清理（含已完成并产出分析报告的任务：删批次后报告应保留）
  const batch = store.createAnalysis(['v-script-test']);
  assert.throws(() => store.deleteBatch(batch.batchId), /正在处理|排队/);
  const job = store.claimNextJob();
  store.completeJob(job.id, {
    attempt: job.attempt,
    model: 'fixture',
    promptVersion: 'v1',
    report: { headline: '测试钩子', evidence: [] },
    artifacts: { windowSeconds: 5 },
    usage: {},
    durationMs: 100,
  });
  store.deleteBatch(batch.batchId);
  assert.equal(store.getBatch(batch.batchId), null);
  assert.equal(store.getJob(job.id), null);
  assert.equal(store.analysesForVideo('v-script-test').length, 1, '清理任务批次不应删除已生成的分析报告');
});

test('服务连接更新保留密钥、模型探测与用途绑定防呆', { timeout: 30000 }, async t => {
  const { createServer } = await import('node:http');
  const { connectionApiKey, upsertServiceConnection, upsertModelProfile, upsertRoleBinding } = await import('../server/modules/settings/service.ts');
  const store = await fixture(t);

  const mockProvider = createServer((req, res) => {
    if (req.url === '/v1/models') {
      assert.equal(req.headers.authorization, 'Bearer secret-token-123');
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ data: [{ id: 'Qwen/Qwen3.5-9B' }, { id: 'deepseek-ai/DeepSeek-V3' }] }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  mockProvider.listen(0, '127.0.0.1');
  await once(mockProvider, 'listening');
  t.after(() => new Promise(resolve => { mockProvider.closeAllConnections(); mockProvider.close(resolve); }));
  const baseUrl = `http://127.0.0.1:${mockProvider.address().port}/v1`;

  // 1. 新建连接并保存密钥；随后仅修改名称和超时，留空 apiKey 应保留原密钥
  const created = upsertServiceConnection(store, {
    name: '测试服务',
    baseUrl,
    apiKey: 'secret-token-123',
    timeoutMs: 60000,
  });
  assert.equal(created.hasKey, true);
  assert.equal(connectionApiKey(store, created.id), 'secret-token-123');

  const updatedKeepKey = upsertServiceConnection(store, {
    id: created.id,
    name: '测试服务-改名',
    baseUrl,
    apiKey: '',
    timeoutMs: 120000,
  });
  assert.equal(updatedKeepKey.name, '测试服务-改名');
  assert.equal(updatedKeepKey.timeoutMs, 120000);
  assert.equal(updatedKeepKey.hasKey, true, '留空 apiKey 更新不应清除原密钥');
  assert.equal(connectionApiKey(store, created.id), 'secret-token-123');

  // 2. 更新模型配置时修改模型名会重置已测状态，仅改别名不重置
  const profile = upsertModelProfile(store, {
    connectionId: created.id,
    name: '视觉模型',
    model: 'Qwen/Qwen3.5-9B',
    capabilities: ['vision', 'text'],
  });
  store.markProfileTested(profile.id, 'vision');
  assert.deepEqual(store.getModelProfile(profile.id)?.tested, ['vision']);

  const renamed = upsertModelProfile(store, {
    id: profile.id,
    connectionId: created.id,
    name: '新别名',
    model: 'Qwen/Qwen3.5-9B',
    capabilities: ['vision', 'text'],
  });
  assert.deepEqual(renamed.tested, ['vision'], '仅改别名应保留已测状态');

  const changedModel = upsertModelProfile(store, {
    id: profile.id,
    connectionId: created.id,
    name: '新别名',
    model: 'deepseek-ai/DeepSeek-V3',
    capabilities: ['text'],
  });
  assert.deepEqual(changedModel.tested, [], '更换模型名应重置已测状态');

  // 3. 非语音用途不允许绑定 local 本机引擎
  assert.throws(() => upsertRoleBinding(store, 'vision', { kind: 'local' }), /只有语音识别/);
  assert.throws(() => upsertRoleBinding(store, 'agent', { kind: 'local' }), /只有语音识别/);
  assert.throws(() => upsertRoleBinding(store, 'text', { kind: 'local' }), /只有语音识别/);
  assert.equal(upsertRoleBinding(store, 'asr', { kind: 'local' }).kind, 'local');

  // 4. HTTP 探测连接模型列表接口（使用已保存加密密钥）
  const app = createWorkbenchServer({ store, port: 4198, startWorker: false });
  app.server.listen(4198, '127.0.0.1');
  await once(app.server, 'listening');
  t.after(() => app.close());

  const probeRes = await fetch('http://127.0.0.1:4198/api/settings/connections/models', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ connectionId: created.id }),
  });
  assert.equal(probeRes.status, 200);
  const probeBody = await probeRes.json();
  assert.equal(probeBody.ok, true);
  assert.deepEqual(probeBody.models, ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen3.5-9B'].sort((a, b) => a.localeCompare(b)));

  // 5. clearKey: true 时才明确清除密钥
  const cleared = upsertServiceConnection(store, {
    id: created.id,
    name: '测试服务-清密钥',
    baseUrl,
    clearKey: true,
  });
  assert.equal(cleared.hasKey, false);
  assert.equal(connectionApiKey(store, created.id), '');
});
