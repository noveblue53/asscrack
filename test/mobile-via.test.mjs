import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Database from 'better-sqlite3-multiple-ciphers';
import { validHistoryItem, createHistory } from '../src/network/history.mjs';
import { createAsscrackNode } from '../src/network/node.mjs';
import { openRoomArchive } from '../src/application/room-archive.mjs';

async function waitFor(check, what = 'condition') {
    for (let attempt = 0; attempt < 200; attempt++) {
        if (check()) return;
        await delay(25);
    }
    assert.ok(check(), `Timed out waiting for ${what}`);
}

function fakeProtector(id = 'A') {
    return {
        id,
        available: () => true,
        wrap: buf => Buffer.concat([Buffer.from(`${id}:`), buf]),
        unwrap: buf => {
            const pre = Buffer.from(`${id}:`);
            if (!buf.subarray(0, pre.length).equals(pre)) throw new Error('cannot unwrap');
            return Buffer.from(buf.subarray(pre.length));
        }
    };
}

test('validHistoryItem and createHistory handle via: mobile and reject invalid values', () => {
    const base = { id: 'm1', from: 'Alice', text: 'hello', time: 1000 };
    assert.equal(validHistoryItem(base), true);
    assert.equal(validHistoryItem({ ...base, via: 'mobile' }), true);
    assert.equal(validHistoryItem({ ...base, via: 'desktop' }), false);
    assert.equal(validHistoryItem({ ...base, via: 123 }), false);

    const h = createHistory();
    assert.equal(h.add({ ...base, id: 'd1' }), true);
    assert.equal(h.add({ ...base, id: 'm1', via: 'mobile' }), true);
    const list = h.list();
    assert.equal(list[0].via, undefined);
    assert.equal(list[1].via, 'mobile');
});

test('127.0.0.1: via: mobile propagates over General, named channels, and history replay', { timeout: 20000 }, async () => {
    const opts = { room: 'mobile-via-room', listen: ['/ip4/127.0.0.1/tcp/0'], discovery: false, electionDelay: 50 };
    const host = await createAsscrackNode({ ...opts, name: 'Host' });
    const peer = await createAsscrackNode({ ...opts, name: 'Peer' });
    let late = null;
    try {
        const peerMsgs = [];
        peer.events.on('message', m => peerMsgs.push(m));
        await peer.connect(host.getMultiaddrs()[0]);
        await waitFor(() => host.peers().length === 1 && peer.peers().length === 1 && host.channels().available, 'peers connected and host elected');

        const chId = host.createChannel('mobile-ch');
        assert.ok(chId);
        await waitFor(() => peer.channels().channels.some(c => c.id === chId), 'channel synced');

        const desk = host.sendRecord('from desktop');
        assert.equal(desk.via, undefined);
        const mob = host.sendRecord('from mobile', 'general', null, { via: 'mobile' });
        assert.equal(mob.via, 'mobile');
        const mobChan = host.sendRecord('channel mobile', chId, null, { via: 'mobile' });
        assert.equal(mobChan.via, 'mobile');

        await waitFor(() => peerMsgs.length === 3, 'all three messages received');
        assert.equal(peerMsgs[0].via, undefined);
        assert.equal(peerMsgs[1].via, 'mobile');
        assert.equal(peerMsgs[2].via, 'mobile');
        assert.equal(peerMsgs[2].channelId, chId);

        late = await createAsscrackNode({ ...opts, name: 'Late' });
        const lateHistory = [];
        late.events.on('history', h => lateHistory.push(...h.messages));
        await late.connect(host.getMultiaddrs()[0]);
        await waitFor(() => lateHistory.length === 3, 'history replay received');

        const byId = new Map(lateHistory.map(m => [m.id, m]));
        assert.equal(byId.get(desk.id)?.via, undefined);
        assert.equal(byId.get(mob.id)?.via, 'mobile');
        assert.equal(byId.get(mobChan.id)?.via, 'mobile');
    } finally {
        await Promise.allSettled([host.stop(), peer.stop(), late?.stop()]);
    }
});

test('room-archive persists via: mobile across reopen, edit, replay, and migrates old DB', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-via-archive-'));
    try {
        const protector = fakeProtector('M');
        const key = Buffer.alloc(32, 9);
        const a1 = openRoomArchive({ dir, protector });
        assert.equal(a1.state().state, 'open');
        const { roomId } = a1.saveRoom({ name: 'room', roomKey: key, invite: 'inv', userName: 'Alice', keepHistory: true });
        a1.addMessage(roomId, { id: 'd1', from: 'Alice', text: 'desktop', time: 10, own: true, source: 'send' });
        a1.addMessage(roomId, { id: 'm1', from: 'Alice', text: 'mobile', time: 20, own: true, source: 'send', via: 'mobile' });
        a1.editMessage(roomId, 'm1', 'mobile edited');
        a1.close();

        const a2 = openRoomArchive({ dir, protector });
        assert.equal(a2.state().state, 'open');
        const lines = a2.listMessages(roomId);
        assert.equal(lines[0].via, undefined);
        assert.equal(lines[1].via, 'mobile');
        assert.equal(lines[1].edited, true);
        assert.equal(lines[1].text, 'mobile edited');

        const replay = a2.replayMessages(roomId);
        assert.equal(replay[0].via, undefined);
        assert.equal(replay[1].via, 'mobile');
        a2.close();

        // Simulate an older v3 archive without message_state.via column.
        const oldDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mobile-via-old-'));
        try {
            const init = openRoomArchive({ dir: oldDir, protector });
            assert.equal(init.state().state, 'open');
            init.close();

            const keyRecord = JSON.parse(fs.readFileSync(path.join(oldDir, 'archive.key'), 'utf8'));
            const profileKey = protector.unwrap(Buffer.from(keyRecord.wrapped, 'base64'));
            const db = new Database(path.join(oldDir, 'rooms.db'));
            db.pragma("cipher='sqlcipher'");
            db.pragma('legacy=4');
            db.pragma(`key='${profileKey.toString('hex')}'`);
            db.exec(`
                DROP VIEW IF EXISTS archived_messages;
                DROP TABLE IF EXISTS message_state;
                CREATE TABLE message_state(room_id TEXT NOT NULL REFERENCES rooms(room_id) ON DELETE CASCADE,
                  msg_id TEXT NOT NULL, edited INTEGER NOT NULL DEFAULT 0, deleted INTEGER NOT NULL DEFAULT 0,
                  PRIMARY KEY(room_id, msg_id));
            `);
            db.close();

            const migrated = openRoomArchive({ dir: oldDir, protector });
            assert.equal(migrated.state().state, 'open');
            const { roomId: r2 } = migrated.saveRoom({ name: 'old', roomKey: key, invite: 'inv', userName: 'Bob', keepHistory: true });
            migrated.addMessage(r2, { id: 'm2', from: 'Bob', text: 'after upgrade', time: 30, own: true, source: 'send', via: 'mobile' });
            const migratedLines = migrated.listMessages(r2);
            assert.equal(migratedLines[0].via, 'mobile');
            migrated.close();
        } finally {
            try { fs.rmSync(oldDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
        }
    } finally {
        try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }); } catch {}
    }
});
