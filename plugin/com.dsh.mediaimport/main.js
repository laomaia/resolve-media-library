'use strict';

/**
 * Electron 主进程
 *
 * 核心能力：
 *  1. 连接坚果云 WebDAV，列举素材库
 *  2. 本地缓存（下载一次，之后直接用）
 *  3. 拖拽出窗口（webContents.startDrag）→ 可直接拖到时间轴指定轨道/时间点
 *  4. 按需下载：没下载的先下载，下载完再允许拖拽
 */

const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, nativeImage, Menu } = require('electron');
const path = require('path');
const fs = require('fs');
const { URL } = require('url');
const fsp = fs.promises;

const WorkflowIntegration = require('./WorkflowIntegration.node');
const { WebDAVClient } = require('./webdav');
const webdavModule = require('./webdav');
const parseMultiStatusExport = webdavModule.parseMultiStatus;
const { LocalLibrary, toLocalPath } = require('./library');
const { ConfigStore } = require('./config');
const { dragIconBuffer } = require('./dragicon');
const localsource = require('./localsource');
const tagstore = require('./tagstore');
const tagSchema = require('./tags');
const { normalizeTags } = require('./tags');
const updater = require('./updater');
const autoinstall = require('./autoinstall');

const PLUGIN_ID = 'com.dsh.mediaimport';
const PLUGIN_VERSION = '4.0';

// ── 全局状态 ──────────────────────────────────────────────────
let mainWindow = null;
let resolveObj = null;
let configStore = null;
let library = null;

let syncing = false;
let downloading = new Map(); // relPath -> { received, total }
let cancelFlags = new Map(); // relPath -> true
let localItemsCache = null; // 本地模式扫描结果缓存
let localItemsCacheAt = 0;
let localRootCurrent = ''; // 当前本地模式根目录

// ── Resolve 桥接 ──────────────────────────────────────────────
async function getResolve() {
  if (resolveObj) return resolveObj;
  try {
    const ok = await WorkflowIntegration.Initialize(PLUGIN_ID);
    if (!ok) return null;
    resolveObj = await WorkflowIntegration.GetResolve();
    return resolveObj;
  } catch {
    return null;
  }
}

async function getMediaPoolContext() {
  const resolve = await getResolve();
  if (!resolve) return { error: '未连接到达芬奇' };
  const pm = await resolve.GetProjectManager();
  if (!pm) return { error: '无法获取项目管理器' };
  const project = await pm.GetCurrentProject();
  if (!project) return { error: '请先在达芬奇中打开一个项目' };
  const mediaPool = await project.GetMediaPool();
  if (!mediaPool) return { error: '无法获取媒体池' };
  const rootFolder = await mediaPool.GetRootFolder();
  if (!rootFolder) return { error: '无法获取媒体池根目录' };
  return { project, mediaPool, rootFolder };
}

// ── 加密（Windows DPAPI，绑定当前用户）─────────────────────────
const cryptoBridge = {
  get available() {
    try {
      return safeStorage.isEncryptionAvailable();
    } catch {
      return false;
    }
  },
  encrypt(plain) {
    return safeStorage.encryptString(String(plain)).toString('base64');
  },
  decrypt(b64) {
    return safeStorage.decryptString(Buffer.from(String(b64), 'base64'));
  },
};

// ── 初始化 ────────────────────────────────────────────────────
function defaultLibraryRoot() {
  // 放在达芬奇的 Support 目录下：固定、免管理员、跟着达芬奇走
  const support = path.join(
    process.env.ProgramData || 'C:\\ProgramData',
    'Blackmagic Design',
    'DaVinci Resolve',
    'Support'
  );
  return path.join(support, 'ResolveMediaLibrary');
}

async function ensureInit() {
  if (!configStore) {
    configStore = new ConfigStore(path.join(app.getPath('appData'), 'resolve-media-library'), cryptoBridge);
    await configStore.init();
  }

  if (!library) {
    let root = configStore.getLibraryRoot();
    if (!root) {
      root = defaultLibraryRoot();
      await configStore.setLibraryRoot(root);
    }
    library = new LocalLibrary(root);
    await library.load();
  }

  return { configStore, library };
}

function makeClient() {
  const cfg = configStore.getWebDAV();
  if (!cfg.baseUrl) throw new Error('尚未配置 WebDAV 地址');
  if (!cfg.username) throw new Error('尚未配置账号');
  if (!cfg.password) throw new Error('尚未配置应用密码（或密码无法解密，请重新输入）');

  return new WebDAVClient({
    baseUrl: cfg.baseUrl,
    username: cfg.username,
    password: cfg.password,
    timeout: 30000,
  });
}

// ── IPC：配置 ─────────────────────────────────────────────────

async function getConfigState() {
  await ensureInit();
  const cfg = configStore.getWebDAV();
  const sourceType = configStore.getSourceType();
  const localRoot = configStore.getLocalRoot();

  const meta = {
    sourceType,
    localRoot,
    baseUrl: cfg.baseUrl,
    username: cfg.username,
    remoteRoot: cfg.remoteRoot,
    hasPassword: configStore.hasPassword(),
    libraryRoot: configStore.getLibraryRoot(),
    lastSyncAt: configStore.getLastSyncAt(),
    encryptionAvailable: cryptoBridge.available,
  };
  return meta;
}

