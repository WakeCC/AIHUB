const fs = require('fs');
const path = require('path');

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require('node:sqlite'));
} catch {
  DatabaseSync = null;
}

const SQLITE_MAGIC = 'SQLite format 3\0';

function safeJsonParse(str, fallback = null) {
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function formatStamp(d = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

class SqliteStore {
  constructor(userDataPath) {
    if (!DatabaseSync) {
      throw new Error('node:sqlite DatabaseSync is unavailable in this runtime');
    }
    this.userDataPath = userDataPath;
    this.dbPath = path.join(userDataPath, 'aihub.db');
    this.backupsDir = path.join(userDataPath, 'backups');
    this.engine = 'node:sqlite (WAL)';
    fs.mkdirSync(this.userDataPath, { recursive: true });
    this._open();
    this._initSchema();
  }

  _open() {
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  _initSchema() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS kv_config (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS accounts (
        id TEXT PRIMARY KEY,
        platform TEXT NOT NULL,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS proxies (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sort_order INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ledger_tasks (
        id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT '进行中',
        topic TEXT NOT NULL DEFAULT '',
        sort_order INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS notebooks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS canvas_projects (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS chat_history (
        id TEXT PRIMARY KEY,
        room_id TEXT NOT NULL DEFAULT '',
        data_json TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
  }

  close() {
    if (this.db) {
      try {
        this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
      } catch {}
      try {
        this.db.close();
      } catch {}
      this.db = null;
    }
  }

  _getKv(key, fallback = null) {
    const row = this.db.prepare('SELECT value_json FROM kv_config WHERE key = ?').get(key);
    return row ? safeJsonParse(row.value_json, fallback) : fallback;
  }

  _setKv(key, val) {
    const now = Date.now();
    this.db.prepare(
      'INSERT INTO kv_config (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at'
    ).run(key, JSON.stringify(val), now);
  }

  hasConfigData() {
    const acctRow = this.db.prepare('SELECT COUNT(1) AS cnt FROM accounts').get();
    if (acctRow && acctRow.cnt > 0) return true;
    const mig = this._getKv('migrated_v1', false);
    return Boolean(mig);
  }

  migrateFromJson(jsonObj) {
    this.saveConfigData(jsonObj);
    this._setKv('migrated_v1', { at: new Date().toISOString(), source: 'musehub-config.json' });
  }

  loadConfigData() {
    const accounts = this.db
      .prepare('SELECT data_json FROM accounts ORDER BY sort_order ASC, rowid ASC')
      .all()
      .map((r) => safeJsonParse(r.data_json, null))
      .filter(Boolean);

    const proxyPools = this.db
      .prepare('SELECT data_json FROM proxies ORDER BY sort_order ASC, rowid ASC')
      .all()
      .map((r) => safeJsonParse(r.data_json, null))
      .filter(Boolean);

    const tasks = this.db
      .prepare('SELECT data_json FROM ledger_tasks ORDER BY sort_order ASC, rowid ASC')
      .all()
      .map((r) => safeJsonParse(r.data_json, null))
      .filter(Boolean);

    const out = {
      version: this._getKv('version', 1),
      accounts,
      proxyPools,
      tasks,
    };

    for (const k of ['mcp', 'security', 'ai', 'desktopTargets', 'customPlatforms', 'templates']) {
      const v = this._getKv(k, undefined);
      if (v !== undefined) out[k] = v;
    }
    return out;
  }

  saveConfigData(data) {
    if (!data || typeof data !== 'object') return;
    const now = Date.now();
    const accounts = Array.isArray(data.accounts) ? data.accounts : [];
    const proxyPools = Array.isArray(data.proxyPools) ? data.proxyPools : [];
    const tasks = Array.isArray(data.tasks) ? data.tasks : [];

    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.exec('DELETE FROM accounts');
      const insAcct = this.db.prepare(
        'INSERT INTO accounts (id, platform, name, sort_order, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?)'
      );
      accounts.forEach((a, idx) => {
        if (!a || !a.id) return;
        insAcct.run(String(a.id), String(a.platform || 'custom'), String(a.name || a.id), idx, JSON.stringify(a), now);
      });

      this.db.exec('DELETE FROM proxies');
      const insProxy = this.db.prepare(
        'INSERT INTO proxies (id, name, sort_order, data_json, updated_at) VALUES (?, ?, ?, ?, ?)'
      );
      proxyPools.forEach((p, idx) => {
        if (!p || !p.id) return;
        insProxy.run(String(p.id), String(p.name || p.id), idx, JSON.stringify(p), now);
      });

      this.db.exec('DELETE FROM ledger_tasks');
      const insTask = this.db.prepare(
        'INSERT INTO ledger_tasks (id, account_id, status, topic, sort_order, data_json, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
      );
      tasks.forEach((t, idx) => {
        if (!t || !t.id) return;
        insTask.run(
          String(t.id),
          String(t.accountId || ''),
          String(t.status || '进行中'),
          String(t.topic || ''),
          idx,
          JSON.stringify(t),
          Number(t.updatedAt) || now
        );
      });

      const kvUpsert = this.db.prepare(
        'INSERT INTO kv_config (key, value_json, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json, updated_at = excluded.updated_at'
      );
      for (const k of ['version', 'mcp', 'security', 'ai', 'desktopTargets', 'customPlatforms', 'templates']) {
        if (data[k] !== undefined) {
          kvUpsert.run(k, JSON.stringify(data[k]), now);
        }
      }
      this.db.exec('COMMIT');
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch {}
      throw err;
    }
  }

  saveBlob(namespace, key, value) {
    const ns = String(namespace || 'kv').trim().toLowerCase();
    const id = String(key || 'default').trim();
    if (!id) throw new Error('Blob key 不能为空');
    const now = Date.now();
    const json = JSON.stringify(value === undefined ? null : value);

    if (ns === 'notebooks' || ns === 'notebook') {
      const title = value && typeof value === 'object' ? String(value.title || value.name || id) : id;
      this.db.prepare(
        'INSERT INTO notebooks (id, title, data_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, data_json = excluded.data_json, updated_at = excluded.updated_at'
      ).run(id, title, json, now);
    } else if (ns === 'canvas_projects' || ns === 'canvas') {
      const title = value && typeof value === 'object' ? String(value.title || value.name || id) : id;
      this.db.prepare(
        'INSERT INTO canvas_projects (id, title, data_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET title = excluded.title, data_json = excluded.data_json, updated_at = excluded.updated_at'
      ).run(id, title, json, now);
    } else if (ns === 'chat_history' || ns === 'chat') {
      const roomId = value && typeof value === 'object' ? String(value.roomId || id) : id;
      this.db.prepare(
        'INSERT INTO chat_history (id, room_id, data_json, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET room_id = excluded.room_id, data_json = excluded.data_json, updated_at = excluded.updated_at'
      ).run(id, roomId, json, now);
    } else {
      this._setKv(`blob:${ns}:${id}`, value);
    }
    return { ok: true, namespace: ns, key: id, updatedAt: now };
  }

  loadBlob(namespace, key) {
    const ns = String(namespace || 'kv').trim().toLowerCase();
    const id = String(key || 'default').trim();
    let row = null;
    if (ns === 'notebooks' || ns === 'notebook') {
      row = this.db.prepare('SELECT data_json, updated_at FROM notebooks WHERE id = ?').get(id);
    } else if (ns === 'canvas_projects' || ns === 'canvas') {
      row = this.db.prepare('SELECT data_json, updated_at FROM canvas_projects WHERE id = ?').get(id);
    } else if (ns === 'chat_history' || ns === 'chat') {
      row = this.db.prepare('SELECT data_json, updated_at FROM chat_history WHERE id = ?').get(id);
    } else {
      const val = this._getKv(`blob:${ns}:${id}`, null);
      return { ok: true, found: val !== null, value: val };
    }
    if (!row) return { ok: true, found: false, value: null };
    return { ok: true, found: true, value: safeJsonParse(row.data_json, null), updatedAt: row.updated_at };
  }

  _exportAllBlobs() {
    const notebooks = this.db.prepare('SELECT id, data_json FROM notebooks').all().map((r) => ({ id: r.id, value: safeJsonParse(r.data_json, null) }));
    const canvasProjects = this.db.prepare('SELECT id, data_json FROM canvas_projects').all().map((r) => ({ id: r.id, value: safeJsonParse(r.data_json, null) }));
    const chatHistory = this.db.prepare('SELECT id, data_json FROM chat_history').all().map((r) => ({ id: r.id, value: safeJsonParse(r.data_json, null) }));
    return { notebooks, canvasProjects, chatHistory };
  }

  _importAllBlobs(blobs) {
    if (!blobs || typeof blobs !== 'object') return;
    if (Array.isArray(blobs.notebooks)) {
      for (const b of blobs.notebooks) {
        if (b && b.id) this.saveBlob('notebooks', b.id, b.value);
      }
    }
    if (Array.isArray(blobs.canvasProjects)) {
      for (const b of blobs.canvasProjects) {
        if (b && b.id) this.saveBlob('canvas_projects', b.id, b.value);
      }
    }
    if (Array.isArray(blobs.chatHistory)) {
      for (const b of blobs.chatHistory) {
        if (b && b.id) this.saveBlob('chat_history', b.id, b.value);
      }
    }
  }

  getStats() {
    let sizeBytes = 0;
    try {
      sizeBytes += fs.existsSync(this.dbPath) ? fs.statSync(this.dbPath).size : 0;
      const walPath = `${this.dbPath}-wal`;
      if (fs.existsSync(walPath)) sizeBytes += fs.statSync(walPath).size;
    } catch {}

    const countOf = (tbl) => {
      const r = this.db.prepare(`SELECT COUNT(1) AS cnt FROM ${tbl}`).get();
      return r ? Number(r.cnt) || 0 : 0;
    };

    // Count total proxy nodes across saved proxy pools (fallback to pool count)
    let proxyCount = 0;
    const poolRows = this.db.prepare('SELECT data_json FROM proxies').all();
    for (const r of poolRows) {
      const p = safeJsonParse(r.data_json, null);
      if (p) {
        proxyCount += (Array.isArray(p.subNodes) ? p.subNodes.length : 0)
          + (Array.isArray(p.manualNodes) ? p.manualNodes.length : 0);
      }
    }
    if (proxyCount === 0 && poolRows.length > 0) proxyCount = poolRows.length;

    // Count chat messages (either individual rows or array entries inside chat_history)
    let chatMessages = 0;
    const chatRows = this.db.prepare('SELECT data_json FROM chat_history').all();
    for (const r of chatRows) {
      const v = safeJsonParse(r.data_json, null);
      if (Array.isArray(v)) chatMessages += v.length;
      else if (v && Array.isArray(v.messages)) chatMessages += v.messages.length;
      else chatMessages += 1;
    }

    return {
      ok: true,
      engine: this.engine,
      dbPath: this.dbPath,
      sizeBytes,
      counts: {
        accounts: countOf('accounts'),
        proxies: proxyCount,
        proxyPools: poolRows.length,
        ledger: countOf('ledger_tasks'),
        notebooks: countOf('notebooks'),
        canvasProjects: countOf('canvas_projects'),
        chatMessages,
      },
      lastBackupAt: this._getKv('lastBackupAt', null),
    };
  }

  backup(targetFilePath = '') {
    fs.mkdirSync(this.backupsDir, { recursive: true });
    const stamp = formatStamp();
    const nowIso = new Date().toISOString();
    this._setKv('lastBackupAt', nowIso);

    // Flush WAL into main .db file so the copied .db is 100% self-contained
    try {
      this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    } catch {}

    let dbBackupPath;
    let jsonBackupPath;
    if (targetFilePath) {
      const ext = path.extname(targetFilePath).toLowerCase();
      if (ext === '.json') {
        jsonBackupPath = targetFilePath;
        dbBackupPath = targetFilePath.replace(/\.json$/i, '.db');
      } else {
        dbBackupPath = ext === '.db' ? targetFilePath : `${targetFilePath}.db`;
        jsonBackupPath = dbBackupPath.replace(/\.db$/i, '.json');
      }
      fs.mkdirSync(path.dirname(dbBackupPath), { recursive: true });
    } else {
      dbBackupPath = path.join(this.backupsDir, `aihub-backup-${stamp}.db`);
      jsonBackupPath = path.join(this.backupsDir, `aihub-backup-${stamp}.json`);
    }

    fs.copyFileSync(this.dbPath, dbBackupPath);
    const jsonBundle = {
      schema: 'aihub-db-backup-v1',
      exportedAt: nowIso,
      storeData: this.loadConfigData(),
      blobs: this._exportAllBlobs(),
    };
    fs.writeFileSync(jsonBackupPath, JSON.stringify(jsonBundle, null, 2), 'utf-8');

    const sizeBytes = fs.existsSync(dbBackupPath) ? fs.statSync(dbBackupPath).size : 0;
    return {
      ok: true,
      dbBackupPath,
      jsonBackupPath,
      sizeBytes,
      lastBackupAt: nowIso,
    };
  }

  restore(filePath) {
    if (!filePath || !fs.existsSync(filePath)) {
      return { ok: false, error: '备份文件不存在' };
    }

    // Create automatic safety snapshot before restoring
    try {
      fs.mkdirSync(this.backupsDir, { recursive: true });
      try { this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);'); } catch {}
      fs.copyFileSync(this.dbPath, path.join(this.backupsDir, `pre-restore-${formatStamp()}.db`));
    } catch {}

    const headBuf = Buffer.alloc(16);
    const fd = fs.openSync(filePath, 'r');
    try {
      fs.readSync(fd, headBuf, 0, 16, 0);
    } finally {
      fs.closeSync(fd);
    }

    const isSqlite = headBuf.toString('utf-8') === SQLITE_MAGIC;
    if (isSqlite) {
      // Validate candidate SQLite DB before swapping
      let testDb = null;
      try {
        testDb = new DatabaseSync(filePath, { readOnly: true });
        const tables = testDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table'")
          .all()
          .map((r) => r.name);
        if (!tables.includes('accounts') || !tables.includes('kv_config')) {
          return { ok: false, error: '无效的 AIHUB SQLite 备份（缺少核心数据表）' };
        }
      } catch (err) {
        return { ok: false, error: `SQLite 备份文件损坏或无法读取: ${err.message}` };
      } finally {
        try { testDb?.close(); } catch {}
      }

      this.close();
      try {
        for (const suffix of ['-wal', '-shm']) {
          const p = `${this.dbPath}${suffix}`;
          if (fs.existsSync(p)) fs.unlinkSync(p);
        }
        fs.copyFileSync(filePath, this.dbPath);
      } finally {
        this._open();
        this._initSchema();
      }

      const data = this.loadConfigData();
      return {
        ok: true,
        sourceType: 'sqlite',
        data,
        message: `已从 SQLite 备份成功恢复（${data.accounts.length} 个账号，${data.proxyPools.length} 个代理池）`,
      };
    }

    // Otherwise parse as JSON backup
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch (err) {
      return { ok: false, error: `JSON 备份文件解析失败: ${err.message}` };
    }
    if (parsed && parsed.encrypted) {
      return { ok: false, error: '该文件为密码加密备份，请通过「工具箱 → 备份恢复」输入密码导入' };
    }
    const storeData = parsed && parsed.storeData ? parsed.storeData : parsed;
    if (!storeData || !Array.isArray(storeData.accounts)) {
      return { ok: false, error: '备份文件格式无效（缺少 accounts 数据）' };
    }

    this.saveConfigData(storeData);
    if (parsed && parsed.blobs) {
      this._importAllBlobs(parsed.blobs);
    }
    const data = this.loadConfigData();
    return {
      ok: true,
      sourceType: 'json',
      data,
      message: `已从 JSON 备份成功恢复（${data.accounts.length} 个账号，${data.proxyPools.length} 个代理池）`,
    };
  }
}

module.exports = { SqliteStore };
