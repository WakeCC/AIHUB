const path = require('path');
const fs = require('fs');
const { app, net, shell, nativeImage } = require('electron');

const MUSE_ORIGIN = 'https://muse.ai';
let cachedActionId = '40e0249eeae158685b6a8d0c3b203f53dd4f2c7d63';

async function sessionRequest(accountSession, { method = 'GET', url, headers = {}, body = null, timeoutMs = 14000, useNetRequest = false }) {
  // Electron 35 native session.fetch strips forbidden headers (Origin/Referer),
  // which causes Next.js Server Actions (Next-Action CSRF check) to fail.
  // Use net.request when useNetRequest=true so Origin/Referer/Cookie are preserved verbatim!
  if (!useNetRequest && typeof accountSession.fetch === 'function') {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const fetchOpts = {
        method,
        credentials: 'include',
        signal: ctrl.signal,
        headers: { ...headers },
      };
      if (body !== null && body !== undefined && method !== 'GET') fetchOpts.body = body;
      const res = await accountSession.fetch(url, fetchOpts);
      const ab = await res.arrayBuffer();
      const hdrs = {};
      res.headers.forEach((v, k) => { hdrs[k.toLowerCase()] = v; });
      return { status: res.status, headers: hdrs, buffer: Buffer.from(ab) };
    } finally {
      clearTimeout(timer);
    }
  }
  let cookieHeader = '';
  try {
    const cookieMap = new Map();
    const urlCookies = await accountSession.cookies.get({ url });
    for (const c of (urlCookies || [])) cookieMap.set(c.name, c.value);
    if (/muse\.ai/i.test(url)) {
      for (const dom of ['muse.ai', 'hatch.ai', 'metaaivm.com']) {
        try {
          const dc = await accountSession.cookies.get({ domain: dom });
          for (const c of (dc || [])) {
            if (!cookieMap.has(c.name)) cookieMap.set(c.name, c.value);
          }
        } catch {}
      }
    }
    cookieHeader = Array.from(cookieMap.entries()).map(([k, v]) => `${k}=${v}`).join('; ');
  } catch {}
  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks = [];
    let req;
    const finish = (fn, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(val);
    };
    const timer = setTimeout(() => {
      try { req?.abort(); } catch {}
      finish(reject, new Error('请求超时'));
    }, timeoutMs);
    try {
      req = net.request({ method, url, session: accountSession, credentials: 'include' });
      if (cookieHeader && !headers.Cookie && !headers.cookie) req.setHeader('Cookie', cookieHeader);
      if (!headers['User-Agent']) req.setHeader('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36');
      for (const [k, v] of Object.entries(headers)) {
        if (v !== undefined && v !== null) req.setHeader(k, String(v));
      }
      req.on('response', (res) => {
        res.on('data', (c) => chunks.push(Buffer.from(c)));
        res.on('error', (e) => finish(reject, e));
        res.on('end', () => {
          finish(resolve, {
            status: res.statusCode,
            headers: res.headers || {},
            buffer: Buffer.concat(chunks),
          });
        });
      });
      req.on('error', (e) => finish(reject, e));
      if (body !== null && body !== undefined) req.write(body);
      req.end();
    } catch (err) {
      finish(reject, err);
    }
  });
}

function formatMuseResetEpoch(rawTs) {
  const num = Number(rawTs || 0);
  if (!Number.isFinite(num) || num <= 1000000000) return '';
  const secs = num > 100000000000 ? Math.round(num / 1000) : Math.round(num);
  const diff = secs - Math.floor(Date.now() / 1000);
  if (diff <= 60) return '即将重置';
  const mins = Math.ceil(diff / 60);
  if (mins < 60) return `约 ${mins} 分钟后重置`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `约 ${hours} 小时后重置`;
  const days = Math.round((hours + 11) / 24);
  return `约 ${days} 天后重置`;
}

