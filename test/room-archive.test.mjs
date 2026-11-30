import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3-multiple-ciphers';
import { roomFingerprint, openRoomArchive, openRoomArchiveAsync, ARCHIVE_LIMITS } from '../src/application/room-archive.mjs';

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'room-archive-'));
}

function fakeProtector(id, { available = true } = {}) {
  const p = {
    id,
    on: available,
    available: () => p.on,
    wrap: (buf) => Buffer.concat([Buffer.from(`${p.id}:`), buf]),
    unwrap: (buf) => {
      const pre = Buffer.from(`${p.id}:`);
      if (!buf.subarray(0, pre.length).equals(pre)) throw new Error('cannot unwrap');
      return Buffer.from(buf.subarray(pre.length));
    },
  };
  return p;
}

function snapshot(dir) {
  const out = {};
  for (const f of fs.readdirSync(dir).sort()) out[f] = fs.readFileSync(path.join(dir, f)).toString('hex');
  return out;
}

const KEY = Buffer.alloc(32, 7);

function seed(dir, protector) {
  const a = openRoomArchive({ dir, protector });
  assert.equal(a.state().state, 'open');
  const { roomId } = a.saveRoom({ name: 'room', roomKey: KEY, invite: 'inv', userName: 'u', keepHistory: true });
  a.addMessage(roomId, { id: 'm1', from: 'u', text: 'secret-plaintext-xyz', time: 1, own: true, source: 'send' });
  a.close();
  return roomId;
}

test('fingerprint: format and known value', () => {
  const name = 'Räum';
  const key = Buffer.from([1, 2, 3]);
  const nb = Buffer.from(name, 'utf8');
  const lenK = Buffer.alloc(4); lenK.writeUInt32BE(3);
  const lenN = Buffer.alloc(4); lenN.writeUInt32BE(nb.length);
  const bytes = Buffer.concat([Buffer.from('asscrack-room-id'), Buffer.from([0, 1]), lenK, key, lenN, nb]);
  const expect = 'v1-' + crypto.createHash('sha256').update(bytes).digest('hex');
  assert.equal(roomFingerprint(name, key), expect);
  assert.equal(roomFingerprint(name, new Uint8Array(key)), expect);
  assert.equal(roomFingerprint(name, key.toString('base64url')), expect);
  assert.match(expect, /^v1-[0-9a-f]{64}$/);
});

test('fingerprint: name and key change the result, encoding has one meaning', () => {
  const k1 = Buffer.alloc(32, 1);
  const k2 = Buffer.alloc(32, 2);
  assert.notEqual(roomFingerprint('a', k1), roomFingerprint('a', k2));
  assert.notEqual(roomFingerprint('a', k1), roomFingerprint('b', k1));
  assert.notEqual(roomFingerprint('bc', Buffer.from([0x61])), roomFingerprint('c', Buffer.from([0x61, 0x62])));
  const nfc = 'café';
  const nfd = 'café';
  assert.notEqual(roomFingerprint(nfc, k1), roomFingerprint(nfd, k1));
});

test('fingerprint: bad inputs throw TypeError', () => {
  assert.throws(() => roomFingerprint(1, KEY), TypeError);
  assert.throws(() => roomFingerprint('a', Buffer.alloc(0)), TypeError);
  assert.throws(() => roomFingerprint('a', ''), TypeError);
  assert.throws(() => roomFingerprint('a', 5), TypeError);
  assert.throws(() => roomFingerprint('a', null), TypeError);
});

test('key: missing key file with existing database', () => {
  const dir = tmpDir();
  seed(dir, fakeProtector('A'));
  fs.rmSync(path.join(dir, 'archive.key'));
  const before = snapshot(dir);
  const a = openRoomArchive({ dir, protector: fakeProtector('A') });
  assert.deepEqual(a.state(), { state: 'locked', reason: 'key-missing' });
  assert.throws(() => a.listRooms(), Error);
  a.close();
  assert.deepEqual(snapshot(dir), before);
  assert.equal(fs.existsSync(path.join(dir, 'archive.key')), false);
});

test('key: a key that does not unwrap, then unlock', () => {
  const dir = tmpDir();
  const roomId = seed(dir, fakeProtector('A'));
  const before = snapshot(dir);
  const b = fakeProtector('B');
  const a = openRoomArchive({ dir, protector: b });
  assert.deepEqual(a.state(), { state: 'locked', reason: 'key-unwrap-failed' });
  assert.deepEqual(snapshot(dir), before);
  b.id = 'A'; // stop the cause
  assert.deepEqual(a.unlock(), { state: 'open', reason: null });
  assert.equal(a.listMessages(roomId)[0].text, 'secret-plaintext-xyz');
  a.close();
  const c = openRoomArchive({ dir, protector: fakeProtector('A') });
  assert.equal(c.getRoom(roomId).name, 'room');
  c.close();
});

test('key: key file is not JSON', () => {
  const dir = tmpDir();
  seed(dir, fakeProtector('A'));
  fs.writeFileSync(path.join(dir, 'archive.key'), 'not json');
  const before = snapshot(dir);
  const a = openRoomArchive({ dir, protector: fakeProtector('A') });
  assert.deepEqual(a.state(), { state: 'locked', reason: 'key-unreadable' });
  a.close();
  assert.deepEqual(snapshot(dir), before);
});

test('key: protection not available makes no file', () => {
  const dir = path.join(tmpDir(), 'saved-rooms');
  const a = openRoomArchive({ dir, protector: fakeProtector('A', { available: false }) });
  assert.deepEqual(a.state(), { state: 'unavailable', reason: 'protection-unavailable' });
  a.close();
  assert.equal(fs.existsSync(dir), false);
});

test('interrupted first start: only archive.key.tmp exists', () => {
  const dir = tmpDir();
  fs.writeFileSync(path.join(dir, 'archive.key.tmp'), 'partial');
  const a = openRoomArchive({ dir, protector: fakeProtector('A') });
  assert.equal(a.state().state, 'open');
  a.close();
  assert.equal(fs.existsSync(path.join(dir, 'archive.key.tmp')), false);
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'archive.key'), 'utf8'));
  assert.equal(j.v, 1);
  assert.equal(typeof j.wrapped, 'string');
  if (process.platform !== 'win32') {
    assert.equal(fs.statSync(path.join(dir, 'archive.key')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(dir, 'archive.db')).mode & 0o777, 0o600);
  }
});

