import { test } from 'node:test'
import assert from 'node:assert/strict'
import { roomRateLimit, peerFailureLimit } from '../src/network/room-rate-limit.mjs'

test('roomRateLimit enforces perPeer and perRoom caps and resets after periodMs', () => {
    const realNow = Date.now
    let now = 10000
    Date.now = () => now
    try {
        const allow = roomRateLimit(2, 3, 1000)
        assert.equal(allow('p1'), true)
        assert.equal(allow('p1'), true)
        assert.equal(allow('p1'), false, 'p1 hits perPeer limit of 2')
        assert.equal(allow('p2'), true)
        assert.equal(allow('p2'), false, 'room hits perRoom limit of 3')
        assert.equal(allow('p3'), false, 'new peer blocked by perRoom limit')

        now += 999
        assert.equal(allow('p3'), false, 'still inside periodMs window')

        now += 1
        assert.equal(allow('p1'), true, 'window reset restores perPeer budget')
        assert.equal(allow('p2'), true, 'window reset restores perRoom budget')
        assert.equal(allow('p3'), true)
        assert.equal(allow('p3'), false, 'perRoom limit applies again in new window')
    } finally {
        Date.now = realNow
    }
})

test('roomRateLimit resets safely on backwards clock jump and handles zero limits', () => {
    const realNow = Date.now
    let now = 50000
    Date.now = () => now
    try {
        const allow = roomRateLimit(1, 2, 1000)
        assert.equal(allow('p1'), true)
        assert.equal(allow('p1'), false)

        now = 40000
        assert.equal(allow('p1'), true, 'clock jump backwards resets window')

        const zeroPeer = roomRateLimit(0, 5, 1000)
        assert.equal(zeroPeer('p1'), false)

        const zeroRoom = roomRateLimit(5, 0, 1000)
        assert.equal(zeroRoom('p1'), false)
    } finally {
        Date.now = realNow
    }
})

test('peerFailureLimit tracks failures per peer without counting allowed() checks', () => {
    const realNow = Date.now
    let now = 20000
    Date.now = () => now
    try {
        const lim = peerFailureLimit(2, 1000)
        for (let i = 0; i < 10; i++) assert.equal(lim.allowed('p1'), true)
        lim.failed('p1')
        assert.equal(lim.allowed('p1'), true)
        lim.failed('p1')
        assert.equal(lim.allowed('p1'), false, 'p1 blocked after 2 failures')
        assert.equal(lim.allowed('p2'), true, 'p2 unaffected by p1 failures')

        now += 1000
        assert.equal(lim.allowed('p1'), true, 'window expiry clears failures')

        lim.failed('p1')
        lim.failed('p1')
        assert.equal(lim.allowed('p1'), false)
        now = 1000
        assert.equal(lim.allowed('p1'), true, 'backwards clock jump resets failures')
    } finally {
        Date.now = realNow
    }
})
