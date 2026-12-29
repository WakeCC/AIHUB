'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

let passed = 0;
let failed = 0;
const failures = [];

function test(name, fn) {
  try {
    fn();
    passed++;
    console.log(`  [PASS] ${name}`);
  } catch (err) {
    failed++;
    failures.push({ name, error: err && err.message ? err.message : String(err) });
    console.error(`  [FAIL] ${name}\n         ${err && err.message ? err.message : err}`);
  }
}

function section(title) {
  console.log(`\n=== ${title} ===`);
}

// ============================================================
// 1. Syntax check (`node --check`) on ALL electron/*.js & renderer/*.js
// ============================================================
section('1. JS Syntax Checks (node --check)');
for (const dir of ['electron', 'renderer']) {
  const fullDir = path.join(ROOT, dir);
  const files = fs.readdirSync(fullDir).filter((f) => f.endsWith('.js')).sort();
  assert(files.length > 0, `No JS files found in ${dir}/`);
  for (const file of files) {
    test(`node --check ${dir}/${file}`, () => {
      execFileSync(process.execPath, ['--check', path.join(fullDir, file)], { stdio: 'pipe' });
    });
  }
}

// ============================================================
// 2. Full IPC Parity Check (electron/preload.js <-> electron/main.js + updater.js)
// ============================================================
section('2. IPC Parity Check (preload.js <-> main.js / updater.js)');
test('Every ipcRenderer.invoke channel in preload.js has a matching ipcMain.handle', () => {
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const electronDir = path.join(ROOT, 'electron');
  const handlerSrc = fs
    .readdirSync(electronDir)
    .filter((f) => f.endsWith('.js'))
    .map((f) => fs.readFileSync(path.join(electronDir, f), 'utf8'))
    .join('\n');

  const invoked = new Set([...preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]));
  const handled = new Set([...handlerSrc.matchAll(/ipcMain\.handle\(\s*['"]([^'"]+)['"]/g)].map((m) => m[1]));

  assert(invoked.size > 0, 'No ipcRenderer.invoke calls found in preload.js');
  const missing = [...invoked].filter((ch) => !handled.has(ch));
  assert.deepStrictEqual(missing, [], `Missing ipcMain.handle for channels: ${missing.join(', ')}`);

  // Explicitly verify new SQLite & Updater channels
  for (const required of ['db:stats', 'db:backup', 'db:restore', 'db:save-blob', 'db:load-blob', 'app:check-updates']) {
    assert(invoked.has(required), `preload.js missing invoke for '${required}'`);
    assert(handled.has(required), `electron/*.js missing handle for '${required}'`);
  }
});

test('Every window.musehub.* call in renderer/*.js is exposed in preload.js', () => {
  const preloadSrc = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const exposed = new Set([...preloadSrc.matchAll(/(\w+)\s*:\s*\(/g)].map((m) => m[1]));
  const rendererDir = path.join(ROOT, 'renderer');
  const missingByFile = [];

  for (const f of fs.readdirSync(rendererDir).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(rendererDir, f), 'utf8');
    const called = new Set([...src.matchAll(/window\.musehub\??\.(\w+)/g)].map((m) => m[1]));
    const missing = [...called].filter((m) => !exposed.has(m));
    if (missing.length) missingByFile.push(`${f}: ${missing.join(', ')}`);
  }
  assert.deepStrictEqual(missingByFile, [], `Unexposed musehub methods: ${missingByFile.join(' | ')}`);
});

// ============================================================
// 3. HTML Script Tag Existence & Load Order Check
// ============================================================
section('3. HTML Script Tags (renderer/index.html)');
test('All <script src="..."> in renderer/index.html exist and utils.js loads before app.js', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
  const scripts = [...html.matchAll(/<script[^>]+src=["']([^"']+)["']/g)].map((m) => m[1]);
  assert(scripts.length >= 2, 'Expected multiple <script> tags in renderer/index.html');

  for (const src of scripts) {
    if (/^https?:\/\//i.test(src)) continue;
    const resolved = path.resolve(ROOT, 'renderer', src);
    assert(fs.existsSync(resolved), `Missing script referenced in index.html: ${src}`);
  }

  const utilsIdx = scripts.findIndex((s) => s.endsWith('utils.js'));
  const appIdx = scripts.findIndex((s) => s.endsWith('app.js'));
  assert(utilsIdx >= 0, 'utils.js is not loaded in renderer/index.html');
  assert(appIdx >= 0, 'app.js is not loaded in renderer/index.html');
  assert(utilsIdx < appIdx, `utils.js (index ${utilsIdx}) must load BEFORE app.js (index ${appIdx})`);
});

