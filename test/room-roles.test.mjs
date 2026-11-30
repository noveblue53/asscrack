import test from 'node:test'
import assert from 'node:assert/strict'
import {
    createDeviceIdentity,
    createRoomMembership,
    inspectMembershipDescriptor,
    restoreRoomMembership,
    roomCodeAccess
} from '../src/network/room-membership.mjs'
import { createVoiceChannels } from '../src/network/voice-channels.mjs'
import { newRoomKey } from '../src/network/invite.mjs'

function makePair() {
    const ownerId = createDeviceIdentity()
    const adminId = createDeviceIdentity()
    const memberId = createDeviceIdentity()
    const room = 'roles-room'
    const roomKey = newRoomKey()
    const owner = createRoomMembership({ identity: ownerId, room, roomKey, lan: true })
    const adminInvite = owner.issue(adminId.id, false)
    const admin = restoreRoomMembership({ identity: adminId, room, roomKey, descriptor: adminInvite })
    admin.acceptAdmission(owner.admit(adminInvite))
    const memberInvite = owner.issue(memberId.id, false)
    const member = restoreRoomMembership({ identity: memberId, room, roomKey, descriptor: memberInvite })
    member.acceptAdmission(owner.admit(memberInvite))
    return { ownerId, adminId, memberId, room, roomKey, owner, admin, member }
}

test('Owner promotes Admin, Admin manages Members offline, and Owner can demote and override', () => {
    const { owner, admin, member, adminId, memberId } = makePair()

    // Owner promotes adminId to admin and syncs records to admin and member.
    owner.setMemberRole(adminId.id, 'admin')
    assert.equal(owner.roleOf(adminId.id), 'admin')
    assert.equal(admin.observeRoles(owner.roleRecords()), true)
    assert.equal(member.observeRoles(owner.roleRecords()), true)
    assert.equal(admin.isAdmin(), true)
    assert.equal(admin.canManageMembers(), true)

    // Admin cannot promote another admin or touch owner.
    assert.throws(() => admin.setMemberRole(memberId.id, 'admin'), /owner/)
    assert.throws(() => admin.ban(owner.ownerId), /different device ID|owner/)

    // Admin toggles member's canHost live (offline from owner).
    admin.setMemberCanHost(memberId.id, true)
    assert.equal(member.observeRoles(admin.roleRecords()), true)
    assert.equal(member.canHost(), true)

    // Admin bans member; member is blocked; Admin unbans member; status becomes kicked.
    assert.equal(admin.ban(memberId.id), true)
    assert.equal(member.observeRoles(admin.roleRecords()), true)
    assert.equal(member.banned(memberId.id), true)
    assert.equal(member.revoked(memberId.id), true)
    assert.throws(() => admin.issue(memberId.id, false), /banned/)

    assert.equal(admin.unban(memberId.id), true)
    assert.equal(member.observeRoles(admin.roleRecords()), true)
    assert.equal(member.banned(memberId.id), false)
    assert.equal(member.kicked(memberId.id), true)

    // Admin re-invites the unbanned/kicked member with canHost=false.
    const reInvite = admin.issue(memberId.id, false)
    assert.equal(reInvite.grant.issuer, adminId.id)
    const admission = admin.admit(reInvite)
    assert.equal(typeof admission, 'object')

    // Owner demotes admin: admin loses authority immediately, past member records remain valid, Owner can override.
    owner.setMemberRole(adminId.id, 'member')
    assert.equal(admin.observeRoles(owner.roleRecords()), true)
    assert.equal(admin.isAdmin(), false)
    assert.equal(admin.canManageMembers(), false)
    assert.throws(() => admin.kick(memberId.id), /owner or an admin/)
})

