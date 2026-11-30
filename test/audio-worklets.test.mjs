import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function loadWorklet(relPath) {
    const processors = new Map();
    class AudioWorkletProcessor {
        constructor() {
            this.posted = [];
            this.port = {
                onmessage: null,
                postMessage: (msg, transfer = []) => {
                    this.posted.push({ msg, transfer });
                }
            };
        }
    }
    const context = {
        AudioWorkletProcessor,
        Float32Array,
        Math,
        registerProcessor(name, Ctor) {
            processors.set(name, Ctor);
        }
    };
    vm.createContext(context);
    const source = readFileSync(path.join(repoRoot, relPath), 'utf8');
    vm.runInContext(source, context, { filename: relPath });
    return name => {
        const Ctor = processors.get(name);
        assert.ok(Ctor, `Processor ${name} not registered`);
        return new Ctor();
    };
}

function ramp(length, offset = 0) {
    const out = new Float32Array(length);
    for (let i = 0; i < length; i++) out[i] = offset + i + 1;
    return out;
}

test('music-capture chunks 128-sample quanta into 960-sample stereo blocks and handles mono/empty inputs', { timeout: 5000 }, () => {
    const create = loadWorklet('src/application/music-worklet.js');
    const proc = create('music-capture');

    assert.equal(proc.process([]), true);
    assert.equal(proc.process([[]]), true);
    assert.equal(proc.posted.length, 0);

    // 7 * 128 = 896 (< 960); 8th quantum (1024 total) emits 1 block and leaves 64 samples.
    for (let q = 0; q < 8; q++) {
        const l = ramp(128, q * 128);
        const r = ramp(128, 10000 + q * 128);
        assert.equal(proc.process([[l, r]]), true);
    }
    assert.equal(proc.posted.length, 1);
    const first = proc.posted[0];
    assert.equal(first.msg.left.length, 960);
    assert.equal(first.msg.right.length, 960);
    assert.equal(first.msg.left[0], 1);
    assert.equal(first.msg.left[959], 960);
    assert.equal(first.msg.right[0], 10001);
    assert.equal(first.msg.right[959], 10960);
    assert.equal(first.transfer.length, 2);
    assert.equal(first.transfer[0], first.msg.left.buffer);
    assert.equal(first.transfer[1], first.msg.right.buffer);

    // Remaining 64 + 2000 = 2064 -> 2 more blocks (1920), 144 carried over; mono duplicates left to right.
    assert.equal(proc.process([[ramp(2000, 5000)]]), true);
    assert.equal(proc.posted.length, 3);
    assert.equal(proc.posted[1].msg.left[0], 961);
    assert.equal(proc.posted[1].msg.left[63], 1024);
    assert.equal(proc.posted[1].msg.left[64], 5001);
    assert.equal(proc.posted[1].msg.right[64], 5001);
});

