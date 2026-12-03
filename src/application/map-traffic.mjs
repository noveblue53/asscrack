const MAX_TRACKED_PEERS = 128;
const PEER_TRAFFIC_TTL_MS = 4000;
const MAX_REPORT_EDGES = 64;
const VALID_KINDS = new Set(['voice', 'music', 'screen', 'transfer']);

function bumpCounter(map, key) {
    if (typeof key !== 'string' || !key) return;
    if (!map.has(key) && map.size >= MAX_TRACKED_PEERS) return;
    map.set(key, (map.get(key) ?? 0) + 1);
}

function transferKey(data) {
    if (!data || typeof data.offerId !== 'string' || typeof data.peerId !== 'string') return '';
    const dir = data.direction === 'send' || data.direction === 'receive' ? data.direction : '';
    return dir ? `${dir}|${data.offerId}|${data.peerId}` : '';
}

function addEdge(edgeMap, kind, from, to, count, mode = 'sum') {
    if (!from || !to || from === to || !Number.isFinite(count) || count <= 0) return;
    const key = `${kind}|${from}|${to}`;
    const prev = edgeMap.get(key);
    const nextCount = prev ? (mode === 'max' ? Math.max(prev.count, count) : prev.count + count) : count;
    edgeMap.set(key, { from, to, kind, count: nextCount });
}

function collectRelayTraffic(edgeMap, kind, stats, inbound, selfId, hostId, includeRelayedInbound = true) {
    if (stats && typeof stats === 'object') {
        const forwardedTo = stats.forwardedTo;
        if (forwardedTo && typeof forwardedTo === 'object') {
            for (const [origin, targets] of Object.entries(forwardedTo)) {
                if (!targets || typeof targets !== 'object') continue;
                let maxIn = 0;
                for (const [target, count] of Object.entries(targets)) {
                    const n = Number(count);
                    if (!Number.isFinite(n) || n <= 0) continue;
                    if (n > maxIn) maxIn = n;
                    addEdge(edgeMap, kind, selfId, target, n);
                }
                if (origin && origin !== selfId && maxIn > 0) {
                    addEdge(edgeMap, kind, origin, selfId, maxIn, 'max');
                }
            }
        }
        const seq = Number(stats.seq);
        const streams = Number(stats.streams);
        if (Number.isFinite(seq) && seq > 0 && Number.isFinite(streams) && streams > 0 && hostId && hostId !== selfId) {
            addEdge(edgeMap, kind, selfId, hostId, seq, 'max');
        }
    }
    for (const [origin, count] of inbound) {
        if (!origin || origin === selfId) continue;
        if (!includeRelayedInbound && hostId && hostId !== selfId && origin !== hostId) continue;
        addEdge(edgeMap, kind, origin, selfId, count, 'max');
    }
}