test('interrupted first start: key exists, no database', () => {
  const dir = tmpDir();
  seed(dir, fakeProtector('A'));
  fs.rmSync(path.join(dir, 'archive.db'));
  const key = fs.readFileSync(path.join(dir, 'archive.key'));
  const a = openRoomArchive({ dir, protector: fakeProtector('A') });
  assert.equal(a.state().state, 'open');
  assert.deepEqual(a.listRooms(), []);
  a.close();
  assert.ok(fs.existsSync(path.join(dir, 'archive.db')));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'archive.key')), key);
});

test('rooms: save, update, list, remove', () => {
  const dir = tmpDir();
  const a = openRoomArchive({ dir, protector: fakeProtector('A') });
  const { roomId } = a.saveRoom({ name: 'r1', roomKey: KEY, invite: 'i1', userName: 'u', keepHistory: true });
  assert.equal(roomId, roomFingerprint('r1', KEY));
  const first = a.getRoom(roomId);
  assert.equal(first.roomKey, KEY.toString('base64url'));
  a.saveRoom({ name: 'r1', roomKey: KEY, invite: 'i2', userName: 'v', keepHistory: false });
  const second = a.getRoom(roomId);
  assert.equal(second.invite, 'i2');
  assert.equal(second.keepHistory, false);
  assert.equal(second.savedAt, first.savedAt);
  const { roomId: r2 } = a.saveRoom({ name: 'r2', roomKey: KEY, keepHistory: true });
  a.markOpened(roomId, 100);
  a.markOpened(r2, 200);
  const list = a.listRooms();
  assert.deepEqual(list.map((r) => r.roomId), [r2, roomId]);
  assert.equal('roomKey' in list[0], false);
  assert.equal('invite' in list[0], false);
  a.setKeepHistory(r2, false);
  assert.equal(a.getRoom(r2).keepHistory, false);
  a.addMessage(roomId, { id: 'x', text: 't', time: 1, source: 'live', peerId: 'p' });
  a.removeRoom(roomId);
  assert.equal(a.getRoom(roomId), null);
  assert.deepEqual(a.listMessages(roomId), []);
  a.close();
});

test('rows: one row per (room, message ID), order and limit', () => {
  const dir = tmpDir();
  const a = openRoomArchive({ dir, protector: fakeProtector('A') });
  const { roomId: r1 } = a.saveRoom({ name: 'r1', roomKey: KEY, keepHistory: true });
  const { roomId: r2 } = a.saveRoom({ name: 'r2', roomKey: KEY, keepHistory: true });
  const m = { id: 'm1', from: 'u', text: 'hi', time: 5, own: false, source: 'live', peerId: null };
  assert.equal(a.addMessage(r1, m), true);
  assert.equal(a.addMessage(r1, m), false);
  assert.equal(a.addMessage(r2, m), true);
  assert.equal(a.listMessages(r1).length, 1);
  assert.equal(a.listMessages(r2).length, 1);
  assert.throws(() => a.addMessage(r1, { ...m, id: 'm2', source: 'other' }));
  a.addMessage(r1, { ...m, id: 'b', time: 3 });
  a.addMessage(r1, { ...m, id: 'a', time: 3 });
  a.addMessage(r1, { ...m, id: 'z', time: 9 });
  assert.deepEqual(a.listMessages(r1).map((x) => x.id), ['a', 'b', 'm1', 'z']);
  assert.deepEqual(a.listMessages(r1, { limit: 2 }).map((x) => x.id), ['m1', 'z']);
  assert.deepEqual(a.listMessages(r1)[0], { id: 'a', from: 'u', text: 'hi', time: 3, own: false, source: 'live', peerId: null });
  a.close();
  assert.throws(() => a.listMessages(r1), Error);
});

test('rows: plain open and wrong key cannot read, file has no plaintext', () => {
  const dir = tmpDir();
  seed(dir, fakeProtector('A'));
  const file = path.join(dir, 'archive.db');
  assert.equal(fs.readFileSync(file).includes(Buffer.from('secret-plaintext-xyz')), false);
  const plain = new Database(file);
  try {
    assert.throws(() => plain.prepare('SELECT body FROM messages').all(), /not a database/);
  } finally { plain.close(); }
  const wrong = new Database(file);
  try {
    wrong.pragma("cipher='sqlcipher'");
    wrong.pragma('legacy=4');
    wrong.pragma(`key='${'00'.repeat(32)}'`);
    assert.throws(() => wrong.prepare('SELECT body FROM messages').all(), /not a database/);
  } finally { wrong.close(); }
});

test('key: key unwraps but does not open the database (database-unreadable)', () => {
  const x = tmpDir();
  seed(x, fakeProtector('A'));
  const y = tmpDir();
  const b = openRoomArchive({ dir: y, protector: fakeProtector('A') });
  assert.equal(b.state().state, 'open');
  b.close();
  fs.copyFileSync(path.join(y, 'archive.key'), path.join(x, 'archive.key'));
  const before = snapshot(x);
  const a = openRoomArchive({ dir: x, protector: fakeProtector('A') });
  assert.deepEqual(a.state(), { state: 'locked', reason: 'database-unreadable' });
  a.close();
  assert.deepEqual(snapshot(x), before);
});

function openRoom(t, limits) {
  const dir = tmpDir();
  const a = openRoomArchive({ dir, protector: fakeProtector('k'), limits });
  // Close before the delete: Windows cannot delete an open database file.
  t.after(() => a.close());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { roomId } = a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  return { dir, a, roomId };
}

const row = (id, time, text = 't', from = 'u') => ({ id, from, text, time, source: 'live' });

test('limits: default values', () => {
  assert.deepEqual({ ...ARCHIVE_LIMITS }, { maxRows: 10000, maxBytes: 8388608, maxRowBytes: 65536 });
});

