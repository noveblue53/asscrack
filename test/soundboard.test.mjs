import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
    MAX_SOUNDBOARD_SLOTS,
    MAX_CLIP_BYTES,
    MAX_CLIP_DURATION_MS,
    CLIP_COOLDOWN_MS,
    createSoundboard
} from '../src/application/soundboard.mjs';

test('soundboard constants match default caps', () => {
    assert.equal(MAX_SOUNDBOARD_SLOTS, 12);
    assert.equal(MAX_CLIP_BYTES, 2 * 1024 * 1024);
    assert.equal(MAX_CLIP_DURATION_MS, 5000);
    assert.equal(CLIP_COOLDOWN_MS, 2000);
});

test('slot limit enforces at most 12 clips and allows adding after removal', () => {
    const sb = createSoundboard();
    for (let i = 1; i <= 12; i++) {
        const res = sb.addClip({ id: `c${i}`, name: `Clip ${i}`, size: 1024, durationMs: 1000 });
        assert.equal(res.ok, true, `slot ${i} should succeed`);
    }
    assert.equal(sb.list().length, 12);

    const overflow = sb.addClip({ id: 'c13', name: 'Clip 13', size: 1024, durationMs: 1000 });
    assert.equal(overflow.ok, false);
    assert.equal(overflow.error, 'slots-full');
    assert.equal(sb.list().length, 12);

    assert.equal(sb.removeClip('c1'), true);
    const replacement = sb.addClip({ id: 'c13', name: 'Clip 13', size: 1024, durationMs: 1000 });
    assert.equal(replacement.ok, true);
    assert.equal(sb.list().length, 12);
});

test('file size cap rejects empty files and clips over 2 MB', () => {
    const sb = createSoundboard();
    const zero = sb.addClip({ id: 'empty', name: 'Empty', size: 0, durationMs: 500 });
    assert.equal(zero.ok, false);
    assert.equal(zero.error, 'size');

    const tooBig = sb.addClip({ id: 'big', name: 'Big', size: MAX_CLIP_BYTES + 1, durationMs: 500 });
    assert.equal(tooBig.ok, false);
    assert.equal(tooBig.error, 'size');

    const exact = sb.addClip({ id: 'exact', name: 'Exact', size: MAX_CLIP_BYTES, durationMs: 500 });
    assert.equal(exact.ok, true);
});

test('duration cap rejects clips over 5 s on add and on duration check', () => {
    const sb = createSoundboard();
    const tooLong = sb.addClip({ id: 'long', name: 'Long', size: 2048, durationMs: 5001 });
    assert.equal(tooLong.ok, false);
    assert.equal(tooLong.error, 'duration');

    const added = sb.addClip({ id: 'pending', name: 'Pending', size: 2048 });
    assert.equal(added.ok, true);
    const invalidDuration = sb.setClipDuration('pending', 5500);
    assert.equal(invalidDuration.ok, false);
    assert.equal(invalidDuration.error, 'duration');
    assert.equal(sb.list().length, 0, 'invalid duration removes the clip');

    const valid = sb.addClip({ id: 'ok', name: 'OK', size: 2048, durationMs: 5000 });
    assert.equal(valid.ok, true);
});

test('unmuted-in-voice guard blocks playback when out of voice or muted', () => {
    let clock = 1000;
    const sb = createSoundboard({ now: () => clock });
    sb.addClip({ id: 'horn', name: 'Horn', size: 4096, durationMs: 1200 });

    const outOfVoice = sb.trigger('horn', { inVoice: false, muted: false });
    assert.equal(outOfVoice.ok, false);
    assert.equal(outOfVoice.error, 'not-in-voice');

    const mutedInVoice = sb.trigger('horn', { inVoice: true, muted: true });
    assert.equal(mutedInVoice.ok, false);
    assert.equal(mutedInVoice.error, 'muted');

    // Rejected triggers must not start the cooldown.
    const allowed = sb.trigger('horn', { inVoice: true, muted: false });
    assert.equal(allowed.ok, true);
});

test('2 s per-clip cooldown enforces per-clip wait without blocking other clips', () => {
    let clock = 10_000;
    const sb = createSoundboard({ now: () => clock });
    sb.addClip({ id: 'a', name: 'A', size: 1024, durationMs: 800 });
    sb.addClip({ id: 'b', name: 'B', size: 1024, durationMs: 800 });

    assert.equal(sb.trigger('a', { inVoice: true, muted: false }).ok, true);

    clock += 1999;
    const early = sb.trigger('a', { inVoice: true, muted: false });
    assert.equal(early.ok, false);
    assert.equal(early.error, 'cooldown');
    assert.equal(early.remainingMs, 1);

    // A different clip is not blocked by clip A's cooldown.
    assert.equal(sb.trigger('b', { inVoice: true, muted: false }).ok, true);

    clock += 1;
    assert.equal(sb.trigger('a', { inVoice: true, muted: false }).ok, true);
});

test('soundboard CSS wraps header controls and prevents panel overflow', () => {
    const css = fs.readFileSync(path.resolve(import.meta.dirname, '..', 'src', 'application', 'voice-panel.css'), 'utf8');
    const panelBlock = /#soundboard-panel\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
    const headBlock = /#soundboard-panel\s+\.sb-head\s*\{[^}]*\}/.exec(css)?.[0] ?? '';
    const listBlock = /#soundboard-list\s*\{[^}]*\}/.exec(css)?.[0] ?? '';

    assert.match(panelBlock, /overflow:\s*hidden\s*;/);
    assert.match(headBlock, /flex-wrap:\s*wrap\s*;/);
    assert.match(listBlock, /minmax\(\s*min\(\s*110px\s*,\s*100%\s*\)\s*,\s*1fr\s*\)/);
});
