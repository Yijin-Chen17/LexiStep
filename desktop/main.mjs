import { app, BrowserWindow, dialog, Menu, session, shell } from 'electron';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { startService } from './service.mjs';
import { verifyApp } from './smoke.mjs';

const smoke = process.argv.includes('--lexistep-smoke');
if (smoke) {
  const dir = mkdtempSync(join(app.getPath('temp'), 'lexistep-smoke-'));
  app.setPath('userData', dir);
  app.setPath('sessionData', dir);
}
let main;
let service;
function showWindow() {
  if (!main || main.isDestroyed()) return;
  if (main.isMinimized()) main.restore();
  main.show();
  main.focus();
}

function configureSession({ origin, secret }) {
  const profile = session.defaultSession;
  // Keep the per-launch access key in the main process. Never forward it
  // to pronunciation services or other origins.
  profile.webRequest.onBeforeSendHeaders({ urls: ['http://127.0.0.1/*'] }, (details, done) => {
    const headers = details.requestHeaders;
    if (new URL(details.url).origin === origin) headers['X-LexiStep-App'] = secret;
    done({ requestHeaders: headers });
  });
  const allowed = (contents, permission, url) => !!contents && contents === main?.webContents &&
    URL.parse(url)?.origin === origin && ['media', 'fullscreen', 'clipboard-sanitized-write'].includes(permission);
  profile.setPermissionCheckHandler((contents, permission, url, details) =>
    !!url && allowed(contents, permission, url) && details.mediaType !== 'video');
  profile.setPermissionRequestHandler((contents, permission, reply, details) => {
    reply(!!allowed(contents, permission, details.requestingUrl) &&
      (permission !== 'media' || (details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'audio')));
  });
}

async function openWindow() {
  const { origin } = service;
  main = new BrowserWindow({
    width: 1260, height: 840, minWidth: 380, minHeight: 500, show: false,
    title: 'LexiStep', backgroundColor: '#f2f0eb', autoHideMenuBar: true,
    webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true },
  });
  const contents = main.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    const target = URL.parse(url);
    if (target && ['https://creativecommons.org', 'https://commons.wikimedia.org'].includes(target.origin)) {
      void shell.openExternal(target.href);
    }
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (URL.parse(url)?.origin !== origin) event.preventDefault();
  });
  contents.on('will-prevent-unload', event => {
    const leave = dialog.showMessageBoxSync(main, {
      type: 'warning', buttons: ['留在此页', '离开'], defaultId: 0, cancelId: 0,
      message: '还有学习记录未保存，确定离开吗？',
    });
    if (leave === 1) event.preventDefault();
  });
  if (!smoke) main.once('ready-to-show', showWindow);
  main.on('closed', () => { main = undefined; });
  await main.loadURL(origin + '/');
  if (smoke) {
    await verifyApp(contents, origin);
    console.log('LexiStep desktop smoke OK', process.platform, process.arch);
    app.exit(0);
  }
}

function fail(error) {
  console.error(error);
  if (!smoke) dialog.showErrorBox('LexiStep 无法启动', error.message);
  app.exit(1);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
  app.on('will-quit', () => service?.close());
  app.whenReady().then(async () => {
    if (smoke) setTimeout(() => fail(new Error('Desktop smoke timeout')), 45000).unref();
    service = await startService(app.getPath('userData'), import.meta.dirname);
    configureSession(service);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []),
      { label: '文件', submenu: [{ role: 'close', label: '关闭窗口' }, { role: 'quit', label: '退出 LexiStep' }] },
      { role: 'editMenu', label: '编辑' },
      { label: '显示', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
      { label: '帮助', submenu: [
        { label: '打开本机数据目录', click: () => shell.openPath(app.getPath('userData')) },
        { label: '查看发布版本', click: () => shell.openExternal('https://github.com/Yijin-Chen17/LexiStep/releases') },
      ] },
    ]));
    app.on('activate', () => { if (main) showWindow(); else openWindow().catch(fail); });
    await openWindow();
  }).catch(fail);
}
