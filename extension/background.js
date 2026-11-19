import { createCollectorStore } from './lib/collector-store.js';
/**
 * background.js —— Service Worker
 *
 * 职责：
 *   1. 接收 content.js 上报的数据，去重后存入 chrome.storage.local
 *   2. 批量采集调度：后台标签页打开目标 URL → 页面自己发请求 → hook 截获 → 关标签
 *   3. 与 UI（popup / 面板）通信
 *
 * ⚠️ 关键设计：绝不自己构造抖音 API 请求。
 * 抖音所有 aweme 接口都强制校验 a_bogus 签名（HAR 已证实），
 * 该签名由页面内的 webmssdk 生成，无法离线复刻。
 * 因此采集方式是「打开页面让页面自己请求」，本扩展只负责旁路截获。
 * 好处：零签名风险、走正常用户路径、风控无感。
 */

import { installWorkbenchSync } from './lib/workbench-sync.js';
const collector=createCollectorStore({chrome,notify});
const {STORE_KEYS,DEFAULT_SETTINGS,MANUAL_BATCH,beginBatch,getActiveBatchId,endBatch,markCompleteness,getStore,setStore,getSettings,ingest}=collector;


// ---------------- 工具 ----------------
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rand = (a, b) => Math.floor(a + Math.random() * (b - a));

// ---------------- Service Worker 保活 ----------------
// MV3 的 SW 空闲约 30 秒会被回收。批量采集动辄几分钟，
// 不保活会导致任务中途断开。这里用轻量 API 轮询重置空闲计时器。
let _keepAliveTimer = null;
let _activeTasks = 0;

function startKeepAlive() {
  _activeTasks++;
  if (_keepAliveTimer) return;
  _keepAliveTimer = setInterval(() => {
    // 任意一个 chrome API 调用都能重置 SW 的空闲计时器
    chrome.runtime.getPlatformInfo(() => {});
  }, 20000);
}

function stopKeepAlive() {
  _activeTasks = Math.max(0, _activeTasks - 1);
  if (_activeTasks > 0) return;
  if (_keepAliveTimer) {
    clearInterval(_keepAliveTimer);
    _keepAliveTimer = null;
  }
}

/**
 * 计算两条采集之间的等待时间。
 * 快速模式把间隔压到 800–1800ms，慢速（默认）走用户设置。
 */
function nextDelay(settings) {
  if (settings.fastMode) return rand(800, 1800);
  return rand(settings.minDelay, settings.maxDelay);
}

function notify(msg) {
  // 广播给所有打开的 UI
  chrome.runtime.sendMessage(msg).catch(() => {});
}

// ---------------- 批量采集引擎 ----------------
// 用一个 Map 记录正在等待数据的标签
const pendingTabs = new Map(); // tabId -> { resolve, key, needKeys, timer }

/**
 * 打开一个后台标签，等页面自己发出目标请求并被 hook 截获
 * @param {string} url
 * @param {string[]} needKeys 需要的接口类型，如 ['videoDetail']
 * @param {object} opts { timeout, scrollTimes, scrollDelay }
 */
async function openAndCapture(url, needKeys, opts, limitPerItem) {
  opts = opts || {};
  const settings = await getSettings();
  const timeout = opts.timeout || settings.pageTimeout;

  const tab = await chrome.tabs.create({ url, active: false });
  const result = { url, ok: false, data: null, error: null };

  try {
    const captured = await new Promise((resolve) => {
      let done = false;
      const collected = [];

      const timer = setTimeout(() => {
        if (done) return;
        done = true;
        pendingTabs.delete(tab.id);
        resolve(collected);
      }, timeout);

      pendingTabs.set(tab.id, {
        need: needKeys,
        onData: (key, payload) => {
          collected.push({ key, payload });
          if (done) return;
          // 只要命中任一需要的 key，就算成功
          if (needKeys.includes(key)) {
            done = true;
            clearTimeout(timer);
            pendingTabs.delete(tab.id);
            resolve(collected);
          }
        }
      });
    });

    if (captured.length) {
      result.ok = true;
      result.data = captured;
    }
  } catch (e) {
    result.error = String(e && e.message || e);
  } finally {
    // 关掉标签（延迟一点，避免打断正在进行的请求）
    try { await sleep(300); } catch (e) {}
    try { await chrome.tabs.remove(tab.id); } catch (e) {}
    pendingTabs.delete(tab.id);
  }

  return result;
}

/** 串行批量采集，带随机间隔 */
async function runBatch(urls, needKeys, onProgress, limitPerItem) {
  startKeepAlive();
  try {
    const settings = await getSettings();
    const results = [];

    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      if (onProgress) onProgress({ index: i, total: urls.length, url, phase: 'start' });

      const r = await openAndCapture(url, needKeys, settings, limitPerItem);
      results.push({ url, ok: r.ok, error: r.error });

      if (onProgress) onProgress({ index: i, total: urls.length, url, phase: 'done', ok: r.ok });

      if (i < urls.length - 1) {
        const d = nextDelay(settings);
        if (onProgress) onProgress({ index: i, total: urls.length, url, phase: 'wait', delay: d });
        await sleep(d);
      }
    }

    return results;
  } finally {
    stopKeepAlive();
  }
}

// ---------------- 关键词搜索采集 ----------------
// 对应原版「采集方式：关键词」+「采集数量」
// 原理：打开搜索页 → 页面自己发 search 请求 → hook 累积 → 循环滚动加载更多 → 达标停止

/** 构造搜索页 URL */
function buildSearchUrl(keyword, opts) {
  opts = opts || {};
  const kind = opts.kind || 'video';
  const searchType = kind === 'author' ? 'user' : 'video';
  const base = `https://www.douyin.com/search/${encodeURIComponent(keyword)}`;
  const q = new URLSearchParams();
  q.set('type', searchType);
  if (opts.sortType) q.set('sort_type', String(opts.sortType));          // 0综合 1最多赞 2最新
  if (opts.publishTime) q.set('publish_time', String(opts.publishTime)); // 0不限 1一天 7一周 180半年
  return base + '?' + q.toString();
}

/**
 * 采集单个关键词
 * @param {string} keyword
 * @param {object} opts { kind:'video'|'author', targetCount, sortType, publishTime, maxScrolls, totalTimeout }
 * @param {function} onProgress
 */
