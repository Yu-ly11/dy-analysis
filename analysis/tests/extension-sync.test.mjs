import test from 'node:test';
import assert from 'node:assert/strict';
import { installWorkbenchSync, normalizeWorkbenchUrl, cleanWorkbenchRecord } from '../../extension/lib/workbench-sync.js';

const TOKEN = 'test-pairing-token-not-real-123456';
const STATE_KEY = 'dy_workbench_sync_state';
const video = (likes = 10, extra = {}) => ({ aweme_id: '123', desc: '真实采集记录的测试夹具', author: { sec_uid: 'author-1', nickname: '作者' }, statistics: { digg_count: likes }, ...extra });
const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const defer = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
function event() { const listeners = new Set(); return { listeners, addListener: fn => listeners.add(fn), removeListener: fn => listeners.delete(fn), emit: (...args) => { for (const fn of listeners) fn(...args); } }; }
function mockChrome(seed = {}) {
  const store = structuredClone(seed);
  const changed = event();
  const alarmEvent = event();
  const messageEvent = event();
  const alarms = new Map();
  const chrome = {
    storage: { onChanged: changed, local: {
      async get(keys) {
        if (typeof keys === 'string') return { [keys]: structuredClone(store[keys]) };
        return Object.fromEntries((Array.isArray(keys) ? keys : Object.keys(keys || store)).map(key => [key, structuredClone(store[key])]));
      },
      async set(values) {
        const changes = {};
        for (const [key, value] of Object.entries(values)) {
          const oldValue = structuredClone(store[key]);
          const newValue = structuredClone(value);
          if (JSON.stringify(oldValue) === JSON.stringify(newValue)) continue;
          store[key] = newValue;
          changes[key] = { oldValue, newValue: structuredClone(newValue) };
        }
        if (Object.keys(changes).length) queueMicrotask(() => changed.emit(changes, 'local'));
      }
    } },
    alarms: { onAlarm: alarmEvent, async create(name, value) { alarms.set(name, value); }, async clear(name) { alarms.delete(name); } },
    runtime: { id: 'test-extension', onMessage: messageEvent, async sendMessage() {}, getManifest: () => ({ version: '2.1.0' }) }
  };
  return { chrome, store, alarms };
}
function transport(handler) {
  const calls = [];
  return { calls, fetch: async (url, init) => {
    const path = new URL(url).pathname;
    const body = init?.body ? JSON.parse(init.body) : undefined;
    const call = { url, path, body, headers: init?.headers };
    calls.push(call);
    if (handler) { const value = await handler(call); if (value) return value; }
    if (path === '/api/sync') return response({ accepted: body.changes.map(({ kind, id, revision }) => ({ kind, id, revision })) });
    return response(path === '/api/extension/requests' ? { items: [] } : { ok: true });
  } };
}
const configure = controller => controller.saveConfig({ enabled: true, baseUrl: 'http://127.0.0.1:4173', token: TOKEN });
async function settle(controller) { await Promise.resolve(); await Promise.resolve(); await controller.settle(); }

test('only loopback HTTP endpoints are accepted', () => {
  assert.equal(normalizeWorkbenchUrl('http://localhost:4173/'), 'http://localhost:4173');
  for (const value of ['https://127.0.0.1:4173', 'http://example.com', 'http://127.0.0.1.evil:4173', 'http://user:pass@localhost:4173', 'http://localhost:4173/api', 'http://localhost:4173/?x=1']) assert.throws(() => normalizeWorkbenchUrl(value));
});

test('record whitelist excludes cookies, intercepted response envelopes and request headers', () => {
  const raw = video(12, { cookie: 'secret', headers: { Authorization: 'secret' }, raw_response: { anything: true } });
  raw.author.cookie = 'another-secret';
  const cleaned = cleanWorkbenchRecord('video', raw);
  assert.equal(cleaned.aweme_id, '123');
  assert.equal(cleaned.statistics.digg_count, 12);
  assert.equal(JSON.stringify(cleaned).includes('secret'), false);
});

test('disabled by default; enabling sync sends existing history and batches exactly once', async () => {
  const mock = mockChrome({ dy_videos: { 123: video() }, dy_authors: { 'author-1': { sec_uid: 'author-1', nickname: '作者' } }, dy_batches: [{ id: 'batch-1', label: '搜索', count: 1 }] });
  const network = transport();
  const controller = installWorkbenchSync({ chrome: mock.chrome, fetch: network.fetch });
  await controller.ready;
  assert.equal((await controller.getStatus()).enabled, false);
  assert.equal(network.calls.length, 0);
  await configure(controller);
  await controller.flush(true);
  const sync = network.calls.filter(call => call.path === '/api/sync');
  assert.equal(sync.length, 1);
  assert.deepEqual(sync[0].body.changes.map(c => c.kind).sort(), ['author', 'batch', 'video']);
  assert.equal((await controller.getStatus()).pending, 0);
  await controller.flush(true);
  assert.equal(network.calls.filter(call => call.path === '/api/sync').length, 1);
  assert.equal(mock.alarms.get('dy_workbench_sync_tick').periodInMinutes, 0.5);
  controller.dispose();
});

