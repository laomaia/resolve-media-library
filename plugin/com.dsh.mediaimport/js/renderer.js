'use strict';

/**
 * 渲染进程
 *
 * 布局：
 *   顶栏     标题 + 搜索 + 置顶/刷新/设置
 *   类型标签  音效 | BGM | 图片 | 视频   （横向等宽）
 *   素材网格  卡片
 *   状态栏   状态 / 统计 / 下载状态筛选（不起眼）
 *
 * 拖拽流程：
 *   dragstart 立刻 preventDefault → 本地有文件就调 startDrag 交给系统；
 *   没有就先下载，下完提示再拖一次。
 */

const api = window.mediaLibrary;

// ── 状态 ──────────────────────────────────────────────────────
const state = {
  items: [],
  stats: {},
  config: {},
  type: 'audio',     // 当前类型，固定四选一，没有「全部」
  status: 'all',     // all | local | remote
  keyword: '',
  downloading: new Map(),
  syncing: false,
  sourceType: 'local',
  // 标签
  tagSchema: { dimensions: [] },
  activeTags: new Set(),   // 当前选中的筛选标签
  editingItem: null,       // 正在编辑标签的素材
  editingTags: { mood: [], style: [] },
};

// ── DOM ───────────────────────────────────────────────────────
const $ = (id) => document.getElementById(id);
const el = {
  connDot: $('connDot'),
  searchInput: $('searchInput'),
  btnOnTop: $('btnOnTop'),
  btnRefresh: $('btnRefresh'),
  btnSettings: $('btnSettings'),
  typeTabs: $('typeTabs'),
  cntAudio: $('cntAudio'),
  cntBgm: $('cntBgm'),
  cntImage: $('cntImage'),
  cntVideo: $('cntVideo'),
  itemGrid: $('itemGrid'),
  emptyState: $('emptyState'),
  statusText: $('statusText'),
  resultText: $('resultText'),
  statSize: $('statSize'),
  versionText: $('versionText'),
  btnStatusFilter: $('btnStatusFilter'),
  statusPopover: $('statusPopover'),
  settingsMask: $('settingsMask'),
  btnSettingsClose: $('btnSettingsClose'),
  inpBaseUrl: $('inpBaseUrl'),
  inpUsername: $('inpUsername'),
  inpPassword: $('inpPassword'),
  inpRemoteRoot: $('inpRemoteRoot'),
  inpLibraryRoot: $('inpLibraryRoot'),
  inpLocalRoot: $('inpLocalRoot'),
  btnPickLocal: $('btnPickLocal'),
  btnPickRoot: $('btnPickRoot'),
  testResult: $('testResult'),
  btnTest: $('btnTest'),
  btnSaveConfig: $('btnSaveConfig'),
  btnDiagnose: $('btnDiagnose'),
  diagOutput: $('diagOutput'),
  toast: $('toast'),
  tabLocal: $('tabLocal'),
  tabWebdav: $('tabWebdav'),
  panelLocal: $('panelLocal'),
  panelWebdav: $('panelWebdav'),
  // 标签
  tagBar: $('tagBar'),
  tagRowMood: $('tagRowMood'),
  tagRowStyle: $('tagRowStyle'),
  tagMask: $('tagMask'),
  tagTitle: $('tagTitle'),
  btnTagClose: $('btnTagClose'),
  btnTagClear: $('btnTagClear'),
  btnTagSave: $('btnTagSave'),
  pickerMood: $('pickerMood'),
  pickerStyle: $('pickerStyle'),
  tagHint: $('tagHint'),
  // 更新
  btnUpdate: $('btnUpdate'),
  updateMask: $('updateMask'),
  btnUpdateClose: $('btnUpdateClose'),
  btnUpdateGo: $('btnUpdateGo'),
  btnUpdateNow: $('btnUpdateNow'),
  updateProgress: $('updateProgress'),
  updateBar: $('updateBar'),
  updateProgressText: $('updateProgressText'),
  updateTip: $('updateTip'),
  updateCurrent: $('updateCurrent'),
  updateNew: $('updateNew'),
  updateNotes: $('updateNotes'),
  btnCheckUpdate: $('btnCheckUpdate'),
  updateStatus: $('updateStatus'),
};

