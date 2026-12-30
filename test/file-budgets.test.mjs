import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import * as fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { pushable } from 'it-pushable'
import { createFileTransfer, safeFileName } from '../src/network/file-transfer.mjs'

test('file requests do not read before room admission and unanswered admitted requests release their slots', async t => {
    const files = createFileTransfer({ events: new EventEmitter(), sendTo: () => true,
        openPeers: () => ['friend'], peerNames: () => ({}), fileOpenTimeout: 25 })
    t.after(() => files.stop())
    function request(peerId) {
        const input = pushable()
        const observation = { reads: 0, reason: null }
        files.handleStream({ connection: { remotePeer: peerId }, stream: {
            get source() { observation.reads++; return input },
            abort(error) { if (!observation.reason) { observation.reason = error.message; input.end(error) } }
        } })
        return observation
    }

    const unadmitted = request('unknown')
    assert.deepEqual(unadmitted, { reads: 0, reason: 'File request not admitted' })
    const first = request('friend'), second = request('friend')
    assert.equal(first.reads, 1)
    assert.equal(second.reads, 1)
    const waiting = request('friend')
    assert.deepEqual(waiting, { reads: 0, reason: 'File request not admitted' })
    await delay(70)
    assert.equal(first.reason, 'File request timed out')
    assert.equal(second.reason, 'File request timed out')
    assert.equal(request('friend').reads, 1)
})

test('a full pending inbox releases room membership capacity when one offer is refused', async t => {
    const events = new EventEmitter(), offered = [], sent = []
    events.on('file-offer', offer => offered.push(offer))
    const files = createFileTransfer({ events, sendTo(peer, control) { sent.push({ peer, ...control }); return true },
        openPeers: () => ['friend'], peerNames: () => ({ friend: 'Friend' }) })
    t.after(() => files.stop())
    const sha256 = createHash('sha256').update('example').digest('hex')
    const incoming = () => ({ type: 'file-offer', offerId: randomUUID(), name: 'fixture.txt', sha256, size: 7 })
    for (let i = 0; i < 16; i++) assert.equal(files.handleControl('friend', incoming()), true)
    const next = incoming()
    assert.equal(files.handleControl('friend', next), undefined)
    assert.equal(offered.length, 16)
    assert.deepEqual(sent[0], { peer: 'friend', type: 'file-refuse', offerId: next.offerId, reason: 'capacity' })
    assert.equal(files.refuseFile(offered[0].offerId), true)
    assert.equal(files.handleControl('friend', next), true)
    assert.equal(offered.at(-1).offerId, next.offerId)
})

test('download names avoid Windows console and superscript device aliases', () => {
    assert.equal(safeFileName('CONIN$.txt'), '_CONIN$.txt')
    assert.equal(safeFileName('COM¹ .txt'), '_COM¹ .txt')
    assert.equal(safeFileName('lpt².txt'), '_lpt².txt')
    assert.equal(safeFileName('ordinary-1.txt'), 'ordinary-1.txt')
})