// ============================================================
// 4. Unit Tests for electron/sqliteStore.js (Isolated Temp Dir)
// ============================================================
section('4. SqliteStore Unit Tests (Isolated Temp Dir)');
const { SqliteStore } = require(path.join(ROOT, 'electron', 'sqliteStore.js'));

function withTempDir(fn) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'aihub-regtest-'));
  try {
    fn(tmpDir);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {}
  }
}

test('SqliteStore init, schema creation, and JSON migration', () => {
  withTempDir((dir) => {
    const db = new SqliteStore(dir);
    try {
      assert(fs.existsSync(path.join(dir, 'aihub.db')), 'aihub.db was not created');
      assert.strictEqual(db.hasConfigData(), false, 'Fresh DB should have no config data');

      const sampleJson = {
        version: 1,
        accounts: [
          { id: 'acc_1', platform: 'muse', name: 'Muse-Alpha', url: 'https://muse.ai', lastIp: '1.2.3.4' },
          { id: 'acc_2', platform: 'chatgpt', name: 'GPT-Beta', url: 'https://chatgpt.com', lastIp: '5.6.7.8' },
        ],
        proxyPools: [
          { id: 'pool_1', name: 'HK Pool', subNodes: [{ id: 'n1', name: 'HK-01' }], manualNodes: [{ id: 'n2', name: 'SG-01' }] },
        ],
        tasks: [
          { id: 'task_1', accountId: 'acc_1', status: '进行中', topic: 'Test Topic A', updatedAt: 1700000000000 },
        ],
        mcp: { port: 19820, token: 'tok-123' },
        security: { allowAutoSubmitFromMcp: true },
      };

      db.migrateFromJson(sampleJson);
      assert.strictEqual(db.hasConfigData(), true, 'DB should report hasConfigData() after migration');

      const loaded = db.loadConfigData();
      assert.strictEqual(loaded.accounts.length, 2);
      assert.strictEqual(loaded.accounts[0].name, 'Muse-Alpha');
      assert.strictEqual(loaded.proxyPools.length, 1);
      assert.strictEqual(loaded.tasks.length, 1);
      assert.strictEqual(loaded.mcp.token, 'tok-123');
    } finally {
      db.close();
    }
  });
});

test('SqliteStore CRUD, blobs (notebooks/canvas/chat), and getStats()', () => {
  withTempDir((dir) => {
    const db = new SqliteStore(dir);
    try {
      db.saveConfigData({
        version: 1,
        accounts: [{ id: 'a1', platform: 'muse', name: 'M1' }],
        proxyPools: [{ id: 'p1', name: 'Pool1', subNodes: [{ id: 's1' }, { id: 's2' }], manualNodes: [] }],
        tasks: [{ id: 't1', accountId: 'a1', status: '已完成', topic: 'Done' }],
      });

      db.saveBlob('notebooks', 'nb1', { title: 'Notes', content: 'Hello SQLite' });
      db.saveBlob('canvas_projects', 'cv1', { title: 'DAG 1', nodes: [1, 2, 3] });
      db.saveBlob('chat_history', 'room-1', { roomId: 'room-1', messages: [{ text: 'hi' }, { text: 'ok' }] });

      const nb = db.loadBlob('notebooks', 'nb1');
      assert.strictEqual(nb.found, true);
      assert.strictEqual(nb.value.content, 'Hello SQLite');

      const cv = db.loadBlob('canvas_projects', 'cv1');
      assert.strictEqual(cv.found, true);
      assert.deepStrictEqual(cv.value.nodes, [1, 2, 3]);

      const stats = db.getStats();
      assert.strictEqual(stats.ok, true);
      assert.strictEqual(stats.counts.accounts, 1);
      assert.strictEqual(stats.counts.proxies, 2);
      assert.strictEqual(stats.counts.ledger, 1);
      assert.strictEqual(stats.counts.notebooks, 1);
      assert.strictEqual(stats.counts.canvasProjects, 1);
      assert.strictEqual(stats.counts.chatMessages, 2);
    } finally {
      db.close();
    }
  });
});

