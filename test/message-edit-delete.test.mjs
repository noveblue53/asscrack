import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pushable } from 'it-pushable';
import { multiaddr } from '@multiformats/multiaddr';
import { createAsscrackNode, CHAT_PROTOCOL } from '../src/network/node.mjs';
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

test('127.0.0.1: owner can edit and delete own messages; non-owner local calls fail', { timeout: 20000 }, async () => {
    const opts = { room: 'edit-del-owner', listen: ['/ip4/127.0.0.1/tcp/0'], discovery: false };
    const a = await createAsscrackNode({ ...opts, name: 'Alice' });
    const b = await createAsscrackNode({ ...opts, name: 'Bob' });
    try {
        const bMsgs = [];
        const bOps = [];
        b.events.on('message', m => bMsgs.push(m));
        b.events.on('message-op', op => bOps.push(op));

        await b.connect(a.getMultiaddrs()[0]);
        await waitFor(() => a.peers().length === 1 && b.peers().length === 1, 'peers connected');

        const sent = a.sendRecord('original text');
        await waitFor(() => bMsgs.length === 1, 'initial message');
        assert.equal(bMsgs[0].id, sent.id);
        assert.equal(bMsgs[0].text, 'original text');

        // Non-owner B cannot edit or delete A's message.
        assert.throws(() => b.editMessage(sent.id, 'hijack'));
        assert.throws(() => b.deleteMessage(sent.id));

        const editRes = a.editMessage(sent.id, 'edited text');
        assert.equal(editRes.accepted, 1);
        await waitFor(() => bOps.length === 1, 'edit op');
        assert.deepEqual(bOps[0], { op: 'edit', id: sent.id, text: 'edited text', peerId: a.peerId });

        const delRes = a.deleteMessage(sent.id);
        assert.equal(delRes.accepted, 1);
        await waitFor(() => bOps.length === 2, 'delete op');
        assert.deepEqual(bOps[1], { op: 'delete', id: sent.id, peerId: a.peerId });

        // Cannot edit after delete.
        assert.throws(() => a.editMessage(sent.id, 'after delete'));
    } finally {
        await b.stop();
        await a.stop();
    }
});

test('127.0.0.1: cross-peer spoofing of edit/delete control frames is rejected', { timeout: 20000 }, async () => {
    const opts = { room: 'edit-del-spoof', listen: ['/ip4/127.0.0.1/tcp/0'], discovery: false };
    const a = await createAsscrackNode({ ...opts, name: 'Alice' });
    const b = await createAsscrackNode({ ...opts, name: 'Bob' });
    const c = await createAsscrackNode({ ...opts, name: 'Carol' });
    const outgoing = pushable();
    try {
        const aMsgs = [];
        const aOps = [];
        a.events.on('message', m => aMsgs.push(m));
        a.events.on('message-op', op => aOps.push(op));

        await c.connect(a.getMultiaddrs()[0]);
        await waitFor(() => a.peers().length === 1 && c.peers().length === 1, 'A-C connected');

        const ownA = a.sendRecord('alice own');
        const msgC = c.sendRecord('carol message');
        await waitFor(() => aMsgs.length === 1, 'carol message on A');

        // Connect raw stream from B to A and send spoofed edit/delete frames for A's and C's messages.
        const stream = await b.libp2p.dialProtocol(multiaddr(a.getMultiaddrs()[0]), CHAT_PROTOCOL);
        stream.sink(outgoing).catch(() => {});
        await waitFor(() => a.peers().includes(b.peerId), 'B joined A');

        outgoing.push(Buffer.from(JSON.stringify({ type: 'hello', name: 'Mallory' }) + '\n'));
        outgoing.push(Buffer.from(JSON.stringify({ type: 'message-op', v: 1, op: 'edit', id: ownA.id, text: 'spoofed A' }) + '\n'));
        outgoing.push(Buffer.from(JSON.stringify({ type: 'message-op', v: 1, op: 'delete', id: ownA.id }) + '\n'));
        outgoing.push(Buffer.from(JSON.stringify({ type: 'message-op', v: 1, op: 'edit', id: msgC.id, text: 'spoofed C' }) + '\n'));
        outgoing.push(Buffer.from(JSON.stringify({ type: 'message-op', v: 1, op: 'delete', id: msgC.id }) + '\n'));
        await delay(250);

        assert.deepEqual(aOps, []);

        // Genuine owner C can still edit its own message on A.
        c.editMessage(msgC.id, 'carol genuine edit');
        await waitFor(() => aOps.length === 1, 'genuine C edit');
        assert.deepEqual(aOps[0], { op: 'edit', id: msgC.id, text: 'carol genuine edit', peerId: c.peerId });
    } finally {
        outgoing.end();
        await c.stop();
        await b.stop();
        await a.stop();
    }
});

test('room-archive: edit and delete persist across reopen and reject wrong peerId', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'msg-edit-del-'));
    let a1;
    let a2;
    try {
        const key = Buffer.alloc(32, 9);
        a1 = openRoomArchive({ dir, protector: fakeProtector('A') });
        const { roomId } = a1.saveRoom({ name: 'test-room', roomKey: key, userName: 'Alice', keepHistory: true });
        const chId = '11111111-1111-4111-8111-111111111111';
        a1.saveChannels(roomId, [{ id: chId, name: 'Random' }]);

        assert.equal(a1.addMessage(roomId, { id: 'm1', from: 'Alice', text: 'hello', time: 10, own: true, source: 'send' }), true);
        assert.equal(a1.addMessage(roomId, { id: 'm2', from: 'Bob', text: 'bob msg', time: 20, own: false, source: 'live', peerId: 'peer-bob' }), true);
        assert.equal(a1.addMessage(roomId, { id: 'm3', from: 'Alice', text: 'in channel', time: 30, own: true, source: 'send', channelId: chId }), true);

        // Spoofed peerId rejected.
        assert.equal(a1.editMessage(roomId, 'm1', 'bad', { peerId: 'peer-mallory' }), false);
        assert.equal(a1.editMessage(roomId, 'm2', 'bad', { peerId: 'peer-mallory' }), false);
        assert.equal(a1.deleteMessage(roomId, 'm2', { peerId: 'peer-mallory' }), false);

        // Owner edits m1 and deletes m2 and edits m3.
        assert.equal(a1.editMessage(roomId, 'm1', 'hello v2'), true);
        assert.equal(a1.deleteMessage(roomId, 'm2', { peerId: 'peer-bob' }), true);
        assert.equal(a1.editMessage(roomId, 'm3', 'in channel v2'), true);
        assert.equal(a1.editMessage(roomId, 'm2', 'revive', { peerId: 'peer-bob' }), false);
        a1.close();
        a1 = null;

        a2 = openRoomArchive({ dir, protector: fakeProtector('A') });
        const rows = a2.listMessages(roomId, { limit: 50 });
        assert.equal(rows.length, 3);
        assert.equal(rows[0].id, 'm1');
        assert.equal(rows[0].text, 'hello v2');
        assert.equal(rows[0].edited, true);
        assert.equal(rows[0].deleted, undefined);

        assert.equal(rows[1].id, 'm2');
        assert.equal(rows[1].text, '');
        assert.equal(rows[1].deleted, true);

        assert.equal(rows[2].id, 'm3');
        assert.equal(rows[2].text, 'in channel v2');
        assert.equal(rows[2].edited, true);
        assert.equal(rows[2].channelId, chId);
        a2.close();
        a2 = null;
    } finally {
        try { a1?.close(); } catch {}
        try { a2?.close(); } catch {}
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
