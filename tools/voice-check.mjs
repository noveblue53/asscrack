// In-app check of the voice settings on 127.0.0.1: two app copies (A, B) in one LAN room on this PC.
// A's microphone is "Microphone (Steam Streaming Microphone)"; a separate process plays noise bursts into it.
// All outputs go to "Speakers (Steam Streaming Speakers)" (a virtual device, no sound).
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const app = path.resolve(process.argv[2] || '.');
const base = path.resolve(process.argv[3] || path.join(path.dirname(fileURLToPath(import.meta.url)), 'run'));
const mode = process.argv[4] || 'fixed'; // 'fixed' | 'baseline'
const electron = path.join(app, 'node_modules', 'electron', 'dist', 'electron.exe');
const aecMain = path.join(path.dirname(fileURLToPath(import.meta.url)), 'voice-check-aec.mjs');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const procs = [];

function checkSharedHardware() {
  if (process.platform !== 'win32') return;
  const selfRoot = app.replace(/'/g, "''");
  const out = execFileSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-Command',
    `@(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -eq 'electron' -and $_.Path -and (-not $_.Path.StartsWith('${selfRoot}', [StringComparison]::OrdinalIgnoreCase)) } | Select-Object Id, Path) | ConvertTo-Json -Compress`
  ], { encoding: 'utf8' }).trim();
  if (!out || out === 'null' || out === '[]') return;
  throw new Error(`Other electron.exe process running outside repo: ${out}`);
}

function isPortFree(port) {
  return new Promise(resolve => {
    const s = net.createServer();
    s.unref();
    s.once('error', () => resolve(false));
    s.listen(port, '127.0.0.1', () => s.close(() => resolve(true)));
  });
}

async function pickTwoPorts() {
  const picked = [];
  for (let p = 9531; p <= 9599 && picked.length < 2; p++) {
    if (await isPortFree(p)) picked.push(p);
  }
  if (picked.length < 2) throw new Error('No two free CDP ports in 9500-9599');
  return picked;
}

function cleanEnv(extra = {}) {
  const env = { ...process.env, ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  return env;
}

function killPid(pid) {
  if (!pid) return;
  try {
    if (process.platform === 'win32') execFileSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(pid, 'SIGKILL');
  } catch { /* already exited */ }
}

function start(name, port) {
  const d = path.join(base, name);
  rmSync(d, { recursive: true, force: true });
  const fakeAppData = path.join(d, 'fake-appdata');
  mkdirSync(path.join(d, 'logs'), { recursive: true });
  mkdirSync(fakeAppData, { recursive: true });
  const p = spawn(
    electron,
    [app, '--profile', path.join(d, 'profile'), '--log-dir', path.join(d, 'logs'), `--remote-debugging-port=${port}`],
    { stdio: 'ignore', env: cleanEnv({ APPDATA: fakeAppData }) }
  );
  procs.push(p);
  return p;
}

async function waitForCdp(port, timeoutMs = 20000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find(t => t.type === 'page' && t.url.endsWith('/index.html'));
      if (page?.webSocketDebuggerUrl) return page;
    } catch { /* retrying */ }
    await sleep(200);
  }
  throw new Error(`CDP target not ready on port ${port}`);
}

async function evalIn(port, expression) {
  const page = await waitForCdp(port);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true, userGesture: true } }));
  const msg = await new Promise(res => { ws.onmessage = e => { const m = JSON.parse(e.data); if (m.id === 1) res(m); }; });
  ws.close();
  if (msg.result?.exceptionDetails) throw new Error(JSON.stringify(msg.result.exceptionDetails));
  return msg.result?.result?.value;
}

const log = (...a) => console.log(...a.map(x => typeof x === 'string' ? x : JSON.stringify(x)));

function startPlayer(tag, cfg) {
  const ud = path.join(base, `ud-${tag}`);
  rmSync(ud, { recursive: true, force: true });
  const p = spawn(electron, [aecMain, `--user-data-dir=${ud}`], {
    stdio: 'ignore',
    env: cleanEnv({ AEC_CFG: cfg, APPDATA: path.join(base, `fake-appdata-${tag}`) })
  });
  procs.push(p);
  return p;
}

