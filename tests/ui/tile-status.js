// Live tiles: "Offline since 14:32" on tiles whose camera did not answer, and the stream badge.
const assert = require('assert');
const K = { D: 40, OK: 13, RED: 403 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
function FakeXHR() { const x = this; x.open = () => {}; x.setRequestHeader = () => {}; x.send = () => {}; }
const players = [];
global.__mpegts = { isSupported: () => true, Events: { ERROR: 'error', MEDIA_INFO: 'info' },
  createPlayer: cfg => { const p = { cfg, handlers: {}, on(e, f) { p.handlers[e] = f; }, load() {}, pause() {}, unload() {}, detachMediaElement() {}, destroy() {}, attachMediaElement(v) { p.v = v; },
    play() { setTimeout(() => {
      if (cfg.url.indexOf('10.0.0.2') >= 0) { p.handlers.error('NetworkError', 'Exception'); return; }
      if (cfg.url.indexOf('10.0.0.3') >= 0) { p.handlers.error('MediaError', 'decode'); return; }
      Object.assign(p.v, { readyState: 4, videoWidth: 2560, videoHeight: 1440, paused: false, currentTime: 1 }); p.handlers.info({ videoCodec: 'hvc1.1.6.L120' }); p.v.fire('playing'); }, 20); return Promise.resolve(); } };
    players.push(p); return p; } };
global.__ctx = { XMLHttpRequest: FakeXHR, MediaSource: { isTypeSupported: () => true } };
const cam = (id, host) => ({ id, name: id, host, user: 'a', password: 'b', channel: 0, port: '80', scheme: 'http', mode: 'flv', stream: 'sub', audio: 'off', rtspPort: '554', rtspPath: '', rtspPlayer: 'auto', autoconnect: 'off' });
const two = n => (n < 10 ? '0' : '') + n;
const hhmm = ms => two(new Date(ms).getHours()) + ':' + two(new Date(ms).getMinutes());
const midnight = new Date().setHours(0, 0, 0, 0);   // keep the times inside today, so they print as HH:MM at any hour
const lastSeen = Math.max(Date.now() - 3600 * 1000, midnight + 60000);
const t = require('./harness.js').run({
  'rtsp-viewer-live': '4',
  'rtsp-viewer-seen': JSON.stringify({ B: { s: 'on', t: lastSeen - 600000, l: lastSeen } }),
  'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam('A', '10.0.0.1'), cam('B', '10.0.0.2'), cam('C', '10.0.0.3')] }) });
const { key, byId } = t;
const tiles = () => byId('cam-grid').children;
(async () => {
  await sleep(4500);
  // A: live, badge shows height + codec from the stream info
  assert.strictEqual(tiles()[0].badge.textContent, '1440p H.265');
  assert(/^● Online · 2560x1440/.test(tiles()[0].liveLine.textContent));
  // B: network error -> offline since the time it was last seen online
  assert.strictEqual(tiles()[1].liveLine.textContent, 'Offline since ' + hhmm(lastSeen));
  assert(tiles()[1].liveLine.classList.contains('off'));
  assert.strictEqual(JSON.parse(t.store['rtsp-viewer-seen']).B.s, 'off');
  assert(tiles()[1].badge.classList.contains('hidden'));
  // C: the TV could not decode it: that is not the camera being offline
  assert.strictEqual(tiles()[2].liveLine.textContent, '');
  assert(!JSON.parse(t.store['rtsp-viewer-seen']).C);
  console.log('1 online line, badge and offline since ok');

  // Stream badge off hides the badge; Online status off hides the lines
  key(K.RED); key(K.D); key(K.D); key(K.OK);
  assert(tiles()[0].badge.classList.contains('hidden'));
  key(38); key(K.OK);                           // up to Online status, switch it off
  assert.strictEqual(t.setting('online'), 'off');
  assert.strictEqual(tiles()[0].liveLine.textContent, ''); assert.strictEqual(tiles()[1].liveLine.textContent, '');
  console.log('2 settings hide badge and status ok');

  // 3. Focus mode: only the highlighted tile is live, but the others keep their last known badge and status
  delete require.cache[require.resolve('./harness.js')];
  const seenAt = Math.max(Date.now() - 2 * 3600 * 1000, midnight + 60000);
  const f = require('./harness.js').run({
    'rtsp-viewer-live': 'focus',
    'rtsp-viewer-seen': JSON.stringify({ B: { s: 'on', t: seenAt - 600000, l: seenAt, b: '1080p H.264' }, C: { s: 'off', t: seenAt, b: '720p H.265' } }),
    'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam('A', '10.0.0.1'), cam('B', '10.0.0.5'), cam('C', '10.0.0.6')] }) });
  const ft = () => f.byId('cam-grid').children;
  await sleep(1500);
  assert(/^● Online/.test(ft()[0].liveLine.textContent), 'the highlighted tile is live');
  assert.strictEqual(ft()[1].liveLine.textContent, 'Last seen ' + hhmm(seenAt));
  assert.strictEqual(ft()[1].badge.textContent, '1080p H.264'); assert(ft()[1].badge.classList.contains('stale') && !ft()[1].badge.classList.contains('hidden'));
  assert.strictEqual(ft()[2].liveLine.textContent, 'Offline since ' + hhmm(seenAt)); assert(ft()[2].liveLine.classList.contains('off'));
  assert.strictEqual(ft()[2].badge.textContent, '720p H.265');
  assert(!ft()[0].badge.classList.contains('stale'), 'the live badge is not dimmed');
  f.key(39);                                     // highlight moves to the next tile
  await sleep(2500);
  assert(/^● Online/.test(ft()[1].liveLine.textContent), 'the new highlighted tile is live');
  assert.strictEqual(ft()[0].liveLine.textContent, '● Online', 'a tile that was live a moment ago is still online');
  assert.strictEqual(ft()[0].badge.textContent, '1440p H.265');
  console.log('3 tiles that are not live keep their last known badge and status ok');
  console.log('ALL STATUS OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