/** 切换素材来源类型 */
async function setSourceType(_e, type) {
  await ensureInit();
  const next = await configStore.setSourceType(type);
  // 切到本地模式时清空旧索引，避免混着显示
  if (next === 'local') {
    localItemsCache = null;
  }
  return { ok: true, sourceType: next, state: await getConfigState() };
}

/** 选择本地素材文件夹 */
async function pickLocalRoot() {
  await ensureInit();
  const win = mainWindow || BrowserWindow.getAllWindows()[0];
  const options = {
    title: '选择素材文件夹（本地目录或网盘同步目录）',
    properties: ['openDirectory'],
  };
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths[0]) return { ok: false };

  const root = result.filePaths[0];
  const check = await localsource.validateRoot(root);
  if (!check.ok) return { ok: false, error: check.reason };

  await configStore.setLocalRoot(check.resolved);
  await configStore.setSourceType('local');
  localItemsCache = null;
  localItemsCacheAt = 0;

  return { ok: true, localRoot: check.resolved, state: await getConfigState() };
}

async function saveConfig(_e, payload) {
  await ensureInit();
  const patch = {};
  if (payload && typeof payload.baseUrl === 'string') patch.baseUrl = payload.baseUrl;
  if (payload && typeof payload.username === 'string') patch.username = payload.username;
  if (payload && typeof payload.remoteRoot === 'string') patch.remoteRoot = payload.remoteRoot;
  if (payload && typeof payload.password === 'string') patch.password = payload.password;

  try {
    await configStore.setWebDAV(patch);
    return { ok: true, state: await getConfigState() };
  } catch (err) {
    return { ok: false, error: (err && err.message) || '保存失败' };
  }
}

async function testConnection(_e, payload) {
  await ensureInit();

  // 允许用界面上尚未保存的值直接测试
  let client;
  try {
    if (payload && payload.baseUrl) {
      client = new WebDAVClient({
        baseUrl: payload.baseUrl,
        username: payload.username || '',
        password: typeof payload.password === 'string' && payload.password
          ? payload.password
          : configStore.getWebDAV().password,
        timeout: 20000,
      });
    } else {
      client = makeClient();
    }
  } catch (err) {
    return { ok: false, error: (err && err.message) || '配置不完整' };
  }

  try {
    const root = payload && payload.remoteRoot !== undefined
      ? payload.remoteRoot
      : configStore.getWebDAV().remoteRoot;

    const items = await client.list(root || '');
    return {
      ok: true,
      entries: items.length,
      message: `连接成功，该目录下有 ${items.length} 个条目`,
    };
  } catch (err) {
    return { ok: false, error: (err && err.message) || '连接失败' };
  }
}

async function pickLibraryRoot() {
  const win = mainWindow || BrowserWindow.getAllWindows()[0];
  const options = { title: '选择本地缓存目录', properties: ['openDirectory', 'createDirectory'] };
  const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
  if (result.canceled || !result.filePaths[0]) return { ok: false };

  await ensureInit();
  const root = result.filePaths[0];
  await configStore.setLibraryRoot(root);
  library = new LocalLibrary(root);
  await library.load();
  return { ok: true, libraryRoot: root };
}

// ── IPC：同步云端索引 ─────────────────────────────────────────

/**
 * 解析可用的素材库路径。
 *
 * 坚果云的 WebDAV 根下有一层「我的坚果云」，用户很容易只填 /素材库，
 * 导致 404。这里按顺序尝试几个候选路径，返回第一个能列通的。
 */
async function resolveRemoteRoot(client, wanted) {
  const clean = String(wanted || '').replace(/^\/+/, '').replace(/\/+$/, '');
  const candidates = [];

  if (clean) candidates.push(clean);
  // 常见修正：补上「我的坚果云」前缀
  if (clean && !clean.startsWith('我的坚果云')) candidates.push(`我的坚果云/${clean}`);
  const baseName = clean.split('/').pop();
  if (baseName && baseName !== clean) candidates.push(baseName);
  candidates.push('我的坚果云');
  candidates.push('');

  const tried = [];

  for (const cand of candidates) {
    if (cand === '' && clean === '') continue;
    try {
      const items = await client.list(cand);
      // 能列通就是对的；不要求非空（空文件夹也是合法库）
      return { ok: true, path: cand, corrected: cand !== clean, items: items.length };
    } catch (err) {
      tried.push(`${cand || '(根)'}: ${(err && err.message) || '失败'}`);
    }
  }

  return {
    ok: false,
    error: `找不到素材库路径。已尝试：\n${tried.join('\n')}\n\n坚果云的路径通常要带「我的坚果云」前缀，例如：我的坚果云/素材库`,
  };
}

