import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { createStreamCompatibleLibp2p } from '../src/network/libp2p-streams.mjs'
import { tcp } from '@libp2p/tcp'
import { yamux } from '@chainsafe/libp2p-yamux'
import { noise } from '@chainsafe/libp2p-noise'
import { createVoiceRelay, VOICE_PROTOCOL, VOICE_DIRECT_PROTOCOL, MAX_BODY, encodeFrame } from '../src/network/voice-relay.mjs'
import { MUSIC_PROTOCOL, MUSIC_DIRECT_PROTOCOL } from '../src/network/music.mjs'
import { MUSIC_FANOUT_PROTOCOL } from '../src/network/music-tree.mjs'
import { createAsscrackNode } from '../src/network/node.mjs'

// All results of this file are 127.0.0.1 results, not LAN results.

async function waitUntil(check, limit) {
    const deadline = Date.now() + limit
    while (Date.now() < deadline) {
        if (check()) return
        await delay(20)
    }
    assert.ok(check(), `Condition not true within ${limit} ms`)
}

async function makeNode() {
    return createStreamCompatibleLibp2p({
        addresses: { listen: ['/ip4/127.0.0.1/tcp/0'] },
        transports: [tcp()],
        connectionEncrypters: [noise()],
        streamMuxers: [yamux()],
        // No auto-dial: its 5 s timer stays after stop() in libp2p 1.x and keeps the test process open.
        connectionManager: { minConnections: 0 }
    })
}

function percentile(sorted, p) {
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]
}

async function setup() {
    const [a, h, b] = await Promise.all([makeNode(), makeNode(), makeNode()])
    const ids = { a: a.peerId.toString(), h: h.peerId.toString(), b: b.peerId.toString() }
    await a.dial(h.getMultiaddrs()[0])
    await b.dial(h.getMultiaddrs()[0])
    const voice = new Set([ids.a, ids.h, ids.b])
    const got = { a: [], h: [], b: [] }
    const relays = {}
    for (const [k, node] of Object.entries({ a, h, b })) {
        relays[k] = createVoiceRelay({
            libp2p: node,
            selfId: ids[k],
            hostId: () => ids.h,
            voicePeers: () => [...voice],
            connectionFor: peerId => node.getConnections().find(c => c.remotePeer.toString() === peerId),
            onFrame: f => got[k].push({ ...f, at: performance.now() })
        })
        await node.handle(VOICE_PROTOCOL, relays[k].handle, { runOnTransientConnection: true })
    }
    relays.a.hostChanged()
    relays.b.hostChanged()
    relays.h.hostChanged()
    return { nodes: { a, h, b }, ids, got, relays }
}

async function cleanup({ nodes, relays }) {
    for (const r of Object.values(relays)) r.stop()
    await Promise.allSettled(Object.values(nodes).map(n => n.stop()))
}

test('voice frames go from member A through host H to member B (127.0.0.1)', async () => {
    const ctx = await setup()
    const { ids, got, relays } = ctx
    try {
        // Both members open their stream to the host.
        await waitUntil(() => relays.h.stats().streams === 2, 5000)
        const sentAt = []
        for (let i = 0; i < 200; i++) {
            sentAt.push(performance.now())
            assert.equal(relays.a.sendFrame(new Uint8Array(120).fill(i & 0xff)), true)
            await delay(20)
        }
        await waitUntil(() => got.b.length >= 200, 3000).catch(() => {})
        const fromA = got.b.filter(f => f.origin === ids.a)
        assert.ok(fromA.length >= 195, `B got ${fromA.length} of 200 frames`)
        for (let i = 1; i < fromA.length; i++) assert.ok(fromA[i].seq > fromA[i - 1].seq, 'sequence numbers increase')
        assert.equal(fromA[0].data.length, 120)
        assert.ok(got.h.filter(f => f.origin === ids.a).length >= 195, 'H gets the frames of A')
        assert.equal(got.a.filter(f => f.origin === ids.a).length, 0, 'A does not get its own frames')

        const lat = fromA.map(f => f.at - sentAt[f.seq]).sort((x, y) => x - y)
        console.log(`127.0.0.1 voice latency A->H->B: median ${percentile(lat, 0.5).toFixed(2)} ms, ` +
            `p95 ${percentile(lat, 0.95).toFixed(2)} ms, frames ${fromA.length}`)

        // The host sends its own frames.
        for (let i = 0; i < 20; i++) {
            relays.h.sendFrame(new Uint8Array(80))
            await delay(5)
        }
        await waitUntil(() => got.a.filter(f => f.origin === ids.h).length === 20 &&
            got.b.filter(f => f.origin === ids.h).length === 20, 3000)
        assert.equal(got.h.filter(f => f.origin === ids.h).length, 0)
    } finally {
        await cleanup(ctx)
    }
})

