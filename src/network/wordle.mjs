// Daily Wordle for a room: deterministic word per UTC day and room, private board, and P2P scoreboard/streaks.
// The line on the chat session: { type: 'wordle', v: 1, op: 'result', day, status, guesses, rows, streak, best }.
// - The player ID of a result line is the authenticated peer/device ID of the session, never a field of the line.
// - Each node sends its own finished result for today to each new session so late joiners see the scoreboard.
// - The secret answer stays in the node until the local player finishes (won or lost).
import { createHash } from 'node:crypto';
import { isValidWord, WORDLE_ANSWERS } from './wordle-words.mjs';

export const WORDLE_LENGTH = 5;
export const WORDLE_MAX_GUESSES = 6;
export const WORDLE_MAX_DAYS = 14;
export const WORDLE_MAX_PLAYERS = 64;

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ROW_RE = /^[gyb]{5}$/;
const WORD_RE = /^[a-z]{5}$/;
const EPOCH_MS = Date.UTC(2021, 5, 19); // 2021-06-19 NYT Wordle launch
const DAY_MS = 86400000;
const NYT_URL = day => `https://www.nytimes.com/svc/wordle/v2/${day}.json`;

export function wordleRoomTag(roomKey, roomName) {
    if (typeof roomKey === 'string' && roomKey) {
        return createHash('sha256').update('asscrack-wordle-room\0' + roomKey).digest('hex').slice(0, 32);
    }
    return createHash('sha256').update('asscrack-wordle-lan\0' + String(roomName ?? '')).digest('hex').slice(0, 32);
}

export function utcDay(ms = Date.now()) {
    return new Date(ms).toISOString().slice(0, 10);
}

export function parseDayMs(day) {
    const m = DAY_RE.exec(String(day ?? ''));
    if (!m) return null;
    const year = Number(m[1]);
    const month = Number(m[2]);
    const date = Number(m[3]);
    const ms = Date.UTC(year, month - 1, date);
    const check = new Date(ms);
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== date) {
        return null;
    }
    return ms;
}

export function previousDay(day) {
    const ms = parseDayMs(day);
    return ms === null ? null : utcDay(ms - DAY_MS);
}

export function nextDay(day) {
    const ms = parseDayMs(day);
    return ms === null ? null : utcDay(ms + DAY_MS);
}

export function dayIndex(day) {
    const ms = parseDayMs(day);
    return ms === null ? 0 : Math.floor((ms - EPOCH_MS) / DAY_MS);
}

export function puzzleNumber(day) {
    return dayIndex(day);
}

export async function fetchNytWordle(day, { fetchImpl = globalThis.fetch, timeoutMs = 6000 } = {}) {
    if (parseDayMs(day) === null) throw new Error('Invalid Wordle day.');
    const res = await fetchImpl(NYT_URL(day), {
        signal: AbortSignal.timeout(timeoutMs),
        headers: { Accept: 'application/json' }
    });
    if (!res?.ok) throw new Error(`NYT Wordle HTTP ${res?.status ?? 'error'}`);
    const data = await res.json();
    const answer = typeof data?.solution === 'string' ? data.solution.trim().toLowerCase() : '';
    if (!WORD_RE.test(answer)) throw new Error('Invalid NYT Wordle response.');
    const number = Number.isInteger(data.days_since_launch) && data.days_since_launch >= 0
        ? data.days_since_launch : puzzleNumber(day);
    return { day, answer, number, source: 'nyt' };
}

