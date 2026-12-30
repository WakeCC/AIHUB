let state = null;
let selectedPlatform = 'muse';
let activeAccountId = null;

// Sidebar Batch Select, Status Filter & Group Manager State
let sideBatchMode = false;
const sideSelectedIds = new Set();
let sideStatusFilter = 'all';

function formatCooldownShort(ms) {
  const totalMin = Math.max(1, Math.ceil(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m`;
}

function matchesAccountStatus(acct, filter) {
  if (!filter || filter === 'all') return true;
  if (filter.startsWith('group:')) {
    return String(acct.group || '').trim() === filter.slice(6);
  }
  const snap = liveStatusMap.get(acct.id);
  if (filter === 'expired') {
    return snap?.state === 'login' || /失效|重登|未登录/.test(String(snap?.label || '')) || acct.quotaStatus === '需重登';
  }
  if (filter === 'online') {
    return snap?.state === 'ready' || snap?.state === 'busy' || webviews.has(acct.id);
  }
  if (filter === 'limited') {
    return acct.quotaStatus === '额度满' || /0%/.test(String(acct.quotaPct || ''));
  }
  if (filter === 'proxy_err') {
    return (typeof acct.lastLatencyMs === 'number' && acct.lastLatencyMs <= 0) || (acct.proxy && !acct.lastIp && autoProbedIds.has(acct.id));
  }
  if (filter === 'ungrouped') {
    return !String(acct.group || '').trim();
  }
  return true;
}

function getAllAccountGroups() {
  const map = new Map();
  for (const a of (state?.accounts || [])) {
    const g = String(a.group || '').trim();
    if (!g) continue;
    map.set(g, (map.get(g) || 0) + 1);
  }
  return Array.from(map.entries()).sort((a, b) => a[0].localeCompare(b[0], 'zh-CN'));
}

function syncSideStatusFilterGroups() {
  const sel = $('sideStatusFilter');
  if (!sel) return;
  const prev = sel.value || sideStatusFilter || 'all';
  const existingOptgroup = sel.querySelector('optgroup[data-dyn-groups]');
  if (existingOptgroup) existingOptgroup.remove();
  const groups = getAllAccountGroups();
  if (groups.length) {
    const og = document.createElement('optgroup');
    og.label = '按分组';
    og.setAttribute('data-dyn-groups', '1');
    for (const [g, cnt] of groups) {
      const opt = document.createElement('option');
      opt.value = `group:${g}`;
      opt.textContent = `${g} (${cnt})`;
      og.appendChild(opt);
    }
    sel.appendChild(og);
  }
  if (Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
  else { sel.value = 'all'; sideStatusFilter = 'all'; }
}

// View mode: 'single' | 'split' | 'hub-cards' | 'hub-wall'
let viewMode = 'single';
let splitAccountId = null;

// Persistent <webview> wrappers (NEVER reparented across DOM nodes!)
// accountId -> { cell, wv, hdrDot, hdrName, hdrIp, hdrStatus }
const webviews = new Map();
const readyWebviews = new Set();
const loadingWebviews = new Set();
const failedWebviews = new Map(); // accountId -> { errorCode, errorDescription }
const readyWaiters = new Map();   // accountId -> Array<Function>

// Live monitoring cache
const liveStatusMap = new Map();  // accountId -> status snapshot
const lastTextLenMap = new Map(); // accountId -> previous latestLength (for streaming detection)
let monitorTimer = null;
let monitorPolling = false;

// Selection sets
const dispatchChecked = new Set();
const hubCheckedSubs = new Set();
let hubSubsInitialized = false;

// Monitor Pane Tab & Shared Ledger State
let monActiveTab = 'monitor'; // 'monitor' | 'ledger'
let ledgerFilter = 'all';
let ledgerSearch = '';

// Resizable & Collapsible Panel Layout State (persisted in localStorage)
const LAYOUT_STORAGE_KEY = 'musehub_layout_v2';
const DEFAULT_LAYOUT = {
  railCollapsed: false,
  sidebarCollapsed: false,
  cmdCollapsed: false,
  sidebarWidth: 244,
  monitorWidth: 440,
  splitPct: 50,
};
let layoutPrefs = { ...DEFAULT_LAYOUT };

function loadLayoutPrefs() {
  try {
    const raw = localStorage.getItem(LAYOUT_STORAGE_KEY);
    if (raw) layoutPrefs = { ...DEFAULT_LAYOUT, ...JSON.parse(raw) };
  } catch {}
}

function saveLayoutPrefs() {
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(layoutPrefs));
  } catch {}
}

function applyPanelVisibility() {
  const root = document.documentElement;
  root.style.setProperty('--sidebar-w', `${layoutPrefs.sidebarWidth}px`);
  root.style.setProperty('--monitor-w', `${layoutPrefs.monitorWidth}px`);
  root.style.setProperty('--split-left-pct', `${layoutPrefs.splitPct}%`);

  $('railPane').classList.toggle('hidden', Boolean(layoutPrefs.railCollapsed));
  $('sidebarPane').classList.toggle('hidden', Boolean(layoutPrefs.sidebarCollapsed));
  $('resizerSidebar').classList.toggle('hidden', Boolean(layoutPrefs.sidebarCollapsed));

  $('btnToggleRail').classList.toggle('active', !layoutPrefs.railCollapsed);
  $('btnToggleSidebar').classList.toggle('active', !layoutPrefs.sidebarCollapsed);

  const cmdCollapsed = Boolean(layoutPrefs.cmdCollapsed);
  $('monCmdBody').classList.toggle('hidden', cmdCollapsed);
  $('btnToggleCmdBox').textContent = cmdCollapsed ? '▸ 展开派发区' : '▾ 收起派发区';
}

function setupResizers() {
  const startDrag = (resizerEl, onMove) => {
    resizerEl.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      document.body.classList.add('is-resizing');
      resizerEl.classList.add('dragging');
      const handleMove = (e) => onMove(e);
      const handleUp = () => {
        document.body.classList.remove('is-resizing');
        resizerEl.classList.remove('dragging');
        window.removeEventListener('mousemove', handleMove);
        window.removeEventListener('mouseup', handleUp);
        window.removeEventListener('blur', handleUp);
        saveLayoutPrefs();
      };
      window.addEventListener('mousemove', handleMove);
      window.addEventListener('mouseup', handleUp);
      window.addEventListener('blur', handleUp);
    });
  };

  // 1. Sidebar <-> Main Stage resizer
  startDrag($('resizerSidebar'), (e) => {
    const railW = layoutPrefs.railCollapsed ? 0 : $('railPane').getBoundingClientRect().width;
    const rawW = e.clientX - railW;
    const maxW = Math.min(440, Math.floor(window.innerWidth * 0.42));
    layoutPrefs.sidebarWidth = Math.max(170, Math.min(maxW, Math.round(rawW)));
    document.documentElement.style.setProperty('--sidebar-w', `${layoutPrefs.sidebarWidth}px`);
  });
  $('resizerSidebar').addEventListener('dblclick', () => {
    layoutPrefs.sidebarWidth = DEFAULT_LAYOUT.sidebarWidth;
    applyPanelVisibility();
    saveLayoutPrefs();
    showToast('已恢复左侧账号栏默认宽度');
  });

  // 2. Primary Pane <-> Right Monitor Pane resizer
  startDrag($('resizerMonitor'), (e) => {
    const stageRect = $('stageGrid').getBoundingClientRect();
    const rawMonW = stageRect.right - e.clientX;
    const maxMonW = Math.max(300, Math.floor(stageRect.width - 250));
    layoutPrefs.monitorWidth = Math.max(260, Math.min(maxMonW, Math.round(rawMonW)));
    document.documentElement.style.setProperty('--monitor-w', `${layoutPrefs.monitorWidth}px`);
  });
  $('resizerMonitor').addEventListener('dblclick', () => {
    layoutPrefs.monitorWidth = DEFAULT_LAYOUT.monitorWidth;
    applyPanelVisibility();
    saveLayoutPrefs();
    showToast('已恢复右侧监控墙默认宽度');
  });

  // 3. Split Left <-> Split Right resizer
  startDrag($('resizerSplit'), (e) => {
    const paneRect = $('primaryPane').getBoundingClientRect();
    if (paneRect.width <= 0) return;
    const pct = ((e.clientX - paneRect.left) / paneRect.width) * 100;
    layoutPrefs.splitPct = Math.max(22, Math.min(78, Math.round(pct * 10) / 10));
    document.documentElement.style.setProperty('--split-left-pct', `${layoutPrefs.splitPct}%`);
  });
  $('resizerSplit').addEventListener('dblclick', () => {
    layoutPrefs.splitPct = 50;
    applyPanelVisibility();
    saveLayoutPrefs();
    showToast('已恢复双屏 50/50 比例');
  });
}

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => t.classList.add('hidden'), 3000);
}

function escapeHtml(s) {
  return window.AIHUBUtils
    ? window.AIHUBUtils.escapeHtml(s || '')
    : String(s || '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function getPlatformMeta(pid) {
  return (state.platforms || []).find((p) => p.id === pid) || { id: pid, name: pid, defaultUrl: 'https://muse.ai', color: '#8b5cf6', icon: '?' };
}

function getAccount(id) {
  return (state.accounts || []).find((a) => a.id === id) || null;
}

function getMuseAccounts() {
  return (state.accounts || []).filter((a) => a.platform === 'muse');
}

function getMasterMuse() {
  const muses = getMuseAccounts();
  return muses.find((a) => a.isMaster) || muses[0] || null;
}

function getSubMuses() {
  const master = getMasterMuse();
  return getMuseAccounts().filter((a) => !master || a.id !== master.id);
}

window.AIHUBGetIpAlertRule = function () {
  try {
    const raw = JSON.parse(localStorage.getItem('aihub_ip_alert_cfg') || 'null');
    if (raw && typeof raw === 'object') {
      return {
        enabled: raw.enabled !== false,
        maxPerIp: Math.max(1, Math.min(50, Number(raw.maxPerIp) || 3)),
      };
    }
  } catch {}
  return { enabled: true, maxPerIp: 3 };
};

const NON_AI_SOCIAL_PLATS = new Set(['tiktok', 'douyin', 'xhs', 'youtube', 'x', 'toutiao', 'bilibili']);
function getCollidingIpSet(platformFilter = '') {
  const rule = window.AIHUBGetIpAlertRule();
  if (!rule.enabled) return new Set();
  if (platformFilter && NON_AI_SOCIAL_PLATS.has(String(platformFilter).toLowerCase())) return new Set();
  const counts = {};
  for (const a of state.accounts || []) {
    const plat = String(a.platform || '').toLowerCase();
    if (NON_AI_SOCIAL_PLATS.has(plat) || /今日头条/.test(String(a.name || ''))) continue;
    if (platformFilter && a.platform !== platformFilter) continue;
    if (a.lastIp) counts[a.lastIp] = (counts[a.lastIp] || 0) + 1;
  }
  const set = new Set();
  for (const [ip, cnt] of Object.entries(counts)) {
    if (cnt > rule.maxPerIp) set.add(ip);
  }
  return set;
}

function shortProxyLabel(proxy) {
  if (window.AIHUBUtils) return window.AIHUBUtils.shortProxyLabel(proxy);
  if (!proxy) return '系统默认';
  const m = String(proxy).match(/:(\d{2,5})$/);
  if (m) return `端口 :${m[1]}`;
  return String(proxy).replace(/:\/\/[^@]+@/, '://***@');
}

function statusMeta(snap) {
  if (!snap) return { cls: 'st-unloaded', dot: 'dot-sys', label: '未启动' };
  switch (snap.status) {
    case 'working': return { cls: 'st-working', dot: 'dot-work', label: '运作中' };
    case 'loading': return { cls: 'st-loading', dot: 'dot-load', label: '加载中' };
    case 'error': return { cls: 'st-error', dot: 'dot-err', label: '连接异常' };
    case 'idle': return { cls: 'st-idle', dot: 'dot-ok', label: '待命' };
    default: return { cls: 'st-unloaded', dot: 'dot-sys', label: '未启动' };
  }
}

async function refreshState() {
  state = await window.musehub.getState();
  // Initialize hubCheckedSubs once with all sub-Muses
  if (!hubSubsInitialized) {
    getSubMuses().forEach((a) => hubCheckedSubs.add(a.id));
    hubSubsInitialized = true;
  } else {
    // Prune deleted accounts
    const validIds = new Set((state.accounts || []).map((a) => a.id));
    for (const id of Array.from(hubCheckedSubs)) {
      if (!validIds.has(id)) hubCheckedSubs.delete(id);
    }
  }
  renderRail();
  renderAccounts();
  renderTopbar();
  renderSplitSelect();
  updateWallTileHeaders();
  if (viewMode === 'hub-cards') renderMonitorPane();
  renderLedgerPane();
}

const RAIL_ORDER_KEY = 'aihub_rail_order_v1';
const RAIL_HIDDEN_KEY = 'aihub_hidden_plats_v1';
function getHiddenPlatforms() {
  try {
    const arr = JSON.parse(localStorage.getItem(RAIL_HIDDEN_KEY) || '[]');
    return new Set(Array.isArray(arr) ? arr : []);
  } catch { return new Set(); }
}
function hidePlatformId(id) {
  const s = getHiddenPlatforms();
  s.add(id);
  try { localStorage.setItem(RAIL_HIDDEN_KEY, JSON.stringify([...s])); } catch {}
}
function getOrderedPlatforms() {
  const hidden = getHiddenPlatforms();
  const list = (Array.isArray(state.platforms) ? state.platforms : []).filter((p) => !hidden.has(p.id));
  try {
    const saved = JSON.parse(localStorage.getItem(RAIL_ORDER_KEY) || '[]');
    if (Array.isArray(saved) && saved.length) {
      const rank = new Map(saved.map((id, i) => [id, i]));
      list.sort((a, b) => {
        const ra = rank.has(a.id) ? rank.get(a.id) : 9999;
        const rb = rank.has(b.id) ? rank.get(b.id) : 9999;
        return ra - rb;
      });
    }
  } catch {}
  return list;
}

function saveRailOrder(ids) {
  try { localStorage.setItem(RAIL_ORDER_KEY, JSON.stringify(ids)); } catch {}
}

let draggingPlatformId = null;

const PLATFORM_BRAND_ICONS = {
  muse: `<svg width="30" height="30" viewBox="2 4 20 16" fill="none"><path d="M4.2 15.8c1.3-3.8 2.9-7 3.9-7 .7 0 .3 2.1-.5 5.2l-1 3.3c1.5-3.4 3.5-7.8 4.8-7.8.8 0 .7 2-.1 4.9l-.6 2.8c1.5-3.2 3.4-7 4.7-7 .8 0 .7 1.8-.1 4.6-.3 1.4-.2 2.3.5 2.3 1 0 2.2-1.2 3.3-3.2" stroke="#0066ff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  local_ai: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="2" y="3" width="20" height="14" rx="3" fill="#0f172a"/><path d="M7 9l2.5 2.5L7 14M12 14h5" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 20h8M12 17v3" stroke="#64748b" stroke-width="2" stroke-linecap="round"/></svg>`,
  chatgpt: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#10a37f"/><path d="M12 6.1a2.6 2.6 0 0 1 2.28 1.35l1.3.75a2.6 2.6 0 0 1 1.24 2.74l-.35 1.45a2.6 2.6 0 0 1-1.3 2.24l-1.3.75a2.6 2.6 0 0 1-2.6 0l-1.3-.75a2.6 2.6 0 0 1-1.24-2.74l.35-1.45a2.6 2.6 0 0 1 1.3-2.24l1.3-.75c.4-.23.85-.35 1.32-.35Z" stroke="#fff" stroke-width="1.35" opacity="0.35"/><path d="M12 6.3v3.3m0 4.8v3.3M7.1 9.15l2.85 1.65m4.1 2.4 2.85 1.65M16.9 9.15l-2.85 1.65m-4.1 2.4-2.85 1.65" stroke="#fff" stroke-width="1.5" stroke-linecap="round"/><circle cx="12" cy="12" r="2.15" fill="#10a37f" stroke="#fff" stroke-width="1.5"/><circle cx="12" cy="12" r="5.3" stroke="#fff" stroke-width="1.25" stroke-dasharray="3.2 2.2" stroke-linecap="round"/></svg>`,
  claude: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#d97757"/><g stroke="#fff" stroke-width="1.95" stroke-linecap="round"><path d="M12 5.4v13.2"/><path d="M5.4 12h13.2"/><path d="M7.3 7.3l9.4 9.4"/><path d="M16.7 7.3l-9.4 9.4"/><path d="M9.6 5.9l4.8 12.2"/><path d="M14.4 5.9l-4.8 12.2"/><path d="M5.9 9.6l12.2 4.8"/><path d="M5.9 14.4l12.2-4.8"/></g><circle cx="12" cy="12" r="2.1" fill="#d97757"/></svg>`,
  deepseek: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#4d6bfe"/><path d="M5.8 13.7c1.1-3.8 4.4-5.7 7.9-4.9 1.7.4 3.1 1.6 3.7 3.3.2.6-.2 1.3-.9 1.3h-1.8c-.7 0-1.4.4-1.8 1.1-.9 1.5-2.9 2.2-4.8 1.4-1.2-.5-2.1-1.3-2.3-2.2Z" fill="#fff"/><path d="M15.8 9.2c.6-1.1 1.6-1.7 2.7-1.7-.2 1.1-.6 2.1-1.5 2.7" stroke="#fff" stroke-width="1.7" stroke-linecap="round"/><circle cx="13.4" cy="11.4" r="1.05" fill="#4d6bfe"/></svg>`,
  gemini: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="gGemBig" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#4285f4"/><stop offset="0.52" stop-color="#8b5cf6"/><stop offset="1" stop-color="#ec4899"/></linearGradient></defs><path d="M12 1.8c.9 5.8 4.4 9.3 10.2 10.2-5.8.9-9.3 4.4-10.2 10.2-.9-5.8-4.4-9.3-10.2-10.2 5.8-.9 9.3-4.4 10.2-10.2Z" fill="url(#gGemBig)"/></svg>`,
  grok: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#09090b"/><circle cx="12" cy="12" r="5.6" stroke="#fff" stroke-width="2.1"/><path d="M6.6 17.6 17.4 6.4" stroke="#fff" stroke-width="2.3" stroke-linecap="round"/></svg>`,
  doubao: `<img src="https://www.google.com/s2/favicons?domain=doubao.com&sz=128" alt="豆包" style="width:30px;height:30px;border-radius:8px;object-fit:cover" onerror="this.outerHTML='<svg width=&quot;30&quot; height=&quot;30&quot; viewBox=&quot;0 0 24 24&quot; fill=&quot;none&quot;><rect x=&quot;1.5&quot; y=&quot;1.5&quot; width=&quot;21&quot; height=&quot;21&quot; rx=&quot;6&quot; fill=&quot;#3b82f6&quot;/><circle cx=&quot;12&quot; cy=&quot;11&quot; r=&quot;5&quot; fill=&quot;#fff&quot;/><circle cx=&quot;10.4&quot; cy=&quot;10.6&quot; r=&quot;1&quot; fill=&quot;#1e3a8a&quot;/><circle cx=&quot;13.6&quot; cy=&quot;10.6&quot; r=&quot;1&quot; fill=&quot;#1e3a8a&quot;/><path d=&quot;M10.4 13.2c.9.8 2.3.8 3.2 0&quot; stroke=&quot;#1e3a8a&quot; stroke-width=&quot;1.3&quot; stroke-linecap=&quot;round&quot;/></svg>'" />`,
  x: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#09090b"/><path d="M16.9 6.5h2.1l-4.6 5.3 5.4 7.2h-4.2l-3.3-4.3-3.8 4.3H6.4l4.9-5.6L6.1 6.5h4.3l3 4 3.5-4Zm-.7 11.2h1.2L9.7 7.7H8.4l7.8 10Z" fill="#fafafa"/></svg>`,
  youtube: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="4" width="21" height="16" rx="4.5" fill="#ff0000"/><path d="M10 8.8 15.8 12 10 15.2V8.8Z" fill="#fff"/></svg>`,
  xhs: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#ff2442"/><text x="12" y="15.5" text-anchor="middle" fill="#fff" font-size="10.5" font-weight="800" font-family="system-ui,sans-serif">红</text></svg>`,
  douyin: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#111116"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3" stroke="#25f4ee" stroke-width="2.1" stroke-linecap="round" transform="translate(-0.7,-0.5)"/><path d="M14.2 6.5c.6 1.8 1.9 2.9 3.6 3.1" stroke="#25f4ee" stroke-width="2.1" stroke-linecap="round" transform="translate(-0.7,-0.5)"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3" stroke="#fe2c55" stroke-width="2.1" stroke-linecap="round" transform="translate(0.7,0.5)"/><path d="M14.2 6.5c.6 1.8 1.9 2.9 3.6 3.1" stroke="#fe2c55" stroke-width="2.1" stroke-linecap="round" transform="translate(0.7,0.5)"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3M14.2 6.5c.6 1.8 1.9 2.9 3.6 3.1" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/></svg>`,
  tiktok: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#09090b"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3" stroke="#25f4ee" stroke-width="2.1" stroke-linecap="round" transform="translate(-0.7,-0.5)"/><path d="M14.2 6.5c.6 1.8 1.9 2.9 3.6 3.1" stroke="#25f4ee" stroke-width="2.1" stroke-linecap="round" transform="translate(-0.7,-0.5)"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3" stroke="#fe2c55" stroke-width="2.1" stroke-linecap="round" transform="translate(0.7,0.5)"/><path d="M14.2 6.5c.6 1.8 1.9 2.9 3.6 3.1" stroke="#fe2c55" stroke-width="2.1" stroke-linecap="round" transform="translate(0.7,0.5)"/><path d="M14.2 6.5v7.9a3.1 3.1 0 1 1-2.2-3M14.2 6.5c.6 1.8 1.9 2.9 3.6 3.1" stroke="#fff" stroke-width="1.9" stroke-linecap="round"/></svg>`,
  toutiao: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#e53935"/><path d="M6.5 8h11M6.5 12h7.5M6.5 16h11" stroke="#fff" stroke-width="2.1" stroke-linecap="round"/><circle cx="16.5" cy="12" r="1.5" fill="#fff"/></svg>`,
  custom: `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="2.5" y="2.5" width="8" height="8" rx="2.3" stroke="currentColor" stroke-width="2"/><rect x="13.5" y="2.5" width="8" height="8" rx="2.3" stroke="currentColor" stroke-width="2"/><rect x="2.5" y="13.5" width="8" height="8" rx="2.3" stroke="currentColor" stroke-width="2"/><path d="M17.5 14v7M14 17.5h7" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"/></svg>`,
};

function renderPlatformBrandIcon(p) {
  const isImgIcon = /^https?:\/\/|^data:image\//i.test(String(p.icon || ''));
  if (p.isCustom) {
    if (isImgIcon) {
      return `<span class="rail-brand-tile"><img src="${escapeHtml(p.icon)}" alt="${escapeHtml(p.name)}" style="width:20px;height:20px;border-radius:6px;object-fit:contain" /></span>`;
    }
    let domain = '';
    try { domain = new URL(p.defaultUrl || p.url || '').hostname; } catch {}
    if (domain) {
      const fb = escapeHtml(p.icon || (p.name || 'W').slice(0, 1));
      return `<span class="rail-brand-tile"><img src="https://www.google.com/s2/favicons?domain=${encodeURIComponent(domain)}&sz=64" alt="${escapeHtml(p.name)}" style="width:20px;height:20px;border-radius:6px;object-fit:contain" onerror="this.outerHTML='<span>${fb}</span>'" /></span>`;
    }
    return `<span class="rail-brand-tile"><span>${escapeHtml(p.icon || '🌐')}</span></span>`;
  }
  if (PLATFORM_BRAND_ICONS[p.id]) {
    return `<span class="rail-brand-tile">${PLATFORM_BRAND_ICONS[p.id]}</span>`;
  }
  if (isImgIcon) {
    return `<span class="rail-brand-tile"><img src="${escapeHtml(p.icon)}" alt="${escapeHtml(p.name)}" style="width:20px;height:20px;border-radius:6px;object-fit:contain" /></span>`;
  }
  return `<span class="rail-brand-tile"><span>${escapeHtml(p.icon)}</span></span>`;
}

function getDesktopTargetIcon(dt) {
  const k = `${dt.id || ''} ${dt.name || ''} ${dt.keyword || ''}`.toLowerCase();
  if (k.includes('antigravity') || k.includes('反重力')) {
    return `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><defs><linearGradient id="agBg" x1="2" y1="2" x2="22" y2="22" gradientUnits="userSpaceOnUse"><stop stop-color="#0b1120"/><stop offset="1" stop-color="#1e1b4b"/></linearGradient><linearGradient id="agArc" x1="5" y1="18" x2="19" y2="5" gradientUnits="userSpaceOnUse"><stop stop-color="#38bdf8"/><stop offset="0.55" stop-color="#818cf8"/><stop offset="1" stop-color="#c084fc"/></linearGradient></defs><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="url(#agBg)"/><path d="M6.2 17.5C8.5 9.2 10.6 5.6 12 5.6s3.5 3.6 5.8 11.9" stroke="url(#agArc)" stroke-width="2.5" stroke-linecap="round"/><path d="M8.7 13.6h6.6" stroke="#e0f2fe" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="5.4" r="1.4" fill="#38bdf8"/></svg>`;
  }
  if (k.includes('cursor')) {
    return `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#0f0f12"/><path d="M12 4.3 18.6 8.1v7.8L12 19.7l-6.6-3.8V8.1L12 4.3Z" fill="#27272a" stroke="#fff" stroke-width="1.4" stroke-linejoin="round"/><path d="M12 12l6.6-3.9M12 12v7.7M12 12 5.4 8.1" stroke="#a1a1aa" stroke-width="1.25"/><path d="M12 4.3 18.6 8.1 12 12 5.4 8.1 12 4.3Z" fill="#fff" opacity="0.92"/></svg>`;
  }
  if (k.includes('deepseek')) return PLATFORM_BRAND_ICONS.deepseek;
  if (k.includes('chatgpt')) return PLATFORM_BRAND_ICONS.chatgpt;
  if (k.includes('claude')) return PLATFORM_BRAND_ICONS.claude;
  const ch = escapeHtml((dt.name || 'A').trim().slice(0, 1).toUpperCase());
  return `<svg width="30" height="30" viewBox="0 0 24 24" fill="none"><rect x="1.5" y="1.5" width="21" height="21" rx="6" fill="#334155"/><text x="12" y="16" text-anchor="middle" fill="#fff" font-size="12" font-weight="800" font-family="system-ui,sans-serif">${ch}</text></svg>`;
}

const DUPLICATE_DEFAULT_DESK_IDS = new Set(['deepseek_harness', 'chatgpt_app', 'claude_app']);

function getUnifiedRailItems() {
  const hidden = getHiddenPlatforms();
  const existingPlatNames = new Set(
    (Array.isArray(state.platforms) ? state.platforms : [])
      .filter((p) => !p.isLocalDesktop && !hidden.has(p.id))
      .map((p) => String(p.id || '').toLowerCase())
  );
  const plats = (Array.isArray(state.platforms) ? state.platforms : [])
    .filter((p) => !p.isLocalDesktop && !hidden.has(p.id))
    .map((p) => ({ kind: 'platform', key: p.id, data: p }));
  const desks = (Array.isArray(state.desktopTargets) ? state.desktopTargets : [])
    .filter((dt) => {
      if (!dt || hidden.has(`dt:${dt.id}`)) return false;
      if (DUPLICATE_DEFAULT_DESK_IDS.has(dt.id)) return false;
      const kw = String(dt.id || dt.keyword || '').toLowerCase();
      if ((kw === 'deepseek' || kw === 'chatgpt' || kw === 'claude') && existingPlatNames.has(kw)) return false;
      return true;
    })
    .map((dt) => ({ kind: 'desktop', key: `dt:${dt.id}`, data: dt }));
  const customAgents = (typeof window.AIHUBListCustomAgents === 'function' ? window.AIHUBListCustomAgents() : [])
    .filter((ag) => ag && !hidden.has(`ag:${ag.id}`))
    .map((ag) => ({ kind: 'agent', key: `ag:${ag.id}`, data: ag }));
  const all = [...plats, ...desks, ...customAgents];
  try {
    const saved = JSON.parse(localStorage.getItem(RAIL_ORDER_KEY) || '[]');
    if (Array.isArray(saved) && saved.length) {
      const rank = new Map(saved.map((id, i) => [id, i]));
      all.sort((a, b) => {
        const ra = rank.has(a.key) ? rank.get(a.key) : 9999;
        const rb = rank.has(b.key) ? rank.get(b.key) : 9999;
        return ra - rb;
      });
    }
  } catch {}
  return all;
}

function renderRail() {
  const rail = $('platformRail');
  rail.innerHTML = '';
  const items = getUnifiedRailItems();

  const bindDrag = (btn, key) => {
    btn.draggable = true;
    btn.addEventListener('dragstart', (ev) => {
      draggingPlatformId = key;
      btn.classList.add('is-dragging');
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = 'move';
        ev.dataTransfer.setData('text/plain', key);
      }
    });
    btn.addEventListener('dragend', () => {
      draggingPlatformId = null;
      btn.classList.remove('is-dragging');
      rail.querySelectorAll('.rail-item').forEach((el) => el.classList.remove('drag-over-top', 'drag-over-bottom'));
    });
    btn.addEventListener('dragover', (ev) => {
      if (!draggingPlatformId || draggingPlatformId === key) return;
      ev.preventDefault();
      const rect = btn.getBoundingClientRect();
      const isTop = (ev.clientY - rect.top) < rect.height / 2;
      btn.classList.toggle('drag-over-top', isTop);
      btn.classList.toggle('drag-over-bottom', !isTop);
    });
    btn.addEventListener('dragleave', () => {
      btn.classList.remove('drag-over-top', 'drag-over-bottom');
    });
    btn.addEventListener('drop', (ev) => {
      ev.preventDefault();
      const fromKey = draggingPlatformId || ev.dataTransfer?.getData('text/plain');
      if (!fromKey || fromKey === key) return;
      const rect = btn.getBoundingClientRect();
      const insertBefore = (ev.clientY - rect.top) < rect.height / 2;
      const keys = getUnifiedRailItems().map((x) => x.key).filter((k) => k !== fromKey);
      const targetIdx = keys.indexOf(key);
      const insertIdx = targetIdx < 0 ? keys.length : (insertBefore ? targetIdx : targetIdx + 1);
      keys.splice(insertIdx, 0, fromKey);
      saveRailOrder(keys);
      renderRail();
    });
  };

  for (const item of items) {
    if (item.kind === 'platform') {
      const p = item.data;
      const cnt = state.accounts.filter((a) => a.platform === p.id).length;
      const btn = document.createElement('button');
      btn.className = `rail-item ${selectedPlatform === p.id ? 'active' : ''}`;
      btn.dataset.platform = p.id;
      btn.title = `${p.name} (${cnt} 个账号) · 可上下拖拽自由排序${p.isCustom ? ' · 右键可删除' : ''}`;
      btn.style.color = selectedPlatform === p.id ? '#fff' : p.color;
      btn.innerHTML = `${renderPlatformBrandIcon(p)}<span class="rail-count">${cnt}</span>`;
      if (p.isCustom) {
        btn.addEventListener('contextmenu', async (ev) => {
          ev.preventDefault();
          if (confirm(`确认从左侧栏移除自定义网站「${p.name}」？（已创建的账号数据不会丢失）`)) {
            await window.musehub.deleteCustomPlatform(p.id);
            if (selectedPlatform === p.id) selectedPlatform = 'muse';
            await refreshState();
            showToast(`已移除自定义图标 ${p.name}`);
          }
        });
      } else if (p.id !== 'muse') {
        btn.addEventListener('contextmenu', (ev) => {
          ev.preventDefault();
          if (confirm(`确认从左侧栏隐藏「${p.name}」图标？（随时可在「设置 → 外观」一键恢复）`)) {
            hidePlatformId(p.id);
            if (selectedPlatform === p.id) selectedPlatform = 'muse';
            renderRail();
            renderAccounts();
            showToast(`已隐藏 ${p.name}（可在设置→外观恢复）`);
          }
        });
      }
      btn.onclick = () => {
        window.AIHUBCloseAgentBrain?.();
        selectedPlatform = p.id;
        renderRail();
        renderAccounts();
      };
      bindDrag(btn, item.key);
      rail.appendChild(btn);
    } else if (item.kind === 'agent') {
      const ag = item.data;
      const isMasterBrain = window.AIHUBGetMasterBrainId?.() === `ag:${ag.id}`;
      const isActiveBrain = selectedPlatform === `ag:${ag.id}`;
      const btn = document.createElement('button');
      btn.className = `rail-item rail-desktop-item ${isActiveBrain ? 'active' : ''}`;
      btn.dataset.agentId = ag.id;
      btn.title = `${ag.name}${isMasterBrain ? ' ★ 全局主控大脑' : ''} · 左键在软件内打开主控舱 · 右键管理/移除`;
      const iconHtml = ag.iconUrl
        ? `<img src="${escapeHtml(ag.iconUrl)}" style="width:28px;height:28px;border-radius:7px;object-fit:cover;" onerror="this.style.display='none'" />`
        : getDesktopTargetIcon({ name: ag.name, keyword: ag.name });
      btn.innerHTML = `<span class="rail-brand-tile">${iconHtml}</span>${isMasterBrain ? '<span class="rail-count" style="background:#f59e0b;color:#fff;">★</span>' : ''}`;
      btn.onclick = () => {
        selectedPlatform = `ag:${ag.id}`;
        renderRail();
        window.AIHUBOpenAgentBrain?.({ source: 'custom', id: ag.id, key: `ag:${ag.id}`, ...ag });
      };
      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        window.AIHUBContextAgentBrain?.({ source: 'custom', id: ag.id, key: `ag:${ag.id}`, ...ag });
      });
      bindDrag(btn, item.key);
      rail.appendChild(btn);
    } else {
      const dt = item.data;
      const isMasterBrain = window.AIHUBGetMasterBrainId?.() === `dt:${dt.id}`;
      const isActiveBrain = selectedPlatform === `dt:${dt.id}`;
      const btn = document.createElement('button');
      btn.className = `rail-item rail-desktop-item ${isActiveBrain ? 'active' : ''}`;
      btn.dataset.desktopId = dt.id;
      btn.title = `${dt.name}${isMasterBrain ? ' ★ 全局主控大脑' : ''} · 左键直接在软件内打开大脑主控舱 · 右键移除/外部投递`;
      btn.innerHTML = `<span class="rail-brand-tile">${getDesktopTargetIcon(dt)}</span>${isMasterBrain ? '<span class="rail-count" style="background:#f59e0b;color:#fff;">★</span>' : ''}`;
      btn.onclick = () => {
        selectedPlatform = `dt:${dt.id}`;
        renderRail();
        window.AIHUBOpenAgentBrain?.({ source: 'desktop', id: dt.id, key: `dt:${dt.id}`, ...dt });
      };
      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault();
        if (typeof window.AIHUBContextAgentBrain === 'function') {
          window.AIHUBContextAgentBrain({ source: 'desktop', id: dt.id, key: `dt:${dt.id}`, ...dt }, () => openDesktopModal(dt));
        } else {
          openDesktopModal(dt);
        }
      });
      bindDrag(btn, item.key);
      rail.appendChild(btn);
    }
  }
}

