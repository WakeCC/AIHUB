const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ensureFingerprint, generateFingerprint } = require('./fingerprint');
const { SqliteStore } = require('./sqliteStore');

const PLATFORMS = [
  { id: 'muse', name: 'Muse', defaultUrl: 'https://muse.ai', color: '#a855f7', icon: 'M' },
  { id: 'local_ai', name: '本地AI', defaultUrl: 'desktop://local', color: '#f43f5e', icon: '🖥️', isLocalDesktop: true },
  { id: 'chatgpt', name: 'ChatGPT', defaultUrl: 'https://chatgpt.com', color: '#10b981', icon: 'G' },
  { id: 'claude', name: 'Claude', defaultUrl: 'https://claude.ai', color: '#d97706', icon: 'C' },
  { id: 'deepseek', name: 'DeepSeek', defaultUrl: 'https://chat.deepseek.com', color: '#3b82f6', icon: 'D' },
  { id: 'gemini', name: 'Gemini', defaultUrl: 'https://gemini.google.com', color: '#38bdf8', icon: '✦' },
  { id: 'grok', name: 'Grok', defaultUrl: 'https://grok.com', color: '#e2e8f0', icon: '𝕏' },
  { id: 'doubao', name: '豆包', defaultUrl: 'https://www.doubao.com/chat/', color: '#6366f1', icon: '豆' },
  { id: 'x', name: 'X / Twitter', defaultUrl: 'https://x.com', color: '#94a3b8', icon: 'X' },
  { id: 'youtube', name: 'YouTube', defaultUrl: 'https://www.youtube.com', color: '#ef4444', icon: '▶' },
  { id: 'xhs', name: '小红书', defaultUrl: 'https://www.xiaohongshu.com', color: '#f43f5e', icon: '红' },
  { id: 'douyin', name: '抖音', defaultUrl: 'https://www.douyin.com', color: '#06b6d4', icon: '抖' },
  { id: 'tiktok', name: 'TikTok', defaultUrl: 'https://www.tiktok.com', color: '#ec4899', icon: 'T' },
  { id: 'toutiao', name: '今日头条', defaultUrl: 'https://www.toutiao.com', color: '#e53935', icon: '头' },
  { id: 'custom', name: '自定义', defaultUrl: 'https://www.bilibili.com', color: '#f59e0b', icon: '+' },
];

function createDefaultConfig() {
  return {
    version: 1,
    accounts: [
      {
        id: 'acct_muse_1',
        platform: 'muse',
        name: 'Muse-1 (主控)',
        url: 'https://muse.ai',
        proxy: '',
        isMaster: true,
        note: '主控调度号',
        quotaStatus: '正常',
        lastIp: '',
      },
      {
        id: 'acct_muse_2',
        platform: 'muse',
        name: 'Muse-2',
        url: 'https://muse.ai',
        proxy: '',
        isMaster: false,
        note: '可绑 Tailscale 节点代理如 socks5://100.x.x.x:1080',
        quotaStatus: '正常',
        lastIp: '',
      },
      {
        id: 'acct_chatgpt_1',
        platform: 'chatgpt',
        name: 'GPT-1',
        url: 'https://chatgpt.com',
        proxy: '',
        isMaster: false,
        note: '',
        quotaStatus: '正常',
        lastIp: '',
      },
      {
        id: 'acct_deepseek_1',
        platform: 'deepseek',
        name: 'DeepSeek-1',
        url: 'https://chat.deepseek.com',
        proxy: '',
        isMaster: false,
        note: '',
        quotaStatus: '正常',
        lastIp: '',
      },
      {
        id: 'acct_gemini_1',
        platform: 'gemini',
        name: 'Gemini-1',
        url: 'https://gemini.google.com',
        proxy: '',
        isMaster: false,
        note: '',
        quotaStatus: '正常',
        lastIp: '',
      },
      {
        id: 'acct_grok_1',
        platform: 'grok',
        name: 'Grok-1',
        url: 'https://grok.com',
        proxy: '',
        isMaster: false,
        note: '',
        quotaStatus: '正常',
        lastIp: '',
      },
    ],
    mcp: {
      enabled: true,
      port: 17890,
      token: crypto.randomBytes(24).toString('hex'),
    },
    security: {
      requireConfirmOnMcpDesktopHandoff: true,
      allowAutoSubmitFromMcp: false,
    },
    ai: {
      baseUrl: 'https://api.deepseek.com/v1',
      apiKey: '',
      model: 'deepseek-chat',
      allowAutoSubmit: false,
      maxSteps: 8,
    },
    desktopTargets: [
      {
        id: 'antigravity',
        name: 'Antigravity (反重力)',
        keyword: 'Antigravity',
        exePath: '',
        note: 'Google Antigravity 智能体，可作为 AIHUB 全局主控大脑指挥全部 Muse',
      },
      { id: 'cursor', name: 'Cursor', keyword: 'Cursor', exePath: '', note: '本地代码智能体，支持设为主控大脑与 MCP 双向联动' },
    ],
    tasks: [],
  };
}