// Deterministic cycle shuffle over WORDLE_ANSWERS: no repeats within a full cycle, identical across all peers.
export function dailyWord(roomTag, day) {
    const list = WORDLE_ANSWERS;
    const n = list.length;
    const idx = dayIndex(day);
    const cycle = Math.floor(idx / n);
    const pos = ((idx % n) + n) % n;
    const order = Array.from({ length: n }, (_, i) => i);
    let seed = createHash('sha256').update(`asscrack-wordle-cycle\0${roomTag}\0${cycle}`).digest();
    let offset = 0;
    for (let i = n - 1; i > 0; i--) {
        if (offset + 4 > seed.length) {
            seed = createHash('sha256').update(seed).digest();
            offset = 0;
        }
        const rand = seed.readUInt32BE(offset);
        offset += 4;
        const j = rand % (i + 1);
        const tmp = order[i];
        order[i] = order[j];
        order[j] = tmp;
    }
    return list[order[pos]];
}

const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th'];

// Validate a Hard-mode guess against prior { word, marks } entries.
export function validateHardGuess(guess, priorGuesses = []) {
    const g = String(guess ?? '').trim().toLowerCase();
    if (!WORD_RE.test(g)) return { ok: false, error: 'Enter a 5-letter word.' };
    const requiredAt = Array(WORDLE_LENGTH).fill(null);
    const minCounts = new Map();
    for (const entry of priorGuesses ?? []) {
        const pw = String(entry?.word ?? '').toLowerCase();
        const pm = String(entry?.marks ?? '').toLowerCase();
        if (pw.length !== WORDLE_LENGTH || pm.length !== WORDLE_LENGTH) continue;
        const rowCounts = new Map();
        for (let i = 0; i < WORDLE_LENGTH; i++) {
            if (pm[i] === 'g') requiredAt[i] = pw[i];
            if (pm[i] === 'g' || pm[i] === 'y') {
                rowCounts.set(pw[i], (rowCounts.get(pw[i]) ?? 0) + 1);
            }
        }
        for (const [ch, count] of rowCounts) {
            if (count > (minCounts.get(ch) ?? 0)) minCounts.set(ch, count);
        }
    }
    for (let i = 0; i < WORDLE_LENGTH; i++) {
        if (requiredAt[i] && g[i] !== requiredAt[i]) {
            return { ok: false, error: `${ORDINALS[i]} letter must be ${requiredAt[i].toUpperCase()}` };
        }
    }
    const guessCounts = new Map();
    for (const ch of g) guessCounts.set(ch, (guessCounts.get(ch) ?? 0) + 1);
    for (const [ch, needed] of minCounts) {
        if ((guessCounts.get(ch) ?? 0) < needed) {
            const upper = ch.toUpperCase();
            return {
                ok: false,
                error: needed > 1 ? `Guess must contain ${needed} ${upper}s` : `Guess must contain ${upper}`
            };
        }
    }
    return { ok: true, error: null };
}

// Strict two-pass Wordle evaluation: 'g' (exact), 'y' (present elsewhere), 'b' (absent).
export function evaluateGuess(guess, answer) {
    const g = String(guess).toLowerCase();
    const a = String(answer).toLowerCase();
    const result = Array(WORDLE_LENGTH).fill('b');
    const counts = new Map();
    for (let i = 0; i < WORDLE_LENGTH; i++) {
        if (g[i] === a[i]) {
            result[i] = 'g';
        } else {
            counts.set(a[i], (counts.get(a[i]) ?? 0) + 1);
        }
    }
    for (let i = 0; i < WORDLE_LENGTH; i++) {
        if (result[i] === 'g') continue;
        const left = counts.get(g[i]) ?? 0;
        if (left > 0) {
            result[i] = 'y';
            counts.set(g[i], left - 1);
        }
    }
    return result.join('');
}

export function formatShareText({ day, status, rows, streak = 0 }) {
    const score = status === 'won' ? rows.length : 'X';
    const streakText = status === 'won' && streak >= 2 ? ` (${streak}-day streak)` : '';
    const map = { g: '🟩', y: '🟨', b: '⬛' };
    const grid = rows.map(r => [...r].map(c => map[c] ?? '⬛').join('')).join('\n');
    return `Wordle ${day} ${score}/${WORDLE_MAX_GUESSES}${streakText}\n${grid}`;
}

