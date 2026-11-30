// Dedicated Daily Wordle window (wordle-window.html). One window at most: a second open focuses it.
// Saves its size and position in wordle-window.json of the profile.
import path from 'node:path';
import { appPage } from './app-scheme.mjs';
import { isDesktopFrame, lockDesktopNavigation } from './desktop-boundary.mjs';
import { fitWindowBounds, readWindowBounds, saveWindowBounds } from './window-bounds.mjs';

export const WORDLE_WINDOW_FILE = 'wordle-window.json';
export const WORDLE_WINDOW_MIN = Object.freeze({ width: 380, height: 560 });
export const WORDLE_WINDOW_DEFAULT = Object.freeze({ width: 680, height: 620 });

export function attachWordlePopout({
    BrowserWindow,
    ipc,
    screen,
    profile,
    assets,
    getState,
    guess,
    markShared,
    copyText,
    shareToChat,
    icon,
    windowFrame = null,
    nearBounds = () => null,
    warn = () => {}
}) {
    const page = appPage('wordle-window.html');
    let win = null;

    const fromWindow = event => Boolean(win) && isDesktopFrame(win, event.sender, event.senderFrame, page);
    function post(channel, data) {
        if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return;
        const contents = win.webContents;
        if (isDesktopFrame(win, contents, contents.mainFrame, page)) contents.send(channel, data);
    }

    function startBounds() {
        const saved = readWindowBounds(profile, WORDLE_WINDOW_FILE);
        const near = nearBounds();
        const display = saved ? screen.getDisplayMatching(saved) : near ? screen.getDisplayMatching(near) : screen.getPrimaryDisplay();
        return fitWindowBounds(saved, display.workArea, WORDLE_WINDOW_MIN, WORDLE_WINDOW_DEFAULT);
    }

    function saveBounds(target) {
        try {
            saveWindowBounds(profile, { ...target.getNormalBounds(), maximized: target.isMaximized?.() === true }, WORDLE_WINDOW_FILE);
        } catch (err) {
            warn('Wordle window bounds not saved: ' + (err?.message ?? err));
        }
    }

    function open() {
        if (win && !win.isDestroyed()) {
            if (win.isMinimized?.()) win.restore();
            win.show();
            win.focus();
            return true;
        }
        const bounds = startBounds();
        const wf = typeof windowFrame === 'function' ? windowFrame() : windowFrame;
        const created = new BrowserWindow({
            x: bounds.x,
            y: bounds.y,
            width: bounds.width,
            height: bounds.height,
            minWidth: WORDLE_WINDOW_MIN.width,
            minHeight: WORDLE_WINDOW_MIN.height,
            title: 'Daily Wordle – ASSCRACK',
            show: false,
            autoHideMenuBar: true,
            ...(icon ? { icon } : {}),
            ...(wf?.options ?? {}),
            webPreferences: {
                preload: path.join(assets, 'wordle-window-preload.cjs'),
                nodeIntegration: false,
                sandbox: true,
                contextIsolation: true
            }
        });
        created.removeMenu?.();
        lockDesktopNavigation(created.webContents);
        wf?.attach(created, ipc, page);
        win = created;
        created.on('page-title-updated', event => event.preventDefault());
        created.once('ready-to-show', () => {
            if (created.isDestroyed()) return;
            if (bounds.maximized) created.maximize();
            created.show();
        });
        created.on('close', () => saveBounds(created));
        created.once('closed', () => { if (win === created) win = null; });
        created.loadURL(page).catch(err => {
            if (!created.isDestroyed()) {
                warn('Wordle window could not open: ' + err.message);
                created.close();
            }
        });
        return true;
    }

    const need = event => { if (!fromWindow(event)) throw new Error('Unknown wordle window'); };
    const handlers = {
        'asscrack:wordle-window-state': event => (fromWindow(event) ? getState() : null),
        'asscrack:wordle-window-guess': (event, word) => { need(event); return guess(typeof word === 'string' ? word : ''); },
        'asscrack:wordle-window-shared': event => { need(event); return markShared(); },
        'asscrack:wordle-window-copy': (event, text) => { need(event); return copyText(String(text ?? '')); },
        'asscrack:wordle-window-share': event => { need(event); return shareToChat(); }
    };
    for (const [channel, handler] of Object.entries(handlers)) ipc.handle(channel, handler);

    return {
        open,
        isOpen: () => Boolean(win && !win.isDestroyed()),
        view: data => post('asscrack:wordle-window-changed', data),
        close() { if (win && !win.isDestroyed()) win.close(); }
    };
}
