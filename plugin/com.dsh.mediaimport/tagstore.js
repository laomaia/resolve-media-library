'use strict';

/**
 * 素材标签存储
 *
 * 每个素材旁边放一个同名 .meta.json，例如：
 *   D:\素材库\音乐\bgm_happy.mp3
 *   D:\素材库\音乐\bgm_happy.mp3.meta.json
 *
 * 为什么不用中心数据库：
 *  - 网盘同步时不会互相覆盖（谁改哪个文件只影响那个文件）
 *  - 素材移动/改名，标签跟着走
 *  - 团队协作时零冲突
 *
 * 文件内容：
 *   { "tags": ["温暖","钢琴"], "manual": true, "updatedAt": "..." }
 *   manual=true 表示用户手动改过，此时不再用自动识别结果覆盖
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const META_SUFFIX = '.meta.json';

function metaPathFor(mediaPath) {
  return `${mediaPath}${META_SUFFIX}`;
}

/** 读取单个素材的标签文件 */
async function readMeta(mediaPath) {
  try {
    const raw = await fsp.readFile(metaPathFor(mediaPath), 'utf8');
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') {
      return {
        tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
        manual: Boolean(data.manual),
        updatedAt: data.updatedAt || '',
      };
    }
  } catch {
    // 没有标签文件是正常情况
  }
  return { tags: [], manual: false, updatedAt: '' };
}

/** 同步读取（扫描时性能更好） */
function readMetaSync(mediaPath) {
  try {
    const raw = fs.readFileSync(metaPathFor(mediaPath), 'utf8');
    const data = JSON.parse(raw);
    if (data && typeof data === 'object') {
      return {
        tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
        manual: Boolean(data.manual),
        updatedAt: data.updatedAt || '',
      };
    }
  } catch {
    // 忽略
  }
  return { tags: [], manual: false, updatedAt: '' };
}

/** 写入标签文件；tags 为空则删除文件 */
async function writeMeta(mediaPath, tags, manual = true) {
  const list = Array.from(new Set((tags || []).map((t) => String(t).trim()).filter(Boolean)));
  const target = metaPathFor(mediaPath);

  if (list.length === 0) {
    try {
      await fsp.unlink(target);
    } catch {
      // 本来就没有
    }
    return { tags: [], manual: false };
  }

  const payload = {
    tags: list,
    manual: Boolean(manual),
    updatedAt: new Date().toISOString(),
  };

  await fsp.mkdir(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8');
  await fsp.rename(tmp, target);

  return { tags: list, manual: Boolean(manual) };
}

/** 批量读取一组素材的标签 */
async function readMany(mediaPaths) {
  const out = new Map();
  for (const p of mediaPaths || []) {
    out.set(p, await readMeta(p));
  }
  return out;
}

module.exports = {
  META_SUFFIX,
  metaPathFor,
  readMeta,
  readMetaSync,
  writeMeta,
  readMany,
};