test('extra accepted receives from one peer queue cleanly instead of failing, and queued items cancel cleanly', async t => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'asscrack-queue-'))
    t.after(() => fsp.rm(dir, { recursive: true, force: true }))
    const events = new EventEmitter()
    const done = [], failed = [], cancelled = [], opened = []
    events.on('file-done', e => done.push(e))
    events.on('file-failed', e => failed.push(e))
    events.on('file-cancelled', e => cancelled.push(e))

    const gates = new Map()
    const payloads = new Map()
    const connection = {
        remotePeer: { toString: () => 'sender' },
        status: 'open',
        async newStream() {
            const headerReady = Promise.withResolvers()
            let offerId = null
            return {
                protocol: '/asscrack/file/1.0.0',
                async sink(chunks) {
                    const parts = []
                    for await (const c of chunks) parts.push(Buffer.from(c))
                    offerId = JSON.parse(Buffer.concat(parts).toString('utf8').trim()).offerId
                    opened.push(offerId)
                    headerReady.resolve(offerId)
                },
                source: (async function* () {
                    const id = await headerReady.promise
                    await gates.get(id).promise
                    yield payloads.get(id)
                })(),
                async close() {},
                abort() {}
            }
        }
    }

    const ft = createFileTransfer({
        libp2p: { getConnections: () => [connection] },
        events,
        sendTo: () => true,
        openPeers: () => ['sender'],
        peerNames: () => ({ sender: 'Sender' }),
        downloadDir: dir
    })
    t.after(() => ft.stop())

    const ids = [randomUUID(), randomUUID(), randomUUID()]
    for (let i = 0; i < ids.length; i++) {
        const buf = Buffer.from(`payload-${i}`)
        payloads.set(ids[i], buf)
        gates.set(ids[i], Promise.withResolvers())
        ft.handleControl('sender', {
            type: 'file-offer',
            offerId: ids[i],
            name: `item-${i}.txt`,
            size: buf.length,
            sha256: createHash('sha256').update(buf).digest('hex')
        })
        assert.equal(ft.acceptFile(ids[i]), true)
    }

    for (let i = 0; i < 50 && opened.length === 0; i++) await delay(10)
    assert.deepEqual(opened, [ids[0]], 'only one receive opens a stream at a time for the same peer')
    assert.deepEqual(failed, [], 'queued receives do not fail with too many active transfers')

    // Cancel the third queued offer while the first is still running.
    assert.equal(ft.cancelFile(ids[2]), true)
    assert.equal(cancelled.length, 1)
    assert.equal(cancelled[0].offerId, ids[2])

    // Finish first receive -> second starts and completes automatically.
    gates.get(ids[0]).resolve()
    for (let i = 0; i < 100 && opened.length < 2; i++) await delay(10)
    assert.deepEqual(opened, [ids[0], ids[1]])
    gates.get(ids[1]).resolve()
    for (let i = 0; i < 100 && done.length < 2; i++) await delay(10)
    assert.deepEqual(done.map(e => e.offerId), [ids[0], ids[1]])
    assert.deepEqual(failed, [])
})

test('file transfer prefers connectionFor over an older relayed connection in libp2p.getConnections()', async t => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'asscrack-connfor-'))
    t.after(() => fsp.rm(dir, { recursive: true, force: true }))
    const used = []
    const makeConn = (label, addr) => ({
        remotePeer: { toString: () => 'sender' },
        remoteAddr: { toString: () => addr },
        status: 'open',
        async newStream() {
            used.push(label)
            throw new Error('stop')
        }
    })
    const relayed = makeConn('relayed', '/ip4/1.2.3.4/tcp/4001/p2p/R/p2p-circuit/p2p/sender')
    const direct = makeConn('direct', '/ip4/192.168.1.5/tcp/4001/p2p/sender')
    const ft = createFileTransfer({
        libp2p: { getConnections: () => [relayed, direct] },
        connectionFor: () => direct,
        events: new EventEmitter(),
        sendTo: () => true,
        openPeers: () => ['sender'],
        peerNames: () => ({}),
        downloadDir: dir
    })
    t.after(() => ft.stop())

    const offerId = randomUUID()
    ft.handleControl('sender', {
        type: 'file-offer',
        offerId,
        name: 'test.bin',
        size: 4,
        sha256: createHash('sha256').update('test').digest('hex')
    })
    assert.equal(ft.acceptFile(offerId), true)
    for (let i = 0; i < 50 && used.length === 0; i++) await delay(10)
    assert.deepEqual(used, ['direct'])
})

