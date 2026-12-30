const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('musehub', {
  getState: () => ipcRenderer.invoke('state:get'),
  addAccount: (payload) => ipcRenderer.invoke('account:add', payload),
  batchAddAccounts: (items) => ipcRenderer.invoke('account:batch-add', items),
  updateAccount: (id, patch) => ipcRenderer.invoke('account:update', { id, patch }),
  deleteAccount: (id) => ipcRenderer.invoke('account:delete', id),
  clearAccountData: (id) => ipcRenderer.invoke('account:clear-data', id),
  regenerateFingerprint: (id, overrides = {}) => ipcRenderer.invoke('account:regenerate-fp', { id, overrides }),
  launchIsolatedContainer: (id) => ipcRenderer.invoke('account:launch-container', id),
  addCustomPlatform: (payload) => ipcRenderer.invoke('platform:add-custom', payload),
  deleteCustomPlatform: (id) => ipcRenderer.invoke('platform:delete-custom', id),
  listProxyPools: () => ipcRenderer.invoke('proxypool:list'),
  saveProxyPool: (pool) => ipcRenderer.invoke('proxypool:save', pool),
  deleteProxyPool: (id) => ipcRenderer.invoke('proxypool:delete', id),
  fetchProxySub: (url) => ipcRenderer.invoke('proxypool:fetch-sub', url),
  parseManualProxies: (rawText) => ipcRenderer.invoke('proxypool:parse-manual', rawText),
  syncClashProxyPool: () => ipcRenderer.invoke('proxypool:sync-clash'),
  testProxyNodes: (payload) => ipcRenderer.invoke('proxypool:test-nodes', payload),
  onProxyTestProgress: (cb) => {
    const fn = (_ev, data) => cb && cb(data);
    ipcRenderer.on('proxypool:test-progress', fn);
    return () => ipcRenderer.removeListener('proxypool:test-progress', fn);
  },
  probeProxyPoolExitIps: (poolId) => ipcRenderer.invoke('proxypool:probe-exit-ips', { poolId }),
  assignProxyPoolAccounts: (payload) => ipcRenderer.invoke('proxypool:assign-accounts', payload),
  minimizeCurrentWindow: () => ipcRenderer.invoke('window:minimize-self'),
  closeCurrentWindow: () => ipcRenderer.invoke('window:close-self'),
  listLocalSkills: () => ipcRenderer.invoke('skills:list-local'),
  readLocalSkills: (skillFiles) => ipcRenderer.invoke('skills:read-local', skillFiles),
  openLocalSkillsDir: () => ipcRenderer.invoke('skills:open-dir'),
  importCookies: (id, rawCookies) => ipcRenderer.invoke('account:import-cookies', { id, rawCookies }),
  exportCookies: (id) => ipcRenderer.invoke('account:export-cookies', id),
  listTemplates: () => ipcRenderer.invoke('templates:list'),
  saveTemplate: (payload) => ipcRenderer.invoke('templates:save', payload),
  deleteTemplate: (id) => ipcRenderer.invoke('templates:delete', id),
  probeAccountIp: (id) => ipcRenderer.invoke('account:probe-ip', id),
  probeAllIps: (platform = '') => ipcRenderer.invoke('account:probe-all-ips', platform),
  syncLocaleFromIp: (id) => ipcRenderer.invoke('account:sync-locale-from-ip', id),
  exportBackup: (payload) => ipcRenderer.invoke('backup:export', payload),
  importBackup: (payload) => ipcRenderer.invoke('backup:import', payload),
  notifyDesktop: (payload) => ipcRenderer.invoke('notify:desktop', payload),
  checkUpdates: () => ipcRenderer.invoke('app:check-updates'),
  dbStats: () => ipcRenderer.invoke('db:stats'),
  dbBackup: (payload = {}) => ipcRenderer.invoke('db:backup', payload),
  dbRestore: (payload = {}) => ipcRenderer.invoke('db:restore', payload),
  dbSaveBlob: (payload) => ipcRenderer.invoke('db:save-blob', payload),
  dbLoadBlob: (payload) => ipcRenderer.invoke('db:load-blob', payload),
  aiChat: (payload) => ipcRenderer.invoke('ai:chat', payload),
  aiPanelGetConfig: () => ipcRenderer.invoke('ai:panel-get-config'),
  aiPanelSaveConfig: (patch) => ipcRenderer.invoke('ai:panel-save-config', patch),
  aiPanelChat: (payload) => ipcRenderer.invoke('ai:panel-chat', payload),
  translateText: (payload) => ipcRenderer.invoke('translate:text', payload),
  fetchMuseQuotaDirect: (id) => ipcRenderer.invoke('muse:fetch-quota-direct', id),
  saveMuseMedia: (payload) => ipcRenderer.invoke('muse:save-media', payload),
  museNoiseHistory: (payload) => ipcRenderer.invoke('muse:noise-history', payload),
  museNoiseSend: (payload) => ipcRenderer.invoke('muse:noise-send', payload),
  agyAgentChat: (payload) => ipcRenderer.invoke('agy:agent-chat', payload),
  onMuseNoiseEvent: (cb) => {
    const handler = (_ev, data) => cb(data);
    ipcRenderer.on('muse:noise-event', handler);
    return () => ipcRenderer.removeListener('muse:noise-event', handler);
  },
  popoutModule: (payload) => ipcRenderer.invoke('window:popout-module', payload),
  popoutAccount: (payload) => ipcRenderer.invoke('window:popout-account', payload),
  toggleAlwaysOnTop: () => ipcRenderer.invoke('window:toggle-always-on-top'),

  listTasks: (filter = {}) => ipcRenderer.invoke('tasks:list', filter),
  checkDuplicateTask: (topic, excludeId = '') => ipcRenderer.invoke('tasks:check-dup', { topic, excludeId }),
  addTask: (payload) => ipcRenderer.invoke('tasks:add', payload),
  updateTask: (id, patch) => ipcRenderer.invoke('tasks:update', { id, patch }),
  deleteTask: (id) => ipcRenderer.invoke('tasks:delete', id),

  listDesktopWindows: () => ipcRenderer.invoke('desktop:list-windows'),
  desktopHandoff: (keyword, text, exePath = '') => ipcRenderer.invoke('desktop:handoff', { keyword, exePath, text }),
  addDesktopTarget: (payload) => ipcRenderer.invoke('desktop:add-target', payload),
  deleteDesktopTarget: (id) => ipcRenderer.invoke('desktop:delete-target', id),
  pickExeFile: () => ipcRenderer.invoke('desktop:pick-exe'),
  dockWindowSlot: (payload) => ipcRenderer.invoke('slot:dock-window', payload),
  undockWindowSlot: (key) => ipcRenderer.invoke('slot:undock-window', { key }),
  hideAllWindowSlots: () => ipcRenderer.invoke('slot:undock-all'),
  onSlotHostBoundsChanged: (cb) => {
    const fn = (_ev, data) => cb(data);
    ipcRenderer.on('slot:host-bounds-changed', fn);
    return () => ipcRenderer.removeListener('slot:host-bounds-changed', fn);
  },

  updateSecurity: (patch) => ipcRenderer.invoke('security:update', patch),
  rotateMcpToken: () => ipcRenderer.invoke('mcp:rotate-token'),
  copyText: (text) => ipcRenderer.invoke('clipboard:write', text),
  openDataDir: () => ipcRenderer.invoke('shell:open-data-dir'),
  changeDataDir: () => ipcRenderer.invoke('shell:change-data-dir'),
  resetDataDir: () => ipcRenderer.invoke('shell:reset-data-dir'),

  onMcpSwitchAccount: (cb) => {
    ipcRenderer.on('mcp:switch-account', (_ev, data) => cb(data));
  },
  onMcpSendPrompt: (cb) => {
    ipcRenderer.on('mcp:send-prompt', (_ev, data) => cb(data));
  },
  onMcpGetAllStatus: (cb) => {
    ipcRenderer.on('mcp:get-all-status', (_ev, data) => cb(data));
  },
  onMcpReadLatestReply: (cb) => {
    ipcRenderer.on('mcp:read-latest-reply', (_ev, data) => cb(data));
  },
  onMcpSyncAwareness: (cb) => {
    ipcRenderer.on('mcp:sync-awareness', (_ev, data) => cb(data));
  },
  onMcpGetVideoPatrol: (cb) => {
    ipcRenderer.on('mcp:get-video-patrol', (_ev, data) => cb(data));
  },
  onWebviewOpenSubpage: (cb) => {
    ipcRenderer.on('webview:open-subpage', (_ev, data) => cb(data));
  },
  replyToMain: (reqId, result) => {
    ipcRenderer.send(`renderer:reply:${reqId}`, result);
  },
});
