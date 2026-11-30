export const MAX_PINS_PER_CHANNEL = 25

const validId = id => typeof id === 'string' && id.length > 0 && id.length <= 128
const validChannelId = id => typeof id === 'string' && id.length > 0 && id.length <= 64
const validTime = n => typeof n === 'number' && Number.isFinite(n) && n >= 0

function sanitizeEntry(raw, fallbackChannel = 'general', fallbackPinnedBy = '') {
    if (!raw || typeof raw !== 'object') return null
    const channelId = validChannelId(raw.channelId) ? raw.channelId : fallbackChannel
    if (!validId(raw.id) || !validChannelId(channelId)) return null
    const from = typeof raw.from === 'string' ? raw.from.slice(0, 80) : ''
    const text = typeof raw.text === 'string' ? raw.text.slice(0, 4000) : ''
    const time = validTime(raw.time) ? raw.time : 0
    const pinnedBy = validId(raw.pinnedBy) ? raw.pinnedBy : fallbackPinnedBy
    const pinnedAt = validTime(raw.pinnedAt) ? raw.pinnedAt : Date.now()
    return { id: raw.id, channelId, from, text, time, pinnedBy, pinnedAt }
}

export function createPins({ selfId, host, canManage = () => true, send, broadcast, changed }) {
    const peers = new Set()
    let byChannel = new Map()
    let seq = 0

    const available = () => {
        const h = host()
        return Boolean(h) && (h === selfId || peers.has(h))
    }

    function snapshot() {
        const out = {}
        for (const [channelId, list] of byChannel) {
            if (list.length > 0) out[channelId] = list.map(item => ({ ...item }))
        }
        return out
    }

    const view = () => ({
        available: available(),
        canPin: Boolean(canManage(selfId)),
        maxPerChannel: MAX_PINS_PER_CHANNEL,
        channels: snapshot()
    })

    function statePacket() {
        return { type: 'pins', v: 1, op: 'state', seq, pins: snapshot() }
    }

    function applySnapshot(rawPins, nextSeq) {
        const next = new Map()
        if (rawPins && typeof rawPins === 'object') {
            for (const [channelId, rows] of Object.entries(rawPins)) {
                if (!validChannelId(channelId) || !Array.isArray(rows)) continue
                const list = []
                const seen = new Set()
                for (const row of rows) {
                    if (list.length >= MAX_PINS_PER_CHANNEL) break
                    const clean = sanitizeEntry(row, channelId)
                    if (!clean || clean.channelId !== channelId || seen.has(clean.id)) continue
                    seen.add(clean.id)
                    list.push(clean)
                }
                if (list.length > 0) next.set(channelId, list)
            }
        }
        byChannel = next
        if (Number.isSafeInteger(nextSeq) && nextSeq >= 0) seq = nextSeq
    }

    function addPin(entry, actorId) {
        const clean = sanitizeEntry(entry, 'general', actorId)
        if (!clean) return false
        const list = byChannel.get(clean.channelId) ?? []
        if (list.some(item => item.id === clean.id)) return false
        if (list.length >= MAX_PINS_PER_CHANNEL) return false
        list.push({ ...clean, pinnedBy: actorId, pinnedAt: Date.now() })
        byChannel.set(clean.channelId, list)
        seq++
        broadcast(statePacket())
        changed(view())
        return true
    }

    function removePin(id, channelId) {
        if (!validId(id) || !validChannelId(channelId)) return false
        const list = byChannel.get(channelId)
        if (!list) return false
        const idx = list.findIndex(item => item.id === id)
        if (idx === -1) return false
        list.splice(idx, 1)
        if (list.length === 0) byChannel.delete(channelId)
        seq++
        broadcast(statePacket())
        changed(view())
        return true
    }

    return {
        view,
        opened(peerId) {
            if (peers.delete(peerId)) changed(view())
            send(peerId, { type: 'pins', v: 1, op: 'hello' })
        },
        closed(peerId) {
            if (peers.delete(peerId)) changed(view())
        },
        changedHost() {
            changed(view())
            queueMicrotask(() => {
                const h = host()
                if (h === selfId) {
                    for (const id of peers) send(id, statePacket())
                } else if (peers.has(h)) {
                    send(h, { type: 'pins', v: 1, op: 'sync', seq, pins: snapshot() })
                }
            })
        },
        handle(peerId, msg) {
            if (!msg || msg.v !== 1) return
            if (msg.op === 'hello') {
                const isNew = !peers.has(peerId)
                peers.add(peerId)
                if (host() === selfId) send(peerId, statePacket())
                else if (host() === peerId) send(peerId, { type: 'pins', v: 1, op: 'sync', seq, pins: snapshot() })
                if (isNew) changed(view())
                return
            }
            if (!peers.has(peerId)) return
            const h = host()
            if (h === selfId) {
                if (msg.op === 'pin') {
                    if (!canManage(peerId)) return
                    addPin(msg.message, peerId)
                } else if (msg.op === 'unpin') {
                    if (!canManage(peerId)) return
                    removePin(msg.id, msg.channelId ?? 'general')
                } else if (msg.op === 'sync') {
                    if (byChannel.size === 0 && Number.isSafeInteger(msg.seq) && msg.seq > seq && msg.pins) {
                        applySnapshot(msg.pins, msg.seq)
                        broadcast(statePacket())
                        changed(view())
                    } else {
                        send(peerId, statePacket())
                    }
                }
            } else if (peerId === h && msg.op === 'state') {
                applySnapshot(msg.pins, msg.seq)
                changed(view())
            }
        },
        pin(message) {
            if (!canManage(selfId)) throw new Error('Only the room owner or an admin can pin messages.')
            if (!available()) throw new Error('Pinned messages are unavailable until a host with pin support is connected.')
            const channelId = validChannelId(message?.channelId) ? message.channelId : 'general'
            if (!validId(message?.id)) throw new Error('Only synced messages can be pinned.')
            const list = byChannel.get(channelId) ?? []
            if (list.some(item => item.id === message.id)) return false
            if (list.length >= MAX_PINS_PER_CHANNEL) {
                throw new Error(`A channel can have at most ${MAX_PINS_PER_CHANNEL} pinned messages.`)
            }
            if (host() === selfId) return addPin({ ...message, channelId }, selfId)
            if (!send(host(), { type: 'pins', v: 1, op: 'pin', message: { ...message, channelId } })) {
                throw new Error('The pins host disconnected.')
            }
            return true
        },
        unpin({ id, channelId = 'general' } = {}) {
            if (!canManage(selfId)) throw new Error('Only the room owner or an admin can unpin messages.')
            if (!available()) throw new Error('Pinned messages are unavailable until a host with pin support is connected.')
            if (!validId(id) || !validChannelId(channelId)) throw new Error('Invalid pinned message.')
            if (host() === selfId) return removePin(id, channelId)
            if (!send(host(), { type: 'pins', v: 1, op: 'unpin', id, channelId })) {
                throw new Error('The pins host disconnected.')
            }
            return true
        }
    }
}
