/**
 * panel.js —— 侧边栏面板
 *
 * 四个页面：采集 / 数据 / 导出 / 设置
 *
 * 相比旧版的关键改动：
 *   1. 采集功能搬进侧边栏（点扩展图标直接开，常驻可操作）
 *   2. 导出支持「本次采集」范围，不再把历史数据一起带走
 *   3. 粉丝数/评论数缺失时显示「—」并标记，可一键补全
 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);

  // ---------------- 常量 ----------------
  const PAGE_SIZE = 30;
  const META_KEY = 'dy_meta';
  const GROUPS_KEY = 'dy_groups';

  // ---------------- 工具 ----------------
  let toastTimer = null;
  function toast(msg, ms) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), ms || 2000);
  }

  function send(msg) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage(msg, res => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(res || { ok: false, error: '无响应' });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e) });
      }
    });
  }

  const storeGet = (k, def) => new Promise(r => {
    chrome.storage.local.get(k, o => r(o[k] === undefined ? def : o[k]));
  });
  const storeSet = (k, v) => new Promise(r => chrome.storage.local.set({ [k]: v }, r));

  function fmtNum(n) {
    const v = Number(n);
    if (!isFinite(v)) return null;
    if (v === 0) return '0';
    if (v >= 100000000) return (v / 100000000).toFixed(1) + '亿';
    if (v >= 10000) return (v / 10000).toFixed(1) + 'w';
    return String(v);
  }

  /**
   * 数值展示，区分三种情况：
   *   接口没返回 → null（UI 显示「—」）
   *   真实为 0   → '0'
   *   有值       → 格式化
   */
  function statText(rawVal, isMissing) {
    if (isMissing) return null;
    if (rawVal === undefined || rawVal === null || rawVal === '') return null;
    return fmtNum(rawVal);
  }

  function fmtDate(sec) {
    if (!sec) return '';
    const d = new Date(Number(sec) * 1000);
    if (isNaN(d.getTime())) return '';
    const p = x => String(x).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }

  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // ---------------- 状态 ----------------
  const state = {
    page: 'collect',
    type: 'video',
    scope: 'all',
    items: [],
    filtered: [],
    meta: { video: {}, author: {}, comment: {} },
    groups: [],
    batches: [],
    selected: new Set(),
    pageNo: 1,
    q: '',
    sort: 'new',
    kw: '',
    group: '',
    status: '',
    lastBatch: null,
    running: false,
    activeTaskId: null,
    bulkTaskId: null,
    bulkBusy: false,
    exportScope: 'last',
    expType: 'video',
    pickedCols: [],
    // 评论页：'' = 视频分组列表；填 aweme_id = 该视频的评论详情
    cmtVideoId: '',
    videoIndex: {}
  };

  let metaQueue = Promise.resolve();
  function withMetaLock(fn) {
    const next = metaQueue.then(fn, fn);
    metaQueue = next.catch(() => {});
    return next;
  }

  let dataRefreshTimer = null;
  let loadDataSeq = 0;

  // ==================== 主标签切换 ====================
  document.querySelectorAll('.mainbar button').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.mainbar button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.page = btn.dataset.page;
      document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
      $('page-' + state.page).classList.add('active');
      if (state.page === 'data') loadData();
      if (state.page === 'export') { refreshStats().then(refreshExportCount); }
      if (state.page === 'settings') loadWorkbenchStatus(true);
    };
  });

  // ==================== 采集页 ====================
  let collectMode = 'keyword';

  document.querySelectorAll('#modeSeg button').forEach(b => {
    b.onclick = () => {
      document.querySelectorAll('#modeSeg button').forEach(x => x.classList.remove('active'));
      b.classList.add('active');
      collectMode = b.dataset.mode;
      $('kwMode').style.display = collectMode === 'keyword' ? '' : 'none';
      $('urlMode').style.display = collectMode === 'url' ? '' : 'none';
    };
  });

  // 链接实时解析
  function parseUrlList(text) {
    const seen = new Set();
    const out = [];
    for (const line of String(text || '').split(/[\r\n]+/)) {
      const t = line.trim();
      if (!t) continue;
      let kind = '', id = '', url = '';
      let m = /\/video\/(\d{8,})/.exec(t);
      if (m) { kind = 'video'; id = m[1]; url = `https://www.douyin.com/video/${id}`; }
      else if ((m = /[?&]modal_id=(\d{8,})/.exec(t))) { kind = 'video'; id = m[1]; url = `https://www.douyin.com/video/${id}`; }
      else if ((m = /\/user\/([A-Za-z0-9_\-]+)/.exec(t))) { kind = 'author'; id = m[1]; url = `https://www.douyin.com/user/${id}`; }
      else if (/^\d{8,}$/.test(t)) { kind = 'video'; id = t; url = `https://www.douyin.com/video/${id}`; }
      else { kind = 'unknown'; id = t; url = t; }
      const k = kind + ':' + id;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ kind, id, url });
    }
    return out;
  }

  $('urls').addEventListener('input', () => {
    const list = parseUrlList($('urls').value);
    const want = $('urlKind').value;
    const n = list.filter(x => x.kind === want).length;
    $('urlParsed').value = `${n} 条（共识别 ${list.length} 条）`;
  });
  $('urlKind').addEventListener('change', () => {
    $('urls').dispatchEvent(new Event('input'));
  });

  function showProg(show) {
    $('progWrap').classList.toggle('show', !!show);
  }
  function setProg(pct, text) {
    if (typeof pct === 'number' && isFinite(pct)) {
      $('progBar').style.width = Math.max(0, Math.min(100, pct)) + '%';
    }
    if (text !== undefined) $('progText').innerHTML = text;
  }

  $('btnStartKw').onclick = async () => {
    if (state.running) { toast('正在采集中，请稍候'); return; }
    const kws = $('keywords').value.split(/[\r\n,，;；]+/).map(s => s.trim()).filter(Boolean)
      .filter((v, i, arr) => arr.indexOf(v) === i);
    if (!kws.length) { toast('请填写关键词'); return; }

    const targetCount = Math.max(1, Math.min(500, Number($('targetCount').value) || 50));
    $('targetCount').value = targetCount;
    const taskId = 'kw_' + Date.now();
    state.running = true;
    state.activeTaskId = taskId;
    $('btnStartKw').disabled = true;
    $('btnStartKw').textContent = '采集中…';
    showProg(true);
    setProg(2, `准备采集 <b>${kws.length}</b> 个关键词，每个目标 <b>${targetCount}</b> 条…`);

    const r = await send({
      type: 'KEYWORD_COLLECT',
      taskId,
      keywords: kws,
      kind: $('kind').value,
      targetCount,
      sortType: Number($('sortType').value) || 0,
      publishTime: Number($('publishTime').value) || 0
    });

    state.running = false;
    $('btnStartKw').disabled = false;
    $('btnStartKw').textContent = '开始采集';

    if (r && r.ok) {
      const reasons = (r.results || [])
        .filter(x => x && x.reason && (x.count || 0) < (x.target || targetCount))
        .map(x => `${esc(x.keyword)}：${esc(x.reason)}`);
      const hint = reasons.length ? `<br><span style="color:#8a8f99">${reasons.join('；')}</span>` : '';
      setProg(100, `采集完成：<b>${r.got}</b> 条${hint}`);
      toast(`采集完成，共 ${r.got} 条`);
      await refreshStats();
      // 采集完自动切到导出页，方便立刻导出（避免重复触发 refreshExportCount）
      $('expType').value = $('kind').value === 'author' ? 'author' : 'video';
      state.expType = $('expType').value;
      renderCols();
      $('expScope').value = 'last';
      state.exportScope = 'last';
      $('batchPickWrap').style.display = 'none';
      document.querySelector('.mainbar button[data-page="export"]').click();
    } else {
      setProg(100, `采集失败：${esc((r && r.error) || '未知')}`);
      toast('采集失败：' + ((r && r.error) || '未知'));
    }
  };

  $('btnStartUrl').onclick = async () => {
    if (state.running) { toast('正在采集中，请稍候'); return; }
    const all = parseUrlList($('urls').value);
    const want = $('urlKind').value;
    const list = all.filter(x => x.kind === want);
    if (!list.length) { toast('没有识别到有效链接'); return; }

    const taskId = 'bt_' + Date.now();
    state.running = true;
    state.activeTaskId = taskId;
    $('btnStartUrl').disabled = true;
    $('btnStartUrl').textContent = '采集中…';
    showProg(true);
    setProg(2, `准备采集 <b>${list.length}</b> 条链接…`);

    const r = await send({
      type: 'BATCH_COLLECT',
      taskId,
      urls: list.map(x => x.url),
      kind: want,
      needKeys: want === 'author' ? ['userProfile'] : ['videoDetail']
    });

    state.running = false;
    $('btnStartUrl').disabled = false;
    $('btnStartUrl').textContent = '开始采集';

    if (r && r.ok) {
      const okCount = r.okCount !== undefined ? r.okCount : (r.results || []).filter(x => x && x.ok).length;
      const failed = r.failed !== undefined ? r.failed : (list.length - okCount);
      setProg(100, `采集完成：成功 <b>${okCount}</b>，失败 ${failed}`);
      toast(`采集完成，成功 ${okCount} 条`);
      await refreshStats();
    } else {
      setProg(100, `采集失败：${esc((r && r.error) || '未知')}`);
      toast('采集失败：' + ((r && r.error) || '未知'));
    }
  };

  // ==================== 统计 ====================
  async function refreshStats() {
    const [r, b] = await Promise.all([
      send({ type: 'GET_STATS' }),
      send({ type: 'GET_BATCHES' })
    ]);
    if (r && r.ok) {
      $('cntV').textContent = r.videos;
      $('cntA').textContent = r.authors;
      $('cntC').textContent = r.comments;
      state.lastBatch = r.lastBatch || null;
    }
    if (b && b.ok) {
      state.batches = b.batches || [];
      buildBatchFilter();
    }
  }

  // ==================== 数据页 ====================
  document.querySelectorAll('.typebar button').forEach(btn => {
    btn.onclick = () => {
      document.querySelectorAll('.typebar button').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      state.type = btn.dataset.type;
      state.pageNo = 1;
      state.selected.clear();
      state.cmtVideoId = '';     // 切类型时退出评论详情，避免停在上个视频里
      const isFav = state.type === 'fav';
      $('group').style.display = isFav ? '' : 'none';
      $('status').style.display = isFav ? '' : 'none';
      $('btnNewGroup').style.display = isFav ? '' : 'none';
      loadData();
    };
  });

  $('q').addEventListener('input', () => { state.q = $('q').value.trim(); state.pageNo = 1; render(); });
  $('sort').addEventListener('change', () => { state.sort = $('sort').value; state.pageNo = 1; render(); });
  $('scope').addEventListener('change', async () => {
    state.scope = $('scope').value;
    state.pageNo = 1;
    await loadData();
  });
  $('kw').addEventListener('change', () => { state.kw = $('kw').value; state.pageNo = 1; render(); });
  $('group').addEventListener('change', () => { state.group = $('group').value; state.pageNo = 1; render(); });
  $('status').addEventListener('change', () => { state.status = $('status').value; state.pageNo = 1; render(); });

  async function loadMeta() {
    state.meta = await storeGet(META_KEY, { video: {}, author: {}, comment: {} });
    if (!state.meta.video) state.meta = { video: {}, author: {}, comment: {} };
    state.groups = await storeGet(GROUPS_KEY, []);
    renderGroupSelect();
  }

  async function loadData() {
    const seq = ++loadDataSeq;
    await loadMeta();
    const type = state.type === 'fav' ? 'video' : state.type;
    const r = await send({
      type: 'GET_DATA',
      kind: type,
      scope: state.scope === 'last' ? 'last' : 'all'
    });
    if (seq !== loadDataSeq) return;
    state.items = (r && r.ok) ? (r.list || []) : [];

    // 评论页需要视频信息来做「大卡片」（标题/封面/达人），先建一个索引
    if (type === 'comment') {
      const vr = await send({ type: 'GET_DATA', kind: 'video', scope: 'all' });
      if (seq !== loadDataSeq) return;
      const idx = {};
      ((vr && vr.ok && vr.list) || []).forEach(v => {
        if (v && v.aweme_id) idx[String(v.aweme_id)] = v;
      });
      state.videoIndex = idx;
    }

    await refreshStats();
    if (seq !== loadDataSeq) return;
    buildKeywordFilter();
    render();
  }

  function buildKeywordFilter() {
    const set = new Set();
    state.items.forEach(x => { if (x._keyword) set.add(x._keyword); });
    const cur = $('kw').value;
    $('kw').innerHTML = '<option value="">全部关键词</option>' +
      Array.from(set).map(k => `<option value="${esc(k)}">${esc(k)}</option>`).join('');
    $('kw').value = set.has(cur) ? cur : '';
    state.kw = $('kw').value;
  }

  function buildBatchFilter() {
    const cur = $('expBatch').value;
    $('expBatch').innerHTML = '<option value="">（无批次）</option>' +
      state.batches.map(b => {
        const d = new Date(b.startedAt);
        const p = x => String(x).padStart(2, '0');
        return `<option value="${esc(b.id)}">${esc(b.label)} · ${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}（${b.count}）</option>`;
      }).join('');
    if (cur && state.batches.some(b => b && b.id === cur)) $('expBatch').value = cur;
  }

  function getMetaOf(item) {
    const t = item.__type || (state.type === 'fav' ? 'video' : state.type);
    const id = itemId(item, t);
    return (state.meta[t] && state.meta[t][id]) || {};
  }

  function isSubComment(c) {
    return !!(c && c.reply_id && String(c.reply_id) !== '0' && String(c.reply_id) !== String(c.cid));
  }

  function itemId(item, type) {
    if (type === 'video') return String(item.aweme_id || '');
    if (type === 'author') return String(item.sec_uid || item.uid || '');
    return String(item.cid || '');
  }

  function applyFilter() {
    const type = state.type === 'fav' ? 'video' : state.type;
    let list = state.items.map(x => Object.assign({}, x, { __type: type }));

    // 素材库只显示已收藏
    if (state.type === 'fav') {
      list = list.filter(x => getMetaOf(x).fav);
    }

    if (state.q) {
      const k = state.q.toLowerCase();
      list = list.filter(x => {
        const t = (x.desc || x.nickname || x.text || '') + ' ' +
                  ((x.author && x.author.nickname) || '') + ' ' +
                  ((x.user && x.user.nickname) || '') + ' ' +
                  ((x.author && x.author.unique_id) || x.unique_id || '') + ' ' +
                  (x.aweme_id || x.sec_uid || x.cid || '');
        return t.toLowerCase().includes(k);
      });
    }

    if (state.kw) list = list.filter(x => x._keyword === state.kw);

    if (state.group) list = list.filter(x => getMetaOf(x).group === state.group);

    if (state.status) {
      if (state.status === 'fav') list = list.filter(x => getMetaOf(x).fav);
      else list = list.filter(x => (getMetaOf(x).status || '') === state.status);
    }

    const st = state.sort;
    list.sort((a, b) => {
      if (st === 'digg') return num(b.statistics && b.statistics.digg_count || b.digg_count) - num(a.statistics && a.statistics.digg_count || a.digg_count);
      if (st === 'fans') {
        const fa = num((a.author && a.author.follower_count) || a.follower_count);
        const fb = num((b.author && b.author.follower_count) || b.follower_count);
        return fb - fa;
      }
      if (st === 'time') return num(b.create_time) - num(a.create_time);
      return num(b._collectedAt || b._updatedAt) - num(a._collectedAt || a._updatedAt);
    });

    state.filtered = list;
  }

  function num(v) { const n = Number(v); return isFinite(n) ? n : 0; }

  function render() {
    applyFilter();
    if (state.type === 'comment') return renderComments();
    $('cmtNav').style.display = 'none';

    const list = state.filtered;
    const total = list.length;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    if (state.pageNo > pages) state.pageNo = pages;
    const start = (state.pageNo - 1) * PAGE_SIZE;
    const rows = list.slice(start, start + PAGE_SIZE);

    $('pageinfo').textContent = `${state.pageNo} / ${pages}`;
    $('prev').disabled = state.pageNo <= 1;
    $('next').disabled = state.pageNo >= pages;

    if (!rows.length) {
      $('list').innerHTML = `<div class="empty">
        暂无数据<br>
        去 <b>采集</b> 标签页采一批吧
      </div>`;
      updateSelInfo();
      return;
    }

    const type = state.type === 'fav' ? 'video' : state.type;
    $('list').innerHTML = rows.map(x => cardHtml(x, type)).join('');

    // 绑定事件
    $('list').querySelectorAll('[data-act]').forEach(el => {
      el.onclick = e => {
        e.stopPropagation();
        handleCardAct(el.dataset.act, el.dataset.id, el.dataset.val);
      };
    });
    updateSelInfo();
  }

  // ==================== 评论页：按视频分组 ====================
  // 为什么这么改：评论平铺在一起根本分不清哪条属于哪个视频。
  // 现在先显示「视频大卡片」，点进去才是这个视频的评论列表。
  function commentGroups(list) {
    const map = new Map();
    for (const c of list) {
      const vid = String(c.aweme_id || '');
      if (!map.has(vid)) map.set(vid, []);
      map.get(vid).push(c);
    }
    const groups = [];
    for (const [vid, cmts] of map) {
      const video = state.videoIndex[vid] || null;
      let lv1 = 0;
      let ts = 0;
      for (const c of cmts) {
        if (!isSubComment(c)) lv1++;
        ts = Math.max(ts, Number(c._collectedAt) || 0);
      }
      groups.push({ vid, video, cmts, lv1, replies: cmts.length - lv1, ts });
    }
    // 最近采的排前面
    groups.sort((a, b) => b.ts - a.ts);
    return groups;
  }

  /**
   * 视频内的评论排序：一级评论保持接口原顺序（= 抖音评论区默认排序），
   * 子评论（含多级回复）紧跟在对应一级评论后面，按点赞降序。
   */
  function orderComments(list) {
    const byId = new Map();
    for (const c of list) {
      if (c && c.cid) byId.set(String(c.cid), c);
    }
    const findRootId = (c) => {
      let cur = c;
      const visited = new Set();
      while (cur && isSubComment(cur)) {
        const pid = String(cur.reply_id);
        if (visited.has(pid)) break;
        visited.add(pid);
        const parent = byId.get(pid);
        if (!parent) return pid;
        cur = parent;
      }
      return cur && cur.cid ? String(cur.cid) : '';
    };

    const byParent = new Map();
    const roots = [];
    for (const c of list) {
      if (isSubComment(c)) {
        const rootId = findRootId(c);
        if (!byParent.has(rootId)) byParent.set(rootId, []);
        byParent.get(rootId).push(c);
      } else {
        roots.push(c);
      }
    }
    const out = [];
    for (const r of roots) {
      out.push(r);
      const kids = byParent.get(String(r.cid));
      if (kids && kids.length) {
        kids.sort((a, b) => (Number(b.digg_count) || 0) - (Number(a.digg_count) || 0));
        for (const k of kids) out.push(k);
      }
    }
    const seen = new Set(out.map(c => c.cid));
    for (const c of list) if (!seen.has(c.cid)) out.push(c);
    return out;
  }

  function groupCardHtml(g) {
    const v = g.video;
    const title = (v && v.desc) ? v.desc : ('视频 ' + g.vid + '（未采到视频信息）');
    const author = v && v.author ? (v.author.nickname || '') : '';
    const cover = v && (v.cover_best || v.cover_url);
    const url = 'https://www.douyin.com/video/' + g.vid;
    const allSel = g.cmts.every(c => state.selected.has('comment:' + c.cid));

    return `<div class="card cmtgrp${allSel ? ' sel' : ''}" data-vid="${esc(g.vid)}">
      <div class="card-head">
        ${cover
          ? `<img class="thumb" src="${esc(cover)}" alt="">`
          : `<div class="thumb thumb-ph">🎬</div>`}
        <div class="card-body">
          <div class="title">${esc(title)}</div>
          <div class="meta">
            ${author ? '@' + esc(author) : '<span class="na">未知达人</span>'}
            <span style="color:#dfe3e8">·</span> 评论 <b>${g.cmts.length}</b>
            <span style="color:#dfe3e8">·</span> 一级 ${g.lv1} / 子 ${g.replies}
          </div>
          <div class="acts">
            <button data-cmt="enter" data-vid="${esc(g.vid)}">展开评论 ${g.cmts.length}</button>
            <button data-cmt="selall" data-vid="${esc(g.vid)}">${allSel ? '取消选中' : '选中全部'}</button>
            <button data-cmt="dl" data-vid="${esc(g.vid)}">下载视频</button>
            <button data-cmt="open" data-vid="${esc(g.vid)}" data-url="${esc(url)}">打开视频</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function renderComments() {
    const inDetail = !!state.cmtVideoId;
    const all = inDetail
      ? orderComments(state.filtered.filter(c => String(c.aweme_id) === state.cmtVideoId))
      : commentGroups(state.filtered);

    const pages = Math.max(1, Math.ceil(all.length / PAGE_SIZE));
    if (state.pageNo > pages) state.pageNo = pages;
    const start = (state.pageNo - 1) * PAGE_SIZE;
    const rows = all.slice(start, start + PAGE_SIZE);

    $('pageinfo').textContent = `${state.pageNo} / ${pages}`;
    $('prev').disabled = state.pageNo <= 1;
    $('next').disabled = state.pageNo >= pages;

    // 详情模式的导航条
    $('cmtNav').style.display = inDetail ? 'flex' : 'none';
    if (inDetail) {
      const v = state.videoIndex[state.cmtVideoId];
      $('cmtTitle').textContent = (v && v.desc) ? v.desc : ('视频 ' + state.cmtVideoId);
      $('cmtHint').textContent = `${all.length} 条`;
    }

    if (!rows.length) {
      $('list').innerHTML = `<div class="empty">
        ${inDetail ? '这个视频还没有采集到评论' : '暂无评论数据'}<br>
        ${inDetail ? '回视频列表，点「导出评论」重新采一次' : '去 <b>视频</b> 标签页勾选视频 → <b>导出评论</b>'}
      </div>`;
      updateSelInfo();
      return;
    }

    $('list').innerHTML = inDetail
      ? rows.map(c => cardHtml(c, 'comment')).join('')
      : rows.map(groupCardHtml).join('');

    // 缩略图加载失败就回退成占位块（不能写内联 onerror，扩展 CSP 会拦）
    $('list').querySelectorAll('img.thumb').forEach(img => {
      img.onerror = () => {
        const ph = document.createElement('div');
        ph.className = 'thumb thumb-ph';
        ph.textContent = '🎬';
        if (img.parentNode) img.parentNode.replaceChild(ph, img);
      };
    });

    if (!inDetail) {
      $('list').querySelectorAll('[data-cmt]').forEach(el => {
        el.onclick = e => {
          e.stopPropagation();
          handleGroupAct(el.dataset.cmt, el.dataset.vid, el.dataset.url);
        };
      });
      // 点卡片空白处也能进详情，符合"点进去"的直觉
      $('list').querySelectorAll('.cmtgrp').forEach(card => {
        card.onclick = e => {
          if (e.target && e.target.dataset && e.target.dataset.cmt) return;
          handleGroupAct('enter', card.dataset.vid, '');
        };
      });
    }

    $('list').querySelectorAll('[data-act]').forEach(el => {
      el.onclick = e => {
        e.stopPropagation();
        handleCardAct(el.dataset.act, el.dataset.id, el.dataset.val);
      };
    });
    updateSelInfo();
  }

  async function handleGroupAct(act, vid, url) {
    if (act === 'enter') {
      state.cmtVideoId = String(vid || '');
      state.pageNo = 1;
      renderComments();
      $('list').scrollTop = 0;
      return;
    }
    const g = commentGroups(state.filtered).find(x => x.vid === String(vid));
    if (act === 'selall' && g) {
      const allSel = g.cmts.every(c => state.selected.has('comment:' + c.cid));
      g.cmts.forEach(c => {
        const k = 'comment:' + c.cid;
        if (allSel) state.selected.delete(k); else state.selected.add(k);
      });
      renderComments();
      return;
    }
    if (act === 'dl') {
      if (state.bulkBusy) { toast('已有批量操作进行中，请稍候'); return; }
      state.bulkBusy = true;
      toast('正在解析下载地址…');
      try {
        const r = await send({
          type: 'DOWNLOAD_MEDIA', ids: [vid], types: ['video', 'image', 'cover'],
          taskId: 'dl_' + Date.now()
        });
        if (r && r.ok) toast(`已入队 ${((r.result || {}).ok) || 0} 个文件`);
        else toast((r && r.error) || '下载失败');
      } finally { state.bulkBusy = false; }
      return;
    }
    if (act === 'open' && url) { chrome.tabs.create({ url }); return; }
  }

  $('cmtBack').onclick = () => {
    state.cmtVideoId = '';
    state.pageNo = 1;
    renderComments();
  };

  $('btnExportOne').onclick = async () => {
    const vid = state.cmtVideoId;
    if (!vid) return;
    const rows = orderComments(state.filtered.filter(c => String(c.aweme_id) === vid));
    if (!rows.length) { toast('这个视频还没有评论'); return; }
    try {
      // 单视频导出带上层级列（一级评论ID / 视频链接），因为它就是要看结构的
      const titles = window.DYMapper.COMMENT_COLUMNS.map(c => c.title)
        .concat(window.DYMapper.COMMENT_EXTRA_COLUMNS.map(c => c.title));
      const sheet = window.DYMapper.toSheet('comment', rows, titles);
      const blob = window.DYXlsx.buildXlsx([sheet.header].concat(sheet.body), {
        sheetName: sheet.name,
        colWidths: sheet.columns.map(c => c.width || 18)
      });
      const safeVid = String(vid).replace(/[^\w.-]/g, '_') || 'video';
      downloadBlob(blob, `DY_评论_${safeVid}_${stamp()}.xlsx`);
      toast(`已导出 ${rows.length} 条评论`);
    } catch (e) {
      toast('导出失败：' + e.message);
    }
  };

  function cardHtml(x, type) {
    const id = itemId(x, type);
    const m = getMetaOf(Object.assign({}, x, { __type: type }));
    const checked = state.selected.has(type + ':' + id);
    const cls = ['card'];
    if (checked) cls.push('sel');
    if (m.status === 'pass') cls.push('st-pass');
    if (m.status === 'reject') cls.push('st-reject');
    if (m.status === 'pending') cls.push('st-pending');
    // 子评论缩进显示，一眼看出层级
    if (type === 'comment' && isSubComment(x)) cls.push('cmt-reply');

    // 标题
    let title = '';
    let url = '';
    let authorName = '', fansRaw = null, diggRaw = null, timeSec = 0;
    let missing = x._missing || [];

    if (type === 'video') {
      title = x.desc || '(无描述)';
      url = x.aweme_id ? `https://www.douyin.com/video/${x.aweme_id}` : '';
      authorName = (x.author && x.author.nickname) || '';
      fansRaw = x.author && x.author.follower_count;
      diggRaw = x.statistics && x.statistics.digg_count;
      timeSec = x.create_time;
    } else if (type === 'author') {
      title = x.nickname || '(无昵称)';
      url = x.sec_uid ? `https://www.douyin.com/user/${x.sec_uid}` : '';
      authorName = x.unique_id || '';
      fansRaw = x.follower_count;
      diggRaw = x.total_favorited;
      timeSec = x._collectedAt ? Math.floor(x._collectedAt / 1000) : 0;
    } else {
      title = x.text || '(空评论)';
      url = x.aweme_id ? `https://www.douyin.com/video/${x.aweme_id}` : '';
      authorName = (x.user && x.user.nickname) || '';
      diggRaw = x.digg_count;
      timeSec = x.create_time;
    }

    // 粉丝数：接口未返回显示「—」，真实 0 显示 0
    const fansMissing = missing.indexOf('fans') >= 0;
    const diggMissing = missing.indexOf('digg') >= 0;
    const fansTxt = statText(fansRaw, fansMissing);
    const diggTxt = statText(diggRaw, diggMissing);

    const metaParts = [];
    if (authorName) metaParts.push('@' + esc(authorName));
    // 评论没有「粉丝数」这个概念，显示「粉丝 —」只会让人以为数据缺失
    if (type !== 'comment') {
      metaParts.push(fansTxt === null
        ? '<span class="na" title="原接口未返回粉丝数">粉丝 —</span>'
        : `粉丝 <b>${fansTxt}</b>`);
    }
    if (diggTxt !== null) metaParts.push(`赞 <b>${diggTxt}</b>`);
    if (type === 'comment' && x.ip_label) metaParts.push(esc(x.ip_label));
    if (timeSec) metaParts.push(fmtDate(timeSec));

    const needEnrich = ['fans', 'comment', 'digg'].some(k => missing.includes(k));

    const tags = [];
    if (m.fav) tags.push('<span class="tag">★ 已收藏</span>');
    if (m.group) {
      const g = state.groups.find(g => g.id === m.group);
      if (g) tags.push(`<span class="tag grp">${esc(g.name)}</span>`);
    }
    if (x._keyword) tags.push(`<span class="tag batch">${esc(x._keyword)}</span>`);
    else if (x._source) {
      // 没有关键词 = 不是关键词采集来的（页面顺带触发的推荐/详情接口采到的）
      const SRC = { videoDetail: '详情页', feed: '推荐页', userPost: '达人作品', mix: '合集', search: '搜索' };
      tags.push(`<span class="tag rep">${esc(SRC[x._source] || x._source)}</span>`);
    }
    if (type === 'comment' && isSubComment(x)) {
      tags.push('<span class="tag rep">子评论</span>');
    }
    if (needEnrich) tags.push('<span class="warn">数据不全</span>');

    return `<div class="${cls.join(' ')}" data-id="${esc(id)}">
      <div class="card-head">
        <input type="checkbox" ${checked ? 'checked' : ''} data-act="sel" data-id="${esc(id)}">
        <div class="card-body">
          <div class="title">${esc(title)}</div>
          <div class="meta">${metaParts.join('<span style="color:#dfe3e8">·</span>')}</div>
          ${tags.length ? `<div style="margin-top:4px">${tags.join('')}</div>` : ''}
          <div class="acts">
            <button data-act="fav" data-id="${esc(id)}" data-val="${m.fav ? '0' : '1'}" class="${m.fav ? 'on' : ''}">${m.fav ? '★ 已存' : '☆ 存入'}</button>
            <button data-act="pass" data-id="${esc(id)}" class="pass ${m.status === 'pass' ? 'on' : ''}">通过</button>
            <button data-act="reject" data-id="${esc(id)}" class="reject ${m.status === 'reject' ? 'on' : ''}">拒绝</button>
            ${needEnrich ? `<button data-act="enrich" data-id="${esc(id)}">补全</button>` : ''}
            ${type === 'video' ? `<button data-act="dl" data-id="${esc(id)}" title="${x.play_uri ? '无水印' : '老数据，下载前会自动补地址'}">下载</button>` : ''}
            <button data-act="open" data-id="${esc(id)}" data-val="${esc(url)}">打开</button>
            <button data-act="copy" data-id="${esc(id)}" data-val="${esc(url)}">复制链接</button>
          </div>
        </div>
      </div>
    </div>`;
  }

  function patchMeta(ids, patch) {
    const type = state.type === 'fav' ? 'video' : state.type;
    return withMetaLock(async () => {
      const latest = await storeGet(META_KEY, { video: {}, author: {}, comment: {} });
      const next = {
        video: Object.assign({}, latest.video),
        author: Object.assign({}, latest.author),
        comment: Object.assign({}, latest.comment)
      };
      for (const id of ids) {
        next[type][id] = Object.assign({}, next[type][id] || {}, patch, { ts: Date.now() });
      }
      state.meta = next;
      await storeSet(META_KEY, next);
      render();
    });
  }

  async function handleCardAct(act, id, val) {
    const type = state.type === 'fav' ? 'video' : state.type;

    if (act === 'sel') {
      const k = type + ':' + id;
      if (state.selected.has(k)) state.selected.delete(k);
      else state.selected.add(k);
      render();
      return;
    }
    if (act === 'fav') { await patchMeta([id], { fav: Number(val) }); toast(Number(val) ? '已存入素材库' : '已移出'); return; }
    if (act === 'pass') { await patchMeta([id], { status: 'pass' }); return; }
    if (act === 'reject') { await patchMeta([id], { status: 'reject' }); return; }
    if (act === 'open') { if (val) chrome.tabs.create({ url: val }); return; }
    if (act === 'copy') {
      if (!val) return;
      try { await navigator.clipboard.writeText(val); toast('已复制链接'); } catch (e) { toast('复制失败'); }
      return;
    }
    if (act === 'dl') {
      if (state.bulkBusy) { toast('已有批量操作进行中，请稍候'); return; }
      state.bulkBusy = true;
      toast('正在解析下载地址…');
      try {
        const taskId = 'dl_' + Date.now();
        state.bulkTaskId = taskId;
        const r = await send({
          type: 'DOWNLOAD_MEDIA',
          ids: [id],
          types: ['video', 'image', 'cover'],
          taskId
        });
        if (r && r.ok) {
          const s = r.result || {};
          toast(`已入队 ${s.ok || 0} 个文件` + (s.backfilled ? '（已补全下载地址）' : '') + (s.fail ? `，失败 ${s.fail}` : ''));
          if (s.backfilled) await loadData();
        } else {
          toast((r && r.error) || '下载失败');
        }
      } finally {
        state.bulkBusy = false;
      }
      return;
    }

    if (act === 'enrich') {
      if (state.bulkBusy) { toast('已有批量操作进行中，请稍候'); return; }
      state.bulkBusy = true;
      toast('正在补全…');
      try {
        const taskId = 'en_' + Date.now();
        state.bulkTaskId = taskId;
        const r = await send({ type: 'ENRICH_DATA', kind: type, ids: [id], taskId });
        if (r && r.ok) {
          toast(r.result && r.result.ok ? '补全成功' : '补全失败（页面未返回数据）');
          await loadData();
        } else {
          toast((r && r.error) || '补全失败');
        }
      } finally {
        state.bulkBusy = false;
      }
      return;
    }
  }

  function updateSelInfo() {
    const n = state.selected.size;
    $('bulkbar').classList.toggle('show', n > 0);
    $('selinfo').textContent = `已选 ${n}`;
  }

  $('prev').onclick = () => { state.pageNo--; render(); };
  $('next').onclick = () => { state.pageNo++; render(); };

  // ---- 批量操作 ----
  function selectedIds() {
    const type = state.type === 'fav' ? 'video' : state.type;
    return Array.from(state.selected)
      .filter(k => k.startsWith(type + ':'))
      .map(k => k.slice(type.length + 1));
  }

  $('btnSelAll').onclick = () => {
    const type = state.type === 'fav' ? 'video' : state.type;
    const start = (state.pageNo - 1) * PAGE_SIZE;
    const rows = state.filtered.slice(start, start + PAGE_SIZE);
    const allSel = rows.every(x => state.selected.has(type + ':' + itemId(x, type)));
    rows.forEach(x => {
      const k = type + ':' + itemId(x, type);
      if (allSel) state.selected.delete(k); else state.selected.add(k);
    });
    render();
  };

  $('btnFavSel').onclick = async () => { await patchMeta(selectedIds(), { fav: 1 }); toast('已加入素材库'); };
  $('btnPass').onclick = async () => { await patchMeta(selectedIds(), { status: 'pass' }); toast('已标记通过'); };
  $('btnReject').onclick = async () => { await patchMeta(selectedIds(), { status: 'reject' }); toast('已标记拒绝'); };

  $('btnCopySel').onclick = async () => {
    const type = state.type === 'fav' ? 'video' : state.type;
    const ids = selectedIds();
    const urls = state.filtered
      .filter(x => ids.includes(itemId(x, type)))
      .map(x => type === 'video' ? `https://www.douyin.com/video/${x.aweme_id}`
              : type === 'author' ? `https://www.douyin.com/user/${x.sec_uid}`
              : (x.aweme_id ? `https://www.douyin.com/video/${x.aweme_id}` : ''))
      .filter(Boolean);
    if (!urls.length) { toast('没有链接'); return; }
    try { await navigator.clipboard.writeText(urls.join('\n')); toast(`已复制 ${urls.length} 条`); }
    catch (e) { toast('复制失败'); }
  };

  $('btnDelSel').onclick = async () => {
    if (state.bulkBusy) { toast('已有操作进行中，请稍候'); return; }
    const ids = selectedIds();
    if (!ids.length) return;
    if (!confirm(`确定删除选中的 ${ids.length} 条数据？不可恢复。`)) return;
    state.bulkBusy = true;
    try {
      const type = state.type === 'fav' ? 'video' : state.type;
      const r = await send({ type: 'DELETE_ITEMS', kind: type, ids });
      if (!r || !r.ok) {
        toast((r && r.error) || '删除失败');
        return;
      }
      state.selected.clear();
      if (type === 'comment' && state.cmtVideoId) {
        const left = state.items.filter(c => String(c.aweme_id) === state.cmtVideoId && !ids.includes(String(c.cid)));
        if (!left.length) state.cmtVideoId = '';
      }
      toast(`已删除 ${r.removed || ids.length} 条`);
      await loadData();
    } finally {
      state.bulkBusy = false;
    }
  };

  $('btnUpdate').onclick = async () => {
    if (state.bulkBusy) { toast('已有批量操作进行中，请稍候'); return; }
    const ids = selectedIds();
    if (!ids.length) return;
    const type = state.type === 'fav' ? 'video' : state.type;
    if (type === 'comment') { toast('评论不支持重采'); return; }
    if (!confirm(`重新采集选中的 ${ids.length} 条？会打开页面逐条重采，覆盖旧数据。`)) return;
    state.bulkBusy = true;
    const taskId = 'up_' + Date.now();
    state.bulkTaskId = taskId;
    $('btnShotZip').style.display = 'none';
    $('proginfo').textContent = `重采中 0/${ids.length}…`;
    $('progbar2').classList.add('show');
    try {
      const r = await send({ type: 'UPDATE_DATA', kind: type, ids, taskId });
      $('progbar2').classList.remove('show');
      if (r && r.ok && r.result) { toast(`重采完成：成功 ${r.result.ok}，失败 ${r.result.fail}`); await loadData(); }
      else toast((r && r.error) || '重采失败');
    } finally {
      state.bulkBusy = false;
    }
  };

  $('btnEnrich').onclick = async () => {
    if (state.bulkBusy) { toast('已有批量操作进行中，请稍候'); return; }
    const ids = selectedIds();
    if (!ids.length) return;
    const type = state.type === 'fav' ? 'video' : state.type;
    if (type === 'comment') { toast('评论无需补全'); return; }
    if (!confirm(`补全选中的 ${ids.length} 条数据？会逐条打开页面获取完整粉丝数/评论数。`)) return;
    state.bulkBusy = true;
    const taskId = 'en_' + Date.now();
    state.bulkTaskId = taskId;
    $('btnShotZip').style.display = 'none';
    $('proginfo').textContent = `补全中 0/${ids.length}…`;
    $('progbar2').classList.add('show');
    try {
      const r = await send({ type: 'ENRICH_DATA', kind: type, ids, taskId });
      $('progbar2').classList.remove('show');
      if (r && r.ok && r.result) { toast(`补全完成：成功 ${r.result.ok}，失败 ${r.result.fail}`); await loadData(); }
      else toast((r && r.error) || '补全失败');
    } finally {
      state.bulkBusy = false;
    }
  };

  // ---- P1/P2：批量下载 ----
  async function runDownload(ids, scope, all) {
    if (state.bulkBusy) { toast('已有批量操作进行中，请稍候'); return; }
    state.bulkBusy = true;
    const types = all ? ['video', 'image', 'cover', 'music'] : ['video', 'image'];
    const taskId = 'dl_' + Date.now();
    state.bulkTaskId = taskId;
    $('btnShotZip').style.display = 'none';
    $('proginfo').textContent = '正在解析下载地址…';
    $('progbar2').classList.add('show');
    try {
      const r = await send({
        type: 'DOWNLOAD_MEDIA',
        ids: ids || undefined,
        scope: scope,
        types: types,
        taskId
      });
      $('progbar2').classList.remove('show');
      if (r && r.ok) {
        const s = r.result || {};
        toast(
          `已入队 ${s.ok || 0} 个文件` +
          (s.backfilled ? `，自动补全地址 ${s.backfilled} 条` : '') +
          (s.skipped ? `，跳过 ${s.skipped} 条（无可用地址）` : '') +
          (s.fail ? `，失败 ${s.fail}` : '')
        );
        if (s.backfilled) await loadData();
      } else {
        toast((r && r.error) || '下载失败');
      }
    } finally {
      state.bulkBusy = false;
    }
  }

  $('btnDlMedia').onclick = () => {
    const type = state.type === 'fav' ? 'video' : state.type;
    if (type !== 'video') { toast('请切到「视频」标签页'); return; }
    const ids = selectedIds();
    if (ids.length) {
      if (!confirm(`下载选中 ${ids.length} 条视频/图集（无水印）？\n老数据没有下载地址的会自动补一次详情。`)) return;
      runDownload(ids, undefined, false);
    } else {
      if (!confirm('当前没有勾选，改为下载「本次采集」批次的全部视频/图集？')) return;
      runDownload(null, 'last', false);
    }
  };

  $('btnDlAll').onclick = () => {
    const type = state.type === 'fav' ? 'video' : state.type;
    if (type !== 'video') { toast('请切到「视频」标签页'); return; }
    const ids = selectedIds();
    if (!ids.length) { toast('先勾选视频（或把按钮换成下载本批次用「下载视频」）'); return; }
    if (!confirm(
      `下载选中 ${ids.length} 条的全部素材（视频/图集 + 封面 + 音乐）？\n\n` +
      '⚠️ 请先关掉浏览器设置里的「下载前询问每个文件的保存位置」，否则会弹很多另存为框。'
    )) return;
    runDownload(ids, undefined, true);
  };

  // ---- P4：批量导出评论 ----
  $('btnComment').onclick = async () => {
    if (state.bulkBusy) { toast('已有批量操作进行中，请稍候'); return; }
    const type = state.type === 'fav' ? 'video' : state.type;
    if (type !== 'video') { toast('请切到「视频」标签页选视频'); return; }
    let ids = selectedIds();
    let fromPage = false;
    if (!ids.length) {
      const start = (state.pageNo - 1) * PAGE_SIZE;
      ids = state.filtered.slice(start, start + PAGE_SIZE)
        .map(x => x && x.aweme_id).filter(Boolean);
      fromPage = true;
    }
    if (!ids.length) { toast('没有可采集的视频'); return; }
    const limit = Math.max(1, Math.min(2000, Number($('cmtLimit').value) || 100));
    $('cmtLimit').value = limit;
    if (!confirm(
      `${fromPage ? '（未勾选，使用当前页）' : ''}采集 ${ids.length} 条视频，每条最多 ${limit} 条评论（含子评论）？\n\n` +
      '评论会作为新批次入库，去「导出」页选「本次采集」即可导出。'
    )) return;

    state.bulkBusy = true;
    const taskId = 'cm_' + Date.now();
    state.bulkTaskId = taskId;
    $('btnShotZip').style.display = 'none';
    $('proginfo').textContent = `评论采集 0/${ids.length}…`;
    $('progbar2').classList.add('show');
    try {
      const r = await send({
        type: 'COMMENT_COLLECT',
        ids: ids,
        limit: limit,
        taskId
      });
      $('progbar2').classList.remove('show');
      if (r && r.ok) {
        const s = r.result || {};
        const parts = [`采到 ${s.saved || 0} 条评论`];
        if (s.empty) parts.push(`${s.empty} 条无评论`);
        if (s.fail) parts.push(`${s.fail} 条失败`);
        toast(parts.join('，'), 3500);

        if (!s.saved) {
          const reasons = (s.failed || []).map(x => x.error).filter(Boolean).slice(0, 3);
          const hint = s.fail
            ? '\n\n可能原因：\n· 主动请求通道没通（去设置页点「测试主动请求通道」）\n· 抖音正在风控（换个页面/稍后再试）'
            : '';
          alert('这次没有采到评论。\n\n' + (reasons.length ? reasons.map(x => '· ' + x).join('\n') : '接口返回为空') + hint);
        }
        await refreshStats();
        if (state.page === 'data') await loadData();
      } else {
        toast((r && r.error) || '评论采集失败', 3500);
        if (r && r.error) alert('评论采集失败：' + r.error);
      }
    } finally {
      state.bulkBusy = false;
    }
  };

  $('btnShot').onclick = async () => {
    if (state.bulkBusy) { toast('已有批量操作进行中，请稍候'); return; }
    const type = state.type === 'fav' ? 'video' : state.type;
    if (type === 'comment') { toast('评论不支持截图'); return; }
    const ids = selectedIds();
    if (!ids.length) return;
    if (!confirm(`对选中的 ${ids.length} 条逐条截图？过程中浏览器会切页。`)) return;
    state.bulkBusy = true;
    const taskId = 'sh_' + Date.now();
    state.bulkTaskId = taskId;
    $('btnShotZip').style.display = 'none';
    $('proginfo').textContent = `截图 0/${ids.length}…`;
    $('progbar2').classList.add('show');
    try {
      const r = await send({
        type: 'CAPTURE_BATCH',
        taskId,
        targets: ids.map(id => ({ id, type }))
      });
      if (r && r.ok && r.result) {
        $('proginfo').textContent = `截图完成：成功 ${r.result.ok}，失败 ${r.result.fail}`;
        if (r.result.ok > 0) $('btnShotZip').style.display = '';
      } else {
        $('proginfo').textContent = '截图失败：' + ((r && r.error) || '未知');
      }
    } finally {
      state.bulkBusy = false;
    }
  };

  $('btnShotZip').onclick = async () => {
    const r = await send({ type: 'GET_SHOTS' });
    if (!r || !r.ok) { toast('读取截图失败'); return; }
    const shots = r.shots || {};
    const ids = Object.keys(shots);
    if (!ids.length) { toast('没有截图'); return; }
    const files = [];
    let i = 0;
    for (const id of ids) {
      const b64 = String(shots[id].dataUrl || '').split(',')[1] || '';
      if (!b64) continue;
      try {
        const bin = atob(b64);
        const u8 = new Uint8Array(bin.length);
        for (let j = 0; j < bin.length; j++) u8[j] = bin.charCodeAt(j);
        files.push({ name: `${i++}_${shots[id].type || 'video'}_${id}.jpg`, data: u8 });
      } catch (e) {}
    }
    if (!files.length) { toast('截图数据为空'); return; }
    const zip = window.DYZip.buildZip(files);
    const blob = new Blob([zip], { type: 'application/zip' });
    downloadBlob(blob, `DY_screenshots_${stamp()}.zip`);
    toast(`已打包 ${files.length} 张`);
  };

  $('btnNewGroup').onclick = async () => {
    const name = prompt('分组名称');
    if (!name || !name.trim()) return;
    const g = { id: 'g_' + Date.now(), name: name.trim(), ts: Date.now() };
    await withMetaLock(async () => {
      const latest = await storeGet(GROUPS_KEY, []);
      latest.push(g);
      state.groups = latest;
      await storeSet(GROUPS_KEY, latest);
    });
    const ids = selectedIds();
    if (ids.length) await patchMeta(ids, { group: g.id });
    toast('已创建分组');
    renderGroupSelect();
  };

  function renderGroupSelect() {
    const sel = $('group');
    const cur = sel.value;
    sel.innerHTML = '<option value="">全部分组</option>' +
      state.groups.map(g => `<option value="${esc(g.id)}">${esc(g.name)}</option>`).join('');
    if (cur && state.groups.some(g => g && g.id === cur)) sel.value = cur;
  }

  // ==================== 导出页 ====================
  const EXP_COLS = {
    video: () => window.DYMapper.VIDEO_COLUMNS,
    author: () => window.DYMapper.AUTHOR_COLUMNS,
    comment: () => window.DYMapper.COMMENT_COLUMNS
  };

  /**
   * 可选的全部列 = 原版列 + 扩展列。
   * 扩展列（如「一级评论ID」「视频链接」）默认不勾，勾了才出现在导出文件里，
   * 这样默认导出仍与原版 xlsx 的列完全一致。
   */
  function allCols(type) {
    const base = EXP_COLS[type]();
    const def = window.DYMapper.TABLES[type];
    return base.concat((def && def.extras) || []);
  }

  function renderCols() {
    const cols = allCols(state.expType);
    if (!state.pickedCols || !state.pickedCols.length || state._colType !== state.expType) {
      state.pickedCols = EXP_COLS[state.expType]().map(c => c.title);
      state._colType = state.expType;
    }
    $('colCount').textContent = `（${state.pickedCols.length} / ${cols.length}）`;
    $('colbox').innerHTML = cols.map(c => `
      <label>
        <input type="checkbox" data-col="${esc(c.title)}" ${state.pickedCols.includes(c.title) ? 'checked' : ''}>
        ${esc(c.title)}
      </label>`).join('');
    $('colbox').querySelectorAll('input[data-col]').forEach(cb => {
      cb.onchange = () => {
        const t = cb.dataset.col;
        if (cb.checked) { if (!state.pickedCols.includes(t)) state.pickedCols.push(t); }
        else state.pickedCols = state.pickedCols.filter(x => x !== t);
        $('colCount').textContent = `（${state.pickedCols.length} / ${cols.length}）`;
      };
    });
  }

  $('expType').addEventListener('change', () => {
    state.expType = $('expType').value;
    renderCols();
    refreshExportCount();
  });
  $('expScope').addEventListener('change', () => {
    state.exportScope = $('expScope').value;
    $('batchPickWrap').style.display = state.exportScope === 'custom' ? '' : 'none';
    refreshExportCount();
  });
  $('expBatch').addEventListener('change', refreshExportCount);

  async function fetchExportRows() {
    const scope = state.exportScope;
    let batchId = null;
    if (scope === 'custom') batchId = $('expBatch').value || null;

    const r = await send({
      type: 'GET_DATA',
      kind: state.expType,
      scope: scope === 'last' ? 'last' : 'all',
      batchId: batchId
    });
    let rows = (r && r.ok) ? (r.list || []) : [];

    // 视频表：用达人表补全「抖音号」「达人简介」等视频接口不返回的字段
    if (state.expType === 'video' && rows.length) {
      const au = await send({ type: 'GET_DATA', kind: 'author', scope: 'all' });
      const index = {};
      ((au && au.ok && au.list) || []).forEach(a => {
        if (a && a.sec_uid) index[a.sec_uid] = a;
      });
      rows = window.DYMapper.enrichVideos(rows, index);
    }

    return rows;
  }

  async function refreshExportCount() {
    const rows = await fetchExportRows();
    $('expCount').textContent = rows.length;
    return rows;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    chrome.downloads.download({ url, filename, saveAs: true }, () => {
      const err = chrome.runtime.lastError;
      if (err) toast('下载失败：' + err.message);
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    });
  }

  function stamp() {
    const d = new Date();
    const p = x => String(x).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
  }

  $('btnExport').onclick = async () => {
    const btn = $('btnExport');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const rows = await fetchExportRows();
      if (!rows.length) { toast('当前范围没有数据'); return; }
      if (!state.pickedCols.length) { toast('请至少选一列'); return; }

      const sheet = window.DYMapper.toSheet(state.expType, rows, state.pickedCols);
      const base = `DY_${state.expType}_${stamp()}`;

      if ($('expFormat').value === 'xlsx') {
        const blob = window.DYXlsx.buildXlsx([sheet.header].concat(sheet.body), {
          sheetName: sheet.name,
          colWidths: sheet.columns.map(c => c.width || 18)
        });
        downloadBlob(blob, base + '.xlsx');
      } else if ($('expFormat').value === 'csv') {
        const esc2 = v => {
          const s = v == null ? '' : String(v);
          return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
        };
        const lines = [sheet.header.map(esc2).join(',')]
          .concat(sheet.body.map(r => r.map(esc2).join(',')));
        const csv = '\ufeff' + lines.join('\r\n');
        downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), base + '.csv');
      } else {
        downloadBlob(new Blob([JSON.stringify(rows, null, 2)], { type: 'application/json' }), base + '.json');
      }
      toast(`已导出 ${rows.length} 条`);
    } catch (e) {
      toast('导出失败：' + e.message);
    } finally {
      btn.disabled = false;
    }
  };

  $('btnCopyTsv').onclick = async () => {
    const rows = await fetchExportRows();
    if (!rows.length) { toast('当前范围没有数据'); return; }
    if (!state.pickedCols.length) { toast('请至少选一列'); return; }
    const sheet = window.DYMapper.toSheet(state.expType, rows, state.pickedCols);
    const clean = v => String(v == null ? '' : v).replace(/[\t\r\n]/g, ' ');
    const text = [sheet.header.map(clean).join('\t')]
      .concat(sheet.body.map(r => r.map(clean).join('\t'))).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast(`已复制 ${rows.length} 行，可直接粘进 Excel`);
    } catch (e) {
      toast('复制失败');
    }
  };

  $('btnExportShots').onclick = () => $('btnShotZip').click();

  // ==================== 设置页 ====================
  function renderWorkbenchStatus(s, updateInputs) {
    if (!s) return;
    if (updateInputs) {
      $('workbenchEnabled').value = String(!!s.enabled);
      $('workbenchUrl').value = s.baseUrl || 'http://127.0.0.1:4173';
      $('workbenchToken').placeholder = s.hasToken ? '配对码已保存；留空保持原值' : '粘贴工作台配对码';
    }
    const last = s.lastSuccessAt ? new Date(s.lastSuccessAt).toLocaleString() : '尚未同步';
    $('workbenchStatus').textContent = !s.enabled ? '自动同步已关闭。原有采集功能可继续使用。'
      : `${s.syncing ? '正在同步' : '自动同步已开启'} · 待同步 ${s.pending} 条 · 最近成功：${last}` + (s.lastError ? `\n${s.lastError}` : '');
    $('workbenchStatus').style.whiteSpace = 'pre-wrap';
    $('workbenchStatus').style.color = s.lastError ? '#a34327' : '';
  }
  async function loadWorkbenchStatus(updateInputs) {
    const r = await send({ type: 'WORKBENCH_STATUS' });
    if (r.ok) renderWorkbenchStatus(r.status, updateInputs);
    else $('workbenchStatus').textContent = r.error || '暂时无法读取同步状态，请重新加载扩展';
  }
  $('btnWorkbenchConnect').onclick = async () => {
    const button = $('btnWorkbenchConnect'); button.disabled = true;
    try {
      const result = await send({ type: 'WORKBENCH_CONNECT', config: { baseUrl: $('workbenchUrl').value } });
      if (!result?.ok) throw new Error(result?.error || '无法连接本机工作台');
      renderWorkbenchStatus(result.status, true);
      toast('已连接并开启自动同步，正在补齐历史数据');
    } catch (error) { toast(String(error.message || error).includes('message port') ? '插件后台已更新，请关闭面板，在扩展管理页重新加载后再打开。' : error.message, 5000); }
    finally { button.disabled = false; }
  };
  $('btnWorkbenchSave').onclick = async () => {
    const button = $('btnWorkbenchSave');
    button.disabled = true;
    try {
      const r = await send({ type: 'WORKBENCH_CONFIGURE', config: {
        enabled: $('workbenchEnabled').value === 'true',
        baseUrl: $('workbenchUrl').value,
        token: $('workbenchToken').value
      } });
      if (!r.ok) { toast(r.error || '保存失败', 4000); return; }
      $('workbenchToken').value = '';
      renderWorkbenchStatus(r.status, true);
      toast(r.status.enabled ? '已开启同步，正在补齐历史数据' : '自动同步已关闭');
    } finally { button.disabled = false; }
  };
  $('btnWorkbenchTest').onclick = async () => {
    const button = $('btnWorkbenchTest');
    button.disabled = true;
    try {
      const r = await send({ type: 'WORKBENCH_TEST' });
      toast(r.ok ? r.message || '工作台连接正常' : r.error || '连接失败', 5000);
      await loadWorkbenchStatus(false);
    } finally { button.disabled = false; }
  };
  $('btnWorkbenchSync').onclick = async () => {
    const button = $('btnWorkbenchSync');
    button.disabled = true;
    try {
      const r = await send({ type: 'WORKBENCH_SYNC_NOW' });
      if (r.ok) { renderWorkbenchStatus(r.status, false); toast(r.status.lastError || (r.status.enabled ? '同步检查完成' : '请先启用并保存工作台连接'), 4000); }
      else toast(r.error || '同步失败', 4000);
    } finally { button.disabled = false; }
  };

  async function loadSettings() {
    const r = await send({ type: 'GET_SETTINGS' });
    if (!r || !r.ok) return;
    const s = r.settings;
    $('minDelay').value = s.minDelay;
    $('maxDelay').value = s.maxDelay;
    $('pageTimeout').value = s.pageTimeout;
    $('scrollTimes').value = s.scrollTimes;
    $('scrollDelay').value = s.scrollDelay;
    $('openInForeground').value = String(!!s.openInForeground);
    $('fastMode').value = String(!!s.fastMode);
    $('passiveCollect').value = String(!!s.passiveCollect);
  }

  $('btnSaveSettings').onclick = async () => {
    const minDelay = Math.max(500, Number($('minDelay').value) || 2500);
    const maxDelay = Math.max(minDelay, Number($('maxDelay').value) || 6000);
    const pageTimeout = Math.max(5000, Number($('pageTimeout').value) || 20000);
    const scrollTimes = Math.max(0, Math.min(20, Number.isFinite(Number($('scrollTimes').value)) ? Number($('scrollTimes').value) : 3));
    const scrollDelay = Math.max(300, Number($('scrollDelay').value) || 1500);
    $('minDelay').value = minDelay;
    $('maxDelay').value = maxDelay;
    $('pageTimeout').value = pageTimeout;
    $('scrollTimes').value = scrollTimes;
    $('scrollDelay').value = scrollDelay;

    const s = {
      minDelay,
      maxDelay,
      pageTimeout,
      scrollTimes,
      scrollDelay,
      openInForeground: $('openInForeground').value === 'true',
      fastMode: $('fastMode').value === 'true',
      passiveCollect: $('passiveCollect').value === 'true'
    };
    const r = await send({ type: 'SET_SETTINGS', settings: s });
    toast(r && r.ok ? '设置已保存' : ((r && r.error) || '保存失败'));
  };

  $('btnSeenLog').onclick = async () => {
    const data = await storeGet('dy_seen', {});
    const keys = Object.keys(data).slice(0, 60);
    const text = keys.length ? keys.map(k => `${k}  ×${data[k]}`).join('\n') : '（暂无记录）';
    alert('已识别到的接口：\n\n' + text + '\n\n如果为空，说明注入脚本没生效，刷新抖音页面重试。');
  };

  // P3 自检：验证「页面主世界发请求」这条通道是否成立
  $('btnApiTest').onclick = async () => {
    toast('测试中…');
    const r = await send({ type: 'API_PING' });
    if (!r || !r.ok) {
      alert('主动请求通道测试失败：\n' + ((r && r.error) || '未知错误') +
        '\n\n常见原因：\n1. 没有打开任何抖音标签页\n2. 刚装完扩展没刷新抖音页面');
      return;
    }
    const lines = [
      '主动请求通道正常 ✓',
      '耗时：' + r.ms + 'ms',
      '测试视频：' + r.awemeId,
      '识别结果：视频 ' + r.videos + ' 条 / 评论 ' + r.comments + ' 条',
      'play_uri：' + (r.hasPlayUri ? '拿到 ✓（可以无水印下载）' : '接口没返回 ✗'),
      r.playUrl ? ('无水印地址：\n' + r.playUrl) : ''
    ].filter(Boolean);
    alert(lines.join('\n'));
  };

  $('btnClearAll').onclick = async () => {
    if (!confirm('清空全部数据？包括视频、达人、评论、批次记录，不可恢复。')) return;
    const r = await send({ type: 'CLEAR', kind: 'all' });
    if (r && r.ok) {
      state.selected.clear();
      state.cmtVideoId = '';
      state.meta = { video: {}, author: {}, comment: {} };
      state.groups = [];
      state.batches = [];
      state.items = [];
      state.filtered = [];
      state.kw = '';
      state.group = '';
      state.status = '';
      await storeSet(GROUPS_KEY, []);
      renderGroupSelect();
      buildBatchFilter();
      toast('已清空');
      await refreshStats();
      if (state.page === 'data') await loadData();
      if (state.page === 'export') await refreshExportCount();
    } else {
      toast((r && r.error) || '清空失败');
    }
  };

  // ==================== 后台消息 ====================
  chrome.runtime.onMessage.addListener(msg => {
    if (!msg) return;
    if (msg.type === 'WORKBENCH_SYNC_STATUS') renderWorkbenchStatus(msg.status, false);

    if (msg.type === 'DATA_UPDATED') {
      clearTimeout(dataRefreshTimer);
      dataRefreshTimer = setTimeout(() => {
        if (state.page === 'data') loadData();
        else {
          refreshStats().then(() => {
            if (state.page === 'export') refreshExportCount();
          });
        }
      }, 180);
      return;
    }

    // 采集进度：仅响应当前面板发起的任务
    if ((msg.type === 'KEYWORD_PROGRESS' || msg.type === 'BATCH_PROGRESS') && msg.event) {
      if (msg.taskId && state.activeTaskId && msg.taskId !== state.activeTaskId) return;
    }
    if (msg.type === 'KEYWORD_PROGRESS' && msg.event) {
      const e = msg.event;
      const idx = (e.index || 0) + 1;
      const tot = e.total || 1;
      if (e.phase === 'begin') {
        setProg(2, `[${idx}/${tot}] 开始采集「<b>${esc(e.keyword || '')}</b>」`);
      } else if (e.phase === 'progress') {
        const pct = 5 + (e.got / Math.max(1, e.target)) * (85 / tot) + ((idx - 1) / tot) * 85;
        setProg(pct, `[${idx}/${tot}] 「<b>${esc(e.keyword || '')}</b>」已采 <b>${e.got}</b> / ${e.target}`);
      } else if (e.phase === 'scroll') {
        const pct = 5 + (e.got / Math.max(1, e.target)) * (85 / tot) + ((idx - 1) / tot) * 85;
        setProg(pct, `[${idx}/${tot}] 「<b>${esc(e.keyword || '')}</b>」已采 <b>${e.got}</b> / ${e.target} · 滚动 ${e.scrolls} 次`);
      } else if (e.phase === 'wait') {
        setProg(undefined, `[${idx}/${tot}] 随机等待 ${e.delay}ms…`);
      } else if (e.phase === 'done') {
        const cnt = e.count || 0;
        if (cnt === 0) {
          setProg((idx / tot) * 95,
            `[${idx}/${tot}] 「<b>${esc(e.keyword || '')}</b>」<span style="color:#d97706">采到 0 条</span><br>` +
            `<span style="color:#8a8f99">接口响应 ${e.responses || 0} 次。${esc(e.reason || '')}</span>`);
        } else {
          setProg((idx / tot) * 95,
            `[${idx}/${tot}] 「<b>${esc(e.keyword || '')}</b>」完成，采到 ${cnt} 条` +
            (e.reason ? ` <span style="color:#8a8f99">（${esc(e.reason)}）</span>` : ''));
        }
      }
    }

    if (msg.type === 'BATCH_PROGRESS' && msg.event) {
      const e = msg.event;
      const idx = (e.index || 0) + 1;
      const tot = e.total || 1;
      if (e.phase === 'begin') setProg(2, `开始采集 ${tot} 条链接…`);
      else if (e.phase === 'start') setProg((idx / tot) * 90, `[${idx}/${tot}] 打开 ${esc(e.url || '')}`);
      else if (e.phase === 'done') setProg((idx / tot) * 95, `[${idx}/${tot}] 完成`);
      else if (e.phase === 'wait') setProg(undefined, `[${idx}/${tot}] 等待 ${e.delay}ms…`);
    }

    if (msg.taskId && state.bulkTaskId && msg.taskId !== state.bulkTaskId) {
      if (['ENRICH_PROGRESS', 'ENRICH_DONE', 'CAPTURE_PROGRESS', 'CAPTURE_DONE', 'MEDIA_PROGRESS', 'MEDIA_DONE', 'COMMENT_PROGRESS', 'COMMENT_DONE'].includes(msg.type)) {
        return;
      }
    }

    if (msg.type === 'ENRICH_PROGRESS' && msg.event) {
      const e = msg.event;
      const idx = (e.index || 0) + 1;
      $('proginfo').textContent = `补全中 ${idx}/${e.total || 1}…`;
    }
    if (msg.type === 'ENRICH_DONE') {
      $('btnShotZip').style.display = 'none';
    }
    if (msg.type === 'CAPTURE_PROGRESS' && msg.event) {
      const e = msg.event;
      const idx = (e.index || 0) + 1;
      $('proginfo').textContent = `截图 ${idx}/${e.total || 1}…`;
    }

    // ---- P1/P2 下载进度 ----
    if (msg.type === 'MEDIA_PROGRESS' && msg.event) {
      const e = msg.event;
      if (e.phase === 'begin') {
        $('proginfo').textContent = `准备下载 ${e.total} 条…`;
      } else if (e.phase === 'prepare') {
        $('proginfo').textContent =
          `解析 ${e.index}/${e.total} · 待下文件 ${e.files}` +
          (e.backfilled ? ` · 补地址 ${e.backfilled}` : '') +
          (e.skipped ? ` · 跳过 ${e.skipped}` : '');
      } else if (e.phase === 'download') {
        $('proginfo').textContent = `入队 ${e.index}/${e.total} · 成功 ${e.ok} 失败 ${e.fail}`;
      }
    }
    if (msg.type === 'MEDIA_DONE') {
      $('progbar2').classList.add('show');
      if (msg.error) {
        $('proginfo').textContent = '下载失败：' + msg.error;
      } else {
        $('proginfo').textContent =
          `下载完成：已入队 ${msg.ok} 个文件` +
          (msg.skipped ? ` · 跳过 ${msg.skipped} 条` : '') +
          (msg.fail ? ` · 失败 ${msg.fail}` : '');
      }
    }

    // ---- P4 评论采集进度 ----
    if (msg.type === 'COMMENT_PROGRESS' && msg.event) {
      const e = msg.event;
      if (e.phase === 'begin') {
        $('proginfo').textContent = `评论采集 ${e.total} 条视频 × 最多 ${e.limit} 条…`;
      } else if (e.phase === 'video-start') {
        $('proginfo').textContent = `[${e.index + 1}/${e.total}] 正在拉评论…`;
      } else if (e.phase === 'collect') {
        $('proginfo').textContent = `[${e.index + 1}/${e.total}] 已拿到 ${e.got} 条…`;
      } else if (e.phase === 'video-done') {
        $('proginfo').textContent =
          `评论 ${e.index}/${e.total} · 累计 ${e.saved} 条` +
          (e.empty ? ` · 无评论 ${e.empty}` : '') +
          (e.fail ? ` · 失败 ${e.fail}` : '');
      }
    }
    if (msg.type === 'COMMENT_DONE') {
      $('progbar2').classList.add('show');
      if (msg.error) {
        $('proginfo').textContent = '评论采集失败：' + msg.error;
      } else {
        let text = `评论采集完成：${msg.saved} 条（${msg.videos} 条视频`;
        if (msg.empty) text += `，${msg.empty} 条无评论`;
        if (msg.fail) text += `，${msg.fail} 条失败`;
        text += '）';
        if (msg.saved) text += ' → 去导出页选「本次采集」';
        else if (msg.reasons && msg.reasons.length) text += ' → ' + msg.reasons[0];
        $('proginfo').textContent = text;
      }
      if (msg.reasons && msg.reasons.length) console.warn('[DY] 评论采集失败原因:', msg.reasons);
    }
  });

  // ==================== 初始化 ====================
  (async function init() {
    await refreshStats();
    await loadSettings();
    await loadMeta();
    await loadWorkbenchStatus(true);
    renderCols();

    // 默认导出页用「本次采集」范围
    state.exportScope = 'last';
    $('expScope').value = 'last';

    await refreshExportCount();

    // 如果在抖音页面，提示可直接采当前页
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (tab && /douyin\.com/.test(tab.url || '')) {
        setProg(undefined, '');
      }
    } catch (e) {}

    console.log('[DY] 面板已就绪');
  })();

})();
