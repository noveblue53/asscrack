'use strict';

// Room music: the music bar of the room window (MU-5). In voice only. Now playing, Pause, Skip, Stop (the DJ), the
// music volume and ducking of this listener, the queue with Add (a YouTube link), Add files and the music folder (the
// DJ's own computer). The chat commands /play <link>, /skip, /queue and /pause (renderer.js calls command()).
// Each title is peer text: textContent only.
// Reads the globals of renderer.js: ownName and peerNames.
// The layout of this PC (music-settings.json): the bar folds to a thin strip (Collapse), the player opens in its own
// window (Pop out; the bar is then a strip), View > Music player hides the bar (a mark in the status bar shows it
// again). Order: hidden, then the pop-out window, then collapsed. The pop-out window (music-window.html) runs this file
// too: data-mode="window" on the bar, no layout buttons, the names come with the view (view.names).
(function () {
    const api = window.asscrack;
    const core = window.musicCore;
    if (!api || !core || typeof api.onMusic !== 'function' || !window.music) return;
    const byId = id => document.getElementById(id);
    const bar = byId('music-bar');
    if (!bar) return;
    const title = byId('music-title');
    const marquee = title?.parentElement?.classList?.contains('music-marquee') ? title.parentElement : null;
    const meta = byId('music-meta');
    const listenButton = byId('music-listen');
    const pauseButton = byId('music-pause');
    const skipButton = byId('music-skip');
    const shuffleButton = byId('music-shuffle');
    const loopButton = byId('music-loop');
    const stopButton = byId('music-stop');
    const volume = byId('music-volume');
    const ducking = byId('music-ducking');
    const queueToggle = byId('music-queue-toggle');
    const queuePanel = byId('music-queue-panel');
    const count = byId('music-count');
    const form = byId('music-add-form');
    const link = byId('music-link');
    const searchResults = byId('music-search-results');
    const filesButton = byId('music-files');
    const folderButton = byId('music-folder');
    const folderList = byId('music-folder-list');
    const list = byId('music-queue');
    const status = byId('music-status');
    const collapseButton = byId('music-collapse');
    const popoutButton = byId('music-popout');
    const visualizer = byId('music-visualizer');
    const mark = byId('music-mark');
    const viewItem = byId('view-music');
    const windowMode = bar.dataset.mode === 'window';

    let view = null;
    let statusTimer = null;
    let popoutOpen = false;
    let manualOpen = false;
    // The remembered pop-out window opens one time in each tuned-in session.
    let reopenTried = false;
    const settings = () => window.music.settings?.() ?? {};

    function nameOf(peerId) {
        if (peerId && peerId === view?.self) return (typeof ownName === 'string' && ownName) || 'You';
        const name = typeof peerNames !== 'undefined' ? peerNames.get(peerId) : view?.names?.[peerId];
        return name || String(peerId ?? '').slice(-8);
    }

    // Out of voice the bar is hidden: the text goes to the status line of the room.
    function setStatus(text) {
        if (bar.hidden) {
            const roomStatus = byId('status');
            if (roomStatus && text) roomStatus.textContent = text;
            return;
        }
        status.textContent = text ?? '';
        clearTimeout(statusTimer);
        if (text) statusTimer = setTimeout(() => { status.textContent = ''; }, 8000);
    }

    const errorText = err => String(err?.message ?? err ?? 'Error').replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '');

    function element(tag, className, text) {
        const el = document.createElement(tag);
        if (className) el.className = className;
        if (text !== undefined) el.textContent = text;
        return el;
    }

    function updateMarquee() {
        if (windowMode || !title || !marquee) return;
        const overflow = title.scrollWidth - marquee.clientWidth;
        if (overflow > 2) {
            const distance = overflow + 12;
            const duration = Math.max(4, Math.min(20, distance / 28)).toFixed(2);
            title.style?.setProperty('--marquee-distance', `-${distance}px`);
            title.style?.setProperty('--marquee-duration', `${duration}s`);
            title.classList?.add('scrolling');
        } else {
            title.classList?.remove('scrolling');
            title.style?.removeProperty('--marquee-distance');
            title.style?.removeProperty('--marquee-duration');
        }
    }

    // The layout of the room window. Gives true when the bar shows.
    function layout() {
        const s = settings();
        if (windowMode) {
            bar.hidden = false;
            return { shown: true, collapsed: false, autoCollapsed: false };
        }
        const inRoom = Boolean(view);
        const active = Boolean(view?.dj);
        const tunedIn = view?.tunedIn === true;
        const hidden = s.hidden === true;
        bar.hidden = !inRoom || hidden || (!active && !tunedIn && !manualOpen);
        const autoCollapsed = active && !tunedIn && !manualOpen;
        const collapsed = !bar.hidden && (autoCollapsed || s.collapsed === true || popoutOpen);
        bar.classList.toggle('collapsed', collapsed);
        if (collapseButton) {
            collapseButton.hidden = popoutOpen;
            const showExpand = autoCollapsed || collapsed;
            collapseButton.textContent = showExpand ? '▸' : '▾';
            collapseButton.setAttribute('aria-expanded', String(!showExpand));
            collapseButton.setAttribute('aria-label', showExpand ? 'Expand' : 'Collapse');
            collapseButton.title = showExpand ? 'Expand' : 'Collapse';
        }
        if (popoutButton) {
            popoutButton.setAttribute('aria-pressed', String(popoutOpen));
            popoutButton.setAttribute('aria-label', popoutOpen ? 'Pop in' : 'Pop out');
            popoutButton.title = popoutOpen ? 'Pop in' : 'Pop out';
        }
        if (mark) {
            mark.hidden = !inRoom || !bar.hidden;
            mark.textContent = view?.now ? `Music: ${view.now.title}` : 'Music';
        }
        viewItem?.setAttribute('aria-checked', String(!bar.hidden));
        if (!tunedIn) reopenTried = false;
        else if (s.popout === true && !popoutOpen && !reopenTried) {
            reopenTried = true;
            void run(() => api.musicPopout?.(true));
        }
        return { shown: !bar.hidden, collapsed, autoCollapsed };
    }

    function render() {
        const inRoom = Boolean(view);
        const { shown, collapsed } = layout();
        if (visualizer) visualizer.value = settings().visualizer ?? 'spectrum';
        bar.dispatchEvent(new Event('musiclayout'));
        if (!shown) return;
        if (!inRoom) {
            bar.classList.remove('active');
            title.textContent = 'Not in a room';
            meta.textContent = '';
            if (listenButton) listenButton.hidden = true;
            for (const button of [pauseButton, skipButton, shuffleButton, loopButton, stopButton]) {
                if (button) button.hidden = true;
            }
            if (searchResults) { searchResults.replaceChildren(); searchResults.hidden = true; }
            count.textContent = '';
            count.hidden = true;
            list.replaceChildren();
            updateMarquee();
            return;
        }
        const active = Boolean(view.dj);
        const mine = view.mine === true;
        const tunedIn = view.tunedIn === true;
        bar.classList.toggle('active', active && Boolean(view.now));
        title.textContent = view.now ? view.now.title : active ? 'Waiting for the next track' : 'No music';
        const parts = [];
        if (active) parts.push(`DJ ${nameOf(view.dj)}`);
        if (view.now?.dur) parts.push(core.clock(view.now.dur));
        if (view.listeners > 0) parts.push(`${view.listeners} listening`);
        if (active && view.yt === false) parts.push('YouTube unavailable');
        if (mine && view.adding) parts.push('Adding…');
        meta.textContent = parts.join(' · ');
        if (listenButton) {
            listenButton.hidden = !active && !tunedIn;
            listenButton.textContent = tunedIn ? 'Tuned in' : 'Tune in';
            listenButton.setAttribute('aria-pressed', String(tunedIn));
        }
        const showTransport = Boolean(view.now) && (tunedIn || !collapsed);
        pauseButton.hidden = !showTransport;
        pauseButton.textContent = view.paused ? 'Play' : 'Pause';
        pauseButton.setAttribute('aria-pressed', String(view.paused === true));
        skipButton.hidden = !showTransport;
        if (shuffleButton) {
            shuffleButton.hidden = !mine;
            shuffleButton.disabled = view.queue.length < 2;
        }
        if (loopButton) {
            const looping = view.loop === 'track';
            loopButton.hidden = !mine;
            loopButton.setAttribute('aria-pressed', String(looping));
            loopButton.textContent = looping ? 'Loop: Track' : 'Loop';
        }
        stopButton.hidden = !mine;
        count.textContent = view.queue.length ? String(view.queue.length) : '';
        // 1.0.6: an empty badge (.count has a min-width and a background) drew a dark box at the right of Queue.
        count.hidden = !view.queue.length;
        // Only the DJ (or a member while no DJ plays) adds files: they are on this computer.
        const filesAllowed = !active || mine;
        filesButton.disabled = !filesAllowed;
        folderButton.disabled = !filesAllowed;
        filesButton.title = filesAllowed ? '' : 'Only the DJ can add files';
        if (!filesAllowed) folderList.hidden = true;
        list.replaceChildren(...view.queue.map((item, index) => {
            const row = element('li', 'music-item');
            row.dataset.id = item.id;
            row.append(element('span', 'music-item-title', item.title));
            const info = [item.src === 'file' ? 'File' : null, item.dur ? core.clock(item.dur) : null, nameOf(item.by)].filter(Boolean);
            row.append(element('span', 'music-item-meta', info.join(' · ')));
            if (mine) {
                const up = element('button', 'music-up', '↑');
                up.type = 'button';
                up.title = 'Move up';
                up.setAttribute('aria-label', `Move up: ${item.title}`);
                up.disabled = index === 0;
                const down = element('button', 'music-down', '↓');
                down.type = 'button';
                down.title = 'Move down';
                down.setAttribute('aria-label', `Move down: ${item.title}`);
                down.disabled = index === view.queue.length - 1;
                row.append(up, down);
            }
            if (mine || item.by === view.self) {
                const remove = element('button', 'music-remove', 'Remove');
                remove.type = 'button';
                remove.setAttribute('aria-label', `Remove: ${item.title}`);
                row.append(remove);
            }
            return row;
        }));
        if (!view.queue.length) list.append(element('li', 'music-empty', 'Queue empty'));
        updateMarquee();
    }

    function apply(next) {
        view = next ?? null;
        if (!view) manualOpen = false;
        render();
    }

    async function run(fn) {
        try {
            const result = await fn();
            if (result && typeof result === 'object' && 'dj' in result) apply(result);
            return result;
        } catch (err) {
            setStatus(errorText(err));
            return null;
        }
    }

    // A YouTube/Spotify link or search query of the add field or of /play. Gives true when the add went to the DJ (or this node resolved it).
    async function addLink(text) {
        const value = String(text ?? '').trim();
        if (!value) { setStatus('Enter a link or search term.'); return false; }
        setStatus('Searching…');
        const result = await run(() => api.musicAdd(value));
        if (!result) return false;
        if (result.ok === false) {
            setStatus(core.noticeText(result.kind) || 'Not added.');
            return false;
        }
        setStatus(result.count > 1 ? `Added ${result.count} videos.` : 'Added.');
        return true;
    }

    const isDirectLink = value => /^(?:https?:\/\/|spotify:|(?:(?:www\.|m\.|music\.)?youtube\.com|youtu\.be|(?:open|play)\.spotify\.com)(?:\/|$))/i.test(value);

    function clearSearchResults() {
        if (!searchResults) return;
        searchResults.replaceChildren();
        searchResults.hidden = true;
    }

    function showSearchResults(items) {
        if (!searchResults) return;
        const rows = (Array.isArray(items) ? items : []).slice(0, 5).map(item => {
            const row = element('li', 'music-search-item');
            const pick = element('button', 'music-search-pick');
            pick.type = 'button';
            pick.dataset.video = item.video;
            pick.append(element('span', 'music-search-title', item.title));
            const info = [item.author, item.dur ? core.clock(item.dur) : ''].filter(Boolean).join(' · ');
            if (info) pick.append(element('span', 'music-search-meta', info));
            row.append(pick);
            return row;
        });
        if (!rows.length) {
            clearSearchResults();
            return;
        }
        searchResults.replaceChildren(...rows);
        searchResults.hidden = false;
        queuePanel.hidden = false;
        queueToggle.setAttribute('aria-expanded', 'true');
    }

    form.addEventListener('submit', async event => {
        event.preventDefault();
        const value = String(link.value ?? '').trim();
        if (!value) { setStatus('Enter a link or search term.'); return; }
        if (!isDirectLink(value) && typeof api.musicSearch === 'function') {
            clearSearchResults();
            setStatus('Searching…');
            const result = await run(() => api.musicSearch(value));
            if (!result) return;
            if (result.ok === false) {
                setStatus(core.noticeText(result.kind) || 'No matching track found.');
                return;
            }
            setStatus('');
            showSearchResults(result.results);
            return;
        }
        clearSearchResults();
        if (await addLink(value)) link.value = '';
    });
    searchResults?.addEventListener('click', async event => {
        const pick = event.target?.closest?.('.music-search-pick');
        const video = pick?.dataset?.video;
        if (!video) return;
        clearSearchResults();
        if (await addLink(`https://www.youtube.com/watch?v=${video}`)) link.value = '';
    });
    listenButton?.addEventListener('click', () => run(() => api.musicListen?.(!(view?.tunedIn === true))));
    pauseButton.addEventListener('click', () => run(() => api.musicPause(!view?.paused)));
    skipButton.addEventListener('click', () => run(() => api.musicSkip()));
    shuffleButton?.addEventListener('click', () => run(() => api.musicShuffle?.()));
    loopButton?.addEventListener('click', () => run(() => api.musicLoop?.(view?.loop === 'track' ? 'off' : 'track')));
    stopButton.addEventListener('click', () => run(() => api.musicStop()));
    filesButton.addEventListener('click', async () => {
        const result = await run(() => api.musicAddFiles());
        if (result?.ok && result.count) setStatus(result.count > 1 ? `Added ${result.count} files.` : 'Added.');
    });
    collapseButton?.addEventListener('click', () => {
        if (Boolean(view?.dj) && view?.tunedIn !== true && !manualOpen) {
            manualOpen = true;
            void window.music.setSettings({ collapsed: false });
            render();
            return;
        }
        void window.music.setSettings({ collapsed: !(settings().collapsed === true) });
    });
    popoutButton?.addEventListener('click', () => { void run(() => api.musicPopout?.(!popoutOpen)); });
    visualizer?.addEventListener('change', () => { void window.music.setSettings({ visualizer: visualizer.value }); });
    mark?.addEventListener('click', () => {
        manualOpen = true;
        if (settings().hidden === true) void window.music.setSettings({ hidden: false });
        else render();
    });
    // View > Music player (layout.js).
    function toggleHidden() {
        if (bar.hidden) {
            manualOpen = true;
            return window.music.setSettings({ hidden: false });
        }
        manualOpen = false;
        return window.music.setSettings({ hidden: true });
    }
    if (!windowMode) window.addEventListener('resize', updateMarquee);
    queueToggle.addEventListener('click', () => {
        queuePanel.hidden = !queuePanel.hidden;
        queueToggle.setAttribute('aria-expanded', String(!queuePanel.hidden));
    });
    list.addEventListener('click', event => {
        const button = event.target?.closest?.('button');
        const row = button?.closest('.music-item');
        if (!row || !view) return;
        const id = row.dataset.id;
        const index = view.queue.findIndex(item => item.id === id);
        if (button.classList.contains('music-remove')) void run(() => api.musicRemove(id));
        else if (button.classList.contains('music-up')) void run(() => api.musicMove(id, index - 1));
        else if (button.classList.contains('music-down')) void run(() => api.musicMove(id, index + 1));
    });

    // The music folder: the first click shows the files (the main process keeps the paths; the window gets IDs and
    // names). "Change folder" opens the folder dialog.
    async function showFolder(choose) {
        const result = await run(() => (choose ? api.musicChooseFolder() : api.musicFolder()));
        if (!result) return;
        if (!result.folder) {
            if (!choose) return showFolder(true);
            return;
        }
        const rows = result.files.map(file => {
            const row = element('li', 'music-file');
            const add = element('button', 'music-file-add', file.name);
            add.type = 'button';
            add.dataset.id = file.id;
            add.title = 'Add';
            row.append(add);
            return row;
        });
        const change = element('li', 'music-file');
        const changeButton = element('button', 'music-folder-change', 'Change folder');
        changeButton.type = 'button';
        change.append(changeButton);
        if (!rows.length) rows.push(element('li', 'music-empty', 'No audio files'));
        folderList.replaceChildren(...rows, change);
        folderList.hidden = false;
    }
    folderButton.addEventListener('click', () => {
        if (!folderList.hidden) { folderList.hidden = true; return; }
        void showFolder(false);
    });
    folderList.addEventListener('click', async event => {
        const button = event.target?.closest?.('button');
        if (!button) return;
        if (button.classList.contains('music-folder-change')) return showFolder(true);
        const result = await run(() => api.musicAddFolderFile(button.dataset.id));
        if (result?.ok) setStatus('Added.');
    });

    volume.addEventListener('input', () => { void window.music.setSettings({ volume: Number(volume.value) }); });
    ducking.addEventListener('change', () => { void window.music.setSettings({ ducking: ducking.checked }); });
    function showSettings(value) {
        if (!value) return;
        volume.value = String(value.volume);
        ducking.checked = value.ducking === true;
        render();
    }
    Promise.resolve(api.getMusicSettings?.()).then(showSettings).catch(() => {});
    // A change of the other window (the pop-out window or the room window), or of the main process (popout).
    let shownSettings = '';
    window.music.onChange?.(() => {
        const value = settings();
        const key = JSON.stringify(value);
        if (key === shownSettings) return;
        shownSettings = key;
        if (document.activeElement !== volume && Number.isFinite(value.volume)) volume.value = String(value.volume);
        if (typeof value.ducking === 'boolean') ducking.checked = value.ducking;
        render();
    });
    api.onMusicPopout?.(state => {
        popoutOpen = state?.open === true;
        render();
    });

    api.onMusic(apply);
    api.onMusicNotice?.(notice => {
        const text = core.noticeText(notice?.kind);
        if (text) setStatus(text);
    });
    Promise.resolve(api.getMusic?.()).then(value => { if (value && !view) apply(value); }).catch(() => {});
    // A new name changes the lines.
    api.onPeerName?.(() => render());

    // renderer.js (sendMessage): false when the text is not a music command; else a promise of true when the command
    // ran (the text then leaves the box). /queue shows the queue in the status line of the bar.
    function command(text) {
        const parsed = core.parseCommand(text);
        if (!parsed) return false;
        return (async () => {
            if (parsed.name === 'play' && parsed.link) return addLink(parsed.link);
            if (parsed.name !== 'queue' && !view?.now) {
                setStatus('No music.');
                return true;
            }
            if (parsed.name === 'play') return Boolean(await run(() => api.musicPause(false)));
            if (parsed.name === 'skip') return Boolean(await run(() => api.musicSkip()));
            if (parsed.name === 'pause') return Boolean(await run(() => api.musicPause(!view?.paused)));
            const lines = core.queueLines(view, nameOf);
            queuePanel.hidden = false;
            queueToggle.setAttribute('aria-expanded', 'true');
            setStatus(lines.slice(0, 2).join(' · '));
            return true;
        })();
    }

    window.musicUi = { command, isCommand: core.isCommand, view: () => view, reset: () => apply(null), toggleHidden,
        hidden: () => settings().hidden === true, popoutOpen: () => popoutOpen };
})();
