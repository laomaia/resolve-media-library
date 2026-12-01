'use strict';

/**
 * 仅用于浏览器预览：模拟 preload 暴露的 window.mediaLibrary
 */

const now = Date.now();

function mk(name, relDir, size, status, type, tags) {
  const pathStr = relDir ? `${relDir}/${name}` : name;
  return {
    path: pathStr,
    name,
    size,
    mtime: '',
    contentType: '',
    localPath: status === 'local' ? `C:\\...\\media\\${pathStr}` : '',
    status,
    localSize: status === 'local' ? size : 0,
    category: relDir.split('/').filter(Boolean),
    tags: tags || [],
    tagSource: (tags && tags.length) ? 'auto' : 'none',
    duration: 0,
    type,
    kind: type,
    typeLabel: { audio: '音效', bgm: 'BGM', image: '图片', video: '视频' }[type],
  };
}

const ITEMS = [
  // 音频（音效）
  mk('whoosh_fast_01.wav', '音效/转场', 48000, 'local', 'audio'),
  mk('riser_tension_01.wav', '音效/转场', 128000, 'local', 'audio'),
  mk('impact_deep_01.wav', '音效/转场', 96000, 'local', 'audio'),
  mk('rain_city_loop.wav', '音效/环境', 2350000, 'local', 'audio'),
  mk('door_close_01.wav', '音效/拟音', 34000, 'local', 'audio'),
  mk('footsteps_wood.wav', '音效/拟音', 880000, 'local', 'audio'),

  // BGM
  mk('bgm_happy_days.mp3', '音乐/轻快', 5242880, 'local', 'bgm', ['欢快', '轻快']),
  mk('bgm_sunrise.mp3', '音乐/轻快', 4718592, 'local', 'bgm', ['温暖', '钢琴']),
  mk('背景音乐_温情.mp3', '音乐/温情', 3984588, 'local', 'bgm', ['温暖', '弦乐']),
  mk('soundtrack_main_theme.mp3', '音乐', 6291456, 'local', 'bgm', ['恢弘', '电影感', '弦乐']),
  mk('funny_comedy_bounce.mp3', '音乐/搞笑', 3145728, 'local', 'bgm', ['欢快', '搞笑']),
  mk('tension_suspense_dark.mp3', '音乐/紧张', 4194304, 'local', 'bgm', ['紧张', '悬疑', '电影感']),
  mk('sad_emotional_piano.mp3', '音乐/忧伤', 3670016, 'local', 'bgm', ['忧伤', '钢琴']),
  mk('epic_trailer_hit.mp3', '音乐/预告', 5242880, 'local', 'bgm', ['热血', '恢弘', '预告片']),

  // 图片
  mk('logo_white.png', '图片', 45000, 'local', 'image'),
  mk('lower_third_bg.png', '图片', 128000, 'local', 'image'),
  mk('调色参考_01.dpx', '图片/参考', 24000000, 'local', 'image'),
  mk('texture_grain.jpg', '图片', 890000, 'local', 'image'),
  mk('loading_anim.gif', '图片/GIF', 2200000, 'local', 'image'),
  mk('glitch_effect.webp', '图片', 340000, 'local', 'image'),
  mk('matte_icon.svg', '图片/图标', 15000, 'local', 'image'),

  // 视频
  mk('explosion_green.mp4', '绿幕', 18874368, 'local', 'video'),
  mk('smoke_green.mp4', '绿幕', 12058624, 'local', 'video'),
  mk('转场_擦除_01.mov', '转场视频', 8800000, 'local', 'video'),
  mk('光效_闪白.mp4', '转场视频', 5240000, 'local', 'video'),
];

const cfg = {
  sourceType: 'local',
  localRoot: 'D:\\素材库',
  baseUrl: 'https://dav.jianguoyun.com/dav/',
  username: '',
  remoteRoot: '',
  hasPassword: false,
  libraryRoot: '',
  lastSyncAt: now,
  encryptionAvailable: true,
};

let syncCb = null;

window.mediaLibrary = {
  getConfig: async () => cfg,
  saveConfig: async () => ({ ok: true, state: cfg }),
  testConnection: async () => ({ ok: true, entries: 18, message: '连接成功' }),
  pickLibraryRoot: async () => ({ ok: false }),
  setSourceType: async () => ({ ok: true, sourceType: 'local', state: cfg }),
  pickLocalRoot: async () => ({ ok: false }),

  sync: async () => {
    if (syncCb) syncCb({ phase: 'progress', requests: 1, files: 18, current: '素材库' });
    await new Promise((r) => setTimeout(r, 300));
    return { ok: true, files: 18, requests: 1, truncated: false, mode: 'local' };
  },

  list: async () => ({
    items: ITEMS,
    stats: {
      total: ITEMS.length,
      localCount: ITEMS.length,
      remoteCount: 0,
      localBytes: ITEMS.reduce((s, i) => s + i.size, 0),
      remoteBytes: ITEMS.reduce((s, i) => s + i.size, 0),
    },
    indexUpdatedAt: now,
    remoteRoot: 'D:\\素材库',
    truncated: false,
    libraryRoot: 'D:\\素材库',
    mode: 'local',
  }),

  diagnose: async () => ({ steps: [], baseUrl: cfg.baseUrl }),
  clearCache: async () => ({ ok: true, removed: 0 }),
  openFolder: async () => ({ ok: true }),
  reveal: async () => ({ ok: true }),
  setTags: async (payload) => ({ ok: true, tags: payload.tags || [] }),
  tagSchema: async () => ({
    dimensions: [
      { key: 'mood', label: '情绪', tags: ['热血','温暖','紧张','忧伤','欢快','悬疑','恢弘','轻松','浪漫','励志'] },
      { key: 'style', label: '风格', tags: ['电影感','搞笑','电子','钢琴','弦乐','民谣','预告片','日常vlog','爵士','中国风'] },
    ],
  }),

  download: async () => ({ ok: true, localPath: 'C:\\x.wav', size: 100 }),
  downloadMany: async () => ({ results: [] }),
  cancelDownload: async () => ({ ok: true }),

  startDrag: () => {},
  onDragError: () => () => {},
  onUpdateProgress: () => () => {},
  applyUpdate: async () => ({ ok: true, version: '3.9', copied: 17, skipped: [], backup: '' }),
  importToPool: async () => ({ ok: true, imported: 1, failed: [] }),

  onSyncProgress: (cb) => {
    syncCb = cb;
    return () => {};
  },
  onDownloadProgress: () => () => {},

  checkUpdate: async () => ({
    ok: true,
    hasUpdate: false,
    current: '2.5',
    remote: { version: '2.5', notes: '', downloadUrl: '', publishedAt: '' },
  }),
  openDownload: async () => ({ ok: true }),

  appInfo: async () => ({
    resolveConnected: true,
    resolveVersion: '21.0.2.0004',
    pluginId: 'com.dsh.mediaimport',
    pluginVersion: '2.5',
    libraryRoot: 'D:\\素材库',
  }),

  toggleAlwaysOnTop: async () => ({ ok: true, alwaysOnTop: true }),
  getAlwaysOnTop: async () => ({ ok: true, alwaysOnTop: false }),
  dockRight: async () => ({ ok: true }),
};
