import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const extension = path.join(root, 'extension');

function browserModule(files, extra = {}) {
  const sandbox = { console, URL, URLSearchParams, TextEncoder, TextDecoder, Blob, structuredClone, setTimeout, clearTimeout, setInterval, clearInterval, ...extra };
  sandbox.window = sandbox;
  vm.createContext(sandbox);
  for (const file of files) vm.runInContext(fs.readFileSync(path.join(extension, file), 'utf8'), sandbox, { filename: file });
  return sandbox;
}

test('collector recognizes nested/streamed records and strips private response fields', () => {
  const sandbox = browserModule(['injected.js'], { __DY_DEBUG__: true, XMLHttpRequest: class { open() {} send() {} addEventListener() {} }, location: { href: 'https://www.douyin.com/' }, postMessage() {}, addEventListener() {} });
  const hook = sandbox.__DY_INTERNAL__;
  const video = { aweme_id: 'sample-1', desc: '合成记录', author: { uid: 'u', sec_uid: 'author', nickname: '示例作者' }, statistics: { digg_count: 2 }, video: { play_addr: { uri: 'sample-uri' } }, cookie: 'private-fixture' };
  const parsed = hook.parseBody(JSON.stringify({ data: [video] }) + '\n' + JSON.stringify({ data: [video], has_more: 0 }));
  const result = hook.classify(parsed);
  assert.equal(result.videos.length, 1);
  assert.equal(result.videos[0].aweme_id, video.aweme_id);
  assert.equal(result.users[0].sec_uid, 'author');
  assert.ok(!JSON.stringify(result).includes('private-fixture'));
  assert.equal(hook.parseBody('not JSON'), null);
  assert.equal(hook.classify({ status_code: 0 }).videos.length, 0);
});

test('mapper preserves export columns, missing values and enriched author data', () => {
  const { DYMapper: mapper } = browserModule(['lib/mapper.js']);
  const input = [{ aweme_id: 'example', desc: '<测试>', author: { sec_uid: 'a' }, statistics: { digg_count: 0 } }];
  const enriched = mapper.enrichVideos(input, { a: { nickname: '示例', unique_id: 'demo', follower_count: 10 } });
  assert.equal(input[0].author.nickname, undefined);
  const sheet = mapper.toSheet('video', enriched);
  assert.equal(sheet.header.length, 17);
  assert.equal(sheet.body[0][sheet.header.indexOf('点赞数')], 0);
  assert.equal(sheet.body[0][sheet.header.indexOf('达人昵称')], '示例');
  assert.equal(mapper.toSheet('video', [{}]).body[0].length, 17);
  assert.equal(mapper.toSheet('video', [{ is_image: true }], ['媒体类型']).body[0][0], '图集');
  const comments = mapper.toSheet('comment', [{ cid: 'reply', reply_id: 'parent', aweme_id: 'example' }], ['一级评论ID', '视频链接']);
  assert.equal(comments.body[0][0], 'parent');
  assert.equal(mapper.toSheet('video', [{ statistics: { digg_count: null } }], ['点赞数']).body[0][0], '');
  assert.equal(mapper.toSheet('video', [{ statistics: { digg_count: '' } }], ['点赞数']).body[0][0], '');
  assert.equal(mapper.toSheet('video', [{ aweme_id: 'x' }], []).header.length, 0);
  assert.equal(mapper.isoTime(1e16), '');
  assert.throws(() => mapper.toSheet('invalid', []), /unknown/);
});