test('paging with before gives older rows in ascending order, limit clamps to 1..500', (t) => {
  const { a, roomId } = openRoom(t);
  for (let i = 1; i <= 10; i++) a.addMessage(roomId, row(`m${String(i).padStart(2, '0')}`, i));
  a.addMessage(roomId, row('a', 5));
  a.addMessage(roomId, row('z', 5));
  // Order by (time, msg_id): ... m04(4), a(5), m05(5), z(5), m06(6) ...
  assert.deepEqual(a.listMessages(roomId, { limit: 3, before: { time: 5, id: 'z' } }).map((x) => x.id), ['m04', 'a', 'm05']);
  assert.deepEqual(a.listMessages(roomId, { limit: 2, before: { time: 5, id: 'a' } }).map((x) => x.id), ['m03', 'm04']);
  assert.deepEqual(a.listMessages(roomId, { before: { time: 1, id: 'm01' } }), []);
  assert.equal(a.listMessages(roomId, { limit: 0 }).length, 1);
  assert.equal(a.listMessages(roomId, { limit: -5 }).length, 1);
  for (let i = 0; i < 600; i++) a.addMessage(roomId, row(`n${i}`, 100 + i));
  assert.equal(a.listMessages(roomId, { limit: 9999 }).length, 500);
});

test('clearMessages deletes the rows of one room and gives the IDs', (t) => {
  const { a, roomId } = openRoom(t);
  const other = a.saveRoom({ name: 'other', roomKey: KEY, userName: 'u' }).roomId;
  a.addMessage(roomId, row('x', 1));
  a.addMessage(roomId, row('y', 2));
  a.addMessage(other, row('x', 1));
  assert.deepEqual(a.clearMessages(roomId).sort(), ['x', 'y']);
  assert.deepEqual(a.listMessages(roomId), []);
  assert.equal(a.listMessages(other).length, 1);
  assert.deepEqual(a.roomUsage(roomId), { rows: 0, bytes: 0 });
  assert.equal(a.getRoom(roomId).name, 'room');
  assert.deepEqual(a.clearMessages(roomId), []);
});

test('row limit: the oldest rows by (time, msg_id) go', (t) => {
  const { a, roomId } = openRoom(t, { maxRows: 3 });
  a.addMessage(roomId, row('b', 1));
  a.addMessage(roomId, row('a', 1));
  a.addMessage(roomId, row('c', 2));
  assert.equal(a.addMessage(roomId, row('d', 3)), true);
  assert.deepEqual(a.listMessages(roomId).map((x) => x.id), ['b', 'c', 'd']);
  // An older row than all others is inserted, then pruned at once.
  assert.equal(a.addMessage(roomId, row('old', 0)), true);
  assert.deepEqual(a.listMessages(roomId).map((x) => x.id), ['b', 'c', 'd']);
  assert.equal(a.roomUsage(roomId).rows, 3);
});

test('byte limit: body plus sender in UTF-8 bytes, the oldest rows go', (t) => {
  const { a, roomId } = openRoom(t, { maxBytes: 20 });
  a.addMessage(roomId, row('1', 1, 'ää', 'u')); // 4 + 1 = 5
  a.addMessage(roomId, row('2', 2, 'abcd', 'u')); // 5
  a.addMessage(roomId, row('3', 3, 'abcd', null)); // 4
  assert.deepEqual(a.roomUsage(roomId), { rows: 3, bytes: 14 });
  a.addMessage(roomId, row('4', 4, 'abcdefgh', 'u')); // 9, total 23 > 20
  assert.deepEqual(a.listMessages(roomId).map((x) => x.id), ['2', '3', '4']);
  assert.deepEqual(a.roomUsage(roomId), { rows: 3, bytes: 18 });
});

test('row size limit: a larger row throws row-too-large and adds nothing', (t) => {
  const { a, roomId } = openRoom(t, { maxRowBytes: 10 });
  assert.equal(a.addMessage(roomId, row('ok', 1, 'abcdefghi', 'u')), true); // 10
  assert.throws(() => a.addMessage(roomId, row('big', 2, 'äbcdefghi', 'u')), (err) => {
    assert.ok(err instanceof RangeError);
    assert.equal(err.code, 'row-too-large');
    return true;
  });
  assert.deepEqual(a.listMessages(roomId).map((x) => x.id), ['ok']);
});

test('a closed archive throws on addMessage', (t) => {
  const { a, roomId } = openRoom(t);
  a.close();
  assert.throws(() => a.addMessage(roomId, row('x', 1)), /locked/);
});

test('250 rows: after a reopen, 200 newest rows, then one page of 50 older rows, each ID one time', (t) => {
  const dir = tmpDir();
  const p = fakeProtector('k');
  let a = openRoomArchive({ dir, protector: p });
  const { roomId } = a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  for (let i = 1; i <= 250; i++) a.addMessage(roomId, row(`m${String(i).padStart(3, '0')}`, 1000 + i, `line ${i}`));
  a.close();
  a = openRoomArchive({ dir, protector: p });
  t.after(() => a.close());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(a.state().state, 'open');
  const first = a.listMessages(roomId);
  assert.equal(first.length, 200);
  assert.equal(first[0].text, 'line 51');
  assert.equal(first[199].text, 'line 250');
  const page = a.listMessages(roomId, { limit: 100, before: { time: first[0].time, id: first[0].id } });
  assert.equal(page.length, 50);
  assert.equal(page[0].text, 'line 1');
  const ids = [...page, ...first].map((x) => x.id);
  assert.equal(new Set(ids).size, 250);
  assert.deepEqual(ids, Array.from({ length: 250 }, (_, i) => `m${String(i + 1).padStart(3, '0')}`));
});

test('a version 1 database opens and goes to version 2 with its rows', (t) => {
  const dir = tmpDir();
  const p = fakeProtector('k');
  const roomId = seed(dir, p);
  // Make the file a version 1 file: no index, user_version 1.
  const key = p.unwrap(Buffer.from(JSON.parse(fs.readFileSync(path.join(dir, 'archive.key'), 'utf8')).wrapped, 'base64'));
  const db = new Database(path.join(dir, 'archive.db'));
  db.pragma("cipher='sqlcipher'");
  db.pragma('legacy=4');
  db.pragma(`key='${key.toString('hex')}'`);
  db.exec('DROP INDEX IF EXISTS messages_order');
  db.pragma('user_version=1');
  db.close();
  const a = openRoomArchive({ dir, protector: p });
  t.after(() => a.close());
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(a.state().state, 'open');
  assert.equal(a.listMessages(roomId)[0].text, 'secret-plaintext-xyz');
});

