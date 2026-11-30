// Room music: the YouTube source of the DJ (youtubei.js, in the main process; MU-6, P10).
// - It gets only a video ID or a playlist ID that music.mjs checked (VIDEO_ID, LIST_ID). No room data: no name, no peer
//   ID, no text of the room.
// - The player script of YouTube (the signature and n functions) runs in a hidden sandboxed window with no network
//   (music-eval.mjs), never in the main process.
// - No cache on disk (the cache option of the library stays unset) and no log of the library (its log has the URLs).
// - Errors have a kind: 'refused' (YouTube does not play this video or list: private, removed, age, region) or
//   'unavailable' (the library does not work: a YouTube change, no network).
import { LIST_ID, MUSIC_LIMITS, SPOTIFY_ID, VIDEO_ID } from '../network/music.mjs';
import { youtubeStreamUrl } from './music-media.mjs';

// The clients of YouTube that the source tries, in this order (MU-6). Measured on this PC on 2026-11-23 with a public
// video: VISIONOS gave each byte range of the audio stream; ANDROID_VR, IOS and TV_SIMPLY gave only about the first
// minute (HTTP 403 after it); WEB_EMBEDDED, TV and WEB gave no stream. The two probes of stream() find a client that
// stops at the first minute, thus the order can change with YouTube and the list stays.
export const YOUTUBE_CLIENTS = Object.freeze(['VISIONOS', 'ANDROID_VR', 'TV_SIMPLY', 'WEB_EMBEDDED', 'TV']);
// The app clients: their stream URL works as YouTube gives it (no player script), with their own agent.
const NO_PLAYER = new Set(['VISIONOS', 'ANDROID_VR']);
const SESSION_MS = 30 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 15000;
const DESKTOP_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

export const sourceError = (kind, text) => Object.assign(new Error(text ?? kind), { kind });

// An error text with no URL, for the log.
const safe = err => String(err?.message ?? err).replace(/https?:\/\/\S+/g, '<url>').slice(0, 120);

const text = value => {
    if (typeof value === 'string') return value;
    const s = value?.text ?? value?.toString?.();
    return typeof s === 'string' && s !== '[object Object]' ? s : '';
};

