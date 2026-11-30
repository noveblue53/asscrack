// Room music: the YouTube source (music-source.mjs) with a fake youtubei.js module, the sandbox of the player script
// (music-eval.mjs) with fake Electron objects, and the IPC of the music bar (music-ipc.mjs). No network: no request
// goes to YouTube.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createYouTubeSource, parseSpotifyHtml, parseSpotifyListHtml, YOUTUBE_CLIENTS } from '../src/application/music-source.mjs';
import { createMusicEval } from '../src/application/music-eval.mjs';
import { attachMusic } from '../src/application/music-ipc.mjs';

const V1 = 'dQw4w9WgXcQ';

// A fake youtubei.js module. statusOf(video, client) gives the playability status. Each call and its arguments go
// into calls. The app clients (VISIONOS, ANDROID_VR) give a plain URL; the others a URL after the player script.
function fakeLibrary({ statusOf = () => 'OK', decipherCalls = [], playlist = null, createFails = false,
    searchResults = null, musicSearchResults = null, musicSearchFails = false } = {}) {
    const calls = [];
    const lib = {
        Log: { Level: { NONE: 0 }, setLevel: level => calls.push(['setLevel', level]) },
        Platform: { shim: { eval: () => { throw new Error('no evaluator'); } } },
        Constants: { CLIENTS: { ANDROID_VR: { USER_AGENT: 'VR-UA' }, VISIONOS: { USER_AGENT: 'VISION-UA' } } },
        Innertube: {
            async create(options) {
                calls.push(['create', Object.keys(options).sort()]);
                if (createFails) throw new Error('parser broke');
                return {
                    session: { player: { id: 'player' } },
                    async search(query, opts) {
                        calls.push(['search', query, opts?.type]);
                        return searchResults ?? { videos: [], results: [] };
                    },
                    music: {
                        async search(query, opts) {
                            calls.push(['music.search', query, opts?.type]);
                            if (musicSearchFails) throw new Error('music search broke');
                            return musicSearchResults ?? { songs: { contents: [] } };
                        }
                    },
                    async getBasicInfo(video, options) {
                        calls.push(['getBasicInfo', video, options.client]);
                        const app = ['VISIONOS', 'ANDROID_VR'].includes(options.client);
                        const base = `https://rr1---sn-x.googlevideo.com/videoplayback?id=${video}&c=${options.client}`;
                        const format = (mime, bitrate, channels, size) => ({ has_audio: true, has_video: false, audio_channels: channels,
                            mime_type: mime, bitrate, content_length: size, ...(app ? { url: base } : { signature_cipher: 's=x&url=y' }),
                            async decipher(player) {
                                decipherCalls.push(player);
                                // The library calls the evaluator of the platform for the n parameter.
                                const result = await lib.Platform.shim.eval({ output: 'return process("abc")' }, { n: 'abc' });
                                return `${base}&n=${result.n}`;
                            } });
                        return {
                            playability_status: { status: statusOf(video, options.client) },
                            basic_info: { title: `Title of ${video}`, duration: 212 },
                            streaming_data: { adaptive_formats: [
                                { has_audio: false, has_video: true, mime_type: 'video/mp4', bitrate: 9e6 },
                                format('audio/mp4; codecs="mp4a.40.2"', 384000, 6, 9000000),
                                format('audio/mp4; codecs="mp4a.40.2"', 192000, 2, 5000000),
                                format('audio/webm; codecs="opus"', 160000, 2, 3400000)
                            ] }
                        };
                    },
                    async getPlaylist(id) {
                        calls.push(['getPlaylist', id]);
                        if (!playlist) throw new Error('This playlist does not exist');
                        return { items: playlist };
                    }
                };
            }
        }
    };
    return { lib, calls };
}

