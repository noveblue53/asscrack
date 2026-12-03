// Loopback 127.0.0.1 integration test for globally synced network map state (transferEdges and map-traffic).
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createAsscrackNode } from '../src/network/node.mjs'

const timing = { heartbeatInterval: 100, hostTimeout: 700, electionDelay: 350, redialInterval: 500 }

function localAddress(node) {
    return node.getMultiaddrs().find(value => value.startsWith('/ip4/127.0.0.1/tcp/') && !value.includes('/p2p-circuit'))
}

async function waitFor(predicate, description, ms = 10000) {
    const end = Date.now() + ms
    while (Date.now() < end) {
        if (predicate()) return
        await delay(20)
    }
    assert.fail(description)
}

test('3-node room syncs active file transfer edges and map-traffic across peers (127.0.0.1)', { timeout: 15000 }, async t => {
    const dir = mkdtempSync(join(tmpdir(), 'asscrack-map-sync-'))
    const nodes = []
    t.after(async () => {
        await Promise.allSettled(nodes.map(n => n.stop()))
        rmSync(dir, { recursive: true, force: true })
    })

    const room = `Map sync room ${process.pid} ${Math.random()}`
    const startNode = async name => {
        const downloadDir = join(dir, `dl-${name}`)
        mkdirSync(downloadDir, { recursive: true })
        const node = await createAsscrackNode({
            room,
            name,
            listen: ['/ip4/127.0.0.1/tcp/0'],
            discovery: false,
            fullNode: false,
            allowPrivateFullNode: true,
            downloadDir,
            ...timing
        })
        nodes.push(node)
        return node
    }

    const [nodeA, nodeB, nodeC] = await Promise.all([startNode('Alice'), startNode('Bob'), startNode('Carol')])
    await Promise.all([
        nodeB.connect(localAddress(nodeA)),
        nodeC.connect(localAddress(nodeA)),
        nodeC.connect(localAddress(nodeB))
    ])

    await waitFor(
        () => nodeA.peers().length === 2 && nodeB.peers().length === 2 && nodeC.peers().length === 2,
        'all 3 nodes connected in full mesh'
    )

    // 1. broadcastMapTraffic delivers valid map-traffic events and ignores invalid/rate-limited payloads.
    const receivedTraffic = []
    nodeC.events.on('map-traffic', data => receivedTraffic.push(data))
    assert.equal(nodeA.broadcastMapTraffic([{ kind: 'invalid', from: nodeA.peerId, to: nodeB.peerId, count: 1 }]), false)
    assert.equal(nodeA.broadcastMapTraffic([{ kind: 'voice', from: nodeA.peerId, to: nodeB.peerId, count: 12 }]), true)
    await waitFor(
        () => receivedTraffic.some(e => e.peerId === nodeA.peerId && e.edges[0]?.count === 12),
        'Carol receives map-traffic from Alice'
    )

    // Immediate second broadcast from Alice is rate-limited by Carol (< 200ms).
    nodeA.broadcastMapTraffic([{ kind: 'voice', from: nodeA.peerId, to: nodeB.peerId, count: 99 }])
    await delay(50)
    assert.equal(receivedTraffic.some(e => e.edges[0]?.count === 99), false)

    // 2. Active file transfer between Alice and Bob appears in Carol's topology().transferEdges and clears on completion.
    const filePath = join(dir, 'sample.bin')
    writeFileSync(filePath, Buffer.alloc(1024 * 1024, 7))

    let sawTransferOnCarol = false
    nodeC.events.on('topology', topo => {
        if (topo.transferEdges.some(e => e.from === nodeA.peerId && e.to === nodeB.peerId)) {
            sawTransferOnCarol = true
        }
    })

    const offerPromise = new Promise(resolve => {
        nodeB.events.on('file-offer', offer => {
            if (offer.peerId === nodeA.peerId) resolve(offer.offerId)
        })
    })
    const donePromise = new Promise((resolve, reject) => {
        nodeB.events.on('file-done', ev => {
            if (ev.peerId === nodeA.peerId) resolve(ev)
        })
        nodeB.events.on('file-failed', ev => reject(new Error(`file-failed on Bob: ${ev.reason}`)))
        nodeA.events.on('file-failed', ev => reject(new Error(`file-failed on Alice: ${ev.reason}`)))
    })

    await nodeA.offerFile(filePath, nodeB.peerId)
    const offerId = await offerPromise
    nodeB.acceptFile(offerId)
    await donePromise

    await waitFor(() => sawTransferOnCarol, 'Carol saw Alice -> Bob transfer edge in topology')
    await waitFor(
        () => !nodeC.topology().transferEdges.some(e => e.from === nodeA.peerId && e.to === nodeB.peerId),
        'Carol clears Alice -> Bob transfer edge after completion'
    )
})