test('updating an existing video synchronizes even without a DATA_UPDATED broadcast', async () => {
  const mock = mockChrome({ dy_videos: { 123: video(10) } });
  const network = transport();
  const controller = installWorkbenchSync({ chrome: mock.chrome, fetch: network.fetch });
  await controller.ready; await configure(controller); await controller.flush(true);
  await mock.chrome.storage.local.set({ dy_videos: { 123: video(29) } });
  await settle(controller);
  assert.equal((await controller.getStatus()).pending, 1);
  await controller.flush(true);
  const changes = network.calls.filter(c => c.path === '/api/sync').flatMap(c => c.body.changes);
  assert.deepEqual(changes.map(c => c.data.statistics.digg_count), [10, 29]);
  assert.ok(changes[1].revision > changes[0].revision);
  controller.dispose();
});

test('an older in-flight acknowledgement cannot erase a newer update', async () => {
  const entered = defer(); const release = defer(); let syncNumber = 0;
  const mock = mockChrome({ dy_videos: { 123: video(10) } });
  const network = transport(async call => {
    if (call.path !== '/api/sync') return;
    syncNumber++;
    if (syncNumber === 1) { entered.resolve(); await release.promise; }
    if (syncNumber === 2) assert.equal(Object.values(mock.store[STATE_KEY].outbox)[0].revision, call.body.changes[0].revision);
  });
  const controller = installWorkbenchSync({ chrome: mock.chrome, fetch: network.fetch });
  await controller.ready; await configure(controller); await entered.promise;
  const firstRevision = Object.values(mock.store[STATE_KEY].outbox)[0].revision;
  await mock.chrome.storage.local.set({ dy_videos: { 123: video(99) } });
  await settle(controller);
  assert.ok(Object.values(mock.store[STATE_KEY].outbox)[0].revision > firstRevision);
  release.resolve(); await controller.flush(true);
  const sent = network.calls.filter(c => c.path === '/api/sync').map(c => c.body.changes[0]);
  assert.equal(sent.length, 2);
  assert.deepEqual(sent.map(c => c.data.statistics.digg_count), [10, 99]);
  assert.equal((await controller.getStatus()).pending, 0);
  controller.dispose();
});

test('offline state survives worker restart and resumes with the same source identity', async () => {
  const mock = mockChrome({ dy_videos: { 123: video() } });
  const offline = transport(() => { throw new TypeError('fetch failed'); });
  let controller = installWorkbenchSync({ chrome: mock.chrome, fetch: offline.fetch });
  await controller.ready; await configure(controller); await controller.flush(true);
  const previous = await controller.getStatus();
  assert.equal(previous.pending, 1);
  assert.match(previous.lastError, /启动工作台/);
  assert.ok(previous.nextRetryAt > Date.now());
  controller.dispose();
  // A source mutation while MV3 is not running is recovered by startup reconciliation.
  await mock.chrome.storage.local.set({ dy_videos: { 123: video(71) } });
  const online = transport();
  controller = installWorkbenchSync({ chrome: mock.chrome, fetch: online.fetch });
  await controller.ready; await controller.flush(true);
  const next = await controller.getStatus();
  assert.equal(next.sourceId, previous.sourceId);
  assert.equal(next.pending, 0);
  assert.equal(next.lastError, '');
  assert.equal(online.calls.find(c => c.path === '/api/sync').body.changes[0].data.statistics.digg_count, 71);
  controller.dispose();
});

test('unknown acknowledgements do not drop pending records', async () => {
  const mock = mockChrome({ dy_videos: { 123: video() } });
  const network = transport(call => call.path === '/api/sync' ? response({ accepted: [{ kind: 'video', id: '123', revision: 999999 }] }) : undefined);
  const controller = installWorkbenchSync({ chrome: mock.chrome, fetch: network.fetch });
  await controller.ready; await configure(controller); await controller.flush(true);
  assert.equal((await controller.getStatus()).pending, 1);
  assert.match((await controller.getStatus()).lastError, /未确认/);
  controller.dispose();
});

