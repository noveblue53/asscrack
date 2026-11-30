// Room polls: session-only live polls for the room ("/poll Question | Option 1 | Option 2").
// Wire lines: { type: 'poll', v: 1, op: 'open' | 'vote' | 'close', id, question?, options?, option? }.
// The voter of a 'vote' line and the creator of an 'open' or 'close' line is the peer of the session.
import { displayText } from './text-safety.mjs'

export const POLL_QUESTION_MAX = 120
export const POLL_OPTION_MAX = 80
export const POLL_OPTIONS_MIN = 2
export const POLL_OPTIONS_MAX = 6
export const POLL_RESULT_MS = 10000
export const POLL_GRACE_MS = 10000
export const POLL_PENDING_MS = 30000

const PENDING_MAX = 256
const CLOSED_MAX = 20000
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const CONTROL = new RegExp('[\u0000-\u001f\u007f-\u009f' + String.fromCharCode(0x2028, 0x2029) + ']', 'u')
const POLL_COMMAND = /^\/poll(?:\s+([\s\S]*))?$/i

/** Normalize and validate a single-line poll question or option text. Returns null when invalid or empty. */
export function pollText(text, max = POLL_QUESTION_MAX) {
    if (typeof text !== 'string' || text.length > max * 4) return null
    const trimmed = displayText(text).trim()
    if (!trimmed || [...trimmed].length > max || CONTROL.test(trimmed)) return null
    return trimmed
}

/** Validate a poll question and 2 to 6 option strings. Returns { question, options } or { error }. */
export function validatePollSpec(question, options) {
    const q = pollText(question, POLL_QUESTION_MAX)
    if (!q) return { error: `Poll question must be 1 to ${POLL_QUESTION_MAX} characters on one line.` }
    if (!Array.isArray(options) || options.length < POLL_OPTIONS_MIN || options.length > POLL_OPTIONS_MAX) {
        return { error: `A poll must have ${POLL_OPTIONS_MIN} to ${POLL_OPTIONS_MAX} options.` }
    }
    const clean = []
    for (const raw of options) {
        const opt = pollText(raw, POLL_OPTION_MAX)
        if (!opt) return { error: `Each option must be 1 to ${POLL_OPTION_MAX} characters on one line.` }
        clean.push(opt)
    }
    return { question: q, options: clean }
}

/** Parse `/poll Question | Option 1 | Option 2`. Returns null if not `/poll`, or { question, options } / { error }. */
export function parsePollCommand(input) {
    const match = POLL_COMMAND.exec(String(input ?? '').trim())
    if (!match) return null
    const body = (match[1] ?? '').trim()
    if (!body) return { error: 'Usage: /poll Question | Option 1 | Option 2' }
    const parts = body.split('|').map(s => s.trim())
    if (parts.length < 1 + POLL_OPTIONS_MIN) {
        return { error: `Usage: /poll Question | Option 1 | Option 2 (${POLL_OPTIONS_MIN}-${POLL_OPTIONS_MAX} options)` }
    }
    return validatePollSpec(parts[0], parts.slice(1))
}

/** Validate an incoming poll protocol line. Returns { op, id, ... } or null. */
export function parsePollLine(m) {
    if (!m || m.type !== 'poll' || m.v !== 1 || typeof m.id !== 'string' || !UUID.test(m.id)) return null
    const id = m.id.toLowerCase()
    if (m.op === 'open') {
        const spec = validatePollSpec(m.question, m.options)
        return spec.error ? null : { op: 'open', id, question: spec.question, options: spec.options }
    }
    if (m.op === 'vote') {
        return Number.isInteger(m.option) && m.option >= 0 && m.option < POLL_OPTIONS_MAX
            ? { op: 'vote', id, option: m.option }
            : null
    }
    if (m.op === 'close') return { op: 'close', id }
    return null
}