test('serve pauses bulk chunks while chatPressure reports queue pressure', async t => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'asscrack-pressure-'))
    t.after(() => fsp.rm(dir, { recursive: true, force: true }))
    const file = path.join(dir, 'bulk.bin')
    await fsp.writeFile(file, Buffer.alloc(192 * 1024, 0x55)) // 3 chunks of 64 KiB
    let pressured = true
    let chunksSeen = 0
    const events = new EventEmitter()
    const done = Promise.withResolvers()
    events.on('file-done', done.resolve)
    const ft = createFileTransfer({
        events,
        sendTo: () => true,
        openPeers: () => ['peer1'],
        peerNames: () => ({}),
        downloadDir: dir,
        chatPressure: () => pressured
    })
    t.after(() => ft.stop())
    const { offerId } = await ft.offerFile(file, 'peer1')
    const stream = {
        status: 'open',
        source: (async function* () { yield Buffer.from(JSON.stringify({ offerId }) + '\n') })(),
        async sink(iterable) {
            for await (const chunk of iterable) {
                chunksSeen += chunk.length > 0 ? 1 : 0
            }
        },
        async close() {},
        abort() {}
    }
    ft.handleStream({ stream, connection: { remotePeer: { toString: () => 'peer1' } } })
    await delay(80)
    assert.equal(chunksSeen, 0, 'no bulk chunks sent while chat queue is under pressure')
    pressured = false
    await done.promise
    assert.equal(chunksSeen, 3)
})

test('receiveSwarm coalesces piece announcements into bitfield updates instead of one chat line per piece', async t => {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'asscrack-coalesce-'))
    t.after(() => fsp.rm(dir, { recursive: true, force: true }))
    const pieceSize = 16384
    const count = 16
    const buf = Buffer.alloc(pieceSize * count)
    for (let i = 0; i < buf.length; i++) buf[i] = (i * 19 + 7) & 0xff
    const sha256 = createHash('sha256').update(buf).digest('hex')
    const pieceHashes = []
    for (let i = 0; i < count; i++) {
        pieceHashes.push(createHash('sha256').update(buf.subarray(i * pieceSize, (i + 1) * pieceSize)).digest('hex'))
    }
    const fullBitfield = Buffer.alloc(Math.ceil(count / 8), 0xff).toString('base64')
    const sent = []
    const events = new EventEmitter()
    const done = Promise.withResolvers()
    events.on('file-done', done.resolve)

    const connection = {
        remotePeer: { toString: () => 'seed' },
        status: 'open',
        async newStream() {
            let req = null
            const ready = Promise.withResolvers()
            return {
                async sink(chunks) {
                    const parts = []
                    for await (const c of chunks) parts.push(Buffer.from(c))
                    req = JSON.parse(Buffer.concat(parts).toString('utf8').trim())
                    ready.resolve()
                },
                source: (async function* () {
                    await ready.promise
                    if (req.op === 'manifest') {
                        yield Buffer.from(JSON.stringify({
                            ok: true, sha256, size: buf.length, pieceSize, pieceHashes, bitfield: fullBitfield
                        }) + '\n')
                    } else if (req.op === 'piece') {
                        const slice = buf.subarray(req.index * pieceSize, (req.index + 1) * pieceSize)
                        yield Buffer.concat([Buffer.from(JSON.stringify({ ok: true, index: req.index, length: slice.length }) + '\n'), slice])
                    }
                })(),
                async close() {},
                abort() {}
            }
        }
    }

    const ft = createFileTransfer({
        libp2p: { getConnections: () => [connection] },
        selfId: 'self',
        events,
        sendTo: (peer, msg) => { sent.push({ peer, msg }); return true },
        openPeers: () => ['seed', 'other'],
        peerNames: () => ({ seed: 'Seed', other: 'Other' }),
        downloadDir: dir,
        fileSwarm: true,
        fileSwarmOptions: { pieceSize, haveCoalesceMs: 250 },
        isSwarmCapable: () => true
    })
    t.after(() => ft.stop())

    const offerId = randomUUID()
    ft.handleControl('seed', {
        type: 'file-offer', offerId, name: 'coalesce.bin', size: buf.length, sha256, flow: 1, swarm: 1, pieceSize
    })
    assert.equal(ft.acceptFile(offerId), true)
    await done.promise

    const haveLines = sent.filter(e => e.peer === 'other' && (e.msg.type === 'file-swarm-have' || e.msg.type === 'file-swarm-bitfield'))
    assert.ok(haveLines.length >= 2 && haveLines.length <= 4, `expected 2-4 coalesced announcements for 16 pieces, got ${haveLines.length}`)
    assert.ok(haveLines.some(e => e.msg.type === 'file-swarm-bitfield'), 'coalesced update uses file-swarm-bitfield')
})