function sendEvent(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

async function syncCloud() {
  await ensureInit();
  if (syncing) return { ok: false, error: '正在同步中' };

  // ── 本地模式：直接扫描文件夹，不涉及网络 ──
  if (configStore.getSourceType() === 'local') {
    const root = configStore.getLocalRoot();
    if (!root) return { ok: false, error: '尚未选择素材文件夹' };

    syncing = true;
    sendEvent('library:syncProgress', { phase: 'start', requests: 0, files: 0, current: '' });

    try {
      const result = await localsource.scan(root, { maxFiles: 20000 });
      localItemsCache = result.files;
      localItemsCacheAt = Date.now();
      localRootCurrent = result.root;

      sendEvent('library:syncProgress', {
        phase: 'done',
        requests: 1,
        files: result.files.length,
        truncated: result.truncated,
      });

      return {
        ok: true,
        files: result.files.length,
        requests: 1,
        truncated: result.truncated,
        stats: localStats(),
        mode: 'local',
      };
    } catch (err) {
      sendEvent('library:syncProgress', { phase: 'error', error: (err && err.message) || '扫描失败' });
      return { ok: false, error: (err && err.message) || '扫描失败' };
    } finally {
      syncing = false;
    }
  }

  // ── WebDAV 模式 ──
  let client;
  try {
    client = makeClient();
  } catch (err) {
    return { ok: false, error: (err && err.message) || '配置不完整' };
  }

  let remoteRoot = configStore.getWebDAV().remoteRoot || '';

  // 路径容错：坚果云的实际根目录是 /我的坚果云，用户常只填 /素材库
  const resolved = await resolveRemoteRoot(client, remoteRoot);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }
  remoteRoot = resolved.path;

  // 自动纠正后写回配置，避免下次再错
  if (resolved.corrected) {
    try {
      await configStore.setWebDAV({ remoteRoot });
    } catch {
      // 忽略
    }
  }

  syncing = true;
  sendEvent('library:syncProgress', { phase: 'start', requests: 0, files: 0, current: '' });

  try {
    const cfg = configStore.getWebDAV();
    const result = await client.walk(remoteRoot, {
      maxDepth: 8,
      maxEntries: 5000,
      onProgress: (p) => {
        sendEvent('library:syncProgress', {
          phase: 'progress',
          requests: p.requests,
          files: p.files,
          current: p.current,
          error: p.error,
        });
      },
    });

    const index = {
      updatedAt: Date.now(),
      remoteRoot: cfg.remoteRoot || '',
      files: result.files.map((f) => ({
        path: f.path,
        name: f.name,
        size: f.size,
        mtime: f.mtime,
        contentType: f.contentType,
      })),
      dirs: result.dirs,
      truncated: result.truncated,
    };

    await library.saveIndex(index);
    await configStore.touchSync();

    sendEvent('library:syncProgress', {
      phase: 'done',
      requests: result.requests,
      files: result.files.length,
      truncated: result.truncated,
    });

    return {
      ok: true,
      files: result.files.length,
      requests: result.requests,
      truncated: result.truncated,
      stats: library.stats(),
    };
  } catch (err) {
    sendEvent('library:syncProgress', { phase: 'error', error: (err && err.message) || '同步失败' });
    return { ok: false, error: (err && err.message) || '同步失败' };
  } finally {
    syncing = false;
  }
}

function localStats() {
  const items = localItemsCache || [];
  const localBytes = items.reduce((sum, i) => sum + (i.size || 0), 0);
  return {
    total: items.length,
    localCount: items.length,
    remoteCount: 0,
    localBytes,
    remoteBytes: localBytes,
  };
}

async function listItems() {
  await ensureInit();

  // 本地模式：返回扫描缓存（首次访问时自动扫一次）
  if (configStore.getSourceType() === 'local') {
    const root = configStore.getLocalRoot();
    if (!root) {
      return { items: [], stats: localStats(), indexUpdatedAt: 0, remoteRoot: '', truncated: false, libraryRoot: root, mode: 'local' };
    }

    if (!localItemsCache || localRootCurrent !== root) {
      try {
        const result = await localsource.scan(root, { maxFiles: 20000 });
        localItemsCache = result.files;
        localItemsCacheAt = Date.now();
        localRootCurrent = result.root;
      } catch {
        localItemsCache = [];
      }
    }

    return {
      items: localItemsCache || [],
      stats: localStats(),
      indexUpdatedAt: localItemsCacheAt,
      remoteRoot: root,
      truncated: false,
      libraryRoot: root,
      mode: 'local',
    };
  }

  const items = library.decorate();
  return {
    items,
    stats: library.stats(),
    indexUpdatedAt: library.getIndex().updatedAt || 0,
    remoteRoot: library.getIndex().remoteRoot || '',
    truncated: Boolean(library.getIndex().truncated),
    libraryRoot: library.root,
    mode: 'webdav',
  };
}

/**
 * WebDAV 诊断：直接返回服务器原始响应，用于排查「连上了但看不到文件」
 */
