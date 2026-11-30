// Daily Wordle UI: dedicated window (wordle-window.html) or fallback dialog, /wordle command, and chat result cards.
(function () {
    const api = window.asscrack;
    const byId = id => document.getElementById(id);
    const dialog = byId('wordle-dialog');
    const gridEl = byId('wordle-grid');
    const keyboardEl = byId('wordle-keyboard');
    if (!dialog || !gridEl || !keyboardEl || !api?.getWordle) return;

    const isWindow = dialog.dataset.mode === 'window';
    const ROWS = 6;
    const COLS = 5;
    const COMMAND = /^\/wordle(?:\s+([\s\S]*))?$/i;
    const SHARE_HEAD = /^Wordle (\d{4}-\d{2}-\d{2}) ([1-6X])\/6(?:\s+\((\d+)-day streak\))?$/;
    const KEY_ROWS = [
        ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
        ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
        ['Enter', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', 'Backspace']
    ];
    const RANK = { b: 1, y: 2, g: 3 };
    const MARK_CLASS = { g: 'correct', y: 'present', b: 'absent' };
    const EMOJI_MARK = new Map([['🟩', 'correct'], ['🟨', 'present'], ['⬛', 'absent']]);
    const AVATAR_HASH = /^[a-f0-9]{16,64}$/i;
    const HARD_KEY = 'asscrack.wordleHardMode.v1';
    const CONTRAST_KEY = 'asscrack.wordleContrast.v1';
    const ORDINALS = ['1st', '2nd', '3rd', '4th', '5th'];

    function readPref(key) {
        try { return window.localStorage?.getItem(key) ?? null; } catch { return null; }
    }

    function writePref(key, value) {
        try { window.localStorage?.setItem(key, value); } catch { /* ignore */ }
    }

    let view = null;
    let draft = '';
    let busy = false;
    let boardTab = 'today';
    let hardMode = readPref(HARD_KEY) === '1';
    let highContrast = readPref(CONTRAST_KEY) === 'high';
    let shakeTimer = null;
    const rowEls = [];
    const tiles = [];
    const keyButtons = new Map();
    const isReady = () => !view?.puzzleStatus || view.puzzleStatus === 'ready';

    function setRoomStatus(text) {
        const status = byId('status');
        if (status) status.textContent = text;
    }

    function setDialogStatus(text) {
        const el = byId('wordle-status');
        if (el) el.textContent = text;
    }

    function errorText(err) {
        return String(err?.message ?? err ?? '').replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/, '');
    }

    function element(tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined) el.textContent = text;
        return el;
    }

    function buildGrid() {
        for (let r = 0; r < ROWS; r++) {
            const row = element('div', 'wordle-row');
            row.setAttribute('role', 'row');
            const rowTiles = [];
            for (let c = 0; c < COLS; c++) {
                const tile = element('div', 'wordle-tile');
                tile.setAttribute('role', 'gridcell');
                row.append(tile);
                rowTiles.push(tile);
            }
            gridEl.append(row);
            rowEls.push(row);
            tiles.push(rowTiles);
        }
    }

    function buildKeyboard() {
        for (const rowKeys of KEY_ROWS) {
            const row = element('div', 'wordle-key-row');
            for (const k of rowKeys) {
                const btn = element('button', 'wordle-key', k === 'Backspace' ? '⌫' : k);
                btn.type = 'button';
                btn.dataset.key = k;
                if (k === 'Enter' || k === 'Backspace') btn.classList.add('wordle-key-wide');
                if (k === 'Backspace') btn.setAttribute('aria-label', 'Backspace');
                row.append(btn);
                if (k.length === 1) keyButtons.set(k.toLowerCase(), btn);
            }
            keyboardEl.append(row);
        }
    }

    function renderGrid() {
        const guesses = view?.guesses ?? [];
        const playing = !view || view.status === 'playing';
        const activeRow = playing ? guesses.length : -1;
        for (let r = 0; r < ROWS; r++) {
            const committed = guesses[r];
            for (let c = 0; c < COLS; c++) {
                const tile = tiles[r][c];
                tile.className = 'wordle-tile';
                if (committed) {
                    tile.textContent = committed.word[c].toUpperCase();
                    tile.classList.add(MARK_CLASS[committed.marks[c]] ?? 'absent');
                } else if (r === activeRow) {
                    const ch = draft[c] ?? '';
                    tile.textContent = ch.toUpperCase();
                    if (ch) tile.classList.add('filled');
                } else {
                    tile.textContent = '';
                }
            }
        }
    }

    function renderKeyboard() {
        const best = new Map();
        for (const g of view?.guesses ?? []) {
            for (let i = 0; i < COLS; i++) {
                const ch = g.word[i];
                const mark = g.marks[i];
                if ((RANK[mark] ?? 0) > (RANK[best.get(ch)] ?? 0)) best.set(ch, mark);
            }
        }
        for (const [ch, btn] of keyButtons) {
            btn.className = 'wordle-key';
            const mark = best.get(ch);
            if (mark) btn.classList.add(MARK_CLASS[mark]);
        }
    }

    function renderStats() {
        const statsEl = byId('wordle-stats');
        if (!statsEl) return;
        statsEl.textContent = '';
        const s = view?.stats ?? { current: 0, best: 0, played: 0, won: 0 };
        const items = [
            ['Streak', String(s.current)],
            ['Best', String(s.best)],
            ['Wins', `${s.won}/${s.played}`]
        ];
        if (view?.groupStreak) items.push(['Room', String(view.groupStreak.current ?? 0)]);
        for (const [label, value] of items) {
            const box = element('div', 'wordle-stat');
            box.append(element('span', 'wordle-stat-val', value), element('span', 'wordle-stat-label', label));
            statsEl.append(box);
        }
        const dist = Array.isArray(s.distribution) ? s.distribution : [0, 0, 0, 0, 0, 0];
        const maxDist = Math.max(1, ...dist);
        const distWrap = element('div', 'wordle-dist');
        const wonRow = view?.status === 'won' ? view.guesses?.length : 0;
        for (let i = 0; i < ROWS; i++) {
            const count = Number.isInteger(dist[i]) && dist[i] >= 0 ? dist[i] : 0;
            const row = element('div', 'wordle-dist-row');
            const track = element('div', 'wordle-dist-track');
            const bar = element('div', count > 0 && i + 1 === wonRow ? 'wordle-dist-bar current' : 'wordle-dist-bar');
            bar.style.width = count > 0 ? `${Math.max(10, Math.round((count / maxDist) * 100))}%` : '0%';
            bar.append(element('span', 'wordle-dist-count', String(count)));
            track.append(bar);
            row.append(element('span', 'wordle-dist-label', String(i + 1)), track);
            distWrap.append(row);
        }
        statsEl.append(distWrap);
    }

    function renderScoreboard() {
        const list = byId('wordle-scoreboard');
        const empty = byId('wordle-board-empty');
        const tabs = byId('wordle-board-tabs');
        const todayBtn = byId('wordle-tab-today');
        const yesterdayBtn = byId('wordle-tab-yesterday');
        const summary = byId('wordle-board-summary');
        if (!list) return;
        list.textContent = '';
        const hasYesterday = Boolean(view?.yesterday?.scoreboard?.length);
        if (!hasYesterday && boardTab === 'yesterday') boardTab = 'today';
        if (tabs) tabs.hidden = !hasYesterday;
        if (todayBtn) todayBtn.setAttribute('aria-pressed', String(boardTab === 'today'));
        if (yesterdayBtn) yesterdayBtn.setAttribute('aria-pressed', String(boardTab === 'yesterday'));
        const showingYesterday = boardTab === 'yesterday' && hasYesterday;
        const entries = showingYesterday ? view.yesterday.scoreboard : (view?.scoreboard ?? []);
        if (empty) {
            empty.textContent = showingYesterday ? 'No scores yesterday.' : 'No scores yet today.';
            empty.hidden = entries.length > 0;
        }
        if (summary) {
            if (entries.length === 0) {
                summary.textContent = '';
                summary.hidden = true;
            } else {
                const solved = entries.filter(e => e.status === 'won');
                const avg = solved.length ? (solved.reduce((sum, e) => sum + e.guesses, 0) / solved.length).toFixed(1) : null;
                summary.textContent = avg ? `${solved.length}/${entries.length} solved · avg ${avg}` : `${solved.length}/${entries.length} solved`;
                summary.hidden = false;
            }
        }
        const names = entries.map(e => e.name);
        for (const entry of entries) {
            const cls = ['wordle-score-row'];
            if (entry.mine) cls.push('mine');
            if (entry.winner) cls.push('winner');
            const li = element('li', cls.join(' '));
            const label = names.indexOf(entry.name) !== names.lastIndexOf(entry.name)
                ? `${entry.name} (${String(entry.playerId).slice(-4)})` : entry.name;
            const head = element('div', 'wordle-score-head');
            const avatar = element('span', 'wordle-score-avatar', (entry.name || '?')[0].toUpperCase());
            if (typeof entry.avatarHash === 'string' && AVATAR_HASH.test(entry.avatarHash)) {
                const img = element('img', 'wordle-score-pic avatar-pic');
                img.alt = '';
                img.decoding = 'async';
                img.draggable = false;
                img.src = `avatar/${entry.avatarHash}`;
                img.addEventListener('error', () => img.remove());
                avatar.prepend(img);
            }
            head.append(avatar, element('span', 'wordle-score-name', label));
            if (entry.winner) {
                const win = element('span', 'wordle-winner-pill', '★');
                win.title = 'Best score';
                head.append(win);
            }
            if (entry.streak >= 2) head.append(element('span', 'wordle-streak-pill', `${entry.streak}d`));
            const score = entry.status === 'won' ? `${entry.guesses}/6` : 'X/6';
            head.append(element('span', 'wordle-score-num', score));
            const mini = element('div', 'wordle-mini');
            for (const row of entry.rows) {
                const miniRow = element('div', 'wordle-mini-row');
                for (const ch of row) miniRow.append(element('span', `wordle-mini-cell ${MARK_CLASS[ch] ?? 'absent'}`));
                mini.append(miniRow);
            }
            li.append(head, mini);
            list.append(li);
        }
    }

    function renderBadge() {
        const badge = byId('wordle-badge');
        if (!badge) return;
        const count = view?.scoreboard?.length ?? 0;
        badge.textContent = count > 0 ? String(count) : '';
        badge.hidden = count === 0;
    }

    function renderActions() {
        const actions = byId('wordle-actions');
        const shareBtn = byId('wordle-share');
        const retryBtn = byId('wordle-retry');
        const status = view?.puzzleStatus;
        const ready = !status || status === 'ready';
        const finished = ready && view && view.status !== 'playing';
        if (actions) actions.hidden = !finished;
        if (shareBtn) {
            shareBtn.disabled = !finished || view.shared === true;
            shareBtn.textContent = view?.shared ? 'Shared' : 'Share to chat';
        }
        if (retryBtn) {
            retryBtn.hidden = status !== 'unavailable';
            retryBtn.disabled = busy;
        }
        const dayEl = byId('wordle-day');
        if (dayEl) dayEl.textContent = view?.day ? (view.puzzleNumber ? `#${view.puzzleNumber} · ${view.day}` : view.day) : '';
        if (status === 'loading') {
            setDialogStatus("Loading today's NYT Wordle…");
        } else if (status === 'unavailable') {
            setDialogStatus(view.puzzleError || "Could not load today's NYT Wordle.");
        } else if (view?.status === 'won') {
            setDialogStatus(`Solved in ${view.guesses.length}/6 (${view.answer.toUpperCase()})`);
        } else if (view?.status === 'lost') {
            setDialogStatus(`Answer: ${view.answer.toUpperCase()}`);
        }
    }

    function render() {
        renderGrid();
        renderKeyboard();
        renderStats();
        renderScoreboard();
        renderBadge();
        renderActions();
    }

    function apply(next) {
        if (!next || typeof next !== 'object') return;
        const prevStatus = view?.status;
        view = next;
        if (prevStatus !== view.status && view.status !== 'playing') draft = '';
        render();
    }

    async function refresh() {
        try {
            const next = await api.getWordle();
            if (next) apply(next);
        } catch (err) {
            setDialogStatus(errorText(err));
        }
    }

    async function open() {
        if (!isWindow && api.openWordleWindow) {
            try {
                if (await api.openWordleWindow()) return;
            } catch { /* Fall back to the in-page dialog. */ }
        }
        if (!isWindow && !dialog.open) {
            if (dialog.showModal) dialog.showModal();
            else dialog.open = true;
        }
        setDialogStatus('');
        await refresh();
    }

    function close() {
        if (!isWindow && dialog.open) {
            if (dialog.close) dialog.close();
            else dialog.open = false;
        }
    }

    function applyPrefs() {
        if (highContrast) dialog.setAttribute('data-wordle-contrast', 'high');
        else dialog.removeAttribute('data-wordle-contrast');
        byId('wordle-hard-toggle')?.setAttribute('aria-pressed', String(hardMode));
        byId('wordle-contrast-toggle')?.setAttribute('aria-pressed', String(highContrast));
    }

    function triggerShake() {
        const activeRow = (!view || view.status === 'playing') ? (view?.guesses?.length ?? 0) : -1;
        const rowEl = rowEls[activeRow];
        if (!rowEl) return;
        rowEl.classList.remove('shake');
        void rowEl.offsetWidth;
        rowEl.classList.add('shake');
        clearTimeout(shakeTimer);
        shakeTimer = setTimeout(() => rowEl.classList.remove('shake'), 400);
    }

    // Keep in sync with validateHardGuess in src/network/wordle.mjs.
    function validateHardGuess(guess, priorGuesses) {
        const g = String(guess ?? '').trim().toLowerCase();
        const requiredAt = Array(COLS).fill(null);
        const minCounts = new Map();
        for (const entry of priorGuesses ?? []) {
            const pw = String(entry?.word ?? '').toLowerCase();
            const pm = String(entry?.marks ?? '').toLowerCase();
            if (pw.length !== COLS || pm.length !== COLS) continue;
            const rowCounts = new Map();
            for (let i = 0; i < COLS; i++) {
                if (pm[i] === 'g') requiredAt[i] = pw[i];
                if (pm[i] === 'g' || pm[i] === 'y') rowCounts.set(pw[i], (rowCounts.get(pw[i]) ?? 0) + 1);
            }
            for (const [ch, count] of rowCounts) {
                if (count > (minCounts.get(ch) ?? 0)) minCounts.set(ch, count);
            }
        }
        for (let i = 0; i < COLS; i++) {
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

    async function submitGuess() {
        if (busy || !view || !isReady() || view.status !== 'playing') return;
        if (draft.length !== COLS) {
            setDialogStatus('Not enough letters.');
            triggerShake();
            return;
        }
        if (hardMode && view.guesses?.length) {
            const check = validateHardGuess(draft, view.guesses);
            if (!check.ok) {
                setDialogStatus(check.error);
                triggerShake();
                return;
            }
        }
        busy = true;
        setDialogStatus('');
        try {
            const next = await api.guessWordle(draft);
            draft = '';
            apply(next);
        } catch (err) {
            setDialogStatus(errorText(err));
            triggerShake();
        } finally {
            busy = false;
        }
    }

    function handleKey(key) {
        if (!view || !isReady() || view.status !== 'playing' || busy) return;
        if (key === 'Enter') {
            void submitGuess();
        } else if (key === 'Backspace') {
            if (draft.length > 0) {
                draft = draft.slice(0, -1);
                setDialogStatus('');
                renderGrid();
            }
        } else if (/^[a-zA-Z]$/.test(key) && draft.length < COLS) {
            draft += key.toLowerCase();
            setDialogStatus('');
            renderGrid();
        }
    }

    async function share() {
        if (busy) return false;
        busy = true;
        try {
            if (!view) await refresh();
            if (!view || view.status === 'playing' || !view.shareText) {
                await open();
                setDialogStatus("Finish today's puzzle first.");
                return false;
            }
            if (view.shared) {
                setDialogStatus('Already shared today.');
                return false;
            }
            if (isWindow && api.shareWordle) {
                const ok = await api.shareWordle();
                if (ok) setDialogStatus('Shared to chat.');
                return ok;
            }
            const sent = await window.roomChat?.postText?.(view.shareText);
            if (!sent) return false;
            apply(await api.markWordleShared());
            setDialogStatus('Shared to chat.');
            return true;
        } catch (err) {
            setDialogStatus(errorText(err));
            return false;
        } finally {
            busy = false;
        }
    }

    function parseShare(text) {
        const lines = String(text ?? '').trim().split(/\r?\n/);
        if (lines.length < 2 || lines.length > ROWS + 1) return null;
        const head = SHARE_HEAD.exec(lines[0].trim());
        if (!head) return null;
        const score = head[2];
        const rowLines = lines.slice(1);
        if (score === 'X' && rowLines.length !== ROWS) return null;
        if (score !== 'X' && rowLines.length !== Number(score)) return null;
        const rows = [];
        for (const line of rowLines) {
            const chars = [...line.trim()];
            if (chars.length !== COLS) return null;
            const classes = chars.map(c => EMOJI_MARK.get(c));
            if (classes.some(c => !c)) return null;
            rows.push(classes);
        }
        return { day: head[1], score, streak: head[3] ? Number(head[3]) : 0, rows };
    }

    function decorateMessage(item, text) {
        const parsed = parseShare(text);
        if (!item || !parsed) return false;
        const textEl = item.querySelector?.('.text');
        if (textEl) textEl.classList.add('sr-only');
        const host = item.querySelector?.('.bubble-text') ?? item;
        const card = element('div', 'wordle-chat-card');
        const head = element('div', 'wordle-card-head');
        head.append(element('span', 'wordle-card-title', 'Wordle'));
        head.append(element('span', 'wordle-card-day', parsed.day));
        if (parsed.streak >= 2) head.append(element('span', 'wordle-streak-pill', `${parsed.streak}d`));
        head.append(element('span', 'wordle-card-score', `${parsed.score}/6`));
        const grid = element('div', 'wordle-card-grid');
        grid.setAttribute('aria-hidden', 'true');
        for (const row of parsed.rows) {
            const rowEl = element('div', 'wordle-card-row');
            for (const cls of row) rowEl.append(element('span', `wordle-card-cell ${cls}`));
            grid.append(rowEl);
        }
        const label = view?.day === parsed.day && view?.status !== 'playing' ? 'View board' : 'Play';
        const playBtn = element('button', 'wordle-card-play', label);
        playBtn.type = 'button';
        playBtn.addEventListener('click', () => void open());
        card.append(head, grid, playBtn);
        host.append(card);
        return true;
    }

    function isCommand(text) {
        return COMMAND.test(String(text ?? '').trim());
    }

    function command(text) {
        const match = COMMAND.exec(String(text ?? '').trim());
        if (!match) return false;
        const arg = (match[1] ?? '').trim().toLowerCase();
        if (!arg) {
            setRoomStatus('');
            return open().then(() => true);
        }
        if (arg === 'share') {
            return share();
        }
        setRoomStatus('Use /wordle or /wordle share.');
        return Promise.resolve(false);
    }

    function reset() {
        close();
        view = null;
        draft = '';
        busy = false;
        boardTab = 'today';
        setDialogStatus('');
        render();
    }

    buildGrid();
    buildKeyboard();
    applyPrefs();

    keyboardEl.addEventListener('click', event => {
        const btn = event.target?.closest?.('.wordle-key');
        if (!btn) return;
        handleKey(btn.dataset.key);
    });

    document.addEventListener('keydown', event => {
        if (!(isWindow || dialog.open) || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!view || !isReady() || view.status !== 'playing' || busy) return;
        if (event.key === 'Enter' && event.target?.tagName === 'BUTTON' && !event.target.classList?.contains?.('wordle-key')) return;
        if (event.key === 'Enter' || event.key === 'Backspace' || /^[a-zA-Z]$/.test(event.key)) {
            event.preventDefault();
            handleKey(event.key);
        }
    });

    byId('wordle-toggle')?.addEventListener('click', () => void open());
    byId('wordle-open')?.addEventListener('click', () => {
        byId('room-options')?.hidePopover?.();
        void open();
    });
    byId('wordle-close')?.addEventListener('click', close);
    byId('wordle-hard-toggle')?.addEventListener('click', () => {
        hardMode = !hardMode;
        writePref(HARD_KEY, hardMode ? '1' : '0');
        applyPrefs();
    });
    byId('wordle-contrast-toggle')?.addEventListener('click', () => {
        highContrast = !highContrast;
        writePref(CONTRAST_KEY, highContrast ? 'high' : 'normal');
        applyPrefs();
    });
    byId('wordle-retry')?.addEventListener('click', async () => {
        if (busy) return;
        busy = true;
        renderActions();
        setDialogStatus("Loading today's NYT Wordle…");
        try {
            await refresh();
        } finally {
            busy = false;
            renderActions();
        }
    });
    byId('wordle-share')?.addEventListener('click', () => void share());
    byId('wordle-copy')?.addEventListener('click', async () => {
        if (!view?.shareText) return;
        try {
            await api.copyText?.(view.shareText);
            setDialogStatus('Copied.');
        } catch (err) {
            setDialogStatus(errorText(err));
        }
    });
    byId('wordle-tab-today')?.addEventListener('click', () => {
        boardTab = 'today';
        renderScoreboard();
    });
    byId('wordle-tab-yesterday')?.addEventListener('click', () => {
        boardTab = 'yesterday';
        renderScoreboard();
    });

    api.onWordle?.(apply);
    api.onWordleShareRequest?.(() => void share());
    api.onPeerName?.(() => renderScoreboard());

    if (isWindow) void refresh();

    window.wordleUi = { open, close, sync: refresh, command, isCommand, share, decorateMessage, parseShare, reset, view: () => view };
})();