function findSubObjectDeep(val, depth = 0) {
  if (!val || typeof val !== 'object' || depth > 8) return null;
  if (Array.isArray(val)) {
    for (const item of val) {
      const hit = findSubObjectDeep(item, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  if (val.subscription && typeof val.subscription === 'object') return val.subscription;
  if ((val.usage && typeof val.usage === 'object') && (val.tier || val.subscriptionType || val.subscription_type || val.topupTotal !== undefined || val.topup_total !== undefined || val.topupRowValueLabel || val.topup_row_value_label)) {
    return val;
  }
  for (const k of Object.keys(val)) {
    const hit = findSubObjectDeep(val[k], depth + 1);
    if (hit) return hit;
  }
  return null;
}

function formatChineseQuotaNum(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v <= 0) return '0';
  if (v >= 1e8) return `${Number((v / 1e8).toFixed(1))}亿`;
  if (v >= 1e4) return `${Number((v / 1e4).toFixed(1))}万`;
  return String(Math.round(v));
}

function parseMuseSubscriptionRsc(text) {
  if (!text) return null;
  const candidates = [];
  for (const rawLine of String(text).split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const objIdx = trimmed.indexOf('{');
    const arrIdx = trimmed.indexOf('[');
    const start = (objIdx >= 0 && arrIdx >= 0) ? Math.min(objIdx, arrIdx) : Math.max(objIdx, arrIdx);
    if (start < 0) continue;
    try {
      candidates.push(JSON.parse(trimmed.slice(start)));
    } catch {}
  }
  for (const parsed of candidates) {
    const sub = findSubObjectDeep(parsed, 0);
    if (!sub || typeof sub !== 'object') continue;
    const usage = (sub.usage && typeof sub.usage === 'object') ? sub.usage : {};
    const topupTotal = Number(sub.topupTotal ?? sub.topup_total ?? 0);
    const topupBalance = Number(sub.topupBalance ?? sub.topup_balance ?? 0);
    const topupLabel = String(sub.topupRowValueLabel ?? sub.topup_row_value_label ?? '').replace(/\u00a0/g, ' ').trim();
    const rawUsed = usage.percentUsed ?? usage.percent_used;
    const freeUsed = typeof rawUsed === 'number' && Number.isFinite(rawUsed) ? rawUsed : null;
    const rawReset = usage.resetsAt ?? usage.resets_at ?? 0;
    const resetText = formatMuseResetEpoch(rawReset) || String(sub.statusSubtitle ?? sub.status_subtitle ?? sub.usageRowFooter ?? sub.usage_row_footer ?? '').trim();
    const resetsAt = Number(rawReset || 0) || 0;
    const planLabel = String(sub.planName ?? sub.plan_name ?? sub.tierName ?? sub.tier_name ?? '免费版').trim() || '免费版';
    const vq = sub.videoQuota || sub.video_quota || sub.videoUsage || sub.video_usage || usage.video || null;
    const videoCount24h = vq ? Number(vq.count24h ?? vq.used24h ?? vq.dailyUsed ?? vq.daily_used ?? 0) : undefined;
    const videoCount7d = vq ? Number(vq.count7d ?? vq.used7d ?? vq.weeklyUsed ?? vq.weekly_used ?? 0) : undefined;
    const rawCd = vq ? Number(vq.cooldownUntil ?? vq.cooldown_until ?? vq.resetsAt ?? vq.resets_at ?? 0) : 0;
    const videoCooldownUntil = rawCd > 0 ? (rawCd < 1e12 ? rawCd * 1000 : rawCd) : undefined;

    if (topupTotal > 0 || topupBalance > 0 || topupLabel) {
      let availPct = topupTotal > 0 ? Math.round((topupBalance / topupTotal) * 100) : null;
      const usedM = topupLabel.match(/已使用\s*(\d+(?:\.\d+)?)\s*%/);
      if (availPct == null && usedM) availPct = Math.round(100 - Number(usedM[1]));
      const remM = topupLabel.match(/剩余\s*([\d.]+\s*(?:亿|万|M|K)?)/i);
      const remainText = remM
        ? `剩余 ${remM[1].replace(/\s+/g, '')}`
        : (topupBalance > 0 ? `剩余 ${formatChineseQuotaNum(topupBalance)}` : '额外额度可用');
      return {
        quotaPct: availPct != null ? (`可用 ${Math.max(0, Math.min(100, availPct))}%`) : (freeUsed != null ? (`可用 ${Math.max(0, Math.round(100 - freeUsed))}%`) : '可用 100%'),
        remainText,
        resetText,
        resetsAt,
        freeUsed,
        planLabel,
        videoCount24h,
        videoCount7d,
        videoCooldownUntil,
        topupBalance,
        topupTotal,
      };
    }
    if (freeUsed != null) {
      return {
        quotaPct: `可用 ${Math.max(0, Math.round(100 - freeUsed))}%`,
        remainText: freeUsed >= 100 ? '周额度已满' : (resetText ? resetText : '套餐可用'),
        resetText,
        resetsAt,
        freeUsed,
        planLabel,
        videoCount24h,
        videoCount7d,
        videoCooldownUntil,
      };
    }
  }
  return null;
}

function extractActionIdFromJs(js) {
  const pos = js.indexOf('fetchSubscriptionAction');
  if (pos < 0) return null;
  const slice = js.slice(Math.max(0, pos - 240), pos);
  const refIdx = Math.max(0, slice.lastIndexOf('createServerReference'));
  const parts = slice.slice(refIdx).split('"').reverse();
  for (const part of parts) {
    if (part.length >= 32 && part.length <= 64 && /^[0-9a-fA-F]+$/.test(part)) {
      return part;
    }
  }
  return null;
}

async function discoverMuseSubActionId(accountSession) {
  try {
    const res = await sessionRequest(accountSession, {
      method: 'GET',
      url: `${MUSE_ORIGIN}/`,
      headers: { Accept: 'text/html,application/xhtml+xml' },
      timeoutMs: 12000,
    });
    if (res.status < 200 || res.status >= 400) return null;
    const html = res.buffer.toString('utf8');
    const paths = [];
    const re = /\/_next\/static\/[^"'\s]+\.js/g;
    let m;
    while ((m = re.exec(html)) !== null && paths.length < 24) {
      if (!paths.includes(m[0])) paths.push(m[0]);
    }
    for (const p of paths) {
      try {
        const jr = await sessionRequest(accountSession, {
          method: 'GET',
          url: `${MUSE_ORIGIN}${p}`,
          timeoutMs: 10000,
        });
        if (jr.status >= 200 && jr.status < 300) {
          const id = extractActionIdFromJs(jr.buffer.toString('utf8'));
          if (id) return id;
        }
      } catch {}
    }
  } catch {}
  return null;
}

async function postMuseSubAction(accountSession, actionId) {
  try {
    const res = await sessionRequest(accountSession, {
      method: 'POST',
      url: `${MUSE_ORIGIN}/`,
      useNetRequest: true,
      headers: {
        Accept: 'text/x-component',
        'Content-Type': 'text/plain;charset=UTF-8',
        'Next-Action': actionId,
        Origin: MUSE_ORIGIN,
        Referer: `${MUSE_ORIGIN}/`,
        'Sec-Fetch-Site': 'same-origin',
        'Sec-Fetch-Mode': 'cors',
      },
      body: '[{"includeAgreement":true}]',
      timeoutMs: 14000,
    });
    const text = res.buffer.toString('utf8');
    if (res.status < 200 || res.status >= 300) {
      try { fs.appendFileSync(path.join(app.getPath('userData'), 'quota-debug.log'), `[${new Date().toISOString()}] POST status=${res.status} body=${text.slice(0, 220).replace(/\s+/g, ' ')}\n`); } catch {}
      return null;
    }
    const parsed = parseMuseSubscriptionRsc(text);
    if (!parsed) {
      try { fs.appendFileSync(path.join(app.getPath('userData'), 'quota-debug.log'), `[${new Date().toISOString()}] POST 200 unparsed body=${text.slice(0, 260).replace(/\s+/g, ' ')}\n`); } catch {}
    }
    return parsed;
  } catch (err) {
    try { fs.appendFileSync(path.join(app.getPath('userData'), 'quota-debug.log'), `[${new Date().toISOString()}] POST err=${err?.message || err}\n`); } catch {}
    return null;
  }
}

async function fetchMuseQuotaDirect(accountSession) {
  let parsed = await postMuseSubAction(accountSession, cachedActionId);
  if (!parsed) {
    // Retry once immediately in case proxy/TLS handshake cold-started
    parsed = await postMuseSubAction(accountSession, cachedActionId);
  }
  if (!parsed) {
    const freshId = await discoverMuseSubActionId(accountSession);
    if (freshId && freshId !== cachedActionId) {
      cachedActionId = freshId;
      parsed = await postMuseSubAction(accountSession, freshId);
    }
  }
  if (!parsed) return { ok: false, error: '未获取到订阅额度（可能未登录或代理超时）' };
  return { ok: true, ...parsed };
}

function guessMediaExt(url, contentType = '') {
  const ct = String(contentType || '').toLowerCase();
  if (ct.includes('video/mp4')) return '.mp4';
  if (ct.includes('video/webm')) return '.webm';
  if (ct.includes('image/png')) return '.png';
  if (ct.includes('image/jpeg') || ct.includes('image/jpg')) return '.jpg';
  if (ct.includes('image/webp')) return '.webp';
  if (ct.includes('image/gif')) return '.gif';
  const cleanUrl = String(url || '').split('?')[0].toLowerCase();
  for (const ext of ['.mp4', '.webm', '.mov', '.png', '.jpg', '.jpeg', '.webp', '.gif']) {
    if (cleanUrl.endsWith(ext)) return ext;
  }
  return '.png';
}

async function saveMediaToDownloadsAndReveal(accountSession, url, prefix = 'muse_media', fallbackDataUrl = '') {
  if (!url && !fallbackDataUrl) return { ok: false, error: '无效的媒体链接' };
  const downloadsDir = app.getPath('downloads');
  const safePrefix = String(prefix || 'muse_media').replace(/[<>:"/\\|?*\s]+/g, '_').slice(0, 48);
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);

  const writeDataUrl = (dataUrl) => {
    const m = String(dataUrl || '').match(/^data:([^;]+);base64,(.+)$/);
    if (!m) return null;
    const ext = guessMediaExt('', m[1]);
    const filePath = path.join(downloadsDir, `${safePrefix}_${stamp}${ext}`);
    fs.writeFileSync(filePath, Buffer.from(m[2], 'base64'));
    shell.showItemInFolder(filePath);
    return { ok: true, filePath };
  };

  if (String(url || '').startsWith('data:')) {
    const res = writeDataUrl(url);
    return res || { ok: false, error: '无法解析 data URL' };
  }

  try {
    const res = await sessionRequest(accountSession, {
      method: 'GET',
      url,
      headers: { Referer: `${MUSE_ORIGIN}/` },
      timeoutMs: 25000,
    });
    if (res.status >= 200 && res.status < 400 && res.buffer.length > 64) {
      const ct = Array.isArray(res.headers['content-type']) ? res.headers['content-type'][0] : (res.headers['content-type'] || '');
      let ext = guessMediaExt(url, ct);
      let outBuf = res.buffer;
      // Auto-convert .webp images to universal .png via Electron nativeImage
      if (ext === '.webp') {
        try {
          const img = nativeImage.createFromBuffer(res.buffer);
          if (!img.isEmpty()) {
            outBuf = img.toPNG();
            ext = '.png';
          }
        } catch {}
      }
      const filePath = path.join(downloadsDir, `${safePrefix}_${stamp}${ext}`);
      fs.writeFileSync(filePath, outBuf);
      shell.showItemInFolder(filePath);
      return { ok: true, filePath };
    }
  } catch {}

  // Guaranteed fallback: if remote URL needed blob/special auth, save the inline preview data URL immediately!
  if (fallbackDataUrl && String(fallbackDataUrl).startsWith('data:')) {
    const res = writeDataUrl(fallbackDataUrl);
    if (res) return res;
  }
  return { ok: false, error: '下载失败，请确认网络/代理正常' };
}

async function checkMuseAuthDirect(accountSession) {
  try {
    const res = await sessionRequest(accountSession, {
      method: 'POST',
      url: `${MUSE_ORIGIN}/api/auth/check`,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json',
        Origin: MUSE_ORIGIN,
        Referer: `${MUSE_ORIGIN}/`,
      },
      body: '{}',
      timeoutMs: 12000,
    });
    if (res.status === 401) return { ok: false, needsAuth: true, error: 'Muse 登录已过期' };
    if (res.status === 403) return { ok: false, error: 'Muse 鉴权被拦截(403)，请检查代理节点' };
    try {
      const j = JSON.parse(res.buffer.toString('utf8'));
      if (j && j.ok === true) return { ok: true };
    } catch {}
    return { ok: false, needsAuth: true, error: 'Muse 会话未登录' };
  } catch (err) {
    return { ok: false, error: err?.message || '鉴权请求失败' };
  }
}

async function listMuseSessionsDirect(accountSession) {
  try {
    const res = await sessionRequest(accountSession, {
      method: 'GET',
      url: `${MUSE_ORIGIN}/api/session/list`,
      headers: { Accept: 'application/json', Origin: MUSE_ORIGIN, Referer: `${MUSE_ORIGIN}/` },
      timeoutMs: 12000,
    });
    if (res.status < 200 || res.status >= 300) return { ok: false, sessions: [] };
    const j = JSON.parse(res.buffer.toString('utf8'));
    const list = Array.isArray(j) ? j : (Array.isArray(j?.sessions) ? j.sessions : (Array.isArray(j?.data) ? j.data : []));
    return { ok: true, sessions: list };
  } catch {
    return { ok: false, sessions: [] };
  }
}

module.exports = {
  checkMuseAuthDirect,
  listMuseSessionsDirect,
  fetchMuseQuotaDirect,
  saveMediaToDownloadsAndReveal,
};
