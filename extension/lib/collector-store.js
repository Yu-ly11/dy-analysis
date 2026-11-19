// Data persistence and batch membership are independent of tab scheduling.
export function createCollectorStore({ chrome, notify }) {
const state={activeBatch:null,activeBatchCounter:0,activeBatchKeys:null,activeBatchVideoIds:new Set()};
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

function beginBatch(label, type, keyword, keys) {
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
  state.activeBatchKeys = (keys && keys.length) ? new Set(keys) : null;
  return state.activeBatch;
}

function getActiveBatchId() {
  return state.activeBatch ? state.activeBatch.id : MANUAL_BATCH;
}

async function endBatch(extraCount) {
  if (!state.activeBatch) return null;
  const b = state.activeBatch;
  const batches = await getStore(STORE_KEYS.BATCHES, []);
  batches.unshift({
    id: b.id,
    label: b.label,
    type: b.type,
    keyword: b.keyword,
    startedAt: b.startedAt,
    endedAt: Date.now(),
    count: extraCount !== undefined ? extraCount : state.activeBatchCounter,
    videoIds: Array.from(state.activeBatchVideoIds)
  });
  // 只保留最近 50 个批次
  await setStore(STORE_KEYS.BATCHES, batches.slice(0, 50));
  state.activeBatch = null;
  state.activeBatchCounter = 0;
  state.activeBatchKeys = null;
  state.activeBatchVideoIds = new Set();
  return b.id;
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

async function ingest(key, payload, href) {
  const now = Date.now();
  const BID0 = getActiveBatchId();
  let BID = BID0;

  // 被动采集开关：用户自己刷抖音时，页面数据默认不存，
  // 否则数字会莫名自己往上涨（用户会以为软件在偷偷采集）。
  if (BID0 === MANUAL_BATCH) {
    const s = await getSettings();
    if (!s.passiveCollect) return 0;
  } else if (state.activeBatchKeys && state.activeBatchKeys.size && !state.activeBatchKeys.has(key)) {
    // 「页面顺带」触发的数据：搜索页还会自己发推荐/详情请求，
    // 这些数据照样入库（不然用户想留也留不住），但**不算本批次** ——
    // 否则「本次采集」导出会混进一堆和关键词无关的视频。
    BID = MANUAL_BATCH;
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
      if (countInBatch) state.activeBatchVideoIds.add(String(a.aweme_id));
      const isNew = !videos[a.aweme_id];
      if (isNew) { added++; if (countInBatch) state.activeBatchCounter++; }

      const prev = videos[a.aweme_id] || {};
      const merged = Object.assign({}, prev, a, {
        _collectedAt: prev._collectedAt || now,
        _updatedAt: now,
        _source: key,
        // 保留首次采集的批次，便于「本次采集」回溯
        _batchId: prev._batchId || BID
      });
      videos[a.aweme_id] = markCompleteness(merged, 'video');

      // 顺便沉淀达人（视频里的 author 通常是精简版）
      if (a.author && a.author.sec_uid) {
        const pa = authors[a.author.sec_uid] || {};
        // 已有完整数据时不要被精简版覆盖
        const keepFans = pa.follower_count !== undefined && pa.follower_count !== null;
        const merged2 = Object.assign({}, pa, a.author, {
          follower_count: keepFans ? pa.follower_count : a.author.follower_count,
          signature: pa.signature || a.author.signature,
          _collectedAt: pa._collectedAt || now,
          _updatedAt: now,
          _batchId: pa._batchId || BID
        });
        authors[a.author.sec_uid] = markCompleteness(merged2, 'author');
      }
    }

    // 搜索结果里直接出现的用户（type=4，数据更完整）
    for (const u of users) {
      if (!u || !u.sec_uid) continue;
      const prev = authors[u.sec_uid] || {};
      if (!prev._collectedAt) { addedUsers++; if (countInBatch) state.activeBatchCounter++; }
      const merged = Object.assign({}, prev, u, {
        _collectedAt: prev._collectedAt || now,
        _updatedAt: now,
        _batchId: prev._batchId || BID
      });
      authors[u.sec_uid] = markCompleteness(merged, 'author');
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
    const u = payload && payload.user;
    if (!u || !u.sec_uid) return 0;
    const authors = await getStore(STORE_KEYS.AUTHORS, {});
    const prev = authors[u.sec_uid] || {};
    if (!prev._collectedAt) { if (countInBatch) state.activeBatchCounter++; }
    const merged = Object.assign({}, prev, u, {
      _collectedAt: prev._collectedAt || now,
      _updatedAt: now,
      _batchId: prev._batchId || BID
    });
    authors[u.sec_uid] = markCompleteness(merged, 'author');
    await setStore(STORE_KEYS.AUTHORS, authors);
    notify({ type: 'DATA_UPDATED', kind: 'author', added: 1, total: Object.keys(authors).length, batchId: BID, href });
    return 1;
  }

  if (key === 'commentList') {
    const items = (payload && payload.items) || [];
    if (!items.length) return 0;
    const comments = await getStore(STORE_KEYS.COMMENTS, {});
    let added = 0;
    for (const c of items) {
      if (!c || !c.cid) continue;
      const prev = comments[c.cid] || {};
      if (!prev._collectedAt) { added++; if (countInBatch) state.activeBatchCounter++; }
      comments[c.cid] = Object.assign({}, prev, c, {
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
}
return {state,STORE_KEYS,DEFAULT_SETTINGS,MANUAL_BATCH,beginBatch,getActiveBatchId,endBatch,markCompleteness,getStore,setStore,getSettings,ingest};
}
