import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { createDom } from './helpers/fake-dom.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const settle = async () => {
    for (let i = 0; i < 6; i++) await new Promise(resolve => setTimeout(resolve, 0));
};

function wireDialog(el) {
    if (!el || el.tagName !== 'DIALOG') return;
    el.open = false;
    el.showModal = () => { el.open = true; };
    el.close = () => {
        if (!el.open) return;
        el.open = false;
        el.dispatchEvent(new el.ownerDocument.defaultView.constructor.EventCtor('close', { bubbles: false }));
    };
}

function loadScript(relPath, layout = [], { windowProps = {}, globals = {}, focused = true } = {}) {
    const { document, window, Event } = createDom(layout);
    window.constructor.EventCtor = Event;
    for (const el of document._descendants()) {
        wireDialog(el);
        el.getClientRects = () => (el.hidden ? [] : [{ width: 10, height: 10 }]);
        el.hidePopover = () => { el.hidden = true; };
    }
    document.hasFocus = () => focused;
    window.dispatchEvent = ev => window._fire(ev, false);
    Object.assign(window, { window, document, ...windowProps });

    class Option {
        constructor(text = '', value = '') {
            const el = document.createElement('option');
            el.textContent = text;
            el.value = value;
            return el;
        }
    }

    const observers = [];
    class MutationObserver {
        constructor(cb) { this.cb = cb; observers.push(this); }
        observe() {}
        disconnect() {}
        trigger() { this.cb(); }
    }

    const context = {
        window,
        document,
        Event,
        Option,
        MutationObserver,
        console,
        setTimeout,
        clearTimeout,
        queueMicrotask,
        Promise,
        Number,
        String,
        Boolean,
        Array,
        Object,
        Map,
        Set,
        Math,
        JSON,
        ...globals
    };
    vm.createContext(context);
    const source = readFileSync(path.join(repoRoot, relPath), 'utf8');
    vm.runInContext(source, context, { filename: relPath });
    return { window, document, Event, observers, el: id => document.getElementById(id) };
}

test('music-eval.js evaluates player code and returns sanitized sig/n JSON or null', { timeout: 5000 }, () => {
    let onJobCb = null;
    const replies = [];
    loadScript('src/application/music-eval.js', [], {
        windowProps: {
            musicEval: {
                onJob: cb => { onJobCb = cb; },
                reply: (id, text) => replies.push([id, text])
            }
        }
    });
    assert.equal(typeof onJobCb, 'function');

    onJobCb(1, 'return { sig: "abc", n: "xyz", extra: 99 }');
    onJobCb(2, 'return { sig: 123, n: "only-n" }');
    onJobCb(3, 'return "not-an-object"');
    onJobCb(4, 'throw new Error("boom")');
    onJobCb(5, 'syntax error {{{');

    assert.deepEqual(replies, [
        [1, JSON.stringify({ sig: 'abc', n: 'xyz' })],
        [2, JSON.stringify({ n: 'only-n' })],
        [3, null],
        [4, null],
        [5, null]
    ]);
});

