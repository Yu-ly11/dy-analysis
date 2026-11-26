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
  const TARGET_ORIGIN = (typeof location !== 'undefined' && location.origin && location.origin !== 'null')
    ? location.origin
    : '*';
  let injectedReady = false;

  function safeSendRuntime(payload) {
    try {
      const p = chrome.runtime.sendMessage(payload);
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } catch (e) {}
  }

  // ---------- 1. 注入 main world 脚本 ----------
  function injectScript() {
    try {
      const s = document.createElement('script');
      s.src = chrome.runtime.getURL('injected.js');
      s.type = 'text/javascript';
      s.onload = function () { s.remove(); };
      s.onerror = function () { s.remove(); };
      const parent = document.head || document.documentElement;
      if (parent) parent.appendChild(s);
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

    if (d.kind === 'ready') {
      injectedReady = true;
      return;
    }

    if (d.kind === 'data') {
      safeSendRuntime({
        type: 'DY_DATA',
        key: d.key,
        url: d.url,
        payload: d.payload,
        ts: d.ts,
        href: location.href
      });
    }

    // 调试：记录页面实际请求过的接口路径
    if (d.kind === 'seen') {
      safeSendRuntime({ type: 'DY_SEEN', path: d.path, href: location.href });
    }

    // 主动请求通道：只允许顶层窗口回传 fetch 结果
    if (d.kind === 'api-res' && window.top === window) {
      safeSendRuntime({
        type: 'DY_API_RES',
        rid: d.rid,
        ok: !!d.ok,
        result: d.result || null,
        error: d.error || null
      });
    }
  });

  // ---------- 3. 智能找滚动容器 ----------
  // 抖音不同页面滚动位置不同：有的在内部 overflow:auto 容器，有的在 window / scrollingElement。
  // 必须排除不可见容器和过小悬浮框，并在实际位移为 0 时自动回退到下一个候选容器和 window。
  function isVisibleBox(el, minW, minH) {
    if (!el) return false;
    const s = getComputedStyle(el);
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width >= minW && r.height >= minH;
  }

  function isScrollable(el) {
    if (!el || el === document.documentElement || el === document.body) return false;
    if (el.clientHeight < 120 || el.scrollHeight <= el.clientHeight + 40) return false;
    const s = getComputedStyle(el);
    if (!/(auto|scroll|overlay)/.test(s.overflowY)) return false;
    return isVisibleBox(el, Math.min(240, window.innerWidth * 0.35), 150);
  }

  function describeEl(el) {
    if (!el) return 'window';
    if (el === document.scrollingElement || el === document.documentElement || el === document.body) return 'window';
    return 'container:' + (el.className ? String(el.className).slice(0, 40) : el.tagName);
  }

  function collectScrollContainers() {
    const candidates = [];
    const seen = new Set();
    const push = (el) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      candidates.push(el);
    };

    // 策略一：从视口中心点及中下部向上找可滚动主容器
    const points = [
      [Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight / 2)],
      [Math.floor(window.innerWidth / 2), Math.floor(window.innerHeight * 0.72)]
    ];
    for (let p = 0; p < points.length; p++) {
      try {
        let node = document.elementFromPoint(points[p][0], points[p][1]);
        while (node && node !== document.body && node !== document.documentElement) {
          if (isScrollable(node)) push(node);
          node = node.parentElement;
        }
      } catch (e) {}
    }

    // 策略二：全文档里按可见面积降序补全可滚动大容器
    const areaList = [];
    const all = document.querySelectorAll('div, main, section, ul');
    for (let i = 0; i < all.length; i++) {
      const el = all[i];
      if (seen.has(el) || !isScrollable(el)) continue;
      const r = el.getBoundingClientRect();
      areaList.push({ el, area: r.width * r.height });
    }
    areaList.sort((a, b) => b.area - a.area);
    for (let i = 0; i < areaList.length; i++) push(areaList[i].el);

    // 策略三：始终把文档根滚动元素（window）纳入候选
    const docRoot = document.scrollingElement || document.documentElement;
    if (docRoot) push(docRoot);

    return candidates;
  }

  function findScrollContainer() {
    const list = collectScrollContainers();
    for (let i = 0; i < list.length; i++) {
      const el = list[i];
      if (el !== document.scrollingElement && el !== document.documentElement && el !== document.body) {
        return el;
      }
    }
    return list[0] || null;
  }

  function tryScrollTarget(el, dy) {
    const isRoot = !el || el === document.scrollingElement || el === document.documentElement || el === document.body;
    if (isRoot) {
      const docRoot = document.scrollingElement || document.documentElement;
      const beforeY = window.scrollY || (docRoot ? docRoot.scrollTop : 0);
      window.scrollBy(0, dy);
      if ((window.scrollY || 0) === beforeY && docRoot) {
        docRoot.scrollTop += dy;
      }
      const afterY = window.scrollY || (docRoot ? docRoot.scrollTop : 0);
      const moved = Math.round(afterY - beforeY);
      const scrollH = docRoot ? docRoot.scrollHeight : document.documentElement.scrollHeight;
      const maxTop = Math.max(0, scrollH - window.innerHeight);
      const atBottom = maxTop <= 8 || afterY >= maxTop - 12;
      if (moved !== 0) {
        try { window.dispatchEvent(new Event('scroll')); } catch (e) {}
      }
      return {
        used: 'window',
        moved,
        atBottom,
        windowY: afterY,
        containerTop: afterY,
        containerH: scrollH
      };
    }

    const beforeTop = el.scrollTop;
    el.scrollTop += dy;
    const afterTop = el.scrollTop;
    const moved = Math.round(afterTop - beforeTop);
    const maxTop = Math.max(0, el.scrollHeight - el.clientHeight);
    const atBottom = maxTop <= 8 || afterTop >= maxTop - 12;
    if (moved !== 0) {
      try { el.dispatchEvent(new Event('scroll', { bubbles: false })); } catch (e) {}
      try { window.dispatchEvent(new Event('scroll')); } catch (e) {}
      try {
        el.dispatchEvent(new WheelEvent('wheel', { deltaY: dy, bubbles: true, cancelable: true }));
      } catch (e) {}
    }
    return {
      used: describeEl(el),
      moved,
      atBottom,
      windowY: window.scrollY,
      containerTop: afterTop,
      containerH: el.scrollHeight
    };
  }

  function doScroll(dy) {
    const candidates = collectScrollContainers();
    let bestResult = null;

    for (let i = 0; i < candidates.length; i++) {
      const res = tryScrollTarget(candidates[i], dy);
      if (!bestResult) bestResult = res;
      if (res.moved > 0) return res;
      if (!res.atBottom) bestResult = res;
    }

    // 兜底再尝试一次 window.scrollBy
    const rootRes = tryScrollTarget(null, dy);
    if (rootRes.moved > 0) return rootRes;
    return bestResult || rootRes;
  }

  // ---------- 4. background → 页面指令 ----------
  chrome.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
    if (!msg || !msg.type) return;

    // 避免 all_frames 注入的子 iframe 抢答或误滚动，统一仅顶层窗口处理页面指令
    if (window.top !== window) {
      if (msg.type === 'API_FETCH') {
        sendResponse({ ok: false, error: '子 frame 不处理主动请求' });
        return true;
      }
      return;
    }

    // 主动请求通道：把 background 的请求交给页面主世界执行
    // 为什么要绕这一圈：只有页面里发的请求才算「页面自己请求」，签名才成立
    if (msg.type === 'API_FETCH') {
      if (!injectedReady) {
        injectScript();
      }
      try {
        window.postMessage({
          channel: CHANNEL,
          kind: 'api-req',
          rid: msg.rid,
          url: msg.url,
          headers: msg.headers || null
        }, TARGET_ORIGIN);
        sendResponse({ ok: true });
      } catch (e) {
        sendResponse({ ok: false, error: String(e) });
      }
      return true;
    }

    if (msg.type === 'PING') {
      // v 是注入链路版本号：background 用它判断页面里跑的是不是新版脚本。
      sendResponse({ ok: true, v: 3, injectedReady: injectedReady, href: location.href, title: document.title });
      return true;
    }

    if (msg.type === 'SCROLL') {
      const info = doScroll(msg.dy || 1200);
      sendResponse(Object.assign({ ok: true }, info));
      return true;
    }

    if (msg.type === 'SCROLL_TOP') {
      const list = collectScrollContainers();
      for (let i = 0; i < list.length; i++) {
        try { list[i].scrollTop = 0; } catch (e) {}
      }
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
        injectedReady: injectedReady,
        scrollContainer: c ? (c.className || c.tagName) : null,
        containerTop: c ? c.scrollTop : null,
        containerHeight: c ? c.scrollHeight : null,
        windowHeight: window.scrollY
      });
      return true;
    }
  });
})();
