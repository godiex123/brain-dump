const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // Items
  list: (s) => ipcRenderer.invoke('items:list', s),
  create: (d) => ipcRenderer.invoke('items:create', d),
  update: (id, fields) => ipcRenderer.invoke('items:update', { id, fields }),
  complete: (id) => ipcRenderer.invoke('items:complete', id),
  remove: (id) => ipcRenderer.invoke('items:delete', id),
  counts: () => ipcRenderer.invoke('items:counts'),
  search: (q) => ipcRenderer.invoke('items:search', q),

  // Events
  eventsList: (r) => ipcRenderer.invoke('events:list', r || {}),
  eventCreate: (d) => ipcRenderer.invoke('events:create', d),
  eventUpdate: (id, fields) => ipcRenderer.invoke('events:update', { id, fields }),
  eventDelete: (id) => ipcRenderer.invoke('events:delete', id),

  // IA
  aiClassify: (t) => ipcRenderer.invoke('ai:classify', t),
  aiSummary: () => ipcRenderer.invoke('ai:summary'),
  aiPrioritize: () => ipcRenderer.invoke('ai:prioritize'),
  aiMorning: () => ipcRenderer.invoke('ai:morning'),
  aiEvening: () => ipcRenderer.invoke('ai:evening'),
  aiChat: (m) => ipcRenderer.invoke('ai:chat', m),
  aiExecute: (props) => ipcRenderer.invoke('ai:execute', props),
  aiHistory: () => ipcRenderer.invoke('ai:history'),
  aiClearHistory: () => ipcRenderer.invoke('ai:clearHistory'),

  // Journal
  journalAdd: (d) => ipcRenderer.invoke('journal:add', d),
  journalToday: () => ipcRenderer.invoke('journal:today'),

  // Dashboard
  dashboard: () => ipcRenderer.invoke('dashboard:data'),

  // Config
  configGet: () => ipcRenderer.invoke('config:get'),
  configSet: (u) => ipcRenderer.invoke('config:set', u),

  // Quick
  quickClose: () => ipcRenderer.send('quick:close'),
  quickSaved: (info) => ipcRenderer.send('quick:saved', info),

  // Proyectos
  projectsList: () => ipcRenderer.invoke('projects:list'),
  projectsGet: (id) => ipcRenderer.invoke('projects:get', id),
  projectsCreate: (d) => ipcRenderer.invoke('projects:create', d),
  projectsUpdate: (id, fields) => ipcRenderer.invoke('projects:update', { id, fields }),
  projectsDelete: (id) => ipcRenderer.invoke('projects:delete', id),
  projectsSetActive: (id) => ipcRenderer.invoke('projects:setActive', id),
  projectsGetActive: () => ipcRenderer.invoke('projects:getActive'),
  projectsSummary: (id) => ipcRenderer.invoke('projects:summary', id),

  // Google Calendar
  gcalConnect: (p) => ipcRenderer.invoke('gcal:connect', p),
  gcalSync: () => ipcRenderer.invoke('gcal:sync'),
  gcalStatus: () => ipcRenderer.invoke('gcal:status'),
  gcalDisconnect: () => ipcRenderer.invoke('gcal:disconnect'),
  gcalPickCredentials: () => ipcRenderer.invoke('gcal:pickCredentials'),
  onGcalStatus: (cb) => ipcRenderer.on('gcal:status', (e, s) => cb(s)),
  onGcalSyncComplete: (cb) => ipcRenderer.on('gcal:syncComplete', (e, r) => cb(r)),

  // Eventos del main process
  onRefresh: (cb) => ipcRenderer.on('refresh', cb),
  onRoutineStart: (cb) => ipcRenderer.on('routine:start', (e, kind) => cb(kind))
});
