import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    createReactions,
    parseReactionLine,
    REACTION_MAX_EMOJIS,
    validEmoji
} from '../src/network/reactions.mjs';

test('toggle adds and removes own reaction and broadcasts control lines', { timeout: 2000 }, () => {
    const broadcasts = [];
    const changes = [];
    const reactions = createReactions({
        selfId: 'self-peer',
        broadcast: line => { broadcasts.push(line); return 1; },
        changed: data => changes.push(data)
    });

    const added = reactions.toggle('msg-1', '👍');
    assert.deepEqual(added, [{ emoji: '👍', count: 1, mine: true }]);
    assert.deepEqual(broadcasts, [{ type: 'reaction', v: 1, msgId: 'msg-1', emoji: '👍', on: true }]);
    assert.deepEqual(changes.at(-1), { msgId: 'msg-1', reactions: [{ emoji: '👍', count: 1, mine: true }] });

    const removed = reactions.toggle('msg-1', '👍');
    assert.deepEqual(removed, []);
    assert.deepEqual(broadcasts.at(-1), { type: 'reaction', v: 1, msgId: 'msg-1', emoji: '👍', on: false });
    assert.deepEqual(changes.at(-1), { msgId: 'msg-1', reactions: [] });
});

test('per-peer deduplication prevents duplicate counts from the same peer', { timeout: 2000 }, () => {
    const changes = [];
    const reactions = createReactions({
        selfId: 'self-peer',
        changed: data => changes.push(data)
    });

    assert.equal(reactions.handle('peer-a', { type: 'reaction', v: 1, msgId: 'msg-1', emoji: '🔥', on: true }), true);
    assert.equal(reactions.handle('peer-a', { type: 'reaction', v: 1, msgId: 'msg-1', emoji: '🔥', on: true }), false);
    assert.equal(reactions.handle('peer-b', { type: 'reaction', v: 1, msgId: 'msg-1', emoji: '🔥', on: true }), true);

    assert.deepEqual(reactions.snapshotFor('msg-1'), [{ emoji: '🔥', count: 2, mine: false }]);
    assert.equal(changes.length, 2);

    assert.equal(reactions.handle('peer-a', { type: 'reaction', v: 1, msgId: 'msg-1', emoji: '🔥', on: false }), true);
    assert.equal(reactions.handle('peer-a', { type: 'reaction', v: 1, msgId: 'msg-1', emoji: '🔥', on: false }), false);
    assert.deepEqual(reactions.snapshotFor('msg-1'), [{ emoji: '🔥', count: 1, mine: false }]);
});

test('enforces max 20 unique emojis per message', { timeout: 2000 }, () => {
    const reactions = createReactions({ selfId: 'self-peer' });
    const emojis = [
        '👍', '❤️', '😂', '😮', '😢', '🔥', '🎉', '👏', '🙌', '💯',
        '🚀', '👀', '🤔', '😅', '🥳', '😎', '🙏', '✨', '💀', '🫡'
    ];
    assert.equal(emojis.length, REACTION_MAX_EMOJIS);

    for (const emoji of emojis) {
        assert.equal(reactions.handle('peer-a', { type: 'reaction', v: 1, msgId: 'msg-cap', emoji, on: true }), true);
    }
    assert.equal(reactions.snapshotFor('msg-cap').length, 20);

    // 21st unique emoji is rejected for both remote and local toggle.
    assert.equal(reactions.handle('peer-b', { type: 'reaction', v: 1, msgId: 'msg-cap', emoji: '🫶', on: true }), false);
    assert.equal(reactions.toggle('msg-cap', '🫶'), null);
    assert.equal(reactions.snapshotFor('msg-cap').length, 20);

    // Existing emoji on the same message can still be reacted to by another peer.
    assert.equal(reactions.handle('peer-b', { type: 'reaction', v: 1, msgId: 'msg-cap', emoji: '👍', on: true }), true);
    assert.equal(reactions.snapshotFor('msg-cap')[0].count, 2);
});

test('rejects invalid emojis, control characters, and malformed reaction lines', { timeout: 2000 }, () => {
    assert.equal(validEmoji(''), null);
    assert.equal(validEmoji('   '), null);
    assert.equal(validEmoji(null), null);
    assert.equal(validEmoji(123), null);
    assert.equal(validEmoji('a'.repeat(17)), null);
    assert.equal(validEmoji('👍\n'), null);
    assert.equal(validEmoji('👍\u0000'), null);
    assert.equal(validEmoji('👍\u007f'), null);
    // Preserves compound ZWJ emojis within 16 chars.
    assert.equal(validEmoji('🏳️‍🌈'), '🏳️‍🌈');
    assert.equal(validEmoji('👨‍👩‍👧‍👦'), '👨‍👩‍👧‍👦');

    assert.equal(parseReactionLine(null), null);
    assert.equal(parseReactionLine({ type: 'reaction', v: 2, msgId: 'm1', emoji: '👍', on: true }), null);
    assert.equal(parseReactionLine({ type: 'reaction', v: 1, msgId: '', emoji: '👍', on: true }), null);
    assert.equal(parseReactionLine({ type: 'reaction', v: 1, msgId: 'm1', emoji: 'x'.repeat(17), on: true }), null);
    assert.equal(parseReactionLine({ type: 'reaction', v: 1, msgId: 'm1', emoji: '👍', on: 'yes' }), null);

    const reactions = createReactions({ selfId: 'self-peer' });
    assert.equal(reactions.toggle('msg-1', 'x'.repeat(17)), null);
    assert.equal(reactions.toggle('msg-1', 'bad\x07'), null);
    assert.equal(reactions.handle('peer-a', { type: 'reaction', v: 1, msgId: 'msg-1', emoji: 'x'.repeat(17), on: true }), false);
    assert.deepEqual(reactions.snapshotFor('msg-1'), []);
});

test('reaction button floats out of bubble flow and emoji picker has search, categories, and no Win10 tofu', () => {
    const css = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'application', 'styles.css'), 'utf8');
    const reactBlock = /#messages\s+button\.btn-react\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
    assert.match(reactBlock, /position:\s*absolute\s*;/);

    const ui = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'application', 'reactions-ui.js'), 'utf8');
    assert.equal(ui.includes('🫡'), false, 'must not include Unicode 14 emoji that renders as tofu on Windows 10');
    assert.match(ui, /emoji-search/);
    assert.match(ui, /emoji-tabs/);
    assert.match(ui, /CATEGORIES/);
});