async function collectByKeyword(keyword, opts, onProgress) {
  opts = opts || {};
  const settings = await getSettings();
  const kind = opts.kind === 'author' ? 'author' : 'video';
  const targetCount = Math.max(1, Number(opts.targetCount) || 50);
  const maxScrolls = Number(opts.maxScrolls) || 40;
  const totalTimeout = Number(opts.totalTimeout) || 180000;  // 单关键词最多 3 分钟
  const scrollDelayMin = 1200;
  const scrollDelayMax = 2600;

  const url = buildSearchUrl(keyword, opts);
  const tab = await chrome.tabs.create({ url, active: !!settings.openInForeground });
  const collected = new Map();   // id -> record
  let lastHasMore = true;
  let stagnantRounds = 0;        // 连续无新增的轮数
  let responses = 0;             // 收到的接口响应次数（诊断用）

  // 注册持续累积模式
  pendingTabs.set(tab.id, {
    mode: 'keyword',
    need: ['search', 'searchV1'],
    onData: (key, payload) => {
      if (key !== 'search' && key !== 'searchV1') return;
      responses++;
      const list = kind === 'author'
        ? ((payload && payload.users) || [])
        : ((payload && payload.items) || []);
      let added = 0;
      for (const x of list) {
        const id = kind === 'author' ? x.sec_uid : x.aweme_id;
        if (id && !collected.has(id)) {
          collected.set(id, x);
          added++;
        }
      }
      if (payload && payload.has_more !== undefined) lastHasMore = !!payload.has_more;
      if (added === 0) stagnantRounds++; else stagnantRounds = 0;
      if (onProgress) onProgress({
        phase: 'progress', keyword, got: collected.size,
        target: targetCount, responses
      });
    }
  });

  const deadline = Date.now() + totalTimeout;
  let scrolls = 0;
  let error = null;

  try {
    // 等标签页加载完成（最多 10 秒），比固定 sleep 可靠
    await new Promise(resolve => {
      let done = false;
      const finish = () => { if (!done) { done = true; resolve(); } };
      const check = () => {
        if (done) return;
        chrome.tabs.get(tab.id, t => {
          if (chrome.runtime.lastError || !t) return finish();
          if (t.status === 'complete') return finish();
          setTimeout(check, 400);
        });
      };
      check();
      setTimeout(finish, 10000);
    });

    // 再给 SPA 一点时间渲染并发出首个搜索请求
    await sleep(3000);

    while (Date.now() < deadline) {
      if (collected.size >= targetCount) break;      // 达标
      if (scrolls >= maxScrolls) break;              // 滚动上限
      if (!lastHasMore && scrolls > 3) break;        // 页面说没有更多了
      // 前 6 轮不计入"停滞"，给页面加载留时间
      if (scrolls > 6 && stagnantRounds >= 10) break;

      scrolls++;
      let scrollInfo = null;
      try {
        scrollInfo = await chrome.tabs.sendMessage(tab.id, { type: 'SCROLL', dy: Math.floor(1800 + Math.random() * 1200) });
      } catch (e) {
        // content script 可能还没就绪，忽略
      }
      if (onProgress) onProgress({
        phase: 'scroll', keyword,
        got: collected.size, target: targetCount,
        scrolls, scrollInfo
      });
      await sleep(rand(scrollDelayMin, scrollDelayMax));
    }
  } catch (e) {
    error = String(e && e.message || e);
  } finally {
    try { await sleep(400); } catch (e) {}
    try { await chrome.tabs.remove(tab.id); } catch (e) {}
    pendingTabs.delete(tab.id);
  }

  const list = Array.from(collected.values()).slice(0, targetCount);

  // 入库
  if (list.length) {
    const now = Date.now();
    const BID = getActiveBatchId();
    if (kind === 'author') {
      const authors = await getStore(STORE_KEYS.AUTHORS, {});
      for (const u of list) {
        const prev = authors[u.sec_uid] || {};
        const merged = Object.assign({}, prev, u, {
          _collectedAt: prev._collectedAt || now,
          _updatedAt: now,
          _source: 'search',
          _keyword: keyword,
          _batchId: prev._batchId || BID
        });
        authors[u.sec_uid] = markCompleteness(merged, 'author');
        collector.state.activeBatchCounter++;
      }
      await setStore(STORE_KEYS.AUTHORS, authors);
    } else {
      const videos = await getStore(STORE_KEYS.VIDEOS, {});
      const authors = await getStore(STORE_KEYS.AUTHORS, {});
      for (const a of list) {
        collector.state.activeBatchVideoIds.add(String(a.aweme_id));
        const prev = videos[a.aweme_id] || {};
        const merged = Object.assign({}, prev, a, {
          _collectedAt: prev._collectedAt || now,
          _updatedAt: now,
          _source: 'search',
          _keyword: keyword,
          _batchId: prev._batchId || BID
        });
        videos[a.aweme_id] = markCompleteness(merged, 'video');
        collector.state.activeBatchCounter++;

        if (a.author && a.author.sec_uid) {
          const pa = authors[a.author.sec_uid] || {};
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
      await setStore(STORE_KEYS.VIDEOS, videos);
      await setStore(STORE_KEYS.AUTHORS, authors);
    }
  }

  return {
    keyword,
    kind,
    ok: list.length > 0,
    count: list.length,
    target: targetCount,
    scrolls,
    reached: list.length >= targetCount,
    responses,                                   // 诊断：收到几次接口响应
    reason: list.length === 0
      ? (responses === 0
          ? '页面没有返回可识别的数据（可能未登录、被风控，或该关键词无结果）'
          : '接口有响应但没解析出数据（可能页面改版）')
      : null,
    error
  };
}

/** 多关键词串行采集 */
async function runKeywordBatch(keywords, opts, onProgress) {
  startKeepAlive();
  // 一次用户点击 = 一个批次，导出时可只导这一批
  const batch = beginBatch(
    keywords.length === 1 ? keywords[0] : `${keywords[0]} 等 ${keywords.length} 个关键词`,
    opts.kind === 'author' ? 'author' : 'video',
    keywords.join(','),
    ['search', 'searchV1']   // 只有搜索结果算本批次，推荐/详情不算
  );
  try {
    const settings = await getSettings();
    const results = [];

    for (let i = 0; i < keywords.length; i++) {
      const kw = keywords[i];
      if (onProgress) onProgress({ phase: 'begin', index: i, total: keywords.length, keyword: kw });

      const r = await collectByKeyword(kw, opts, ev => {
        if (onProgress) onProgress(Object.assign({ index: i, total: keywords.length }, ev));
      });
      results.push(r);

      if (onProgress) onProgress({
        phase: 'done', index: i, total: keywords.length, keyword: kw,
        count: r.count, reason: r.reason, responses: r.responses
      });

      if (i < keywords.length - 1) {
        const d = nextDelay(settings);
        if (onProgress) onProgress({ phase: 'wait', index: i, total: keywords.length, delay: d });
        await sleep(d);
      }
    }

    return results;
  } finally {
    await endBatch(collector.state.activeBatchCounter);
    stopKeepAlive();
  }
}

// ---------------- 数据迁移 ----------------
// 老版本入库的数据没有 _batchId / _missing 字段：
//   - 没有 _batchId → 导出「本次采集」时会被误当成本次数据，统一标为 legacy
//   - 没有 _missing  → 粉丝数缺失会被当成 0 显示，这一步重新计算
// 幂等，每次 SW 启动跑一遍，用户无感。
async function migrateLegacyData() {
  try {
    const videos = await getStore(STORE_KEYS.VIDEOS, {});
    const authors = await getStore(STORE_KEYS.AUTHORS, {});
    const comments = await getStore(STORE_KEYS.COMMENTS, {});
    let touched = 0;

    for (const id of Object.keys(videos)) {
      const v = videos[id];
      if (!v) continue;
      if (!v._batchId) { v._batchId = 'legacy'; touched++; }
      if (!Array.isArray(v._missing)) { markCompleteness(v, 'video'); touched++; }
    }
    for (const id of Object.keys(authors)) {
      const a = authors[id];
      if (!a) continue;
      if (!a._batchId) { a._batchId = 'legacy'; touched++; }
      if (!Array.isArray(a._missing)) { markCompleteness(a, 'author'); touched++; }
    }
    for (const id of Object.keys(comments)) {
      const c = comments[id];
      if (!c) continue;
      if (!c._batchId) { c._batchId = 'legacy'; touched++; }
    }

    if (touched) {
      await setStore(STORE_KEYS.VIDEOS, videos);
      await setStore(STORE_KEYS.AUTHORS, authors);
      await setStore(STORE_KEYS.COMMENTS, comments);
      console.log('[DY] 迁移旧数据', touched, '处');
    }
  } catch (e) {
    console.warn('[DY] 迁移失败', e);
  }
}

migrateLegacyData();

// ---------------- 消息路由 ----------------
chrome.runtime.onInstalled.addListener(() => {
  console.log('[DY] installed v3');
  try {
    // 点扩展图标直接打开右侧侧边栏（常驻可操作），不再用 popup
    chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  } catch (e) {}
});

// 每次 SW 启动都设一遍，防止被重置
try {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
} catch (e) {}

// ---------------- 批量截图 ----------------
// captureVisibleTab 只能截「当前可见标签页」，所以必须前台打开、逐个截。
// 结果以 dataURL 存到 dy_shots，由 popup/面板打包成 ZIP 下载。
function waitTabComplete(tabId, timeout) {
  return new Promise(resolve => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    const check = () => {
      if (done) return;
      chrome.tabs.get(tabId, t => {
        if (chrome.runtime.lastError || !t) return finish();
        if (t.status === 'complete') return finish();
        setTimeout(check, 350);
      });
    };
    check();
    setTimeout(finish, timeout || 20000);
  });
}

async function captureBatch(targets, onProgress) {
  startKeepAlive();
  const shots = {};
  const settings = await getSettings();
  let ok = 0, fail = 0;

  try {
    for (let i = 0; i < targets.length; i++) {
      const { id, type } = targets[i];
      const url = type === 'author'
        ? `https://www.douyin.com/user/${id}`
        : `https://www.douyin.com/video/${id}`;

      if (onProgress) onProgress({ phase: 'open', index: i, total: targets.length, id });

      let tab = null;
      try {
        tab = await chrome.tabs.create({ url, active: true });
        await waitTabComplete(tab.id, 20000);
        // 等封面/首帧渲染
        await sleep(rand(2200, 3200));

        const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, {
          format: 'jpeg',
          quality: 82
        });

        if (dataUrl && dataUrl.startsWith('data:image')) {
          shots[id] = { id, type, dataUrl, ts: Date.now() };
          ok++;
        } else {
          fail++;
        }
      } catch (e) {
        fail++;
        if (onProgress) onProgress({ phase: 'error', index: i, id, error: String(e && e.message || e) });
      } finally {
        if (tab && tab.id != null) {
          try { await chrome.tabs.remove(tab.id); } catch (e) {}
        }
      }

      if (onProgress) onProgress({ phase: 'done', index: i, total: targets.length, id, ok, fail });

      if (i < targets.length - 1) {
        await sleep(nextDelay(settings));
      }
    }

    // 合并进已有截图
    const prev = await getStore('dy_shots', {});
    Object.assign(prev, shots);
    // 最多保留 500 张，防止撑爆
    const keys = Object.keys(prev);
    if (keys.length > 500) {
      keys.sort((a, b) => prev[a].ts - prev[b].ts);
      for (const k of keys.slice(0, keys.length - 500)) delete prev[k];
    }
    await setStore('dy_shots', prev);

    return { ok, fail, total: targets.length };
  } finally {
    stopKeepAlive();
  }
}

