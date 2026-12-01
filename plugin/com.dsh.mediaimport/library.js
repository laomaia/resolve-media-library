'use strict';

/**
 * 本地缓存库
 *
 * 职责：
 *  - 管理本地缓存目录（media/、cache/）
 *  - 保存云端索引快照，避免频繁请求 WebDAV
 *  - 判定每个素材「已下载 / 仅云端 / 下载中」
 *  - 远程路径 ↔ 本地路径的双向映射
 *
 * 目录结构：
 *   <root>/media/<远程相对路径>      真实文件
 *   <root>/cache/index.json         云端索引快照
 *   <root>/cache/meta.json          用户数据（标签、时长缓存等）
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const { typeOf, TYPE_LABELS } = require('./mediatype');
const { detectTags, resolveTags } = require('./tags');

const MEDIA_DIR = 'media';
const CACHE_DIR = 'cache';
const INDEX_FILE = 'index.json';
const META_FILE = 'meta.json';

/** 把远程相对路径转成本地绝对路径，并防止路径穿越 */
function toLocalPath(root, relPath) {
  const base = path.resolve(root, MEDIA_DIR);
  const rel = String(relPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '');
  const target = path.resolve(base, rel);
  const withSep = base.endsWith(path.sep) ? base : base + path.sep;
  if (target !== base && !target.startsWith(withSep)) {
    throw new Error(`非法路径（越界）：${relPath}`);
  }
  return target;
}

/** 本地绝对路径 → 远程相对路径 */
function toRemotePath(root, localPath) {
  const base = path.resolve(root, MEDIA_DIR);
  const rel = path.relative(base, path.resolve(localPath));
  if (rel.startsWith('..')) throw new Error('路径不在缓存目录内');
  return rel.split(path.sep).join('/');
}

function classifyEntry(entry, localPath) {
  let stat = null;
  try {
    stat = fs.statSync(localPath);
  } catch {
    stat = null;
  }

  if (!stat) {
    return { status: 'remote', localSize: 0, localPath };
  }

  // 大小一致才算「已下载」；远程没有大小信息时，只要本地存在就认为已下载
  const expected = Number(entry.size) || 0;
  if (expected > 0 && stat.size !== expected) {
    return { status: 'partial', localSize: stat.size, localPath };
  }

  return { status: 'local', localSize: stat.size, localPath };
}

class LocalLibrary {
  constructor(root) {
    this.root = path.resolve(root);
    this.mediaDir = path.join(this.root, MEDIA_DIR);
    this.cacheDir = path.join(this.root, CACHE_DIR);
    this.indexPath = path.join(this.cacheDir, INDEX_FILE);
    this.metaPath = path.join(this.cacheDir, META_FILE);

    this.index = { updatedAt: 0, remoteRoot: '', files: [], dirs: [] };
    this.meta = { tags: {}, durations: {} };
  }

  async ensureDirs() {
    await fsp.mkdir(this.mediaDir, { recursive: true });
    await fsp.mkdir(this.cacheDir, { recursive: true });
  }

  async load() {
    await this.ensureDirs();

    try {
      const raw = JSON.parse(await fsp.readFile(this.indexPath, 'utf8'));
      if (raw && Array.isArray(raw.files)) this.index = raw;
    } catch {
      // 首次运行
    }

    try {
      const raw = JSON.parse(await fsp.readFile(this.metaPath, 'utf8'));
      if (raw && typeof raw === 'object') this.meta = { tags: {}, durations: {}, ...raw };
    } catch {
      // 首次运行
    }

    return this;
  }

  async saveIndex(index) {
    this.index = index;
    await this.atomicWrite(this.indexPath, JSON.stringify(index, null, 2));
  }

  async saveMeta() {
    await this.atomicWrite(this.metaPath, JSON.stringify(this.meta, null, 2));
  }

  async atomicWrite(target, content) {
    await fsp.mkdir(path.dirname(target), { recursive: true });
    const tmp = `${target}.tmp`;
    await fsp.writeFile(tmp, content, 'utf8');
    await fsp.rename(tmp, target);
  }

  getIndex() {
    return this.index;
  }

