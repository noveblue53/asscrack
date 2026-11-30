// Daily Wordle UI test in fake DOM (renderer-fixture.mjs) backed by real wordle.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { loadRoomWindow, settle } from './helpers/renderer-fixture.mjs';
import { createClock } from './helpers/fake-clock.mjs';
import { createWordle, dailyWord, wordleRoomTag } from '../src/network/wordle.mjs';
import { WORDLE_ANSWERS } from '../src/network/wordle-words.mjs';

const SELF = 'self-peer-id';
const SAM = '12D3KooWsamAAAAAAaaaa01';

const WORDLE_ELS = [
    { id: 'wordle-toggle', tag: 'button', children: [{ id: 'wordle-badge', tag: 'span', hidden: true }] },
    { id: 'room-options', children: [{ id: 'wordle-open', tag: 'button' }] },
    { id: 'wordle-dialog', tag: 'dialog', children: [
        { id: 'wordle-title', tag: 'h2' },
        { id: 'wordle-day', tag: 'span' },
        { id: 'wordle-hard-toggle', tag: 'button', attrs: { 'aria-pressed': 'false' } },
        { id: 'wordle-contrast-toggle', tag: 'button', attrs: { 'aria-pressed': 'false' } },
        { id: 'wordle-close', tag: 'button' },
        { id: 'wordle-grid', tag: 'div' },
        { id: 'wordle-status', tag: 'p' },
        { id: 'wordle-retry', tag: 'button', hidden: true },
        { id: 'wordle-actions', tag: 'div', hidden: true, children: [
            { id: 'wordle-share', tag: 'button' },
            { id: 'wordle-copy', tag: 'button' }
        ] },
        { id: 'wordle-keyboard', tag: 'div' },
        { id: 'wordle-stats', tag: 'div' },
        { id: 'wordle-board-tabs', tag: 'div', hidden: true, children: [
            { id: 'wordle-tab-today', tag: 'button', attrs: { 'aria-pressed': 'true' } },
            { id: 'wordle-tab-yesterday', tag: 'button', attrs: { 'aria-pressed': 'false' } }
        ] },
        { id: 'wordle-board-summary', tag: 'div', hidden: true },
        { id: 'wordle-board-empty', tag: 'p' },
        { id: 'wordle-scoreboard', tag: 'ul' }
    ] }
];

test('wordle-ui opens via /wordle, accepts guesses, updates scoreboard, and shares to chat', async () => {
    const clock = createClock();
    const tag = wordleRoomTag('room-ui', 'Game Night');
    let f = null;
    const copied = [];
    const posted = [];

    const wordle = createWordle({
        roomTag: tag,
        selfPlayerId: SELF,
        selfName: () => 'Parker',
        playerIdOf: p => p,
        nameOf: p => (p === SAM ? 'Sam' : p),
        changed: view => f?.handlers.onWordle(view),
        now: () => Date.UTC(2026, 10, 30, 12, 0, 0)
    });

    f = await loadRoomWindow({
        clock,
        elements: WORDLE_ELS,
        scripts: ['wordle-ui.js'],
        api: {
            getWordle: async () => wordle.state(),
            guessWordle: async word => wordle.guess(word),
            markWordleShared: async () => wordle.markShared(),
            copyText: async text => { copied.push(text); }
        }
    });
    f.window.roomChat = { postText: async text => { posted.push(text); return true; } };
    await f.login('Parker');

    assert.equal(await f.window.wordleUi.command('/wordle'), true);
    assert.equal(f.el('wordle-dialog').open, true);

    // Invalid word shows error in dialog.
    for (const ch of 'zzzzz') f.document.dispatchEvent(new f.Event('keydown', { key: ch }));
    f.document.dispatchEvent(new f.Event('keydown', { key: 'Enter' }));
    await settle();
    assert.equal(f.el('wordle-status').textContent, 'Not in word list.');

    // Clear draft with Backspace and type winning word via keyboard.
    for (let i = 0; i < 5; i++) f.document.dispatchEvent(new f.Event('keydown', { key: 'Backspace' }));
    const answer = dailyWord(tag, '2026-11-30');
    const wrong = WORDLE_ANSWERS.find(w => w !== answer);
    for (const ch of wrong) f.document.dispatchEvent(new f.Event('keydown', { key: ch }));
    f.document.dispatchEvent(new f.Event('keydown', { key: 'Enter' }));
    await settle();
    assert.equal(f.window.wordleUi.view().status, 'playing');

    for (const ch of answer) {
        f.el('wordle-keyboard').querySelector(`[data-key="${ch.toUpperCase()}"]`).click();
    }
    f.el('wordle-keyboard').querySelector('[data-key="Enter"]').click();
    await settle();

    assert.equal(f.window.wordleUi.view().status, 'won');
    assert.equal(f.el('wordle-actions').hidden, false);
    assert.equal(f.el('wordle-scoreboard').children.length, 1);

    // Copy and share to chat.
    f.el('wordle-copy').click();
    await settle();
    assert.equal(copied.length, 1);
    assert.match(copied[0], /^Wordle 2026-11-30 2\/6\n/);

    f.el('wordle-share').click();
    await settle();
    assert.equal(posted.length, 1);
    assert.equal(f.el('wordle-share').disabled, true);
    assert.equal(f.el('wordle-share').textContent, 'Shared');

    // Reset closes dialog.
    f.window.wordleUi.reset();
    assert.equal(Boolean(f.el('wordle-dialog').open), false);
});

