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
const {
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
} = collector;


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

async function withKeepAlive(fn) {
  startKeepAlive();
  try {
    return await fn();
  } finally {
    stopKeepAlive();
  }
}

let _currentBatchTask = null;
async function runExclusiveBatchTask(taskName, fn) {
  if (_currentBatchTask) {
    throw new Error(`已有任务正在执行（${_currentBatchTask}），请等待完成后再试`);
  }
  _currentBatchTask = taskName;
  try {
    return await fn();
  } finally {
    _currentBatchTask = null;
  }
}

/**
 * 计算两条采集之间的等待时间。
 * 快速模式把间隔压到 800–1800ms，慢速（默认）走用户设置。
 */
function nextDelay(settings) {
  if (settings.fastMode) return rand(800, 1800);
  const min = Math.max(300, Number(settings.minDelay) || DEFAULT_SETTINGS.minDelay);
  const max = Math.max(min, Number(settings.maxDelay) || DEFAULT_SETTINGS.maxDelay);
  return rand(min, max);
}

function notify(msg) {
  // 广播给所有打开的 UI
  chrome.runtime.sendMessage(msg).catch(() => {});
}

function sendTopFrameMessage(tabId, msg) {
  return new Promise((resolve, reject) => {
    try {
      chrome.tabs.sendMessage(tabId, msg, { frameId: 0 }, (res) => {
        const err = chrome.runtime.lastError;
        if (err) reject(new Error(err.message));
        else resolve(res || null);
      });
    } catch (e) {
      reject(e);
    }
  });
}

// ---------------- 批量采集引擎 ----------------
// 用一个 Map 记录正在等待数据的标签
const pendingTabs = new Map(); // tabId -> { need, skipIngest, onData, onClose }
let carrierTabId = null;

try {
  if (chrome.tabs && chrome.tabs.onRemoved) {
    chrome.tabs.onRemoved.addListener((tabId) => {
      if (tabId === carrierTabId) carrierTabId = null;
      const entry = pendingTabs.get(tabId);
      if (entry && typeof entry.onClose === 'function') {
        try { entry.onClose(); } catch (e) {}
      }
    });
  }
} catch (e) {}

/**
 * 打开一个后台标签，等页面自己发出目标请求并被 hook 截获
 * @param {string} url
 * @param {string[]} needKeys 需要的接口类型，如 ['videoDetail']
 * @param {object} opts { timeout, scrollTimes, scrollDelay, active }
 */