  /**
   * 把索引条目补全本地状态，供界面直接渲染
   */
  decorate() {
    const items = (this.index.files || []).map((entry) => {
      let localPath = '';
      let status = 'remote';
      let localSize = 0;

      try {
        localPath = toLocalPath(this.root, entry.path);
        const info = classifyEntry(entry, localPath);
        status = info.status;
        localSize = info.localSize;
      } catch {
        status = 'error';
      }

      // 统一类型判断：音频再按名字/目录分出 BGM
      const relDir = String(entry.path || '').split('/').slice(0, -1).join('/');
      const mediaType = typeOf(entry.name || entry.path, relDir);

      // 标签：手动优先，否则自动识别
      const manualTags = (this.meta.tags && this.meta.tags[entry.path]) || [];
      const auto = detectTags(`${entry.name || ''} ${relDir}`);
      const tags = resolveTags(auto, manualTags, true);
      const tagSource = manualTags.length > 0 ? 'manual' : (tags.length > 0 ? 'auto' : 'none');

      return {
        ...entry,
        localPath,
        status,
        localSize,
        kind: mediaType,
        type: mediaType,
        typeLabel: TYPE_LABELS[mediaType] || '其他',
        category: firstSegments(entry.path, 2),
        tags,
        tagSource,
        duration: (this.meta.durations && this.meta.durations[entry.path]) || 0,
      };
    });

    return items;
  }

  /** 统计本地占用与已下载数量 */
  stats() {
    const items = this.decorate();
    const localCount = items.filter((i) => i.status === 'local').length;
    const localBytes = items.reduce((sum, i) => sum + (i.status === 'local' ? i.localSize : 0), 0);
    const remoteBytes = items.reduce((sum, i) => sum + (Number(i.size) || 0), 0);
    return {
      total: items.length,
      localCount,
      remoteCount: items.length - localCount,
      localBytes,
      remoteBytes,
    };
  }

  /** 设置标签 */
  async setTags(relPath, tags) {
    const clean = Array.from(new Set((tags || []).map((t) => String(t).trim()).filter(Boolean)));
    if (clean.length === 0) delete this.meta.tags[relPath];
    else this.meta.tags[relPath] = clean;
    await this.saveMeta();
    return clean;
  }

  /** 记住时长，省得反复解析音频 */
  async setDuration(relPath, seconds) {
    const n = Number(seconds);
    if (!Number.isFinite(n) || n <= 0) return;
    this.meta.durations[relPath] = Math.round(n * 100) / 100;
    await this.saveMeta();
  }

  /**
   * 清理本地缓存
   * @param {string[]} [onlyPaths] 只删这些；不传则删全部
   */
  async clearLocal(onlyPaths) {
    let removed = 0;

    if (Array.isArray(onlyPaths) && onlyPaths.length > 0) {
      for (const rel of onlyPaths) {
        const abs = toLocalPath(this.root, rel);
        try {
          await fsp.unlink(abs);
          removed += 1;
        } catch {
          // 文件不存在，忽略
        }
      }
      return { removed };
    }

    // 清空整个 media 目录，但保留目录本身
    const entries = await fsp.readdir(this.mediaDir).catch(() => []);
    for (const name of entries) {
      const target = path.join(this.mediaDir, name);
      await fsp.rm(target, { recursive: true, force: true });
      removed += 1;
    }
    await fsp.mkdir(this.mediaDir, { recursive: true });
    return { removed };
  }

  /** 删除某个已下载文件后，重新判定状态 */
  existsLocal(relPath) {
    try {
      const abs = toLocalPath(this.root, relPath);
      return fs.statSync(abs).isFile();
    } catch {
      return false;
    }
  }
}

/** 取路径前 n 段作为分类，如 "音效/转场/whoosh.wav" → ["音效","转场"] */
function firstSegments(p, n) {
  const segs = String(p || '').split('/').filter(Boolean);
  return segs.slice(0, Math.max(0, segs.length - 1)).slice(0, n);
}

module.exports = {
  LocalLibrary,
  MEDIA_DIR,
  CACHE_DIR,
  toLocalPath,
  toRemotePath,
  classifyEntry,
  firstSegments,
};
