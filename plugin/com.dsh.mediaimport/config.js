'use strict';

/**
 * 配置存储
 *
 * WebDAV 密码不做明文落盘：
 *  - 由外部注入加解密器（Electron 的 safeStorage，走 Windows DPAPI 绑定当前用户）
 *  - 拿不到加解密器时，退化为不保存密码（每次启动重新输入）
 *
 * 配置位置：<userData>/config.json
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');

const DEFAULT_CONFIG = () => ({
  version: 2,
  // 素材来源类型：'local' = 本地文件夹（零配置，立即可用）；'webdav' = 坚果云等
  sourceType: 'local',
  // 本地模式：直接索引这个文件夹，不复制、不下载
  localSource: {
    root: '',
  },
  webdav: {
    baseUrl: 'https://dav.jianguoyun.com/dav/',
    username: '',
    passwordEnc: '',
    remoteRoot: '/素材库',
  },
  libraryRoot: '',
  settings: {
    autoRefreshOnStart: true,
    viewMode: 'grid',
    windowBounds: null,
    alwaysOnTop: true,
  },
  // 上次成功同步时间，用于界面提示
  lastSyncAt: 0,
});

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function mergeConfig(raw) {
  const base = DEFAULT_CONFIG();
  if (!isPlainObject(raw)) return base;

  const sourceType = raw.sourceType === 'webdav' ? 'webdav' : 'local';

  return {
    version: 2,
    sourceType,
    localSource: {
      root: isPlainObject(raw.localSource) && typeof raw.localSource.root === 'string'
        ? raw.localSource.root
        : '',
    },
    webdav: { ...base.webdav, ...(isPlainObject(raw.webdav) ? raw.webdav : {}) },
    libraryRoot: typeof raw.libraryRoot === 'string' ? raw.libraryRoot : '',
    settings: { ...base.settings, ...(isPlainObject(raw.settings) ? raw.settings : {}) },
    lastSyncAt: Number(raw.lastSyncAt) || 0,
  };
}

class ConfigStore {
  /**
   * @param {string} dir      配置目录
   * @param {object} crypto   { encrypt(plain)->base64 string, decrypt(b64)->string, available:boolean }
   */
  constructor(dir, crypto = null) {
    this.dir = dir;
    this.filePath = path.join(dir, 'config.json');
    this.crypto = crypto;
    this.config = DEFAULT_CONFIG();
  }

  async init() {
    await fsp.mkdir(this.dir, { recursive: true });
    await this.load();
    return this;
  }

  async load() {
    try {
      const raw = JSON.parse(await fsp.readFile(this.filePath, 'utf8'));
      this.config = mergeConfig(raw);
    } catch {
      this.config = DEFAULT_CONFIG();
    }
    return this.config;
  }

  async save() {
    await fsp.mkdir(this.dir, { recursive: true });
    const tmp = `${this.filePath}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(this.config, null, 2), 'utf8');
    await fsp.rename(tmp, this.filePath);
  }

  getWebDAV() {
    return {
      baseUrl: this.config.webdav.baseUrl,
      username: this.config.webdav.username,
      remoteRoot: this.config.webdav.remoteRoot,
      // 仅内存中解密，不落盘
      password: this.decryptPassword(),
    };
  }

  /** 素材来源类型 */
  getSourceType() {
    return this.config.sourceType === 'webdav' ? 'webdav' : 'local';
  }

  async setSourceType(type) {
    this.config.sourceType = type === 'webdav' ? 'webdav' : 'local';
    await this.save();
    return this.config.sourceType;
  }

  /** 本地模式根目录 */
  getLocalRoot() {
    return this.config.localSource.root || '';
  }

  async setLocalRoot(root) {
    this.config.localSource = { root: String(root || '') };
    await this.save();
    return this.config.localSource.root;
  }

  decryptPassword() {
    const enc = this.config.webdav.passwordEnc;
    if (!enc) return '';
    if (!this.crypto || !this.crypto.available) return '';
    try {
      return this.crypto.decrypt(enc) || '';
    } catch {
      return '';
    }
  }

  /** 保存 WebDAV 配置；password 为 undefined 时保留旧密码 */
  async setWebDAV(patch) {
    const next = { ...this.config.webdav };

    if (typeof patch.baseUrl === 'string') next.baseUrl = patch.baseUrl.trim();
    if (typeof patch.username === 'string') next.username = patch.username.trim();
    if (typeof patch.remoteRoot === 'string') next.remoteRoot = patch.remoteRoot.trim();

    if (typeof patch.password === 'string') {
      if (patch.password === '') {
        next.passwordEnc = '';
      } else if (this.crypto && this.crypto.available) {
        next.passwordEnc = this.crypto.encrypt(patch.password);
      } else {
        // 无加密能力时不落盘，避免明文
        next.passwordEnc = '';
      }
    }

    this.config.webdav = next;
    await this.save();
    return this.getWebDAV();
  }

  async setLibraryRoot(root) {
    this.config.libraryRoot = String(root || '');
    await this.save();
  }

  getLibraryRoot() {
    return this.config.libraryRoot;
  }

  getSettings() {
    return this.config.settings;
  }

  async updateSettings(patch) {
    if (!isPlainObject(patch)) return this.config.settings;
    this.config.settings = { ...this.config.settings, ...patch };
    await this.save();
    return this.config.settings;
  }

  async touchSync() {
    this.config.lastSyncAt = Date.now();
    await this.save();
  }

  getLastSyncAt() {
    return this.config.lastSyncAt;
  }

  /** 密码是否已保存（用于界面提示） */
  hasPassword() {
    return Boolean(this.config.webdav.passwordEnc);
  }
}

module.exports = { ConfigStore, DEFAULT_CONFIG, mergeConfig };
