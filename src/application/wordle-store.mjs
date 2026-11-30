// Daily Wordle persistence per room tag in wordle.json of the profile.
// Stores own progress, streak stats, and recent daily room scoreboard entries.
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { parseDayMs, parseWordleLine, puzzleNumber, WORDLE_MAX_DAYS, WORDLE_MAX_GUESSES, WORDLE_MAX_PLAYERS } from '../network/wordle.mjs';

const MAX_ROOMS = 64;
const MAX_KEY = 128;
const WORD_RE = /^[a-z]{5}$/;

const validKey = key => typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY;

function validOwn(own) {
    if (!own || typeof own !== 'object') return null;
    if (parseDayMs(own.day) === null) return null;
    if (!Array.isArray(own.guesses) || own.guesses.length > WORDLE_MAX_GUESSES) return null;
    const guesses = own.guesses.filter(w => typeof w === 'string' && WORD_RE.test(w));
    if (guesses.length !== own.guesses.length) return null;
    const status = own.status === 'won' || own.status === 'lost' || own.status === 'playing' ? own.status : 'playing';
    const source = own.source === 'nyt' ? 'nyt' : 'local';
    return { day: own.day, guesses, status, shared: own.shared === true, source };
}

function validStreak(streak) {
    const emptyDist = Array(WORDLE_MAX_GUESSES).fill(0);
    if (!streak || typeof streak !== 'object') return { current: 0, best: 0, lastWonDay: null, played: 0, won: 0, distribution: emptyDist };
    const int = v => Number.isInteger(v) && v >= 0 && v <= 10000 ? v : 0;
    const current = int(streak.current);
    const best = Math.max(current, int(streak.best));
    const played = int(streak.played);
    const won = Math.min(played, int(streak.won));
    const lastWonDay = typeof streak.lastWonDay === 'string' && parseDayMs(streak.lastWonDay) !== null ? streak.lastWonDay : null;
    const distribution = Array.from({ length: WORDLE_MAX_GUESSES }, (_, i) =>
        Array.isArray(streak.distribution) ? int(streak.distribution[i]) : 0
    );
    return { current, best, lastWonDay, played, won, distribution };
}

function validGroupStreak(gs) {
    if (!gs || typeof gs !== 'object') return { current: 0, best: 0, lastDay: null };
    const int = v => Number.isInteger(v) && v >= 0 && v <= 10000 ? v : 0;
    const current = int(gs.current);
    const best = Math.max(current, int(gs.best));
    const lastDay = typeof gs.lastDay === 'string' && parseDayMs(gs.lastDay) !== null ? gs.lastDay : null;
    return { current, best, lastDay };
}

function validBoard(board) {
    const out = {};
    if (!board || typeof board !== 'object') return out;
    for (const [day, entries] of Object.entries(board).slice(-WORDLE_MAX_DAYS)) {
        if (parseDayMs(day) === null || !entries || typeof entries !== 'object') continue;
        const dayEntries = {};
        for (const [pid, entry] of Object.entries(entries).slice(0, WORDLE_MAX_PLAYERS)) {
            if (!validKey(pid) || !entry || typeof entry !== 'object') continue;
            const checked = parseWordleLine({ type: 'wordle', v: 1, op: 'result', day, ...entry }, day);
            if (!checked) continue;
            dayEntries[pid] = {
                playerId: pid,
                name: typeof entry.name === 'string' ? entry.name.trim().slice(0, 64) : pid.slice(-8),
                status: checked.status,
                guesses: checked.guesses,
                rows: checked.rows,
                streak: checked.streak,
                best: checked.best,
                updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : 0
            };
        }
        if (Object.keys(dayEntries).length) out[day] = dayEntries;
    }
    return out;
}

function validPuzzleEntry(day, entry) {
    if (parseDayMs(day) === null || !entry || typeof entry !== 'object') return null;
    const answer = typeof entry.answer === 'string' ? entry.answer.trim().toLowerCase() : '';
    if (!WORD_RE.test(answer)) return null;
    const number = Number.isInteger(entry.number) && entry.number >= 0 ? entry.number : puzzleNumber(day);
    return { answer, number };
}

export function wordleStore(file) {
    const rooms = new Map();
    const puzzles = new Map();
    try {
        const saved = JSON.parse(readFileSync(file, 'utf8'));
        for (const [day, entry] of Object.entries(saved?.puzzles ?? {}).slice(-WORDLE_MAX_DAYS)) {
            const valid = validPuzzleEntry(day, entry);
            if (valid) puzzles.set(day, valid);
        }
        for (const [tag, data] of Object.entries(saved?.rooms ?? {}).slice(0, MAX_ROOMS)) {
            if (!validKey(tag) || !data || typeof data !== 'object') continue;
            rooms.set(tag, {
                own: validOwn(data.own),
                streak: validStreak(data.streak),
                groupStreak: validGroupStreak(data.groupStreak),
                board: validBoard(data.board)
            });
        }
    } catch { /* No file yet, or a file that is not valid: start empty. */ }

    function write() {
        const data = { v: 1, puzzles: {}, rooms: {} };
        for (const [day, entry] of puzzles) data.puzzles[day] = entry;
        for (const [tag, state] of rooms) data.rooms[tag] = state;
        writeFileSync(file + '.tmp', JSON.stringify(data));
        renameSync(file + '.tmp', file);
    }

    return {
        loadPuzzle(day) {
            const entry = puzzles.get(day);
            return entry ? { ...entry } : null;
        },
        loadPuzzles() {
            const out = {};
            for (const [day, entry] of puzzles) out[day] = { ...entry };
            return out;
        },
        savePuzzle(day, entry) {
            const valid = validPuzzleEntry(day, entry);
            if (!valid) return false;
            puzzles.delete(day);
            puzzles.set(day, valid);
            while (puzzles.size > WORDLE_MAX_DAYS) puzzles.delete(puzzles.keys().next().value);
            write();
            return true;
        },
        load(tag) {
            const data = rooms.get(tag);
            if (!data) return null;
            return {
                own: data.own ? { ...data.own, guesses: [...data.own.guesses] } : null,
                streak: { ...data.streak },
                groupStreak: { ...data.groupStreak },
                board: structuredClone(data.board)
            };
        },
        save(tag, state) {
            if (!validKey(tag) || !state || typeof state !== 'object') return false;
            if (!rooms.has(tag) && rooms.size >= MAX_ROOMS) rooms.delete(rooms.keys().next().value);
            rooms.delete(tag);
            rooms.set(tag, {
                own: validOwn(state.own),
                streak: validStreak(state.streak),
                groupStreak: validGroupStreak(state.groupStreak),
                board: validBoard(state.board)
            });
            write();
            return true;
        },
        removeRoom(tag) {
            if (!rooms.delete(tag)) return false;
            write();
            return true;
        }
    };
}
