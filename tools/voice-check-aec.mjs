import { app, BrowserWindow, session } from 'electron';
import path from 'path';
import { fileURLToPath } from 'url';
const dir = path.dirname(fileURLToPath(import.meta.url));
app.whenReady().then(() => {
  session.defaultSession.setPermissionRequestHandler((_w, p, cb) => cb(p === 'media'));
  session.defaultSession.setPermissionCheckHandler(() => true);
  const w = new BrowserWindow({ show: false, webPreferences: { autoplayPolicy: 'no-user-gesture-required' } });
  w.webContents.on('console-message', d => {
    console.log(d.message);
    if (d.message.startsWith('DONE')) app.quit();
  });
  w.loadFile(path.join(dir, 'page.html'), { query: { cfg: process.env.AEC_CFG || '' } });
  setTimeout(() => { console.log('TIMEOUT'); app.quit(); }, 200000);
});
