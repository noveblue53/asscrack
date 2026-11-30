import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createScreenAudioCapture, READY_MAGIC } from '../src/application/screen-audio-capture.mjs';

function makeSpawn(children, { emitExitOnKill = true } = {}) {
    return () => {
        const child = Object.assign(new EventEmitter(), {
            stdout: new EventEmitter(),
            killed: false,
            kill() {
                this.killed = true;
                if (emitExitOnKill) queueMicrotask(() => this.emit('exit', null));
            }
        });
        children.push(child);
        return child;
    };
}

test('stop() before RDY0 settles start() with stopped and does not call onEnd', async () => {
    for (const emitExitOnKill of [true, false]) {
        const children = [];
        const capture = createScreenAudioCapture({
            spawn: makeSpawn(children, { emitExitOnKill }),
            platform: 'win32',
            release: '10.0.22631',
            startupTimeoutMs: 5000
        });
        let ended = 0;
        const startPromise = capture.start({ mode: 'exclude', onEnd: () => { ended++; } });
        assert.equal(children.length, 1);
        capture.stop();
        const result = await Promise.race([
            startPromise,
            new Promise((_, reject) => setTimeout(() => reject(new Error(`start() hung (emitExitOnKill=${emitExitOnKill})`)), 200))
        ]);
        assert.deepEqual(result, { ok: false, reason: 'stopped' });
        assert.equal(children[0].killed, true);
        assert.equal(ended, 0);
    }
});

test('calling start() while a previous start() is waiting for RDY0 settles the first start() and lets the second succeed', async () => {
    const children = [];
    const capture = createScreenAudioCapture({
        spawn: makeSpawn(children, { emitExitOnKill: false }),
        platform: 'win32',
        release: '10.0.22631',
        startupTimeoutMs: 5000
    });
    const first = capture.start({ mode: 'exclude' });
    const second = capture.start({ mode: 'include', hwnd: 123 });
    const firstResult = await Promise.race([
        first,
        new Promise((_, reject) => setTimeout(() => reject(new Error('first start() hung')), 200))
    ]);
    assert.deepEqual(firstResult, { ok: false, reason: 'stopped' });
    assert.equal(children[0].killed, true);
    assert.equal(children.length, 2);
    children[1].stdout.emit('data', READY_MAGIC);
    const secondResult = await second;
    assert.deepEqual(secondResult, { ok: true });
    capture.stop();
});