async function webdavDiagnose() {
  await ensureInit();

  const cfg = configStore.getWebDAV();
  const out = {
    baseUrl: cfg.baseUrl,
    basePathUsed: '',
    username: cfg.username,
    remoteRoot: cfg.remoteRoot,
    hasPassword: Boolean(cfg.password),
    steps: [],
  };

  const push = (name, ok, detail) => out.steps.push({ name, ok: Boolean(ok), detail: String(detail || '') });

  let client;
  try {
    client = makeClient();
    out.basePathUsed = client.basePath;
    push('创建客户端', true, `根路径 = ${client.basePath || '(空)'}`);
  } catch (err) {
    push('创建客户端', false, (err && err.message) || '失败');
    return out;
  }

  // 1. 根目录 PROPFIND
  try {
    const raw = await client.request('PROPFIND', client.buildUrl(''), {
      headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>',
    });
    out.rootStatus = raw.statusCode;
    out.rootRawHead = raw.body.slice(0, 700);
    out.rootHrefSample = (raw.body.match(/<[^>]*href[^>]*>([\s\S]*?)<\/[^>]*href>/i) || [])[1] || '';
    const rootItems = parseMultiStatusExport(raw.body, client.basePath);
    out.rootParsed = rootItems.map((i) => ({ path: i.path, name: i.name, isDir: i.isDir, size: i.size }));
    push('根目录 PROPFIND', raw.statusCode === 207, `HTTP ${raw.statusCode}，解析出 ${rootItems.length} 项`);
  } catch (err) {
    push('根目录 PROPFIND', false, (err && err.message) || '失败');
    return out;
  }

  // 2. 素材库目录 PROPFIND
  try {
    const raw = await client.request('PROPFIND', client.buildUrl(cfg.remoteRoot || ''), {
      headers: { Depth: '1', 'Content-Type': 'application/xml; charset=utf-8' },
      body: '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:displayname/><d:resourcetype/><d:getcontentlength/></d:prop></d:propfind>',
    });
    out.libStatus = raw.statusCode;
    out.libRawHead = raw.body.slice(0, 900);
    const libItems = parseMultiStatusExport(raw.body, client.basePath);
    out.libParsed = libItems.map((i) => ({ path: i.path, name: i.name, isDir: i.isDir, size: i.size }));
    push('素材库 PROPFIND', raw.statusCode === 207, `HTTP ${raw.statusCode}，解析出 ${libItems.length} 项`);
  } catch (err) {
    push('素材库 PROPFIND', false, (err && err.message) || '失败');
  }

  return out;
}

// ── IPC：下载 ─────────────────────────────────────────────────

async function downloadOne(relPath) {
  await ensureInit();

  // 本地模式：文件本来就在磁盘上，不需要下载
  if (configStore.getSourceType() === 'local') {
    const root = configStore.getLocalRoot();
    const item = (localItemsCache || []).find((f) => f.path === relPath);
    const abs = item && item.localPath ? item.localPath : path.join(root, relPath);

    try {
      const st = await fsp.stat(abs);
      if (st.isFile()) return { ok: true, localPath: abs, alreadyLocal: true };
    } catch {
      throw new Error('文件不存在或已被移动');
    }
    throw new Error('文件不存在');
  }

  const entry = (library.getIndex().files || []).find((f) => f.path === relPath);
  if (!entry) throw new Error('索引中没有该文件，请先刷新');

  const localPath = toLocalPath(library.root, relPath);

  // 已存在且大小匹配，直接返回
  try {
    const st = await fsp.stat(localPath);
    const expected = Number(entry.size) || 0;
    if (st.isFile() && (expected === 0 || st.size === expected)) {
      return { ok: true, localPath, alreadyLocal: true };
    }
  } catch {
    // 不存在，继续下载
  }

  const client = makeClient();
  cancelFlags.delete(relPath);
  downloading.set(relPath, { received: 0, total: Number(entry.size) || 0 });

  try {
    const result = await client.download(relPath, localPath, {
      onProgress: (p) => {
        downloading.set(relPath, p);
        sendEvent('library:downloadProgress', {
          path: relPath,
          received: p.received,
          total: p.total,
          ratio: p.ratio,
        });
      },
      isCancelled: () => cancelFlags.get(relPath) === true,
    });

    return { ok: true, localPath, size: result.size };
  } finally {
    downloading.delete(relPath);
    cancelFlags.delete(relPath);
  }
}

async function download(_e, relPath) {
  try {
    const res = await downloadOne(relPath);
    return res;
  } catch (err) {
    return { ok: false, error: (err && err.message) || '下载失败' };
  }
}

async function downloadMany(_e, relPaths) {
  const list = Array.isArray(relPaths) ? relPaths : [];
  const results = [];
  for (const rel of list) {
    try {
      const r = await downloadOne(rel);
      results.push({ path: rel, ok: true, localPath: r.localPath });
    } catch (err) {
      results.push({ path: rel, ok: false, error: (err && err.message) || '下载失败' });
    }
  }
  return { results };
}

function cancelDownload(_e, relPath) {
  if (relPath) {
    cancelFlags.set(relPath, true);
    return { ok: true };
  }
  for (const key of downloading.keys()) cancelFlags.set(key, true);
  return { ok: true };
}

// ── IPC：拖拽 ─────────────────────────────────────────────────