async function openAndCapture(url, needKeys, opts) {
  opts = opts || {};
  const settings = await getSettings();
  const timeout = Math.max(3000, Number(opts.timeout) || settings.pageTimeout);
  const scrollTimes = Math.max(0, Number(opts.scrollTimes !== undefined ? opts.scrollTimes : settings.scrollTimes) || 0);
  const scrollDelay = Math.max(300, Number(opts.scrollDelay || settings.scrollDelay) || 1200);

  const tab = await chrome.tabs.create({ url, active: !!(opts.active !== undefined ? opts.active : settings.openInForeground) });
  addBatchTab(tab.id);
  const result = { url, ok: false, data: null, count: 0, error: null };

  try {
    let settled = false;
    let tabClosed = false;
    const collected = [];

    const capturePromise = new Promise((resolve) => {
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        pendingTabs.delete(tab.id);
        resolve(collected);
      };

      const timer = setTimeout(finish, timeout);

      pendingTabs.set(tab.id, {
        need: needKeys,
        onClose: () => {
          tabClosed = true;
          finish();
        },
        onData: (key, payload) => {
          if (!needKeys.includes(key)) return;
          collected.push({ key, payload });
          if (!settled) {
            finish();
          }
        }
      });
    });

    // 若页面加载完仍未触发目标接口，按配置进行轻量补滚以触发懒加载
    if (scrollTimes > 0) {
      (async () => {
        await waitTabComplete(tab.id, Math.min(timeout, 10000));
        await sleep(1200);
        for (let i = 0; i < scrollTimes; i++) {
          if (settled || tabClosed) break;
          try {
            await sendTopFrameMessage(tab.id, { type: 'SCROLL', dy: rand(900, 1500) });
          } catch (e) {}
          await sleep(scrollDelay);
        }
      })().catch(() => {});
    }

    const captured = await capturePromise;
    if (captured.length) {
      result.ok = true;
      result.data = captured;
      result.count = captured.length;
    } else if (tabClosed) {
      result.error = '页面被提前关闭';
    } else {
      result.error = '超时未捕获到目标数据';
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
async function runBatch(urls, needKeys, onProgress) {
  return withKeepAlive(async () => {
    const settings = await getSettings();
    const results = [];

    for (let i = 0; i < urls.length; i++) {
      const url = urls[i];
      if (onProgress) onProgress({ index: i, total: urls.length, url, phase: 'start' });

      const r = await openAndCapture(url, needKeys, settings);
      results.push({ url, ok: r.ok, error: r.error });

      if (onProgress) onProgress({ index: i, total: urls.length, url, phase: 'done', ok: r.ok });

      if (i < urls.length - 1) {
        const d = nextDelay(settings);
        if (onProgress) onProgress({ index: i, total: urls.length, url, phase: 'wait', delay: d });
        await sleep(d);
      }
    }

    return results;
  });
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
  const targetCount = Math.max(1, Math.min(500, Number(opts.targetCount) || 50));
  const maxScrolls = Math.max(1, Math.min(100, Number(opts.maxScrolls) || 40));
  const totalTimeout = Math.max(15000, Number(opts.totalTimeout) || 180000);
  const scrollDelayMin = Math.max(800, Number(settings.scrollDelay) || 1200);
  const scrollDelayMax = Math.max(scrollDelayMin + 600, scrollDelayMin + 1400);

  const url = buildSearchUrl(keyword, opts);
  const tab = await chrome.tabs.create({ url, active: !!settings.openInForeground });
  addBatchTab(tab.id);

  const collected = new Map();   // id -> record
  let lastHasMore = true;
  let idleRounds = 0;            // 连续无新增记录的滚动轮数（在主循环精确推进）
  let responses = 0;             // 收到的有效 search 接口响应次数
  let tabClosed = false;
  let stopReason = '';

  // 注册持续累积模式，并由 collectByKeyword 结束时统一截断入库（避免超额污染与双重写覆盖）
  pendingTabs.set(tab.id, {
    mode: 'keyword',
    skipIngest: true,
    need: ['search', 'searchV1'],
    onClose: () => {
      tabClosed = true;
    },
    onData: (key, payload) => {
      if (key !== 'search' && key !== 'searchV1') return;
      const list = kind === 'author'
        ? ((payload && payload.users) || [])
        : ((payload && payload.items) || []);
      if (!list.length) return;
      responses++;
      for (const x of list) {
        if (!x) continue;
        const id = kind === 'author' ? x.sec_uid : x.aweme_id;
        if (id && !collected.has(id)) {
          collected.set(id, x);
        }
      }
      // 仅根据带列表内容的真实搜索响应更新 has_more，避免联想词/推荐模块误把 lastHasMore 置为 false
      if (payload && payload.has_more !== undefined) lastHasMore = !!payload.has_more;
      if (onProgress) onProgress({
        phase: 'progress', keyword, got: collected.size,
        target: targetCount, responses
      });
    }
  });

  const deadline = Date.now() + totalTimeout;
  let scrolls = 0;
  let error = null;
  let lastScrollInfo = null;

  try {
    await waitTabComplete(tab.id, 10000);

    // 给 SPA 一点时间发出首个搜索请求（如果首屏很快已经到达或达标则提前结束等待）
    for (let w = 0; w < 10; w++) {
      if (tabClosed || collected.size >= targetCount) break;
      if (responses > 0 && w >= 4) break;
      await sleep(300);
    }

    while (Date.now() < deadline) {
      if (tabClosed) { stopReason = '搜索标签页已关闭'; break; }
      if (collected.size >= targetCount) { stopReason = '已达到目标条数'; break; }
      if (scrolls >= maxScrolls) { stopReason = '已达到最大滚动次数'; break; }
      if (!lastHasMore && idleRounds >= 2) { stopReason = '页面已无更多搜索结果'; break; }
      if (lastScrollInfo && lastScrollInfo.atBottom && idleRounds >= 3) {
        stopReason = '页面已滚动到底部且无新结果';
        break;
      }
      if (idleRounds >= 6) {
        stopReason = '连续多轮滚动未加载到新数据';
        break;
      }

      const prevCount = collected.size;
      scrolls++;
      try {
        lastScrollInfo = await sendTopFrameMessage(tab.id, {
          type: 'SCROLL',
          dy: Math.floor(1800 + Math.random() * 1200)
        });
      } catch (e) {
        lastScrollInfo = null;
      }

      if (onProgress) onProgress({
        phase: 'scroll', keyword,
        got: collected.size, target: targetCount,
        scrolls, scrollInfo: lastScrollInfo
      });

      const waitMs = rand(scrollDelayMin, scrollDelayMax);
      const step = 250;
      for (let elapsed = 0; elapsed < waitMs; elapsed += step) {
        if (tabClosed || collected.size >= targetCount) break;
        await sleep(Math.min(step, waitMs - elapsed));
      }

      if (collected.size > prevCount) {
        idleRounds = 0;
      } else {
        idleRounds++;
      }
    }
  } catch (e) {
    error = String(e && e.message || e);
  } finally {
    try { await sleep(350); } catch (e) {}
    try { await chrome.tabs.remove(tab.id); } catch (e) {}
    pendingTabs.delete(tab.id);
  }

  const list = Array.from(collected.values()).slice(0, targetCount);

  if (list.length) {
    await commitKeywordResult(kind, list, keyword);
  }

  let reason = null;
  if (list.length === 0) {
    reason = responses === 0
      ? '页面没有返回可识别的数据（可能未登录、被风控，或该关键词无结果）'
      : '接口有响应但没解析出数据（可能页面改版）';
  } else if (list.length < targetCount) {
    if (!settings.openInForeground && lastScrollInfo && lastScrollInfo.moved === 0 && collected.size <= 20) {
      reason = '仅拿到首屏数据（后台标签页可能被浏览器渲染节流，可在设置开启「前台打开标签页」重试）';
    } else {
      reason = stopReason || '当前筛选条件下可加载结果已全部采集';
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
    responses,
    reason,
    error
  };
}

/** 多关键词串行采集 */
async function runKeywordBatch(keywords, opts, onProgress) {
  return runExclusiveBatchTask('关键词采集', () => withKeepAlive(async () => {
    // 一次用户点击 = 一个批次，导出时可只导这一批
    beginBatch(
      keywords.length === 1 ? keywords[0] : `${keywords[0]} 等 ${keywords.length} 个关键词`,
      opts.kind === 'author' ? 'author' : 'video',
      keywords.join(','),
      ['search', 'searchV1']   // 只有搜索结果算本批次，推荐/详情不算
    );
    let totalGot = 0;
    try {
      const settings = await getSettings();
      const results = [];

      for (let i = 0; i < keywords.length; i++) {
        const kw = keywords[i];
        if (onProgress) onProgress({ phase: 'begin', index: i, total: keywords.length, keyword: kw });

        const r = await collectByKeyword(kw, opts, ev => {
          if (onProgress) onProgress(Object.assign({ index: i, total: keywords.length }, ev));
        });
        totalGot += r.count || 0;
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
      await endBatch(totalGot);
    }
  }));
}

// ---------------- 数据迁移 ----------------
// 老版本入库的数据没有 _batchId / _missing 字段：
//   - 没有 _batchId → 导出「本次采集」时会被误当成本次数据，统一标为 legacy
//   - 没有 _missing  → 粉丝数缺失会被当成 0 显示，这一步重新计算
// 幂等，放入存储串行锁队列首棒执行，避免与启动后紧随而来的读写/删除并发覆盖。
function migrateLegacyData() {
  return withStorageLock(async () => {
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
  });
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
  return withKeepAlive(async () => {
    const shots = {};
    const settings = await getSettings();
    let ok = 0, fail = 0;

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

        // 截图前确保目标标签页仍处于前台激活态，避免期间用户切页导致截错画面
        const currentTab = await chrome.tabs.get(tab.id).catch(() => null);
        if (!currentTab) throw new Error('截图标签页已关闭');
        if (!currentTab.active) {
          await chrome.tabs.update(tab.id, { active: true });
          await sleep(250);
        }

        const dataUrl = await chrome.tabs.captureVisibleTab(currentTab.windowId, {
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

    // 合并进已有截图（走串行锁防竞态）
    await withStorageLock(async () => {
      const prev = await getStore('dy_shots', {});
      Object.assign(prev, shots);
      const keys = Object.keys(prev);
      if (keys.length > 500) {
        keys.sort((a, b) => (prev[a].ts || 0) - (prev[b].ts || 0));
        for (const k of keys.slice(0, keys.length - 500)) delete prev[k];
      }
      await setStore('dy_shots', prev);
    });

    return { ok, fail, total: targets.length };
  });
}

// ---------------- 数据更新（重采） ----------------
// 对已有数据重新打开页面采一遍，用新数据覆盖旧数据。
//
// 注意：必须开批次，否则这批数据会被当成「被动采集」，
// 在 passiveCollect 关闭（默认）时直接被 ingest 丢掉 —— 用户会看到「成功」但数据没更新。
async function updateExisting(type, ids, onProgress) {
  return runExclusiveBatchTask('重采更新', async () => {
    const urls = ids.map(id => type === 'author'
      ? `https://www.douyin.com/user/${id}`
      : `https://www.douyin.com/video/${id}`);

    const needKeys = type === 'author' ? ['userProfile'] : ['videoDetail'];
    beginBatch(`重采 ${ids.length} 条${type === 'author' ? '达人' : '视频'}`, type, '', needKeys);
    let results;
    try {
      results = await runBatch(urls, needKeys, onProgress);
    } finally {
      await endBatch();
    }
    return {
      ok: results.filter(r => r.ok).length,
      fail: results.filter(r => !r.ok).length,
      total: urls.length
    };
  });
}

/**
 * 补全数据 —— 针对粉丝数/评论数为空的条目
 */
async function enrichItems(type, ids, onProgress) {
  return runExclusiveBatchTask('数据补全', () => withKeepAlive(async () => {
    const settings = await getSettings();
    const total = ids.length;
    let ok = 0, fail = 0;
    const failed = [];
    const doneAuthors = new Set();

    const keys = type === 'author' ? ['userProfile'] : ['videoDetail', 'userProfile'];
    beginBatch(`补全 ${total} 条${type === 'author' ? '达人' : '视频'}`, type, '', keys);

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

        // 视频：作者若缺抖音号/简介/粉丝数，补采作者主页
        if (type === 'video') {
          try {
            const videos = await getStore(STORE_KEYS.VIDEOS, {});
            const v = videos[id];
            const su = v && v.author && v.author.sec_uid;
            const lackAuthor = su && (!v.author.unique_id || !v.author.signature || v.author.follower_count === undefined || v.author.follower_count === null);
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
      await endBatch();
    }

    return { ok, fail, total, failed };
  }));
}

// ============================================================
//  P3 · 主动请求通道
// ============================================================

const API_BASE = 'https://www.douyin.com';
const apiPending = new Map();   // rid -> {resolve, reject, timer, path, startedAt}
let apiSeq = 0;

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

let carrierCreatingPromise = null;

async function ensureCarrierTab() {
  if (carrierTabId != null) {
    try {
      const t = await chrome.tabs.get(carrierTabId);
      if (t && /douyin\.com/.test(t.url || '')) return t;
    } catch (e) {
      carrierTabId = null;
    }
  }
  const existed = await findDouyinTab();
  if (existed) return existed;

  if (!carrierCreatingPromise) {
    carrierCreatingPromise = (async () => {
      const created = await chrome.tabs.create({ url: API_BASE + '/', active: false });
      carrierTabId = created && created.id;
      if (created && typeof created.id === 'number') {
        await waitTabComplete(created.id, 15000);
      }
      return created;
    })().finally(() => {
      carrierCreatingPromise = null;
    });
  }
  return carrierCreatingPromise;
}

/** 探测页面里注入脚本的版本（v 是协议版本号） */
function pingTab(tabId) {
  return new Promise(resolve => {
    try {
      chrome.tabs.sendMessage(tabId, { type: 'PING' }, { frameId: 0 }, (r) => {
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
  const tab = await ensureCarrierTab();
  if (!tab || typeof tab.id !== 'number') {
    throw new Error('打不开抖音页面，请手动打开 www.douyin.com 后重试');
  }

  let ping = null;
  for (let i = 0; i < 15; i++) {
    ping = await pingTab(tab.id);
    if (ping && (ping.injectedReady !== false || i >= 4)) break;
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
      chrome.tabs.sendMessage(tab.id, { type: 'API_FETCH', rid, url }, { frameId: 0 }, () => {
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
    return withStorageLock(async () => {
      const videos = await getStore(STORE_KEYS.VIDEOS, {});
      const previous = videos[id] || {};
      const now = Date.now();
      const record = mergeVideoRecord(previous, item, {
        _batchId: previous._batchId || MANUAL_BATCH,
        _collectedAt: previous._collectedAt || now,
        _updatedAt: now,
        _source: 'videoDetail'
      });
      videos[id] = record;
      await setStore(STORE_KEYS.VIDEOS, videos);
      notify({ type: 'DATA_UPDATED', kind: 'video', added: 0, total: Object.keys(videos).length });
      return record;
    });
  }
});

// ============================================================
//  P1 · 媒体解析（无水印）
// ============================================================

function safeName(s, max) {
  const r = String(s == null ? '' : s)
    .replace(/[^\w.\-\u4e00-\u9fff]/g, '')
    .replace(/^\.+|\.+$/g, '');
  const clean = (r === '.' || r === '..') ? '' : r;
  return (clean || 'untitled').slice(0, max || 30);
}

function playUrlOf(uri) {
  return API_BASE + '/aweme/v1/play/?video_id=' + encodeURIComponent(uri);
}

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

async function ensurePlayUri(v) {
  if (!v || !v.aweme_id) return v;
  if (v.play_uri || (Array.isArray(v.image_urls) && v.image_urls.length)) return v;

  const r = await API.detail(v.aweme_id);
  const item = (r.videos || [])[0];
  if (!item) return v;
  const hasSomething = item.play_uri || (item.image_urls && item.image_urls.length);
  if (!hasSomething) return v;

  return withStorageLock(async () => {
    const videos = await getStore(STORE_KEYS.VIDEOS, {});
    const cur = videos[v.aweme_id] || v;
    const merged = mergeVideoRecord(cur, {
      play_uri: item.play_uri,
      image_urls: (item.image_urls && item.image_urls.length) ? item.image_urls : cur.image_urls,
      cover_best: item.cover_best || cur.cover_best,
      music_url: item.music_url || cur.music_url,
      is_image: item.is_image || cur.is_image,
      video_url: cur.video_url || item.video_url
    }, {
      _updatedAt: Date.now()
    });
    videos[v.aweme_id] = merged;
    await setStore(STORE_KEYS.VIDEOS, videos);
    return merged;
  });
}

// ---------------- 下载调度 ----------------

const dlJobs = new Map();            // downloadId -> {url, filename, tries}
const dlStats = { queued: 0, completed: 0, interrupted: 0, retried: 0, failed: 0, lastError: '' };

function enqueueDownload(file, tries = 0) {
  return new Promise((resolve, reject) => {
    chrome.downloads.download({
      url: file.url,
      filename: file.filename,
      conflictAction: 'uniquify'
    }, (id) => {
      const err = chrome.runtime.lastError;
      if (err || typeof id !== 'number') {
        reject(new Error((err && err.message) || '下载入队失败'));
        return;
      }
      dlJobs.set(id, { url: file.url, filename: file.filename, tries });
      resolve(id);
    });
  });
}

try {
  chrome.downloads.onChanged.addListener((delta) => {
    if (!delta || !delta.state) return;
    // 只统计和跟踪本扩展自己创建的下载任务，不污染其他浏览器下载
    const job = dlJobs.get(delta.id);
    if (!job) return;
    const st = delta.state.current;
    if (st === 'complete') {
      dlStats.completed++;
      dlJobs.delete(delta.id);
      return;
    }
    if (st === 'interrupted') {
      dlStats.interrupted++;
      dlJobs.delete(delta.id);
      if (job.tries < 1) {
        dlStats.retried++;
        enqueueDownload(job, job.tries + 1).catch(err => {
          dlStats.failed++;
          dlStats.lastError = String(err && err.message || '下载重试入队失败');
        });
        return;
      }
      dlStats.failed++;
      dlStats.lastError = (delta.error && delta.error.current) || '下载中断';
    }
  });
} catch (e) {}

async function downloadMedia(ids, types, onProgress) {
  return withKeepAlive(async () => {
    const settings = await getSettings();
    const videos = await getStore(STORE_KEYS.VIDEOS, {});
    const targets = (ids || []).map(id => videos[id]).filter(Boolean);
    const gap = Math.max(150, Number(settings.mediaDelay) || 400);

    let files = [];
    let skipped = 0;
    let backfilled = 0;
    let backfillFail = 0;

    for (let i = 0; i < targets.length; i++) {
      let v = targets[i];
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
    const watermarked = files.filter(f => f.file && f.file.watermarked).length;
    return {
      ok, fail, total: files.length, skipped, backfilled, backfillFail, watermarked,
      failed: failed.slice(0, 50)
    };
  });
}

// ============================================================
//  P4 · 评论采集（游标翻页 + 子评论）
// ============================================================

async function collectCommentsForVideo(awemeId, limit, onCount) {
  const settings = await getSettings();
  const gapMs = Math.max(300, Number(settings.commentInterval) || 1000);
  const gap = () => sleep(gapMs + rand(0, 400));

  let cursor = 0;
  const seen = new Map();
  let level1 = [];
  let hasMore = true;

  while (level1.length < limit && hasMore) {
    let page;
    try {
      page = await API.comments(awemeId, cursor);
    } catch (e) {
      if (!level1.length) {
        await gap();
        page = await API.comments(awemeId, cursor);
      } else {
        throw e;
      }
    }
    const list = page.comments || [];
    if (!list.length) break;
    let addedPage = 0;
    for (const c of list) {
      if (!c || !c.cid) continue;
      const cid = String(c.cid);
      if (!seen.has(cid)) {
        seen.set(cid, c);
        level1.push(c);
        addedPage++;
      }
    }
    const prevCursor = cursor;
    if (page.cursor !== undefined && page.cursor !== null) cursor = page.cursor;
    hasMore = !!page.has_more;
    if (onCount) onCount(Math.min(level1.length, limit));
    if (level1.length >= limit || !hasMore || (addedPage === 0 && cursor === prevCursor)) break;
    await gap();
  }
  if (level1.length >= limit) return level1.slice(0, limit);
  if (!level1.length) return [];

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
        let addedReply = 0;
        for (const r of list) {
          if (!r || !r.cid) continue;
          const rcid = String(r.cid);
          if (!seen.has(rcid)) {
            seen.set(rcid, r);
            seq.push(r);
            addedReply++;
          }
        }
        const prevRc = rc;
        if (page.cursor !== undefined && page.cursor !== null) rc = page.cursor;
        rhas = !!page.has_more;
        if (seq.length >= total || !rhas || seq.length >= need || (addedReply === 0 && rc === prevRc)) break;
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

async function runCommentBatch(ids, limit, onProgress) {
  return runExclusiveBatchTask('评论采集', () => withKeepAlive(async () => {
    const settings = await getSettings();
    const per = Math.max(1, Math.min(2000, Number(limit) || 100));
    const batch = beginBatch(`评论采集 ${ids.length} 条视频 × ${per}`, 'comment', '', ['commentList']);
    let saved = 0;
    let fail = 0;
    let empty = 0;
    const failed = [];
    const allMap = new Map();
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
            for (const item of list) {
              if (item && item.cid && !allMap.has(String(item.cid))) {
                allMap.set(String(item.cid), item);
              }
            }
            saved = allMap.size;
          } else {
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

      const deduped = Array.from(allMap.values());
      saved = deduped.length;
      if (deduped.length) await ingest('commentList', { items: deduped }, 'api://comment');
    } finally {
      await endBatch(saved);
    }

    return {
      saved, fail, empty,
      videos: ids.length,
      failed: failed.slice(0, 50),
      batchId: batch && batch.id
    };
  }));
}

// ---------------- 批次过滤辅助 ----------------
function filterByBatch(kind, items, batch) {
  if (!batch) return [];
  const bid = batch.id;
  if (kind === 'video') {
    const idSet = (Array.isArray(batch.videoIds) && batch.videoIds.length)
      ? new Set(batch.videoIds.map(String))
      : null;
    return items.filter(x => x && ((idSet && idSet.has(String(x.aweme_id))) || x._batchId === bid));
  }
  if (kind === 'author') {
    const idSet = (Array.isArray(batch.authorIds) && batch.authorIds.length)
      ? new Set(batch.authorIds.map(String))
      : null;
    return items.filter(x => x && ((idSet && idSet.has(String(x.sec_uid))) || x._batchId === bid));
  }
  if (kind === 'comment') {
    const idSet = (Array.isArray(batch.commentIds) && batch.commentIds.length)
      ? new Set(batch.commentIds.map(String))
      : null;
    return items.filter(x => x && ((idSet && idSet.has(String(x.cid))) || x._batchId === bid));
  }
  return items.filter(x => x && x._batchId === bid);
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
  // The imported synchronizer owns these asynchronous responses.
  if (msg.type.startsWith('WORKBENCH_')) return;

  // ---- 页面数据上报 ----
  if (msg.type === 'DY_DATA') {
    const tabId = sender && sender.tab && sender.tab.id;
    let handledByExclusiveTask = false;

    if (tabId != null && pendingTabs.has(tabId)) {
      const h = pendingTabs.get(tabId);
      if (h.skipIngest && (!h.need || h.need.includes(msg.key))) {
        handledByExclusiveTask = true;
      }
      try { h.onData(msg.key, msg.payload); } catch (e) {}
    }

    if (handledByExclusiveTask) {
      sendResponse({ ok: true, deferred: true });
      return true;
    }

    ingest(msg.key, msg.payload, msg.href, { tabId }).then(() => {
      sendResponse({ ok: true });
    }).catch(e => {
      sendResponse({ ok: false, error: String(e && e.message || e) });
    });
    return true;
  }

  // ---- UI：关键词搜索采集 ----
  if (msg.type === 'KEYWORD_COLLECT') {
    (async () => {
      try {
        const keywords = (msg.keywords || []).map(s => String(s).trim()).filter(Boolean)
          .filter((v, i, arr) => arr.indexOf(v) === i);
        if (!keywords.length) { sendResponse({ ok: false, error: '无有效关键词' }); return; }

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
        notify({ type: 'KEYWORD_DONE', taskId: msg.taskId, total: keywords.length, got, results });
        sendResponse({ ok: true, results, got });
      } catch (e) {
        const err = String(e && e.message || e);
        notify({ type: 'KEYWORD_DONE', taskId: msg.taskId, total: 0, got: 0, error: err });
        sendResponse({ ok: false, error: err });
      }
    })();
    return true;
  }

  // ---- 调试：记录页面实际请求过的接口 ----
  if (msg.type === 'DY_SEEN') {
    withStorageLock(async () => {
      try {
        const seen = await getStore('dy_seen', {});
        const p = msg.path || '';
        if (p) seen[p] = (seen[p] || 0) + 1;
        const keys = Object.keys(seen);
        if (keys.length > 120) {
          for (const k of keys.slice(0, keys.length - 120)) delete seen[k];
        }
        await setStore('dy_seen', seen);
      } catch (e) {}
      try { sendResponse({ ok: true }); } catch (e) {}
    });
    return true;
  }

  // ---- UI：读统计（带本次批次） ----
  if (msg.type === 'GET_STATS') {
    withStorageLock(async () => {
      const videos = await getStore(STORE_KEYS.VIDEOS, {});
      const authors = await getStore(STORE_KEYS.AUTHORS, {});
      const comments = await getStore(STORE_KEYS.COMMENTS, {});
      const batches = await getStore(STORE_KEYS.BATCHES, []);
      const lastBatch = batches[0] || null;

      const last = lastBatch ? {
        videos: filterByBatch('video', Object.values(videos), lastBatch).length,
        authors: filterByBatch('author', Object.values(authors), lastBatch).length,
        comments: filterByBatch('comment', Object.values(comments), lastBatch).length
      } : { videos: 0, authors: 0, comments: 0 };

      sendResponse({
        ok: true,
        videos: Object.keys(videos).length,
        authors: Object.keys(authors).length,
        comments: Object.keys(comments).length,
        lastBatch,
        last
      });
    }).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  // ---- UI：取数据（支持按批次过滤） ----
  if (msg.type === 'GET_DATA') {
    withStorageLock(async () => {
      const map = {
        video: STORE_KEYS.VIDEOS,
        author: STORE_KEYS.AUTHORS,
        comment: STORE_KEYS.COMMENTS
      };
      const key = map[msg.kind];
      if (!key) { sendResponse({ ok: false, error: '未知类型' }); return; }
      const obj = await getStore(key, {});
      let list = Object.values(obj);

      if (msg.scope === 'last') {
        const batches = await getStore(STORE_KEYS.BATCHES, []);
        const lastBatch = batches[0] || null;
        list = filterByBatch(msg.kind, list, lastBatch);
      } else if (msg.batchId) {
        const batches = await getStore(STORE_KEYS.BATCHES, []);
        const targetBatch = batches.find(b => b && b.id === msg.batchId) || { id: msg.batchId };
        list = filterByBatch(msg.kind, list, targetBatch);
      } else if (msg.includeManual === false) {
        list = list.filter(x => x._batchId !== MANUAL_BATCH);
      }

      if (msg.limit) list = list.slice(0, msg.limit);
      sendResponse({ ok: true, list });
    }).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  // ---- UI：批次列表 ----
  if (msg.type === 'GET_BATCHES') {
    withStorageLock(async () => {
      const batches = await getStore(STORE_KEYS.BATCHES, []);
      sendResponse({ ok: true, batches });
    }).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  // ---- UI：删除某批次的数据 ----
  if (msg.type === 'DELETE_BATCH') {
    withStorageLock(async () => {
      const bid = msg.batchId;
      if (!bid) { sendResponse({ ok: false, error: '缺少 batchId' }); return; }
      const batches = await getStore(STORE_KEYS.BATCHES, []);
      const targetBatch = batches.find(b => b && b.id === bid);
      const remaining = batches.filter(b => b && b.id !== bid);

      const keepVideos = new Set();
      const keepAuthors = new Set();
      const keepComments = new Set();
      const fallbackVideoBatch = new Map();
      const fallbackAuthorBatch = new Map();
      const fallbackCommentBatch = new Map();

      for (const b of remaining) {
        for (const id of (b.videoIds || [])) {
          const sid = String(id);
          keepVideos.add(sid);
          if (!fallbackVideoBatch.has(sid)) fallbackVideoBatch.set(sid, b.id);
        }
        for (const id of (b.authorIds || [])) {
          const sid = String(id);
          keepAuthors.add(sid);
          if (!fallbackAuthorBatch.has(sid)) fallbackAuthorBatch.set(sid, b.id);
        }
        for (const id of (b.commentIds || [])) {
          const sid = String(id);
          keepComments.add(sid);
          if (!fallbackCommentBatch.has(sid)) fallbackCommentBatch.set(sid, b.id);
        }
      }

      const targetVideoSet = new Set((targetBatch && targetBatch.videoIds || []).map(String));
      const targetAuthorSet = new Set((targetBatch && targetBatch.authorIds || []).map(String));
      const targetCommentSet = new Set((targetBatch && targetBatch.commentIds || []).map(String));

      let removed = 0;
      const removedIds = new Set();
      const specs = [
        [STORE_KEYS.VIDEOS, targetVideoSet, keepVideos, fallbackVideoBatch],
        [STORE_KEYS.AUTHORS, targetAuthorSet, keepAuthors, fallbackAuthorBatch],
        [STORE_KEYS.COMMENTS, targetCommentSet, keepComments, fallbackCommentBatch]
      ];
      for (const [key, tSet, kSet, fbMap] of specs) {
        const obj = await getStore(key, {});
        const next = {};
        for (const [k, v] of Object.entries(obj)) {
          const sid = String(k);
          const inTarget = (v && v._batchId === bid) || tSet.has(sid);
          if (inTarget && !kSet.has(sid)) {
            removed++;
            removedIds.add(sid);
            continue;
          }
          if (v && v._batchId === bid && fbMap.has(sid)) {
            v._batchId = fbMap.get(sid);
          }
          next[k] = v;
        }
        await setStore(key, next);
      }

      if (removedIds.size) {
        const shots = await getStore('dy_shots', {});
        let shotChanged = false;
        for (const sid of removedIds) {
          if (shots[sid]) { delete shots[sid]; shotChanged = true; }
        }
        if (shotChanged) await setStore('dy_shots', shots);
      }

      await setStore(STORE_KEYS.BATCHES, remaining);
      notify({ type: 'DATA_UPDATED', kind: 'all' });
      sendResponse({ ok: true, removed, batches: remaining });
    }).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  // ---- UI：按条目批量删除（同时清理元数据与批次归属） ----
  if (msg.type === 'DELETE_ITEMS') {
    withStorageLock(async () => {
      const kind = msg.kind;
      const ids = Array.from(new Set((msg.ids || []).map(String).filter(Boolean)));
      const map = { video: STORE_KEYS.VIDEOS, author: STORE_KEYS.AUTHORS, comment: STORE_KEYS.COMMENTS };
      const storeKey = map[kind];
      if (!storeKey) { sendResponse({ ok: false, error: '未知类型' }); return; }
      if (!ids.length) { sendResponse({ ok: true, removed: 0 }); return; }

      const delSet = new Set(ids);
      const obj = await getStore(storeKey, {});
      let removed = 0;
      for (const id of ids) {
        if (Object.prototype.hasOwnProperty.call(obj, id)) {
          delete obj[id];
          removed++;
        }
      }
      await setStore(storeKey, obj);

      // 清理 dy_meta 孤儿记录
      const meta = await getStore('dy_meta', {});
      if (meta && meta[kind]) {
        let metaChanged = false;
        for (const id of ids) {
          if (meta[kind][id]) { delete meta[kind][id]; metaChanged = true; }
        }
        if (metaChanged) await setStore('dy_meta', meta);
      }

      // 更新批次中的引用列表
      const batches = await getStore(STORE_KEYS.BATCHES, []);
      const field = kind === 'video' ? 'videoIds' : kind === 'author' ? 'authorIds' : 'commentIds';
      let batchChanged = false;
      for (const b of batches) {
        if (!b || !Array.isArray(b[field])) continue;
        const filtered = b[field].filter(x => !delSet.has(String(x)));
        if (filtered.length !== b[field].length) {
          b[field] = filtered;
          if (b.type === kind) b.count = filtered.length;
          batchChanged = true;
        }
      }
      if (batchChanged) await setStore(STORE_KEYS.BATCHES, batches);

      notify({ type: 'DATA_UPDATED', kind });
      sendResponse({ ok: true, removed });
    }).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  // ---- UI：补全数据 ----
  if (msg.type === 'ENRICH_DATA') {
    (async () => {
      try {
        const kind = msg.kind || 'video';
        const ids = msg.ids || [];
        if (!ids.length) { sendResponse({ ok: false, error: '未选择数据' }); return; }

        notify({ type: 'ENRICH_PROGRESS', taskId: msg.taskId, event: { phase: 'begin', total: ids.length } });
        const r = await enrichItems(kind, ids, ev => {
          notify({ type: 'ENRICH_PROGRESS', taskId: msg.taskId, event: ev });
        });
        notify({ type: 'ENRICH_DONE', taskId: msg.taskId, ok: r.ok, fail: r.fail, total: r.total });
        sendResponse({ ok: true, result: r, failed: r.failed || [] });
      } catch (e) {
        const err = String(e && e.message || e);
        notify({ type: 'ENRICH_DONE', taskId: msg.taskId, ok: 0, fail: 0, total: 0, error: err });
        sendResponse({ ok: false, error: err });
      }
    })();
    return true;
  }

  // ---- UI：清空 ----
  if (msg.type === 'CLEAR') {
    withStorageLock(async () => {
      const map = { video: STORE_KEYS.VIDEOS, author: STORE_KEYS.AUTHORS, comment: STORE_KEYS.COMMENTS };
      if (msg.kind === 'all') {
        await chrome.storage.local.remove([
          STORE_KEYS.VIDEOS,
          STORE_KEYS.AUTHORS,
          STORE_KEYS.COMMENTS,
          STORE_KEYS.BATCHES,
          'dy_shots',
          'dy_seen',
          'dy_meta'
        ]);
      } else if (map[msg.kind]) {
        await chrome.storage.local.remove(map[msg.kind]);
        const batches = await getStore(STORE_KEYS.BATCHES, []);
        const nextBatches = batches.filter(b => b && b.type !== msg.kind);
        if (nextBatches.length !== batches.length) {
          await setStore(STORE_KEYS.BATCHES, nextBatches);
        }
      }
      notify({ type: 'DATA_UPDATED', kind: msg.kind || 'all' });
      sendResponse({ ok: true });
    }).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  // ---- UI：按链接批量采集 ----
  if (msg.type === 'BATCH_COLLECT') {
    (async () => {
      try {
        const urls = msg.urls || [];
        if (!urls.length) { sendResponse({ ok: false, error: '无有效链接' }); return; }

        const results = await runExclusiveBatchTask('链接采集', async () => {
          beginBatch(
            `链接采集 ${urls.length} 条`,
            msg.kind === 'author' ? 'author' : 'video',
            '',
            msg.needKeys || ['videoDetail']
          );
          notify({ type: 'BATCH_PROGRESS', taskId: msg.taskId, event: { index: 0, total: urls.length, phase: 'begin' } });
          try {
            return await runBatch(urls, msg.needKeys || ['videoDetail'], (ev) => {
              notify({ type: 'BATCH_PROGRESS', taskId: msg.taskId, event: ev });
            });
          } finally {
            await endBatch();
          }
        });

        const okCount = results.filter(r => r.ok).length;
        notify({
          type: 'BATCH_DONE',
          taskId: msg.taskId,
          total: urls.length,
          ok: okCount,
          failed: urls.length - okCount
        });
        sendResponse({ ok: true, results, okCount, failed: urls.length - okCount });
      } catch (e) {
        const err = String(e && e.message || e);
        notify({ type: 'BATCH_DONE', taskId: msg.taskId, total: 0, ok: 0, failed: 0, error: err });
        sendResponse({ ok: false, error: err });
      }
    })();
    return true;
  }

  // ---- UI：测试单个链接 ----
  if (msg.type === 'COLLECT_ONE') {
    (async () => {
      try {
        const r = await openAndCapture(msg.url, msg.needKeys || ['videoDetail'], msg.opts);
        sendResponse({ ok: r.ok, error: r.error, count: r.data ? r.data.length : 0 });
      } catch (e) {
        sendResponse({ ok: false, error: String(e && e.message || e) });
      }
    })();
    return true;
  }

  // ---- UI：批量截图 ----
  if (msg.type === 'CAPTURE_BATCH') {
    (async () => {
      try {
        const targets = msg.targets || [];
        if (!targets.length) { sendResponse({ ok: false, error: '无目标' }); return; }

        notify({ type: 'CAPTURE_PROGRESS', taskId: msg.taskId, event: { phase: 'begin', total: targets.length } });
        const r = await captureBatch(targets, ev => {
          notify({ type: 'CAPTURE_PROGRESS', taskId: msg.taskId, event: ev });
        });
        notify({ type: 'CAPTURE_DONE', taskId: msg.taskId, ok: r.ok, fail: r.fail, total: r.total });
        sendResponse({ ok: true, result: r });
      } catch (e) {
        const err = String(e && e.message || e);
        notify({ type: 'CAPTURE_DONE', taskId: msg.taskId, ok: 0, fail: 0, total: 0, error: err });
        sendResponse({ ok: false, error: err });
      }
    })();
    return true;
  }

  // ---- UI：读截图 ----
  if (msg.type === 'GET_SHOTS') {
    withStorageLock(async () => {
      const shots = await getStore('dy_shots', {});
      sendResponse({ ok: true, shots });
    }).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (msg.type === 'CLEAR_SHOTS') {
    withStorageLock(async () => {
      await chrome.storage.local.remove('dy_shots');
      sendResponse({ ok: true });
    }).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  // ---- UI：数据更新（重采覆盖） ----
  if (msg.type === 'UPDATE_DATA') {
    (async () => {
      try {
        const ids = msg.ids || [];
        if (!ids.length) { sendResponse({ ok: false, error: '未选择数据' }); return; }

        notify({ type: 'UPDATE_PROGRESS', taskId: msg.taskId, event: { phase: 'begin', total: ids.length } });
        const r = await updateExisting(msg.kind || 'video', ids, ev => {
          notify({ type: 'UPDATE_PROGRESS', taskId: msg.taskId, event: ev });
        });
        notify({ type: 'UPDATE_DONE', taskId: msg.taskId, ok: r.ok, fail: r.fail, total: r.total });
        sendResponse({ ok: true, result: r });
      } catch (e) {
        const err = String(e && e.message || e);
        notify({ type: 'UPDATE_DONE', taskId: msg.taskId, ok: 0, fail: 0, total: 0, error: err });
        sendResponse({ ok: false, error: err });
      }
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
            const lastBatch = batches[0] || null;
            ids = filterByBatch('video', Object.values(videos), lastBatch)
              .map(v => v.aweme_id)
              .filter(Boolean);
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
          skipped: r.skipped, backfilled: r.backfilled, watermarked: r.watermarked || 0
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
    getSettings()
      .then(s => sendResponse({ ok: true, settings: s }))
      .catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }
  if (msg.type === 'SET_SETTINGS') {
    withStorageLock(async () => {
      const cur = await getSettings();
      const raw = msg.settings || {};
      const next = Object.assign({}, cur, raw);
      next.minDelay = Math.max(500, Math.min(60000, Number(next.minDelay) || DEFAULT_SETTINGS.minDelay));
      next.maxDelay = Math.max(next.minDelay, Math.min(120000, Number(next.maxDelay) || DEFAULT_SETTINGS.maxDelay));
      next.pageTimeout = Math.max(5000, Math.min(120000, Number(next.pageTimeout) || DEFAULT_SETTINGS.pageTimeout));
      next.scrollTimes = Math.max(0, Math.min(20, Number.isFinite(Number(next.scrollTimes)) ? Number(next.scrollTimes) : DEFAULT_SETTINGS.scrollTimes));
      next.scrollDelay = Math.max(300, Math.min(30000, Number(next.scrollDelay) || DEFAULT_SETTINGS.scrollDelay));
      next.openInForeground = !!next.openInForeground;
      next.fastMode = !!next.fastMode;
      next.passiveCollect = !!next.passiveCollect;
      await setStore(STORE_KEYS.SETTINGS, next);
      sendResponse({ ok: true, settings: next });
    }).catch(e => sendResponse({ ok: false, error: String(e && e.message || e) }));
    return true;
  }

  return false;
});