test('wordle-ui /wordle share works through real renderer.js composer and Enter on buttons is not blocked', async () => {
    const clock = createClock();
    const tag = wordleRoomTag('room-ui-share', 'Game Night');
    let f = null;
    const sentMessages = [];

    const wordle = createWordle({
        roomTag: tag,
        selfPlayerId: SELF,
        selfName: () => 'Parker',
        playerIdOf: p => p,
        nameOf: p => p,
        changed: view => f?.handlers.onWordle(view),
        now: () => Date.UTC(2026, 10, 30, 12, 0, 0)
    });

    f = await loadRoomWindow({
        clock,
        elements: WORDLE_ELS,
        scripts: ['wordle-ui.js'],
        api: {
            getWordle: async () => wordle.state(),
            guessWordle: async word => wordle.guess(word),
            markWordleShared: async () => wordle.markShared(),
            send: async text => {
                sentMessages.push(text);
                return { id: `m-${sentMessages.length}`, time: clock.now(), accepted: 1 };
            }
        }
    });
    await f.login('Parker');

    assert.equal(await f.window.wordleUi.command('/wordle'), true);

    // Pressing Enter while focused on the Close button during play should not be prevented.
    const closeEvt = new f.Event('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    f.el('wordle-close').dispatchEvent(closeEvt);
    assert.equal(closeEvt.defaultPrevented, false);

    // Solve the puzzle.
    const answer = dailyWord(tag, '2026-11-30');
    for (const ch of answer) f.document.dispatchEvent(new f.Event('keydown', { key: ch }));
    f.document.dispatchEvent(new f.Event('keydown', { key: 'Enter' }));
    await settle();
    assert.equal(f.window.wordleUi.view().status, 'won');

    // Pressing Enter after finish should not be prevented either.
    const postFinishEvt = new f.Event('keydown', { key: 'Enter', cancelable: true });
    f.document.dispatchEvent(postFinishEvt);
    assert.equal(postFinishEvt.defaultPrevented, false);

    // Close dialog and run /wordle share through the real renderer.js composer.
    f.el('wordle-close').click();
    f.el('message-input').value = '/wordle share';
    f.el('send').click();
    await settle();

    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0], /^Wordle 2026-11-30 1\/6\n/);
    assert.equal(f.el('message-input').value, '');
    assert.equal(wordle.state().shared, true);
});

