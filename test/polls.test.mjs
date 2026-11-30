// Room polls: unit tests for src/network/polls.mjs using fake-clock.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createClock } from './helpers/fake-clock.mjs'
import {
    createPolls,
    parsePollCommand,
    parsePollLine,
    POLL_RESULT_MS
} from '../src/network/polls.mjs'

const ID1 = '11111111-1111-4111-8111-111111111111'
const ID2 = '22222222-2222-4222-8222-222222222222'

function make(selfId = 'me', { peers = ['a', 'b', 'c'], allow, ids = [ID1, ID2] } = {}) {
    const clock = createClock()
    const sent = []
    const views = []
    const queue = [...ids]
    const p = createPolls({
        selfId,
        peers: () => peers,
        allow,
        send: (peerId, line) => { sent.push({ to: peerId, line }); return true },
        broadcast: line => { sent.push({ to: '*', line }); return peers.length },
        changed: v => views.push(v),
        newId: () => queue.shift(),
        now: clock.now,
        setTimer: clock.setTimeout,
        clearTimer: clock.clearTimeout
    })
    return { p, clock, sent, views, last: () => views.at(-1) }
}

const openMsg = (id, question = 'Lunch?', options = ['Pizza', 'Tacos']) => ({
    type: 'poll', v: 1, op: 'open', id, question, options
})
const voteMsg = (id, option) => ({ type: 'poll', v: 1, op: 'vote', id, option })
const closeMsg = id => ({ type: 'poll', v: 1, op: 'close', id })

test('polls: parsePollCommand parses /poll Question | Option 1 | Option 2 up to 6 options', () => {
    assert.equal(parsePollCommand('hello world'), null)
    assert.equal(parsePollCommand('/ready now'), null)

    assert.deepEqual(parsePollCommand('/poll Lunch? | Pizza | Tacos'), {
        question: 'Lunch?',
        options: ['Pizza', 'Tacos']
    })

    assert.deepEqual(parsePollCommand('/POLL  Best day? | Mon | Tue | Wed | Thu | Fri | Sat '), {
        question: 'Best day?',
        options: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
    })

    // Fewer than 2 options or more than 6 options are rejected.
    assert.ok(parsePollCommand('/poll')?.error)
    assert.ok(parsePollCommand('/poll Lunch? | Pizza')?.error)
    assert.ok(parsePollCommand('/poll Q | 1 | 2 | 3 | 4 | 5 | 6 | 7')?.error)
    // Empty question or empty option is rejected.
    assert.ok(parsePollCommand('/poll  | A | B')?.error)
    assert.ok(parsePollCommand('/poll Q | A | ')?.error)
})

test('polls: option bounds are enforced on open and parsePollLine (2 to 6 options)', () => {
    const { p } = make()
    assert.throws(() => p.open('Q?', ['Only one']), TypeError)
    assert.throws(() => p.open('Q?', ['1', '2', '3', '4', '5', '6', '7']), TypeError)
    assert.throws(() => p.open('', ['A', 'B']), TypeError)
    assert.throws(() => p.open('Q?', ['A', '']), TypeError)

    assert.equal(parsePollLine(openMsg(ID1, 'Q?', ['One'])), null)
    assert.equal(parsePollLine(openMsg(ID1, 'Q?', ['1', '2', '3', '4', '5', '6', '7'])), null)
    assert.ok(parsePollLine(openMsg(ID1, 'Q?', ['A', 'B'])))
    assert.ok(parsePollLine(openMsg(ID1, 'Q?', ['1', '2', '3', '4', '5', '6'])))
})

test('polls: single-choice vote per peerId and revoting moves the vote', () => {
    const { p, sent, last } = make()
    p.handle('a', openMsg(ID1, 'Game?', ['CS2', 'Valorant', 'Rocket League']))

    p.handle('b', voteMsg(ID1, 0))
    p.handle('c', voteMsg(ID1, 1))
    p.vote(ID1, 2)
    assert.deepEqual(last().polls[0].votes, { b: 0, c: 1, me: 2 })
    assert.deepEqual(last().polls[0].counts, [1, 1, 1])

    // Revoting moves the vote from the old option to the new option.
    p.handle('b', voteMsg(ID1, 2))
    p.vote(ID1, 0)
    assert.deepEqual(last().polls[0].votes, { b: 2, c: 1, me: 0 })
    assert.deepEqual(last().polls[0].counts, [1, 1, 1])
    assert.deepEqual(sent.at(-1), { to: '*', line: { type: 'poll', v: 1, op: 'vote', id: ID1, option: 0 } })

    // Out-of-range option index is rejected locally and ignored from peers.
    assert.throws(() => p.vote(ID1, 3), TypeError)
    assert.throws(() => p.vote(ID1, -1), TypeError)
    p.handle('c', voteMsg(ID1, 5))
    assert.deepEqual(last().polls[0].votes, { b: 2, c: 1, me: 0 })
})

test('polls: close is creator-only and closed polls expire after result timeout', () => {
    const { p, clock, sent, last } = make()
    // Peer 'a' opens a poll; 'me' cannot close it and peer 'b' cannot close it.
    p.handle('a', openMsg(ID1, 'Movie?', ['A', 'B']))
    assert.throws(() => p.close(ID1), /no open poll/)
    p.handle('b', closeMsg(ID1))
    assert.equal(last().polls[0].open, true)

    // Creator 'a' can close it.
    p.handle('a', closeMsg(ID1))
    assert.equal(last().polls[0].open, false)

    // Own poll can be closed by 'me', then expires after POLL_RESULT_MS.
    p.open('Snack?', ['Chips', 'Fruit'])
    const own = last().polls.find(x => x.mine)
    assert.equal(own?.open, true)
    p.close(own.id)
    assert.deepEqual(sent.at(-1), { to: '*', line: { type: 'poll', v: 1, op: 'close', id: own.id } })
    assert.equal(last().polls.find(x => x.mine)?.open, false)
    assert.throws(() => p.vote(own.id, 0), /not open/)

    clock.advance(POLL_RESULT_MS)
    assert.equal(last().polls.length, 0)
})
