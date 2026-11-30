// BrowserWindow reads native-overlay options at construction. Persist the next-launch choice separately from theme.
import { readFileSync, writeFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { isDesktopFrame } from './desktop-boundary.mjs';

function overlayColor(value) {
    if (typeof value !== 'string') return null;
    if (/^#[\da-f]{6}$/i.test(value)) return value;
    if (/^#[\da-f]{3}$/i.test(value)) return '#' + [...value.slice(1)].map(digit => digit + digit).join('');
    return null;
}

export function createWindowFrame(profile, platform = process.platform) {
    const file = path.join(profile, 'window-frame.json');
    let systemButtons = false;
    if (platform === 'win32') {
        try { systemButtons = JSON.parse(readFileSync(file, 'utf8')).systemButtons === true; } catch {}
    }
    const mode = platform === 'darwin' ? 'mac' : systemButtons ? 'overlay' : 'glass';
    const options = mode === 'overlay'
        ? { titleBarStyle: 'hidden', titleBarOverlay: { color: '#205a45', symbolColor: '#ffffff', height: 36 } }
        : mode === 'mac' ? { titleBarStyle: 'hiddenInset' } : { frame: false };

    const attached = new Map(); // webContents -> { win, page }
    let registeredIpc = null;

    function attach(win, ipc, page) {
        const stateFor = target => ({
            mode,
            maximized: target.isMaximized(),
            canChooseSystemButtons: platform === 'win32',
            systemButtons
        });
        const handlers = {
            state(target) {
                return stateFor(target);
            },
            action(target, action) {
                if (mode !== 'glass') return;
                if (action === 'minimize') target.minimize();
                if (action === 'maximize') {
                    if (target.isMaximized()) target.unmaximize();
                    else target.maximize();
                }
                if (action === 'close') target.close();
            },
            system(_target, enabled) {
                if (platform !== 'win32' || typeof enabled !== 'boolean') throw new Error('Unsupported window control setting');
                const temp = file + '.' + process.pid + '.tmp';
                writeFileSync(temp, JSON.stringify({ systemButtons: enabled }));
                renameSync(temp, file);
                systemButtons = enabled;
                for (const entry of attached.values()) {
                    if (!entry.win.isDestroyed()) entry.win.webContents.send('asscrack:frame-changed', stateFor(entry.win));
                }
                return stateFor(_target);
            },
            colors(target, frameColor, ink) {
                const color = overlayColor(frameColor);
                const symbolColor = overlayColor(ink);
                if (mode === 'overlay' && color && symbolColor) {
                    target.setTitleBarOverlay({ color, symbolColor, height: 36 });
                }
            }
        };
        const contents = win.webContents;
        attached.set(contents, { win, page });
        if (registeredIpc !== ipc) {
            registeredIpc = ipc;
            for (const [key, handle] of Object.entries(handlers)) {
                ipc.handle('asscrack:frame-' + key, (event, ...args) => {
                    const entry = attached.get(event.sender);
                    if (!entry || !isDesktopFrame(entry.win, event.sender, event.senderFrame, entry.page)) {
                        throw new Error('Unknown window');
                    }
                    return handle(entry.win, ...args);
                });
            }
        }
        const reportState = () => {
            if (!win.isDestroyed() && !contents.isDestroyed()) contents.send('asscrack:frame-changed', stateFor(win));
        };
        win.on('maximize', reportState);
        win.on('unmaximize', reportState);
        win.once('closed', () => {
            attached.delete(contents);
            if (attached.size === 0 && registeredIpc === ipc) {
                for (const key of Object.keys(handlers)) ipc.removeHandler('asscrack:frame-' + key);
                registeredIpc = null;
            }
        });
    }
    return { options, attach };
}