let autoProbedIds = new Set();
let autoProbeRunning = false;
let autoQuotaRetryAfter = new Map();
let autoQuotaSyncRunning = false;

async function scheduleAutoSyncMissingMuseQuotas() {
  if (autoQuotaSyncRunning || typeof window.musehub?.fetchMuseQuotaDirect !== 'function') return;
  const now = Date.now();
  const pending = (state.accounts || []).filter(
    (a) => a.platform === 'muse' && !a.quotaRemainText && ((autoQuotaRetryAfter.get(a.id) || 0) <= now)
  );
  if (!pending.length) return;
  autoQuotaSyncRunning = true;
  try {
    const batchSize = 6;
    for (let i = 0; i < pending.length; i += batchSize) {
      const slice = pending.slice(i, i + batchSize);
      const resList = await Promise.allSettled(slice.map((a) => window.musehub.fetchMuseQuotaDirect(a.id)));
      let anyOk = false;
      resList.forEach((r, idx) => {
        const id = slice[idx].id;
        if (r.status === 'fulfilled' && r.value?.ok) {
          autoQuotaRetryAfter.set(id, Date.now() + 10 * 60 * 1000);
          anyOk = true;
        } else {
          // Failed accounts retry after 45s instead of being locked out forever
          autoQuotaRetryAfter.set(id, Date.now() + 45 * 1000);
        }
      });
      if (anyOk) await refreshState();
    }
  } finally {
    autoQuotaSyncRunning = false;
  }
}

async function scheduleAutoProbeUntested(platformId) {
  if (autoProbeRunning) return;
  const pending = (state.accounts || []).filter(
    (a) => a.platform === platformId && typeof a.lastLatencyMs !== 'number' && !autoProbedIds.has(a.id)
  );
  if (!pending.length) return;
  autoProbeRunning = true;
  try {
    const batchSize = 4;
    for (let i = 0; i < pending.length; i += batchSize) {
      const slice = pending.slice(i, i + batchSize);
      slice.forEach((a) => autoProbedIds.add(a.id));
      await Promise.allSettled(slice.map((a) => window.musehub.probeAccountIp(a.id)));
    }
    await refreshState();
  } finally {
    autoProbeRunning = false;
  }
}

window.__aihubResetAutoProbe = (ids) => {
  if (Array.isArray(ids)) ids.forEach((id) => autoProbedIds.delete(id));
  else autoProbedIds.clear();
};

function renderAccounts() {
  const plat = getPlatformMeta(selectedPlatform);
  const box = $('accountList');
  box.innerHTML = '';

  if (plat.isLocalDesktop) {
    const targets = state.desktopTargets || [];
    $('curPlatformTitle').textContent = '本地 AI 客户端';
    $('curPlatformCount').textContent = `${targets.length} 个桌面端联动目标`;
    $('btnAddAccount').textContent = '+ 加客户端';
    if ($('btnBatchAdd')) $('btnBatchAdd').classList.add('hidden');

    for (const dt of targets) {
      const card = document.createElement('div');
      card.className = 'acct-card';
      card.innerHTML = `
        <div class="acct-top">
          <div class="acct-name">${escapeHtml(dt.name)}</div>
          <span class="quota-pill">${dt.exePath ? '已关联EXE' : '窗口唤起'}</span>
        </div>
        <div class="acct-meta">
          <span class="dot dot-ok"></span>
          <span>关键字: ${escapeHtml(dt.keyword)}</span>
        </div>
        ${dt.note ? `<div class="acct-note">${escapeHtml(dt.note)}</div>` : ''}
        <div class="acct-actions">
          <button class="mini-act" data-act="launch">🚀 启动/唤起</button>
          <button class="mini-act" data-act="handoff">📋 投递</button>
          <button class="mini-act" data-act="mcp">🔌 MCP</button>
          <button class="mini-act mini-act-danger" data-act="del-desktop" title="删除该本地客户端目标">删</button>
        </div>
      `;
      card.onclick = async (ev) => {
        const act = ev.target && ev.target.dataset && ev.target.dataset.act;
        if (act === 'handoff') {
          ev.stopPropagation();
          openDesktopModal(dt);
          return;
        }
        if (act === 'mcp') {
          ev.stopPropagation();
          openMcpModal();
          return;
        }
        if (act === 'del-desktop') {
          ev.stopPropagation();
          if (confirm(`确认从联动列表移除「${dt.name}」？（不会卸载本机软件）`)) {
            await window.musehub.deleteDesktopTarget(dt.id);
            await refreshState();
            showToast(`已移除 ${dt.name}`);
          }
          return;
        }
        const res = await window.musehub.desktopHandoff(dt.keyword, '', dt.exePath || '');
        showToast(res.ok ? (res.focused ? `已唤起 ${dt.name}` : res.message) : (res.error || '启动失败'));
      };
      box.appendChild(card);
    }
    return;
  }

  $('btnAddAccount').textContent = '+ 加号';
  if ($('btnBatchAdd')) $('btnBatchAdd').classList.remove('hidden');
  const rawList = state.accounts.filter((a) => a.platform === selectedPlatform);
  const searchQ = ($('sideAcctSearch')?.value || '').trim().toLowerCase();
  let orderIds = [];
  try { orderIds = JSON.parse(localStorage.getItem(`aihub_acct_order_${selectedPlatform}`) || '[]'); } catch {}
  const rankMap = new Map((Array.isArray(orderIds) ? orderIds : []).map((id, i) => [id, i]));
  const naturalAccountCmp = (a, b) => {
    const aMaster = /主控|主号/.test(a.name || '') ? 0 : 1;
    const bMaster = /主控|主号/.test(b.name || '') ? 0 : 1;
    if (aMaster !== bMaster) return aMaster - bMaster;
    const aNumM = String(a.name || '').match(/(\d+)/);
    const bNumM = String(b.name || '').match(/(\d+)/);
    if (aNumM && bNumM) {
      const diff = Number(aNumM[1]) - Number(bNumM[1]);
      if (diff !== 0) return diff;
    } else if (aNumM !== bNumM) {
      return aNumM ? -1 : 1;
    }
    return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' });
  };
  const list = rawList
    .filter((a) => {
      if (searchQ) {
        const hay = `${a.name || ''} ${a.lastRegion || ''} ${a.group || ''}`.toLowerCase();
        if (!hay.includes(searchQ)) return false;
      }
      return typeof matchesAccountStatus === 'function' ? matchesAccountStatus(a, sideStatusFilter) : true;
    })
    .sort((a, b) => {
      const ra = rankMap.has(a.id) ? rankMap.get(a.id) : 999999;
      const rb = rankMap.has(b.id) ? rankMap.get(b.id) : 999999;
      if (ra !== rb) return ra - rb;
      return naturalAccountCmp(a, b);
    });
  if (typeof syncSideStatusFilterGroups === 'function') syncSideStatusFilterGroups();
  const collidingIps = getCollidingIpSet(selectedPlatform);
  $('curPlatformTitle').textContent = plat.name;
  $('curPlatformCount').textContent = `${list.length} 个独立隔离账号`;
  // Automatically probe any untested ("未测") accounts in the background in small batches
  if (list.some((a) => typeof a.lastLatencyMs !== 'number' && !autoProbedIds.has(a.id))) {
    setTimeout(() => scheduleAutoProbeUntested(selectedPlatform), 400);
  }
  // Independently auto-sync any Muse accounts whose quota is still "剩余 待查"
  if (selectedPlatform === 'muse' && list.some((a) => a.platform === 'muse' && !a.quotaRemainText && ((autoQuotaRetryAfter.get(a.id) || 0) <= Date.now()))) {
    setTimeout(() => { scheduleAutoSyncMissingMuseQuotas().catch(() => {}); }, 500);
  }

  for (const acct of list) {
    const card = document.createElement('div');
    card.className = `acct-card ${activeAccountId === acct.id ? 'active' : ''}`;
    card.dataset.id = acct.id;
    const isFull = acct.quotaStatus === '额度满';
    const proxyTxt = shortProxyLabel(acct.proxy);
    const snap = liveStatusMap.get(acct.id);
    const st = statusMeta(snap);
    const isCollision = acct.lastIp && collidingIps.has(acct.lastIp);
    const isLoaded = webviews.has(acct.id);
    const isOpen = activeAccountId === acct.id;
    const idxNum = list.indexOf(acct) + 1;
    const idxColors = ['#d93877', '#16a34a', '#2563eb', '#9333ea', '#ea580c', '#0891b2', '#ca8a04', '#4f46e5'];
    const idxColor = idxColors[(idxNum - 1) % idxColors.length];
    const tzToRegion = { 'Asia/Shanghai': 'CN', 'America/Los_Angeles': 'US', 'America/New_York': 'US', 'Asia/Tokyo': 'JP', 'Asia/Singapore': 'SG', 'Europe/London': 'GB' };
    const regionCode = acct.lastRegion || tzToRegion[acct.fingerprint?.timezone] || (acct.proxy ? 'NET' : 'CN');
    const ms = typeof acct.lastLatencyMs === 'number' ? acct.lastLatencyMs : null;
    const msClass = ms === null ? '' : (ms < 200 ? 'ms-fast' : (ms < 500 ? 'ms-mid' : 'ms-slow'));
    const msText = ms === null ? '未测' : `${ms} ms`;
    const avatarSrc = acct.avatar || '../assets/jolly/Jolly-主图.jpg';
    const availText = isFull ? '可用 0%' : (acct.quotaPct || '可用 100%');
    const remainText = acct.quotaRemainText || (acct.platform === 'muse' ? '剩余 待查' : (acct.lastIp ? '独立出口' : '待测'));
    const groupPill = acct.group ? `<span class="acct-group-pill" title="分组：${escapeHtml(acct.group)}">${escapeHtml(acct.group)}</span>` : '';
    const cdMs = (typeof acct.videoCooldownUntil === 'number' && acct.videoCooldownUntil > Date.now())
      ? (acct.videoCooldownUntil - Date.now()) : 0;
    const cdBadge = cdMs > 0
      ? `<span class="acct-v2-cd-pill" title="视频生成 24h 冷却中">⏳ 冷却 ${formatCooldownShort(cdMs)}</span>`
      : '';
    const batchCbHtml = `<input type="checkbox" class="acct-batch-cb" data-act="batch-cb" ${sideSelectedIds.has(acct.id) ? 'checked' : ''} title="勾选此账号" />`;

    card.className = `acct-v2 ${isOpen ? 'active' : ''}`;
    card.draggable = !sideBatchMode;
    card.innerHTML = `
      ${batchCbHtml}
      <div class="acct-v2-left">
        <img class="acct-v2-avatar" decoding="sync" src="${escapeHtml(avatarSrc)}" alt="${escapeHtml(acct.name)}" data-act="avatar" title="点击自定义头像" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />
        <span class="acct-v2-ms ${msClass}" data-act="probe" title="点击测速与检测地区">${msText}</span>
      </div>
      <div class="acct-v2-right">
        <div class="acct-v2-r1">
          <span class="acct-v2-idx" style="background:${idxColor}">${idxNum}</span>
          <span class="acct-v2-name">${escapeHtml(acct.name)}${acct.isMaster ? ' ★' : ''}${groupPill}</span>
          ${cdBadge}
          ${isOpen ? '<span class="acct-v2-open-pill">已打开</span>' : ''}
          <button class="acct-v2-more" data-act="more" title="更多操作（代理 / 独立容器 / 头像 / 删除）">···</button>
        </div>
        <div class="acct-v2-r2">
          <span class="acct-v2-region">${escapeHtml(regionCode)}</span>
          <span class="acct-v2-online"><span class="dot ${isLoaded ? (snap ? st.dot : 'dot-ok') : 'dot-sys'}"></span>${isLoaded ? '在线' : '休眠'}</span>
          ${isCollision ? '<span class="ip-warn-tag" title="与同平台其他账号撞IP">⚠撞IP</span>' : ''}
        </div>
        <div class="acct-v2-r3">
          <span class="acct-v2-qpill ${isFull ? '' : 'ok'}" data-act="toggle-quota" title="点击切换额度状态">${escapeHtml(availText)}</span>
          <span class="acct-v2-qpill" data-act="refresh-quota" style="cursor:pointer;" title="点击立即刷新 Muse 剩余额度">${escapeHtml(remainText)}</span>
          <span class="acct-v2-grip" title="按住卡片上下拖动排序">⋮⋮</span>
        </div>
      </div>
      <div class="acct-v2-menu hidden" data-role="menu">
        <button data-act="edit">⚙️ 设置 / 代理 / 指纹</button>
        <button data-act="avatar">🖼️ 自定义头像</button>
        <button data-act="probe">🌐 测延迟与地区</button>
        ${acct.platform === 'muse' ? `<button data-act="toggle-video-cd">${cdMs > 0 ? '✅ 清除视频冷却' : '⏳ 标记 24h 视频冷却'}</button>` : ''}
        <button data-act="container">📦 启动独立容器</button>
        <button data-act="split">◫ 在右屏打开</button>
        <button data-act="clear">🧹 清空缓存</button>
        <button data-act="delete" class="danger">🗑️ 删除账号</button>
      </div>
    `;

    card.addEventListener('dragstart', (ev) => {
      card.classList.add('is-dragging');
      ev.dataTransfer?.setData('text/acct-id', acct.id);
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('is-dragging');
      box.querySelectorAll('.acct-v2').forEach((el) => el.classList.remove('drag-over-top', 'drag-over-bottom'));
    });
    card.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      const rect = card.getBoundingClientRect();
      const top = (ev.clientY - rect.top) < rect.height / 2;
      card.classList.toggle('drag-over-top', top);
      card.classList.toggle('drag-over-bottom', !top);
    });
    card.addEventListener('dragleave', () => card.classList.remove('drag-over-top', 'drag-over-bottom'));
    card.addEventListener('drop', (ev) => {
      ev.preventDefault();
      const fromId = ev.dataTransfer?.getData('text/acct-id');
      if (!fromId || fromId === acct.id) return;
      const rect = card.getBoundingClientRect();
      const before = (ev.clientY - rect.top) < rect.height / 2;
      const ids = list.map((x) => x.id).filter((id) => id !== fromId);
      const tIdx = ids.indexOf(acct.id);
      ids.splice(tIdx < 0 ? ids.length : (before ? tIdx : tIdx + 1), 0, fromId);
      try { localStorage.setItem(`aihub_acct_order_${selectedPlatform}`, JSON.stringify(ids)); } catch {}
      renderAccounts();
    });

    card.onclick = async (ev) => {
      const act = ev.target && ev.target.dataset && ev.target.dataset.act;
      const menu = card.querySelector('[data-role="menu"]');
      if (act === 'more') {
        ev.stopPropagation();
        const wasHidden = menu?.classList.contains('hidden');
        document.querySelectorAll('.acct-v2-menu').forEach((m) => m.classList.add('hidden'));
        if (wasHidden && menu) {
          menu.classList.remove('hidden');
          // Flip upward when there isn't enough room below inside the scrollable account list
          const host = card.closest('.account-list');
          if (host) {
            const hr = host.getBoundingClientRect();
            const cr = card.getBoundingClientRect();
            const mr = menu.getBoundingClientRect();
            const overflowBottom = mr.bottom > hr.bottom - 4;
            const roomAbove = cr.top - hr.top;
            menu.classList.toggle('up', overflowBottom && roomAbove > mr.height);
          }
        }
        return;
      }
      if (menu) menu.classList.add('hidden');
      if (act === 'avatar') {
        ev.stopPropagation();
        const inp = document.createElement('input');
        inp.type = 'file';
        inp.accept = 'image/*';
        inp.onchange = () => {
          const f = inp.files && inp.files[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = async () => {
            await window.musehub.updateAccount(acct.id, { avatar: String(reader.result || '') });
            await refreshState();
            showToast(`✅ 已更新 ${acct.name} 头像`);
          };
          reader.readAsDataURL(f);
        };
        inp.click();
        return;
      }
      if (act === 'edit') {
        ev.stopPropagation();
        openAccountModal(acct);
        return;
      }
      if (act === 'probe') {
        ev.stopPropagation();
        await runProbeIp(acct.id);
        return;
      }
      if (act === 'container') {
        ev.stopPropagation();
        await launchAccountContainer(acct);
        return;
      }
      if (act === 'split') {
        ev.stopPropagation();
        openInSplit(acct.id);
        return;
      }
      if (act === 'clear') {
        ev.stopPropagation();
        if (confirm(`确认清空「${acct.name}」的独立 Cookie 与本地缓存？不会影响其他账号。`)) {
          await window.musehub.clearAccountData(acct.id);
          const entry = webviews.get(acct.id);
          if (entry) entry.wv.reload();
          showToast(`已清空 ${acct.name} 缓存`);
        }
        return;
      }
      if (act === 'delete') {
        ev.stopPropagation();
        if (confirm(`确认彻底删除账号「${acct.name}」及其独立分区数据？此操作不可恢复。`)) {
          const entry = webviews.get(acct.id);
          if (entry) {
            try { entry.cell.remove(); } catch {}
            webviews.delete(acct.id);
          }
          readyWebviews.delete(acct.id);
          loadingWebviews.delete(acct.id);
          failedWebviews.delete(acct.id);
          if (activeAccountId === acct.id) activeAccountId = null;
          if (splitAccountId === acct.id) splitAccountId = null;
          await window.musehub.deleteAccount(acct.id);
          await refreshState();
          renderTopbar();
          applyStageLayout();
          showToast(`已删除账号 ${acct.name}`);
        }
        return;
      }
      if (act === 'toggle-video-cd') {
        ev.stopPropagation();
        const isCooling = typeof acct.videoCooldownUntil === 'number' && acct.videoCooldownUntil > Date.now();
        const nextCd = isCooling ? 0 : (Date.now() + 24 * 3600 * 1000);
        await window.musehub.updateAccount(acct.id, { videoCooldownUntil: nextCd });
        await refreshState();
        showToast(isCooling ? `✅ 已清除 ${acct.name} 的视频冷却标记` : `⏳ 已为 ${acct.name} 开启 24h 视频冷却倒计时`);
        return;
      }
      if (act === 'refresh-quota') {
        ev.stopPropagation();
        if (acct.platform !== 'muse' || typeof window.musehub?.fetchMuseQuotaDirect !== 'function') return;
        const pill = target;
        const oldTxt = pill.textContent;
        pill.textContent = '查询中...';
        try {
          const res = await window.musehub.fetchMuseQuotaDirect(acct.id);
          if (res?.ok) {
            autoQuotaRetryAfter.set(acct.id, Date.now() + 10 * 60 * 1000);
            showToast(`✅ ${acct.name}：${res.quotaPct || ''} ${res.remainText || ''}`);
            await refreshState();
          } else {
            pill.textContent = oldTxt;
            showToast(`⚠️ ${acct.name} 查询失败：${res?.error || '未登录或代理超时'}`);
          }
        } catch (err) {
          pill.textContent = oldTxt;
          showToast(`⚠️ ${acct.name} 查询异常：${err?.message || err}`);
        }
        return;
      }
      if (act === 'toggle-quota') {
        ev.stopPropagation();
        const next = acct.quotaStatus === '额度满' ? '正常' : '额度满';
        await window.musehub.updateAccount(acct.id, { quotaStatus: next });
        await refreshState();
        return;
      }
      activateAccount(acct.id);
    };
    box.appendChild(card);
  }
}

