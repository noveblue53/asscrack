import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createBridgeTransport } from '../src/mobile/transport.js';
import { createDom } from './helpers/fake-dom.mjs';

const appSource = await readFile(new URL('../src/mobile/app.js', import.meta.url), 'utf8');
const bridgeUiSource = await readFile(new URL('../src/application/mobile-bridge-ui.js', import.meta.url), 'utf8');

const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
};

function installMockGlobals({ fetchImpl, onEventSourceCreated } = {}) {
    const origEventSource = globalThis.EventSource;
    const origFetch = globalThis.fetch;
    const instances = [];

    class MockEventSource {
        constructor(url, opts) {
            this.url = url;
            this.opts = opts;
            this.closed = false;
            this.listeners = new Map();
            this.onopen = null;
            this.onerror = null;
            instances.push(this);
            onEventSourceCreated?.(this);
        }

        addEventListener(type, fn) {
            let set = this.listeners.get(type);
            if (!set) {
                set = new Set();
                this.listeners.set(type, set);
            }
            set.add(fn);
        }

        emit(type, data) {
            const ev = { data: typeof data === 'string' ? data : JSON.stringify(data) };
            for (const fn of this.listeners.get(type) ?? []) fn(ev);
        }

        close() {
            this.closed = true;
        }
    }

    globalThis.EventSource = MockEventSource;
    globalThis.fetch = fetchImpl;

    return {
        instances,
        restore() {
            globalThis.EventSource = origEventSource;
            globalThis.fetch = origFetch;
        }
    };
}

test('transport: subscribes to members SSE events and dispatches them', async () => {
    const mocks = installMockGlobals({
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) })
    });
    try {
        const transport = createBridgeTransport();
        const received = [];
        transport.onEvent('members', data => received.push(data));

        await transport.connect();
        assert.equal(mocks.instances.length, 1);
        const es = mocks.instances[0];
        assert.equal(es.listeners.has('members'), true, 'EventSource must listen for members');

        es.emit('members', { members: [{ peerId: 'p1', name: 'Alice' }] });
        assert.deepEqual(received, [{ members: [{ peerId: 'p1', name: 'Alice' }] }]);
        transport.disconnect();
    } finally {
        mocks.restore();
    }
});

test('transport: es.onerror checks getSession and stops reconnecting on 401', async () => {
    const fetchCalls = [];
    let sessionStatus = 200;
    const mocks = installMockGlobals({
        fetchImpl: async url => {
            fetchCalls.push(url);
            return {
                ok: sessionStatus >= 200 && sessionStatus < 300,
                status: sessionStatus,
                json: async () => (sessionStatus === 401 ? { error: 'Authentication required' } : { ok: true })
            };
        }
    });
    try {
        const transport = createBridgeTransport();
        const events = [];
        transport.onEvent('connection', d => events.push(['connection', d]));
        transport.onEvent('revoked', d => events.push(['revoked', d]));

        await transport.connect();
        assert.equal(mocks.instances.length, 1);

        // Device revoked while offline -> getSession returns 401
        sessionStatus = 401;
        mocks.instances[0].onerror();
        await flush();

        assert.ok(fetchCalls.includes('/api/session'), 'onerror must check /api/session');
        assert.ok(events.some(([e]) => e === 'revoked'), '401 must emit revoked');
        assert.equal(mocks.instances.length, 1, 'must not open another EventSource after 401');

        // Transient non-401 error should still schedule reconnect
        const transport2 = createBridgeTransport();
        const events2 = [];
        transport2.onEvent('connection', d => events2.push(d));
        sessionStatus = 200;
        await transport2.connect();
        const es2 = mocks.instances[1];
        sessionStatus = 500;
        es2.onerror();
        await flush();
        assert.ok(events2.some(d => d.state === 'reconnecting'));
        transport2.disconnect();
    } finally {
        mocks.restore();
    }
});