// ---------------- 数据更新（重采） ----------------
// 对已有数据重新打开页面采一遍，用新数据覆盖旧数据。
//
// 注意：必须开批次，否则这批数据会被当成「被动采集」，
// 在 passiveCollect 关闭（默认）时直接被 ingest 丢掉 —— 用户会看到「成功」但数据没更新。
async function updateExisting(type, ids, onProgress) {
  const urls = ids.map(id => type === 'author'
    ? `https://www.douyin.com/user/${id}`
    : `https://www.douyin.com/video/${id}`);

  const needKeys = type === 'author' ? ['userProfile'] : ['videoDetail'];
  beginBatch(`重采 ${ids.length} 条${type === 'author' ? '达人' : '视频'}`, type, '', needKeys);
  let results;
  try {
    results = await runBatch(urls, needKeys, onProgress);
  } finally {
    await endBatch(collector.state.activeBatchCounter);
  }
  return {
    ok: results.filter(r => r.ok).length,
    fail: results.filter(r => !r.ok).length,
    total: urls.length
  };
}

/**
 * 补全数据 —— 针对粉丝数/评论数为空的条目
 *
 * 为什么会有空值：抖音搜索结果返回的 author 是精简版，不含 follower_count；
 * statistics 有时也不含 comment_count。不是采集出错，是接口本身没给。
 *
 * 补全方式：
 *   1. 打开该视频详情页（或达人主页），页面会请求完整数据，旁路截获
 *   2. 视频的 author 若缺「抖音号 / 简介」，顺手把作者主页也采一次
 *      （同一作者只补一次，避免重复）
 */
async function enrichItems(type, ids, onProgress) {
  const settings = await getSettings();
  const total = ids.length;
  let ok = 0, fail = 0;
  const failed = [];
  const doneAuthors = new Set();

  // 同 updateExisting：必须开批次，否则补到的数据会被当成被动采集丢掉。
  // 视频补全过程中还会顺带采作者主页，所以两个接口都算本批次目标。
  const keys = type === 'author' ? ['userProfile'] : ['videoDetail', 'userProfile'];
  beginBatch(`补全 ${total} 条${type === 'author' ? '达人' : '视频'}`, type, '', keys);

  startKeepAlive();
  try {
    for (let i = 0; i < total; i++) {
      const id = ids[i];
      const url = type === 'author'
        ? `https://www.douyin.com/user/${id}`
        : `https://www.douyin.com/video/${id}`;

      if (onProgress) onProgress({ phase: 'start', index: i, total, id, url });

      const r = await openAndCapture(url, type === 'author' ? ['userProfile'] : ['videoDetail'], {
        timeout: settings.pageTimeout,
        scrollTimes: 2
      });

      if (r.ok) ok++; else { fail++; failed.push(id); }

      if (onProgress) onProgress({ phase: 'done', index: i, total, id, ok: r.ok, count: r.count });

      // 视频：作者若缺抖音号/简介，补采作者主页
      if (type === 'video') {
        try {
          const videos = await getStore(STORE_KEYS.VIDEOS, {});
          const v = videos[id];
          const su = v && v.author && v.author.sec_uid;
          const lackAuthor = su && (!v.author.unique_id || !v.author.signature);
          if (lackAuthor && !doneAuthors.has(su)) {
            doneAuthors.add(su);
            if (onProgress) onProgress({ phase: 'author', index: i, total, id: su });
            await sleep(rand(600, 1200));
            await openAndCapture(`https://www.douyin.com/user/${su}`, ['userProfile'], {
              timeout: settings.pageTimeout,
              scrollTimes: 1
            });
          }
        } catch (e) {
          // 补作者失败不影响主流程
        }
      }

      if (i < total - 1) {
        await sleep(nextDelay(settings));
      }
    }
  } finally {
    await endBatch(collector.state.activeBatchCounter);
    stopKeepAlive();
  }

  return { ok, fail, total, failed };
}

// ============================================================
//  P3 · 主动请求通道
//
//  设计要点（为什么不违反文件头那条「绝不自己构造请求」的红线）：
//    - 请求不是扩展发的，是「页面主世界」发的（content.js → injected.js）
//    - 因此 cookie / Referer / 同源 / webmssdk 的 a_bogus 签名全部天然成立
//    - 扩展只负责「告诉页面去请求哪个 URL」+「接住返回的数据」
//  这条通道让三件事成为可能：补全 play_uri、数据补全提速、评论翻页。
// ============================================================