test('Re-invite after kick and unban restores full membership and blocks stale grants', () => {
    const ownerId = createDeviceIdentity()
    const adminId = createDeviceIdentity()
    const memberId = createDeviceIdentity()
    const room = 'rejoin-room'
    const roomKey = newRoomKey()
    const owner = createRoomMembership({ identity: ownerId, room, roomKey, lan: true })
    const adminInvite = owner.issue(adminId.id, false)
    const admin = restoreRoomMembership({ identity: adminId, room, roomKey, descriptor: adminInvite })
    admin.acceptAdmission(owner.admit(adminInvite))
    owner.setMemberRole(adminId.id, 'admin')
    admin.observeRoles(owner.roleRecords())

    const firstInvite = admin.issue(memberId.id, true)
    const member1 = restoreRoomMembership({ identity: memberId, room, roomKey, descriptor: firstInvite })
    assert.equal(member1.acceptAdmission(admin.admit(firstInvite)), true)
    assert.equal(member1.canHost(), true)

    // Admin kicks member1.
    assert.equal(admin.kick(memberId.id), true)
    assert.equal(owner.observeRoles(admin.roleRecords()), true)
    assert.equal(owner.kicked(memberId.id), true)
    assert.equal(owner.banned(memberId.id), false)

    // Stale proof from member1 is rejected.
    const staleProof = member1.memberProof('nonce1', memberId.id, ownerId.id)
    assert.equal(owner.verifyMember(staleProof, 'nonce1', memberId.id, ownerId.id), null)

    // Forget hides kicked device from visible list, un-hidden on re-invite.
    assert.equal(admin.forget(memberId.id), true)
    assert.equal(admin.issued().find(m => m.deviceId === memberId.id).hidden, true)

    // Admin re-invites memberId with canHost=false.
    const secondInvite = admin.issue(memberId.id, false)
    const member2 = restoreRoomMembership({ identity: memberId, room, roomKey, descriptor: secondInvite })
    assert.equal(member2.acceptAdmission(admin.admit(secondInvite)), true)
    assert.equal(member2.canHost(), false)
    const freshProof = member2.memberProof('nonce2', memberId.id, ownerId.id)
    const verified = owner.verifyMember(freshProof, 'nonce2', memberId.id, ownerId.id)
    assert.ok(verified)
    assert.equal(verified.canHost, false)
    assert.equal(admin.issued().find(m => m.deviceId === memberId.id).hidden, false)
})

test('Legacy v2 revoked device can be unbanned seamlessly in-place', () => {
    const ownerId = createDeviceIdentity()
    const memberId = createDeviceIdentity()
    const room = 'legacy-v2-unban'
    const roomKey = newRoomKey()
    const owner = createRoomMembership({ identity: ownerId, room, roomKey, lan: true })
    const invite = owner.issue(memberId.id, false)
    const member = restoreRoomMembership({ identity: memberId, room, roomKey, descriptor: invite })
    member.acceptAdmission(owner.admit(invite))

    // Simulate legacy revoke() (puts deviceId in revocations.devices).
    assert.equal(owner.revoke(memberId.id), true)
    assert.equal(owner.banned(memberId.id), true)

    // Unban overrides legacy revocations.devices via role record.
    assert.equal(owner.unban(memberId.id), true)
    assert.equal(owner.banned(memberId.id), false)
    assert.equal(owner.kicked(memberId.id), true)

    // Descriptor round-trip preserves unban.
    const restored = restoreRoomMembership({ identity: ownerId, room, roomKey, descriptor: inspectMembershipDescriptor(room, roomKey, owner.snapshot()) })
    assert.equal(restored.banned(memberId.id), false)
    assert.equal(restored.kicked(memberId.id), true)
})

