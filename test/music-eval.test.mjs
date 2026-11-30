import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createMusicEval } from '../src/application/music-eval.mjs';

function fakeElectron() {
    const ipc = new EventEmitter();
    const windows = [];
    class Win extends EventEmitter {
        constructor(options) {
            super();
            this.options = options;
            this.destroyed = false;
            windows.push(this);
            this.webContents = Object.assign(new EventEmitter(), {
                sent: [],
                send: (...args) => this.webContents.sent.push(args),
                getOSProcessId: () => 4242
            });
        }
        isDestroyed() { return this.destroyed; }
        destroy() { this.destroyed = true; this.emit('closed'); }
        async loadURL(url) { this.url = url; }
    }
    return { ipc, windows, Win };
}

test('createMusicEval dispose() removes ipc listener, closes window, and resolves pending run to null', async () => {
    const { ipc, windows, Win } = fakeElectron();
    const sandbox = createMusicEval({
        BrowserWindow: Win,
        ipc,
        page: 'asscrack-app://app/music-eval.html',
        preload: 'p.cjs',
        isFrame: (win, event) => event.sender === win.webContents,
        partition: 'music-eval',
        setTimer: () => ({ unref() {} }),
        clearTimer: () => {}
    });
    assert.equal(ipc.listenerCount('asscrack:music-evaluated'), 1);
    const pending = sandbox.run('return 1');
    await new Promise(r => setImmediate(r));
    assert.equal(windows.length, 1);
    sandbox.dispose();
    assert.equal(ipc.listenerCount('asscrack:music-evaluated'), 0);
    assert.equal(windows[0].destroyed, true);
    assert.equal(await pending, null);
    assert.equal(await sandbox.run('return 2'), null);
});