test('named channels survive offline restart, share retention with General and remain private to the room credential', (t) => {
  const dir = tmpDir();
  const protector = fakeProtector('channels');
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  let a = openRoomArchive({ dir, protector, limits: {maxRows: 3} });
  t.after(() => { a.close(); fs.rmSync(dir, {recursive: true, force: true}); });
  const room = a.saveRoom({ name: 'Garage', roomKey: KEY, invite: 'one', userName: 'A', keepHistory: true }).roomId;
  const other = a.saveRoom({ name: 'Garage', roomKey: Buffer.alloc(32, 9), invite: 'two', userName: 'A', keepHistory: true }).roomId;
  a.saveChannels(room, [{id: first, name: 'Pictures'}, {id: second, name: 'Game night'}]);
  a.saveChannels(other, [{id: first, name: 'Other room'}]);
  const post = (id, time, channelId) => ({id, from: 'A', time, own: true, source: 'send', text: 'private-fixture-' + id, channelId});
  a.addMessage(room, post('evicted', 1, second));
  a.addMessage(room, post('named', 2, first));
  a.addMessage(room, post('general', 3));
  a.addMessage(room, post('newer', 4, first));
  assert.equal(a.addMessage(room, post('general', 5, first)), false);
  a.addMessage(other, post('other', 1, first));
  a.close();
  // A 0.7.0 reader's original query sees only General. Named bodies are encrypted on disk.
  assert.equal(fs.readFileSync(path.join(dir, 'archive.db')).includes(Buffer.from('private-fixture-')), false);
  const key = protector.unwrap(Buffer.from(JSON.parse(fs.readFileSync(path.join(dir, 'archive.key'))).wrapped, 'base64'));
  const db = new Database(path.join(dir, 'archive.db'));
  db.pragma("cipher='sqlcipher'");
  db.pragma('legacy=4');
  db.pragma(`key='${key.toString('hex')}'`);
  assert.equal(db.pragma('user_version', {simple: true}), 3);
  assert.deepEqual(db.prepare('SELECT msg_id FROM messages WHERE room_id=?').all(room), [{msg_id: 'general'}]);
  db.close();
  a = openRoomArchive({ dir, protector });
  assert.deepEqual(a.channels(room).map(c => c.name).sort(), ['Game night', 'Pictures']);
  assert.deepEqual(a.channels(other), [{id: first, name: 'Other room'}]);
  assert.deepEqual(a.listMessages(room, {channelId: first, limit: 1}).map(m => m.id), ['newer']);
  assert.deepEqual(a.listMessages(room, {channelId: first, before: {id: 'newer', time: 4}}).map(m => m.id), ['named']);
  assert.deepEqual(a.listMessages(room, {channelId: second}), []);
  assert.deepEqual(a.listMessages(room, {channelId: 'general'}).map(m => m.id), ['general']);
  assert.deepEqual(a.replayMessages(room).map(m => [m.id, m.channelId]), [['named',first],['general',undefined],['newer',first]]);
  assert.equal(a.clearMessages(room).length, 3);
  assert.equal(a.channels(room).length, 2);
  assert.deepEqual(a.replayMessages(room), []);
  a.removeRoom(room);
  assert.deepEqual(a.channels(room), []);
  assert.equal(a.listMessages(other).length, 1);
});

test('attachment bytes share row and room retention, and pruning removes the descriptor with its row', t => {
  const attachment = {
    id: crypto.randomUUID(), source: '12D3KooWDESEF99R85j6RjTNo9RTboTu35bUNHKEY8NtQ5BY4hhF',
    sha256: 'a'.repeat(64), size: 275, kind: 'image', name: 'car.png', expires: 2000000000000
  };
  const bytes = Buffer.byteLength(JSON.stringify(attachment)) + 2; // body and sender each occupy one byte
  const { a, roomId } = openRoom(t, { maxBytes: bytes, maxRowBytes: bytes });
  const msg = { ...row('card', 1, 'x', 'u'), attachment };
  a.addMessage(roomId, msg);
  assert.deepEqual(a.roomUsage(roomId), { rows: 1, bytes });
  assert.deepEqual(a.listMessages(roomId)[0].attachment, attachment);
  assert.throws(() => a.addMessage(roomId, { ...msg, id: 'long', text: 'xx' }), { code: 'row-too-large' });
  a.addMessage(roomId, row('next', 2, 'x', 'u'));
  assert.deepEqual(a.roomUsage(roomId), { rows: 1, bytes: 2 });
  // Reusing the pruned ID as text detects a side row left behind by deletion.
  a.addMessage(roomId, row('card', 3, 'x', 'u'));
  assert.equal(a.listMessages(roomId)[1].attachment, undefined);
  assert.equal(a.replayMessages(roomId).some(r => r.attachment), false);
});

test('verified download reference is local to the exact retained card, disappears on Clear, and never enters replay', t => {
  const dir = tmpDir(), protector = fakeProtector('download');
  const opened = openRoomArchive({ dir, protector });
  const { roomId } = opened.saveRoom({ name: 'Same', roomKey: KEY, keepHistory: true });
  const { roomId: other } = opened.saveRoom({ name: 'Same', roomKey: Buffer.alloc(32, 8), keepHistory: true });
  const d = { id: '12345678-1234-4234-a234-123456789abc', source: '12D3KooWQywidz6ZPBn4JkDYuVmkyMrteYfnWbxtDt6HoK1pRQ1N',
    sha256: 'a'.repeat(64), size: 3, kind: 'image', name: 'shot.png', expires: 123456 };
  const record = { id: 'post', text: 'a shot', time: 15, source: 'live', peerId: d.source, attachment: d };
  opened.addMessage(roomId, record); opened.addMessage(other, record);
  const file = path.join(dir, 'download.png');
  fs.writeFileSync(file, 'xyz');
  opened.rememberDownload(roomId, { ...d, size: 4 }, file);
  assert.equal(opened.getDownload(roomId, 'post', d.id), null);
  opened.rememberDownload(roomId, d, file);
  opened.close();
  const reopened = openRoomArchive({ dir, protector }); t.after(() => reopened.close());
  // Close before the delete: Windows cannot delete an open database file.
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.deepEqual(reopened.getDownload(roomId, 'post', d.id), { descriptor:d, path:file });
  assert.equal(reopened.getDownload(other, 'post', d.id), null);
  assert.equal(reopened.getDownload(roomId, 'post', 'another'), null);
  assert.equal(JSON.stringify(reopened.replayMessages(roomId)).includes(file), false);
  assert.equal(JSON.stringify(reopened.listMessages(roomId)).includes(file), false);
  reopened.clearMessages(roomId);
  assert.equal(reopened.getDownload(roomId, 'post', d.id), null);
  assert.equal(fs.readFileSync(file, 'utf8'), 'xyz');
});

