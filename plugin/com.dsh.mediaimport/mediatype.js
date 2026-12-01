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
 * 命中文件名或所在目录任一项，就归为 BGM。
 * 仅在「第一层目录没命中」时作为回退使用。
 */
const BGM_KEYWORDS = [
  'bgm', 'b.g.m',
  '背景音乐', '配乐', '伴奏', '背景乐',
  '音乐', '歌曲', '旋律', '轻音乐', '纯音乐',
  'music', 'soundtrack', 'ost', 'theme',
];

/**
 * 目录名关键词 → 类型
 *
 * 规则：只看文件路径的【第一层目录】，包含匹配（不区分大小写）。
 * 命中后用目录决定类型，文件名不再参与判断 —— 这样分类结果稳定可预测。
 *
 * 顺序有讲究：音效排在 BGM 前面，
 * 这样「音乐音效」这种含糊目录会判为音效，不会两边都命中。
 */
const DIR_RULES = [
  {
    type: 'audio',
    words: ['音效', '音効', '声音', '效果音', 'sfx', 'sound', 'sounds', 'sound effect', 'audio effect', 'foley'],
  },
  {
    type: 'bgm',
    words: ['bgm', 'b.g.m', '音乐', 'music', '配乐', '背景音乐', '背景乐', 'ost', 'soundtrack', '歌曲', '轻音乐'],
  },
  {
    type: 'image',
    words: ['图片', '图像', '照片', 'image', 'images', 'picture', 'pics', 'photo', 'photos'],
  },
  {
    type: 'video',
    words: ['视频', '影片', 'video', 'videos', 'footage', 'clip', 'clips'],
  },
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
 * 按第一层目录名判断类型
 * @param {string} firstDir 第一层目录名（不含斜杠）
 * @returns {'audio'|'bgm'|'image'|'video'|null}  没命中返回 null
 */
function typeByDirectory(firstDir) {
  const d = String(firstDir || '').trim().toLowerCase();
  if (!d) return null;

  for (const rule of DIR_RULES) {
    for (const w of rule.words) {
      if (d.includes(w.toLowerCase())) return rule.type;
    }
  }
  return null;
}

/**
 * 综合判断素材类型
 *
 * 判断顺序：
 *   1. 取相对路径的第一层目录，匹配目录关键词表
 *      命中 → 直接采用（文件名不参与判断，结果稳定）
 *   2. 第一层没命中 → 回退到「文件名 + 目录」关键词判断
 *
 * @param {string} name    文件名
 * @param {string} relDir  相对目录（可空，如「音效/转场」）
 */
function typeOf(name, relDir = '') {
  const kind = kindOf(name);

  // ── 第一层目录优先 ──
  const dir = String(relDir || '').replace(/\\/g, '/').replace(/^\/+/, '');
  if (dir) {
    const firstDir = dir.split('/').filter(Boolean)[0] || '';
    const byDir = typeByDirectory(firstDir);
    if (byDir) {
      // 目录说是某个类型，但文件扩展名明显对不上时仍以扩展名为准
      // 例：图片目录里放了 mp4，按视频处理更合理
      if (byDir === 'image' && kind === 'video') return 'video';
      if (byDir === 'video' && kind === 'image') return 'image';
      if ((byDir === 'audio' || byDir === 'bgm') && kind !== 'audio') return kind;
      return byDir;
    }
  }

  // ── 回退：原有关键词判断 ──
  if (kind !== 'audio') return kind;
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
  DIR_RULES,
  TYPE_LABELS,
  TYPE_ORDER,
  extOf,
  kindOf,
  looksLikeBgm,
  typeByDirectory,
  typeOf,
  isMedia,
  countByType,
};