test('injected hook handles relative paths, formatted JSON, nested replies and skips active channel bypass', async () => {
  const posted = [];
  const rawFetchCalls = [];
  const fakeFetch = async (url) => {
    rawFetchCalls.push(url);
    return {
      status: 200,
      headers: { get: () => 'application/json' },
      clone() { return this; },
      async text() {
        return JSON.stringify({
          status_code: 0,
          aweme_list: [{ aweme_id: 'v-api', desc: '主动通道视频', author: { sec_uid: 'a1', nickname: '达人' } }]
        });
      }
    };
  };
  const sandbox = browserModule(['injected.js'], {
    __DY_DEBUG__: true,
    XMLHttpRequest: class { open() {} send() {} addEventListener() {} },
    fetch: fakeFetch,
    location: { href: 'https://www.douyin.com/search/test', origin: 'https://www.douyin.com' },
    postMessage(msg) { posted.push(msg); },
    addEventListener() {}
  });
  const hook = sandbox.__DY_INTERNAL__;
  assert.equal(hook.shouldIntercept('/aweme/v1/web/general/search/single/?keyword=tea'), true);

  // 格式化带换行 JSON（不包含 '{"'）也能正确截获
  posted.length = 0;
  hook.handleResponse('https://www.douyin.com/aweme/v1/web/general/search/single/', '{\n  "status_code": 0,\n  "data": [\n    {\n      "aweme_id": "v-fmt",\n      "desc": "换行JSON",\n      "author": { "sec_uid": "au-fmt", "nickname": "测试" }\n    }\n  ]\n}');
  assert.equal(posted.filter(m => m.kind === 'data').length, 1);

  // 嵌套 reply_comment 提取
  const nested = hook.classify({
    comments: [{
      cid: 'c1',
      aweme_id: 'v1',
      text: '一级评论',
      reply_comment: [{ cid: 'c2', text: '嵌套二级评论' }]
    }]
  });
  assert.equal(nested.comments.length, 2);
  assert.equal(nested.comments[1].reply_id, 'c1');

  // 主动请求通道走 window.fetch（保留签名链），但不触发旁路 kind:'data' 重复上报
  posted.length = 0;
  hook.handleApiRequest({ rid: 'req-1', url: 'https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=v-api' });
  await new Promise(r => setTimeout(r, 20));
  assert.equal(rawFetchCalls.length, 1);
  assert.equal(posted.filter(m => m.kind === 'api-res' && m.ok).length, 1);
  assert.equal(posted.filter(m => m.kind === 'data').length, 0);
});

test('background re-collection updates data, retains membership of each batch and queries GET_DATA/GET_STATS accurately', async () => {
  const storage = {};
  const msgListeners = [];
  const event = { addListener() {} };
  const chrome = {
    storage: { local: {
      async get(key) { return { [key]: structuredClone(storage[key]) }; },
      async set(value) { Object.assign(storage, structuredClone(value)); },
      async remove(keys) { for (const k of (Array.isArray(keys) ? keys : [keys])) delete storage[k]; }
    } },
    runtime: { onInstalled: event, onMessage: { addListener(fn) { msgListeners.push(fn); } }, sendMessage: async () => {} },
    commands: { onCommand: event },
    downloads: { onChanged: event }
  };
  const sandbox = browserModule([], { chrome });
  vm.runInContext(fs.readFileSync(path.join(extension, 'lib/collector-store.js'), 'utf8').replace('export function', 'function'), sandbox, { filename: 'collector-store.js' });
  const source = fs.readFileSync(path.join(extension, 'background.js'), 'utf8')
    .replace("import { createCollectorStore } from './lib/collector-store.js';", '')
    .replace("import { installWorkbenchSync } from './lib/workbench-sync.js';", 'function installWorkbenchSync() {}');
  vm.runInContext(source, sandbox, { filename: 'background.js' });
  const collector = vm.runInContext('({ beginBatch, endBatch, ingest })', sandbox);
  const sendBg = msg => new Promise(resolve => {
    for (const fn of msgListeners) {
      let handled = false;
      const ret = fn(msg, {}, res => { handled = true; resolve(res); });
      if (ret === true || handled) return;
    }
    resolve(null);
  });

  // 空批次时 scope='last' 必须返回空数组，而非全库数据
  assert.deepEqual(Array.from((await sendBg({ type: 'GET_DATA', kind: 'video', scope: 'last' })).list), []);

  const itemA = { aweme_id: 'v-a', desc: 'A', author: { sec_uid: 'author-a', follower_count: 888, signature: '原简介' }, statistics: { digg_count: 1 } };
  const itemB = { aweme_id: 'v-b', desc: 'B', author: { sec_uid: 'author-b' }, statistics: { digg_count: 2 } };
  const itemC = { aweme_id: 'v-c', desc: 'C', author: { sec_uid: 'author-c' }, statistics: { digg_count: 3 } };

  collector.beginBatch('first', 'video', 'demo', ['search']);
  assert.equal(await collector.ingest('search', { items: [itemA, itemB] }, ''), 2);
  await collector.endBatch(); const first = storage.dy_batches[0];

  // 第二批次重采 itemA（精简 author 不应覆盖已补全粉丝数/简介）并新增 itemC
  collector.beginBatch('second', 'video', 'demo', ['search']);
  assert.equal(await collector.ingest('search', { items: [{ aweme_id: 'v-a', author: { sec_uid: 'author-a' }, statistics: { digg_count: 5 } }, itemC] }, ''), 1);
  await collector.endBatch(); const second = storage.dy_batches[0];

  assert.ok(storage.dy_batches.every(batch => batch.videoIds.includes('v-a')));
  assert.notEqual(first.id, second.id);
  assert.equal(storage.dy_videos['v-a']._batchId, first.id);
  assert.equal(storage.dy_videos['v-a'].statistics.digg_count, 5);
  assert.equal(storage.dy_videos['v-a'].author.follower_count, 888);
  assert.equal(storage.dy_videos['v-a'].author.signature, '原简介');

  // 本次采集（second）应同时包含重采的 v-a 与新增的 v-c，共 2 条
  const lastVideos = await sendBg({ type: 'GET_DATA', kind: 'video', scope: 'last' });
  assert.deepEqual(Array.from(lastVideos.list, v => v.aweme_id).sort(), ['v-a', 'v-c']);
  const stats = await sendBg({ type: 'GET_STATS' });
  assert.equal(stats.last.videos, 2);

  // userProfile 传 payload.users 数组也能正常入库
  collector.beginBatch('profile', 'author', '', ['userProfile']);
  assert.equal(await collector.ingest('userProfile', { users: [{ sec_uid: 'author-d', nickname: '达人D', follower_count: 100 }] }, ''), 1);
  await collector.endBatch();
  assert.equal(storage.dy_authors['author-d'].nickname, '达人D');

  // 删除 second 批次，跨批次共享的 v-a 保留，独属 second 的 v-c 删除
  const delRes = await sendBg({ type: 'DELETE_BATCH', batchId: second.id });
  assert.equal(delRes.ok, true);
  assert.ok(storage.dy_videos['v-a']);
  assert.equal(storage.dy_videos['v-c'], undefined);
});

