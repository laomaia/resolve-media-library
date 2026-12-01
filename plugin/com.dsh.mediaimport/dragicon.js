'use strict';

/**
 * 生成拖拽用的占位图标
 *
 * Windows 上 startDrag 需要一个非空图标，否则可能直接抛错。
 * 这里用内置 zlib 现场生成一张 32x32 的 PNG，避免引入外部图片资源。
 */

const zlib = require('zlib');

// ── CRC32 ─────────────────────────────────────────────────────
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = -1;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ -1) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

/**
 * 生成一张 size×size 的 PNG
 * @param {number} size
 * @param {[number,number,number,number]} rgba 主色
 * @returns {Buffer}
 */
function makePng(size, rgba) {
  const [r, g, b, a] = rgba;

  // 每行：1 字节 filter + size*4 字节像素
  const raw = Buffer.alloc(size * (1 + size * 4));
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const radius = size / 2;

  for (let y = 0; y < size; y += 1) {
    const rowStart = y * (1 + size * 4);
    raw[rowStart] = 0; // filter: None
    for (let x = 0; x < size; x += 1) {
      const off = rowStart + 1 + x * 4;
      // 圆形裁切，边缘做一点羽化
      const dist = Math.hypot(x - cx, y - cy);
      let alpha = 0;
      if (dist <= radius - 1.2) alpha = a;
      else if (dist < radius) alpha = Math.round(a * (radius - dist) / 1.2);

      raw[off] = r;
      raw[off + 1] = g;
      raw[off + 2] = b;
      raw[off + 3] = Math.max(0, Math.min(255, alpha));
    }
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8;  // bit depth
  ihdr[9] = 6;  // color type: RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

let cached = null;

/** 拿到拖拽图标（懒生成，只做一次） */
function dragIconBuffer() {
  if (!cached) cached = makePng(32, [47, 128, 237, 235]);
  return cached;
}

module.exports = { makePng, dragIconBuffer };
