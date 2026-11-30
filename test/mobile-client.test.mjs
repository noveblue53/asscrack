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

function loadMobileApp({ fetchImpl, storage = {}, standalone = false } = {}) {
    const { document, window, Event } = createDom([
        { id: 'theme-color-meta', tag: 'meta' },
        { id: 'pair-screen', children: [
            { id: 'pair-form', tag: 'form', children: [
                { id: 'pair-token', tag: 'input' },
                { id: 'pair-label', tag: 'input' },
                { id: 'pair-error', hidden: true },
                { id: 'pair-submit', tag: 'button' },
                { id: 'pair-install-btn', tag: 'button' }
            ] }
        ] },
        { id: 'app-screen', hidden: true, children: [
            { id: 'nav-btn', tag: 'button' },
            { id: 'room-title' },
            { id: 'channel-subtitle' },
            { id: 'channel-select', tag: 'select', hidden: true },
            { id: 'conn-dot' },
            { id: 'guard-banner', hidden: true },
            { id: 'empty-room', children: [{ id: 'empty-open-rooms', tag: 'button' }] },
            { id: 'messages', tag: 'ul', hidden: true },
            { id: 'jump-latest', tag: 'button', hidden: true, children: [{ id: 'jump-unread', tag: 'span' }] },
            { id: 'typing-bar', hidden: true },
            { id: 'whisper-bar', hidden: true, children: [
                { id: 'whisper-label' },
                { id: 'whisper-clear', tag: 'button' }
            ] },
            { id: 'composer', tag: 'form', hidden: true, children: [
                { id: 'photo-input', tag: 'input', hidden: true },
                { id: 'photo-btn', tag: 'button' },
                { id: 'msg-input', tag: 'input' }
            ] },
            { id: 'rooms-drawer', hidden: true, children: [
                { id: 'rooms-close', tag: 'button' },
                { id: 'rooms-list', tag: 'ul' },
                { id: 'channels-section', hidden: true, children: [{ id: 'channels-list', tag: 'ul' }] },
                { id: 'wordle-open-btn', tag: 'button', hidden: true },
                { id: 'theme-open-btn', tag: 'button', children: [{ id: 'theme-current-label', tag: 'span' }] },
                { id: 'install-open-btn', tag: 'button' },
                { id: 'leave-room-btn', tag: 'button', hidden: true },
                { id: 'logout-btn', tag: 'button' }
            ] },
            { id: 'wordle-modal', hidden: true, children: [
                { id: 'wordle-close', tag: 'button' },
                { id: 'wordle-meta' },
                { id: 'wordle-status' },
                { id: 'wordle-grid' },
                { id: 'wordle-keyboard' },
                { id: 'wordle-share-btn', tag: 'button', hidden: true },
                { id: 'wordle-scoreboard', tag: 'ul' }
            ] },
            { id: 'members-drawer', hidden: true, children: [
                { id: 'drawer-members-count', tag: 'span' },
                { id: 'members-close', tag: 'button' },
                { id: 'members-list', tag: 'ul' }
            ] },
            { id: 'members-btn', tag: 'button', children: [{ id: 'members-count', tag: 'span' }] },
            { id: 'theme-modal', hidden: true, children: [
                { id: 'theme-close', tag: 'button' },
                { id: 'theme-grid' },
                { id: 'theme-crt', tag: 'input' }
            ] },
            { id: 'install-modal', hidden: true, children: [
                { id: 'install-close', tag: 'button' },
                { id: 'install-prompt-btn', tag: 'button', hidden: true },
                { id: 'install-cert-link', tag: 'a' },
                { id: 'install-skip-btn', tag: 'button' }
            ] },
            { id: 'image-modal', hidden: true, children: [{ id: 'image-modal-img', tag: 'img' }] }
        ] }
    ]);

    const store = new Map(Object.entries(storage));
    window.localStorage = {
        getItem: k => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: k => store.delete(k)
    };
    window.location = { search: '' };
    window.history = { replaceState() {} };
    window.navigator = { standalone };
    window.dispatchEvent = ev => {
        ev.target ??= window;
        window._fire(ev, true);
        window._fire(ev, false);
        return !ev.defaultPrevented;
    };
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
        assert.equal(app.el('members-count').textContent, '1');

        // Bug 1: live members SSE event updates UI
        es.emit('members', {
            members: [
                { peerId: 'p1', name: 'Alice', isHost: true },
                { peerId: 'p2', name: 'Bob', presence: { state: 'busy', note: 'Coding' } }
            ]
        });
        assert.equal(app.el('members-count').textContent, '2');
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

test('mobile app: desktop themes, CRT toggle, message grouping, buddy list, channel select, and jump-to-latest', { timeout: 5000 }, async () => {
    const app = loadMobileApp({
        fetchImpl: async url => {
            if (url.startsWith('/api/messages?channelId=random')) {
                return {
                    ok: true,
                    status: 200,
                    json: async () => ({
                        channelId: 'random',
                        messages: [{ id: 'r1', from: 'Alice', text: 'welcome to random', time: 5000, channelId: 'random' }]
                    })
                };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
    });

    try {
        await flush();
        const es = app.mocks.instances[0];

        // 1. Default theme is aero-classic and theme gallery switches & persists theme + CRT
        assert.equal(app.document.documentElement.dataset.theme, 'aero-classic');
        assert.equal(app.el('theme-current-label').textContent, 'Aero Classic');
        assert.equal(app.el('theme-grid').children.length, 9);

        const nightBtn = app.el('theme-grid').querySelectorAll('button').find(b => b.textContent.includes('Aero Night'));
        assert.ok(nightBtn, 'Aero Night choice must exist');
        nightBtn.click();
        assert.equal(app.document.documentElement.dataset.theme, 'aero-night');
        assert.equal(app.window.localStorage.getItem('asscrack.theme.v1'), 'aero-night');
        assert.equal(app.el('theme-color-meta').getAttribute('content'), '#18487d');
        assert.equal(app.el('theme-current-label').textContent, 'Aero Night');

        const crtInput = app.el('theme-crt');
        crtInput.checked = true;
        crtInput.dispatchEvent(new app.Event('change'));
        assert.equal(app.document.documentElement.dataset.crt, 'true');
        assert.equal(app.window.localStorage.getItem('asscrack.crt.v1'), 'true');
        crtInput.checked = false;
        crtInput.dispatchEvent(new app.Event('change'));
        assert.equal(app.document.documentElement.dataset.crt, undefined);

        // 2. Snapshot renders desktop buddy list, inline channel select, and grouped chat bubbles
        const t0 = 1_700_000_000_000;
        es.emit('snapshot', {
            savedRooms: [{ roomId: 'r1', name: 'Lounge' }],
            activeRoom: { roomId: 'r1', name: 'Lounge', topic: 'Chill' },
            channels: [{ id: 'general', name: 'general' }, { id: 'random', name: 'random' }],
            activeChannelId: 'general',
            selfPeerId: 'self-1',
            selfName: 'Me',
            members: [
                { peerId: 'self-1', name: 'Me', isHost: false, presence: { state: 'available', note: '' } },
                { peerId: 'p1', name: 'Alice', isHost: true, presence: { state: 'away', note: 'BRB' } }
            ],
            messages: [
                { id: 'm1', from: 'Alice', text: 'first', time: t0, channelId: 'general' },
                { id: 'm2', from: 'Alice', text: 'second', time: t0 + 60_000, channelId: 'general' },
                { id: 'm3', from: 'Me', text: 'mine', time: t0 + 90_000, own: true, channelId: 'general' }
            ]
        });

        // Buddy list check
        assert.equal(app.el('drawer-members-count').textContent, '2');
        const buddyRows = app.el('members-list').children;
        assert.equal(buddyRows.length, 2);
        assert.equal(buddyRows[0].classList.contains('self'), true);
        assert.ok(buddyRows[0].querySelector('.avatar'), 'buddy row must render .avatar');
        assert.match(buddyRows[0].textContent, /\(you\)/);
        assert.equal(buddyRows[0].querySelector('button').disabled, true);
        assert.ok(buddyRows[1].querySelector('.host-mark'), 'host buddy must show .host-mark');
        assert.equal(buddyRows[1].querySelector('.presence-mark').getAttribute('data-presence'), 'away');

        // Message grouping and name color check
        const msgItems = app.el('messages').children;
        assert.equal(msgItems.length, 3);
        assert.equal(msgItems[0].classList.contains('cont'), false);
        assert.ok(msgItems[0].querySelector('.from').className.match(/\bnc[0-7]\b/), 'sender name must have nc0-nc7');
        assert.ok(msgItems[0].querySelector('.bubble-text'), 'message must use .bubble-text');
        assert.equal(msgItems[1].classList.contains('cont'), true, 'consecutive message within 5 min must have .cont');
        assert.equal(msgItems[2].classList.contains('own'), true);
        assert.equal(msgItems[2].querySelector('.from'), null, 'own non-whisper message hides .from');

        // 3. Inline channel-select switches channel
        const select = app.el('channel-select');
        assert.equal(select.hidden, false);
        assert.equal(select.children.length, 2);
        select.value = 'random';
        select.dispatchEvent(new app.Event('change'));
        await flush();
        assert.match(app.el('channel-subtitle').textContent, /^#random/);
        assert.equal(app.el('msg-input').getAttribute('placeholder') ?? app.el('msg-input').placeholder, 'Message #random');
        assert.match(app.el('messages').textContent, /welcome to random/);

        // 4. Floating jump-to-latest when scrolled up
        const listEl = app.el('messages');
        listEl.scrollHeight = 600;
        listEl.clientHeight = 200;
        listEl.scrollTop = 100;
        es.emit('message', { id: 'r2', from: 'Alice', text: 'new while scrolled up', time: t0 + 120_000, channelId: 'random' });
        assert.equal(listEl.scrollTop, 100, 'scrollTop must stay at user reading position');
        assert.equal(app.el('jump-latest').hidden, false);
        assert.equal(app.el('jump-unread').textContent, '1');

        app.el('jump-latest').click();
        assert.equal(app.el('jump-latest').hidden, true);
        assert.equal(listEl.scrollTop, listEl.scrollHeight);
    } finally {
        app.mocks.restore();
    }
});

test('mobile PWA: extracts pairing URL token, opens/closes install modal, wires beforeinstallprompt, and hides button in standalone', { timeout: 5000 }, async () => {
    const pairBodies = [];
    const mocks = installMockGlobals({
        fetchImpl: async (url, opts) => {
            if (url === '/api/pair') {
                pairBodies.push(JSON.parse(opts.body));
                return { ok: true, status: 200, json: async () => ({ ok: true }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
    });
    try {
        const transport = createBridgeTransport();
        await transport.pair('https://192.168.1.5:41234/pair?t=tok123', 'iPhone');
        assert.deepEqual(pairBodies, [{ token: 'tok123', label: 'iPhone' }]);
    } finally {
        mocks.restore();
    }

    const app = loadMobileApp({ standalone: false });
    try {
        await flush();
        assert.equal(app.el('install-modal').hidden, false);
        assert.equal(app.el('install-open-btn').hidden, false);
        assert.equal(app.el('pair-install-btn').hidden, false);

        app.el('install-skip-btn').click();
        assert.equal(app.el('install-modal').hidden, true);
        assert.equal(app.window.localStorage.getItem('asscrack.installPrompted.v1'), '1');

        app.el('install-open-btn').click();
        assert.equal(app.el('install-modal').hidden, false);

        const esc = new app.Event('keydown');
        esc.key = 'Escape';
        app.document.dispatchEvent(esc);
        assert.equal(app.el('install-modal').hidden, true);

        app.el('pair-install-btn').click();
        assert.equal(app.el('install-modal').hidden, false);
        app.document.dispatchEvent(esc);
        assert.equal(app.el('install-modal').hidden, true);

        let promptCalled = false;
        const bip = new app.Event('beforeinstallprompt');
        bip.prompt = async () => { promptCalled = true; };
        bip.userChoice = Promise.resolve({ outcome: 'accepted' });
        app.window.dispatchEvent(bip);

        assert.equal(app.el('install-prompt-btn').hidden, false);
        app.el('install-prompt-btn').click();
        await flush();
        assert.equal(promptCalled, true);
    } finally {
        app.mocks.restore();
    }

    const repeatApp = loadMobileApp({
        standalone: false,
        storage: { 'asscrack.installPrompted.v1': '1' }
    });
    try {
        await flush();
        assert.equal(repeatApp.el('install-modal').hidden, true);
    } finally {
        repeatApp.mocks.restore();
    }

    const standaloneApp = loadMobileApp({ standalone: true });
    try {
        await flush();
        assert.equal(standaloneApp.el('install-modal').hidden, true);
        assert.equal(standaloneApp.el('install-open-btn').hidden, true);
        assert.equal(standaloneApp.el('pair-install-btn').hidden, true);
    } finally {
        standaloneApp.mocks.restore();
    }
});

test('mobile PWA: renders avatars in members/chat, live typing indicator above composer, and Wordle modal', { timeout: 5000 }, async () => {
    const aliceHash = 'a'.repeat(64);
    const guessBodies = [];
    let shareCalls = 0;
    let wordleState = {
        day: '2026-11-30',
        puzzleNumber: 1990,
        puzzleStatus: 'ready',
        status: 'playing',
        guesses: [],
        maxGuesses: 6,
        shared: false,
        shareText: null,
        stats: { current: 2, best: 4, played: 5, won: 4 },
        groupStreak: { current: 2, best: 3 },
        scoreboard: [
            { playerId: 'p1', name: 'Alice', status: 'won', guesses: 3, streak: 2, avatarHash: aliceHash }
        ]
    };

    const app = loadMobileApp({
        standalone: true,
        fetchImpl: async (url, opts) => {
            if (url === '/api/session') return { ok: true, status: 200, json: async () => ({ ok: true }) };
            if (url === '/api/wordle') return { ok: true, status: 200, json: async () => wordleState };
            if (url === '/api/wordle/guess') {
                const body = JSON.parse(opts.body);
                guessBodies.push(body);
                wordleState = {
                    ...wordleState,
                    status: 'won',
                    guesses: [{ word: body.word, marks: 'ggggg' }],
                    shareText: 'Wordle 2026-11-30 1/6\n🟩🟩🟩🟩🟩'
                };
                return { ok: true, status: 200, json: async () => wordleState };
            }
            if (url === '/api/wordle/share') {
                shareCalls += 1;
                wordleState = { ...wordleState, shared: true };
                return { ok: true, status: 200, json: async () => wordleState };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
    });

    try {
        await flush();
        const es = app.mocks.instances[0];
        es.emit('snapshot', {
            savedRooms: [{ roomId: 'r1', name: 'Lounge' }],
            activeRoom: { roomId: 'r1', name: 'Lounge', topic: '' },
            channels: [{ id: 'general', name: 'general' }],
            activeChannelId: 'general',
            messages: [
                { id: 'm1', from: 'Alice', peerId: 'p1', text: 'hi', time: 1000, channelId: 'general', avatarHash: aliceHash },
                { id: 'm2', from: 'Bob', peerId: 'p2', text: 'hey', time: 1001, channelId: 'general', avatarHash: 'invalid-hash' }
            ],
            members: [
                { peerId: 'p1', name: 'Alice', isHost: true, avatarHash: aliceHash },
                { peerId: 'p2', name: 'Bob', isHost: false, avatarHash: null }
            ],
            selfPeerId: 'self-1',
            selfName: 'Me'
        });

        // Avatars in members list
        const memberRows = app.el('members-list').children;
        assert.equal(memberRows.length, 2);
        const aliceAvatar = memberRows[0].children[0].children[0];
        const aliceImg = aliceAvatar.children.find(c => c.tagName === 'IMG');
        assert.ok(aliceImg, 'Alice member row must render an <img> avatar');
        assert.equal(aliceImg.src, `/api/avatar/${aliceHash}`);
        const bobAvatar = memberRows[1].children[0].children[0];
        assert.equal(bobAvatar.children.some(c => c.tagName === 'IMG'), false, 'Bob without avatarHash must not render <img>');

        // Avatars in chat messages
        const msgItems = app.el('messages').children;
        assert.equal(msgItems.length, 2);
        const aliceFrom = msgItems[0].children[0];
        const aliceMsgImg = aliceFrom.children.find(c => c.tagName === 'IMG');
        assert.ok(aliceMsgImg, 'Alice message must render an <img> avatar');
        assert.equal(aliceMsgImg.src, `/api/avatar/${aliceHash}`);
        const bobFrom = msgItems[1].children[0];
        assert.equal(bobFrom.children.some(c => c.tagName === 'IMG'), false, 'Invalid avatarHash must not render <img>');

        // Live typing indicator above composer
        assert.equal(app.el('typing-bar').hidden, true);
        es.emit('typing', { peerId: 'p1', name: 'Alice', active: true });
        assert.equal(app.el('typing-bar').hidden, false);
        assert.equal(app.el('typing-bar').textContent, 'Alice is typing…');
        es.emit('typing', { peerId: 'p2', name: 'Bob', active: true });
        assert.equal(app.el('typing-bar').textContent, 'Alice, Bob are typing…');
        es.emit('typing', { peerId: 'p1', name: 'Alice', active: false });
        assert.equal(app.el('typing-bar').textContent, 'Bob is typing…');
        es.emit('typing', { peerId: 'p2', name: 'Bob', active: false });
        assert.equal(app.el('typing-bar').hidden, true);
        assert.equal(app.el('typing-bar').textContent, '');

        // Wordle modal open, guess, share, and live SSE update
        assert.equal(app.el('wordle-open-btn').hidden, false);
        app.el('wordle-open-btn').click();
        await flush();
        assert.equal(app.el('wordle-modal').hidden, false);
        assert.equal(app.el('wordle-grid').children.length, 6);
        assert.equal(app.el('wordle-scoreboard').children.length, 1);

        // Type 'CRANE' and press Enter on Wordle keyboard
        const keys = [];
        for (const row of app.el('wordle-keyboard').children) {
            for (const btn of row.children) keys.push(btn);
        }
        for (const letter of ['C', 'R', 'A', 'N', 'E', 'Enter']) {
            const keyBtn = keys.find(b => b.dataset.key === letter);
            assert.ok(keyBtn, `Missing key ${letter}`);
            keyBtn.click();
        }
        await flush();
        assert.deepEqual(guessBodies, [{ word: 'crane' }]);
        assert.equal(app.el('wordle-share-btn').hidden, false);

        app.el('wordle-share-btn').click();
        await flush();
        assert.equal(shareCalls, 1);
        assert.equal(app.el('wordle-share-btn').disabled, true);

        es.emit('wordle', {
            ...wordleState,
            scoreboard: [
                ...wordleState.scoreboard,
                { playerId: 'p2', name: 'Bob', status: 'won', guesses: 4, streak: 1, avatarHash: null }
            ]
        });
        assert.equal(app.el('wordle-scoreboard').children.length, 2);

        app.el('wordle-close').click();
        assert.equal(app.el('wordle-modal').hidden, true);
    } finally {
        app.mocks.restore();
    }
});

test('mobile PWA: renders inline image thumbnails, opens image modal, and uploads photo via file input', async () => {
    const htmlSource = await readFile(new URL('../src/mobile/index.html', import.meta.url), 'utf8');
    assert.match(htmlSource, /<input[^>]*id="photo-input"[^>]*type="file"[^>]*accept="image\/\*"/);

    const uploadCalls = [];
    const app = loadMobileApp({
        fetchImpl: async (url, opts = {}) => {
            if (url === '/api/session') return { ok: true, status: 200, json: async () => ({ ok: true }) };
            if (String(url).startsWith('/api/attachments?')) {
                uploadCalls.push({ url, method: opts.method, body: opts.body });
                return { ok: true, status: 200, json: async () => ({ ok: true, record: { id: 'm-up' } }) };
            }
            return { ok: true, status: 200, json: async () => ({ ok: true }) };
        }
    });

    try {
        await flush();
        const es = app.mocks.instances[0];
        es.emit('snapshot', {
            savedRooms: [{ roomId: 'r1', name: 'Lounge' }],
            activeRoom: { roomId: 'r1', name: 'Lounge' },
            channels: [{ id: 'general', name: 'general' }],
            activeChannelId: 'general',
            messages: [
                {
                    id: 'm1',
                    from: 'Alice',
                    text: '',
                    time: 1000,
                    channelId: 'general',
                    attachment: { id: 'att-1', kind: 'image', name: 'cat.png' }
                }
            ],
            members: []
        });
        await flush();

        const msgs = app.el('messages').children;
        assert.equal(msgs.length, 1);
        const bubble = msgs[0].children.find(c => c.className === 'bubble-text');
        const img = bubble.children.find(c => c.tagName === 'IMG' && c.className === 'msg-preview');
        assert.ok(img, 'Inline image preview must be rendered');
        assert.equal(img.src, '/api/attachments/att-1/thumb?messageId=m1');

        // Clicking inline image opens full-screen image modal
        img.click();
        assert.equal(app.el('image-modal').hidden, false);
        assert.equal(app.el('image-modal-img').src, img.src);
        app.el('image-modal').click();
        assert.equal(app.el('image-modal').hidden, true);

        // Oversized (> 10 MB) photo is rejected client-side without uploading
        const photoInput = app.el('photo-input');
        photoInput.files = [{ name: 'huge.png', type: 'image/png', size: 10 * 1024 * 1024 + 1 }];
        photoInput.dispatchEvent(new app.Event('change'));
        await flush();
        assert.equal(uploadCalls.length, 0);
        assert.equal(app.el('guard-banner').hidden, false);

        // Valid photo upload posts to /api/attachments
        const smallFile = { name: 'pic.jpg', type: 'image/jpeg', size: 512 };
        app.el('msg-input').value = 'look at this';
        photoInput.files = [smallFile];
        photoInput.dispatchEvent(new app.Event('change'));
        await flush();
        assert.equal(uploadCalls.length, 1);
        assert.equal(uploadCalls[0].method, 'POST');
        assert.equal(uploadCalls[0].body, smallFile);
        assert.match(uploadCalls[0].url, /\/api\/attachments\?.*channelId=general/);
        assert.match(uploadCalls[0].url, /caption=look\+at\+this|caption=look%20at%20this/);
        assert.equal(app.el('msg-input').value, '');
    } finally {
        app.mocks.restore();
    }
});