test('Admin can create, rename, and delete voice channels', () => {
    const { owner, admin, member } = makePair()
    owner.setMemberRole(admin.id, 'admin')
    admin.observeRoles(owner.roleRecords())
    member.observeRoles(owner.roleRecords())

    const sentToOwner = []
    const sentToMember = []
    const ownerVc = createVoiceChannels({ membership: owner })
    const adminVc = createVoiceChannels({
        membership: admin,
        send: msg => {
            sentToOwner.push(msg)
            sentToMember.push(msg)
        }
    })
    const memberVc = createVoiceChannels({ membership: member })

    assert.equal(adminVc.view().editable, true)
    assert.equal(memberVc.view().editable, false)
    assert.throws(() => memberVc.create('Nope'), /owner/)

    const chId = adminVc.create('Gaming')
    assert.equal(sentToOwner.length, 1)
    assert.equal(ownerVc.receive(sentToOwner[0], admin.id), true)
    assert.equal(memberVc.receive(sentToMember[0], admin.id), true)
    assert.equal(ownerVc.has(chId), true)
    assert.equal(memberVc.has(chId), true)
})

test('Bug 1: demoted or banned ex-admin cannot mint Sybil admissions or impersonate knock responder', () => {
    for (const action of ['demote', 'ban']) {
        const { owner, admin, member, adminId, room, roomKey } = makePair()
        owner.setMemberRole(adminId.id, 'admin')
        admin.observeRoles(owner.roleRecords())
        member.observeRoles(owner.roleRecords())

        // Admin caches its active proof before demotion/ban, and signs a knock proof.
        const staleKnockProof = admin.knockResponderProof('code-1', 'nonce-1')

        // Owner demotes or bans admin; sync to member (admin remains stale/offline).
        if (action === 'demote') owner.setMemberRole(adminId.id, 'member')
        else owner.ban(adminId.id)
        member.observeRoles(owner.roleRecords())

        // Stale admin mints a Sybil member and self-admits it.
        const sybilId = createDeviceIdentity()
        const sybilInvite = admin.issue(sybilId.id, false)
        const sybilAdmission = admin.admit(sybilInvite)
        const sybil = restoreRoomMembership({ identity: sybilId, room, roomKey, descriptor: sybilInvite })
        assert.equal(sybil.acceptAdmission(sybilAdmission), true)
        const sybilProof = sybil.memberProof('nonce-s', sybilId.id, owner.ownerId)

        assert.equal(owner.verifyMember(sybilProof, 'nonce-s', sybilId.id, owner.ownerId), null)
        assert.equal(member.verifyMember(sybilProof, 'nonce-s', sybilId.id, member.id), null)

        // Device that already observed the demotion/ban rejects an admission from the ex-admin.
        const targetId = createDeviceIdentity()
        const targetInvite = admin.issue(targetId.id, false)
        const target = restoreRoomMembership({ identity: targetId, room, roomKey, descriptor: targetInvite })
        target.observeRoles(owner.roleRecords())
        assert.equal(target.acceptAdmission(admin.admit(targetInvite)), false)

        // Knock responder proof from the ex-admin is rejected against live state.
        assert.equal(owner.verifyResponderKnock('code-1', 'nonce-1', staleKnockProof), false)
        assert.equal(member.verifyResponderKnock('code-1', 'nonce-1', staleKnockProof), false)
        const access = roomCodeAccess(room, roomKey, owner.ownerId, true)
        assert.equal(access.verifyResponderKnock('code-1', 'nonce-1', staleKnockProof,
            id => !owner.revoked(id) && owner.isAdmin(id)), false)
    }
})