test('wordle-ui header button opens popout, badge updates, and chat share messages render graphical cards', async () => {
    const clock = createClock();
    const tag = wordleRoomTag('room-ui-card', 'Game Night');
    let f = null;
    let popoutOpens = 0;
    const sentMessages = [];

    const wordle = createWordle({
        roomTag: tag,
        selfPlayerId: SELF,
        selfName: () => 'Parker',
        playerIdOf: p => p,
        nameOf: p => (p === SAM ? 'Sam' : p),
        changed: view => f?.handlers.onWordle(view),
        now: () => Date.UTC(2026, 10, 30, 12, 0, 0)
    });

    f = await loadRoomWindow({
        clock,
        elements: WORDLE_ELS,
        scripts: ['wordle-ui.js'],
        api: {
            getWordle: async () => wordle.state(),
            guessWordle: async word => wordle.guess(word),
            markWordleShared: async () => wordle.markShared(),
            openWordleWindow: async () => { popoutOpens += 1; return true; },
            send: async text => {
                sentMessages.push(text);
                return { id: `m-${sentMessages.length}`, time: clock.now(), accepted: 1 };
            }
        }
    });
    await f.login('Parker');

    // Header button opens separate Wordle window when available.
    f.el('wordle-toggle').click();
    await settle();
    assert.equal(popoutOpens, 1);
    assert.equal(Boolean(f.el('wordle-dialog').open), false);

    // Solve puzzle -> badge updates to 1 -> popout share request posts to chat and decorates message.
    const answer = dailyWord(tag, '2026-11-30');
    wordle.guess(answer);
    await settle();
    assert.equal(f.el('wordle-badge').hidden, false);
    assert.equal(f.el('wordle-badge').textContent, '1');

    f.handlers.onWordleShareRequest();
    await settle();
    assert.equal(sentMessages.length, 1);

    // Received Wordle message from a friend renders a graphical card while keeping .text for quotes/search.
    f.handlers.onMessage({
        id: 'peer-msg-1',
        from: 'Sam',
        peerId: SAM,
        text: 'Wordle 2026-11-30 2/6 (3-day streak)\n⬛🟨⬛⬛⬛\n🟩🟩🟩🟩🟩',
        time: clock.now()
    });
    await settle();

    const rows = f.el('messages').children;
    const card = rows.at(-1).querySelector('.wordle-chat-card');
    assert.ok(card);
    assert.equal(card.querySelectorAll('.wordle-card-cell').length, 10);
    assert.equal(rows.at(-1).querySelector('.text').classList.contains('sr-only'), true);
    card.querySelector('.wordle-card-play').click();
    await settle();
    assert.equal(popoutOpens, 2);
});

test('wordle-ui renders avatars, group streak, winner badge, summary, and yesterday tab', async () => {
    const clock = createClock();
    const HASH = 'a'.repeat(32);
    const mockView = {
        day: '2026-11-30',
        puzzleNumber: 334,
        selfPlayerId: SELF,
        status: 'won',
        guesses: [{ word: 'crane', marks: 'ggggg' }],
        answer: 'crane',
        shared: false,
        shareText: 'Wordle 2026-11-30 1/6\n🟩🟩🟩🟩🟩',
        stats: { current: 2, best: 3, played: 4, won: 4 },
        groupStreak: { current: 5, best: 5 },
        scoreboard: [
            { playerId: SELF, name: 'Parker', mine: true, status: 'won', guesses: 1, rows: ['ggggg'], streak: 2, best: 3, winner: true, avatarHash: HASH },
            { playerId: SAM, name: 'Sam', mine: false, status: 'lost', guesses: 6, rows: Array(6).fill('bbbbb'), streak: 0, best: 1, winner: false, avatarHash: null }
        ],
        yesterday: {
            day: '2026-11-29',
            puzzleNumber: 333,
            scoreboard: [
                { playerId: SAM, name: 'Sam', mine: false, status: 'won', guesses: 3, rows: ['bbbbb', 'yybbb', 'ggggg'], streak: 1, best: 1, winner: true, avatarHash: null }
            ]
        }
    };

    const f = await loadRoomWindow({
        clock,
        elements: WORDLE_ELS,
        scripts: ['wordle-ui.js'],
        api: {
            getWordle: async () => mockView,
            guessWordle: async () => mockView,
            markWordleShared: async () => mockView
        }
    });
    await f.login('Parker');

    assert.equal(await f.window.wordleUi.command('/wordle'), true);
    assert.equal(f.el('wordle-day').textContent, '#334 · 2026-11-30');
    assert.match(f.el('wordle-stats').textContent, /5Room/);
    assert.equal(f.el('wordle-board-summary').textContent, '1/2 solved · avg 1.0');
    assert.equal(f.el('wordle-board-tabs').hidden, false);

    const rows = f.el('wordle-scoreboard').children;
    assert.equal(rows.length, 2);
    assert.equal(rows[0].classList.contains('winner'), true);
    assert.ok(rows[0].querySelector('.wordle-winner-pill'));
    const img = rows[0].querySelector('img.wordle-score-pic');
    assert.ok(img);
    assert.equal(img.src, `avatar/${HASH}`);
    assert.equal(rows[1].querySelector('img.wordle-score-pic'), null);

    // Switch to Yesterday tab and back to Today.
    f.el('wordle-tab-yesterday').click();
    assert.equal(f.el('wordle-tab-yesterday').getAttribute('aria-pressed'), 'true');
    assert.equal(f.el('wordle-tab-today').getAttribute('aria-pressed'), 'false');
    assert.equal(f.el('wordle-scoreboard').children.length, 1);
    assert.equal(f.el('wordle-board-summary').textContent, '1/1 solved · avg 3.0');

    f.el('wordle-tab-today').click();
    assert.equal(f.el('wordle-tab-today').getAttribute('aria-pressed'), 'true');
    assert.equal(f.el('wordle-scoreboard').children.length, 2);
});

