/** Local workbench outbox. Source data stays in the existing collector stores. */
const STATE_KEY = 'dy_workbench_sync_state';
const CONFIG_KEY = 'dy_workbench_sync_config';
const PERIODIC_ALARM = 'dy_workbench_sync_tick';
const FLUSH_ALARM = 'dy_workbench_sync_flush';
const SOURCES = { dy_videos: 'video', dy_authors: 'author', dy_comments: 'comment', dy_batches: 'batch' };
const IDENTIFIERS = { video: 'aweme_id', author: 'sec_uid', comment: 'cid', batch: 'id' };
const AUTHOR_KEYS = 'uid sec_uid unique_id short_id nickname signature follower_count following_count total_favorited aweme_count gender ip_location custom_verify enterprise_verify_reason avatar_thumb city province _batchId _collectedAt _updatedAt _complete _missing'.split(' ');
const FIELDS = {
  video: 'aweme_id desc create_time aweme_type media_type duration share_url is_image images_count video_url cover_url play_uri image_urls cover_best music_url music_title text_extra suggest_words poi_name _batchId _source _keyword _collectedAt _updatedAt _missing _complete'.split(' '),
  author: AUTHOR_KEYS,
  comment: 'cid text create_time digg_count reply_comment_total ip_label aweme_id reply_id image_urls _batchId _source _keyword _collectedAt _updatedAt'.split(' '),
  batch: 'id label type keyword startedAt endedAt count videoIds'.split(' ')
};

export function normalizeWorkbenchUrl(input) {
  let url;
  try { url = new URL(String(input || '').trim()); } catch { throw new Error('工作台地址格式不正确'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash || !['', '/'].includes(url.pathname)) {
    throw new Error('只允许本机 HTTP 地址，例如 http://127.0.0.1:4173');
  }
  return url.origin;
}

function pick(object, keys) {
  const result = {};
  for (const key of keys) {
    const value = object?.[key];
    if (value === null || ['string', 'boolean'].includes(typeof value) || (typeof value === 'number' && Number.isFinite(value))) result[key] = value;
    else if (Array.isArray(value)) result[key] = value.filter(v => typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v)));
  }
  return result;
}

// Never transmit cookies, headers, intercepted response envelopes or unrelated extension settings.
export function cleanWorkbenchRecord(kind, value) {
  if (!FIELDS[kind] || !value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data = pick(value, FIELDS[kind]);
  if (!data[IDENTIFIERS[kind]]) return null;
  data[IDENTIFIERS[kind]] = String(data[IDENTIFIERS[kind]]);
  if (kind === 'video') {
    data.author = pick(value.author || {}, AUTHOR_KEYS);
    data.statistics = pick(value.statistics || {}, ['digg_count', 'comment_count', 'share_count', 'collect_count', 'play_count']);
  }
  if (kind === 'comment') data.user = pick(value.user || {}, AUTHOR_KEYS);
  return data;
}

async function fingerprint(data) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(data)));
  return Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, '0')).join('');
}

function records(kind, store) {
  return (Array.isArray(store) ? store : Object.values(store || {}))
    .map(value => cleanWorkbenchRecord(kind, value)).filter(Boolean);
}