test('voice relay drops a frame with a body above 4,000 bytes (127.0.0.1)', async () => {
    const ctx = await setup()
    const { ids, got, relays } = ctx
    const warn = console.warn
    const warnings = []
    console.warn = (...args) => warnings.push(args.join(' '))
    try {
        await waitUntil(() => relays.h.stats().streams === 2, 5000)
        assert.equal(encodeFrame({ origin: ids.a, seq: 0, data: new Uint8Array(MAX_BODY) }), null)
        assert.equal(relays.a.sendFrame(new Uint8Array(MAX_BODY)), false)
        assert.equal(relays.a.sendFrame(new Uint8Array(MAX_BODY)), false)
        assert.equal(relays.a.stats().droppedOversize, 2)
        assert.equal(warnings.filter(w => w.includes('Voice frame dropped')).length, 1, 'one warning only')
        relays.a.sendFrame(new Uint8Array(100))
        await waitUntil(() => got.b.length === 1, 3000)
        assert.equal(got.b[0].data.length, 100)
        assert.equal(got.b[0].origin, ids.a)
    } finally {
        console.warn = warn
        await cleanup(ctx)
    }
})

test('the host drops a frame whose origin is not the sender of the stream (127.0.0.1)', async () => {
    const ctx = await setup()
    const { nodes, ids, got, relays } = ctx
    const warn = console.warn
    const warnings = []
    console.warn = (...args) => warnings.push(args.join(' '))
    try {
        await waitUntil(() => relays.h.stats().streams === 2, 5000)
        // A writes frames with the origin of B on its own stream to H.
        const conn = nodes.a.getConnections().find(c => c.remotePeer.toString() === ids.h)
        const stream = await conn.newStream(VOICE_PROTOCOL)
        const fake = [0, 1, 2].map(seq => encodeFrame({ origin: ids.b, seq, data: new Uint8Array(50) }))
        stream.sink((async function * () { yield * fake })()).catch(() => {})
        await waitUntil(() => relays.h.stats().droppedOrigin === 3, 3000)
        assert.equal(warnings.filter(w => w.includes('is not the sender')).length, 1, 'one warning for each stream')
        assert.equal(got.h.length, 0)
        assert.equal(got.b.length, 0)
    } finally {
        console.warn = warn
        await cleanup(ctx)
    }
})

// M1 (P10a), item 3: the member side delivered each frame of the host with the origin that the host gave. A host
// could send a frame under the ID of a peer that is not in voice. The fix: a frame whose origin is not a voice peer
// with a session (voicePeers) waits at most 1 s for the voice line of that peer, then it is dropped.
test('M1: a member drops a frame of the host whose origin is not a voice peer (127.0.0.1)', async () => {
    const [a, h] = await Promise.all([makeNode(), makeNode()])
    const ids = { a: a.peerId.toString(), h: h.peerId.toString() }
    const ghost = '12D3KooWGpponMzJoSX1usSBzTdUmp9iaNvRFkvtJh75io6goVuA'
    const late = '12D3KooWBxHfB4apQpRCjyMFzqoW8RJEH4CYJK2s2TSvU74cvSqt'
    const voice = new Set([ids.a, ids.h])
    const got = []
    const relay = createVoiceRelay({
        libp2p: a, selfId: ids.a, hostId: () => ids.h, voicePeers: () => [...voice],
        connectionFor: peerId => a.getConnections().find(c => c.remotePeer.toString() === peerId),
        onFrame: f => got.push(f)
    })
    try {
        // The host writes one frame of a voice peer (itself), three frames of a peer that is never in voice, and two
        // frames of a peer whose voice line comes 200 ms later.
        const frames = [encodeFrame({ origin: ids.h, seq: 0, data: new Uint8Array(40) }),
            ...[0, 1, 2].map(seq => encodeFrame({ origin: ghost, seq, data: new Uint8Array(40) })),
            ...[0, 1].map(seq => encodeFrame({ origin: late, seq, data: new Uint8Array(40) }))]
        await h.handle(VOICE_PROTOCOL, ({ stream }) => {
            stream.sink((async function * () { yield * frames; await delay(3000) })()).catch(() => {})
        }, { runOnTransientConnection: true })
        await a.dial(h.getMultiaddrs()[0])
        relay.hostChanged()
        await waitUntil(() => got.length >= 1, 5000)
        await delay(200)
        voice.add(late)
        relay.hostChanged()
        await waitUntil(() => relay.stats().droppedOrigin === 3, 3000)
        assert.deepEqual(got.map(f => f.origin), [ids.h, late, late])
    } finally {
        relay.stop()
        await Promise.allSettled([a.stop(), h.stop()])
    }
})

