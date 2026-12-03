// Direct unit tests for createMusicTree (127.0.0.1 / in-memory mocks).
import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createMusicTree } from '../src/network/music-tree.mjs'

const flush = () => new Promise(r => setTimeout(r, 15))

function makeTree(opts = {}) {
    const sent = []
    const broadcasts = []
    const openedStreams = []
    const closedStreams = []
    let edgesChangedCount = 0

    const channels = opts.channels ?? new Map([['D', 'general'], ['A', 'general'], ['B', 'general'], ['C', 'general']])
    const deafSet = opts.deafSet ?? new Set()
    let selfInVoice = opts.inVoice ?? true
    let selfChan = opts.selfChannel ?? 'general'
    const selfId = opts.selfId ?? 'D'

    const tree = createMusicTree({
        libp2p: null,
        selfId,
        sendLine: (peerId, line) => {
            sent.push({ to: peerId, line })
            return true
        },
        broadcastLine: line => {
            broadcasts.push(line)
        },
        connectionFor: peerId => ({
            newStream: async () => {
                const s = {
                    peerId,
                    closed: false,
                    sink: async src => {
                        for await (const _ of src) {
                            if (s.closed) break
                        }
                    },
                    close: () => {
                        s.closed = true
                        closedStreams.push(peerId)
                    }
                }
                openedStreams.push(s)
                return s
            }
        }),
        voicePeers: () => [...channels.keys()],
        channelOf: peerId => peerId === selfId ? (selfInVoice ? selfChan : null) : (channels.get(peerId) ?? null),
        selfChannel: () => selfChan,
        inVoice: () => selfInVoice,
        deafened: peerId => deafSet.has(peerId),
        memberAllowed: () => true,
        isCapable: () => true,
        getTopology: () => null,
        onEdgesChanged: () => { edgesChangedCount++ },
        musicFanoutOptions: opts.musicFanoutOptions ?? { maxDirectListeners: 1, defaultMaxChildren: 2 },
        forwardingCap: opts.forwardingCap ?? 2
    })

    return {
        tree,
        sent,
        broadcasts,
        openedStreams,
        closedStreams,
        channels,
        deafSet,
        setSelfVoice: (inV, ch = 'general') => { selfInVoice = inV; selfChan = ch },
        edgesChangedCount: () => edgesChangedCount
    }
}