export function installWorkbenchSync({ chrome: api = globalThis.chrome, fetch: fetcher = globalThis.fetch, refreshVideo, now = Date.now } = {}) {
  let state;
  let config;
  let mutation = Promise.resolve();
  let flushing = null;
  let syncingActive = false;
  let queuedForceFlush = false;
  let stopped = false;
  const serial = task => {
    const next = mutation.then(task, task);
    mutation = next.catch(() => {});
    return next;
  };
  const save = () => api.storage.local.set({ [STATE_KEY]: state });
  const enabled = () => !!config?.enabled && !!config?.token;
  const status = () => ({
    enabled: enabled(), baseUrl: config?.baseUrl || 'http://127.0.0.1:4173', hasToken: !!config?.token,
    sourceId: state?.sourceId || '', pending: Object.keys(state?.outbox || {}).length,
    lastSuccessAt: state?.lastSuccessAt || null, lastAttemptAt: state?.lastAttemptAt || null,
    lastError: state?.lastError || '', failures: state?.failures || 0, nextRetryAt: state?.nextRetryAt || null,
    synced: state?.synced || 0, syncing: syncingActive
  });
  const announce = () => {
    if (stopped) return;
    try { api.runtime.sendMessage({ type: 'WORKBENCH_SYNC_STATUS', status: status() }).catch(() => {}); } catch {}
  };
  function alarm(name, info) { if (!stopped) { try { Promise.resolve(api.alarms.create(name, info)).catch(() => {}); } catch {} } }
  async function load() {
    if (state) return;
    const saved = await api.storage.local.get([STATE_KEY, CONFIG_KEY]);
    const old = saved[STATE_KEY] || {};
    state = {
      sourceId: old.sourceId || crypto.randomUUID(), revision: old.revision || 0,
      outbox: old.outbox || {}, fingerprints: old.fingerprints || {}, generation: old.generation || 0,
      lastSuccessAt: old.lastSuccessAt || null, lastAttemptAt: old.lastAttemptAt || null,
      lastError: old.lastError || '', failures: old.failures || 0, nextRetryAt: old.nextRetryAt || 0,
      synced: old.synced || 0
    };
    config = saved[CONFIG_KEY] || { enabled: false, baseUrl: 'http://127.0.0.1:4173', token: '' };
    try { config.baseUrl = normalizeWorkbenchUrl(config.baseUrl); } catch { config.enabled = false; }
    await save();
  }
  async function reconcile(sourceChanges, force = false) {
    if (!enabled()) return 0;
    const snapshot = sourceChanges || await api.storage.local.get(Object.keys(SOURCES));
    let count = 0;
    let cleaned = false;
    for (const [key, kind] of Object.entries(SOURCES)) {
      if (!(key in snapshot)) continue;
      const presentIds = new Set();
      for (const data of records(kind, snapshot[key])) {
        const id = data[IDENTIFIERS[kind]];
        presentIds.add(id);
        const recordKey = `${kind}:${id}`;
        const hash = await fingerprint(data);
        if (!force && state.fingerprints[recordKey] === hash) continue;
        state.revision += 1;
        state.fingerprints[recordKey] = hash;
        state.outbox[recordKey] = { kind, id, revision: state.revision, fingerprint: hash };
        count += 1;
      }
      // 同步清理已删除源记录的挂起项与指纹，避免删后重采因指纹残留被永久跳过
      const prefix = `${kind}:`;
      for (const recordKey of Object.keys(state.fingerprints)) {
        if (recordKey.startsWith(prefix) && !presentIds.has(recordKey.slice(prefix.length))) {
          delete state.fingerprints[recordKey];
          if (state.outbox[recordKey]) delete state.outbox[recordKey];
          cleaned = true;
        }
      }
    }
    if (count || cleaned) { await save(); announce(); }
    return count;
  }
  async function request(settings, path, body) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetcher(settings.baseUrl + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { Authorization: `Bearer ${settings.token}`, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: controller.signal,
        redirect: 'error', credentials: 'omit', cache: 'no-store'
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) throw new Error('配对码无效，请从工作台设置复制新的配对码');
        throw new Error(`工作台请求失败（HTTP ${response.status}）${result && typeof result.error === 'string' ? '：' + result.error.slice(0, 160) : ''}`);
      }
      return result && typeof result === 'object' ? result : {};
    } catch (error) {
      if (error?.name === 'AbortError') throw new Error('连接工作台超时，数据仍保存在待同步队列');
      if (error instanceof TypeError) throw new Error('无法连接本机工作台，请先启动工作台服务');
      throw error;
    } finally { clearTimeout(timeout); }
  }
  async function pollMediaRequests(settings, sourceId) {
    if (!refreshVideo) return;
    const pending = await request(settings, `/api/extension/requests?sourceId=${encodeURIComponent(sourceId)}`);
    const rawList = Array.isArray(pending) ? pending : (pending && (pending.items || pending.requests)) || [];
    const items = Array.isArray(rawList) ? rawList : [];
    // The endpoint leases requests. Sequential page requests preserve the collector's active browser channel.
    for (const item of items.slice(0, 2)) {
      if (!item || typeof item.id !== 'string' || !item.id.trim() || !/^\d+$/.test(String(item.videoId))) continue;
      let result;
      try {
        const record = cleanWorkbenchRecord('video', await refreshVideo(String(item.videoId)));
        if (!record || record.aweme_id !== String(item.videoId)) throw new Error('详情接口没有返回目标视频');
        result = { sourceId, ok: true, record };
      } catch (error) { result = { sourceId, ok: false, error: String(error?.message || error).slice(0, 500) }; }
      await request(settings, `/api/extension/requests/${encodeURIComponent(item.id)}`, result);
    }
  }
  async function doFlush(force = false) {
    const context = await serial(async () => {
      if (stopped) return null;
      await load();
      if (!enabled() || (!force && state.nextRetryAt > now())) return null;
      await reconcile();
      state.lastAttemptAt = now();
      await save();
      return { settings: { ...config }, sourceId: state.sourceId, generation: state.generation };
    });
    if (!context || stopped) return status();
    const { settings, sourceId, generation } = context;
    syncingActive = true;
    announce();
    try {
      await request(settings, '/api/extension/heartbeat', { sourceId, extensionVersion: api.runtime.getManifest?.().version || '2.1.0', pendingCount: status().pending });
      let roundsSent = 0;
      while (roundsSent < 4) {
        const step = await serial(async () => {
          if (stopped || state.generation !== generation) return { changes: [], hasMoreOutbox: false };
          const all = await api.storage.local.get(Object.keys(SOURCES));
          const lookup = {};
          for (const [key, kind] of Object.entries(SOURCES)) for (const data of records(kind, all[key])) lookup[`${kind}:${data[IDENTIFIERS[kind]]}`] = data;
          const changes = [];
          let dropped = false;
          for (const pending of Object.values(state.outbox).slice(0, 100)) {
            const key = `${pending.kind}:${pending.id}`;
            const data = lookup[key];
            if (!data) {
              // Collector deletions never propagate to workbench. Clean both outbox & fingerprint.
              delete state.outbox[key];
              delete state.fingerprints[key];
              dropped = true;
              continue;
            }
            const currentHash = await fingerprint(data);
            if (currentHash !== pending.fingerprint) {
              state.revision += 1;
              state.fingerprints[key] = currentHash;
              Object.assign(pending, { revision: state.revision, fingerprint: currentHash });
            }
            changes.push({ kind: pending.kind, id: pending.id, revision: pending.revision, data });
          }
          if (changes.length || dropped) await save();
          return { changes, hasMoreOutbox: Object.keys(state.outbox).length > 0 };
        });
        const prepared = step.changes;
        if (!prepared.length) {
          if (step.hasMoreOutbox && !stopped && state.generation === generation) continue;
          break;
        }
        roundsSent += 1;
        const result = await request(settings, '/api/sync', { sourceId, changes: prepared });
        if (!result || !Array.isArray(result.accepted)) throw new Error('工作台没有返回逐条同步确认，队列已保留');
        const sent = new Map(prepared.map(item => [`${item.kind}:${item.id}`, item.revision]));
        let confirmed = 0;
        let acknowledged = 0;
        await serial(async () => {
          if (stopped || state.generation !== generation) return;
          for (const ack of result.accepted) {
            if (!ack || typeof ack !== 'object') continue;
            const key = `${ack.kind}:${ack.id}`;
            if (sent.get(key) !== ack.revision) continue;
            acknowledged += 1;
            if (state.outbox[key]?.revision === ack.revision) { delete state.outbox[key]; confirmed += 1; }
          }
          state.synced += confirmed;
          await save();
        });
        if (!acknowledged && prepared.some(item => state.outbox[`${item.kind}:${item.id}`]?.revision === item.revision)) throw new Error('工作台尚未确认本批记录，待同步数据已保留');
        if (!acknowledged) break;
      }
      if (!stopped && state.generation === generation) await pollMediaRequests(settings, sourceId);
      await serial(async () => {
        if (stopped || state.generation !== generation) return;
        state.lastSuccessAt = now(); state.lastError = ''; state.failures = 0; state.nextRetryAt = 0;
        await save();
      });
      if (!stopped && Object.keys(state.outbox).length) alarm(FLUSH_ALARM, { when: now() + 2000 });
    } catch (error) {
      await serial(async () => {
        if (stopped || state.generation !== generation) return;
        state.failures += 1;
        state.lastError = String(error?.message || error).split(settings.token).join('[配对码]').slice(0, 500);
        state.nextRetryAt = now() + Math.min(300000, 3000 * (2 ** Math.min(state.failures - 1, 7)));
        await save();
        alarm(FLUSH_ALARM, { when: state.nextRetryAt });
      });
    } finally {
      syncingActive = false;
    }
    announce();
    return status();
  }
  function flush(force = false) {
    if (flushing) {
      if (force) queuedForceFlush = true;
      return flushing;
    }
    const run = async (f) => {
      try {
        let res = await doFlush(f);
        while (queuedForceFlush && !stopped) {
          queuedForceFlush = false;
          res = await doFlush(true);
        }
        return res;
      } finally {
        flushing = null;
        syncingActive = false;
      }
    };
    flushing = run(force);
    return flushing;
  }
  async function saveConfig(input) {
    const result = await serial(async () => {
      await load();
      const rawUrl = Object.prototype.hasOwnProperty.call(input || {}, 'baseUrl') ? input.baseUrl : config.baseUrl;
      const baseUrl = normalizeWorkbenchUrl(rawUrl);
      const token = typeof input.token === 'string' && input.token.trim() ? input.token.trim() : config.token;
      if (input.enabled && (!token || token.length < 16)) throw new Error('请输入工作台设置页提供的完整配对码');
      if (baseUrl !== config.baseUrl && input.enabled && !input.token?.trim()) throw new Error('更换工作台地址时，请重新填写配对码');
      const changed = baseUrl !== config.baseUrl || token !== config.token;
      const toggled = !!input.enabled !== !!config.enabled;
      config = { baseUrl, token: token || '', enabled: !!input.enabled };
      if (changed || toggled) state.generation += 1;
      if (changed) { state.fingerprints = {}; state.outbox = {}; state.synced = 0; }
      state.lastError = ''; state.nextRetryAt = 0; state.failures = 0;
      await api.storage.local.set({ [CONFIG_KEY]: config, [STATE_KEY]: state });
      if (enabled()) { await reconcile(); alarm(PERIODIC_ALARM, { periodInMinutes: 0.5 }); }
      else { await api.alarms.clear(PERIODIC_ALARM); await api.alarms.clear(FLUSH_ALARM); }
      announce();
      return status();
    });
    if (result.enabled) void flush(true);
    return result;
  }
  async function testConnection() {
    const settings = await serial(async () => { await load(); return { ...config }; });
    if (!settings.token) throw new Error('请先保存本机地址和配对码');
    await request(settings, '/api/extension/heartbeat', { sourceId: state.sourceId, extensionVersion: api.runtime.getManifest?.().version || '2.1.0', pendingCount: status().pending });
    return { ok: true, message: '已通过配对验证，本机工作台可连接' };
  }
  async function autoConnect(input = {}) {
    const baseUrl = normalizeWorkbenchUrl(Object.prototype.hasOwnProperty.call(input || {}, 'baseUrl') ? input.baseUrl : 'http://127.0.0.1:4173');
    let response;
    try {
      response = await fetcher(baseUrl + '/api/extension/pair', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        credentials: 'omit',
        redirect: 'error',
        signal: AbortSignal.timeout(8000)
      });
    } catch (error) {
      if (error?.name === 'AbortError' || error?.name === 'TimeoutError') throw new Error('连接本机工作台超时，请确认工作台服务正在运行');
      if (error instanceof TypeError) throw new Error('本机工作台尚未启动，请先运行 npm run dev 或 npm run start');
      throw error;
    }
    const result = await response.json().catch(() => ({}));
    if (!response.ok || !result || !result.pairingToken) {
      throw new Error((result && typeof result.error === 'string' && result.error) || '本机工作台尚未启动，请先运行 npm run dev 或 npm run start');
    }
    return saveConfig({ enabled: true, baseUrl, token: result.pairingToken });
  }
  const onStorage = (changes, area) => {
    if (area !== 'local' || stopped) return;
    const relevant = Object.fromEntries(Object.keys(SOURCES).filter(key => key in changes).map(key => [key, changes[key].newValue]));
    if (!Object.keys(relevant).length) return;
    void serial(async () => {
      if (stopped) return;
      await load();
      const added = await reconcile(relevant);
      if (added) alarm(FLUSH_ALARM, { when: now() + 1500 });
    }).catch(() => {});
  };
  const onAlarm = alarmInfo => { if ([PERIODIC_ALARM, FLUSH_ALARM].includes(alarmInfo.name) && !stopped) void flush().catch(() => {}); };
  const onMessage = (msg, sender, sendResponse) => {
    if (!['WORKBENCH_STATUS', 'WORKBENCH_CONFIGURE', 'WORKBENCH_SYNC_NOW', 'WORKBENCH_TEST', 'WORKBENCH_CONNECT'].includes(msg?.type)) return;
    const ownPage = sender?.id === api.runtime.id && String(sender.url || '').startsWith(`chrome-extension://${api.runtime.id}/`);
    if (!ownPage) { sendResponse({ ok: false, error: '仅允许扩展自己的设置页管理工作台连接' }); return false; }
    const action = msg.type === 'WORKBENCH_CONNECT' ? autoConnect(msg.config || {}) : msg.type === 'WORKBENCH_CONFIGURE' ? saveConfig(msg.config || {})
      : msg.type === 'WORKBENCH_SYNC_NOW' ? flush(true)
      : msg.type === 'WORKBENCH_TEST' ? testConnection()
      : serial(async () => { await load(); return status(); });
    action.then(value => sendResponse({ ok: true, ...(msg.type === 'WORKBENCH_TEST' ? value : { status: value }) }), error => sendResponse({ ok: false, error: error?.message || String(error) }));
    return true;
  };
  // Register event handlers synchronously, before reading storage, so MV3 can wake this worker.
  api.storage.onChanged.addListener(onStorage);
  api.alarms.onAlarm.addListener(onAlarm);
  api.runtime.onMessage.addListener(onMessage);
  const ready = serial(async () => {
    await load();
    if (enabled() && !stopped) { await reconcile(); alarm(PERIODIC_ALARM, { periodInMinutes: 0.5 }); alarm(FLUSH_ALARM, { when: now() + 1000 }); }
    return status();
  });
  ready.catch(() => {});
  return {
    ready, flush, saveConfig, testConnection,
    getStatus: () => serial(async () => { await load(); return status(); }),
    settle: () => mutation,
    dispose() {
      stopped = true;
      queuedForceFlush = false;
      api.storage.onChanged.removeListener?.(onStorage);
      api.alarms.onAlarm.removeListener?.(onAlarm);
      api.runtime.onMessage.removeListener?.(onMessage);
      try { Promise.resolve(api.alarms.clear(PERIODIC_ALARM)).catch(() => {}); } catch {}
      try { Promise.resolve(api.alarms.clear(FLUSH_ALARM)).catch(() => {}); } catch {}
    }
  };
}