// Asynchronous protector (Electron 45 safeStorage *Async calls). unwrap gives { value, reEncrypt }.
// It reads the prefixes `${id}:` (old data) and `${id}2:` (new data). wrap writes `${id}2:` when newWrap is true.
function asyncProtector(id, { reEncrypt = false, newWrap = false } = {}) {
  const p = {
    calls: { wrap: 0, unwrap: 0 },
    available: async () => true,
    wrap: async (buf) => { p.calls.wrap++; return Buffer.concat([Buffer.from(newWrap ? `${id}2:` : `${id}:`), buf]); },
    unwrap: async (buf) => {
      p.calls.unwrap++;
      for (const pre of [Buffer.from(`${id}2:`), Buffer.from(`${id}:`)]) {
        if (buf.subarray(0, pre.length).equals(pre)) return { value: Buffer.from(buf.subarray(pre.length)), reEncrypt };
      }
      throw new Error('cannot unwrap');
    },
  };
  return p;
}

// Windows cannot delete an open database file: one after hook closes each kept store, then deletes the folders.
function cleanup(t, ...dirs) {
  const stores = [];
  t.after(() => {
    for (const s of stores) s.close();
    for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
  });
  return s => { stores.push(s); return s; };
}

const wrappedKey = dir => Buffer.from(JSON.parse(fs.readFileSync(path.join(dir, 'archive.key'), 'utf8')).wrapped, 'base64');

test('async protector: a new archive, then a reopen with the same lines', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const p = asyncProtector('A');
  const a = await openRoomArchiveAsync({ dir, protector: p });
  assert.deepEqual(a.state(), { state: 'open', reason: null });
  const { roomId } = a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  a.addMessage(roomId, { id: 'm1', from: 'u', text: 'line one', time: 1, own: true, source: 'send' });
  a.close();
  const b = await openRoomArchiveAsync({ dir, protector: p });
  keep(b);
  assert.deepEqual(b.state(), { state: 'open', reason: null });
  assert.deepEqual(b.listMessages(roomId).map(m => m.text), ['line one']);
  assert.deepEqual(p.calls, { wrap: 1, unwrap: 1 });
});

test('async protector: a key from a synchronous protector opens (old profile)', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const roomId = seed(dir, fakeProtector('A'));
  const p = asyncProtector('A');
  const a = await openRoomArchiveAsync({ dir, protector: p });
  keep(a);
  assert.equal(a.state().state, 'open');
  assert.deepEqual(a.listMessages(roomId).map(m => m.text), ['secret-plaintext-xyz']);
  assert.equal(p.calls.wrap, 0, 'no reEncrypt: the key file stays');
});

test('async protector: reEncrypt writes the key again one time, and the new key opens', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const roomId = seed(dir, fakeProtector('A'));
  assert.equal(wrappedKey(dir).subarray(0, 2).toString(), 'A:');
  const p = asyncProtector('A', { reEncrypt: true, newWrap: true });
  const a = await openRoomArchiveAsync({ dir, protector: p });
  assert.equal(a.state().state, 'open');
  assert.equal(p.calls.wrap, 1);
  assert.equal(fs.existsSync(path.join(dir, 'archive.key.tmp')), false);
  assert.equal(wrappedKey(dir).subarray(0, 3).toString(), 'A2:');
  a.close();
  const b = await openRoomArchiveAsync({ dir, protector: asyncProtector('A') });
  keep(b);
  assert.equal(b.state().state, 'open');
  assert.deepEqual(b.listMessages(roomId).map(m => m.text), ['secret-plaintext-xyz']);
});

test('async protector: no reEncrypt when the database does not open', async (t) => {
  const x = tmpDir();
  const y = tmpDir();
  const keep = cleanup(t, x, y);
  seed(x, fakeProtector('A'));
  seed(y, fakeProtector('A'));
  // The key file of y with the database of x: the key unwraps, the database does not open.
  fs.copyFileSync(path.join(x, 'archive.db'), path.join(y, 'archive.db'));
  const keyBefore = fs.readFileSync(path.join(y, 'archive.key'), 'utf8');
  const p = asyncProtector('A', { reEncrypt: true, newWrap: true });
  const a = keep(await openRoomArchiveAsync({ dir: y, protector: p }));
  assert.deepEqual(a.state(), { state: 'locked', reason: 'database-unreadable' });
  assert.equal(p.calls.wrap, 0);
  assert.equal(fs.readFileSync(path.join(y, 'archive.key'), 'utf8'), keyBefore);
});

test('async protector: a rejected unwrap locks, unlockAsync opens later, 2 calls share one open', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const roomId = seed(dir, fakeProtector('A'));
  const p = asyncProtector('B');
  const a = await openRoomArchiveAsync({ dir, protector: p });
  keep(a);
  assert.deepEqual(a.state(), { state: 'locked', reason: 'key-unwrap-failed' });
  const ok = asyncProtector('A');
  p.unwrap = ok.unwrap;
  const [r1, r2] = await Promise.all([a.unlockAsync(), a.unlockAsync()]);
  assert.deepEqual(r1, { state: 'open', reason: null });
  assert.deepEqual(r2, { state: 'open', reason: null });
  assert.equal(ok.calls.unwrap, 1);
  assert.deepEqual(a.listMessages(roomId).map(m => m.text), ['secret-plaintext-xyz']);
});