/**
 * 开始原生拖拽（官方推荐模式）
 *
 * 渲染进程发起 dragstart 时通过 ipcRenderer.send 通知这里，
 * 本进程同步调用 event.sender.startDrag —— 必须用 send 而非 invoke，
 * 因为 invoke 是异步往返，等到返回时 dragstart 手势已经失效。
 *
 * 文件必须已在本地，否则拖出去达芬奇拿到的是空路径。
 */
function handleStartDrag(event, relPath) {
  try {
    if (!configStore) {
      event.sender.send('drag:error', { path: relPath, error: '素材库尚未初始化' });
      return;
    }

    let localPath;

    if (configStore.getSourceType() === 'local') {
      // 本地模式：直接用真实文件路径
      const root = configStore.getLocalRoot();
      const item = (localItemsCache || []).find((f) => f.path === relPath);
      localPath = item && item.localPath ? item.localPath : path.join(root, relPath);
      try {
        const st = fs.statSync(localPath);
        if (!st.isFile()) throw new Error('not a file');
      } catch {
        event.sender.send('drag:error', { path: relPath, error: '文件不存在或已被移动' });
        return;
      }
    } else {
      if (!library) {
        event.sender.send('drag:error', { path: relPath, error: '素材库尚未初始化' });
        return;
      }
      try {
        localPath = toLocalPath(library.root, relPath);
        const st = fs.statSync(localPath);
        if (!st.isFile()) throw new Error('not a file');
      } catch {
        event.sender.send('drag:error', { path: relPath, error: '该素材尚未下载到本地' });
        return;
      }
    }

    // 拖拽图标统一用生成的圆点，避免 Windows 上空图标报错
    let icon = null;
    try {
      icon = nativeImage.createFromBuffer(dragIconBuffer());
      if (icon.isEmpty()) icon = null;
    } catch {
      icon = null;
    }

    const item = { file: localPath };
    if (icon) item.icon = icon;

    event.sender.startDrag(item);
  } catch (err) {
    try {
      event.sender.send('drag:error', { path: relPath, error: (err && err.message) || '拖拽失败' });
    } catch {
      // 忽略
    }
  }
}

// ── IPC：导入媒体池（作为拖拽的补充）───────────────────────────

async function findOrCreateBin(mediaPool, rootFolder, segments, cache) {
  let current = rootFolder;
  let key = '';

  for (const raw of segments) {
    const name = String(raw || '').trim();
    if (!name) continue;
    key = key ? `${key}/${name.toLowerCase()}` : name.toLowerCase();

    if (cache.has(key)) {
      current = cache.get(key);
      continue;
    }

    const subs = (await current.GetSubFolderList()) || [];
    let next = null;
    for (const sub of subs) {
      const subName = await sub.GetName();
      if (String(subName || '').trim().toLowerCase() === name.toLowerCase()) {
        next = sub;
        break;
      }
    }

    if (!next) next = await mediaPool.AddSubFolder(current, name);
    if (!next) throw new Error(`创建素材箱失败：${name}`);

    cache.set(key, next);
    current = next;
  }

  return current;
}

async function importToPool(_e, relPaths) {
  await ensureInit();

  const ctx = await getMediaPoolContext();
  if (ctx.error) return { ok: false, error: ctx.error };

  const list = Array.isArray(relPaths) ? relPaths : [relPaths].filter(Boolean);
  if (list.length === 0) return { ok: false, error: '没有选中素材' };

  const resolve = await getResolve();
  const mediaStorage = await resolve.GetMediaStorage();
  if (!mediaStorage) return { ok: false, error: '无法获取 MediaStorage' };

  const cache = new Map();
  const imported = [];
  const failed = [];

  // 按分类分组，减少素材箱切换
  const groups = new Map();
  for (const rel of list) {
    const segs = String(rel).split('/').filter(Boolean).slice(0, -1);
    const key = segs.join('/');
    if (!groups.has(key)) groups.set(key, { segs, paths: [] });
    groups.get(key).paths.push(rel);
  }

  for (const { segs, paths } of groups.values()) {
    try {
      const binSegments = ['素材库', ...segs];
      const bin = await findOrCreateBin(ctx.mediaPool, ctx.rootFolder, binSegments, cache);
      await ctx.mediaPool.SetCurrentFolder(bin);

      const localPaths = [];
      for (const rel of paths) {
        const r = await downloadOne(rel);
        localPaths.push(r.localPath);
      }

      const added = await mediaStorage.AddItemListToMediaPool(localPaths);
      const addedArr = Array.isArray(added) ? added : [];
      paths.forEach((rel, i) => {
        if (i < addedArr.length) imported.push({ path: rel, item: addedArr[i] });
        else failed.push({ path: rel, error: '达芬奇未接受该素材' });
      });
    } catch (err) {
      for (const rel of paths) failed.push({ path: rel, error: (err && err.message) || '导入失败' });
    }
  }

  if (imported.length > 0) {
    const r = await getResolve();
    if (r) await r.OpenPage('media');
  }

  return { ok: true, imported: imported.length, failed, items: library.decorate() };
}

// ── IPC：杂项 ─────────────────────────────────────────────────

async function clearCache(_e, relPaths) {
  await ensureInit();
  const res = await library.clearLocal(Array.isArray(relPaths) ? relPaths : null);
  return { ok: true, removed: res.removed, items: library.decorate(), stats: library.stats() };
}

