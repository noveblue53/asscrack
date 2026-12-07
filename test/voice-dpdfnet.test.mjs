import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import vm from 'node:vm';
import { DEFAULTS, normalize } from '../src/application/voice-settings.mjs';
import { redact } from '../src/application/journal.mjs';
import { loadRoomWindow, settle } from './helpers/renderer-fixture.mjs';

const MODEL_PATH = fileURLToPath(new URL('../src/application/models/dpdfnet2_48khz_hr.onnx', import.meta.url));

test('voice-settings accepts dpdfnet and keeps rnnoise as default', () => {
    assert.equal(DEFAULTS.noiseSuppression, 'rnnoise');
    assert.equal(normalize({ noiseSuppression: 'dpdfnet' }).noiseSuppression, 'dpdfnet');
});

test('journal voice-device schema accepts suppressor dpdfnet', () => {
    const cleaned = redact('voice-device', { dir: 'in', ok: true, suppressor: 'dpdfnet' });
    assert.equal(cleaned.suppressor, 'dpdfnet');
});

test('voice-dpdfnet DSP self-check, metadata parse, and real ONNX streaming suppression', async () => {
    const mod = await import('../src/application/voice-dpdfnet.mjs');
    const { vorbisWindow, createRealFft, readOnnxMetadata, buildInitState, createDpdfnetProcessor, BLOCK_SAMPLES } = mod;

    assert.equal(BLOCK_SAMPLES, 960);

    // Vorbis COLA + 960-point FFT round-trip
    const win = vorbisWindow(960);
    for (let i = 0; i < 480; i++) {
        assert.ok(Math.abs(win[i] * win[i] + win[i + 480] * win[i + 480] - 1) < 1e-5, `COLA at ${i}`);
    }
    const fft = createRealFft(960);
    const x = new Float32Array(960);
    for (let i = 0; i < 960; i++) x[i] = Math.sin(0.13 * i) + 0.5 * Math.cos(0.41 * i);
    const spec = new Float32Array(fft.halfBins * 2);
    const y = new Float32Array(960);
    fft.rfft(x, spec);
    fft.irfft(spec, y);
    let maxErr = 0;
    for (let i = 0; i < 960; i++) maxErr = Math.max(maxErr, Math.abs(x[i] - y[i]));
    assert.ok(maxErr < 1e-5, `FFT round-trip error ${maxErr}`);

    // Real ONNX metadata + streaming processor
    const meta = readOnnxMetadata(readFileSync(MODEL_PATH));
    const initState = buildInitState(meta);
    assert.equal(initState.length, 56436);

    const proc = createDpdfnetProcessor({ modelPath: MODEL_PATH, threads: 1 });
    try {
        await proc.init();

        // Feed 15 blocks (300 ms) of steady pseudo-random broadband noise and verify strong suppression
        let seed = 12345;
        const rnd = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return (seed / 4294967296) * 2 - 1;
        };
        let inPow = 0;
        let outPow = 0;
        for (let b = 0; b < 15; b++) {
            const block = new Float32Array(960);
            for (let i = 0; i < 960; i++) block[i] = rnd() * 0.08;
            const out = await proc.processBlock(block);
            assert.equal(out.length, 960);
            if (b >= 4) {
                for (let i = 0; i < 960; i++) {
                    inPow += block[i] * block[i];
                    outPow += out[i] * out[i];
                }
            }
        }
        const attenDb = 10 * Math.log10((inPow + 1e-12) / (outPow + 1e-12));
        assert.ok(attenDb > 25, `Expected >25 dB steady noise attenuation, got ${attenDb.toFixed(1)} dB`);

        // Non-finite samples must not poison output
        const bad = new Float32Array(960);
        bad[0] = Number.NaN;
        bad[10] = Number.POSITIVE_INFINITY;
        const safeOut = await proc.processBlock(bad);
        assert.ok(safeOut.every(v => Number.isFinite(v)), 'output stays finite after NaN input');

        // Reject wrong length at trust boundary
        await assert.rejects(() => proc.processBlock(new Float32Array(100)), /960/);

        // Reset works cleanly
        await proc.reset();
        const zeroOut = await proc.processBlock(new Float32Array(960));
        assert.equal(zeroOut.length, 960);
    } finally {
        await proc.close();
    }
});

