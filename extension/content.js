/**
 * content.js —— content script，运行在隔离世界
 *
 * 职责：
 *   1. 把 injected.js 注入到页面 main world（需要 web_accessible_resources）
 *   2. 接收 injected.js 通过 postMessage 发来的数据，转发给 background
 *   3. 接收 background 的指令（滚动等），在页面执行
 */
(function () {
  'use strict';

  const CHANNEL = 'DY_COLLECTOR';

  // ---------- 1. 注入 main world 脚本 ----------
  function injectScript() {
    try {
      const s = document.createElement('script');
      s.src = chrome.runtime.getURL('injected.js');
      s.type = 'text/javascript';
      s.onload = function () { s.remove(); };
      (document.head || document.documentElement).appendChild(s);
    } catch (e) {
      console.warn('[DY] inject failed', e);
    }
  }

  injectScript();

  // ---------- 2. 页面 → background ----------
  window.addEventListener('message', function (ev) {
    if (ev.source !== window) return;
    const d = ev.data;
    if (!d || d.channel !== CHANNEL) return;

    if (d.kind === 'data') {
      try {
        chrome.runtime.sendMessage({
          type: 'DY_DATA',
          key: d.key,
          url: d.url,
          payload: d.payload,
          ts: d.ts,
          href: location.href
        });
      } catch (e) {}
    }

    // 调试：记录页面实际请求过的接口路径
    if (d.kind === 'seen') {
      try {
        chrome.runtime.sendMessage({ type: 'DY_SEEN', path: d.path, href: location.href });
      } catch (e) {}
    }

    // 主动请求通道：页面执行完 fetch 后把结果回传给 background
    if (d.kind === 'api-res') {
      try {
        chrome.runtime.sendMessage({
          type: 'DY_API_RES',
          rid: d.rid,
          ok: !!d.ok,
          result: d.result || null,
          error: d.error || null
        });
      } catch (e) {}
    }
  });

  // ---------- 3. 智能找滚动容器 ----------
  // 抖音的搜索页 / 推荐页 / 评论列表都不是 window 滚动，
  // 而是内部某个 overflow:auto 的 div。直接 window.scrollBy 往往纹丝不动。
  function isScrollable(el) {
    if (!el || el === document.documentElement || el === document.body) return false;
    const s = getComputedStyle(el);
    const oy = s.overflowY;
    if (!/(auto|scroll|overlay)/.test(oy)) return false;
    return el.scrollHeight > el.clientHeight + 20;
  }

  function findScrollContainer() {
    // 策略一：从视口中心点向上找最近的滚动容器
    try {
      const cx = Math.floor(window.innerWidth / 2);
      const cy = Math.floor(window.innerHeight / 2);
      let node = document.elementFromPoint(cx, cy);
      while (node && node !== document.body) {
        if (isScrollable(node)) return node;
        node = node.parentElement;
      }
    } catch (e) {}

    // 策略二：全文档里面积最大的可滚动元素
    let best = null;
    let bestArea = 0;
    const all = document.querySelectorAll('div, main, section, ul');
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (!isScrollable(el)) continue;
      const r = el.getBoundingClientRect();
      const area = r.width * r.height;
      if (area > bestArea) { bestArea = area; best = el; }
    }
    return best;
  }

  function doScroll(dy) {
    const before = {
      windowY: window.scrollY,
      docH: document.documentElement.scrollHeight
    };

    // 优先滚内部容器
    const container = findScrollContainer();
    let used = 'window';

    if (container) {
      container.scrollTop += dy;
      used = 'container:' + (container.className ? String(container.className).slice(0, 40) : container.tagName);
    } else {
      window.scrollBy(0, dy);
    }

    // 兜底：如果容器没动，再滚 window
    if (container && container.scrollTop === 0 && window.scrollY === before.windowY) {
      window.scrollBy(0, dy);
      used += '+window';
    }

    return {
      used,
      windowY: window.scrollY,
      containerTop: container ? container.scrollTop : null,
      containerH: container ? container.scrollHeight : null
    };
  }

  // ---------- 4. background → 页面指令 ----------
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || !msg.type) return;

    // 主动请求通道：把 background 的请求交给页面主世界执行
    // 为什么要绕这一圈：只有页面里发的请求才算「页面自己请求」，签名才成立
    //
    // 只在顶层窗口处理：content script 是 all_frames 注入的，
    // 若不限制，同一份请求会被每个子 frame 各发一次 → 请求量翻倍、风控风险翻倍。
    if (msg.type === 'API_FETCH') {
      if (window.top !== window) {
        sendResponse({ ok: false, error: '子 frame 不处理主动请求' });
        return true;
      }
      try {
        window.postMessage({
          channel: CHANNEL,
          kind: 'api-req',
          rid: msg.rid,
          url: msg.url,
          headers: msg.headers || null
        }, '*');
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
      return true;
    }

    if (msg.type === 'PING') {
      // v 是注入链路版本号：background 用它判断页面里跑的是不是新版脚本。
      // 扩展更新后，已经打开的抖音页面还跑着旧 content.js，
      // 主动请求通道会失效 —— 这时必须提示用户刷新页面，而不是干等超时。
      sendResponse({ ok: true, v: 3, href: location.href, title: document.title });
      return true;
    }

    if (msg.type === 'SCROLL') {
      const info = doScroll(msg.dy || 1200);
      sendResponse(Object.assign({ ok: true }, info));
      return true;
    }

    if (msg.type === 'SCROLL_TOP') {
      const c = findScrollContainer();
      if (c) c.scrollTop = 0;
      window.scrollTo(0, 0);
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === 'GET_PAGE_INFO') {
      const c = findScrollContainer();
      sendResponse({
        ok: true,
        href: location.href,
        title: document.title,
        readyState: document.readyState,
        scrollContainer: c ? (c.className || c.tagName) : null,
        containerTop: c ? c.scrollTop : null,
        containerHeight: c ? c.scrollHeight : null,
        windowHeight: window.scrollY
      });
      return true;
    }
  });
})();
