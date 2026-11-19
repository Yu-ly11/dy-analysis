import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { once } from 'node:events';
import { openDatabase } from '../server/db.ts';
import { saveModelConfig } from '../server/settings.ts';
import { createWorkbenchServer } from '../server/index.ts';
import { projectRoot } from '../server/media.ts';

const PORT = 4193;

// 下一版验收：三层配置迁移、全文转写与校正版、全片结构分析、模式隔离、
// 研究项目+Agent（工具调用/提案确认/脚本）、脚本patch冲突、评测。
// 模型部分是协议夹具；FFmpeg/Whisper/ASR/HTTP/SQLite/worker/agent-worker 全部真实。
test('下一版：三层配置、全文转写、全片分析、项目Agent与脚本、评测', { timeout: 300000 }, async t => {
  const baseDirectory = path.join(projectRoot, 'test-output'); await mkdir(baseDirectory, { recursive: true });
  const dataDir = await mkdtemp(path.join(baseDirectory, 'next-'));
  let visionCalls = 0, agentCalls = 0;
  const provider = createServer(async (req, res) => {
    if (req.url?.endsWith('/audio/transcriptions')) { res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'fixture: api asr not used' } })); return; }
    const chunks = []; for await (const bytes of req) chunks.push(bytes);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const system = String(body.messages?.[0]?.content || '');
    const user = body.messages?.[1];
    const reply = (value) => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ model: 'local-protocol-fixture', choices: [{ finish_reason: 'stop', message: { content: typeof value === 'string' ? value : JSON.stringify(value) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } })); };
    const hasImage = Array.isArray(user?.content) && user.content.some(c => c.type === 'image_url');
    if (body.messages.slice(1).some(message => message.role === 'system')) { res.writeHead(400); res.end(JSON.stringify({error:{message:'System message must be at the beginning'}})); return; }
    if (system.includes('脚本局部编辑器')) {
      const input = JSON.parse(body.messages[1].content);
      return reply({scenes: input.selected.map(scene => ({...scene,台词:'已按要求改写的开头'}))});
    }
    if (system.includes('短视频研究与创作助手')) {
      assert.ok(body.messages.some(message => String(message.content).includes('模板验收关注点')));
      agentCalls++;
      if (agentCalls === 1) return reply({ plan: ['检查项目素材与已有资料'], message: '先查看项目里已有素材。', tool: { name: 'listProjectMaterials', args: {} } });
      if (agentCalls === 2) return reply({ plan: null, message: '根据素材，我整理一份创作要求。', tool: { name: 'proposeCreativeBrief', args: { content: { 主题: '美妆工具', 产品: '化妆刷', 受众: '新手', 目标: '口播涨粉', 时长: '60秒', 拍摄条件: '手机', 已确认事实: [], 风格: '直接', 待补充项: ['价格'] } } } });
      if (agentCalls === 3) return reply({ plan: null, message: '结构建议如下。', tool: { name: 'proposeOutline', args: { content: { 标题: '新手化妆刷口播', 结构: [{ 部分: '开场', 要点: '直接说结论', 时长估计: 5 }, { 部分: '演示', 要点: '展示刷毛', 时长估计: 20 }] } } } });
      if (agentCalls === 4) return reply({ plan: null, message: '生成分镜草稿。', tool: { name: 'generateScriptDraft', args: { content: { scenes: [{ id: 's1', 画面: '手持化妆刷', 台词: '新手一支刷子就够', 字幕: '新手一支就够', 素材需求: '产品实拍' }, { id: 's2', 画面: '刷毛特写', 台词: '刷毛软硬看这里', 字幕: '刷毛特写', 素材需求: '特写镜头' }], 总时长估计: '60秒', 待补充事实: [] } } } });
      return reply({ plan: null, message: '已完成本轮任务。', tool: null, waitingFor: null });
    }
    if (system.includes('对标视频研究员')) {
      visionCalls++;
      const payload = JSON.parse(String(user?.content?.[0]?.text || '{}'));
      return reply({ hookTypes: ['实物展示'], headline: '真实素材协议测试', summary: '以实际关键帧为依据验证工作流。', evidence: [{ id: 'e0', kind: 'visual', time: 0, title: '画面展示', description: '用帧引用验证真实媒体处理产物。', observation: '展示实物', mechanism: '以具体对象建立内容预期', frameIds: [payload.frames?.[0]?.id], transcriptIds: [] }], coordination: '结合可用口播语义。', transferablePatterns: [{ text: '先展示具体实物。', evidenceIds: ['e0'] }], takeaways: ['先展示具体实物。'], limitations: ['协议夹具，不用于评估模型质量。'] });
    }
    if (system.includes('内容结构分析员') && hasImage) {
      const payload = JSON.parse(String(user.content?.[0]?.text || '{}'));
      const range = payload.range || [0, 1];
      const frameId = payload.frames?.[0]?.id;
      const transcriptId = payload.segments?.[0]?.id;
      const start = range[0] ?? 0, end = Math.min(range[1] ?? start + 1, start + 1);
      const base = { frameIds: frameId ? [frameId] : [], transcriptIds: transcriptId ? [transcriptId] : [], start, end };
      return reply({ segments: [{ id: `w${payload.windowIndex}s0`, role: '开场说明', observation: '转写与画面给出产品信息。', interpretation: '先建立内容预期。', ...base }, { id: `w${payload.windowIndex}s1`, role: '演示', observation: '画面展示产品细节。', interpretation: '用细节支撑结论。', ...base }] });
    }
    if (system.includes('内容结构分析员')) {
      return reply({ overview: { topic: '化妆刷介绍', contentType: '口播演示', organization: '先结论后演示' }, segments: [{ id: 's1', role: '开场说明', observation: '开头给出产品结论。', interpretation: '先建立内容预期。', timingPrecision: 'segment', frameRefs: ['w0s0'], transcriptRefs: [] }, { id: 's2', role: '演示', observation: '展示刷毛细节。', interpretation: '用细节支撑结论。', timingPrecision: 'segment', frameRefs: ['w0s1'], transcriptRefs: [] }], structureSummary: '结论先行，演示支撑。', transitions: ['由结论切换到演示'], ending: '回到产品收尾。', reusablePatterns: [{ text: '先结论后演示', segmentRefs: ['w0s0'] }], uncertainties: [] });
    }
    res.writeHead(500, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'fixture: unknown request' } }));
  });
  provider.listen(0, '127.0.0.1'); await once(provider, 'listening');
  const providerUrl = `http://127.0.0.1:${provider.address().port}/v1`;

  // 1) 旧扁平模型配置迁移：先写 settings.model，重开库后自动生成连接/配置/绑定。
  let store = openDatabase(dataDir);
  saveModelConfig(store, { baseUrl: providerUrl, model: 'local-protocol-fixture', apiKey: '' });
  store.close();
  store = openDatabase(dataDir);
  assert.equal(store.serviceConnections().length, 1, '旧模型配置应迁移为一个服务连接');
  const migratedProfile = store.modelProfiles()[0];
  assert.equal(migratedProfile.model, 'local-protocol-fixture');
  assert.equal(store.getRoleBinding('vision')?.profileId, migratedProfile.id, '图文用途应绑定迁移的模型配置');
  assert.ok(store.db.prepare("SELECT sql FROM sqlite_master WHERE name='jobs_active_scope'").get(), '应按任务类型建立新的活跃任务索引');
  assert.equal(store.db.prepare("SELECT sql FROM sqlite_master WHERE name='jobs_active_video'").get(), undefined, '旧的全视频唯一索引应被移除');
  const jobColumns = store.db.prepare('PRAGMA table_info(jobs)').all().map(c => c.name);
  for (const column of ['mode', 'parent_job_id', 'input_fingerprint']) assert.ok(jobColumns.includes(column), `jobs 表应包含 ${column}`);

  const app = createWorkbenchServer({ store, port: PORT, startWorker: true });
  app.server.listen(PORT, '127.0.0.1'); await once(app.server, 'listening'); app.startWorker(); app.startAgentWorker();
  t.after(async () => { await app.close(); provider.closeAllConnections(); await new Promise(resolve => provider.close(resolve)); store.close(); if (dataDir.startsWith(baseDirectory + path.sep)) await rm(dataDir, { recursive: true, force: true }); });
  const api = async (url, body, method = 'POST') => { const response = await fetch(`http://127.0.0.1:${PORT}` + url, { method, headers: { 'Content-Type': 'application/json', Connection: 'close' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }); const json = await response.json(); return { status: response.status, body: json }; };
  const upload = async (filename, bytes) => { const response = await fetch(`http://127.0.0.1:${PORT}/api/videos/upload`, { method: 'POST', headers: { 'Content-Type': 'video/mp4', 'X-File-Name': filename }, body: bytes }); const value = await response.json(); assert.equal(response.status, 201, JSON.stringify(value)); return value.video; };
  const waitJob = async (id, timeoutMs = 180000) => { const start = Date.now(); while (Date.now() - start < timeoutMs) { const value = await api('/api/jobs/' + id, undefined, 'GET'); if (['completed', 'failed'].includes(value.body.status)) return value.body; await new Promise(resolve => setTimeout(resolve, 200)); } throw new Error('任务未按时结束'); };
  const waitRun = async (id, statuses, timeoutMs = 90000) => { const start = Date.now(); while (Date.now() - start < timeoutMs) { const value = await api('/api/runs/' + id, undefined, 'GET'); if (statuses.includes(value.body.status)) return value.body; await new Promise(resolve => setTimeout(resolve, 200)); } throw new Error('Agent运行未按时结束'); };

  const source = path.join(projectRoot, 'tests/fixtures/media/sample.mp4');
  const first = await upload('speech.mp4', await readFile(source));
  const second = await upload('speech-copy.mp4', await readFile(source));

  // 2) 全文转写（真实本地 ASR）。
  const transcriptBatch = await api('/api/transcriptions', { videoIds: [first.id] });
  assert.equal(transcriptBatch.status, 201, JSON.stringify(transcriptBatch.body));
  const transcriptJob = await waitJob(transcriptBatch.body.jobIds[0]);
  assert.equal(transcriptJob.status, 'completed', transcriptJob.error);
  assert.equal(transcriptJob.mode, 'transcript');
  const transcripts = await api(`/api/videos/${first.id}/transcripts`, undefined, 'GET');
  assert.equal(transcripts.body.items.length, 1, '应保存一个转写版本');
  const versionOne = transcripts.body.items[0];
  assert.equal(versionOne.source, 'local_asr');
  assert.equal(versionOne.timing, 'segment');
  assert.ok(versionOne.segments.length > 0, '真实本地ASR应产出分段');
  assert.ok(versionOne.text.length > 0);

  // 3) 人工校正版：新版本+来源关系，原稿不改写。
  const revision = await api(`/api/transcripts/${versionOne.id}/revisions`, { text: `${versionOne.text}\n（人工补充说明）`, segments: versionOne.segments.map(segment => ({ id: segment.id, start: segment.start, end: segment.end, text: segment.text })) });
  assert.equal(revision.status, 201, JSON.stringify(revision.body));
  assert.equal(revision.body.version, 2);
  assert.equal(revision.body.source, 'human_revision');
  assert.equal(revision.body.parentVersionId, versionOne.id);
  assert.equal(revision.body.segments.map(s => s.text).join('\n'), revision.body.text, '校正文案与用于分析的分段必须一致');
  assert.equal(revision.body.timing, 'none', '新增文本未对齐时不能保留句级时间');
  const original = await api(`/api/transcripts/${versionOne.id}`, undefined, 'GET');
  assert.equal(original.body.text, versionOne.text, '原始转写不应被改写');

  // 4) 全片结构分析（真实媒体+复用最新校正版转写+协议夹具模型）。
  const fullBatch = await api('/api/analysis', { videoIds: [first.id], mode: 'full' });
  assert.equal(fullBatch.status, 201, JSON.stringify(fullBatch.body));
  const fullJob = await waitJob(fullBatch.body.jobIds[0]);
  assert.equal(fullJob.status, 'completed', fullJob.error);
  assert.equal(fullJob.mode, 'full');
  const fullList = await api(`/api/videos/${first.id}/full-analyses`, undefined, 'GET');
  assert.equal(fullList.body.items.length, 1, '应保存一个全片分析版本');
  const fullAnalysis = fullList.body.items[0];
  assert.equal(fullAnalysis.transcriptVersionId, revision.body.id, '全片分析应复用最新校正版转写');
  assert.ok(fullAnalysis.report.segments.length >= 2);
  assert.ok(fullAnalysis.report.segments[0].frameRefs.length > 0, '结构段落应关联真实帧引用');
  assert.ok(fullAnalysis.artifacts.frames.length > 0);

  // 4b) 全片分析自动补齐文案：没有任何既有转写时，full 任务应自行转写并落库为文案版本。
  const third = await upload('speech-full-only.mp4', await readFile(source));
  const fullOnly = await api('/api/analysis', { videoIds: [third.id], mode: 'full' });
  assert.equal(fullOnly.status, 201, JSON.stringify(fullOnly.body));
  const fullOnlyJob = await waitJob(fullOnly.body.jobIds[0]);
  assert.equal(fullOnlyJob.status, 'completed', fullOnlyJob.error);
  const thirdTranscripts = await api(`/api/videos/${third.id}/transcripts`, undefined, 'GET');
  assert.equal(thirdTranscripts.body.items.length, 1, '全片分析应自动保存一条文案版本');
  const autoTranscript = thirdTranscripts.body.items[0];
  assert.equal(autoTranscript.source, 'local_asr');
  assert.equal(autoTranscript.timing, 'segment');
  assert.ok(autoTranscript.segments.length > 0, '自动补齐的文案应包含真实分段');
  assert.ok(autoTranscript.text.length > 0);
  assert.equal(autoTranscript.timingSource?.includes('faster-whisper'), true, '应声明时间来源');
  const thirdFull = await api(`/api/videos/${third.id}/full-analyses`, undefined, 'GET');
  assert.equal(thirdFull.body.items[0].transcriptVersionId, autoTranscript.id, '全片分析应引用自动补齐的文案版本');
  assert.equal(fullOnlyJob.artifacts.transcriptVersionId, autoTranscript.id);
  assert.equal(fullOnlyJob.artifacts.transcriptReused, undefined, '本次为自动补齐而非复用');
  assert.equal(thirdTranscripts.body.latestVersion, 1);

  // 5) 模式隔离：同视频可并行 hook/transcript/full，同模式重复被拒。
  const hookBatch = await api('/api/analysis', { videoIds: [second.id], windowSeconds: 5 });
  const transcriptAgain = await api('/api/transcriptions', { videoIds: [second.id] });
  const fullAgain = await api('/api/analysis', { videoIds: [second.id], mode: 'full' });
  assert.equal(hookBatch.status, 201);
  assert.equal(transcriptAgain.status, 201);
  assert.equal(fullAgain.status, 201);
  const duplicate = await api('/api/analysis', { videoIds: [second.id], windowSeconds: 5 });
  assert.equal(duplicate.status, 409, '同一视频同类型任务应被拒绝');
  let hookAnalysisId = null;
  for (const jobId of [...hookBatch.body.jobIds, ...transcriptAgain.body.jobIds, ...fullAgain.body.jobIds]) {
    const job = await waitJob(jobId);
    assert.equal(job.status, 'completed', `${job.mode}: ${job.error}`);
    if (job.mode === 'hook') hookAnalysisId = job.analysisId;
  }
  assert.ok(hookAnalysisId);
  assert.equal((await api(`/api/analyses/${hookAnalysisId}`, undefined, 'GET')).status, 200);

  // 6) 研究项目 + Agent 工具链（协议夹具，真实 run 状态机与产物）。
  const project = await api('/api/projects', { title: '美妆工具口播研究', goal: '比较这些视频如何介绍美妆工具，并帮我做一条面向新手的口播脚本。' });
  assert.equal(project.status, 201);
  assert.equal((await api(`/api/projects/${project.body.id}/materials`, { videoIds: [first.id, second.id] })).status, 200);
  const detail = await api(`/api/projects/${project.body.id}`, undefined, 'GET');
  assert.equal(detail.body.materials.length, 2);
  const userTemplate = store.createPromptTemplate('user', '生效验证', '模板验收关注点：{{研究目标}}');
  const run = await api(`/api/projects/${project.body.id}/runs`, { templateId: userTemplate.id, goal: '比较这些视频如何介绍美妆工具，并帮我做一条面向新手的口播脚本。' });
  assert.equal(run.status, 201);
  const waiting = await waitRun(run.body.id, ['waiting_for_input', 'failed']);
  assert.equal(waiting.status, 'waiting_for_input', waiting.error);
  const briefProposal = [...waiting.messages].reverse().find(message => message.kind === 'proposal');
  assert.equal(briefProposal.content.proposalType, 'brief');
  assert.ok(waiting.toolCalls.some(call => call.tool === 'listProjectMaterials' && call.status === 'completed'), 'Agent 应真实执行工具调用');
  const confirmed = await api(`/api/runs/${run.body.id}/confirmations`, { proposalType: 'brief', proposalId: briefProposal.content.proposalId, accepted: true });
  assert.equal(confirmed.status, 200);
  const outlineWaiting = await waitRun(run.body.id, ['waiting_for_input', 'completed', 'failed']);
  assert.equal(outlineWaiting.status, 'waiting_for_input', outlineWaiting.error);
  const outlineProposal = [...outlineWaiting.messages].reverse().find(message => message.kind === 'proposal');
  assert.equal(outlineProposal.content.proposalType, 'outline');
  await api(`/api/runs/${run.body.id}/confirmations`, { proposalType: 'outline', proposalId: outlineProposal.content.proposalId, accepted: true });
  const finished = await waitRun(run.body.id, ['completed', 'partial', 'failed'], 90000);
  assert.equal(finished.status, 'completed', finished.error);
  const projectAfter = await api(`/api/projects/${project.body.id}`, undefined, 'GET');
  assert.ok(projectAfter.body.briefs.some(brief => brief.status === 'confirmed'));
  assert.ok(projectAfter.body.outlines.some(outline => outline.status === 'confirmed'));
  const script = projectAfter.body.scripts[0];
  assert.equal(script.source, 'agent');

  // 7) 脚本局部修改：生成新版本；旧版本再补丁触发冲突。
  const patched = await api(`/api/scripts/${script.id}/patches`, { sceneIds: ['s1'], patch: '开头改为直接抛出结论，保持后续顺序。' });
  assert.equal(patched.status, 201, JSON.stringify(patched.body));
  assert.equal(patched.body.content.scenes[0].台词, '已按要求改写的开头');
  assert.deepEqual(patched.body.content.scenes[1], script.content.scenes[1]);
  assert.equal(patched.body.version, 2);
  assert.equal(patched.body.source, 'patch');
  assert.equal(patched.body.content.lastPatch.instruction, '开头改为直接抛出结论，保持后续顺序。');
  const conflict = await api(`/api/scripts/${script.id}/patches`, { sceneIds: ['s2'], patch: '修改第二幕' });
  assert.equal(conflict.status, 409, '基于旧版本的补丁应提示重新比较');

  // 8) 评测样本与人工判断（分母明确）。
  const sample = await api('/api/evaluation/samples', { videoId: first.id, kind: 'full', reference: { 人工参考台词: '参考' }, heldOut: true });
  assert.equal(sample.status, 201);
  const review = await api('/api/evaluation/reviews', { sampleId: sample.body.id, analysisId: fullAnalysis.id, verdict: 'doubt', reason: '协议夹具，无法作为质量证据。' });
  assert.equal(review.status, 201);
  const evaluation = await api('/api/evaluation/samples', undefined, 'GET');
  assert.equal(evaluation.body.stats.total, 1);
  assert.equal(evaluation.body.stats.reviewed, 1);
  assert.equal(evaluation.body.stats.verdicts.doubt, 1);

  // 9) 默认用户模板已建立，可编辑并形成新版本。
  const templates = await api('/api/prompt-templates', undefined, 'GET');
  assert.ok(templates.body.items.filter(item => item.kind === 'user').length >= 3);
  const template = templates.body.items.find(item => item.kind === 'user');
  const updated = await api(`/api/prompt-templates/${template.id}`, { text: `${template.text}\n（补充关注点）` }, 'PUT');
  assert.equal(updated.status, 200);
  assert.equal(updated.body.currentVersion, template.currentVersion + 1);

  t.diagnostic(`下一版全链路通过：迁移、真实ASR全文转写、校正版、全片分析（复用最新转写）、模式隔离、Agent工具链与提案确认、脚本补丁冲突、评测统计、模板版本。视觉调用 ${visionCalls} 次，Agent调用 ${agentCalls} 次。`);
});
