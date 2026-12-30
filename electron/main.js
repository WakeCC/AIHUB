const path = require('path');
const fs = require('fs');
const os = require('os');
const { pathToFileURL } = require('url');
const { spawn } = require('child_process');
const crypto = require('crypto');
const { app, BrowserWindow, ipcMain, session, net, dialog, shell, clipboard, safeStorage, Notification, Menu } = require('electron');
const { ConfigStore } = require('./store');
const { ensureFingerprint, LOCALE_PRESETS } = require('./fingerprint');
const { fetchSubscription, parseSubscriptionText, tcpPing } = require('./proxyPool');
const { LocalMcpServer, TOOL_DEFINITIONS } = require('./mcpServer');
const { runAiAgent } = require('./aiAgent');
const { listVisibleWindows, handoffToDesktopWindow, launchOrFocusDesktopApp } = require('./desktopBridge');
const { WinSlotEmbedder } = require('./winSlotEmbed');
let slotEmbedder = null;
const { fetchMuseQuotaDirect, saveMediaToDownloadsAndReveal } = require('./museProtocol');
const { syncSingboxForPools, stopSingbox, testNodesWithClashApi } = require('./singboxManager');
const { fetchMuseHistoryDirect, sendMusePromptDirect } = require('./museNoiseClient');
const { agyAgentChat } = require('./antigravityBridge');

// Support custom userData directory on another drive (e.g. D:\MuseHubData) via bootstrap pointer file
const DEFAULT_USER_DATA_DIR = path.join(app.getPath('appData'), 'muse-hub');
const BOOTSTRAP_PATH_FILE = path.join(app.getPath('appData'), 'muse-hub-path.json');
let resolvedUserDataDir = DEFAULT_USER_DATA_DIR;
try {
  if (fs.existsSync(BOOTSTRAP_PATH_FILE)) {
    const bp = JSON.parse(fs.readFileSync(BOOTSTRAP_PATH_FILE, 'utf-8'));
    if (bp && typeof bp.customDataDir === 'string' && bp.customDataDir.trim()) {
      const target = path.resolve(bp.customDataDir.trim());
      fs.mkdirSync(target, { recursive: true });
      resolvedUserDataDir = target;
    }
  }
} catch (err) {
  console.error('[bootstrap] failed to read custom data dir, falling back to default:', err.message);
}
app.setPath('userData', resolvedUserDataDir);

// Single-instance lock so double-clicking launcher focuses existing window instead of conflicting on MCP port
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
}

let mainWindow = null;
let store = null;
let mcpServer = null;

// Clean Chrome desktop User-Agent (removes "Electron/xx" so Google / Meta OAuth login works reliably)
function getCleanChromeUA() {
  const base = app.userAgentFallback || '';
  return base
    .replace(/\s*Electron\/[^\s]+/g, '')
    .replace(/\s*muse-hub\/[^\s]+/gi, '')
    .trim() || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';
}

// Partition-scoped proxy credentials (encrypted via Electron safeStorage when available)
const proxyAuthMap = new Map();

function storeProxyCreds(partition, creds) {
  if (!creds) { proxyAuthMap.delete(partition); return; }
  if (safeStorage && safeStorage.isEncryptionAvailable()) {
    proxyAuthMap.set(partition, { encrypted: safeStorage.encryptString(JSON.stringify(creds)) });
  } else {
    proxyAuthMap.set(partition, { plain: creds });
  }
}

function readProxyCreds(partition) {
  const rec = proxyAuthMap.get(partition);
  if (!rec) return null;
  try {
    if (rec.encrypted) return JSON.parse(safeStorage.decryptString(rec.encrypted));
    return rec.plain || null;
  } catch { return null; }
}

function parseRawCookies(rawInput, fallbackUrl = 'https://muse.ai') {
  let text = String(rawInput || '').trim();
  if (!text) throw new Error('Cookie 内容不能为空');
  if (text.toLowerCase().startsWith('cookie:')) text = text.slice(7).trim();
  const parsedUrl = new URL(fallbackUrl || 'https://muse.ai');
  const defaultDomain = '.' + parsedUrl.hostname.replace(/^www\./, '');
  const list = [];

  if (text.startsWith('[') || text.startsWith('{')) {
    const obj = JSON.parse(text);
    if (Array.isArray(obj)) {
      for (const c of obj) {
        if (!c || typeof c !== 'object' || !c.name) continue;
        list.push({
          name: String(c.name).trim(),
          value: String(c.value ?? '').trim(),
          domain: c.domain ? String(c.domain).trim() : defaultDomain,
          path: c.path ? String(c.path) : '/',
          secure: c.secure !== false,
          httpOnly: Boolean(c.httpOnly),
          expirationDate: Number(c.expirationDate || c.expires || c.expiry) || undefined,
        });
      }
    } else if (obj && typeof obj === 'object') {
      const src = obj.cookies && typeof obj.cookies === 'object' && !Array.isArray(obj.cookies) ? obj.cookies : obj;
      for (const [k, v] of Object.entries(src)) {
        if (v === null || v === undefined || typeof v === 'object') continue;
        list.push({ name: k.trim(), value: String(v).trim(), domain: defaultDomain, path: '/', secure: true, httpOnly: true });
      }
    }
  } else if (text.includes('\t')) {
    // Netscape cookies.txt
    for (const line of text.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const parts = trimmed.split('\t');
      if (parts.length >= 7) {
        list.push({
          domain: parts[0].trim() || defaultDomain,
          path: parts[2].trim() || '/',
          secure: parts[3].trim().toUpperCase() === 'TRUE',
          expirationDate: Number(parts[4]) || undefined,
          name: parts[5].trim(),
          value: parts[6].trim(),
          httpOnly: true,
        });
      }
    }
  } else if (text.includes('=')) {
    // Cookie header: k1=v1; k2=v2
    for (const seg of text.split(';')) {
      const eq = seg.indexOf('=');
      if (eq <= 0) continue;
      const name = seg.slice(0, eq).trim();
      const value = seg.slice(eq + 1).trim();
      if (name && value) {
        list.push({ name, value, domain: defaultDomain, path: '/', secure: true, httpOnly: true });
      }
    }
  } else {
    // Bare hatch_sess token for Muse
    list.push({ name: 'hatch_sess', value: text, domain: '.muse.ai', path: '/', secure: true, httpOnly: true });
  }
  if (!list.length) throw new Error('未能解析出任何有效 Cookie，请检查格式');
  return list;
}

function parseProxyInput(raw) {
  const s = String(raw || '').trim();
  if (!s) return { mode: 'system', proxyRules: '', auth: null };
  if (s.toLowerCase() === 'direct') return { mode: 'direct', proxyRules: '', auth: null };
  try {
    const u = new URL(s.includes('://') ? s : `http://${s}`);
    const auth = u.username ? { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password || '') } : null;
    const hostPort = `${u.hostname}${u.port ? ':' + u.port : ''}`;
    const scheme = u.protocol.replace(':', '').toLowerCase();
    const ruleScheme = scheme === 'socks5h' ? 'socks5' : scheme;
    return {
      mode: 'fixed_servers',
      proxyRules: `${ruleScheme}://${hostPort}`,
      auth,
    };
  } catch {
    return { mode: 'fixed_servers', proxyRules: s, auth: null };
  }
}

async function applyProxyForAccount(acct, { forceReconnect = false } = {}) {
  const part = `persist:${acct.id}`;
  const sess = session.fromPartition(part);
  const fp = ensureFingerprint(acct);
  if (fp && fp.enabled !== false && fp.userAgent) {
    sess.setUserAgent(fp.userAgent, fp.acceptLanguage || 'zh-CN,zh;q=0.9,en;q=0.8');
  } else {
    sess.setUserAgent(getCleanChromeUA());
  }
  const parsed = parseProxyInput(acct.proxy);

  if (parsed.auth) {
    proxyAuthMap.set(part, parsed.auth);
  } else {
    proxyAuthMap.delete(part);
  }

  if (parsed.mode === 'system') {
    await sess.setProxy({ mode: 'system' });
  } else if (parsed.mode === 'direct') {
    await sess.setProxy({ mode: 'direct' });
  } else {
    await sess.setProxy({
      mode: 'fixed_servers',
      proxyRules: parsed.proxyRules,
      proxyBypassRules: '<local>',
    });
  }

  if (forceReconnect === true) {
    await sess.closeAllConnections();
  }

  return parsed;
}

async function probeExitIp(acct) {
  const part = `temp-probe-${acct.id}`;
  const sess = session.fromPartition(part, { cache: false });
  const endpoints = [
    { url: 'https://1.1.1.1/cdn-cgi/trace', trace: true },
    { url: 'http://ip-api.com/json?fields=query', ipApi: true },
    { url: 'https://api.ipify.org?format=json', json: true },
    { url: 'https://checkip.amazonaws.com', json: false },
    { url: 'https://icanhazip.com', json: false },
  ];
  const errors = [];

  try {
    sess.setUserAgent(getCleanChromeUA());
    const parsed = parseProxyInput(acct.proxy);

    if (parsed.auth) {
      proxyAuthMap.set(part, parsed.auth);
    } else {
      proxyAuthMap.delete(part);
    }

    if (parsed.mode === 'system') {
      await sess.setProxy({ mode: 'system' });
    } else if (parsed.mode === 'direct') {
      await sess.setProxy({ mode: 'direct' });
    } else {
      await sess.setProxy({
        mode: 'fixed_servers',
        proxyRules: parsed.proxyRules,
        proxyBypassRules: '<local>',
      });
    }
  } catch (err) {
    return { ok: false, error: `代理配置失败: ${err.message}` };
  }

  for (const endpoint of endpoints) {
    try {
      const t0 = Date.now();
      const ip = await new Promise((resolve, reject) => {
        let settled = false;
        let body = '';
        let req;

        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          fn(value);
        };

        const timer = setTimeout(() => {
          try {
            req?.abort();
          } catch {}
          finish(reject, new Error('请求超时（5s）'));
        }, 5000);

        try {
          req = net.request({
            method: 'GET',
            url: endpoint.url,
            session: sess,
          });

          req.on('response', (res) => {
            if (res.statusCode < 200 || res.statusCode >= 300) {
              res.on('data', () => {});
              res.on('end', () => {
                finish(reject, new Error(`HTTP 状态码 ${res.statusCode}`));
              });
              return;
            }

            res.on('data', (chunk) => {
              body += chunk.toString('utf-8');
            });
            res.on('error', (err) => finish(reject, err));
            res.on('end', () => {
              try {
                let value = '';
                if (endpoint.trace) {
                  const m = body.match(/^ip=([^\r\n]+)/m);
                  value = m ? m[1].trim() : '';
                } else if (endpoint.ipApi) {
                  value = String(JSON.parse(body).query || '').trim();
                } else {
                  value = endpoint.json ? JSON.parse(body).ip : body.trim();
                }
                if (!value || typeof value !== 'string') {
                  throw new Error('响应中未找到有效 IP');
                }
                finish(resolve, value.trim());
              } catch (err) {
                finish(reject, new Error(`响应解析失败: ${err.message}`));
              }
            });
          });

          req.on('error', (err) => finish(reject, new Error(`网络请求失败: ${err.message}`)));
          req.end();
        } catch (err) {
          finish(reject, new Error(`请求创建失败: ${err.message}`));
        }
      });

      const latencyMs = Math.max(1, Date.now() - t0);
      let lastRegion = acct.lastRegion || '';
      try {
        const geo = await new Promise((resolve) => {
          let gBody = '';
          const gTimer = setTimeout(() => resolve(null), 2500);
          try {
            const gReq = net.request({ method: 'GET', url: `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=countryCode` });
            gReq.on('response', (res) => {
              res.on('data', (c) => { gBody += c.toString('utf-8'); });
              res.on('end', () => { clearTimeout(gTimer); try { resolve(JSON.parse(gBody)); } catch { resolve(null); } });
              res.on('error', () => { clearTimeout(gTimer); resolve(null); });
            });
            gReq.on('error', () => { clearTimeout(gTimer); resolve(null); });
            gReq.end();
          } catch { clearTimeout(gTimer); resolve(null); }
        });
        if (geo && geo.countryCode) lastRegion = String(geo.countryCode).toUpperCase();
      } catch {}
      store.updateAccount(acct.id, { lastIp: ip, lastLatencyMs: latencyMs, ...(lastRegion ? { lastRegion } : {}) });
      return { ok: true, ip, latencyMs, region: lastRegion };
    } catch (err) {
      errors.push(`${endpoint.url}: ${err.message}`);
    }
  }

  return { ok: false, error: `所有 IP 查询接口均失败：${errors.join('；')}` };
}

