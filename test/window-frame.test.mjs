import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createWindowFrame } from '../src/application/window-frame.mjs';

const PAGE = 'file:///asscrack/index.html';

function attach(frame) {
    const calls = [], handlers = new Map();
    const win = new EventEmitter();
    let maximized = false;
    Object.assign(win, {
        webContents: { mainFrame: { url: PAGE }, isDestroyed: () => false, send: (_channel, data) => calls.push(data.maximized) },
        isDestroyed: () => false,
        isMaximized: () => maximized,
        maximize() { maximized = true; win.emit('maximize'); },
        unmaximize() { maximized = false; win.emit('unmaximize'); },
        minimize: () => calls.push('minimize'),
        close: () => calls.push('close'),
        setTitleBarOverlay: paint => calls.push(paint)
    });
    frame.attach(win, {
        handle(name, fn) { handlers.set(name, fn); },
        removeHandler(name) { handlers.delete(name); }
    }, PAGE);
    return {
        calls, handlers, win,
        action(name, ...args) {
            return handlers.get('asscrack:frame-' + name)({ sender: win.webContents, senderFrame: win.webContents.mainFrame }, ...args);
        }
    };
}

test('Windows frame forwards genuine window actions and remembers the native overlay for the next launch', async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'frame-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const glass = createWindowFrame(dir, 'win32');
    assert.deepEqual(glass.options, { frame: false });
    const ui = attach(glass);
    ui.action('action', 'maximize');
    ui.action('action', 'maximize');
    ui.action('action', 'minimize');
    ui.action('action', 'close');
    assert.deepEqual(ui.calls, [true, false, 'minimize', 'close']);
    assert.throws(() => ui.handlers.get('asscrack:frame-action')({sender: ui.win.webContents, senderFrame: {}}, 'close'));
    assert.equal(ui.action('system', true).mode, 'glass');
    ui.win.emit('closed');
    assert.equal(ui.handlers.size, 0);

    const overlay = createWindowFrame(dir, 'win32');
    assert.equal(overlay.options.titleBarStyle, 'hidden');
    assert.ok(overlay.options.titleBarOverlay);
    const native = attach(overlay);
    native.action('colors', '#253847', '#fff');
    native.action('colors', 'invalid', '#ffffff');
    assert.deepEqual(native.calls, [{ color: '#253847', symbolColor: '#ffffff', height: 36 }]);
    native.action('system', false);
    assert.deepEqual(createWindowFrame(dir, 'win32').options, glass.options);
    assert.equal(attach(createWindowFrame(dir, 'linux')).action('state').canChooseSystemButtons, false);
});

test('windowFrame supports multiple attached windows and removes IPC handlers only when the last closes', async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'frame-multi-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const frame = createWindowFrame(dir, 'win32');
    const handlers = new Map();
    const ipc = {
        handle(name, fn) { handlers.set(name, fn); },
        removeHandler(name) { handlers.delete(name); }
    };
    function makeWin(page) {
        const calls = [];
        const win = new EventEmitter();
        Object.assign(win, {
            webContents: { mainFrame: { url: page }, isDestroyed: () => false, send: () => {} },
            isDestroyed: () => false,
            isMaximized: () => false,
            minimize: () => calls.push('minimize'),
            close: () => calls.push('close')
        });
        frame.attach(win, ipc, page);
        return { win, calls };
    }
    const w1 = makeWin('file:///asscrack/index.html');
    const w2 = makeWin('file:///asscrack/wordle-window.html');
    handlers.get('asscrack:frame-action')({ sender: w2.win.webContents, senderFrame: w2.win.webContents.mainFrame }, 'close');
    assert.deepEqual(w1.calls, []);
    assert.deepEqual(w2.calls, ['close']);
    w1.win.emit('closed');
    assert.ok(handlers.size > 0, 'handlers stay registered while second window is open');
    w2.win.emit('closed');
    assert.equal(handlers.size, 0, 'handlers are removed after last window closes');
});

test('windowFrame closed handler does not touch win.webContents after the window is destroyed', async t => {
    const dir = await mkdtemp(path.join(tmpdir(), 'frame-destroyed-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const frame = createWindowFrame(dir, 'win32');
    const handlers = new Map();
    const ipc = {
        handle(name, fn) { handlers.set(name, fn); },
        removeHandler(name) { handlers.delete(name); }
    };
    let destroyed = false;
    const contents = { mainFrame: { url: PAGE }, isDestroyed: () => destroyed, send: () => {} };
    const win = new EventEmitter();
    Object.defineProperty(win, 'webContents', {
        get() {
            if (destroyed) throw new TypeError('Object has been destroyed');
            return contents;
        }
    });
    win.isDestroyed = () => destroyed;
    win.isMaximized = () => false;
    frame.attach(win, ipc, PAGE);
    assert.ok(handlers.size > 0);
    destroyed = true;
    assert.doesNotThrow(() => win.emit('closed'));
    assert.equal(handlers.size, 0);
});
