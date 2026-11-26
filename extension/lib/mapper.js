/**
 * lib/mapper.js —— 字段映射表
 *
 * 全部来自对「【靓号】抖音_采集视频.xlsx」的实测逆向 + HAR 请求参数比对。
 * 这是本项目最核心的资产：抖音原始 JSON → 导出表格列。
 */
(function (global) {
  'use strict';

  /** 时间：抖音 create_time 是秒级时间戳，导出成 ISO 8601 UTC（与实测 xlsx 一致） */
  function isoTime(sec) {
    if (!sec) return '';
    const ms = Number(sec) * 1000;
    if (!isFinite(ms)) return '';
    try {
      const d = new Date(ms);
      return isNaN(d.getTime()) ? '' : d.toISOString();
    } catch (e) {
      return '';
    }
  }

  function localTime(sec) {
    if (!sec) return '';
    const d = new Date(Number(sec) * 1000);
    if (isNaN(d.getTime())) return '';
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  function num(v) {
    if (v === null || v === undefined || v === '') return '';
    const n = Number(v);
    return isFinite(n) ? n : '';
  }

  // ============================================================
  // 表 1：采集视频（17 列）—— 与实测 xlsx 表头完全一致
  // ============================================================
  const VIDEO_COLUMNS = [
    {
      title: '视频链接', width: 42,
      get: a => a.aweme_id ? `https://www.douyin.com/video/${a.aweme_id}` : ''
    },
    {
      title: '视频ID', width: 22,
      get: a => a.aweme_id || ''
    },
    {
      title: '达人链接', width: 50,
      get: a => a.author && a.author.sec_uid ? `https://www.douyin.com/user/${a.author.sec_uid}` : ''
    },
    {
      title: '达人UID', width: 22,
      get: a => (a.author && a.author.uid) || ''
    },
    {
      title: '抖音号', width: 18,
      get: a => (a.author && (a.author.unique_id || a.author.short_id)) || ''
    },
    {
      title: '达人昵称', width: 20,
      get: a => (a.author && a.author.nickname) || ''
    },
    {
      title: '粉丝数', width: 12,
      get: a => num(a.author && a.author.follower_count)
    },
    {
      title: '达人简介', width: 40,
      get: a => (a.author && a.author.signature) || ''
    },
    {
      title: '媒体类型', width: 10,
      // aweme_type: 0=视频, 68/2/150=图集
      // 注意：采集层输出的是 images_count（数字）/ is_image（布尔），
      // 也兼容原始接口的 images（数组）—— 三种都要认。
      get: a => {
        const cnt = typeof a.images_count === 'number'
          ? a.images_count
          : (Array.isArray(a.images) ? a.images.length
             : (typeof a.images === 'number' ? a.images : 0));
        if (cnt > 0 || a.is_image === true) return '图集';
        const t = a.aweme_type;
        if (t === 68 || t === 2 || t === 150) return '图集';
        return '视频';
      }
    },
    {
      title: '视频描述', width: 60,
      get: a => a.desc || ''
    },
    {
      title: 'OCR内容', width: 30,
      // 实测 xlsx 中该列全空：原插件的 OCR 依赖服务端，本地版留空
      get: a => ''
    },
    {
      title: '点赞数', width: 12,
      get: a => num(a.statistics && a.statistics.digg_count)
    },
    {
      title: '收藏数', width: 12,
      get: a => num(a.statistics && a.statistics.collect_count)
    },
    {
      title: '评论数', width: 12,
      get: a => num(a.statistics && a.statistics.comment_count)
    },
    {
      title: '分享数', width: 12,
      get: a => num(a.statistics && a.statistics.share_count)
    },
    {
      title: '发布时间', width: 26,
      get: a => isoTime(a.create_time)
    },
    {
      title: '大家都在搜', width: 28,
      // 实测 58% 有值，来自 suggest_words
      get: a => (a.suggest_words && a.suggest_words.length) ? a.suggest_words.join('、') : ''
    }
  ];

  // ============================================================
  // 表 2：采集达人（12 列）—— 来自 render.js 的「复制达人信息」
  // ============================================================
  const AUTHOR_COLUMNS = [
    { title: '星图ID', width: 22, get: u => u.starId || '' },
    { title: '抖音号', width: 18, get: u => u.unique_id || u.uniqueId || '' },
    { title: '昵称', width: 20, get: u => u.nickname || '' },
    { title: '粉丝数', width: 12, get: u => num(u.follower_count != null ? u.follower_count : u.follower) },
    { title: '性别', width: 8, get: u => (u.gender === 1 ? '男' : u.gender === 2 ? '女' : '') },
    { title: '地址', width: 16, get: u => u.ip_location || u.location || '' },
    { title: '内容标签', width: 30, get: u => (u.tags && u.tags.length) ? u.tags.join('、') : '' },
    { title: '审核状态', width: 10, get: u => '' },
    { title: '备注', width: 20, get: u => u.remark || '' },
    {
      title: '主页链接', width: 50,
      get: u => u.sec_uid ? `https://www.douyin.com/user/${u.sec_uid}` : ''
    },
    {
      title: '星图链接', width: 50,
      get: u => u.starId ? `https://www.xingtu.cn/ad/creator/author-homepage/douyin-video/${u.starId}` : ''
    },
    { title: '收藏时间', width: 20, get: u => u.createdAt ? localTime(u.createdAt / 1000) : '' }
  ];

  // ============================================================
  // 表 3：采集评论
  // ============================================================
  const COMMENT_COLUMNS = [
    { title: '评论ID', width: 22, get: c => c.cid || '' },
    { title: '视频ID', width: 22, get: c => c.aweme_id || '' },
    { title: '评论内容', width: 60, get: c => c.text || '' },
    { title: '点赞数', width: 10, get: c => num(c.digg_count) },
    { title: '回复数', width: 10, get: c => num(c.reply_comment_total) },
    { title: '评论人昵称', width: 18, get: c => (c.user && c.user.nickname) || '' },
    { title: '评论人抖音号', width: 18, get: c => (c.user && c.user.unique_id) || '' },
    { title: '评论人UID', width: 22, get: c => (c.user && c.user.uid) || '' },
    { title: '评论人主页', width: 50, get: c => (c.user && c.user.sec_uid) ? `https://www.douyin.com/user/${c.user.sec_uid}` : '' },
    { title: 'IP属地', width: 14, get: c => c.ip_label || '' },
    { title: '评论时间', width: 26, get: c => isoTime(c.create_time) }
  ];

  /**
   * 评论表的「扩展列」——默认不导出，勾选后才出现。
   *
   * 为什么单独放：上面 11 列是与原版 xlsx 严格对齐的基线，
   * 不能动（会破坏格式兼容）。但批量导入评论后，需要还原层级、
   * 也需要一眼看到评论属于哪个视频，所以补两列可选列。
   */
  const COMMENT_EXTRA_COLUMNS = [
    {
      title: '一级评论ID', width: 22,
      // 一级评论本身没有 reply_id，留空；子评论填它挂靠的一级评论 ID
      get: c => (c.reply_id && String(c.reply_id) !== String(c.cid)) ? String(c.reply_id) : ''
    },
    {
      title: '视频链接', width: 42,
      get: c => c.aweme_id ? `https://www.douyin.com/video/${c.aweme_id}` : ''
    }
  ];

  const TABLES = {
    video: { name: '采集视频', columns: VIDEO_COLUMNS },
    author: { name: '采集达人', columns: AUTHOR_COLUMNS },
    comment: { name: '采集评论', columns: COMMENT_COLUMNS, extras: COMMENT_EXTRA_COLUMNS }
  };

  /**
   * 用达人表补全视频的 author 字段
   *
   * 为什么需要：抖音视频接口返回的 author 是精简版，
   * 不含 unique_id（抖音号）和 signature（简介）。
   * 但达人表里（从主页采的）有这些字段，导出前 join 一下就能补上。
   *
   * @param {Array} videos 视频记录
   * @param {Object} authorIndex { [sec_uid]: authorRecord }
   */
  function enrichVideos(videos, authorIndex) {
    if (!authorIndex || !videos) return videos || [];
    return videos.map(function (v) {
      var su = v && v.author && v.author.sec_uid;
      if (!su || !authorIndex[su]) return v;
      var a = authorIndex[su] || {};
      var va = v.author || {};
      return Object.assign({}, v, {
        author: Object.assign({}, a, va, {
          unique_id: va.unique_id || a.unique_id || a.short_id || '',
          short_id: va.short_id || a.short_id || '',
          signature: va.signature || a.signature || '',
          nickname: va.nickname || a.nickname || '',
          follower_count: (va.follower_count !== undefined && va.follower_count !== null)
            ? va.follower_count
            : a.follower_count
        })
      });
    });
  }

  /**
   * 把对象数组转成二维表（含表头）
   * @param {'video'|'author'|'comment'} type
   * @param {Array<object>} rows
   * @param {string[]} [selectedTitles] 只导出选中的列
   */
  function toSheet(type, rows, selectedTitles) {
    const def = TABLES[type];
    if (!def) throw new Error('unknown table type: ' + type);
    let cols = def.columns;
    if (Array.isArray(selectedTitles)) {
      // 扩展列参与「勾选筛选」，但不参与「默认全列」：
      // 不传 selectedTitles 时仍然只输出基线列，保证与原版 xlsx 一致。
      const pool = def.columns.concat(def.extras || []);
      cols = pool.filter(c => selectedTitles.includes(c.title));
      // 保持定义顺序（pool 本身就是按 基线列 → 扩展列 排列的）
      cols.sort((a, b) => pool.indexOf(a) - pool.indexOf(b));
    }
    const header = cols.map(c => c.title);
    const body = (rows || []).map(r => cols.map(c => {
      try { return c.get(r); } catch (e) { return ''; }
    }));
    return { header, body, columns: cols, name: def.name };
  }

  global.DYMapper = {
    TABLES,
    VIDEO_COLUMNS,
    AUTHOR_COLUMNS,
    COMMENT_COLUMNS,
    COMMENT_EXTRA_COLUMNS,
    toSheet,
    enrichVideos,
    isoTime,
    localTime
  };
})(window);