const API_BASE = 'https://www.douyin.com';
const apiPending = new Map();   // rid -> {resolve, reject, timer, path, startedAt}
let apiSeq = 0;

/**
 * 抖音 Web 接口的公共参数。
 * 这些参数缺一个都可能返回空数据（aid / device_platform 是硬校验），
 * 所以照抄原版网页请求的固定组合，浏览器信息按实际环境填。
 */
function apiCommonParams() {
  const nav = (typeof navigator !== 'undefined' && navigator) ? navigator : {};
  const ua = nav.userAgent || '';
  const m = ua.match(/Edg\/(\d+)/) || ua.match(/Chrome\/(\d+)/) || [];
  const p = {
    aid: 6383,
    device_platform: 'webapp',
    channel: 'channel_pc_web',
    version_code: '170400',
    update_version_code: '170400',
    version_name: '17.4.0',
    pc_client_type: 1,
    support_dash: 1,
    support_h265: 1,
    platform: 'PC',
    cookie_enabled: true,
    browser_name: /Edg\//.test(ua) ? 'Edge' : 'Chrome',
    browser_version: m[1] || '130'
  };
  if (nav.language) p.browser_language = nav.language;
  if (nav.platform) p.browser_platform = nav.platform;
  if (nav.hardwareConcurrency) p.cpu_core_num = nav.hardwareConcurrency;
  return p;
}

function toQuery(params) {
  const out = [];
  for (const k of Object.keys(params || {})) {
    const v = params[k];
    if (v === undefined || v === null) continue;
    out.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
  }
  return out.join('&');
}

/** 找一个抖音标签页当「请求载体」。优先当前窗口的活动标签页。 */
async function findDouyinTab() {
  try {
    const act = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (act && act[0] && /douyin\.com/.test(act[0].url || '')) return act[0];
  } catch (e) {}
  try {
    const tabs = await chrome.tabs.query({ url: ['*://www.douyin.com/*', '*://*.douyin.com/*'] });
    if (tabs && tabs.length) return tabs[0];
  } catch (e) {}
  return null;
}

/**
 * 拿一个可用的「请求载体」标签页。
 *
 * 为什么需要载体：主动请求必须由抖音页面主世界发出（cookie + 签名都在页面里），
 * 扩展自己没有能力凭空伪造。
 *
 * 注意：**不需要**是这条视频的页面，任意抖音页面都行 ——
 * 具体拿哪条视频的评论，是靠 URL 参数 aweme_id 指定的。
 * 一个都没有时，自动后台开一个（复用当前浏览器的登录态），不用用户手动开。
 */
let carrierTabId = null;

async function ensureCarrierTab() {
  const existed = await findDouyinTab();
  if (existed) return existed;
  const created = await chrome.tabs.create({ url: API_BASE + '/', active: false });
  carrierTabId = created && created.id;
  return created;
}

/** 探测页面里注入脚本的版本（v 是协议版本号） */
function pingTab(tabId) {
  return new Promise(resolve => {
    try {
      chrome.tabs.sendMessage(tabId, { type: 'PING' }, (r) => {
        void chrome.runtime.lastError;
        resolve(r || null);
      });
    } catch (e) { resolve(null); }
  });
}

/**
 * 在页面主世界请求一个抖音接口，返回 classify() 之后的识别结果。
 * 返回结构：{ videos, users, comments, has_more, cursor, max_cursor, total }
 */
async function pageApi(path, params) {
  // 载体标签页：有就用现成的，没有就自动开一个（不需要是这条视频的页面）
  const tab = await ensureCarrierTab();
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('打不开抖音页面，请手动打开 www.douyin.com 后重试');
  }

  // 探一下页面里跑的注入脚本版本。
  // 为什么需要：扩展更新后，已经打开的抖音页面还跑着旧 content.js，
  // 新消息它不认识 → 请求石沉大海 → 用户干等 20 秒只看到「失败」。
  // 刚新建的标签页要给 content script 一点启动时间，所以这里带重试。
  let ping = null;
  for (let i = 0; i < 12; i++) {
    ping = await pingTab(tab.id);
    if (ping) break;
    await sleep(400);
  }
  if (!ping) {
    throw new Error('抖音页面没有响应：请刷新抖音页面（Ctrl+R）后再试');
  }
  if (!ping.v || ping.v < 3) {
    throw new Error('抖音页面里的脚本还是旧版：刷新一次页面（Ctrl+R）后再试');
  }

  const full = Object.assign({}, apiCommonParams(), params || {});
  const url = API_BASE + path + (path.indexOf('?') >= 0 ? '&' : '?') + toQuery(full);
  const rid = 'r' + (++apiSeq) + '_' + Date.now().toString(36);

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      apiPending.delete(rid);
      reject(new Error('请求超时（20s）'));
    }, 20000);
    apiPending.set(rid, { resolve, reject, timer, path, startedAt: Date.now() });

    try {
      chrome.tabs.sendMessage(tab.id, { type: 'API_FETCH', rid, url }, () => {
        const err = chrome.runtime.lastError;
        if (err) {
          apiPending.delete(rid);
          clearTimeout(timer);
          reject(new Error('注入脚本未就绪，请刷新抖音页面后重试'));
        }
      });
    } catch (e) {
      apiPending.delete(rid);
      clearTimeout(timer);
      reject(new Error(String(e && e.message || e)));
    }
  });
}

/** content.js 回传页面 fetch 结果 */
function resolveApiRes(msg) {
  const h = apiPending.get(msg.rid);
  if (!h) return;
  apiPending.delete(msg.rid);
  clearTimeout(h.timer);
  if (msg.ok) {
    h.resolve(Object.assign({ _ms: Date.now() - h.startedAt, _path: h.path }, msg.result || {}));
  } else {
    h.reject(new Error(msg.error || '页面请求失败'));
  }
}

const API = {
  detail: id => pageApi('/aweme/v1/web/aweme/detail/', { aweme_id: id }),
  profile: secUid => pageApi('/aweme/v1/web/user/profile/other/', {
    sec_uid: secUid,
    source: 'channel_pc_web',
    publish_video_strategy_type: 2,
    personal_center_strategy: 1
  }),
  comments: (awemeId, cursor) => pageApi('/aweme/v1/web/comment/list/', {
    aweme_id: awemeId, cursor: cursor || 0, count: 20, item_type: 0
  }),
  replies: (awemeId, cid, cursor) => pageApi('/aweme/v1/web/comment/list/reply/', {
    item_id: awemeId, comment_id: cid, cursor: cursor || 0, count: 20, item_type: 0
  })
};

// Sync remains opt-in. Refresh uses the existing signed page channel and never exports cookies.
installWorkbenchSync({
  refreshVideo: async id => {
    const response = await API.detail(id);
    const item = (response.videos || []).find(v => String(v.aweme_id) === String(id));
    if (!item) throw new Error('抖音详情接口没有返回目标视频，请刷新登录页面后重试');
    const videos = await getStore(STORE_KEYS.VIDEOS, {});
    const previous = videos[id] || {};
    const now = Date.now();
    const record = markCompleteness(Object.assign({}, previous, item, {
      author: Object.assign({}, previous.author || {}, item.author || {}),
      _batchId: previous._batchId || MANUAL_BATCH,
      _collectedAt: previous._collectedAt || now,
      _updatedAt: now,
      _source: 'videoDetail'
    }), 'video');
    videos[id] = record;
    await setStore(STORE_KEYS.VIDEOS, videos);
    notify({ type: 'DATA_UPDATED', kind: 'video', added: 0, total: Object.keys(videos).length });
    return record;
  }
});

