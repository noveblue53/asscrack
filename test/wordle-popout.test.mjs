// Dedicated Daily Wordle window (wordle-popout.mjs, wordle-window-preload.cjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';

const preloadSource = await readFile(new URL('../src/application/wordle-window-preload.cjs', import.meta.url), 'utf8');

test('wordle-popout opens one window, checks frames, pushes live views, saves bounds, and closes', async t => {
    const { attachWordlePopout, WORDLE_WINDOW_FILE } = await import('../src/application/wordle-popout.mjs');
    const profile = mkdtempSync(path.join(tmpdir(), 'ac-wordle-window-'));
    t.after(() => rmSync(profile, { recursive: true, force: true }));
    const area = { x: 0, y: 0, width: 1920, height: 1040 };
    const created = [];

    class Window extends EventEmitter {
        constructor(options) {
            super();
            this.options = options;
            this.sent = [];
            this.destroyed = false;
            this.webContents = Object.assign(new EventEmitter(), {
                mainFrame: { url: '' },
                isDestroyed: () => this.destroyed,
                send: (...args) => this.sent.push(args),
                setWindowOpenHandler() {}
            });
            created.push(this);
        }
        isDestroyed() { return this.destroyed; }
        isMinimized() { return false; }
        isMaximized() { return false; }
        show() { this.shown = true; }
        focus() { this.focused = (this.focused ?? 0) + 1; }
        removeMenu() {}
        async loadURL(url) { this.webContents.mainFrame.url = url; this.emit('ready-to-show'); }
        getNormalBounds() { return { x: 50, y: 70, width: 690, height: 550 }; }
        close() { this.emit('close'); this.destroyed = true; this.emit('closed'); }
    }

    const handlers = {};
    const ipc = { handle: (channel, fn) => { handlers[channel] = fn; } };
    const screen = { getDisplayMatching: () => ({ workArea: area }), getPrimaryDisplay: () => ({ workArea: area }) };
    const calls = [];
    const sample = { day: '2026-11-30', status: 'playing', guesses: [] };

    const popout = attachWordlePopout({
        BrowserWindow: Window,
        ipc,
        screen,
        profile,
        assets: profile,
        getState: () => sample,
        guess: word => { calls.push(['guess', word]); return { ...sample, guesses: [{ word, marks: 'bbbbb' }] }; },
        markShared: () => { calls.push(['shared']); return { ...sample, shared: true }; },
        copyText: text => { calls.push(['copy', text]); return true; },
        shareToChat: () => { calls.push(['share']); return true; }
    });

    assert.equal(popout.isOpen(), false);
    assert.equal(popout.open(), true);
    assert.equal(created.length, 1);
    assert.equal(popout.isOpen(), true);
    assert.equal(created[0].options.webPreferences.sandbox, true);

    // Second open focuses existing window.
    assert.equal(popout.open(), true);
    assert.equal(created.length, 1);
    assert.equal(created[0].focused, 1);

    const win = created[0];
    const goodEvent = { sender: win.webContents, senderFrame: win.webContents.mainFrame };
    const badEvent = { sender: win.webContents, senderFrame: { url: 'https://evil.example' } };

    assert.deepEqual(await handlers['asscrack:wordle-window-state'](goodEvent), sample);
    assert.equal(await handlers['asscrack:wordle-window-state'](badEvent), null);
    assert.throws(() => handlers['asscrack:wordle-window-guess'](badEvent, 'crane'), /Unknown wordle window/);

    await handlers['asscrack:wordle-window-guess'](goodEvent, 'crane');
    await handlers['asscrack:wordle-window-shared'](goodEvent);
    await handlers['asscrack:wordle-window-copy'](goodEvent, 'grid');
    await handlers['asscrack:wordle-window-share'](goodEvent);
    assert.deepEqual(calls, [['guess', 'crane'], ['shared'], ['copy', 'grid'], ['share']]);

    popout.view({ day: '2026-11-30', status: 'won' });
    assert.deepEqual(win.sent.at(-1), ['asscrack:wordle-window-changed', { day: '2026-11-30', status: 'won' }]);

    popout.close();
    assert.equal(popout.isOpen(), false);
    const saved = JSON.parse(readFileSync(path.join(profile, WORDLE_WINDOW_FILE), 'utf8'));
    assert.equal(saved.width, 690);
});

test('wordle-window-preload exposes only checked IPC methods', async () => {
    const worlds = {};
    const invoked = [];
    const listeners = {};
    const electron = {
        contextBridge: { exposeInMainWorld: (name, api) => { worlds[name] = api; } },
        ipcRenderer: {
            invoke: (channel, ...args) => { invoked.push([channel, ...args]); return Promise.resolve(true); },
            on: (channel, fn) => { (listeners[channel] ??= []).push(fn); }
        }
    };
    vm.runInNewContext(preloadSource, { require: () => electron, String }, { filename: 'wordle-window-preload.cjs' });
    const api = worlds.asscrack;
    assert.deepEqual(Object.keys(api).sort(), ['copyText', 'getWordle', 'guessWordle', 'markWordleShared', 'onWordle', 'shareWordle']);
    await api.getWordle();
    await api.guessWordle('slate');
    await api.markWordleShared();
    await api.copyText('abc');
    await api.shareWordle();
    assert.deepEqual(invoked, [
        ['asscrack:wordle-window-state'],
        ['asscrack:wordle-window-guess', 'slate'],
        ['asscrack:wordle-window-shared'],
        ['asscrack:wordle-window-copy', 'abc'],
        ['asscrack:wordle-window-share']
    ]);
    const got = [];
    api.onWordle(v => got.push(v));
    for (const fn of listeners['asscrack:wordle-window-changed']) fn({}, { day: '2026-11-30' });
    assert.deepEqual(got, [{ day: '2026-11-30' }]);
});
