const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Items
  list: (status) => ipcRenderer.invoke('items:list', status),
  create: (data) => ipcRenderer.invoke('items:create', data),
  update: (id, fields) => ipcRenderer.invoke('items:update', { id, fields }),
  complete: (id) => ipcRenderer.invoke('items:complete', id),
  remove: (id) => ipcRenderer.invoke('items:delete', id),
  counts: () => ipcRenderer.invoke('items:counts'),
  search: (q) => ipcRenderer.invoke('items:search', q),

  // Events
  eventsList: (range) => ipcRenderer.invoke('events:list', range || {}),
  eventCreate: (data) => ipcRenderer.invoke('events:create', data),
  eventUpdate: (id, fields) => ipcRenderer.invoke('events:update', { id, fields }),
  eventDelete: (id) => ipcRenderer.invoke('events:delete', id),

  // IA
  aiClassify: (text) => ipcRenderer.invoke('ai:classify', text),
  aiSummary: () => ipcRenderer.invoke('ai:summary'),
  aiPrioritize: () => ipcRenderer.invoke('ai:prioritize'),
  aiChat: (msg) => ipcRenderer.invoke('ai:chat', msg),
  aiHistory: () => ipcRenderer.invoke('ai:history'),
  aiClearHistory: () => ipcRenderer.invoke('ai:clearHistory'),

  // Config
  configGet: () => ipcRenderer.invoke('config:get'),
  configSet: (updates) => ipcRenderer.invoke('config:set', updates),

  // Quick
  quickClose: () => ipcRenderer.send('quick:close'),
  quickSaved: (info) => ipcRenderer.send('quick:saved', info),

  onRefresh: (cb) => ipcRenderer.on('refresh', cb)
});