// ============================================================
//  P1 · 媒体解析（无水印）
//
//  无水印的关键不是「换个 CDN」，而是换一种 URL 形态：
//    ✗ aweme.video.play_addr.url_list[0]   → 带抖音号水印的直链
//    ✓ aweme/v1/play/?video_id={play_addr.uri} → 无水印
//  所以采集层必须把 play_addr.uri 存下来（injected.js 已加 play_uri 字段）。
// ============================================================

function safeName(s, max) {
  // 只留中日韩 + 拉丁 + 数字 + - _ . 其余（emoji / 斜杠 / 冒号）全去掉，
  // 否则 chrome.downloads 会因非法文件名直接失败。
  const r = String(s == null ? '' : s).replace(/[^\w.\-\u4e00-\u9fff]/g, '');
  return (r || 'untitled').slice(0, max || 30);
}

function playUrlOf(uri) {
  return API_BASE + '/aweme/v1/play/?video_id=' + encodeURIComponent(uri);
}

/**
 * 把一条视频记录展开成待下载文件列表。
 * types: ['video'|'image'|'cover'|'music']，不传默认视频/图集
 */
function mediaOf(v, types) {
  const out = [];
  if (!v) return out;
  const want = t => !types || !types.length || types.indexOf(t) >= 0;
  const dir = safeName(v._keyword || (v.author && v.author.nickname) || '未分组', 20);
  const base = safeName(v.aweme_id, 24) + '_' + safeName(v.desc, 24);

  const imgs = (Array.isArray(v.image_urls) && v.image_urls.length) ? v.image_urls : null;
  const isImage = !!(v.is_image || imgs);

  if (isImage) {
    if (want('image')) {
      (imgs || []).forEach((u, i) => {
        out.push({ kind: 'image', filename: dir + '/' + base + '/' + base + '_' + (i + 1) + '.png', url: u });
      });
    }
  } else if (want('video')) {
    if (v.play_uri) {
      out.push({ kind: 'video', filename: dir + '/' + base + '/' + base + '.mp4', url: playUrlOf(v.play_uri) });
    } else if (v.video_url) {
      // 兜底：老数据没有 play_uri，只能下带水印直链，文件名标 _wm 提示用户
      out.push({ kind: 'video', filename: dir + '/' + base + '/' + base + '_wm.mp4', url: v.video_url, watermarked: true });
    }
  }

  const cover = v.cover_best || v.cover_url;
  if (want('cover') && cover) {
    out.push({ kind: 'cover', filename: dir + '/' + base + '/cover.png', url: cover });
  }
  if (want('music') && v.music_url) {
    out.push({ kind: 'music', filename: dir + '/' + base + '/music.mp3', url: v.music_url });
  }
  return out;
}

/**
 * 老数据缺 play_uri：用主动通道拉一次详情，把 play_uri / 图集地址 / 封面 / 音乐回写进库。
 * 回写之后这辈子都不用再补了。
 *
 * 图集也要走这里：老数据的 images 是原始的 url_list 结构，
 * 只有详情接口才能拿到每一张的可用地址。
 */
async function ensurePlayUri(v) {
  if (!v || !v.aweme_id) return v;
  if (v.play_uri || (Array.isArray(v.image_urls) && v.image_urls.length)) return v;

  const r = await API.detail(v.aweme_id);
  const item = (r.videos || [])[0];
  if (!item) return v;
  const hasSomething = item.play_uri || (item.image_urls && item.image_urls.length);
  if (!hasSomething) return v;

  const videos = await getStore(STORE_KEYS.VIDEOS, {});
  const cur = videos[v.aweme_id] || v;
  const merged = markCompleteness(Object.assign({}, cur, {
    play_uri: item.play_uri,
    image_urls: (item.image_urls && item.image_urls.length) ? item.image_urls : cur.image_urls,
    cover_best: item.cover_best || cur.cover_best,
    music_url: item.music_url || cur.music_url,
    is_image: item.is_image || cur.is_image,
    video_url: cur.video_url || item.video_url,
    _updatedAt: Date.now()
  }), 'video');
  videos[v.aweme_id] = merged;
  await setStore(STORE_KEYS.VIDEOS, videos);
  return merged;
}

// ---------------- 下载调度 ----------------

const dlJobs = new Map();            // downloadId -> {url, filename, tries}
const dlStats = { queued: 0, completed: 0, interrupted: 0, retried: 0, failed: 0, lastError: '' };

function enqueueDownload(file) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download({
      url: file.url,
      filename: file.filename,
      conflictAction: 'uniquify'   // 重名自动加 (1)，绝不覆盖用户已有文件
    }, (id) => {
      const err = chrome.runtime.lastError;
      if (err || typeof id !== 'number') {
        reject(new Error((err && err.message) || '下载入队失败'));
        return;
      }
      dlJobs.set(id, { url: file.url, filename: file.filename, tries: 0 });
      resolve(id);
    });
  });
}

/**
 * downloads.download() 成功只代表「已入队」，不代表文件下完了。
 * 真正结果看 onChanged：complete 才算成功，interrupted 重试一次。
 */
try {
  chrome.downloads.onChanged.addListener((delta) => {
    if (!delta || !delta.state) return;
    const job = dlJobs.get(delta.id);
    const st = delta.state.current;
    if (st === 'complete') {
      dlStats.completed++;
      dlJobs.delete(delta.id);
      return;
    }
    if (st === 'interrupted') {
      dlStats.interrupted++;
      if (job && job.tries < 1) {
        job.tries++;
        dlStats.retried++;
        try {
          chrome.downloads.download({ url: job.url, filename: job.filename, conflictAction: 'uniquify' });
        } catch (e) {}
        return;
      }
      dlStats.failed++;
      dlStats.lastError = (delta.error && delta.error.current) || '下载中断';
      dlJobs.delete(delta.id);
    }
  });
} catch (e) {}

/**
 * 批量下载
 * @param {string[]} ids 视频 ID 列表
 * @param {string[]} types 媒体类型
 * @param {Function} onProgress
 */
async function downloadMedia(ids, types, onProgress) {
  startKeepAlive();
  const settings = await getSettings();
  const videos = await getStore(STORE_KEYS.VIDEOS, {});
  const targets = (ids || []).map(id => videos[id]).filter(Boolean);
  const gap = Math.max(150, Number(settings.mediaDelay) || 400);

  let files = [];
  let skipped = 0;
  let backfilled = 0;
  let backfillFail = 0;

  try {
    // 阶段一：解析（顺带把老数据的 play_uri 补上）
    for (let i = 0; i < targets.length; i++) {
      let v = targets[i];
      // 缺下载地址就补一次详情（视频缺 play_uri，图集缺 image_urls，都算缺）
      const needBackfill = !v.play_uri && !(Array.isArray(v.image_urls) && v.image_urls.length);
      if (needBackfill) {
        try {
          const nv = await ensurePlayUri(v);
          if (nv && (nv.play_uri || (Array.isArray(nv.image_urls) && nv.image_urls.length))) { v = nv; backfilled++; }
          else backfillFail++;
        } catch (e) {
          backfillFail++;
        }
        await sleep(300 + Math.random() * 400);
      }
      const got = mediaOf(v, types);
      if (!got.length) skipped++;
      for (const f of got) files.push({ file: f, vid: v.aweme_id });
      if (onProgress) {
        onProgress({
          phase: 'prepare', index: i + 1, total: targets.length,
          files: files.length, skipped, backfilled
        });
      }
    }

    // 阶段二：逐个入队（必须串行 + 间隔，否则下载队列会打架）
    let ok = 0;
    let fail = 0;
    const failed = [];
    for (let i = 0; i < files.length; i++) {
      try {
        await enqueueDownload(files[i].file);
        ok++;
      } catch (e) {
        fail++;
        failed.push({
          id: files[i].vid,
          file: files[i].file.filename,
          error: String(e && e.message || e)
        });
      }
      if (onProgress) {
        onProgress({ phase: 'download', index: i + 1, total: files.length, ok, fail });
      }
      if (i < files.length - 1) await sleep(gap);
    }

    dlStats.queued += ok;
    dlStats.failed += fail;
    return {
      ok, fail, total: files.length, skipped, backfilled, backfillFail,
      failed: failed.slice(0, 50)
    };
  } finally {
    stopKeepAlive();
  }
}

