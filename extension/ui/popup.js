/**
 * popup.js —— 扩展弹窗逻辑
 * 支持两种采集方式：关键词搜索 / 指定链接
 */
(function () {
  'use strict';

  const $ = id => document.getElementById(id);
  let currentTaskId = null;
  let currentMode = 'keyword';

  function escHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function send(msg) {
    return new Promise(resolve => {
      try {
        chrome.runtime.sendMessage(msg, res => {
          if (chrome.runtime.lastError) resolve({ ok: false, error: chrome.runtime.lastError.message });
          else resolve(res || { ok: false, error: '无响应' });
        });
      } catch (e) {
        resolve({ ok: false, error: String(e && e.message || e) });
      }
    });
  }

  // ---------------- Tab 切换 ----------------
  document.querySelectorAll('.tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
      document.querySelectorAll('.pane').forEach(p => p.classList.remove('active'));
      tab.classList.add('active');
      $('pane-' + tab.dataset.pane).classList.add('active');
    });
  });

  // ---------------- 采集方式切换 ----------------
  function setMode(mode) {
    currentMode = mode;
    document.querySelectorAll('.seg-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    $('modeKeyword').style.display = mode === 'keyword' ? 'block' : 'none';
    $('modeUrls').style.display = mode === 'urls' ? 'block' : 'none';
    $('modeHint').innerHTML = mode === 'keyword'
      ? '· 关键词模式：自动打开搜索页，边滚边采，达到设定条数即停。<br>· 页面自身发请求，本扩展只旁路截获，<b>不构造任何签名请求</b>。'
      : '· 链接模式：逐个后台打开链接，捕获页面自己发出的数据。<br>· 每个链接间隔 2.5–6 秒随机，风控友好。';
  }

  document.querySelectorAll('.seg-btn').forEach(btn => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode));
  });

  // 采集类型变化 → 评论只能用链接
  $('collectType').addEventListener('change', () => {
    const isComment = $('collectType').value === 'comment';
    const kwBtn = document.querySelector('.seg-btn[data-mode="keyword"]');
    if (isComment) {
      kwBtn.disabled = true;
      kwBtn.style.opacity = '0.4';
      kwBtn.style.cursor = 'not-allowed';
      setMode('urls');
    } else {
      kwBtn.disabled = false;
      kwBtn.style.opacity = '1';
      kwBtn.style.cursor = 'pointer';
    }
  });

  // ---------------- 统计 ----------------
  async function refreshStats() {
    const res = await send({ type: 'GET_STATS' });
    if (!res || !res.ok) return;
    $('cVideo').textContent = res.videos;
    $('cAuthor').textContent = res.authors;
    $('cComment').textContent = res.comments;
  }

  // ---------------- 工具 ----------------
  function log(msg, cls) {
    const box = $('log');
    const d = document.createElement('div');
    if (cls) d.className = cls;
    d.textContent = msg;
    box.appendChild(d);
    box.scrollTop = box.scrollHeight;
  }

  function setProgress(pct) {
    $('barInner').style.width = Math.max(0, Math.min(100, pct)) + '%';
  }

  function parseLines(text) {
    return (text || '')
      .split(/[\r\n]+/)
      .map(s => s.trim())
      .filter(Boolean)
      .filter((v, i, arr) => arr.indexOf(v) === i);
  }

  // ---------------- 开始采集 ----------------
  $('btnCollect').addEventListener('click', async () => {
    const type = $('collectType').value;
    const btn = $('btnCollect');
    if (btn.disabled) return;

    if (currentMode === 'keyword') {
      const keywords = parseLines($('kwInput').value);
      if (!keywords.length) { alert('请输入至少一个关键词'); return; }

      const targetCount = Math.max(1, Math.min(500, Number($('kwCount').value) || 50));
      $('kwCount').value = targetCount;

      currentTaskId = 'task_' + Date.now();
      $('progress').classList.add('show');
      $('log').innerHTML = '';
      setProgress(0);
      btn.disabled = true;
      btn.textContent = '采集中…';
      log(`关键词模式：${keywords.length} 个词，每词 ${targetCount} 条`);

      const res = await send({
        type: 'KEYWORD_COLLECT',
        taskId: currentTaskId,
        keywords,
        kind: type,
        targetCount,
        sortType: Number($('kwSort').value) || 0,
        publishTime: Number($('kwTime').value) || 0
      });
      btn.disabled = false;
      btn.textContent = '开始采集';
      if (!res || !res.ok) log('采集失败：' + ((res && res.error) || '未知错误'), 'err');
      refreshStats();
      return;
    }

    // 链接模式
    let urls = parseLines($('urlInput').value).filter(u => /douyin\.com/.test(u));
    if (!urls.length) { alert('请输入有效的抖音链接，一行一个'); return; }

    currentTaskId = 'task_' + Date.now();
    $('progress').classList.add('show');
    $('log').innerHTML = '';
    setProgress(0);

    const limit = Math.max(0, Number($('urlCount').value) || 0);
    if (limit > 0 && urls.length > limit) {
      log(`链接 ${urls.length} 条，按设置只采前 ${limit} 条`);
      urls = urls.slice(0, limit);
    }

    const needKeys = type === 'video' ? ['videoDetail']
                   : type === 'author' ? ['userProfile']
                   : ['commentList'];

    btn.disabled = true;
    btn.textContent = '采集中…';
    log(`链接模式：共 ${urls.length} 条`);

    const res = await send({
      type: 'BATCH_COLLECT',
      taskId: currentTaskId,
      kind: type,
      urls,
      needKeys
    });
    btn.disabled = false;
    btn.textContent = '开始采集';
    if (!res || !res.ok) log('采集失败：' + ((res && res.error) || '未知错误'), 'err');
    refreshStats();
  });

  // ---------------- 进度监听 ----------------
  chrome.runtime.onMessage.addListener(msg => {
    if (!msg) return;

    if (msg.type === 'DATA_UPDATED') {
      refreshStats();
      return;
    }

    if (!currentTaskId || msg.taskId !== currentTaskId) return;

    // ---- 关键词模式 ----
    if (msg.type === 'KEYWORD_PROGRESS') {
      const e = msg.event || {};
      const baseTotal = e.total || 1;
      const idxPct = ((e.index || 0) / baseTotal) * 100;

      if (e.phase === 'begin') {
        setProgress(idxPct);
        log(`[${(e.index || 0) + 1}/${baseTotal}] 关键词：${e.keyword}`);
      } else if (e.phase === 'progress') {
        const innerPct = e.target ? Math.min(1, (e.got || 0) / e.target) * (100 / baseTotal) : 0;
        setProgress(idxPct + innerPct);
        log(`  已采集 ${e.got}/${e.target}`);
      } else if (e.phase === 'scroll') {
        const innerPct = e.target ? Math.min(1, (e.got || 0) / e.target) * (100 / baseTotal) : 0;
        setProgress(idxPct + innerPct);
        const si = e.scrollInfo || {};
        const where = si.used ? ` [${si.used}]` : '';
        const pos = (si.containerTop != null) ? ` 容器位置 ${Math.round(si.containerTop)}` : '';
        log(`  第 ${e.scrolls} 次滚动${where}${pos} · 已采 ${e.got}/${e.target}`);
      } else if (e.phase === 'done') {
        setProgress(((e.index || 0) + 1) / baseTotal * 100);
        const cnt = e.count || 0;
        if (cnt === 0) {
          log(`  ✗ 「${e.keyword}」采到 0 条：${e.reason || '无数据'}`, 'err');
        } else {
          log(`  ✓ 「${e.keyword}」完成，共 ${cnt} 条${e.reason ? '（' + e.reason + '）' : ''}`, 'ok');
        }
      } else if (e.phase === 'wait') {
        log(`  等待 ${(e.delay / 1000).toFixed(1)}s…`);
      }
    }

    if (msg.type === 'KEYWORD_DONE') {
      setProgress(100);
      if (msg.error) log(`采集失败：${msg.error}`, 'err');
      else log(`全部完成：${msg.total} 个关键词，共采集 ${msg.got} 条`, 'ok');
      refreshStats();
    }

    // ---- 链接模式 ----
    if (msg.type === 'BATCH_PROGRESS') {
      const e = msg.event || {};
      if (e.phase === 'start') {
        setProgress((e.index / Math.max(1, e.total)) * 100);
        log(`[${e.index + 1}/${e.total}] 打开 ${e.url}`);
      } else if (e.phase === 'done') {
        log(e.ok ? '  ✓ 已捕获' : '  ✗ 超时未捕获', e.ok ? 'ok' : 'err');
      } else if (e.phase === 'wait') {
        log(`  等待 ${(e.delay / 1000).toFixed(1)}s…`);
      }
    }

    if (msg.type === 'BATCH_DONE') {
      setProgress(100);
      if (msg.error) log(`采集失败：${msg.error}`, 'err');
      else log(`完成：成功 ${msg.ok} / ${msg.total}，失败 ${msg.failed}`, msg.failed ? 'err' : 'ok');
      refreshStats();
    }
  });

  // ---------------- 导出 ----------------
  function renderColumns() {
    const type = $('exportType').value;
    const def = window.DYMapper.TABLES[type];
    const box = $('colBox');
    box.innerHTML = '';
    def.columns.forEach((c, i) => {
      const label = document.createElement('label');
      label.style.cssText = 'display:inline-block;width:48%;font-size:12px;margin:2px 0';
      const title = escHtml(c.title);
      label.innerHTML = `<input type="checkbox" id="col_${i}" value="${title}" checked> ${title}`;
      box.appendChild(label);
    });
  }

  function selectedColumns() {
    return Array.from($('colBox').querySelectorAll('input[type=checkbox]:checked')).map(c => c.value);
  }

  $('exportType').addEventListener('change', renderColumns);

  async function fetchData(kind) {
    const res = await send({ type: 'GET_DATA', kind });
    let rows = (res && res.ok && res.list) || [];
    if (kind === 'video' && rows.length) {
      const au = await send({ type: 'GET_DATA', kind: 'author' });
      const index = {};
      ((au && au.ok && au.list) || []).forEach(a => {
        if (a && a.sec_uid) index[a.sec_uid] = a;
      });
      rows = window.DYMapper.enrichVideos(rows, index);
    }
    return rows;
  }

  function stamp() {
    const d = new Date();
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  }

  function downloadBlob(blob, filename) {
    const url = URL.createObjectURL(blob);
    chrome.downloads.download({ url, filename, saveAs: true }, () => {
      void chrome.runtime.lastError;
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    });
  }

  $('btnXlsx').addEventListener('click', async () => {
    const type = $('exportType').value;
    const cols = selectedColumns();
    if (!cols.length) { alert('请至少选择一列'); return; }
    const rows = await fetchData(type);
    if (!rows.length) { alert('暂无数据，请先采集'); return; }

    const s = window.DYMapper.toSheet(type, rows, cols);
    const aoa = [s.header].concat(s.body);
    const blob = window.DYXlsx.buildXlsx(aoa, {
      sheetName: s.name,
      colWidths: s.columns.map(c => c.width || 18)
    });
    downloadBlob(blob, `DY_${s.name}_${stamp()}.xlsx`);
  });

  $('btnCsv').addEventListener('click', async () => {
    const type = $('exportType').value;
    const cols = selectedColumns();
    if (!cols.length) { alert('请至少选择一列'); return; }
    const rows = await fetchData(type);
    if (!rows.length) { alert('暂无数据，请先采集'); return; }

    const s = window.DYMapper.toSheet(type, rows, cols);
    const esc = v => {
      const str = v == null ? '' : String(v);
      return /[",\n\r]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
    };
    const lines = [s.header.map(esc).join(',')]
      .concat(s.body.map(r => r.map(esc).join(',')));
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    downloadBlob(blob, `DY_${s.name}_${stamp()}.csv`);
  });

  $('btnCopy').addEventListener('click', async () => {
    const type = $('exportType').value;
    const cols = selectedColumns();
    if (!cols.length) { alert('请至少选择一列'); return; }
    const rows = await fetchData(type);
    if (!rows.length) { alert('暂无数据，请先采集'); return; }

    const s = window.DYMapper.toSheet(type, rows, cols);
    const clean = v => String(v == null ? '' : v).replace(/[\t\r\n]/g, ' ');
    const lines = [s.header.map(clean).join('\t')]
      .concat(s.body.map(r => r.map(clean).join('\t')));

    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      $('btnCopy').textContent = '已复制 ✓';
      setTimeout(() => { $('btnCopy').textContent = '复制到剪贴板（可直接粘 Excel）'; }, 1500);
    } catch (e) {
      alert('复制失败：' + e.message);
    }
  });

  // ---------------- 设置 ----------------
  async function loadSettings() {
    const res = await send({ type: 'GET_SETTINGS' });
    if (!res || !res.ok) return;
    const s = res.settings;
    $('minDelay').value = s.minDelay;
    $('maxDelay').value = s.maxDelay;
    $('pageTimeout').value = s.pageTimeout;
    $('scrollTimes').value = s.scrollTimes;
    $('openInForeground').value = s.openInForeground ? '1' : '0';
  }

  $('btnSaveSetting').addEventListener('click', async () => {
    const minDelay = Math.max(500, Number($('minDelay').value) || 2500);
    const maxDelay = Math.max(minDelay, Number($('maxDelay').value) || 6000);
    const pageTimeout = Math.max(5000, Number($('pageTimeout').value) || 20000);
    const scrollTimes = Math.max(0, Math.min(20, Number.isFinite(Number($('scrollTimes').value)) ? Number($('scrollTimes').value) : 3));
    $('minDelay').value = minDelay;
    $('maxDelay').value = maxDelay;
    $('pageTimeout').value = pageTimeout;
    $('scrollTimes').value = scrollTimes;

    const r = await send({
      type: 'SET_SETTINGS',
      settings: {
        minDelay,
        maxDelay,
        pageTimeout,
        scrollTimes,
        openInForeground: $('openInForeground').value === '1'
      }
    });
    if (r && r.ok) {
      $('btnSaveSetting').textContent = '已保存 ✓';
      setTimeout(() => { $('btnSaveSetting').textContent = '保存设置'; }, 1500);
    } else {
      alert('保存失败：' + ((r && r.error) || '未知错误'));
    }
  });

  $('btnClearVideo').addEventListener('click', async () => {
    if (!confirm('确定清空所有视频数据？')) return;
    await send({ type: 'CLEAR', kind: 'video' });
    refreshStats();
  });

  $('btnClearAll').addEventListener('click', async () => {
    if (!confirm('确定清空全部数据（视频 / 达人 / 评论）？不可恢复。')) return;
    await send({ type: 'CLEAR', kind: 'all' });
    refreshStats();
  });

  // ---------------- 接口日志（调试用） ----------------
  async function getSeen() {
    const o = await chrome.storage.local.get('dy_seen');
    return o.dy_seen || {};
  }

  async function renderSeen() {
    const seen = await getSeen();
    const box = $('seenBox');
    const keys = Object.keys(seen).sort((a, b) => seen[b] - seen[a]);
    if (!keys.length) {
      box.innerHTML = '<div style="color:#999">暂无记录。请先打开抖音页面或跑一次采集。</div>';
    } else {
      box.innerHTML = keys.map(k =>
        `<div><span style="color:#fe2c55">${String(seen[k]).padStart(3)}</span>  ${escHtml(k)}</div>`
      ).join('');
    }
    box.style.display = 'block';
  }

  $('btnShowSeen').addEventListener('click', renderSeen);

  $('btnCopySeen').addEventListener('click', async () => {
    const seen = await getSeen();
    const keys = Object.keys(seen).sort((a, b) => seen[b] - seen[a]);
    if (!keys.length) {
      // 不弹 alert，直接在结果框里提示，避免打断
      $('seenBox').innerHTML = '<div style="color:#dc3545">还没有记录。请先打开抖音页面或跑一次采集，再回来看。</div>';
      $('seenBox').style.display = 'block';
      return;
    }
    const text = keys.map(k => `${String(seen[k]).padStart(4)}  ${k}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      $('btnCopySeen').textContent = '已复制 ✓';
      setTimeout(() => { $('btnCopySeen').textContent = '复制日志'; }, 1500);
      $('seenBox').innerHTML = '<div style="color:#14a44d">已复制到剪贴板，直接粘贴给我即可。</div>' +
        keys.map(k => `<div><span style="color:#fe2c55">${String(seen[k]).padStart(3)}</span>  ${escHtml(k)}</div>`).join('');
      $('seenBox').style.display = 'block';
    } catch (e) {
      $('seenBox').innerHTML = '<div style="white-space:pre-wrap;color:#555">' + escHtml(text) + '</div>';
      $('seenBox').style.display = 'block';
    }
  });

  // ---------------- 其他 ----------------
  $('btnOpenDy').addEventListener('click', () => {
    chrome.tabs.create({ url: 'https://www.douyin.com' });
  });

  $('btnRefresh').addEventListener('click', refreshStats);

  // 打开侧边栏数据面板
  $('btnPanel').addEventListener('click', async () => {
    try {
      const win = await chrome.windows.getCurrent();
      await chrome.sidePanel.open({ windowId: win.id });
      window.close();
    } catch (e) {
      // 老版本浏览器不支持时，退化为新标签页打开面板
      chrome.tabs.create({ url: chrome.runtime.getURL('ui/panel.html') });
    }
  });

  // ---------------- 初始化 ----------------
  refreshStats();
  renderColumns();
  loadSettings();
  setMode('keyword');
})();