// ── 工具 ──────────────────────────────────────────────────────
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function fmtSize(bytes) {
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

function extOf(name) {
  const m = String(name).match(/\.([^.]+)$/);
  return m ? m[1].toLowerCase() : '';
}

/** 兜底类型判断（后端已给 type，这里只防老数据） */
function kindOf(name) {
  const e = extOf(name);
  if (['wav', 'mp3', 'aif', 'aiff', 'flac', 'm4a', 'aac', 'ogg', 'bwf', 'wma', 'opus', 'caf'].includes(e)) return 'audio';
  if (['mp4', 'mov', 'mxf', 'mkv', 'avi', 'webm', 'm4v', 'mts', 'm2ts', 'wmv', 'flv', 'braw', 'r3d'].includes(e)) return 'video';
  if ([
    'png', 'jpg', 'jpeg', 'jpe', 'jfif', 'bmp', 'dib', 'gif', 'webp',
    'tif', 'tiff', 'heic', 'heif', 'avif', 'dpx', 'exr', 'cin', 'hdr',
    'pfm', 'sgi', 'rgb', 'tga', 'vda', 'icb', 'vst', 'psd', 'psb',
    'xcf', 'jp2', 'j2k', 'jpx', 'jpm', 'pcx', 'dds', 'ico', 'svg', 'jxl',
  ].includes(e)) return 'image';
  return 'other';
}

const TYPE_META = {
  audio: { label: '音效', icon: '♪' },
  bgm: { label: 'BGM', icon: '♫' },
  image: { label: '图片', icon: '▣' },
  video: { label: '视频', icon: '▶' },
  other: { label: '其他', icon: '●' },
};

function setStatus(text, kind = '') {
  el.statusText.textContent = text;
  el.statusText.className = kind ? `status-${kind}` : '';
}

let toastTimer = null;
function toast(text, kind = '') {
  el.toast.textContent = text;
  el.toast.className = `toast show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.toast.className = 'toast'; }, 3000);
}

// ── 配置 ──────────────────────────────────────────────────────
async function loadConfig() {
  state.config = await api.getConfig();

  el.inpBaseUrl.value = state.config.baseUrl || '';
  el.inpUsername.value = state.config.username || '';
  el.inpRemoteRoot.value = (state.config.remoteRoot || '').replace(/^\//, '');
  el.inpLibraryRoot.value = state.config.libraryRoot || '';
  el.inpLocalRoot.value = state.config.localRoot || '';

  setSourceTab(state.config.sourceType === 'webdav' ? 'webdav' : 'local');

  const isLocal = state.config.sourceType !== 'webdav';
  const ready = isLocal
    ? Boolean(state.config.localRoot)
    : Boolean(state.config.baseUrl && state.config.username && state.config.hasPassword);

  el.connDot.classList.toggle('on', ready);
}

function setSourceTab(type) {
  const isLocal = type !== 'webdav';
  el.tabLocal.classList.toggle('active', isLocal);
  el.tabWebdav.classList.toggle('active', !isLocal);
  el.panelLocal.style.display = isLocal ? 'block' : 'none';
  el.panelWebdav.style.display = isLocal ? 'none' : 'block';
  state.sourceType = isLocal ? 'local' : 'webdav';
}

// ── 数据 ──────────────────────────────────────────────────────
async function loadItems() {
  const res = await api.list();
  state.items = res.items || [];
  state.stats = res.stats || {};
  // 列表重绘后旧卡片节点会失效，先停掉播放免得声音继续
  if (typeof stopPlayback === 'function') stopPlayback();
  render();
}

// ── 渲染 ──────────────────────────────────────────────────────

/**
 * 拖拽后抑制一次点击
 * 浏览器在拖拽结束时会补发一次 click，不拦的话松手就误触发播放
 */
let suppressClick = false;

/** 当前类型筛选后的素材 */
function itemsOfType(type) {
  return state.items.filter((it) => (it.type || it.kind) === type);
}

function updateTypeCounts() {
  el.cntAudio.textContent = itemsOfType('audio').length;
  el.cntBgm.textContent = itemsOfType('bgm').length;
  el.cntImage.textContent = itemsOfType('image').length;
  el.cntVideo.textContent = itemsOfType('video').length;

  for (const btn of el.typeTabs.querySelectorAll('.typetab')) {
    btn.classList.toggle('active', btn.dataset.type === state.type);
  }
}

function visibleItems() {
  const kw = state.keyword.trim().toLowerCase();
  let list = itemsOfType(state.type);

  if (state.status === 'local') list = list.filter((it) => it.status === 'local');
  if (state.status === 'remote') list = list.filter((it) => it.status !== 'local');

  // 标签筛选：只在 BGM 分类下生效
  // 标签是 BGM 专属的属性，音效/图片/视频页不该受它影响
  if (state.type === 'bgm' && state.activeTags.size > 0) {
    list = list.filter((it) => {
      const tags = it.tags || [];
      for (const t of state.activeTags) {
        if (!tags.includes(t)) return false;
      }
      return true;
    });
  }

  if (kw) {
    list = list.filter((it) => `${it.name} ${it.path}`.toLowerCase().includes(kw));
  }
  return list;
}

function render() {
  updateTypeCounts();
  updateTagBar();

  const items = visibleItems();

  // 状态栏统计
  const totalSize = items.reduce((s, i) => s + (Number(i.size) || 0), 0);
  el.resultText.textContent = `${items.length} 个素材`;
  el.statSize.textContent = fmtSize(totalSize);
  el.versionText.textContent = '';

  el.itemGrid.innerHTML = '';
  el.emptyState.style.display = items.length ? 'none' : 'flex';

  if (!items.length) {
    const noSource = state.items.length === 0;
    const typeLabel = (TYPE_META[state.type] || {}).label || '素材';
    el.emptyState.innerHTML = noSource
      ? '<div class="empty-title">还没有素材</div><div class="empty-sub">点右上角「设置」选择素材文件夹，然后「刷新」</div>'
      : `<div class="empty-title">没有${typeLabel}</div><div class="empty-sub">换个分类看看，或清空搜索</div>`;
    return;
  }

  const frag = document.createDocumentFragment();
  for (const it of items) frag.appendChild(makeCard(it));
  el.itemGrid.appendChild(frag);
}

function makeCard(it) {
  const card = document.createElement('div');
  card.className = 'card';
  card.dataset.path = it.path;

  const type = it.type || kindOf(it.name);
  const meta = TYPE_META[type] || TYPE_META.other;
  const isLocal = it.status === 'local';
  const isAudio = type === 'audio' || type === 'bgm';

  // 缩略区只保留必要信息：状态点 + 类型图标 + 播放指示
  let statusDot = '';
  if (isLocal) statusDot = '<span class="dot-local" title="已下载"></span>';
  else statusDot = '<span class="dot-remote" title="仅云端"></span>';

  // 播放提示只在悬停或播放时出现；未下载时显示下载箭头并常驻
  const playHint = isAudio
    ? `<span class="play-hint${isLocal ? '' : ' is-download'}" title="${isLocal ? '点击播放' : '点击下载'}">` +
      `${isLocal ? '<span class="pb-icon">▶</span>' : '↓'}</span>`
    : '';

  // 标签行（只显示前 3 个，多了省略）
  const tags = it.tags || [];
  let tagRow = '';
  if (tags.length > 0) {
    const shown = tags.slice(0, 3);
    const more = tags.length > 3 ? `<span class="tag-more">+${tags.length - 3}</span>` : '';
    tagRow = `<div class="card-tags">${shown.map((t) => `<span class="tag-mini">${escapeHtml(t)}</span>`).join('')}${more}</div>`;
  }

  card.innerHTML = `
    <div class="card-thumb kind-${type}">
      <span class="kind-icon">${meta.icon}</span>
      ${statusDot}
      ${playHint}
      <span class="playing-bars"><i></i><i></i><i></i></span>
    </div>
    <div class="card-body">
      <div class="card-name" title="${escapeHtml(it.name)}">${escapeHtml(it.name)}</div>
      <div class="card-meta">
        <span class="card-type type-${type}">${meta.label}</span>
        <span class="card-size">${fmtSize(it.size)}</span>
      </div>
      ${tagRow}
    </div>
  `;

  // ── 单击卡片：播放 / 暂停（仅音频类）──
  if (isAudio) {
    card.addEventListener('click', (e) => {
      // 从拖拽释放过来的不算点击
      if (suppressClick) {
        suppressClick = false;
        return;
      }
      if (isLocal) {
        playItem(it, card);
      } else {
        ensureLocal(it).then((ok) => { if (ok) playItem(it, card); });
      }
    });
  }

  // ── 拖拽：按住拖动到时间轴 ──
  card.draggable = true;
  card.addEventListener('dragstart', (e) => {
    e.preventDefault();
    suppressClick = true;   // 拖拽开始后，松手时不要触发点击播放
    beginDrag(it);
  });
  card.addEventListener('dragend', () => {
    // 稍等一下再复位，确保 click 事件已经处理完
    setTimeout(() => { suppressClick = false; }, 200);
  });

  // 右键：编辑标签
  card.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    openTagEditor(it);
  });

  return card;
}

// ── 标签 ──────────────────────────────────────────────────────

/** 加载标签体系 */
async function loadTagSchema() {
  try {
    const s = await api.tagSchema();
    if (s && Array.isArray(s.dimensions)) state.tagSchema = s;
  } catch {
    // 忽略，界面退化为无标签栏
  }
}

/** 只在 BGM 页显示标签栏 */
function updateTagBar() {
  const show = state.type === 'bgm' && state.items.length > 0;
  el.tagBar.style.display = show ? 'block' : 'none';
  if (!show) return;

  for (const dim of state.tagSchema.dimensions || []) {
    const container = el.tagBar.querySelector(`.tagbar-tags[data-dim="${dim.key}"]`);
    if (!container) continue;

    // 统计该维度下每个标签在 BGM 里的数量
    const counts = new Map();
    for (const it of state.items) {
      if ((it.type || it.kind) !== 'bgm') continue;
      for (const t of it.tags || []) counts.set(t, (counts.get(t) || 0) + 1);
    }

    container.innerHTML = '';
    for (const tag of dim.tags) {
      const n = counts.get(tag) || 0;
      if (n === 0) continue; // 没有素材的标签不显示，避免空壳

      const btn = document.createElement('button');
      btn.className = `tagchip${state.activeTags.has(tag) ? ' active' : ''}`;
      btn.innerHTML = `${tag}<span class="tagchip-n">${n}</span>`;
      btn.addEventListener('click', () => {
        if (state.activeTags.has(tag)) state.activeTags.delete(tag);
        else state.activeTags.add(tag);
        render();
      });
      container.appendChild(btn);
    }

    // 该维度一个标签都没有 → 隐藏整行
    const row = dim.key === 'mood' ? el.tagRowMood : el.tagRowStyle;
    if (row) row.style.display = container.children.length > 0 ? 'flex' : 'none';
  }
}

/** 打开标签编辑弹窗 */
function openTagEditor(it) {
  state.editingItem = it;
  const grouped = { mood: [], style: [] };
  for (const t of it.tags || []) {
    for (const dim of state.tagSchema.dimensions || []) {
      if (dim.tags.includes(t)) grouped[dim.key].push(t);
    }
  }
  state.editingTags = grouped;

  el.tagTitle.textContent = `编辑标签 · ${it.name}`;
  el.tagHint.textContent = it.tagSource === 'auto'
    ? '当前是自动识别的标签，改动后会转为手动标签'
    : (it.tagSource === 'manual' ? '手动标签' : '还没有标签');

  renderTagPickers();
  el.tagMask.classList.add('show');
}

function renderTagPickers() {
  for (const dim of state.tagSchema.dimensions || []) {
    const box = dim.key === 'mood' ? el.pickerMood : el.pickerStyle;
    if (!box) continue;

    box.innerHTML = '';
    for (const tag of dim.tags) {
      const selected = state.editingTags[dim.key].includes(tag);
      const btn = document.createElement('button');
      btn.className = `tagpick${selected ? ' selected' : ''}`;
      btn.textContent = tag;
      btn.addEventListener('click', () => {
        const arr = state.editingTags[dim.key];
        const i = arr.indexOf(tag);
        if (i >= 0) arr.splice(i, 1);
        else arr.push(tag);
        renderTagPickers();
      });
      box.appendChild(btn);
    }
  }
}

async function saveTagEditor() {
  const it = state.editingItem;
  if (!it) return;

  const tags = [...state.editingTags.mood, ...state.editingTags.style];
  const res = await api.setTags({ path: it.path, tags });

  if (!res.ok) {
    toast(`保存失败：${res.error}`, 'err');
    return;
  }

  // 直接更新本地对象，避免整盘重扫
  it.tags = tags;
  it.tagSource = tags.length > 0 ? 'manual' : 'none';

  el.tagMask.classList.remove('show');
  state.editingItem = null;
  render();
  toast('标签已保存', 'ok');
}

// ── 拖拽 ──────────────────────────────────────────────────────
async function beginDrag(it) {
  if (it.status !== 'local') {
    toast(`「${it.name}」还没下载，正在下载…`);
    const ok = await ensureLocal(it);
    if (ok) {
      it.status = 'local';
      render();
      toast(`「${it.name}」已下载，再拖一次即可`, 'ok');
    } else {
      toast('下载失败', 'err');
    }
    return;
  }

  setStatus(`正在拖拽：${it.name}`);
  api.startDrag(it.path);
  setTimeout(() => {
    if (el.statusText.textContent.startsWith('正在拖拽')) setStatus('就绪');
  }, 2000);
}

api.onDragError((p) => {
  if (!p) return;
  toast(p.error || '拖拽失败', 'err');
  setStatus(p.error || '拖拽失败', 'err');
});

// ── 下载 ──────────────────────────────────────────────────────
async function ensureLocal(it) {
  if (it.status === 'local') return true;
  if (state.downloading.has(it.path)) return false;

  state.downloading.set(it.path, 0);
  setStatus(`正在下载 ${it.name}…`);

  try {
    const res = await api.download(it.path);
    if (!res.ok) {
      toast(`下载失败：${res.error}`, 'err');
      return false;
    }
    it.status = 'local';
    it.localPath = res.localPath;
    it.localSize = res.size || it.size;
    await loadItems();
    setStatus(`已下载 ${it.name}`, 'ok');
    return true;
  } catch (err) {
    toast(`下载异常：${(err && err.message) || err}`, 'err');
    return false;
  } finally {
    state.downloading.delete(it.path);
    render();
  }
}

// ── 试听 ──────────────────────────────────────────────────────

/**
 * 全局唯一的播放器
 *
 * 之前每个 Audio 实例散落各处，快速点击会创建多个同时播放的实例。
 * 现在所有播放都经过这里，任何时刻最多只有一个在响。
 */
const player = {
  audio: null,      // 当前 Audio 实例
  path: '',         // 当前播放的素材路径
  card: null,       // 当前对应的卡片
  token: 0,         // 递增编号，用来丢弃过期的 play() 回调

  /** 彻底停掉当前播放，并清理旧实例 */
  stopAll() {
    this.token += 1; // 让所有未完成的 play() 回调失效

    if (this.audio) {
      try {
        this.audio.pause();
        this.audio.onended = null;
        this.audio.onerror = null;
        this.audio.removeAttribute('src');
        this.audio.load(); // 释放底层资源
      } catch {
        // 忽略
      }
    }

    if (this.card) setCardPlaying(this.card, false);

    this.audio = null;
    this.path = '';
    this.card = null;
  },
};

/** 把一张卡片的播放外观设为「播放中」或「正常」 */
function setCardPlaying(card, playing) {
  if (!card || !card.isConnected) return;
  card.classList.toggle('playing', playing);
  const icon = card.querySelector('.pb-icon');
  if (icon) icon.textContent = playing ? '❚❚' : '▶';
}
/**
 * 播放 / 停止某个素材
 *
 * 快速连点的行为：
 *  - 同一张卡片：播放 ↔ 停止来回切换，绝不叠加
 *  - 不同卡片：停止旧的，播放新的
 */
function playItem(it, card) {
  // 点的是正在播放的那张 → 停止
  if (player.path === it.path && player.audio) {
    player.stopAll();
    setStatus('就绪');
    return;
  }

  // 不管之前播的是哪个，先彻底停掉
  player.stopAll();

  // 本次播放的唯一编号，用于丢弃过期回调
  const myToken = player.token;

  const audio = new Audio(`file://${it.localPath.replace(/\\/g, '/')}`);
  audio.preload = 'auto';

  audio.addEventListener('ended', () => {
    if (player.token !== myToken) return;
    player.stopAll();
    setStatus('就绪');
  });

  audio.addEventListener('error', () => {
    if (player.token !== myToken) return;
    player.stopAll();
    toast('无法播放这个文件', 'err');
  });

  player.audio = audio;
  player.path = it.path;
  player.card = card;

  audio.play().then(() => {
    // 播放期间又被点了别的 → 立即停掉这个迟到的实例
    if (player.token !== myToken) {
      try {
        audio.pause();
        audio.removeAttribute('src');
        audio.load();
      } catch {
        // 忽略
      }
      return;
    }
    setCardPlaying(card, true);
    setStatus(`正在播放：${it.name}`, 'playing');
  }).catch((err) => {
    if (player.token !== myToken) return;
    player.stopAll();
    // 快速连点时 pause() 会导致 play() 被中断，这不算错误
    const msg = (err && err.name) || '';
    if (msg !== 'AbortError') toast('播放失败', 'err');
  });
}

/** 停掉所有播放（切换分类、刷新列表、关闭窗口时调用） */
function stopPlayback() {
  player.stopAll();
  setStatus('就绪');
}

// ── 设置 ──────────────────────────────────────────────────────
function openSettings() {
  el.settingsMask.classList.add('show');
  el.testResult.textContent = '';
  el.testResult.className = 'test-result';
  el.inpPassword.value = '';
  el.inpPassword.placeholder = state.config.hasPassword ? '已保存（留空则不修改）' : '不是登录密码';
  el.diagOutput.style.display = 'none';
}

async function doTest() {
  el.testResult.textContent = '测试中…';
  el.testResult.className = 'test-result';

  const res = await api.testConnection({
    baseUrl: el.inpBaseUrl.value.trim(),
    username: el.inpUsername.value.trim(),
    password: el.inpPassword.value,
    remoteRoot: el.inpRemoteRoot.value.trim(),
  });

  if (res.ok) {
    el.testResult.textContent = `✓ ${res.message}`;
    el.testResult.className = 'test-result ok';
  } else {
    el.testResult.textContent = `✗ ${res.error}`;
    el.testResult.className = 'test-result err';
  }
}

async function doSaveConfig() {
  const isLocal = state.sourceType !== 'webdav';

  if (isLocal) {
    if (!el.inpLocalRoot.value) {
      toast('请先选择素材文件夹', 'err');
      return;
    }
    await api.setSourceType('local');
    await loadConfig();
    el.settingsMask.classList.remove('show');
    await loadItems();
    await doSync();
    return;
  }

  const payload = {
    baseUrl: el.inpBaseUrl.value.trim(),
    username: el.inpUsername.value.trim(),
    remoteRoot: el.inpRemoteRoot.value.trim(),
  };
  if (el.inpPassword.value) payload.password = el.inpPassword.value;

  await api.setSourceType('webdav');
  const res = await api.saveConfig(payload);
  if (!res.ok) {
    toast(`保存失败：${res.error}`, 'err');
    return;
  }

  await loadConfig();
  el.settingsMask.classList.remove('show');
  toast('配置已保存', 'ok');
  await doSync();
}

// ── 同步 ──────────────────────────────────────────────────────
async function doSync() {
  if (state.syncing) return;

  const isLocal = state.config.sourceType !== 'webdav';
  if (isLocal) {
    if (!state.config.localRoot) { openSettings(); return; }
  } else if (!state.config.baseUrl || !state.config.username || !state.config.hasPassword) {
    openSettings();
    return;
  }

  state.syncing = true;
  el.btnRefresh.disabled = true;
  el.btnRefresh.textContent = '…';
  setStatus(isLocal ? '正在扫描素材…' : '正在读取云端…');

  try {
    const res = await api.sync();
    if (!res.ok) {
      const offline = isNetworkError(res.error);
      if (offline) {
        const n = state.items.length;
        setStatus(n > 0 ? `无网络连接，显示本地缓存的 ${n} 个素材` : '无网络连接', 'warn');
        toast('无网络连接，显示本地缓存', 'err');
      } else {
        setStatus(`同步失败：${res.error}`, 'err');
        toast(`同步失败：${res.error}`, 'err');
      }
      return;
    }
    await loadItems();
    setStatus(`找到 ${res.files} 个素材`, 'ok');
  } catch (err) {
    const msg = (err && err.message) || String(err);
    if (isNetworkError(msg)) {
      const n = state.items.length;
      setStatus(n > 0 ? `无网络连接，显示本地缓存的 ${n} 个素材` : '无网络连接', 'warn');
      toast('无网络连接，显示本地缓存', 'err');
    } else {
      setStatus(`同步异常：${msg}`, 'err');
    }
  } finally {
    state.syncing = false;
    el.btnRefresh.disabled = false;
    el.btnRefresh.textContent = '刷新';
  }
}

/** 粗略判断是不是网络类错误 */
function isNetworkError(message) {
  const s = String(message || '').toLowerCase();
  return [
    'timeout', 'timed out', 'etimedout', '超时',
    'enotfound', 'econnrefused', 'econnreset', 'eai_again',
    'epipe', 'ehostunreach', 'enetunreach',
    'network', 'socket', 'getaddrinfo',
    '无法连接', '连接失败', '请求超时', '无网络',
  ].some((k) => s.includes(k));
}

// ── 状态筛选弹层 ──────────────────────────────────────────────
function closePopover() {
  el.statusPopover.classList.remove('show');
}

el.btnStatusFilter.addEventListener('click', (e) => {
  e.stopPropagation();
  el.statusPopover.classList.toggle('show');
});

el.statusPopover.addEventListener('click', (e) => {
  const btn = e.target.closest('.popover-item');
  if (!btn) return;
  state.status = btn.dataset.status;

  for (const b of el.statusPopover.querySelectorAll('.popover-item')) {
    b.classList.toggle('active', b === btn);
  }
  el.btnStatusFilter.textContent = btn.textContent;
  el.btnStatusFilter.classList.toggle('filtered', btn.dataset.status !== 'all');
  closePopover();
  render();
});

document.addEventListener('click', closePopover);

// ── 事件绑定 ──────────────────────────────────────────────────
el.btnSettings.addEventListener('click', openSettings);
el.btnSettingsClose.addEventListener('click', () => el.settingsMask.classList.remove('show'));
el.settingsMask.addEventListener('click', (e) => {
  if (e.target === el.settingsMask) el.settingsMask.classList.remove('show');
});

el.btnTest.addEventListener('click', doTest);
el.btnSaveConfig.addEventListener('click', doSaveConfig);
el.btnRefresh.addEventListener('click', doSync);

el.tabLocal.addEventListener('click', () => setSourceTab('local'));
el.tabWebdav.addEventListener('click', () => setSourceTab('webdav'));

// 标签弹窗
el.btnTagClose.addEventListener('click', () => {
  el.tagMask.classList.remove('show');
  state.editingItem = null;
});
el.tagMask.addEventListener('click', (e) => {
  if (e.target === el.tagMask) {
    el.tagMask.classList.remove('show');
    state.editingItem = null;
  }
});
el.btnTagSave.addEventListener('click', saveTagEditor);
el.btnTagClear.addEventListener('click', () => {
  state.editingTags = { mood: [], style: [] };
  renderTagPickers();
});

el.btnPickLocal.addEventListener('click', async () => {
  const res = await api.pickLocalRoot();
  if (res.ok) {
    el.inpLocalRoot.value = res.localRoot;
    await loadConfig();
    await loadItems();
    el.settingsMask.classList.remove('show');
    setStatus(`已选择：${res.localRoot}`, 'ok');
    await doSync();
  } else if (res.error) {
    toast(`选择失败：${res.error}`, 'err');
  }
});

el.btnPickRoot.addEventListener('click', async () => {
  const res = await api.pickLibraryRoot();
  if (res.ok) {
    el.inpLibraryRoot.value = res.libraryRoot;
    await loadConfig();
    await loadItems();
  }
});

// 类型标签切换（四选一，不接受空值）
el.typeTabs.addEventListener('click', (e) => {
  const btn = e.target.closest('.typetab');
  if (!btn) return;
  const t = btn.dataset.type;
  if (!t || t === state.type) return;
  state.type = t;
  // 标签只属于 BGM，切走时必须清空，否则会连带过滤音效/图片/视频
  state.activeTags.clear();
  stopPlayback();   // 切分类时停掉正在播的，避免列表换了声音还在响
  render();
});

// 窗口关闭 / 刷新前停掉播放，避免后台残留声音
window.addEventListener('beforeunload', () => {
  player.stopAll();
});

el.searchInput.addEventListener('input', () => {
  state.keyword = el.searchInput.value;
  render();
});

// 置顶：按钮高亮表示当前已置顶，文字始终是「置顶」
el.btnOnTop.addEventListener('click', async () => {
  const res = await api.toggleAlwaysOnTop();
  if (res.ok) {
    el.btnOnTop.classList.toggle('active', res.alwaysOnTop);
    if (!res.alwaysOnTop) toast('已取消置顶', 'ok');
  }
});

/** 启动时同步按钮与实际窗口状态，避免显示不符 */
async function syncOnTopButton() {
  try {
    const res = await api.getAlwaysOnTop();
    if (res.ok) {
      el.btnOnTop.classList.toggle('active', res.alwaysOnTop);
    }
  } catch {
    // 忽略
  }
}

// 诊断
el.btnDiagnose.addEventListener('click', async () => {
  el.diagOutput.style.display = 'block';
  el.diagOutput.textContent = '诊断中…';

  try {
    const d = await api.diagnose();
    const lines = [];
    lines.push('地址      : ' + d.baseUrl);
    lines.push('根路径    : ' + (d.basePathUsed || '(空)'));
    lines.push('账号      : ' + d.username);
    lines.push('素材库路径: ' + d.remoteRoot);
    lines.push('密码已加载: ' + (d.hasPassword ? '是' : '否'));
    lines.push('');
    for (const s of d.steps || []) {
      lines.push((s.ok ? '[OK] ' : '[X]  ') + s.name + ' — ' + s.detail);
    }
    if (d.libParsed) {
      lines.push('');
      lines.push('=== 素材库解析结果 (' + d.libParsed.length + ' 项) ===');
      for (const i of d.libParsed) {
        lines.push((i.isDir ? '[D] ' : '[F] ') + i.path);
      }
    }
    if (d.libRawHead) {
      lines.push('');
      lines.push('=== 原始响应 ===');
      lines.push(d.libRawHead);
    }
    el.diagOutput.textContent = lines.join('\n');
  } catch (err) {
    el.diagOutput.textContent = '诊断失败：' + ((err && err.message) || err);
  }
});

// 同步 & 下载进度
api.onSyncProgress((p) => {
  if (!p) return;
  if (p.phase === 'progress') setStatus(`扫描中… ${p.files} 个`);
});

api.onDownloadProgress((p) => {
  if (!p) return;
  state.downloading.set(p.path, p.ratio || 0);
  setStatus(`下载中 ${Math.round((p.ratio || 0) * 100)}%`);
});

// ── 自动更新 ──────────────────────────────────────────────────
let updateInfo = null;
let updateChecked = false;

/** 隐藏更新徽章 */
function hideUpdateBadge() {
  if (el.btnUpdate) el.btnUpdate.style.display = 'none';
}

/** 显示更新徽章 */
function showUpdateBadge(version) {
  if (!el.btnUpdate) return;
  el.btnUpdate.style.display = 'inline-flex';
  el.btnUpdate.textContent = `新版本 v${version}`;
}

async function checkForUpdate(silent = true) {
  try {
    const res = await api.checkUpdate();
    updateChecked = true;

    if (!res.ok) {
      if (!silent) toast(`检查更新失败：${res.error}`, 'err');
      updateInfo = null;
      return res;
    }

    // 已装新版本、只差重启 → 不报「有新版本」，改成提示重启
    if (res.pendingRestart) {
      updateInfo = null;
      hideUpdateBadge();
      if (!silent) {
        toast(`已安装 v${res.diskVersion}，请重启达芬奇生效`, 'warn');
      }
      return res;
    }

    if (!res.hasUpdate) {
      updateInfo = null;
      hideUpdateBadge();
      if (!silent) toast(`已是最新版本 v${res.current}`, 'ok');
      return res;
    }

    updateInfo = res;
    showUpdateBadge(res.remote.version);
    if (silent) showUpdateDialog(res);
    return res;
  } catch (err) {
    updateChecked = true;
    updateInfo = null;
    if (!silent) toast(`检查更新失败：${(err && err.message) || err}`, 'err');
    return { ok: false, error: (err && err.message) || '检查失败' };
  }
}

function showUpdateDialog(res) {
  if (!res || !res.remote) return;

  el.updateCurrent.textContent = `v${res.current}`;
  el.updateNew.textContent = `v${res.remote.version}`;

  const notes = res.remote.notes || '';
  el.updateNotes.textContent = notes;
  el.updateNotes.style.display = notes ? 'block' : 'none';

  el.updateMask.classList.add('show');
}

// 点徽章：有缓存就弹窗，没有就当场查一次
el.btnUpdate.addEventListener('click', async () => {
  if (updateInfo) {
    showUpdateDialog(updateInfo);
    return;
  }

  // 没有缓存了（版本已是新版）→ 通知用户，并再查一次
  toast('正在重新检查更新…');
  await checkForUpdate(false);

  if (updateInfo) showUpdateDialog(updateInfo);
});

el.btnUpdateClose.addEventListener('click', () => el.updateMask.classList.remove('show'));
el.updateMask.addEventListener('click', (e) => {
  if (e.target === el.updateMask) el.updateMask.classList.remove('show');
});

/**
 * 自动挑选可用的下载地址。
 * GitHub 优先，不通时回退 Gitee —— 用户不需要自己选。
 */
async function pickDownloadUrl(remote) {
  try {
    const picked = await api.pickDownload();
    if (picked && picked.ok && picked.url) return picked.url;
  } catch {
    // 探测失败时用清单里的地址
  }
  return remote.downloadUrl || '';
}

// 立即更新：自动下载 + 安装
el.btnUpdateNow.addEventListener('click', async () => {
  if (!updateInfo || !updateInfo.remote) return;

  const version = updateInfo.remote.version;

  el.btnUpdateNow.disabled = true;
  el.btnUpdateNow.textContent = '更新中…';
  el.btnUpdateGo.style.display = 'none';
  el.updateProgress.style.display = 'block';
  el.updateTip.style.display = 'none';
  el.updateBar.style.width = '0%';
  el.updateBar.className = 'progress-fill';
  el.updateProgressText.textContent = '准备下载…';

  try {
    const res = await api.applyUpdate(version);

    if (!res.ok) {
      el.updateBar.classList.add('error');
      el.updateProgressText.textContent = `更新失败：${res.error}`;
      el.btnUpdateNow.disabled = false;
      el.btnUpdateNow.textContent = '重试';
      el.btnUpdateGo.style.display = '';
      toast(`更新失败：${res.error}`, 'err');
      return;
    }

    // 成功
    el.updateBar.style.width = '100%';
    el.updateBar.classList.add('done');
    el.updateProgressText.textContent =
      `已更新到 v${res.version}（${res.copied} 个文件）` +
      (res.skipped && res.skipped.length ? `，跳过 ${res.skipped.length} 个占用中的文件` : '');

    el.btnUpdateNow.style.display = 'none';
    el.updateTip.style.display = 'block';
    el.updateTip.innerHTML =
      '<b style="color:#e5bb5a">更新已下载安装完成，但需要重启达芬奇才会生效。</b>' +
      '<br><br>请关闭 DaVinci Resolve 后重新打开，再进入素材库面板。' +
      '<br>（重启插件窗口不够，必须重启整个达芬奇）';

    // 更新装完了，把徽章隐藏掉，避免下次打开还残留
    if (el.btnUpdate) {
      el.btnUpdate.textContent = '更新完成，需重启达芬奇';
      // 短暂显示 3 秒告知用户，然后自动隐藏
      setTimeout(() => {
        hideUpdateBadge();
      }, 3000);
    }

    toast('更新已安装，请重启达芬奇', 'ok');
  } catch (err) {
    el.updateBar.classList.add('error');
    el.updateProgressText.textContent = `更新异常：${(err && err.message) || err}`;
    el.btnUpdateNow.disabled = false;
    el.btnUpdateNow.textContent = '重试';
  }
});

// 手动下载（备选）
el.btnUpdateGo.addEventListener('click', async () => {
  const remote = updateInfo && updateInfo.remote ? updateInfo.remote : null;

  // 自动挑选可用的下载地址：GitHub 优先，不通时回退 Gitee
  const url = remote ? await pickDownloadUrl(remote) : '';

  const r = await api.openDownload(url);
  if (r.ok) {
    toast('已在浏览器中打开下载页', 'ok');
  } else {
    toast(`无法打开浏览器：${r.error}`, 'err');
  }
});

// 更新进度事件
api.onUpdateProgress(async (p) => {
  if (!p) return;

  if (p.phase === 'download') {
    if (p.status === 'trying') {
      el.updateProgressText.textContent = `正在从 ${p.host} 下载…`;
    } else if (p.status === 'progress') {
      const pct = Math.round((p.ratio || 0) * 100);
      el.updateBar.style.width = `${pct}%`;
      el.updateProgressText.textContent = `下载中 ${pct}%（${Math.round((p.received || 0) / 1024)} KB）· ${p.host}`;
    } else if (p.status === 'failed') {
      el.updateProgressText.textContent = `${p.host} 失败，尝试下一个源…`;
    }
    return;
  }

  if (p.phase === 'extract') {
    el.updateBar.style.width = '60%';
    el.updateProgressText.textContent = '正在解压…';
    return;
  }

  if (p.phase === 'backup') {
    el.updateBar.style.width = '75%';
    el.updateProgressText.textContent = '正在备份旧版本…';
    return;
  }

  if (p.phase === 'install') {
    el.updateBar.style.width = '90%';
    el.updateProgressText.textContent = '正在安装…';
    return;
  }

  if (p.phase === 'error') {
    el.updateBar.classList.add('error');
    el.updateProgressText.textContent = `失败：${p.error}`;
  }
});

// 设置里手动检查更新
el.btnCheckUpdate.addEventListener('click', async () => {
  el.updateStatus.textContent = '检查中…';
  el.updateStatus.className = 'update-status';

  const res = await api.checkUpdate();

  if (!res.ok) {
    el.updateStatus.textContent = `✗ 检查失败：${res.error}`;
    el.updateStatus.className = 'update-status err';
    return;
  }

  // 已装新版本、只差重启
  if (res.pendingRestart) {
    el.updateStatus.textContent = `已安装 v${res.diskVersion}，请重启达芬奇生效`;
    el.updateStatus.className = 'update-status warn';
    updateInfo = null;
    hideUpdateBadge();
    return;
  }

  if (!res.hasUpdate) {
    el.updateStatus.textContent = `✓ 已是最新版本 v${res.current}`;
    el.updateStatus.className = 'update-status ok';
    updateInfo = null;
    hideUpdateBadge();
    return;
  }

  el.updateStatus.textContent = `发现新版本 v${res.remote.version}`;
  el.updateStatus.className = 'update-status warn';
  updateInfo = res;
  showUpdateBadge(res.remote.version);
  showUpdateDialog(res);
});

// ── 启动 ──────────────────────────────────────────────────────
(async function init() {
  // 启动时先确保徽章是隐藏的，避免任何残留显示
  hideUpdateBadge();
  el.updateMask.classList.remove('show');

  await loadConfig();
  await syncOnTopButton();   // 让按钮显示与窗口实际置顶状态一致
  await loadTagSchema();

  // 先展示本地缓存的列表（WebDAV 模式读 index.json，没网也有内容）
  await loadItems();

  const info = await api.appInfo();
  el.versionText.textContent = info.resolveConnected
    ? `v${info.pluginVersion || '?'} · 达芬奇 ${info.resolveVersion}`
    : `v${info.pluginVersion || '?'}`;

  const isLocal = state.config.sourceType !== 'webdav';
  const ready = isLocal
    ? Boolean(state.config.localRoot)
    : Boolean(state.config.baseUrl && state.config.hasPassword);

  if (ready) {
    // 每次打开都自动同步一次
    await autoSyncOnStart();
  } else {
    openSettings();
  }

  // 启动 2 秒后静默检查更新，不阻塞界面
  setTimeout(() => { checkForUpdate(true); }, 2000);
})();

/**
 * 启动时的自动同步
 *
 * 行为：
 *  - 成功 → 静默更新列表
 *  - 失败（多半是没网）→ 只提示这一次，列表保持本地缓存的内容
 */
async function autoSyncOnStart() {
  const isLocal = state.config.sourceType !== 'webdav';

  setStatus(isLocal ? '正在扫描素材…' : '正在同步云端…');

  try {
    const res = await api.sync();

    if (!res.ok) {
      // 同步失败：提示一次，不清空已有列表
      const offline = isNetworkError(res.error);
      const count = state.items.length;

      if (offline) {
        setStatus(
          count > 0 ? `无网络连接，显示本地缓存的 ${count} 个素材` : '无网络连接，暂时读不到素材',
          'warn'
        );
        toast('无网络连接，显示本地缓存', 'err');
      } else {
        setStatus(
          count > 0 ? `同步失败，显示本地缓存的 ${count} 个素材` : `同步失败：${res.error}`,
          'warn'
        );
        toast(`同步失败：${res.error}`, 'err');
      }
      return;
    }

    await loadItems();
    setStatus(`已同步 ${res.files} 个素材`, 'ok');
  } catch (err) {
    const msg = (err && err.message) || String(err);
    const count = state.items.length;

    if (isNetworkError(msg)) {
      setStatus(
        count > 0 ? `无网络连接，显示本地缓存的 ${count} 个素材` : '无网络连接，暂时读不到素材',
        'warn'
      );
      toast('无网络连接，显示本地缓存', 'err');
    } else {
      setStatus(`同步失败：${msg}`, 'warn');
    }
  }
}