describe('createMusicTree unit tests', () => {
    test('Bug 1 / deafen guard: deafened listener does not send join or trigger failover', async () => {
        const ctx = makeTree({ selfId: 'A', inVoice: true, selfChannel: 'general' })
        ctx.deafSet.add('A')

        ctx.tree.djChanged('D', 'general')
        assert.equal(ctx.sent.filter(m => m.line.op === 'join').length, 0, 'deafened node does not send join')

        // Even if un-deafened to receive stream, then deafened before stream closes, failover must not fire.
        ctx.deafSet.delete('A')
        ctx.tree.channelChanged()
        assert.equal(ctx.sent.filter(m => m.line.op === 'join').length, 1, 'un-deafened node sends join')

        ctx.sent.length = 0
        ctx.deafSet.add('A')
        await ctx.tree.handleStream({
            connection: { remotePeer: { toString: () => 'D' } },
            stream: {
                source: (async function* () {})(),
                close: () => {},
                abort: () => {}
            }
        })
        assert.equal(ctx.tree.stats().failovers, 0, 'deafened node does not trigger failover on stream close')
        assert.equal(ctx.sent.filter(m => m.line.op === 'fail' || m.line.op === 'join').length, 0)
        ctx.tree.stop()
    })

    test('Bug 2a: peerVoiceChanged removes peer when leaving voice, switching channel, or deafening, but keeps on mute', async () => {
        const ctx = makeTree({ selfId: 'D', musicFanoutOptions: { maxDirectListeners: 1, defaultMaxChildren: 2 } })
        ctx.tree.djChanged('D', 'general')

        // Join A (direct) and B (redirected to A), then confirm B under A.
        ctx.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        ctx.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        await flush()
        const assignB = ctx.sent.find(m => m.to === 'B' && m.line.op === 'assign')
        assert.equal(assignB.line.parent, 'A')
        ctx.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'confirm', channel: 'general', child: 'B' })
        assert.equal(ctx.tree.musicEdges().length, 2)

        // Mute toggle: A is still in general and not deafened -> keep A attached.
        ctx.tree.peerVoiceChanged('A')
        assert.equal(ctx.tree.musicEdges().length, 2, 'peer still in channel and undeafened stays attached')
        assert.equal(ctx.closedStreams.length, 0)

        // A leaves voice (channelOf(A) -> null): closes A's stream, removes A from fanout, reparents B to D.
        ctx.sent.length = 0
        ctx.channels.delete('A')
        ctx.tree.peerVoiceChanged('A')
        assert.ok(ctx.closedStreams.includes('A'), 'A child stream closed')
        const reparentB = ctx.sent.find(m => m.to === 'B' && m.line.op === 'assign')
        assert.equal(reparentB?.line.parent, 'D', 'B reparented to DJ D')
        assert.ok(!ctx.tree.musicEdges().some(e => e.to === 'A' || e.from === 'A'), 'A removed from musicEdges')

        // New joiner C must NOT be assigned to A.
        ctx.sent.length = 0
        ctx.tree.handleLine('C', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        const assignC = ctx.sent.find(m => m.to === 'C' && m.line.op === 'assign')
        assert.notEqual(assignC?.line.parent, 'A', 'new joiner C is not assigned to departed peer A')
        ctx.tree.stop()
    })

    test('Bug 2b: closeChild removes peer from fanout when revoked by forwarder, but keepInFanout preserves re-attach', async () => {
        const ctx = makeTree({ selfId: 'D', musicFanoutOptions: { maxDirectListeners: 1, defaultMaxChildren: 2 } })
        ctx.tree.djChanged('D', 'general')

        ctx.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        ctx.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        await flush()
        ctx.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'confirm', channel: 'general', child: 'B' })
        assert.equal(ctx.tree.musicEdges().length, 2)

        // Re-attaching A via join keeps A in fanout (no spurious removal).
        ctx.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        await flush()
        assert.ok(ctx.tree.musicEdges().some(e => e.from === 'D' && e.to === 'A'), 'A remains in fanout after re-attach')

        // Re-confirm B under A, then deafen A without calling peerVoiceChanged so sendFrame() triggers forwarder revocation.
        ctx.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        await flush()
        ctx.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'confirm', channel: 'general', child: 'B' })

        ctx.sent.length = 0
        ctx.deafSet.add('A')
        ctx.tree.sendFrame(new Uint8Array([1, 2, 3]))
        assert.ok(ctx.closedStreams.includes('A'), 'forwarder revocation closed A stream')
        assert.ok(!ctx.tree.musicEdges().some(e => e.to === 'A' || e.from === 'A'), 'A removed from fanout on revocation')
        const reparentB = ctx.sent.find(m => m.to === 'B' && m.line.op === 'assign')
        assert.equal(reparentB?.line.parent, 'D', 'B reparented to D after A revoked')
        ctx.tree.stop()
    })

    test('Bug 3a: DJ setForwardingCap(0) does not close DJ direct children or overwrite their fanout cap', async () => {
        const ctx = makeTree({ selfId: 'D', musicFanoutOptions: { maxDirectListeners: 1, defaultMaxChildren: 2 } })
        ctx.tree.djChanged('D', 'general')

        ctx.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        await flush()
        assert.equal(ctx.tree.stats().children.length, 1)

        ctx.tree.setForwardingCap(0)
        assert.equal(ctx.closedStreams.length, 0, 'DJ setForwardingCap(0) must not close direct child A')
        assert.equal(ctx.tree.stats().children.length, 1, 'A remains attached to DJ')

        // A new joiner B should still be redirected to A because A cap (2) was not overwritten.
        ctx.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        const assignB = ctx.sent.find(m => m.to === 'B' && m.line.op === 'assign')
        assert.equal(assignB?.line.parent, 'A', 'B still redirected to A')
        ctx.tree.stop()
    })

    test('Bug 3b: non-DJ setForwardingCap sheds excess children and notifies DJ; DJ cap handler reparents shed children', async () => {
        // Non-DJ forwarder A with 2 children B and C
        const ctxA = makeTree({ selfId: 'A', forwardingCap: 2 })
        ctxA.tree.djChanged('D', 'general')
        ctxA.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'attach', dj: 'D', channel: 'general' })
        ctxA.tree.handleLine('C', { type: 'music-fanout', v: 1, op: 'attach', dj: 'D', channel: 'general' })
        await flush()
        assert.equal(ctxA.tree.stats().children.length, 2)

        ctxA.sent.length = 0
        ctxA.tree.setForwardingCap(1)
        assert.equal(ctxA.tree.stats().children.length, 1, 'setForwardingCap(1) closes 1 excess child')
        assert.equal(ctxA.closedStreams.length, 1)
        const capMsg1 = ctxA.sent.find(m => m.to === 'D' && m.line.op === 'cap')
        assert.equal(capMsg1?.line.maxChildren, 1, 'non-DJ notifies DJ of cap=1')

        ctxA.sent.length = 0
        ctxA.tree.setForwardingCap(0)
        assert.equal(ctxA.tree.stats().children.length, 0, 'setForwardingCap(0) closes remaining child')
        const capMsg0 = ctxA.sent.find(m => m.to === 'D' && m.line.op === 'cap')
        assert.equal(capMsg0?.line.maxChildren, 0, 'non-DJ notifies DJ of cap=0')
        ctxA.tree.stop()

        // DJ D receives op: 'cap' from A with maxChildren: 0 while D -> A -> B
        const ctxD = makeTree({ selfId: 'D', musicFanoutOptions: { maxDirectListeners: 1, defaultMaxChildren: 2 } })
        ctxD.tree.djChanged('D', 'general')
        ctxD.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        ctxD.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        await flush()
        ctxD.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'confirm', channel: 'general', child: 'B' })
        assert.equal(ctxD.tree.musicEdges().length, 2)

        ctxD.sent.length = 0
        ctxD.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'cap', channel: 'general', maxChildren: 0 })
        const reparentB = ctxD.sent.find(m => m.to === 'B' && m.line.op === 'assign')
        assert.equal(reparentB?.line.parent, 'D', 'DJ reparents shed child B to D')
        assert.deepEqual(
            ctxD.tree.musicEdges().map(e => `${e.from}->${e.to}`),
            ['D->A', 'D->B'],
            'DJ broadcasts updated edges after cap shed'
        )
        ctxD.tree.stop()
    })

    test('Bug 4: attach spoofing when !activeDj, unsolicited attach on DJ, and forwardingCap enforcement on non-DJ', async () => {
        // 1. !activeDj: spoofed attach must not set activeDj or send join (both channel: 'general' and channel: null)
        const ctxIdle = makeTree({ selfId: 'A', inVoice: true, selfChannel: 'general' })
        ctxIdle.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'attach', dj: 'rogue', channel: 'general' })
        ctxIdle.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'attach', dj: 'rogue', channel: null })
        await flush()
        assert.equal(ctxIdle.tree.stats().activeDj, null, 'spoofed attach does not set activeDj')
        assert.equal(ctxIdle.sent.length, 0, 'spoofed attach does not send join')
        assert.equal(ctxIdle.openedStreams.length, 0, 'spoofed attach does not open stream')
        ctxIdle.tree.stop()

        // 2. Non-DJ forwarder with forwardingCap: 1 rejects 2nd distinct child
        const ctxFwd = makeTree({ selfId: 'A', forwardingCap: 1 })
        ctxFwd.tree.djChanged('D', 'general')
        ctxFwd.sent.length = 0
        ctxFwd.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'attach', dj: 'D', channel: 'general' })
        await flush()
        assert.equal(ctxFwd.tree.stats().children.length, 1)
        assert.equal(ctxFwd.openedStreams.length, 1)
        assert.equal(ctxFwd.sent.filter(m => m.line.op === 'confirm' && m.line.child === 'B').length, 1)

        ctxFwd.tree.handleLine('C', { type: 'music-fanout', v: 1, op: 'attach', dj: 'D', channel: 'general' })
        await flush()
        assert.equal(ctxFwd.tree.stats().children.length, 1, '2nd child rejected at forwardingCap=1')
        assert.equal(ctxFwd.openedStreams.length, 1, 'no 2nd stream opened')
        assert.equal(ctxFwd.sent.filter(m => m.line.op === 'confirm' && m.line.child === 'C').length, 0)
        ctxFwd.tree.stop()

        // 3. DJ ignores unsolicited op: 'attach'
        const ctxDj = makeTree({ selfId: 'D', musicFanoutOptions: { maxDirectListeners: 1, defaultMaxChildren: 2 } })
        ctxDj.tree.djChanged('D', 'general')
        ctxDj.tree.handleLine('B', { type: 'music-fanout', v: 1, op: 'attach', dj: 'D', channel: 'general' })
        await flush()
        assert.equal(ctxDj.openedStreams.length, 0, 'DJ ignores unsolicited attach')
        assert.equal(ctxDj.tree.stats().children.length, 0)
        ctxDj.tree.stop()
    })

    test('non-tuned-in peers receive musicEdges and late-joining peers receive tree via opened()', async () => {
        const ctxDj = makeTree({ selfId: 'D', musicFanoutOptions: { maxDirectListeners: 1, defaultMaxChildren: 2 } })
        ctxDj.tree.djChanged('D', 'general')
        ctxDj.tree.handleLine('A', { type: 'music-fanout', v: 1, op: 'join', channel: 'general', maxChildren: 2 })
        await flush()
        assert.deepEqual(ctxDj.tree.musicEdges(), [{ from: 'D', to: 'A', dj: 'D' }])

        // Non-tuned-in peer B (channel: null) still accepts op: 'tree' from activeDj and keeps edges on tune-in toggle.
        const ctxB = makeTree({ selfId: 'B', inVoice: false, selfChannel: null })
        ctxB.tree.djChanged('D', null)
        ctxB.tree.handleLine('D', {
            type: 'music-fanout',
            v: 1,
            op: 'tree',
            channel: 'general',
            dj: 'D',
            edges: [{ from: 'D', to: 'A', dj: 'D' }]
        })
        assert.deepEqual(ctxB.tree.musicEdges(), [{ from: 'D', to: 'A', dj: 'D' }])

        // Toggling tune-in while DJ stays D preserves latestEdges.
        ctxB.tree.djChanged('D', 'general')
        assert.deepEqual(ctxB.tree.musicEdges(), [{ from: 'D', to: 'A', dj: 'D' }])
        ctxB.tree.djChanged(null, null)
        assert.deepEqual(ctxB.tree.musicEdges(), [])
        ctxB.tree.stop()

        // Late-joining peer C receives current tree via opened('C').
        ctxDj.sent.length = 0
        ctxDj.tree.opened('C')
        const treeLine = ctxDj.sent.find(m => m.to === 'C' && m.line.op === 'tree')
        assert.ok(treeLine, 'DJ sends tree snapshot on opened()')
        assert.deepEqual(treeLine.line.edges, [{ from: 'D', to: 'A', dj: 'D' }])
        ctxDj.tree.stop()
    })
})