// ===== In-Cell Subpage Overlay (Keep Original Feed & Scroll Position Intact) =====
let _subpageIpcBound = false;
function bindSubpageIpcOnce() {
  if (_subpageIpcBound || typeof window.musehub?.onWebviewOpenSubpage !== 'function') return;
  _subpageIpcBound = true;
  window.musehub.onWebviewOpenSubpage(({ webContentsId, url }) => {
    if (!url || !/^https?:\/\//i.test(url)) return;
    for (const entry of webviews.values()) {
      try {
        const mainId = typeof entry.wv?.getWebContentsId === 'function' ? entry.wv.getWebContentsId() : -1;
        const subId = typeof entry.subWv?.getWebContentsId === 'function' ? entry.subWv.getWebContentsId() : -1;
        if (mainId === webContentsId || subId === webContentsId) {
          openCellSubpage(entry, url);
          return;
        }
      } catch {}
    }
  });
}

function closeCellSubpage(entry) {
  if (!entry) return;
  if (entry.subLayer) {
    try { entry.subLayer.remove(); } catch {}
    entry.subLayer = null;
    entry.subWv = null;
  }
  entry.cell?.classList.remove('has-subpage');
  const backPill = entry.cell?.querySelector('[data-act="tile-close-subpage"]');
  if (backPill) backPill.classList.add('hidden');
}

function openCellSubpage(entry, url) {
  if (!entry || !entry.cell || !url || !/^https?:\/\//i.test(url)) return;
  const now = Date.now();
  if (entry._lastSubUrl === url && now - (entry._lastSubTs || 0) < 450) return;
  entry._lastSubUrl = url;
  entry._lastSubTs = now;

  // If a subpage is already open, navigate inside it so we don't stack extra Chromium processes
  if (entry.subWv && entry.subLayer) {
    try { entry.subWv.loadURL(url); } catch {}
    return;
  }

  const layer = document.createElement('div');
  layer.className = 'wv-subpage-layer';

  const closeFloatBtn = document.createElement('button');
  closeFloatBtn.type = 'button';
  closeFloatBtn.className = 'wv-subpage-float-close';
  closeFloatBtn.title = '关闭子页面，回到原列表位置（Esc）';
  closeFloatBtn.textContent = '✕ 返回原页';
  closeFloatBtn.onclick = (ev) => {
    ev.stopPropagation();
    closeCellSubpage(entry);
  };

  const subWv = document.createElement('webview');
  subWv.setAttribute('partition', `persist:${entry.acct?.id || entry.cell.dataset.accountId}`);
  if (state && state.fpPreloadUrl) subWv.setAttribute('preload', state.fpPreloadUrl);
  subWv.setAttribute('src', url);
  subWv.setAttribute('allowpopups', 'true');

  subWv.addEventListener('dom-ready', () => {
    try {
      const z = typeof entry.zoom === 'number' ? entry.zoom : (entry.wv?.getZoomFactor ? entry.wv.getZoomFactor() : 1);
      if (z && z !== 1) subWv.setZoomFactor(z);
    } catch {}
    try {
      subWv.executeJavaScript(`(() => {
        if (window.__aihubSubHooked) return;
        window.__aihubSubHooked = true;
        const isOAuth = (u) => /accounts\\.google\\.com|\\/gsi\\/|appleid\\.apple\\.com|api\\.twitter\\.com\\/oauth|api\\.x\\.com\\/oauth|twitter\\.com\\/i\\/oauth|x\\.com\\/i\\/(?:oauth|flow)|facebook\\.com\\/.*oauth|login\\.microsoftonline\\.com|login\\.live\\.com|github\\.com\\/login\\/oauth|discord\\.com\\/(?:api\\/)?oauth2|auth0\\.com|clerk\\.|open\\.weixin\\.qq\\.com|oauth2|\\/oauth\\/|\\/sso\\/|\\/authorize\\b|\\/auth\\/(?:google|apple|github|login|callback)/i.test(String(u || ''));
        const resolveHttp = (u) => {
          try {
            const abs = new URL(String(u || ''), window.location.href).href;
            return /^https?:/i.test(abs) ? abs : '';
          } catch { return ''; }
        };
        document.addEventListener('click', (ev) => {
          const a = ev.target && ev.target.closest ? ev.target.closest('a[href]') : null;
          if (!a) return;
          const abs = resolveHttp(a.href || a.getAttribute('href'));
          const t = (a.getAttribute('target') || '').toLowerCase();
          if (abs && (t === '_blank' || t === '_new' || t === 'new') && !isOAuth(abs)) a.setAttribute('target', '_self');
        }, true);
        const origOpen = window.open;
        window.open = function(u, n, s) {
          const hasPopupSpecs = /\\b(width|height|popup)\\s*=/i.test(String(s || ''));
          const hasNamedPopup = Boolean(n && !/^(_blank|_self|_parent|_top|new)$/i.test(String(n)));
          const abs = u && u !== 'about:blank' ? resolveHttp(u) : '';
          if (isOAuth(abs) || hasPopupSpecs || hasNamedPopup) {
            return origOpen ? origOpen.call(window, u, n, s) : null;
          }
          if (abs) { window.location.href = abs; return null; }
          return origOpen ? origOpen.call(window, u, n, s) : null;
        };
      })();`).catch(() => {});
    } catch {}
  });

  layer.appendChild(closeFloatBtn);
  layer.appendChild(subWv);
  entry.cell.appendChild(layer);
  entry.subLayer = layer;
  entry.subWv = subWv;
  entry.cell.classList.add('has-subpage');
  const backPill = entry.cell.querySelector('[data-act="tile-close-subpage"]');
  if (backPill) backPill.classList.remove('hidden');
}

// ===== Persistent WebView Lifecycle (Zero Reparenting) =====
function ensureWebview(acct) {
  bindSubpageIpcOnce();
  let entry = webviews.get(acct.id);
  if (entry) return entry;

  const cell = document.createElement('div');
  cell.className = `wv-cell wv-hidden ${acct.isMaster ? 'is-master' : ''}`;
  cell.dataset.accountId = acct.id;

  const hdr = document.createElement('div');
  hdr.className = 'wv-cell-hdr';
  hdr.innerHTML = `
    <div class="wv-cell-hdr-left">
      <button type="button" class="mini-act wv-nav-btn" data-act="tile-back" title="返回上一页 / 关闭子页">←</button>
      <button type="button" class="mini-act wv-nav-btn" data-act="tile-home" title="回到该平台首页">🏠</button>
      <button type="button" class="mini-act wv-subpage-back-pill hidden" data-act="tile-close-subpage" title="关闭新打开的子页面，回到原列表">✕ 返回原页</button>
      <span class="dot dot-load" data-role="dot"></span>
      <span class="wv-cell-hdr-name" data-role="name">${escapeHtml(acct.name)}${acct.isMaster ? ' ★' : ''}</span>
      <span class="wv-cell-hdr-ip" data-role="ip">${escapeHtml(acct.lastIp || shortProxyLabel(acct.proxy))}</span>
    </div>
    <div class="wv-cell-hdr-btns">
      <div class="wv-zoom-ctrl" title="调整该窗口网页缩放比例">
        <button class="mini-act" data-act="tile-zoom-out">−</button>
        <span class="wv-zoom-val" data-role="zoom">100%</span>
        <button class="mini-act" data-act="tile-zoom-in">+</button>
      </div>
      <span class="mon-status-pill st-loading" data-role="status">加载中</span>
      <button class="mini-act" data-act="tile-reload" title="刷新">↻</button>
      <button class="mini-act" data-act="tile-float" title="转为可任意拖动缩放的自由浮窗">🪟 浮窗</button>
      <button class="mini-act" data-act="tile-focus" title="切到大屏查看该账号">放大</button>
      <button class="mini-act" data-act="tile-restore" title="退出平铺分屏，恢复单屏视图">↩ 恢复单屏</button>
    </div>
  `;

  hdr.onclick = (ev) => {
    const act = ev.target && ev.target.dataset && ev.target.dataset.act;
    if (act === 'tile-close-subpage') {
      ev.stopPropagation();
      closeCellSubpage(entry);
    } else if (act === 'tile-back') {
      ev.stopPropagation();
      if (entry.subWv) {
        try {
          if (entry.subWv.canGoBack()) { entry.subWv.goBack(); return; }
        } catch {}
        closeCellSubpage(entry);
      } else {
        try {
          if (entry.wv.canGoBack()) entry.wv.goBack();
          else showToast('已经在最前页');
        } catch {}
      }
    } else if (act === 'tile-home') {
      ev.stopPropagation();
      closeCellSubpage(entry);
      try { if (acct.url) entry.wv.loadURL(acct.url); } catch {}
    } else if (act === 'tile-reload') {
      ev.stopPropagation();
      if (entry.subWv) {
        try { entry.subWv.reload(); } catch {}
      } else {
        entry.wv.reload();
      }
    } else if (act === 'tile-zoom-out' || act === 'tile-zoom-in') {
      ev.stopPropagation();
      const cur = entry.zoom || 1;
      const next = Math.max(0.25, Math.min(1.5, Math.round((cur + (act === 'tile-zoom-in' ? 0.1 : -0.1)) * 10) / 10));
      entry.zoom = next;
      const lbl = hdr.querySelector('[data-role="zoom"]');
      if (lbl) lbl.textContent = `${Math.round(next * 100)}%`;
      try { entry.wv.setZoomFactor(next); } catch {}
      try { if (entry.subWv) entry.subWv.setZoomFactor(next); } catch {}
    } else if (act === 'tile-float') {
      ev.stopPropagation();
      if (typeof window.AIHUBStageDrag?.makeCellFloating === 'function') {
        window.AIHUBStageDrag.makeCellFloating(acct.id);
      }
    } else if (act === 'tile-focus') {
      ev.stopPropagation();
      viewMode = 'single';
      stopMonitorPolling();
      activateAccount(acct.id);
    } else if (act === 'tile-restore') {
      ev.stopPropagation();
      viewMode = 'single';
      if (typeof splitAccountIds !== 'undefined' && Array.isArray(splitAccountIds)) splitAccountIds = [];
      stopMonitorPolling();
      activateAccount(activeAccountId || acct.id);
    }
  };

  // Allow dragging tiled window header to swap positions in split-screen (disabled when floating!)
  hdr.draggable = true;
  hdr.addEventListener('dragstart', (ev) => {
    if (cell.classList.contains('wv-float-tile')) {
      ev.preventDefault();
      return;
    }
    ev.dataTransfer.setData('text/aihub-tile-swap', acct.id);
    ev.dataTransfer.effectAllowed = 'move';
    cell.classList.add('is-tile-dragging');
  });
  hdr.addEventListener('dragend', () => cell.classList.remove('is-tile-dragging'));
  cell.addEventListener('dragover', (ev) => {
    if (ev.dataTransfer.types.includes('text/aihub-tile-swap')) {
      ev.preventDefault();
      cell.classList.add('is-tile-drop-over');
    }
  });
  cell.addEventListener('dragleave', () => cell.classList.remove('is-tile-drop-over'));
  cell.addEventListener('drop', (ev) => {
    cell.classList.remove('is-tile-drop-over');
    const srcId = ev.dataTransfer.getData('text/aihub-tile-swap');
    if (!srcId || srcId === acct.id) return;
    ev.preventDefault();
    const srcEntry = webviews.get(srcId);
    if (!srcEntry || !srcEntry.cell || !cell.parentNode) return;
    // Swap DOM positions in webviewHost
    const parent = cell.parentNode;
    const srcNext = srcEntry.cell.nextSibling;
    const dstNext = cell.nextSibling;
    if (srcNext === cell) {
      parent.insertBefore(cell, srcEntry.cell);
    } else if (dstNext === srcEntry.cell) {
      parent.insertBefore(srcEntry.cell, cell);
    } else {
      parent.insertBefore(srcEntry.cell, dstNext);
      parent.insertBefore(cell, srcNext);
    }
    showToast(`已交换 ${srcEntry.acct?.name || ''} 与 ${acct.name} 的分屏位置`);
  });

  const wv = document.createElement('webview');
  wv.setAttribute('partition', `persist:${acct.id}`);
  if (state && state.fpPreloadUrl) {
    wv.setAttribute('preload', state.fpPreloadUrl);
  }
  wv.setAttribute('src', acct.url);
  wv.setAttribute('allowpopups', 'true');
  wv.dataset.accountId = acct.id;

  cell.appendChild(hdr);
  cell.appendChild(wv);
  $('webviewHost').appendChild(cell);

  entry = {
    acct,
    cell,
    wv,
    subLayer: null,
    subWv: null,
    hdrDot: hdr.querySelector('[data-role="dot"]'),
    hdrName: hdr.querySelector('[data-role="name"]'),
    hdrIp: hdr.querySelector('[data-role="ip"]'),
    hdrStatus: hdr.querySelector('[data-role="status"]'),
  };
  webviews.set(acct.id, entry);
  loadingWebviews.add(acct.id);

  // Mouse side-back button closes subpage or goes back cleanly
  cell.addEventListener('mouseup', (ev) => {
    if (ev.button === 3) {
      ev.preventDefault();
      if (entry.subWv) closeCellSubpage(entry);
      else { try { if (entry.wv.canGoBack()) entry.wv.goBack(); } catch {} }
    }
  });

  // Catch __AIHUB_SUBPAGE__ from dom-ready interceptor (works immediately on Ctrl+R even before main restart)
  wv.addEventListener('console-message', (ev) => {
    const msg = String(ev.message || '');
    if (msg.startsWith('__AIHUB_SUBPAGE__:')) {
      const targetUrl = msg.slice('__AIHUB_SUBPAGE__:'.length).trim();
      if (/^https?:\/\//i.test(targetUrl)) openCellSubpage(entry, targetUrl);
    }
  });

  wv.addEventListener('dom-ready', () => {
    readyWebviews.add(acct.id);
    failedWebviews.delete(acct.id);
    // Reset any stale Chromium-persisted zoom (e.g. old 25% float zoom) back to 100% in normal full/split view
    if (!cell.classList.contains('wv-float-tile')) {
      try { wv.setZoomFactor(entry.zoom || 1); } catch {}
    }
    // Intercept normal target="_blank" & window.open() links -> open inside in-cell subpage overlay (keeps feed scroll intact!)
    try {
      wv.executeJavaScript(`(() => {
        if (window.__aihubSameTabPatched) return;
        window.__aihubSameTabPatched = true;
        const isOAuth = (u) => /accounts\\.google\\.com|\\/gsi\\/|appleid\\.apple\\.com|api\\.twitter\\.com\\/oauth|api\\.x\\.com\\/oauth|twitter\\.com\\/i\\/oauth|x\\.com\\/i\\/(?:oauth|flow)|facebook\\.com\\/.*oauth|login\\.microsoftonline\\.com|login\\.live\\.com|github\\.com\\/login\\/oauth|discord\\.com\\/(?:api\\/)?oauth2|auth0\\.com|clerk\\.|open\\.weixin\\.qq\\.com|oauth2|\\/oauth\\/|\\/sso\\/|\\/authorize\\b|\\/auth\\/(?:google|apple|github|login|callback)/i.test(String(u || ''));
        const resolveHttp = (u) => {
          try {
            const abs = new URL(String(u || ''), window.location.href).href;
            return /^https?:/i.test(abs) ? abs : '';
          } catch { return ''; }
        };
        const emitSubpage = (rawUrl) => {
          const abs = resolveHttp(rawUrl);
          if (!abs || isOAuth(abs)) return false;
          console.log('__AIHUB_SUBPAGE__:' + abs);
          return true;
        };
        document.addEventListener('click', (ev) => {
          const path = typeof ev.composedPath === 'function' ? ev.composedPath() : [];
          const a = path.find((n) => n && n.tagName === 'A' && (n.href || (n.getAttribute && n.getAttribute('href'))))
            || (ev.target && ev.target.closest ? ev.target.closest('a[href]') : null);
          if (!a) return;
          const t = (a.getAttribute('target') || '').toLowerCase();
          if (t === '_blank' || t === '_new' || t === 'new') {
            if (emitSubpage(a.href || a.getAttribute('href'))) {
              ev.preventDefault();
              ev.stopPropagation();
            }
          }
        }, true);
        const origOpen = window.open;
        window.open = function(url, name, specs) {
          const sUrl = String(url || '').trim();
          const hasPopupSpecs = /\\b(width|height|popup)\\s*=/i.test(String(specs || ''));
          const hasNamedPopup = Boolean(name && !/^(_blank|_self|_parent|_top|new)$/i.test(String(name)));
          // Always let native OAuth / popup windows open directly so window.opener & account session stay intact!
          if (isOAuth(sUrl) || hasPopupSpecs || hasNamedPopup) {
            return origOpen ? origOpen.call(window, url, name, specs) : null;
          }
          if (sUrl && sUrl !== 'about:blank') {
            if (emitSubpage(sUrl)) return null;
            return origOpen ? origOpen.call(window, url, name, specs) : null;
          }
          // Handle blank window.open('', '_blank') followed by w.location.href = '...' (used by B站/小红书/抖音)
          let _loc = '';
          const routeBlankNav = (v) => {
            _loc = String(v || '');
            if (!emitSubpage(_loc) && _loc && origOpen) {
              origOpen.call(window, _loc, name, specs);
            }
          };
          const locProxy = {
            get href() { return _loc; },
            set href(v) { routeBlankNav(v); },
            assign(v) { routeBlankNav(v); },
            replace(v) { routeBlankNav(v); },
          };
          return {
            closed: false,
            close() { this.closed = true; },
            focus() {},
            get location() { return locProxy; },
            set location(v) { routeBlankNav(v); },
          };
        };
      })();`).catch(() => {});
    } catch {}
    const list = readyWaiters.get(acct.id);
    if (list && list.length) {
      readyWaiters.delete(acct.id);
      list.forEach((fn) => fn());
    }
    if (acct.id === activeAccountId) updateActiveIndicators();
    if (viewMode === 'hub-cards' || viewMode === 'hub-wall') {
      inspectAccountStatus(acct.id).then(() => {
        if (viewMode === 'hub-cards') renderMonitorPane();
        updateWallTileHeaders();
      });
    }
  });

  wv.addEventListener('did-start-loading', () => {
    loadingWebviews.add(acct.id);
    failedWebviews.delete(acct.id);
    if (acct.id === activeAccountId) updateActiveIndicators();
    updateWallTileHeaders();
  });

  wv.addEventListener('did-stop-loading', () => {
    loadingWebviews.delete(acct.id);
    if (acct.id === activeAccountId) updateActiveIndicators();
    updateWallTileHeaders();
  });

  wv.addEventListener('did-fail-load', (ev) => {
    // Ignore ERR_ABORTED (-3) caused by normal SPA redirects
    if (ev.errorCode === -3 || !ev.isMainFrame) return;
    loadingWebviews.delete(acct.id);
    failedWebviews.set(acct.id, {
      errorCode: ev.errorCode,
      errorDescription: ev.errorDescription || '网络连接失败',
    });
    if (acct.id === activeAccountId) updateActiveIndicators();
    if (viewMode === 'hub-cards') renderMonitorPane();
    updateWallTileHeaders();
  });

  const onNav = () => {
    if (acct.id === activeAccountId) renderTopbar();
  };
  wv.addEventListener('did-navigate', onNav);
  wv.addEventListener('did-navigate-in-page', onNav);
  wv.addEventListener('page-title-updated', onNav);

  return entry;
}

function waitForWebviewReady(accountId, timeoutMs = 10000) {
  if (readyWebviews.has(accountId)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(readyWebviews.has(accountId)), timeoutMs);
    const list = readyWaiters.get(accountId) || [];
    list.push(() => {
      clearTimeout(timer);
      resolve(true);
    });
    readyWaiters.set(accountId, list);
  });
}

function updateActiveIndicators() {
  const loadBar = $('loadBar');
  const errBanner = $('errorBanner');
  if (!activeAccountId || viewMode === 'hub-wall') {
    loadBar.classList.add('hidden');
    errBanner.classList.add('hidden');
    return;
  }
  if (loadingWebviews.has(activeAccountId)) loadBar.classList.remove('hidden');
  else loadBar.classList.add('hidden');

  const fail = failedWebviews.get(activeAccountId);
  if (fail) {
    const acct = getAccount(activeAccountId);
    $('errorBannerText').textContent = `⚠️ 「${acct ? acct.name : ''}」加载失败 (${fail.errorDescription}, code ${fail.errorCode}) — 请检查 Clash 对应节点是否连通`;
    errBanner.classList.remove('hidden');
  } else {
    errBanner.classList.add('hidden');
  }
}

// ===== Stage Layout Controller (Multi-Screen 1/2/4/6/8, 0 WebView Reloads) =====
let wallSlots = 6;

function getWallAccounts(slots = wallSlots) {
  const muse = getMuseAccounts();
  if (muse.length >= slots) return muse.slice(0, slots);
  const rest = (state?.accounts || []).filter((a) => !muse.some((m) => m.id === a.id) && a.platform !== 'local_ai');
  return [...muse, ...rest].slice(0, slots);
}

function enterMultiWall(slots) {
  if (viewMode === 'hub-wall' && wallSlots === slots) {
    viewMode = 'single';
    applyStageLayout();
    return;
  }
  wallSlots = slots;
  const targets = getWallAccounts(slots);
  targets.forEach((a) => ensureWebview(a));
  viewMode = 'hub-wall';
  const titleEl = document.querySelector('#wallControlBar .wall-title');
  if (titleEl) titleEl.textContent = `📺 ${slots} 屏实时画面墙（同屏运作监控 · 0 重载切换）`;
  applyStageLayout();
}

function applyStageLayout() {
  const grid = $('stageGrid');
  const host = $('webviewHost');
  const mon = $('monitorPane');
  const monResizer = $('resizerMonitor');
  const splitResizer = $('resizerSplit');
  const wallBar = $('wallControlBar');
  const splitHdr = $('splitFloatHdr');
  const btnHub = $('btnToggleMasterHub');
  const btnSplit = $('btnToggleSplit');

  grid.classList.toggle('master-hub', viewMode === 'hub-cards');
  host.classList.toggle('split-grid', viewMode === 'split');
  host.classList.toggle('wall-grid', viewMode === 'hub-wall');
  host.classList.toggle('wall-4', viewMode === 'hub-wall' && wallSlots === 4);
  host.classList.toggle('wall-6', viewMode === 'hub-wall' && wallSlots === 6);
  host.classList.toggle('wall-8', viewMode === 'hub-wall' && wallSlots === 8);

  mon.classList.toggle('hidden', viewMode !== 'hub-cards');
  monResizer.classList.toggle('hidden', viewMode !== 'hub-cards');
  splitResizer.classList.toggle('hidden', viewMode !== 'split');
  wallBar.classList.toggle('hidden', viewMode !== 'hub-wall');
  splitHdr.classList.toggle('hidden', viewMode !== 'split');

  btnHub.classList.toggle('active', viewMode === 'hub-cards' || viewMode === 'hub-wall');
  const isMulti = viewMode === 'split' || viewMode === 'hub-wall';
  btnSplit.classList.toggle('btn-primary', isMulti);
  btnSplit.classList.toggle('btn-ghost', !isMulti);
  const curScreenMode = viewMode === 'split' ? '2' : (viewMode === 'hub-wall' ? String(wallSlots) : '1');
  btnSplit.textContent = isMulti ? `◫ ${curScreenMode}屏 ▾` : '◫ 多屏 ▾';
  document.querySelectorAll('#multiScreenMenu .ms-opt').forEach((opt) => {
    opt.classList.toggle('active', opt.dataset.mode === curScreenMode);
  });

  const museIds = new Set(getWallAccounts(wallSlots).map((a) => a.id));

  for (const [id, entry] of webviews.entries()) {
    // Keep pinned floating mini-windows alive and visible when switching background accounts
    if (entry.cell.classList.contains('wv-float-tile')) continue;
    const acct = getAccount(id);
    const isMaster = Boolean(acct && acct.isMaster);
    entry.cell.className = `wv-cell ${isMaster ? 'is-master' : ''}`;

    if (viewMode === 'hub-wall') {
      if (museIds.has(id)) {
        entry.cell.classList.add('wv-wall-tile');
      } else {
        entry.cell.classList.add('wv-hidden');
      }
    } else if (viewMode === 'split') {
      if (id === activeAccountId) entry.cell.classList.add('wv-split-left');
      else if (id === splitAccountId) entry.cell.classList.add('wv-split-right');
      else entry.cell.classList.add('wv-hidden');
    } else {
      // 'single' or 'hub-cards'
      if (id === activeAccountId) {
        entry.cell.classList.add('wv-visible');
        try { entry.wv.setZoomFactor(entry.zoom || 1); } catch {}
      } else {
        entry.cell.classList.add('wv-hidden');
      }
    }
  }

  if (activeAccountId || viewMode === 'hub-wall') {
    $('emptyHint').classList.add('hidden');
  } else {
    $('emptyHint').classList.remove('hidden');
  }

  updateActiveIndicators();
  renderTopbar();
}

function recordRecentAccount(accountId) {
  try {
    const key = 'aihub_recent_accts_v1';
    const arr = JSON.parse(localStorage.getItem(key) || '[]');
    const next = [{ id: accountId, ts: Date.now() }, ...(Array.isArray(arr) ? arr : []).filter((x) => x && x.id !== accountId)].slice(0, 6);
    localStorage.setItem(key, JSON.stringify(next));
  } catch {}
}

function renderRecentStrip() {
  const box = $('sideRecentStrip');
  if (!box) return;
  let arr = [];
  try { arr = JSON.parse(localStorage.getItem('aihub_recent_accts_v1') || '[]'); } catch {}
  const items = (Array.isArray(arr) ? arr : [])
    .map((x) => ({ acct: getAccount(x.id), ts: x.ts || Date.now() }))
    .filter((x) => x.acct)
    .slice(0, 6);
  if (!items.length) {
    box.classList.add('hidden');
    box.innerHTML = '';
    return;
  }
  const fmtAgo = (ts) => {
    const s = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (s < 45) return '刚刚';
    if (s < 3600) return `${Math.floor(s / 60)}分钟前`;
    return `${Math.floor(s / 3600)}小时前`;
  };
  const isCollapsed = localStorage.getItem('aihub_recent_collapsed_v1') === '1';
  const savedH = Number(localStorage.getItem('aihub_recent_h_v1')) || 120;
  box.classList.remove('hidden');
  box.classList.toggle('is-collapsed', isCollapsed);
  box.innerHTML = `
    <div class="side-recent-hdr" id="sideRecentHdr" title="点击收起/展开最近打开">
      <span>最近打开</span>
      <div class="side-recent-hdr-right">
        <span>${items.length} 个</span>
        <span class="side-recent-chevron">${isCollapsed ? '▸' : '▾'}</span>
      </div>
    </div>
    <div class="side-recent-list" id="sideRecentList" style="height:${Math.max(44, Math.min(340, savedH))}px">
      ${items.map((x) => `
        <div class="side-recent-item" data-recent-id="${escapeHtml(x.acct.id)}">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(x.acct.name)}</span>
          <span class="side-recent-time">${fmtAgo(x.ts)}</span>
        </div>
      `).join('')}
    </div>
    <div class="side-recent-resizer" id="sideRecentResizer" title="上下拖动调整「最近打开」框高度"></div>
  `;
  box.querySelector('#sideRecentHdr')?.addEventListener('click', () => {
    const next = localStorage.getItem('aihub_recent_collapsed_v1') === '1' ? '0' : '1';
    localStorage.setItem('aihub_recent_collapsed_v1', next);
    renderRecentStrip();
  });
  box.querySelectorAll('[data-recent-id]').forEach((el) => {
    el.onclick = () => activateAccount(el.dataset.recentId);
  });
  const resizer = box.querySelector('#sideRecentResizer');
  const listEl = box.querySelector('#sideRecentList');
  if (resizer && listEl) {
    resizer.addEventListener('mousedown', (ev) => {
      ev.preventDefault();
      const sy = ev.clientY;
      const sh = listEl.getBoundingClientRect().height;
      const onMove = (e) => {
        const nh = Math.max(44, Math.min(340, Math.round(sh + (e.clientY - sy))));
        listEl.style.height = `${nh}px`;
      };
      const onUp = () => {
        localStorage.setItem('aihub_recent_h_v1', String(Math.round(listEl.getBoundingClientRect().height)));
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }
}

function activateAccount(accountId) {
  const acct = getAccount(accountId);
  if (!acct) return;
  recordRecentAccount(accountId);
  if (viewMode === 'hub-wall') {
    viewMode = 'single';
    stopMonitorPolling();
  }
  if (viewMode === 'split' && splitAccountId === accountId) {
    splitAccountId = null;
    viewMode = 'single';
  }
  activeAccountId = accountId;
  selectedPlatform = acct.platform;

  ensureWebview(acct);
  applyStageLayout();
  renderRail();
  renderAccounts();
  renderRecentStrip();
}

function openInSplit(accountId) {
  const acct = getAccount(accountId);
  if (!acct) return;
  if (accountId === activeAccountId) {
    showToast('该账号已在主屏显示，请选择另一个账号做右屏对比');
    return;
  }
  stopMonitorPolling();
  viewMode = 'split';
  splitAccountId = accountId;
  if (!activeAccountId && state.accounts.length) {
    activeAccountId = state.accounts.find((a) => a.id !== accountId)?.id || accountId;
    ensureWebview(getAccount(activeAccountId));
  }
  ensureWebview(acct);
  applyStageLayout();
  renderSplitSelect();
}

function closeSplit() {
  splitAccountId = null;
  if (viewMode === 'split') viewMode = 'single';
  applyStageLayout();
}

function renderSplitSelect() {
  const sel = $('splitAccountSelect');
  sel.innerHTML = '';
  for (const a of state.accounts) {
    const opt = document.createElement('option');
    opt.value = a.id;
    opt.textContent = `[${getPlatformMeta(a.platform).name}] ${a.name}`;
    if (a.id === splitAccountId) opt.selected = true;
    sel.appendChild(opt);
  }
}

function renderTopbar() {
  const acct = activeAccountId ? getAccount(activeAccountId) : null;
  if (!acct) {
    $('activeName').textContent = '未选择账号';
    $('activeProxyBadge').textContent = '系统代理';
    $('activeProxyBadge').className = 'badge badge-muted';
    $('activeIpBadge').textContent = 'IP 未测';
    $('activeIpBadge').className = 'badge badge-ip';
    $('activeUrlText').textContent = '';
    return;
  }
  $('activeName').textContent = acct.isMaster ? `${acct.name} ★` : acct.name;
  const isAiAgent = acct.platform === 'muse';
  if ($('btnBack')) $('btnBack').classList.toggle('hidden', isAiAgent);
  if ($('btnForward')) $('btnForward').classList.toggle('hidden', isAiAgent);
  if ($('museConnModeSeg')) $('museConnModeSeg').classList.toggle('hidden', !isAiAgent);
  if (typeof window.__syncProtocolPane === 'function') window.__syncProtocolPane(acct);
  const tzToRegTop = { 'Asia/Shanghai': 'CN', 'America/Los_Angeles': 'US', 'America/New_York': 'US', 'Asia/Tokyo': 'JP', 'Asia/Singapore': 'SG', 'Europe/London': 'GB' };
  const topReg = acct.lastRegion || tzToRegTop[acct.fingerprint?.timezone] || (acct.proxy ? '独立代理' : '系统代理');
  const topMs = typeof acct.lastLatencyMs === 'number' ? `${acct.lastLatencyMs}ms` : '未测';
  if (acct.platform === 'muse') {
    const qPct = acct.quotaPct || '可用 100%';
    const qRem = acct.quotaRemainText ? ` · ${acct.quotaRemainText}` : '';
    const qReset = acct.quotaResetText ? ` · ${acct.quotaResetText}` : '';
    $('activeProxyBadge').textContent = `${qPct}${qRem}${qReset}`;
    $('activeProxyBadge').className = 'badge badge-ok';
  } else {
    $('activeProxyBadge').textContent = acct.proxy ? '独立代理' : '系统默认';
    $('activeProxyBadge').className = acct.proxy ? 'badge badge-ok' : 'badge badge-muted';
  }

  const collidingIps = getCollidingIpSet(acct.platform);
  const isCollision = acct.lastIp && collidingIps.has(acct.lastIp);
  $('activeIpBadge').textContent = isCollision ? `⚠ 撞IP · ${topReg} · ${topMs}` : `${topReg} · ${topMs}`;
  $('activeIpBadge').className = isCollision ? 'badge badge-warn' : 'badge badge-ip';

  let curUrl = acct.url;
  const entry = webviews.get(acct.id);
  if (entry && readyWebviews.has(acct.id)) {
    try { curUrl = entry.wv.getURL() || acct.url; } catch {}
  }
  $('activeUrlText').textContent = curUrl;
  $('activeUrlText').title = curUrl;
}

// ===== IP Probing (Single & Batch with Collision Detection) =====
async function runProbeIp(accountId) {
  const acct = getAccount(accountId);
  if (!acct) return;
  showToast(`正在通过 ${acct.name} 专属分区探测出口 IP...`);
  const res = await window.musehub.probeAccountIp(accountId);
  if (res.ok) {
    showToast(`${acct.name} 出口 IP: ${res.ip}`);
    await refreshState();
  } else {
    showToast(`${acct.name} 探测失败: ${res.error}`);
  }
}

async function runProbeAllIps(platform = '') {
  const targetPlat = platform || (selectedPlatform === 'desktop' ? 'muse' : selectedPlatform);
  const platName = getPlatformMeta(targetPlat).name;
  showToast(`正在并发探测 ${platName} 全部账号出口 IP...`);
  const res = await window.musehub.probeAllIps(targetPlat);
  await refreshState();
  const okCnt = (res.results || []).filter((r) => r.ok).length;
  const total = (res.results || []).length;
  const ipRule = typeof window.AIHUBGetIpAlertRule === 'function' ? window.AIHUBGetIpAlertRule() : { enabled: true, maxPerIp: 3 };
  const realCollisions = ipRule.enabled
    ? (res.collisions || []).filter((c) => Array.isArray(c.accounts) && c.accounts.length > ipRule.maxPerIp)
    : [];
  if (realCollisions.length) {
    const colTxt = realCollisions.map((c) => `${c.ip} (${c.accounts.join(' / ')})`).join('；');
    showToast(`⚠️ 发现撞 IP（超过 ${ipRule.maxPerIp} 个号共用）！${colTxt}`);
  } else {
    showToast(`✅ ${platName} 测 IP 完成：${okCnt}/${total} 连通，无异常撞 IP`);
  }
}

// ===== Master Hub Mode & 5-Muse Live Monitoring =====
function enterMasterHub(mode = 'hub-cards') {
  const master = getMasterMuse();
  if (!master) {
    showToast('当前没有 Muse 账号，请先添加');
    return;
  }
  selectedPlatform = 'muse';
  activeAccountId = master.id;
  splitAccountId = null;
  viewMode = mode;

  ensureWebview(master);
  if (mode === 'hub-wall') {
    // Ensure up to 6 Muse webviews are mounted for the 2x3 live wall
    getMuseAccounts().slice(0, 6).forEach((a) => ensureWebview(a));
  }

  applyStageLayout();
  renderRail();
  renderAccounts();
  if (mode === 'hub-cards') renderMonitorPane();
  startMonitorPolling();
  pollAllMusesOnce();
}

function exitMasterHub() {
  stopMonitorPolling();
  viewMode = 'single';
  applyStageLayout();
}

function startMonitorPolling() {
  stopMonitorPolling();
  monitorTimer = setInterval(() => {
    if (viewMode === 'hub-cards' || viewMode === 'hub-wall') {
      pollAllMusesOnce();
    }
  }, 3000);
}

function stopMonitorPolling() {
  if (monitorTimer) {
    clearInterval(monitorTimer);
    monitorTimer = null;
  }
}

async function runStaggeredWarmup(targets) {
  if (!targets.length) return showToast('请先选择要预热的 Muse 账号');
  showToast(`⚡ 开始错峰预热 ${targets.length} 个账号（每批 2 个，避免卡顿）...`);
  const batchSize = 2;
  let done = 0;
  for (let i = 0; i < targets.length; i += batchSize) {
    const slice = targets.slice(i, i + batchSize);
    slice.forEach((a) => ensureWebview(a));
    applyStageLayout();
    done += slice.length;
    showToast(`⚡ 正在预热 ${done}/${targets.length} 个 Muse...`);
    if (i + batchSize < targets.length) {
      await new Promise((r) => setTimeout(r, 900));
    }
  }
  showToast(`✅ 已完成 ${targets.length} 个 Muse 预热`);
  setTimeout(pollAllMusesOnce, 1200);
}

function warmupSubMuses() {
  const subs = getSubMuses().sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true }));
  if (!subs.length) return showToast('没有可预热的副号');

  let modal = document.getElementById('modalSmartWarmup');
  if (modal) modal.remove();
  modal = document.createElement('div');
  modal.id = 'modalSmartWarmup';
  modal.style.cssText = 'position:fixed;right:28px;top:92px;z-index:9999;width:440px;height:420px;min-width:340px;min-height:260px;max-width:92vw;max-height:84vh;resize:both;overflow:hidden;border-radius:16px;background:var(--surface,#fff);color:var(--text,#0f172a);border:1px solid var(--border,rgba(148,163,184,0.32));box-shadow:0 22px 56px rgba(15,23,42,0.24);display:flex;flex-direction:column;';

  const selected = new Set(subs.filter((a) => !webviews.has(a.id)).slice(0, 5).map((a) => a.id));
  let wuScale = 1;
  const render = () => {
    const onlineCnt = subs.filter((a) => webviews.has(a.id)).length;
    modal.innerHTML = `
      <div id="wuDragHdr" style="display:flex;align-items:center;justify-content:space-between;padding:11px 14px;border-bottom:1px solid var(--border,rgba(148,163,184,0.22));background:var(--surface-2,rgba(148,163,184,0.08));cursor:grab;user-select:none;flex-shrink:0;">
        <div style="display:flex;align-items:center;gap:8px;min-width:0;">
          <strong style="font-size:13.5px;white-space:nowrap;">⚡ 选择预热 Muse</strong>
          <span id="wuBadge" class="wb-badge info" style="font-size:11px;white-space:nowrap;">在线 ${onlineCnt}/${subs.length} · 已选 ${selected.size}</span>
        </div>
        <button type="button" id="wuClose" class="icon-btn" style="width:26px;height:26px;">✕</button>
      </div>
      <div style="padding:8px 12px;display:flex;gap:5px;flex-wrap:wrap;border-bottom:1px solid var(--border,rgba(148,163,184,0.16));flex-shrink:0;">
        ${[5, 10, 20, 40].map((n) => `<button type="button" class="wb-chip" style="font-size:11px;padding:3px 8px;" data-wu-pick="${n}">前 ${n} 个</button>`).join('')}
        <button type="button" class="wb-chip" style="font-size:11px;padding:3px 8px;" data-wu-pick="unopened">仅未开</button>
        <button type="button" class="wb-chip" style="font-size:11px;padding:3px 8px;" data-wu-pick="all">全选</button>
        <button type="button" class="wb-chip" style="font-size:11px;padding:3px 8px;" data-wu-pick="none">清空</button>
      </div>
      <div id="wuScrollGrid" style="flex:1;min-height:0;overflow-y:auto;padding:10px 12px;display:grid;grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:6px;align-content:start;">
        ${subs.map((a) => {
          const on = webviews.has(a.id);
          return `<label style="display:flex;align-items:center;gap:5px;padding:6px 8px;border-radius:9px;border:1px solid var(--border,rgba(148,163,184,0.25));cursor:pointer;font-size:12px;background:${selected.has(a.id) ? 'rgba(37,99,235,0.09)' : 'transparent'};">
            <input type="checkbox" data-wu-chk="${escapeHtml(a.id)}" ${selected.has(a.id) ? 'checked' : ''} />
            <span class="dot ${on ? 'dot-ok' : 'dot-idle'}"></span>
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(a.name)}</span>
          </label>`;
        }).join('')}
      </div>
      <div style="display:flex;align-items:center;justify-content:space-between;padding:9px 12px;border-top:1px solid var(--border,rgba(148,163,184,0.22));flex-shrink:0;gap:8px;">
        <span style="font-size:11px;color:var(--text-dim,#64748b);">滚轮滚动 · Ctrl+滚轮缩放 · 拖顶栏移动</span>
        <div style="display:flex;gap:6px;">
          <button type="button" id="wuCancel" class="btn-ghost btn-xs">取消</button>
          <button type="button" id="wuStart" class="btn-primary btn-xs">⚡ 预热 (${selected.size})</button>
        </div>
      </div>
    `;
    modal.querySelector('#wuClose')?.addEventListener('click', () => modal.remove());
    modal.querySelector('#wuCancel')?.addEventListener('click', () => modal.remove());
    // Ctrl + Wheel zoom floating panel
    modal.addEventListener('wheel', (ev) => {
      if (!ev.ctrlKey) return;
      ev.preventDefault();
      wuScale = Math.max(0.75, Math.min(1.3, wuScale + (ev.deltaY < 0 ? 0.05 : -0.05)));
      modal.style.transform = `scale(${wuScale.toFixed(2)})`;
      modal.style.transformOrigin = 'top right';
    }, { passive: false });
    // Drag header to move
    const hdr = modal.querySelector('#wuDragHdr');
    hdr?.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 || ev.target.closest('button')) return;
      ev.preventDefault();
      try { hdr.setPointerCapture(ev.pointerId); } catch {}
      const r = modal.getBoundingClientRect();
      modal.style.right = 'auto';
      modal.style.left = `${r.left}px`;
      modal.style.top = `${r.top}px`;
      const sx = ev.clientX, sy = ev.clientY, ox = r.left, oy = r.top;
      const onMove = (e) => {
        modal.style.left = `${Math.max(8, ox + (e.clientX - sx))}px`;
        modal.style.top = `${Math.max(8, oy + (e.clientY - sy))}px`;
      };
      const onUp = () => {
        try { hdr.releasePointerCapture(ev.pointerId); } catch {}
        hdr.removeEventListener('pointermove', onMove);
        hdr.removeEventListener('pointerup', onUp);
        hdr.removeEventListener('pointercancel', onUp);
      };
      hdr.addEventListener('pointermove', onMove);
      hdr.addEventListener('pointerup', onUp);
      hdr.addEventListener('pointercancel', onUp);
    });
    modal.querySelectorAll('[data-wu-pick]').forEach((btn) => btn.addEventListener('click', () => {
      const k = btn.dataset.wuPick;
      selected.clear();
      if (k === 'all') subs.forEach((a) => selected.add(a.id));
      else if (k === 'unopened') subs.filter((a) => !webviews.has(a.id)).forEach((a) => selected.add(a.id));
      else if (k !== 'none') {
        const n = Number(k) || 5;
        const pool = subs.filter((a) => !webviews.has(a.id));
        (pool.length >= n ? pool : subs).slice(0, n).forEach((a) => selected.add(a.id));
      }
      render();
    }));
    modal.querySelectorAll('[data-wu-chk]').forEach((chk) => chk.addEventListener('change', () => {
      if (chk.checked) selected.add(chk.dataset.wuChk);
      else selected.delete(chk.dataset.wuChk);
      const startBtn = modal.querySelector('#wuStart');
      if (startBtn) startBtn.textContent = `⚡ 预热 (${selected.size})`;
      const badge = modal.querySelector('#wuBadge');
      if (badge) badge.textContent = `在线 ${onlineCnt}/${subs.length} · 已选 ${selected.size}`;
    }));
    modal.querySelector('#wuStart')?.addEventListener('click', () => {
      const targets = subs.filter((a) => selected.has(a.id));
      modal.remove();
      runStaggeredWarmup(targets);
    });
  };
  document.body.appendChild(modal);
  render();
}

// Read-only DOM inspector for live status & latest reply extraction
async function inspectAccountStatus(accountId) {
  const acct = getAccount(accountId);
  if (!acct) return null;

  const entry = webviews.get(accountId);
  const fail = failedWebviews.get(accountId);
  const base = {
    id: acct.id,
    name: acct.name,
    platform: acct.platform,
    isMaster: Boolean(acct.isMaster),
    proxy: acct.proxy ? shortProxyLabel(acct.proxy) : 'system',
    lastIp: acct.lastIp || '',
    quotaStatus: acct.quotaStatus || '正常',
    mounted: Boolean(entry),
    ready: readyWebviews.has(accountId),
    loading: loadingWebviews.has(accountId),
    loadError: fail || null,
    url: acct.url,
    title: '',
    isGenerating: false,
    hasInputBox: false,
    latestPreview: '',
    latestReply: '',
    latestLength: 0,
    updatedAt: Date.now(),
  };

  if (!entry) {
    const snap = { ...base, status: 'unloaded', statusLabel: '未启动' };
    liveStatusMap.set(accountId, snap);
    return snap;
  }
  if (fail) {
    const snap = { ...base, status: 'error', statusLabel: '连接异常', latestPreview: `${fail.errorDescription} (${fail.errorCode})` };
    liveStatusMap.set(accountId, snap);
    return snap;
  }
  if (!readyWebviews.has(accountId) || loadingWebviews.has(accountId)) {
    const snap = { ...base, status: 'loading', statusLabel: '加载中' };
    liveStatusMap.set(accountId, snap);
    return snap;
  }

  const probeScript = `
    (function() {
      try {
        const isVis = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          if (r.width < 2 || r.height < 2) return false;
          const s = window.getComputedStyle(el);
          return s.display !== 'none' && s.visibility !== 'hidden' && parseFloat(s.opacity) > 0.05;
        };

        // 1. Detect active generation / rendering state
        let isGenerating = false;
        const stopSels = [
          'button[aria-label*="Stop" i]',
          'button[aria-label*="停止"]',
          'button[data-testid*="stop" i]',
          '[aria-busy="true"]',
          'progress',
          '[role="progressbar"]'
        ];
        for (const sel of stopSels) {
          if (Array.from(document.querySelectorAll(sel)).some(isVis)) {
            isGenerating = true;
            break;
          }
        }
        if (!isGenerating) {
          const btns = Array.from(document.querySelectorAll('button')).filter(isVis);
          for (const b of btns) {
            const t = (b.innerText || '').trim();
            if (/^(stop|stop generating|cancel|停止|停止生成|取消生成|生成中|处理中|rendering|generating)/i.test(t)) {
              isGenerating = true;
              break;
            }
          }
        }

        // 2. Detect input box presence
        const inputSels = [
          'textarea:not([disabled]):not([readonly])',
          'div[contenteditable="true"][role="textbox"]',
          'div[contenteditable="true"].ProseMirror',
          'div[contenteditable="true"]'
        ];
        const hasInputBox = inputSels.some((sel) =>
          Array.from(document.querySelectorAll(sel)).some((el) => {
            const r = el.getBoundingClientRect();
            return r.width > 60 && r.height > 16;
          })
        );

        // 3. Extract last ~8 message blocks + video count for deep video patrol
        const msgSels = [
          '[data-message-author-role="assistant"]',
          '[data-testid*="assistant" i]',
          '.markdown',
          '.prose',
          'article',
          '[role="article"]',
          '[class*="message" i]',
          '[class*="response" i]'
        ];
        let latestReply = '';
        let recentBlocks = [];
        for (const sel of msgSels) {
          const nodes = Array.from(document.querySelectorAll(sel)).filter((el) => {
            if (!isVis(el)) return false;
            if (el.closest('nav, aside, header, footer')) return false;
            const txt = (el.innerText || '').trim();
            return txt.length >= 6;
          });
          if (nodes.length) {
            const tail = nodes.slice(-8);
            recentBlocks = tail.map((n) => (n.innerText || '').trim());
            latestReply = recentBlocks[recentBlocks.length - 1] || '';
            break;
          }
        }
        if (!latestReply) {
          const root = document.querySelector('main') || document.body;
          const raw = ((root && root.innerText) || '').trim();
          const lines = raw.split(/\\n+/).map((x) => x.trim()).filter((x) => x.length >= 6);
          latestReply = lines.slice(-6).join('\\n');
          if (latestReply) recentBlocks = [lines.slice(-24).join('\\n')];
        }

        const videoCount = document.querySelectorAll('video').length;
        const clean = latestReply.replace(/\\n{3,}/g, '\\n\\n').slice(-2000);
        const recentCombined = recentBlocks.join('\\n---\\n').slice(-5500);
        return {
          ok: true,
          url: location.href,
          title: document.title || '',
          isGenerating,
          hasInputBox,
          videoCount,
          latestReply: clean,
          recentText: recentCombined,
          latestLength: clean.length
        };
      } catch (e) {
        return { ok: false, error: e.message || String(e) };
      }
    })();
  `;

  try {
    const info = await entry.wv.executeJavaScript(probeScript, true);
    if (info && info.ok) {
      const prevLen = lastTextLenMap.get(accountId);
      const isGrowing = typeof prevLen === 'number' && info.latestLength > prevLen + 4;
      lastTextLenMap.set(accountId, info.latestLength);

      const busy = Boolean(info.isGenerating || isGrowing);
      const recentTxt = info.recentText || info.latestReply || '';
      const latestTxt = info.latestReply || '';
      // Master Muse recommends/summarizes lists for peers; never treat Master's text as its own active video list
      const detectedVideos = acct.isMaster ? [] : extractVideosFromText(latestTxt, busy);
      const phaseInfo = classifyVideoPhase({
        busy,
        hasInputBox: Boolean(info.hasInputBox),
        videoCount: info.videoCount || 0,
        latestTxt,
        recentTxt,
      });

      const snap = {
        ...base,
        url: info.url || acct.url,
        title: info.title || '',
        isGenerating: busy,
        hasInputBox: Boolean(info.hasInputBox),
        videoCount: info.videoCount || 0,
        videoPhase: phaseInfo.phase,
        videoPhaseLabel: phaseInfo.label,
        videoPhaseClass: phaseInfo.cls,
        quotaAlert: phaseInfo.phase === 'quota_exhausted',
        detectedVideos,
        latestReply: latestTxt,
        latestPreview: latestTxt.replace(/\s+/g, ' ').slice(-180),
        latestLength: info.latestLength || 0,
        status: busy ? 'working' : 'idle',
        statusLabel: busy ? '运作中' : '待命',
      };
      const prevSnap = liveStatusMap.get(accountId);
      liveStatusMap.set(accountId, snap);
      // Auto-capture real Muse video cooldown & 24h/7d video generation counts
      if (acct && acct.platform === 'muse') {
        const now = Date.now();
        const isVidLimit = /视频额度.*(上限|用完|不足|冷却|限额|恢[复復])|video.*(limit|quota|cooldown)|明天再试/i.test(String(latestTxt || '')) || phaseInfo.phase === 'quota_exhausted';
        const alreadyCooling = typeof acct.videoCooldownUntil === 'number' && acct.videoCooldownUntil > now;
        const prevVidCnt = prevSnap ? (prevSnap.detectedVideos?.length || 0) : detectedVideos.length;
        const newVids = Math.max(0, detectedVideos.length - prevVidCnt);
        if ((isVidLimit && !alreadyCooling) || newVids > 0) {
          const patch = {};
          if (isVidLimit && !alreadyCooling) {
            patch.videoCooldownUntil = now + 24 * 3600 * 1000;
            acct.videoCooldownUntil = patch.videoCooldownUntil;
            showToast(`⏳ 检测到 ${acct.name} 视频额度达上限，已自动开启 24h 冷却倒计时`);
          }
          if (newVids > 0) {
            const hist = Array.isArray(acct.videoHistory) ? acct.videoHistory.filter((t) => now - t <= 7 * 24 * 3600 * 1000) : [];
            for (let i = 0; i < newVids; i++) hist.push(now);
            patch.videoHistory = hist;
            patch.videoCount24h = hist.filter((t) => now - t <= 24 * 3600 * 1000).length;
            patch.videoCount7d = hist.length;
            acct.videoHistory = hist;
            acct.videoCount24h = patch.videoCount24h;
            acct.videoCount7d = patch.videoCount7d;
          }
          window.musehub?.updateAccount?.(acct.id, patch).catch(() => {});
          renderAccounts();
        }
      }
      return snap;
    }
  } catch {}

  const fallback = { ...base, status: 'idle', statusLabel: '待命', videoCount: 0, videoPhase: 'idle', videoPhaseLabel: '🟢 待命', videoPhaseClass: 'ph-done', detectedVideos: [] };
  liveStatusMap.set(accountId, fallback);
  return fallback;
}