// ============================================================
//  P4 · 评论采集（游标翻页 + 子评论）
//
//  策略照抄「够用即停」：
//    1. 先翻一级评论，到 limit 就停（一级评论量大，最快达标）
//    2. 一级不够，才对有回复的评论补子评论
//  这样避免为一个 300 回复的爆款评论把任务卡死。
// ============================================================

async function collectCommentsForVideo(awemeId, limit, onCount) {
  const settings = await getSettings();
  const gapMs = Math.max(300, Number(settings.commentInterval) || 1000);
  const gap = () => sleep(gapMs + rand(0, 400));

  // ---- 一级评论 ----
  let cursor = 0;
  let level1 = [];
  let hasMore = true;

  while (level1.length < limit && hasMore) {
    let page;
    try {
      page = await API.comments(awemeId, cursor);
    } catch (e) {
      // 首屏失败重试一次：网络抖动/瞬时风控很常见，直接判死会让用户以为功能坏了
      if (!level1.length) {
        await gap();
        page = await API.comments(awemeId, cursor);
      } else {
        throw e;
      }
    }
    const list = page.comments || [];
    if (!list.length) break;
    level1 = level1.concat(list);
    if (page.cursor !== undefined && page.cursor !== null) cursor = page.cursor;
    hasMore = !!page.has_more;
    if (onCount) onCount(Math.min(level1.length, limit));
    if (level1.length >= limit || !hasMore) break;
    await gap();
  }
  if (level1.length >= limit) return level1.slice(0, limit);
  if (!level1.length) return [];

  // ---- 子评论（一级不够才补）----
  const out = level1.slice();
  for (const c of level1) {
    if (out.length >= limit) break;
    const total = Number(c.reply_comment_total) || 0;
    if (!total) continue;
    const need = limit - out.length;
    try {
      let rc = 0;
      let seq = [];
      let rhas = true;
      while (seq.length < total && rhas && seq.length < need) {
        const page = await API.replies(awemeId, c.cid, rc);
        const list = page.comments || [];
        if (!list.length) break;
        seq = seq.concat(list);
        if (page.cursor !== undefined && page.cursor !== null) rc = page.cursor;
        rhas = !!page.has_more;
        if (seq.length >= total || !rhas || seq.length >= need) break;
        await gap();
      }
      for (const r of seq) {
        if (out.length >= limit) break;
        out.push(Object.assign({}, r, {
          reply_id: r.reply_id || c.cid,
          aweme_id: r.aweme_id || awemeId
        }));
      }
      if (onCount) onCount(out.length);
    } catch (e) {}
    await gap();
  }
  return out.slice(0, limit);
}

/**
 * 批量评论采集。所有评论走同一个批次入库，导出时「本次采集」就是这一批。
 *
 * 三种结果要分开算，不能混：
 *   saved  真采到并入库
 *   empty  接口正常返回但确实没有评论（很多视频就是 0 评论，这不是失败）
 *   fail   请求本身失败了（风控 / 通道没通 / 超时）
 */
async function runCommentBatch(ids, limit, onProgress) {
  startKeepAlive();
  const settings = await getSettings();
  const per = Math.max(1, Math.min(2000, Number(limit) || 100));
  const batch = beginBatch(`评论采集 ${ids.length} 条视频 × ${per}`, 'comment', '', ['commentList']);
  let saved = 0;
  let fail = 0;
  let empty = 0;
  const failed = [];
  const all = [];
  const videos = await getStore(STORE_KEYS.VIDEOS, {});

  try {
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i];
      const v = videos[id] || {};
      if (onProgress) {
        onProgress({ phase: 'video-start', index: i, total: ids.length, videoId: id, got: 0 });
      }
      try {
        const list = await collectCommentsForVideo(id, per, (n) => {
          if (onProgress) {
            onProgress({ phase: 'collect', index: i, total: ids.length, videoId: id, got: n });
          }
        });
        if (list && list.length) {
          all.push.apply(all, list);
          saved += list.length;
        } else {
          // 空 ≠ 失败：明确区分，避免「采到 0 条，1 条失败」这种让人一头雾水的提示
          empty++;
          const declared = v.statistics && v.statistics.comment_count;
          failed.push({
            id,
            empty: true,
            error: (declared === 0 || declared === undefined)
              ? '该视频本身没有评论'
              : `接口没返回评论（页面显示 ${declared} 条，可能被折叠/需登录）`
          });
        }
      } catch (e) {
        fail++;
        failed.push({ id, error: String(e && e.message || e) });
      }
      if (onProgress) {
        onProgress({ phase: 'video-done', index: i + 1, total: ids.length, saved, fail, empty });
      }
      if (i < ids.length - 1) await sleep(nextDelay(settings));
    }

    // 一次性入库：复用 ingest，自动带 _batchId / _collectedAt
    if (all.length) await ingest('commentList', { items: all }, 'api://comment');
  } finally {
    await endBatch(saved);
    stopKeepAlive();
  }

  return {
    saved, fail, empty,
    videos: ids.length,
    failed: failed.slice(0, 50),
    batchId: batch && batch.id
  };
}