test('startup-ui.js populates startup options, saves changes, handles errors, and opens dialog', { timeout: 5000 }, async () => {
    const layout = [
        { id: 'view-startup', hidden: true },
        { id: 'startup-dialog', tag: 'dialog', children: [
            { id: 'startup-on', tag: 'input' },
            { id: 'startup-choice', tag: 'select' },
            { id: 'startup-entry', tag: 'p' },
            { id: 'startup-status', tag: 'p' }
        ] }
    ];
    const saved = [];
    let currentView = { available: false };
    let failSave = false;
    let failGet = false;
    const api = {
        getStartup: async () => {
            if (failGet) throw new Error('read failed');
            return currentView;
        },
        setStartup: async choice => {
            saved.push(choice);
            if (failSave) throw new Error("Error invoking remote method 'asscrack:set-startup': Error: Denied");
            currentView = { ...currentView, ...choice };
            return currentView;
        }
    };

    const hiddenCtx = loadScript('src/application/startup-ui.js', layout, { windowProps: { asscrack: api } });
    await settle();
    assert.equal(hiddenCtx.el('view-startup').hidden, true);

    currentView = {
        available: true,
        mode: 'room',
        roomId: 'r1',
        archive: 'locked',
        entry: { present: false, enabled: false },
        rooms: [{ roomId: 'r1', name: 'Lounge' }]
    };
    const ctx = loadScript('src/application/startup-ui.js', layout, { windowProps: { asscrack: api } });
    await settle();

    assert.equal(ctx.el('view-startup').hidden, false);
    assert.equal(ctx.el('startup-choice').children.length, 2);
    assert.equal(ctx.el('startup-choice').value, 'room:r1');
    assert.equal(ctx.el('startup-on').checked, true);
    assert.equal(ctx.el('startup-choice').disabled, false);
    assert.equal(ctx.el('startup-entry').textContent, 'Startup entry missing. Turn this off and on again.');
    assert.equal(ctx.el('startup-status').textContent, 'Saved rooms are locked.');

    currentView = {
        available: true,
        mode: 'friends',
        archive: 'open',
        entry: { present: true, enabled: false },
        rooms: [{ roomId: 'r1', name: 'Lounge' }]
    };
    await ctx.window.startupUi.open();
    assert.equal(ctx.el('startup-dialog').open, true);
    assert.equal(ctx.el('startup-entry').textContent, 'Turned off in Task Manager › Startup apps.');
    assert.equal(ctx.el('startup-choice').value, 'friends');

    ctx.el('startup-choice').value = 'room:r1';
    ctx.el('startup-choice').dispatchEvent(new ctx.Event('change'));
    await settle();
    assert.deepEqual(JSON.parse(JSON.stringify(saved.at(-1))), { mode: 'room', roomId: 'r1' });

    ctx.el('startup-on').checked = false;
    ctx.el('startup-on').dispatchEvent(new ctx.Event('change'));
    await settle();
    assert.deepEqual(JSON.parse(JSON.stringify(saved.at(-1))), { mode: 'off' });
    assert.equal(ctx.el('startup-choice').disabled, true);

    failSave = true;
    ctx.el('startup-on').checked = true;
    ctx.el('startup-on').dispatchEvent(new ctx.Event('change'));
    await settle();
    assert.equal(ctx.el('startup-status').textContent, "Couldn't save: Denied");

    ctx.el('startup-dialog').close();
    failGet = true;
    await ctx.window.startupUi.open();
    assert.equal(ctx.el('startup-status').textContent, "Couldn't read this setting.");
});

