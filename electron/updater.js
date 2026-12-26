const { app } = require('electron');

let initialized = false;
let autoUpdaterInstance = null;

function getCurrentVersion() {
  try {
    if (app && typeof app.getVersion === 'function') {
      return app.getVersion();
    }
  } catch {}
  try {
    return require('../package.json').version || '0.0.0';
  } catch {
    return '0.0.0';
  }
}

function loadAutoUpdater() {
  if (autoUpdaterInstance) return autoUpdaterInstance;
  try {
    const mod = require('electron-updater');
    autoUpdaterInstance = mod && mod.autoUpdater ? mod.autoUpdater : null;
  } catch {
    autoUpdaterInstance = null;
  }
  return autoUpdaterInstance;
}

function sendUpdaterEvent(mainWindow, channel, payload) {
  try {
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.webContents) {
      mainWindow.webContents.send(channel, payload);
    }
  } catch {}
}

function initAutoUpdater(mainWindow, ipcMain) {
  const isPackaged = Boolean(app && app.isPackaged);
  const currentVersion = getCurrentVersion();

  if (ipcMain && typeof ipcMain.handle === 'function') {
    if (typeof ipcMain.removeHandler === 'function') {
      try {
        ipcMain.removeHandler('app:check-updates');
      } catch {}
    }

    ipcMain.handle('app:check-updates', async () => {
      const version = getCurrentVersion();
      if (!isPackaged) {
        return {
          ok: true,
          packaged: false,
          currentVersion: version,
          message: `当前为开发未打包模式 (v${version})，自动更新已跳过。打包为安装包后即可自动检测新版本。`,
        };
      }

      const updater = loadAutoUpdater();
      if (!updater) {
        return {
          ok: false,
          packaged: true,
          currentVersion: version,
          message: '未加载 electron-updater 模块，无法检查更新。',
        };
      }

      try {
        const result = await updater.checkForUpdates();
        const latestVersion = result && result.updateInfo && result.updateInfo.version
          ? result.updateInfo.version
          : version;
        const hasUpdate = Boolean(latestVersion && latestVersion !== version);
        return {
          ok: true,
          packaged: true,
          currentVersion: version,
          latestVersion,
          updateAvailable: hasUpdate,
          message: hasUpdate
            ? `发现新版本 v${latestVersion}（当前 v${version}）`
            : `当前已是最新版本 (v${version})`,
        };
      } catch (err) {
        return {
          ok: false,
          packaged: true,
          currentVersion: version,
          message: `检查更新失败：${err && err.message ? err.message : String(err)}`,
        };
      }
    });
  }

  if (!isPackaged) {
    return {
      ok: true,
      packaged: false,
      currentVersion,
      message: '开发未打包模式，自动更新已跳过。',
    };
  }

  const updater = loadAutoUpdater();
  if (!updater) {
    return {
      ok: false,
      packaged: true,
      currentVersion,
      message: '未找到 electron-updater 模块。',
    };
  }

  if (!initialized) {
    initialized = true;
    updater.autoDownload = false;
    updater.autoInstallOnAppQuit = true;

    updater.on('checking-for-update', () => {
      sendUpdaterEvent(mainWindow, 'app:updater-status', { status: 'checking', currentVersion });
    });
    updater.on('update-available', (info) => {
      sendUpdaterEvent(mainWindow, 'app:updater-status', { status: 'available', info, currentVersion });
    });
    updater.on('update-not-available', (info) => {
      sendUpdaterEvent(mainWindow, 'app:updater-status', { status: 'up-to-date', info, currentVersion });
    });
    updater.on('error', (err) => {
      sendUpdaterEvent(mainWindow, 'app:updater-status', {
        status: 'error',
        message: err && err.message ? err.message : String(err),
        currentVersion,
      });
    });
  }

  return {
    ok: true,
    packaged: true,
    currentVersion,
    message: '自动更新模块已就绪。',
  };
}

module.exports = {
  initAutoUpdater,
};
