/** Manual real Edge + actual extension + actual HTTP/SQLite integration test.
 * Run: node tests/extension-browser.mjs. No Douyin navigation or model calls.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkbenchServer } from '../server/index.ts';
import { openDatabase } from '../server/db.ts';
import { getPairingToken } from '../server/settings.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extension = path.resolve(root, '../extension');
const out = path.join(root, 'tests/out');
await mkdir(out, { recursive: true });
const folder = await mkdtemp(path.join(out, 'extension-browser-'));
const profile = path.join(folder, 'isolated-edge-profile');
await mkdir(profile);
const browser = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].find(existsSync);
assert.ok(browser, 'Edge is required for the isolated extension test');
const store = openDatabase(path.join(folder, 'database'));
let api = createWorkbenchServer({ store, port: 0, startWorker: false });
await new Promise(resolve => api.server.listen(0, '127.0.0.1', resolve));
const port = api.server.address().port;
const baseUrl = `http://127.0.0.1:${port}`;
const pairingToken = getPairingToken(store);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const checks = [];
const check = (name, value) => { assert.ok(value, name); checks.push(name); console.log(`PASS ${name}`); };

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map();
    ws.addEventListener('message', event => {
      let message; try { message = JSON.parse(event.data); } catch { return; }
      const request = this.pending.get(message.id);
      if (!request) return;
      this.pending.delete(message.id); clearTimeout(request.timer);
      message.error ? request.reject(new Error(message.error.message)) : request.resolve(message.result);
    });
  }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
    return new CDP(ws);
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Browser test timeout: ${method}`)); }, 25000);
      this.pending.set(id, { resolve, reject, timer }); this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evaluate(expression) {
    const result = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result?.value;
  }
  close() { this.ws.close(); }
}

async function until(fn, timeout = 45000) {
  const started = Date.now();
  while (Date.now() - started < timeout) { try { const result = await fn(); if (result) return result; } catch {} await delay(250); }
  throw new Error('Integration state did not arrive before timeout');
}

const processHandle = spawn(browser, [`--user-data-dir=${profile}`, '--remote-debugging-port=0', `--load-extension=${extension}`, `--disable-extensions-except=${extension}`, '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--window-size=1150,900', 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
let stderr = ''; processHandle.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-5000); });
let page;
try {
  const debugPort = await until(async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 18000);
  const targetsUrl = `http://127.0.0.1:${debugPort}/json/list`;
  const targetList = () => fetch(targetsUrl).then(r => r.json());
  const worker = await until(async () => {
    const candidates = (await targetList()).filter(t => t.type === 'service_worker' && /^chrome-extension:\/\/[a-p]{32}\/background\.js$/.test(t.url));
    for (const candidate of candidates) {
      const checkClient = await CDP.connect(candidate.webSocketDebuggerUrl);
      try { const manifest = await checkClient.evaluate('chrome.runtime.getManifest()'); if (manifest?.name?.startsWith('DY采集助手')) return candidate; }
      finally { checkClient.close(); }
    }
    return null;
  }, 18000);
  const extensionId = new URL(worker.url).hostname;
  check('MV3 module service worker starts in real Edge', !!worker);
  const target = (await targetList()).find(t => t.type === 'page');
  page = await CDP.connect(target.webSocketDebuggerUrl);
  await page.send('Runtime.enable'); await page.send('Page.enable');
  await page.send('Page.navigate', { url: `chrome-extension://${extensionId}/ui/panel.html` });
  await until(() => page.evaluate("document.readyState === 'complete' && !!document.getElementById('btnWorkbenchSave')"), 12000);
  check('settings panel and actual collector UI load together', await page.evaluate("!!document.getElementById('btnWorkbenchSave') && !!document.getElementById('btnSaveSettings') && !!document.getElementById('btnExport')"));
  const sample = { aweme_id: '990000000000000001', desc: '隔离浏览器同步验收', _updatedAt: Date.now(), author: { sec_uid: 'test-author', nickname: '验收作者' }, statistics: { digg_count: 10 } };
  await page.evaluate(`chrome.storage.local.set(${JSON.stringify({ dy_videos: { [sample.aweme_id]: sample }, dy_batches: [{ id: 'real-browser-batch', label: '真实浏览器验收', count: 1 }] })})`);
  const config = { enabled: true, baseUrl, token: pairingToken };
  const configured = await page.evaluate(`chrome.runtime.sendMessage({type:'WORKBENCH_CONNECT',config:${JSON.stringify({baseUrl})}})`);
  check('extension panel can configure the actual service worker', configured?.ok === true);
  await until(() => store.getVideo(sample.aweme_id)?.likes === 10, 15000);
  check('historical collector record reaches actual SQLite through HTTP', store.listVideos().total === 1);
  check('collection batch metadata reaches actual SQLite', store.collectionBatches().some(b => b.id === 'real-browser-batch'));
  const updated = { ...sample, _updatedAt: Date.now() + 100, statistics: { digg_count: 87 } };
  const second = { ...sample, aweme_id: '990000000000000002', desc: '增量新视频', _updatedAt: Date.now() + 100 };
  await page.evaluate(`chrome.storage.local.set(${JSON.stringify({ dy_videos: { [sample.aweme_id]: updated, [second.aweme_id]: second } })})`);
  await until(() => store.getVideo(sample.aweme_id)?.likes === 87 && store.listVideos().total === 2);
  check('storage change alarm automatically delivers new and updated records', store.getVideo(sample.aweme_id).likes === 87);
  const syncStatus = await page.evaluate("chrome.runtime.sendMessage({type:'WORKBENCH_STATUS'})");
  check('real queue receives revision ACKs and empties', syncStatus.ok && syncStatus.status.pending === 0);
  check('status never returns pairing credential', !JSON.stringify(syncStatus).includes(pairingToken));
  await api.close();
  const offlineRecord = { ...updated, _updatedAt: Date.now() + 200, statistics: { digg_count: 143 } };
  await page.evaluate(`chrome.storage.local.set(${JSON.stringify({ dy_videos: { [sample.aweme_id]: offlineRecord, [second.aweme_id]: second } })})`);
  const offlineStatus = await page.evaluate("chrome.runtime.sendMessage({type:'WORKBENCH_SYNC_NOW'})");
  check('backend outage retains unsent update with clear error', offlineStatus.ok && offlineStatus.status.pending > 0 && !!offlineStatus.status.lastError);
  api = createWorkbenchServer({ store, port, startWorker: false });
  await new Promise(resolve => api.server.listen(port, '127.0.0.1', resolve));
  await page.evaluate("chrome.runtime.sendMessage({type:'WORKBENCH_SYNC_NOW'})");
  await until(() => store.getVideo(sample.aweme_id)?.likes === 143, 15000);
  check('backend recovery replays persisted queue without duplicate video', store.listVideos().total === 2);
  await page.evaluate("chrome.storage.local.set({dy_videos:{}})");
  await page.evaluate("chrome.runtime.sendMessage({type:'WORKBENCH_SYNC_NOW'})");
  check('clearing collector data does not delete workbench research', store.listVideos().total === 2);
  await page.evaluate("document.querySelector('[data-page=\"settings\"]').click()");
  await delay(200);
  // The password field is cleared by the panel; never photograph or serialize a pairing token.
  await page.evaluate("document.getElementById('workbenchToken').value='' ");
  const shot = await page.send('Page.captureScreenshot', { format: 'png' });
  await writeFile(path.join(folder, 'extension-settings.png'), Buffer.from(shot.data, 'base64'));
  await writeFile(path.join(folder, 'result.json'), JSON.stringify({ passed: true, browser: 'Edge isolated profile', checks, records: store.listVideos().total, savedAt: new Date().toISOString(), note: 'No Douyin requests or model calls; pairing token excluded.' }, null, 2));
  console.log(`RESULT ${checks.length} real-browser integration checks passed. Evidence: ${folder}`);
} catch (error) {
  await writeFile(path.join(folder, 'failure.txt'), String(error.stack || error) + '\n' + stderr.replaceAll(pairingToken, '[hidden]'));
  throw error;
} finally {
  page?.close();
  processHandle.kill();
  await api.close(); store.close();
}