test('wordle-ui shows retry when NYT puzzle is unavailable, blocks guesses, and recovers on retry', async () => {
    const clock = createClock();
    let ready = false;
    let guessCalls = 0;

    const f = await loadRoomWindow({
        clock,
        elements: WORDLE_ELS,
        scripts: ['wordle-ui.js'],
        api: {
            getWordle: async () => (ready ? {
                day: '2026-11-30',
                puzzleNumber: 1990,
                puzzleStatus: 'ready',
                puzzleSource: 'nyt',
                puzzleError: null,
                status: 'playing',
                guesses: [],
                maxGuesses: 6,
                answer: null,
                shared: false,
                shareText: null,
                stats: { current: 0, best: 0, played: 0, won: 0 },
                groupStreak: { current: 0, best: 0 },
                scoreboard: [],
                yesterday: null
            } : {
                day: '2026-11-30',
                puzzleNumber: 1990,
                puzzleStatus: 'unavailable',
                puzzleSource: 'nyt',
                puzzleError: "Could not load today's NYT Wordle.",
                status: 'playing',
                guesses: [],
                maxGuesses: 6,
                answer: null,
                shared: false,
                shareText: null,
                stats: { current: 0, best: 0, played: 0, won: 0 },
                groupStreak: { current: 0, best: 0 },
                scoreboard: [],
                yesterday: null
            }),
            guessWordle: async () => { guessCalls += 1; throw new Error('blocked'); },
            markWordleShared: async () => null
        }
    });
    await f.login('Parker');

    assert.equal(await f.window.wordleUi.command('/wordle'), true);
    assert.equal(f.el('wordle-retry').hidden, false);
    assert.match(f.el('wordle-status').textContent, /Could not load/);

    for (const ch of 'crane') f.document.dispatchEvent(new f.Event('keydown', { key: ch }));
    f.document.dispatchEvent(new f.Event('keydown', { key: 'Enter' }));
    await settle();
    assert.equal(guessCalls, 0);

    ready = true;
    f.el('wordle-retry').click();
    await settle();
    assert.equal(f.el('wordle-retry').hidden, true);
    assert.equal(f.window.wordleUi.view().puzzleStatus, 'ready');
});