/** Create the session-scoped room polls state machine. */
export function createPolls({ selfId, peers = () => [], send, broadcast, changed = () => {},
    allow = () => true, newId = () => globalThis.crypto.randomUUID(),
    now = () => Date.now(), setTimer = setTimeout, clearTimer = clearTimeout }) {
    const polls = new Map() // initiator peerId -> { id, from, question, options, open, votes: Map, openedAt, closedAt }
    const closed = new Set() // `${initiator}|${id}`
    const pending = new Map() // `${voter}|${id}` -> { voter, id, option, at }
    const resultTimers = new Map()
    const graceTimers = new Map()
    let lastClosedId = null
    let stopped = false

    const key = (from, id) => `${from}|${id}`
    const line = (op, id, extra = {}) => ({ type: 'poll', v: 1, op, id, ...extra })

    function view() {
        const list = [...polls.values()].map(p => {
            const counts = new Array(p.options.length).fill(0)
            for (const idx of p.votes.values()) {
                if (idx >= 0 && idx < counts.length) counts[idx] += 1
            }
            return {
                id: p.id, from: p.from, question: p.question, options: [...p.options],
                open: p.open, mine: p.from === selfId,
                votes: Object.fromEntries(p.votes), counts,
                openedAt: p.openedAt, closedAt: p.closedAt
            }
        })
        list.sort((a, b) => a.openedAt - b.openedAt)
        return { self: selfId, people: [selfId, ...peers().filter(p => p !== selfId)], polls: list }
    }

    const emit = () => { if (!stopped) changed(view()) }

    function markClosed(from, id) {
        closed.add(key(from, id))
        if (closed.size > CLOSED_MAX) closed.delete(closed.values().next().value)
    }

    function clearTimers(from) {
        clearTimer(resultTimers.get(from))
        resultTimers.delete(from)
        clearTimer(graceTimers.get(from))
        graceTimers.delete(from)
    }

    function drop(from) {
        const poll = polls.get(from)
        if (!poll) return false
        markClosed(from, poll.id)
        clearTimers(from)
        polls.delete(from)
        return true
    }

    function closePoll(poll) {
        poll.open = false
        poll.closedAt = now()
        markClosed(poll.from, poll.id)
        clearTimers(poll.from)
        resultTimers.set(poll.from, setTimer(() => {
            resultTimers.delete(poll.from)
            if (polls.get(poll.from) === poll) {
                polls.delete(poll.from)
                emit()
            }
        }, POLL_RESULT_MS))
    }

    function prunePending() {
        const limit = now() - POLL_PENDING_MS
        for (const [k, p] of pending) if (p.at < limit) pending.delete(k)
    }

    function startPoll(from, id, question, options) {
        drop(from)
        const poll = { id, from, question, options: [...options], open: true, votes: new Map(), openedAt: now(), closedAt: null }
        prunePending()
        for (const [k, p] of pending) {
            if (p.id === id) {
                if (p.option >= 0 && p.option < poll.options.length) poll.votes.set(p.voter, p.option)
                pending.delete(k)
            }
        }
        polls.set(from, poll)
        return poll
    }

    function graceTimer(from) {
        clearTimer(graceTimers.get(from))
        graceTimers.set(from, setTimer(() => {
            graceTimers.delete(from)
            if (polls.get(from)?.open && drop(from)) emit()
        }, POLL_GRACE_MS))
    }

    function findOpen(id) {
        for (const poll of polls.values()) if (poll.open && poll.id === id) return poll
        return null
    }

    function handle(peerId, control) {
        if (stopped || typeof peerId !== 'string' || peerId === selfId) return
        const m = parsePollLine(control)
        if (!m || !allow(peerId)) return
        if (m.op === 'open') {
            if (closed.has(key(peerId, m.id))) return
            const current = polls.get(peerId)
            if (current?.id === m.id) {
                clearTimer(graceTimers.get(peerId))
                graceTimers.delete(peerId)
                return
            }
            startPoll(peerId, m.id, m.question, m.options)
            emit()
        } else if (m.op === 'close') {
            // Creator-only: only the initiator (peerId) can close their own poll.
            const current = polls.get(peerId)
            if (current?.id === m.id && current.open) {
                closePoll(current)
                emit()
            } else if (current?.id !== m.id) markClosed(peerId, m.id)
        } else {
            const poll = findOpen(m.id)
            if (poll) {
                if (m.option >= poll.options.length || poll.votes.get(peerId) === m.option) return
                poll.votes.set(peerId, m.option)
                emit()
            } else if (![...polls.values()].some(p => p.id === m.id)) {
                prunePending()
                pending.set(key(peerId, m.id), { voter: peerId, id: m.id, option: m.option, at: now() })
                if (pending.size > PENDING_MAX) pending.delete(pending.keys().next().value)
            }
        }
    }

    function opened(peerId) {
        if (stopped) return
        const own = polls.get(selfId)
        if (own?.open) send(peerId, line('open', own.id, { question: own.question, options: own.options }))
        else if (lastClosedId) send(peerId, line('close', lastClosedId))
        for (const poll of polls.values()) {
            const option = poll.open ? poll.votes.get(selfId) : undefined
            if (option !== undefined) send(peerId, line('vote', poll.id, { option }))
        }
        if (polls.get(peerId)?.open) graceTimer(peerId)
        if (polls.size) emit()
    }

    function left(peerId, bye) {
        if (stopped) return
        let change = false
        for (const poll of polls.values()) if (poll.votes.delete(peerId)) change = true
        const poll = polls.get(peerId)
        if (poll?.open) {
            if (bye) change = drop(peerId) || change
            else graceTimer(peerId)
        }
        if (change || polls.size) emit()
    }

    function open(question, options) {
        if (stopped) throw new Error('The node is stopped')
        const spec = validatePollSpec(question, options)
        if (spec.error) throw new TypeError(spec.error)
        const id = String(newId()).toLowerCase()
        if (!UUID.test(id)) throw new Error('No poll ID')
        startPoll(selfId, id, spec.question, spec.options)
        broadcast(line('open', id, { question: spec.question, options: spec.options }))
        emit()
        return view()
    }

    function vote(id, optionIndex) {
        if (!Number.isInteger(optionIndex) || optionIndex < 0) {
            throw new TypeError('Poll option must be a valid option index')
        }
        const poll = typeof id === 'string' ? findOpen(id.toLowerCase()) : null
        if (!poll) throw new Error('This poll is not open')
        if (optionIndex >= poll.options.length) {
            throw new TypeError('Poll option is out of range')
        }
        if (poll.votes.get(selfId) !== optionIndex) {
            poll.votes.set(selfId, optionIndex)
            broadcast(line('vote', poll.id, { option: optionIndex }))
            emit()
        }
        return view()
    }

    function close(id) {
        const poll = polls.get(selfId)
        if (!poll || !poll.open || (id !== undefined && poll.id !== String(id).toLowerCase())) {
            throw new Error('You have no open poll')
        }
        closePoll(poll)
        lastClosedId = poll.id
        broadcast(line('close', poll.id))
        emit()
        return view()
    }

    function reset() {
        for (const from of new Set([...polls.keys(), ...resultTimers.keys(), ...graceTimers.keys()])) clearTimers(from)
        for (const poll of polls.values()) markClosed(poll.from, poll.id)
        polls.clear()
        pending.clear()
        emit()
    }

    function stop() {
        reset()
        stopped = true
    }

    return { handle, opened, left, open, vote, close, state: view, reset, stop }
}
