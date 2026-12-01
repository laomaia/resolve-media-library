'use strict';

/**
 * 素材类型识别
 *
 * 四类：音频 / BGM / 图片 / 视频
 *
 * BGM 和普通音效都是音频文件，只能靠文件名或所在目录的关键词区分，
 * 所以这里把判断集中到一处，本地模式与 WebDAV 模式共用同一套规则。
 */

const AUDIO_EXT = new Set([
  '.wav', '.mp3', '.aif', '.aiff', '.flac', '.m4a', '.aac',
  '.ogg', '.bwf', '.wma', '.opus', '.caf',
]);

const VIDEO_EXT = new Set([
  '.mp4', '.mov', '.mxf', '.m4v', '.avi', '.mkv', '.mts', '.m2ts',
  '.webm', '.wmv', '.flv', '.braw', '.r3d',
]);

const IMAGE_EXT = new Set([
  // 常见位图
  '.png', '.jpg', '.jpeg', '.jpe', '.jfif', '.bmp', '.dib',
  '.gif', '.webp', '.tif', '.tiff', '.heic', '.heif', '.avif',
  // 影视 / 序列
  '.dpx', '.exr', '.cin', '.hdr', '.pfm', '.sgi', '.rgb',
  '.tga', '.vda', '.icb', '.vst',
  // 设计 / 其他
  '.psd', '.psb', '.xcf', '.jp2', '.j2k', '.jpx', '.jpm',
  '.pcx', '.dds', '.ico', '.svg', '.jxl',
]);

/**
 * BGM 识别关键词（不区分大小写）
 * 命中文件名或所在目录任一项，就归为 BGM
 */
const BGM_KEYWORDS = [
  'bgm', 'b.g.m',
  '背景音乐', '配乐', '伴奏', '背景乐',
  '音乐', '歌曲', '旋律', '轻音乐', '纯音乐',
  'music', 'soundtrack', 'ost', 'theme',
];

const TYPE_LABELS = {
  audio: '音效',
  bgm: 'BGM',
  image: '图片',
  video: '视频',
  other: '其他',
};

/** 类型固定顺序，界面分类列表按此排列 */
const TYPE_ORDER = ['audio', 'bgm', 'image', 'video'];

function extOf(name) {
  const m = String(name || '').match(/(\.[^.\\/]+)$/);
  return m ? m[1].toLowerCase() : '';
}

/** 仅按扩展名判断大类别 */
function kindOf(name) {
  const e = extOf(name);
  if (AUDIO_EXT.has(e)) return 'audio';
  if (VIDEO_EXT.has(e)) return 'video';
  if (IMAGE_EXT.has(e)) return 'image';
  return 'other';
}

/** 文本是否含 BGM 关键词 */
function looksLikeBgm(text) {
  const s = String(text || '').toLowerCase();
  if (!s) return false;
  return BGM_KEYWORDS.some((kw) => s.includes(kw.toLowerCase()));
}

/**
 * 综合判断素材类型
 * @param {string} name    文件名
 * @param {string} relDir  相对目录（可空）
 */
function typeOf(name, relDir = '') {
  const kind = kindOf(name);
  if (kind !== 'audio') return kind;

  // 文件名优先，再看所在目录
  if (looksLikeBgm(name)) return 'bgm';
  if (relDir && looksLikeBgm(relDir)) return 'bgm';

  return 'audio';
}

function isMedia(name) {
  return kindOf(name) !== 'other';
}

/** 统计一组素材的类型分布 */
function countByType(items) {
  const counts = { audio: 0, bgm: 0, image: 0, video: 0, other: 0 };
  for (const it of items || []) {
    const t = it.type || it.kind || 'other';
    if (counts[t] === undefined) counts.other += 1;
    else counts[t] += 1;
  }
  return counts;
}

module.exports = {
  AUDIO_EXT,
  VIDEO_EXT,
  IMAGE_EXT,
  BGM_KEYWORDS,
  TYPE_LABELS,
  TYPE_ORDER,
  extOf,
  kindOf,
  looksLikeBgm,
  typeOf,
  isMedia,
  countByType,
};