test('activity-view.js polls activity, filters by peer/transfers, pauses on scroll/select, copies, and restores focus', { timeout: 5000 }, async () => {
    const layout = [
        { id: 'room-options', children: [{ id: 'activity-open', tag: 'button' }] },
        { id: 'room-options-toggle', tag: 'button' },
        { id: 'peer-open', tag: 'button' },
        { id: 'room-activity', tag: 'dialog', children: [
            { id: 'activity-title', tag: 'h2' },
            { id: 'activity-transfers', tag: 'input' },
            { id: 'activity-all', tag: 'button' },
            { id: 'activity-lines', tag: 'textarea' },
            { id: 'activity-pause', tag: 'button' },
            { id: 'activity-copy', tag: 'button' },
            { id: 'activity-close', tag: 'button' },
            { id: 'activity-status', tag: 'span' }
        ] }
    ];
    const queries = [];
    const copied = [];
    let failFetch = false;
    let linesToReturn = ['line 1', 'line 2'];
    const api = {
        getRoomActivity: async (peerId, transfersOnly) => {
            queries.push([peerId, transfersOnly]);
            if (failFetch) throw new Error('offline');
            return linesToReturn;
        },
        copyText: async text => { copied.push(text); }
    };

    const ctx = loadScript('src/application/activity-view.js', layout, { windowProps: { asscrack: api } });
    ctx.el('activity-open').click();
    await settle();

    assert.equal(ctx.el('room-activity').open, true);
    assert.equal(ctx.el('room-options').hidden, true);
    assert.equal(ctx.el('activity-title').textContent, 'Room activity');
    assert.equal(ctx.el('activity-all').hidden, true);
    assert.equal(ctx.el('activity-lines').value, 'line 1\nline 2');
    assert.equal(ctx.el('activity-copy').disabled, false);

    // Select text pauses live follow and copies only selection.
    ctx.el('activity-lines').selectionStart = 0;
    ctx.el('activity-lines').selectionEnd = 6;
    ctx.el('activity-lines').dispatchEvent(new ctx.Event('select'));
    assert.equal(ctx.el('activity-pause').getAttribute('aria-pressed'), 'true');
    assert.equal(ctx.el('activity-pause').textContent, 'Resume live');

    ctx.el('activity-copy').click();
    await settle();
    assert.deepEqual(copied, ['line 1']);
    assert.equal(ctx.el('activity-status').textContent, 'Selection copied');

    // Resume live, then pause on upward scroll.
    ctx.el('activity-pause').click();
    await settle();
    assert.equal(ctx.el('activity-pause').getAttribute('aria-pressed'), 'false');
    ctx.el('activity-lines').scrollHeight = 100;
    ctx.el('activity-lines').clientHeight = 50;
    ctx.el('activity-lines').scrollTop = 10;
    ctx.el('activity-lines').dispatchEvent(new ctx.Event('scroll'));
    assert.equal(ctx.el('activity-pause').getAttribute('aria-pressed'), 'true');

    // Peer filter, transfers toggle, and "All members" reset.
    ctx.window.roomActivity.openPeer('peer-1', 'Alice', ctx.el('peer-open'));
    await settle();
    assert.equal(ctx.el('activity-title').textContent, 'Recent activity · Alice');
    assert.equal(ctx.el('activity-all').hidden, false);
    assert.deepEqual(queries.at(-1), ['peer-1', false]);

    ctx.el('activity-transfers').checked = true;
    ctx.el('activity-transfers').dispatchEvent(new ctx.Event('change'));
    await settle();
    assert.deepEqual(queries.at(-1), ['peer-1', true]);

    ctx.el('activity-all').click();
    await settle();
    assert.equal(ctx.el('activity-title').textContent, 'Room activity');
    assert.equal(ctx.el('activity-all').hidden, true);

    // Fetch error status.
    failFetch = true;
    ctx.el('activity-all').click();
    await settle();
    assert.equal(ctx.el('activity-status').textContent, 'Activity unavailable');

    // Close restores focus to opener if visible, else roomOptionsToggle.
    ctx.el('activity-close').click();
    assert.equal(ctx.el('room-activity').open, false);
    assert.equal(ctx.document.activeElement, ctx.el('peer-open'));

    ctx.el('peer-open').hidden = true;
    ctx.window.roomActivity.openPeer('peer-2', 'Bob', ctx.el('peer-open'));
    await settle();
    ctx.el('activity-close').click();
    assert.equal(ctx.document.activeElement, ctx.el('room-options-toggle'));
});

