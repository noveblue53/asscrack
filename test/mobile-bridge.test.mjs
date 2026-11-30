import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { createMobileBridge, waitForWindowReload } from '../src/application/mobile-bridge.mjs';
import { createRoomMedia } from '../src/application/room-media.mjs';

function httpsReq(url, { method = 'GET', headers = {}, body = null, ca } = {}) {
    return new Promise((resolve, reject) => {
        const req = https.request(url, { method, headers, ca }, res => {
            const chunks = [];
            res.on('data', d => chunks.push(d));
            res.on('end', () => {
                resolve({
                    status: res.statusCode,
                    headers: res.headers,
                    body: Buffer.concat(chunks)
                });
            });
        });
        req.on('error', reject);
        if (body !== null) req.write(body);
        req.end();
    });
}

function fakePngBytes() {
    // Minimal 1x1 PNG header + bytes for roomMedia previewBytes mock
    return Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
        0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
        0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
        0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89
    ]);
}

test('mobile bridge: lifecycle, pairing, SSE, POST actions, media auth gating, room-switch guard, revocation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bridge-'));
    let voiceActive = false;
    let screenActive = false;
    const sentMessages = [];
    const sentWhispers = [];
    const typingStates = [];
    const openedRooms = [];

    const roomMedia = createRoomMedia({});
    const imgDescriptor = {
        id: 'att-1',
        kind: 'image',
        name: 'pic.png',
        size: 33,
        sha256: 'a'.repeat(64)
    };
    const png = fakePngBytes();

    const bridge = createMobileBridge({
        dir,
        bindHost: '127.0.0.1',
        selectLanIp: () => '127.0.0.1',
        portMapperFactory: () => ({
            map: async () => {},
            externalIp: async () => '203.0.113.10',
            unmap: async () => {},
            close: async () => {}
        }),
        getState: () => ({
            savedRooms: [{ roomId: 'r1', name: 'Lounge', protected: true }],
            activeRoom: { roomId: 'r1', name: 'Lounge', topic: 'Welcome' },
            channels: [{ id: 'general', name: 'general' }],
            activeChannelId: 'general',
            messages: [{ id: 'm1', from: 'Host', text: 'hi', time: 1000, channelId: 'general' }],
            members: [{ peerId: 'p1', name: 'Host', isHost: true }],
            roomSwitchBlocked: voiceActive || screenActive,
            blockReason: voiceActive ? 'Voice active' : screenActive ? 'Screen share active' : null
        }),
        openRoom: async roomId => {
            if (voiceActive || screenActive) return { blocked: true, reason: 'Blocked by active call or share' };
            openedRooms.push(roomId);
            return { ok: true };
        },
        sendMessage: ({ text, channelId }) => {
            sentMessages.push({ text, channelId });
            return { id: 'm2', text, channelId, time: 2000 };
        },
        sendWhisper: ({ peerId, text }) => {
            sentWhispers.push({ peerId, text });
            return 'sent';
        },
        sendTyping: active => {
            typingStates.push(active);
        },
        getMediaPreview: async ({ id }) => (id === imgDescriptor.id ? { bytes: png, mime: 'image/png' } : null)
    });

    try {
        // Off by default
        await bridge.init();
        assert.equal(bridge.getStatus().running, false);

        // Toggle ON
        const started = await bridge.setEnabled(true);
        assert.equal(started.running, true);
        const port = started.port;
        // Wait briefly for background UPnP discovery to update cert SANs with externalIp
        for (let i = 0; i < 40 && bridge.getStatus().upnpStatus === 'mapping'; i++) {
            await new Promise(r => setTimeout(r, 15));
        }
        const certPem = JSON.parse(fs.readFileSync(path.join(dir, 'cert.json'), 'utf8')).certPem;
        const x509 = new crypto.X509Certificate(certPem);
        assert.match(x509.subjectAltName, /IP Address:203\.0\.113\.10/);
        const base = `https://127.0.0.1:${port}`;

        // Unauthenticated media & API requests must be rejected with 401
        const unauthMedia = await httpsReq(`${base}/api/media/${imgDescriptor.id}`, { ca: certPem });
        assert.equal(unauthMedia.status, 401);

        // Pair using QR token
        const pairing = bridge.getPairingInfo();
        assert.ok(pairing?.lanUrl && pairing.lanQrSvg.includes('<svg'));
        const token = new URL(pairing.lanUrl).searchParams.get('t');

        const pairRes = await httpsReq(`${base}/api/pair`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, label: 'Test Phone' })
        });
        assert.equal(pairRes.status, 200);
        const cookie = pairRes.headers['set-cookie']?.[0]?.split(';')[0];
        assert.ok(cookie?.startsWith('asscrack_mobile='));

        // Open SSE stream and receive snapshot + live event
        const sseEvents = [];
        const sseEnded = new Promise(resolve => {
            const req = https.request(`${base}/api/events`, {
                headers: { Cookie: cookie },
                ca: certPem
            }, res => {
                assert.equal(res.statusCode, 200);
                let buf = '';
                res.on('data', chunk => {
                    buf += chunk.toString('utf8');
                    let idx;
                    while ((idx = buf.indexOf('\n\n')) !== -1) {
                        const frame = buf.slice(0, idx);
                        buf = buf.slice(idx + 2);
                        const evMatch = /^event: (.+)$/m.exec(frame);
                        const dataMatch = /^data: (.+)$/m.exec(frame);
                        if (evMatch && dataMatch) {
                            sseEvents.push({ event: evMatch[1], data: JSON.parse(dataMatch[1]) });
                        }
                    }
                });
                res.on('end', resolve);
                res.on('close', resolve);
            });
            req.end();
        });

        // Wait for initial snapshot
        while (sseEvents.length === 0) await new Promise(r => setTimeout(r, 20));
        assert.equal(sseEvents[0].event, 'snapshot');
        assert.equal(sseEvents[0].data.activeRoom.name, 'Lounge');

        // Live broadcast
        bridge.broadcast('message', { id: 'm99', from: 'Desktop', text: 'hello phone' });
        while (!sseEvents.some(e => e.event === 'message')) await new Promise(r => setTimeout(r, 20));

        // Authenticated POST actions
        const msgRes = await httpsReq(`${base}/api/messages`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ text: 'from phone', channelId: 'general' })
        });
        assert.equal(msgRes.status, 200);
        assert.deepEqual(sentMessages, [{ text: 'from phone', channelId: 'general' }]);

        const whRes = await httpsReq(`${base}/api/whispers`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ peerId: 'p1', text: 'psst' })
        });
        assert.equal(whRes.status, 200);
        assert.deepEqual(sentWhispers, [{ peerId: 'p1', text: 'psst' }]);

        const typRes = await httpsReq(`${base}/api/typing`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ active: true })
        });
        assert.equal(typRes.status, 200);
        assert.deepEqual(typingStates, [true]);

        // Authenticated media preview
        const authMedia = await httpsReq(`${base}/api/media/${imgDescriptor.id}`, {
            ca: certPem,
            headers: { Cookie: cookie }
        });
        assert.equal(authMedia.status, 200);
        assert.equal(authMedia.headers['content-type'], 'image/png');
        assert.deepEqual(authMedia.body, png);
        assert.ok(roomMedia);

        // Room switch allowed when idle, blocked when voice or screen share active
        const openOk = await httpsReq(`${base}/api/rooms/open`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ roomId: 'r2' })
        });
        assert.equal(openOk.status, 200);
        assert.deepEqual(openedRooms, ['r2']);

        voiceActive = true;
        const openBlockedVoice = await httpsReq(`${base}/api/rooms/open`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ roomId: 'r3' })
        });
        assert.equal(openBlockedVoice.status, 409);

        voiceActive = false;
        screenActive = true;
        const openBlockedScreen = await httpsReq(`${base}/api/rooms/open`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json', Cookie: cookie },
            body: JSON.stringify({ roomId: 'r3' })
        });
        assert.equal(openBlockedScreen.status, 409);

        // Revoking device closes active SSE stream immediately
        const devId = bridge.getStatus().devices[0].id;
        bridge.revokeDevice(devId);
        await sseEnded;
        assert.ok(sseEvents.some(e => e.event === 'revoked'));

        // Turning bridge off stops listener
        const stopped = await bridge.setEnabled(false);
        assert.equal(stopped.running, false);
    } finally {
        await bridge.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('mobile bridge: malformed /api/media/%E0%A4%A returns 400 and unexpected handler errors return 500 without unhandledRejection', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bridge-err-'));
    let throwOnGetState = false;
    const unhandled = [];
    const onUnhandled = err => unhandled.push(err);
    process.on('unhandledRejection', onUnhandled);

    const bridge = createMobileBridge({
        dir,
        bindHost: '127.0.0.1',
        selectLanIp: () => '127.0.0.1',
        portMapperFactory: () => ({
            map: async () => {},
            externalIp: async () => null,
            unmap: async () => {},
            close: async () => {}
        }),
        getState: () => {
            if (throwOnGetState) throw new Error('boom');
            return { savedRooms: [], activeRoom: null, channels: [], messages: [], members: [] };
        }
    });

    try {
        const started = await bridge.setEnabled(true);
        const certPem = JSON.parse(fs.readFileSync(path.join(dir, 'cert.json'), 'utf8')).certPem;
        const base = `https://127.0.0.1:${started.port}`;
        const token = new URL(bridge.getPairingInfo().lanUrl).searchParams.get('t');
        const pairRes = await httpsReq(`${base}/api/pair`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, label: 'ErrTest' })
        });
        const cookie = pairRes.headers['set-cookie'][0].split(';')[0];

        const badMedia = await httpsReq(`${base}/api/media/%E0%A4%A`, {
            ca: certPem,
            headers: { Cookie: cookie }
        });
        assert.equal(badMedia.status, 400);

        throwOnGetState = true;
        const errRooms = await httpsReq(`${base}/api/rooms`, {
            ca: certPem,
            headers: { Cookie: cookie }
        });
        assert.equal(errRooms.status, 500);

        await new Promise(r => setTimeout(r, 20));
        assert.equal(unhandled.length, 0, 'must not emit unhandledRejection');
    } finally {
        process.off('unhandledRejection', onUnhandled);
        await bridge.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('mobile bridge: setupUpnp ignores stale start generation after stop/start', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bridge-upnp-'));
    let resolveFirstMap;
    let firstUnmapped = false;
    let firstClosed = false;
    let mapperCalls = 0;

    const bridge = createMobileBridge({
        dir,
        bindHost: '127.0.0.1',
        selectLanIp: () => '127.0.0.1',
        portMapperFactory: () => {
            mapperCalls++;
            if (mapperCalls === 1) {
                return {
                    map: () => new Promise(r => { resolveFirstMap = r; }),
                    externalIp: async () => '203.0.113.99',
                    unmap: async () => { firstUnmapped = true; },
                    close: async () => { firstClosed = true; }
                };
            }
            return {
                map: async () => {},
                externalIp: async () => '198.51.100.2',
                unmap: async () => {},
                close: async () => {}
            };
        }
    });

    try {
        await bridge.start();
        while (!resolveFirstMap) await new Promise(r => setTimeout(r, 10));
        await bridge.stop();
        await bridge.start();
        for (let i = 0; i < 40 && bridge.getStatus().upnpStatus === 'mapping'; i++) {
            await new Promise(r => setTimeout(r, 15));
        }
        assert.equal(bridge.getStatus().externalIp, '198.51.100.2');

        // Resolve stale first mapper
        resolveFirstMap();
        await new Promise(r => setTimeout(r, 30));

        assert.equal(firstUnmapped, true, 'stale mapper must be unmapped');
        assert.equal(firstClosed, true, 'stale mapper must be closed');
        assert.equal(bridge.getStatus().externalIp, '198.51.100.2');
        assert.equal(bridge.getStatus().upnpStatus, 'mapped');
    } finally {
        await bridge.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('mobile bridge: caps concurrent SSE clients', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bridge-sse-'));
    const bridge = createMobileBridge({
        dir,
        bindHost: '127.0.0.1',
        selectLanIp: () => '127.0.0.1',
        maxSseClients: 2,
        portMapperFactory: () => ({
            map: async () => {},
            externalIp: async () => null,
            unmap: async () => {},
            close: async () => {}
        })
    });

    const openReqs = [];
    try {
        const started = await bridge.start();
        const certPem = JSON.parse(fs.readFileSync(path.join(dir, 'cert.json'), 'utf8')).certPem;
        const base = `https://127.0.0.1:${started.port}`;
        const token = new URL(bridge.getPairingInfo().lanUrl).searchParams.get('t');
        const pairRes = await httpsReq(`${base}/api/pair`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, label: 'SseTest' })
        });
        const cookie = pairRes.headers['set-cookie'][0].split(';')[0];

        const openSse = () => new Promise(resolve => {
            const req = https.request(`${base}/api/events`, {
                headers: { Cookie: cookie },
                ca: certPem
            }, res => {
                openReqs.push(req);
                resolve(res.statusCode);
            });
            req.end();
        });

        assert.equal(await openSse(), 200);
        assert.equal(await openSse(), 200);
        assert.equal(await openSse(), 503);
    } finally {
        for (const req of openReqs) req.destroy();
        await bridge.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('waitForWindowReload resolves and cleans listeners on load, fail, closed, and timeout', async () => {
    function makeWin(onReload) {
        const win = new EventEmitter();
        win.webContents = new EventEmitter();
        win.webContents.reload = () => onReload?.(win);
        return win;
    }

    const w1 = makeWin(w => setImmediate(() => w.webContents.emit('did-finish-load')));
    await waitForWindowReload(w1, 200);
    assert.equal(w1.webContents.listenerCount('did-finish-load'), 0);
    assert.equal(w1.webContents.listenerCount('did-fail-load'), 0);
    assert.equal(w1.listenerCount('closed'), 0);

    const w2 = makeWin(w => setImmediate(() => w.webContents.emit('did-fail-load')));
    await waitForWindowReload(w2, 200);
    assert.equal(w2.webContents.listenerCount('did-finish-load'), 0);

    const w3 = makeWin(w => setImmediate(() => w.emit('closed')));
    await waitForWindowReload(w3, 200);
    assert.equal(w3.listenerCount('closed'), 0);

    const w4 = makeWin(() => {});
    await waitForWindowReload(w4, 30);
    assert.equal(w4.webContents.listenerCount('did-finish-load'), 0);
    assert.equal(w4.webContents.listenerCount('did-fail-load'), 0);
    assert.equal(w4.listenerCount('closed'), 0);

    let destroyed = false;
    const contents5 = new EventEmitter();
    contents5.isDestroyed = () => destroyed;
    contents5.reload = () => setImmediate(() => {
        destroyed = true;
        w5.emit('closed');
    });
    const w5 = new EventEmitter();
    Object.defineProperty(w5, 'webContents', {
        get() {
            if (destroyed) throw new TypeError('Object has been destroyed');
            return contents5;
        }
    });
    w5.isDestroyed = () => destroyed;
    await waitForWindowReload(w5, 200);
});

test('mobile bridge: serves GET /logo.svg from staticDir with image/svg+xml', { timeout: 5000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bridge-logo-'));
    const bridge = createMobileBridge({
        dir,
        bindHost: '127.0.0.1',
        selectLanIp: () => '127.0.0.1',
        portMapperFactory: () => ({
            map: async () => {},
            externalIp: async () => null,
            unmap: async () => {},
            close: async () => {}
        })
    });
    try {
        const started = await bridge.start();
        const certPem = JSON.parse(fs.readFileSync(path.join(dir, 'cert.json'), 'utf8')).certPem;
        const res = await httpsReq(`https://127.0.0.1:${started.port}/logo.svg`, { ca: certPem });
        assert.equal(res.status, 200);
        assert.equal(res.headers['content-type'], 'image/svg+xml');
        assert.match(res.body.toString('utf8'), /<svg\b/);
    } finally {
        await bridge.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('mobile bridge: serves /ca.cer, PNG app icons, and /sw.js with Service-Worker-Allowed', { timeout: 5000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bridge-pwa-'));
    const bridge = createMobileBridge({
        dir,
        bindHost: '127.0.0.1',
        selectLanIp: () => '127.0.0.1',
        portMapperFactory: () => ({
            map: async () => {},
            externalIp: async () => null,
            unmap: async () => {},
            close: async () => {}
        })
    });
    try {
        const started = await bridge.start();
        const certPem = JSON.parse(fs.readFileSync(path.join(dir, 'cert.json'), 'utf8')).certPem;
        const base = `https://127.0.0.1:${started.port}`;

        const caRes = await httpsReq(`${base}/ca.cer`, { ca: certPem });
        assert.equal(caRes.status, 200);
        assert.equal(caRes.headers['content-type'], 'application/x-x509-ca-cert');
        assert.match(caRes.headers['content-disposition'] || '', /asscrack-bridge-ca\.cer/);
        const caX509 = new crypto.X509Certificate(caRes.body);
        assert.equal(caX509.ca, true);

        for (const iconPath of ['/apple-touch-icon.png', '/icon-192.png', '/icon-512.png']) {
            const res = await httpsReq(`${base}${iconPath}`, { ca: certPem });
            assert.equal(res.status, 200, `${iconPath} must return 200`);
            assert.equal(res.headers['content-type'], 'image/png');
            assert.equal(res.headers['cache-control'], 'public, max-age=86400');
            assert.deepEqual([...res.body.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47]);
        }

        const swRes = await httpsReq(`${base}/sw.js`, { ca: certPem });
        assert.equal(swRes.status, 200);
        assert.equal(swRes.headers['content-type'], 'application/javascript; charset=utf-8');
        assert.equal(swRes.headers['cache-control'], 'no-store');
        assert.equal(swRes.headers['service-worker-allowed'], '/');
    } finally {
        await bridge.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('mobile bridge: auth gates and serves /api/wordle, /api/wordle/guess, /api/wordle/share, /api/avatar/:hash, and SSE wordle/typing', { timeout: 5000 }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bridge-wordle-'));
    const validHash = 'a'.repeat(64);
    const shortHash = '0123456789abcdef';
    const png = fakePngBytes();
    const guesses = [];
    let shared = false;

    const wordleView = () => ({
        day: '2026-11-30',
        puzzleNumber: 1990,
        puzzleStatus: 'ready',
        status: guesses.length ? 'won' : 'playing',
        guesses: guesses.map(w => ({ word: w, marks: 'ggggg' })),
        maxGuesses: 6,
        shared,
        shareText: guesses.length ? 'Wordle 2026-11-30 1/6\n🟩🟩🟩🟩🟩' : null,
        stats: { current: 1, best: 1, played: 1, won: 1 },
        groupStreak: { current: 1, best: 1 },
        scoreboard: []
    });

    const bridge = createMobileBridge({
        dir,
        bindHost: '127.0.0.1',
        selectLanIp: () => '127.0.0.1',
        portMapperFactory: () => ({
            map: async () => {},
            externalIp: async () => null,
            unmap: async () => {},
            close: async () => {}
        }),
        getWordle: async () => wordleView(),
        guessWordle: async word => {
            guesses.push(word);
            return wordleView();
        },
        shareWordle: async () => {
            shared = true;
            return wordleView();
        },
        getAvatar: async hash => (hash === validHash || hash === shortHash ? { bytes: png, mime: 'image/png' } : null)
    });

    try {
        const started = await bridge.start();
        const certPem = JSON.parse(fs.readFileSync(path.join(dir, 'cert.json'), 'utf8')).certPem;
        const base = `https://127.0.0.1:${started.port}`;

        // Unauthenticated requests must be rejected with 401
        assert.equal((await httpsReq(`${base}/api/wordle`, { ca: certPem })).status, 401);
        assert.equal((await httpsReq(`${base}/api/wordle/guess`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ word: 'crane' })
        })).status, 401);
        assert.equal((await httpsReq(`${base}/api/wordle/share`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json' },
            body: '{}'
        })).status, 401);
        assert.equal((await httpsReq(`${base}/api/avatar/${validHash}`, { ca: certPem })).status, 401);

        // Pair
        const pairing = bridge.getPairingInfo();
        const token = new URL(pairing.lanUrl).searchParams.get('t');
        const pairRes = await httpsReq(`${base}/api/pair`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, label: 'Wordle Phone' })
        });
        assert.equal(pairRes.status, 200);
        const cookie = pairRes.headers['set-cookie'][0].split(';')[0];

        // Avatar hash validation (16-64 hex)
        for (const bad of ['too-short', '0123456789abcde', 'g'.repeat(16), 'a'.repeat(65)]) {
            const badRes = await httpsReq(`${base}/api/avatar/${bad}`, {
                headers: { Cookie: cookie },
                ca: certPem
            });
            assert.equal(badRes.status, 400, `Expected 400 for ${bad}`);
        }
        const missRes = await httpsReq(`${base}/api/avatar/${'b'.repeat(32)}`, {
            headers: { Cookie: cookie },
            ca: certPem
        });
        assert.equal(missRes.status, 404);

        const avRes = await httpsReq(`${base}/api/avatar/${validHash}`, {
            headers: { Cookie: cookie },
            ca: certPem
        });
        assert.equal(avRes.status, 200);
        assert.equal(avRes.headers['content-type'], 'image/png');
        assert.deepEqual(avRes.body, png);

        // Wordle routes
        const getW = await httpsReq(`${base}/api/wordle`, {
            headers: { Cookie: cookie },
            ca: certPem
        });
        assert.equal(getW.status, 200);
        assert.equal(JSON.parse(getW.body.toString('utf8')).status, 'playing');

        const guessW = await httpsReq(`${base}/api/wordle/guess`, {
            method: 'POST',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            ca: certPem,
            body: JSON.stringify({ word: 'crane' })
        });
        assert.equal(guessW.status, 200);
        assert.deepEqual(guesses, ['crane']);
        assert.equal(JSON.parse(guessW.body.toString('utf8')).status, 'won');

        const shareW = await httpsReq(`${base}/api/wordle/share`, {
            method: 'POST',
            headers: { Cookie: cookie, 'Content-Type': 'application/json' },
            ca: certPem,
            body: '{}'
        });
        assert.equal(shareW.status, 200);
        assert.equal(JSON.parse(shareW.body.toString('utf8')).shared, true);

        // SSE wordle and typing events
        const sseEvents = [];
        await new Promise((resolve, reject) => {
            const req = https.request(`${base}/api/events`, {
                headers: { Cookie: cookie },
                ca: certPem
            }, res => {
                assert.equal(res.statusCode, 200);
                let buf = '';
                res.on('data', chunk => {
                    buf += chunk.toString('utf8');
                    let idx;
                    while ((idx = buf.indexOf('\n\n')) !== -1) {
                        const frame = buf.slice(0, idx);
                        buf = buf.slice(idx + 2);
                        const evMatch = /^event:\s*(.+)$/m.exec(frame);
                        const dataMatch = /^data:\s*(.+)$/m.exec(frame);
                        if (evMatch && dataMatch) {
                            sseEvents.push({ event: evMatch[1], data: JSON.parse(dataMatch[1]) });
                        }
                        if (sseEvents.some(e => e.event === 'snapshot') && sseEvents.length === 1) {
                            bridge.broadcast('typing', { peerId: 'p1', name: 'Alice', active: true });
                            bridge.broadcast('wordle', wordleView());
                        }
                        if (sseEvents.some(e => e.event === 'typing') && sseEvents.some(e => e.event === 'wordle')) {
                            req.destroy();
                            resolve();
                        }
                    }
                });
            });
            req.on('error', err => {
                if (err.code !== 'ECONNRESET') reject(err);
            });
            req.end();
        });

        assert.ok(sseEvents.some(e => e.event === 'typing' && e.data.peerId === 'p1' && e.data.active === true));
        assert.ok(sseEvents.some(e => e.event === 'wordle' && e.data.day === '2026-11-30'));
    } finally {
        await bridge.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('mobile bridge: auth gates /api/attachments upload (10 MB cap, magic bytes) and GET /api/attachments/:id/thumb', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-bridge-img-'));
    const uploads = [];
    const png = fakePngBytes();

    const bridge = createMobileBridge({
        dir,
        bindHost: '127.0.0.1',
        selectLanIp: () => '127.0.0.1',
        portMapperFactory: () => ({
            map: async () => {},
            externalIp: async () => null,
            unmap: async () => {},
            close: async () => {}
        }),
        getState: () => ({
            savedRooms: [{ roomId: 'r1', name: 'Lounge' }],
            activeRoom: { roomId: 'r1', name: 'Lounge' },
            channels: [{ id: 'general', name: 'general' }],
            activeChannelId: 'general',
            messages: [],
            members: []
        }),
        sendAttachment: async ({ bytes, mime, ext, name, caption, channelId }) => {
            uploads.push({ size: bytes.length, mime, ext, name, caption, channelId });
            return { id: `m-${uploads.length}`, text: caption, channelId, attachment: { id: 'att-1', kind: 'image', name } };
        },
        getMediaPreview: async ({ id }) => (id === 'att-1' ? { bytes: png, mime: 'image/png' } : null)
    });

    try {
        await bridge.init();
        const started = await bridge.setEnabled(true);
        const certPem = JSON.parse(fs.readFileSync(path.join(dir, 'cert.json'), 'utf8')).certPem;
        const base = `https://127.0.0.1:${started.port}`;

        // Unauthenticated requests must be rejected
        assert.equal((await httpsReq(`${base}/api/attachments`, { method: 'POST', ca: certPem, body: png })).status, 401);
        assert.equal((await httpsReq(`${base}/api/attachments/att-1/thumb`, { ca: certPem })).status, 401);

        const pairing = bridge.getPairingInfo();
        const token = new URL(pairing.lanUrl).searchParams.get('t');
        const pairRes = await httpsReq(`${base}/api/pair`, {
            method: 'POST',
            ca: certPem,
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token, label: 'Photo Phone' })
        });
        assert.equal(pairRes.status, 200);
        const cookie = pairRes.headers['set-cookie'][0].split(';')[0];

        // Empty and non-image payloads must be rejected
        const emptyRes = await httpsReq(`${base}/api/attachments`, {
            method: 'POST',
            ca: certPem,
            headers: { Cookie: cookie, 'Content-Type': 'image/png' },
            body: Buffer.alloc(0)
        });
        assert.equal(emptyRes.status, 400);

        const badMagicRes = await httpsReq(`${base}/api/attachments`, {
            method: 'POST',
            ca: certPem,
            headers: { Cookie: cookie, 'Content-Type': 'image/png' },
            body: Buffer.from('not-an-image-payload-at-all')
        });
        assert.equal(badMagicRes.status, 400);

        // Over 10 MB must be rejected with 413
        const overCap = Buffer.alloc(10 * 1024 * 1024 + 1);
        png.copy(overCap, 0);
        const overRes = await httpsReq(`${base}/api/attachments`, {
            method: 'POST',
            ca: certPem,
            headers: { Cookie: cookie, 'Content-Type': 'image/png' },
            body: overCap
        });
        assert.equal(overRes.status, 413);

        // Valid PNG, JPEG, WebP, GIF magic bytes succeed
        const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
        const webp = Buffer.from('RIFF\x24\x00\x00\x00WEBP', 'latin1');
        const gif = Buffer.from('GIF89a\x01\x00\x01\x00\x00\x00\x00;', 'latin1');
        const cases = [
            { bytes: png, expectedMime: 'image/png', expectedExt: '.png', name: 'snap.png', caption: 'hi' },
            { bytes: jpeg, expectedMime: 'image/jpeg', expectedExt: '.jpg', name: 'cam.jpg', caption: '' },
            { bytes: webp, expectedMime: 'image/webp', expectedExt: '.webp', name: 'pic.webp', caption: 'yo' },
            { bytes: gif, expectedMime: 'image/gif', expectedExt: '.gif', name: 'anim.gif', caption: '' }
        ];
        for (const c of cases) {
            const q = new URLSearchParams({ channelId: 'general', name: c.name, caption: c.caption });
            const res = await httpsReq(`${base}/api/attachments?${q}`, {
                method: 'POST',
                ca: certPem,
                headers: { Cookie: cookie, 'Content-Type': 'application/octet-stream' },
                body: c.bytes
            });
            assert.equal(res.status, 200, `Expected 200 for ${c.expectedMime}`);
            const parsed = JSON.parse(res.body.toString('utf8'));
            assert.equal(parsed.ok, true);
        }
        assert.equal(uploads.length, 4);
        assert.deepEqual(uploads.map(u => [u.mime, u.ext]), [
            ['image/png', '.png'],
            ['image/jpeg', '.jpg'],
            ['image/webp', '.webp'],
            ['image/gif', '.gif']
        ]);

        // Authenticated thumbnail route
        const thumbRes = await httpsReq(`${base}/api/attachments/att-1/thumb?messageId=m-1`, {
            ca: certPem,
            headers: { Cookie: cookie }
        });
        assert.equal(thumbRes.status, 200);
        assert.equal(thumbRes.headers['content-type'], 'image/png');
        assert.equal(thumbRes.headers['x-content-type-options'], 'nosniff');
        assert.deepEqual(thumbRes.body, png);

        assert.equal((await httpsReq(`${base}/api/attachments/missing/thumb`, { ca: certPem, headers: { Cookie: cookie } })).status, 404);
        assert.equal((await httpsReq(`${base}/api/attachments/%E0%A4%A/thumb`, { ca: certPem, headers: { Cookie: cookie } })).status, 400);
    } finally {
        await bridge.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
