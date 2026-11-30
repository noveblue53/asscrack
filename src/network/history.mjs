import { MAX_CHAT_FRAME_BYTES } from './chat-session.mjs'

import { normalizeAttachment } from './attachment.mjs'
import { validChannelId } from './channels.mjs'

export const HISTORY_LIMIT = 200
export const MAX_MESSAGE_BYTES = 64 * 1024  // sender + body, matching the local archive's default row budget
const MAX_ID_BYTES = 128

export function validHistoryItem(m) {
    return m !== null && typeof m === 'object' && typeof m.id === 'string' && m.id.length > 0 &&
        (m.channelId === undefined || validChannelId(m.channelId)) && Buffer.byteLength(m.id) <= MAX_ID_BYTES && typeof m.from === 'string' && typeof m.text === 'string' &&
        Buffer.byteLength(m.from) + Buffer.byteLength(m.text) <= MAX_MESSAGE_BYTES &&
        (m.edited === undefined || m.edited === true) && (m.deleted === undefined || m.deleted === true) &&
        (m.via === undefined || m.via === 'mobile') &&
        Number.isSafeInteger(m.time) && Math.abs(m.time) <= 8_640_000_000_000_000
}

// Keep the existing history wire type. Even 200 short records from an older host fit in one frame.
// Count actual JSON bytes: escaping a control character can take six bytes on the wire.
export function* historyLines(messages, eligible = () => true, isHost = () => true) {
    const prefix = '{"type":"history","messages":['
    const suffix = ']}'
    const emptyBytes = Buffer.byteLength(prefix + suffix)
    let batch = []
    let size = emptyBytes
    let count = 0
    function frame() {
        const parts = batch.filter(entry => eligible(entry.message)).map(entry => entry.json)
        count += parts.length
        return parts.length ? prefix + parts.join(',') + suffix : null
    }
    for (const message of messages) {
        const json = JSON.stringify(message)
        const bytes = Buffer.byteLength(json)
        if (batch.length && (batch.length === HISTORY_LIMIT || size + 1 + bytes > MAX_CHAT_FRAME_BYTES)) {
            if (!isHost()) return
            const line = frame()
            if (line) yield line
            batch = []
            size = emptyBytes
        }
        size += bytes + (batch.length ? 1 : 0)
        batch.push({ message, json })
    }
    if (!isHost()) return
    const last = frame()
    if (last || count === 0) yield last ?? prefix + suffix
    return count
}

// Chat history buffer: the last `limit` messages, sorted by time, then by id.
// A message with an id that is already in the buffer is a duplicate.
export function createHistory(limit = HISTORY_LIMIT) {
    let items = []
    const ids = new Set()
    let clearVersion = 0

    function compare(a, b) {
        if (a.time !== b.time) return a.time - b.time
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
    }

    return {
        // Returns true when the message is new and was added.
        add(message) {
            if (ids.has(message.id)) return false
            const item = { id: message.id, from: message.from, text: message.text, time: message.time }
            const descriptor = normalizeAttachment(message.attachment)
            if (descriptor) item.attachment = descriptor
            if (message.channelId) item.channelId = message.channelId
            if (message.via === 'mobile') item.via = 'mobile'
            // M1 (P10a): a history item of a device that this node does not know.
            if (message.unverified === true) item.unverified = true
            if (message.deleted === true) {
                item.text = ''
                item.deleted = true
                delete item.attachment
            } else if (message.edited === true) {
                item.edited = true
            }
            let i = items.length
            while (i > 0 && compare(items[i - 1], item) > 0) i--
            items.splice(i, 0, item)
            ids.add(item.id)
            while (items.length > limit) ids.delete(items.shift().id)
            return true
        },
        removeIds(removed) {
            if (removed.size) clearVersion++
            items = items.filter(item => !removed.has(item.id))
            for (const id of removed) ids.delete(id)
        },
        edit(id, text) {
            const item = items.find(m => m.id === id)
            if (!item || item.deleted) return false
            item.text = text
            item.edited = true
            return true
        },
        markDeleted(id) {
            const item = items.find(m => m.id === id)
            if (!item || item.deleted) return false
            item.text = ''
            item.deleted = true
            delete item.edited
            delete item.attachment
            return true
        },
        // Snapshot membership at enqueue so subsequent live traffic keeps its place on the wire.
        // Clear can revoke a record up to the moment the transport pulls its frame.
        replayLines(isHost, select = () => true) {
            const version = clearVersion
            return historyLines(items.filter(select), item => version === clearVersion || items.includes(item), isHost)
        },
        has: id => ids.has(id),
        list: () => items.map(m => ({ ...m }))
    }
}