test('SqliteStore backup & restore roundtrip (.db and .json)', () => {
  withTempDir((dir) => {
    const db = new SqliteStore(dir);
    try {
      db.saveConfigData({
        version: 1,
        accounts: [{ id: 'orig_1', platform: 'muse', name: 'Original-Account' }],
        proxyPools: [],
        tasks: [{ id: 't_orig', accountId: 'orig_1', status: '进行中', topic: 'Orig Task' }],
      });
      db.saveBlob('notebooks', 'nb_orig', { title: 'Orig Note', body: 'Safe' });

      const bk = db.backup();
      assert.strictEqual(bk.ok, true);
      assert(fs.existsSync(bk.dbBackupPath), 'Missing .db backup file');
      assert(fs.existsSync(bk.jsonBackupPath), 'Missing .json backup file');

      // Mutate live DB to simulate accidental wipe
      db.saveConfigData({ version: 1, accounts: [], proxyPools: [], tasks: [] });
      assert.strictEqual(db.loadConfigData().accounts.length, 0);

      // Restore from .db backup
      const resDb = db.restore(bk.dbBackupPath);
      assert.strictEqual(resDb.ok, true, `DB restore failed: ${resDb.error}`);
      assert.strictEqual(db.loadConfigData().accounts.length, 1);
      assert.strictEqual(db.loadConfigData().accounts[0].name, 'Original-Account');
      assert.strictEqual(db.loadBlob('notebooks', 'nb_orig').value.body, 'Safe');

      // Wipe again and restore from .json backup
      db.saveConfigData({ version: 1, accounts: [], proxyPools: [], tasks: [] });
      const resJson = db.restore(bk.jsonBackupPath);
      assert.strictEqual(resJson.ok, true, `JSON restore failed: ${resJson.error}`);
      assert.strictEqual(db.loadConfigData().accounts.length, 1);
      assert.strictEqual(db.loadConfigData().accounts[0].id, 'orig_1');
    } finally {
      db.close();
    }
  });
});

// ============================================================
// 5. Unit Tests for electron/museProtocol.js (parseMuseSubscriptionRsc)
// ============================================================
section('5. museProtocol.js Unit Tests (parseMuseSubscriptionRsc)');

function loadParseMuseSubscriptionRsc() {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'museProtocol.js'), 'utf8');
  const wrapped = `(function(require, module, exports) {\n${src}\nreturn parseMuseSubscriptionRsc;\n})`;
  const fakeRequire = (mod) => {
    if (mod === 'electron') {
      return { app: { getPath: () => os.tmpdir() }, shell: { showItemInFolder: () => {} }, net: {} };
    }
    return require(mod);
  };
  const modObj = { exports: {} };
  const fn = vm.runInThisContext(wrapped, { filename: 'museProtocol.js' });
  return fn(fakeRequire, modObj, modObj.exports);
}

const parseMuseSubscriptionRsc = loadParseMuseSubscriptionRsc();

test('parseMuseSubscriptionRsc handles hex-prefixed RSC payload with topupBalance & resetsAt', () => {
  const resetEpochSec = 1767225600; // 2026-01-01T00:00:00Z
  const rscPayload = [
    '0:["$@1",["development",null]]',
    `a1:${JSON.stringify({
      subscription: {
        topupTotal: 1000000,
        topupBalance: 750000,
        usage: { percentUsed: 20, resetsAt: resetEpochSec },
      },
    })}`,
  ].join('\n');

  const res = parseMuseSubscriptionRsc(rscPayload);
  assert(res && typeof res === 'object', 'Expected parsed subscription object');
  assert.strictEqual(res.quotaPct, '可用 75%');
  assert.strictEqual(res.topupBalance, 750000);
  assert.strictEqual(res.topupTotal, 1000000);
  assert.strictEqual(res.resetsAt, resetEpochSec);
  assert(res.remainText.includes('75万') || res.remainText.includes('750'), `Unexpected remainText: ${res.remainText}`);
  assert(res.resetText.length > 0, 'Expected non-empty resetText');
});