test('YouTube source: only the ID goes to the library; a client that stops after the start tries the next one', async () => {
    // VISIONOS refuses this video; ANDROID_VR gives the start only (HTTP 403 at the end, MU-6); TV_SIMPLY works.
    const { lib, calls } = fakeLibrary({ statusOf: (video, client) => (client === 'VISIONOS' ? 'LOGIN_REQUIRED' : 'OK') });
    const evaluated = [];
    const probes = [];
    const logs = [];
    const source = createYouTubeSource({
        load: async () => lib,
        evaluate: async code => { evaluated.push(code); return { n: 'xyz' }; },
        log: (level, text) => logs.push(text),
        fetch: async (url, init) => {
            const u = new URL(url);
            probes.push({ client: u.searchParams.get('c'), range: u.searchParams.get('range'), n: u.searchParams.get('n'), headers: init.headers });
            const late = !u.searchParams.get('range').startsWith('0-');
            return new Response(new Uint8Array(1024), { status: u.searchParams.get('c') === 'ANDROID_VR' && late ? 403 : 200 });
        }
    });
    assert.deepEqual(await source.describe({ video: V1 }), [{ video: V1, title: `Title of ${V1}`, dur: 212 }]);
    const stream = await source.stream(V1);
    assert.equal(stream.client, 'TV_SIMPLY');
    assert.match(stream.url, /^https:\/\/rr1---sn-x\.googlevideo\.com\/videoplayback\?id=dQw4w9WgXcQ&c=TV_SIMPLY&n=xyz$/);
    // The stereo Opus format, not the 5.1 format and not the stereo AAC format with the higher bitrate.
    assert.equal(stream.size, 3400000);
    assert.equal(stream.mime, 'audio/webm; codecs="opus"');
    // ANDROID_VR: the plain URL (no n, its own agent, no web origin), then the URL after the player script.
    const vr = probes.filter(p => p.client === 'ANDROID_VR');
    assert.deepEqual(vr.map(p => [p.range, p.n]), [['0-1023', null], ['3398976-3399999', null], ['0-1023', 'xyz'], ['3398976-3399999', 'xyz']]);
    assert.ok(vr.every(p => p.headers['user-agent'] === 'VR-UA' && !p.headers.origin));
    const tv = probes.filter(p => p.client === 'TV_SIMPLY');
    assert.equal(tv.length, 2);
    assert.ok(tv.every(p => p.headers.origin === 'https://www.youtube.com' && /Windows NT/.test(p.headers['user-agent'])));
    assert.ok(evaluated.length === 2 && evaluated.every(code => code === 'return process("abc")'), 'the player code went to the sandbox evaluator');
    assert.ok(logs.some(t => t === 'Music: YouTube client ANDROID_VR: probes 200 403 (plain), audio/webm'));
    assert.ok(logs.every(t => !t.includes('googlevideo') && !t.includes(V1)), 'no URL and no video ID in the log');
    // No room data: each argument of the library is an ID, a client name or an option of the source.
    const args = calls.flatMap(c => c.slice(1)).flat().filter(v => typeof v === 'string');
    for (const value of args) assert.ok([V1, ...YOUTUBE_CLIENTS, 'fetch', 'retrieve_player'].includes(value), `argument ${value}`);
    assert.equal(YOUTUBE_CLIENTS[0], 'VISIONOS');
    assert.ok(calls.some(c => c[0] === 'setLevel' && c[1] === 0), 'the log of the library is off');
    await assert.rejects(source.stream('not-an-id'), err => err.kind === 'refused');
});