function normalizeTopic(s) {
  return String(s || '')
    .toLowerCase()
    .replace(/[\s《》【】()（）\[\]「」『』,，.。!！?？:：;；\-—_~·'"`、/\\]+/g, '')
    .trim();
}

function toBigrams(str) {
  const set = new Set();
  for (let i = 0; i < str.length - 1; i++) {
    set.add(str.slice(i, i + 2));
  }
  return set;
}

class ConfigStore {
  constructor(userDataPath) {
    this.userDataPath = userDataPath;
    this.filePath = path.join(userDataPath, 'musehub-config.json');
    this.sqlite = null;
    try {
      this.sqlite = new SqliteStore(userDataPath);
    } catch (err) {
      console.error('[store] SQLite init failed, falling back to JSON only:', err.message);
    }
    this.data = this._load();
  }

  _normalizeLoaded(raw) {
    const def = createDefaultConfig();
    const loaded = {
      ...def,
      ...(raw || {}),
      mcp: { ...def.mcp, ...((raw && raw.mcp) || {}) },
      security: { ...def.security, ...((raw && raw.security) || {}) },
      ai: { ...def.ai, ...((raw && raw.ai) || {}) },
      accounts: Array.isArray(raw && raw.accounts) && raw.accounts.length ? raw.accounts : def.accounts,
      desktopTargets: Array.isArray(raw && raw.desktopTargets) && raw.desktopTargets.length ? raw.desktopTargets : def.desktopTargets,
      tasks: Array.isArray(raw && raw.tasks) ? raw.tasks : [],
      customPlatforms: Array.isArray(raw && raw.customPlatforms) ? raw.customPlatforms : [],
      proxyPools: Array.isArray(raw && raw.proxyPools) ? raw.proxyPools : [],
    };
    let mutated = false;
    for (const a of loaded.accounts) {
      if (!a.fingerprint || typeof a.fingerprint.seed !== 'number') mutated = true;
      ensureFingerprint(a);
    }
    return { loaded, mutated };
  }

  _writeJsonMirror(obj = this.data) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(obj, null, 2), 'utf-8');
  }

  _load() {
    try {
      if (this.sqlite && this.sqlite.hasConfigData()) {
        const raw = this.sqlite.loadConfigData();
        const { loaded, mutated } = this._normalizeLoaded(raw);
        if (mutated) {
          this.sqlite.saveConfigData(loaded);
          this._writeJsonMirror(loaded);
        } else if (!fs.existsSync(this.filePath)) {
          this._writeJsonMirror(loaded);
        }
        return loaded;
      }
      if (fs.existsSync(this.filePath)) {
        const raw = JSON.parse(fs.readFileSync(this.filePath, 'utf-8'));
        const { loaded, mutated } = this._normalizeLoaded(raw);
        if (this.sqlite) {
          this.sqlite.migrateFromJson(loaded);
        }
        if (mutated) this._writeJsonMirror(loaded);
        return loaded;
      }
    } catch (err) {
      console.error('[store] failed to load config, resetting defaults:', err.message);
    }
    const def = createDefaultConfig();
    def.accounts.forEach((a) => ensureFingerprint(a));
    this._save(def);
    return def;
  }

  _save(obj = this.data) {
    if (this.sqlite) {
      try {
        this.sqlite.saveConfigData(obj);
      } catch (err) {
        console.error('[store] SQLite save failed:', err.message);
      }
    }
    this._writeJsonMirror(obj);
  }

  getDbStats() {
    if (this.sqlite) {
      return this.sqlite.getStats();
    }
    let sizeBytes = 0;
    try { sizeBytes = fs.existsSync(this.filePath) ? fs.statSync(this.filePath).size : 0; } catch {}
    return {
      ok: true,
      engine: 'json-fallback',
      dbPath: this.filePath,
      sizeBytes,
      counts: {
        accounts: Array.isArray(this.data.accounts) ? this.data.accounts.length : 0,
        proxies: Array.isArray(this.data.proxyPools) ? this.data.proxyPools.length : 0,
        ledger: Array.isArray(this.data.tasks) ? this.data.tasks.length : 0,
        notebooks: 0,
        chatMessages: 0,
      },
      lastBackupAt: null,
    };
  }

  backupDatabase(targetFilePath = '') {
    if (this.sqlite) {
      this.sqlite.saveConfigData(this.data);
      return this.sqlite.backup(targetFilePath);
    }
    const backupsDir = path.join(this.userDataPath, 'backups');
    fs.mkdirSync(backupsDir, { recursive: true });
    const outPath = targetFilePath || path.join(backupsDir, `aihub-backup-${Date.now()}.json`);
    fs.writeFileSync(outPath, JSON.stringify(this.data, null, 2), 'utf-8');
    return { ok: true, dbBackupPath: outPath, jsonBackupPath: outPath, sizeBytes: fs.statSync(outPath).size, lastBackupAt: new Date().toISOString() };
  }

  restoreDatabase(filePath) {
    if (!this.sqlite) {
      return { ok: false, error: 'SQLite 引擎未启用' };
    }
    const res = this.sqlite.restore(filePath);
    if (!res.ok) return res;
    const { loaded } = this._normalizeLoaded(res.data);
    this.data = loaded;
    this.sqlite.saveConfigData(loaded);
    this._writeJsonMirror(loaded);
    return {
      ok: true,
      sourceType: res.sourceType,
      accountCount: this.data.accounts.length,
      message: res.message,
    };
  }

  saveBlob(namespace, key, value) {
    if (!this.sqlite) return { ok: false, error: 'SQLite 引擎未启用' };
    return this.sqlite.saveBlob(namespace, key, value);
  }

  loadBlob(namespace, key) {
    if (!this.sqlite) return { ok: false, found: false, value: null };
    return this.sqlite.loadBlob(namespace, key);
  }

  close() {
    if (this.sqlite) {
      this.sqlite.close();
    }
  }

  _getAllPlatforms() {
    return [...PLATFORMS, ...(Array.isArray(this.data.customPlatforms) ? this.data.customPlatforms : [])];
  }

  _resolvePlatform(platformId, fallback = 'custom') {
    const all = this._getAllPlatforms();
    const hit = all.find((p) => p.id === platformId);
    if (hit) return hit;
    return fallback === 'muse' ? PLATFORMS[0] : PLATFORMS[PLATFORMS.length - 1];
  }

  getAll() {
    return {
      platforms: this._getAllPlatforms(),
      ...this.data,
    };
  }

  addCustomPlatform({ name, defaultUrl, icon, color, autoCreateAccount = true }) {
    const cleanName = String(name || '').trim();
    const rawUrl = String(defaultUrl || '').trim();
    if (!cleanName || !rawUrl) throw new Error('网站名称和网址不能为空');
    const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : `https://${rawUrl}`;
    const id = `plat_${crypto.randomBytes(4).toString('hex')}`;
    const cleanIcon = String(icon || '').trim() || cleanName.slice(0, 1).toUpperCase();
    const plat = {
      id,
      name: cleanName,
      defaultUrl: url,
      color: String(color || '#6366f1').trim() || '#6366f1',
      icon: cleanIcon,
      isCustom: true,
    };
    if (!Array.isArray(this.data.customPlatforms)) this.data.customPlatforms = [];
    this.data.customPlatforms.push(plat);
    let createdAccount = null;
    if (autoCreateAccount) {
      const acctId = `acct_${id}_${crypto.randomBytes(4).toString('hex')}`;
      createdAccount = {
        id: acctId,
        platform: id,
        name: `${cleanName}-1`,
        url,
        proxy: '',
        isMaster: false,
        note: '自定义内置网页',
        quotaStatus: '正常',
        lastIp: '',
        fingerprint: generateFingerprint(acctId),
      };
      this.data.accounts.push(createdAccount);
    }
    this._save();
    return { platform: plat, account: createdAccount };
  }

  deleteCustomPlatform(id) {
    if (!Array.isArray(this.data.customPlatforms)) return false;
    const before = this.data.customPlatforms.length;
    this.data.customPlatforms = this.data.customPlatforms.filter((p) => p.id !== id);
    if (this.data.customPlatforms.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  listProxyPools() {
    if (!Array.isArray(this.data.proxyPools)) this.data.proxyPools = [];
    return this.data.proxyPools;
  }

  saveProxyPool(pool) {
    if (!Array.isArray(this.data.proxyPools)) this.data.proxyPools = [];
    const id = pool.id || `pool_${crypto.randomBytes(4).toString('hex')}`;
    const next = {
      id,
      name: String(pool.name || '默认代理池').trim() || '默认代理池',
      subUrl: String(pool.subUrl || '').trim(),
      basePort: Number(pool.basePort) || 43001,
      defaultTimezone: String(pool.defaultTimezone || '').trim(),
      subNodes: Array.isArray(pool.subNodes) ? pool.subNodes : [],
      manualNodes: Array.isArray(pool.manualNodes) ? pool.manualNodes : [],
      updatedAt: new Date().toISOString(),
    };
    const idx = this.data.proxyPools.findIndex((p) => p.id === id);
    if (idx >= 0) this.data.proxyPools[idx] = next;
    else this.data.proxyPools.push(next);
    this._save();
    return next;
  }

  deleteProxyPool(id) {
    if (!Array.isArray(this.data.proxyPools)) return false;
    const before = this.data.proxyPools.length;
    this.data.proxyPools = this.data.proxyPools.filter((p) => p.id !== id);
    if (this.data.proxyPools.length !== before) {
      this._save();
      return true;
    }
    return false;
  }

  getAccount(id) {
    return this.data.accounts.find((a) => a.id === id) || null;
  }

  addAccount({ platform, name, url, proxy, note, isMaster, fingerprint }) {
    const plat = this._resolvePlatform(platform, 'custom');
    const cleanName = (name || `${plat.name}-${this.data.accounts.filter((a) => a.platform === plat.id).length + 1}`).trim();
    if (!cleanName) throw new Error('账号名称不能为空');
    const dup = this.data.accounts.find(
      (a) => String(a.name || '').trim().toLowerCase() === cleanName.toLowerCase()
    );
    if (dup) throw new Error(`账号名称「${cleanName}」已存在，请换一个名称`);
    const id = `acct_${plat.id}_${crypto.randomBytes(4).toString('hex')}`;
    if (isMaster) {
      this.data.accounts.forEach((a) => {
        if (a.platform === plat.id) a.isMaster = false;
      });
    }
    const acct = {
      id,
      platform: plat.id,
      name: cleanName,
      url: (url || plat.defaultUrl).trim(),
      proxy: (proxy || '').trim(),
      isMaster: Boolean(isMaster),
      note: (note || '').trim(),
      quotaStatus: '正常',
      lastIp: '',
      fingerprint: generateFingerprint(id, fingerprint && typeof fingerprint === 'object' ? fingerprint : {}),
    };
    this.data.accounts.push(acct);
    this._save();
    return acct;
  }

  batchAddAccounts(items = []) {
    const created = [];
    const existingNames = new Set(this.data.accounts.map((a) => String(a.name || '').trim().toLowerCase()));
    for (const item of items) {
      const plat = this._resolvePlatform(item.platform, 'muse');
      let cleanName = String(item.name || `${plat.name}-${this.data.accounts.filter((a) => a.platform === plat.id).length + 1}`).trim();
      if (existingNames.has(cleanName.toLowerCase())) {
        let suffix = 2;
        while (existingNames.has(`${cleanName}-${suffix}`.toLowerCase())) suffix++;
        cleanName = `${cleanName}-${suffix}`;
      }
      existingNames.add(cleanName.toLowerCase());
      const id = `acct_${plat.id}_${crypto.randomBytes(4).toString('hex')}`;
      const acct = {
        id,
        platform: plat.id,
        name: cleanName,
        url: String(item.url || plat.defaultUrl).trim() || plat.defaultUrl,
        proxy: String(item.proxy || '').trim(),
        isMaster: false,
        note: String(item.note || '').trim(),
        quotaStatus: '正常',
        lastIp: '',
        fingerprint: generateFingerprint(id, item.fingerprint && typeof item.fingerprint === 'object' ? item.fingerprint : {}),
      };
      this.data.accounts.push(acct);
      created.push(acct);
    }
    if (created.length) this._save();
    return { added: created.length, accounts: created };
  }

  updateAccount(id, patch) {
    const acct = this.getAccount(id);
    if (!acct) throw new Error(`Account not found: ${id}`);
    if (patch.name !== undefined) {
      const cleanName = String(patch.name || '').trim();
      if (!cleanName) throw new Error('账号名称不能为空');
      const dup = this.data.accounts.find(
        (a) => a.id !== id && String(a.name || '').trim().toLowerCase() === cleanName.toLowerCase()
      );
      if (dup) throw new Error(`账号名称「${cleanName}」已存在，请换一个名称`);
    }
    if (patch.isMaster) {
      this.data.accounts.forEach((a) => {
        if (a.platform === acct.platform) a.isMaster = false;
      });
    }
    // NOTE: intentionally excludes 'fingerprint' — the full fingerprint object is merged
    // below so a partial patch (e.g. only toggles + timezone from the settings modal)
    // never wipes seed / UA / GPU / screen and forces ensureFingerprint to regenerate
    // with the default Asia/Shanghai timezone.
    if (patch.platform !== undefined) {
      acct.platform = this._resolvePlatform(patch.platform, 'custom').id;
    }
    const allowed = ['name', 'url', 'proxy', 'note', 'group', 'quotaStatus', 'isMaster', 'lastIp', 'lastRegion', 'lastLatencyMs', 'avatar', 'quotaPct', 'quotaRemainText', 'quotaResetText', 'quotaUsedPct', 'quotaResetsAt', 'quotaPlanLabel', 'videoCount24h', 'videoCount7d', 'videoCooldownUntil', 'videoHistory', 'proxyPoolId', 'proxyNodeName', 'rememberedProxy', 'rememberedNodeName', 'rememberedExitIp'];
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        acct[k] = typeof patch[k] === 'string' ? patch[k].trim() : patch[k];
      }
    }
    if (patch.fingerprint && typeof patch.fingerprint === 'object') {
      const prevFp = acct.fingerprint && typeof acct.fingerprint === 'object' ? acct.fingerprint : {};
      const prevTz = prevFp.timezone;
      const mergedFp = { ...prevFp, ...patch.fingerprint };
      if (patch.fingerprint.timezone && patch.fingerprint.timezone !== prevTz) {
        if (patch.fingerprint.tzOffset === undefined) delete mergedFp.tzOffset;
        if (patch.fingerprint.languages === undefined) delete mergedFp.languages;
        if (patch.fingerprint.acceptLanguage === undefined) delete mergedFp.acceptLanguage;
      }
      acct.fingerprint = mergedFp;
      ensureFingerprint(acct);
    }
    this._save();
    return acct;
  }

  regenerateFingerprint(id, overrides = {}) {
    const acct = this.getAccount(id);
    if (!acct) throw new Error(`Account not found: ${id}`);
    const prev = acct.fingerprint || {};
    const freshSeed = crypto.randomBytes(4).readUInt32LE(0) || 1337;
    acct.fingerprint = generateFingerprint(id, {
      enabled: overrides.enabled !== undefined ? overrides.enabled : prev.enabled,
      webrtcBlock: overrides.webrtcBlock !== undefined ? overrides.webrtcBlock : prev.webrtcBlock,
      timezone: overrides.timezone !== undefined ? overrides.timezone : prev.timezone,
      ...overrides,
      seed: freshSeed,
    });
    this._save();
    return acct;
  }

  deleteAccount(id) {
    const idx = this.data.accounts.findIndex((a) => a.id === id);
    if (idx === -1) return false;
    this.data.accounts.splice(idx, 1);
    this._save();
    return true;
  }

  updateSecurity(patch) {
    if (patch.requireConfirmOnMcpDesktopHandoff !== undefined) {
      this.data.security.requireConfirmOnMcpDesktopHandoff = Boolean(patch.requireConfirmOnMcpDesktopHandoff);
    }
    if (patch.allowAutoSubmitFromMcp !== undefined) {
      this.data.security.allowAutoSubmitFromMcp = Boolean(patch.allowAutoSubmitFromMcp);
    }
    this._save();
    return this.data.security;
  }

  updateAiConfig(patch = {}) {
    if (!this.data.ai) this.data.ai = { baseUrl: 'https://api.deepseek.com/v1', apiKey: '', model: 'deepseek-chat', allowAutoSubmit: false, maxSteps: 8 };
    const ai = this.data.ai;
    if (typeof patch.baseUrl === 'string') ai.baseUrl = patch.baseUrl.trim();
    if (typeof patch.model === 'string') ai.model = patch.model.trim();
    if (typeof patch.apiKey === 'string') ai.apiKey = patch.apiKey.trim();
    if (patch.allowAutoSubmit !== undefined) ai.allowAutoSubmit = Boolean(patch.allowAutoSubmit);
    if (patch.maxSteps !== undefined) ai.maxSteps = Math.max(1, Math.min(12, Number(patch.maxSteps) || 8));
    this._save();
    return ai;
  }

  rotateMcpToken() {
    this.data.mcp.token = crypto.randomBytes(24).toString('hex');
    this._save();
    return this.data.mcp;
  }

  addDesktopTarget({ name, keyword, exePath, note }) {
    const id = `dt_${crypto.randomBytes(4).toString('hex')}`;
    const item = {
      id,
      name: String(name || keyword).trim(),
      keyword: String(keyword || '').trim(),
      exePath: String(exePath || '').trim(),
      note: String(note || '').trim(),
    };
    if (!item.keyword) throw new Error('窗口关键字不能为空');
    this.data.desktopTargets.push(item);
    this._save();
    return item;
  }

  deleteDesktopTarget(id) {
    const idx = this.data.desktopTargets.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    this.data.desktopTargets.splice(idx, 1);
    this._save();
    return true;
  }

  // ===== Shared Cross-Muse Task Ledger & Duplicate Detection =====
  listTasks({ status = '', accountId = '' } = {}) {
    if (!Array.isArray(this.data.tasks)) this.data.tasks = [];
    return this.data.tasks.filter((t) => {
      if (status && t.status !== status) return false;
      if (accountId && t.accountId !== accountId) return false;
      return true;
    });
  }

  findDuplicateTasks(topic, excludeId = '') {
    const norm = normalizeTopic(topic);
    if (!norm || norm.length < 2) return [];
    const bgA = toBigrams(norm);
    const matches = [];
    for (const t of this.data.tasks || []) {
      if (t.id === excludeId || t.status === '已放弃') continue;
      const nb = normalizeTopic(t.topic);
      if (!nb || nb.length < 2) continue;
      if (norm === nb) {
        matches.push({ ...t, reason: '完全重题' });
        continue;
      }
      if (norm.includes(nb) || nb.includes(norm)) {
        matches.push({ ...t, reason: '包含相同核心词' });
        continue;
      }
      if (bgA.size >= 2) {
        const bgB = toBigrams(nb);
        if (bgB.size >= 2) {
          let inter = 0;
          for (const g of bgA) if (bgB.has(g)) inter++;
          const ratio = inter / Math.min(bgA.size, bgB.size);
          if (ratio >= 0.45) {
            matches.push({ ...t, reason: `相似度 ${Math.round(ratio * 100)}%` });
          }
        }
      }
    }
    return matches;
  }

  addTask({ accountId, accountName, topic, status = '进行中', note = '' }) {
    const cleanTopic = String(topic || '').trim();
    if (!cleanTopic) throw new Error('选题/任务内容不能为空');
    const acct = accountId ? this.getAccount(accountId) : null;
    const conflicts = this.findDuplicateTasks(cleanTopic);
    const task = {
      id: `task_${crypto.randomBytes(4).toString('hex')}`,
      accountId: acct ? acct.id : String(accountId || ''),
      accountName: acct ? acct.name : String(accountName || '未指定'),
      topic: cleanTopic,
      status: ['进行中', '已推草稿', '已完成', '已放弃'].includes(status) ? status : '进行中',
      note: String(note || '').trim(),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    if (!Array.isArray(this.data.tasks)) this.data.tasks = [];
    this.data.tasks.unshift(task);
    this._save();
    return { task, conflicts };
  }

  updateTask(id, patch) {
    const task = (this.data.tasks || []).find((t) => t.id === id);
    if (!task) throw new Error(`Task not found: ${id}`);
    const allowed = ['accountId', 'accountName', 'topic', 'status', 'note'];
    for (const k of allowed) {
      if (patch[k] !== undefined) {
        task[k] = typeof patch[k] === 'string' ? patch[k].trim() : patch[k];
      }
    }
    if (patch.accountId) {
      const acct = this.getAccount(patch.accountId);
      if (acct) task.accountName = acct.name;
    }
    task.updatedAt = Date.now();
    this._save();
    return task;
  }

  deleteTask(id) {
    const idx = (this.data.tasks || []).findIndex((t) => t.id === id);
    if (idx === -1) return false;
    this.data.tasks.splice(idx, 1);
    this._save();
    return true;
  }

  _ensureTemplates() {
    if (!Array.isArray(this.data.templates) || !this.data.templates.length) {
      this.data.templates = [
        { id: 'tpl_research', alias: '/调研', name: '深度调研', content: '请围绕「{{item}}」做快速深度调研，输出：1) 核心事实与数据；2) 关键争议点；3) 一句话结论。不要废话。' },
        { id: 'tpl_review', alias: '/审稿', name: '毒舌审稿', content: '请以资深编辑视角审核以下内容，指出逻辑漏洞、事实风险和表达啰嗦处，并直接给出修改建议：\n\n{{item}}' },
        { id: 'tpl_polish', alias: '/润色', name: 'X爆款润色', content: '请把下面内容改写成 X（Twitter）简中爆款短推：砍掉多余状语和破折号，前3行强钩子，短句分段，结尾留互动问题：\n\n{{item}}' },
        { id: 'tpl_summary', alias: '/汇总', name: '多路汇总', content: '请综合以下多位成员的产出，去重提炼核心共识、分歧点与最终可执行结论：\n\n{{item}}' },
      ];
      this._save();
    }
    return this.data.templates;
  }

  listTemplates() {
    return this._ensureTemplates();
  }

  saveTemplate({ id, alias, name, content }) {
    const list = this._ensureTemplates();
    const cleanName = String(name || '').trim();
    const cleanContent = String(content || '').trim();
    if (!cleanName || !cleanContent) throw new Error('模板名称和内容不能为空');
    const cleanAlias = String(alias || '').trim() || `/${cleanName.slice(0, 6)}`;
    if (id) {
      const idx = list.findIndex((t) => t.id === id);
      if (idx !== -1) {
        list[idx] = { ...list[idx], alias: cleanAlias, name: cleanName, content: cleanContent };
        this._save();
        return list[idx];
      }
    }
    const item = { id: `tpl_${crypto.randomBytes(4).toString('hex')}`, alias: cleanAlias, name: cleanName, content: cleanContent };
    list.unshift(item);
    this._save();
    return item;
  }

  deleteTemplate(id) {
    const list = this._ensureTemplates();
    const idx = list.findIndex((t) => t.id === id);
    if (idx === -1) return false;
    list.splice(idx, 1);
    this._save();
    return true;
  }
}

module.exports = { ConfigStore, PLATFORMS };
