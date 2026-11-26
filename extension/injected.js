/**
 * injected.js —— 运行在抖音页面的 main world
 *
 * 设计原则：
 *   1. 绝不主动发请求 —— 只旁路记录页面已有的请求，零额外流量。
 *   2. 绝不修改响应 —— 原始请求原样放行，不影响页面功能。
 *   3. 数据只在本机流转 —— 不发往任何服务器。
 *
 * ★ 关键设计（v2）：结构驱动识别
 *   抖音的接口路径会变（general/search/stream → search/item → ...），
 *   但返回的 JSON 结构长期稳定（aweme_id / sec_uid / cid）。
 *   所以本文件不靠 URL 正则猜接口，而是：
 *     拦截所有 douyin.com 请求 → 解析 JSON → 深度遍历 → 按字段特征认出数据类型
 *   这样不管接口改名、改路径、加版本号，都能抓到。
 */
(function () {
  'use strict';
  if (window.__DY_COLLECTOR_HOOKED__) return;
  window.__DY_COLLECTOR_HOOKED__ = true;

  const CHANNEL = 'DY_COLLECTOR';
  const MAX_NODES = 30000;     // 单次遍历的最大节点数（防大 JSON 卡死）
  const MAX_DEPTH = 14;        // 最大递归深度
  const TARGET_ORIGIN = (typeof window !== 'undefined' && window.location && window.location.origin && window.location.origin !== 'null')
    ? window.location.origin
    : '*';
  let bypassDepth = 0;         // 主动请求通道调用期间跳过旁路重复拦截

  // ============================================================
  //  1. 字段精简：只保留导出需要的字段
  // ============================================================

  function firstUrl(o) {
    if (!o) return null;
    if (Array.isArray(o.url_list) && o.url_list.length) return o.url_list[0];
    if (typeof o === 'string') return o;
    return null;
  }

  /**
   * 取 url_list 的最后一项。
   *
   * 为什么是最后一项：抖音同一个资源会给出多个分辨率/多个 CDN 的地址，
   * 数组末尾通常是分辨率最高、体积最大的那个。
   * 图集、封面、评论图片统一用这个规则（无水印视频不走这里，走 play_uri）。
   */
  function lastUrl(o) {
    if (!o) return null;
    if (Array.isArray(o.url_list) && o.url_list.length) return o.url_list[o.url_list.length - 1];
    if (typeof o === 'string') return o;
    return null;
  }

  function slimAweme(a) {
    const au = a.author || {};
    const st = a.statistics || {};
    const vd = a.video || {};
    return {
      aweme_id: String(a.aweme_id),
      desc: a.desc || '',
      create_time: a.create_time || 0,
      aweme_type: a.aweme_type,
      media_type: a.media_type,
      duration: a.duration || vd.duration || 0,
      share_url: a.share_url || '',
      is_image: !!(Array.isArray(a.images) && a.images.length),
      images_count: Array.isArray(a.images) ? a.images.length : 0,
      author: {
        uid: au.uid ? String(au.uid) : '',
        sec_uid: au.sec_uid || '',
        unique_id: au.unique_id || '',
        short_id: au.short_id || '',
        nickname: au.nickname || '',
        signature: au.signature || '',
        follower_count: au.follower_count,
        following_count: au.following_count,
        total_favorited: au.total_favorited,
        aweme_count: au.aweme_count,
        gender: au.gender,
        ip_location: au.ip_location || '',
        custom_verify: au.custom_verify || '',
        enterprise_verify_reason: au.enterprise_verify_reason || '',
        avatar_thumb: firstUrl(au.avatar_thumb)
      },
      statistics: {
        digg_count: st.digg_count,
        comment_count: st.comment_count,
        share_count: st.share_count,
        collect_count: st.collect_count,
        play_count: st.play_count
      },
      video_url: firstUrl(vd.play_addr) || firstUrl(vd.play_addr_h264) || null,
      cover_url: firstUrl(vd.cover) || firstUrl(vd.origin_cover) || null,
      // ★ 无水印下载的钥匙：play_addr.uri 拼 /aweme/v1/play/?video_id=uri
      //   注意 video_url 是「带水印」的 CDN 直链，不能拿来当无水印用。
      play_uri: (vd.play_addr && vd.play_addr.uri) || (vd.play_addr_h264 && vd.play_addr_h264.uri) || '',
      // 图集：拍平成「最终可用 URL」，每张取最大分辨率
      image_urls: (Array.isArray(a.images) ? a.images : [])
        .map(function (img) {
          return lastUrl(img && (img.origin_url || img.download_url || img));
        }).filter(Boolean),
      // 封面取最大尺寸（tab 缩略图太小，做 AI 多模态时不能用）
      cover_best: lastUrl(vd.cover) || lastUrl(vd.origin_cover) || null,
      music_url: firstUrl(a.music && a.music.play_url) || '',
      music_title: (a.music && (a.music.title || a.music.author)) || '',
      text_extra: (Array.isArray(a.text_extra) ? a.text_extra : [])
        .map(t => t && t.hashtag_name).filter(Boolean),
      suggest_words: (Array.isArray(a.suggest_words)
        ? a.suggest_words
        : ((a.suggest_words && a.suggest_words.suggest_words) || []))
        .map(s => (typeof s === 'string' ? s : (s && s.words && s.words[0] && s.words[0].word) || (s && s.word)))
        .filter(Boolean),
      poi_name: (a.poi_info && a.poi_info.name) || ''
    };
  }

  function slimComment(c) {
    const u = c.user || {};
    return {
      cid: String(c.cid),
      text: c.text || '',
      create_time: c.create_time || 0,
      digg_count: c.digg_count,
      reply_comment_total: c.reply_comment_total,
      ip_label: c.ip_label || '',
      aweme_id: c.aweme_id ? String(c.aweme_id) : '',
      // 子评论归属的一级评论 ID：导出时用它还原评论层级树
      reply_id: c.reply_id ? String(c.reply_id) : '',
      // 评论配图（表情包/晒图）：同样取最大尺寸
      image_urls: (Array.isArray(c.image_list) ? c.image_list : [])
        .map(function (o) { return lastUrl(o && (o.origin_url || o.download_url)); }).filter(Boolean),
      user: {
        uid: u.uid ? String(u.uid) : '',
        sec_uid: u.sec_uid || '',
        unique_id: u.unique_id || '',
        nickname: u.nickname || '',
        follower_count: u.follower_count,
        signature: u.signature || ''
      }
    };
  }

  function slimUser(u) {
    return {
      uid: u.uid ? String(u.uid) : '',
      sec_uid: u.sec_uid || '',
      unique_id: u.unique_id || '',
      short_id: u.short_id || '',
      nickname: u.nickname || '',
      signature: u.signature || '',
      follower_count: u.follower_count,
      following_count: u.following_count,
      total_favorited: u.total_favorited,
      aweme_count: u.aweme_count,
      favoriting_count: u.favoriting_count,
      gender: u.gender,
      ip_location: u.ip_location || '',
      custom_verify: u.custom_verify || '',
      enterprise_verify_reason: u.enterprise_verify_reason || '',
      city: u.city || '',
      province: u.province || '',
      avatar_thumb: firstUrl(u.avatar_thumb)
    };
  }

  // ============================================================
  //  2. 类型判定：靠字段特征，不靠路径
  // ============================================================

  function isAweme(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    if (!o.aweme_id) return false;
    // 评论对象也带 aweme_id（标记归属视频），必须排除，否则会误判成视频
    if (o.cid) return false;
    if (o.text !== undefined && o.user !== undefined) return false;
    // 必须是「真视频对象」：有作者 / 统计 / 视频轨 / 描述 / 类型之一
    return !!(o.author || o.statistics || o.video ||
              o.desc !== undefined || o.aweme_type !== undefined);
  }

  function isComment(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    if (!o.cid) return false;
    return o.text !== undefined || o.user !== undefined || o.reply_comment_total !== undefined;
  }

  function isUser(o) {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return false;
    if (!o.sec_uid || o.aweme_id || o.cid) return false;
    // 有昵称或粉丝数才算完整用户对象
    return o.nickname !== undefined || o.follower_count !== undefined;
  }

  // ============================================================
  //  3. 深度遍历 + 分类
  // ============================================================

  /**
   * 广度优先遍历整个响应，把所有符合特征的节点挑出来。
   * 用 Map 去重，同时限制节点数防卡死。
   */
  function mergeSlimAweme(prev, next) {
    if (!prev) return next;
    const pa = prev.author || {};
    const na = next.author || {};
    const ps = prev.statistics || {};
    const ns = next.statistics || {};
    return Object.assign({}, prev, next, {
      desc: next.desc || prev.desc || '',
      create_time: next.create_time || prev.create_time || 0,
      play_uri: next.play_uri || prev.play_uri || '',
      video_url: next.video_url || prev.video_url || null,
      cover_url: next.cover_url || prev.cover_url || null,
      cover_best: next.cover_best || prev.cover_best || null,
      image_urls: (next.image_urls && next.image_urls.length) ? next.image_urls : (prev.image_urls || []),
      author: Object.assign({}, pa, na, {
        unique_id: na.unique_id || pa.unique_id || '',
        short_id: na.short_id || pa.short_id || '',
        nickname: na.nickname || pa.nickname || '',
        signature: na.signature || pa.signature || '',
        follower_count: na.follower_count != null ? na.follower_count : pa.follower_count
      }),
      statistics: Object.assign({}, ps, ns, {
        digg_count: ns.digg_count != null ? ns.digg_count : ps.digg_count,
        comment_count: ns.comment_count != null ? ns.comment_count : ps.comment_count,
        share_count: ns.share_count != null ? ns.share_count : ps.share_count,
        collect_count: ns.collect_count != null ? ns.collect_count : ps.collect_count,
        play_count: ns.play_count != null ? ns.play_count : ps.play_count
      })
    });
  }

  function classify(root) {
    const videos = new Map();
    const users = new Map();
    const comments = new Map();
    const visited = typeof WeakSet === 'function' ? new WeakSet() : null;

    let count = 0;
    // 用索引指针做「先进先出」遍历，保证输出顺序与页面返回顺序一致
    // （用 pop() 会变成后进先出，导致列表倒序）
    const queue = [{ v: root, d: 0 }];
    let head = 0;

    while (head < queue.length) {
      const { v, d } = queue[head++];
      if (++count > MAX_NODES) break;
      if (d > MAX_DEPTH) continue;
      if (!v || typeof v !== 'object') continue;
      if (visited) {
        if (visited.has(v)) continue;
        visited.add(v);
      }

      if (Array.isArray(v)) {
        for (let i = 0; i < v.length; i++) queue.push({ v: v[i], d: d + 1 });
        continue;
      }

      // 判定顺序：comment > aweme > user
      // 评论对象同时带 aweme_id 和 cid，必须先判评论
      if (isComment(v)) {
        const s = slimComment(v);
        if (!comments.has(s.cid)) comments.set(s.cid, s);
        if (Array.isArray(v.reply_comment) && v.reply_comment.length) {
          for (let i = 0; i < v.reply_comment.length; i++) {
            const sub = v.reply_comment[i];
            if (sub && typeof sub === 'object') {
              if (!sub.reply_id) sub.reply_id = v.cid;
              if (!sub.aweme_id && v.aweme_id) sub.aweme_id = v.aweme_id;
              queue.push({ v: sub, d: d + 1 });
            }
          }
        }
        continue;
      }

      if (isAweme(v)) {
        const s = slimAweme(v);
        videos.set(s.aweme_id, mergeSlimAweme(videos.get(s.aweme_id), s));
        // 作者信息仍然合并一份（用于达人沉淀）
        if (s.author.sec_uid) {
          const pu = users.get(s.author.sec_uid);
          if (!pu || (s.author.nickname && !pu.nickname) || (s.author.follower_count != null && pu.follower_count == null)) {
            users.set(s.author.sec_uid, Object.assign({}, pu || {}, s.author));
          }
        }
        continue;  // 不再深入 aweme 内部，避免把 author 当独立用户
      }

      if (isUser(v)) {
        const s = slimUser(v);
        const prev = users.get(s.sec_uid);
        if (!prev || (s.nickname && !prev.nickname) || (s.follower_count != null && prev.follower_count == null)) {
          users.set(s.sec_uid, Object.assign({}, prev || {}, s));
        }
        continue;
      }

      for (const k in v) {
        if (!Object.prototype.hasOwnProperty.call(v, k)) continue;
        const child = v[k];
        if (child && typeof child === 'object') queue.push({ v: child, d: d + 1 });
      }
    }

    return {
      videos: Array.from(videos.values()),
      users: Array.from(users.values()),
      comments: Array.from(comments.values())
    };
  }

  // ============================================================
  //  4. 响应体解析（支持 NDJSON 流式）
  // ============================================================

  /**
   * 抖音有些接口（如搜索流）返回的是多行 JSON：
   *   {"data":[...],"has_more":1}
   *   {"data":[...],"has_more":0}
   * 整体 JSON.parse 会失败，必须按行解析后合并。
   */
  function parseBody(text) {
    if (!text || text.length < 2) return null;

    // 1) 标准 JSON
    try {
      const obj = JSON.parse(text);
      if (obj && typeof obj === 'object') return obj;
    } catch (e) { /* 继续 */ }

    // 2) NDJSON：按行解析，把多个 JSON 合成一个数组树
    const parts = [];
    const lines = text.split(/\r?\n/);
    for (const raw of lines) {
      let line = raw.trim();
      if (!line) continue;
      // 去掉可能的 \x1e 记录分隔符 / JSONP 包裹
      line = line.replace(/^\u001e+/, '');
      const jsonp = /^[\w$.]+\s*\((.*)\)\s*;?$/.exec(line);
      if (jsonp) line = jsonp[1];
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === 'object') parts.push(obj);
      } catch (e) { /* 跳过坏行 */ }
    }
    if (!parts.length) return null;
    if (parts.length === 1) return parts[0];

    // 合并：把所有 part 的 data / aweme_list / comments 数组拼起来
    const merged = { data: [], _parts: parts.length };
    const appendArr = arr => {
      for (let i = 0; i < arr.length; i++) merged.data.push(arr[i]);
    };
    let sawPayload = false;
    let firstCode;
    for (const p of parts) {
      let picked = false;
      if (Array.isArray(p.data)) { appendArr(p.data); picked = true; }
      if (Array.isArray(p.aweme_list)) { appendArr(p.aweme_list); picked = true; }
      if (Array.isArray(p.comments)) { appendArr(p.comments); picked = true; }
      if (!picked) merged.data.push(p);
      else sawPayload = true;
      if (p.has_more !== undefined) merged.has_more = p.has_more;
      if (p.cursor !== undefined) merged.cursor = p.cursor;
      const pc = p.status_code !== undefined ? p.status_code : p.statusCode;
      if (pc !== undefined && firstCode === undefined) firstCode = pc;
    }
    if (firstCode !== undefined && (!sawPayload || firstCode === 0)) {
      merged.status_code = firstCode;
    }
    return merged;
  }

  // ============================================================
  //  5. 调试：记录所有见过的接口 + 识别情况
  // ============================================================

  const seen = new Map();   // path -> { n, hit }

  function recordSeen(url, hit) {
    try {
      const p = String(url).split('?')[0].replace(/^https?:\/\/[^/]+/, '');
      if (!p || !p.startsWith('/aweme')) return;   // 只关心数据接口
      const existed = seen.has(p);
      if (!existed && seen.size >= 80) return;
      const cur = seen.get(p) || { n: 0, hit: 0 };
      cur.n++;
      if (hit) cur.hit++;
      seen.set(p, cur);
      window.postMessage({
        channel: CHANNEL, kind: 'seen', path: p, count: cur.n, hit: cur.hit
      }, TARGET_ORIGIN);
    } catch (e) {}
  }

  // ============================================================
  //  6. 主处理
  // ============================================================

  function handleResponse(url, text, kindHint) {
    if (!text || text.length < 2) return;
    // 非 JSON 快速排除（兼容 BOM、空白缩进、\x1e 与 JSONP）
    const cleaned = text.replace(/^\uFEFF/, '').trimStart().replace(/^\u001e+/, '').trimStart();
    if (!cleaned) return;
    const ch = cleaned[0];
    if (ch !== '{' && ch !== '[' && !/^[\w$.]+\s*\(/.test(cleaned) && text.indexOf('{"') < 0) {
      return;
    }

    let body;
    try { body = parseBody(text); } catch (e) { return; }
    if (!body) { recordSeen(url, false); return; }

    // 业务错误码
    const code = body.status_code !== undefined ? body.status_code : body.statusCode;
    if (code !== undefined && code !== 0) { recordSeen(url, false); return; }

    let result;
    try { result = classify(body); } catch (e) { return; }

    const total = result.videos.length + result.users.length + result.comments.length;
    recordSeen(url, total > 0);
    if (!total) return;

    // 用 URL 推断来源类型，仅用于打标签，不影响识别
    let key = kindHint || 'auto';
    if (!kindHint) {
      if (/search/.test(url)) key = 'search';
      else if (/comment/.test(url)) key = 'commentList';
      else if (/\/aweme\/detail/.test(url)) key = 'videoDetail';
      else if (/\/user\/profile/.test(url)) key = 'userProfile';
      else if (/\/aweme\/post/.test(url)) key = 'userPost';
      else if (/feed/.test(url)) key = 'feed';
    }

    try {
      window.postMessage({
        channel: CHANNEL,
        kind: 'data',
        key,
        url,
        payload: {
          items: result.videos,
          users: result.users,
          comments: result.comments,
          has_more: body.has_more,
          cursor: body.cursor
        },
        ts: Date.now()
      }, TARGET_ORIGIN);
    } catch (e) {}
  }

  // ============================================================
  //  7. Hook XHR
  // ============================================================

  function resolveUrl(url) {
    const raw = String(url || '');
    if (!raw) return '';
    try {
      const base = (typeof location !== 'undefined' && location.href) ? location.href : 'https://www.douyin.com/';
      return new URL(raw, base).href;
    } catch (e) {
      return raw;
    }
  }

  function shouldIntercept(url) {
    const full = resolveUrl(url);
    if (!full) return false;
    if (!/douyin\.com|amemv\.com|snssdk\.com/.test(full)) return false;
    // 排除埋点、静态资源
    if (/\/monitor_?browser|log\.snssdk|\/webcast\/|\.(js|css|png|jpe?g|webp|gif|svg|woff2?)(\?|$)/.test(full)) {
      return false;
    }
    return true;
  }

  const XHR = XMLHttpRequest.prototype;
  const origOpen = XHR.open;
  const origSend = XHR.send;

  XHR.open = function (method, url) {
    try { this.__dy_meta = { method: String(method), url: resolveUrl(url) }; } catch (e) {}
    return origOpen.apply(this, arguments);
  };

  XHR.send = function () {
    try {
      if (!this.__dy_bound) {
        this.__dy_bound = true;
        this.addEventListener('load', function () {
          try {
            const meta = this.__dy_meta;
            const u = this.responseURL || (meta && meta.url) || '';
            if (!shouldIntercept(u)) return;
            // responseType 为 json 时用 response，否则用 responseText
            let txt = null;
            if (this.responseType === '' || this.responseType === 'text') {
              txt = this.responseText;
            } else if (this.responseType === 'json') {
              try { txt = JSON.stringify(this.response); } catch (e) { txt = null; }
            } else {
              return;   // blob / arraybuffer 不处理
            }
            handleResponse(u, txt);
          } catch (e) {}
        });
      }
    } catch (e) {}
    return origSend.apply(this, arguments);
  };

  // ============================================================
  //  8. Hook fetch
  // ============================================================

  const origFetch = window.fetch;
  if (typeof origFetch === 'function') {
    window.fetch = function (input, init) {
      const rawUrl = typeof input === 'string' ? input : (input && input.url) || '';
      const fullUrl = resolveUrl(rawUrl);
      const fromApiChannel = bypassDepth > 0;
      const p = origFetch.apply(this, arguments);
      try {
        if (!fromApiChannel && shouldIntercept(fullUrl)) {
          p.then(function (res) {
            try {
              const ct = res.headers.get('content-type') || '';
              if (ct && !/json|text\/plain|text\/html|octet-stream|stream|ndjson|javascript|douyin|amemv/i.test(ct)) {
                return;
              }
              res.clone().text().then(function (t) {
                try { handleResponse(res.url || fullUrl, t); } catch (e) {}
              }).catch(function () {});
            } catch (e) {}
          }).catch(function () {});
        }
      } catch (e) {}
      return p;
    };
  }

  // ============================================================
  //  9. 主动请求通道（P3）
  //
  //  为什么必须把 fetch 放在页面主世界执行：
  //    抖音的 aweme 接口要 a_bogus 签名，签名由页面里的 webmssdk 生成。
  //    扩展自己拼 HTTP 请求（哪怕带 cookie）会被拒。
  //    而在页面主世界调用 window.fetch，等同页面自己请求 —— 同源、带 cookie、
  //    带 Referer、走同一套拦截逻辑，签名链路天然成立。
  //
  //  仍然复用了第 2/3 节的 classify()：拿回响应后不按路径判断，
  //  继续用字段指纹识别，接口改名也不影响。
  // ============================================================

  function postApiRes(rid, ok, result, error) {
    try {
      window.postMessage({
        channel: CHANNEL, kind: 'api-res', rid: rid,
        ok: !!ok, result: result || null, error: error || null
      }, TARGET_ORIGIN);
    } catch (e) {}
  }

  function handleApiRequest(d) {
    const url = String(d.url || '');
    // 只允许抖音域：这一层是硬护栏，防止被页面脚本诱导去请求别处
    if (!/^https?:\/\/([a-z0-9-]+\.)?douyin\.com\//i.test(url)) {
      postApiRes(d.rid, false, null, '只允许请求 douyin.com');
      return;
    }
    let f = null;
    try { f = (typeof window.fetch === 'function') ? window.fetch : null; } catch (e) {}
    if (!f) { postApiRes(d.rid, false, null, '当前页面没有 fetch'); return; }

    let reqPromise;
    bypassDepth++;
    try {
      reqPromise = f.call(window, url, { credentials: 'include', headers: d.headers || {} });
    } finally {
      bypassDepth--;
    }

    reqPromise
      .then(function (r) {
        return r.text().then(function (t) { return { status: r.status, text: t }; });
      })
      .then(function (res) {
        if (res.status !== 200) {
          postApiRes(d.rid, false, { status: res.status }, 'HTTP ' + res.status);
          return;
        }
        const body = parseBody(res.text);
        if (!body) { postApiRes(d.rid, false, null, '响应不是合法 JSON'); return; }
        const code = body.status_code !== undefined ? body.status_code : body.statusCode;
        if (code !== undefined && code !== 0) {
          postApiRes(d.rid, false, { status_code: code }, '接口返回 status_code=' + code);
          return;
        }
        let out;
        try { out = classify(body); } catch (e) {
          postApiRes(d.rid, false, null, '识别失败：' + String(e && e.message || e));
          return;
        }
        postApiRes(d.rid, true, {
          videos: out.videos,
          users: out.users,
          comments: out.comments,
          has_more: body.has_more,
          cursor: body.cursor,
          max_cursor: body.max_cursor,
          total: body.total,
          status_code: code
        }, null);
      })
      .catch(function (e) {
        postApiRes(d.rid, false, null, String(e && e.message || e));
      });
  }

  // vm 沙箱（自动化测试）里没有 addEventListener，必须做存在性判断
  try {
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('message', function (ev) {
        if (ev.source !== window) return;
        const d = ev.data;
        if (!d || d.channel !== CHANNEL || d.kind !== 'api-req') return;
        handleApiRequest(d);
      });
    }
  } catch (e) {}

  // ============================================================
  //  10. 就绪通知 + 调试出口
  // ============================================================

  // 暴露内部函数，供自检脚本 / 控制台调试使用。
  // 生产环境不主动赋值，只有手动设 window.__DY_DEBUG__ 才挂上去。
  try {
    if (window.__DY_DEBUG__) {
      window.__DY_INTERNAL__ = {
        classify: classify,
        parseBody: parseBody,
        slimAweme: slimAweme,
        slimUser: slimUser,
        slimComment: slimComment,
        isAweme: isAweme,
        isUser: isUser,
        isComment: isComment,
        shouldIntercept: shouldIntercept,
        handleResponse: handleResponse,
        handleApiRequest: handleApiRequest,
        firstUrl: firstUrl,
        lastUrl: lastUrl,
        seen: seen
      };
    }
  } catch (e) {}

  try {
    window.postMessage({
      channel: CHANNEL, kind: 'ready', href: location.href, version: 3
    }, TARGET_ORIGIN);
  } catch (e) {}
})();
