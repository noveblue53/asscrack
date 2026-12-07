// Causal streaming DPDFNet (48 kHz HR) speech enhancement via onnxruntime-node (CPU-only).
// Processes 960-sample (20 ms) mono float32 blocks as two 480-sample (10 ms) STFT hops.
import { readFileSync } from 'node:fs';

export const SAMPLE_RATE = 48000;
export const WIN_SAMPLES = 960;
export const HOP_SAMPLES = 480;
export const BLOCK_SAMPLES = 960;
const FREQ_BINS = WIN_SAMPLES / 2 + 1;
const MAX_QUEUED_BLOCKS = 3;

function readVarint(buf, pos) {
    let val = 0n;
    let shift = 0n;
    while (pos < buf.length) {
        const b = buf[pos++];
        val |= BigInt(b & 0x7f) << shift;
        if ((b & 0x80) === 0) return [Number(val), pos];
        shift += 7n;
    }
    throw new Error('Truncated ONNX protobuf varint');
}

function skipField(buf, pos, wireType) {
    if (wireType === 0) {
        [, pos] = readVarint(buf, pos);
        return pos;
    }
    if (wireType === 1) return pos + 8;
    if (wireType === 2) {
        let len;
        [len, pos] = readVarint(buf, pos);
        return pos + len;
    }
    if (wireType === 5) return pos + 4;
    throw new Error(`Unsupported ONNX protobuf wire type ${wireType}`);
}

function parseStringEntry(buf, start, end) {
    let pos = start;
    let key = '';
    let value = '';
    while (pos < end) {
        let tag;
        [tag, pos] = readVarint(buf, pos);
        const field = tag >>> 3;
        const wt = tag & 7;
        if ((field === 1 || field === 2) && wt === 2) {
            let len;
            [len, pos] = readVarint(buf, pos);
            const str = Buffer.from(buf.buffer, buf.byteOffset + pos, len).toString('utf8');
            pos += len;
            if (field === 1) key = str;
            else value = str;
        } else {
            pos = skipField(buf, pos, wt);
        }
    }
    return [key, value];
}

// Parse ModelProto.metadata_props (protobuf field 14) directly so no extra protobuf package is needed.
export function readOnnxMetadata(bytes) {
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const meta = {};
    let pos = 0;
    while (pos < buf.length) {
        let tag;
        [tag, pos] = readVarint(buf, pos);
        const field = tag >>> 3;
        const wt = tag & 7;
        if (field === 14 && wt === 2) {
            let len;
            [len, pos] = readVarint(buf, pos);
            const [k, v] = parseStringEntry(buf, pos, pos + len);
            meta[k] = v;
            pos += len;
        } else {
            pos = skipField(buf, pos, wt);
        }
    }
    return meta;
}

export function buildInitState(meta) {
    const stateSize = Number(meta?.state_size);
    const erbSize = Number(meta?.erb_norm_state_size);
    const specSize = Number(meta?.spec_norm_state_size);
    if (!Number.isInteger(stateSize) || stateSize <= 0 || !Number.isInteger(erbSize) || !Number.isInteger(specSize)) {
        throw new Error('DPDFNet model is missing state metadata');
    }
    const erbInit = String(meta.erb_norm_init ?? '').split(',').map(Number);
    const specInit = String(meta.spec_norm_init ?? '').split(',').map(Number);
    if (erbInit.length !== erbSize || specInit.length !== specSize || erbSize + specSize > stateSize) {
        throw new Error('DPDFNet model state metadata sizes do not match');
    }
    const state = new Float32Array(stateSize);
    for (let i = 0; i < erbSize; i++) state[i] = Number.isFinite(erbInit[i]) ? erbInit[i] : 0;
    for (let i = 0; i < specSize; i++) state[erbSize + i] = Number.isFinite(specInit[i]) ? specInit[i] : 0;
    return state;
}

