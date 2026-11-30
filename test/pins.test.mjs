import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createPins, MAX_PINS_PER_CHANNEL } from '../src/network/pins.mjs'

function makeHarness({ roles = null } = {}) {
    let hostId = 'host'
    const nodes = new Map()
    const events = new Map()

    const queue = []
    let flushing = false
    function deliver(from, to, msg) {
        queue.push(() => nodes.get(to)?.handle(from, structuredClone(msg)))
        if (flushing) return
        flushing = true
        try {
            while (queue.length > 0) queue.shift()()
        } finally {
            flushing = false
        }
    }

    function addNode(id) {
        const list = []
        events.set(id, list)
        const canManage = peerId => {
            if (!roles) return true
            const role = roles.get(peerId)
            return role === 'owner' || role === 'admin'
        }
        const pins = createPins({
            selfId: id,
            host: () => hostId,
            canManage,
            send: (to, msg) => {
                if (!nodes.has(to)) return false
                deliver(id, to, msg)
                return true
            },
            broadcast: msg => {
                for (const peerId of nodes.keys()) {
                    if (peerId !== id) deliver(id, peerId, msg)
                }
            },
            changed: view => list.push(view)
        })
        nodes.set(id, pins)
        return pins
    }

    function connect(a, b) {
        flushing = true
        try {
            nodes.get(a).opened(b)
            nodes.get(b).opened(a)
        } finally {
            flushing = false
        }
        deliver(a, a, null) // flush queued hello packets
    }

    return {
        addNode,
        connect,
        setHost(id) {
            hostId = id
            for (const pins of nodes.values()) pins.changedHost()
        },
        events: id => events.get(id)
    }
}

test('pin and unpin sync per channel across host and peers', () => {
    const h = makeHarness()
    const host = h.addNode('host')
    const peerA = h.addNode('peerA')
    const peerB = h.addNode('peerB')
    h.connect('host', 'peerA')
    h.connect('host', 'peerB')

    host.pin({ id: 'm1', channelId: 'general', from: 'Alice', text: 'First pin', time: 1000 })
    peerA.pin({ id: 'm2', channelId: 'chan-2', from: 'Bob', text: 'Channel 2 pin', time: 2000 })

    assert.equal(host.view().channels.general.length, 1)
    assert.equal(peerB.view().channels.general.length, 1)
    assert.equal(peerB.view().channels.general[0].id, 'm1')
    assert.equal(peerB.view().channels['chan-2'].length, 1)
    assert.equal(peerB.view().channels['chan-2'][0].id, 'm2')

    // Late joiner receives current pins on session open.
    const late = h.addNode('late')
    h.connect('host', 'late')
    assert.equal(late.view().channels.general.length, 1)
    assert.equal(late.view().channels['chan-2'].length, 1)

    // Unpin from peerA syncs to host and peerB.
    peerA.unpin({ id: 'm1', channelId: 'general' })
    assert.equal(host.view().channels.general?.length ?? 0, 0)
    assert.equal(peerB.view().channels.general?.length ?? 0, 0)
    assert.equal(peerB.view().channels['chan-2'].length, 1)
})

test('pins are capped at 25 per channel independently', () => {
    assert.equal(MAX_PINS_PER_CHANNEL, 25)
    const h = makeHarness()
    const host = h.addNode('host')
    const peer = h.addNode('peer')
    h.connect('host', 'peer')

    for (let i = 1; i <= 25; i++) {
        host.pin({ id: `g-${i}`, channelId: 'general', from: 'Alice', text: `Pin ${i}`, time: i * 100 })
    }
    assert.equal(host.view().channels.general.length, 25)

    // 26th pin in general throws locally and is rejected over the wire from peer.
    assert.throws(() => {
        host.pin({ id: 'g-26', channelId: 'general', from: 'Alice', text: 'Overflow', time: 2600 })
    }, /25/)
    assert.throws(() => {
        peer.pin({ id: 'g-26', channelId: 'general', from: 'Bob', text: 'Overflow', time: 2600 })
    }, /25/)
    host.handle('peer', {
        type: 'pins',
        v: 1,
        op: 'pin',
        message: { id: 'g-27', channelId: 'general', from: 'Bob', text: 'Wire overflow', time: 2700 }
    })
    assert.equal(host.view().channels.general.length, 25)

    // Another channel still allows its own 25 pins.
    host.pin({ id: 'c2-1', channelId: 'chan-2', from: 'Alice', text: 'Other channel', time: 3000 })
    assert.equal(host.view().channels['chan-2'].length, 1)
})

test('protected room requires owner or admin to pin and unpin', () => {
    const roles = new Map([
        ['host', 'owner'],
        ['admin1', 'admin'],
        ['member1', 'member']
    ])
    const h = makeHarness({ roles })
    const host = h.addNode('host')
    const admin = h.addNode('admin1')
    const member = h.addNode('member1')
    h.connect('host', 'admin1')
    h.connect('host', 'member1')

    assert.equal(host.view().canPin, true)
    assert.equal(admin.view().canPin, true)
    assert.equal(member.view().canPin, false)

    // Admin can pin.
    admin.pin({ id: 'm1', channelId: 'general', from: 'Admin', text: 'Rule 1', time: 1000 })
    assert.equal(host.view().channels.general.length, 1)

    // Regular member cannot pin locally or via forged control packet.
    assert.throws(() => {
        member.pin({ id: 'm2', channelId: 'general', from: 'Member', text: 'Nope', time: 2000 })
    }, /owner|admin/i)
    host.handle('member1', {
        type: 'pins',
        v: 1,
        op: 'pin',
        message: { id: 'm2', channelId: 'general', from: 'Member', text: 'Forged', time: 2000 }
    })
    assert.equal(host.view().channels.general.length, 1)

    // Regular member cannot unpin locally or via forged control packet.
    assert.throws(() => {
        member.unpin({ id: 'm1', channelId: 'general' })
    }, /owner|admin/i)
    host.handle('member1', { type: 'pins', v: 1, op: 'unpin', id: 'm1', channelId: 'general' })
    assert.equal(host.view().channels.general.length, 1)

    // Owner can unpin.
    host.unpin({ id: 'm1', channelId: 'general' })
    assert.equal(host.view().channels.general?.length ?? 0, 0)
})
