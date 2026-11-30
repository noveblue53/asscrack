// Daily Wordle dialog (wordle.mjs): interactive 5x6 board, keyboard, /wordle command, chat share, and room scoreboard.
(function () {
    const api = window.asscrack;
    const byId = id => document.getElementById(id);
    const dialog = byId('wordle-dialog');
    const gridEl = byId('wordle-grid');
    const keyboardEl = byId('wordle-keyboard');
    if (!dialog || !gridEl || !keyboardEl || !api?.getWordle) return;

    const ROWS = 6;
    const COLS = 5;
    const COMMAND = /^\/wordle(?:\s+([\s\S]*))?$/i;
    const KEY_ROWS = [
        ['Q', 'W', 'E', 'R', 'T', 'Y', 'U', 'I', 'O', 'P'],
        ['A', 'S', 'D', 'F', 'G', 'H', 'J', 'K', 'L'],
        ['Enter', 'Z', 'X', 'C', 'V', 'B', 'N', 'M', 'Backspace']
    ];
    const RANK = { b: 1, y: 2, g: 3 };
    const MARK_CLASS = { g: 'correct', y: 'present', b: 'absent' };

    let view = null;
    let draft = '';
    let busy = false;
    const tiles = [];
    const keyButtons = new Map();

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
        for (const [label, value] of items) {
            const box = element('div', 'wordle-stat');
            box.append(element('span', 'wordle-stat-val', value), element('span', 'wordle-stat-label', label));
            statsEl.append(box);
        }
    }

    function renderScoreboard() {
        const list = byId('wordle-scoreboard');
        const empty = byId('wordle-board-empty');
        if (!list) return;
        list.textContent = '';
        const entries = view?.scoreboard ?? [];
        if (empty) empty.hidden = entries.length > 0;
        const names = entries.map(e => e.name);
        for (const entry of entries) {
            const li = element('li', entry.mine ? 'wordle-score-row mine' : 'wordle-score-row');
            const label = names.indexOf(entry.name) !== names.lastIndexOf(entry.name)
                ? `${entry.name} (${String(entry.playerId).slice(-4)})` : entry.name;
            const head = element('div', 'wordle-score-head');
            head.append(element('span', 'wordle-score-name', label));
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

    function renderActions() {
        const actions = byId('wordle-actions');
        const shareBtn = byId('wordle-share');
        const finished = view && view.status !== 'playing';
        if (actions) actions.hidden = !finished;
        if (shareBtn) {
            shareBtn.disabled = !finished || view.shared === true;
            shareBtn.textContent = view?.shared ? 'Shared' : 'Share to chat';
        }
        const dayEl = byId('wordle-day');
        if (dayEl) dayEl.textContent = view?.day ?? '';
        if (view?.status === 'won') {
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
        if (!dialog.open) {
            if (dialog.showModal) dialog.showModal();
            else dialog.open = true;
        }
        setDialogStatus('');
        await refresh();
    }

    function close() {
        if (dialog.open) {
            if (dialog.close) dialog.close();
            else dialog.open = false;
        }
    }

    async function submitGuess() {
        if (busy || !view || view.status !== 'playing') return;
        if (draft.length !== COLS) {
            setDialogStatus('Not enough letters.');
            return;
        }
        busy = true;
        setDialogStatus('');
        try {
            const next = await api.guessWordle(draft);
            draft = '';
            apply(next);
        } catch (err) {
            setDialogStatus(errorText(err));
        } finally {
            busy = false;
        }
    }

    function handleKey(key) {
        if (!view || view.status !== 'playing' || busy) return;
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
        setDialogStatus('');
        render();
    }

    buildGrid();
    buildKeyboard();

    keyboardEl.addEventListener('click', event => {
        const btn = event.target?.closest?.('.wordle-key');
        if (!btn) return;
        handleKey(btn.dataset.key);
    });

    document.addEventListener('keydown', event => {
        if (!dialog.open || event.ctrlKey || event.metaKey || event.altKey) return;
        if (!view || view.status !== 'playing' || busy) return;
        if (event.key === 'Enter' && event.target?.tagName === 'BUTTON' && !event.target.classList?.contains?.('wordle-key')) return;
        if (event.key === 'Enter' || event.key === 'Backspace' || /^[a-zA-Z]$/.test(event.key)) {
            event.preventDefault();
            handleKey(event.key);
        }
    });

    byId('wordle-open')?.addEventListener('click', () => {
        byId('room-options')?.hidePopover?.();
        void open();
    });
    byId('wordle-close')?.addEventListener('click', close);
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

    api.onWordle?.(apply);
    api.onPeerName?.(() => renderScoreboard());

    window.wordleUi = { open, close, command, isCommand, share, reset, view: () => view };
})();