test('shared-shelf.js renders shelf items, ignores stale revisions, handles row actions and file sharing', { timeout: 5000 }, async () => {
    const layout = [
        { id: 'room-options', children: [{ id: 'openSharedShelf', tag: 'button' }] },
        { id: 'room-options-toggle', tag: 'button' },
        { id: 'frame-transfers', tag: 'button' },
        { id: 'shared-shelf', tag: 'dialog', children: [
            { id: 'share-in-room', tag: 'button' },
            { id: 'shared-file', tag: 'input' },
            { id: 'shared-empty', tag: 'p' },
            { id: 'shared-list', tag: 'ul' },
            { id: 'shared-notice', tag: 'p' },
            { id: 'shared-transfers', tag: 'button', hidden: true }
        ] }
    ];
    ctxSetup: {
        void 0;
    }
    let shelfHandler = null;
    const calls = [];
    let failShare = false;
    const snapshot2 = {
        revision: 2,
        items: [
            { own: true, available: true, state: 'saved', name: 'notes.txt', publisher: 'Me', peerId: 'self-12345678', id: 'f1', size: 100, seeding: true, seedingTo: 2 },
            { own: false, available: true, state: 'receiving', name: 'tool.exe', publisher: 'Bob', peerId: 'peer-87654321', id: 'f2', offerId: 'o2', size: 2048, swarmPeers: 1 },
            { own: false, available: false, state: 'failed', name: 'bad.zip', publisher: 'Cat', peerId: 'peer-00001111', id: 'f3', size: 512, reason: 'Hash mismatch' }
        ]
    };
    const api = {
        refreshShelf: async () => snapshot2,
        onShelf: fn => { shelfHandler = fn; },
        removeSharedFile: async id => { calls.push(['remove', id]); },
        cancelFile: async offerId => { calls.push(['cancel', offerId]); return false; },
        revealFile: async key => { calls.push(['reveal', key]); return { ok: false }; },
        downloadSharedFile: async (peerId, id) => { calls.push(['download', peerId, id]); return false; },
        shareFile: async file => {
            calls.push(['share', file.name]);
            if (failShare) throw new Error('Error: Too large');
        }
    };

    const ctx = loadScript('src/application/shared-shelf.js', layout, {
        windowProps: {
            asscrack: api,
            fileKind: name => name.endsWith('.exe') ? { label: 'EXE', program: true, warning: 'Program file' } : { label: 'ZIP', program: false }
        },
        globals: {
            formatSize: n => `${n} B`
        }
    });
    ctx.el('frame-transfers').setAttribute('aria-expanded', 'false');

    ctx.el('openSharedShelf').click();
    await settle();
    assert.equal(ctx.el('shared-shelf').open, true);
    assert.equal(ctx.el('shared-empty').hidden, true);
    assert.equal(ctx.el('shared-transfers').hidden, false);

    const rows = ctx.el('shared-list').children;
    assert.equal(rows.length, 3);
    assert.equal(rows[0].querySelector('.shared-state').textContent, 'Saved · Seeding (2)');
    assert.equal(rows[0].querySelector('.shared-action').textContent, 'Remove');
    assert.equal(rows[1].classList.contains('program-file'), true);
    assert.equal(rows[1].querySelector('.shared-state').textContent, 'Downloading · 1 seeder');
    assert.equal(rows[2].querySelector('.shared-state').textContent, 'Hash mismatch · Source unavailable');
    assert.equal(rows[2].querySelector('.shared-action').disabled, true);

    // Stale revision 1 is ignored.
    shelfHandler({ revision: 1, items: [] });
    assert.equal(ctx.el('shared-list').children.length, 3);

    // Row actions and notices.
    rows[0].querySelector('.shared-action').click();
    await settle();
    assert.deepEqual(calls.at(-1), ['remove', 'f1']);

    rows[1].querySelector('.shared-action').click();
    await settle();
    assert.deepEqual(calls.at(-1), ['cancel', 'o2']);
    assert.equal(ctx.el('shared-notice').textContent, 'Too late to cancel.');

    // Removing a focused row moves focus to #share-in-room.
    rows[2].querySelector('.shared-action').focus();
    shelfHandler({ revision: 3, items: [] });
    assert.equal(ctx.el('shared-list').children.length, 0);
    assert.equal(ctx.el('shared-empty').hidden, false);
    assert.equal(ctx.document.activeElement, ctx.el('share-in-room'));

    // Sharing a file and error formatting.
    failShare = true;
    ctx.el('shared-file').files = [{ name: 'pic.png' }];
    ctx.el('shared-file').dispatchEvent(new ctx.Event('change'));
    await settle();
    assert.equal(ctx.el('shared-notice').textContent, 'Too large');
    assert.equal(ctx.el('share-in-room').disabled, false);

    // Transfers button closes dialog and clicks #frame-transfers.
    let transfersClicked = 0;
    ctx.el('frame-transfers').addEventListener('click', () => { transfersClicked++; });
    ctx.el('shared-transfers').click();
    assert.equal(ctx.el('shared-shelf').open, false);
    assert.equal(transfersClicked, 1);
    assert.equal(ctx.document.activeElement, ctx.el('frame-transfers'));
});