export function parseWordleLine(m, today) {
    if (!m || m.type !== 'wordle' || m.v !== 1 || m.op !== 'result') return null;
    const dayMs = parseDayMs(m.day);
    const todayMs = parseDayMs(today);
    if (dayMs === null || todayMs === null) return null;
    if (dayMs < todayMs - WORDLE_MAX_DAYS * DAY_MS || dayMs > todayMs + DAY_MS) return null;
    if (m.status !== 'won' && m.status !== 'lost') return null;
    if (!Number.isInteger(m.guesses) || m.guesses < 1 || m.guesses > WORDLE_MAX_GUESSES) return null;
    if (!Array.isArray(m.rows) || m.rows.length !== m.guesses) return null;
    if (!m.rows.every(r => typeof r === 'string' && ROW_RE.test(r))) return null;
    if (m.status === 'won') {
        if (m.rows[m.rows.length - 1] !== 'ggggg') return null;
        if (m.rows.slice(0, -1).some(r => r === 'ggggg')) return null;
    } else {
        if (m.guesses !== WORDLE_MAX_GUESSES || m.rows.some(r => r === 'ggggg')) return null;
    }
    if (!Number.isInteger(m.streak) || m.streak < 0 || m.streak > 10000) return null;
    if (!Number.isInteger(m.best) || m.best < m.streak || m.best > 10000) return null;
    if (m.status === 'lost' && m.streak !== 0) return null;
    return {
        op: 'result',
        day: m.day,
        status: m.status,
        guesses: m.guesses,
        rows: [...m.rows],
        streak: m.streak,
        best: m.best
    };
}

function cleanName(name, fallback) {
    const s = typeof name === 'string' ? name.trim().slice(0, 64) : '';
    return s || String(fallback ?? '').slice(-8);
}