test('handleDirect replaces an existing inbound direct stream from the same peer (127.0.0.1)', { timeout: 10000 }, async () => {
    const got = []
    const relay = createVoiceRelay({
        libp2p: null,
        selfId: 'self',
        hostId: () => 'host',
        voicePeers: () => ['self', 'host', 'peerA'],
        connectionFor: () => null,
        onFrame: f => got.push(f)
    })
    function fakeStream() {
        const items = []
        let wake = null
        let closed = false
        const s = {
            aborted: false,
            abort() {
                s.aborted = true
                closed = true
                if (wake) { wake(); wake = null }
            },
            push(buf) {
                items.push(buf)
                if (wake) { wake(); wake = null }
            },
            source: {
                async *[Symbol.asyncIterator]() {
                    while (true) {
                        if (items.length > 0) {
                            yield items.shift()
                            continue
                        }
                        if (closed) return
                        await new Promise(resolve => { wake = resolve })
                    }
                }
            }
        }
        return s
    }
    const connection = { remotePeer: { toString: () => 'peerA' } }
    const s1 = fakeStream()
    const s2 = fakeStream()
    try {
        relay.handleDirect({ stream: s1, connection })
        assert.equal(relay.stats().directIn, 1)
        relay.handleDirect({ stream: s2, connection })
        assert.equal(s1.aborted, true, 'old direct stream is aborted on replacement')
        assert.equal(relay.stats().directIn, 1, 'directIn tracks one stream per peer')
        s2.push(encodeFrame({ origin: 'peerA', seq: 1, data: new Uint8Array(20) }))
        await waitUntil(() => got.length === 1, 2000)
        assert.equal(got[0].origin, 'peerA')
        assert.equal(got[0].seq, 1)
        await delay(50)
        assert.equal(relay.stats().directIn, 1, 'finished s1 does not delete s2 from directIn')
    } finally {
        relay.stop()
    }
    assert.equal(s2.aborted, true, 'stop aborts remaining direct stream')
    assert.equal(relay.stats().directIn, 0)
})

test('node registers explicit inbound and outbound stream caps on voice and music protocols (127.0.0.1)', { timeout: 15000 }, async () => {
    const node = await createAsscrackNode({
        room: 'voice-caps-test',
        listen: ['/ip4/127.0.0.1/tcp/0'],
        discovery: false,
        fullNode: false
    })
    try {
        for (const proto of [VOICE_PROTOCOL, VOICE_DIRECT_PROTOCOL, MUSIC_PROTOCOL, MUSIC_DIRECT_PROTOCOL, MUSIC_FANOUT_PROTOCOL]) {
            const opts = node.libp2p.components.registrar.getHandler(proto).options
            assert.equal(opts.runOnLimitedConnection, true, `${proto} runOnLimitedConnection`)
            assert.equal(opts.maxInboundStreams, 2, `${proto} maxInboundStreams`)
            assert.equal(opts.maxOutboundStreams, 2, `${proto} maxOutboundStreams`)
        }
    } finally {
        await node.stop()
    }
})
