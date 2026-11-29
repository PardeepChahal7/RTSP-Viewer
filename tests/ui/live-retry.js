// A tile that fails early (the relay still starting, a stream that stalled) tries again by itself, so the first
// tile of a fresh start does not wait for the person to highlight another tile and come back.
const assert = require('assert');
const sleep = ms => new Promise(r => setTimeout(r, ms));
let starts = 0;
function FakeXHR() { const x = this;
  x.open = (m, u) => { x.m = m; x.u = u; }; x.setRequestHeader = () => {}; x.abort = () => {};
  x.send = () => setTimeout(() => {
    const p = x.u.replace('http://127.0.0.1:8139', '');
    let out = { ok: true };
    if (p === '/start') { starts += 1; out = starts === 1 ? { ok: false, error: 'busy starting' } : { ok: true, slot: 't0' }; }
    if (p.indexOf('/status') === 0) out = { ok: true, state: 'playing', video: { codec: 'H264' } };
    x.readyState = 4; x.status = 200; x.responseText = JSON.stringify(out); x.onreadystatechange();
  }, 5); }
global.__mpegts = { isSupported: () => true, Events: { ERROR: 'error' },
  createPlayer: () => { const p = { on() {}, load() {}, pause() {}, unload() {}, detachMediaElement() {}, destroy() {}, attachMediaElement(v) { p.v = v; },
    play() { setTimeout(() => { Object.assign(p.v, { readyState: 4, videoWidth: 1920, videoHeight: 1080, paused: false, currentTime: 1 }); p.v.fire('playing'); }, 20); return Promise.resolve(); } }; return p; } };
global.__ctx = { XMLHttpRequest: FakeXHR, MediaSource: { isTypeSupported: () => true }, RTSP_LIVE_RETRIES: 2 };
const cam = { id: 'A', name: 'Front Door', host: '10.0.0.1', user: 'a', password: 'b', channel: 0, port: '80', scheme: 'http', mode: 'rtsp', stream: 'sub', audio: 'off', rtspPort: '554', rtspPath: '/live', rtspPlayer: 'auto' };
const t = require('./harness.js').run({ 'rtsp-viewer-live': 'focus', 'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam] }) });
const tile = () => t.byId('cam-grid').children[0];
(async () => {
  await sleep(700);
  assert(/Connecting… \(try 2\)/.test(tile().querySelector('.thumb-note').textContent), 'the first start was refused: the tile says it is trying again, not failed: ' + tile().querySelector('.thumb-note').textContent);
  await sleep(3500);
  assert(/^● Online/.test(tile().liveLine.textContent), 'the retry brought the picture up on its own');
  assert.strictEqual(starts, 2);
  const lines = JSON.parse(t.store['rtsp-viewer-log']).map(l => l.m).join('\n');
  assert(/tile 0 retry 1: relay refused: busy starting/.test(lines), lines);
  assert(/tile 0 live \(after 1 retries\)/.test(lines), 'the log says it needed a retry');
  console.log('1 first start refused, second start live, by itself ok');
  console.log('ALL RETRY OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
