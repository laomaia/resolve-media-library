'use strict';

/**
 * 本地文件夹素材源
 *
 * 直接索引一个本地文件夹（不复制、不下载），用于：
 *  - 零配置快速上手（选个文件夹就能用）
 *  - 指向网盘同步目录（坚果云/阿里云盘客户端同步下来的）
 *
 * 产出的 item 结构与 WebDAV 模式一致，界面无需区分来源。
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const {
  AUDIO_EXT,
  VIDEO_EXT,
  IMAGE_EXT,
  TYPE_LABELS,
  extOf,
  kindOf,
  looksLikeBgm,
  typeOf,
  isMedia,
} = require('./mediatype');

const { detectTags, resolveTags } = require('./tags');
const { readMetaSync } = require('./tagstore');

const TYPES = TYPE_LABELS;

// 跳过隐藏/临时目录
const SKIP_DIRS = new Set([
  '$recycle.bin', 'system volume information', '.trash', '.trashes',
  '@eadir', '#recycle', 'lost+found', '.git', 'node_modules', '__pycache__',
]);

const DEFAULTS = {
  maxFiles: 20000,
  maxDepth: 10,
  maxEntries: 200000,
};

function formatSize(bytes) {
  const n = Number(bytes) || 0;
  if (n <= 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  let v = n;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i += 1;
  }
  return `${i === 0 ? Math.round(v) : v.toFixed(1)} ${units[i]}`;
}

/** 校验根目录可用 */
async function validateRoot(root) {
  if (!root || typeof root !== 'string') return { ok: false, reason: '路径为空' };
  const resolved = path.resolve(root.trim());
  try {
    const st = await fsp.stat(resolved);
    if (!st.isDirectory()) return { ok: false, reason: '不是一个文件夹', resolved };
    await fsp.access(resolved, fs.constants.R_OK);
    return { ok: true, resolved };
  } catch (err) {
    if (err && err.code === 'ENOENT') return { ok: false, reason: '路径不存在', resolved };
    if (err && err.code === 'EACCES') return { ok: false, reason: '没有读取权限', resolved };
    return { ok: false, reason: (err && err.message) || '无法访问', resolved };
  }
}

/**
 * 扫描本地文件夹
 * @returns {Promise<{files: object[], dirs: string[], truncated: boolean, root: string}>}
 */
async function scan(root, options = {}) {
  const cfg = { ...DEFAULTS, ...options };
  const check = await validateRoot(root);
  if (!check.ok) throw new Error(check.reason);

  const base = check.resolved;
  const files = [];
  const dirs = [];
  let truncated = false;
  let entriesSeen = 0;

  const stack = [{ dir: base, rel: '', depth: 0 }];

  while (stack.length > 0) {
    const { dir, rel, depth } = stack.pop();

    let dirents;
    try {
      dirents = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const dirent of dirents) {
      entriesSeen += 1;
      if (entriesSeen > cfg.maxEntries) {
        truncated = true;
        stack.length = 0;
        break;
      }

      const name = dirent.name;
      if (name.startsWith('.') || name.startsWith('~$')) continue;

      const abs = path.join(dir, name);
      const relPath = rel ? `${rel}/${name}` : name;

      let isDir = dirent.isDirectory();
      let isFile = dirent.isFile();

      if (dirent.isSymbolicLink()) {
        try {
          const st = await fsp.stat(abs);
          isDir = st.isDirectory();
          isFile = st.isFile();
        } catch {
          continue;
        }
      }

      if (isDir) {
        dirs.push(relPath);
        if (depth + 1 <= cfg.maxDepth && !SKIP_DIRS.has(name.toLowerCase())) {
          stack.push({ dir: abs, rel: relPath, depth: depth + 1 });
        } else {
          truncated = true;
        }
        continue;
      }

      if (!isFile || !isMedia(name)) continue;

      let stat;
      try {
        stat = await fsp.stat(abs);
      } catch {
        continue;
      }

      const mediaType = typeOf(name, rel);

      // 标签：手动优先，否则用自动识别
      const auto = detectTags(`${name} ${rel}`);
      const meta = readMetaSync(abs);
      // 第三个参数是「是否采用自动识别」——有手动标签时不用自动，
      // 没有手动标签时始终采用自动结果
      const tags = resolveTags(auto, meta.tags, true);
      const tagSource = meta.manual ? 'manual' : (tags.length > 0 ? 'auto' : 'none');

      files.push({
        path: relPath,
        name,
        size: stat.size,
        mtime: stat.mtime.toISOString(),
        contentType: '',
        kind: mediaType,
        type: mediaType,
        typeLabel: TYPES[mediaType] || '其他',
        localPath: abs,
        localSize: stat.size,
        status: 'local',
        tags,
        tagSource,
        category: rel ? rel.split('/').filter(Boolean).slice(0, 2) : [],
        isLocalSource: true,
      });

      if (files.length >= cfg.maxFiles) {
        truncated = true;
        stack.length = 0;
        break;
      }
    }
  }

  files.sort((a, b) => a.path.localeCompare(b.path, 'zh-CN'));

  // 统计各类型数量
  const counts = { audio: 0, bgm: 0, image: 0, video: 0 };
  for (const f of files) {
    if (counts[f.type] !== undefined) counts[f.type] += 1;
  }

  return { files, dirs, truncated, root: base, counts };
}

module.exports = {
  scan,
  validateRoot,
  kindOf,
  typeOf,
  looksLikeBgm,
  extOf,
  formatSize,
  isMedia,
  DEFAULTS,
  TYPES,
  AUDIO_EXT,
  VIDEO_EXT,
  IMAGE_EXT,
};