test('collector cleanup never transmits a delete operation to the workbench', async () => {
  const mock = mockChrome({ dy_videos: { 123: video() } });
  const network = transport();
  const controller = installWorkbenchSync({ chrome: mock.chrome, fetch: network.fetch });
  await controller.ready; await configure(controller); await controller.flush(true);
  await mock.chrome.storage.local.set({ dy_videos: {} }); await settle(controller); await controller.flush(true);
  const changes = network.calls.filter(c => c.path === '/api/sync').flatMap(c => c.body.changes);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].kind, 'video');
  controller.dispose();
});

test('media refresh uses injected page callback and sends only the requested structured record', async () => {
  const mock = mockChrome();
  let refreshed;
  const network = transport(call => call.path === '/api/extension/requests' ? response({ items: [{ id: 'request-1', videoId: '123' }] }) : undefined);
  const controller = installWorkbenchSync({ chrome: mock.chrome, fetch: network.fetch, refreshVideo: async id => { refreshed = id; return video(3, { video_url: 'https://example.com/video.mp4', cookie: 'never-send' }); } });
  await controller.ready; await configure(controller); await controller.flush(true);
  assert.equal(refreshed, '123');
  const result = network.calls.find(c => c.path === '/api/extension/requests/request-1');
  assert.equal(result.body.ok, true);
  assert.equal(result.body.record.aweme_id, '123');
  assert.equal(JSON.stringify(result).includes('never-send'), false);
  assert.ok(network.calls.find(c => c.path === '/api/extension/requests').url.includes('sourceId='));
  controller.dispose();
});

test('status does not reveal pairing token and web content cannot reconfigure connection', async () => {
  const mock = mockChrome(); const network = transport();
  const controller = installWorkbenchSync({ chrome: mock.chrome, fetch: network.fetch });
  await controller.ready; await configure(controller); await controller.flush(true);
  assert.equal(JSON.stringify(await controller.getStatus()).includes(TOKEN), false);
  let result;
  mock.chrome.runtime.onMessage.emit({ type: 'WORKBENCH_CONFIGURE', config: { enabled: false } }, { id: 'test-extension', url: 'https://www.douyin.com/' }, r => { result = r; });
  assert.equal(result.ok, false);
  assert.equal((await controller.getStatus()).enabled, true);
  controller.dispose();
});

test('deleting first 100 pending records does not starve remaining outbox entries and cleared records re-sync when re-collected', async () => {
  const videos = {};
  for (let i = 1; i <= 120; i++) videos[String(i)] = video(i, { aweme_id: String(i) });
  const mock = mockChrome({ dy_videos: videos });
  const network = transport();
  const controller = installWorkbenchSync({ chrome: mock.chrome, fetch: network.fetch });
  await controller.ready; await configure(controller);
  // 模拟第一轮发出之前，前 105 条已被用户删除，仅保留 106..120
  const remaining = {};
  for (let i = 106; i <= 120; i++) remaining[String(i)] = videos[String(i)];
  await mock.chrome.storage.local.set({ dy_videos: remaining });
  await settle(controller);
  const finalStatus = await controller.flush(true);
  assert.equal(finalStatus.syncing, false);
  assert.equal(finalStatus.pending, 0);
  const syncedIds = network.calls.filter(c => c.path === '/api/sync').flatMap(c => c.body.changes.map(x => x.id));
  for (let i = 106; i <= 120; i++) assert.ok(syncedIds.includes(String(i)), `missing synced id ${i}`);

  // 删掉后再重采相同内容，不能因旧指纹跳过
  await mock.chrome.storage.local.set({ dy_videos: {} });
  await settle(controller);
  await mock.chrome.storage.local.set({ dy_videos: { '106': videos['106'] } });
  await settle(controller);
  assert.equal((await controller.getStatus()).pending, 1);
  controller.dispose();
});

test('disabling sync increments generation so in-flight flush does not schedule alarms or lease requests', async () => {
  const entered = defer(); const release = defer();
  const mock = mockChrome({ dy_videos: { 123: video(10) } });
  const network = transport(async call => {
    if (call.path === '/api/sync') { entered.resolve(); await release.promise; }
  });
  const controller = installWorkbenchSync({ chrome: mock.chrome, fetch: network.fetch, refreshVideo: async () => video() });
  await controller.ready; await configure(controller);
  await entered.promise;
  await controller.saveConfig({ enabled: false });
  release.resolve();
  await controller.settle();
  assert.equal(mock.alarms.has('dy_workbench_sync_flush'), false);
  assert.equal(network.calls.some(c => c.path === '/api/extension/requests'), false);
  controller.dispose();
});