test('async protector: unavailable gives the state unavailable and makes no file', async (t) => {
  const root = tmpDir();
  const dir = path.join(root, 'sub');
  cleanup(t, root);
  const a = await openRoomArchiveAsync({ dir, protector: { available: async () => false, wrap: async b => b, unwrap: async b => b } });
  assert.deepEqual(a.state(), { state: 'unavailable', reason: 'protection-unavailable' });
  assert.equal(fs.existsSync(dir), false);
});

test('openRoomArchive (synchronous) refuses an asynchronous protector', () => {
  const dir = tmpDir();
  try {
    assert.throws(() => openRoomArchive({ dir, protector: asyncProtector('A') }), /asynchronous/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('first start race: two opens of one new folder share one key, and a third open reads both lines', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const base = asyncProtector('A');
  let releaseFirst;
  const firstGate = new Promise(r => { releaseFirst = r; });
  let secondWrapped;
  const secondDone = new Promise(r => { secondWrapped = r; });
  // The wrap of the first archive resolves after the wrap of the second archive.
  const p1 = { ...base, wrap: async (buf) => { const w = await base.wrap(buf); await firstGate; return w; } };
  const p2 = { ...base, wrap: async (buf) => { const w = await base.wrap(buf); secondWrapped(); return w; } };
  const first = openRoomArchiveAsync({ dir, protector: p1 });
  const second = openRoomArchiveAsync({ dir, protector: p2 });
  await secondDone;
  const b = keep(await second);
  releaseFirst();
  const a = keep(await first);
  assert.deepEqual(a.state(), { state: 'open', reason: null });
  assert.deepEqual(b.state(), { state: 'open', reason: null });
  const { roomId } = a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  a.addMessage(roomId, { id: 'm1', from: 'u', text: 'from first', time: 1, own: true, source: 'send' });
  b.addMessage(roomId, { id: 'm2', from: 'u', text: 'from second', time: 2, own: true, source: 'send' });
  a.close();
  b.close();
  const c = keep(await openRoomArchiveAsync({ dir, protector: asyncProtector('A') }));
  assert.deepEqual(c.state(), { state: 'open', reason: null });
  assert.deepEqual(c.listMessages(roomId).map(m => m.text), ['from first', 'from second']);
  assert.deepEqual(fs.readdirSync(dir).filter(f => f.endsWith('.tmp')), []);
});

// A model of the Windows safeStorage key (Chromium os_crypt). Each run of the app has its key in memory. The key gets
// to the disk only at commit() (Chromium writes "Local State" about 10 s after the first start of a data folder). A new
// run loads the key from the disk, or makes a new key when the disk has none. durable() reads the disk, like
// makeProtector reads "Local State".
function osCryptRun(disk, { reEncrypt = false } = {}) {
  const key = disk.key ?? crypto.randomBytes(8).toString('hex');
  return {
    key,
    available: async () => true,
    durable: async () => disk.key !== null,
    wrap: async (buf) => Buffer.concat([Buffer.from(`${key}:`), buf]),
    unwrap: async (buf) => {
      const pre = Buffer.from(`${key}:`);
      if (!buf.subarray(0, pre.length).equals(pre)) throw new Error('cannot unwrap');
      return { value: Buffer.from(buf.subarray(pre.length)), reEncrypt };
    },
    commit: () => { disk.key = key; },
  };
}

const keyJson = dir => JSON.parse(fs.readFileSync(path.join(dir, 'archive.key'), 'utf8'));

test('kill before the safeStorage key is on disk: the next start opens a new archive and keeps the old files', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const disk = { key: null };
  // Run 1 (a new data folder): the archive opens and saves a room. Then a kill: no commit of the safeStorage key.
  const a = await openRoomArchiveAsync({ dir, protector: osCryptRun(disk) });
  assert.deepEqual(a.state(), { state: 'open', reason: null });
  a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  a.close();
  const before = snapshot(dir);
  // Run 2: a new safeStorage key. The old key file can never unwrap again.
  const run2 = osCryptRun(disk);
  const b = keep(await openRoomArchiveAsync({ dir, protector: run2 }));
  assert.deepEqual(b.state(), { state: 'open', reason: null });
  assert.deepEqual(b.listRooms(), []);
  const lost = b.lostFiles();
  assert.deepEqual(lost.map(f => path.extname(f)).sort(), ['.db', '.key']);
  for (const f of lost) {
    assert.match(f, /^archive\.lost-\d{8}T\d{6}Z-[0-9a-f]{6}\.(db|key)$/);
    assert.equal(fs.readFileSync(path.join(dir, f)).toString('hex'), before[`archive${path.extname(f)}`], `${f} is the old file`);
  }
  const { roomId } = b.saveRoom({ name: 'room 2', roomKey: KEY, userName: 'u' });
  // Chromium writes "Local State": the pending field goes.
  assert.equal(keyJson(dir).pending, true);
  assert.equal(await b.checkPending(), false);
  run2.commit();
  assert.equal(await b.checkPending(), true);
  assert.equal(keyJson(dir).pending, undefined);
  b.close();
  // Run 3 loads the key from the disk: the new archive opens, and the old files stay.
  const c = keep(await openRoomArchiveAsync({ dir, protector: osCryptRun(disk) }));
  assert.deepEqual(c.state(), { state: 'open', reason: null });
  assert.equal(c.getRoom(roomId).name, 'room 2');
  assert.equal(c.lostFiles(), null);
  for (const f of lost) assert.equal(fs.existsSync(path.join(dir, f)), true);
});

test('pending key: a run that stops after the commit keeps its archive, and the next open removes pending', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const disk = { key: null };
  const run1 = osCryptRun(disk);
  const a = await openRoomArchiveAsync({ dir, protector: run1 });
  const { roomId } = a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  // A normal quit writes "Local State" before the timer of the archive sees it.
  run1.commit();
  a.close();
  assert.equal(keyJson(dir).pending, true);
  const b = keep(await openRoomArchiveAsync({ dir, protector: osCryptRun(disk) }));
  assert.deepEqual(b.state(), { state: 'open', reason: null });
  assert.equal(b.getRoom(roomId).name, 'room');
  assert.equal(b.lostFiles(), null);
  assert.equal(keyJson(dir).pending, undefined);
  assert.deepEqual(fs.readdirSync(dir).filter(f => f.startsWith('archive.lost-') || f.endsWith('.tmp')), []);
});

test('pending key: the timer removes pending after the commit', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const disk = { key: null };
  const run1 = osCryptRun(disk);
  const a = keep(await openRoomArchiveAsync({ dir, protector: run1, confirm: { stepMs: 10, tries: 500 } }));
  assert.equal(keyJson(dir).pending, true);
  await new Promise(r => setTimeout(r, 50));
  assert.equal(keyJson(dir).pending, true);
  run1.commit();
  for (let i = 0; i < 200 && keyJson(dir).pending; i++) await new Promise(r => setTimeout(r, 10));
  assert.equal(keyJson(dir).pending, undefined);
  assert.equal(a.state().state, 'open');
});