async function openLibraryFolder() {
  await ensureInit();
  const err = await shell.openPath(library.root);
  return { ok: !err, error: err || '' };
}

async function revealLocal(_e, relPath) {
  await ensureInit();
  try {
    const abs = toLocalPath(library.root, relPath);
    if (fs.existsSync(abs)) {
      shell.showItemInFolder(abs);
      return { ok: true };
    }
    return { ok: false, error: '本地文件不存在' };
  } catch (err) {
    return { ok: false, error: (err && err.message) || '' };
  }
}

/**
 * 保存素材标签
 *
 * 本地模式：写到素材旁边的 .meta.json（跟着文件走，网盘同步不冲突）
 * WebDAV 模式：写到本地缓存目录的 meta.json
 */
async function setTags(_e, payload) {
  await ensureInit();
  const rel = payload && payload.path;
  if (!rel) return { ok: false, error: '缺少路径' };

  const tags = normalizeTags(payload.tags || []);

  if (configStore.getSourceType() === 'local') {
    const root = configStore.getLocalRoot();
    const item = (localItemsCache || []).find((f) => f.path === rel);
    const abs = item && item.localPath ? item.localPath : path.join(root, rel);

    try {
      await tagstore.writeMeta(abs, tags, true);
    } catch (err) {
      return { ok: false, error: `写入标签失败：${(err && err.message) || err}` };
    }

    // 更新内存缓存，避免整盘重扫
    if (item) {
      item.tags = tags;
      item.tagSource = tags.length > 0 ? 'manual' : 'none';
    }
    return { ok: true, tags, items: localItemsCache || [] };
  }

  await library.setTags(rel, tags);
  return { ok: true, tags, items: library.decorate() };
}

/** 返回标签体系（供界面渲染筛选栏和编辑弹窗） */
async function getTagSchema() {
  return {
    dimensions: Object.values(tagSchema.DIMENSIONS).map((d) => ({
      key: d.key,
      label: d.label,
      tags: d.tags,
    })),
  };
}

/**
 * 检查更新
 *
 * 额外处理：更新装完但还没重启时，磁盘上的版本比内存里的新。
 * 这种情况下应该提示「请重启达芬奇」，而不是继续报「有新版本」。
 */
async function checkUpdate() {
  const res = await updater.checkUpdate(PLUGIN_VERSION);

  // 读磁盘上的版本（更新过的文件已经落盘，但内存里还是旧的）
  let diskVersion = '';
  try {
    const mainSrc = await fsp.readFile(path.join(__dirname, 'main.js'), 'utf8');
    const m = mainSrc.match(/PLUGIN_VERSION\s*=\s*'([^']+)'/);
    if (m) diskVersion = m[1];
  } catch {
    // 忽略
  }

  const pendingRestart = Boolean(
    diskVersion && updater.compareVersion(diskVersion, PLUGIN_VERSION) > 0
  );

  return {
    ...res,
    current: PLUGIN_VERSION,
    diskVersion,
    pendingRestart,
    // 已装新版本只差重启时，不再提示「有新版本」
    hasUpdate: pendingRestart ? false : res.hasUpdate,
  };
}

/**
 * 自动下载并安装更新
 *
 * 依次尝试 GitHub → GitHub 代理 → Gitee，第一个成功的就用。
 * 安装时跳过被占用的 .node 文件，装完提示用户重启达芬奇。
 */