async function readLatestReplyFromAccount(accountId) {
  const acct = getAccount(accountId);
  if (!acct) return { ok: false, error: '账号不存在' };
  if (!webviews.has(accountId)) {
    return { ok: false, accountId, name: acct.name, error: '该账号尚未启动，请先预热或点击打开' };
  }
  const snap = await inspectAccountStatus(accountId);
  return {
    ok: Boolean(snap && snap.latestReply),
    accountId: acct.id,
    name: acct.name,
    status: snap ? snap.status : 'unknown',
    statusLabel: snap ? snap.statusLabel : '未知',
    isGenerating: Boolean(snap && snap.isGenerating),
    title: snap ? snap.title : '',
    url: snap ? snap.url : acct.url,
    latestReply: snap ? snap.latestReply : '',
    error: snap && snap.latestReply ? '' : '当前页面未提取到可读文本内容',
  };
}

async function pollAllMusesOnce() {
  if (monitorPolling) return;
  monitorPolling = true;
  try {
    const muses = getMuseAccounts();
    await Promise.all(muses.map((a) => inspectAccountStatus(a.id)));
    if (viewMode === 'hub-cards') {
      renderMonitorPane();
      renderPatrolTab();
    }
    updateWallTileHeaders();
    // Update only status text/dots in-place so 58+ avatar <img> nodes never get destroyed & flicker
    document.querySelectorAll('#accountList .acct-v2[data-id]').forEach((card) => {
      const id = card.dataset.id;
      const isLoaded = webviews.has(id);
      const snap = liveStatusMap.get(id);
      const st = statusMeta(snap);
      const dotEl = card.querySelector('.acct-v2-sub .dot');
      if (dotEl) dotEl.className = `dot ${isLoaded ? st.dotClass : 'dot-idle'}`;
      const stTxtEl = card.querySelector('.acct-v2-sub .acct-v2-st');
      if (stTxtEl) stTxtEl.textContent = isLoaded ? (st.text === '空闲' ? '在线' : st.text) : '休眠';
    });
  } finally {
    monitorPolling = false;
  }
  // Check Master Muse for autonomous [[AIHUB_SEND:...]] / [[AIHUB_READ:...]] relay commands
  checkMasterRelayBus();
}

function updateWallTileHeaders() {
  let working = 0;
  let idle = 0;
  let unloaded = 0;
  const muses = getMuseAccounts();
  for (const acct of muses) {
    const snap = liveStatusMap.get(acct.id);
    const st = statusMeta(snap);
    if (snap && snap.status === 'working') working++;
    else if (snap && snap.status === 'idle') idle++;
    else unloaded++;

    const entry = webviews.get(acct.id);
    if (entry) {
      entry.hdrDot.className = `dot ${st.dot}`;
      entry.hdrName.textContent = `${acct.name}${acct.isMaster ? ' ★' : ''}`;
      entry.hdrIp.textContent = acct.lastIp || shortProxyLabel(acct.proxy);
      entry.hdrStatus.className = `mon-status-pill ${st.cls}`;
      entry.hdrStatus.textContent = st.label;
    }
  }
  if ($('wallSummaryBadge')) {
    $('wallSummaryBadge').textContent = `🟡 运作中 ${working} · 🟢 待命 ${idle} · ⚪ 未启动 ${unloaded}`;
  }
}

function renderMonitorPane() {
  const subs = getSubMuses();
  const collidingIps = getCollidingIpSet('muse');

  // 1. Target Chips Row
  const chipsWrap = $('hubTargetChips');
  chipsWrap.innerHTML = '';
  for (const a of subs) {
    const checked = hubCheckedSubs.has(a.id);
    const snap = liveStatusMap.get(a.id);
    const st = statusMeta(snap);
    const chip = document.createElement('span');
    chip.className = `hub-chip ${checked ? 'checked' : ''}`;
    chip.innerHTML = `<span class="dot ${st.dot}"></span>${checked ? '☑' : '☐'} ${escapeHtml(a.name)}`;
    chip.onclick = () => {
      if (hubCheckedSubs.has(a.id)) hubCheckedSubs.delete(a.id);
      else hubCheckedSubs.add(a.id);
      renderMonitorPane();
    };
    chipsWrap.appendChild(chip);
  }
  const cntEl = $('hubSubChipCount');
  if (cntEl) cntEl.textContent = `(${subs.length} 个)`;
  const wrap = $('monTargetsWrap');
  const tBtn = $('btnToggleSubChips');
  const bBtn = $('btnToggleSubChipsBar');
  if (wrap && !wrap._toggleBound) {
    wrap._toggleBound = true;
    const SUB_COLLAPSE_KEY = 'aihub_subchips_collapsed_v1';
    const applyCollapsed = (collapsed) => {
      wrap.classList.toggle('is-collapsed', collapsed);
      if (tBtn) tBtn.textContent = collapsed ? '▸ 展开全部' : '▾ 收起全部';
      if (bBtn) bBtn.textContent = collapsed ? '▸ 展开副号' : '▾ 收起副号';
      try { localStorage.setItem(SUB_COLLAPSE_KEY, collapsed ? '1' : '0'); } catch {}
    };
    const initial = localStorage.getItem(SUB_COLLAPSE_KEY) === '1';
    applyCollapsed(initial);
    const onToggle = () => applyCollapsed(!wrap.classList.contains('is-collapsed'));
    tBtn?.addEventListener('click', onToggle);
    bBtn?.addEventListener('click', onToggle);
  }

  // 2. Live 5-Muse Cards
  const cardsWrap = $('monitorCards');
  cardsWrap.innerHTML = '';
  let workingCnt = 0;
  let readyCnt = 0;

  for (const a of subs) {
    const snap = liveStatusMap.get(a.id);
    const st = statusMeta(snap);
    if (snap && snap.status === 'working') workingCnt++;
    if (snap && (snap.status === 'idle' || snap.status === 'working')) readyCnt++;
    const isFull = a.quotaStatus === '额度满';
    const isCollision = a.lastIp && collidingIps.has(a.lastIp);

    const card = document.createElement('div');
    card.className = `mon-card ${snap && snap.status === 'working' ? 'status-working' : ''} ${snap && snap.status === 'error' ? 'status-error' : ''}`;
    card.innerHTML = `
      <div class="mon-card-top">
        <div class="mon-card-name">
          <span class="dot ${st.dot}"></span>
          <span>${escapeHtml(a.name)}</span>
          <span class="phase-pill ${snap && snap.videoPhaseClass ? snap.videoPhaseClass : 'ph-nochat'}">${escapeHtml(snap && snap.videoPhaseLabel ? snap.videoPhaseLabel : st.label)}</span>
        </div>
        <span class="quota-pill ${isFull || (snap && snap.quotaAlert) ? 'full' : ''}" data-act="mon-quota" title="点击切换额度状态">${escapeHtml((snap && snap.quotaAlert) ? '⚠ 额度告急' : (a.quotaStatus || '正常'))}</span>
      </div>
      <div class="mon-card-meta">
        <span>${shortProxyLabel(a.proxy)}</span>
        <span>· ${escapeHtml(a.lastIp || 'IP 未测')}</span>
        ${snap && snap.videoCount > 0 ? `<span>· 🎞️ ${snap.videoCount} 段</span>` : ''}
        ${isCollision ? '<span class="ip-warn-tag">⚠ 撞IP</span>' : ''}
        ${snap && snap.title ? `<span>· ${escapeHtml(snap.title.slice(0, 22))}</span>` : ''}
      </div>
      ${getAccountLatestTaskHtml(a.id)}
      ${snap && snap.detectedVideos && snap.detectedVideos.length ? `<div class="patrol-tags">${snap.detectedVideos.slice(0, 4).map((v) => `<span class="vid-chip ${v.state === '已推草稿' ? 'v-done' : (v.state === '异常/未推' ? 'v-issue' : 'v-doing')}" title="${escapeHtml(v.title)} (${escapeHtml(v.state)})">${v.state === '已推草稿' ? '✅' : (v.state === '异常/未推' ? '⚠️' : '🎬')} ${escapeHtml(v.title.slice(0, 16))}</span>`).join('')}</div>` : ''}
      <div class="mon-card-preview ${snap && snap.latestPreview ? '' : 'muted-prev'}">
        ${escapeHtml(snap && snap.latestPreview ? snap.latestPreview : (snap && snap.mounted && !snap.hasInputBox ? '当前停在首页，点下方「👁️ 切到主屏看」进聊天页后即可实时抓取视频与回复' : (snap && snap.mounted ? '已连接页面，等待内容或对话输出...' : '尚未启动（点右上角「⚡ 预热」或下方「启动」即可上线监控）')))}
      </div>
      <div class="mon-card-actions">
        <button class="mini-act" data-act="mon-focus">👁️ 切到主屏看</button>
        <button class="mini-act" data-act="mon-send">📩 单独派发</button>
        <button class="mini-act" data-act="mon-feed">↩️ 喂回主控</button>
        <button class="mini-act" data-act="mon-reload">${snap && snap.mounted ? '↻ 刷新' : '⚡ 启动'}</button>
      </div>
    `;

    card.onclick = async (ev) => {
      const act = ev.target && ev.target.dataset && ev.target.dataset.act;
      if (act === 'mon-quota') {
        const next = a.quotaStatus === '额度满' ? '正常' : '额度满';
        await window.musehub.updateAccount(a.id, { quotaStatus: next });
        await refreshState();
        return;
      }
      if (act === 'mon-focus') {
        activeAccountId = a.id;
        ensureWebview(a);
        applyStageLayout();
        renderAccounts();
        showToast(`左侧已临时切到 ${a.name}，点左侧 Muse-1 可切回主控`);
        return;
      }
      if (act === 'mon-reload') {
        const entry = ensureWebview(a);
        if (readyWebviews.has(a.id)) entry.wv.reload();
        applyStageLayout();
        showToast(`已启动/刷新 ${a.name}`);
        setTimeout(pollAllMusesOnce, 1500);
        return;
      }
      if (act === 'mon-send') {
        const txt = $('hubPromptInput').value.trim();
        if (!txt) return showToast('请先在上方指令框输入内容（或点「抓主控末条」）');
        const auto = $('hubAutoSubmit').checked;
        const attach = $('hubAttachLedger').checked;
        const finalTxt = attach ? wrapWithAntiDupContext(txt, a.id) : txt;
        const r = await injectPromptIntoAccount(a.id, finalTxt, auto);
        appendHubLog(r.ok ? `✅ 已向 ${a.name} ${auto ? '填入并发送' : '填入输入框'}${attach ? '（含防撞车台账）' : ''}` : `❌ ${a.name}: ${r.error}`);
        return;
      }
      if (act === 'mon-feed') {
        const master = getMasterMuse();
        if (!master) return;
        const rep = await readLatestReplyFromAccount(a.id);
        if (!rep.ok) return showToast(`${a.name}: ${rep.error}`);
        const payload = `【来自副号 ${a.name} 的最新回复】\n${rep.latestReply}`;
        const r = await injectPromptIntoAccount(master.id, payload, false);
        if (r.ok) {
          activeAccountId = master.id;
          applyStageLayout();
          showToast(`✅ 已把 ${a.name} 的最新输出填入主控 ${master.name} 输入框`);
        } else {
          showToast(`喂回主控失败: ${r.error}`);
        }
      }
    };
    cardsWrap.appendChild(card);
  }

  $('monPollBadge').textContent = workingCnt > 0
    ? `🟡 ${workingCnt} 运作中 · ${readyCnt}/${subs.length} 在线`
    : `🟢 ${readyCnt}/${subs.length} 在线 · 3s 刷新`;
  $('monPollBadge').className = workingCnt > 0 ? 'badge badge-warn' : 'badge badge-ok';
}

function appendHubLog(line, clear = false) {
  const box = $('hubActionLog');
  box.classList.remove('hidden');
  box.textContent = clear ? line : `${box.textContent ? box.textContent + '\n' : ''}${line}`;
  box.scrollTop = box.scrollHeight;
}

// ===== Shared Cross-Muse Task Ledger & Anti-Duplicate Awareness =====
function getTasksList() {
  return Array.isArray(state && state.tasks) ? state.tasks : [];
}

function getAccountLatestTaskHtml(accountId) {
  const tasks = getTasksList().filter((t) => t.accountId === accountId && t.status !== '已放弃');
  if (!tasks.length) return '';
  const active = tasks.find((t) => t.status === '进行中') || tasks[0];
  return `<div class="mon-task-tag" title="共享台账记录：${escapeHtml(active.topic)}">📌 ${escapeHtml(active.status)}：${escapeHtml(active.topic)}</div>`;
}

