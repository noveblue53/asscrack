'use strict';

(function () {
    const api = window.asscrack;
    const voice = window.voice;
    const toggle = document.getElementById('soundboard-toggle');
    const panel = document.getElementById('soundboard-panel');
    const closeBtn = document.getElementById('soundboard-close');
    const addBtn = document.getElementById('soundboard-add');
    const countEl = document.getElementById('soundboard-count');
    const statusEl = document.getElementById('soundboard-status');
    const listEl = document.getElementById('soundboard-list');
    if (!toggle || !panel || !addBtn || !listEl || !api) return;

    const MAX_SLOTS = 12;
    let clips = [];
    let cooldownTimer = null;

    const ERROR_TEXT = {
        'slots-full': 'Soundboard is full (12 clips max).',
        size: 'Clip must be 2 MB or less.',
        duration: 'Clip must be 5 s or less.',
        format: 'Unsupported audio format.',
        'not-in-voice': 'Join voice to play clips.',
        muted: 'Unmute to play clips.',
        cooldown: 'Wait 2 s before playing that clip again.'
    };

    function setStatus(text = '') {
        if (statusEl) statusEl.textContent = text;
    }

    function voiceReady() {
        const s = voice?.state?.();
        return Boolean(s?.inVoice && !s?.muted);
    }

    function render() {
        if (countEl) countEl.textContent = `${clips.length}/${MAX_SLOTS}`;
        addBtn.disabled = clips.length >= MAX_SLOTS;
        const canPlay = voiceReady();
        listEl.textContent = '';
        if (clips.length === 0) {
            const empty = document.createElement('p');
            empty.className = 'sb-empty';
            empty.textContent = 'No clips yet. Add up to 12 local audio files (5 s, 2 MB max).';
            listEl.appendChild(empty);
            return;
        }
        const now = Date.now();
        let nextRefreshMs = null;
        for (const clip of clips) {
            const row = document.createElement('div');
            row.className = 'sb-row';
            const playBtn = document.createElement('button');
            playBtn.type = 'button';
            playBtn.className = 'sb-play';
            playBtn.textContent = clip.name;
            const remaining = clip.lastPlayedAt ? Math.max(0, 2000 - (now - clip.lastPlayedAt)) : 0;
            if (remaining > 0) {
                nextRefreshMs = nextRefreshMs === null ? remaining : Math.min(nextRefreshMs, remaining);
            }
            playBtn.disabled = !canPlay || remaining > 0;
            playBtn.addEventListener('click', () => playClip(clip.id));

            const delBtn = document.createElement('button');
            delBtn.type = 'button';
            delBtn.className = 'sb-remove';
            delBtn.setAttribute('aria-label', `Remove ${clip.name}`);
            delBtn.textContent = '×';
            delBtn.addEventListener('click', () => removeClip(clip.id));

            row.append(playBtn, delBtn);
            listEl.appendChild(row);
        }
        if (cooldownTimer !== null) {
            clearTimeout(cooldownTimer);
            cooldownTimer = null;
        }
        if (nextRefreshMs !== null) {
            cooldownTimer = setTimeout(() => {
                cooldownTimer = null;
                render();
            }, nextRefreshMs + 20);
        }
    }

    async function refresh() {
        if (typeof api.listSoundboard !== 'function') return;
        clips = await api.listSoundboard();
        render();
    }

    async function addClip() {
        setStatus('');
        const res = await api.pickSoundboardClip();
        if (!res?.ok) {
            if (res?.error && res.error !== 'canceled') setStatus(ERROR_TEXT[res.error] || 'Could not add clip.');
            return;
        }
        try {
            const durationMs = await voice?.probeSoundboardDuration?.(res.bytes);
            if (durationMs !== null && durationMs !== undefined) {
                const checked = await api.setSoundboardDuration(res.clip.id, durationMs);
                if (!checked?.ok) {
                    setStatus(ERROR_TEXT[checked?.error] || 'Clip must be 5 s or less.');
                    await refresh();
                    return;
                }
            }
        } catch {
            await api.removeSoundboardClip(res.clip.id);
            setStatus('Could not decode audio clip.');
            await refresh();
            return;
        }
        await refresh();
    }

    async function removeClip(id) {
        setStatus('');
        await api.removeSoundboardClip(id);
        await refresh();
    }

    async function playClip(id) {
        setStatus('');
        if (!voiceReady()) {
            const s = voice?.state?.();
            setStatus(s?.inVoice ? ERROR_TEXT.muted : ERROR_TEXT['not-in-voice']);
            return;
        }
        const res = await api.playSoundboardClip(id);
        if (!res?.ok) {
            setStatus(ERROR_TEXT[res?.error] || 'Could not play clip.');
            await refresh();
            return;
        }
        try {
            const played = await voice?.playSoundboardClip?.(res.bytes);
            if (played && !played.ok) {
                setStatus(ERROR_TEXT[played.error] || 'Could not play clip.');
            }
        } catch {
            setStatus('Could not play clip.');
        }
        await refresh();
    }

    function setOpen(open) {
        panel.hidden = !open;
        toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) void refresh();
    }

    toggle.addEventListener('click', () => setOpen(panel.hidden));
    closeBtn?.addEventListener('click', () => setOpen(false));
    addBtn.addEventListener('click', () => void addClip());
    voice?.onChange?.(() => { if (!panel.hidden) render(); });
})();