test('wordle-ui keyboard marks status classes, promotes present to correct, and outranks theme button styles', async () => {
    const clock = createClock();
    const guesses = [];
    const view = () => ({
        day: '2026-11-30',
        puzzleNumber: 1990,
        puzzleStatus: 'ready',
        puzzleSource: 'nyt',
        puzzleError: null,
        status: 'playing',
        guesses: [...guesses],
        maxGuesses: 6,
        answer: null,
        shared: false,
        shareText: null,
        stats: { current: 0, best: 0, played: 0, won: 0 },
        groupStreak: { current: 0, best: 0 },
        scoreboard: [],
        yesterday: null
    });

    const f = await loadRoomWindow({
        clock,
        elements: WORDLE_ELS,
        scripts: ['wordle-ui.js'],
        api: {
            getWordle: async () => view(),
            guessWordle: async () => view(),
            markWordleShared: async () => view()
        }
    });
    await f.login('Parker');
    assert.equal(await f.window.wordleUi.command('/wordle'), true);

    const key = ch => f.el('wordle-keyboard').querySelector(`[data-key="${ch}"]`);

    guesses.push({ word: 'roate', marks: 'ygbgb' });
    f.handlers.onWordle(view());
    assert.equal(key('R').classList.contains('present'), true);
    assert.equal(key('O').classList.contains('correct'), true);
    assert.equal(key('A').classList.contains('absent'), true);
    assert.equal(key('T').classList.contains('correct'), true);
    assert.equal(key('E').classList.contains('absent'), true);
    assert.equal(key('Q').classList.contains('correct') || key('Q').classList.contains('present') || key('Q').classList.contains('absent'), false);

    guesses.push({ word: 'ports', marks: 'bgggb' });
    f.handlers.onWordle(view());
    assert.equal(key('R').classList.contains('correct'), true);
    assert.equal(key('R').classList.contains('present'), false);
    assert.equal(key('P').classList.contains('absent'), true);
    assert.equal(key('S').classList.contains('absent'), true);
    assert.equal(key('Q').classList.contains('correct') || key('Q').classList.contains('present') || key('Q').classList.contains('absent'), false);

    f.window.wordleUi.reset();
    for (const ch of ['R', 'O', 'A', 'T', 'E', 'P', 'S']) {
        for (const cls of ['correct', 'present', 'absent']) {
            assert.equal(key(ch).classList.contains(cls), false);
        }
    }

    const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
    const themesCss = readFileSync(join(rootDir, 'src/application/themes.css'), 'utf8');
    const wordleCss = readFileSync(join(rootDir, 'src/application/wordle.css'), 'utf8');

    const themeBtnMatch = themesCss.match(/^(:root\[data-theme\]\s+button[^\n{]*)/m);
    assert.ok(themeBtnMatch, 'themes.css must contain :root[data-theme] button selector');
    const themeBtnSel = themeBtnMatch[1].replace(/,\s*$/, '');

    const specificity = selector => {
        const cleaned = selector.replace(/:not\(:where\([^)]*\)\)/g, '').replace(/:where\([^)]*\)/g, '');
        const ids = (cleaned.match(/#[a-zA-Z_-][\w-]*/g) || []).length;
        const classes = (cleaned.match(/\.[a-zA-Z_-][\w-]*/g) || []).length
            + (cleaned.match(/\[[^\]]+\]/g) || []).length
            + (cleaned.match(/:(?!is\(|where\(|not\()[a-zA-Z_-][\w-]*/g) || []).length;
        const types = (cleaned.replace(/#[a-zA-Z_-][\w-]*/g, ' ').replace(/\.[a-zA-Z_-][\w-]*/g, ' ').replace(/\[[^\]]+\]/g, ' ').replace(/:[a-zA-Z_-][\w-]*/g, ' ').match(/\b[a-zA-Z][\w-]*/g) || []).length;
        return [ids, classes, types];
    };
    const cmpSpec = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    const themeSpec = specificity(themeBtnSel);

    for (const status of ['correct', 'present', 'absent']) {
        const re = new RegExp(`([^,{]+\\.wordle-key\\.${status})\\s*(?:,|\\{)`);
        const m = wordleCss.match(re);
        assert.ok(m, `wordle.css must style .wordle-key.${status}`);
        assert.ok(cmpSpec(specificity(m[1]), themeSpec) > 0, `${m[1].trim()} (${specificity(m[1])}) must outrank ${themeBtnSel.trim()} (${themeSpec})`);
    }
    assert.match(wordleCss, /#wordle-keyboard\s+\.wordle-key:is\(\.correct,\s*\.present,\s*\.absent\)\s*\{[^}]*box-shadow:\s*none\s*;/);
});

test('wordle-ui supports high-contrast toggle, invalid-guess row shake, hard mode, and 1-6 guess distribution bars', async () => {
    const clock = createClock();
    const store = new Map([
        ['asscrack.wordleHardMode.v1', '1'],
        ['asscrack.wordleContrast.v1', 'high']
    ]);
    const localStorage = {
        getItem: k => store.get(k) ?? null,
        setItem: (k, v) => { store.set(k, String(v)); },
        removeItem: k => { store.delete(k); }
    };
    const guesses = [{ word: 'crane', marks: 'gbybb' }];
    let status = 'playing';
    let guessCalls = 0;
    const view = () => ({
        day: '2026-11-30',
        puzzleNumber: 1990,
        puzzleStatus: 'ready',
        puzzleSource: 'nyt',
        puzzleError: null,
        status,
        guesses: [...guesses],
        maxGuesses: 6,
        answer: status === 'won' ? 'cigar' : null,
        shared: false,
        shareText: status === 'won' ? 'Wordle 2026-11-30 2/6\n🟩⬛🟨⬛⬛\n🟩🟩🟩🟩🟩' : null,
        stats: { current: 2, best: 3, played: 5, won: 4, distribution: [1, 2, 1, 0, 0, 0] },
        groupStreak: { current: 0, best: 0 },
        scoreboard: [],
        yesterday: null
    });

    const f = await loadRoomWindow({
        clock,
        localStorage,
        elements: WORDLE_ELS,
        scripts: ['wordle-ui.js'],
        api: {
            getWordle: async () => view(),
            guessWordle: async word => {
                guessCalls += 1;
                if (word === 'zzzzz') throw new Error('Not in word list.');
                guesses.push({ word, marks: 'ggggg' });
                status = 'won';
                return view();
            },
            markWordleShared: async () => view()
        }
    });
    await f.login('Parker');

    // Initial state restores localStorage preferences.
    assert.equal(f.el('wordle-dialog').getAttribute('data-wordle-contrast'), 'high');
    assert.equal(f.el('wordle-contrast-toggle').getAttribute('aria-pressed'), 'true');
    assert.equal(f.el('wordle-hard-toggle').getAttribute('aria-pressed'), 'true');

    // Toggle high-contrast off and back on.
    f.el('wordle-contrast-toggle').click();
    assert.equal(f.el('wordle-dialog').getAttribute('data-wordle-contrast'), null);
    assert.equal(store.get('asscrack.wordleContrast.v1'), 'normal');
    f.el('wordle-contrast-toggle').click();
    assert.equal(f.el('wordle-dialog').getAttribute('data-wordle-contrast'), 'high');
    assert.equal(store.get('asscrack.wordleContrast.v1'), 'high');

    assert.equal(await f.window.wordleUi.command('/wordle'), true);

    // 1-6 guess distribution bars render in #wordle-stats.
    const distRows = f.el('wordle-stats').querySelectorAll('.wordle-dist-row');
    assert.equal(distRows.length, 6);
    assert.equal(distRows[0].querySelector('.wordle-dist-count').textContent, '1');
    assert.equal(distRows[1].querySelector('.wordle-dist-count').textContent, '2');

    // Hard mode blocks guess violating green 'C' at pos 1 without calling guessWordle, and shakes row 1.
    for (const ch of 'stare') f.document.dispatchEvent(new f.Event('keydown', { key: ch }));
    f.document.dispatchEvent(new f.Event('keydown', { key: 'Enter' }));
    await settle();
    assert.equal(guessCalls, 0);
    assert.match(f.el('wordle-status').textContent, /1st letter must be C/);
    assert.equal(f.el('wordle-grid').children[1].classList.contains('shake'), true);

    // Toggle hard mode off and submit valid winning guess.
    f.el('wordle-hard-toggle').click();
    assert.equal(store.get('asscrack.wordleHardMode.v1'), '0');
    for (let i = 0; i < 5; i++) f.document.dispatchEvent(new f.Event('keydown', { key: 'Backspace' }));
    for (const ch of 'cigar') f.document.dispatchEvent(new f.Event('keydown', { key: ch }));
    f.document.dispatchEvent(new f.Event('keydown', { key: 'Enter' }));
    await settle();
    assert.equal(guessCalls, 1);
    assert.equal(f.window.wordleUi.view().status, 'won');

    // Winning guess row bar is highlighted with .current.
    const updatedRows = f.el('wordle-stats').querySelectorAll('.wordle-dist-row');
    assert.equal(updatedRows[1].querySelector('.wordle-dist-bar').classList.contains('current'), true);
});