export function createMapTraffic() {
    const voiceIn = new Map();
    const musicIn = new Map();
    const transferBytes = new Map();
    const peerTraffic = new Map(); // peerId -> { at, edges }
    const lastBroadcast = new Map(); // key -> count

    function recordVoiceFrame(origin) {
        bumpCounter(voiceIn, origin);
    }

    function recordMusicFrame(origin) {
        bumpCounter(musicIn, origin);
    }

    function recordFileProgress(data, selfId) {
        const key = transferKey(data);
        if (!key || typeof selfId !== 'string' || !selfId) return;
        if (data.direction === 'receive' && data.swarmed === true && data.seederBytes && typeof data.seederBytes === 'object') {
            for (const [seederId, rawBytes] of Object.entries(data.seederBytes)) {
                if (typeof seederId !== 'string' || !seederId || seederId === selfId) continue;
                const bytes = Number(rawBytes);
                if (!Number.isFinite(bytes) || bytes < 0) continue;
                const seederKey = `${key}|${seederId}`;
                if (!transferBytes.has(seederKey) && transferBytes.size >= MAX_TRACKED_PEERS) continue;
                transferBytes.set(seederKey, { from: seederId, to: selfId, bytes });
            }
            return;
        }
        const bytes = Number(data.bytes);
        if (!Number.isFinite(bytes) || bytes < 0) return;
        if (!transferBytes.has(key) && transferBytes.size >= MAX_TRACKED_PEERS) return;
        const from = data.direction === 'send' ? selfId : data.peerId;
        const to = data.direction === 'send' ? data.peerId : selfId;
        transferBytes.set(key, { from, to, bytes });
    }

    function recordFileEnd(data) {
        const key = transferKey(data);
        if (!key) return;
        transferBytes.delete(key);
        const prefix = `${key}|`;
        for (const k of transferBytes.keys()) {
            if (k.startsWith(prefix)) transferBytes.delete(k);
        }
    }

    function recordPeerTraffic(peerId, edges, now = Date.now()) {
        if (typeof peerId !== 'string' || !peerId || !Array.isArray(edges)) return;
        if (!peerTraffic.has(peerId) && peerTraffic.size >= MAX_TRACKED_PEERS) return;
        const clean = [];
        for (const edge of edges) {
            if (clean.length >= MAX_REPORT_EDGES) break;
            if (!edge || typeof edge !== 'object') continue;
            if (!VALID_KINDS.has(edge.kind)) continue;
            const from = edge.from;
            const to = edge.to;
            const count = Number(edge.count);
            if (typeof from !== 'string' || !from || typeof to !== 'string' || !to || from === to) continue;
            if (!Number.isFinite(count) || count <= 0) continue;
            clean.push({ kind: edge.kind, from, to, count });
        }
        peerTraffic.set(peerId, { at: now, edges: clean });
    }

    function clearPeer(peerId) {
        if (typeof peerId === 'string') peerTraffic.delete(peerId);
    }

    function reset() {
        voiceIn.clear();
        musicIn.clear();
        transferBytes.clear();
        peerTraffic.clear();
        lastBroadcast.clear();
    }

    function collectLocalEdges(node, { includeRelayedVoiceIn = true, includeRelayedMusicIn = true } = {}) {
        const selfId = node.peerId;
        const hostId = typeof node.host === 'function' ? node.host() : null;
        const voiceStats = typeof node.voiceStats === 'function' ? node.voiceStats() : null;
        const musicStats = typeof node.musicStats === 'function' ? node.musicStats() : null;
        const musicTreeStats = typeof node.musicTreeStats === 'function' ? node.musicTreeStats() : null;
        const screenStats = typeof node.screenStats === 'function' ? node.screenStats() : null;
        const activeTransfers = typeof node.activeTransfers === 'function' ? Number(node.activeTransfers()) || 0 : 0;

        const edgeMap = new Map();
        collectRelayTraffic(edgeMap, 'voice', voiceStats, voiceIn, selfId, hostId, includeRelayedVoiceIn);
        collectRelayTraffic(edgeMap, 'music', musicStats, musicIn, selfId, hostId, includeRelayedMusicIn);

        if (musicTreeStats && typeof musicTreeStats === 'object') {
            const parent = musicTreeStats.parent;
            const received = Number(musicTreeStats.received);
            if (typeof parent === 'string' && parent && parent !== selfId && Number.isFinite(received) && received > 0) {
                addEdge(edgeMap, 'music', parent, selfId, received, 'max');
            }
        }

        if (screenStats && typeof screenStats === 'object') {
            const viewers = screenStats.own?.viewers;
            if (Array.isArray(viewers)) {
                for (const viewer of viewers) {
                    if (viewer && typeof viewer.peerId === 'string') {
                        addEdge(edgeMap, 'screen', selfId, viewer.peerId, Number(viewer.framesSent));
                    }
                }
            }
            const watching = screenStats.watching;
            if (watching && typeof watching === 'object' && Number(watching.frames) > 0) {
                const src = typeof watching.parentPeerId === 'string' && watching.parentPeerId
                    ? watching.parentPeerId
                    : watching.peerId;
                if (typeof src === 'string') addEdge(edgeMap, 'screen', src, selfId, Number(watching.frames));
            }
            if (Array.isArray(screenStats.hubs)) {
                for (const hub of screenStats.hubs) {
                    if (!hub || !(Number(hub.frames) > 0)) continue;
                    const src = typeof hub.parentPeerId === 'string' && hub.parentPeerId ? hub.parentPeerId : hub.peerId;
                    if (typeof src === 'string') addEdge(edgeMap, 'screen', src, selfId, Number(hub.frames), 'max');
                }
            }
            if (Array.isArray(screenStats.forwarding)) {
                for (const fwd of screenStats.forwarding) {
                    if (fwd && typeof fwd.peerId === 'string') {
                        addEdge(edgeMap, 'screen', selfId, fwd.peerId, Number(fwd.framesSent ?? fwd.frames));
                    }
                }
            }
            if (Array.isArray(screenStats.fanoutEdges)) {
                for (const edge of screenStats.fanoutEdges) {
                    if (edge && typeof edge.from === 'string' && typeof edge.to === 'string') {
                        addEdge(edgeMap, 'screen', edge.from, edge.to, Number(edge.framesSent ?? edge.frames ?? edge.count));
                    }
                }
            }
        }

        if (activeTransfers > 0) {
            for (const entry of transferBytes.values()) {
                addEdge(edgeMap, 'transfer', entry.from, entry.to, entry.bytes);
            }
        }

        const swarms = typeof node.swarmStatus === 'function' ? node.swarmStatus() : null;
        if (Array.isArray(swarms)) {
            for (const s of swarms) {
                if (s?.uploadedTo && typeof s.uploadedTo === 'object') {
                    for (const [remotePeerId, rawBytes] of Object.entries(s.uploadedTo)) {
                        addEdge(edgeMap, 'transfer', selfId, remotePeerId, Number(rawBytes));
                    }
                }
                if (s?.downloadedFrom && typeof s.downloadedFrom === 'object') {
                    for (const [remotePeerId, rawBytes] of Object.entries(s.downloadedFrom)) {
                        addEdge(edgeMap, 'transfer', remotePeerId, selfId, Number(rawBytes), 'max');
                    }
                }
            }
        }

        return { selfId, hostId, activeTransfers, edgeMap };
    }

    function takeBroadcast(node) {
        if (!node || typeof node.peerId !== 'string' || !node.peerId) return null;
        const musicTreeStats = typeof node.musicTreeStats === 'function' ? node.musicTreeStats() : null;
        const includeRelayedMusicIn = !musicTreeStats?.parent;
        const { edgeMap } = collectLocalEdges(node, {
            includeRelayedVoiceIn: false,
            includeRelayedMusicIn
        });
        const changed = [];
        for (const [key, edge] of edgeMap) {
            const count = Math.floor(edge.count);
            if (!Number.isFinite(count) || count <= 0) continue;
            if (count > (lastBroadcast.get(key) ?? 0)) {
                changed.push({ kind: edge.kind, from: edge.from, to: edge.to, count });
            }
            lastBroadcast.set(key, count);
        }
        for (const key of lastBroadcast.keys()) {
            if (!edgeMap.has(key)) lastBroadcast.delete(key);
        }
        return changed.length > 0 ? changed.slice(0, MAX_REPORT_EDGES) : null;
    }

    function snapshot(node, now = Date.now()) {
        if (!node || typeof node.peerId !== 'string' || !node.peerId) return null;
        for (const [peerId, entry] of peerTraffic) {
            if (now - entry.at > PEER_TRAFFIC_TTL_MS) peerTraffic.delete(peerId);
        }
        const selfId = node.peerId;
        const hostId = typeof node.host === 'function' ? node.host() : null;
        const hostReportsVoiceToSelf = Boolean(
            hostId && hostId !== selfId &&
            peerTraffic.get(hostId)?.edges?.some(e => e.kind === 'voice' && e.from === hostId && e.to === selfId)
        );
        const { activeTransfers, edgeMap } = collectLocalEdges(node, {
            includeRelayedVoiceIn: !hostReportsVoiceToSelf,
            includeRelayedMusicIn: true
        });
        for (const entry of peerTraffic.values()) {
            for (const edge of entry.edges) {
                addEdge(edgeMap, edge.kind, edge.from, edge.to, edge.count, 'max');
            }
        }
        return {
            self: selfId,
            activeTransfers,
            edges: [...edgeMap.values()]
        };
    }

    return {
        recordVoiceFrame,
        recordMusicFrame,
        recordFileProgress,
        recordFileEnd,
        recordPeerTraffic,
        clearPeer,
        takeBroadcast,
        reset,
        snapshot
    };
}
