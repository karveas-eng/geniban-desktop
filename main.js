// Geniban — настольное приложение: окно с доской https://geniban.com/app
const { app, BrowserWindow, shell, Menu, session } = require('electron');
const crypto = require('crypto');
const http = require('http');
const path = require('path');
const { createUpdater } = require('./updater');

const HOME = 'https://geniban.com';
const START = HOME + '/app';
const isOurs = (u) => { try { const h = new URL(u).hostname; return h === 'geniban.com' || h.endsWith('.geniban.com'); } catch { return false; } };
const isGoogleAuthStart = (u) => { try { return isOurs(u) && new URL(u).pathname === '/api/auth/google'; } catch { return false; } };

let win;
const updater = createUpdater({ getWindow: () => win });
let authServer = null;
let authTimer = null;

// Вход через Google по RFC 8252: приложение слушает 127.0.0.1, и сайт возвращает браузер сюда
// с одноразовым кодом. Код попадает только на этот компьютер — чужая ссылка на вход бесполезна.
function stopDesktopAuth() {
  if (authTimer) { clearTimeout(authTimer); authTimer = null; }
  if (authServer) { try { authServer.close(); } catch {} authServer = null; }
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
  stopDesktopAuth();
  let target;
  try { target = new URL(rawUrl, HOME); } catch { target = new URL('/api/auth/google', HOME); }
  if (!isOurs(target.toString())) target = new URL('/api/auth/google', HOME);
  target.searchParams.delete('desktop_ticket');
  const origin = target.origin;
  const nonce = crypto.randomBytes(32).toString('hex');

  const server = http.createServer((req, res) => {
    let u;
    try { u = new URL(req.url, 'http://127.0.0.1'); } catch { res.writeHead(400); return res.end(); }
    if (req.method !== 'GET' || u.pathname !== '/geniban-auth') { res.writeHead(404); return res.end(); }
    const got = String(u.searchParams.get('nonce') || '');
    const ok = got.length === nonce.length && crypto.timingSafeEqual(Buffer.from(got), Buffer.from(nonce));
    if (!ok) { res.writeHead(403); return res.end(); }
    const code = String(u.searchParams.get('code') || '');
    const error = String(u.searchParams.get('error') || '');
    const status = /^[0-9a-f]{64}$/.test(code) ? 'ok' : (error === 'google_cancelled' ? 'cancelled' : 'error');
    res.writeHead(302, { Location: `${origin}/api/auth/desktop-done?status=${status}`, 'Cache-Control': 'no-store' });
    res.end();
    stopDesktopAuth();
    if (!win || win.isDestroyed()) return;
    focusAppWindow();
    if (status === 'ok') win.loadURL(`${origin}/api/auth/desktop-exchange?code=${code}`);
    else win.loadURL(`${origin}/auth?mode=login&err=${encodeURIComponent(/^[a-z_]{1,40}$/.test(error) ? error : 'google_failed')}`);
  });
  server.on('error', () => { stopDesktopAuth(); });
  server.listen(0, '127.0.0.1', () => {
    if (authServer !== server) return;
    target.searchParams.set('desktop_port', String(server.address().port));
    target.searchParams.set('desktop_nonce', nonce);
    shell.openExternal(target.toString());
  });
  authServer = server;
  authTimer = setTimeout(stopDesktopAuth, 10 * 60 * 1000);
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
  win.on('closed', () => { stopDesktopAuth(); win = null; });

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
    try { if (isOurs(url) && new URL(url).pathname.startsWith('/app')) stopDesktopAuth(); } catch {}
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
