// Loopback 127.0.0.1 test for Daily Wordle sync across two real libp2p nodes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
import { createAsscrackNode } from '../src/network/node.mjs';
import { dailyWord, utcDay, wordleRoomTag } from '../src/network/wordle.mjs';

async function waitFor(check, what) {
    for (let attempt = 0; attempt < 300; attempt++) {
        if (check()) return;
        await delay(25);
    }
    assert.ok(check(), `Timed out waiting for ${what}`);
}

const opts = (room, name) => ({ room, name, listen: ['/ip4/127.0.0.1/tcp/0'], discovery: false });

test('two peers share the same daily word, sync results live, and sync late joiners', { timeout: 20000 }, async () => {
    const room = 'wordle-loopback-room';
    const a = await createAsscrackNode(opts(room, 'Parker'));
    const b = await createAsscrackNode(opts(room, 'Sam'));
    try {
        await a.connect(b.getMultiaddrs()[0]);
        await waitFor(() => a.peers().includes(b.peerId) && b.peers().includes(a.peerId), 'a-b connection');

        const tag = wordleRoomTag(null, room);
        const answer = dailyWord(tag, utcDay());
        assert.equal(a.wordleState().answer, null);

        const resA = a.wordleGuess(answer);
        assert.equal(resA.status, 'won');
        assert.equal(resA.answer, answer);

        await waitFor(() => b.wordleState().scoreboard.some(e => e.playerId === a.peerId), 'b receives result');
        const viewB = b.wordleState();
        assert.equal(viewB.scoreboard.length, 1);
        assert.equal(viewB.scoreboard[0].guesses, 1);

        // Late joiner C connects to A and receives A's finished result via opened(peerId).
        const c = await createAsscrackNode(opts(room, 'Alex'));
        try {
            await c.connect(a.getMultiaddrs()[0]);
            await waitFor(() => c.wordleState().scoreboard.some(e => e.playerId === a.peerId), 'c receives result');
            assert.equal(c.wordleState().scoreboard[0].status, 'won');
        } finally {
            await c.stop();
        }
    } finally {
        await Promise.all([a.stop(), b.stop()]);
    }
});