async function applyUpdate(event, version) {
  const send = (payload) => {
    try {
      event.sender.send('update:progress', payload);
    } catch {
      // 忽略
    }
  };

  const tmpRoot = path.join(app.getPath('temp'), `resolve-media-update-${Date.now()}`);
  const zipPath = path.join(tmpRoot, 'update.zip');
  const extractDir = path.join(tmpRoot, 'extracted');
  const installDir = __dirname; // 当前插件所在目录

  const cleanup = async () => {
    try {
      await fsp.rm(tmpRoot, { recursive: true, force: true });
    } catch {
      // 忽略
    }
  };

  try {
    await fsp.mkdir(tmpRoot, { recursive: true });

    // ── 1. 下载 ──
    const urls = autoinstall.buildAssetUrls(version);
    let downloaded = null;
    const failures = [];

    for (const url of urls) {
      const host = (() => {
        try {
          return new URL(url).hostname;
        } catch {
          return url;
        }
      })();

      send({ phase: 'download', host, status: 'trying' });

      try {
        const res = await autoinstall.downloadTo(url, zipPath, {
          timeout: 90000,
          onProgress: (p) => {
            send({ phase: 'download', host, status: 'progress', ratio: p.ratio, received: p.received, total: p.total });
          },
        });
        downloaded = { url, host, size: res.size };
        send({ phase: 'download', host, status: 'done', size: res.size });
        break;
      } catch (err) {
        failures.push(`${host}: ${(err && err.message) || '失败'}`);
        send({ phase: 'download', host, status: 'failed', error: (err && err.message) || '失败' });
      }
    }

    if (!downloaded) {
      await cleanup();
      return { ok: false, error: `下载失败：${failures.join('；')}` };
    }

    // ── 2. 解压 ──
    send({ phase: 'extract' });
    await autoinstall.extractZip(zipPath, extractDir);

    const srcDir = await autoinstall.findPluginDir(extractDir);

    // 校验新版本号，防止装错包
    let newVersion = '';
    try {
      const mainSrc = await fsp.readFile(path.join(srcDir, 'main.js'), 'utf8');
      const m = mainSrc.match(/PLUGIN_VERSION\s*=\s*'([^']+)'/);
      if (m) newVersion = m[1];
    } catch {
      // 忽略
    }

    if (newVersion && newVersion !== String(version).replace(/^v/i, '')) {
      await cleanup();
      return { ok: false, error: `版本校验失败：期望 ${version}，包内是 ${newVersion}` };
    }

    // ── 3. 备份 ──
    send({ phase: 'backup' });
    const backupRoot = path.join(app.getPath('userData'), 'update-backups');
    const backup = await autoinstall.backupDir(installDir, backupRoot);

    // ── 4. 安装 ──
    send({ phase: 'install' });
    const result = await autoinstall.installFiles(srcDir, installDir);

    await cleanup();

    send({
      phase: 'done',
      copied: result.copied,
      skipped: result.skipped,
      version: newVersion || String(version),
      backup: backup.ok ? backup.path : '',
    });

    return {
      ok: true,
      version: newVersion || String(version),
      copied: result.copied,
      skipped: result.skipped,
      backup: backup.ok ? backup.path : '',
      source: downloaded.host,
    };
  } catch (err) {
    await cleanup();
    send({ phase: 'error', error: (err && err.message) || '安装失败' });
    return { ok: false, error: (err && err.message) || '安装失败' };
  }
}

/**
 * 重启插件：已废弃
 *
 * 之前提供「重启插件」按钮，但它只能重启 Electron 窗口，
 * 而 main.js 是主进程代码，窗口重启不会重新加载它。
 * 必须重启整个达芬奇插件才生效，所以这个功能删掉了。
 */

/** 用系统浏览器打开下载页 */
/**
 * 选一个可用的下载地址：GitHub 优先，超时或不通时回退 Gitee。
 *
 * 不检测具体 zip 是否存在（HEAD 请求可能被 CDN 拒绝），
 * 只探测 host 是否可达，够用来决定给用户打开哪个链接。
 */
async function pickDownload() {
  const urls = [
    { name: 'github', url: 'https://github.com/laomaia/resolve-media-library/releases/latest' },
    { name: 'gitee', url: 'https://gitee.com/laomaing/resolve-media-library/releases' },
  ];

  for (const item of urls) {
    try {
      const ok = await updater.probeHost(item.url, 4000);
      if (ok) return { ok: true, url: item.url, source: item.name };
    } catch {
      // 试下一个
    }
  }

  // 都不通也给 GitHub 链接，让用户在浏览器里自己看
  return { ok: true, url: urls[0].url, source: 'github', fallback: true };
}

async function openDownloadPage(_e, url) {
  const target = url && /^https?:\/\//i.test(url)
    ? url
    : 'https://github.com/laomaia/resolve-media-library/releases/latest';

  try {
    await shell.openExternal(target);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: (err && err.message) || '无法打开浏览器' };
  }
}

async function getAppInfo() {
  const resolve = await getResolve();
  let version = '';
  if (resolve) {
    try {
      version = await resolve.GetVersionString();
    } catch {
      // 忽略
    }
  }
  await ensureInit();
  return {
    resolveConnected: Boolean(resolve),
    resolveVersion: version,
    pluginId: PLUGIN_ID,
    pluginVersion: PLUGIN_VERSION,
    libraryRoot: library ? library.root : '',
  };
}

/** 读取磁盘上的插件版本（与内存中的 PLUGIN_VERSION 对比，判断是否需要重启） */
async function getDiskVersion() {
  try {
    const mainSrc = await fsp.readFile(path.join(__dirname, 'main.js'), 'utf8');
    const m = mainSrc.match(/PLUGIN_VERSION\s*=\s*'([^']+)'/);
    if (!m) return { running: PLUGIN_VERSION, disk: PLUGIN_VERSION, pendingRestart: false };
    const disk = m[1];
    const pendingRestart = updater.compareVersion(disk, PLUGIN_VERSION) > 0;
    return { running: PLUGIN_VERSION, disk, pendingRestart };
  } catch {
    return { running: PLUGIN_VERSION, disk: PLUGIN_VERSION, pendingRestart: false };
  }
}

