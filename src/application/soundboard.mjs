export const MAX_SOUNDBOARD_SLOTS = 12;
export const MAX_CLIP_BYTES = 2 * 1024 * 1024;
export const MAX_CLIP_DURATION_MS = 5000;
export const CLIP_COOLDOWN_MS = 2000;
export const ALLOWED_AUDIO_EXTENSIONS = ['.mp3', '.wav', '.ogg', '.m4a', '.webm', '.flac', '.aac'];

function copyClip(clip) {
    return {
        id: clip.id,
        name: clip.name,
        size: clip.size,
        durationMs: clip.durationMs,
        lastPlayedAt: clip.lastPlayedAt
    };
}

export function createSoundboard({
    now = () => Date.now(),
    maxSlots = MAX_SOUNDBOARD_SLOTS,
    maxBytes = MAX_CLIP_BYTES,
    maxDurationMs = MAX_CLIP_DURATION_MS,
    cooldownMs = CLIP_COOLDOWN_MS
} = {}) {
    const slots = [];
    let nextSeq = 1;

    function findIndex(id) {
        return slots.findIndex(c => c.id === id);
    }

    function addClip({ id, name, path = null, size, durationMs = null } = {}) {
        if (!Number.isFinite(size) || size <= 0 || size > maxBytes) {
            return { ok: false, error: 'size' };
        }
        if (durationMs !== null && durationMs !== undefined) {
            if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > maxDurationMs) {
                return { ok: false, error: 'duration' };
            }
        }
        if (slots.length >= maxSlots) {
            return { ok: false, error: 'slots-full' };
        }
        const clipId = typeof id === 'string' && id ? id : `clip-${nextSeq++}`;
        if (findIndex(clipId) !== -1) {
            return { ok: false, error: 'duplicate' };
        }
        const clip = {
            id: clipId,
            name: String(name || 'Clip').trim() || 'Clip',
            path: path ?? null,
            size,
            durationMs: durationMs ?? null,
            lastPlayedAt: null
        };
        slots.push(clip);
        return { ok: true, clip: copyClip(clip) };
    }

    function removeClip(id) {
        const idx = findIndex(id);
        if (idx === -1) return false;
        slots.splice(idx, 1);
        return true;
    }

    function setClipDuration(id, durationMs) {
        const idx = findIndex(id);
        if (idx === -1) return { ok: false, error: 'not-found' };
        if (!Number.isFinite(durationMs) || durationMs <= 0 || durationMs > maxDurationMs) {
            slots.splice(idx, 1);
            return { ok: false, error: 'duration' };
        }
        slots[idx].durationMs = durationMs;
        return { ok: true, clip: copyClip(slots[idx]) };
    }

    function getClip(id) {
        const idx = findIndex(id);
        return idx === -1 ? null : copyClip(slots[idx]);
    }

    function list() {
        return slots.map(copyClip);
    }

    function canPlay(id, { inVoice = false, muted = false, now: at = now() } = {}) {
        if (inVoice !== true) return { ok: false, error: 'not-in-voice' };
        if (muted === true) return { ok: false, error: 'muted' };
        const idx = findIndex(id);
        if (idx === -1) return { ok: false, error: 'not-found' };
        const clip = slots[idx];
        if (clip.durationMs !== null && clip.durationMs > maxDurationMs) {
            return { ok: false, error: 'duration' };
        }
        if (clip.lastPlayedAt !== null) {
            const elapsed = at - clip.lastPlayedAt;
            if (elapsed < cooldownMs) {
                return { ok: false, error: 'cooldown', remainingMs: cooldownMs - elapsed };
            }
        }
        return { ok: true, clip: copyClip(clip) };
    }

    function trigger(id, { inVoice = false, muted = false, now: at = now() } = {}) {
        const check = canPlay(id, { inVoice, muted, now: at });
        if (!check.ok) return check;
        const idx = findIndex(id);
        slots[idx].lastPlayedAt = at;
        return { ok: true, clip: copyClip(slots[idx]) };
    }

    function clear() {
        slots.length = 0;
    }

    return {
        addClip,
        removeClip,
        setClipDuration,
        getClip,
        list,
        canPlay,
        trigger,
        clear
    };
}