let A, B;
let failed = false;
try {
  checkSharedHardware();
  [A, B] = await pickTwoPorts();
  log('CDP ports', { A, B, mode });

  const login = (port, name) => evalIn(port, `(async()=>{document.getElementById('username').value='${name}';const t=document.getElementById('room-type');t.value='lan';t.dispatchEvent(new Event('change'));document.getElementById('room').value='voicecheck';document.getElementById('login').click();await new Promise(r=>setTimeout(r,3000));return document.getElementById('peers').textContent.replace(/\\s+/g,' ')})()`);
  const peersText = `[...document.querySelectorAll('#peers li')].map(li=>li.textContent.replace(/ +/g,' ').trim()).join(' | ')`;
  const joinWith = (port, name, code) => evalIn(port, `(async()=>{document.getElementById('username').value='${name}';const t=document.getElementById('room-type');t.value='join';t.dispatchEvent(new Event('change'));const f=document.getElementById('invite-input');f.value=${JSON.stringify(code)};f.dispatchEvent(new Event('input'));document.getElementById('login').click();for(let i=0;i<60&&document.querySelectorAll('#peers li').length<2;i++)await new Promise(r=>setTimeout(r,500));return ${peersText}})()`);
  const devicePick = `(async()=>{const d=await window.voice.devices();const i=d.inputs.find(x=>/Steam Streaming Microphone/.test(x.label));const o=d.outputs.find(x=>/Steam Streaming Speakers/.test(x.label));return {i:i&&i.id,o:o&&o.id,inputs:d.inputs.length,outputs:d.outputs.length}})()`;
  const bytesFrom = port => evalIn(port, `(async()=>{const s=await window.voice.stats();return Object.values(s).reduce((t,x)=>t+x.bytesReceived,0)})()`);
  async function bytesDelta(ms) { const b0 = await bytesFrom(B); await sleep(ms); return (await bytesFrom(B)) - b0; }
  const setA = patch => evalIn(A, `window.asscrack.setVoiceSettings(${JSON.stringify(patch)}).then(s=>window.voice.applySettings(s))`);
  const readMeter = () => evalIn(A, `(async()=>{const l=[];for(let i=0;i<15;i++){await new Promise(r=>setTimeout(r,100));l.push(Math.round(window.voice.state().inputLevel))}return {levels:l,max:Math.max(...l),min:Math.min(...l),fill:document.getElementById('vs-meter-fill').style.width,line:document.getElementById('vs-meter-line').style.left}})()`);

  start('a', A); start('b', B);
  await Promise.all([waitForCdp(A), waitForCdp(B)]);
  for (const port of [A, B]) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (await evalIn(port, `Boolean(document.getElementById('username') && window.asscrack?.getDeviceId)`).catch(() => false)) break;
      await sleep(100);
    }
  }

  log('A peers', await login(A, 'Avoice'));
  const deviceB = await evalIn(B, `window.asscrack.getDeviceId()`);
  const code = await evalIn(A, `window.asscrack.createMemberInvite(${JSON.stringify(deviceB)}, false)`);
  log('B device', deviceB.slice(0, 12), 'invite', typeof code === 'string' ? code.slice(0, 12) + '...' : code);
  log('B peers', await joinWith(B, 'Bvoice', code));
  log('A peers after B', await evalIn(A, peersText));
  log('A open panel', await evalIn(A, `(async()=>{document.getElementById('voice-settings-toggle').click();await new Promise(r=>setTimeout(r,2500));return {open:!document.getElementById('voice-settings').hidden,state:window.voice.state(),settings:window.voice.settings(),inputs:document.getElementById('vs-input').options.length,firstInput:document.getElementById('vs-input').options[1]?.textContent}})()`));
  const da = await evalIn(A, devicePick);
  const db = await evalIn(B, devicePick);
  log('devices A', { found: !!da.i && !!da.o, inputs: da.inputs, outputs: da.outputs }, 'B', { found: !!db.o });
  assert.ok(da.i && da.o && db.o, 'Steam Streaming audio devices must be present');

  await setA({ inputDeviceId: da.i, outputDeviceId: da.o, vadThresholdDb: -50 });
  await evalIn(B, `window.asscrack.setVoiceSettings({outputDeviceId:${JSON.stringify(db.o)}}).then(s=>window.voice.applySettings(s))`);

  let player = startPlayer('player-full', 'play');
  await sleep(5000);
  const meterFull = await readMeter();
  log('A meter (AGC on, gain 1)', meterFull);
  log('join', await evalIn(A, `window.voice.join().then(()=>window.voice.state().inVoice)`), await evalIn(B, `window.voice.join().then(()=>window.voice.state().inVoice)`));
  await sleep(3000);
  const vad50 = await bytesDelta(3000);
  log('VAD -50 dB: bytes at B in 3 s', vad50, 'A transmitting', await evalIn(A, 'window.voice.state().transmitting'));
  assert.ok(vad50 > 0, `expected > 0 bytes at VAD -50 dB, got ${vad50}`);

  await evalIn(A, `window.asscrack.setPresence({state:'dnd',note:''}).then(()=>true)`);
  await sleep(500);
  const dndState = await evalIn(A, `window.asscrack.getPresence().then(p=>p&&p.self&&p.self.state)`);
  log('A presence after setPresence', dndState);
  const dndBytes = await bytesDelta(3000);
  log('DND on A, VAD -50 dB: bytes at B in 3 s', dndBytes, 'A settings mode', await evalIn(A, 'window.voice.settings().mode'), 'A muted line', await evalIn(A, `document.getElementById('mute').getAttribute('aria-pressed')`));
  assert.ok(dndBytes > 0, `expected > 0 bytes during DND, got ${dndBytes}`);

  if (mode === 'fixed') {
    // Switch to attenuated burst (~ -26 dBFS) with AGC off so the -10 dB ceiling sits clearly above the signal peak.
    killPid(player.pid);
    player = startPlayer('player-vad', 'play-vad');
    await setA({ autoGainControl: false, vadThresholdDb: -50 });
    await sleep(4000);
    const meterVad = await readMeter();
    log('A meter (AGC off, gain 0.15)', meterVad);
    const vad50Controlled = await bytesDelta(3000);
    log('VAD -50 dB (controlled signal): bytes at B in 3 s', vad50Controlled);
    assert.ok(vad50Controlled > 0, `expected > 0 bytes at VAD -50 dB (controlled), got ${vad50Controlled}`);
    await setA({ vadThresholdDb: -10 });
    await sleep(1000);
    const vad10 = await bytesDelta(3000);
    log('VAD -10 dB (above controlled signal): bytes at B in 3 s', vad10);
    assert.equal(vad10, 0, `expected 0 bytes at VAD -10 dB, got ${vad10}`);
    // Restore default AGC and full-level player for PTT / NS / Escape / Leave checks.
    killPid(player.pid);
    player = startPlayer('player-full2', 'play');
    await setA({ autoGainControl: true, vadThresholdDb: -50 });
    await sleep(4000);
  } else {
    await setA({ vadThresholdDb: -10 });
    await sleep(1000);
    const meterHigh = await readMeter();
    const vad10 = await bytesDelta(3000);
    log('BASELINE VAD -10 dB (AGC on, gain 1): bytes at B in 3 s', vad10, 'meter', meterHigh);
  }

  await setA({ pttKey: 'KeyJ', pttGlobal: false });
  await evalIn(A, `(async()=>{document.getElementById('vs-mode-ptt').click();await new Promise(r=>setTimeout(r,500));return true})()`);
  await sleep(1000);
  const pttNoKey = await bytesDelta(3000);
  log('PTT, no key: bytes at B in 3 s', pttNoKey, 'panel ptt key', await evalIn(A, `document.getElementById('vs-ptt-key').textContent + ' / ' + document.getElementById('vs-ptt-note').textContent`));
  assert.equal(pttNoKey, 0, `expected 0 bytes in PTT without key, got ${pttNoKey}`);
  await evalIn(A, `window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyJ',key:'j'}))`);
  const pttDown = await bytesDelta(3000);
  log('PTT, key down: bytes at B in 3 s', pttDown, 'lines at A', await evalIn(A, `[...document.querySelectorAll('#peers li')].map(x=>x.textContent.replace(/\\s+/g,' '))`), 'A state', await evalIn(A, `(({transmitting,inVoice})=>({transmitting,inVoice}))(window.voice.state())`));
  assert.ok(pttDown > 0, `expected > 0 bytes on PTT key down, got ${pttDown}`);
  await evalIn(A, `window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyJ',key:'j'}))`);
  await sleep(500);
  log('DND still on A', await evalIn(A, `window.asscrack.getPresence().then(p=>p&&p.self&&p.self.state)`));
  const pttUp = await bytesDelta(3000);
  log('PTT, key up: bytes at B in 3 s', pttUp);
  assert.equal(pttUp, 0, `expected 0 bytes on PTT key up, got ${pttUp}`);
  await evalIn(A, `window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyJ',key:'j'}))`);
  await sleep(300);
  await evalIn(A, `window.dispatchEvent(new Event('blur'))`);
  await sleep(500);
  const pttBlur = await bytesDelta(3000);
  log('PTT, key down then window blur: bytes at B in 3 s', pttBlur);
  assert.equal(pttBlur, 0, `expected 0 bytes after window blur, got ${pttBlur}`);
  await evalIn(A, `(()=>{const n=document.getElementById('vs-ns');n.value='standard';n.dispatchEvent(new Event('change'));return true})()`);
  await sleep(2500);
  log('A after NS off', await evalIn(A, `({capturing:window.voice.state().capturing,ns:window.voice.settings().noiseSuppression})`));
  log('Escape', await evalIn(A, `(async()=>{document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));await new Promise(r=>setTimeout(r,300));return {panelOpen:!document.getElementById('voice-settings').hidden,capturing:window.voice.state().capturing}})()`));
  log('leave A', await evalIn(A, `window.voice.leave().then(()=>({inVoice:window.voice.state().inVoice,capturing:window.voice.state().capturing}))`));
} catch (e) {
  failed = true;
  log('ERROR', String(e && e.stack || e));
} finally {
  for (const p of procs) killPid(p.pid);
  await sleep(1000);
  for (const n of ['a', 'b']) {
    const dir = path.join(base, n, 'logs');
    for (const f of existsSync(dir) ? readdirSync(dir) : []) {
      const text = readFileSync(path.join(dir, f), 'utf8');
      const lines = text.split(/\r?\n/).filter(l => /Voice|voice settings|error|Uncaught/i.test(l));
      log(`--- ${n}/${f}`);
      for (const l of lines.slice(0, 40)) console.log(l.slice(0, 400));
    }
    const sf = path.join(base, n, 'profile', 'voice-settings.json');
    log(`settings file ${n}`, existsSync(sf) ? JSON.parse(readFileSync(sf, 'utf8')) : 'none');
  }
  process.exit(failed ? 1 : 0);
}