test('YouTube source: a refused video, a broken library and a playlist with a cap of 50 and bad IDs', async () => {
    const refused = createYouTubeSource({ load: async () => fakeLibrary({ statusOf: () => 'UNPLAYABLE' }).lib, evaluate: async () => ({}) });
    await assert.rejects(refused.describe({ video: V1 }), err => err.kind === 'refused');
    await assert.rejects(refused.stream(V1), err => err.kind === 'refused');
    const broken = createYouTubeSource({ load: async () => fakeLibrary({ createFails: true }).lib, evaluate: async () => ({}) });
    await assert.rejects(broken.describe({ video: V1 }), err => err.kind === 'unavailable' && /YouTube source unavailable/.test(err.message));
    const missing = createYouTubeSource({ load: async () => { throw new Error('Cannot find module'); }, evaluate: async () => ({}) });
    await assert.rejects(missing.stream(V1), err => err.kind === 'unavailable');
    const items = [{ id: 'bad id', title: { text: 'x' } }, { id: V1, title: { text: 'off' }, is_playable: false },
        ...Array.from({ length: 70 }, (_, i) => ({ id: `v${String(i).padStart(10, '0')}`, title: { text: `T${i}` }, duration: { seconds: i } }))];
    const list = createYouTubeSource({ load: async () => fakeLibrary({ playlist: items }).lib, evaluate: async () => ({}) });
    const out = await list.describe({ list: 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG' });
    assert.equal(out.length, 50);
    assert.deepEqual(out[0], { video: 'v0000000000', title: 'T0', dur: 0 });
    const noList = createYouTubeSource({ load: async () => fakeLibrary().lib, evaluate: async () => ({}) });
    await assert.rejects(noList.describe({ list: 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG' }), err => err.kind === 'refused');
    await assert.rejects(noList.describe({ list: 'RDxyz' }), err => err.kind === 'refused');
});

function fakeElectron() {
    const ipc = new EventEmitter();
    const windows = [];
    class Win extends EventEmitter {
        constructor(options) {
            super(); this.options = options; this.destroyed = false; windows.push(this);
            this.webContents = Object.assign(new EventEmitter(), { sent: [], send: (...args) => this.webContents.sent.push(args), getOSProcessId: () => 4242 });
        }
        isDestroyed() { return this.destroyed; }
        destroy() { this.destroyed = true; this.emit('closed'); }
        async loadURL(url) { this.url = url; }
    }
    return { ipc, windows, Win };
}

test('player script sandbox: an own session, a result only from its frame, only string fields, a timeout stops its process', async () => {
    const { ipc, windows, Win } = fakeElectron();
    const timers = [];
    const killed = [];
    const sandbox = createMusicEval({ BrowserWindow: Win, ipc, page: 'asscrack-app://app/music-eval.html', preload: 'p.cjs',
        isFrame: (win, event) => event.sender === win.webContents, partition: 'music-eval', killProcess: pid => killed.push(pid),
        setTimer: (fn, ms) => { const t = { fn, ms }; timers.push(t); return t; }, clearTimer: () => {} });
    const first = sandbox.run('return process("a")');
    await new Promise(r => setImmediate(r));
    const win = windows[0];
    assert.equal(win.options.webPreferences.sandbox, true);
    assert.equal(win.options.webPreferences.nodeIntegration, false);
    assert.equal(win.options.show, false);
    assert.equal(win.options.webPreferences.partition, 'music-eval', 'never the session of the room window');
    assert.equal(win.url, 'asscrack-app://app/music-eval.html');
    const [channel, id, code] = win.webContents.sent[0];
    assert.equal(channel, 'asscrack:music-eval');
    assert.equal(code, 'return process("a")');
    // Another sender is ignored.
    ipc.emit('asscrack:music-evaluated', { sender: {} }, id, '{"n":"evil"}');
    ipc.emit('asscrack:music-evaluated', { sender: win.webContents }, id, '{"n":"ok","sig":"s","x":{"a":1}}');
    assert.deepEqual(await first, { n: 'ok', sig: 's' });
    const second = sandbox.run('x');
    await new Promise(r => setImmediate(r));
    ipc.emit('asscrack:music-evaluated', { sender: win.webContents }, win.webContents.sent[1][1], '{"n":{"toString":1}}');
    assert.equal(await second, null, 'a field that is not a string');
    const third = sandbox.run('while(true){}');
    await new Promise(r => setImmediate(r));
    timers.filter(t => t.ms === 5000).at(-1).fn();
    assert.equal(await third, null);
    assert.equal(win.destroyed, true, 'a timeout closes the window');
    assert.deepEqual(killed, [4242], 'a timeout stops the renderer process by its ID');
    assert.equal(await sandbox.run(''), null);
    assert.equal(await sandbox.run('x'.repeat(4 * 1024 * 1024 + 1)), null);
});

test('music IPC: a link gives only an ID to the node; files only from the own pick with the path rules', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'music-ipc-'));
    try {
        const song = path.join(dir, 'My Song.mp3');
        await writeFile(song, Buffer.alloc(100));
        const handlers = new Map();
        const adds = [];
        const locals = [];
        let playing = null;
        const fakeNode = { music: {
            add: async request => { adds.push(request); return { ok: true, sent: true }; },
            addLocal: items => { locals.push(...items); playing = { id: '00000000000000aa', src: 'file', local: items[0].local }; return { ok: true, count: items.length }; },
            playing: () => playing, state: () => ({}), failed: () => {}, ended: () => {}
        } };
        const blocked = path.join(dir, 'private');
        const music = attachMusic({
            handle: (channel, fn) => handlers.set(channel, fn), on: (channel, fn) => handlers.set(channel, fn),
            getNode: () => fakeNode, dialog: { showOpenDialog: async () => { throw new Error('no dialog in this test'); } },
            chosenFile: file => { if (file.startsWith(blocked)) throw new Error('private'); return file; },
            settingsFile: () => path.join(dir, 'music-settings.json'), pick: [song, path.join(blocked, 'x.mp3'), path.join(dir, 'x.txt')],
            evaluate: async () => null, loadYouTube: async () => { throw new Error('no YouTube in this test'); }
        });
        const call = (channel, ...args) => handlers.get(channel)({}, ...args);
        assert.deepEqual(await call('asscrack:music-add', 'https://evil.example/watch?v=' + V1), { ok: false, kind: 'link' });
        assert.deepEqual(await call('asscrack:music-add', 'https://www.youtube.com/watch?list=RDabc'), { ok: false, kind: 'mix' });
        await call('asscrack:music-add', `https://youtu.be/${V1}?si=tracking`);
        assert.deepEqual(adds, [{ video: V1 }], 'only the video ID goes to the node');
        assert.deepEqual(await call('asscrack:music-add-files'), { ok: true, count: 1 }, 'the blocked and the non-audio file are left out');
        assert.equal(locals[0].title, 'My Song');
        assert.ok(!locals[0].local.includes(dir), 'the node gets a key, not the path');
        const opened = await call('asscrack:music-open', '00000000000000aa');
        assert.match(opened.url, /^asscrack-music:\/\/track\//);
        const res = await music.serve(new Request(opened.url));
        assert.equal(res.status, 200);
        assert.equal((await res.arrayBuffer()).byteLength, 100);
        assert.deepEqual(await call('asscrack:music-open', '00000000000000bb'), { error: 'error' }, 'only the current item');
        music.reset();
        assert.equal((await music.serve(new Request(opened.url))).status, 404, 'Leave room revokes the URL');
        // The window gets the visualizer and the layout fields too, never the folder path.
        assert.deepEqual(await call('asscrack:set-music-settings', { volume: 33, folder: 'C:\\Windows' }),
            { volume: 33, ducking: true, visualizer: 'spectrum', collapsed: false, hidden: false, popout: false });
        assert.deepEqual(await call('asscrack:music-folder'), { folder: '', files: [] }, 'the window did not set a folder');
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('YouTube source: hung create, getBasicInfo, getPlaylist, and probe fetch time out cleanly', { timeout: 1500 }, async () => {
    const never = () => new Promise(() => {});

    // 1. Hung Innertube.create
    const hungCreate = createYouTubeSource({
        timeoutMs: 40,
        evaluate: async () => ({}),
        load: async () => ({
            Log: { Level: { NONE: 0 }, setLevel: () => {} },
            Platform: { shim: {} },
            Innertube: { create: never }
        })
    });
    await assert.rejects(hungCreate.describe({ video: V1 }), err => err.kind === 'unavailable');

    // 2. Innertube.create custom fetch attaches AbortSignal, and hung getBasicInfo / getPlaylist time out
    const seenSignals = [];
    const hungInfoLib = {
        Log: { Level: { NONE: 0 }, setLevel: () => {} },
        Platform: { shim: {} },
        Constants: { CLIENTS: { VISIONOS: { USER_AGENT: 'V' } } },
        Innertube: {
            async create(options) {
                await options.fetch('https://example.com/init', {});
                return {
                    session: { player: {} },
                    getBasicInfo: never,
                    getPlaylist: never
                };
            }
        }
    };
    const hungCalls = createYouTubeSource({
        timeoutMs: 40,
        evaluate: async () => ({}),
        load: async () => hungInfoLib,
        fetch: async (_url, init) => {
            seenSignals.push(init?.signal instanceof AbortSignal);
            return new Response('', { status: 200 });
        }
    });
    await assert.rejects(hungCalls.describe({ video: V1 }), err => err.kind === 'unavailable');
    assert.deepEqual(seenSignals, [true], 'Innertube fetch wrapper must attach an AbortSignal');
    await assert.rejects(hungCalls.describe({ list: 'PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG' }), err => err.kind === 'unavailable');
    await assert.rejects(hungCalls.stream(V1), err => err.kind === 'unavailable');

    // 3. Hung probe fetch receives AbortSignal and times out
    const probeSignals = [];
    const probeHung = createYouTubeSource({
        timeoutMs: 40,
        evaluate: async () => ({}),
        load: async () => fakeLibrary().lib,
        fetch: (_url, init) => new Promise((_resolve, reject) => {
            probeSignals.push(init?.signal instanceof AbortSignal);
            init?.signal?.addEventListener('abort', () => reject(init.signal.reason ?? new Error('aborted')));
        })
    });
    await assert.rejects(probeHung.stream(V1), err => err.kind === 'unavailable');
    assert.ok(probeSignals.length > 0 && probeSignals.every(Boolean), 'probe fetch must receive an AbortSignal');
});

test('YouTube search: picks first non-live video, rejects empty results, and times out cleanly', { timeout: 1500 }, async () => {
    const { lib, calls } = fakeLibrary({
        searchResults: {
            videos: [
                { video_id: 'live1234567', is_live: true },
                { video_id: 'upcoming123', is_upcoming: true },
                { video_id: 'bad' },
                { video_id: V1, is_live: false }
            ]
        }
    });
    const source = createYouTubeSource({ load: async () => lib, evaluate: async () => ({}) });
    assert.deepEqual(await source.search('Rick Astley'), { video: V1 });
    assert.ok(calls.some(c => c[0] === 'search' && c[1] === 'Rick Astley' && c[2] === 'video'));

    const empty = createYouTubeSource({ load: async () => fakeLibrary().lib, evaluate: async () => ({}) });
    await assert.rejects(empty.search('nothing here'), err => err.kind === 'not-found');
    await assert.rejects(empty.search('   '), err => err.kind === 'link');

    const hung = createYouTubeSource({
        timeoutMs: 40,
        evaluate: async () => ({}),
        load: async () => ({
            Log: { Level: { NONE: 0 }, setLevel: () => {} },
            Platform: { shim: {} },
            Innertube: { create: async () => ({ session: { player: {} }, search: () => new Promise(() => {}) }) }
        })
    });
    await assert.rejects(hung.search('slow query'), err => err.kind === 'unavailable');
});

test('parseSpotifyHtml: extracts __NEXT_DATA__, <title>, and og:title/og:description', () => {
    const nextHtml = '<html><script id="__NEXT_DATA__" type="application/json">'
        + JSON.stringify({ props: { pageProps: { state: { data: { entity: {
            name: 'Back In Black', artists: [{ name: 'AC/DC' }], duration: 255000
        } } } } } }) + '</script></html>';
    assert.deepEqual(parseSpotifyHtml(nextHtml), { title: 'Back In Black', artists: ['AC/DC'], durationSec: 255 });

    const titleHtml = '<html><head><title>Bohemian Rhapsody - song and lyrics by Queen | Spotify</title></head></html>';
    assert.deepEqual(parseSpotifyHtml(titleHtml), { title: 'Bohemian Rhapsody', artists: ['Queen'], durationSec: 0 });

    const ogHtml = '<html><head><meta content="Rock &amp; Roll" property="og:title">'
        + '<meta property="og:description" content="Led Zeppelin &#x27;71 · Song · 1971"></head></html>';
    assert.deepEqual(parseSpotifyHtml(ogHtml), { title: 'Rock & Roll', artists: ["Led Zeppelin '71"], durationSec: 0 });

    assert.equal(parseSpotifyHtml('<html><body>No meta</body></html>'), null);
});

test('Spotify resolution: uses YTMusic with duration match, falls back to official audio and oEmbed, handles 404 and timeouts', { timeout: 1500 }, async () => {
    const SP = '4cOdK2wGLETKBW3PvgPWqT';
    const nextHtml = '<html><script id="__NEXT_DATA__" type="application/json">'
        + JSON.stringify({ props: { pageProps: { state: { data: { entity: {
            name: 'Never Gonna Give You Up', artists: [{ name: 'Rick Astley' }], duration: 213000
        } } } } } }) + '</script></html>';

    // 1. Primary path: embed HTML -> yt.music.search with duration matching
    const { lib: musicLib, calls: musicCalls } = fakeLibrary({
        musicSearchResults: {
            songs: {
                contents: [
                    { id: 'short123456', duration: { seconds: 30 } },
                    { id: V1, duration: { seconds: 212 } }
                ]
            }
        }
    });
    const primary = createYouTubeSource({
        load: async () => musicLib,
        evaluate: async () => ({}),
        fetch: async url => {
            assert.equal(url, `https://open.spotify.com/embed/track/${SP}`);
            return new Response(nextHtml, { status: 200 });
        }
    });
    assert.deepEqual(await primary.resolveSpotify(SP), { video: V1 });
    assert.ok(musicCalls.some(c => c[0] === 'music.search' && c[1] === 'Never Gonna Give You Up Rick Astley' && c[2] === 'song'));

    // 2. Fallback: yt.music.search throws -> falls back to yt.search('<q> official audio')
    const { lib: fallbackLib, calls: fallbackCalls } = fakeLibrary({
        musicSearchFails: true,
        searchResults: { videos: [{ video_id: V1, is_live: false }] }
    });
    const fallback = createYouTubeSource({
        load: async () => fallbackLib,
        evaluate: async () => ({}),
        fetch: async () => new Response(nextHtml, { status: 200 })
    });
    assert.deepEqual(await fallback.resolveSpotify(SP), { video: V1 });
    assert.ok(fallbackCalls.some(c => c[0] === 'search' && c[1] === 'Never Gonna Give You Up Rick Astley official audio'));

    // 3. oEmbed fallback when embed HTML has no metadata
    const { lib: oembedLib, calls: oembedCalls } = fakeLibrary({
        musicSearchResults: { songs: { contents: [{ id: V1, duration: { seconds: 213 } }] } }
    });
    const oembed = createYouTubeSource({
        load: async () => oembedLib,
        evaluate: async () => ({}),
        fetch: async url => {
            if (url.includes('/embed/')) return new Response('<html></html>', { status: 200 });
            if (url.includes('/oembed')) return new Response(JSON.stringify({ title: 'Never Gonna Give You Up' }), { status: 200 });
            return new Response('', { status: 404 });
        }
    });
    assert.deepEqual(await oembed.resolveSpotify(SP), { video: V1 });
    assert.ok(oembedCalls.some(c => c[0] === 'music.search' && c[1] === 'Never Gonna Give You Up'));

    // 4. 404 -> not-found; timeout -> unavailable; invalid ID -> link
    const notFound = createYouTubeSource({
        load: async () => fakeLibrary().lib,
        evaluate: async () => ({}),
        fetch: async () => new Response('', { status: 404 })
    });
    await assert.rejects(notFound.resolveSpotify(SP), err => err.kind === 'not-found');
    await assert.rejects(notFound.resolveSpotify('bad'), err => err.kind === 'link');

    const hungFetch = createYouTubeSource({
        timeoutMs: 40,
        load: async () => fakeLibrary().lib,
        evaluate: async () => ({}),
        fetch: (_url, init) => new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal.reason ?? new Error('aborted')));
        })
    });
    await assert.rejects(hungFetch.resolveSpotify(SP), err => err.kind === 'unavailable');
});

test('music IPC: plaintext search and Spotify track links resolve to video IDs only without voice', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'music-ipc-search-'));
    try {
        const SP = '4cOdK2wGLETKBW3PvgPWqT';
        const handlers = new Map();
        const adds = [];
        const { lib } = fakeLibrary({
            searchResults: { videos: [{ video_id: V1, is_live: false }] },
            musicSearchResults: { songs: { contents: [{ id: V1, duration: { seconds: 212 } }] } }
        });
        const nextHtml = '<html><script id="__NEXT_DATA__" type="application/json">'
            + JSON.stringify({ props: { pageProps: { state: { data: { entity: {
                name: 'Never Gonna Give You Up', artists: [{ name: 'Rick Astley' }], duration: 212000
            } } } } } }) + '</script></html>';
        const fakeNode = {
            music: {
                add: async request => { adds.push(request); return { ok: true, sent: true }; },
                state: () => ({ tunedIn: false }),
                playing: () => null, failed: () => {}, ended: () => {}
            }
        };
        attachMusic({
            handle: (channel, fn) => handlers.set(channel, fn),
            on: (channel, fn) => handlers.set(channel, fn),
            getNode: () => fakeNode,
            dialog: { showOpenDialog: async () => ({ canceled: true }) },
            chosenFile: f => f,
            settingsFile: () => path.join(dir, 'music-settings.json'),
            evaluate: async () => ({}),
            loadYouTube: async () => lib,
            fetch: async () => new Response(nextHtml, { status: 200 })
        });
        const call = (channel, ...args) => handlers.get(channel)({}, ...args);

        assert.deepEqual(await call('asscrack:music-add', 'Rick Astley Never Gonna Give You Up'), { ok: true, sent: true });
        assert.deepEqual(await call('asscrack:music-add', `https://open.spotify.com/track/${SP}`), { ok: true, sent: true });
        assert.deepEqual(adds, [{ video: V1 }, { video: V1 }], 'only validated video IDs go to node.music.add');
        assert.deepEqual(await call('asscrack:music-add', `https://open.spotify.com/artist/${SP}`), { ok: false, kind: 'spotify' });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});

