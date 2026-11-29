// The status checks start from the camera screen, but only talk to a relay that is already running.
const assert = require('assert');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const launches = []; const requests = [];
function FakeXHR() { const x = this;
  x.open = (m, u) => { x.m = m; x.u = u; }; x.setRequestHeader = () => {}; x.abort = () => {};
  x.send = () => setTimeout(() => { requests.push(x.m + ' ' + x.u.replace('http://127.0.0.1:8139', '').split('?')[0]); x.readyState = 4; x.status = 0; x.onerror && x.onerror(); x.onreadystatechange(); }, 5); }   // no relay running
global.__ctx = { XMLHttpRequest: FakeXHR, RTSP_PROBE_FIRST_MS: 300,
  tizen: { application: { getCurrentApplication: () => ({ appInfo: { packageId: 'pkg', id: 'pkg.app' }, exit() {} }), launch: id => { launches.push(id); } } } };
const cam = { id: 'A', name: 'A', host: '10.0.0.1', user: 'a', password: 'b', channel: 0, port: '80', scheme: 'http', mode: 'rtsp', stream: 'sub', audio: 'off', rtspPort: '554', rtspPath: '/l', rtspPlayer: 'auto' };
require('./harness.js').run({ 'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam] }) });   // Live view is off: nothing needs the relay
(async () => {
  await sleep(1500);
  assert.deepStrictEqual(launches, [], 'a status check never launches the relay');
  assert(requests.includes('GET /ping') && !requests.includes('POST /probe'), requests.join(', '));
  console.log('ALL PROBE IDLE OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