function formatTimeShort(ts) {
  if (window.AIHUBUtils) return window.AIHUBUtils.formatTimeShort(ts);
  if (!ts) return '';
  const d = new Date(ts);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function switchMonTab(tab) {
  monActiveTab = tab;
  $('tabBtnMonitor').classList.toggle('active', tab === 'monitor');
  $('tabBtnPatrol').classList.toggle('active', tab === 'patrol');
  $('tabBtnLedger').classList.toggle('active', tab === 'ledger');
  $('tabPanelMonitor').classList.toggle('hidden', tab !== 'monitor');
  $('tabPanelPatrol').classList.toggle('hidden', tab !== 'patrol');
  $('tabPanelLedger').classList.toggle('hidden', tab !== 'ledger');
  if (tab === 'ledger') renderLedgerPane();
  if (tab === 'patrol') renderPatrolTab();
}

// ===== Deep Video Production Patrol & Automated Cross-Muse Roll-Call =====
const IGNORED_VIDEO_TOKENS = new Set([
  '有点故事啊', '程序直推', '草稿箱', '收到', '自动发送', '未编号', '主控', '副号',
  '成功', '失败', '额度不足', '进行中', '已推草稿', '已完成', '确认', '新号',
  '台账', '交接包', '视频号', '公众号', '小红书', '今日头条', '晋书·祖逖传', '晋书',
  '故事名', '选题名', '标题名', '视频名', '短标题', '故事名字', '故事标题', '选题标题',
  '申请成功', '已接入', '微信视频号 公众号 运营', '示例', '示例内容', '模板', '占位符',
]);

function extractVideosFromText(text, isBusy = false) {
  const src = String(text || '');
  if (!src) return [];
  const found = [];
  const seen = new Set();

  const pushTitle = (rawTitle, matchIndex, requireVideoCtx = false) => {
    const clean = String(rawTitle || '').replace(/^[\s《「【"']+|[\s》」】"']+$/g, '').trim();
    if (!clean || clean.length < 2 || clean.length > 26) return;
    if (IGNORED_VIDEO_TOKENS.has(clean)) return;
    if (/^(收到|汇报|请|严禁|以下是|你的编号|每条|无$|其他|比如|例如|格式|规则|规矩|待派|先不派|排队|推荐|备选|清单)/.test(clean)) return;
    if (/(xxxx|故事名|选题名|占位|示例|模板|编号|运营|草稿箱|已接入|自动中继|推荐|备选|清单)/i.test(clean)) return;
    const norm = clean.toLowerCase().replace(/[\s，,。\.：:（）()\-]/g, '');
    if (!norm || norm.length < 2 || seen.has(norm)) return;

    const lineStart = src.lastIndexOf('\n', Math.max(0, matchIndex - 1)) + 1;
    const lineEndIdx = src.indexOf('\n', matchIndex);
    const line = src.slice(lineStart, lineEndIdx === -1 ? src.length : lineEndIdx);
    // Skip template/rule lines and recommendation/backlog lists
    if (/(比如|例如|格式|放在标题前面|模板|示例|占位|待派|先不派|排队|推荐|备选|清单|待命)/.test(line)) return;

    const ctx = src.slice(Math.max(0, matchIndex - 28), Math.min(src.length, matchIndex + clean.length + 52));
    if (/(比如|例如|格式|放在标题前面|模板|示例|先不派|推荐|备选|清单)/.test(ctx)) return;
    if (requireVideoCtx && !/(选题|视频|短标题|成片|已推|推草稿|生成|制作中|出片|配音|第\s*\d+\s*段)/.test(ctx)) return;

    seen.add(norm);

    let stateLabel = isBusy ? '生成中' : '进行中';
    if (/(未见|未推|失败|被拦|伪字|未合成|额度不足|异常|不一致)/.test(ctx)) {
      stateLabel = '异常/未推';
    } else if (/(已推|推草稿成功|草稿箱成功|台账已核对|已回返|已入草稿|推完)/.test(ctx)) {
      stateLabel = '已推草稿';
    } else if (/(全推新号草稿箱|正在生成|生成中|顺序是|制作中|推送中|已开生成|已提交|出片中)/.test(ctx)) {
      stateLabel = '生成中';
    }
    found.push({ title: clean, state: stateLabel });
  };

  // 1. Explicit fields: 选题：... / 短标题：...
  const reField = /(?:选题|短标题|视频标题)[：:]\s*([^\n\r。；;]{2,26})/g;
  let m;
  while ((m = reField.exec(src)) !== null) {
    pushTitle(m[1], m.index, false);
  }
  // 2. Book titles 《...》
  const reBook = /《([^》\n]{2,24})》/g;
  while ((m = reBook.exec(src)) !== null) {
    pushTitle(m[1], m.index, false);
  }
  // 3. Corner bracket titles 「...」 (only when adjacent to explicit video production context)
  const reCorner = /「([^」\n]{4,24})」/g;
  while ((m = reCorner.exec(src)) !== null) {
    pushTitle(m[1], m.index, true);
  }
  return found.slice(0, 6);
}

function classifyVideoPhase({ busy, hasInputBox, videoCount, latestTxt, recentTxt }) {
  const txt = `${latestTxt}\n${recentTxt.slice(-1200)}`;
  if (/(额度不足|额度已用完|今日.*上限|达到.*上限|quota exceeded|rate limit|daily limit)/i.test(latestTxt)) {
    return { phase: 'quota_exhausted', label: '⚠️ 额度不足', cls: 'ph-quota' };
  }
  if (!hasInputBox) {
    return { phase: 'no_chat', label: '⚪ 未进对话', cls: 'ph-nochat' };
  }
  if (busy) {
    if (/(推草稿|草稿箱|推送|上传|全推新号)/.test(latestTxt)) {
      return { phase: 'pushing_draft', label: '📤 推草稿中', cls: 'ph-push' };
    }
    if (/(视频|生成|渲染|分段|成片|合成|镜头|剪辑|对账|核查)/.test(txt)) {
      return { phase: 'generating_video', label: '🎬 制作/执行中', cls: 'ph-gen' };
    }
    return { phase: 'working', label: '🟡 运作中', cls: 'ph-gen' };
  }
  if (/(已推|推送草稿箱成功|台账已核对|已回返|已存草稿)/.test(latestTxt)) {
    return { phase: 'pushed_draft', label: '✅ 已推草稿', cls: 'ph-done' };
  }
  if (videoCount > 0) {
    return { phase: 'video_ready', label: `🎞️ 已出片(${videoCount})`, cls: 'ph-ready' };
  }
  return { phase: 'idle', label: '🟢 待命', cls: 'ph-done' };
}

function computePatrolSnapshot() {
  const muses = getMuseAccounts();
  const tasks = getTasksList().filter((t) => t.status !== '已放弃');
  const titleOwnerMap = new Map();
  const items = [];
  let makingCnt = 0;
  let doneCnt = 0;
  let totalVideos = 0;
  const quotaAlerts = [];

  for (const a of muses) {
    const snap = liveStatusMap.get(a.id);
    const acctTasks = tasks.filter((t) => t.accountId === a.id);
    const liveVids = (snap && snap.detectedVideos) || [];

    const merged = [];
    const seen = new Set();
    for (const v of liveVids) {
      const k = v.title.toLowerCase().replace(/[\s，,。\.：:（）()\-]/g, '');
      if (!seen.has(k)) {
        seen.add(k);
        merged.push({ title: v.title, state: v.state, source: 'live', norm: k });
      }
    }
    for (const t of acctTasks) {
      const k = t.topic.toLowerCase().replace(/[\s，,。\.：:（）()\-]/g, '');
      if (!seen.has(k)) {
        seen.add(k);
        merged.push({ title: t.topic, state: t.status, source: 'ledger', norm: k });
      }
    }

    for (const mv of merged) {
      if (mv.norm.length >= 2) {
        const arr = titleOwnerMap.get(mv.norm) || [];
        if (!arr.some((x) => x.accountId === a.id)) {
          arr.push({ accountId: a.id, accountName: a.name, title: mv.title });
          titleOwnerMap.set(mv.norm, arr);
        }
      }
    }

    const phase = snap ? snap.videoPhase : 'unloaded';
    if (phase === 'generating_video' || phase === 'pushing_draft' || phase === 'working') makingCnt++;
    if (phase === 'pushed_draft') doneCnt++;
    if (snap && snap.videoCount) totalVideos += snap.videoCount;
    if ((snap && snap.quotaAlert) || a.quotaStatus === '额度满') {
      quotaAlerts.push(a.name);
    }

    items.push({
      id: a.id,
      name: a.name,
      isMaster: Boolean(a.isMaster),
      mounted: Boolean(snap && snap.mounted),
      hasInputBox: Boolean(snap && snap.hasInputBox),
      videoPhase: phase,
      videoPhaseLabel: snap ? snap.videoPhaseLabel : '⚪ 未启动',
      videoPhaseClass: snap ? snap.videoPhaseClass : 'ph-nochat',
      videoCount: snap ? (snap.videoCount || 0) : 0,
      quotaAlert: Boolean((snap && snap.quotaAlert) || a.quotaStatus === '额度满'),
      videos: merged,
      latestPreview: snap ? snap.latestPreview : '',
    });
  }

  const doneTopics = new Set();
  for (const it of items) {
    for (const v of it.videos) {
      if (v.state === '已推草稿' || v.state === '已完成') doneTopics.add(v.norm);
    }
  }
  doneCnt = Math.max(doneCnt, doneTopics.size);

  const collisions = [];
  const collidingNorms = new Set();
  for (const [norm, owners] of titleOwnerMap.entries()) {
    const subOwners = owners.filter((o) => {
      const acc = getAccount(o.accountId);
      return acc && !acc.isMaster;
    });
    if (subOwners.length > 1) {
      collidingNorms.add(norm);
      collisions.push({
        title: subOwners[0].title,
        accounts: subOwners.map((o) => o.accountName),
      });
    }
  }

  return {
    timestamp: Date.now(),
    kpi: {
      making: makingCnt,
      done: doneCnt,
      videoElements: totalVideos,
      alerts: quotaAlerts.length + collisions.length,
    },
    quotaAlerts,
    collisions,
    collidingNorms,
    accounts: items,
  };
}

let autoPatrolTimer = null;
let lastCollisionAlertKey = '';

async function runVideoPatrol(silent = false) {
  await pollAllMusesOnce();
  const report = computePatrolSnapshot();

  const autoSync = $('chkAutoSyncLedger') && $('chkAutoSyncLedger').checked;
  let newlySynced = 0;
  if (autoSync) {
    for (const it of report.accounts) {
      if (it.isMaster) continue;
      for (const v of it.videos) {
        if (v.source !== 'live') continue;
        const dups = await window.musehub.checkDuplicateTask(v.title, '');
        if (!dups || !dups.length) {
          const st = v.state === '已推草稿' ? '已推草稿' : '进行中';
          await window.musehub.addTask({
            accountId: it.id,
            accountName: it.name,
            topic: v.title,
            status: st,
            note: '视频巡检自动入账',
          });
          newlySynced++;
        }
      }
    }
    if (newlySynced > 0) await refreshState();
  }

  renderPatrolTab();

  const alertKey = `${report.quotaAlerts.join(',')}|${report.collisions.map((c) => c.title).join(',')}`;
  if (report.kpi.alerts > 0 && alertKey !== lastCollisionAlertKey) {
    lastCollisionAlertKey = alertKey;
    const msgs = [];
    if (report.collisions.length) msgs.push(`撞车：${report.collisions.map((c) => `${c.title}(${c.accounts.join('/')})`).join('；')}`);
    if (report.quotaAlerts.length) msgs.push(`额度告急：${report.quotaAlerts.join('、')}`);
    showToast(`⚠️ 视频巡检预警：${msgs.join(' | ')}`);
  } else if (!silent) {
    showToast(`🎬 巡检完成：${report.kpi.making} 个号制作中 · ${report.kpi.done} 条已推/完成${newlySynced ? ` · 新入台账 ${newlySynced} 条` : ''}`);
  }
  return report;
}

function renderPatrolTab() {
  const report = computePatrolSnapshot();
  if ($('patrolWorkingBadge')) $('patrolWorkingBadge').textContent = String(report.kpi.making);
  if ($('kpiMaking')) $('kpiMaking').textContent = String(report.kpi.making);
  if ($('kpiDone')) $('kpiDone').textContent = String(report.kpi.done);
  if ($('kpiVideos')) $('kpiVideos').textContent = String(report.kpi.videoElements);
  if ($('kpiAlerts')) $('kpiAlerts').textContent = String(report.kpi.alerts);

  const alertBox = $('patrolAlertBox');
  if (alertBox) {
    const lines = [];
    for (const c of report.collisions) {
      lines.push(`⚠️ <strong>多号撞选题：</strong>「${escapeHtml(c.title)}」同时出现在 ${escapeHtml(c.accounts.join(' 和 '))}！`);
    }
    if (report.quotaAlerts.length) {
      lines.push(`⚠️ <strong>额度不足预警：</strong>${escapeHtml(report.quotaAlerts.join('、'))}`);
    }
    if (lines.length) {
      alertBox.innerHTML = lines.join('<br/>');
      alertBox.classList.remove('hidden');
    } else {
      alertBox.classList.add('hidden');
    }
  }

  const wrap = $('patrolMatrix');
  if (!wrap) return;
  wrap.innerHTML = '';

  for (const it of report.accounts) {
    const clsExtra = it.quotaAlert ? 'phase-quota'
      : (it.videoPhase === 'generating_video' || it.videoPhase === 'pushing_draft' ? 'phase-generating'
      : (it.videoPhase === 'pushed_draft' ? 'phase-pushed' : ''));
    const card = document.createElement('div');
    card.className = `patrol-card ${clsExtra}`;

    const chipsHtml = it.videos.length
      ? `<div class="patrol-tags">${it.videos.map((v) => {
          const isColl = !it.isMaster && report.collidingNorms.has(v.norm);
          const chipCls = isColl ? 'v-coll' : (v.state === '已推草稿' || v.state === '已完成' ? 'v-done' : (v.state === '异常/未推' ? 'v-issue' : 'v-doing'));
          const icon = isColl ? '🚨撞' : (v.state === '已推草稿' || v.state === '已完成' ? '✅' : (v.state === '异常/未推' ? '⚠️' : '🎬'));
          return `<span class="vid-chip ${chipCls}" title="${escapeHtml(v.title)} [${escapeHtml(v.state)}]">${icon} ${escapeHtml(v.title)}</span>`;
        }).join('')}</div>`
      : `<div class="muted" style="font-size:11px;">${it.hasInputBox ? '暂未提取到具体视频选题（可点上方「📢 一键催报」）' : (it.mounted ? '当前停在首页，点「👁️ 进对话页」后即可实时监测视频' : '尚未启动，点「⚡ 预热」上线')}</div>`;

    card.innerHTML = `
      <div class="patrol-card-top">
        <div class="patrol-card-name">
          <span>${escapeHtml(it.name)}${it.isMaster ? ' ★' : ''}</span>
          <span class="phase-pill ${it.videoPhaseClass}">${escapeHtml(it.videoPhaseLabel)}</span>
          ${it.videoCount > 0 ? `<span class="badge badge-ip">🎞️ ${it.videoCount}</span>` : ''}
        </div>
        <div style="display:flex;gap:4px;">
          <button class="mini-act" data-pact="focus">👁️ ${it.hasInputBox ? '查看' : '进对话页'}</button>
          ${!it.isMaster ? '<button class="mini-act" data-pact="sync-one" title="把其他号正在做和做过的视频同步告知这个号">🔄 同步互知</button>' : ''}
        </div>
      </div>
      ${chipsHtml}
    `;

    card.onclick = async (ev) => {
      const pact = ev.target && ev.target.dataset && ev.target.dataset.pact;
      if (pact === 'focus') {
        const acct = getAccount(it.id);
        if (!acct) return;
        activeAccountId = it.id;
        ensureWebview(acct);
        applyStageLayout();
        renderAccounts();
        showToast(`已切到 ${it.name}`);
      } else if (pact === 'sync-one') {
        const auto = $('hubAutoSubmit') && $('hubAutoSubmit').checked;
        const r = await syncAwarenessToMuses([it.id], auto);
        showToast(r[0] && r[0].ok ? `🔄 已把全员视频进度同步给 ${it.name}` : `同步失败：${(r[0] && r[0].error) || '请先进入对话页'}`);
      }
    };
    wrap.appendChild(card);
  }
}

function buildPatrolMarkdown(report) {
  const d = new Date(report.timestamp);
  const dt = `${d.getMonth() + 1}月${d.getDate()}日 ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const lines = [
    `【AIHUB 全员视频产出巡检日报 · ${dt}】`,
    `概览：🎬 制作/推送中 ${report.kpi.making} 个号 | ✅ 已推/完成 ${report.kpi.done} 条 | 🎞️ 页面视频 ${report.kpi.videoElements} 段 | ⚠️ 预警 ${report.kpi.alerts} 项`,
    '',
  ];
  if (report.collisions.length) {
    lines.push('🚨 撞选题预警：' + report.collisions.map((c) => `「${c.title}」(${c.accounts.join(' / ')})`).join('；'));
    lines.push('');
  }
  if (report.quotaAlerts.length) {
    lines.push('⚠️ 额度告急账号：' + report.quotaAlerts.join('、'));
    lines.push('');
  }
  for (const it of report.accounts) {
    const vids = it.videos.length ? it.videos.map((v) => `${v.title}[${v.state}]`).join('、') : '无';
    lines.push(`- ${it.name}（${it.videoPhaseLabel}）：${vids}`);
  }
  return lines.join('\n');
}

function startAutoPatrolTimer() {
  if (autoPatrolTimer) clearInterval(autoPatrolTimer);
  autoPatrolTimer = setInterval(() => {
    if ($('chkAutoPatrol') && $('chkAutoPatrol').checked && (viewMode === 'hub-cards' || viewMode === 'hub-wall')) {
      runVideoPatrol(true);
    }
  }, 60000);
}

let rollCallState = null;

function stopRollCall() {
  if (rollCallState && rollCallState.timer) clearInterval(rollCallState.timer);
  rollCallState = null;
  if ($('rollCallBanner')) $('rollCallBanner').classList.add('hidden');
}

async function finalizeRollCallAndFeedMaster() {
  if (!rollCallState) return;
  const targets = rollCallState.targets.slice();
  const skipped = rollCallState.skipped.slice();
  stopRollCall();

  await runVideoPatrol(true);
  const master = getMasterMuse();
  if (!master) return showToast('未找到主控 Muse');

  const blocks = [];
  for (const acct of targets) {
    const rep = await readLatestReplyFromAccount(acct.id);
    const body = rep.ok ? rep.latestReply : `(暂未读取到回复: ${rep.error})`;
    blocks.push(`【${acct.name}】（状态：${rep.statusLabel || '待命'}）\n${body}`);
  }
  if (skipped.length) {
    blocks.push(`【未进对话页跳过】：${skipped.map((a) => a.name).join('、')}`);
  }

  const report = computePatrolSnapshot();
  const summaryHeader = buildPatrolMarkdown(report);
  const fullPayload = `${summaryHeader}\n\n以下是各副号刚刚回传的原始视频台账，请主控 Muse-1 汇总成总表并核对谁撞额度、谁在做啥：\n\n${blocks.join('\n\n---\n\n')}`;

  const r = await injectPromptIntoAccount(master.id, fullPayload, false);
  if (r.ok) {
    activeAccountId = master.id;
    applyStageLayout();
    showToast(`✅ 自动催报完成！已汇总 ${targets.length} 个副号结果填入主控输入框`);
    appendHubLog(`📢 催报闭环完成：已汇总 ${targets.length} 个副号回报填入主控「${master.name}」`, true);
  } else {
    showToast(`汇总填入主控失败：${r.error}`);
  }
}

async function runFullRollCallWorkflow() {
  if (rollCallState) {
    showToast('催报巡检正在进行中，可点「⚡ 提前汇总」立刻收尾');
    return;
  }
  await pollAllMusesOnce();
  const subs = getSubMuses();
  const readySubs = [];
  const skippedSubs = [];
  for (const a of subs) {
    const snap = liveStatusMap.get(a.id);
    if (snap && snap.mounted && snap.hasInputBox) readySubs.push(a);
    else skippedSubs.push(a);
  }
  if (!readySubs.length) {
    return showToast('暂无已进入对话页的副号！请先点各副号进入聊天页后再一键催报');
  }

  const now = new Date();
  const todayStr = `${now.getMonth() + 1}月${now.getDate()}日`;
  const rollCallPrompt = `汇报视频生成台账：把你今天（${todayStr}）生成的所有视频逐条列出来，每条写清：你的编号、选题、第几段、时长秒数、生成时间、状态（成功/失败/额度不足）、是否已推草稿。没生成就写无。以后每生成一条视频，当天结束前按这个格式报一次。`;

  const banner = $('rollCallBanner');
  banner.classList.remove('hidden');
  $('rollCallText').textContent = `📢 正在向 ${readySubs.length} 个在线副号发送催报指令...`;

  const initialLens = new Map();
  const responded = new Set();
  for (const a of readySubs) {
    const snap = liveStatusMap.get(a.id);
    initialLens.set(a.id, snap ? snap.latestLength : 0);
    await injectPromptIntoAccount(a.id, rollCallPrompt, true);
  }

  const startedAt = Date.now();
  rollCallState = {
    targets: readySubs,
    skipped: skippedSubs,
    startedAt,
    timer: null,
  };

  showToast(`📢 已向 ${readySubs.length} 个副号发送台账催报${skippedSubs.length ? `（跳过未进对话页：${skippedSubs.map((s) => s.name).join('、')}）` : ''}`);

  rollCallState.timer = setInterval(async () => {
    if (!rollCallState) return;
    await pollAllMusesOnce();
    const elapsed = Math.round((Date.now() - startedAt) / 1000);
    for (const a of readySubs) {
      const snap = liveStatusMap.get(a.id);
      if (!snap) continue;
      const changed = snap.latestLength !== initialLens.get(a.id) && snap.latestLength > 10;
      if (changed && !snap.isGenerating && elapsed >= 6) {
        responded.add(a.id);
      }
    }
    $('rollCallText').textContent = `⏳ 自动催报中 (${elapsed}s)：${responded.size}/${readySubs.length} 个副号已回传完成...`;

    if (responded.size >= readySubs.length || elapsed >= 90) {
      await finalizeRollCallAndFeedMaster();
    }
  }, 3000);
}

// ===== AIHUB Auto-Relay Data Bus (True Autonomous Muse-1 <-> Sub-Muses Inter-Account Sync) =====
let busInitialized = false;
let busBusy = false;
const processedRelayHashes = new Set();
const busExecTimestamps = [];

function setBusStatus(text, busy = false) {
  const pill = $('busStatusPill');
  if (!pill) return;
  pill.textContent = text;
  pill.classList.toggle('busy', Boolean(busy));
}

function resolveBusTargets(rawTarget) {
  const subs = getSubMuses();
  const s = String(rawTarget || '').trim();
  if (!s || /^(all|全部|所有|副号|all_subs|muse-?2[~-]6|2[~-]6)$/i.test(s)) {
    return subs;
  }
  const tokens = s.split(/[,，、/\s+]+/).map((x) => x.trim()).filter(Boolean);
  const matched = [];
  const seen = new Set();
  for (const tk of tokens) {
    const low = tk.toLowerCase();
    for (const a of subs) {
      if (seen.has(a.id)) continue;
      const aName = a.name.toLowerCase();
      const idNum = (a.id.match(/(\d+)$/) || [])[1] || '';
      const tkNum = (low.match(/^(?:muse[-_]?)?(\d+)$/) || [])[1] || '';
      if (aName === low || aName.includes(low) || (tkNum && idNum && tkNum === idNum)) {
        seen.add(a.id);
        matched.push(a);
      }
    }
  }
  return matched;
}

function parseBusCommands(text) {
  const src = String(text || '');
  if (!src) return [];
  // Never trigger on protocol teaching messages or examples
  if (src.includes('AIHUB 自动中继总线协议') || src.includes('示例内容') || src.includes('这里写要发给它的指令')) {
    return [];
  }
  const cmds = [];

  // 1. [[AIHUB_SEND:Target]] ... [[/AIHUB_SEND]]
  const reSend = /\[\[AIHUB_SEND:([^\]]+)\]\]([\s\S]*?)\[\[\/AIHUB_SEND\]\]/gi;
  let m;
  while ((m = reSend.exec(src)) !== null) {
    const body = (m[2] || '').trim();
    if (body) cmds.push({ type: 'send', target: m[1].trim(), body });
  }

  // 2. [[AIHUB_READ:Target]]
  const reRead = /\[\[AIHUB_READ:([^\]]+)\]\]/gi;
  while ((m = reRead.exec(src)) !== null) {
    cmds.push({ type: 'read', target: m[1].trim() });
  }

  // 3. [[AIHUB_LEDGER]]
  if (/\[\[AIHUB_LEDGER\]\]/i.test(src)) {
    cmds.push({ type: 'ledger' });
  }

  return cmds;
}

async function checkMasterRelayBus() {
  if (!$('chkAutoBus') || !$('chkAutoBus').checked) return;
  if (busBusy) return;

  const master = getMasterMuse();
  if (!master) return;
  const masterSnap = liveStatusMap.get(master.id);
  if (!masterSnap || !masterSnap.mounted || !masterSnap.hasInputBox || masterSnap.isGenerating) return;

  const reply = masterSnap.latestReply || '';
  if (!reply) return;

  const cmds = parseBusCommands(reply);
  const sig = `${reply.length}:${reply.slice(0, 120)}:${reply.slice(-120)}`;

  // Seed existing history on first sight so old chat commands never replay after restart
  if (!busInitialized) {
    busInitialized = true;
    processedRelayHashes.add(sig);
    return;
  }

  if (!cmds.length || processedRelayHashes.has(sig)) return;

  // Anti-loop rate limit: max 6 auto-relays per 3 minutes
  const now = Date.now();
  while (busExecTimestamps.length && now - busExecTimestamps[0] > 180000) {
    busExecTimestamps.shift();
  }
  if (busExecTimestamps.length >= 6) {
    processedRelayHashes.add(sig);
    setBusStatus('已限流暂停', false);
    showToast('⚠️ 主控自动总线 3 分钟内触发超过 6 次，已自动跳过防死循环');
    return;
  }

  processedRelayHashes.add(sig);
  busExecTimestamps.push(now);
  busBusy = true;

  try {
    await executeRelayCommands(master, cmds);
  } catch (err) {
    setBusStatus('中继出错', false);
    appendHubLog(`❌ 总线中继异常：${err.message || err}`);
  } finally {
    busBusy = false;
  }
}

async function executeRelayCommands(master, cmds) {
  const sendCmds = cmds.filter((c) => c.type === 'send');
  const readCmds = cmds.filter((c) => c.type === 'read');
  const needLedger = cmds.some((c) => c.type === 'ledger');

  const reportSections = [];

  // Handle SEND commands: dispatch to target sub-Muses and wait for their replies
  if (sendCmds.length) {
    const dispatched = []; // { acct, preLen, sentOk, err }
    const seenTarget = new Set();

    for (const c of sendCmds) {
      const targets = resolveBusTargets(c.target);
      if (!targets.length) {
        reportSections.push(`⚠️ 未匹配到目标账号「${c.target}」`);
        continue;
      }
      setBusStatus(`派发 → ${targets.map((t) => t.name).join('/')}`, true);
      appendHubLog(`🔗 [自动总线] 主控 → ${targets.map((t) => t.name).join('、')}：正在直发...`, true);

      for (const acct of targets) {
        const snap = liveStatusMap.get(acct.id);
        const preLen = snap ? snap.latestLength : 0;
        const r = await injectPromptIntoAccount(acct.id, c.body, true);
        if (!seenTarget.has(acct.id)) {
          seenTarget.add(acct.id);
          dispatched.push({ acct, preLen, sentOk: Boolean(r.ok && r.sent), ok: Boolean(r.ok), err: r.error || '' });
        }
        appendHubLog(r.ok ? `✅ [总线] 已直发给 ${acct.name}` : `❌ [总线] ${acct.name} 发送失败：${r.error}`);
      }
    }

    const activeWait = dispatched.filter((d) => d.ok);
    if (activeWait.length) {
      const waitStart = Date.now();
      const doneSet = new Set();
      while (doneSet.size < activeWait.length && Date.now() - waitStart < 75000) {
        const sec = Math.round((Date.now() - waitStart) / 1000);
        setBusStatus(`等副号回传 ${doneSet.size}/${activeWait.length} (${sec}s)`, true);
        await new Promise((r) => setTimeout(r, 3000));
        await Promise.all(activeWait.map((d) => inspectAccountStatus(d.acct.id)));
        for (const d of activeWait) {
          const s = liveStatusMap.get(d.acct.id);
          if (!s) continue;
          const changed = s.latestLength !== d.preLen && s.latestLength > 6;
          if (changed && !s.isGenerating && sec >= 6) doneSet.add(d.acct.id);
        }
      }
    }

    for (const d of dispatched) {
      if (!d.ok) {
        reportSections.push(`【${d.acct.name}】发送失败：${d.err || '请先在 AIHUB 中进入该号对话页'}`);
      } else {
        const rep = await readLatestReplyFromAccount(d.acct.id);
        reportSections.push(`【${d.acct.name}】（${rep.statusLabel || '已回传'}）\n${rep.ok ? rep.latestReply : '(暂未读取到新回复)'}`);
      }
    }
  }

  // Handle READ commands
  if (readCmds.length) {
    setBusStatus('正在读取副号状态...', true);
    await runVideoPatrol(true);
    const readTargets = [];
    const seen = new Set();
    for (const c of readCmds) {
      for (const a of resolveBusTargets(c.target)) {
        if (!seen.has(a.id)) { seen.add(a.id); readTargets.push(a); }
      }
    }
    for (const acct of readTargets) {
      const snap = liveStatusMap.get(acct.id);
      if (!snap || !snap.mounted || !snap.hasInputBox) {
        reportSections.push(`【${acct.name}】未进对话页（暂不可读）`);
      } else {
        const rep = await readLatestReplyFromAccount(acct.id);
        const vids = (snap.detectedVideos || []).map((v) => `${v.title}[${v.state}]`).join('、');
        reportSections.push(`【${acct.name}】（状态：${snap.videoPhaseLabel}${vids ? ` | 识别视频：${vids}` : ''}）\n${rep.ok ? rep.latestReply : '(无最新文本)'}`);
      }
    }
  }

  // Handle LEDGER command
  if (needLedger) {
    reportSections.push(`【AIHUB 共享防撞车台账】\n${buildMarkdownLedger()}`);
  }

  // Auto-return CLEAN, high-signal raw replies directly back to Master Muse (no noisy regex guesses!)
  setBusStatus('正在回传主控...', true);
  const nowStr = formatTimeShort(Date.now());
  const officialLedger = getTasksList().filter((t) => t.status !== '已放弃');
  const backParts = [
    `【AIHUB 自动中继总线回传 · ${nowStr}（各号真实原话）】`,
    reportSections.join('\n\n---\n\n'),
  ];
  if (officialLedger.length) {
    backParts.push('', '--- 正式共享台账（仅含已登记项）---', buildMarkdownLedger());
  }
  const backMsg = backParts.join('\n');

  const backRes = await injectPromptIntoAccount(master.id, backMsg, true);
  setBusStatus(backRes.ok ? '已自动回传主控 ✅' : '回传主控失败', false);
  appendHubLog(backRes.ok ? '🔗 [自动总线] 已把副号结果自动回传并发送给主控 Muse-1！' : `❌ 回传主控失败：${backRes.error}`);
  showToast(backRes.ok ? '🔗 AIHUB 自动总线已完成：主控 ↔ 副号数据互通！' : '回传主控失败');
}

async function teachMasterBusProtocol() {
  const master = getMasterMuse();
  if (!master) return showToast('未找到主控 Muse');
  const subList = getSubMuses().map((a, idx) => `${a.name}（编号 ${idx + 2}）`).join('、');
  const protocolMsg = [
    '【AIHUB 自动中继总线协议（已正式连通，你现在可以直接控制其他 Muse）】',
    `你当前运行在我的本地 AIHUB 工作台里，AIHUB 已经把你和另外 5 个号（${subList}）打通了。以后不需要我手动复制转发！`,
    '',
    '当你需要给其他号派发任务、催报台账，或查看他们最新进度时，只需在回复末尾输出以下标准指令块，AIHUB 会自动帮你直接发送，并把他们的回复自动传回给你：',
    '',
    '1. 给单个或多个副号发消息（支持写具体名称、编号如 2,4,6，或写 ALL 群发全部 5 个副号）：',
    '[[AIHUB_SEND:ALL]]',
    '这里写要发给它的指令（示例内容，勿直接执行）',
    '[[/AIHUB_SEND]]',
    '',
    '2. 不发消息，直接读取全部或指定副号的实时状态和最新回复：',
    '[[AIHUB_READ:ALL]]',
    '',
    '3. 读取本地共享防撞车选题总台账：',
    '[[AIHUB_LEDGER]]',
    '',
    '注意：只有在真的需要派活或查询时才输出上述 [[AIHUB_...]] 标签。现在先只需回复「收到，已接入 AIHUB 自动中继总线，随时可以指挥其他 5 个号」，不要在这次回复里输出标签。',
  ].join('\n');

  activeAccountId = master.id;
  applyStageLayout();
  const r = await injectPromptIntoAccount(master.id, protocolMsg, true);
  if (r.ok) {
    setBusStatus('已激活主控协议 ✅', false);
    showToast(`🤖 已向 ${master.name} 发送总线互通协议！以后直接跟主控下达指令即可`);
  } else {
    showToast(`发送失败：${r.error}`);
  }
}

function buildAwarenessBrief(excludeAccountId = '', extraPeers = []) {
  const tasks = getTasksList().filter((t) => t.status !== '已放弃');
  const activeLines = [];
  const doneLines = [];

  for (const p of extraPeers) {
    if (p.accountId === excludeAccountId) continue;
    activeLines.push(`- ${p.accountName} [刚分配/进行中]：${p.topic}`);
  }

  for (const t of tasks) {
    if (t.accountId === excludeAccountId && t.status === '进行中') continue;
    const line = `- ${t.accountName} [${t.status}]：${t.topic}${t.note ? `（${t.note}）` : ''}`;
    if (t.status === '进行中') {
      if (!activeLines.some((x) => x.includes(t.topic))) activeLines.push(line);
    } else {
      doneLines.push(line);
    }
  }

  // Also include live chat snapshots for mounted Muses without explicit active tasks
  const liveLines = [];
  for (const m of getMuseAccounts()) {
    if (m.id === excludeAccountId) continue;
    const snap = liveStatusMap.get(m.id);
    if (snap && snap.mounted && snap.latestPreview) {
      liveLines.push(`- ${m.name}（${snap.statusLabel}）：${snap.latestPreview.slice(0, 75)}`);
    }
  }

  const parts = ['【AIHUB 全员协作态势 · 严禁内容撞车】'];
  if (activeLines.length) {
    parts.push('▶ 其他 Muse 正在做的任务：\n' + activeLines.slice(0, 15).join('\n'));
  }
  if (doneLines.length) {
    parts.push('🚫 历史已完成 / 已推草稿（绝对不要重复做）：\n' + doneLines.slice(0, 25).join('\n'));
  }
  if (!activeLines.length && !doneLines.length && liveLines.length) {
    parts.push('▶ 其他 Muse 实时动态：\n' + liveLines.join('\n'));
  } else if (liveLines.length) {
    parts.push('▶ 其他 Muse 实时画面摘录：\n' + liveLines.slice(0, 5).join('\n'));
  }
  parts.push('⚠️ 纪律：你只负责自己的专属选题，严禁与其他 Muse 做相同或高度相似的视频内容！');
  return parts.join('\n\n');
}

function wrapWithAntiDupContext(promptText, targetAccountId, extraPeers = []) {
  const tasks = getTasksList().filter((t) => t.status !== '已放弃');
  const hasAny = tasks.length > 0 || extraPeers.length > 0;
  if (!hasAny) return promptText;
  const brief = buildAwarenessBrief(targetAccountId, extraPeers);
  return `${brief}\n\n【本次派发给你的任务】\n${promptText}`;
}

function buildMarkdownLedger() {
  const tasks = getTasksList();
  if (!tasks.length) return '当前共享台账暂无记录。';
  const rows = [
    '| 负责账号 | 状态 | 视频选题 / 任务内容 | 更新时间 |',
    '| :--- | :--- | :--- | :--- |',
  ];
  for (const t of tasks) {
    rows.push(`| ${t.accountName} | ${t.status} | ${t.topic.replace(/\|/g, '/')} | ${formatTimeShort(t.updatedAt)} |`);
  }
  return rows.join('\n');
}

async function syncAwarenessToMuses(targetAccountIds = [], autoSubmit = false) {
  await pollAllMusesOnce();
  const muses = getMuseAccounts();
  let targets = [];
  if (Array.isArray(targetAccountIds) && targetAccountIds.length) {
    targets = targetAccountIds.map((id) => getAccount(id)).filter(Boolean);
  } else {
    // Default: all mounted Muse accounts (or all checked sub-Muses + master if mounted)
    targets = muses.filter((m) => webviews.has(m.id));
    if (!targets.length) targets = muses;
  }

  const results = [];
  for (const acct of targets) {
    const brief = buildAwarenessBrief(acct.id);
    const msg = `${brief}\n\n收到请简短回复「收到，已知晓其他号进度，不会撞车」即可。`;
    const r = await injectPromptIntoAccount(acct.id, msg, autoSubmit);
    results.push({ accountId: acct.id, name: acct.name, ...r });
  }
  return results;
}

async function autoExtractLedgerFromChats() {
  await pollAllMusesOnce();
  const muses = getMuseAccounts();
  let added = 0;
  let skipped = 0;

  for (const m of muses) {
    if (!webviews.has(m.id)) continue;
    const rep = await readLatestReplyFromAccount(m.id);
    if (!rep.ok || !rep.latestReply) continue;
    const txt = rep.latestReply;

    // Extract candidate topic names from structured reports or 《...》
    const candidates = [];
    const mTopic = txt.match(/(?:选题|短标题|视频标题|主题)[：:]\s*([^\n\r。；;]{2,36})/);
    if (mTopic && mTopic[1]) candidates.push(mTopic[1].trim());
    const bookMatches = txt.match(/《([^》\n]{2,26})》/g) || [];
    for (const bm of bookMatches) {
      const inner = bm.slice(1, -1).trim();
      // Skip pure dynasty/book citations if we already found explicit topic, or keep meaningful story titles
      if (inner && !candidates.some((c) => c.includes(inner) || inner.includes(c))) {
        candidates.push(inner);
      }
    }

    if (!candidates.length) continue;
    const topic = candidates[0];
    const dups = await window.musehub.checkDuplicateTask(topic, '');
    if (dups && dups.length) {
      skipped++;
      continue;
    }
    const inferredStatus = /(已推|草稿箱.*成功|台账已核对|已回返|推草稿成功)/.test(txt)
      ? '已推草稿'
      : '进行中';
    await window.musehub.addTask({
      accountId: m.id,
      accountName: m.name,
      topic,
      status: inferredStatus,
      note: '从聊天自动提取',
    });
    added++;
  }

  await refreshState();
  showToast(added > 0 ? `✅ 已从聊天自动提取登记 ${added} 条选题（跳过 ${skipped} 条已存在）` : `未发现新选题（已跳过 ${skipped} 条重复或尚未预热副号）`);
}

function renderLedgerPane() {
  const tasks = getTasksList();
  const activeCnt = tasks.filter((t) => t.status !== '已放弃').length;
  if ($('ledgerCountBadge')) $('ledgerCountBadge').textContent = String(activeCnt);

  // Populate account dropdown once / keep selection
  const sel = $('ledgerAcctSelect');
  if (sel) {
    const prev = sel.value;
    sel.innerHTML = '';
    for (const a of getMuseAccounts()) {
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = a.name;
      sel.appendChild(opt);
    }
    if (prev && Array.from(sel.options).some((o) => o.value === prev)) sel.value = prev;
    else if (sel.options.length > 1) sel.selectedIndex = 1; // default Muse-2
  }

  const listWrap = $('ledgerList');
  if (!listWrap) return;
  listWrap.innerHTML = '';

  const q = ledgerSearch.trim().toLowerCase();
  const filtered = tasks.filter((t) => {
    if (ledgerFilter !== 'all' && t.status !== ledgerFilter) return false;
    if (q && !(`${t.topic} ${t.accountName} ${t.note || ''}`.toLowerCase().includes(q))) return false;
    return true;
  });

  if (!filtered.length) {
    listWrap.innerHTML = `<div class="ledger-empty">暂无任务台账记录。<br/>你可以直接在上方输入选题登记，或点「🔍 从聊天自动提取」，或在实时监控页用「🎯 按行一对一拆单」自动批量登记并防撞车！</div>`;
    return;
  }

  const cycleOrder = ['进行中', '已推草稿', '已完成'];
  for (const t of filtered) {
    const stCls = t.status === '进行中' ? 'st-working' : (t.status === '已推草稿' ? 'st-draft' : 'st-done');
    const item = document.createElement('div');
    item.className = 'ledger-item';
    item.innerHTML = `
      <div class="ledger-item-top">
        <div class="ledger-item-left">
          <span class="ledger-acct-pill">${escapeHtml(t.accountName)}</span>
          <span class="mon-status-pill ${stCls}" data-act="cycle-status" style="cursor:pointer" title="点击切换状态（进行中 → 已推草稿 → 已完成）">${escapeHtml(t.status)}</span>
        </div>
        <button class="mini-act mini-act-danger" data-act="del-task" title="删除记录">删</button>
      </div>
      <div class="ledger-topic">${escapeHtml(t.topic)}</div>
      <div class="ledger-item-meta">
        <span>${escapeHtml(t.note || '共享防撞车记录')}</span>
        <span>${formatTimeShort(t.updatedAt)}</span>
      </div>
    `;
    item.onclick = async (ev) => {
      const act = ev.target && ev.target.dataset && ev.target.dataset.act;
      if (act === 'cycle-status') {
        const idx = cycleOrder.indexOf(t.status);
        const next = cycleOrder[(idx + 1) % cycleOrder.length];
        await window.musehub.updateTask(t.id, { status: next });
        await refreshState();
      } else if (act === 'del-task') {
        await window.musehub.deleteTask(t.id);
        await refreshState();
      }
    };
    listWrap.appendChild(item);
  }
}

// ===== Universal Prompt Injection & 3-Tier Guaranteed Direct-Send Engine =====
async function injectPromptIntoAccount(accountId, text, autoSubmit = false) {
  const acct = getAccount(accountId);
  if (!acct) return { ok: false, error: '账号不存在' };

  const entry = ensureWebview(acct);
  if (!readyWebviews.has(accountId)) {
    const ok = await waitForWebviewReady(accountId, 10000);
    if (!ok) {
      return { ok: false, error: '页面加载超时，请先切到该账号确认网络正常' };
    }
    await new Promise((r) => setTimeout(r, 900));
  }

  const findAndFillScript = `
    (function(promptText) {
      const findInput = () => {
        const selectors = [
          'textarea:not([disabled]):not([readonly])',
          'div[contenteditable="true"][role="textbox"]',
          'div[contenteditable="true"].ProseMirror',
          'div[contenteditable="true"]',
          'input[type="text"]:not([disabled])'
        ];
        for (const sel of selectors) {
          const nodes = Array.from(document.querySelectorAll(sel)).filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 60 && r.height > 16;
          });
          if (nodes.length) return nodes[nodes.length - 1];
        }
        return null;
      };
      const target = findInput();
      if (!target) {
        return { ok: false, error: '未找到页面输入框（请确认该账号已登录并停留在对话页）' };
      }
      target.focus();
      if (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT') {
        const proto = target.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(target, promptText);
        else target.value = promptText;
        target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: promptText }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        const range = document.createRange();
        range.selectNodeContents(target);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        document.execCommand('insertText', false, promptText);
        target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: promptText }));
      }
      const curVal = (target.tagName === 'TEXTAREA' || target.tagName === 'INPUT')
        ? (target.value || '')
        : (target.innerText || target.textContent || '');
      return { ok: true, tag: target.tagName, filledLen: curVal.trim().length };
    })(${JSON.stringify(text)});
  `;

  try {
    try { entry.wv.focus(); } catch {}
    const fillRes = await entry.wv.executeJavaScript(findAndFillScript, true);
    if (!fillRes || !fillRes.ok) return fillRes || { ok: false, error: '注入失败' };

    // Fallback: if contenteditable resisted execCommand, use Electron native insertText
    if (fillRes.filledLen === 0 && typeof entry.wv.insertText === 'function') {
      try {
        entry.wv.focus();
        await entry.wv.insertText(text);
      } catch {}
    }

    if (!autoSubmit) {
      return { ok: true, sent: false, method: 'filled_only', tag: fillRes.tag };
    }

    // Give React/SPA time to transition mic icon -> active Send button
    await new Promise((r) => setTimeout(r, 240));

    // Tier 1: Explicit Send button + Composer Proximity Rightmost Button
    const clickSendScript = `
      (function() {
        const selectors = [
          'textarea:not([disabled]):not([readonly])',
          'div[contenteditable="true"][role="textbox"]',
          'div[contenteditable="true"].ProseMirror',
          'div[contenteditable="true"]',
          'input[type="text"]:not([disabled])'
        ];
        let target = null;
        for (const sel of selectors) {
          const nodes = Array.from(document.querySelectorAll(sel)).filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 60 && r.height > 16;
          });
          if (nodes.length) { target = nodes[nodes.length - 1]; break; }
        }
        const isVisBtn = (b) => {
          if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return false;
          const r = b.getBoundingClientRect();
          if (r.width < 14 || r.height < 14) return false;
          const st = window.getComputedStyle(b);
          return st.display !== 'none' && st.visibility !== 'hidden' && parseFloat(st.opacity) > 0.1;
        };
        const fireClick = (btn) => {
          btn.focus();
          btn.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
          btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
          btn.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, cancelable: true }));
          btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
          btn.click();
        };

        // 1A. Explicit send button selectors
        const explicitSels = [
          'button[data-testid*="send" i]',
          'button[aria-label*="Send" i]',
          'button[aria-label*="发送"]',
          'button[aria-label*="提交"]',
          'button[type="submit"]'
        ];
        for (const sel of explicitSels) {
          const btns = Array.from(document.querySelectorAll(sel)).filter(isVisBtn);
          if (btns.length) {
            fireClick(btns[btns.length - 1]);
            return { clicked: true, via: 'explicit:' + sel };
          }
        }

        // 1B. Composer proximity finder (catches unlabeled icon Send buttons like Muse)
        if (target) {
          const tr = target.getBoundingClientRect();
          let box = target.parentElement;
          let bestBox = box;
          for (let i = 0; i < 5 && box && box !== document.body; i++) {
            const br = box.getBoundingClientRect();
            if (br.height > 260) break;
            bestBox = box;
            if (box.querySelectorAll('button, [role="button"]').length >= 1) {
              const cand = Array.from(box.querySelectorAll('button, [role="button"]')).filter((b) => {
                if (!isVisBtn(b) || b.contains(target)) return false;
                const r = b.getBoundingClientRect();
                const hint = ((b.getAttribute('aria-label') || '') + ' ' + (b.getAttribute('title') || '') + ' ' + (b.innerText || '')).toLowerCase();
                if (/(mic|voice|audio|record|语音|麦克风|attach|upload|file|image|photo|图片|文件|附件|加号|stop|停止|cancel|取消)/.test(hint)) return false;
                if (hint.trim() === '+') return false;
                return r.right >= tr.left + tr.width * 0.45 && Math.abs(r.top - tr.top) < 120;
              });
              if (cand.length) {
                cand.sort((a, b) => b.getBoundingClientRect().right - a.getBoundingClientRect().right);
                fireClick(cand[0]);
                return { clicked: true, via: 'proximity' };
              }
            }
            box = box.parentElement;
          }
        }
        return { clicked: false };
      })();
    `;

    const checkClearedScript = `
      (function() {
        const selectors = [
          'textarea:not([disabled]):not([readonly])',
          'div[contenteditable="true"][role="textbox"]',
          'div[contenteditable="true"].ProseMirror',
          'div[contenteditable="true"]',
          'input[type="text"]:not([disabled])'
        ];
        for (const sel of selectors) {
          const nodes = Array.from(document.querySelectorAll(sel)).filter(el => {
            const r = el.getBoundingClientRect();
            return r.width > 60 && r.height > 16;
          });
          if (nodes.length) {
            const t = nodes[nodes.length - 1];
            const v = (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT') ? (t.value || '') : (t.innerText || t.textContent || '');
            return { len: v.trim().length, found: true };
          }
        }
        return { len: 0, found: false };
      })();
    `;

    const clickRes = await entry.wv.executeJavaScript(clickSendScript, true);
    await new Promise((r) => setTimeout(r, 280));
    let chk = await entry.wv.executeJavaScript(checkClearedScript, true);
    if (chk && chk.len === 0) {
      return { ok: true, sent: true, method: (clickRes && clickRes.via) || 'button', tag: fillRes.tag };
    }

    // Tier 2: Trusted Chromium Electron sendInputEvent (Return)
    await entry.wv.executeJavaScript(`
      (function() {
        const selectors = ['textarea:not([disabled])','div[contenteditable="true"][role="textbox"]','div[contenteditable="true"].ProseMirror','div[contenteditable="true"]'];
        for (const sel of selectors) {
          const nodes = Array.from(document.querySelectorAll(sel)).filter(el => el.getBoundingClientRect().width > 60);
          if (nodes.length) { nodes[nodes.length - 1].focus(); break; }
        }
      })();
    `, true);

    if (typeof entry.wv.sendInputEvent === 'function') {
      entry.wv.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
      entry.wv.sendInputEvent({ type: 'char', keyCode: 'Return' });
      entry.wv.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
      await new Promise((r) => setTimeout(r, 320));
      chk = await entry.wv.executeJavaScript(checkClearedScript, true);
      if (chk && chk.len === 0) {
        return { ok: true, sent: true, method: 'trusted_enter', tag: fillRes.tag };
      }

      // Tier 3: Trusted Ctrl+Enter fallback
      entry.wv.sendInputEvent({ type: 'keyDown', keyCode: 'Return', modifiers: ['control'] });
      entry.wv.sendInputEvent({ type: 'keyUp', keyCode: 'Return', modifiers: ['control'] });
      await new Promise((r) => setTimeout(r, 280));
      chk = await entry.wv.executeJavaScript(checkClearedScript, true);
      if (chk && chk.len === 0) {
        return { ok: true, sent: true, method: 'trusted_ctrl_enter', tag: fillRes.tag };
      }
    }

    return { ok: true, sent: false, method: 'filled_only', tag: fillRes.tag };
  } catch (err) {
    return { ok: false, error: err.message || String(err) };
  }
}

async function launchAccountContainer(acct) {
  if (!acct) return;
  showToast(`正在为「${acct.name}」启动独立 Chromium 容器...`);
  const res = await window.musehub.launchIsolatedContainer(acct.id);
  if (res && res.ok) {
    showToast(`📦 已启动 ${acct.name} 独立容器（${res.browser}）`);
  } else {
    showToast(`启动独立容器失败：${(res && res.error) || '未知错误'}`);
  }
}

function renderFpSummary(fp) {
  const el = $('acctFpSummary');
  if (!el) return;
  if (!fp) {
    el.textContent = '保存新账号后将自动生成专属浏览器指纹（UA / GPU / 分辨率 / Canvas / Audio 噪声）';
    return;
  }
  const chromeMatch = String(fp.userAgent || '').match(/Chrome\/([\d.]+)/);
  const chromeVer = chromeMatch ? `Chrome ${chromeMatch[1]}` : (fp.platform || 'Chromium');
  const gpuShort = String(fp.webglRenderer || '').replace(/^ANGLE \([^,]+,\s*/, '').replace(/\s*Direct3D.*$/, '').slice(0, 36);
  el.textContent = `Seed #${fp.seed} · ${fp.platform || ''} · ${chromeVer} · ${fp.screenWidth || 1920}×${fp.screenHeight || 1080} · ${fp.hardwareConcurrency || 8}核/${fp.deviceMemory || 8}G · ${gpuShort || fp.webglVendor || ''} · ${fp.timezone || 'Asia/Shanghai'}`;
}