test('diagnostics-ui.js handles ask, prompt queue/expiry, mark problem, and about save', { timeout: 5000 }, async () => {
    const layout = [
        { id: 'room-options', children: [{ id: 'ask-everyone', tag: 'button' }, { id: 'mark-problem', tag: 'button' }] },
        { id: 'leave-voice', tag: 'button', hidden: true },
        { id: 'mark-problem-voice', tag: 'button', hidden: true },
        { id: 'diag-bar', hidden: true, children: [
            { id: 'diag-bar-text', tag: 'p' }, { id: 'diag-bar-open', tag: 'button', hidden: true }, { id: 'diag-bar-close', tag: 'button' }
        ] },
        { id: 'diag-prompt', tag: 'dialog', children: [
            { id: 'diag-prompt-title', tag: 'h2' }, { id: 'diag-prompt-who', tag: 'p' },
            { id: 'diag-files', tag: 'span' }, { id: 'diag-preview', tag: 'pre' },
            { id: 'diag-prompt-dumps', tag: 'input' }, { id: 'diag-prompt-status', tag: 'p' },
            { id: 'diag-prompt-send', tag: 'button' }, { id: 'diag-prompt-later', tag: 'button' }
        ] },
        { id: 'mark-dialog', tag: 'dialog', children: [
            { id: 'mark-cat-1', tag: 'input', attrs: { name: 'mark-category' } },
            { id: 'mark-status', tag: 'p' }, { id: 'mark-save', tag: 'button' }
        ] },
        { id: 'about-diag-save', tag: 'button' },
        { id: 'about-diag-dumps', tag: 'input' },
        { id: 'about-status', tag: 'p' }
    ];

    let onDiagCb = null;
    let askResult = { ok: true };
    let answerResult = { ok: true };
    let diagSaveResult = { ok: true };
    const calls = [];

    const ctx = loadScript('src/application/diagnostics-ui.js', layout, {
        focused: false,
        windowProps: {
            roomActions: { peerLabel: id => ({ name: id === 'p1' ? 'Alice' : 'Bob', mark: id === 'p1' ? 'host' : '' }) },
            friendsUi: { relation: id => (id === 'p1' ? 'open' : 'none') },
            asscrack: {
                diagAsk: async id => { calls.push(['ask', id]); return askResult; },
                diagAskAll: async () => ({ asked: 2, skipped: 1, saved: true }),
                diagPreview: async dumps => ({ summary: `sum:${dumps}`, files: ['a.log'] }),
                diagAnswer: async (id, send, dumps) => { calls.push(['answer', id, send, dumps]); return answerResult; },
                diagMark: async cat => { calls.push(['mark', cat]); },
                diagSave: async dumps => { calls.push(['save', dumps]); return diagSaveResult; },
                diagOpenReceived: async () => {},
                flashAttention: () => { calls.push(['flash']); },
                onDiag: cb => { onDiagCb = cb; }
            }
        }
    });
    // Set attributes on radio input.
    const radio = ctx.el('mark-cat-1');
    radio.setAttribute('name', 'mark-category');
    radio.value = 'voice-bad';

    assert.equal(ctx.window.diagnosticsUi.canAsk('p1'), true);
    assert.equal(ctx.window.diagnosticsUi.canAsk(''), false);

    assert.equal(await ctx.window.diagnosticsUi.ask('p1'), true);
    assert.equal(ctx.el('diag-bar-text').textContent, 'Asked Alice (host) for diagnostics.');

    askResult = { ok: false, reason: 'offline' };
    assert.equal(await ctx.window.diagnosticsUi.ask('p2'), false);
    assert.equal(ctx.el('diag-bar-text').textContent, 'Bob is offline.');

    await ctx.window.diagnosticsUi.askAll();
    assert.equal(ctx.el('diag-bar-text').textContent, 'Asked 2 people. 1 skipped. Your own copy is saved.');
    assert.equal(ctx.el('diag-bar-open').hidden, false);

    // Unfocused prompt queues and flashes attention; window focus opens modal.
    onDiagCb({ event: 'prompt', id: 'req-1', peerId: 'p1' });
    assert.equal(ctx.el('diag-prompt').open, false);
    assert.deepEqual(calls.at(-1), ['flash']);

    ctx.document.hasFocus = () => true;
    ctx.window.dispatchEvent(new ctx.Event('focus'));
    await settle();
    assert.equal(ctx.el('diag-prompt').open, true);
    assert.equal(ctx.el('diag-prompt-title').textContent, 'Alice (host) asks for diagnostics');
    assert.equal(ctx.el('diag-prompt-who').textContent, 'Friend. Only send to someone you trust.');
    assert.equal(ctx.el('diag-preview').textContent, 'sum:false');

    // Expired answer closes modal and shows expired status instead of "Sending diagnostics to ...".
    answerResult = { ok: false, reason: 'expired' };
    ctx.el('diag-prompt-send').click();
    await settle();
    assert.equal(ctx.el('diag-prompt').open, false);
    assert.equal(ctx.el('diag-bar-text').textContent, 'Diagnostics request expired.');

    // Failed answer (non-expired) keeps modal open.
    onDiagCb({ event: 'prompt', id: 'req-2', peerId: 'p2' });
    await settle();
    answerResult = { ok: false, reason: 'failed' };
    ctx.el('diag-prompt-send').click();
    await settle();
    assert.equal(ctx.el('diag-prompt').open, true);
    assert.equal(ctx.el('diag-prompt-status').textContent, 'Send failed. Try again.');

    // Cancel closes prompt with send=false.
    ctx.el('diag-prompt').dispatchEvent(new ctx.Event('cancel'));
    await settle();
    assert.equal(ctx.el('diag-prompt').open, false);
    assert.deepEqual(calls.at(-1), ['answer', 'req-2', false, false]);

    // Mark problem validation and save.
    ctx.window.diagnosticsUi.openMark();
    assert.equal(ctx.el('mark-dialog').open, true);
    ctx.el('mark-save').click();
    assert.equal(ctx.el('mark-status').textContent, 'Select what went wrong.');
    radio.checked = true;
    ctx.el('mark-save').click();
    await settle();
    assert.equal(ctx.el('mark-dialog').open, false);
    assert.deepEqual(calls.at(-1), ['mark', 'voice-bad']);

    // MutationObserver syncs voice mark button visibility.
    ctx.el('leave-voice').hidden = false;
    ctx.observers[0].trigger();
    assert.equal(ctx.el('mark-problem-voice').hidden, false);

    // About save diagnostics.
    ctx.el('about-diag-dumps').checked = true;
    ctx.el('about-diag-save').click();
    await settle();
    assert.equal(ctx.el('about-status').textContent, 'Diagnostics saved.');
    diagSaveResult = { ok: false, canceled: true };
    ctx.el('about-diag-save').click();
    await settle();
    assert.equal(ctx.el('about-status').textContent, '');
});
