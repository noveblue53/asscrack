// The session between two members after the first admission of the second member (protected rooms). Before the
// 'room-admitted' line of the owner, the new member refuses the proof of each other member, and each other member
// refuses the device proof of the new member. The new member must dial these members again after its admission.
// Real libp2p nodes on 127.0.0.1: these are 127.0.0.1 results, not LAN results and not internet results.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createAsscrackNode, keyedServiceTag } from '../src/network/node.mjs'
import { newRoomKey, readRoomCode } from '../src/network/invite.mjs'
import { createDeviceIdentity, createRoomMembership, restoreRoomMembership } from '../src/network/room-membership.mjs'
import { knockRoom } from '../src/network/knock-client.mjs'
import { checkAllowedInvite } from '../src/network/knock.mjs'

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

// An owner (Mira) and a room. mdns: discovery by mDNS (the LAN room of the app), else connect() only.
async function setup(t, { lan, mdns = false }) {
    const room = `Mesh room ${process.pid} ${Math.random()}`
    const roomKey = newRoomKey()
    const ownerMembership = createRoomMembership({ identity: createDeviceIdentity(), room, roomKey, lan })
    const nodes = new Set()
    t.after(() => Promise.allSettled([...nodes].map(node => node.stop())))
    const refused = []
    const start = async (membership, name, options = {}) => {
        const node = await createAsscrackNode({ room, roomKey, membership, name, listen: ['/ip4/127.0.0.1/tcp/0'], ...timing,
            discovery: mdns, ...(mdns ? { discoveryInterval: 500 } : {}), fullNode: false, allowPrivateFullNode: true,
            knock: true, ...options })
        node.events.on('session-refused', ({ cause }) => refused.push(`${name}: ${cause}`))
        nodes.add(node)
        return node
    }
    const owner = await start(ownerMembership, 'Mira')
    // A new device with a device invite of the owner (no admission yet).
    const member = (name, options = {}) => {
        const identity = createDeviceIdentity()
        return start(restoreRoomMembership({ identity, room, roomKey, descriptor: ownerMembership.issue(identity.id, options.fullNode === true) }),
            name, options)
    }
    // A new device that knocks with the room code; the owner selects Allow.
    const knocker = async name => {
        const parsed = readRoomCode(owner.roomCode().code)
        const allow = ({ added }) => { if (added) setImmediate(() => owner.answerKnock(added.id, true)) }
        owner.events.on('knocks', allow)
        const identity = createDeviceIdentity()
        let outcome
        try {
            outcome = await knockRoom({ code: parsed, identity, name, serviceTag: mdns ? keyedServiceTag(room, roomKey) : null })
        } finally {
            owner.events.off('knocks', allow)
        }
        assert.equal(outcome.result, 'allowed')
        const invite = checkAllowedInvite(parsed, identity, outcome.invite)
        return start(restoreRoomMembership({ identity, room, roomKey, descriptor: invite.membership }), name)
    }
    return { owner, member, knocker, refused }
}

// Each node has a session with each other node, and a chat line of each node reaches each other node.
async function assertMesh(nodes, refused) {
    for (const node of nodes) {
        await waitFor(() => node.memberState().admitted, `${node.name} is admitted`)
    }
    for (const a of nodes) {
        for (const b of nodes) {
            if (a === b) continue
            await waitFor(() => a.peers().includes(b.peerId), `${a.name} has a session with ${b.name} (refused: ${refused.join('; ') || 'none'})`)
        }
    }
    for (const sender of nodes) {
        const text = `line from ${sender.name}`
        const heard = nodes.filter(node => node !== sender).map(node => new Promise(resolve => {
            const on = message => { if (message.text === text) { node.events.off('message', on); resolve() } }
            node.events.on('message', on)
        }))
        assert.equal(sender.send(text), nodes.length - 1, `${sender.name} sends to each other member`)
        await Promise.race([Promise.all(heard), delay(5000).then(() => assert.fail(`each member gets the line of ${sender.name}`))])
    }
}

const named = (node, name) => Object.assign(node, { name })

test('127.0.0.1 LAN room: a new member that meets a member before the owner gets a session with that member after its admission', { timeout: 60000 }, async t => {
    const { owner, member, refused } = await setup(t, { lan: true })
    const jonas = named(await member('Jonas'), 'Jonas')
    await jonas.connect(localAddress(owner))
    await waitFor(() => jonas.memberState().admitted && jonas.peers().includes(owner.peerId), 'Jonas is admitted')
    const priya = named(await member('Priya'), 'Priya')
    // Priya meets Jonas first: both sides refuse the session, because Priya has no admission yet.
    await priya.connect(localAddress(jonas)).catch(() => {})
    await waitFor(() => refused.length > 0, 'the session of Priya and Jonas is refused before the admission')
    assert.equal(priya.memberState().admitted, false)
    await priya.connect(localAddress(owner))
    await assertMesh([named(owner, 'Mira'), jonas, priya], refused)
})

