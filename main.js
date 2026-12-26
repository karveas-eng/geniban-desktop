// Geniban — настольное приложение: окно с доской https://geniban.com/app
const { app, BrowserWindow, shell, Menu, session } = require('electron');
const path = require('path');

const HOME = 'https://geniban.com';
const START = HOME + '/app';
const isOurs = (u) => { try { const h = new URL(u).hostname; return h === 'geniban.com' || h.endsWith('.geniban.com'); } catch { return false; } };
const isExternalAuth = (u) => { try { return new URL(u).pathname.startsWith('/api/auth/google'); } catch { return false; } };

let win;
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });

function createWindow() {
  win = new BrowserWindow({
    width: 1400, height: 900, minWidth: 380, minHeight: 500,
    title: 'Geniban', backgroundColor: '#F7F5F1',
    icon: path.join(__dirname, 'build', 'icon.png'),
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true, spellcheck: true },
  });
  win.loadURL(START);

  // Чужие ссылки (оплата, статьи, GitHub и т.п.) и вход через Google — в браузере по умолчанию
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isOurs(url) && !isExternalAuth(url)) return { action: 'allow' };
    shell.openExternal(url); return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if ((!isOurs(url) && !url.startsWith('file:')) || isExternalAuth(url)) {
      e.preventDefault(); shell.openExternal(url);
    }
  });
  win.webContents.on('will-redirect', (e, url) => {
    if (!isOurs(url) && !url.startsWith('file:')) {
      e.preventDefault(); shell.openExternal(url);
    }
  });
  // Нет интернета — понятная страница с кнопкой «Повторить»
  win.webContents.on('did-fail-load', (_e, code, _d, url, isMain) => {
    if (isMain && code !== -3) win.loadFile(path.join(__dirname, 'offline.html'), { query: { u: url || START } });
  });
}

const menu = [
  ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
  { label: 'Файл', submenu: [process.platform === 'darwin' ? { role: 'close' } : { role: 'quit', label: 'Выход' }] },
  { role: 'editMenu', label: 'Правка' },
  { label: 'Вид', submenu: [
    { label: 'Доска', accelerator: 'CmdOrCtrl+Shift+H', click: () => win && win.loadURL(START) },
    { role: 'reload', label: 'Обновить' }, { role: 'forceReload', label: 'Обновить полностью' },
    { type: 'separator' }, { role: 'resetZoom', label: 'Обычный масштаб' }, { role: 'zoomIn', label: 'Крупнее' }, { role: 'zoomOut', label: 'Мельче' },
    { type: 'separator' }, { role: 'togglefullscreen', label: 'Во весь экран' } ] },
  { role: 'windowMenu', label: 'Окно' },
  { label: 'Справка', submenu: [{ label: 'Сайт geniban.com', click: () => shell.openExternal(HOME + '/?home') }] },
];

app.whenReady().then(() => {
  // Микрофон (голосовой ввод) и уведомления — только для geniban.com
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb, details) => {
    const ok = ['media', 'notifications', 'clipboard-sanitized-write', 'fullscreen'].includes(perm);
    cb(ok && isOurs(details.requestingUrl || wc.getURL()));
  });
  Menu.setApplicationMenu(Menu.buildFromTemplate(menu));
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
