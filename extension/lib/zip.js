/**
 * lib/zip.js —— 极简 ZIP 打包器（store 模式，不压缩）
 *
 * 为什么手写：MV3 禁止远程加载代码，第三方库必须打包进扩展；
 * 而 xlsx 本质就是「ZIP + 若干 XML」，用 store 模式（不压缩）
 * 生成的文件 Excel / WPS / Numbers 全部可正常打开。
 *
 * 依赖：无。约 3 KB。
 */
(function (global) {
  'use strict';

  const CRC_TABLE = (function () {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    return t;
  })();

  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }

  function encodeUTF8(str) {
    return new TextEncoder().encode(str);
  }

  /** 构建 ZIP 二进制 */
  function buildZip(files) {
    // files: [{ name: 'xl/workbook.xml', data: Uint8Array | string }]
    const chunks = [];
    const central = [];
    let offset = 0;

    function u16(n) { return [n & 0xff, (n >>> 8) & 0xff]; }
    function u32(n) { return [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]; }

    function dosDateTime(d) {
      const time = ((d.getHours() & 0x1f) << 11) | ((d.getMinutes() & 0x3f) << 5) | ((d.getSeconds() / 2) & 0x1f);
      const date = (((d.getFullYear() - 1980) & 0x7f) << 9) | (((d.getMonth() + 1) & 0x0f) << 5) | (d.getDate() & 0x1f);
      return { time, date };
    }

    const now = dosDateTime(new Date());

    for (const f of (files || [])) {
      const nameBytes = encodeUTF8(f && f.name != null ? String(f.name) : 'file');
      let data;
      if (typeof f.data === 'string') {
        data = encodeUTF8(f.data);
      } else if (f.data instanceof Uint8Array) {
        data = f.data;
      } else if (f.data instanceof ArrayBuffer) {
        data = new Uint8Array(f.data);
      } else if (ArrayBuffer.isView(f.data)) {
        data = new Uint8Array(f.data.buffer, f.data.byteOffset, f.data.byteLength);
      } else {
        data = new Uint8Array(0);
      }
      if (nameBytes.length > 0xffff) throw new Error('文件名过长，超出 ZIP 格式上限');
      if (data.length > 0xffffffff || offset > 0xffffffff) throw new Error('文件体积过大，超出 ZIP32 上限');
      const crc = crc32(data);

      const local = []
        .concat(u32(0x04034b50))         // 局部文件头签名
        .concat(u16(20))                 // 需要版本
        .concat(u16(0x0800))             // flags: UTF-8 文件名
        .concat(u16(0))                  // 压缩方法: 0 = store
        .concat(u16(now.time))
        .concat(u16(now.date))
        .concat(u32(crc))
        .concat(u32(data.length))        // 压缩后大小
        .concat(u32(data.length))        // 原始大小
        .concat(u16(nameBytes.length))
        .concat(u16(0));                 // extra 长度

      chunks.push(new Uint8Array(local), nameBytes, data);

      central.push({
        nameBytes, crc, size: data.length, offset
      });

      offset += local.length + nameBytes.length + data.length;
    }

    const centralStart = offset;
    let centralSize = 0;

    for (const c of central) {
      const hdr = []
        .concat(u32(0x02014b50))         // 中央目录签名
        .concat(u16(20))                 // 创建版本
        .concat(u16(20))                 // 需要版本
        .concat(u16(0x0800))
        .concat(u16(0))
        .concat(u16(now.time))
        .concat(u16(now.date))
        .concat(u32(c.crc))
        .concat(u32(c.size))
        .concat(u32(c.size))
        .concat(u16(c.nameBytes.length))
        .concat(u16(0))                  // extra
        .concat(u16(0))                  // comment
        .concat(u16(0))                  // disk
        .concat(u16(0))                  // internal attrs
        .concat(u32(0))                  // external attrs
        .concat(u32(c.offset));

      const arr = new Uint8Array(hdr);
      chunks.push(arr, c.nameBytes);
      centralSize += hdr.length + c.nameBytes.length;
    }

    const eocd = []
      .concat(u32(0x06054b50))
      .concat(u16(0))
      .concat(u16(0))
      .concat(u16(central.length))
      .concat(u16(central.length))
      .concat(u32(centralSize))
      .concat(u32(centralStart))
      .concat(u16(0));

    chunks.push(new Uint8Array(eocd));

    // 合并
    let total = 0;
    for (const c of chunks) total += c.length;
    const out = new Uint8Array(total);
    let p = 0;
    for (const c of chunks) { out.set(c, p); p += c.length; }
    return out;
  }

  global.DYZip = { buildZip, crc32 };
})(window);