async function probeAllIps(platform = '') {
  const list = store.data.accounts.filter((a) => !platform || a.platform === platform);
  const results = new Array(list.length);
  let nextIndex = 0;

  async function worker() {
    while (true) {
      const index = nextIndex++;
      if (index >= list.length) return;

      const acct = list[index];
      try {
        const r = await probeExitIp(acct);
        results[index] = {
          id: acct.id,
          name: acct.name,
          platform: acct.platform,
          ...r,
        };
      } catch (err) {
        results[index] = {
          id: acct.id,
          name: acct.name,
          platform: acct.platform,
          ok: false,
          error: err.message,
        };
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(4, list.length) }, () => worker())
  );

  // Detect IP collisions among successful probes
  const ipCounts = {};
  for (const r of results) {
    if (r.ok && r.ip) ipCounts[r.ip] = (ipCounts[r.ip] || 0) + 1;
  }
  const collisions = Object.entries(ipCounts)
    .filter(([, count]) => count > 1)
    .map(([ip, count]) => ({ ip, count, accounts: results.filter((r) => r.ip === ip).map((r) => r.name) }));
  return { results, collisions };
}

function invokeRendererCommand(channel, payload, timeoutMs = 18000) {
  return new Promise((resolve) => {
    if (!mainWindow || mainWindow.isDestroyed()) {
      return resolve({ ok: false, error: 'MuseHub 主窗口未打开' });
    }
    const reqId = crypto.randomBytes(6).toString('hex');
    const replyChannel = `renderer:reply:${reqId}`;
    const timer = setTimeout(() => {
      ipcMain.removeAllListeners(replyChannel);
      resolve({ ok: false, error: '等待工作区响应超时' });
    }, timeoutMs);

    ipcMain.once(replyChannel, (_ev, result) => {
      clearTimeout(timer);
      resolve(result);
    });
    mainWindow.webContents.send(channel, { reqId, ...payload });
  });
}

async function handleDesktopHandoff(windowKeyword, text, fromMcp = false) {
  if (fromMcp && store.data.security.requireConfirmOnMcpDesktopHandoff) {
    const preview = String(text || '').slice(0, 220);
    const res = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: 'AIHUB 安全确认 · 桌面 AI 联动',
      message: `本地 MCP 请求向桌面应用「${windowKeyword}」投递文本`,
      detail: `操作仅写入剪贴板并唤起目标窗口（不执行任何 Shell 命令）。\n\n文本预览：\n${preview}${String(text || '').length > 220 ? '…' : ''}`,
      buttons: ['拒绝', '允许投递'],
      defaultId: 1,
      cancelId: 0,
    });
    if (res.response !== 1) {
      return { ok: false, denied: true, message: '用户拒绝了本次桌面联动请求' };
    }
  }
  return handoffToDesktopWindow(windowKeyword, text);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1520,
    height: 940,
    minWidth: 1120,
    minHeight: 700,
    show: false,
    backgroundColor: '#f4f6fb',
    title: 'AIHUB — 多号 AI 隔离与主控协同工作台',
    icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: {
      color: '#00000000',
      symbolColor: '#64748b',
      height: 42,
    },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,
    },
  });

  mainWindow.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
  const emitSlotHostBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try {
      mainWindow.webContents.send('slot:host-bounds-changed', {
        bounds: mainWindow.getContentBounds(),
        minimized: mainWindow.isMinimized(),
      });
    } catch {}
  };
  mainWindow.on('move', emitSlotHostBounds);
  mainWindow.on('resize', emitSlotHostBounds);
  mainWindow.on('minimize', () => { try { slotEmbedder?.hideAllTemporarily(); } catch {} });
  mainWindow.on('restore', emitSlotHostBounds);
  mainWindow.on('closed', () => { try { slotEmbedder?.dispose(); } catch {} });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  const OAUTH_POPUP_RE = /accounts\.google\.com|\/gsi\/|appleid\.apple\.com|api\.twitter\.com\/oauth|api\.x\.com\/oauth|twitter\.com\/i\/oauth|x\.com\/i\/(?:oauth|flow)|facebook\.com\/.*oauth|login\.microsoftonline\.com|login\.live\.com|github\.com\/login\/oauth|discord\.com\/(?:api\/)?oauth2|auth0\.com|clerk\.|open\.weixin\.qq\.com|oauth2|\/oauth\/|\/sso\/|\/authorize\b|\/auth\/(?:google|apple|github|login|callback)/i;

  function isOAuthOrPopupRequest({ url = '', frameName = '', features = '' } = {}) {
    const u = String(url || '').trim();
    if (OAUTH_POPUP_RE.test(u)) return true;
    const hasPopupSpecs = /\b(width|height|popup)\s*=/i.test(String(features || ''));
    const hasNamedPopup = Boolean(frameName && !/^(_blank|_self|_parent|_top|new)$/i.test(String(frameName)));
    if ((!u || u === 'about:blank') && (hasPopupSpecs || hasNamedPopup)) return true;
    return false;
  }

  // Ensure every attached webview inherits its account's fingerprint UA, WebRTC IP leak policy & isolated OAuth popup session!
  app.on('web-contents-created', (_ev, contents) => {
    if (contents.getType() === 'webview') {
      let resolvedUa = getCleanChromeUA();
      let blockWebrtc = true;
      try {
        const acct = (store && store.data && store.data.accounts || []).find(
          (a) => session.fromPartition(`persist:${a.id}`) === contents.session
        );
        const fp = acct ? ensureFingerprint(acct) : null;
        if (fp && fp.enabled !== false) {
          if (fp.userAgent) resolvedUa = fp.userAgent;
          blockWebrtc = fp.webrtcBlock !== false;
        }
      } catch {}
      contents.setUserAgent(resolvedUa);
      if (blockWebrtc && typeof contents.setWebRTCIPHandlingPolicy === 'function') {
        try { contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp'); } catch {}
      }

      // Allow OAuth login popups (Google / Apple / X / GitHub / etc.) INHERITING the exact account session & proxy!
      contents.setWindowOpenHandler((details) => {
        const { url, frameName, features } = details || {};
        if (isOAuthOrPopupRequest({ url, frameName, features })) {
          const hostWin = BrowserWindow.fromWebContents(contents.hostWebContents || contents) || mainWindow || undefined;
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              width: 540,
              height: 720,
              autoHideMenuBar: true,
              title: '安全登录授权 — AIHUB 独立隔离会话',
              icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
              parent: hostWin,
              webPreferences: {
                session: contents.session,
                contextIsolation: true,
                nodeIntegration: false,
                sandbox: true,
              },
            },
          };
        }
        if (!url || !/^https?:\/\//i.test(url)) return { action: 'deny' };
        try {
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('webview:open-subpage', { webContentsId: contents.id, url });
          } else {
            contents.loadURL(url);
          }
        } catch {}
        return { action: 'deny' };
      });

      // Ensure OAuth popup child window keeps clean Chrome UA (no "Electron/xx") & WebRTC policy on the shared account session
      contents.on('did-create-window', (childWin) => {
        try {
          if (!childWin || childWin.isDestroyed()) return;
          childWin.webContents.setUserAgent(contents.getUserAgent() || resolvedUa);
          if (blockWebrtc && typeof childWin.webContents.setWebRTCIPHandlingPolicy === 'function') {
            childWin.webContents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
          }
        } catch {}
      });

      // Native right-click context menu for images, videos, links & text in all webviews
      contents.on('context-menu', (_ce, params) => {
        const template = [];
        if (params.mediaType === 'image' && params.srcURL) {
          template.push(
            { label: '💾 保存图片并打开文件夹', click: () => saveMediaToDownloadsAndReveal(contents.session, params.srcURL, 'aihub_img').catch(() => contents.downloadURL(params.srcURL)) },
            { label: '📋 复制图片', click: () => contents.copyImageAt(params.x, params.y) },
            { label: '🔗 复制图片链接', click: () => clipboard.writeText(params.srcURL) },
            { label: '🌐 在默认浏览器打开图片', click: () => shell.openExternal(params.srcURL) },
            { type: 'separator' }
          );
        } else if (params.mediaType === 'video' && params.srcURL) {
          template.push(
            { label: '💾 保存视频并打开文件夹', click: () => saveMediaToDownloadsAndReveal(contents.session, params.srcURL, 'aihub_video').catch(() => contents.downloadURL(params.srcURL)) },
            { label: '🔗 复制视频链接', click: () => clipboard.writeText(params.srcURL) },
            { label: '🌐 在默认浏览器打开视频', click: () => shell.openExternal(params.srcURL) },
            { type: 'separator' }
          );
        }
        if (params.linkURL) {
          template.push(
            { label: '🔗 复制链接地址', click: () => clipboard.writeText(params.linkURL) },
            { label: '🌐 在默认浏览器打开链接', click: () => shell.openExternal(params.linkURL) },
            { type: 'separator' }
          );
        }
        if (params.selectionText) {
          template.push({ label: '复制文字', role: 'copy' });
        }
        if (params.isEditable) {
          template.push(
            { label: '剪切', role: 'cut' },
            { label: '复制', role: 'copy' },
            { label: '粘贴', role: 'paste' },
            { label: '全选', role: 'selectAll' }
          );
        } else if (!template.length) {
          template.push(
            { label: '↻ 刷新页面', click: () => contents.reload() },
            { label: '全选', role: 'selectAll' }
          );
        }
        try {
          Menu.buildFromTemplate(template).popup({ window: mainWindow });
        } catch {}
      });
    }
  });
}