test('Spotify playlist and album parsing and resolution: caps at 50 tracks and resolves via YouTube search', async () => {
    const SP = '4cOdK2wGLETKBW3PvgPWqT';
    const trackList = Array.from({ length: 65 }, (_, i) => ({
        title: `Track ${i}`,
        subtitle: `Artist ${i}`,
        duration: 180000
    }));
    const listHtml = '<html><script id="__NEXT_DATA__" type="application/json">'
        + JSON.stringify({ props: { pageProps: { state: { data: { entity: {
            name: 'My Playlist',
            trackList
        } } } } } }) + '</script></html>';

    const parsed = parseSpotifyListHtml(listHtml);
    assert.equal(parsed.title, 'My Playlist');
    assert.equal(parsed.tracks.length, 50, 'caps parsed Spotify playlist at 50 tracks');
    assert.deepEqual(parsed.tracks[0], { title: 'Track 0', artists: ['Artist 0'], durationSec: 180 });

    const { lib } = fakeLibrary({
        musicSearchResults: { songs: { contents: [{ id: V1, duration: { seconds: 180 } }] } }
    });
    const source = createYouTubeSource({
        load: async () => lib,
        evaluate: async () => ({}),
        fetch: async url => {
            assert.equal(url, `https://open.spotify.com/embed/playlist/${SP}`);
            return new Response(listHtml, { status: 200 });
        }
    });
    const resolved = await source.resolveSpotifyList('playlist', SP);
    assert.equal(resolved.videos.length, 50);
    assert.equal(resolved.videos[0], V1);
    await assert.rejects(source.resolveSpotifyList('artist', SP), err => err.kind === 'link');
    await assert.rejects(source.resolveSpotifyList('album', 'bad'), err => err.kind === 'link');
});