function loadMobileApp({ fetchImpl } = {}) {
    const { document, window, Event } = createDom([
        { id: 'pair-screen', children: [
            { id: 'pair-form', tag: 'form', children: [
                { id: 'pair-token', tag: 'input' },
                { id: 'pair-label', tag: 'input' },
                { id: 'pair-error', hidden: true },
                { id: 'pair-submit', tag: 'button' }
            ] }
        ] },
        { id: 'app-screen', hidden: true, children: [
            { id: 'nav-btn', tag: 'button' },
            { id: 'room-title' },
            { id: 'channel-subtitle' },
            { id: 'conn-dot' },
            { id: 'guard-banner', hidden: true },
            { id: 'empty-room', children: [{ id: 'empty-open-rooms', tag: 'button' }] },
            { id: 'messages', tag: 'ul', hidden: true },
            { id: 'typing-bar', hidden: true },
            { id: 'whisper-bar', hidden: true, children: [
                { id: 'whisper-label' },
                { id: 'whisper-clear', tag: 'button' }
            ] },
            { id: 'composer', tag: 'form', hidden: true, children: [
                { id: 'msg-input', tag: 'input' }
            ] },
            { id: 'rooms-drawer', hidden: true, children: [
                { id: 'rooms-close', tag: 'button' },
                { id: 'rooms-list', tag: 'ul' },
                { id: 'channels-section', hidden: true, children: [{ id: 'channels-list', tag: 'ul' }] },
                { id: 'leave-room-btn', tag: 'button', hidden: true },
                { id: 'logout-btn', tag: 'button' }
            ] },
            { id: 'members-drawer', hidden: true, children: [
                { id: 'members-close', tag: 'button' },
                { id: 'members-list', tag: 'ul' }
            ] },
            { id: 'members-btn', tag: 'button' },
            { id: 'image-modal', hidden: true, children: [{ id: 'image-modal-img', tag: 'img' }] }
        ] }
    ]);

    window.location = { search: '' };
    window.history = { replaceState() {} };
    window.window = window;
    window.document = document;

    const mocks = installMockGlobals({
        fetchImpl: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({ ok: true }) }))
    });

    const rewritten = appSource.replace(
        "import { createBridgeTransport } from './transport.js';",
        'const { createBridgeTransport } = globalThis.__deps;'
    );
    const context = {
        window,
        document,
        console,
        Promise,
        Map,
        Set,
        Array,
        Object,
        Date,
        URLSearchParams,
        setTimeout,
        clearTimeout,
        __deps: { createBridgeTransport }
    };
    vm.createContext(context);
    vm.runInContext(rewritten, context, { filename: 'src/mobile/app.js' });

    return {
        document,
        window,
        Event,
        mocks,
        el: id => document.getElementById(id)
    };
}

