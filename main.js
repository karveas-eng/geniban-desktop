// Geniban — настольное приложение: окно с доской https://geniban.com/app
const { app, BrowserWindow, shell, Menu, session, net } = require('electron');
const crypto = require('crypto');
const path = require('path');
const { createUpdater } = require('./updater');

const HOME = 'https://geniban.com';
const START = HOME + '/app';
const isOurs = (u) => { try { const h = new URL(u).hostname; return h === 'geniban.com' || h.endsWith('.geniban.com'); } catch { return false; } };
const isGoogleAuthStart = (u) => { try { return isOurs(u) && new URL(u).pathname === '/api/auth/google'; } catch { return false; } };

let win;
let authPollTimer = null;
const updater = createUpdater({ getWindow: () => win });

function stopDesktopAuthPoll() {
  if (authPollTimer) { clearInterval(authPollTimer); authPollTimer = null; }
}

function focusAppWindow() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  if (process.platform === 'darwin') {
    app.focus({ steal: true });
    win.focus();
  } else {
    win.setAlwaysOnTop(true);
    win.focus();
    setTimeout(() => { if (win && !win.isDestroyed()) win.setAlwaysOnTop(false); }, 250);
  }
}

function startDesktopGoogleAuth(rawUrl) {
  stopDesktopAuthPoll();
  let target;
  try { target = new URL(rawUrl, HOME); } catch { target = new URL('/api/auth/google', HOME); }
  const ticket = crypto.randomBytes(32).toString('hex');
  target.searchParams.set('desktop_ticket', ticket);
  shell.openExternal(target.toString());

  const origin = target.origin;
  const pollUrl = `${origin}/api/auth/desktop-poll?ticket=${ticket}`;
  const deadline = Date.now() + 5 * 60 * 1000;
  let inFlight = false;

  authPollTimer = setInterval(async () => {
    if (!win || win.isDestroyed() || Date.now() > deadline) { stopDesktopAuthPoll(); return; }
    if (inFlight) return;
    inFlight = true;
    try {
      const res = await net.fetch(pollUrl, { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data) return;
      if (data.status === 'ready' && data.code) {
        stopDesktopAuthPoll();
        focusAppWindow();
        win.loadURL(`${origin}/api/auth/desktop-exchange?code=${encodeURIComponent(data.code)}`);
      } else if (data.status === 'error') {
        stopDesktopAuthPoll();
        focusAppWindow();
        win.loadURL(`${origin}/auth?mode=login&err=${encodeURIComponent(data.error || 'google_failed')}`);
      } else if (data.status === 'expired') {
        stopDesktopAuthPoll();
      }
    } catch {
      // временная сетевая ошибка — попробуем на следующем тике
    } finally {
      inFlight = false;
    }
  }, 1000);
}

if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => { focusAppWindow(); });

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 380, minHeight: 500,
    title: 'Geniban', backgroundColor: '#F7F5F1',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: true },
  });
  win.loadURL(START);
  win.on('closed', () => { stopDesktopAuthPoll(); win = null; });

  // Чужие ссылки (оплата, статьи, GitHub и т.п.) — в браузере; вход через Google — с возвратом в приложение
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isGoogleAuthStart(url)) { startDesktopGoogleAuth(url); return { action: 'deny' }; }
    if (isOurs(url)) return { action: 'allow' };
    shell.openExternal(url); return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (isGoogleAuthStart(url)) { e.preventDefault(); startDesktopGoogleAuth(url); return; }
    if (!isOurs(url) && !url.startsWith('file:')) {
      e.preventDefault(); shell.openExternal(url);
    }
  });
  win.webContents.on('will-redirect', (e, url) => {
    if (isGoogleAuthStart(url)) { e.preventDefault(); startDesktopGoogleAuth(url); return; }
    if (!isOurs(url) && !url.startsWith('file:')) {
      e.preventDefault(); shell.openExternal(url);
    }
  });
  win.webContents.on('did-navigate', (_e, url) => {
    try { if (isOurs(url) && new URL(url).pathname.startsWith('/app')) stopDesktopAuthPoll(); } catch {}
  });
  // Нет интернета — понятная страница с кнопкой «Повторить»
  win.webContents.on('did-fail-load', (_e, code, _d, url, isMain) => {
    if (isMain && code !== -3) win.loadFile(path.join(__dirname, 'offline.html'), { query: { u: url || START } });
  });
}

function buildMenu() {
  const checkUpdateItem = {
    label: 'Проверить обновления…',
    click: () => updater.checkForUpdates({ manual: true }),
  };
  const autoCheckItem = {
    label: 'Автоматически проверять обновления',
    type: 'checkbox',
    checked: updater.getAutoCheck(),
    click: (item) => updater.setAutoCheck(item.checked),
  };

  const template = [
    ...(process.platform === 'darwin' ? [{
      label: app.name,
      submenu: [
        { role: 'about', label: 'О программе Geniban' },
        checkUpdateItem,
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide', label: 'Скрыть Geniban' },
        { role: 'hideOthers', label: 'Скрыть остальные' },
        { role: 'unhide', label: 'Показать все' },
        { type: 'separator' },
        { role: 'quit', label: 'Завершить Geniban' },
      ],
    }] : []),
    { label: 'Файл', submenu: [process.platform === 'darwin' ? { role: 'close', label: 'Закрыть окно' } : { role: 'quit', label: 'Выход' }] },
    { role: 'editMenu', label: 'Правка' },
    { label: 'Вид', submenu: [
      { label: 'Доска', accelerator: 'CmdOrCtrl+Shift+H', click: () => win && win.loadURL(START) },
      { role: 'reload', label: 'Обновить' }, { role: 'forceReload', label: 'Обновить полностью' },
      { type: 'separator' }, { role: 'resetZoom', label: 'Обычный масштаб' }, { role: 'zoomIn', label: 'Крупнее' }, { role: 'zoomOut', label: 'Мельче' },
      { type: 'separator' }, { role: 'togglefullscreen', label: 'Во весь экран' } ] },
    { role: 'windowMenu', label: 'Окно' },
    { label: 'Справка', submenu: [
      checkUpdateItem,
      autoCheckItem,
      { type: 'separator' },
      { label: 'Сайт geniban.com', click: () => shell.openExternal(HOME + '/?home') },
      { label: `Версия ${app.getVersion()}`, enabled: false },
    ] },
  ];
  return Menu.buildFromTemplate(template);
}

app.whenReady().then(() => {
  // Микрофон (голосовой ввод) и уведомления — только для geniban.com
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
    const ok = ['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(perm);
    cb(ok && isOurs(details.requestingUrl || wc.getURL()));
  });
  Menu.setApplicationMenu(buildMenu());
  createWindow();
  updater.startAutoCheck();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('before-quit', () => { updater.stopAutoCheck(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