test('voice.js routes dpdfnet blocks via IPC, disables Chromium NS, preserves soundboard aux, and falls back on error', async () => {
    const read = name => readFile(new URL(`../src/application/${name}`, import.meta.url), 'utf8');
    const voiceScripts = await Promise.all(['voice-gate.js', 'voice-worklet.js', 'voice.js'].map(read));

    async function makeHost({ initialNs = 'dpdfnet', initImpl, processImpl, rnnoiseFail = false } = {}) {
        const room = await loadRoomWindow();
        const registered = {};
        let nowMs = 1000;
        let lastConstraints = null;
        let captureNode = null;
        const calls = { init: 0, reset: 0, close: 0, blocks: 0 };
        const encoded = [];
        const track = { label: 'Test mic', enabled: true, getSettings: () => ({}), stop() {} };
        const api = room.window.asscrack;
        api.getHost = async () => ({ self: 'self-id', host: null });
        api.getVoiceSettings = async () => ({ noiseSuppression: initialNs, mode: 'voice', vadThresholdDb: -40 });
        api.sendVoiceFrame = () => {};
        api.getRnnoise = rnnoiseFail
            ? async () => { throw new Error('rnnoise broken'); }
            : async () => ({ workletUrl: 'app://rnnoise.js', wasm: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]) });
        api.initDpdfnet = async () => {
            calls.init++;
            if (initImpl) return initImpl();
            return { ok: true };
        };
        api.processDpdfnetBlock = async (samples) => {
            calls.blocks++;
            if (processImpl) return processImpl(samples);
            // Attenuate by 0.1 to prove denoised signal (not raw) reaches onBlock
            const out = new Float32Array(samples.length);
            for (let i = 0; i < samples.length; i++) out[i] = samples[i] * 0.1;
            return out;
        };
        api.resetDpdfnet = async () => { calls.reset++; };
        api.closeDpdfnet = async () => { calls.close++; };

        const context = vm.createContext({
            window: room.window,
            performance: { now: () => nowMs },
            console,
            Uint8Array,
            Float32Array,
            WebAssembly: {
                validate: () => true,
                compile: async () => ({})
            },
            navigator: {
                mediaDevices: {
                    getUserMedia: async (c) => {
                        lastConstraints = c;
                        return { id: 'mic', getAudioTracks: () => [track], getTracks: () => [track] };
                    }
                }
            },
            AudioContext: class {
                audioWorklet = { async addModule() {} };
                createMediaStreamSource() { return { connect() {}, disconnect() {} }; }
                async close() {}
            },
            AudioWorkletProcessor: class { port = {}; },
            registerProcessor: (name, ctor) => { registered[name] = ctor; },
            AudioWorkletNode: class {
                constructor(_ctx, name) {
                    const processor = registered[name] ? new registered[name]() : null;
                    this.port = {
                        onmessage: null,
                        postMessage(data) { processor?.port?.onmessage?.({ data }); }
                    };
                    if (name === 'voice-capture') captureNode = this;
                }
                connect() {}
                disconnect() {}
            },
            AudioEncoder: class {
                state = 'configured';
                static async isConfigSupported() { return { supported: true }; }
                configure() {}
                encode(data) { encoded.push(data); }
                close() { this.state = 'closed'; }
            },
            AudioData: class {
                constructor(init) { this.data = new Float32Array(init.data); }
                close() {}
            },
            EncodedAudioChunk: class { constructor(init) { this.data = init.data; } },
            AudioDecoder: class {
                configure() {}
                close() {}
                decode() {}
            }
        });
        for (const script of voiceScripts) vm.runInContext(script, context);
        return {
            voice: room.window.voice,
            calls,
            encoded,
            lastConstraints: () => lastConstraints,
            push(data) { captureNode.port.onmessage({ data }); },
            advance(ms) { nowMs += ms; }
        };
    }

    // 1. Happy path: dpdfnet active, Chromium NS off, blocks routed via IPC, aux preserved
    const h = await makeHost();
    await h.voice.join();
    assert.equal(h.voice.state().suppressor, 'dpdfnet');
    assert.equal(h.calls.init, 1);
    assert.equal(h.lastConstraints().audio.noiseSuppression, false, 'Chromium NS off for dpdfnet');

    const mic = new Float32Array(960).fill(0.5);
    const aux = new Float32Array(960).fill(0.25);
    h.push({ mic, aux });
    await settle();
    assert.equal(h.calls.blocks, 1);
    assert.equal(h.encoded.length, 1);
    // Check tail of block (after VAD gate opening fade-in): mic * 0.1 + aux = 0.05 + 0.25 = 0.30
    assert.ok(Math.abs(h.encoded[0].data[959] - 0.30) < 1e-5, `expected 0.30, got ${h.encoded[0].data[959]}`);

    // 2. Switching away from dpdfnet closes DPDFNet and turns Chromium NS back on
    await h.voice.applySettings({ noiseSuppression: 'standard', mode: 'voice', vadThresholdDb: -40 });
    assert.equal(h.voice.state().suppressor, 'standard');
    assert.equal(h.calls.close, 1);
    assert.equal(h.lastConstraints().audio.noiseSuppression, true, 'Chromium NS on for standard');
    await h.voice.leave();

    // 3. Init failure falls back to rnnoise and reports dpdfnetError
    const hFail = await makeHost({ initImpl: () => { throw new Error('missing onnx'); } });
    await hFail.voice.join();
    assert.equal(hFail.voice.state().suppressor, 'rnnoise');
    assert.equal(hFail.voice.state().dpdfnetError, 'missing onnx');
    await hFail.voice.leave();

    // 4. Stale in-flight block after leave() is discarded
    let resolveLate;
    const hLate = await makeHost({
        processImpl: () => new Promise(r => { resolveLate = r; })
    });
    await hLate.voice.join();
    hLate.push(new Float32Array(960).fill(0.5));
    await hLate.voice.leave();
    resolveLate(new Float32Array(960).fill(0.5));
    await settle();
    assert.equal(hLate.voice.state().transmitting, false);
    assert.equal(hLate.encoded.length, 0);
});
