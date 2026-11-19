import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const extension = path.join(root, 'extension');

function browserModule(files, extra = {}) {
  const sandbox = { console, URL, TextEncoder, TextDecoder, Blob, structuredClone, setTimeout, clearTimeout, setInterval, clearInterval, ...extra };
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
  assert.throws(() => mapper.toSheet('invalid', []), /unknown/);
});

test('background re-collection updates data and retains membership of each batch', async () => {
  const storage = {};
  const event = { addListener() {} };
  const chrome = { storage: { local: { async get(key) { return { [key]: structuredClone(storage[key]) }; }, async set(value) { Object.assign(storage, structuredClone(value)); } } }, runtime: { onInstalled: event, onMessage: event, sendMessage: async () => {} }, commands: { onCommand: event }, downloads: { onChanged: event } };
  const sandbox = browserModule([], { chrome });
  vm.runInContext(fs.readFileSync(path.join(extension, 'lib/collector-store.js'), 'utf8').replace('export function', 'function'), sandbox, { filename: 'collector-store.js' });
  const source = fs.readFileSync(path.join(extension, 'background.js'), 'utf8')
    .replace("import { createCollectorStore } from './lib/collector-store.js';", '')
    .replace("import { installWorkbenchSync } from './lib/workbench-sync.js';", 'function installWorkbenchSync() {}');
  vm.runInContext(source, sandbox, { filename: 'background.js' });
  const collector = vm.runInContext('({ beginBatch, endBatch, ingest })', sandbox);
  const item = { aweme_id: 'example', author: { sec_uid: 'author' }, statistics: { digg_count: 1 } };
  collector.beginBatch('first', 'video', 'demo', ['search']);
  assert.equal(await collector.ingest('search', { items: [item] }, ''), 1);
  await collector.endBatch(); const first = storage.dy_batches[0];
  collector.beginBatch('second', 'video', 'demo', ['search']);
  assert.equal(await collector.ingest('search', { items: [{ ...item, statistics: { digg_count: 5 } }] }, ''), 0);
  await collector.endBatch(); const second = storage.dy_batches[0];
  assert.ok(storage.dy_batches.every(batch => batch.videoIds.includes('example')));
  assert.notEqual(first.id, second.id);
  assert.equal(storage.dy_videos.example._batchId, first.id);
  assert.equal(storage.dy_videos.example.statistics.digg_count, 5);
  assert.equal(Object.keys(storage.dy_videos).length, 1);
});

test('xlsx exports a valid ZIP with escaped text and stable string IDs', async () => {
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
});