// ===== Modals =====
function openAccountModal(acct = null) {
  const poolPick = $('acctProxyPoolPick');
  const probeResEl = $('acctProxyProbeResult');
  if (probeResEl) {
    probeResEl.textContent = acct && acct.lastIp
      ? `当前记录：${acct.lastIp}${acct.lastRegion ? ` (${acct.lastRegion})` : ''}${typeof acct.lastLatencyMs === 'number' ? ` · ${acct.lastLatencyMs}ms` : ''}`
      : '';
  }
  const fillPoolPickOptions = (selectedProxy = '') => {
    if (!poolPick) return;
    poolPick.innerHTML = '<option value="">-- 手动填写或走系统默认 --</option>';
    const usedByMap = new Map();
    for (const a of (state.accounts || [])) {
      if (!a.proxy) continue;
      if (!usedByMap.has(a.proxy)) usedByMap.set(a.proxy, []);
      usedByMap.get(a.proxy).push(a.name);
    }
    const pools = Array.isArray(state.proxyPools) ? state.proxyPools : [];
    const seenAddrs = new Set();
    const isSupportedNode = (name) => {
      const upper = String(name || '').toUpperCase();
      if (/越南|🇻🇳|\bVN\b|VIETNAM|印度|孟买|🇮🇳|\bIN\b|INDIA|中国大陆|国内|本地出口|🇨🇳|\bCN\b|俄罗斯|🇷🇺|\bRU\b|马来西亚|🇲🇾|\bMY\b|泰国|🇹🇭|\bTH\b|印尼|印度尼西亚|🇮🇩|\bID\b|土耳其|🇹🇷|\bTR\b|阿联酋|🇦🇪|\bAE\b|伊朗|\bIR\b|朝鲜|\bKP\b/.test(upper)) {
        return false;
      }
      return /日本|东京|大阪|🇯🇵|\bJP\b|JAPAN|韩国|首尔|🇰🇷|\bKR\b|KOREA|台湾|台北|🇹🇼|\bTW\b|TAIWAN|香港|🇭🇰|\bHK\b|HONG\s?KONG|新加坡|狮城|🇸🇬|\bSG\b|SINGAPORE|美国|美西|美东|洛杉矶|硅谷|西雅图|纽约|🇺🇸|\bUS\b|\bUSA\b|英国|伦敦|🇬🇧|\bGB\b|\bUK\b|加拿大|🇨🇦|\bCA\b|澳洲|澳大利亚|🇦🇺|\bAU\b|德国|法兰克福|🇩🇪|\bDE\b|法国|🇫🇷|\bFR\b|荷兰|🇳🇱|\bNL\b|瑞士|🇨🇭|\bCH\b|意大利|🇮🇹|\bIT\b|西班牙|🇪🇸|\bES\b|爱尔兰|🇮🇪|\bIE\b|MUSE-\d+\s*节点/.test(upper);
    };
    for (const pool of pools) {
      const basePort = Number(pool.basePort) || 43001;
      const subAll = (pool.subNodes || []).map((n, origIdx) => ({
        ...n,
        _resolvedAddr: n.directProxy || `http://127.0.0.1:${basePort + origIdx}`,
      }));
      const manAll = (pool.manualNodes || []).map((n, origIdx) => ({
        ...n,
        _resolvedAddr: n.directProxy || `http://127.0.0.1:${basePort + subAll.length + origIdx}`,
      }));
      const nodes = [...manAll, ...subAll].filter((n) => n.enabled !== false && !n.localDead);
      nodes.forEach((n) => {
        const addr = n._resolvedAddr;
        const cleanName = String(n.name || '')
          .replace(/\\U([0-9a-fA-F]{8})/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
          .replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
          .replace(/\s*\(\d{4,5}\)\s*$/, '');
        if (!isSupportedNode(cleanName)) return;
        if (seenAddrs.has(addr)) return;
        seenAddrs.add(addr);
        const proto = String(n.protocol || 'HTTP').toUpperCase();
        const owners = usedByMap.get(addr) || [];
        const lat = typeof n.latencyMs === 'number' ? n.latencyMs : null;
        const latSuffix = n.localDead
          ? ' · 未监听'
          : (lat === null ? ' · 未测' : (lat > 0 ? ` · ${lat}ms` : ' · 超时'));
        const ownerPreview = owners.length <= 3 ? owners.join(', ') : `${owners.slice(0, 3).join(', ')} 等`;
        const boundSuffix = owners.length ? `（绑 ${owners.length}：${ownerPreview}）` : '';
        const opt = document.createElement('option');
        opt.value = addr;
        opt.dataset.tz = n.regionTz || '';
        opt.dataset.latRank = String(n.localDead ? 300000 : (lat === null ? 100000 : (lat > 0 ? lat : 200000)));
        opt.textContent = `${cleanName}${latSuffix}${boundSuffix}`;
        if (selectedProxy && selectedProxy === addr) opt.selected = true;
        poolPick.appendChild(opt);
      });
    }
    // Sort dropdown options by latency ascending (fastest ms -> untested -> timeout)
    const opts = Array.from(poolPick.options).slice(1);
    opts.sort((a, b) => Number(a.dataset.latRank || 100000) - Number(b.dataset.latRank || 100000));
    opts.forEach((o) => poolPick.appendChild(o));
  };
  if (poolPick) {
    fillPoolPickOptions(acct ? acct.proxy : '');
    // Always sync latest proxyPools (latencyMs, localDead, exitIp) from main store!
    window.musehub?.getState?.().then((fresh) => {
      if (fresh && Array.isArray(fresh.proxyPools)) {
        state.proxyPools = fresh.proxyPools;
        fillPoolPickOptions($('acctProxy')?.value || (acct ? acct.proxy : ''));
      }
    }).catch(() => {});
    poolPick.onchange = () => {
      const selOpt = poolPick.options[poolPick.selectedIndex];
      if (poolPick.value && $('acctProxy')) {
        $('acctProxy').value = poolPick.value;
      }
      if (selOpt?.dataset?.tz && $('acctFpTimezone')) {
        $('acctFpTimezone').value = selOpt.dataset.tz;
      }
    };
  }
  if ($('btnModalTestPool')) {
    $('btnModalTestPool').onclick = async () => {
      const fresh = await window.musehub?.getState?.().catch(() => null);
      if (fresh && Array.isArray(fresh.proxyPools)) state.proxyPools = fresh.proxyPools;
      const pools = Array.isArray(state.proxyPools) ? state.proxyPools : [];
      if (!pools.length) return showToast('暂无代理池');
      if (probeResEl) probeResEl.textContent = '⚡ 正在刷新代理池节点延迟...';
      for (const pool of pools) {
        const baseP = Number(pool.basePort) || 43001;
        const subList = (pool.subNodes || []).map((n, idx) => ({ ...n, _origIdx: idx }));
        const manList = (pool.manualNodes || []).map((n, idx) => ({ ...n, _origIdx: subList.length + idx }));
        const all = [...subList, ...manList];
        if (!all.length) continue;
        const res = await window.musehub?.testProxyNodes?.({ nodes: all, basePort: baseP });
        if (res?.ok && Array.isArray(res.results)) {
          const map = new Map(res.results.map((r) => [r.id, r]));
          (pool.subNodes || []).forEach((n) => {
            const hit = map.get(n.id);
            if (hit) { n.latencyMs = hit.latencyMs; n.localDead = hit.localListening === false; }
          });
          (pool.manualNodes || []).forEach((n) => {
            const hit = map.get(n.id);
            if (hit) { n.latencyMs = hit.latencyMs; n.localDead = hit.localListening === false; }
          });
          await window.musehub?.saveProxyPool?.(pool);
        }
      }
      fillPoolPickOptions($('acctProxy')?.value || (acct ? acct.proxy : ''));
      if (probeResEl) probeResEl.textContent = '✅ 代理池延迟已刷新';
      showToast('✅ 代理池全部节点延迟已刷新');
    };
  }
  if ($('btnModalProbeIp')) {
    $('btnModalProbeIp').onclick = async () => {
      if (!acct) return showToast('请先保存新账号后再测 IP');
      const curProxy = ($('acctProxy')?.value || '').trim();
      if (probeResEl) probeResEl.textContent = '🌐 正在检测出口 IP、地区与延迟...';
      await window.musehub.updateAccount(acct.id, { proxy: curProxy });
      const res = await window.musehub.probeAccountIp(acct.id);
      if (res?.ok) {
        const txt = `✅ 出口 IP：${res.ip}${res.region ? ` (${res.region})` : ''}${typeof res.latencyMs === 'number' ? ` · ${res.latencyMs}ms` : ''}`;
        if (probeResEl) probeResEl.textContent = txt;
        await refreshState();
        showToast(txt);
      } else {
        const errTxt = `❌ 测 IP 失败：${res?.error || '超时'}`;
        if (probeResEl) probeResEl.textContent = errTxt;
        showToast(errTxt);
      }
    };
  }
  const sel = $('acctPlatform');
  sel.innerHTML = '';
  for (const p of state.platforms.filter((x) => !x.isLocalDesktop)) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    sel.appendChild(o);
  }
  if (acct) {
    $('modalAccountTitle').textContent = `编辑账号 · ${acct.name}`;
    $('editAccountId').value = acct.id;
    sel.value = acct.platform;
    sel.disabled = false;
    $('acctName').value = acct.name;
    $('acctUrl').value = acct.url;
    $('acctProxy').value = acct.proxy || '';
    $('acctNote').value = acct.note || '';
    $('acctIsMaster').checked = Boolean(acct.isMaster);
    $('btnDeleteAccount').classList.remove('hidden');

    const fp = acct.fingerprint || null;
    if ($('acctFpEnabled')) $('acctFpEnabled').checked = fp ? fp.enabled !== false : true;
    if ($('acctFpWebrtc')) $('acctFpWebrtc').checked = fp ? fp.webrtcBlock !== false : true;
    const tzSelect = $('acctFpTimezone');
    if (tzSelect) {
      const targetTz = (fp && fp.timezone) || 'Asia/Shanghai';
      if (!Array.from(tzSelect.options).some((o) => o.value === targetTz)) {
        const dynOpt = document.createElement('option');
        dynOpt.value = targetTz;
        dynOpt.textContent = `${targetTz} (自定义/自动对齐)`;
        tzSelect.appendChild(dynOpt);
      }
      tzSelect.value = targetTz;
    }
    renderFpSummary(fp);
    if ($('btnRegenFp')) $('btnRegenFp').classList.remove('hidden');
    if ($('btnLaunchContainerFromModal')) $('btnLaunchContainerFromModal').classList.remove('hidden');
  } else {
    const plat = getPlatformMeta(selectedPlatform === 'desktop' ? 'muse' : selectedPlatform);
    const nextNum = state.accounts.filter((a) => a.platform === plat.id).length + 1;
    $('modalAccountTitle').textContent = '新增独立隔离账号';
    $('editAccountId').value = '';
    sel.value = plat.id;
    sel.disabled = false;
    $('acctName').value = `${plat.name}-${nextNum}`;
    $('acctUrl').value = plat.defaultUrl;
    $('acctProxy').value = '';
    $('acctNote').value = '';
    $('acctIsMaster').checked = false;
    $('btnDeleteAccount').classList.add('hidden');

    if ($('acctFpEnabled')) $('acctFpEnabled').checked = true;
    if ($('acctFpWebrtc')) $('acctFpWebrtc').checked = true;
    if ($('acctFpTimezone')) $('acctFpTimezone').value = 'Asia/Shanghai';
    renderFpSummary(null);
    if ($('btnRegenFp')) $('btnRegenFp').classList.add('hidden');
    if ($('btnLaunchContainerFromModal')) $('btnLaunchContainerFromModal').classList.add('hidden');
  }
  $('modalAccount').classList.remove('hidden');
}

function openAddDesktopModal() {
  $('dtName').value = '';
  $('dtKeyword').value = '';
  $('dtExePath').value = '';
  $('dtNote').value = '';
  $('modalAddDesktop').classList.remove('hidden');
}

let batchAddMode = 'seq'; // 'seq' | 'lines'

function buildBatchAddItems() {
  const platId = $('batchPlatform').value || 'muse';
  const plat = getPlatformMeta(platId);
  const items = [];
  if (batchAddMode === 'seq') {
    const prefix = $('batchPrefix').value.trim() || `${plat.name}-`;
    const startNum = Math.max(1, parseInt($('batchStartNum').value, 10) || 1);
    const count = Math.max(1, Math.min(30, parseInt($('batchCount').value, 10) || 1));
    const startProxy = $('batchStartProxy').value.trim();
    const autoInc = $('batchAutoIncPort').checked;
    const note = $('batchNote').value.trim();

    const portMatch = startProxy.match(/^(.*:)(\d{2,5})$/);
    for (let i = 0; i < count; i++) {
      let proxy = startProxy;
      if (autoInc && portMatch) {
        const nextPort = parseInt(portMatch[2], 10) + i;
        proxy = `${portMatch[1]}${nextPort}`;
      }
      items.push({
        platform: platId,
        name: `${prefix}${startNum + i}`,
        url: plat.defaultUrl,
        proxy,
        note,
      });
    }
  } else {
    const lines = $('batchLinesText').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    for (const line of lines) {
      let parts;
      if (line.includes('|')) parts = line.split('|');
      else if (line.includes('----')) parts = line.split('----');
      else if (line.includes(',')) parts = line.split(',');
      else parts = [line];
      const name = (parts[0] || '').trim();
      if (!name) continue;
      items.push({
        platform: platId,
        name,
        url: plat.defaultUrl,
        proxy: (parts[1] || '').trim(),
        note: (parts[2] || '').trim(),
      });
    }
  }
  return items;
}

function renderBatchAddPreview() {
  const items = buildBatchAddItems();
  const box = $('batchPreviewBox');
  if (!items.length) {
    box.textContent = '暂无待添加账号';
    return;
  }
  const lines = items.slice(0, 12).map((it, idx) => `${idx + 1}. ${it.name}  |  ${it.proxy || '系统默认代理'}${it.note ? `  |  ${it.note}` : ''}`);
  if (items.length > 12) lines.push(`... 共 ${items.length} 个账号`);
  box.textContent = `预览（将创建 ${items.length} 个独立隔离分区）：\n` + lines.join('\n');
}

function openBatchAddModal() {
  const sel = $('batchPlatform');
  sel.innerHTML = '';
  for (const p of state.platforms.filter((x) => !x.isLocalDesktop)) {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    sel.appendChild(o);
  }
  const initPlat = selectedPlatform === 'local_ai' ? 'muse' : selectedPlatform;
  sel.value = initPlat;
  const plat = getPlatformMeta(initPlat);
  const existCnt = state.accounts.filter((a) => a.platform === initPlat).length;
  $('batchPrefix').value = `${plat.name}-`;
  $('batchStartNum').value = String(existCnt + 1);
  $('batchCount').value = '4';
  $('batchStartProxy').value = '';
  $('batchNote').value = '';
  $('batchLinesText').value = '';
  batchAddMode = 'seq';
  $('btnBatchModeSeq').className = 'btn-primary btn-xs';
  $('btnBatchModeLines').className = 'btn-ghost btn-xs';
  $('batchSeqPanel').classList.remove('hidden');
  $('batchLinesPanel').classList.add('hidden');
  renderBatchAddPreview();
  $('modalBatchAdd').classList.remove('hidden');
}

function openDispatchModal() {
  if (dispatchChecked.size === 0) {
    getSubMuses().forEach((a) => dispatchChecked.add(a.id));
  }
  renderDispatchTargets();
  $('dispatchLog').classList.add('hidden');
  $('modalDispatch').classList.remove('hidden');
}

function renderDispatchTargets() {
  const wrap = $('dispatchTargets');
  wrap.innerHTML = '';
  for (const a of state.accounts) {
    const checked = dispatchChecked.has(a.id);
    const el = document.createElement('div');
    el.className = `t-chip ${checked ? 'checked' : ''}`;
    el.textContent = `${checked ? '☑' : '☐'} [${getPlatformMeta(a.platform).name}] ${a.name}`;
    el.onclick = () => {
      if (dispatchChecked.has(a.id)) dispatchChecked.delete(a.id);
      else dispatchChecked.add(a.id);
      renderDispatchTargets();
    };
    wrap.appendChild(el);
  }
}

let activeDesktopExePath = '';

function openDesktopModal(preset = null) {
  const row = $('desktopPresetRow');
  row.innerHTML = '';
  for (const t of state.desktopTargets || []) {
    const b = document.createElement('button');
    b.className = 'btn-ghost btn-xs';
    b.textContent = t.name;
    b.onclick = () => {
      $('desktopKeyword').value = t.keyword;
      activeDesktopExePath = t.exePath || '';
    };
    row.appendChild(b);
  }
  if (preset) {
    $('desktopKeyword').value = preset.keyword;
    activeDesktopExePath = preset.exePath || '';
  } else if (state.desktopTargets && state.desktopTargets.length) {
    $('desktopKeyword').value = state.desktopTargets[0].keyword;
    activeDesktopExePath = state.desktopTargets[0].exePath || '';
  }
  $('desktopResult').classList.add('hidden');
  $('modalDesktop').classList.remove('hidden');
}

function openMcpModal() {
  const cfg = {
    mcpServers: {
      musehub: {
        url: `http://127.0.0.1:${state.mcp.port}/mcp`,
        headers: {
          Authorization: `Bearer ${state.mcp.token}`,
        },
      },
    },
  };
  $('mcpConfigJson').value = JSON.stringify(cfg, null, 2);
  $('mcpStatusPill').textContent = state.mcpRunning
    ? `运行中 · http://127.0.0.1:${state.mcp.port}/mcp`
    : '未启动';
  $('secConfirmDesktop').checked = Boolean(state.security.requireConfirmOnMcpDesktopHandoff);
  $('secAllowAutoSubmit').checked = Boolean(state.security.allowAutoSubmitFromMcp);
  $('modalMcp').classList.remove('hidden');
}