test('127.0.0.1 LAN room: a new member that meets a member and the owner at the same time gets both sessions', { timeout: 60000 }, async t => {
    const { owner, member, refused } = await setup(t, { lan: true })
    const jonas = named(await member('Jonas'), 'Jonas')
    await jonas.connect(localAddress(owner))
    await waitFor(() => jonas.memberState().admitted && jonas.peers().includes(owner.peerId), 'Jonas is admitted')
    const priya = named(await member('Priya'), 'Priya')
    await Promise.allSettled([priya.connect(localAddress(jonas)), priya.connect(localAddress(owner))])
    await assertMesh([named(owner, 'Mira'), jonas, priya], refused)
})

test('127.0.0.1 internet room: a new member that meets a relaying member before the owner gets a session with it after its admission', { timeout: 60000 }, async t => {
    const { owner, member, refused } = await setup(t, { lan: false })
    const jonas = named(await member('Jonas', { fullNode: true }), 'Jonas')
    await jonas.connect(localAddress(owner))
    await waitFor(() => jonas.memberState().admitted && jonas.fullNode(), 'Jonas is admitted and a full node')
    const priya = named(await member('Priya'), 'Priya')
    await priya.connect(localAddress(jonas)).catch(() => {})
    await waitFor(() => refused.length > 0, 'the session of Priya and Jonas is refused before the admission')
    await priya.connect(localAddress(owner))
    await assertMesh([named(owner, 'Mira'), jonas, priya], refused)
})

// The path of the app in a LAN room: mDNS finds each node. The first and the second member join by a device invite or
// by a knock with the room code, in the two orders.
for (const order of [['invite', 'knock'], ['knock', 'invite']]) {
    test(`127.0.0.1 LAN room with mDNS: an owner and two members (${order.join(', then ')}) all get sessions and all chat lines`, { timeout: 90000 }, async t => {
        const { owner, member, knocker, refused } = await setup(t, { lan: true, mdns: true })
        const join = (how, name) => how === 'knock' ? knocker(name) : member(name)
        const jonas = named(await join(order[0], 'Jonas'), 'Jonas')
        await waitFor(() => jonas.memberState().admitted && jonas.peers().includes(owner.peerId), 'Jonas is admitted')
        const priya = named(await join(order[1], 'Priya'), 'Priya')
        await assertMesh([named(owner, 'Mira'), jonas, priya], refused)
    })
}

test('127.0.0.1 LAN room: stale reconnecting peer does not overwrite rotated roomCode and restarted admin answers knocks offline', { timeout: 60000 }, async t => {
    const room = `RoomCode seq ${process.pid} ${Math.random()}`
    const roomKey = newRoomKey()
    const ownerId = createDeviceIdentity()
    const adminId = createDeviceIdentity()
    const staleId = createDeviceIdentity()
    const ownerMembership = createRoomMembership({ identity: ownerId, room, roomKey, lan: true })
    const adminInvite = ownerMembership.issue(adminId.id, false)
    const staleInvite = ownerMembership.issue(staleId.id, false)

    const nodes = new Set()
    t.after(() => Promise.allSettled([...nodes].map(n => n.stop())))
    const start = async (membership, name) => {
        const n = await createAsscrackNode({
            room, roomKey, membership, name, listen: ['/ip4/127.0.0.1/tcp/0'], ...timing,
            discovery: false, fullNode: false, allowPrivateFullNode: true, knock: true
        })
        nodes.add(n)
        return n
    }

    const owner = await start(ownerMembership, 'Mira')
    const adminMembership = restoreRoomMembership({ identity: adminId, room, roomKey, descriptor: adminInvite })
    const admin = await start(adminMembership, 'Admin')
    await admin.connect(localAddress(owner))
    await waitFor(() => admin.memberState().admitted && admin.peers().includes(owner.peerId), 'Admin is admitted')
    ownerMembership.setMemberRole(adminId.id, 'admin')
    await waitFor(() => adminMembership.isAdmin(), 'Admin received promotion')

    const staleMembership = restoreRoomMembership({ identity: staleId, room, roomKey, descriptor: staleInvite })
    const stalePeer = await start(staleMembership, 'Stale')
    await stalePeer.connect(localAddress(owner))
    await waitFor(() => stalePeer.memberState().admitted && stalePeer.peers().includes(owner.peerId), 'Stale is admitted')

    // Owner generates code1 (seq 1) and syncs to connected peers.
    const code1 = owner.roomCode()
    const code1Id = readRoomCode(code1.code).codeId
    await waitFor(() => staleMembership.roomCodeState()?.id === code1Id, 'Stale cached code1')
    await waitFor(() => adminMembership.roomCodeState()?.id === code1Id, 'Admin cached code1')

    // Stale peer goes offline with cached code1.
    const staleSnapshot = staleMembership.snapshot()
    await stalePeer.stop()
    nodes.delete(stalePeer)

    // Owner rotates to code2 (seq 2) and syncs to admin.
    const code2 = owner.roomCode({ renew: true })
    const code2Id = readRoomCode(code2.code).codeId
    assert.notEqual(code2Id, code1Id)
    await waitFor(() => adminMembership.roomCodeState()?.id === code2Id, 'Admin received rotated code2')

    // Stale peer restarts from its cached snapshot (holding code1) and reconnects to owner.
    const staleRestartedMembership = restoreRoomMembership({ identity: staleId, room, roomKey, descriptor: staleSnapshot })
    const staleRestarted = await start(staleRestartedMembership, 'Stale2')
    await staleRestarted.connect(localAddress(owner))
    await waitFor(() => staleRestarted.peers().includes(owner.peerId), 'Stale2 reconnected')
    await waitFor(() => staleRestartedMembership.roomCodeState()?.id === code2Id, 'Stale2 updated to code2')
    assert.equal(ownerMembership.roomCodeState().id, code2Id)

    // Owner goes offline; admin restarts from persisted snapshot and answers a knock with code2.
    const adminSnapshot = adminMembership.snapshot()
    await owner.stop()
    nodes.delete(owner)
    await admin.stop()
    nodes.delete(admin)

    const restartedAdminMembership = restoreRoomMembership({ identity: adminId, room, roomKey, descriptor: adminSnapshot })
    const restartedAdmin = await start(restartedAdminMembership, 'Admin2')
    const parsedCode2 = readRoomCode(code2.code)
    // Point knock at restartedAdmin's address.
    parsedCode2.nodes = [{ id: restartedAdmin.peerId, addrs: [localAddress(restartedAdmin)] }]
    const allow = ({ added }) => { if (added) setImmediate(() => restartedAdmin.answerKnock(added.id, true)) }
    restartedAdmin.events.on('knocks', allow)
    const joinerId = createDeviceIdentity()
    let outcome
    try {
        outcome = await knockRoom({ code: parsedCode2, identity: joinerId, name: 'Joiner', serviceTag: null })
    } finally {
        restartedAdmin.events.off('knocks', allow)
    }
    assert.equal(outcome.result, 'allowed')
})

