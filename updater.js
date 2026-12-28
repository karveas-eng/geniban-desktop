// Проверка и установка обновлений Geniban для Windows, macOS и Linux
// Windows (NSIS) и Linux (AppImage) — автообновление через electron-updater с согласия пользователя.
// macOS (DMG без подписи Apple) и Linux (.deb) — проверка через GitHub Releases и скачивание с согласия пользователя.
const { app, dialog, shell, net } = require('electron');
const fs = require('fs');
const path = require('path');

const REPO_OWNER = 'karveas-eng';
const REPO_NAME = 'geniban-desktop';
const RELEASES_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/releases/latest`;
const RELEASES_PAGE = `https://github.com/${REPO_OWNER}/${REPO_NAME}/releases/latest`;

const INITIAL_DELAY_MS = 10 * 1000;
const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;

function parseVersion(v) {
  const clean = String(v || '').trim().replace(/^v/i, '').split('-')[0];
  return clean.split('.').map((n) => parseInt(n, 10) || 0);
}

function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

function getStatePath() {
  return path.join(app.getPath('userData'), 'updater-state.json');
}

function loadState() {
  try {
    const raw = fs.readFileSync(getStatePath(), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      autoCheck: parsed.autoCheck !== false,
      skippedVersion: typeof parsed.skippedVersion === 'string' ? parsed.skippedVersion : null,
    };
  } catch {
    return { autoCheck: true, skippedVersion: null };
  }
}

function saveState(state) {
  try {
    fs.writeFileSync(getStatePath(), JSON.stringify(state, null, 2), 'utf8');
  } catch {
    // не критично
  }
}

function canUseNativeUpdater() {
  if (!app.isPackaged) return false;
  if (process.platform === 'win32') return true;
  if (process.platform === 'linux' && Boolean(process.env.APPIMAGE)) return true;
  return false;
}

function getPlatformDownloadInfo(assets) {
  const list = Array.isArray(assets) ? assets : [];
  const findByExt = (ext) => list.find((a) => a && typeof a.name === 'string' && a.name.toLowerCase().endsWith(ext));

  if (process.platform === 'darwin') {
    const asset = findByExt('.dmg');
    return {
      label: 'macOS',
      url: asset?.browser_download_url || `${RELEASES_PAGE}/download/Geniban-Mac.dmg`,
    };
  }
  if (process.platform === 'win32') {
    const asset = findByExt('.exe');
    return {
      label: 'Windows',
      url: asset?.browser_download_url || `${RELEASES_PAGE}/download/Geniban-Setup-Windows.exe`,
    };
  }
  if (process.env.APPIMAGE) {
    const asset = findByExt('.appimage');
    return {
      label: 'Linux (AppImage)',
      url: asset?.browser_download_url || `${RELEASES_PAGE}/download/Geniban-Linux.AppImage`,
    };
  }
  const asset = findByExt('.deb');
  return {
    label: 'Linux (.deb)',
    url: asset?.browser_download_url || `${RELEASES_PAGE}/download/Geniban-Linux.deb`,
  };
}