export function createWordle({
    roomTag,
    selfPlayerId,
    selfName = () => '',
    playerIdOf = peerId => peerId,
    nameOf = peerId => peerId.slice(-8),
    send = () => false,
    broadcast = () => 0,
    changed = () => {},
    allow = () => true,
    store = null,
    fetchPuzzle = null,
    now = () => Date.now()
}) {
    let stopped = false;
    const nytMode = typeof fetchPuzzle === 'function';
    const loaded = store?.load?.(roomTag) ?? null;

    const puzzles = new Map();
    const cachedPuzzles = store?.loadPuzzles?.();
    if (cachedPuzzles && typeof cachedPuzzles === 'object') {
        for (const [day, entry] of Object.entries(cachedPuzzles)) {
            if (parseDayMs(day) === null || !entry || !WORD_RE.test(String(entry.answer ?? ''))) continue;
            const num = Number.isInteger(entry.number) && entry.number >= 0 ? entry.number : puzzleNumber(day);
            puzzles.set(day, { answer: entry.answer, number: num });
        }
    }
    const inflight = new Map();
    const lastError = new Map();

    let own = loaded?.own ? {
        day: loaded.own.day,
        guesses: loaded.own.guesses.map(w => String(w)),
        status: loaded.own.status,
        shared: loaded.own.shared === true,
        source: loaded.own.source === 'nyt' ? 'nyt' : 'local'
    } : null;
    if (nytMode && own && own.source !== 'nyt') {
        own = null;
    }

    const streak = {
        current: Number.isInteger(loaded?.streak?.current) ? loaded.streak.current : 0,
        best: Number.isInteger(loaded?.streak?.best) ? loaded.streak.best : 0,
        lastWonDay: typeof loaded?.streak?.lastWonDay === 'string' ? loaded.streak.lastWonDay : null,
        played: Number.isInteger(loaded?.streak?.played) ? loaded.streak.played : 0,
        won: Number.isInteger(loaded?.streak?.won) ? loaded.streak.won : 0,
        distribution: Array.from({ length: WORDLE_MAX_GUESSES }, (_, i) => {
            const v = loaded?.streak?.distribution?.[i];
            return Number.isInteger(v) && v >= 0 ? v : 0;
        })
    };

    const groupStreak = {
        current: Number.isInteger(loaded?.groupStreak?.current) ? loaded.groupStreak.current : 0,
        best: Number.isInteger(loaded?.groupStreak?.best) ? loaded.groupStreak.best : 0,
        lastDay: typeof loaded?.groupStreak?.lastDay === 'string' ? loaded.groupStreak.lastDay : null
    };

    // day -> Map(playerId -> { playerId, name, status, guesses, rows, streak, best, updatedAt })
    const board = new Map();
    if (loaded?.board && typeof loaded.board === 'object') {
        for (const [day, entries] of Object.entries(loaded.board)) {
            if (parseDayMs(day) === null || !entries || typeof entries !== 'object') continue;
            const dayMap = new Map();
            for (const [pid, entry] of Object.entries(entries)) {
                if (!entry || dayMap.size >= WORDLE_MAX_PLAYERS) continue;
                dayMap.set(pid, { ...entry, playerId: pid, rows: [...entry.rows] });
            }
            if (dayMap.size) board.set(day, dayMap);
        }
    }

    function pruneDays(today) {
        const todayMs = parseDayMs(today);
        if (todayMs === null) return;
        const cutoff = todayMs - WORDLE_MAX_DAYS * DAY_MS;
        for (const day of board.keys()) {
            const ms = parseDayMs(day);
            if (ms === null || ms < cutoff) board.delete(day);
        }
    }

    function effectiveStreak(today) {
        const prev = previousDay(today);
        if (streak.lastWonDay === today || streak.lastWonDay === prev) return streak.current;
        return 0;
    }

    function effectiveGroupStreak(today) {
        const prev = previousDay(today);
        if (groupStreak.lastDay === today || groupStreak.lastDay === prev) return groupStreak.current;
        return 0;
    }

    function recordGroupWin(day) {
        const dayMs = parseDayMs(day);
        if (dayMs === null) return;
        const lastMs = groupStreak.lastDay ? parseDayMs(groupStreak.lastDay) : null;
        if (lastMs === null) {
            groupStreak.current = 1;
            groupStreak.lastDay = day;
        } else if (day === nextDay(groupStreak.lastDay)) {
            groupStreak.current += 1;
            groupStreak.lastDay = day;
        } else if (dayMs > lastMs) {
            groupStreak.current = 1;
            groupStreak.lastDay = day;
        }
        if (groupStreak.current > groupStreak.best) groupStreak.best = groupStreak.current;
    }

    function ensureToday() {
        const today = utcDay(now());
        pruneDays(today);
        if (!own || own.day !== today) {
            own = { day: today, guesses: [], status: 'playing', shared: false, source: nytMode ? 'nyt' : 'local' };
        }
        return today;
    }

    function resolvePuzzle(day) {
        if (!nytMode) {
            return { answer: dailyWord(roomTag, day), number: puzzleNumber(day), source: 'local' };
        }
        const cached = puzzles.get(day);
        return cached ? { answer: cached.answer, number: cached.number, source: 'nyt' } : null;
    }

    function persist() {
        if (!store?.save) return;
        const boardObj = {};
        for (const [day, dayMap] of board) {
            boardObj[day] = Object.fromEntries(dayMap);
        }
        store.save(roomTag, {
            own: own ? { ...own, guesses: [...own.guesses] } : null,
            streak: { ...streak },
            groupStreak: { ...groupStreak },
            board: boardObj
        });
    }

    function resultLine(day) {
        const entry = board.get(day)?.get(selfPlayerId);
        if (!entry) return null;
        return {
            type: 'wordle',
            v: 1,
            op: 'result',
            day,
            status: entry.status,
            guesses: entry.guesses,
            rows: [...entry.rows],
            streak: entry.streak,
            best: entry.best
        };
    }

    function scoreboardFor(day) {
        const dayMap = board.get(day);
        if (!dayMap) return [];
        const list = [...dayMap.values()].map(entry => {
            const liveName = entry.playerId === selfPlayerId ? selfName() : nameOf(entry.playerId);
            return {
                playerId: entry.playerId,
                name: cleanName(liveName, entry.name || entry.playerId),
                mine: entry.playerId === selfPlayerId,
                status: entry.status,
                guesses: entry.guesses,
                rows: [...entry.rows],
                streak: entry.streak,
                best: entry.best,
                updatedAt: entry.updatedAt
            };
        });
        list.sort((a, b) => {
            if (a.status !== b.status) return a.status === 'won' ? -1 : 1;
            if (a.guesses !== b.guesses) return a.guesses - b.guesses;
            if (a.streak !== b.streak) return b.streak - a.streak;
            return a.updatedAt - b.updatedAt;
        });
        const bestGuesses = list.find(e => e.status === 'won')?.guesses ?? null;
        for (const entry of list) {
            entry.winner = bestGuesses !== null && entry.status === 'won' && entry.guesses === bestGuesses;
        }
        return list;
    }

    function view() {
        const today = ensureToday();
        const prev = previousDay(today);
        const puzzle = resolvePuzzle(today);
        const answer = puzzle?.answer ?? null;
        const ready = Boolean(answer);
        const evaluated = ready ? own.guesses.map(word => ({ word, marks: evaluateGuess(word, answer) })) : [];
        const finished = ready && own.status !== 'playing';
        const rows = evaluated.map(g => g.marks);
        const currentStreak = effectiveStreak(today);
        const entry = board.get(today)?.get(selfPlayerId);
        const yesterdayBoard = prev ? scoreboardFor(prev) : [];
        const loading = !ready && inflight.has(today);
        return {
            day: today,
            puzzleNumber: puzzle?.number ?? puzzleNumber(today),
            puzzleStatus: ready ? 'ready' : (loading ? 'loading' : 'unavailable'),
            puzzleSource: nytMode ? 'nyt' : 'local',
            puzzleError: ready || loading ? null : (lastError.get(today) ?? "Could not load today's NYT Wordle."),
            selfPlayerId,
            status: own.status,
            guesses: evaluated,
            maxGuesses: WORDLE_MAX_GUESSES,
            answer: finished ? answer : null,
            shared: own.shared,
            shareText: finished ? formatShareText({
                day: today,
                status: own.status,
                rows,
                streak: entry?.streak ?? currentStreak
            }) : null,
            stats: {
                current: currentStreak,
                best: streak.best,
                played: streak.played,
                won: streak.won,
                distribution: [...streak.distribution]
            },
            groupStreak: {
                current: effectiveGroupStreak(today),
                best: groupStreak.best
            },
            scoreboard: scoreboardFor(today),
            yesterday: yesterdayBoard.length ? {
                day: prev,
                puzzleNumber: puzzles.get(prev)?.number ?? puzzleNumber(prev),
                scoreboard: yesterdayBoard
            } : null
        };
    }

    const emit = () => { if (!stopped) changed(view()); };

    async function sync() {
        if (!nytMode || stopped) return view();
        const today = ensureToday();
        if (puzzles.has(today)) return view();
        let pending = inflight.get(today);
        if (!pending) {
            pending = (async () => {
                try {
                    const res = await fetchPuzzle(today);
                    const ans = String(res?.answer ?? '').trim().toLowerCase();
                    if (!WORD_RE.test(ans)) throw new Error('Invalid NYT Wordle answer.');
                    const num = Number.isInteger(res?.number) && res.number >= 0 ? res.number : puzzleNumber(today);
                    const entry = { answer: ans, number: num };
                    puzzles.set(today, entry);
                    lastError.delete(today);
                    store?.savePuzzle?.(today, entry);
                } catch {
                    lastError.set(today, "Could not load today's NYT Wordle. Check your internet connection and retry.");
                } finally {
                    inflight.delete(today);
                    emit();
                }
            })();
            inflight.set(today, pending);
            emit();
        }
        await pending;
        return view();
    }

    function guess(rawWord) {
        const today = ensureToday();
        const puzzle = resolvePuzzle(today);
        if (!puzzle) throw new Error("Today's NYT Wordle is not loaded yet.");
        if (own.status !== 'playing') throw new Error("Today's puzzle is already finished.");
        const word = String(rawWord ?? '').trim().toLowerCase();
        if (!WORD_RE.test(word)) throw new Error('Enter a 5-letter word.');
        const answer = puzzle.answer;
        if (!isValidWord(word) && word !== answer) throw new Error('Not in word list.');
        own.guesses.push(word);
        const marks = evaluateGuess(word, answer);
        const won = marks === 'ggggg';
        const lost = !won && own.guesses.length >= WORDLE_MAX_GUESSES;
        if (won || lost) {
            own.status = won ? 'won' : 'lost';
            streak.played += 1;
            if (won) {
                streak.won += 1;
                streak.distribution[own.guesses.length - 1] += 1;
                const prev = previousDay(today);
                streak.current = streak.lastWonDay === prev ? streak.current + 1 : 1;
                streak.lastWonDay = today;
                if (streak.current > streak.best) streak.best = streak.current;
                recordGroupWin(today);
            } else {
                streak.current = 0;
            }
            const rows = own.guesses.map(w => evaluateGuess(w, answer));
            let dayMap = board.get(today);
            if (!dayMap) {
                dayMap = new Map();
                board.set(today, dayMap);
            }
            dayMap.set(selfPlayerId, {
                playerId: selfPlayerId,
                name: cleanName(selfName(), selfPlayerId),
                status: own.status,
                guesses: rows.length,
                rows,
                streak: streak.current,
                best: streak.best,
                updatedAt: now()
            });
            persist();
            const line = resultLine(today);
            if (line) broadcast(line);
        } else {
            persist();
        }
        const v = view();
        emit();
        return v;
    }

    function markShared() {
        ensureToday();
        if (own.status === 'playing') throw new Error("Finish today's puzzle first.");
        if (!own.shared) {
            own.shared = true;
            persist();
        }
        const v = view();
        emit();
        return v;
    }

    function handle(peerId, rawLine) {
        if (stopped || !allow(peerId)) return;
        const pid = playerIdOf(peerId);
        if (!pid || pid === selfPlayerId) return;
        const today = ensureToday();
        const parsed = parseWordleLine(rawLine, today);
        if (!parsed) return;
        let dayMap = board.get(parsed.day);
        if (!dayMap) {
            dayMap = new Map();
            board.set(parsed.day, dayMap);
        }
        // Ignore overwrite attempts for the same player on the same day.
        if (dayMap.has(pid)) return;
        if (dayMap.size >= WORDLE_MAX_PLAYERS) return;
        dayMap.set(pid, {
            playerId: pid,
            name: cleanName(nameOf(peerId), pid),
            status: parsed.status,
            guesses: parsed.guesses,
            rows: parsed.rows,
            streak: parsed.streak,
            best: parsed.best,
            updatedAt: now()
        });
        if (parsed.status === 'won') recordGroupWin(parsed.day);
        persist();
        if (parsed.day === today || parsed.day === previousDay(today)) emit();
    }

    function opened(peerId) {
        if (stopped) return;
        const today = ensureToday();
        const line = resultLine(today);
        if (line) send(peerId, line);
    }

    if (nytMode && !puzzles.has(utcDay(now()))) {
        void sync();
    }

    return {
        state: () => view(),
        sync,
        guess,
        markShared,
        handle,
        opened,
        stop() { stopped = true; }
    };
}