test('parseMuseSubscriptionRsc handles deeply nested subscription without topup (percentUsed only)', () => {
  const payload = `1f:${JSON.stringify({
    data: {
      viewer: {
        billing: {
          subscription: {
            usage: { percent_used: 40, resets_at: 1767312000 },
          },
        },
      },
    },
  })}`;
  const res = parseMuseSubscriptionRsc(payload);
  assert(res && typeof res === 'object', 'Expected parsed nested subscription');
  assert.strictEqual(res.quotaPct, '可用 60%');
  assert.strictEqual(res.freeUsed, 40);
  assert.strictEqual(res.resetsAt, 1767312000);
});

test('parseMuseSubscriptionRsc returns null for empty or non-subscription text', () => {
  assert.strictEqual(parseMuseSubscriptionRsc(''), null);
  assert.strictEqual(parseMuseSubscriptionRsc('hello world'), null);
  assert.strictEqual(parseMuseSubscriptionRsc('1:{"unrelated":true}'), null);
});

// ============================================================
// 6. Packaging Config & Required Project Deliverables
// ============================================================
section('6. Packaging Config & Deliverables');
test('package.json has valid electron-builder build config, scripts, and updater deps', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert(pkg.scripts && pkg.scripts.start, 'Missing scripts.start');
  assert(pkg.scripts && pkg.scripts.test, 'Missing scripts.test');
  assert(pkg.scripts && pkg.scripts['pack:dir'], 'Missing scripts.pack:dir');
  assert(pkg.scripts && pkg.scripts['dist:win'], 'Missing scripts.dist:win');
  assert(pkg.devDependencies && pkg.devDependencies['electron-builder'], 'Missing devDependency electron-builder');
  assert(pkg.dependencies && pkg.dependencies['electron-updater'], 'Missing dependency electron-updater');
  assert(pkg.build && pkg.build.appId === 'com.aihub.musehub', 'Invalid build.appId');
  assert(pkg.build && pkg.build.productName === 'AIHUB', 'Invalid build.productName');
  assert(pkg.build.directories && pkg.build.directories.output === 'dist-installer', 'Invalid build.directories.output');
  assert(pkg.build.win && Array.isArray(pkg.build.win.target), 'Missing build.win.target');
  assert(pkg.build.nsis && pkg.build.nsis.oneClick === false, 'Invalid build.nsis config');
});

for (const relPath of ['一键打包安装包.bat', '使用说明书.md', 'README.md', 'DESIGN.md', 'design/tokens.json']) {
  test(`Deliverable exists and is non-empty: ${relPath}`, () => {
    const full = path.join(ROOT, relPath);
    assert(fs.existsSync(full), `Missing file: ${relPath}`);
    const stat = fs.statSync(full);
    assert(stat.size > 50, `File is unexpectedly small (${stat.size} bytes): ${relPath}`);
  });
}

test('Popout native window template exists: renderer/popout-account.html', () => {
  const full = path.join(ROOT, 'renderer', 'popout-account.html');
  assert(fs.existsSync(full), 'Missing file: renderer/popout-account.html');
  const stat = fs.statSync(full);
  assert(stat.size > 200, `renderer/popout-account.html is unexpectedly small (${stat.size} bytes)`);
});

test('electron/main.js exposes muse:save-media-from-webview and window:popout-account IPC handlers', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert(
    mainSrc.includes('muse:save-media-from-webview'),
    "electron/main.js missing IPC handler 'muse:save-media-from-webview'"
  );
  assert(
    mainSrc.includes('window:popout-account'),
    "electron/main.js missing IPC handler 'window:popout-account'"
  );
  assert(
    mainSrc.includes('proxypool:probe-exit-ips'),
    "electron/main.js missing IPC handler 'proxypool:probe-exit-ips'"
  );
  assert(
    mainSrc.includes('buildResolvedPoolNodes') && mainSrc.includes('fisherYatesShuffle'),
    'electron/main.js missing fixed-slot buildResolvedPoolNodes or fisherYatesShuffle anti-collision allocator'
  );
});