// ---------------- 快捷键 ----------------
chrome.commands.onCommand.addListener(async (cmd) => {
  try {
    if (cmd === 'open-panel') {
      const win = await chrome.windows.getCurrent();
      await chrome.sidePanel.open({ windowId: win.id });
      return;
    }
    if (cmd === 'toggle-collect') {
      // 在当前抖音标签页上触发一次快速采集（采集当前页数据）
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
      const tab = tabs[0];
      if (!tab || !/douyin\.com/.test(tab.url || '')) {
        await chrome.tabs.create({ url: 'https://www.douyin.com' });
        return;
      }
      await chrome.tabs.reload(tab.id);
      return;
    }
  } catch (e) {
    console.warn('[DY] command failed', cmd, e);
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;
  // The imported synchronizer owns these asynchronous responses. A second
  // listener must not close its response channel with a false/undefined reply.
  if (msg.type.startsWith('WORKBENCH_')) return;

  // ---- 页面数据上报 ----
  if (msg.type === 'DY_DATA') {
    const tabId = sender && sender.tab && sender.tab.id;

    // 先喂给正在等待的采集任务
    if (tabId != null && pendingTabs.has(tabId)) {
      const h = pendingTabs.get(tabId);
      try { h.onData(msg.key, msg.payload); } catch (e) {}
    }

    // 入库（无论是否在任务中）
    ingest(msg.key, msg.payload, msg.href).then(() => {
      sendResponse({ ok: true });
    }).catch(e => {
      sendResponse({ ok: false, error: String(e) });
    });
    return true; // 异步
  }

  // ---- UI：关键词搜索采集 ----
  if (msg.type === 'KEYWORD_COLLECT') {
    (async () => {
      const keywords = (msg.keywords || []).map(s => String(s).trim()).filter(Boolean);
      if (!keywords.length) { sendResponse({ ok: false, error: '无有效关键词' }); return; }

      notify({
        type: 'KEYWORD_PROGRESS',
        taskId: msg.taskId,
        event: { phase: 'begin', index: 0, total: keywords.length, keyword: keywords[0] }
      });

      const results = await runKeywordBatch(
        keywords,
        {
          kind: msg.kind || 'video',
          targetCount: msg.targetCount,
          sortType: msg.sortType,
          publishTime: msg.publishTime
        },
        ev => notify({ type: 'KEYWORD_PROGRESS', taskId: msg.taskId, event: ev })
      );

      const got = results.reduce((s, r) => s + (r.count || 0), 0);
      notify({ type: 'KEYWORD_DONE', taskId: msg.taskId, total: keywords.length, got });
      sendResponse({ ok: true, results, got });
    })();
    return true;
  }

  // ---- 调试：记录页面实际请求过的接口 ----
  if (msg.type === 'DY_SEEN') {
    (async () => {
      try {
        const seen = await getStore('dy_seen', {});
        const p = msg.path || '';
        if (p) seen[p] = (seen[p] || 0) + 1;
        // 只保留最近 120 条，防止无限增长
        const keys = Object.keys(seen);
        if (keys.length > 120) {
          for (const k of keys.slice(0, keys.length - 120)) delete seen[k];
        }
        await setStore('dy_seen', seen);
      } catch (e) {}
      try { sendResponse({ ok: true }); } catch (e) {}
    })();
    return true;
  }

  // ---- UI：读统计（带本次批次） ----
  if (msg.type === 'GET_STATS') {
    (async () => {
      const videos = await getStore(STORE_KEYS.VIDEOS, {});
      const authors = await getStore(STORE_KEYS.AUTHORS, {});
      const comments = await getStore(STORE_KEYS.COMMENTS, {});
      const batches = await getStore(STORE_KEYS.BATCHES, []);
      const lastBatch = batches[0] || null;

      // 本次批次的数量
      let last = { videos: 0, authors: 0, comments: 0 };
      if (lastBatch) {
        last.videos = Object.values(videos).filter(x => x._batchId === lastBatch.id).length;
        last.authors = Object.values(authors).filter(x => x._batchId === lastBatch.id).length;
        last.comments = Object.values(comments).filter(x => x._batchId === lastBatch.id).length;
      }

      sendResponse({
        ok: true,
        videos: Object.keys(videos).length,
        authors: Object.keys(authors).length,
        comments: Object.keys(comments).length,
        lastBatch,
        last
      });
    })();
    return true;
  }

  // ---- UI：取数据（支持按批次过滤） ----
  if (msg.type === 'GET_DATA') {
    (async () => {
      const map = {
        video: STORE_KEYS.VIDEOS,
        author: STORE_KEYS.AUTHORS,
        comment: STORE_KEYS.COMMENTS
      };
      const key = map[msg.kind];
      if (!key) { sendResponse({ ok: false, error: '未知类型' }); return; }
      const obj = await getStore(key, {});
      let list = Object.values(obj);

      // scope: 'last' 只取最近一次采集批次  |  batchId 指定批次  |  不传 = 全部
      if (msg.scope === 'last') {
        const batches = await getStore(STORE_KEYS.BATCHES, []);
        const lastId = batches[0] && batches[0].id;
        if (lastId) list = list.filter(x => x._batchId === lastId);
      } else if (msg.batchId) {
        list = list.filter(x => x._batchId === msg.batchId);
      } else if (msg.includeManual === false) {
        list = list.filter(x => x._batchId !== MANUAL_BATCH);
      }

      if (msg.limit) list = list.slice(0, msg.limit);
      sendResponse({ ok: true, list });
    })();
    return true;
  }

  // ---- UI：批次列表 ----
  if (msg.type === 'GET_BATCHES') {
    (async () => {
      const batches = await getStore(STORE_KEYS.BATCHES, []);
      sendResponse({ ok: true, batches });
    })();
    return true;
  }

  // ---- UI：删除某批次的数据 ----
  if (msg.type === 'DELETE_BATCH') {
    (async () => {
      const bid = msg.batchId;
      if (!bid) { sendResponse({ ok: false, error: '缺少 batchId' }); return; }
      let removed = 0;
      for (const key of [STORE_KEYS.VIDEOS, STORE_KEYS.AUTHORS, STORE_KEYS.COMMENTS]) {
        const obj = await getStore(key, {});
        const next = {};
        for (const [k, v] of Object.entries(obj)) {
          if (v && v._batchId === bid) { removed++; continue; }
          next[k] = v;
        }
        await setStore(key, next);
      }
      const batches = (await getStore(STORE_KEYS.BATCHES, [])).filter(b => b.id !== bid);
      await setStore(STORE_KEYS.BATCHES, batches);
      sendResponse({ ok: true, removed, batches });
    })();
    return true;
  }

  // ---- UI：补全数据（对缺失粉丝数/评论数的条目重采） ----
  if (msg.type === 'ENRICH_DATA') {
    (async () => {
      const kind = msg.kind || 'video';
      const ids = msg.ids || [];
      if (!ids.length) { sendResponse({ ok: false, error: '未选择数据' }); return; }

      notify({ type: 'ENRICH_PROGRESS', taskId: msg.taskId, event: { phase: 'begin', total: ids.length } });
      const r = await enrichItems(kind, ids, ev => {
        notify({ type: 'ENRICH_PROGRESS', taskId: msg.taskId, event: ev });
      });
      notify({ type: 'ENRICH_DONE', taskId: msg.taskId, ok: r.ok, fail: r.fail, total: r.total });
      sendResponse({ ok: true, result: r, failed: r.failed || [] });
    })();
    return true;
  }

  // ---- UI：清空 ----
  if (msg.type === 'CLEAR') {
    (async () => {
      const map = { video: STORE_KEYS.VIDEOS, author: STORE_KEYS.AUTHORS, comment: STORE_KEYS.COMMENTS };
      if (msg.kind === 'all') {
        await chrome.storage.local.remove([STORE_KEYS.VIDEOS, STORE_KEYS.AUTHORS, STORE_KEYS.COMMENTS, STORE_KEYS.BATCHES]);
      } else if (map[msg.kind]) {
        await chrome.storage.local.remove(map[msg.kind]);
      }
      sendResponse({ ok: true });
    })();
    return true;
  }

  // ---- UI：按链接批量采集 ----
  if (msg.type === 'BATCH_COLLECT') {
    (async () => {
      const urls = msg.urls || [];
      if (!urls.length) { sendResponse({ ok: false, error: '无有效链接' }); return; }

      beginBatch(
        `链接采集 ${urls.length} 条`,
        msg.kind === 'author' ? 'author' : 'video',
        '',
        msg.needKeys || ['videoDetail']
      );
      notify({ type: 'BATCH_PROGRESS', taskId: msg.taskId, event: { index: 0, total: urls.length, phase: 'begin' } });

      let results;
      try {
        results = await runBatch(urls, msg.needKeys || ['videoDetail'], (ev) => {
          notify({ type: 'BATCH_PROGRESS', taskId: msg.taskId, event: ev });
        });
      } finally {
        await endBatch(collector.state.activeBatchCounter);
      }

      const okCount = results.filter(r => r.ok).length;
      notify({
        type: 'BATCH_DONE',
        taskId: msg.taskId,
        total: urls.length,
        ok: okCount,
        failed: urls.length - okCount
      });
      sendResponse({ ok: true, results });
    })();
    return true;
  }

  // ---- UI：测试单个链接 ----
  if (msg.type === 'COLLECT_ONE') {
    (async () => {
      const r = await openAndCapture(msg.url, msg.needKeys || ['videoDetail'], msg.opts);
      sendResponse({ ok: r.ok, error: r.error, count: r.data ? r.data.length : 0 });
    })();
    return true;
  }

  // ---- UI：批量截图 ----
  if (msg.type === 'CAPTURE_BATCH') {
    (async () => {
      const targets = msg.targets || [];
      if (!targets.length) { sendResponse({ ok: false, error: '无目标' }); return; }

      notify({ type: 'CAPTURE_PROGRESS', taskId: msg.taskId, event: { phase: 'begin', total: targets.length } });
      const r = await captureBatch(targets, ev => {
        notify({ type: 'CAPTURE_PROGRESS', taskId: msg.taskId, event: ev });
      });
      notify({ type: 'CAPTURE_DONE', taskId: msg.taskId, ok: r.ok, fail: r.fail, total: r.total });
      sendResponse({ ok: true, result: r });
    })();
    return true;
  }

  // ---- UI：读截图 ----
  if (msg.type === 'GET_SHOTS') {
    (async () => {
      const shots = await getStore('dy_shots', {});
      sendResponse({ ok: true, shots });
    })();
    return true;
  }
  if (msg.type === 'CLEAR_SHOTS') {
    (async () => {
      await chrome.storage.local.remove('dy_shots');
      sendResponse({ ok: true });
    })();
    return true;
  }

  // ---- UI：数据更新（重采覆盖） ----
  if (msg.type === 'UPDATE_DATA') {
    (async () => {
      const ids = msg.ids || [];
      if (!ids.length) { sendResponse({ ok: false, error: '未选择数据' }); return; }

      notify({ type: 'UPDATE_PROGRESS', taskId: msg.taskId, event: { phase: 'begin', total: ids.length } });
      const r = await updateExisting(msg.kind || 'video', ids, ev => {
        notify({ type: 'UPDATE_PROGRESS', taskId: msg.taskId, event: ev });
      });
      notify({ type: 'UPDATE_DONE', taskId: msg.taskId, ok: r.ok, fail: r.fail, total: r.total });
      sendResponse({ ok: true, result: r });
    })();
    return true;
  }

  // ---- P3：页面 fetch 结果回传 ----
  if (msg.type === 'DY_API_RES') {
    resolveApiRes(msg);
    try { sendResponse({ ok: true }); } catch (e) {}
    return true;
  }

  // ---- P3 自检：测一次主动请求通道 ----
  if (msg.type === 'API_PING') {
    (async () => {
      try {
        let id = msg.awemeId;
        if (!id) {
          const videos = await getStore(STORE_KEYS.VIDEOS, {});
          id = Object.keys(videos)[0];
        }
        if (!id) { sendResponse({ ok: false, error: '库里还没有视频，无法测试' }); return; }
        const t0 = Date.now();
        const r = await API.detail(id);
        const item = (r.videos || [])[0];
        sendResponse({
          ok: true,
          ms: Date.now() - t0,
          awemeId: id,
          hasPlayUri: !!(item && item.play_uri),
          playUri: (item && item.play_uri) || '',
          playUrl: (item && item.play_uri) ? playUrlOf(item.play_uri) : '',
          videos: (r.videos || []).length,
          comments: (r.comments || []).length
        });
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message || e) });
      }
    })();
    return true;
  }

  // ---- P1/P2：下载媒体（视频/图集/封面/音乐） ----
  if (msg.type === 'DOWNLOAD_MEDIA') {
    (async () => {
      let ids = msg.ids || [];
      try {
        if (msg.scope === 'all' || msg.scope === 'last') {
          const videos = await getStore(STORE_KEYS.VIDEOS, {});
          if (msg.scope === 'all') {
            ids = Object.keys(videos);
          } else {
            const batches = await getStore(STORE_KEYS.BATCHES, []);
            const lastId = batches[0] && batches[0].id;
            ids = Object.keys(videos).filter(k => lastId && videos[k] && videos[k]._batchId === lastId);
          }
        }
        if (!ids.length) { sendResponse({ ok: false, error: '没有可下载的数据' }); return; }

        const types = (msg.types && msg.types.length) ? msg.types : ['video', 'image'];
        notify({
          type: 'MEDIA_PROGRESS', taskId: msg.taskId,
          event: { phase: 'begin', total: ids.length }
        });

        const r = await downloadMedia(ids, types, ev => {
          notify({ type: 'MEDIA_PROGRESS', taskId: msg.taskId, event: ev });
        });

        notify({
          type: 'MEDIA_DONE', taskId: msg.taskId,
          ok: r.ok, fail: r.fail, total: r.total,
          skipped: r.skipped, backfilled: r.backfilled, watermarked: 0
        });
        sendResponse({ ok: true, result: r });
      } catch (e) {
        const err = String(e && e.message || e);
        notify({ type: 'MEDIA_DONE', taskId: msg.taskId, ok: 0, fail: 0, total: 0, error: err });
        sendResponse({ ok: false, error: err });
      }
    })();
    return true;
  }

  // ---- P4：批量导出评论 ----
  if (msg.type === 'COMMENT_COLLECT') {
    (async () => {
      const ids = msg.ids || [];
      if (!ids.length) { sendResponse({ ok: false, error: '没有选择视频' }); return; }
      const limit = Math.max(1, Math.min(2000, Number(msg.limit) || 100));

      notify({
        type: 'COMMENT_PROGRESS', taskId: msg.taskId,
        event: { phase: 'begin', total: ids.length, limit }
      });
      try {
        const r = await runCommentBatch(ids, limit, ev => {
          notify({ type: 'COMMENT_PROGRESS', taskId: msg.taskId, event: ev });
        });
        // 把前几条失败原因一起给 UI，用户不用猜
        const reasons = (r.failed || []).slice(0, 5).map(x => x.error).filter(Boolean);
        notify({
          type: 'COMMENT_DONE', taskId: msg.taskId,
          saved: r.saved, fail: r.fail, empty: r.empty, videos: r.videos,
          reasons: reasons
        });
        sendResponse({ ok: true, result: r });
      } catch (e) {
        const err = String(e && e.message || e);
        notify({ type: 'COMMENT_DONE', taskId: msg.taskId, saved: 0, fail: 0, empty: 0, videos: 0, error: err, reasons: [err] });
        sendResponse({ ok: false, error: err });
      }
    })();
    return true;
  }

  // ---- UI：设置 ----
  if (msg.type === 'GET_SETTINGS') {
    getSettings().then(s => sendResponse({ ok: true, settings: s }));
    return true;
  }
  if (msg.type === 'SET_SETTINGS') {
    (async () => {
      const cur = await getSettings();
      const next = Object.assign({}, cur, msg.settings || {});
      await setStore(STORE_KEYS.SETTINGS, next);
      sendResponse({ ok: true, settings: next });
    })();
    return true;
  }

  return false;
});