// ── 窗口 ──────────────────────────────────────────────────────
function registerIpc() {
  ipcMain.handle('cfg:state', getConfigState);
  ipcMain.handle('cfg:save', saveConfig);
  ipcMain.handle('cfg:test', testConnection);
  ipcMain.handle('cfg:pickLibraryRoot', pickLibraryRoot);
  ipcMain.handle('cfg:setSourceType', setSourceType);
  ipcMain.handle('cfg:pickLocalRoot', pickLocalRoot);

  ipcMain.handle('lib:sync', syncCloud);
  ipcMain.handle('lib:list', listItems);
  ipcMain.handle('lib:diagnose', webdavDiagnose);
  ipcMain.handle('lib:clearCache', clearCache);
  ipcMain.handle('lib:openFolder', openLibraryFolder);
  ipcMain.handle('lib:reveal', revealLocal);
  ipcMain.handle('lib:setTags', setTags);
  ipcMain.handle('lib:tagSchema', getTagSchema);

  ipcMain.handle('dl:one', download);
  ipcMain.handle('dl:many', downloadMany);
  ipcMain.handle('dl:cancel', cancelDownload);

  ipcMain.on('drag:start', handleStartDrag);
  ipcMain.handle('pool:import', importToPool);

  ipcMain.handle('app:info', getAppInfo);
  ipcMain.handle('app:checkUpdate', checkUpdate);
  ipcMain.handle('app:openDownload', openDownloadPage);
  ipcMain.handle('app:pickDownload', pickDownload);
  ipcMain.handle('app:applyUpdate', applyUpdate);
  ipcMain.handle('app:diskVersion', getDiskVersion);
  ipcMain.handle('win:toggleOnTop', toggleAlwaysOnTop);
  ipcMain.handle('win:getOnTop', getAlwaysOnTop);
  ipcMain.handle('win:dockRight', dockRight);
}

/**
 * 计算默认窗口位置：贴屏幕右侧，像一条侧栏
 * 达芬奇插件只能开独立窗口，靠"置顶 + 靠右"来接近内嵌面板的体感
 */
function defaultBounds() {
  const { screen } = require('electron');
  const area = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(420, Math.round(area.width * 0.28));
  const height = Math.min(900, area.height - 60);
  return {
    width,
    height,
    x: Math.max(0, area.width - width - 12),
    y: 40,
  };
}

function createWindow() {
  const settings = (configStore && configStore.getSettings()) || {};
  const saved = settings.windowBounds;

  // 有保存位置就用，否则贴右侧
  const bounds = saved && saved.width ? saved : defaultBounds();
  // 默认不置顶：只有用户明确开启过才置顶
  const onTop = settings.alwaysOnTop === true;

  mainWindow = new BrowserWindow({
    width: bounds.width,
    height: bounds.height,
    x: bounds.x,
    y: bounds.y,
    minWidth: 340,
    minHeight: 420,
    title: '素材库',
    backgroundColor: '#1b1b1b',
    alwaysOnTop: onTop,
    // 不要任务栏重复图标，像个工具面板
    skipTaskbar: false,
    // 去掉系统菜单栏（File/Edit/View...），界面自带全部入口
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  // 置顶时用 floating 层级
  if (onTop) {
    mainWindow.setAlwaysOnTop(true, 'floating');
  }

  // 记住位置大小
  const persistBounds = async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      const b = mainWindow.getBounds();
      await configStore.updateSettings({ windowBounds: b });
    } catch {
      // 忽略
    }
  };

  mainWindow.on('resize', persistBounds);
  mainWindow.on('move', persistBounds);

  mainWindow.on('close', async () => {
    await persistBounds();
    app.quit();
  });

  mainWindow.loadFile('index.html');
}

/** 切换置顶 */
/**
 * 切换 / 查询窗口置顶
 *
 * 不传 value 就是切换；传 boolean 就是设为该值。
 * 返回值始终带上窗口的【真实】置顶状态，前端据此更新按钮，避免状态不同步。
 */
async function toggleAlwaysOnTop(_e, value) {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口不可用' };

  // 以窗口实际状态为准，不用配置文件里的值（可能不同步）
  const current = mainWindow.isAlwaysOnTop();
  const next = typeof value === 'boolean' ? value : !current;

  mainWindow.setAlwaysOnTop(next, next ? 'floating' : undefined);
  await configStore.updateSettings({ alwaysOnTop: next });

  return { ok: true, alwaysOnTop: next };
}

/** 只查询当前置顶状态，不改动 */
async function getAlwaysOnTop() {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, alwaysOnTop: false };
  return { ok: true, alwaysOnTop: mainWindow.isAlwaysOnTop() };
}

/** 把窗口吸附到屏幕右侧并收窄 */
async function dockRight() {
  if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, error: '窗口不可用' };

  const { screen } = require('electron');
  const area = screen.getPrimaryDisplay().workAreaSize;
  const width = Math.min(420, Math.round(area.width * 0.28));
  const height = Math.min(900, area.height - 60);

  mainWindow.setBounds({
    width,
    height,
    x: Math.max(0, area.width - width - 12),
    y: 40,
  });

  const b = mainWindow.getBounds();
  await configStore.updateSettings({ windowBounds: b });
  return { ok: true, bounds: b };
}

app.whenReady().then(async () => {
  await ensureInit();
  registerIpc();
  // 彻底移除应用菜单（File/Edit/View/Window/Help）
  Menu.setApplicationMenu(null);
  createWindow();
});

app.on('window-all-closed', () => app.quit());

app.on('before-quit', () => {
  try {
    WorkflowIntegration.CleanUp();
  } catch {
    // 忽略
  }
  resolveObj = null;
});