const HTML_ENTITIES = { '&amp;': '&', '&quot;': '"', '&#39;': "'", '&#x27;': "'", '&lt;': '<', '&gt;': '>' };
const decodeHtml = value => String(value ?? '').replace(/&(?:amp|quot|#39|#x27|lt|gt);/gi, m => HTML_ENTITIES[m.toLowerCase()] ?? m);

function metaContent(html, prop) {
    const a = new RegExp(`<meta[^>]+property=["']${prop}["'][^>]+content=["']([^"']*)["']`, 'i').exec(html);
    if (a) return decodeHtml(a[1]).trim();
    const b = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]+property=["']${prop}["']`, 'i').exec(html);
    return b ? decodeHtml(b[1]).trim() : '';
}

export function parseSpotifyHtml(html) {
    if (typeof html !== 'string' || !html) return null;
    const nextMatch = /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
    if (nextMatch) {
        try {
            const data = JSON.parse(nextMatch[1]);
            const entity = data?.props?.pageProps?.state?.data?.entity;
            const title = text(entity?.name ?? entity?.title).trim();
            if (title) {
                const artists = Array.isArray(entity?.artists)
                    ? entity.artists.map(a => text(a?.name).trim()).filter(Boolean)
                    : [];
                const durationSec = Number.isFinite(entity?.duration) && entity.duration > 0
                    ? Math.round(entity.duration / 1000) : 0;
                return { title, artists, durationSec };
            }
        } catch { /* fall through to HTML meta fallbacks */ }
    }
    const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
    if (titleMatch) {
        const rawTitle = decodeHtml(titleMatch[1]).replace(/\s+/g, ' ').trim();
        const songMatch = /^(.+?)\s*-\s*song(?:\s+and\s+lyrics)?\s+by\s+(.+?)\s*\|\s*Spotify$/i.exec(rawTitle);
        if (songMatch) {
            return { title: songMatch[1].trim(), artists: [songMatch[2].trim()].filter(Boolean), durationSec: 0 };
        }
    }
    const ogTitle = metaContent(html, 'og:title');
    if (ogTitle) {
        const ogDesc = metaContent(html, 'og:description');
        const artistPart = ogDesc && !/^Listen to\b/i.test(ogDesc) ? ogDesc.split('·')[0].trim() : '';
        return { title: ogTitle, artists: artistPart ? [artistPart] : [], durationSec: 0 };
    }
    return null;
}

export function parseSpotifyListHtml(html) {
    if (typeof html !== 'string' || !html) return null;
    const nextMatch = /<script\b[^>]*\bid=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
    if (!nextMatch) return null;
    try {
        const data = JSON.parse(nextMatch[1]);
        const entity = data?.props?.pageProps?.state?.data?.entity;
        const rawList = Array.isArray(entity?.trackList) ? entity.trackList : [];
        const tracks = [];
        for (const item of rawList) {
            if (item?.isPlayable === false) continue;
            const title = text(item?.title ?? item?.name).trim();
            if (!title) continue;
            const artists = Array.isArray(item?.artists)
                ? item.artists.map(a => text(a?.name).trim()).filter(Boolean)
                : typeof item?.subtitle === 'string'
                    ? item.subtitle.split(/,\s*/).map(s => s.trim()).filter(Boolean)
                    : [];
            const durationSec = Number.isFinite(item?.duration) && item.duration > 0
                ? Math.round(item.duration / 1000) : 0;
            tracks.push({ title, artists, durationSec });
            if (tracks.length >= MUSIC_LIMITS.playlist) break;
        }
        if (!tracks.length) return null;
        return { title: text(entity?.name ?? entity?.title).trim(), tracks };
    } catch {
        return null;
    }
}

async function readCappedText(response, maxBytes = 512 * 1024) {
    const reader = response?.body?.getReader?.();
    if (!reader) return (await response.text()).slice(0, maxBytes);
    const chunks = [];
    let total = 0;
    try {
        while (total < maxBytes) {
            const { value, done } = await reader.read();
            if (done) break;
            const take = Math.min(value.byteLength, maxBytes - total);
            chunks.push(take === value.byteLength ? value : value.subarray(0, take));
            total += take;
            if (total >= maxBytes) {
                await reader.cancel().catch(() => {});
                break;
            }
        }
    } finally {
        reader.releaseLock?.();
    }
    return Buffer.concat(chunks).toString('utf8');
}

// load(): the youtubei.js module. evaluate(code): the sandbox (music-eval.mjs), gives { sig, n } or null.
// fetch: the fetch of the library and of the probe. now(): the clock. log(level, text): the log of the app; it gets
// the client name and a status, never a URL or a video ID.
export function createYouTubeSource({ load = () => import('youtubei.js'), evaluate, fetch = globalThis.fetch, now = Date.now,
    log = () => {}, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
    let session = null;
    let pending = null;
    let lib = null;

    function timedFetch(input, init) {
        const sig = AbortSignal.timeout(timeoutMs);
        const existing = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        const signal = existing ? AbortSignal.any([existing, sig]) : sig;
        return fetch(input, { ...init, signal });
    }

    async function withTimeout(promise, ms = timeoutMs) {
        let timer;
        try {
            return await Promise.race([
                promise,
                new Promise((_resolve, reject) => {
                    timer = setTimeout(() => reject(sourceError('unavailable', 'YouTube request timed out')), ms);
                    timer?.unref?.();
                })
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    async function innertube() {
        if (session && now() - session.at < SESSION_MS) return session.yt;
        if (!pending) {
            pending = (async () => {
                try {
                    lib = await load();
                    lib.Log?.setLevel?.(lib.Log.Level.NONE);
                    lib.Platform.shim.eval = async data => {
                        const result = await evaluate(String(data?.output ?? ''));
                        if (!result) throw new Error('The player script gave no result');
                        return result;
                    };
                    const yt = await withTimeout(lib.Innertube.create({ retrieve_player: true, fetch: timedFetch }));
                    session = { yt, at: now() };
                    return yt;
                } catch (err) {
                    throw err?.kind ? err : sourceError('unavailable', `YouTube source unavailable: ${err?.message ?? err}`);
                }
            })().finally(() => { pending = null; });
        }
        return pending;
    }

    function playable(info) {
        const status = info?.playability_status?.status;
        return !status || status === 'OK';
    }

    // The title and the length of a video, or of the first PLAYLIST videos of a list: [{ video, title, dur }].
    async function describe(request) {
        const yt = await innertube();
        try {
            if (typeof request?.video === 'string') {
                if (!VIDEO_ID.test(request.video)) throw sourceError('refused');
                let refused = false;
                for (const client of YOUTUBE_CLIENTS) {
                    const info = await withTimeout(yt.getBasicInfo(request.video, { client })).catch(() => null);
                    if (!info) continue;
                    if (!playable(info)) { refused = true; continue; }
                    return [{ video: request.video, title: text(info.basic_info?.title) || 'YouTube video',
                        dur: Number(info.basic_info?.duration) || 0 }];
                }
                throw sourceError(refused ? 'refused' : 'unavailable');
            }
            if (typeof request?.list === 'string' && LIST_ID.test(request.list)) {
                const list = await withTimeout(yt.getPlaylist(request.list)).catch(err => {
                    if (err?.kind) throw err;
                    throw sourceError(/not found|does not exist|private|unavailable/i.test(String(err?.message)) ? 'refused' : 'unavailable');
                });
                const out = [];
                for (const item of list?.items ?? list?.videos ?? []) {
                    const video = item?.id ?? item?.content_id;
                    if (typeof video !== 'string' || !VIDEO_ID.test(video) || item?.is_playable === false) continue;
                    out.push({ video, title: text(item.title) || text(item.metadata?.title) || 'YouTube video',
                        dur: Number(item.duration?.seconds) || 0 });
                    if (out.length >= MUSIC_LIMITS.playlist) break;
                }
                if (out.length === 0) throw sourceError('refused');
                return out;
            }
            if (Array.isArray(request?.videos) && request.videos.length > 0) {
                const valid = request.videos.filter(v => typeof v === 'string' && VIDEO_ID.test(v)).slice(0, MUSIC_LIMITS.playlist);
                if (!valid.length) throw sourceError('refused');
                const out = [];
                for (let i = 0; i < valid.length; i += MUSIC_LIMITS.resolving) {
                    const batch = valid.slice(i, i + MUSIC_LIMITS.resolving);
                    const settled = await Promise.allSettled(batch.map(video => describe({ video })));
                    for (const res of settled) {
                        if (res.status === 'fulfilled' && res.value?.[0]) out.push(res.value[0]);
                    }
                }
                if (out.length === 0) throw sourceError('refused');
                return out;
            }
        } catch (err) {
            throw err?.kind ? err : sourceError('unavailable', String(err?.message ?? err));
        }
        throw sourceError('refused');
    }

    // The audio-only format: Opus in WebM first, then the format with the highest bitrate. At most 2 channels (no 5.1).
    function audioFormat(info) {
        const formats = (info?.streaming_data?.adaptive_formats ?? [])
            .filter(f => f?.has_audio && !f.has_video && (f.audio_channels ?? 2) <= 2 && /^audio\//.test(String(f.mime_type)));
        const opus = f => /webm/.test(f.mime_type) && /opus/.test(f.mime_type) ? 1 : 0;
        formats.sort((a, b) => opus(b) - opus(a) || (b.bitrate ?? 0) - (a.bitrate ?? 0));
        return formats[0] ?? null;
    }

    // One probe of 1 KB at a byte offset. Gives the HTTP status.
    async function probe(url, headers, at) {
        const response = await withTimeout(timedFetch(`${url}&range=${at}-${at + 1023}`, { headers, redirect: 'follow' }));
        await response.body?.cancel?.().catch?.(() => {});
        return response.status;
    }

    // The audio-only stream of a video: { url, mime, size, headers }. Two probes of 1 KB (the start and the end of the
    // file, where Chromium reads the index of a WebM file) check the URL; a refused URL gives the next client a try.
    async function stream(video) {
        if (!VIDEO_ID.test(video)) throw sourceError('refused');
        const yt = await innertube();
        let refused = false;
        for (const client of YOUTUBE_CLIENTS) {
            try {
                const info = await withTimeout(yt.getBasicInfo(video, { client }));
                if (!playable(info)) {
                    refused = true;
                    log('INFO', `Music: YouTube client ${client}: status ${String(info?.playability_status?.status).slice(0, 32)}`);
                    continue;
                }
                const format = audioFormat(info);
                if (!format) { log('INFO', `Music: YouTube client ${client}: no audio format`); continue; }
                const agent = lib?.Constants?.CLIENTS?.[client]?.USER_AGENT;
                // An app client sends its own agent and no web origin; a web client the headers of youtube.com.
                const headers = NO_PLAYER.has(client) && typeof agent === 'string' ? { accept: '*/*', 'user-agent': agent }
                    : { accept: '*/*', origin: 'https://www.youtube.com', referer: 'https://www.youtube.com/', 'user-agent': DESKTOP_AGENT };
                const size = Number(format.content_length) || null;
                // MU-6: the URL of an app client (no player script) as it is, then the URL after the player script.
                const plain = typeof format.url === 'string' && !format.signature_cipher && !format.cipher;
                const variants = NO_PLAYER.has(client) && plain ? ['plain', 'deciphered'] : ['deciphered'];
                for (const variant of variants) {
                    const url = youtubeStreamUrl(variant === 'plain' ? format.url : await format.decipher(yt.session.player));
                    if (!url) { log('INFO', `Music: YouTube client ${client}: no googlevideo URL (${variant})`); continue; }
                    const first = await probe(url, headers, 0);
                    const last = first >= 200 && first < 300 && size > 4096 ? await probe(url, headers, size - 1024) : first;
                    log('INFO', `Music: YouTube client ${client}: probes ${first} ${last} (${variant}), ${String(format.mime_type ?? '').split(';')[0]}`);
                    if (first < 200 || first >= 300 || last < 200 || last >= 300) continue;
                    return { url: url.toString(), mime: String(format.mime_type ?? ''), size, headers, client };
                }
            } catch (err) {
                log('INFO', `Music: YouTube client ${client}: ${safe(err)}`);
            }
        }
        throw sourceError(refused ? 'refused' : 'unavailable');
    }

    function pickMusicSong(res, durationSec) {
        let items = res?.songs?.contents ?? [];
        if (!items.length && Array.isArray(res?.contents)) {
            items = res.contents.flatMap(shelf => Array.isArray(shelf?.contents) ? shelf.contents : []);
        }
        const valid = items.filter(item => typeof item?.id === 'string' && VIDEO_ID.test(item.id));
        if (!valid.length) return null;
        if (durationSec > 0) {
            const match = valid.find(item => {
                const dur = Number(item?.duration?.seconds);
                return Number.isFinite(dur) && dur > 0 && Math.abs(dur - durationSec) <= 15;
            });
            if (match) return match.id;
        }
        return valid[0].id;
    }

    function pickVideo(res) {
        const items = (res?.videos ?? res?.results ?? [])
            .map(v => ({ id: v?.video_id ?? v?.id, live: Boolean(v?.is_live || v?.is_upcoming) }))
            .filter(v => typeof v.id === 'string' && VIDEO_ID.test(v.id));
        if (!items.length) return null;
        return (items.find(v => !v.live) ?? items[0]).id;
    }

    async function search(query, { music = false, durationSec = 0 } = {}) {
        const q = String(query ?? '').trim().slice(0, 200);
        if (!q) throw sourceError('link');
        const yt = await innertube();
        try {
            if (music === true && typeof yt.music?.search === 'function') {
                const mres = await withTimeout(yt.music.search(q, { type: 'song' })).catch(err => {
                    log('INFO', `Music: YTMusic search failed: ${safe(err)}`);
                    return null;
                });
                const songId = pickMusicSong(mres, durationSec);
                if (songId) return { video: songId };
            }
            const searchQuery = music === true ? `${q} official audio` : q;
            const vres = await withTimeout(yt.search(searchQuery, { type: 'video' }));
            const videoId = pickVideo(vres);
            if (videoId) return { video: videoId };
            throw sourceError('not-found');
        } catch (err) {
            throw err?.kind ? err : sourceError('unavailable', safe(err));
        }
    }

    async function searchCandidates(query, limit = 5) {
        const q = String(query ?? '').trim().slice(0, 200);
        if (!q) throw sourceError('link');
        const cap = Math.max(1, Math.min(10, Number(limit) || 5));
        const yt = await innertube();
        try {
            const vres = await withTimeout(yt.search(q, { type: 'video' }));
            const raw = (vres?.videos ?? vres?.results ?? [])
                .map(v => ({
                    video: v?.video_id ?? v?.id,
                    title: text(v?.title) || 'YouTube video',
                    author: text(v?.author?.name ?? v?.author),
                    dur: Number(v?.duration?.seconds ?? v?.length_seconds) || 0,
                    live: Boolean(v?.is_live || v?.is_upcoming)
                }))
                .filter(v => typeof v.video === 'string' && VIDEO_ID.test(v.video));
            const preferred = raw.filter(v => !v.live);
            const items = (preferred.length ? preferred : raw).slice(0, cap)
                .map(({ video, title, author, dur }) => ({ video, title, author, dur }));
            if (!items.length) throw sourceError('not-found');
            return items;
        } catch (err) {
            throw err?.kind ? err : sourceError('unavailable', safe(err));
        }
    }

    async function fetchSpotifyEmbed(kind, id) {
        let url = `https://open.spotify.com/embed/${kind}/${id}`;
        const headers = { accept: 'text/html,*/*', 'user-agent': DESKTOP_AGENT };
        for (let hop = 0; hop < 3; hop++) {
            const response = await withTimeout(timedFetch(url, { headers, redirect: 'manual' }));
            if (response.status >= 300 && response.status < 400) {
                const loc = response.headers.get('location');
                await response.body?.cancel?.().catch?.(() => {});
                if (!loc) return null;
                let next;
                try { next = new URL(loc, url); } catch { return null; }
                if (next.protocol !== 'https:' || next.hostname.toLowerCase() !== 'open.spotify.com') return null;
                url = next.toString();
                continue;
            }
            return response;
        }
        return null;
    }

    async function resolveSpotify(trackId) {
        if (typeof trackId !== 'string' || !SPOTIFY_ID.test(trackId)) throw sourceError('link');
        let meta = null;
        try {
            const response = await fetchSpotifyEmbed('track', trackId);
            if (response?.status === 404) throw sourceError('not-found');
            if (response?.ok) {
                meta = parseSpotifyHtml(await readCappedText(response));
            } else {
                await response?.body?.cancel?.().catch?.(() => {});
            }
            if (!meta) {
                const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(`https://open.spotify.com/track/${trackId}`)}`;
                const oembedRes = await withTimeout(timedFetch(oembedUrl, {
                    headers: { accept: 'application/json', 'user-agent': DESKTOP_AGENT },
                    redirect: 'error'
                }));
                if (oembedRes.status === 404) throw sourceError('not-found');
                if (oembedRes.ok) {
                    const data = JSON.parse(await readCappedText(oembedRes, 64 * 1024));
                    const title = text(data?.title).trim();
                    if (title) meta = { title, artists: [], durationSec: 0 };
                } else {
                    await oembedRes.body?.cancel?.().catch?.(() => {});
                }
            }
        } catch (err) {
            throw err?.kind ? err : sourceError('unavailable', safe(err));
        }
        if (!meta?.title) throw sourceError('not-found');
        const query = [meta.title, ...(meta.artists ?? [])].filter(Boolean).join(' ');
        return await search(query, { music: true, durationSec: meta.durationSec ?? 0 });
    }

    async function resolveSpotifyList(type, id) {
        if (!['album', 'playlist'].includes(type) || typeof id !== 'string' || !SPOTIFY_ID.test(id)) throw sourceError('link');
        let parsed = null;
        try {
            const response = await fetchSpotifyEmbed(type, id);
            if (response?.status === 404) throw sourceError('not-found');
            if (response?.ok) {
                parsed = parseSpotifyListHtml(await readCappedText(response, 1024 * 1024));
            } else {
                await response?.body?.cancel?.().catch?.(() => {});
            }
        } catch (err) {
            throw err?.kind ? err : sourceError('unavailable', safe(err));
        }
        if (!parsed?.tracks?.length) throw sourceError('not-found');
        const tracks = parsed.tracks.slice(0, MUSIC_LIMITS.playlist);
        const videos = [];
        let unavailableErr = null;
        for (let i = 0; i < tracks.length; i += MUSIC_LIMITS.resolving) {
            const batch = tracks.slice(i, i + MUSIC_LIMITS.resolving);
            const settled = await Promise.allSettled(batch.map(track => {
                const q = [track.title, ...(track.artists ?? [])].filter(Boolean).join(' ');
                return search(q, { music: true, durationSec: track.durationSec ?? 0 });
            }));
            for (const res of settled) {
                if (res.status === 'fulfilled' && res.value?.video) videos.push(res.value.video);
                else if (res.status === 'rejected' && res.reason?.kind === 'unavailable') unavailableErr ??= res.reason;
            }
        }
        if (!videos.length) throw unavailableErr ?? sourceError('not-found');
        return { videos };
    }

    return { describe, stream, search, searchCandidates, resolveSpotify, resolveSpotifyList, loaded: () => session !== null };
}