test('a key on disk at the first start has no pending field; a key that does not unwrap later stays locked', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const disk = { key: null };
  osCryptRun(disk).commit();
  const a = await openRoomArchiveAsync({ dir, protector: osCryptRun(disk) });
  a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  a.close();
  assert.equal(keyJson(dir).pending, undefined);
  const before = snapshot(dir);
  // An other safeStorage key (an other Windows account or PC): the lock of the old versions, all files stay.
  const b = keep(await openRoomArchiveAsync({ dir, protector: osCryptRun({ key: null }) }));
  assert.deepEqual(b.state(), { state: 'locked', reason: 'key-unwrap-failed' });
  assert.equal(b.lostFiles(), null);
  assert.deepEqual(snapshot(dir), before);
});

test('pending key that does not unwrap while the protector key is on disk: the lock stays and each file stays', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const disk = { key: null };
  const run1 = osCryptRun(disk);
  const a = await openRoomArchiveAsync({ dir, protector: run1 });
  a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  // A normal quit before the timer removed pending: the key of run 1 is on disk.
  run1.commit();
  a.close();
  assert.equal(keyJson(dir).pending, true);
  const before = snapshot(dir);
  // Run 2: the unwrap fails (a transient failure), but durable() is true. The cause is not clear: no move.
  const run2 = osCryptRun(disk);
  const unwrap = run2.unwrap;
  run2.unwrap = async () => { throw new Error('transient'); };
  const b = keep(await openRoomArchiveAsync({ dir, protector: run2 }));
  assert.deepEqual(b.state(), { state: 'locked', reason: 'key-unwrap-failed' });
  assert.equal(b.lostFiles(), null);
  assert.deepEqual(snapshot(dir), before);
  run2.unwrap = unwrap;
  assert.deepEqual(await b.unlockAsync(), { state: 'open', reason: null });
  assert.equal(b.listRooms().length, 1);
});

test('pending key that does not unwrap: a failed rename keeps the lock and each file',
  { skip: process.platform !== 'win32' && 'needs the Windows file lock' }, async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const disk = { key: null };
  const a = await openRoomArchiveAsync({ dir, protector: osCryptRun(disk) });
  a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  a.close();
  const before = snapshot(dir);
  // An other process has the database open: Windows refuses the rename.
  const holder = new Database(path.join(dir, 'archive.db'));
  t.after(() => { try { holder.close(); } catch { /* closed */ } });
  const b = keep(await openRoomArchiveAsync({ dir, protector: osCryptRun(disk) }));
  assert.deepEqual(b.state(), { state: 'locked', reason: 'key-unwrap-failed' });
  assert.equal(b.lostFiles(), null);
  assert.deepEqual(snapshot(dir), before);
  holder.close();
  // With the database free, the open puts the files aside.
  assert.deepEqual(await b.unlockAsync(), { state: 'open', reason: null });
  assert.equal(b.lostFiles().length, 2);
});

test('reEncrypt keeps the old wrapped key: a new protector key that never got to the disk does not lock', async (t) => {
  const dir = tmpDir();
  const keep = cleanup(t, dir);
  const roomId = seed(dir, fakeProtector('A'));
  // Run 2 wraps the key again with a protector key that a kill then loses.
  const a = await openRoomArchiveAsync({ dir, protector: asyncProtector('A', { reEncrypt: true, newWrap: true }) });
  assert.equal(a.state().state, 'open');
  a.close();
  assert.equal(wrappedKey(dir).subarray(0, 3).toString(), 'A2:');
  // Run 3 has only the old protector key ('A:'): the old wrapped value opens, and the key is wrapped again.
  const b = keep(openRoomArchive({ dir, protector: fakeProtector('A') }));
  assert.deepEqual(b.state(), { state: 'open', reason: null });
  assert.equal(b.listMessages(roomId)[0].text, 'secret-plaintext-xyz');
  assert.equal(wrappedKey(dir).subarray(0, 2).toString(), 'A:');
});

test('Bug 5: saveChannels keeps the first valid name per UUID', (t) => {
  const { a, roomId } = openRoom(t);
  const id = crypto.randomUUID();
  a.saveChannels(roomId, [{ id, name: 'Lobby' }]);
  a.saveChannels(roomId, [{ id, name: '!' }]);
  assert.deepEqual(a.channels(roomId), [{ id, name: 'Lobby' }]);
});