app.on('second-instance', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.on('login', (event, webContents, _details, authInfo, callback) => {
  if (!authInfo.isProxy) return;
  try {
    const sess = webContents.session;
    for (const [part, creds] of proxyAuthMap.entries()) {
      if (session.fromPartition(part) === sess) {
        event.preventDefault();
        callback(creds.username, creds.password);
        return;
      }
    }
  } catch {}
});

app.whenReady().then(async () => {
  if (!gotTheLock) return;
  app.userAgentFallback = getCleanChromeUA();
  store = new ConfigStore(app.getPath('userData'));

  for (const acct of store.data.accounts) {
    await applyProxyForAccount(acct);
  }

  createWindow();

  mcpServer = new LocalMcpServer({
    store,
    handlers: {
      listAccounts: (platform) => {
        const list = store.data.accounts.filter((a) => !platform || a.platform === platform);
        return {
          count: list.length,
          accounts: list.map((a) => ({
            id: a.id,
            platform: a.platform,
            name: a.name,
            url: a.url,
            isMaster: a.isMaster,
            hasProxy: Boolean(a.proxy),
            proxy: a.proxy ? '(configured)' : 'system',
            lastIp: a.lastIp,
            quotaStatus: a.quotaStatus,
            note: a.note,
          })),
        };
      },
      getAllStatus: async (platform) => {
        return invokeRendererCommand('mcp:get-all-status', { platform });
      },
      readLatestReply: async (accountId) => {
        if (!store.getAccount(accountId)) throw new Error(`Account not found: ${accountId}`);
        return invokeRendererCommand('mcp:read-latest-reply', { accountId });
      },
      switchAccount: async (accountId) => {
        const acct = store.getAccount(accountId);
        if (!acct) throw new Error(`Account not found: ${accountId}`);
        if (mainWindow && !mainWindow.isDestroyed()) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.focus();
        }
        return invokeRendererCommand('mcp:switch-account', { accountId });
      },
      sendPrompt: async (accountId, text, autoSubmit) => {
        const acct = store.getAccount(accountId);
        if (!acct) throw new Error(`Account not found: ${accountId}`);
        const effectiveAuto = Boolean(autoSubmit && store.data.security.allowAutoSubmitFromMcp);
        return invokeRendererCommand('mcp:send-prompt', {
          accountId,
          text: String(text || ''),
          autoSubmit: effectiveAuto,
        });
      },
      broadcastPrompt: async (accountIds, text, autoSubmit) => {
        const effectiveAuto = Boolean(autoSubmit && store.data.security.allowAutoSubmitFromMcp);
        const results = [];
        for (const id of accountIds) {
          if (!store.getAccount(id)) {
            results.push({ accountId: id, ok: false, error: 'Account not found' });
            continue;
          }
          const r = await invokeRendererCommand('mcp:send-prompt', {
            accountId: id,
            text: String(text || ''),
            autoSubmit: effectiveAuto,
          });
          results.push({ accountId: id, ...r });
        }
        return { results };
      },
      probeAllIps: (platform) => probeAllIps(platform),
      getTaskLedger: (filter) => {
        const tasks = store.listTasks(filter || {});
        return { count: tasks.length, tasks };
      },
      upsertTaskLedger: (args) => {
        if (args.id) {
          const task = store.updateTask(args.id, args);
          const conflicts = store.findDuplicateTasks(task.topic, task.id);
          return { ok: true, updated: true, task, conflicts };
        }
        const { task, conflicts } = store.addTask(args);
        return { ok: true, created: true, task, conflicts };
      },
      getVideoPatrol: async () => {
        return invokeRendererCommand('mcp:get-video-patrol', {});
      },
      syncAwarenessToMuses: async (accountIds, autoSubmit) => {
        const effectiveAuto = Boolean(autoSubmit && store.data.security.allowAutoSubmitFromMcp);
        return invokeRendererCommand('mcp:sync-awareness', {
          accountIds: Array.isArray(accountIds) ? accountIds : [],
          autoSubmit: effectiveAuto,
        });
      },
      desktopHandoff: (windowKeyword, text, fromMcp) => handleDesktopHandoff(windowKeyword, text, fromMcp),
      museGenerateAndReturn: async ({ accountId = '', prompt = '', kind = 'image', timeoutSec = 75 } = {}) => {
        const cleanPrompt = String(prompt || '').trim();
        if (!cleanPrompt) throw new Error('prompt 不能为空');
        const muses = (store.data.accounts || []).filter((a) => a.platform === 'muse');
        const acct = (accountId ? store.getAccount(accountId) : null)
          || muses.find((a) => a.isMaster)
          || muses[0];
        if (!acct) throw new Error('AIHUB 中未找到可用的 Muse 账号');

        await applyProxyForAccount(acct);
        const sess = session.fromPartition(`persist:${acct.id}`);

        // 1) Record baseline latest bot message
        let baseBotText = '';
        let baseImgSet = new Set();
        let baseVidSet = new Set();
        try {
          const h0 = await fetchMuseHistoryDirect(acct.id, sess, acct.proxy || '', 6);
          const bots0 = (h0?.messages || []).filter((m) => m.role === 'bot');
          const last0 = bots0[bots0.length - 1];
          if (last0) {
            baseBotText = String(last0.text || '').trim();
            (last0.imgs || last0.images || []).forEach((u) => baseImgSet.add(typeof u === 'string' ? u : (u.rawUrl || u.url || u.preview || '')));
            (last0.vids || last0.videos || []).forEach((u) => baseVidSet.add(typeof u === 'string' ? u : (u.rawUrl || u.url || '')));
          }
        } catch {}

        // 2) Send prompt directly over Muse native encrypted Noise protocol
        const finalPrompt = kind === 'video'
          ? `请直接根据以下提示词生成一段高质量视频：\n${cleanPrompt}`
          : `请直接根据以下提示词生成一张高清图片：\n${cleanPrompt}`;
        const sendRes = await sendMusePromptDirect(acct.id, sess, acct.proxy || '', finalPrompt, emitNoiseLine(acct.id));
        if (!sendRes?.ok) {
          return { ok: false, accountId: acct.id, accountName: acct.name, error: sendRes?.error || 'Muse 协议发送失败（请确认该 Muse 号已登录）' };
        }

        // 3) Poll Muse history until new generated image/video arrives
        const maxMs = Math.max(15, Math.min(180, Number(timeoutSec) || 75)) * 1000;
        const deadline = Date.now() + maxMs;
        let replyText = '';
        let foundImgs = [];
        let foundVids = [];
        let textOnlyRounds = 0;

        const extractUrls = (msg) => {
          const imgs = new Set();
          const vids = new Set();
          for (const it of (msg?.imgs || msg?.images || [])) {
            const u = typeof it === 'string' ? it : (it?.rawUrl || it?.url || it?.preview || '');
            if (u && !baseImgSet.has(u)) imgs.add(u);
          }
          for (const it of (msg?.vids || msg?.videos || [])) {
            const u = typeof it === 'string' ? it : (it?.rawUrl || it?.url || '');
            if (u && !baseVidSet.has(u)) vids.add(u);
          }
          const urlRe = /https?:\/\/[^\s"'<>)\]]+/gi;
          let m;
          while ((m = urlRe.exec(String(msg?.text || ''))) !== null) {
            const u = m[0];
            if (/\.(mp4|webm|mov)(\?|$)/i.test(u) && !baseVidSet.has(u)) vids.add(u);
            else if (/\.(png|jpe?g|webp|gif)(\?|$)/i.test(u) && !baseImgSet.has(u)) imgs.add(u);
          }
          return { imgs: [...imgs], vids: [...vids] };
        };

        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 3000));
          try {
            const h = await fetchMuseHistoryDirect(acct.id, sess, acct.proxy || '', 6);
            const bots = (h?.messages || []).filter((m) => m.role === 'bot');
            const last = bots[bots.length - 1];
            if (!last) continue;
            const curText = String(last.text || '').trim();
            const media = extractUrls(last);
            if (media.imgs.length || media.vids.length) {
              replyText = curText;
              foundImgs = media.imgs;
              foundVids = media.vids;
              break;
            }
            if (curText && curText !== baseBotText) {
              replyText = curText;
              textOnlyRounds++;
              // Give Muse up to ~15s after initial text to attach rendered media
              if (textOnlyRounds >= 5) break;
            }
          } catch {}
        }

        // 4) Fetch generated images inside the authenticated Muse session -> base64 dataUrl so Chrome plugin displays directly!
        const imageDataUrls = [];
        for (const imgUrl of foundImgs.slice(0, 3)) {
          try {
            if (imgUrl.startsWith('data:')) { imageDataUrls.push(imgUrl); continue; }
            if (typeof sess.fetch === 'function') {
              const r = await sess.fetch(imgUrl, { credentials: 'include' });
              if (r.ok) {
                const ct = r.headers.get('content-type') || 'image/png';
                const ab = await r.arrayBuffer();
                imageDataUrls.push(`data:${ct};base64,${Buffer.from(ab).toString('base64')}`);
                continue;
              }
            }
            imageDataUrls.push(imgUrl);
          } catch {
            imageDataUrls.push(imgUrl);
          }
        }

        return {
          ok: true,
          accountId: acct.id,
          accountName: acct.name,
          text: replyText,
          imageDataUrls,
          imageUrls: foundImgs,
          videoUrls: foundVids,
        };
      },
    },
  });

  if (store.data.mcp.enabled) {
    await mcpServer.start();
  }

  // ===== Built-in AI Agent tool bridge =====
  // Reuses the same tool implementations as the MCP server, but auto-submit gating is decided
  // by the in-app AI settings (ai.allowAutoSubmit) OR the external MCP security switch.
  const executeAiTool = async (name, args = {}) => {
    const internalAuto = Boolean(store.data.ai && store.data.ai.allowAutoSubmit);
    const autoOk = Boolean(args && args.autoSubmit) && (internalAuto || Boolean(store.data.security.allowAutoSubmitFromMcp));

    if (name === 'send_prompt') {
      const acct = store.getAccount(args.accountId);
      if (!acct) throw new Error(`Account not found: ${args.accountId}`);
      const text = String(args.text || '');
      if (!text.trim()) throw new Error('发送内容为空');
      return invokeRendererCommand('mcp:send-prompt', { accountId: args.accountId, text, autoSubmit: autoOk }, 45000);
    }
    if (name === 'broadcast_prompt') {
      const ids = Array.isArray(args.accountIds) ? args.accountIds : [];
      if (!ids.length) return { ok: false, error: 'accountIds 不能为空' };
      const text = String(args.text || '');
      if (!text.trim()) return { ok: false, error: '发送内容为空' };
      const results = [];
      for (const id of ids) {
        if (!store.getAccount(id)) {
          results.push({ accountId: id, ok: false, error: 'Account not found' });
          continue;
        }
        const r = await invokeRendererCommand('mcp:send-prompt', { accountId: id, text, autoSubmit: autoOk }, 45000);
        results.push({ accountId: id, ...r });
      }
      return { ok: results.some((r) => r.ok), autoSubmit: autoOk, results };
    }
    if (name === 'sync_awareness_to_muses') {
      return invokeRendererCommand('mcp:sync-awareness', {
        accountIds: Array.isArray(args.accountIds) ? args.accountIds : [],
        autoSubmit: autoOk,
      }, 60000);
    }
    return mcpServer.callTool(name, args);
  };

  let aiAgentBusy = false;

  ipcMain.handle('ai:panel-get-config', () => {
    const ai = store.data.ai || {};
    return {
      ok: true,
      config: {
        baseUrl: ai.baseUrl || '',
        model: ai.model || '',
        apiKey: ai.apiKey || '',
        allowAutoSubmit: Boolean(ai.allowAutoSubmit),
        maxSteps: Number(ai.maxSteps) || 8,
        externalAutoSubmitAllowed: Boolean(store.data.security && store.data.security.allowAutoSubmitFromMcp),
      },
    };
  });

  ipcMain.handle('ai:panel-save-config', (_ev, patch = {}) => {
    try {
      const saved = store.updateAiConfig(patch || {});
      return { ok: true, config: saved };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('ai:panel-chat', async (_ev, payload = {}) => {
    if (aiAgentBusy) return { ok: false, error: '上一条指令仍在执行中，请稍候…' };
    aiAgentBusy = true;
    try {
      return await runAiAgent({
        store,
        toolDefs: TOOL_DEFINITIONS,
        callTool: executeAiTool,
        messages: payload.messages,
      });
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    } finally {
      aiAgentBusy = false;
    }
  });

  // ===== Tier 1 Fingerprint Sync IPC + Tier 2 Independent Chromium Container + Local Skills =====
  ipcMain.on('fp:get-for-current-webview', (ev) => {
    try {
      const sess = ev.sender && ev.sender.session;
      const acct = (store && store.data && store.data.accounts || []).find(
        (a) => session.fromPartition(`persist:${a.id}`) === sess
      );
      ev.returnValue = acct ? ensureFingerprint(acct) : null;
    } catch {
      ev.returnValue = null;
    }
  });

  function findChromiumExecutable() {
    const candidates = [
      process.env.AIHUB_CHROME_PATH,
      'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
      'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
      'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
      'C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe',
    ].filter(Boolean);
    return candidates.find((p) => fs.existsSync(p)) || '';
  }

  function listLocalSkills() {
    const roots = [
      path.join(os.homedir(), '.gemini', 'config', 'skills'),
      path.join(os.homedir(), '.gemini', 'skills'),
      path.join(os.homedir(), '.agents', 'skills'),
    ];
    const seen = new Map();
    for (const root of roots) {
      if (!fs.existsSync(root)) continue;
      let entries = [];
      try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
      for (const ent of entries) {
        if (!ent.isDirectory() || seen.has(ent.name)) continue;
        const skillFile = path.join(root, ent.name, 'SKILL.md');
        if (!fs.existsSync(skillFile)) continue;
        let desc = '';
        try {
          const head = fs.readFileSync(skillFile, 'utf-8').slice(0, 1200);
          const m = head.match(/description:\s*["']?([^\r\n"']+)/i);
          if (m) desc = m[1].trim();
        } catch {}
        seen.set(ent.name, { name: ent.name, description: desc, dir: path.join(root, ent.name), skillFile });
      }
    }
    return Array.from(seen.values()).sort((a, b) => a.name.localeCompare(b.name));
  }

  // ===== IPC Handlers =====
  ipcMain.handle('state:get', () => ({
    ...store.getAll(),
    userDataPath: app.getPath('userData'),
    fpPreloadUrl: pathToFileURL(path.join(__dirname, 'fingerprintPreload.js')).href,
    mcpRunning: Boolean(mcpServer && mcpServer.server),
  }));

  ipcMain.handle('account:regenerate-fp', async (_ev, { id, overrides }) => {
    const acct = store.regenerateFingerprint(id, overrides || {});
    await applyProxyForAccount(acct, { forceReconnect: true });
    return acct;
  });

  ipcMain.handle('account:launch-container', async (_ev, id) => {
    const acct = store.getAccount(id);
    if (!acct) return { ok: false, error: '账号不存在' };
    const exe = findChromiumExecutable();
    if (!exe) return { ok: false, error: '未在本机找到 Chrome / Edge / Brave 可执行文件' };
    const fp = ensureFingerprint(acct);
    const profileDir = path.join(app.getPath('userData'), 'IsolatedProfiles', acct.id);
    fs.mkdirSync(profileDir, { recursive: true });
    const args = [
      `--user-data-dir=${profileDir}`,
      '--no-first-run',
      '--no-default-browser-check',
      '--disable-blink-features=AutomationControlled',
    ];
    const parsedProxy = parseProxyInput(acct.proxy);
    if (parsedProxy.mode === 'fixed_servers' && parsedProxy.proxyRules) {
      args.push(`--proxy-server=${parsedProxy.proxyRules}`);
    } else if (parsedProxy.mode === 'direct') {
      args.push('--no-proxy-server');
    }
    if (fp && fp.enabled !== false) {
      if (fp.userAgent) args.push(`--user-agent=${fp.userAgent}`);
      if (Array.isArray(fp.languages) && fp.languages[0]) args.push(`--lang=${fp.languages[0]}`);
      if (fp.webrtcBlock !== false) args.push('--force-webrtc-ip-handling-policy=disable_non_proxied_udp');
      if (fp.screenWidth && fp.screenHeight) args.push(`--window-size=${Math.min(1440, fp.screenWidth)},${Math.min(900, fp.screenHeight)}`);
    }
    args.push(acct.url || 'https://muse.ai');
    try {
      const child = spawn(exe, args, { detached: true, stdio: 'ignore' });
      child.unref();
      return { ok: true, browser: path.basename(exe), profileDir };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('platform:add-custom', async (_ev, payload) => {
    const res = store.addCustomPlatform(payload || {});
    if (res.account) await applyProxyForAccount(res.account);
    return res;
  });
  ipcMain.handle('platform:delete-custom', (_ev, id) => ({ ok: store.deleteCustomPlatform(id) }));

  // Helper: deterministic fixed port mapping using original slot index (never shifts when earlier nodes are unchecked!)
  function buildResolvedPoolNodes(pool) {
    const basePort = Number(pool?.basePort) || 43001;
    const subList = (pool?.subNodes || []).map((n, origIdx) => ({
      ...n,
      _source: 'sub',
      _origIdx: origIdx,
      resolvedProxy: n.directProxy || `http://127.0.0.1:${basePort + origIdx}`,
    }));
    const manOffset = subList.length;
    const manList = (pool?.manualNodes || []).map((n, origIdx) => ({
      ...n,
      _source: 'manual',
      _origIdx: origIdx,
      resolvedProxy: n.directProxy || `http://127.0.0.1:${basePort + manOffset + origIdx}`,
    }));
    return [...manList, ...subList];
  }

  function extractLocalLoopbackPort(proxyUrl) {
    const m = String(proxyUrl || '').trim().match(/^(?:[a-z0-9]+:\/\/)?(?:[^@]+@)?(127\.0\.0\.1|localhost):(\d{2,5})$/i);
    return m ? Number(m[2]) : 0;
  }

  function fisherYatesShuffle(items) {
    const arr = [...items];
    for (let i = arr.length - 1; i > 0; i--) {
      const j = crypto.randomInt(0, i + 1);
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  async function probeRawProxyExitIp(proxyRaw, timeoutMs = 4200) {
    const part = `temp-pool-ip-${crypto.randomBytes(5).toString('hex')}`;
    const sess = session.fromPartition(part, { cache: false });
    const parsed = parseProxyInput(proxyRaw);
    if (parsed.auth) proxyAuthMap.set(part, parsed.auth);
    try {
      sess.setUserAgent(getCleanChromeUA());
      if (parsed.mode === 'system') await sess.setProxy({ mode: 'system' });
      else if (parsed.mode === 'direct') await sess.setProxy({ mode: 'direct' });
      else await sess.setProxy({ mode: 'fixed_servers', proxyRules: parsed.proxyRules, proxyBypassRules: '<local>' });

      const endpoints = [
        { url: 'https://1.1.1.1/cdn-cgi/trace', trace: true },
        { url: 'http://ip-api.com/json?fields=query', ipApi: true },
        { url: 'https://api.ipify.org?format=json', json: true },
        { url: 'https://checkip.amazonaws.com', json: false },
      ];
      for (const ep of endpoints) {
        try {
          const t0 = Date.now();
          const ip = await new Promise((resolve, reject) => {
            let settled = false;
            let body = '';
            let req;
            const finish = (fn, val) => { if (settled) return; settled = true; clearTimeout(timer); fn(val); };
            const timer = setTimeout(() => { try { req?.abort(); } catch {} finish(reject, new Error('timeout')); }, timeoutMs);
            try {
              req = net.request({ method: 'GET', url: ep.url, session: sess });
              req.on('response', (res) => {
                if (res.statusCode < 200 || res.statusCode >= 300) {
                  res.on('data', () => {});
                  res.on('end', () => finish(reject, new Error(`HTTP ${res.statusCode}`)));
                  return;
                }
                res.on('data', (c) => { body += c.toString('utf-8'); });
                res.on('error', (e) => finish(reject, e));
                res.on('end', () => {
                  try {
                    let val = '';
                    if (ep.trace) {
                      const m = body.match(/^ip=([^\r\n]+)/m);
                      val = m ? m[1].trim() : '';
                    } else if (ep.ipApi) {
                      val = String(JSON.parse(body).query || '').trim();
                    } else {
                      val = ep.json ? JSON.parse(body).ip : body.trim();
                    }
                    if (!val || typeof val !== 'string') throw new Error('empty ip');
                    finish(resolve, val.trim());
                  } catch (e) { finish(reject, e); }
                });
              });
              req.on('error', (e) => finish(reject, e));
              req.end();
            } catch (e) { finish(reject, e); }
          });
          return { ok: true, ip, latencyMs: Math.max(1, Date.now() - t0) };
        } catch {}
      }
      return { ok: false, ip: '', latencyMs: -1 };
    } finally {
      proxyAuthMap.delete(part);
      try { await sess.closeAllConnections(); } catch {}
    }
  }

  // ===== Proxy Pool IPCs =====
  const isSupportedMuseRegionNode = (n) => {
    const raw = `${n?.name || ''} ${n?.region || ''} ${n?.country || ''}`;
    const upper = raw.toUpperCase();
    // Explicitly reject unsupported / unwanted regions first (including India)
    if (/越南|🇻🇳|\bVN\b|VIETNAM|印度|孟买|🇮🇳|\bIN\b|INDIA|中国大陆|国内|本地出口|🇨🇳|\bCN\b|俄罗斯|🇷🇺|\bRU\b|马来西亚|🇲🇾|\bMY\b|泰国|🇹🇭|\bTH\b|印尼|印度尼西亚|🇮🇩|\bID\b|土耳其|🇹🇷|\bTR\b|阿联酋|🇦🇪|\bAE\b|伊朗|\bIR\b|朝鲜|\bKP\b/.test(upper)) {
      return false;
    }
    // Strict whitelist: only explicitly supported Muse regions (excluding India)
    return /日本|东京|大阪|🇯🇵|\bJP\b|JAPAN|韩国|首尔|🇰🇷|\bKR\b|KOREA|台湾|台北|🇹🇼|\bTW\b|TAIWAN|香港|🇭🇰|\bHK\b|HONG\s?KONG|新加坡|狮城|🇸🇬|\bSG\b|SINGAPORE|美国|美西|美东|洛杉矶|硅谷|西雅图|纽约|🇺🇸|\bUS\b|\bUSA\b|UNITED\s?STATES|英国|伦敦|🇬🇧|\bGB\b|\bUK\b|加拿大|🇨🇦|\bCA\b|澳洲|澳大利亚|🇦🇺|\bAU\b|德国|法兰克福|🇩🇪|\bDE\b|法国|🇫🇷|\bFR\b|荷兰|🇳🇱|\bNL\b|瑞士|🇨🇭|\bCH\b|意大利|🇮🇹|\bIT\b|西班牙|🇪🇸|\bES\b|爱尔兰|🇮🇪|\bIE\b|MUSE-\d+\s*节点/.test(upper);
  };

  ipcMain.handle('proxypool:list', () => store.listProxyPools());
  ipcMain.handle('proxypool:save', async (_ev, pool) => {
    const saved = store.saveProxyPool(pool || {});
    try { await syncSingboxForPools(store.listProxyPools(), store.dataDir || app.getPath('userData')); } catch {}
    return saved;
  });
  ipcMain.handle('proxypool:delete', (_ev, id) => ({ ok: store.deleteProxyPool(id) }));
  ipcMain.handle('proxypool:fetch-sub', async (_ev, url) => {
    try {
      const allNodes = await fetchSubscription(String(url || '').trim());
      const nodes = allNodes.filter((n) => isSupportedMuseRegionNode(n));
      return { ok: true, count: nodes.length, skippedUnsupported: allNodes.length - nodes.length, nodes };
    } catch (err) {
      return { ok: false, error: err.message, nodes: [] };
    }
  });
  ipcMain.handle('proxypool:parse-manual', (_ev, rawText) => {
    const allNodes = parseSubscriptionText(rawText || '');
    const nodes = allNodes.filter((n) => isSupportedMuseRegionNode(n));
    return { ok: true, count: nodes.length, skippedUnsupported: allNodes.length - nodes.length, nodes };
  });
  ipcMain.handle('proxypool:sync-clash', async () => {
    try {
      const appData = process.env.APPDATA || '';
      const candidates = [
        path.join(appData, 'io.github.clash-verge-rev.clash-verge-rev', 'clash-verge.yaml'),
        path.join(appData, 'io.github.clash-verge-rev.clash-verge-rev', 'config.yaml'),
      ];
      const yamlPath = candidates.find((p) => p && fs.existsSync(p));
      if (!yamlPath) return { ok: false, error: '未找到本机 Clash Verge 配置文件 (clash-verge.yaml)', nodes: [] };
      const lines = fs.readFileSync(yamlPath, 'utf-8').split(/\r?\n/);
      const listeners = [];
      for (let i = 0; i < lines.length; i++) {
        const m = lines[i].match(/^\s*port:\s*(\d{4,5})\s*$/);
        if (!m) continue;
        const port = Number(m[1]);
        if (port < 1024 || port > 65535) continue;
        let proxy = '';
        for (let j = i; j < Math.min(i + 6, lines.length); j++) {
          const pm = lines[j].match(/^\s*proxy:\s*(.+?)\s*$/);
          if (pm) { proxy = pm[1].replace(/^['"]|['"]$/g, '').trim(); break; }
        }
        if (proxy) listeners.push({ port, proxy });
      }
      listeners.sort((a, b) => a.port - b.port);
      const inferTz = (name) => {
        const s = String(name || '').toUpperCase();
        if (/美国|美西|洛杉矶|硅谷|西雅图|US|USA|LAX|SJC|SEA/.test(s)) return 'America/Los_Angeles';
        if (/纽约|美东|NYC|IAD|JFK/.test(s)) return 'America/New_York';
        if (/日本|东京|大阪|JP|JPN|NRT|TYO|KIX/.test(s)) return 'Asia/Tokyo';
        if (/新加坡|狮城|SG|SGP|SIN/.test(s)) return 'Asia/Singapore';
        if (/英国|伦敦|UK|GB|LON/.test(s)) return 'Europe/London';
        if (/香港|台湾|台灣|HK|TW|中国|CN/.test(s)) return 'Asia/Shanghai';
        return '';
      };
      const allNodes = listeners.map((l) => ({
        id: `clash_${l.port}`,
        protocol: 'HTTP',
        name: l.proxy,
        server: '127.0.0.1',
        port: l.port,
        directProxy: `http://127.0.0.1:${l.port}`,
        regionTz: inferTz(l.proxy),
        enabled: true,
        latencyMs: null,
      }));
      const nodes = allNodes.filter((n) => isSupportedMuseRegionNode(n));
      return { ok: true, count: nodes.length, skippedUnsupported: allNodes.length - nodes.length, nodes, source: yamlPath };
    } catch (err) {
      return { ok: false, error: err.message || String(err), nodes: [] };
    }
  });
  async function probeHttp204ViaProxy(proxyUrl, timeoutMs = 3000) {
    const http = require('http');
    return new Promise((resolve) => {
      const start = Date.now();
      let settled = false;
      const done = (ms) => { if (!settled) { settled = true; resolve(ms); } };
      try {
        const u = new URL(proxyUrl);
        const req = http.request({
          host: u.hostname,
          port: Number(u.port) || 80,
          method: 'GET',
          path: 'http://www.gstatic.com/generate_204',
          headers: { Host: 'www.gstatic.com', 'User-Agent': 'Mozilla/5.0' },
          timeout: timeoutMs,
        }, (res) => {
          res.resume();
          const elapsed = Date.now() - start;
          if (res.statusCode >= 200 && res.statusCode < 400) done(Math.max(1, elapsed));
          else done(-1);
        });
        req.on('timeout', () => { try { req.destroy(); } catch {} done(-1); });
        req.on('error', () => done(-1));
        req.end();
      } catch {
        done(-1);
      }
    });
  }

  ipcMain.handle('proxypool:test-nodes', async (ev, payload) => {
    const list = Array.isArray(payload) ? payload : (Array.isArray(payload?.nodes) ? payload.nodes : []);
    const basePort = Number(payload?.basePort) || 45001;
    const bypassTun = payload?.bypassTun !== false;
    const enableIpv6 = Boolean(payload?.enableIpv6);
    const out = [];
    let doneCount = 0;
    const emit = (r) => {
      doneCount++;
      try {
        if (ev?.sender && !ev.sender.isDestroyed()) {
          ev.sender.send('proxypool:test-progress', { done: doneCount, total: list.length, result: r });
        }
      } catch {}
    };

    // Split nodes: encrypted subscription nodes -> Diehao single-port clash_api engine; direct HTTP/Clash -> HTTP 204 probe
    const singboxNodes = [];
    const directNodes = [];
    list.forEach((n, idx) => {
      const hasDirect = Boolean(n.directProxy || n.resolvedProxy);
      if (!hasDirect && /^(SS|VLESS|VMESS|TROJAN)$/i.test(String(n.protocol || ''))) {
        singboxNodes.push(n);
      } else {
        directNodes.push({ n, origIdx: typeof n._origIdx === 'number' ? n._origIdx : idx });
      }
    });

    const tasks = [];
    if (singboxNodes.length) {
      tasks.push((async () => {
        const res = await testNodesWithClashApi(singboxNodes, {
          bypassTun,
          enableIpv6,
          dataDir: store.dataDir || app.getPath('userData'),
          onProgress: ({ result }) => emit(result),
        });
        if (res?.ok && Array.isArray(res.results)) out.push(...res.results);
      })());
    }
    if (directNodes.length) {
      tasks.push((async () => {
        for (let i = 0; i < directNodes.length; i += 8) {
          const batch = directNodes.slice(i, i + 8);
          const res = await Promise.all(batch.map(async ({ n, origIdx }) => {
            const resolved = n.resolvedProxy || n.directProxy || `http://127.0.0.1:${basePort + origIdx}`;
            const localPort = extractLocalLoopbackPort(resolved);
            let item;
            if (localPort > 0) {
              const localPing = await tcpPing('127.0.0.1', localPort, 600);
              if (localPing < 0) {
                item = { id: n.id, latencyMs: -1, localListening: false };
              } else {
                const ms = await probeHttp204ViaProxy(resolved, 4500);
                item = { id: n.id, latencyMs: ms, localListening: true };
              }
            } else {
              const isLoopbackServer = !n.server || /^(127\.0\.0\.1|localhost|::1)$/i.test(String(n.server).trim());
              const remoteMs = (!isLoopbackServer && n.server && n.port) ? await tcpPing(n.server, n.port, 2600) : -1;
              item = { id: n.id, latencyMs: remoteMs, localListening: true };
            }
            emit(item);
            return item;
          }));
          out.push(...res);
        }
      })());
    }
    await Promise.all(tasks);
    return { ok: true, results: out };
  });

  ipcMain.handle('proxypool:probe-exit-ips', async (_ev, { poolId } = {}) => {
    const pool = store.listProxyPools().find((p) => p.id === poolId);
    if (!pool) return { ok: false, error: '代理池不存在' };
    const resolvedAll = buildResolvedPoolNodes(pool);
    const resultsMap = new Map();
    const aliveNodes = [];
    await Promise.all(resolvedAll.map(async (n) => {
      if (n.enabled === false) return;
      const lp = extractLocalLoopbackPort(n.resolvedProxy);
      if (lp > 0) {
        const okLocal = await tcpPing('127.0.0.1', lp, 600);
        if (okLocal < 0) {
          resultsMap.set(n.id, { exitIp: '', latencyMs: -1, localDead: true });
          return;
        }
      }
      aliveNodes.push(n);
    }));

    for (let i = 0; i < aliveNodes.length; i += 8) {
      const slice = aliveNodes.slice(i, i + 8);
      await Promise.all(slice.map(async (n) => {
        const pr = await probeRawProxyExitIp(n.resolvedProxy, 4200);
        resultsMap.set(n.id, {
          exitIp: pr.ok ? pr.ip : '',
          latencyMs: pr.ok ? pr.latencyMs : -1,
          localDead: false,
        });
      }));
    }

    const patchNode = (n) => {
      const r = resultsMap.get(n.id);
      if (!r) return n;
      const dead = Boolean(r.localDead) || (typeof r.latencyMs === 'number' && r.latencyMs < 0);
      return { ...n, exitIp: r.exitIp || '', latencyMs: r.latencyMs, localDead: Boolean(r.localDead), ...(dead ? { enabled: false } : {}) };
    };
    pool.subNodes = (pool.subNodes || []).map(patchNode);
    pool.manualNodes = (pool.manualNodes || []).map(patchNode);
    const saved = store.saveProxyPool(pool);

    const uniqueIps = new Set();
    let reachable = 0;
    let deadLocal = 0;
    for (const r of resultsMap.values()) {
      if (r.localDead) deadLocal++;
      else if (r.exitIp) { reachable++; uniqueIps.add(r.exitIp); }
    }
    return {
      ok: true,
      pool: saved,
      probed: resolvedAll.length,
      reachable,
      deadLocal,
      uniqueIpCount: uniqueIps.size,
      duplicateMergedCount: Math.max(0, reachable - uniqueIps.size),
    };
  });

  ipcMain.handle('proxypool:assign-accounts', async (_ev, {
    poolId,
    accountIds,
    mode = 'random',
    alignTz = true,
    allowedNodeIds = null,
    stickyRegion = false,
    verifyExitIps = true,
    maxPerIp = 0,
  }) => {
    const pool = store.listProxyPools().find((p) => p.id === poolId);
    if (!pool) return { ok: false, error: '代理池不存在' };

    // 1) Resolve every node with its true fixed slot index BEFORE filtering enabled/region
    const allWithPorts = buildResolvedPoolNodes(pool);
    const rawEnabled = allWithPorts.filter((n) => n.enabled !== false);
    if (!rawEnabled.length) return { ok: false, error: '当前代理池没有勾选任何可用节点' };

    const allowedSet = Array.isArray(allowedNodeIds) && allowedNodeIds.length ? new Set(allowedNodeIds) : null;
    const regionFiltered = allowedSet ? rawEnabled.filter((n) => allowedSet.has(n.id)) : rawEnabled;
    if (!regionFiltered.length) return { ok: false, error: '所选地区/筛选条件下没有勾选任何可用节点' };

    // 2) Filter out dead local loopback ports (e.g. 43052..43072 not listening in Clash)
    let deadLocalSkipped = 0;
    const localChecks = await Promise.all(regionFiltered.map(async (n) => {
      const lp = extractLocalLoopbackPort(n.resolvedProxy);
      if (lp > 0) {
        const ms = await tcpPing('127.0.0.1', lp, 550);
        if (ms < 0) { deadLocalSkipped++; return null; }
      }
      return n;
    }));
    const locallyAlive = localChecks.filter(Boolean);
    if (!locallyAlive.length) {
      return {
        ok: false,
        error: `本地代理端口均未监听（已检测 ${regionFiltered.length} 个端口，如 :${pool.basePort || 43001}），请先开启 Clash/Mihomo 多端口代理或检查起始端口`,
      };
    }

    const onlineUsable = locallyAlive.filter((n) => n.latencyMs !== -1);
    const candidates = onlineUsable.length ? onlineUsable : locallyAlive;

    // 3) Build real Exit-IP map so multi-entry airport nodes sharing the same landing IP NEVER double-collide!
    const knownProxyIp = new Map();
    for (const a of (store.data.accounts || [])) {
      if (a.proxy && a.lastIp && /^\d+\.\d+\.\d+\.\d+$|:/.test(String(a.lastIp).trim())) {
        if (!knownProxyIp.has(a.proxy)) knownProxyIp.set(a.proxy, String(a.lastIp).trim());
      }
    }

    if (verifyExitIps) {
      const missingProbe = candidates.filter((n) => !n.exitIp && !knownProxyIp.has(n.resolvedProxy));
      if (missingProbe.length > 0) {
        const probedMap = new Map();
        for (let i = 0; i < missingProbe.length; i += 20) {
          const slice = missingProbe.slice(i, i + 20);
          await Promise.all(slice.map(async (n) => {
            const pr = await probeRawProxyExitIp(n.resolvedProxy, 2500);
            if (pr.ok && pr.ip) {
              n.exitIp = pr.ip;
              n.latencyMs = pr.latencyMs;
              probedMap.set(n.id, pr);
            } else {
              n.latencyMs = -1;
              probedMap.set(n.id, { ok: false });
            }
          }));
        }
        if (probedMap.size > 0) {
          const applyProbed = (item) => {
            const p = probedMap.get(item.id);
            if (!p) return item;
            return p.ok ? { ...item, exitIp: p.ip, latencyMs: p.latencyMs, localDead: false } : { ...item, latencyMs: -1 };
          };
          pool.subNodes = (pool.subNodes || []).map(applyProbed);
          pool.manualNodes = (pool.manualNodes || []).map(applyProbed);
          store.saveProxyPool(pool);
        }
      }
    }

    // Re-filter out nodes that just failed exit-IP probe (if healthy ones exist)
    const verifiedHealthy = candidates.filter((n) => n.latencyMs !== -1);
    const activeNodes = verifiedHealthy.length ? verifiedHealthy : candidates;

    const inferNodeReg = (nodeOrText) => {
      const s = typeof nodeOrText === 'string' ? nodeOrText : `${nodeOrText?.name || ''} ${nodeOrText?.regionTz || ''}`;
      if (/香港|hong\s*kong|\bhk\b/i.test(s)) return 'HK';
      if (/台湾|台灣|taiwan|\btw\b/i.test(s)) return 'TW';
      if (/日本|东京|大阪|japan|tokyo|\bjp\b/i.test(s)) return 'JP';
      if (/美国|美西|美东|usa|los_angeles|new_york|\bus\b/i.test(s)) return 'US';
      if (/新加坡|singapore|\bsg\b/i.test(s)) return 'SG';
      if (/韩国|首尔|korea|\bkr\b/i.test(s)) return 'KR';
      if (/英国|伦敦|london|\buk\b|\bgb\b/i.test(s)) return 'GB';
      if (/马来西亚|马来|malaysia|\bmy\b/i.test(s)) return 'MY';
      if (/越南|vietnam|\bvn\b/i.test(s)) return 'VN';
      if (/印度|india|\bin\b/i.test(s)) return 'IN';
      if (/德国|germany|\bde\b/i.test(s)) return 'DE';
      if (/泰国|thailand|\bth\b/i.test(s)) return 'TH';
      return '';
    };

    // 4) Group active nodes into unique real Exit-IP buckets (1 bucket = 1 unique real exit IP!)
    const bucketMap = new Map();
    for (const n of activeNodes) {
      const realIp = String(n.exitIp || knownProxyIp.get(n.resolvedProxy) || '').trim();
      const bucketKey = realIp ? `ip:${realIp}` : `proxy:${n.resolvedProxy}`;
      if (!bucketMap.has(bucketKey)) {
        bucketMap.set(bucketKey, {
          key: bucketKey,
          exitIp: realIp,
          nodes: [],
          regions: new Set(),
          load: 0,
          order: bucketMap.size,
        });
      }
      const b = bucketMap.get(bucketKey);
      b.nodes.push(n);
      const reg = inferNodeReg(n);
      if (reg) b.regions.add(reg);
    }
    for (const b of bucketMap.values()) {
      b.nodes.sort((a, c) => ((a.latencyMs > 0 ? a.latencyMs : 9999) - (c.latencyMs > 0 ? c.latencyMs : 9999)));
    }

    const targets = (Array.isArray(accountIds) ? accountIds : []).map((id) => store.getAccount(id)).filter(Boolean);
    if (!targets.length) return { ok: false, error: '请先选择要分配的目标账号' };

    const targetIdSet = new Set(targets.map((a) => a.id));
    const targetPlats = new Set(targets.map((a) => a.platform));
    const nonAiSocial = new Set(['tiktok', 'douyin', 'xhs', 'youtube', 'x', 'toutiao', 'bilibili']);

    // Pre-count existing non-target accounts on the same platform(s) so "仅补全未分配" never collides with existing accounts!
    for (const other of (store.data.accounts || [])) {
      if (targetIdSet.has(other.id)) continue;
      if (nonAiSocial.has(String(other.platform || '').toLowerCase())) continue;
      if (!targetPlats.has(other.platform)) continue;
      const otherIp = String(other.lastIp || knownProxyIp.get(other.proxy) || '').trim();
      const bByIp = otherIp ? bucketMap.get(`ip:${otherIp}`) : null;
      const bByProxy = !bByIp && other.proxy
        ? Array.from(bucketMap.values()).find((bk) => bk.nodes.some((nd) => nd.resolvedProxy === other.proxy))
        : null;
      const hitBucket = bByIp || bByProxy;
      if (hitBucket) hitBucket.load += 1;
    }

    // 5) Unbiased Fisher-Yates shuffle + strict Minimum-Load bucket picker
    const orderedBuckets = mode === 'random'
      ? fisherYatesShuffle(Array.from(bucketMap.values()))
      : Array.from(bucketMap.values());
    orderedBuckets.forEach((b, idx) => { b.randRank = idx; });

    const capLimit = Number(maxPerIp) > 0 ? Number(maxPerIp) : 3;
    const assigned = [];
    let kept = 0;
    let sameRegSwitched = 0;

    // 2-Pass Sticky Memory Assignment:
    // Pass 1: ALWAYS preserve existing healthy Muse <-> Node/IP bindings (under capLimit) so Muse IPs stay consistent!
    const preChosen = new Map(); // acct.id -> { bucket, node }
    const needAssign = [];
    for (const acct of targets) {
      const prevProxy = String(acct.proxy || acct.rememberedProxy || '').trim();
      const prevNodeName = String(acct.proxyNodeName || acct.rememberedNodeName || '').trim();
      const prevExitIp = String(acct.lastIp || acct.rememberedExitIp || '').trim();
      const hasPrev = Boolean(prevProxy || prevNodeName || prevExitIp);
      let hitBucket = null;
      let hitNode = null;
      if (hasPrev) {
        // Priority 1: exact same proxy address (current or remembered before clear)
        if (prevProxy) {
          hitBucket = orderedBuckets.find((b) => b.load < capLimit && b.nodes.some((n) => n.resolvedProxy === prevProxy));
          if (hitBucket) hitNode = hitBucket.nodes.find((n) => n.resolvedProxy === prevProxy);
        }
        // Priority 2: exact same node name (survives port shifts or cleared bindings!)
        if (!hitBucket && prevNodeName) {
          hitBucket = orderedBuckets.find((b) => b.load < capLimit && b.nodes.some((n) => n.name === prevNodeName));
          if (hitBucket) hitNode = hitBucket.nodes.find((n) => n.name === prevNodeName);
        }
        // Priority 3: exact same verified exit IP (current or remembered before clear)
        if (!hitBucket && prevExitIp) {
          hitBucket = orderedBuckets.find((b) => b.load < capLimit && b.exitIp && b.exitIp === prevExitIp);
          if (hitBucket) hitNode = hitBucket.nodes[0];
        }
      }
      if (hitBucket && hitNode) {
        hitBucket.load += 1;
        preChosen.set(acct.id, { bucket: hitBucket, node: hitNode });
        kept++;
      } else {
        needAssign.push(acct);
      }
    }

    // Pass 2: Assign only unassigned / dead-node / over-cap accounts to minimum-load unique exit IP buckets
    for (const acct of needAssign) {
      const globalMinLoad = Math.min(...orderedBuckets.map((b) => b.load));
      let chosenBucket = null;
      let chosenNode = null;
      if (stickyRegion && (acct.proxyNodeName || acct.lastRegion)) {
        const prevReg = inferNodeReg(acct.proxyNodeName || acct.lastRegion || acct.fingerprint?.timezone || '');
        if (prevReg) {
          const allowedLoad = Math.min(globalMinLoad, capLimit - 1);
          const regCandidates = orderedBuckets
            .filter((b) => b.regions.has(prevReg) && b.load <= allowedLoad)
            .sort((a, c) => (a.load - c.load) || (a.randRank - c.randRank));
          if (regCandidates.length) {
            chosenBucket = regCandidates[0];
            chosenNode = chosenBucket.nodes[0];
            sameRegSwitched++;
          }
        }
      }
      if (!chosenBucket) {
        orderedBuckets.sort((a, c) => (a.load - c.load) || (a.randRank - c.randRank));
        chosenBucket = orderedBuckets[0];
        chosenNode = chosenBucket.nodes[0];
      }
      chosenBucket.load += 1;
      preChosen.set(acct.id, { bucket: chosenBucket, node: chosenNode });
    }

    for (let i = 0; i < targets.length; i++) {
      const acct = targets[i];
      const pick = preChosen.get(acct.id);
      const chosenBucket = pick.bucket;
      const chosenNode = pick.node;
      const realExitIp = chosenBucket.exitIp || chosenNode.exitIp || '';
      const inferredReg = inferNodeReg(chosenNode);
      const patch = {
        proxy: chosenNode.resolvedProxy,
        proxyPoolId: pool.id,
        proxyNodeName: chosenNode.name || '',
        rememberedProxy: chosenNode.resolvedProxy,
        rememberedNodeName: chosenNode.name || '',
        ...(realExitIp ? { lastIp: realExitIp, rememberedExitIp: realExitIp } : (acct.proxy !== chosenNode.resolvedProxy ? { lastIp: '' } : {})),
        ...(inferredReg ? { lastRegion: inferredReg } : {}),
        ...(typeof chosenNode.latencyMs === 'number' && chosenNode.latencyMs > 0 ? { lastLatencyMs: chosenNode.latencyMs } : {}),
      };
      const tzKey = pool.defaultTimezone === 'auto' ? chosenNode.regionTz : (pool.defaultTimezone || (alignTz ? chosenNode.regionTz : ''));
      if (tzKey && LOCALE_PRESETS[tzKey]) {
        const loc = LOCALE_PRESETS[tzKey];
        patch.fingerprint = { timezone: loc.timezone, tzOffset: loc.tzOffset, languages: loc.languages, acceptLanguage: loc.acceptLanguage };
      }
      const updated = store.updateAccount(acct.id, patch);
      await applyProxyForAccount(updated, { forceReconnect: acct.proxy !== chosenNode.resolvedProxy });
      assigned.push({
        id: acct.id,
        name: acct.name,
        nodeName: chosenNode.name,
        proxy: chosenNode.resolvedProxy,
        exitIp: realExitIp,
        timezone: tzKey || '',
      });
    }

    const maxLoadPerIp = Math.max(0, ...orderedBuckets.map((b) => b.load));
    const dupExitMerged = Math.max(0, activeNodes.length - orderedBuckets.length);
    const overCapCount = capLimit > 0 ? orderedBuckets.filter((b) => b.load > capLimit).length : 0;

    return {
      ok: true,
      count: assigned.length,
      kept,
      sameRegSwitched,
      uniqueIpCount: orderedBuckets.length,
      activePortCount: activeNodes.length,
      deadLocalSkipped,
      dupExitMerged,
      maxLoadPerIp,
      overCapCount,
      assigned,
    };
  });

  ipcMain.handle('muse:fetch-quota-direct', async (_ev, accountId) => {
    const acct = store.getAccount(accountId);
    if (!acct) return { ok: false, error: '账号不存在' };
    await applyProxyForAccount(acct);
    const sess = session.fromPartition(`persist:${acct.id}`);
    const res = await fetchMuseQuotaDirect(sess);
    if (res.ok) {
      const patch = {};
      if (res.quotaPct) patch.quotaPct = res.quotaPct;
      if (res.remainText) patch.quotaRemainText = res.remainText;
      if (res.resetText) patch.quotaResetText = res.resetText;
      if (typeof res.freeUsed === 'number') patch.quotaUsedPct = Math.round(res.freeUsed);
      if (typeof res.resetsAt === 'number' && res.resetsAt > 0) patch.quotaResetsAt = res.resetsAt;
      if (res.planLabel) patch.quotaPlanLabel = res.planLabel;
      if (typeof res.videoCount24h === 'number') patch.videoCount24h = res.videoCount24h;
      if (typeof res.videoCount7d === 'number') patch.videoCount7d = res.videoCount7d;
      if (typeof res.videoCooldownUntil === 'number') patch.videoCooldownUntil = res.videoCooldownUntil;
      if (Object.keys(patch).length) store.updateAccount(acct.id, patch);
    }
    return res;
  });

  ipcMain.handle('muse:save-media', async (_ev, { accountId, url, prefix, fallbackDataUrl }) => {
    const acct = accountId ? store.getAccount(accountId) : null;
    const sess = acct ? session.fromPartition(`persist:${acct.id}`) : session.defaultSession;
    return saveMediaToDownloadsAndReveal(sess, url, prefix || (acct ? acct.name : 'aihub_media'), fallbackDataUrl || '');
  });

  ipcMain.handle('muse:save-media-from-webview', async (ev, { url, prefix, fallbackDataUrl } = {}) => {
    const sess = ev.sender?.session || session.defaultSession;
    return saveMediaToDownloadsAndReveal(sess, url, prefix || 'muse_video', fallbackDataUrl || '');
  });

  const emitNoiseLine = (accountId) => (line) => {
    try {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('muse:noise-event', { accountId, line });
      }
    } catch {}
  };

  ipcMain.handle('muse:noise-history', async (_ev, { accountId, limit = 25 }) => {
    const acct = store.getAccount(accountId);
    if (!acct) return { ok: false, error: '账号不存在' };
    try {
      await applyProxyForAccount(acct);
      const sess = session.fromPartition(`persist:${acct.id}`);
      return await fetchMuseHistoryDirect(acct.id, sess, acct.proxy || '', limit, emitNoiseLine(acct.id));
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle('muse:noise-send', async (_ev, payload = {}) => {
    const accountId = payload?.accountId;
    // 兼容历史调用方：部分面板传 prompt / message 而非 text
    const text = String(payload?.text ?? payload?.prompt ?? payload?.message ?? '').trim();
    const acct = store.getAccount(accountId);
    if (!acct) return { ok: false, error: '账号不存在' };
    if (!text) return { ok: false, error: '发送内容为空' };
    try {
      await applyProxyForAccount(acct);
      const sess = session.fromPartition(`persist:${acct.id}`);
      return await sendMusePromptDirect(acct.id, sess, acct.proxy || '', text, emitNoiseLine(acct.id));
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  // 反重力（Antigravity）桥接：群聊「交由 Antigravity」直接与桌面版反重力对话
  ipcMain.handle('agy:agent-chat', async (_ev, payload = {}) => {
    try {
      return await agyAgentChat(payload || {});
    } catch (err) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  const popoutWindows = new Map(); // view -> BrowserWindow
  ipcMain.handle('window:popout-module', (_ev, { view = 'notebook', title = 'AIHUB 独立窗口', x, y, width, height } = {}) => {
    const key = String(view || 'notebook');
    const existing = popoutWindows.get(key);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      existing.show();
      existing.focus();
      return { ok: true, id: existing.id, reused: true };
    }
    const winOpts = {
      width: Math.max(460, Number(width) || 1080),
      height: Math.max(340, Number(height) || 740),
      minWidth: 460,
      minHeight: 340,
      show: false,
      title,
      backgroundColor: '#f4f6fb',
      icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: '#64748b',
        height: 40,
      },
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: true,
      },
    };
    if (typeof x === 'number' && Number.isFinite(x)) winOpts.x = Math.round(x);
    if (typeof y === 'number' && Number.isFinite(y)) winOpts.y = Math.round(y);
    const win = new BrowserWindow(winOpts);
    popoutWindows.set(key, win);
    win.on('closed', () => { if (popoutWindows.get(key) === win) popoutWindows.delete(key); });
    const showPopout = () => {
      if (win && !win.isDestroyed() && !win.isVisible()) {
        win.show();
        win.focus();
      }
    };
    win.once('ready-to-show', showPopout);
    setTimeout(showPopout, 1500);
    win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'), {
      query: { popout: String(view || 'notebook') },
    });
    return { ok: true, id: win.id };
  });

  const popoutAccountWindows = new Map(); // accountId -> BrowserWindow
  ipcMain.handle('window:popout-account', async (_ev, { accountId = '', url = '', title = 'AIHUB 独立窗口', x, y, width, height } = {}) => {
    const key = String(accountId || url || Date.now());
    const existing = popoutAccountWindows.get(key);
    if (existing && !existing.isDestroyed()) {
      if (existing.isMinimized()) existing.restore();
      if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) {
        try { existing.setPosition(Math.round(x), Math.round(y)); } catch {}
      }
      existing.show();
      existing.focus();
      return { ok: true, id: existing.id, reused: true };
    }
    const acct = store?.getAccounts?.().find((a) => a.id === accountId) || null;
    if (acct) {
      try { await applySessionProxy(acct); } catch {}
    }
    const targetUrl = String(url || acct?.url || 'https://muse.ai');
    const winTitle = String(title || (acct ? `AIHUB · ${acct.name}` : 'AIHUB 独立窗口'));
    const winOpts = {
      width: Math.max(420, Number(width) || 960),
      height: Math.max(360, Number(height) || 720),
      minWidth: 360,
      minHeight: 300,
      show: false,
      title: winTitle,
      backgroundColor: '#f6f3ec',
      icon: path.join(__dirname, '..', 'assets', 'icon.ico'),
      autoHideMenuBar: true,
      titleBarStyle: 'hidden',
      titleBarOverlay: {
        color: '#00000000',
        symbolColor: '#64748b',
        height: 40,
      },
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: true,
      },
    };
    if (typeof x === 'number' && Number.isFinite(x)) winOpts.x = Math.round(x);
    if (typeof y === 'number' && Number.isFinite(y)) winOpts.y = Math.round(y);
    const win = new BrowserWindow(winOpts);
    popoutAccountWindows.set(key, win);
    win.on('closed', () => { if (popoutAccountWindows.get(key) === win) popoutAccountWindows.delete(key); });
    const showAcctPopout = () => {
      if (win && !win.isDestroyed() && !win.isVisible()) {
        win.show();
        win.focus();
      }
    };
    win.once('ready-to-show', showAcctPopout);
    setTimeout(showAcctPopout, 1500);
    win.loadFile(path.join(__dirname, '..', 'renderer', 'popout-account.html'), {
      query: {
        accountId: String(accountId || ''),
        url: targetUrl,
        title: winTitle,
      },
    });
    return { ok: true, id: win.id };
  });

  ipcMain.handle('window:toggle-always-on-top', (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return { ok: false, pinned: false };
    const next = !win.isAlwaysOnTop();
    win.setAlwaysOnTop(next);
    return { ok: true, pinned: next };
  });

  ipcMain.handle('window:minimize-self', (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return { ok: false };
    win.minimize();
    return { ok: true };
  });

  ipcMain.handle('window:close-self', (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return { ok: false };
    win.close();
    return { ok: true };
  });

  ipcMain.handle('skills:list-local', () => listLocalSkills());
  ipcMain.handle('skills:read-local', (_ev, skillFiles) => {
    const out = [];
    for (const f of (Array.isArray(skillFiles) ? skillFiles : [])) {
      try {
        if (fs.existsSync(f)) {
          out.push({ path: f, name: path.basename(path.dirname(f)), content: fs.readFileSync(f, 'utf-8').slice(0, 8000) });
        }
      } catch {}
    }
    return out;
  });
  ipcMain.handle('skills:open-dir', () => {
    const dir = path.join(os.homedir(), '.gemini', 'config', 'skills');
    if (fs.existsSync(dir)) shell.openPath(dir);
    return { ok: true, dir };
  });

  ipcMain.handle('account:add', async (_ev, payload) => {
    const acct = store.addAccount(payload);
    await applyProxyForAccount(acct);
    return acct;
  });

  ipcMain.handle('account:batch-add', async (_ev, items) => {
    const res = store.batchAddAccounts(Array.isArray(items) ? items : []);
    for (const acct of res.accounts) {
      await applyProxyForAccount(acct);
    }
    return res;
  });

  ipcMain.handle('account:update', async (_ev, { id, patch }) => {
    const acct = store.updateAccount(id, patch);
    if (patch.proxy !== undefined || patch.fingerprint !== undefined) {
      await applyProxyForAccount(acct);
    }
    return acct;
  });

  ipcMain.handle('account:delete', async (_ev, id) => {
    const ok = store.deleteAccount(id);
    if (ok) {
      try {
        const sess = session.fromPartition(`persist:${id}`);
        await sess.clearStorageData();
        await sess.clearCache();
      } catch {}
    }
    return { ok };
  });

  ipcMain.handle('account:clear-data', async (_ev, id) => {
    const sess = session.fromPartition(`persist:${id}`);
    await sess.clearStorageData();
    await sess.clearCache();
    return { ok: true };
  });

  ipcMain.handle('account:import-cookies', async (_ev, { id, rawCookies }) => {
    const acct = store.getAccount(id);
    if (!acct) throw new Error('账号不存在');
    const targetUrl = acct.url || 'https://muse.ai';
    const cookies = parseRawCookies(rawCookies, targetUrl);
    const sess = session.fromPartition(`persist:${id}`);
    let imported = 0;
    const errors = [];
    for (const c of cookies) {
      try {
        const cleanHost = (c.domain || '').replace(/^\./, '') || new URL(targetUrl).hostname;
        const details = {
          url: `https://${cleanHost}${c.path || '/'}`,
          name: c.name,
          value: c.value,
          domain: c.domain || undefined,
          path: c.path || '/',
          secure: c.secure !== false,
          httpOnly: Boolean(c.httpOnly),
        };
        if (c.expirationDate && c.expirationDate > Date.now() / 1000) {
          details.expirationDate = c.expirationDate;
        }
        await sess.cookies.set(details);
        imported++;
      } catch (err) {
        errors.push(`${c.name}: ${err.message}`);
      }
    }
    await sess.cookies.flushStore();
    return { ok: imported > 0, imported, total: cookies.length, errors };
  });

  ipcMain.handle('account:export-cookies', async (_ev, id) => {
    const acct = store.getAccount(id);
    if (!acct) throw new Error('账号不存在');
    const host = new URL(acct.url || 'https://muse.ai').hostname.replace(/^www\./, '');
    const sess = session.fromPartition(`persist:${id}`);
    const all = await sess.cookies.get({});
    const matched = all.filter((c) => (c.domain || '').includes(host));
    const header = matched.map((c) => `${c.name}=${c.value}`).join('; ');
    return { ok: true, count: matched.length, header, json: JSON.stringify(matched, null, 2) };
  });

  ipcMain.handle('templates:list', () => store.listTemplates());
  ipcMain.handle('templates:save', (_ev, payload) => store.saveTemplate(payload));
  ipcMain.handle('templates:delete', (_ev, id) => ({ ok: store.deleteTemplate(id) }));

  ipcMain.handle('account:probe-ip', async (_ev, id) => {
    const acct = store.getAccount(id);
    if (!acct) return { ok: false, error: '账号不存在' };
    await applyProxyForAccount(acct);
    return probeExitIp(acct);
  });

  ipcMain.handle('account:probe-all-ips', (_ev, platform) => probeAllIps(platform));

  function fetchGeoIp(ip) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let body = '';
      let req;
      const finish = (fn, val) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(val);
      };
      const timer = setTimeout(() => {
        try { req?.abort(); } catch {}
        finish(reject, new Error('Geo-IP 查询超时（6s）'));
      }, 6000);
      try {
        req = net.request({
          method: 'GET',
          url: `http://ip-api.com/json/${encodeURIComponent(ip)}?fields=status,countryCode,timezone,city,query`,
        });
        req.on('response', (res) => {
          res.on('data', (chunk) => { body += chunk.toString('utf-8'); });
          res.on('error', (err) => finish(reject, err));
          res.on('end', () => {
            try {
              finish(resolve, JSON.parse(body));
            } catch (err) {
              finish(reject, new Error(`Geo-IP 解析失败: ${err.message}`));
            }
          });
        });
        req.on('error', (err) => finish(reject, new Error(`Geo-IP 网络错误: ${err.message}`)));
        req.end();
      } catch (err) {
        finish(reject, err);
      }
    });
  }

  ipcMain.handle('account:sync-locale-from-ip', async (_ev, id) => {
    const acct = store.getAccount(id);
    if (!acct) return { ok: false, error: '账号不存在' };
    try {
      await applyProxyForAccount(acct);
      const probe = await probeExitIp(acct);
      const ip = (probe && probe.ok && probe.ip) ? probe.ip : (acct.lastIp || '');
      if (!ip) return { ok: false, error: (probe && probe.error) || '无法获取出口 IP' };

      const geo = await fetchGeoIp(ip);
      if (!geo || geo.status !== 'success') {
        return { ok: false, ip, error: 'Geo-IP 接口未返回有效地理位置' };
      }

      let loc = null;
      if (geo.timezone && LOCALE_PRESETS[geo.timezone]) {
        loc = LOCALE_PRESETS[geo.timezone];
      } else {
        const cc = String(geo.countryCode || '').toUpperCase();
        if (cc === 'CN') loc = LOCALE_PRESETS['Asia/Shanghai'];
        else if (cc === 'JP') loc = LOCALE_PRESETS['Asia/Tokyo'];
        else if (cc === 'GB') loc = LOCALE_PRESETS['Europe/London'];
        else if (cc === 'SG') loc = LOCALE_PRESETS['Asia/Singapore'];
        else if (cc === 'US') {
          loc = /New_York|Detroit|Indiana|Eastern|Chicago|Toronto/i.test(geo.timezone || '')
            ? LOCALE_PRESETS['America/New_York']
            : LOCALE_PRESETS['America/Los_Angeles'];
        } else {
          loc = {
            timezone: geo.timezone || 'UTC',
            tzOffset: 0,
            languages: ['en-US', 'en'],
            acceptLanguage: 'en-US,en;q=0.9',
          };
        }
      }

      const updated = store.updateAccount(id, {
        lastIp: ip,
        fingerprint: {
          timezone: loc.timezone,
          tzOffset: loc.tzOffset,
          languages: loc.languages,
          acceptLanguage: loc.acceptLanguage,
        },
      });
      await applyProxyForAccount(updated, { forceReconnect: true });
      return {
        ok: true,
        ip,
        countryCode: geo.countryCode || '',
        city: geo.city || '',
        timezone: loc.timezone,
        languages: loc.languages,
      };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('backup:export', async (_ev, payload = {}) => {
    try {
      const { password = '', clientExtras = {} } = payload || {};
      const rawPayload = {
        schema: 'aihub-backup-v1',
        exportedAt: new Date().toISOString(),
        storeData: store.data,
        clientExtras,
      };
      const pwd = String(password || '');
      let fileContent;
      if (pwd) {
        const salt = crypto.randomBytes(16);
        const key = crypto.scryptSync(pwd, salt, 32);
        const iv = crypto.randomBytes(12);
        const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
        const enc = Buffer.concat([cipher.update(JSON.stringify(rawPayload), 'utf-8'), cipher.final()]);
        const tag = cipher.getAuthTag();
        fileContent = JSON.stringify({
          encrypted: true,
          alg: 'aes-256-gcm',
          salt: salt.toString('base64'),
          iv: iv.toString('base64'),
          tag: tag.toString('base64'),
          data: enc.toString('base64'),
        }, null, 2);
      } else {
        fileContent = JSON.stringify(rawPayload, null, 2);
      }

      const res = await dialog.showSaveDialog(mainWindow, {
        title: '导出 AIHUB 全局备份',
        defaultPath: 'aihub-backup.json',
        filters: [{ name: 'AIHUB Backup', extensions: ['json'] }],
      });
      if (res.canceled || !res.filePath) return { ok: false, canceled: true };
      fs.writeFileSync(res.filePath, fileContent, 'utf-8');
      return { ok: true, filePath: res.filePath, encrypted: Boolean(pwd) };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('backup:import', async (_ev, payload = {}) => {
    try {
      const { password = '' } = payload || {};
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '导入 AIHUB 全局备份',
        filters: [{ name: 'AIHUB Backup', extensions: ['json'] }],
        properties: ['openFile'],
      });
      if (res.canceled || !res.filePaths || !res.filePaths.length) {
        return { ok: false, canceled: true };
      }

      const rawText = fs.readFileSync(res.filePaths[0], 'utf-8');
      const raw = JSON.parse(rawText);
      let parsed = raw;

      if (raw && raw.encrypted) {
        const pwd = String(password || '');
        if (!pwd) {
          return { ok: false, needPassword: true, error: '该备份已加密，请先输入解密密码' };
        }
        try {
          const salt = Buffer.from(raw.salt, 'base64');
          const iv = Buffer.from(raw.iv, 'base64');
          const tag = Buffer.from(raw.tag, 'base64');
          const encData = Buffer.from(raw.data, 'base64');
          const key = crypto.scryptSync(pwd, salt, 32);
          const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
          decipher.setAuthTag(tag);
          const dec = Buffer.concat([decipher.update(encData), decipher.final()]).toString('utf-8');
          parsed = JSON.parse(dec);
        } catch {
          return { ok: false, needPassword: true, error: '该备份已加密，解密密码错误或文件已损坏' };
        }
      }

      if (!parsed || !parsed.storeData || !Array.isArray(parsed.storeData.accounts)) {
        return { ok: false, error: '备份文件格式无效（缺少 storeData.accounts）' };
      }

      store.data = {
        ...store.data,
        ...parsed.storeData,
      };
      for (const a of store.data.accounts) {
        ensureFingerprint(a);
      }
      store._save();

      for (const a of store.data.accounts) {
        try {
          await applyProxyForAccount(a, { forceReconnect: true });
        } catch {}
      }

      return {
        ok: true,
        clientExtras: parsed.clientExtras || {},
        accountCount: store.data.accounts.length,
      };
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('translate:text', async (_ev, { text, targetLang = 'zh-CN' } = {}) => {
    try {
      const q = String(text || '').trim();
      if (!q) return { ok: false, error: '内容为空' };
      const url = `https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&tl=${encodeURIComponent(targetLang)}&dt=t&q=${encodeURIComponent(q)}`;
      const res = await fetch(url);
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
      const data = await res.json();
      const translated = Array.isArray(data?.[0]) ? data[0].map((seg) => seg?.[0] || '').join('') : '';
      return { ok: true, translated };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('ai:chat', async (_ev, { baseUrl, apiKey, model, messages } = {}) => {
    try {
      const cleanBase = String(baseUrl || 'https://api.deepseek.com/v1').trim().replace(/\/+$/, '');
      const url = cleanBase.endsWith('/chat/completions') ? cleanBase : `${cleanBase}/chat/completions`;
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(apiKey ? { Authorization: `Bearer ${String(apiKey).trim()}` } : {}),
        },
        body: JSON.stringify({
          model: String(model || 'deepseek-chat').trim(),
          messages: Array.isArray(messages) ? messages : [],
          temperature: 0.4,
        }),
      });
      const text = await res.text();
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}: ${text.slice(0, 200)}` };
      const data = JSON.parse(text);
      return { ok: true, reply: data?.choices?.[0]?.message?.content || '' };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('notify:desktop', (_ev, payload = {}) => {
    const { title, body, silent = false } = payload || {};
    if (Notification.isSupported()) {
      new Notification({
        title: title || 'AIHUB 提醒',
        body: body || '',
        silent: Boolean(silent),
      }).show();
      return { ok: true };
    }
    return { ok: false, error: '当前系统不支持原生桌面通知' };
  });

  // Shared cross-Muse task ledger IPC
  ipcMain.handle('tasks:list', (_ev, filter) => store.listTasks(filter || {}));
  ipcMain.handle('tasks:check-dup', (_ev, { topic, excludeId }) => store.findDuplicateTasks(topic, excludeId || ''));
  ipcMain.handle('tasks:add', (_ev, payload) => store.addTask(payload));
  ipcMain.handle('tasks:update', (_ev, { id, patch }) => store.updateTask(id, patch));
  ipcMain.handle('tasks:delete', (_ev, id) => ({ ok: store.deleteTask(id) }));

  ipcMain.handle('desktop:list-windows', () => listVisibleWindows());
  ipcMain.handle('desktop:handoff', (_ev, { keyword, exePath, text }) => {
    if (exePath) return launchOrFocusDesktopApp({ keyword, exePath, text });
    return handleDesktopHandoff(keyword, text, false);
  });
  ipcMain.handle('desktop:add-target', (_ev, payload) => store.addDesktopTarget(payload));
  ipcMain.handle('desktop:delete-target', (_ev, id) => ({ ok: store.deleteDesktopTarget(id) }));
  ipcMain.handle('desktop:pick-exe', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: '选择本地 AI 客户端程序 (.exe)',
      filters: [{ name: 'Windows 可执行程序', extensions: ['exe', 'lnk'] }],
      properties: ['openFile'],
    });
    return res.canceled || !res.filePaths.length ? '' : res.filePaths[0];
  });

  if (!slotEmbedder) slotEmbedder = new WinSlotEmbedder();
  try { syncSingboxForPools(store.listProxyPools(), store.dir || app.getPath('userData')); } catch {}
  app.on('before-quit', () => { try { stopSingbox(); } catch {} try { slotEmbedder?.dispose(); } catch {} });
  ipcMain.handle('slot:dock-window', (_ev, payload = {}) => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false };
    const cb = mainWindow.getContentBounds();
    return slotEmbedder.dockSlot({
      key: String(payload.key || 'pane1'),
      keyword: String(payload.keyword || ''),
      exePath: String(payload.exePath || ''),
      x: cb.x + Math.round(Number(payload.relX) || 0),
      y: cb.y + Math.round(Number(payload.relY) || 0),
      w: Math.round(Number(payload.w) || 640),
      h: Math.round(Number(payload.h) || 520),
      visible: payload.visible !== false && !mainWindow.isMinimized(),
      focus: Boolean(payload.focus),
    });
  });
  ipcMain.handle('slot:undock-window', (_ev, { key = 'pane1' } = {}) => slotEmbedder.undockSlot(String(key)));
  ipcMain.handle('slot:undock-all', () => { slotEmbedder.hideAllTemporarily(); return { ok: true }; });

  ipcMain.handle('security:update', (_ev, patch) => store.updateSecurity(patch));
  ipcMain.handle('mcp:rotate-token', () => store.rotateMcpToken());
  ipcMain.handle('clipboard:write', (_ev, text) => {
    clipboard.writeText(String(text || ''));
    return { ok: true };
  });
  ipcMain.handle('shell:open-data-dir', () => {
    shell.openPath(app.getPath('userData'));
    return { ok: true };
  });

  function safeCopyRecursive(src, dst) {
    try {
      const st = fs.statSync(src);
      if (st.isDirectory()) {
        fs.mkdirSync(dst, { recursive: true });
        for (const name of fs.readdirSync(src)) {
          if (/^(Cache|Code Cache|GPUCache|GrShaderCache|DawnCache|ShaderCache|Crashpad)$/i.test(name)) continue;
          safeCopyRecursive(path.join(src, name), path.join(dst, name));
        }
      } else {
        fs.copyFileSync(src, dst);
      }
    } catch {
      // Skip locked Chromium files gracefully
    }
  }

  ipcMain.handle('shell:change-data-dir', async () => {
    const curDir = app.getPath('userData');
    const pick = await dialog.showOpenDialog(mainWindow, {
      title: '选择新的数据存储目录（支持 D 盘 / E 盘等任意路径）',
      defaultPath: curDir,
      properties: ['openDirectory', 'createDirectory'],
    });
    if (pick.canceled || !pick.filePaths.length) return { ok: false, canceled: true };
    const newDir = path.resolve(pick.filePaths[0]);
    if (newDir.toLowerCase() === path.resolve(curDir).toLowerCase()) {
      return { ok: false, error: '所选目录与当前数据目录相同' };
    }
    const choice = await dialog.showMessageBox(mainWindow, {
      type: 'question',
      title: '更改数据目录',
      message: `即将把 AIHUB 数据目录切换为：\n${newDir}`,
      detail: '是否同时把现有账号配置、登录分区（Partitions）与独立容器复制到新目录？切换后软件将自动重启生效。',
      buttons: ['迁移现有数据并重启（推荐）', '仅切换空目录并重启', '取消'],
      defaultId: 0,
      cancelId: 2,
    });
    if (choice.response === 2) return { ok: false, canceled: true };
    try {
      fs.mkdirSync(newDir, { recursive: true });
      if (choice.response === 0) {
        if (store) store._save();
        for (const item of ['aihub.db', 'aihub.db-wal', 'aihub.db-shm', 'backups', 'musehub-config.json', 'Partitions', 'IsolatedProfiles']) {
          const s = path.join(curDir, item);
          if (fs.existsSync(s)) safeCopyRecursive(s, path.join(newDir, item));
        }
      }
      fs.writeFileSync(BOOTSTRAP_PATH_FILE, JSON.stringify({ customDataDir: newDir, updatedAt: new Date().toISOString() }, null, 2), 'utf-8');
      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 350);
      return { ok: true, newDir, migrated: choice.response === 0 };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  ipcMain.handle('shell:reset-data-dir', async () => {
    try {
      if (fs.existsSync(BOOTSTRAP_PATH_FILE)) fs.unlinkSync(BOOTSTRAP_PATH_FILE);
      setTimeout(() => {
        app.relaunch();
        app.exit(0);
      }, 350);
      return { ok: true, newDir: DEFAULT_USER_DATA_DIR };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });

  // ===== SQLite Local Database IPC =====
  ipcMain.handle('db:stats', () => {
    try {
      return store.getDbStats();
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('db:backup', async (_ev, payload = {}) => {
    try {
      const quick = Boolean(payload && payload.quick);
      let targetPath = '';
      if (!quick) {
        const backupsDir = path.join(app.getPath('userData'), 'backups');
        fs.mkdirSync(backupsDir, { recursive: true });
        const d = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
        const pick = await dialog.showSaveDialog(mainWindow, {
          title: '备份 AIHUB 本地数据库 (SQLite + JSON 双保险)',
          defaultPath: path.join(backupsDir, `aihub-backup-${stamp}.db`),
          filters: [
            { name: 'SQLite Database', extensions: ['db'] },
            { name: 'JSON Snapshot', extensions: ['json'] },
          ],
        });
        if (pick.canceled || !pick.filePath) return { ok: false, canceled: true };
        targetPath = pick.filePath;
      }
      const res = store.backupDatabase(targetPath);
      if (res && res.ok && res.dbBackupPath) {
        try { shell.showItemInFolder(res.dbBackupPath); } catch {}
      }
      return res;
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('db:restore', async () => {
    try {
      const backupsDir = path.join(app.getPath('userData'), 'backups');
      const pick = await dialog.showOpenDialog(mainWindow, {
        title: '选择要恢复的 AIHUB 备份文件 (.db 或 .json)',
        defaultPath: fs.existsSync(backupsDir) ? backupsDir : app.getPath('userData'),
        filters: [
          { name: 'AIHUB Backup (.db / .json)', extensions: ['db', 'json'] },
        ],
        properties: ['openFile'],
      });
      if (pick.canceled || !pick.filePaths || !pick.filePaths.length) {
        return { ok: false, canceled: true };
      }
      const res = store.restoreDatabase(pick.filePaths[0]);
      if (res && res.ok) {
        for (const a of store.data.accounts || []) {
          try { await applyProxyForAccount(a, { forceReconnect: true }); } catch {}
        }
      }
      return res;
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('db:save-blob', (_ev, payload = {}) => {
    try {
      const { namespace, key, value } = payload || {};
      return store.saveBlob(namespace, key, value);
    } catch (err) {
      return { ok: false, error: err.message || String(err) };
    }
  });

  ipcMain.handle('db:load-blob', (_ev, payload = {}) => {
    try {
      const { namespace, key } = payload || {};
      return store.loadBlob(namespace, key);
    } catch (err) {
      return { ok: false, found: false, value: null, error: err.message || String(err) };
    }
  });

  // Wire optional auto-updater IPC
  try {
    const { initAutoUpdater } = require('./updater');
    initAutoUpdater(mainWindow, ipcMain);
  } catch {}

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (mcpServer) mcpServer.stop();
  if (store && typeof store.close === 'function') store.close();
  if (process.platform !== 'darwin') app.quit();
});
