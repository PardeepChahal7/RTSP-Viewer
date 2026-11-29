// Diagnostics: a trail of what the app did, kept so that a session that ended unexpectedly can be looked at.
const assert = require('assert');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const cam = { id: 'A', name: 'Garden', host: '10.0.0.2', user: 'a', password: 'b', channel: 0, port: '80', scheme: 'http', mode: 'flv', stream: 'sub', audio: 'off', rtspPort: '554', rtspPath: '', rtspPlayer: 'auto' };
const stored = { 'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam] }) };

(async () => {
  // 1. a session that is closed on purpose leaves no alarm
  let t = require('./harness.js').run(Object.assign({}, stored));
  t.key(403); t.key(13);   // Settings, first item flips Focus grow: a logged event
  await sleep(1200);       // the log is written a moment after the event
  let log = JSON.parse(t.store['rtsp-viewer-log']).map(l => l.m);
  assert(log.some(m => /^started 1\.1\.0/.test(m)) && log.includes('setting: grow') && log.includes('screen: cameras'), log.join('|'));
  assert.strictEqual(t.store['rtsp-viewer-clean-exit'], '0', 'running: not yet closed on purpose');
  t.key(10009);            // close Settings
  t.key(10009);            // RETURN on the camera screen exits the app
  assert.strictEqual(t.store['rtsp-viewer-clean-exit'], '1', 'closed on purpose');
  let next = require('./harness.js'); delete require.cache[require.resolve('./harness.js')];
  let t2 = require('./harness.js').run(Object.assign({}, t.store));
  t2.key(403); for (let i = 0; i < 4; i++) t2.key(40); assert(t2.byId('set-diag').classList.contains('focused')); t2.key(13);
  assert(!t2.byId('view-log').classList.contains('hidden'));
  assert(!/ended unexpectedly/.test(t2.byId('log-text').textContent) && /THIS SESSION/.test(t2.byId('log-text').textContent));
  t2.key(10009); assert(!t2.byId('settings').classList.contains('hidden'), 'back in Settings');
  console.log('1 clean exit: no warning, log screen reachable from Settings ok');

  // 2. a session that was never closed (a crash) is reported on the next start, with its last events
  delete require.cache[require.resolve('./harness.js')];
  const t3 = require('./harness.js').run(Object.assign({}, stored));
  t3.key(403); t3.key(13); await sleep(1200);                    // events of a session that then "crashes": no exit, no clean flag
  assert.strictEqual(t3.store['rtsp-viewer-clean-exit'], '0');
  delete require.cache[require.resolve('./harness.js')];
  const t4 = require('./harness.js').run(Object.assign({}, t3.store));
  t4.key(403); for (let i = 0; i < 4; i++) t4.key(40); t4.key(13);
  const text = t4.byId('log-text').textContent;
  assert(/PREVIOUS SESSION, ended unexpectedly/.test(text) && /setting: grow/.test(text), text);
  assert(/ended unexpectedly/.test(t4.byId('log-sub').textContent));
  console.log('2 a session that did not end on purpose is shown on the next start ok');
  console.log('ALL DIAGNOSTICS OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
