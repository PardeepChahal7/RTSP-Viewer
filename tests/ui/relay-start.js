// At start-up the first live tile, and the status checks, all want the relay. The relay must be launched once,
// and the status checks must never launch it or run while a tile is still connecting.
const assert = require('assert');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const launches = [];
const requests = [];
let up = false;
function FakeXHR() { const x = this;
  x.open = (m, u) => { x.m = m; x.u = u; }; x.setRequestHeader = () => {}; x.abort = () => {};
  x.send = () => setTimeout(() => {
    const p = x.u.replace('http://127.0.0.1:8139', '');
    requests.push(x.m + ' ' + p.split('?')[0]);
    if (!up) { x.readyState = 4; x.status = 0; x.onerror && x.onerror(); x.onreadystatechange(); return; }   // nothing listening yet
    let out = { ok: true };
    if (p === '/start') out = { ok: true, slot: 't0' };
    if (p.indexOf('/status') === 0) out = { ok: true, state: 'connecting' };   // the first tile stays "connecting"
    if (p === '/probe') out = { ok: true, state: 'online', video: { codec: 'H264', width: 1920, height: 1080 } };
    x.readyState = 4; x.status = 200; x.responseText = JSON.stringify(out); x.onreadystatechange();
  }, 5); }
const tizen = { application: {
  getCurrentApplication: () => ({ appInfo: { packageId: 'pkg', id: 'pkg.app' }, exit() {} }),
  launch: (id, ok) => { launches.push(id); setTimeout(() => { up = true; ok(); }, 1200); } } };   // the service takes a moment to come up
global.__ctx = { XMLHttpRequest: FakeXHR, tizen, RTSP_PROBE_FIRST_MS: 500 };
const cam = (id, host) => ({ id, name: id, host, user: 'a', password: 'b', channel: 0, port: '80', scheme: 'http', mode: 'rtsp', stream: 'sub', audio: 'off', rtspPort: '554', rtspPath: '/l', rtspPlayer: 'auto' });
const t = require('./harness.js').run({ 'rtsp-viewer-live': 'focus', 'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam('A', '10.0.0.1'), cam('B', '10.0.0.2')] }) });
(async () => {
  await sleep(3500);   // past the status checks' first round (0.5 s) and the relay coming up (1.5 s)
  assert.deepStrictEqual(launches, ['pkg.relay'], 'the relay is launched once, however many parts of the app asked for it at start-up');
  assert(requests.includes('POST /start'), 'the first tile got its session');
  assert(!requests.includes('POST /probe'), 'no status check while the first tile is still connecting');
  console.log('1 one relay launch; no status checks while a tile connects ok');

  // the first tile is given up on (retries off here): the checks start, without launching anything
  const note = t.byId('cam-grid').children[0].querySelector('.thumb-note').textContent;
  assert(/Connecting/.test(note), note);
  console.log('ALL RELAY START OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