test('archive opens SQLite in WAL mode with busy_timeout so concurrent writer locks wait instead of throwing SQLITE_BUSY', { timeout: 10000 }, async () => {
  const dir = tmpDir();
  const p = fakeProtector('k');
  const a = openRoomArchive({ dir, protector: p });
  const { roomId } = a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  a.addMessage(roomId, row('m1', 1, 'hello', 'u'));
  let child;
  try {
    const key = p.unwrap(Buffer.from(JSON.parse(fs.readFileSync(path.join(dir, 'archive.key'), 'utf8')).wrapped, 'base64'));
    const db2 = new Database(path.join(dir, 'archive.db'));
    try {
      db2.pragma("cipher='sqlcipher'");
      db2.pragma('legacy=4');
      db2.pragma(`key='${key.toString('hex')}'`);
      assert.equal(db2.pragma('journal_mode', { simple: true }), 'wal');
    } finally {
      db2.close();
    }
    const script = `
      import Database from 'better-sqlite3-multiple-ciphers';
      import path from 'node:path';
      const db = new Database(path.join(process.env.TEST_DIR, 'archive.db'));
      db.pragma("cipher='sqlcipher'");
      db.pragma('legacy=4');
      db.pragma("key='" + process.env.TEST_KEY + "'");
      db.pragma('busy_timeout=5000');
      db.exec('BEGIN IMMEDIATE');
      db.prepare("INSERT INTO room_notes(room_id,note_id,kind,body,time) VALUES(?, 'lock-note', 'presence', 'hi', 1)").run(process.env.TEST_ROOM);
      process.stdout.write('LOCKED\\n');
      await new Promise(r => setTimeout(r, 250));
      db.exec('COMMIT');
      db.close();
    `;
    child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      env: { ...process.env, TEST_DIR: dir, TEST_KEY: key.toString('hex'), TEST_ROOM: roomId },
      stdio: ['ignore', 'pipe', 'pipe']
    });
    let out = '';
    let err = '';
    child.stdout.on('data', d => { out += d.toString(); });
    child.stderr.on('data', d => { err += d.toString(); });
    const deadline = Date.now() + 5000;
    while (!out.includes('LOCKED') && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 20));
    }
    assert.ok(out.includes('LOCKED'), `child locked database (${err})`);
    assert.equal(a.addMessage(roomId, row('m2', 2, 'after-lock', 'u')), true);
    const code = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', resolve);
    });
    assert.equal(code, 0, `child exited cleanly (${err})`);
  } finally {
    if (child && child.exitCode === null) child.kill();
    a.close();
    await new Promise(r => setTimeout(r, 50));
    try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* Windows temp cleanup */ }
  }
});

test('addMessage maintains incremental row and byte usage without full-room aggregate scans on every insert', { timeout: 10000 }, (t) => {
  const origPrepare = Database.prototype.prepare;
  let usageScans = 0;
  Database.prototype.prepare = function patchedPrepare(sql, ...rest) {
    const stmt = origPrepare.call(this, sql, ...rest);
    if (typeof sql === 'string' && /sum\(/i.test(sql) && /archived_messages/i.test(sql)) {
      const origGet = stmt.get.bind(stmt);
      stmt.get = (...args) => { usageScans++; return origGet(...args); };
    }
    return stmt;
  };
  t.after(() => { Database.prototype.prepare = origPrepare; });

  const dir = tmpDir();
  const p = fakeProtector('k');
  let a = openRoomArchive({ dir, protector: p, limits: { maxRows: 60, maxBytes: 100000 } });
  let b;
  t.after(() => {
    try { a?.close(); } catch {}
    try { b?.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const { roomId } = a.saveRoom({ name: 'room', roomKey: KEY, userName: 'u' });
  const ch = crypto.randomUUID();
  a.saveChannels(roomId, [{ id: ch, name: 'Media' }]);
  const attachment = {
    id: crypto.randomUUID(), source: '12D3KooWDESEF99R85j6RjTNo9RTboTu35bUNHKEY8NtQ5BY4hhF',
    sha256: 'a'.repeat(64), size: 120, kind: 'image', name: 'pic.png', expires: 2000000000000
  };
  for (let i = 0; i < 40; i++) {
    const item = i === 10
      ? { id: `m${i}`, from: 'u', text: 'ää', time: 100 + i, source: 'live', attachment }
      : { id: `m${i}`, from: 'u', text: i % 2 === 0 ? 'ää' : 'abc', time: 100 + i, source: 'live', channelId: i % 3 === 0 ? ch : null };
    assert.equal(a.addMessage(roomId, item), true);
  }
  // Duplicate IDs should not add to usage or rescan.
  assert.equal(a.addMessage(roomId, row('m0', 999, 'dup', 'u')), false);
  assert.equal(a.addMessage(roomId, row('m1', 999, 'dup', 'u')), false);
  assert.equal(usageScans, 1, 'initializes room usage with at most one scan per opened room DB');
  const expected = a.roomUsage(roomId);
  assert.equal(usageScans, 1);

  for (let i = 40; i < 65; i++) {
    assert.equal(a.addMessage(roomId, row(`m${i}`, 100 + i, `msg-${i}`, 'u')), true);
  }
  a.addOutbox(roomId, { id: 'out1', text: 'queued-outbox', time: 500 }, 10);
  assert.ok(a.deliverOutbox(roomId, 'out1', 'u'));
  const afterPrune = a.roomUsage(roomId);
  assert.equal(afterPrune.rows, 60);
  assert.equal(usageScans, 1, 'row-limit pruning and deliverOutbox do not trigger extra full-room scans');
  a.close();
  a = null;

  b = openRoomArchive({ dir, protector: p, limits: { maxRows: 60, maxBytes: 100000 } });
  usageScans = 0;
  assert.deepEqual(b.roomUsage(roomId), afterPrune);
  assert.equal(usageScans, 1);
  b.clearMessages(roomId);
  assert.deepEqual(b.roomUsage(roomId), { rows: 0, bytes: 0 });
  assert.equal(b.addMessage(roomId, row('after-clear', 1000, 'fresh', 'u')), true);
  assert.deepEqual(b.roomUsage(roomId), { rows: 1, bytes: 6 });
  assert.equal(usageScans, 1, 'clearMessages updates cache without rescanning');
  b.close();
  b = null;

  // Byte-limit pruning also matches SQLite ground truth on reopen.
  const dir2 = tmpDir();
  const c = openRoomArchive({ dir: dir2, protector: p, limits: { maxRows: 100, maxBytes: 25 } });
  let d;
  t.after(() => {
    try { c?.close(); } catch {}
    try { d?.close(); } catch {}
    fs.rmSync(dir2, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
  const r2 = c.saveRoom({ name: 'bytes-room', roomKey: KEY, userName: 'u' }).roomId;
  for (let i = 0; i < 8; i++) c.addMessage(r2, row(`b${i}`, i + 1, 'hello!!', 'u'));
  const cachedBytes = c.roomUsage(r2);
  c.close();
  d = openRoomArchive({ dir: dir2, protector: p, limits: { maxRows: 100, maxBytes: 25 } });
  assert.deepEqual(d.roomUsage(r2), cachedBytes);
  assert.ok(cachedBytes.bytes <= 25);
});
