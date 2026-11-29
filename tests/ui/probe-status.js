// Every tile gets its status and stream badge, not only the live one: RTSP cameras are probed through the
// relay, HTTP-FLV cameras by reading the first bytes of the stream. Live view is off here: nothing is decoded.
const assert = require('assert');
const { h264Sps } = require('../lib/sps-builder.js');
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- an FLV stream start, as the TV's XHR would hand it over (one character per byte)
const u24 = n => [(n >> 16) & 255, (n >> 8) & 255, n & 255];
const u32 = n => [(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255];
const tag = (type, data) => [type, ...u24(data.length), 0, 0, 0, 0, 0, 0, 0, ...data, ...u32(11 + data.length)];
const num = v => { const b = Buffer.alloc(8); b.writeDoubleBE(v); return [0, ...b]; };
const prop = (name, v) => [0, name.length, ...Buffer.from(name), ...num(v)];
const meta = props => tag(18, [2, 0, 10, ...Buffer.from('onMetaData'), 8, 0, 0, 0, props.length, ...props.flatMap(([n, v]) => prop(n, v)), 0, 0, 9]);
const avcHeader = sps => tag(9, [0x17, 0, 0, 0, 0, 1, sps[1], sps[2], sps[3], 0xFF, 0xE1, 0, sps.length, ...sps, 1, 0, 2, 0x68, 0xCE]);
const frame = codec => tag(9, [0x20 | codec, 1, 0, 0, 0, 0, 0, 0, 9]);   // an inter frame: 7 = AVC, 12 = HEVC
const flv = (...tags) => Buffer.from([0x46, 0x4C, 0x56, 1, 1, 0, 0, 0, 9, 0, 0, 0, 0, ...tags.flat()]).toString('latin1');
const streams = {
  '10.0.0.3': flv(meta([['width', 2560], ['height', 1440], ['videocodecid', 12]]), frame(12)),   // size and codec from the metadata
  '10.0.0.4': flv(avcHeader(h264Sps()), frame(7)),                                              // size from the codec setup record
};

const probes = [];
function FakeXHR() { const x = this;
  x.open = (m, u) => { x.m = m; x.u = u; }; x.setRequestHeader = () => {}; x.overrideMimeType = () => {}; x.abort = () => { x.aborted = true; };
  x.send = body => setTimeout(() => {
    if (x.u.indexOf('http://127.0.0.1:8139') === 0) {
      const p = x.u.replace('http://127.0.0.1:8139', '');
      let out = { ok: true };
      if (p === '/probe') {
        const b = JSON.parse(body); probes.push(b);
        out = { ok: true, state: b.host === '10.0.0.1' ? 'online' : 'offline', video: { codec: 'H264', width: 1920, height: 1080 } };
      }
      x.readyState = 4; x.status = 200; x.responseText = JSON.stringify(out); x.onreadystatechange(); return;
    }
    const host = /\/\/([\d.]+)/.exec(x.u)[1];
    if (!streams[host]) { x.readyState = 4; x.status = 0; x.onerror && x.onerror(); x.onreadystatechange(); return; }
    x.status = 200; x.responseText = streams[host]; x.readyState = 3; x.onreadystatechange();
  }, 5); }
global.__ctx = { XMLHttpRequest: FakeXHR };

const cam = (id, host, mode) => ({ id, name: id, host, user: 'a', password: 'b', channel: 0, port: '80', scheme: 'http', mode, stream: 'sub', audio: 'off', rtspPort: '554', rtspPath: '/live', rtspPlayer: 'auto', autoconnect: 'off' });
const t = require('./harness.js').run({
  'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam('A', '10.0.0.1', 'rtsp'), cam('B', '10.0.0.2', 'rtsp'), cam('C', '10.0.0.3', 'flv'), cam('D', '10.0.0.4', 'flv'), cam('E', '10.0.0.5', 'flv')] }) });
const tiles = () => t.byId('cam-grid').children;

(async () => {
  await sleep(4500);
  // RTSP through the relay
  assert.strictEqual(tiles()[0].liveLine.textContent, '● Online');
  assert.strictEqual(tiles()[0].badge.textContent, '1080p H.264');
  assert.strictEqual(probes[0].stream, 'sub'); assert.strictEqual(probes[0].path, '/live'); assert.strictEqual(probes[0].pass, 'b');
  assert(/^Offline since \d\d:\d\d$/.test(tiles()[1].liveLine.textContent), tiles()[1].liveLine.textContent);
  assert(tiles()[1].liveLine.classList.contains('off'));
  console.log('1 RTSP cameras: online with badge, offline since ok');
  // HTTP-FLV by reading the stream start
  assert.strictEqual(tiles()[2].liveLine.textContent, '● Online'); assert.strictEqual(tiles()[2].badge.textContent, '1440p H.265', 'from the metadata');
  assert.strictEqual(tiles()[3].badge.textContent, '1080p H.264', 'from the codec setup record');
  assert(/^Offline since/.test(tiles()[4].liveLine.textContent));
  console.log('2 HTTP-FLV cameras: size and codec read from the stream start ok');
  // saved for the next launch
  const seen = JSON.parse(t.store['rtsp-viewer-seen']);
  assert.strictEqual(seen.A.s, 'on'); assert.strictEqual(seen.A.b, '1080p H.264'); assert.strictEqual(seen.B.s, 'off');
  // Online status and Stream badge both off: the lines and badges go, and probing stops
  t.key(403); t.key(40); t.key(13); t.key(40); t.key(13); t.key(10009);
  assert(tiles().every(x => x.liveLine.textContent === '' && x.badge.classList.contains('hidden')));
  console.log('3 saved for the next launch, settings turn it all off ok');
  console.log('ALL PROBE OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