// ===== Event Wiring =====
function bindEvents() {
  document.querySelectorAll('.close-modal').forEach((btn) => {
    btn.onclick = () => $(btn.dataset.close).classList.add('hidden');
  });

  $('acctPlatform').onchange = () => {
    if (!$('editAccountId').value) {
      const p = getPlatformMeta($('acctPlatform').value);
      const nextNum = state.accounts.filter((a) => a.platform === p.id).length + 1;
      $('acctName').value = `${p.name}-${nextNum}`;
      $('acctUrl').value = p.defaultUrl;
    }
  };

  if ($('btnAddCustomPlatform')) {
    $('btnAddCustomPlatform').onclick = () => {
      if (typeof window.AIHUBOpenAddAgentModal === 'function') {
        window.AIHUBOpenAddAgentModal(() => {
          if ($('customPlatName')) $('customPlatName').value = '';
          if ($('customPlatUrl')) $('customPlatUrl').value = '';
          if ($('customPlatIcon')) $('customPlatIcon').value = '';
          if ($('customPlatColor')) $('customPlatColor').value = '#6366f1';
          if ($('customPlatAutoAcct')) $('customPlatAutoAcct').checked = true;
          $('modalAddPlatform')?.classList.remove('hidden');
          $('customPlatName')?.focus();
        });
        return;
      }
      if ($('customPlatName')) $('customPlatName').value = '';
      if ($('customPlatUrl')) $('customPlatUrl').value = '';
      if ($('customPlatIcon')) $('customPlatIcon').value = '';
      if ($('customPlatColor')) $('customPlatColor').value = '#6366f1';
      if ($('customPlatAutoAcct')) $('customPlatAutoAcct').checked = true;
      $('modalAddPlatform')?.classList.remove('hidden');
      $('customPlatName')?.focus();
    };
  }
  document.querySelectorAll('#customPlatEmojiBar [data-emoji]').forEach((b) => {
    b.onclick = () => {
      if ($('customPlatIcon')) $('customPlatIcon').value = b.dataset.emoji;
    };
  });
  if ($('btnAutoFavicon')) {
    $('btnAutoFavicon').onclick = () => {
      const raw = ($('customPlatUrl')?.value || '').trim();
      if (!raw) return showToast('请先输入网页地址');
      try {
        const u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
        if ($('customPlatIcon')) $('customPlatIcon').value = `https://www.google.com/s2/favicons?domain=${encodeURIComponent(u.hostname)}&sz=64`;
        showToast(`已填入 ${u.hostname} 官方图标`);
      } catch {
        showToast('网址格式不正确');
      }
    };
  }
  if ($('btnSaveCustomPlatform')) {
    $('btnSaveCustomPlatform').onclick = async () => {
      const name = ($('customPlatName')?.value || '').trim();
      const defaultUrl = ($('customPlatUrl')?.value || '').trim();
      const icon = ($('customPlatIcon')?.value || '').trim();
      const color = ($('customPlatColor')?.value || '#6366f1').trim();
      const autoCreateAccount = Boolean($('customPlatAutoAcct')?.checked);
      if (!name || !defaultUrl) return showToast('请填写网站名称和网址');
      try {
        const res = await window.musehub.addCustomPlatform({ name, defaultUrl, icon, color, autoCreateAccount });
        $('modalAddPlatform')?.classList.add('hidden');
        selectedPlatform = res.platform.id;
        await refreshState();
        if (res.account) {
          document.querySelector('.studio-nav-btn[data-wb-view="workspace"]')?.click();
          activateAccount(res.account.id);
        }
        showToast(`✅ 已添加「${res.platform.name}」到左侧栏`);
      } catch (err) {
        showToast(`添加失败: ${err.message}`);
      }
    };
  }

  if (typeof renderAccounts === 'function' && typeof refreshState === 'function') {
    window.refreshState = refreshState;
    window.openAccountModal = openAccountModal;
    Object.defineProperty(window, 'activeAccountId', { get: () => activeAccountId, configurable: true });
    Object.defineProperty(window, 'state', { get: () => state, configurable: true });
  }
  function ensureQuotaPopover() {
    let pop = document.getElementById('acctQuotaPopover');
    if (!pop) {
      pop = document.createElement('div');
      pop.id = 'acctQuotaPopover';
      pop.className = 'hidden';
      document.body.appendChild(pop);
    }
    return pop;
  }

  let _aqpHideTimer = null;
  $('accountList')?.addEventListener('mouseover', (ev) => {
    const card = ev.target.closest('.acct-v2[data-id]');
    if (!card) return;
    const acct = (state?.accounts || []).find((a) => a.id === card.dataset.id);
    if (!acct || acct.platform !== 'muse') return;
    if (_aqpHideTimer) { clearTimeout(_aqpHideTimer); _aqpHideTimer = null; }
    const pop = ensureQuotaPopover();
    const snap = liveStatusMap.get(acct.id);
    const isOnline = snap?.state === 'ready' || snap?.state === 'busy' || webviews.has(acct.id);
    const isExpired = snap?.state === 'login' || acct.quotaStatus === '需重登';
    const statusCls = isExpired ? 'is-err' : (isOnline ? '' : 'is-idle');
    const statusTxt = isExpired ? '● 需重登' : (isOnline ? '● 在线可用' : '● 休眠待机');
    const usedPct = typeof acct.quotaUsedPct === 'number'
      ? Math.max(0, Math.min(100, acct.quotaUsedPct))
      : (() => { const m = String(acct.quotaPct || '').match(/(\d+)%/); return m ? Math.max(0, 100 - Number(m[1])) : 0; })();
    const planLabel = acct.quotaPlanLabel || '免费版';
    const resetTxt = acct.quotaResetText || '待同步重置日';
    const remainTxt = acct.quotaRemainText || '剩余 待查';
    const cdMs = (typeof acct.videoCooldownUntil === 'number' && acct.videoCooldownUntil > Date.now())
      ? (acct.videoCooldownUntil - Date.now()) : 0;
    const hasVideoStats = typeof acct.videoCount24h === 'number' || typeof acct.videoCount7d === 'number' || cdMs > 0;
    const cdPct = cdMs > 0 ? Math.max(5, Math.min(100, Math.round((cdMs / (24 * 3600 * 1000)) * 100))) : 0;
    const cdUntilTxt = cdMs > 0 ? (() => {
      const d = new Date(acct.videoCooldownUntil);
      return `至 ${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    })() : (hasVideoStats ? '无冷却记录' : '尚未触发记录');
    const c24 = typeof acct.videoCount24h === 'number' ? acct.videoCount24h : 0;
    const c7d = typeof acct.videoCount7d === 'number' ? acct.videoCount7d : 0;
    const vBoxCls = cdMs > 0 ? '' : 'is-ready';
    const vBadgeTxt = cdMs > 0 ? '24h 冷却中' : (hasVideoStats ? '有记录' : '未检测');
    const vStatusTxt = cdMs > 0 ? `剩余 ${formatCooldownShort(cdMs)}` : (hasVideoStats ? '正常' : '待触发');

    pop.innerHTML = `
      <div class="aqp-hdr">
        <span class="aqp-title">${escapeHtml(acct.name)} <span class="aqp-plat">Muse</span></span>
        <span class="aqp-online ${statusCls}">${statusTxt}</span>
      </div>
      <div class="aqp-row">
        <span>${escapeHtml(planLabel)}</span>
        <div class="aqp-bar"><div class="aqp-bar-fill" style="width:${usedPct}%"></div></div>
        <span class="aqp-pct">${usedPct}%</span>
      </div>
      <div class="aqp-row">
        <span style="color:var(--muted,#64748b);">${escapeHtml(resetTxt)}</span>
        <span class="aqp-extra-pill">${escapeHtml(remainTxt)}</span>
      </div>
      <div class="aqp-video-box ${vBoxCls}">
        <div class="aqp-v-hdr">
          <span>🎬 视频生成额度</span>
          <span class="aqp-v-badge">${vBadgeTxt}</span>
        </div>
        <div class="aqp-row" style="margin-bottom:0;">
          <div class="aqp-v-bar"><div class="aqp-v-bar-fill" style="width:${cdPct}%"></div></div>
          <span style="font-weight:700;font-size:11px;white-space:nowrap;">${vStatusTxt}</span>
        </div>
        <div class="aqp-v-ftr">
          <span>24h: ${c24} 条 · 7天: ${c7d} 条</span>
          <span>${cdUntilTxt}</span>
        </div>
      </div>
    `;
    const r = card.getBoundingClientRect();
    const top = Math.max(12, Math.min(window.innerHeight - 230, r.top));
    const left = Math.min(window.innerWidth - 300, r.right + 10);
    pop.style.top = `${top}px`;
    pop.style.left = `${left}px`;
    pop.classList.remove('hidden');
  });

  $('accountList')?.addEventListener('mouseout', (ev) => {
    const related = ev.relatedTarget;
    if (related && related.closest && related.closest('.acct-v2[data-id]')) return;
    _aqpHideTimer = setTimeout(() => {
      document.getElementById('acctQuotaPopover')?.classList.add('hidden');
    }, 120);
  });

  // ===== Account Status Filter, Batch Select & Group Manager Event Bindings =====

  // Intercept checkbox clicks on account cards (hover-to-check automatically opens batch bar)
  $('accountList')?.addEventListener('click', (ev) => {
    const cb = ev.target.closest('.acct-batch-cb');
    if (!cb) return;
    ev.stopPropagation();
    const card = cb.closest('[data-id]');
    if (!card) return;
    const id = card.dataset.id;
    if (cb.checked) {
      sideSelectedIds.add(id);
      sideBatchMode = true;
      document.body.classList.add('has-batch-sel');
      $('sideBatchBar')?.classList.remove('hidden');
    } else {
      sideSelectedIds.delete(id);
      if (sideSelectedIds.size === 0 && !sideBatchMode) {
        document.body.classList.remove('has-batch-sel');
      }
    }
  }, true);

  $('btnAcctBatchToggle')?.addEventListener('click', () => {
    sideBatchMode = !sideBatchMode;
    document.body.classList.toggle('has-batch-sel', sideBatchMode);
    $('sideBatchBar')?.classList.toggle('hidden', !sideBatchMode);
    if (!sideBatchMode) {
      sideSelectedIds.clear();
      sideStatusFilter = 'all';
      if ($('sideStatusFilter')) $('sideStatusFilter').value = 'all';
    }
    renderAccounts();
  });

  $('btnSideBatchClose')?.addEventListener('click', () => {
    sideBatchMode = false;
    sideSelectedIds.clear();
    sideStatusFilter = 'all';
    document.body.classList.remove('has-batch-sel');
    if ($('sideStatusFilter')) $('sideStatusFilter').value = 'all';
    $('sideBatchBar')?.classList.add('hidden');
    renderAccounts();
  });

  $('sideStatusFilter')?.addEventListener('change', (ev) => {
    sideStatusFilter = ev.target.value || 'all';
    renderAccounts();
  });

  $('btnSideBatchAll')?.addEventListener('click', () => {
    const cards = Array.from(document.querySelectorAll('#accountList [data-id]'));
    const allIds = cards.map((c) => c.dataset.id).filter(Boolean);
    const allSelected = allIds.length > 0 && allIds.every((id) => sideSelectedIds.has(id));
    if (allSelected) allIds.forEach((id) => sideSelectedIds.delete(id));
    else allIds.forEach((id) => sideSelectedIds.add(id));
    renderAccounts();
  });

  $('btnSideBatchGroup')?.addEventListener('click', () => {
    openAcctGroupManager(Array.from(sideSelectedIds));
  });

  $('btnSideBatchDel')?.addEventListener('click', async () => {
    const ids = Array.from(sideSelectedIds);
    if (!ids.length) return showToast('请先勾选要删除的账号');
    if (!confirm(`确定要批量删除已勾选的 ${ids.length} 个账号吗？此操作不可撤销。`)) return;
    let ok = 0;
    for (const id of ids) {
      try {
        await window.musehub.deleteAccount(id);
        sideSelectedIds.delete(id);
        ok++;
      } catch {}
    }
    await refreshState();
    showToast(`已批量删除 ${ok} 个账号`);
  });

  // ===== Account Group & Batch Manager Modal =====
  const agmSelected = new Set();

  function renderAgmModal() {
    const groups = getAllAccountGroups();
    const chipsBox = $('agmGroupChips');
    if (chipsBox) {
      if (!groups.length) {
        chipsBox.innerHTML = '<span class="agm-sec-hint">暂无账号分组，可在下方勾选账号创建分组</span>';
      } else {
        chipsBox.innerHTML = groups.map(([g, cnt]) =>
          `<span class="agm-group-chip">${escapeHtml(g)} (${cnt}) <button type="button" data-dissolve="${escapeHtml(g)}" title="解散分组">解散</button></span>`
        ).join('');
        chipsBox.querySelectorAll('[data-dissolve]').forEach((btn) => {
          btn.onclick = async () => {
            const gName = btn.getAttribute('data-dissolve');
            const targets = (state.accounts || []).filter((a) => String(a.group || '').trim() === gName);
            for (const a of targets) {
              await window.musehub.updateAccount(a.id, { group: '' });
            }
            await refreshState();
            renderAgmModal();
            showToast(`已解散分组「${gName}」（${targets.length} 个账号已设为未分组）`);
          };
        });
      }
    }

    const scopeSel = $('agmScopeFilter');
    if (scopeSel) {
      const prevScope = scopeSel.value || 'all';
      scopeSel.querySelectorAll('option[data-dyn-g]').forEach((o) => o.remove());
      for (const [g, cnt] of groups) {
        const opt = document.createElement('option');
        opt.value = `group:${g}`;
        opt.textContent = `分组：${g} (${cnt})`;
        opt.setAttribute('data-dyn-g', '1');
        scopeSel.appendChild(opt);
      }
      if (Array.from(scopeSel.options).some((o) => o.value === prevScope)) scopeSel.value = prevScope;
      else scopeSel.value = 'all';
    }

    const platVal = $('agmPlatFilter')?.value || 'all';
    const scopeVal = $('agmScopeFilter')?.value || 'all';
    const q = ($('agmSearch')?.value || '').trim().toLowerCase();
    const filtered = (state.accounts || []).filter((a) => {
      if (platVal !== 'all' && a.platform !== platVal) return false;
      if (!matchesAccountStatus(a, scopeVal)) return false;
      if (q) {
        const hay = `${a.name || ''} ${a.group || ''} ${getPlatformMeta(a.platform)?.name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    if ($('agmSelectedCount')) $('agmSelectedCount').textContent = `已选 ${agmSelected.size} 个账号`;
    const listEl = $('agmList');
    if (!listEl) return;
    if (!filtered.length) {
      listEl.innerHTML = '<div class="agm-row" style="justify-content:center;color:var(--muted);">当前筛选条件下没有账号</div>';
      return;
    }
    listEl.innerHTML = filtered.map((a) => {
      const pName = getPlatformMeta(a.platform)?.name || a.platform;
      const gTag = a.group ? `<span class="acct-group-pill">${escapeHtml(a.group)}</span>` : '';
      return `<label class="agm-row" data-agm-id="${escapeHtml(a.id)}">
        <input type="checkbox" ${agmSelected.has(a.id) ? 'checked' : ''} />
        <span class="agm-row-name">${escapeHtml(a.name)}${gTag}</span>
        <span class="agm-row-plat">${escapeHtml(pName)}</span>
      </label>`;
    }).join('');

    listEl.querySelectorAll('.agm-row input[type="checkbox"]').forEach((cb) => {
      cb.onchange = () => {
        const id = cb.closest('.agm-row')?.getAttribute('data-agm-id');
        if (!id) return;
        if (cb.checked) agmSelected.add(id);
        else agmSelected.delete(id);
        if ($('agmSelectedCount')) $('agmSelectedCount').textContent = `已选 ${agmSelected.size} 个账号`;
      };
    });
  }

  function openAcctGroupManager(preselectIds = []) {
    agmSelected.clear();
    (preselectIds || []).forEach((id) => agmSelected.add(id));
    const platSel = $('agmPlatFilter');
    if (platSel) {
      const plats = Array.from(new Set((state.accounts || []).map((a) => a.platform)));
      platSel.innerHTML = '<option value="all">全部平台</option>' + plats.map((pid) => {
        const p = getPlatformMeta(pid);
        return `<option value="${escapeHtml(pid)}">${escapeHtml(p?.name || pid)}</option>`;
      }).join('');
      platSel.value = 'all';
    }
    if ($('agmScopeFilter')) $('agmScopeFilter').value = 'all';
    if ($('agmSearch')) $('agmSearch').value = '';
    if ($('agmTargetGroup')) $('agmTargetGroup').value = '';
    renderAgmModal();
    $('modalAcctGroupMgr')?.classList.remove('hidden');
  }

  $('btnAcctGroupManager')?.addEventListener('click', () => openAcctGroupManager(Array.from(sideSelectedIds)));
  $('agmPlatFilter')?.addEventListener('change', renderAgmModal);
  $('agmScopeFilter')?.addEventListener('change', renderAgmModal);
  $('agmSearch')?.addEventListener('input', renderAgmModal);
  $('agmSelectAll')?.addEventListener('click', () => {
    document.querySelectorAll('#agmList .agm-row[data-agm-id]').forEach((row) => {
      const id = row.getAttribute('data-agm-id');
      if (id) agmSelected.add(id);
    });
    renderAgmModal();
  });
  $('agmClearSel')?.addEventListener('click', () => {
    agmSelected.clear();
    renderAgmModal();
  });
  $('agmApplyGroup')?.addEventListener('click', async () => {
    const gName = ($('agmTargetGroup')?.value || '').trim();
    if (!gName) return showToast('请输入目标分组名称');
    const ids = Array.from(agmSelected);
    if (!ids.length) return showToast('请先勾选要分组的账号');
    for (const id of ids) {
      await window.musehub.updateAccount(id, { group: gName });
    }
    await refreshState();
    renderAgmModal();
    showToast(`已将 ${ids.length} 个账号加入分组「${gName}」`);
  });
  $('agmRemoveGroup')?.addEventListener('click', async () => {
    const ids = Array.from(agmSelected);
    if (!ids.length) return showToast('请先勾选要移出分组的账号');
    for (const id of ids) {
      await window.musehub.updateAccount(id, { group: '' });
    }
    await refreshState();
    renderAgmModal();
    showToast(`已将 ${ids.length} 个账号移出分组`);
  });
  $('agmBatchDelete')?.addEventListener('click', async () => {
    const ids = Array.from(agmSelected);
    if (!ids.length) return showToast('请先勾选要删除的账号');
    if (!confirm(`确定要批量删除已选的 ${ids.length} 个账号吗？此操作不可撤销。`)) return;
    let ok = 0;
    for (const id of ids) {
      try {
        await window.musehub.deleteAccount(id);
        agmSelected.delete(id);
        sideSelectedIds.delete(id);
        ok++;
      } catch {}
    }
    await refreshState();
    renderAgmModal();
    showToast(`已批量删除 ${ok} 个账号`);
  });

  if ($('sideAcctSearch')) {
    $('sideAcctSearch').oninput = () => renderAccounts();
  }
  if ($('btnSortAcctsByNum')) {
    $('btnSortAcctsByNum').onclick = async () => {
      localStorage.removeItem(`aihub_acct_order_${selectedPlatform}`);
      const plat = getPlatformMeta(selectedPlatform);
      const platAccts = state.accounts.filter((a) => a.platform === selectedPlatform);
      if (platAccts.length > 1) {
        const prefix = `${plat.name}-`;
        // Keep the master account ("主控") as #1, keep existing Muse-2..N in numeric order, then all remaining accounts in natural order
        const isMaster = (a) => /主控/.test(String(a.name || ''));
        const escPlat = plat.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const stdRe = new RegExp(`^${escPlat}-(\\d+)$`, 'i');
        const masters = platAccts.filter(isMaster);
        const others = platAccts.filter((a) => !isMaster(a)).sort((a, b) => {
          const am = String(a.name || '').match(stdRe);
          const bm = String(b.name || '').match(stdRe);
          if (am && bm) return Number(am[1]) - Number(bm[1]);
          if (am) return -1;
          if (bm) return 1;
          return String(a.name || '').localeCompare(String(b.name || ''), 'zh-CN', { numeric: true, sensitivity: 'base' });
        });
        const startIdx = masters.length > 0 ? 2 : 1;
        let renamed = 0;
        for (let i = 0; i < others.length; i++) {
          const targetName = `${prefix}${startIdx + i}`;
          if (others[i].name !== targetName) {
            try {
              await window.musehub.updateAccount(others[i].id, { name: targetName });
              renamed++;
            } catch {}
          }
        }
        await refreshState();
        renderAccounts();
        showToast(renamed > 0
          ? `✅ 已将 ${renamed} 个账号统一规范为 ${prefix}${startIdx} ~ ${prefix}${startIdx + others.length - 1} 并按顺序排齐`
          : '✅ 全部账号已按顺序排齐');
        return;
      }
      renderAccounts();
      showToast('已按默认编号重新排序');
    };
  }
  if ($('btnSyncMuseAvatars')) {
    $('btnSyncMuseAvatars').onclick = async () => {
      const allPlatAccts = state.accounts.filter((a) => a.platform === selectedPlatform);
      if (!allPlatAccts.length) return showToast('当前平台暂无账号');
      // 1) For Muse: run DieHao-style direct HTTP protocol quota fetch across ALL accounts (including sleeping ones!)
      if (selectedPlatform === 'muse' && typeof window.musehub?.fetchMuseQuotaDirect === 'function') {
        showToast(`⚡ 正在通过协议直连同步全部 ${allPlatAccts.length} 个 Muse 的真实额度（含休眠号）...`);
        let okCnt = 0;
        const batchSize = 5;
        for (let i = 0; i < allPlatAccts.length; i += batchSize) {
          const slice = allPlatAccts.slice(i, i + batchSize);
          const resList = await Promise.allSettled(slice.map((a) => window.musehub.fetchMuseQuotaDirect(a.id)));
          resList.forEach((r) => { if (r.status === 'fulfilled' && r.value?.ok) okCnt++; });
          await refreshState();
        }
        showToast(`✅ 协议直连同步完成：${okCnt}/${allPlatAccts.length} 个 Muse 已更新真实额度`);
        return;
      }
      const targets = allPlatAccts.filter((a) => webviews.has(a.id));
      if (!targets.length) return showToast('请先打开或预热至少 1 个账号窗口');
      showToast(`🔄 正在从 ${targets.length} 个在线窗口抓取头像与额度...`);
      let updated = 0;
      let quotaUpdated = 0;
      let lastDebug = '';
      for (const acc of targets) {
        const entry = webviews.get(acc.id);
        if (!entry) continue;
        try {
          const info = await entry.wv.executeJavaScript(`(async () => {
            const sleep = (ms) => new Promise(r => setTimeout(r, ms));
            const realClick = (el) => {
              if (!el) return;
              try {
                el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
                el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
                el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
                el.click();
              } catch { try { el.click(); } catch {} }
            };
            const dbg = [];
            const imgs = Array.from(document.querySelectorAll('img')).filter(i => {
              if (!i.src || /\\.svg(\\?|$)|data:image\\/svg|favicon|calendar|file|doc|md|icon|logo/i.test(i.src)) return false;
              const r = i.getBoundingClientRect();
              if (r.width < 28 || r.width > 120 || Math.abs(r.width - r.height) > 10) return false;
              const cs = getComputedStyle(i);
              const isRound = /50%|999|9999/.test(cs.borderRadius) || parseFloat(cs.borderRadius) >= r.width * 0.4;
              return isRound || /avatar|profile|user|head|jolly/i.test(i.src + ' ' + i.alt + ' ' + i.className);
            });
            const avatar = imgs.find(i => /avatar|profile|head|jolly/i.test(i.src + ' ' + i.alt + ' ' + i.className))?.src || imgs[0]?.src || '';

            const parseUsage = () => {
              const txt = document.body.innerText || '';
              if (!(txt.includes('使用情况') && (txt.includes('额外的使用额度') || txt.includes('周限额重置时间') || txt.includes('词元')))) return null;
              const seg = txt.slice(txt.indexOf('使用情况'), txt.indexOf('使用情况') + 500);
              const extraM = seg.match(/额外的使用额度[\\s\\S]{0,120}?已使用\\s*(\\d+(?:\\.\\d+)?)\\s*%[\\s\\S]{0,40}?剩余\\s*([\\d.]+\\s*(?:亿|万)?)(?:个?词元)?/);
              const freeM = seg.match(/免费版[\\s\\S]{0,120}?已使用\\s*(\\d+(?:\\.\\d+)?)\\s*%/);
              if (extraM) {
                const used = Math.min(100, Math.max(0, Number(extraM[1])));
                return { quotaPct: '可用 ' + Math.round(100 - used) + '%', remainText: '剩余 ' + extraM[2].replace(/\\s+/g, '') };
              }
              if (freeM) {
                const used = Math.min(100, Math.max(0, Number(freeM[1])));
                return { quotaPct: '可用 ' + Math.round(100 - used) + '%', remainText: used >= 100 ? '周额度已满' : '免费版可用' };
              }
              return null;
            };

            let parsed = null;
            if (typeof window.__museReplayQuotaApi === 'function') {
              try { parsed = await window.__museReplayQuotaApi(); } catch {}
            }
            if (!parsed) parsed = parseUsage();
            let autoOpened = false;
            if (!parsed) {
              // Strictly avoid bottom chat-input buttons (like '+' file upload which opens OS file picker!)
              const isSafeTrigger = (el) => {
                const label = ((el.getAttribute('aria-label') || '') + ' ' + (el.title || '') + ' ' + (el.innerText || '')).trim();
                if (/[+＋]|upload|attach|file|image|photo|上传|附件|图片|麦克风|语音|mic|send|发送/i.test(label)) return false;
                if (el.querySelector && el.querySelector('input[type="file"]')) return false;
                if (el.closest && el.closest('form, textarea, [contenteditable="true"]')) return false;
                return true;
              };
              const clickTextItem = (patterns) => {
                const candidates = Array.from(document.querySelectorAll('button, [role="button"], [role="menuitem"], a, li, div, span')).filter(n => {
                  const t = (n.innerText || '').trim().replace(/\\s+/g, ' ');
                  if (!t || t.length > 20) return false;
                  return patterns.some(re => re.test(t)) && isSafeTrigger(n);
                });
                // Prefer the most specific (innermost) clickable element
                const target = candidates.find(n => n.tagName === 'BUTTON' || n.tagName === 'A' || n.getAttribute('role') === 'button' || n.getAttribute('role') === 'menuitem') || candidates[candidates.length - 1];
                if (target) {
                  const clickable = target.closest('button, a, [role="button"], [role="menuitem"]') || target;
                  realClick(clickable);
                  dbg.push('clickText:' + (target.innerText || '').trim().slice(0, 10));
                  return true;
                }
                return false;
              };

              // 1) If left settings sidebar is already open, click 通用 directly
              let opened = clickTextItem([/通用|General/i]);
              if (!opened) {
                // 2) Click the TOP-LEFT hamburger/menu button (works even if webview is hidden!)
                const allBtns = Array.from(document.querySelectorAll('button, [role="button"]')).filter(isSafeTrigger);
                const visibleTopLeft = allBtns.filter(b => {
                  const r = b.getBoundingClientRect();
                  return r.width >= 16 && r.width <= 72 && r.height >= 16 && r.height <= 72 && r.left < 120 && r.top < 120;
                });
                const menuBtn = visibleTopLeft[0]
                  || allBtns.find(b => /menu|菜单|sidebar|侧边|nav|导航|设置|setting/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.title || '')))
                  || allBtns.find(b => b.querySelector('svg') && !(b.innerText || '').trim());
                dbg.push('btns=' + allBtns.length + ',tl=' + visibleTopLeft.length + ',menu=' + (menuBtn ? (menuBtn.getAttribute('aria-label') || menuBtn.tagName) : 'none'));
                if (menuBtn) {
                  realClick(menuBtn);
                  autoOpened = true;
                  await sleep(550);
                  if (clickTextItem([/通用|General/i])) {
                    await sleep(700);
                  } else if (clickTextItem([/设置|Settings/i])) {
                    await sleep(550);
                    clickTextItem([/通用|General/i]);
                    await sleep(700);
                  }
                }
              } else {
                autoOpened = true;
                await sleep(700);
              }

              parsed = parseUsage();
              if (!parsed) { await sleep(700); parsed = parseUsage(); }
              if (!parsed) dbg.push('hasUsage=' + (document.body.innerText || '').includes('使用情况'));

              if (autoOpened) {
                const closeBtn = Array.from(document.querySelectorAll('button[aria-label*="Close"], button[aria-label*="关闭"], button')).find(b => {
                  const t = (b.innerText || '').trim();
                  return t === '×' || t === '✕' || /close|关闭/i.test(b.getAttribute('aria-label') || '');
                });
                if (closeBtn) realClick(closeBtn);
                else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              }
            }
            return { avatar, quotaPct: parsed?.quotaPct || '', remainText: parsed?.remainText || '', autoOpened, debug: dbg.join(' | ') };
          })()`, true);
          const patch = {};
          if (info?.avatar) patch.avatar = info.avatar;
          if (info?.quotaPct) { patch.quotaPct = info.quotaPct; quotaUpdated++; }
          if (info?.remainText) patch.quotaRemainText = info.remainText;
          if (info?.debug) lastDebug = `${acc.name}: ${info.debug}`;
          if (Object.keys(patch).length) {
            await window.musehub.updateAccount(acc.id, patch);
            updated++;
          }
        } catch (err) {
          lastDebug = `${acc.name}: ERR ${err?.message || err}`;
        }
      }
      await refreshState();
      if (quotaUpdated > 0) {
        showToast(`✅ 已同步 ${updated} 个账号（其中 ${quotaUpdated} 个已更新真实额度）`);
      } else if (updated > 0) {
        showToast(`✅ 已同步 ${updated} 个头像；额度未抓到（${lastDebug || '请先打开账号'}）`, 'warn');
      } else {
        showToast(`未检测到可提取内容（${lastDebug || '请先打开 Muse 账号'}）`, 'warn');
      }
    };
  }
  document.addEventListener('click', () => {
    document.querySelectorAll('.acct-v2-menu').forEach((m) => m.classList.add('hidden'));
  });
  $('btnAddAccount').onclick = () => {
    const plat = getPlatformMeta(selectedPlatform);
    if (plat.isLocalDesktop) {
      openAddDesktopModal();
      return;
    }
    openAccountModal(null);
  };

  $('btnBatchAdd').onclick = openBatchAddModal;
  $('btnBatchModeSeq').onclick = () => {
    batchAddMode = 'seq';
    $('btnBatchModeSeq').className = 'btn-primary btn-xs';
    $('btnBatchModeLines').className = 'btn-ghost btn-xs';
    $('batchSeqPanel').classList.remove('hidden');
    $('batchLinesPanel').classList.add('hidden');
    renderBatchAddPreview();
  };
  $('btnBatchModeLines').onclick = () => {
    batchAddMode = 'lines';
    $('btnBatchModeLines').className = 'btn-primary btn-xs';
    $('btnBatchModeSeq').className = 'btn-ghost btn-xs';
    $('batchLinesPanel').classList.remove('hidden');
    $('batchSeqPanel').classList.add('hidden');
    renderBatchAddPreview();
  };
  $('batchPlatform').onchange = () => {
    const p = getPlatformMeta($('batchPlatform').value);
    const cnt = state.accounts.filter((a) => a.platform === p.id).length;
    $('batchPrefix').value = `${p.name}-`;
    $('batchStartNum').value = String(cnt + 1);
    renderBatchAddPreview();
  };
  ['batchPrefix', 'batchStartNum', 'batchCount', 'batchStartProxy', 'batchNote', 'batchLinesText'].forEach((id) => {
    $(id).oninput = renderBatchAddPreview;
  });
  $('batchAutoIncPort').onchange = renderBatchAddPreview;

  $('btnRunBatchAdd').onclick = async () => {
    const items = buildBatchAddItems();
    if (!items.length) return showToast('请先填写要批量添加的账号');
    const res = await window.musehub.batchAddAccounts(items);
    $('modalBatchAdd').classList.add('hidden');
    if (res && res.accounts) {
      for (const a of res.accounts) {
        if (a.platform === 'muse' && !a.isMaster) hubCheckedSubs.add(a.id);
      }
    }
    selectedPlatform = items[0].platform;
    await refreshState();
    showToast(`✅ 已批量创建 ${res.added} 个独立隔离账号！`);
  };

  $('btnPickExe').onclick = async () => {
    const picked = await window.musehub.pickExeFile();
    if (picked) {
      $('dtExePath').value = picked;
      if (!$('dtName').value.trim()) {
        const base = picked.split(/[\\/]/).pop().replace(/\.(exe|lnk)$/i, '');
        $('dtName').value = base;
        if (!$('dtKeyword').value.trim()) $('dtKeyword').value = base;
      }
    }
  };

  $('btnSaveDesktop').onclick = async () => {
    const name = $('dtName').value.trim();
    const keyword = $('dtKeyword').value.trim() || name;
    const exePath = $('dtExePath').value.trim();
    const note = $('dtNote').value.trim();
    if (!name) return showToast('请输入客户端名称');
    await window.musehub.addDesktopTarget({ name, keyword, exePath, note });
    $('modalAddDesktop').classList.add('hidden');
    await refreshState();
    showToast(`已添加本地 AI 客户端：${name}`);
  };

  if ($('btnRegenFp')) {
    $('btnRegenFp').onclick = async () => {
      const id = $('editAccountId').value;
      if (!id) return showToast('请先保存创建账号后再换新指纹');
      const overrides = {
        enabled: $('acctFpEnabled') ? $('acctFpEnabled').checked : true,
        webrtcBlock: $('acctFpWebrtc') ? $('acctFpWebrtc').checked : true,
        timezone: $('acctFpTimezone') ? $('acctFpTimezone').value : 'Asia/Shanghai',
      };
      const updated = await window.musehub.regenerateFingerprint(id, overrides);
      await refreshState();
      if (updated && updated.fingerprint) renderFpSummary(updated.fingerprint);
      const entry = webviews.get(id);
      if (entry) entry.wv.reload();
      showToast(`🎲 已为「${updated ? updated.name : ''}」生成全新独立指纹`);
    };
  }

  if ($('btnLaunchContainerFromModal')) {
    $('btnLaunchContainerFromModal').onclick = async () => {
      const id = $('editAccountId').value;
      const acct = id ? getAccount(id) : null;
      if (!acct) return showToast('请先保存创建账号后再启动独立容器');
      await launchAccountContainer(acct);
    };
  }

  $('btnSaveAccount').onclick = async () => {
    const saveBtn = $('btnSaveAccount');
    if (saveBtn && saveBtn.disabled) return;
    const id = $('editAccountId').value;
    const oldAcct = id ? getAccount(id) : null;
    const payload = {
      platform: $('acctPlatform').value,
      name: $('acctName').value.trim(),
      url: $('acctUrl').value.trim(),
      proxy: $('acctProxy').value.trim(),
      note: $('acctNote').value.trim(),
      isMaster: $('acctIsMaster').checked,
    };
    if (!payload.name || !payload.url) {
      if (!payload.name) $('acctName').focus();
      else $('acctUrl').focus();
      return showToast('⚠️ 账号名称和目标网址不能为空');
    }
    const dupAcct = (state.accounts || []).find(
      (a) => a.id !== id && String(a.name || '').trim().toLowerCase() === payload.name.toLowerCase()
    );
    if (dupAcct) {
      $('acctName').focus();
      $('acctName').select();
      return showToast(`⚠️ 名称「${payload.name}」已被占用（${getPlatformMeta(dupAcct.platform).name}），请换一个名称后再保存`);
    }
    if ($('acctFpEnabled') || $('acctFpWebrtc') || $('acctFpTimezone')) {
      payload.fingerprint = {
        enabled: $('acctFpEnabled') ? $('acctFpEnabled').checked : true,
        webrtcBlock: $('acctFpWebrtc') ? $('acctFpWebrtc').checked : true,
        timezone: $('acctFpTimezone') ? $('acctFpTimezone').value : 'Asia/Shanghai',
      };
    }

    if (saveBtn) saveBtn.disabled = true;
    try {
      const closeAccountModalNow = () => {
        if (typeof window.AIHUBModalWin?.closeModalElement === 'function') {
          window.AIHUBModalWin.closeModalElement($('modalAccount'));
        } else {
          $('modalAccount')?.classList.add('hidden');
        }
      };

      if (id) {
        await window.musehub.updateAccount(id, payload);
        closeAccountModalNow();
        selectedPlatform = payload.platform || selectedPlatform;
        const entry = webviews.get(id);
        if (entry) {
          if (oldAcct && oldAcct.url !== payload.url) {
            try { entry.wv.loadURL(payload.url); } catch {}
          } else {
            try { entry.wv.reload(); } catch {}
          }
        }
        await refreshState();
        try { window.AIHUBSlim?.refresh?.(); } catch {}
        showToast(`✅ 已更新 ${payload.name}（所属平台、代理与时区指纹已保存生效）`);
      } else {
        const created = await window.musehub.addAccount(payload);
        // Close modal IMMEDIATELY upon save success so user never double-clicks or gets stuck!
        closeAccountModalNow();
        selectedPlatform = created.platform || payload.platform;
        await refreshState();
        try { activateAccount(created.id); } catch {}
        try { window.AIHUBSlim?.refresh?.(); } catch {}
        showToast(`✅ 已在「${getPlatformMeta(created.platform).name}」下创建账号 ${created.name}`);
      }
    } catch (err) {
      showToast(`⚠️ 保存失败：${err?.message || err}`);
    } finally {
      if (saveBtn) saveBtn.disabled = false;
    }
  };

  $('btnDeleteAccount').onclick = async () => {
    const id = $('editAccountId').value;
    if (!id) return;
    const acct = getAccount(id);
    if (!confirm(`确认删除账号「${acct.name}」并清理其隔离缓存？`)) return;
    const entry = webviews.get(id);
    if (entry) {
      entry.cell.remove();
      webviews.delete(id);
      readyWebviews.delete(id);
      loadingWebviews.delete(id);
      failedWebviews.delete(id);
      liveStatusMap.delete(id);
    }
    if (activeAccountId === id) activeAccountId = null;
    if (splitAccountId === id) closeSplit();
    await window.musehub.deleteAccount(id);
    $('modalAccount').classList.add('hidden');
    await refreshState();
    applyStageLayout();
    showToast(`已删除 ${acct.name}`);
  };

  // Navigation & Error Banner
  if ($('btnFoldMonitorTop')) {
    $('btnFoldMonitorTop').onclick = () => {
      const pane = $('monitorPane');
      if (!pane) return;
      const folded = pane.classList.toggle('is-top-folded');
      $('btnFoldMonitorTop').textContent = folded ? '▸ 展开顶栏' : '▾ 折叠顶栏';
    };
  }
  $('btnBack').onclick = () => {
    const entry = webviews.get(activeAccountId);
    if (entry && readyWebviews.has(activeAccountId) && entry.wv.canGoBack()) entry.wv.goBack();
  };
  $('btnForward').onclick = () => {
    const entry = webviews.get(activeAccountId);
    if (entry && readyWebviews.has(activeAccountId) && entry.wv.canGoForward()) entry.wv.goForward();
  };
  $('btnReload').onclick = () => {
    const entry = webviews.get(activeAccountId);
    if (entry) {
      failedWebviews.delete(activeAccountId);
      entry.wv.reload();
      updateActiveIndicators();
    }
  };
  if ($('btnCloseTab')) {
    $('btnCloseTab').onclick = () => {
      if (!activeAccountId) {
        showToast('当前没有已打开的页面');
        return;
      }
      const closedAcct = getAccount(activeAccountId);
      const entry = webviews.get(activeAccountId);
      if (entry) {
        try { entry.cell.remove(); } catch {}
        webviews.delete(activeAccountId);
      }
      readyWebviews.delete(activeAccountId);
      loadingWebviews.delete(activeAccountId);
      failedWebviews.delete(activeAccountId);
      if (splitAccountId === activeAccountId) splitAccountId = null;
      activeAccountId = null;
      if (viewMode === 'split') viewMode = 'single';
      renderAccounts();
      renderTopbar();
      applyStageLayout();
      showToast(`已关闭 ${closedAcct ? closedAcct.name : '当前页面'}（已释放内存）`);
    };
  }
  $('btnErrorRetry').onclick = () => $('btnReload').click();
  $('btnErrorProxy').onclick = () => {
    const acct = getAccount(activeAccountId);
    if (acct) openAccountModal(acct);
  };
  $('btnErrorDismiss').onclick = () => {
    failedWebviews.delete(activeAccountId);
    updateActiveIndicators();
  };

  // Panel Collapse / Expand Toggles & Resizers
  $('btnToggleRail').onclick = () => {
    layoutPrefs.railCollapsed = !layoutPrefs.railCollapsed;
    applyPanelVisibility();
    saveLayoutPrefs();
  };
  const toggleSidebar = () => {
    layoutPrefs.sidebarCollapsed = !layoutPrefs.sidebarCollapsed;
    applyPanelVisibility();
    saveLayoutPrefs();
  };
  $('btnToggleSidebar').onclick = toggleSidebar;
  $('btnCollapseSidebar').onclick = toggleSidebar;

  $('btnToggleCmdBox').onclick = () => {
    layoutPrefs.cmdCollapsed = !layoutPrefs.cmdCollapsed;
    applyPanelVisibility();
    saveLayoutPrefs();
  };

  window.addEventListener('keydown', (ev) => {
    if (ev.ctrlKey && !ev.shiftKey && !ev.altKey) {
      if (ev.key === 'b' || ev.key === 'B') {
        ev.preventDefault();
        toggleSidebar();
      } else if (ev.key === '\\') {
        ev.preventDefault();
        $('btnToggleMasterHub').click();
      }
    }
  });

  // Topbar Mode Buttons
  $('btnProbeAllIps').onclick = () => runProbeAllIps();
  $('btnToggleMasterHub').onclick = () => {
    if (viewMode === 'hub-cards' || viewMode === 'hub-wall') exitMasterHub();
    else enterMasterHub('hub-cards');
  };
  $('btnToggleSplit').onclick = (ev) => {
    ev.stopPropagation();
    const menu = $('multiScreenMenu');
    if (menu) menu.classList.toggle('hidden');
  };
  document.querySelectorAll('#multiScreenMenu .ms-opt').forEach((opt) => {
    opt.onclick = (ev) => {
      ev.stopPropagation();
      $('multiScreenMenu')?.classList.add('hidden');
      const m = opt.dataset.mode;
      if (m === '1') {
        if (viewMode === 'split') closeSplit();
        else { viewMode = 'single'; applyStageLayout(); }
      } else if (m === '2') {
        const other = state.accounts.find((a) => a.id !== activeAccountId);
        if (!other) return showToast('至少需要 2 个账号才能双屏对比');
        openInSplit(other.id);
      } else {
        enterMultiWall(Number(m));
      }
    };
  });
  document.addEventListener('click', () => {
    $('multiScreenMenu')?.classList.add('hidden');
  });
  $('btnCloseSplit').onclick = closeSplit;
  $('splitAccountSelect').onchange = (ev) => openInSplit(ev.target.value);

  // Master Hub & 2x3 Wall Buttons
  $('btnCloseMasterHub').onclick = exitMasterHub;
  $('btnSwitchWall').onclick = () => enterMasterHub('hub-wall');
  $('btnWallBackCards').onclick = () => enterMasterHub('hub-cards');
  $('btnWallExit').onclick = exitMasterHub;
  $('btnWarmupSubs').onclick = warmupSubMuses;
  $('btnWallWarmup').onclick = warmupSubMuses;
  $('btnWallProbeAll').onclick = () => runProbeAllIps('muse');
  $('btnRefreshMonitor').onclick = async () => {
    await pollAllMusesOnce();
    showToast('已刷新 5 个副号实时状态');
  };

  // Tabs & Shared Anti-Duplicate Ledger Buttons
  $('tabBtnMonitor').onclick = () => switchMonTab('monitor');
  $('tabBtnPatrol').onclick = () => {
    switchMonTab('patrol');
    runVideoPatrol(true);
  };
  $('tabBtnLedger').onclick = () => switchMonTab('ledger');

  // Video Patrol Tab Controls
  $('btnTeachMasterBus').onclick = teachMasterBusProtocol;
  $('chkAutoBus').onchange = (ev) => {
    setBusStatus(ev.target.checked ? '监听中' : '已暂停', false);
  };
  $('btnAutoRollCall').onclick = runFullRollCallWorkflow;
  $('btnRollCallFinishNow').onclick = finalizeRollCallAndFeedMaster;
  $('btnRollCallCancel').onclick = () => {
    stopRollCall();
    showToast('已取消本次自动催报');
  };
  $('btnRunPatrolNow').onclick = () => runVideoPatrol(false);
  $('btnCopyPatrolMd').onclick = async () => {
    const md = buildPatrolMarkdown(computePatrolSnapshot());
    await window.musehub.copyText(md);
    showToast('📋 已复制视频巡检日报');
  };
  $('btnPatrolSyncAll').onclick = async () => {
    await runVideoPatrol(true);
    const auto = $('hubAutoSubmit') && $('hubAutoSubmit').checked;
    const res = await syncAwarenessToMuses([], auto);
    const okCnt = res.filter((r) => r.ok).length;
    showToast(`🔄 已把实时视频产出与防撞车台账互知同步给 ${okCnt}/${res.length} 个活跃 Muse`);
  };

  const runBroadcastAwareness = async () => {
    const auto = $('hubAutoSubmit').checked;
    showToast('📡 正在把全员防撞车台账同步给各 Muse...');
    const res = await syncAwarenessToMuses([], auto);
    const okCnt = res.filter((r) => r.ok).length;
    appendHubLog(`📡 全员防撞车同步完成：${okCnt}/${res.length} 个 Muse 已${auto ? '填入并发送' : '填入输入框'}`, true);
    showToast(`📡 已向 ${okCnt}/${res.length} 个 Muse 同步全员态势`);
  };
  $('btnQuickSyncAll').onclick = runBroadcastAwareness;
  $('btnSyncAwarenessAll').onclick = runBroadcastAwareness;
  $('btnAutoExtractLedger').onclick = autoExtractLedgerFromChats;

  $('btnFeedLedgerToMaster').onclick = async () => {
    const master = getMasterMuse();
    if (!master) return showToast('未找到主控 Muse');
    const md = buildMarkdownLedger();
    const payload = `以下是 AIHUB 当前全员共享任务台账，请主控核对并在后续派单时避开已有选题：\n\n${md}`;
    const r = await injectPromptIntoAccount(master.id, payload, false);
    if (r.ok) {
      activeAccountId = master.id;
      applyStageLayout();
      showToast(`✅ 已把总台账填入主控 ${master.name} 输入框`);
    } else {
      showToast(`喂给主控失败: ${r.error}`);
    }
  };

  $('btnCopyLedger').onclick = async () => {
    await window.musehub.copyText(buildMarkdownLedger());
    showToast('📋 已复制共享台账 Markdown');
  };

  // Real-time duplicate check while typing topic in Ledger tab
  $('ledgerTopicInput').oninput = async (ev) => {
    const val = ev.target.value.trim();
    const warn = $('ledgerDupWarn');
    if (val.length < 2) {
      warn.classList.add('hidden');
      return;
    }
    const dups = await window.musehub.checkDuplicateTask(val, '');
    if (dups && dups.length) {
      warn.innerHTML = '⚠️ <strong>撞车预警：</strong>' + dups.slice(0, 3).map((d) => `${escapeHtml(d.accountName)} [${escapeHtml(d.status)}]「${escapeHtml(d.topic)}」(${escapeHtml(d.reason)})`).join('；');
      warn.classList.remove('hidden');
    } else {
      warn.classList.add('hidden');
    }
  };

  const submitLedgerTask = async () => {
    const topic = $('ledgerTopicInput').value.trim();
    const accountId = $('ledgerAcctSelect').value;
    const status = $('ledgerStatusSelect').value;
    if (!topic) return showToast('请输入视频选题或任务名');
    const dups = await window.musehub.checkDuplicateTask(topic, '');
    if (dups && dups.length) {
      const msg = dups.map((d) => `• ${d.accountName} [${d.status}]：${d.topic}（${d.reason}）`).join('\n');
      if (!confirm(`⚠️ 检测到高度相似/重复选题：\n\n${msg}\n\n确定仍要重复登记吗？`)) return;
    }
    await window.musehub.addTask({ accountId, topic, status });
    $('ledgerTopicInput').value = '';
    $('ledgerDupWarn').classList.add('hidden');
    await refreshState();
    showToast(`✅ 已登记到共享台账：${topic}`);
  };
  $('btnAddLedgerTask').onclick = submitLedgerTask;
  $('ledgerTopicInput').onkeydown = (ev) => {
    if (ev.key === 'Enter') {
      ev.preventDefault();
      submitLedgerTask();
    }
  };

  document.querySelectorAll('[data-lfilter]').forEach((btn) => {
    btn.onclick = () => {
      ledgerFilter = btn.dataset.lfilter;
      document.querySelectorAll('[data-lfilter]').forEach((b) => b.classList.toggle('active-pill', b === btn));
      renderLedgerPane();
    };
  });
  $('ledgerSearchInput').oninput = (ev) => {
    ledgerSearch = ev.target.value;
    renderLedgerPane();
  };

  // Real-time duplicate preview when typing in Monitor Command Box
  $('hubPromptInput').oninput = async (ev) => {
    const lines = ev.target.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const warn = $('hubDupPreview');
    if (!lines.length) {
      warn.classList.add('hidden');
      return;
    }
    const hits = [];
    for (const ln of lines.slice(0, 8)) {
      if (ln.length < 2) continue;
      const dups = await window.musehub.checkDuplicateTask(ln, '');
      if (dups && dups.length) {
        hits.push(`「${ln.slice(0, 18)}」撞车 ${dups[0].accountName} [${dups[0].status}]「${dups[0].topic}」`);
      }
    }
    if (hits.length) {
      warn.textContent = `⚠️ 防撞车预警：${hits.slice(0, 3).join('；')}`;
      warn.classList.remove('hidden');
    } else {
      warn.classList.add('hidden');
    }
  };

  $('btnGrabMaster').onclick = async () => {
    const master = getMasterMuse();
    if (!master) return showToast('未找到主控 Muse');
    const rep = await readLatestReplyFromAccount(master.id);
    if (!rep.ok) {
      return showToast(`抓取主控失败：${rep.error}`);
    }
    $('hubPromptInput').value = rep.latestReply;
    appendHubLog(`📥 已抓取主控「${master.name}」最新内容 (${rep.latestReply.length} 字)，可直接派发给勾选副号`, true);
  };

  $('btnHubDispatch').onclick = async () => {
    const text = $('hubPromptInput').value.trim();
    if (!text) return showToast('请先输入指令，或点「📥 抓主控末条」');
    const ids = Array.from(hubCheckedSubs);
    if (!ids.length) return showToast('请至少勾选 1 个副号');
    const auto = $('hubAutoSubmit').checked;
    const attach = $('hubAttachLedger').checked;
    appendHubLog(`🚀 正在向 ${ids.length} 个副号群发指令${attach ? '（自动附带防撞车台账）' : ''}...`, true);
    for (const id of ids) {
      const a = getAccount(id);
      if (!a) continue;
      const finalTxt = attach ? wrapWithAntiDupContext(text, id) : text;
      const res = await injectPromptIntoAccount(id, finalTxt, auto);
      appendHubLog(res.ok ? (res.sent ? `✅ [${a.name}] 已直接发送！（无需切窗）` : (auto ? `⚠️ [${a.name}] 已填入输入框，但页面未触发发送` : `✅ [${a.name}] 已填入输入框`)) : `❌ [${a.name}] ${res.error}`);
    }
    setTimeout(pollAllMusesOnce, 1200);
  };

  // 🎯 One-to-One Split Dispatch (Line 1 -> Muse-2, Line 2 -> Muse-3, ..., with auto collision check & ledger logging!)
  $('btnHubSplitDispatch').onclick = async () => {
    const rawLines = $('hubPromptInput').value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (rawLines.length < 1) {
      return showToast('请在输入框每行写 1 个不同视频选题，再点「按行一对一拆单」');
    }
    const ids = Array.from(hubCheckedSubs);
    if (!ids.length) return showToast('请至少勾选目标副号');

    // 1. Check duplicates against existing ledger AND among lines themselves
    const conflictLines = [];
    const seenNorm = new Set();
    for (const line of rawLines) {
      const cleanKey = line.replace(/[\s《》【】()（）,，.。!！?？:：]/g, '').toLowerCase();
      if (seenNorm.has(cleanKey)) {
        conflictLines.push(`• 输入框内重复：「${line}」`);
      }
      seenNorm.add(cleanKey);
      const dups = await window.musehub.checkDuplicateTask(line, '');
      if (dups && dups.length) {
        conflictLines.push(`• 「${line}」撞车 ${dups[0].accountName} [${dups[0].status}]「${dups[0].topic}」`);
      }
    }
    if (conflictLines.length) {
      if (!confirm(`⚠️ 防撞车检测发现以下重复选题：\n\n${conflictLines.join('\n')}\n\n确定仍要强制拆单派发吗？`)) {
        return;
      }
    }

    const pairs = [];
    const count = Math.min(rawLines.length, ids.length);
    for (let i = 0; i < count; i++) {
      const acct = getAccount(ids[i]);
      if (!acct) continue;
      pairs.push({ accountId: acct.id, accountName: acct.name, topic: rawLines[i] });
    }

    const auto = $('hubAutoSubmit').checked;
    appendHubLog(`🎯 正在按行一对一拆单给 ${pairs.length} 个 Muse（自动登记台账 + 互相知情防撞车）...`, true);

    // 2. Register all topics into Shared Ledger first
    for (const p of pairs) {
      await window.musehub.addTask({
        accountId: p.accountId,
        accountName: p.accountName,
        topic: p.topic,
        status: '进行中',
        note: '一对一防撞车拆单',
      });
    }
    await refreshState();

    // 3. Dispatch each Muse its unique topic + full awareness of peers & history
    for (const p of pairs) {
      const brief = buildAwarenessBrief(p.accountId, pairs);
      const msg = `${brief}\n\n【你的专属任务（请只做这一条）】\n${p.topic}`;
      const res = await injectPromptIntoAccount(p.accountId, msg, auto);
      appendHubLog(res.ok ? (res.sent ? `✅ [${p.accountName}] 认领「${p.topic}」并已直接发送！` : `✅ [${p.accountName}] 认领「${p.topic}」已填入`) : `❌ [${p.accountName}] ${res.error}`);
    }
    $('hubDupPreview').classList.add('hidden');
    setTimeout(pollAllMusesOnce, 1200);
  };

  $('btnAggregateToMaster').onclick = async () => {
    const master = getMasterMuse();
    if (!master) return showToast('未找到主控 Muse');
    const ids = Array.from(hubCheckedSubs);
    if (!ids.length) return showToast('请至少勾选 1 个副号');

    appendHubLog('📤 正在收集勾选副号的最新运作结果...', true);
    const blocks = [];
    for (const id of ids) {
      const a = getAccount(id);
      if (!a) continue;
      if (!webviews.has(id)) {
        blocks.push(`【${a.name}】（状态：未启动）`);
        continue;
      }
      const rep = await readLatestReplyFromAccount(id);
      const body = rep.ok ? rep.latestReply : `(暂未读取到回复: ${rep.error})`;
      blocks.push(`【${a.name}】（状态：${rep.statusLabel || '待命'}）\n${body}`);
    }

    const report = `以下是其他 Muse 副号的最新执行情况，请作为主控号汇总分析并给出下一步分配方案：\n\n${blocks.join('\n\n---\n\n')}`;
    const r = await injectPromptIntoAccount(master.id, report, false);
    if (r.ok) {
      activeAccountId = master.id;
      applyStageLayout();
      appendHubLog(`✅ 已汇总 ${ids.length} 个副号结果并填入主控「${master.name}」输入框！`);
      showToast(`已汇总 ${ids.length} 个副号结果喂回主控`);
    } else {
      appendHubLog(`❌ 喂回主控失败: ${r.error}`);
    }
  };

  // Dispatch modal
  $('btnOpenDispatch').onclick = openDispatchModal;
  $('btnPickSubMuses').onclick = () => {
    dispatchChecked.clear();
    getSubMuses().forEach((a) => dispatchChecked.add(a.id));
    renderDispatchTargets();
  };
  $('btnPickAllMuse').onclick = () => {
    dispatchChecked.clear();
    getMuseAccounts().forEach((a) => dispatchChecked.add(a.id));
    renderDispatchTargets();
  };
  $('btnPickAllAccts').onclick = () => {
    state.accounts.forEach((a) => dispatchChecked.add(a.id));
    renderDispatchTargets();
  };
  $('btnPickNone').onclick = () => {
    dispatchChecked.clear();
    renderDispatchTargets();
  };
  $('btnRunDispatch').onclick = async () => {
    const text = $('dispatchText').value.trim();
    if (!text) return showToast('请先输入提示词内容');
    if (dispatchChecked.size === 0) return showToast('请至少勾选 1 个目标账号');
    const autoSubmit = $('dispatchAutoSubmit').checked;
    const log = $('dispatchLog');
    log.classList.remove('hidden');
    log.textContent = '正在向所选隔离账号投递...\n';
    for (const id of dispatchChecked) {
      const a = getAccount(id);
      if (!a) continue;
      const res = await injectPromptIntoAccount(id, text, autoSubmit);
      log.textContent += res.ok
        ? `✅ [${a.name}] 已${autoSubmit ? '填入并尝试发送' : '填入输入框'}\n`
        : `❌ [${a.name}] ${res.error}\n`;
    }
  };

  // Desktop handoff modal
  $('btnOpenDesktop').onclick = () => openDesktopModal();
  $('btnRefreshWindows').onclick = async () => {
    const wins = await window.musehub.listDesktopWindows();
    const wrap = $('openWindowsWrap');
    wrap.innerHTML = '';
    wrap.classList.remove('hidden');
    for (const w of wins.slice(0, 18)) {
      const b = document.createElement('button');
      b.className = 'mini-act';
      b.textContent = `${w.processName}: ${w.title.slice(0, 26)}`;
      b.onclick = () => { $('desktopKeyword').value = w.processName; activeDesktopExePath = ''; };
      wrap.appendChild(b);
    }
    if (!wins.length) wrap.textContent = '未检测到可见窗口';
  };
  $('btnRunDesktopHandoff').onclick = async () => {
    const kw = $('desktopKeyword').value.trim();
    const txt = $('desktopText').value;
    if (!kw) return showToast('请输入目标窗口关键字');
    const matched = (state.desktopTargets || []).find((t) => t.keyword === kw);
    const exe = matched ? (matched.exePath || '') : activeDesktopExePath;
    const res = await window.musehub.desktopHandoff(kw, txt, exe);
    const box = $('desktopResult');
    box.classList.remove('hidden');
    box.textContent = res.ok ? `✅ ${res.message}${res.focused ? `\n已唤起窗口: ${res.focused}` : ''}` : `❌ ${res.error || res.message}`;
  };

  // MCP modal
  $('btnOpenMcp').onclick = openMcpModal;
  $('btnOpenDataDir').onclick = () => window.musehub.openDataDir();
  $('btnCopyMcpJson').onclick = async () => {
    await window.musehub.copyText($('mcpConfigJson').value);
    showToast('已复制 MCP 配置 JSON');
  };
  $('btnRotateToken').onclick = async () => {
    await window.musehub.rotateMcpToken();
    await refreshState();
    openMcpModal();
    showToast('已重置 MCP Bearer Token');
  };
  $('secConfirmDesktop').onchange = async (ev) => {
    await window.musehub.updateSecurity({ requireConfirmOnMcpDesktopHandoff: ev.target.checked });
    await refreshState();
  };
  $('secAllowAutoSubmit').onchange = async (ev) => {
    await window.musehub.updateSecurity({ allowAutoSubmitFromMcp: ev.target.checked });
    await refreshState();
  };

  // ===== Incoming MCP Orchestration & Monitor Commands =====
  window.musehub.onMcpSwitchAccount(async ({ reqId, accountId }) => {
    if (document.body.classList.contains('slim-mode') && typeof window.AIHUBSlim?.openAccount === 'function') {
      const ok = await window.AIHUBSlim.openAccount(accountId);
      window.musehub.replyToMain(reqId, ok ? { ok: true, activeAccountId: accountId } : { ok: false, error: `Account not found: ${accountId}` });
      return;
    }
    activateAccount(accountId);
    window.musehub.replyToMain(reqId, { ok: true, activeAccountId: accountId });
  });

  window.musehub.onMcpSendPrompt(async ({ reqId, accountId, text, autoSubmit }) => {
    const res = await injectPromptIntoAccount(accountId, text, autoSubmit);
    window.musehub.replyToMain(reqId, res);
  });

  window.musehub.onMcpGetAllStatus(async ({ reqId, platform }) => {
    const list = (state.accounts || []).filter((a) => !platform || a.platform === platform);
    const snapshots = await Promise.all(list.map((a) => inspectAccountStatus(a.id)));
    window.musehub.replyToMain(reqId, {
      ok: true,
      count: snapshots.length,
      accounts: snapshots.map((s) => ({
        id: s.id,
        name: s.name,
        platform: s.platform,
        isMaster: s.isMaster,
        proxy: s.proxy,
        lastIp: s.lastIp,
        quotaStatus: s.quotaStatus,
        mounted: s.mounted,
        status: s.status,
        statusLabel: s.statusLabel,
        isGenerating: s.isGenerating,
        hasInputBox: s.hasInputBox,
        title: s.title,
        latestPreview: s.latestPreview,
      })),
    });
  });

  window.musehub.onMcpReadLatestReply(async ({ reqId, accountId }) => {
    const res = await readLatestReplyFromAccount(accountId);
    window.musehub.replyToMain(reqId, res);
  });

  window.musehub.onMcpSyncAwareness(async ({ reqId, accountIds, autoSubmit }) => {
    const results = await syncAwarenessToMuses(accountIds, autoSubmit);
    window.musehub.replyToMain(reqId, { ok: true, results });
  });

  window.musehub.onMcpGetVideoPatrol(async ({ reqId }) => {
    const report = await runVideoPatrol(true);
    window.musehub.replyToMain(reqId, {
      ok: true,
      kpi: report.kpi,
      quotaAlerts: report.quotaAlerts,
      collisions: report.collisions,
      accounts: report.accounts,
    });
  });
}

window.injectPromptIntoAccount = injectPromptIntoAccount;
window.ensureWebview = ensureWebview;

(async function init() {
  loadLayoutPrefs();
  applyPanelVisibility();
  setupResizers();
  await refreshState();
  bindEvents();
  startAutoPatrolTimer();
  const master = getMasterMuse();
  if (master) {
    // Open directly in Master Hub mode so Muse-1 controls & monitors the other 5 Muses immediately
    enterMasterHub('hub-cards');
  } else if (state.accounts.length) {
    activateAccount(state.accounts[0].id);
  }
})();

// ===== Protocol / Web Mode Switcher for Muse (Native Bubble Chat + Rich Media) =====
(function initMuseConnMode() {
  let connMode = 'web'; // 'web' | 'protocol'
  let protoPollTimer = null;
  let lastRenderSig = '';

  const stopProtoPoll = () => {
    if (protoPollTimer) { clearInterval(protoPollTimer); protoPollTimer = null; }
  };

  const setMode = (mode) => {
    connMode = mode === 'protocol' ? 'protocol' : 'web';
    document.querySelectorAll('#museConnModeSeg [data-conn-mode]').forEach((b) => {
      b.classList.toggle('is-active', b.dataset.connMode === connMode);
    });
    const acct = (state.accounts || []).find((a) => a.id === activeAccountId);
    window.__syncProtocolPane(acct);
  };

  const pendingSent = new Map(); // accountId -> [{ text, ts }]
  const thinkingState = new Map(); // accountId -> { ts, prevBotCount }

  function renderProtoBubbles(log, acct, items) {
    const avatarSrc = acct?.avatar || '../assets/jolly/Jolly-主图.jpg';
    const th = acct ? thinkingState.get(acct.id) : null;
    const botCount = (items || []).filter((m) => m.role === 'bot').length;
    const stillThinking = Boolean(th && Date.now() - th.ts < 90000 && botCount <= th.prevBotCount);
    if (th && !stillThinking) thinkingState.delete(acct.id);

    if ((!items || !items.length) && !stillThinking) {
      log.innerHTML = `<div class="proto-empty">⚡ ${escapeHtml(acct?.name || 'Muse')} 协议极速对话已就绪 — 直接在下方输入消息发送</div>`;
      return;
    }
    const pendingTexts = acct ? (pendingSent.get(acct.id) || []).map((p) => p.text.trim()).filter(Boolean) : [];
    const normalizedItems = (items || []).map((m) => {
      const t = String(m.text || '').trim();
      const hasUserPrefix = /^(你|我)\s*[:：]/.test(t);
      const matchesPending = pendingTexts.some((pt) => pt && (t === pt || t.replace(/^(你|我)\s*[:：]\s*/, '') === pt || (pt.length >= 4 && t.includes(pt))));
      if (hasUserPrefix || matchesPending) {
        return { ...m, role: 'user', text: t.replace(/^(你|我)\s*[:：]\s*/, '') };
      }
      return m;
    });
    const sig = normalizedItems.map((m) => `${m.role}:${(m.text || '').slice(0, 60)}:${(m.text || '').length}:${(m.imgs || []).map((x) => typeof x === 'string' ? x.slice(-24) : String(x.rawUrl || '').slice(-24)).join(',')}`).join('|') + (stillThinking ? '|THINKING' : '');
    if (sig === lastRenderSig) return;
    lastRenderSig = sig;
    const thinkingHtml = stillThinking ? `
      <div class="proto-msg-row is-bot proto-thinking-row">
        <img class="proto-msg-av" src="${escapeHtml(avatarSrc)}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />
        <div class="proto-msg-col">
          <div style="display:flex;align-items:center;gap:6px;font-size:12px;">
            <strong>${escapeHtml(acct.name)}</strong>
            <span class="proto-thinking-pill">思考中...</span>
            <button type="button" class="proto-save-link proto-stop-thinking" style="margin:0;" data-stop-acct="${escapeHtml(acct.id)}">停止</button>
          </div>
          <div class="proto-bubble is-bot" style="color:var(--text-dim,#64748b);font-style:italic;">已建立连接，正在思考...</div>
        </div>
      </div>
    ` : '';
    log.innerHTML = normalizedItems.map((m) => {
      const isMe = m.role === 'user';
      const imgsHtml = (m.imgs || []).map((imgObj) => {
        const prev = typeof imgObj === 'string' ? imgObj : (imgObj.preview || imgObj.rawUrl || '');
        const raw = typeof imgObj === 'string' ? imgObj : (imgObj.rawUrl || imgObj.preview || '');
        const fname = String(raw || '').split('?')[0].split('/').pop() || `${acct.name}_image.png`;
        return `<div class="proto-media-card"><img class="proto-media-img" src="${escapeHtml(prev)}" loading="lazy" data-lb-prev="${escapeHtml(prev)}" data-lb-raw="${escapeHtml(raw)}" data-lb-acct="${escapeHtml(acct.id)}" data-lb-name="${escapeHtml(fname)}" title="点击查看大图" /><button type="button" class="proto-save-link" data-inline-save="1" data-lb-prev="${escapeHtml(prev)}" data-lb-raw="${escapeHtml(raw)}" data-lb-acct="${escapeHtml(acct.id)}" data-lb-name="${escapeHtml(fname)}">保存</button></div>`;
      }).join('');
      const vidsHtml = (m.vids || []).map((vidObj) => {
        const src = typeof vidObj === 'string' ? vidObj : (vidObj.rawUrl || vidObj.url || vidObj.preview || '');
        if (!src) return '';
        const fname = String(src || '').split('?')[0].split('/').pop() || `${acct.name}_video.mp4`;
        return `<div class="proto-media-card"><video class="proto-media-vid" style="margin-top:0;" src="${escapeHtml(src)}" controls muted playsinline></video><button type="button" class="proto-save-link" data-inline-save="1" data-lb-prev="" data-lb-raw="${escapeHtml(src)}" data-lb-acct="${escapeHtml(acct.id)}" data-lb-name="${escapeHtml(fname)}">保存</button></div>`;
      }).join('');
      const bodyHtml = m.text
        ? (typeof window.AIHUBProtoRich?.formatBubbleRichHtml === 'function' ? window.AIHUBProtoRich.formatBubbleRichHtml(m.text) : escapeHtml(m.text))
        : '';
      return `
        <div class="proto-msg-row ${isMe ? 'is-user' : 'is-bot'}" data-msg-text="${escapeHtml(m.text || '')}">
          ${isMe ? '<div class="proto-user-av" title="我">👤</div>' : `<img class="proto-msg-av" src="${escapeHtml(avatarSrc)}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" />`}
          <div class="proto-msg-col">
            <div class="proto-bubble ${isMe ? 'is-user' : 'is-bot'}">
              ${bodyHtml ? `<div class="proto-bubble-txt">${bodyHtml}</div>` : ''}
              ${imgsHtml}${vidsHtml}
            </div>
            <div class="proto-msg-actions ${isMe ? 'is-user' : ''}">
              <button type="button" data-proto-act="copy">复制</button>
              <button type="button" data-proto-act="note">存笔记</button>
              ${isMe ? '<button type="button" data-proto-act="resend">重发</button>' : ''}
            </div>
          </div>
        </div>
      `;
    }).join('') + thinkingHtml;
    log.querySelectorAll('.proto-stop-thinking[data-stop-acct]').forEach((btn) => {
      btn.addEventListener('click', () => {
        thinkingState.delete(btn.dataset.stopAcct);
        btn.closest('.proto-thinking-row')?.remove();
      });
    });
    log.scrollTop = log.scrollHeight;
  }

  async function pullLatestReply(acct) {
    const log = $('protoMsgLog');
    if (!log || !acct) return;
    // 1) Primary: TRUE DieHao-style Noise WebSocket direct history (works even for sleeping accounts!)
    if (typeof window.musehub?.museNoiseHistory === 'function') {
      try {
        const res = await window.musehub.museNoiseHistory({ accountId: acct.id, limit: 25 });
        if (res && res.ok && Array.isArray(res.messages) && res.messages.length) {
          const pending = (pendingSent.get(acct.id) || []).filter((p) => Date.now() - p.ts < 300000);
          const merged = [...res.messages];
          for (const p of pending) {
            if (!merged.some((m) => m.text && m.text.includes(p.text.slice(0, 20)))) {
              merged.push({ role: 'user', text: p.text, imgs: [], vids: [] });
            }
          }
          // If webview is open and latest bot message has no inline preview images yet, grab rendered images from webview
          const openEntry = webviews.get(acct.id);
          const lastBot = [...merged].reverse().find((m) => m.role === 'bot');
          if (openEntry && lastBot && (!lastBot.imgs || !lastBot.imgs.length)) {
            try {
              const wvImgs = await openEntry.wv.executeJavaScript(`(() => {
                const imgs = Array.from(document.querySelectorAll('img')).filter(i => i.src && i.complete && i.naturalWidth > 120 && !/\\.svg|avatar|icon|favicon/i.test(i.src)).slice(-2);
                return imgs.map(i => {
                  try {
                    const c = document.createElement('canvas');
                    const s = Math.min(1, 520 / Math.max(i.naturalWidth, i.naturalHeight));
                    c.width = Math.max(1, Math.round(i.naturalWidth * s));
                    c.height = Math.max(1, Math.round(i.naturalHeight * s));
                    c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
                    return { preview: c.toDataURL('image/jpeg', 0.88), rawUrl: i.src };
                  } catch { return { preview: i.src, rawUrl: i.src }; }
                });
              })()`, true);
              if (Array.isArray(wvImgs) && wvImgs.length) lastBot.imgs = wvImgs;
            } catch {}
          }
          renderProtoBubbles(log, acct, merged);
          return;
        }
      } catch {}
    }
    // 2) Fallback: read from open webview if Noise WS hasn't connected
    const entry = webviews.get(acct.id);
    if (!entry) {
      if (!log.querySelector('.proto-msg-row')) {
        log.innerHTML = `<div class="proto-empty">⚡ ${escapeHtml(acct.name)} 正在通过 Noise 原生协议连接云端 VM，直接发消息即可秒连...</div>`;
      }
      return;
    }
    try {
      const items = await entry.wv.executeJavaScript(`(() => {
        const out = [];
        const main = document.querySelector('main') || document.body;
        const blocks = Array.from(main.querySelectorAll('[data-message-author-role], [class*="message"], [class*="bubble"], article, [role="listitem"]'));
        const seen = new Set();
        for (const el of blocks) {
          if (el.closest('nav, header, aside, form, [role="dialog"]')) continue;
          const txt = (el.innerText || el.textContent || '').trim();
          const imgs = Array.from(el.querySelectorAll('img')).filter(i => i.src && i.complete && i.naturalWidth > 40 && !/\\.svg|avatar|icon|favicon/i.test(i.src)).slice(0, 4).map(i => {
            try {
              const c = document.createElement('canvas');
              const scale = Math.min(1, 480 / Math.max(i.naturalWidth, i.naturalHeight));
              c.width = Math.max(1, Math.round(i.naturalWidth * scale));
              c.height = Math.max(1, Math.round(i.naturalHeight * scale));
              c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
              return { preview: c.toDataURL('image/jpeg', 0.85), rawUrl: i.src };
            } catch {
              return { preview: i.src, rawUrl: i.src };
            }
          });
          const vids = Array.from(el.querySelectorAll('video, video source')).map(v => v.src).filter(Boolean).slice(0, 2);
          if (!txt && !imgs.length && !vids.length) continue;
          const key = txt.slice(0, 80) + '|' + imgs.map(x => typeof x === 'string' ? x : (x.rawUrl || x.preview || '')).join(',');
          if (seen.has(key)) continue;
          seen.add(key);
          const roleAttr = (el.getAttribute('data-message-author-role') || el.className || '').toLowerCase();
          const cs = getComputedStyle(el);
          const isUser = /user|self|human|outgoing|right/.test(roleAttr) || cs.justifyContent === 'flex-end' || cs.alignSelf === 'flex-end' || /^(你|我)\s*[:：]/.test(txt);
          out.push({ role: isUser ? 'user' : 'bot', text: txt.replace(/^(你|我)\s*[:：]\s*/, '').slice(0, 2000), imgs, vids });
        }
        // Always capture sibling generated images that live outside text bubble elements (skip avatars/mascots!)
        const capturedUrls = new Set(out.flatMap(m => (m.imgs || []).map(x => typeof x === 'string' ? x : x.rawUrl)));
        const seenOrphan = new Set();
        const orphanImgs = Array.from(document.querySelectorAll('img')).filter(i => {
          if (!i.src || !i.complete || i.naturalWidth < 180 || i.naturalHeight < 180) return false;
          if (/\\.svg|avatar|icon|favicon|mascot|jolly|profile|emoji/i.test(i.src + ' ' + (i.alt || '') + ' ' + (i.className || ''))) return false;
          if (capturedUrls.has(i.src) || seenOrphan.has(i.src)) return false;
          if (i.closest('nav, header, aside, [role="dialog"]')) return false;
          const r = i.getBoundingClientRect();
          if (r.width > 0 && r.width < 110) return false;
          const cs = getComputedStyle(i);
          if (/50%|999/.test(cs.borderRadius) || (r.width > 0 && parseFloat(cs.borderRadius) >= r.width * 0.4)) return false;
          seenOrphan.add(i.src);
          return true;
        }).slice(-2).map(i => {
          try {
            const c = document.createElement('canvas');
            const scale = Math.min(1, 520 / Math.max(i.naturalWidth, i.naturalHeight));
            c.width = Math.max(1, Math.round(i.naturalWidth * scale));
            c.height = Math.max(1, Math.round(i.naturalHeight * scale));
            c.getContext('2d').drawImage(i, 0, 0, c.width, c.height);
            return { preview: c.toDataURL('image/jpeg', 0.88), rawUrl: i.src };
          } catch { return { preview: i.src, rawUrl: i.src }; }
        });
        if (orphanImgs.length) {
          const lastBot = [...out].reverse().find(m => m.role === 'bot');
          if (lastBot) lastBot.imgs = [...(lastBot.imgs || []), ...orphanImgs].slice(0, 4);
          else out.push({ role: 'bot', text: '', imgs: orphanImgs, vids: [] });
        }
        if (out.length) return out.slice(-24);
        const raw = (document.body.innerText || '').trim().slice(-2400);
        if (!raw) return [];
        return raw.split(/\\n{2,}/).filter(Boolean).slice(-14).map((p) => ({
          role: /^(你|我)[:：]/.test(p) ? 'user' : 'bot',
          text: p.replace(/^(你|我)[:：]\\s*/, ''),
          imgs: [], vids: [],
        }));
      })()`, true);
      const pending = (pendingSent.get(acct.id) || []).filter((p) => Date.now() - p.ts < 300000);
      const merged = Array.isArray(items) ? [...items] : [];
      for (const p of pending) {
        if (!merged.some((m) => m.text && m.text.includes(p.text.slice(0, 20)))) {
          merged.push({ role: 'user', text: p.text, imgs: [], vids: [] });
        }
      }
      if (merged.length) {
        renderProtoBubbles(log, acct, merged);
      } else if (!log.querySelector('.proto-msg-row')) {
        renderProtoBubbles(log, acct, []);
      }
    } catch {
      if (!lastRenderSig) log.innerHTML = '<div class="proto-empty">⚡ 协议连接中，请稍候...</div>';
    }
  }

  window.__syncProtocolPane = (acct) => {
    const pane = $('protocolPane');
    if (!pane) return;
    const showProto = connMode === 'protocol' && acct && acct.platform === 'muse';
    pane.classList.toggle('hidden', !showProto);
    // Keep #webviewHost visible underneath the 100% opaque #protocolPane so focus(), execCommand(), and innerText stay 100% active!
    if ($('webviewHost')) $('webviewHost').style.visibility = '';
    stopProtoPoll();
    if (!showProto) return;
    lastRenderSig = '';
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark';
    pane.style.background = isDark ? '#0f172a' : '#f8fafc';
    if ($('protoAcctName')) $('protoAcctName').textContent = acct.name;
    if ($('protoAcctQuota')) $('protoAcctQuota').textContent = acct.quotaPct || '可用 100%';
    if ($('protoAcctRemain')) {
      const rem = acct.quotaRemainText || '剩余 待查';
      const rst = acct.quotaResetText ? ` · ${acct.quotaResetText}` : '';
      $('protoAcctRemain').textContent = `${rem}${rst}`;
    }
    if ($('protoAcctNet')) {
      const tzReg = { 'Asia/Shanghai': 'CN', 'America/Los_Angeles': 'US', 'America/New_York': 'US', 'Asia/Tokyo': 'JP', 'Asia/Singapore': 'SG', 'Europe/London': 'GB' };
      const reg = acct.lastRegion || tzReg[acct.fingerprint?.timezone] || (acct.proxy ? '独立代理' : '系统代理');
      const ms = typeof acct.lastLatencyMs === 'number' ? `${acct.lastLatencyMs}ms` : '未测';
      $('protoAcctNet').textContent = `${reg} · ${ms}`;
    }
    pullLatestReply(acct);
    protoPollTimer = setInterval(() => {
      if (connMode !== 'protocol' || pane.classList.contains('hidden')) return stopProtoPoll();
      const cur = (state.accounts || []).find((a) => a.id === activeAccountId);
      if (cur && cur.platform === 'muse') pullLatestReply(cur);
    }, 2500);
  };

  document.querySelectorAll('#museConnModeSeg [data-conn-mode]').forEach((btn) => {
    btn.addEventListener('click', () => setMode(btn.dataset.connMode));
  });
  $('btnProtoToWeb')?.addEventListener('click', () => setMode('web'));
  $('btnProtoSync')?.addEventListener('click', () => {
    lastRenderSig = '';
    const acct = (state.accounts || []).find((a) => a.id === activeAccountId);
    if (acct) pullLatestReply(acct);
  });
  const sendProto = async () => {
    const inp = $('protoInput');
    const text = (inp?.value || '').trim();
    if (!text) return;
    const acct = (state.accounts || []).find((a) => a.id === activeAccountId);
    if (!acct) return;
    inp.value = '';
    const arr = pendingSent.get(acct.id) || [];
    arr.push({ text, ts: Date.now() });
    pendingSent.set(acct.id, arr.slice(-8));
    const log = $('protoMsgLog');
    const prevBotCount = log ? log.querySelectorAll('.proto-msg-row.is-bot:not(.proto-thinking-row)').length : 0;
    thinkingState.set(acct.id, { ts: Date.now(), prevBotCount });
    if (log) {
      log.querySelector('.proto-empty')?.remove();
      const row = document.createElement('div');
      row.className = 'proto-msg-row is-user';
      row.dataset.msgText = text;
      row.innerHTML = `<div class="proto-user-av" title="我">👤</div><div class="proto-msg-col"><div class="proto-bubble is-user"><div class="proto-bubble-txt">${escapeHtml(text)}</div></div><div class="proto-msg-actions is-user"><button type="button" data-proto-act="copy">复制</button><button type="button" data-proto-act="note">存笔记</button><button type="button" data-proto-act="resend">重发</button></div></div>`;
      log.appendChild(row);
      // Show DieHao-style "思考中..." placeholder bubble immediately
      log.querySelector('.proto-thinking-row')?.remove();
      const avSrc = acct.avatar || '../assets/jolly/Jolly-主图.jpg';
      const thRow = document.createElement('div');
      thRow.className = 'proto-msg-row is-bot proto-thinking-row';
      const stopThinking = () => {
        if (acct) thinkingState.delete(acct.id);
        lastRenderSig = '';
        pullLatestReply(acct);
      };
      thRow.innerHTML = `<img class="proto-msg-av" src="${escapeHtml(avSrc)}" onerror="this.src='../assets/jolly/Jolly-主图.jpg'" /><div class="proto-msg-col"><div style="display:flex;align-items:center;gap:6px;font-size:12px;"><strong>${escapeHtml(acct.name)}</strong><span class="proto-thinking-pill">思考中...</span><button type="button" class="proto-save-link proto-stop-thinking" style="margin:0;">停止</button></div><div class="proto-bubble is-bot" style="color:var(--text-dim,#64748b);font-style:italic;">已建立连接，正在思考...</div></div>`;
      thRow.querySelector('.proto-stop-thinking')?.addEventListener('click', stopThinking);
      log.appendChild(thRow);
      log.scrollTop = log.scrollHeight;
    }
    // Primary: TRUE Noise WebSocket direct send (works even on sleeping/unloaded accounts!)
    let sentViaNoise = false;
    if (typeof window.musehub?.museNoiseSend === 'function') {
      try {
        const nr = await window.musehub.museNoiseSend({ accountId: acct.id, text });
        if (nr && nr.ok) {
          sentViaNoise = true;
        } else if (nr && nr.error) {
          showToast(`⚡ Noise 协议直连提示: ${nr.error}，尝试备用通道...`);
        }
      } catch {}
    }
    if (!sentViaNoise) {
      if (typeof ensureWebview === 'function') ensureWebview(acct);
      if (typeof injectPromptIntoAccount === 'function') {
        const r = await injectPromptIntoAccount(acct.id, text, true);
        const entry = webviews.get(acct.id);
        if (entry && entry.wv && typeof entry.wv.sendInputEvent === 'function') {
          try {
            entry.wv.focus();
            entry.wv.sendInputEvent({ type: 'keyDown', keyCode: 'Return' });
            entry.wv.sendInputEvent({ type: 'keyUp', keyCode: 'Return' });
          } catch {}
        }
        if (r && !r.ok) {
          showToast(`投递失败: ${r.error || '请确认已登录 Muse'}`);
          if (log) {
            const errRow = document.createElement('div');
            errRow.className = 'proto-msg-row is-bot';
            errRow.innerHTML = `<div class="proto-bubble is-bot" style="color:#dc2626;">⚠️ 投递失败：${escapeHtml(r.error || '未找到输入框')}</div>`;
            log.appendChild(errRow);
            log.scrollTop = log.scrollHeight;
          }
        }
      }
    }
    setTimeout(() => { lastRenderSig = ''; pullLatestReply(acct); }, 1800);
  };
  $('btnProtoSend')?.addEventListener('click', sendProto);
  $('protoInput')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      sendProto();
    }
  });

  // Live stream-1 delta_stream IPC listener for real-time token streaming & instant media completion!
  if (typeof window.musehub?.onMuseNoiseEvent === 'function') {
    window.musehub.onMuseNoiseEvent(({ accountId, line }) => {
      if (connMode !== 'protocol' || accountId !== activeAccountId) return;
      try {
        const ev = JSON.parse(line);
        const evType = String(ev.type || ev.event || '').toLowerCase();
        const delta = ev.delta || ev.text || ev.content || (ev.item && ev.item.text) || '';
        const thBubble = document.querySelector('#protoMsgLog .proto-thinking-row .proto-bubble');
        if (delta && typeof delta === 'string' && thBubble) {
          if (thBubble.dataset.streaming !== '1') {
            thBubble.dataset.streaming = '1';
            thBubble.style.fontStyle = 'normal';
            thBubble.style.color = '';
            thBubble.textContent = '';
          }
          thBubble.textContent += delta;
          const log = $('protoMsgLog');
          if (log) log.scrollTop = log.scrollHeight;
        }
        if (/done|complete|finished|media|image/i.test(evType)) {
          const acct = (state.accounts || []).find((a) => a.id === activeAccountId);
          if (acct) { lastRenderSig = ''; pullLatestReply(acct); }
        }
      } catch {}
    });
  }
})();