test('collectByKeyword ignores empty search has_more=false, sends SCROLL to top frame and exits promptly when atBottom', async () => {
  const storage = {};
  const msgListeners = [];
  const scrollCalls = [];
  const createdTabs = [];
  const event = { addListener() {} };
  const chrome = {
    storage: { local: {
      async get(key) { return { [key]: structuredClone(storage[key]) }; },
      async set(value) { Object.assign(storage, structuredClone(value)); }
    } },
    runtime: {
      onInstalled: event,
      onMessage: { addListener(fn) { msgListeners.push(fn); } },
      sendMessage: async () => {},
      getPlatformInfo(cb) { if (cb) cb({}); }
    },
    tabs: {
      onRemoved: event,
      async create(opts) { const t = { id: 101 + createdTabs.length, url: opts.url, status: 'complete' }; createdTabs.push(t); return t; },
      get(id, cb) { cb({ id, status: 'complete' }); },
      async remove() {},
      sendMessage(tabId, msg, options, cb) {
        if (typeof options === 'function') { cb = options; options = undefined; }
        scrollCalls.push({ tabId, msg, options });
        // 第一次滚动后返回第 2 页数据；之后触底返回 atBottom: true
        const round = scrollCalls.length;
        if (round === 1) {
          for (const fn of msgListeners) {
            fn({
              type: 'DY_DATA',
              key: 'search',
              payload: {
                items: [
                  { aweme_id: 's-1', desc: '1', author: { sec_uid: 'u1' } },
                  { aweme_id: 's-2', desc: '2', author: { sec_uid: 'u2' } }
                ],
                has_more: true
              }
            }, { tab: { id: tabId } }, () => {});
          }
          cb({ ok: true, used: 'window', moved: 1200, atBottom: false });
        } else {
          cb({ ok: true, used: 'window', moved: 0, atBottom: true });
        }
      }
    },
    commands: { onCommand: event },
    downloads: { onChanged: event }
  };
  const sandbox = browserModule([], { chrome });
  vm.runInContext(fs.readFileSync(path.join(extension, 'lib/collector-store.js'), 'utf8').replace('export function', 'function'), sandbox, { filename: 'collector-store.js' });
  const source = fs.readFileSync(path.join(extension, 'background.js'), 'utf8')
    .replace("import { createCollectorStore } from './lib/collector-store.js';", '')
    .replace("import { installWorkbenchSync } from './lib/workbench-sync.js';", 'function installWorkbenchSync() {}');
  vm.runInContext(source, sandbox, { filename: 'background.js' });
  const setStore = vm.runInContext('setStore', sandbox);
  await setStore('dy_settings', { scrollDelay: 800, openInForeground: false });

  // 先模拟页面刚打开时发来一条空的杂项 search 响应且 has_more=false（旧代码会误停）
  const collectByKeyword = vm.runInContext('collectByKeyword', sandbox);
  const promise = collectByKeyword('养生茶', { targetCount: 10, maxScrolls: 20 });
  await new Promise(r => setTimeout(r, 80));
  for (const fn of msgListeners) {
    fn({ type: 'DY_DATA', key: 'search', payload: { items: [], has_more: false } }, { tab: { id: 101 } }, () => {});
  }
  const result = await promise;
  assert.equal(result.count, 2);
  assert.ok(scrollCalls.length >= 2 && scrollCalls.length <= 6, `expected prompt stop after atBottom, got ${scrollCalls.length} scrolls`);
  assert.deepEqual(Array.from(Object.keys(scrollCalls[0].options)), ['frameId']);
  assert.equal(scrollCalls[0].options.frameId, 0);
});