export function vorbisWindow(winLen) {
    const w = new Float32Array(winLen);
    const half = winLen / 2;
    for (let i = 0; i < winLen; i++) {
        const s = Math.sin(0.5 * Math.PI * (i + 0.5) / half);
        w[i] = Math.sin(0.5 * Math.PI * s * s);
    }
    return w;
}

// Mixed-radix FFT for N = 64 * R (N = 960 -> 64 * 15). Avoids external FFT dependencies.
export function createRealFft(N) {
    const M = 64;
    if (N % M !== 0) throw new Error(`FFT size ${N} must be a multiple of ${M}`);
    const R = N / M;
    const halfBins = (N >> 1) + 1;

    const rev = new Int32Array(M);
    for (let i = 0; i < M; i++) {
        let x = i;
        let y = 0;
        for (let b = 0; b < 6; b++) {
            y = (y << 1) | (x & 1);
            x >>= 1;
        }
        rev[i] = y;
    }

    const twRe64 = new Float64Array(M);
    const twIm64 = new Float64Array(M);
    for (let k = 0; k < M; k++) {
        const a = (-2 * Math.PI * k) / M;
        twRe64[k] = Math.cos(a);
        twIm64[k] = Math.sin(a);
    }

    const dftFRe = new Float64Array(R * R);
    const dftFIm = new Float64Array(R * R);
    const dftIRe = new Float64Array(R * R);
    const dftIIm = new Float64Array(R * R);
    for (let k = 0; k < R; k++) {
        for (let n = 0; n < R; n++) {
            const a = (-2 * Math.PI * k * n) / R;
            dftFRe[k * R + n] = Math.cos(a);
            dftFIm[k * R + n] = Math.sin(a);
            dftIRe[k * R + n] = Math.cos(-a);
            dftIIm[k * R + n] = Math.sin(-a);
        }
    }

    const crossFRe = new Float64Array(R * M);
    const crossFIm = new Float64Array(R * M);
    const crossIRe = new Float64Array(R * M);
    const crossIIm = new Float64Array(R * M);
    for (let r = 0; r < R; r++) {
        for (let k = 0; k < M; k++) {
            const a = (-2 * Math.PI * r * k) / N;
            crossFRe[r * M + k] = Math.cos(a);
            crossFIm[r * M + k] = Math.sin(a);
            crossIRe[r * M + k] = Math.cos(-a);
            crossIIm[r * M + k] = Math.sin(-a);
        }
    }

    const subRe = new Float64Array(R * M);
    const subIm = new Float64Array(R * M);
    const tmpRe = new Float64Array(M);
    const tmpIm = new Float64Array(M);
    const fullRe = new Float64Array(N);
    const fullIm = new Float64Array(N);

    function fft64(re, im, offset, inverse) {
        for (let i = 0; i < M; i++) {
            const j = rev[i];
            tmpRe[i] = re[offset + j];
            tmpIm[i] = im[offset + j];
        }
        for (let len = 2; len <= M; len <<= 1) {
            const half = len >> 1;
            const step = M / len;
            for (let i = 0; i < M; i += len) {
                for (let j = 0; j < half; j++) {
                    const idx = j * step;
                    const wr = twRe64[idx];
                    const wi = inverse ? -twIm64[idx] : twIm64[idx];
                    const uRe = tmpRe[i + j];
                    const uIm = tmpIm[i + j];
                    const vRe = tmpRe[i + j + half];
                    const vIm = tmpIm[i + j + half];
                    const tRe = wr * vRe - wi * vIm;
                    const tIm = wr * vIm + wi * vRe;
                    tmpRe[i + j] = uRe + tRe;
                    tmpIm[i + j] = uIm + tIm;
                    tmpRe[i + j + half] = uRe - tRe;
                    tmpIm[i + j + half] = uIm - tIm;
                }
            }
        }
        for (let i = 0; i < M; i++) {
            re[offset + i] = tmpRe[i];
            im[offset + i] = tmpIm[i];
        }
    }

    function rfft(input, outSpecRI) {
        for (let r = 0; r < R; r++) {
            const base = r * M;
            for (let m = 0; m < M; m++) {
                subRe[base + m] = input[m * R + r];
                subIm[base + m] = 0;
            }
            fft64(subRe, subIm, base, false);
            for (let k = 0; k < M; k++) {
                const wr = crossFRe[base + k];
                const wi = crossFIm[base + k];
                const vr = subRe[base + k];
                const vi = subIm[base + k];
                subRe[base + k] = vr * wr - vi * wi;
                subIm[base + k] = vr * wi + vi * wr;
            }
        }
        for (let k2 = 0; k2 < R; k2++) {
            const row = k2 * R;
            for (let k1 = 0; k1 < M; k1++) {
                const k = k2 * M + k1;
                if (k >= halfBins) continue;
                let sr = 0;
                let si = 0;
                for (let r = 0; r < R; r++) {
                    const wr = dftFRe[row + r];
                    const wi = dftFIm[row + r];
                    const vr = subRe[r * M + k1];
                    const vi = subIm[r * M + k1];
                    sr += vr * wr - vi * wi;
                    si += vr * wi + vi * wr;
                }
                outSpecRI[k * 2] = sr;
                outSpecRI[k * 2 + 1] = si;
            }
        }
    }

    function irfft(specRI, outReal) {
        for (let k = 0; k < halfBins; k++) {
            fullRe[k] = specRI[k * 2];
            fullIm[k] = specRI[k * 2 + 1];
        }
        for (let k = halfBins; k < N; k++) {
            const mirror = N - k;
            fullRe[k] = fullRe[mirror];
            fullIm[k] = -fullIm[mirror];
        }
        for (let r = 0; r < R; r++) {
            const base = r * M;
            for (let m = 0; m < M; m++) {
                subRe[base + m] = fullRe[m * R + r];
                subIm[base + m] = fullIm[m * R + r];
            }
            fft64(subRe, subIm, base, true);
            for (let k = 0; k < M; k++) {
                const wr = crossIRe[base + k];
                const wi = crossIIm[base + k];
                const vr = subRe[base + k];
                const vi = subIm[base + k];
                subRe[base + k] = vr * wr - vi * wi;
                subIm[base + k] = vr * wi + vi * wr;
            }
        }
        const invN = 1 / N;
        for (let n2 = 0; n2 < R; n2++) {
            const row = n2 * R;
            for (let n1 = 0; n1 < M; n1++) {
                const n = n2 * M + n1;
                let sr = 0;
                for (let r = 0; r < R; r++) {
                    const wr = dftIRe[row + r];
                    const wi = dftIIm[row + r];
                    const vr = subRe[r * M + n1];
                    const vi = subIm[r * M + n1];
                    sr += vr * wr - vi * wi;
                }
                outReal[n] = sr * invN;
            }
        }
    }

    return { rfft, irfft, halfBins };
}