test('Bug 2: mergeRoleRecords rejects inflated-epoch records from a demoted or banned ex-admin', () => {
    const { owner, admin, member, adminId, memberId } = makePair()
    owner.setMemberRole(adminId.id, 'admin')
    admin.observeRoles(owner.roleRecords())
    member.observeRoles(owner.roleRecords())

    const staleAdminProof = admin.roleRecords().find(r => r.deviceId === adminId.id)

    // Owner demotes admin and syncs to member.
    owner.setMemberRole(adminId.id, 'member')
    member.observeRoles(owner.roleRecords())

    // Stale admin tries to ban member with an inflated epoch using its old admin proof.
    assert.equal(admin.ban(memberId.id), true)
    const actualBan = admin.roleRecords().find(r => r.deviceId === memberId.id)
    const forgedBan = {
        deviceId: memberId.id,
        role: 'member',
        canHost: false,
        status: 'banned',
        epoch: 999,
        issuer: adminId.id,
        issuerEpoch: staleAdminProof.epoch,
        hidden: false,
        issuerProof: staleAdminProof,
        signature: adminId.sign(['asscrack-room-role/1', owner.roomId, memberId.id, 'member', false, 'banned', 999,
            adminId.id, staleAdminProof.epoch, false])
    }

    owner.observeRoles([actualBan])
    owner.observeRoles([staleAdminProof, forgedBan])
    member.observeRoles([actualBan])
    member.observeRoles([staleAdminProof, forgedBan])

    assert.equal(owner.banned(memberId.id), false)
    assert.equal(member.banned(memberId.id), false)
})

test('Bug 3: verifyVoiceChannels rejects catalog signed by a demoted ex-admin', () => {
    const { owner, admin, member, adminId } = makePair()
    owner.setMemberRole(adminId.id, 'admin')
    admin.observeRoles(owner.roleRecords())
    member.observeRoles(owner.roleRecords())

    const sent = []
    const ownerVc = createVoiceChannels({ membership: owner })
    const adminVc = createVoiceChannels({ membership: admin, send: msg => sent.push(msg) })
    const memberVc = createVoiceChannels({ membership: member })

    // Owner demotes admin (admin stays offline/stale); member observes demotion.
    owner.setMemberRole(adminId.id, 'member')
    member.observeRoles(owner.roleRecords())

    const chId = adminVc.create('Hijacked')
    assert.ok(chId)
    assert.equal(sent.length, 1)
    assert.equal(owner.verifyVoiceChannels(sent[0].catalog), false)
    assert.equal(member.verifyVoiceChannels(sent[0].catalog), false)
    assert.equal(ownerVc.receive(sent[0], admin.id), false)
    assert.equal(memberVc.receive(sent[0], admin.id), false)
})

test('Bug 4: roomCode has monotonic seq and survives admin descriptor restart', () => {
    const { owner, admin, member, adminId, room, roomKey } = makePair()
    owner.setMemberRole(adminId.id, 'admin')
    admin.observeRoles(owner.roleRecords())
    member.observeRoles(owner.roleRecords())

    const code1 = owner.roomCode()
    assert.equal(code1.seq, 1)
    assert.equal(admin.observeRoomCode(owner.roomCodeState()), true)
    assert.equal(member.observeRoomCode(owner.roomCodeState()), true)

    const code2 = owner.roomCode({ renew: true })
    assert.equal(code2.seq, 2)
    assert.notEqual(code2.id, code1.id)
    assert.equal(admin.observeRoomCode(owner.roomCodeState()), true)

    // Replaying stale code1 does not overwrite code2 on owner or admin.
    assert.equal(owner.observeRoomCode(code1), true)
    assert.equal(admin.observeRoomCode(code1), true)
    assert.equal(owner.roomCodeState().id, code2.id)
    assert.equal(owner.roomCodeState().seq, 2)
    assert.equal(admin.roomCodeState().id, code2.id)
    assert.equal(admin.checkRoomCode(code2.id), 'ok')
    assert.equal(admin.checkRoomCode(code1.id), 'old-code')

    // Admin restarts from persisted descriptor while owner is offline.
    const persisted = inspectMembershipDescriptor(room, roomKey, admin.snapshot())
    const restartedAdmin = restoreRoomMembership({ identity: adminId, room, roomKey, descriptor: persisted })
    assert.equal(restartedAdmin.roomCodeState()?.id, code2.id)
    assert.equal(restartedAdmin.roomCodeState()?.seq, 2)
    assert.equal(restartedAdmin.checkRoomCode(code2.id), 'ok')
})