test('content.js ignores subframe SCROLL/PING messages and falls back to window scroll when inner container cannot move', () => {
  const makeContentEnv = (isTop) => {
    const msgListeners = [];
    let scrollY = 0;
    let stuckTop = 400;
    const smallStuckBox = {
      tagName: 'DIV',
      className: 'stuck-box',
      clientHeight: 200,
      scrollHeight: 600,
      get scrollTop() { return stuckTop; },
      set scrollTop(v) { stuckTop = Math.min(400, Math.max(0, v)); }, // 真实 DOM 会钳位在 scrollHeight - clientHeight
      getBoundingClientRect: () => ({ width: 400, height: 200 }),
      dispatchEvent() {}
    };
    const docRoot = {
      tagName: 'HTML',
      clientHeight: 800,
      scrollHeight: 4000,
      get scrollTop() { return scrollY; },
      set scrollTop(v) { scrollY = Math.min(3200, Math.max(0, v)); }
    };
    const sandbox = browserModule([], {
      chrome: {
        runtime: {
          getURL: p => `chrome-extension://id/${p}`,
          onMessage: { addListener: fn => msgListeners.push(fn) },
          sendMessage: () => Promise.resolve()
        }
      },
      location: { href: 'https://www.douyin.com/search/test', origin: 'https://www.douyin.com' },
      document: {
        head: { appendChild() {} },
        documentElement: docRoot,
        body: { tagName: 'BODY' },
        scrollingElement: docRoot,
        createElement: () => ({}),
        elementFromPoint: () => smallStuckBox,
        querySelectorAll: () => [smallStuckBox]
      },
      innerWidth: 1280,
      innerHeight: 800,
      scrollBy(x, y) { scrollY = Math.min(3200, Math.max(0, scrollY + y)); },
      scrollTo(x, y) { scrollY = y; },
      dispatchEvent() {},
      getComputedStyle: () => ({ overflowY: 'auto', display: 'block', visibility: 'visible', opacity: '1' }),
      Event: class { constructor(t) { this.type = t; } },
      WheelEvent: class { constructor(t) { this.type = t; } },
      addEventListener() {}
    });
    Object.defineProperty(sandbox, 'scrollY', { get: () => scrollY, configurable: true });
    sandbox.window = sandbox;
    sandbox.top = isTop ? sandbox : { otherTop: true };
    vm.runInContext(fs.readFileSync(path.join(extension, 'content.js'), 'utf8'), sandbox, { filename: 'content.js' });
    return { msgListeners, getScrollY: () => scrollY };
  };

  // 子 iframe 收到 SCROLL/PING 时不能抢答
  const sub = makeContentEnv(false);
  let subReply = 'none';
  sub.msgListeners[0]({ type: 'SCROLL', dy: 1000 }, {}, r => { subReply = r; });
  assert.equal(subReply, 'none');

  // 顶层窗口局部容器不动时，必须回退滚 window 且返回实际位移 moved > 0
  const top = makeContentEnv(true);
  let topReply = null;
  top.msgListeners[0]({ type: 'SCROLL', dy: 1000 }, {}, r => { topReply = r; });
  assert.equal(topReply.ok, true);
  assert.equal(topReply.used, 'window');
  assert.equal(topReply.moved, 1000);
  assert.equal(top.getScrollY(), 1000);
});

