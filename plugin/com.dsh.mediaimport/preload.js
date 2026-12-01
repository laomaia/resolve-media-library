'use strict';

/**
 * preload：把主进程能力以白名单方式暴露给渲染进程
 * 渲染进程无 Node 权限，只能调用这里列出的方法。
 */

const { contextBridge, ipcRenderer } = require('electron');

function on(channel, cb) {
  const handler = (_event, data) => cb(data);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld('mediaLibrary', {
  // 配置
  getConfig: () => ipcRenderer.invoke('cfg:state'),
  saveConfig: (payload) => ipcRenderer.invoke('cfg:save', payload),
  testConnection: (payload) => ipcRenderer.invoke('cfg:test', payload),
  pickLibraryRoot: () => ipcRenderer.invoke('cfg:pickLibraryRoot'),
  setSourceType: (type) => ipcRenderer.invoke('cfg:setSourceType', type),
  pickLocalRoot: () => ipcRenderer.invoke('cfg:pickLocalRoot'),

  // 素材库
  sync: () => ipcRenderer.invoke('lib:sync'),
  list: () => ipcRenderer.invoke('lib:list'),
  diagnose: () => ipcRenderer.invoke('lib:diagnose'),
  clearCache: (paths) => ipcRenderer.invoke('lib:clearCache', paths),
  openFolder: () => ipcRenderer.invoke('lib:openFolder'),
  reveal: (path) => ipcRenderer.invoke('lib:reveal', path),
  setTags: (payload) => ipcRenderer.invoke('lib:setTags', payload),
  tagSchema: () => ipcRenderer.invoke('lib:tagSchema'),

  // 下载
  download: (path) => ipcRenderer.invoke('dl:one', path),
  downloadMany: (paths) => ipcRenderer.invoke('dl:many', paths),
  cancelDownload: (path) => ipcRenderer.invoke('dl:cancel', path),

  // 拖拽：用 send 同步触发，invoke 的异步往返会让拖拽手势失效
  startDrag: (path) => ipcRenderer.send('drag:start', path),
  onDragError: (cb) => on('drag:error', cb),
  importToPool: (paths) => ipcRenderer.invoke('pool:import', paths),

  // 事件
  onSyncProgress: (cb) => on('library:syncProgress', cb),
  onDownloadProgress: (cb) => on('library:downloadProgress', cb),

  // 杂项
  appInfo: () => ipcRenderer.invoke('app:info'),
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  openDownload: (url) => ipcRenderer.invoke('app:openDownload', url),
  pickDownload: () => ipcRenderer.invoke('app:pickDownload'),
  applyUpdate: (version) => ipcRenderer.invoke('app:applyUpdate', version),
  diskVersion: () => ipcRenderer.invoke('app:diskVersion'),
  onUpdateProgress: (cb) => on('update:progress', cb),
  toggleAlwaysOnTop: (value) => ipcRenderer.invoke('win:toggleOnTop', value),
  getAlwaysOnTop: () => ipcRenderer.invoke('win:getOnTop'),
  dockRight: () => ipcRenderer.invoke('win:dockRight'),
});