function createUpdater({ getWindow }) {
  let state = loadState();
  let checking = false;
  let downloading = false;
  let manualCheck = false;
  let installing = false;
  let initialTimer = null;
  let intervalTimer = null;
  let nativeUpdater = null;

  function parentWin() {
    const w = typeof getWindow === 'function' ? getWindow() : null;
    return w && !w.isDestroyed() ? w : undefined;
  }

  function setProgress(fraction) {
    const w = parentWin();
    if (w) w.setProgressBar(fraction);
  }

  function showDialog(options) {
    const w = parentWin();
    return w ? dialog.showMessageBox(w, options) : dialog.showMessageBox(options);
  }

  function initNativeUpdater() {
    if (nativeUpdater || !canUseNativeUpdater()) return nativeUpdater;
    const { autoUpdater } = require('electron-updater');
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;

    autoUpdater.on('update-available', async (info) => {
      const isManual = manualCheck;
      checking = false;
      manualCheck = false;
      const version = String(info?.version || '').replace(/^v/i, '');
      if (!isManual && (!state.autoCheck || state.skippedVersion === version)) return;

      const buttons = isManual
        ? ['Скачать и установить', 'Позже']
        : ['Скачать и установить', 'Позже', 'Пропустить эту версию'];

      const { response } = await showDialog({
        type: 'info',
        title: 'Доступно обновление Geniban',
        message: `Вышла новая версия Geniban ${version}`,
        detail: `Сейчас установлена версия ${app.getVersion()}.\n\nСкачать и установить обновление?`,
        buttons,
        defaultId: 0,
        cancelId: 1,
      });

      if (response === 0) {
        downloading = true;
        setProgress(0.01);
        try {
          await autoUpdater.downloadUpdate();
        } catch (err) {
          downloading = false;
          setProgress(-1);
          await showDialog({
            type: 'error',
            title: 'Ошибка загрузки обновления',
            message: 'Не удалось скачать обновление.',
            detail: 'Вы можете скачать новую версию вручную на странице релизов.',
            buttons: ['Открыть страницу загрузки', 'Закрыть'],
            defaultId: 0,
            cancelId: 1,
          }).then(({ response: r }) => { if (r === 0) shell.openExternal(RELEASES_PAGE); });
        }
      } else if (!isManual && response === 2) {
        state = { ...state, skippedVersion: version };
        saveState(state);
      }
    });

    autoUpdater.on('update-not-available', async () => {
      const isManual = manualCheck;
      checking = false;
      manualCheck = false;
      if (!isManual) return;
      await showDialog({
        type: 'info',
        title: 'Обновлений нет',
        message: `У вас установлена последняя версия Geniban (${app.getVersion()}).`,
        buttons: ['ОК'],
      });
    });

    autoUpdater.on('download-progress', (progress) => {
      if (typeof progress?.percent === 'number') {
        setProgress(Math.max(0.01, Math.min(1, progress.percent / 100)));
      }
    });

    autoUpdater.on('update-downloaded', async (info) => {
      downloading = false;
      setProgress(-1);
      const version = String(info?.version || '').replace(/^v/i, '');
      const { response } = await showDialog({
        type: 'info',
        title: 'Обновление готово к установке',
        message: `Обновление Geniban ${version} загружено`,
        detail: 'Перезапустить приложение сейчас, чтобы установить обновление?',
        buttons: ['Перезапустить и установить', 'Позже'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) {
        installing = true;
        autoUpdater.quitAndInstall(false, true);
      }
    });

    autoUpdater.on('error', async () => {
      const isManual = manualCheck;
      const installFailed = installing;
      installing = false;
      checking = false;
      downloading = false;
      manualCheck = false;
      setProgress(-1);
      if (!isManual && !installFailed) return;
      const { response } = await showDialog({
        type: 'error',
        title: installFailed ? 'Ошибка установки' : 'Не удалось проверить обновления',
        message: installFailed ? 'Не удалось установить обновление Geniban.' : 'Ошибка при проверке обновлений.',
        detail: 'Проверьте подключение к интернету или скачайте последнюю версию на сайте.',
        buttons: ['Открыть страницу загрузки', 'Закрыть'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) shell.openExternal(RELEASES_PAGE);
    });

    nativeUpdater = autoUpdater;
    return nativeUpdater;
  }

  async function checkViaGitHub() {
    try {
      const res = await net.fetch(RELEASES_API, {
        headers: {
          Accept: 'application/vnd.github+json',
          'User-Agent': `Geniban-Desktop/${app.getVersion()}`,
        },
        cache: 'no-store',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const release = await res.json();
      const manual = manualCheck;
      if (!manual && !state.autoCheck) return;
      const latestVersion = String(release?.tag_name || '').replace(/^v/i, '');
      const currentVersion = app.getVersion();

      if (latestVersion && compareVersions(latestVersion, currentVersion) > 0) {
        if (!manual && state.skippedVersion && state.skippedVersion === latestVersion) return;

        const { label, url } = getPlatformDownloadInfo(release.assets);
        const buttons = manual
          ? ['Скачать обновление', 'Позже']
          : ['Скачать обновление', 'Позже', 'Пропустить эту версию'];

        const { response } = await showDialog({
          type: 'info',
          title: 'Доступно обновление Geniban',
          message: `Вышла новая версия Geniban ${latestVersion}`,
          detail: `Сейчас установлена версия ${currentVersion}.\n\nСкачать обновление для ${label}?`,
          buttons,
          defaultId: 0,
          cancelId: 1,
        });

        if (response === 0) {
          await shell.openExternal(url);
        } else if (!manual && response === 2) {
          state = { ...state, skippedVersion: latestVersion };
          saveState(state);
        }
      } else if (manual) {
        await showDialog({
          type: 'info',
          title: 'Обновлений нет',
          message: `У вас установлена последняя версия Geniban (${currentVersion}).`,
          buttons: ['ОК'],
        });
      }
    } catch {
      if (!manualCheck) return;
      const { response } = await showDialog({
        type: 'error',
        title: 'Не удалось проверить обновления',
        message: 'Не удалось получить информацию об обновлениях.',
        detail: 'Проверьте подключение к интернету или откройте страницу релизов вручную.',
        buttons: ['Открыть страницу загрузки', 'Закрыть'],
        defaultId: 0,
        cancelId: 1,
      });
      if (response === 0) shell.openExternal(RELEASES_PAGE);
    } finally {
      manualCheck = false;
      checking = false;
    }
  }

  async function checkForUpdates({ manual = false } = {}) {
    if (downloading) {
      if (manual) {
        await showDialog({
          type: 'info',
          title: 'Загрузка обновления',
          message: 'Обновление уже загружается.',
          detail: 'После завершения загрузки приложение предложит перезапуститься.',
          buttons: ['ОК'],
        });
      }
      return;
    }
    if (checking) {
      // При ручном запросе показать результат уже запущенной фоновой проверки.
      if (manual) manualCheck = true;
      return;
    }
    if (!manual && !state.autoCheck) return;
    checking = true;
    manualCheck = manual;

    if (canUseNativeUpdater()) {
      try {
        const updater = initNativeUpdater();
        if (await updater.checkForUpdates()) return;
      } catch {
        // Если событие error уже обработано, повторный диалог не нужен.
        if (!checking) return;
      }
      // Нативный механизм недоступен или не запустился.
    }
    await checkViaGitHub();
  }

  function stopAutoCheck() {
    if (initialTimer) { clearTimeout(initialTimer); initialTimer = null; }
    if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
  }

  function startAutoCheck() {
    stopAutoCheck();
    if (!state.autoCheck) return;
    initialTimer = setTimeout(() => {
      checkForUpdates({ manual: false });
      intervalTimer = setInterval(() => {
        checkForUpdates({ manual: false });
      }, CHECK_INTERVAL_MS);
    }, INITIAL_DELAY_MS);
  }

  function getAutoCheck() {
    return state.autoCheck;
  }

  function setAutoCheck(enabled) {
    state = { ...state, autoCheck: Boolean(enabled) };
    saveState(state);
    if (state.autoCheck) startAutoCheck();
    else stopAutoCheck();
  }

  return {
    checkForUpdates,
    startAutoCheck,
    stopAutoCheck,
    getAutoCheck,
    setAutoCheck,
  };
}

module.exports = { createUpdater, compareVersions };