test('xlsx sanitizes sheet names, handles empty sheets cleanly, and escapes special text', async () => {
  const { DYXlsx: xlsx } = browserModule(['lib/zip.js', 'lib/xlsx.js']);
  const bytes = Buffer.from(await xlsx.buildXlsx([['ID', '说明'], ['001', '<&"测试>']], { sheetName: '样例' }).arrayBuffer());
  const entries = new Map();
  let offset = 0;
  while (bytes.readUInt32LE(offset) === 0x04034b50) {
    const size = bytes.readUInt32LE(offset + 18), nameLength = bytes.readUInt16LE(offset + 26), extraLength = bytes.readUInt16LE(offset + 28);
    const name = bytes.subarray(offset + 30, offset + 30 + nameLength).toString();
    const start = offset + 30 + nameLength + extraLength;
    entries.set(name, bytes.subarray(start, start + size).toString()); offset = start + size;
  }
  assert.equal(entries.size, 6);
  const sheet = entries.get('xl/worksheets/sheet1.xml');
  assert.match(sheet, /inlineStr/); assert.match(sheet, /001/); assert.match(sheet, /&lt;&amp;&quot;测试&gt;/);
  assert.match(entries.get('xl/workbook.xml'), /样例/);

  // 空表不应包含空的 <cols></cols>，非法超长 sheetName 应被清洗并截断至 31 字符
  const emptyBytes = Buffer.from(await xlsx.buildXlsx([], { sheetName: 'bad:name/with?*[]and_very_long_suffix_1234567890' }).arrayBuffer());
  const emptyText = emptyBytes.toString('utf8');
  assert.equal(emptyText.includes('<cols></cols>'), false);
  const wbMatch = /<sheet name="([^"]+)"/.exec(emptyText);
  assert.ok(wbMatch && wbMatch[1].length <= 31 && !/[:\\/?*\[\]]/.test(wbMatch[1]));
});

test('extension manifest, imported module, setting controls and local connection match', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
  assert.equal(manifest.background.type, 'module');
  assert.ok(manifest.permissions.includes('alarms'));
  assert.ok(manifest.host_permissions.includes('http://127.0.0.1/*'));
  const html = fs.readFileSync(path.join(extension, 'ui/panel.html'), 'utf8');
  const script = fs.readFileSync(path.join(extension, 'ui/panel.js'), 'utf8');
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const references = [...script.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]);
  assert.deepEqual([...new Set(references.filter(id => !ids.has(id)))], []);
  const background = fs.readFileSync(path.join(extension, 'background.js'), 'utf8');
  assert.ok(background.includes("import { installWorkbenchSync } from './lib/workbench-sync.js'"));
  assert.ok(fs.existsSync(path.join(extension, 'lib/workbench-sync.js')));
  for (const id of ['workbenchUrl', 'workbenchToken', 'workbenchStatus', 'btnWorkbenchSave', 'btnWorkbenchTest', 'btnWorkbenchSync']) assert.ok(ids.has(id));

  const popupHtml = fs.readFileSync(path.join(extension, 'ui/popup.html'), 'utf8');
  const popupScript = fs.readFileSync(path.join(extension, 'ui/popup.js'), 'utf8');
  const popupIds = new Set([...popupHtml.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
  const popupRefs = [...popupScript.matchAll(/\$\('([^']+)'\)/g)].map(m => m[1]);
  assert.deepEqual([...new Set(popupRefs.filter(id => !popupIds.has(id)))], []);
});