test('mobile app: updates members on SSE, returns to pair screen on 401, resets whispers on room change, and preserves activeChannelId on reconnect snapshot', async () => {
    let sessionStatus = 200;
    const app = loadMobileApp({
        fetchImpl: async url => {
            if (url === '/api/session') {
                return {
                    ok: sessionStatus === 200,
                    status: sessionStatus,
                    json: async () => (sessionStatus === 401 ? { error: 'Authentication required' } : { ok: true })
                };
            }
            if (url.startsWith('/api/messages?channelId=dev')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        channelId: 'dev',
                        messages: [{ id: 'd1', from: 'Bob', text: 'in dev', time: 1000, channelId: 'dev' }]
                    })
                };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
    });

    try {
        await flush();
        assert.equal(app.el('app-screen').hidden, false);
        assert.equal(app.mocks.instances.length, 1);
        const es = app.mocks.instances[0];

        const baseSnap = {
            savedRooms: [{ roomId: 'r1', name: 'Room 1' }, { roomId: 'r2', name: 'Room 2' }],
            activeRoom: { roomId: 'r1', name: 'Room 1', topic: '' },
            channels: [{ id: 'general', name: 'general' }, { id: 'dev', name: 'dev' }],
            activeChannelId: 'general',
            messages: [{ id: 'g1', from: 'Alice', text: 'in general', time: 900, channelId: 'general' }],
            members: [{ peerId: 'p1', name: 'Alice', isHost: true }],
            selfPeerId: 'self-1',
            selfName: 'Me'
        };
        es.emit('snapshot', baseSnap);
        assert.equal(app.el('members-btn').textContent, 'Peers (1)');

        // Bug 1: live members SSE event updates UI
        es.emit('members', {
            members: [
                { peerId: 'p1', name: 'Alice', isHost: true },
                { peerId: 'p2', name: 'Bob', presence: { state: 'busy', note: 'Coding' } }
            ]
        });
        assert.equal(app.el('members-btn').textContent, 'Peers (2)');
        assert.equal(app.el('members-list').children.length, 2);

        // Bug 4b: switch to #dev channel, then receive reconnect snapshot for same room
        const chButtons = app.el('channels-list').querySelectorAll('button');
        const devBtn = chButtons.find(b => b.textContent.includes('dev'));
        assert.ok(devBtn);
        devBtn.click();
        await flush();
        assert.equal(app.el('channel-subtitle').textContent, '#dev');
        assert.match(app.el('messages').textContent, /in dev/);

        es.emit('snapshot', {
            ...baseSnap,
            activeChannelId: 'general',
            members: [
                { peerId: 'p1', name: 'Alice', isHost: true },
                { peerId: 'p2', name: 'Bob' }
            ],
            messages: [
                { id: 'g1', from: 'Alice', text: 'in general', time: 900, channelId: 'general' },
                { id: 'd1', from: 'Bob', text: 'in dev', time: 1000, channelId: 'dev' }
            ]
        });
        assert.equal(app.el('channel-subtitle').textContent, '#dev', 'reconnect snapshot must preserve selected channel');
        assert.match(app.el('messages').textContent, /in dev/);

        // Bug 4a: select whisper target and receive whisper, then switch room -> whispers & whisperTarget cleared
        const bobBtn = app.el('members-list').querySelectorAll('button')[1];
        bobBtn.click();
        assert.equal(app.el('whisper-bar').hidden, false);
        es.emit('whisper', { id: 'w1', from: 'Bob', text: 'secret', time: 1100 });
        assert.match(app.el('messages').textContent, /secret/);

        es.emit('room-opened', {
            ...baseSnap,
            activeRoom: { roomId: 'r2', name: 'Room 2', topic: '' },
            channels: [{ id: 'general', name: 'general' }],
            members: [
                { peerId: 'p1', name: 'Alice', isHost: true },
                { peerId: 'p2', name: 'Bob' }
            ],
            messages: []
        });
        assert.equal(app.el('whisper-bar').hidden, true, 'whisperTarget must clear on room-opened');
        assert.equal(app.el('messages').textContent.includes('secret'), false, 'whispers must clear on room-opened');

        // Re-select whisper and verify room-left also clears it
        es.emit('whisper', { id: 'w2', from: 'Bob', text: 'secret2', time: 1200 });
        app.el('members-list').querySelectorAll('button')[1].click();
        assert.equal(app.el('whisper-bar').hidden, false);
        es.emit('room-left', {
            savedRooms: baseSnap.savedRooms,
            activeRoom: null,
            channels: [{ id: 'general', name: 'general' }],
            activeChannelId: 'general',
            messages: [],
            members: []
        });
        assert.equal(app.el('whisper-bar').hidden, true, 'whisperTarget must clear on room-left');
        assert.equal(app.el('messages').textContent.includes('secret2'), false, 'whispers must clear on room-left');

        // Bug 3: es.onerror with 401 returns to pair screen
        sessionStatus = 401;
        es.onerror();
        await flush();
        assert.equal(app.el('pair-screen').hidden, false);
        assert.equal(app.el('app-screen').hidden, true);
    } finally {
        app.mocks.restore();
    }
});

