// Session-scoped P2P message reactions: { type: 'reaction', v: 1, msgId, emoji, on }.
import { displayText } from './text-safety.mjs'

export const REACTION_MAX_EMOJIS = 20
export const REACTION_EMOJI_MAX_LEN = 16
export const REACTION_MSG_ID_MAX_LEN = 128

const CONTROL = new RegExp('[\u0000-\u001f\u007f-\u009f' + String.fromCharCode(0x2028, 0x2029) + ']', 'u')

/** Validates and normalizes an emoji string (<= 16 chars, non-empty, no control characters). */
export function validEmoji(emoji) {
    if (typeof emoji !== 'string' || emoji.length === 0 || emoji.length > REACTION_EMOJI_MAX_LEN * 2) return null
    if (CONTROL.test(emoji)) return null
    const clean = displayText(emoji).trim()
    if (!clean || clean.length > REACTION_EMOJI_MAX_LEN || CONTROL.test(clean)) return null
    return clean
}

/** Validates a message ID string. */
export function validMsgId(msgId) {
    if (typeof msgId !== 'string') return null
    const clean = msgId.trim()
    if (!clean || clean.length > REACTION_MSG_ID_MAX_LEN || CONTROL.test(clean)) return null
    return clean
}

/** Parses an incoming reaction control line, returning null if invalid. */
export function parseReactionLine(m) {
    if (!m || m.type !== 'reaction' || m.v !== 1 || typeof m.on !== 'boolean') return null
    const msgId = validMsgId(m.msgId)
    const emoji = validEmoji(m.emoji)
    if (!msgId || !emoji) return null
    return { msgId, emoji, on: m.on }
}

/** Creates session-scoped reaction state with per-peer dedup and max-20 unique emoji cap per message. */
export function createReactions({ selfId, send = () => false, broadcast = () => 0, changed = () => {}, allow = () => true }) {
    // msgId -> Map(emoji -> Set(peerId))
    const messages = new Map()
    let stopped = false

    function snapshotFor(msgId) {
        const emojiMap = messages.get(msgId)
        if (!emojiMap) return []
        const list = []
        for (const [emoji, peers] of emojiMap) {
            if (peers.size > 0) list.push({ emoji, count: peers.size, mine: peers.has(selfId) })
        }
        return list
    }

    function state() {
        const out = {}
        for (const msgId of messages.keys()) {
            const list = snapshotFor(msgId)
            if (list.length > 0) out[msgId] = list
        }
        return out
    }

    function apply(peerId, msgId, emoji, on) {
        let emojiMap = messages.get(msgId)
        if (on) {
            if (!emojiMap) {
                emojiMap = new Map()
                messages.set(msgId, emojiMap)
            }
            let peers = emojiMap.get(emoji)
            if (!peers) {
                if (emojiMap.size >= REACTION_MAX_EMOJIS) return false
                peers = new Set()
                emojiMap.set(emoji, peers)
            }
            if (peers.has(peerId)) return false
            peers.add(peerId)
            return true
        }
        if (!emojiMap) return false
        const peers = emojiMap.get(emoji)
        if (!peers || !peers.has(peerId)) return false
        peers.delete(peerId)
        if (peers.size === 0) emojiMap.delete(emoji)
        if (emojiMap.size === 0) messages.delete(msgId)
        return true
    }

    function toggle(rawMsgId, rawEmoji) {
        if (stopped) return null
        const msgId = validMsgId(rawMsgId)
        const emoji = validEmoji(rawEmoji)
        if (!msgId || !emoji) return null
        const on = !(messages.get(msgId)?.get(emoji)?.has(selfId))
        if (!apply(selfId, msgId, emoji, on)) return null
        broadcast({ type: 'reaction', v: 1, msgId, emoji, on })
        const list = snapshotFor(msgId)
        changed({ msgId, reactions: list })
        return list
    }

    function handle(peerId, line) {
        if (stopped || !peerId || peerId === selfId || !allow(peerId)) return false
        const parsed = parseReactionLine(line)
        if (!parsed) return false
        if (!apply(peerId, parsed.msgId, parsed.emoji, parsed.on)) return false
        changed({ msgId: parsed.msgId, reactions: snapshotFor(parsed.msgId) })
        return true
    }

    function opened(peerId) {
        if (stopped || !peerId || peerId === selfId) return
        for (const [msgId, emojiMap] of messages) {
            for (const [emoji, peers] of emojiMap) {
                if (peers.has(selfId)) send(peerId, { type: 'reaction', v: 1, msgId, emoji, on: true })
            }
        }
    }

    function reset() {
        messages.clear()
        if (!stopped) changed({ reset: true })
    }

    function stop() {
        stopped = true
        messages.clear()
    }

    return { toggle, handle, opened, snapshotFor, state, reset, stop }
}