test('127.0.0.1: v2 roomCode is withheld from peers without roomCodeV2 capability', { timeout: 15000 }, async t => {
    const room = `RoomCode v1 compat ${process.pid} ${Math.random()}`
    const roomKey = newRoomKey()
    const ownerId = createDeviceIdentity()
    const legacyId = createDeviceIdentity()
    const modernId = createDeviceIdentity()
    const ownerMembership = createRoomMembership({ identity: ownerId, room, roomKey, lan: true })
    const legacyInvite = ownerMembership.issue(legacyId.id, false)
    const modernInvite = ownerMembership.issue(modernId.id, false)

    const nodes = new Set()
    t.after(() => Promise.allSettled([...nodes].map(n => n.stop())))
    const start = async (membership, name, options = {}) => {
        const n = await createAsscrackNode({
            room, roomKey, membership, name, listen: ['/ip4/127.0.0.1/tcp/0'], ...timing,
            discovery: false, fullNode: false, allowPrivateFullNode: true, knock: true, ...options
        })
        nodes.add(n)
        return n
    }

    const owner = await start(ownerMembership, 'Mira')
    owner.roomCode()

    const rawLegacyMembership = restoreRoomMembership({ identity: legacyId, room, roomKey, descriptor: legacyInvite })
    const legacyMembership = {
        ...rawLegacyMembership,
        observeRoomCode: rc => (rc && rc.seq !== undefined ? false : rawLegacyMembership.observeRoomCode(rc))
    }
    const legacyPeer = await start(legacyMembership, 'Legacy', { roomCodeV2: false })

    const modernMembership = restoreRoomMembership({ identity: modernId, room, roomKey, descriptor: modernInvite })
    const modernPeer = await start(modernMembership, 'Modern')

    let legacyLeftOwner = false
    legacyPeer.events.on('peer-left', ({ peerId }) => {
        if (peerId === owner.peerId) legacyLeftOwner = true
    })

    const received = []
    legacyPeer.events.on('message', msg => received.push(msg.text))

    await legacyPeer.connect(localAddress(owner))
    await modernPeer.connect(localAddress(owner))

    await waitFor(() => legacyPeer.memberState().admitted && legacyPeer.peers().includes(owner.peerId), 'Legacy connected to owner')
    await waitFor(() => modernPeer.memberState().admitted && modernPeer.peers().includes(owner.peerId), 'Modern connected to owner')

    const code2 = owner.roomCode({ renew: true })
    const code2Id = readRoomCode(code2.code).codeId
    await waitFor(() => modernMembership.roomCodeState()?.id === code2Id && modernMembership.roomCodeState()?.seq === 2, 'Modern received rotated v2 roomCode')

    owner.send('hello legacy')
    await waitFor(() => received.includes('hello legacy'), 'Legacy received chat message after roomCode renewal')
    assert.equal(legacyLeftOwner, false)
    assert.equal(legacyPeer.peers().includes(owner.peerId), true)
})