test('music-playback buffers to 9600, plays stereo/mono, trims over 96000, tracks underruns/stats, and clears', { timeout: 5000 }, () => {
    const create = loadWorklet('src/application/music-worklet.js');
    const proc = create('music-playback');

    // Empty outputs and invalid/zero-length messages must not throw or buffer.
    assert.equal(proc.process([], []), true);
    assert.equal(proc.process([], [[]]), true);
    proc.port.onmessage({ data: null });
    proc.port.onmessage({ data: { type: 'samples', left: new Float32Array(0), right: new Float32Array(0) } });
    proc.port.onmessage({ data: { type: 'samples', left: new Float32Array(4), right: new Float32Array(3) } });
    const popMsg = () => JSON.parse(JSON.stringify(proc.posted.pop().msg));
    proc.port.onmessage({ data: { type: 'stats' } });
    assert.deepEqual(popMsg(), { type: 'stats', trims: 0, underruns: 0, buffered: 0 });

    // Below START_SAMPLES (9600): output stays silent.
    proc.port.onmessage({ data: { type: 'samples', left: ramp(4800, 0), right: ramp(4800, 10000) } });
    const outL = new Float32Array(128).fill(9);
    const outR = new Float32Array(128).fill(9);
    proc.process([], [[outL, outR]]);
    assert.ok(outL.every(v => v === 0));
    assert.ok(outR.every(v => v === 0));

    // Reach START_SAMPLES (9600) and verify playback + mono output.
    proc.port.onmessage({ data: { type: 'samples', left: ramp(4800, 4800), right: ramp(4800, 14800) } });
    proc.process([], [[outL, outR]]);
    assert.equal(outL[0], 1);
    assert.equal(outR[0], 10001);
    const monoOut = new Float32Array(128);
    proc.process([], [[monoOut]]);
    assert.equal(monoOut[0], 129);

    // Exhaust buffer on a partial 128-sample block -> underrun counted.
    for (let i = 0; i < 73; i++) proc.process([], [[outL, outR]]);
    // Remaining samples: 9600 - (75 * 128) = 0 -> exact boundary, no underrun yet.
    proc.port.onmessage({ data: { type: 'stats' } });
    assert.deepEqual(popMsg(), { type: 'stats', trims: 0, underruns: 0, buffered: 0 });

    // Send 9600 again, consume 100 samples via 100-sample block, then 75 * 128 -> mid-block underrun.
    proc.port.onmessage({ data: { type: 'samples', left: ramp(9600), right: ramp(9600) } });
    proc.process([], [[new Float32Array(100), new Float32Array(100)]]);
    for (let i = 0; i < 75; i++) proc.process([], [[outL, outR]]);
    proc.port.onmessage({ data: { type: 'stats' } });
    assert.deepEqual(popMsg(), { type: 'stats', trims: 0, underruns: 1, buffered: 0 });

    // Stats reset after read.
    proc.port.onmessage({ data: { type: 'stats' } });
    assert.deepEqual(popMsg(), { type: 'stats', trims: 0, underruns: 0, buffered: 0 });

    // Exceed MAX_SAMPLES (96000) after partial offset consumption.
    proc.port.onmessage({ data: { type: 'samples', left: ramp(10000), right: ramp(10000) } });
    proc.process([], [[new Float32Array(50), new Float32Array(50)]]); // offset = 50, size = 9950
    proc.port.onmessage({ data: { type: 'samples', left: ramp(90000, 10000), right: ramp(90000, 10000) } });
    proc.port.onmessage({ data: { type: 'stats' } });
    assert.deepEqual(popMsg(), { type: 'stats', trims: 1, underruns: 0, buffered: 90000 });

    proc.port.onmessage({ data: { type: 'clear' } });
    proc.port.onmessage({ data: { type: 'stats' } });
    assert.deepEqual(popMsg(), { type: 'stats', trims: 0, underruns: 0, buffered: 0 });
});

test('screen-audio-capture and screen-audio-playback handle 960-sample capture and 2880..24000 playback', { timeout: 5000 }, () => {
    const create = loadWorklet('src/application/screen-audio-worklet.js');
    const cap = create('screen-audio-capture');
    assert.equal(cap.process([]), true);
    assert.equal(cap.process([[ramp(960, 0)]]), true);
    assert.equal(cap.posted.length, 1);
    assert.equal(cap.posted[0].msg.left.length, 960);
    assert.equal(cap.posted[0].msg.right[959], 960);
    assert.equal(cap.posted[0].transfer.length, 2);
    assert.equal(cap.posted[0].transfer[0], cap.posted[0].msg.left.buffer);
    assert.equal(cap.posted[0].transfer[1], cap.posted[0].msg.right.buffer);

    const play = create('screen-audio-playback');
    assert.equal(play.process([], []), true);
    assert.equal(play.process([], [[]]), true);
    play.port.onmessage({ data: { type: 'samples', left: new Float32Array(0), right: new Float32Array(0) } });

    // Silent below 2880.
    play.port.onmessage({ data: { type: 'samples', left: ramp(1440, 0), right: ramp(1440, 5000) } });
    const outL = new Float32Array(128).fill(7);
    const outR = new Float32Array(128).fill(7);
    play.process([], [[outL, outR]]);
    assert.ok(outL.every(v => v === 0));

    // Starts at 2880.
    play.port.onmessage({ data: { type: 'samples', left: ramp(1440, 1440), right: ramp(1440, 6440) } });
    play.process([], [[outL, outR]]);
    assert.equal(outL[0], 1);
    assert.equal(outR[0], 5001);

    // Trims above MAX_SAMPLES (24000).
    play.port.onmessage({ data: { type: 'samples', left: ramp(25000, 10000), right: ramp(25000, 10000) } });
    const mono = new Float32Array(128);
    play.process([], [[mono]]);
    assert.equal(mono[0], 10001);

    play.port.onmessage({ data: { type: 'clear' } });
    play.process([], [[outL, outR]]);
    assert.ok(outL.every(v => v === 0));
});