test('desktop mobile-bridge-ui: opens dialog, renders state/QR/devices, and handles actions', async () => {
    const { document, window, Event } = createDom([
        { id: 'mobile-bridge-dialog', tag: 'dialog', children: [
            { id: 'mobile-bridge-enabled', tag: 'input' },
            { id: 'mobile-bridge-status' },
            { id: 'mobile-bridge-port', tag: 'input' },
            { id: 'mobile-bridge-host', tag: 'input' },
            { id: 'mobile-bridge-remote-port', tag: 'input' },
            { id: 'mobile-bridge-save-config', tag: 'button' },
            { id: 'mobile-bridge-pairing', hidden: true, children: [
                { id: 'mobile-qr-lan' },
                { id: 'mobile-url-lan', tag: 'input' },
                { id: 'mobile-copy-lan', tag: 'button' },
                { id: 'mobile-qr-remote-card', hidden: true, children: [
                    { id: 'mobile-qr-remote' },
                    { id: 'mobile-url-remote', tag: 'input' },
                    { id: 'mobile-copy-remote', tag: 'button' }
                ] },
                { id: 'mobile-bridge-refresh-qr', tag: 'button' }
            ] },
            { id: 'mobile-bridge-devices', tag: 'ul' },
            { id: 'mobile-bridge-revoke-all', tag: 'button', hidden: true }
        ] }
    ]);

    const dialog = document.getElementById('mobile-bridge-dialog');
    dialog.open = false;
    dialog.showModal = () => { dialog.open = true; };
    document.importNode = node => node;

    let bridgeState = {
        enabled: false,
        running: false,
        port: 0,
        savedPort: 0,
        manualHost: '',
        manualPort: null,
        upnpStatus: 'off',
        devices: []
    };
    const calls = [];
    let changedCb = null;

    window.mobileBridge = {
        getState: async () => ({ ...bridgeState }),
        setEnabled: async enabled => {
            calls.push(['setEnabled', enabled]);
            bridgeState = {
                ...bridgeState,
                enabled,
                running: enabled,
                port: enabled ? 41234 : 0,
                upnpStatus: enabled ? 'mapped' : 'off',
                devices: enabled ? [{ id: 'dev-1', label: 'iPhone', lastSeenAt: 1700000000000 }] : []
            };
            return { ...bridgeState };
        },
        setConfig: async cfg => {
            calls.push(['setConfig', cfg]);
            bridgeState = { ...bridgeState, savedPort: cfg.port, manualHost: cfg.manualHost, manualPort: cfg.manualPort };
            return { ...bridgeState };
        },
        createPairing: async () => ({
            lanUrl: 'https://192.168.1.5:41234/pair?t=abc',
            lanQrSvg: '<svg></svg>',
            remoteUrl: 'https://example.com:41234/pair?t=abc',
            remoteQrSvg: '<svg></svg>'
        }),
        revokeDevice: async id => {
            calls.push(['revokeDevice', id]);
            bridgeState = { ...bridgeState, devices: [] };
            return { ...bridgeState };
        },
        revokeAll: async () => {
            calls.push(['revokeAll']);
            bridgeState = { ...bridgeState, devices: [] };
            return { ...bridgeState };
        },
        onChanged: cb => { changedCb = cb; }
    };
    window.asscrack = { copyText: async text => calls.push(['copyText', text]) };
    window.window = window;
    window.document = document;

    class MockDOMParser {
        parseFromString() {
            const svg = document.createElement('svg');
            svg.nodeName = 'svg';
            return { documentElement: svg };
        }
    }

    const context = { window, document, DOMParser: MockDOMParser, console, Promise, Number, String, Object, Array, Date };
    vm.createContext(context);
    vm.runInContext(bridgeUiSource, context, { filename: 'src/application/mobile-bridge-ui.js' });

    await window.mobileBridgeUi.open();
    assert.equal(dialog.open, true);
    assert.equal(document.getElementById('mobile-bridge-status').textContent, 'Off');
    assert.match(document.getElementById('mobile-bridge-devices').textContent, /No paired devices/);

    const enabledBox = document.getElementById('mobile-bridge-enabled');
    enabledBox.checked = true;
    enabledBox.dispatchEvent(new Event('change'));
    await flush();

    assert.match(document.getElementById('mobile-bridge-status').textContent, /Listening on port 41234 · UPnP open/);
    assert.equal(document.getElementById('mobile-bridge-pairing').hidden, false);
    assert.equal(document.getElementById('mobile-qr-remote-card').hidden, false);
    assert.equal(document.getElementById('mobile-bridge-revoke-all').hidden, false);

    // Revoke single device
    document.getElementById('mobile-bridge-devices').querySelector('button').click();
    await flush();
    assert.deepEqual(calls.find(c => c[0] === 'revokeDevice'), ['revokeDevice', 'dev-1']);
    assert.match(document.getElementById('mobile-bridge-devices').textContent, /No paired devices/);

    // Save config
    document.getElementById('mobile-bridge-port').value = '42000';
    document.getElementById('mobile-bridge-host').value = 'vpn.example.com';
    document.getElementById('mobile-bridge-save-config').click();
    await flush();
    const setCfg = calls.find(c => c[0] === 'setConfig');
    assert.deepEqual(JSON.parse(JSON.stringify(setCfg)), ['setConfig', { port: 42000, manualHost: 'vpn.example.com', manualPort: null }]);

    assert.equal(typeof changedCb, 'function');
});