function toBlockFloat32(raw) {
    if (raw instanceof Float32Array) {
        if (raw.length !== BLOCK_SAMPLES) throw new Error(`Expected ${BLOCK_SAMPLES} samples, got ${raw.length}`);
        return raw;
    }
    if (ArrayBuffer.isView(raw) && raw.byteLength === BLOCK_SAMPLES * 4) {
        if (raw.byteOffset % 4 === 0) return new Float32Array(raw.buffer, raw.byteOffset, BLOCK_SAMPLES);
        const copy = new Uint8Array(BLOCK_SAMPLES * 4);
        copy.set(new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength));
        return new Float32Array(copy.buffer);
    }
    throw new Error(`Expected ${BLOCK_SAMPLES} float32 samples`);
}

export function createDpdfnetProcessor({ modelPath, loadOrt = () => import('onnxruntime-node'), threads = 2 } = {}) {
    const win = vorbisWindow(WIN_SAMPLES);
    const fft = createRealFft(WIN_SAMPLES);
    const inPrev = new Float32Array(HOP_SAMPLES);
    const olaBuf = new Float32Array(WIN_SAMPLES);
    const windowed = new Float32Array(WIN_SAMPLES);
    const specRI = new Float32Array(FREQ_BINS * 2);
    const timeOut = new Float32Array(WIN_SAMPLES);

    let ort = null;
    let session = null;
    let initState = null;
    let state = null;
    let inSpecName = '';
    let inStateName = '';
    let outSpecName = '';
    let outStateName = '';
    let initPromise = null;
    let chain = Promise.resolve();
    let queued = 0;

    function resetBuffers() {
        inPrev.fill(0);
        olaBuf.fill(0);
        if (initState) state = new Float32Array(initState);
    }

    function enqueue(fn) {
        const next = chain.then(fn);
        chain = next.catch(() => {});
        return next;
    }

    async function ensureSession() {
        if (session) return;
        if (!initPromise) {
            initPromise = (async () => {
                const modelBytes = readFileSync(modelPath);
                const meta = readOnnxMetadata(modelBytes);
                initState = buildInitState(meta);
                ort = await loadOrt();
                const created = await ort.InferenceSession.create(modelBytes, {
                    executionProviders: ['cpu'],
                    intraOpNumThreads: threads,
                    interOpNumThreads: 1,
                    graphOptimizationLevel: 'all'
                });
                session = created;
                inSpecName = created.inputNames[0];
                inStateName = created.inputNames[1];
                outSpecName = created.outputNames[0];
                outStateName = created.outputNames[1];
                resetBuffers();
            })().finally(() => {
                initPromise = null;
            });
        }
        await initPromise;
    }

    async function runHop(firstHalf, secondHalf, outDest, outOffset) {
        for (let i = 0; i < HOP_SAMPLES; i++) {
            const a = firstHalf[i];
            const b = secondHalf[i];
            windowed[i] = (Number.isFinite(a) ? a : 0) * win[i];
            windowed[HOP_SAMPLES + i] = (Number.isFinite(b) ? b : 0) * win[HOP_SAMPLES + i];
        }
        fft.rfft(windowed, specRI);
        const res = await session.run({
            [inSpecName]: new ort.Tensor('float32', specRI, [1, 1, FREQ_BINS, 2]),
            [inStateName]: new ort.Tensor('float32', state, [state.length])
        });
        const specE = res[outSpecName].data;
        state = res[outStateName].data;
        fft.irfft(specE, timeOut);
        for (let i = 0; i < WIN_SAMPLES; i++) {
            const v = timeOut[i];
            olaBuf[i] += (Number.isFinite(v) ? v : 0) * win[i];
        }
        outDest.set(olaBuf.subarray(0, HOP_SAMPLES), outOffset);
        olaBuf.copyWithin(0, HOP_SAMPLES);
        olaBuf.fill(0, HOP_SAMPLES);
    }

    return {
        async init() {
            await enqueue(() => ensureSession());
            return { ok: true };
        },
        async processBlock(raw) {
            const block = toBlockFloat32(raw);
            // Copy immediately so the caller buffer stays independent across async IPC hops.
            const copy = new Float32Array(block);
            if (queued >= MAX_QUEUED_BLOCKS) return null;
            queued++;
            return enqueue(async () => {
                queued--;
                await ensureSession();
                const out = new Float32Array(BLOCK_SAMPLES);
                const first = copy.subarray(0, HOP_SAMPLES);
                const second = copy.subarray(HOP_SAMPLES, BLOCK_SAMPLES);
                await runHop(inPrev, first, out, 0);
                await runHop(first, second, out, HOP_SAMPLES);
                inPrev.set(second);
                return out;
            });
        },
        reset() {
            return enqueue(() => {
                resetBuffers();
            });
        },
        close() {
            return enqueue(async () => {
                if (session) {
                    const s = session;
                    session = null;
                    await s.release();
                }
                initState = null;
                state = null;
                inPrev.fill(0);
                olaBuf.fill(0);
            });
        }
    };
}
