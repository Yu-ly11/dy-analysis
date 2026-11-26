// Data persistence and batch membership are independent of tab scheduling.
export function createCollectorStore({ chrome, notify }) {
const state = {
  activeBatch: null,
  activeBatchCounter: 0,
  activeBatchKeys: null,
  activeBatchTabIds: null,
  activeBatchVideoIds: new Set(),
  activeBatchAuthorIds: new Set(),
  activeBatchCommentIds: new Set()
};
let storageQueue = Promise.resolve();
function withStorageLock(task) {
  const next = storageQueue.then(task, task);
  storageQueue = next.catch(() => {});
  return next;
}

const STORE_KEYS = {
  VIDEOS: 'dy_videos',       // { [aweme_id]: record }
  AUTHORS: 'dy_authors',     // { [sec_uid]: record }
  COMMENTS: 'dy_comments',   // { [cid]: record }
  SETTINGS: 'dy_settings',
  BATCHES: 'dy_batches'      // 采集批次列表 [{id,label,type,keyword,startedAt,count}]
};

const DEFAULT_SETTINGS = {
  minDelay: 2500,     // 每次开页最小间隔(ms)
  maxDelay: 6000,     // 最大间隔(ms)
  pageTimeout: 20000, // 单页等待数据超时(ms)
  maxConcurrent: 1,   // 并发标签数
  scrollTimes: 3,     // 自动滚动次数（触发懒加载）
  scrollDelay: 1500,
  openInForeground: false,  // 采集时是否前台打开标签页（更可靠但会闪屏）
  passiveCollect: false,    // 被动采集：自己刷抖音时是否也把看到的数据存下来
  fastMode: false,          // 快速模式：间隔压到 800–1800ms
  mediaDelay: 400,          // 下载入队间隔(ms)：太密会让浏览器下载队列卡死
  commentInterval: 1000     // 评论翻页间隔(ms)：低于 800 容易触发风控
};

const MANUAL_BATCH = 'manual';

function beginBatch(label, type, keyword, keys, tabIds) {
  const id = 'b_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7);
  state.activeBatch = {
    id,
    label: label || '未命名采集',
    type: type || 'video',
    keyword: keyword || '',
    startedAt: Date.now()
  };
  state.activeBatchCounter = 0;
  state.activeBatchVideoIds = new Set();
  state.activeBatchAuthorIds = new Set();
  state.activeBatchCommentIds = new Set();
  state.activeBatchKeys = (keys && keys.length) ? new Set(keys) : null;
  state.activeBatchTabIds = (tabIds && tabIds.length) ? new Set(tabIds) : null;
  return state.activeBatch;
}

function addBatchTab(tabId) {
  if (tabId == null || !state.activeBatch) return;
  if (!state.activeBatchTabIds) state.activeBatchTabIds = new Set();
  state.activeBatchTabIds.add(tabId);
}

function getActiveBatchId() {
  return state.activeBatch ? state.activeBatch.id : MANUAL_BATCH;
}

function endBatch(extraCount) {
  return withStorageLock(async () => {
    if (!state.activeBatch) return null;
    const b = state.activeBatch;
    const batches = await getStore(STORE_KEYS.BATCHES, []);
    const fallbackCount = b.type === 'author'
      ? (state.activeBatchAuthorIds.size || state.activeBatchCounter)
      : b.type === 'comment'
        ? (state.activeBatchCommentIds.size || state.activeBatchCounter)
        : (state.activeBatchVideoIds.size || state.activeBatchCounter);
    batches.unshift({
      id: b.id,
      label: b.label,
      type: b.type,
      keyword: b.keyword,
      startedAt: b.startedAt,
      endedAt: Date.now(),
      count: extraCount !== undefined ? extraCount : fallbackCount,
      videoIds: Array.from(state.activeBatchVideoIds),
      authorIds: Array.from(state.activeBatchAuthorIds),
      commentIds: Array.from(state.activeBatchCommentIds)
    });
    // 只保留最近 50 个批次
    await setStore(STORE_KEYS.BATCHES, batches.slice(0, 50));
    state.activeBatch = null;
    state.activeBatchCounter = 0;
    state.activeBatchKeys = null;
    state.activeBatchTabIds = null;
    state.activeBatchVideoIds = new Set();
    state.activeBatchAuthorIds = new Set();
    state.activeBatchCommentIds = new Set();
    return b.id;
  });
}

function markCompleteness(rec, type) {
  const missing = [];
  if (type === 'video') {
    const au = rec.author || {};
    const st = rec.statistics || {};
    if (au.follower_count === undefined || au.follower_count === null) missing.push('fans');
    if (st.comment_count === undefined || st.comment_count === null) missing.push('comment');
    if (st.digg_count === undefined || st.digg_count === null) missing.push('digg');
    if (!au.signature) missing.push('signature');
  } else if (type === 'author') {
    if (rec.follower_count === undefined || rec.follower_count === null) missing.push('fans');
    if (!rec.signature) missing.push('signature');
  }
  rec._missing = missing;
  rec._complete = missing.length === 0;
  return rec;
}

function mergeAuthorRecord(prev, incoming, extra) {
  const pa = prev || {};
  const na = incoming || {};
  const hasPrevFans = pa.follower_count !== undefined && pa.follower_count !== null;
  const hasNewFans = na.follower_count !== undefined && na.follower_count !== null;
  return markCompleteness(Object.assign({}, pa, na, {
    uid: na.uid || pa.uid || '',
    sec_uid: na.sec_uid || pa.sec_uid || '',
    unique_id: na.unique_id || pa.unique_id || '',
    short_id: na.short_id || pa.short_id || '',
    nickname: na.nickname || pa.nickname || '',
    signature: na.signature || pa.signature || '',
    follower_count: hasNewFans ? na.follower_count : (hasPrevFans ? pa.follower_count : undefined),
    ip_location: na.ip_location || pa.ip_location || '',
    avatar_thumb: na.avatar_thumb || pa.avatar_thumb || null
  }, extra || {}), 'author');
}

function mergeVideoRecord(prev, incoming, extra) {
  const pv = prev || {};
  const nv = incoming || {};
  const pa = pv.author || {};
  const na = nv.author || {};
  const ps = pv.statistics || {};
  const ns = nv.statistics || {};
  const mergedAuthor = mergeAuthorRecord(pa, na);
  delete mergedAuthor._missing;
  delete mergedAuthor._complete;
  return markCompleteness(Object.assign({}, pv, nv, {
    desc: nv.desc || pv.desc || '',
    create_time: nv.create_time || pv.create_time || 0,
    play_uri: nv.play_uri || pv.play_uri || '',
    video_url: nv.video_url || pv.video_url || null,
    cover_url: nv.cover_url || pv.cover_url || null,
    cover_best: nv.cover_best || pv.cover_best || null,
    image_urls: (Array.isArray(nv.image_urls) && nv.image_urls.length) ? nv.image_urls : (pv.image_urls || []),
    music_url: nv.music_url || pv.music_url || '',
    music_title: nv.music_title || pv.music_title || '',
    author: mergedAuthor,
    statistics: Object.assign({}, ps, ns, {
      digg_count: ns.digg_count != null ? ns.digg_count : ps.digg_count,
      comment_count: ns.comment_count != null ? ns.comment_count : ps.comment_count,
      share_count: ns.share_count != null ? ns.share_count : ps.share_count,
      collect_count: ns.collect_count != null ? ns.collect_count : ps.collect_count,
      play_count: ns.play_count != null ? ns.play_count : ps.play_count
    })
  }, extra || {}), 'video');
}

async function getStore(key, def) {
  const o = await chrome.storage.local.get(key);
  return o[key] !== undefined ? o[key] : def;
}

async function setStore(key, val) {
  await chrome.storage.local.set({ [key]: val });
}

async function getSettings() {
  const s = await getStore(STORE_KEYS.SETTINGS, {});
  return Object.assign({}, DEFAULT_SETTINGS, s || {});
}

function resolveIngestBatchId(key, meta) {
  const BID0 = getActiveBatchId();
  if (BID0 === MANUAL_BATCH) return MANUAL_BATCH;
  if (state.activeBatchTabIds && state.activeBatchTabIds.size) {
    if (!meta || meta.tabId == null || !state.activeBatchTabIds.has(meta.tabId)) {
      return MANUAL_BATCH;
    }
  }
  if (state.activeBatchKeys && state.activeBatchKeys.size && !state.activeBatchKeys.has(key)) {
    // 搜索页附带发出的推荐/详情等接口记录归入 manual，避免混入当前批次
    return MANUAL_BATCH;
  }
  return BID0;
}

function ingest(key, payload, href, meta) {
  return withStorageLock(async () => {
    const now = Date.now();
    const BID = resolveIngestBatchId(key, meta);

    // 被动采集开关：非当前批次的数据仅在开启 passiveCollect 时入库
    if (BID === MANUAL_BATCH) {
      const s = await getSettings();
      if (!s.passiveCollect) return 0;
    }
    const countInBatch = BID !== MANUAL_BATCH;

    if (key === 'videoDetail' || key === 'feed' || key === 'userPost' || key === 'search' || key === 'searchV1' || key === 'mix') {
      const items = (payload && payload.items) || [];
      const users = (payload && payload.users) || [];
      if (!items.length && !users.length) return 0;

      const videos = await getStore(STORE_KEYS.VIDEOS, {});
      const authors = await getStore(STORE_KEYS.AUTHORS, {});
      let added = 0;
      let addedUsers = 0;

      for (const a of items) {
        if (!a || !a.aweme_id) continue;
        const vid = String(a.aweme_id);
        if (countInBatch) state.activeBatchVideoIds.add(vid);
        const isNew = !videos[vid];
        if (isNew) { added++; if (countInBatch) state.activeBatchCounter++; }

        const prev = videos[vid] || {};
        videos[vid] = mergeVideoRecord(prev, a, {
          _collectedAt: prev._collectedAt || now,
          _updatedAt: now,
          _source: key,
          _keyword: (meta && meta.keyword) || prev._keyword,
          // 保留首次采集的批次，便于历史溯源；批次归属同时通过 batch.videoIds 维护
          _batchId: prev._batchId || BID
        });

        // 顺便沉淀达人（视频里的 author 通常是精简版）
        if (a.author && a.author.sec_uid) {
          const su = String(a.author.sec_uid);
          const pa = authors[su] || {};
          if (countInBatch && state.activeBatch && state.activeBatch.type === 'video') {
            state.activeBatchAuthorIds.add(su);
          }
          authors[su] = mergeAuthorRecord(pa, a.author, {
            _collectedAt: pa._collectedAt || now,
            _updatedAt: now,
            _batchId: pa._batchId || BID
          });
        }
      }

      // 搜索结果里直接出现的用户（type=4，数据更完整）
      for (const u of users) {
        if (!u || !u.sec_uid) continue;
        const su = String(u.sec_uid);
        if (countInBatch) state.activeBatchAuthorIds.add(su);
        const prev = authors[su] || {};
        if (!prev._collectedAt) { addedUsers++; if (countInBatch) state.activeBatchCounter++; }
        authors[su] = mergeAuthorRecord(prev, u, {
          _collectedAt: prev._collectedAt || now,
          _updatedAt: now,
          _source: (meta && meta.source) || prev._source || key,
          _keyword: (meta && meta.keyword) || prev._keyword,
          _batchId: prev._batchId || BID
        });
      }

      await setStore(STORE_KEYS.VIDEOS, videos);
      await setStore(STORE_KEYS.AUTHORS, authors);

      if (added || addedUsers) {
        notify({
          type: 'DATA_UPDATED',
          kind: 'video',
          added,
          total: Object.keys(videos).length,
          authors: Object.keys(authors).length,
          batchId: BID,
          href
        });
      }
      return added;
    }

    if (key === 'userProfile') {
      const list = [];
      if (payload && payload.user && payload.user.sec_uid) list.push(payload.user);
      if (payload && Array.isArray(payload.users)) {
        for (const u of payload.users) {
          if (u && u.sec_uid) list.push(u);
        }
      }
      if (!list.length) return 0;
      const authors = await getStore(STORE_KEYS.AUTHORS, {});
      let added = 0;
      for (const u of list) {
        const su = String(u.sec_uid);
        const prev = authors[su] || {};
        if (countInBatch) state.activeBatchAuthorIds.add(su);
        if (!prev._collectedAt) { added++; if (countInBatch) state.activeBatchCounter++; }
        authors[su] = mergeAuthorRecord(prev, u, {
          _collectedAt: prev._collectedAt || now,
          _updatedAt: now,
          _source: 'userProfile',
          _batchId: prev._batchId || BID
        });
      }
      await setStore(STORE_KEYS.AUTHORS, authors);
      notify({ type: 'DATA_UPDATED', kind: 'author', added: added || list.length, total: Object.keys(authors).length, batchId: BID, href });
      return added || list.length;
    }

    if (key === 'commentList') {
      const items = (payload && payload.items) || [];
      if (!items.length) return 0;
      const comments = await getStore(STORE_KEYS.COMMENTS, {});
      let added = 0;
      for (const c of items) {
        if (!c || !c.cid) continue;
        const cid = String(c.cid);
        if (countInBatch) state.activeBatchCommentIds.add(cid);
        const prev = comments[cid] || {};
        if (!prev._collectedAt) { added++; if (countInBatch) state.activeBatchCounter++; }
        comments[cid] = Object.assign({}, prev, c, {
          _collectedAt: prev._collectedAt || now,
          _updatedAt: now,
          _batchId: prev._batchId || BID
        });
      }
      await setStore(STORE_KEYS.COMMENTS, comments);
      notify({ type: 'DATA_UPDATED', kind: 'comment', added, total: Object.keys(comments).length, batchId: BID, href });
      return added;
    }

    return 0;
  });
}

function commitKeywordResult(kind, list, keyword) {
  return withStorageLock(async () => {
    if (!list || !list.length) return 0;
    const now = Date.now();
    const BID = getActiveBatchId();
    const countInBatch = BID !== MANUAL_BATCH;

    if (kind === 'author') {
      const authors = await getStore(STORE_KEYS.AUTHORS, {});
      for (const u of list) {
        if (!u || !u.sec_uid) continue;
        const su = String(u.sec_uid);
        if (countInBatch) state.activeBatchAuthorIds.add(su);
        const prev = authors[su] || {};
        authors[su] = mergeAuthorRecord(prev, u, {
          _collectedAt: prev._collectedAt || now,
          _updatedAt: now,
          _source: 'search',
          _keyword: keyword,
          _batchId: prev._batchId || BID
        });
        if (countInBatch) state.activeBatchCounter++;
      }
      await setStore(STORE_KEYS.AUTHORS, authors);
      notify({ type: 'DATA_UPDATED', kind: 'author', added: list.length, total: Object.keys(authors).length, batchId: BID });
      return list.length;
    }

    const videos = await getStore(STORE_KEYS.VIDEOS, {});
    const authors = await getStore(STORE_KEYS.AUTHORS, {});
    for (const a of list) {
      if (!a || !a.aweme_id) continue;
      const vid = String(a.aweme_id);
      if (countInBatch) state.activeBatchVideoIds.add(vid);
      const prev = videos[vid] || {};
      videos[vid] = mergeVideoRecord(prev, a, {
        _collectedAt: prev._collectedAt || now,
        _updatedAt: now,
        _source: 'search',
        _keyword: keyword,
        _batchId: prev._batchId || BID
      });
      if (countInBatch) state.activeBatchCounter++;

      if (a.author && a.author.sec_uid) {
        const su = String(a.author.sec_uid);
        if (countInBatch) state.activeBatchAuthorIds.add(su);
        const pa = authors[su] || {};
        authors[su] = mergeAuthorRecord(pa, a.author, {
          _collectedAt: pa._collectedAt || now,
          _updatedAt: now,
          _batchId: pa._batchId || BID
        });
      }
    }
    await setStore(STORE_KEYS.VIDEOS, videos);
    await setStore(STORE_KEYS.AUTHORS, authors);
    notify({
      type: 'DATA_UPDATED',
      kind: 'video',
      added: list.length,
      total: Object.keys(videos).length,
      authors: Object.keys(authors).length,
      batchId: BID
    });
    return list.length;
  });
}

return {
  state,
  STORE_KEYS,
  DEFAULT_SETTINGS,
  MANUAL_BATCH,
  beginBatch,
  addBatchTab,
  getActiveBatchId,
  endBatch,
  markCompleteness,
  mergeAuthorRecord,
  mergeVideoRecord,
  withStorageLock,
  getStore,
  setStore,
  getSettings,
  ingest,
  commitKeywordResult
};
}