test('Secondary modal window manager & drag-region hit-test shield are wired', () => {
  const html = fs.readFileSync(path.join(ROOT, 'renderer', 'index.html'), 'utf8');
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'styles.css'), 'utf8');
  assert(html.includes('./modal-window-manager.js'), 'index.html must load modal-window-manager.js');
  assert(css.includes('z-index: 90;') && css.includes('-webkit-app-region: no-drag !important;'), 'styles.css must keep popout drag bar below secondary modals');
  assert(css.includes('z-index: 2147483000 !important;'), '.toast must have highest z-index above all modals');
  assert(css.includes('z-index: 38 !important;'), '#floatingDock z-index must stay below menus, settings & modals');
});

test('OAuth popup window handler inherits webview account session & proxy', () => {
  const mainSrc = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  assert(
    mainSrc.includes('overrideBrowserWindowOptions') && mainSrc.includes('session: contents.session'),
    'electron/main.js setWindowOpenHandler must pass overrideBrowserWindowOptions.webPreferences.session = contents.session'
  );
});

test('ConfigStore preserves custom platform on addAccount/batchAdd & preserves fingerprint seed + timezone on updateAccount', () => {
  const { ConfigStore } = require(path.join(ROOT, 'electron', 'store.js'));
  withTempDir((dir) => {
    const st = new ConfigStore(dir);
    try {
      const { platform: gPlat } = st.addCustomPlatform({
        name: '谷歌',
        defaultUrl: 'https://www.google.com',
        icon: 'G',
        autoCreateAccount: false,
      });
      const created = st.addAccount({
        platform: gPlat.id,
        name: 'Google-Main',
        url: 'https://www.google.com',
        fingerprint: { timezone: 'America/New_York' },
      });
      assert.strictEqual(created.platform, gPlat.id, 'addAccount must preserve custom platform ID');
      assert.strictEqual(created.fingerprint.timezone, 'America/New_York', 'Initial timezone must be America/New_York');
      const origSeed = created.fingerprint.seed;
      const origUa = created.fingerprint.userAgent;
      assert(typeof origSeed === 'number' && origSeed > 0, 'Expected numeric fingerprint seed');

      // Duplicate account name must be rejected to prevent accidental multi-click duplicates
      assert.throws(() => {
        st.addAccount({ platform: gPlat.id, name: 'Google-Main', url: 'https://www.google.com' });
      }, /已存在/);

      // Partial fingerprint update (modal save with only toggles + timezone) must NOT wipe seed/UA or reset timezone
      const updated1 = st.updateAccount(created.id, {
        fingerprint: { enabled: true, webrtcBlock: true, timezone: 'America/Los_Angeles' },
      });
      assert.strictEqual(updated1.fingerprint.seed, origSeed, 'updateAccount must preserve fingerprint.seed');
      assert.strictEqual(updated1.fingerprint.userAgent, origUa, 'updateAccount must preserve fingerprint.userAgent');
      assert.strictEqual(updated1.fingerprint.timezone, 'America/Los_Angeles', 'updateAccount must persist America/Los_Angeles');

      // Non-preset IANA timezone (e.g. Geo-IP synced Asia/Seoul) must ALSO survive update & reload
      const updated2 = st.updateAccount(created.id, {
        fingerprint: { enabled: true, webrtcBlock: true, timezone: 'Asia/Seoul' },
      });
      assert.strictEqual(updated2.fingerprint.seed, origSeed);
      assert.strictEqual(updated2.fingerprint.timezone, 'Asia/Seoul');

      const batch = st.batchAddAccounts([{ platform: gPlat.id, name: 'Google-Batch-1' }]);
      assert.strictEqual(batch.accounts[0].platform, gPlat.id, 'batchAddAccounts must preserve custom platform ID');
    } finally {
      st.close();
    }
  });
});

// ============================================================
// Summary
// ============================================================
console.log(`\n========================================`);
console.log(`AIHUB Regression Suite: ${passed} passed, ${failed} failed (total ${passed + failed})`);
console.log(`========================================`);

if (failed > 0) {
  process.exit(1);
}