test('YouTube searchCandidates: returns up to 5 non-live video matches for inline picker and IPC', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'music-ipc-picker-'));
    try {
        const videos = [
            { video_id: 'live1234567', title: { text: 'Live Stream' }, author: { name: 'LiveCh' }, duration: { seconds: 0 }, is_live: true },
            ...Array.from({ length: 7 }, (_, i) => ({
                video_id: `vid${String(i).padStart(8, '0')}`,
                title: { text: `Match ${i}` },
                author: { name: `Artist ${i}` },
                duration: { seconds: 100 + i },
                is_live: false
            }))
        ];
        const { lib } = fakeLibrary({ searchResults: { videos } });
        const source = createYouTubeSource({ load: async () => lib, evaluate: async () => ({}) });
        const candidates = await source.searchCandidates('test query', 5);
        assert.equal(candidates.length, 5);
        assert.deepEqual(candidates[0], { video: 'vid00000000', title: 'Match 0', author: 'Artist 0', dur: 100 });

        const handlers = new Map();
        const fakeNode = {
            music: {
                state: () => ({ tunedIn: false }),
                playing: () => null, failed: () => {}, ended: () => {},
                shuffle: () => ({ dj: 'pA', shuffled: true }),
                setLoop: mode => ({ dj: 'pA', loop: mode })
            }
        };
        attachMusic({
            handle: (channel, fn) => handlers.set(channel, fn),
            on: (channel, fn) => handlers.set(channel, fn),
            getNode: () => fakeNode,
            dialog: { showOpenDialog: async () => ({ canceled: true }) },
            chosenFile: f => f,
            settingsFile: () => path.join(dir, 'music-settings.json'),
            evaluate: async () => ({}),
            loadYouTube: async () => lib
        });
        const call = (channel, ...args) => handlers.get(channel)({}, ...args);
        const res = await call('asscrack:music-search', 'test query');
        assert.equal(res.ok, true);
        assert.equal(res.results.length, 5);
        assert.deepEqual(await call('asscrack:music-shuffle'), { dj: 'pA', shuffled: true });
        assert.deepEqual(await call('asscrack:music-loop', 'track'), { dj: 'pA', loop: 'track' });
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
});
