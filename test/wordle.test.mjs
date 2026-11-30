import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { WORDLE_ANSWERS, WORDLE_VALID, isValidWord } from '../src/network/wordle-words.mjs';
import {
    createWordle,
    dailyWord,
    evaluateGuess,
    formatShareText,
    nextDay,
    parseWordleLine,
    puzzleNumber,
    utcDay,
    wordleRoomTag
} from '../src/network/wordle.mjs';
import { wordleStore } from '../src/application/wordle-store.mjs';

test('wordle dictionary has valid unique 5-letter lowercase words', () => {
    assert.ok(WORDLE_ANSWERS.length >= 450);
    assert.equal(new Set(WORDLE_ANSWERS).size, WORDLE_ANSWERS.length);
    for (const w of WORDLE_ANSWERS) {
        assert.match(w, /^[a-z]{5}$/);
        assert.equal(WORDLE_VALID.has(w), true);
    }
    assert.equal(isValidWord('CRANE'), true);
    assert.equal(isValidWord('adieu'), true);
    for (const w of ['words', 'games', 'trees', 'saved', 'lines', 'rooms']) {
        assert.equal(isValidWord(w), true, w);
    }
    assert.equal(isValidWord('zzzzz'), false);
    assert.equal(isValidWord('four'), false);
});

test('dailyWord is deterministic per room and has zero repeats across a full cycle', () => {
    const tagA = wordleRoomTag('room-secret-a', 'Friday');
    const tagB = wordleRoomTag('room-secret-b', 'Friday');
    assert.equal(tagA.length, 32);
    assert.notEqual(tagA, tagB);
    assert.equal(dailyWord(tagA, '2026-11-30'), dailyWord(tagA, '2026-11-30'));

    const seen = new Set();
    const startMs = Date.UTC(2026, 10, 1);
    for (let i = 0; i < WORDLE_ANSWERS.length; i++) {
        const day = utcDay(startMs + i * 86400000);
        seen.add(dailyWord(tagA, day));
    }
    assert.equal(seen.size, WORDLE_ANSWERS.length);
});

test('evaluateGuess handles duplicate letters accurately', () => {
    assert.equal(evaluateGuess('abbey', 'babes'), 'yyggb');
    assert.equal(evaluateGuess('aback', 'babes'), 'yybbb');
    assert.equal(evaluateGuess('robot', 'floor'), 'yybgb');
    assert.equal(evaluateGuess('crane', 'eerie'), 'bybbg');
    assert.equal(evaluateGuess('crane', 'crane'), 'ggggg');
});

test('parseWordleLine validates payload consistency and day bounds', () => {
    const today = '2026-11-30';
    const valid = parseWordleLine({
        type: 'wordle', v: 1, op: 'result', day: today, status: 'won',
        guesses: 2, rows: ['bybbb', 'ggggg'], streak: 3, best: 5
    }, today);
    assert.ok(valid);
    assert.equal(valid.guesses, 2);

    assert.equal(parseWordleLine({
        type: 'wordle', v: 1, op: 'result', day: today, status: 'won',
        guesses: 2, rows: ['ggggg', 'ggggg'], streak: 1, best: 1
    }, today), null);

    assert.equal(parseWordleLine({
        type: 'wordle', v: 1, op: 'result', day: today, status: 'lost',
        guesses: 6, rows: Array(6).fill('bbbbb'), streak: 1, best: 1
    }, today), null);

    assert.equal(parseWordleLine({
        type: 'wordle', v: 1, op: 'result', day: '2026-10-01', status: 'won',
        guesses: 1, rows: ['ggggg'], streak: 1, best: 1
    }, today), null);
});

