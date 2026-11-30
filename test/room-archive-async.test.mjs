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