test('createWordle hides answer until finished, tracks streaks across days, and blocks duplicate remote writes', () => {
    let nowMs = Date.UTC(2026, 10, 29, 12, 0, 0);
    const dir = mkdtempSync(join(tmpdir(), 'asscrack-wordle-'));
    try {
        const file = join(dir, 'wordle.json');
        const store = wordleStore(file);
        const tag = wordleRoomTag('room-1', 'Game Night');
        const broadcasts = [];
        const w = createWordle({
            roomTag: tag,
            selfPlayerId: 'dev-self',
            selfName: () => 'Parker',
            playerIdOf: p => p,
            nameOf: p => ({ 'peer-sam': 'Sam' }[p] ?? p),
            broadcast: line => { broadcasts.push(line); return 1; },
            store,
            now: () => nowMs
        });

        let v = w.state();
        assert.equal(v.status, 'playing');
        assert.equal(v.answer, null);
        assert.equal(v.shareText, null);

        const day1Word = dailyWord(tag, '2026-11-29');
        const wrong = WORDLE_ANSWERS.find(x => x !== day1Word);
        v = w.guess(wrong);
        assert.equal(v.status, 'playing');
        assert.equal(v.answer, null);

        v = w.guess(day1Word);
        assert.equal(v.status, 'won');
        assert.equal(v.answer, day1Word);
        assert.equal(v.stats.current, 1);
        assert.equal(v.stats.best, 1);
        assert.equal(broadcasts.length, 1);
        assert.match(v.shareText, /^Wordle 2026-11-29 2\/6\n/);

        // Next UTC day: winning increments streak to 2.
        nowMs = Date.UTC(2026, 10, 30, 12, 0, 0);
        const day2Word = dailyWord(tag, '2026-11-30');
        v = w.guess(day2Word);
        assert.equal(v.stats.current, 2);
        assert.equal(v.stats.best, 2);
        assert.match(v.shareText, /\(2-day streak\)/);

        // Remote peer result and overwrite rejection.
        w.handle('peer-sam', {
            type: 'wordle', v: 1, op: 'result', day: '2026-11-30', status: 'won',
            guesses: 3, rows: ['bbbbb', 'yybbb', 'ggggg'], streak: 4, best: 4
        });
        w.handle('peer-sam', {
            type: 'wordle', v: 1, op: 'result', day: '2026-11-30', status: 'won',
            guesses: 1, rows: ['ggggg'], streak: 99, best: 99
        });
        const board = w.state().scoreboard;
        assert.equal(board.length, 2);
        assert.equal(board[0].playerId, 'dev-self');
        assert.equal(board[1].guesses, 3);

        // Reload from disk preserves state.
        const store2 = wordleStore(file);
        const w2 = createWordle({ roomTag: tag, selfPlayerId: 'dev-self', store: store2, now: () => nowMs });
        assert.equal(w2.state().stats.current, 2);
        assert.equal(w2.state().scoreboard.length, 2);

        // Skip a day -> effective streak resets to 0 while best stays 2.
        nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
        assert.equal(w2.state().stats.current, 0);
        assert.equal(w2.state().stats.best, 2);

        // removeRoom clears persisted state.
        assert.equal(store2.removeRoom(tag), true);
        assert.equal(store2.load(tag), null);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('groupStreak, winner, puzzleNumber, and yesterday scoreboard work across days', () => {
    const dir = mkdtempSync(join(tmpdir(), 'asscrack-wordle-group-'));
    try {
        const file = join(dir, 'wordle.json');
        const store = wordleStore(file);
        const tag = wordleRoomTag('room-group', 'Game Night');
        let nowMs = Date.UTC(2026, 10, 29, 12, 0, 0);
        let emits = 0;

        assert.equal(nextDay('2026-11-29'), '2026-11-30');
        assert.equal(puzzleNumber('2026-11-01'), 1);

        const w = createWordle({
            roomTag: tag,
            selfPlayerId: 'dev-self',
            selfName: () => 'Parker',
            playerIdOf: p => p,
            nameOf: p => p,
            store,
            changed: () => { emits += 1; },
            now: () => nowMs
        });

        // Day 1: local win starts groupStreak at 1.
        w.guess(dailyWord(tag, '2026-11-29'));
        assert.equal(w.state().groupStreak.current, 1);
        assert.equal(w.state().groupStreak.best, 1);

        // Day 2: remote win increments groupStreak to 2 and yesterday has Day 1.
        nowMs = Date.UTC(2026, 10, 30, 12, 0, 0);
        const beforeEmit = emits;
        w.handle('peer-sam', {
            type: 'wordle', v: 1, op: 'result', day: '2026-11-30', status: 'won',
            guesses: 2, rows: ['bbbbb', 'ggggg'], streak: 1, best: 1
        });
        assert.equal(emits, beforeEmit + 1);
        w.handle('peer-alex', {
            type: 'wordle', v: 1, op: 'result', day: '2026-11-30', status: 'won',
            guesses: 2, rows: ['yyyyy', 'ggggg'], streak: 1, best: 1
        });
        w.handle('peer-bo', {
            type: 'wordle', v: 1, op: 'result', day: '2026-11-30', status: 'won',
            guesses: 4, rows: ['bbbbb', 'bbbbb', 'bbbbb', 'ggggg'], streak: 1, best: 1
        });

        const v = w.state();
        assert.equal(v.puzzleNumber, puzzleNumber('2026-11-30'));
        assert.equal(v.groupStreak.current, 2);
        assert.equal(v.groupStreak.best, 2);
        assert.equal(v.scoreboard.filter(e => e.winner).length, 2);
        assert.equal(v.scoreboard.find(e => e.playerId === 'peer-bo').winner, false);
        assert.equal(v.yesterday.day, '2026-11-29');
        assert.equal(v.yesterday.scoreboard.length, 1);

        // Late result for yesterday still emits and updates yesterday scoreboard.
        const beforeYest = emits;
        w.handle('peer-sam', {
            type: 'wordle', v: 1, op: 'result', day: '2026-11-29', status: 'won',
            guesses: 3, rows: ['bbbbb', 'yybbb', 'ggggg'], streak: 1, best: 1
        });
        assert.equal(emits, beforeYest + 1);
        assert.equal(w.state().yesterday.scoreboard.length, 2);

        // Reload from disk preserves groupStreak.
        const w2 = createWordle({ roomTag: tag, selfPlayerId: 'dev-self', store: wordleStore(file), now: () => nowMs });
        assert.equal(w2.state().groupStreak.current, 2);
        assert.equal(w2.state().groupStreak.best, 2);

        // Skip a day -> effective groupStreak resets to 0 while best stays 2.
        nowMs = Date.UTC(2026, 11, 2, 12, 0, 0);
        assert.equal(w2.state().groupStreak.current, 0);
        assert.equal(w2.state().groupStreak.best, 2);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('wordleStore recovers from corrupt JSON', () => {
    const dir = mkdtempSync(join(tmpdir(), 'asscrack-wordle-corrupt-'));
    try {
        const file = join(dir, 'wordle.json');
        writeFileSync(file, '{not-json');
        const store = wordleStore(file);
        assert.equal(store.load('missing'), null);
        assert.equal(formatShareText({ day: '2026-11-30', status: 'lost', rows: Array(6).fill('bbbbb'), streak: 0 }).startsWith('Wordle 2026-11-30 X/6'), true);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
