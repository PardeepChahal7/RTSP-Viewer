// Add an NVR once (address + channel count) and Test connection with plain-language errors on the field.
const assert = require('assert');
const K = { L: 37, U: 38, R: 39, D: 40, OK: 13, BACK: 10009 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const calls = [];
const scenario = { relay: { state: 'playing', video: { codec: 'H264' } }, flv: 200 };
function FakeXHR() { const x = this;
  x.open = (m, u) => { x.m = m; x.u = u; }; x.setRequestHeader = () => {}; x.abort = () => { x.aborted = true; };
  x.send = b => {
    const relay = x.u.indexOf('http://127.0.0.1:8139') === 0;
    const p = x.u.replace('http://127.0.0.1:8139', '');
    calls.push({ m: x.m, u: p, body: b ? JSON.parse(b) : null });
    setTimeout(() => {
      if (relay) {
        let out = { ok: true };
        if (p.indexOf('/status') === 0) out = Object.assign({ ok: true }, scenario.relay);
        if (p === '/start') out = { ok: true, id: 'x', slot: 'test' };
        x.readyState = 4; x.status = 200; x.responseText = JSON.stringify(out); x.onreadystatechange();
      } else { x.readyState = 2; x.status = scenario.flv; x.onreadystatechange(); }
    }, 5);
  };
}
global.__ctx = { XMLHttpRequest: FakeXHR };
const t = require('./harness.js').run({});
const { key, byId } = t;
const shown = id => !byId(id).classList.contains('hidden');
const rowOf = f => byId('form').querySelectorAll('.focusable').find(r => r.attrs['data-field'] === f);
const type = (f, v) => { const i = rowOf(f).querySelector('input'); i.value = v; i.fire('blur'); };
const focusRow = pred => { for (const dir of [K.D, K.U]) for (let n = 0; n < 40; n++) { const f = byId('form').querySelectorAll('.focusable').find(r => r.classList.contains('focused')); if (pred(f)) return f; key(dir); } throw new Error('row not found'); };
const press = a => { focusRow(r => r.attrs['data-action'] === a); key(K.OK); };
const bad = () => byId('form').querySelectorAll('.focusable').filter(r => r.classList.contains('bad')).map(r => r.attrs['data-field']);
const focusedField = () => byId('form').querySelectorAll('.focusable').find(r => r.classList.contains('focused')).attrs['data-field'];
const saved = () => JSON.parse(t.store['rtsp-viewer-cameras']).cameras;
const msg = () => byId('setup-message');

(async () => {
  // 1. NVR: one entry makes channels 1..N
  key(K.GREEN || 404);
  assert(!rowOf('kind').classList.contains('hidden') && rowOf('nvrCount').classList.contains('hidden') && !rowOf('channel').classList.contains('hidden'));
  focusRow(r => r.attrs['data-field'] === 'kind'); key(K.R);
  assert.strictEqual(rowOf('kind').querySelector('.value').textContent, 'NVR (all its channels)');
  assert(!rowOf('nvrCount').classList.contains('hidden') && rowOf('channel').classList.contains('hidden'));
  type('name', 'Garage'); type('host', '10.0.0.9'); type('password', 'pw');
  focusRow(r => r.attrs['data-field'] === 'nvrCount'); key(K.R); key(K.R);   // 4 -> 6
  press('save');
  const list = saved();
  assert.strictEqual(list.length, 6);
  assert.deepStrictEqual(list.map(c => c.name), [1, 2, 3, 4, 5, 6].map(n => 'Garage ' + n));
  assert.deepStrictEqual(list.map(c => c.channel), [1, 2, 3, 4, 5, 6]);
  assert(list.every(c => c.host === '10.0.0.9' && c.password === 'pw' && c.mode === 'rtsp'));
  assert.strictEqual(new Set(list.map(c => c.id)).size, 6, 'unique ids');
  assert(/Added 6 channels/.test(byId('cam-message').textContent));
  console.log('1 NVR adds channels 1..6 ok');

  // editing a saved camera: no NVR choice, channel shown
  key(405);                                      // Yellow: edit the highlighted camera
  assert(rowOf('kind').classList.contains('hidden') && !rowOf('channel').classList.contains('hidden'));
  key(K.BACK);

  // 2. a missing address is marked on the field
  key(404); press('test');
  assert.deepStrictEqual(bad(), ['host']); assert.strictEqual(focusedField(), 'host');
  assert(rowOf('host').querySelector('.row-error') && /IP address/.test(msg().textContent));
  type('host', '10.0.0.5');
  assert.deepStrictEqual(bad(), [], 'fixing the field clears the mark');
  console.log('2 validation marks the field ok');

  // 3. RTSP test results
  const run = async () => { press('test'); await sleep(900); };
  await run();
  assert.strictEqual(msg().textContent, 'Connection works: H.264 video from 10.0.0.5.'); assert.strictEqual(msg().className, 'ok');
  assert(calls.some(c => c.u === '/start' && c.body.slot === 'test' && c.body.host === '10.0.0.5'));
  assert(calls.some(c => c.u === '/stop?slot=test'), 'the test slot is freed');
  scenario.relay = { state: 'error', errorCode: 'auth' }; await run();
  assert.deepStrictEqual(bad(), ['user', 'password']); assert.strictEqual(focusedField(), 'password'); assert(/Wrong username or password/.test(msg().textContent));
  scenario.relay = { state: 'error', errorCode: 'unreachable' }; await run();
  assert.deepStrictEqual(bad(), ['host', 'rtspPort']); assert(/Cannot reach 10\.0\.0\.5 on RTSP port 554/.test(msg().textContent));
  scenario.relay = { state: 'error', errorCode: 'notfound' }; await run();
  assert.deepStrictEqual(bad(), ['channel', 'rtspPath']); assert(/404/.test(msg().textContent));
  type('rtspPath', '/nope'); await run();
  assert.deepStrictEqual(bad(), ['rtspPath']); assert(/no stream at that RTSP path/.test(msg().textContent));
  console.log('3 RTSP errors name the field ok');

  // 4. HTTP-FLV test results from the status line
  focusRow(r => r.attrs['data-field'] === 'mode'); key(K.L);
  assert(rowOf('mode').querySelector('.value').textContent.indexOf('FLV') >= 0);
  scenario.flv = 200; await run(); assert(/Connection works/.test(msg().textContent));
  scenario.flv = 401; await run(); assert.deepStrictEqual(bad(), ['user', 'password']);
  scenario.flv = 404; await run(); assert.deepStrictEqual(bad(), ['channel']);
  scenario.flv = 0; await run(); assert.deepStrictEqual(bad(), ['host', 'port']);
  console.log('4 FLV errors name the field ok');

  // 5. RETURN while testing stops the test and stays on the form
  scenario.flv = 200; scenario.relay = { state: 'connecting' };
  focusRow(r => r.attrs['data-field'] === 'mode'); key(K.R);
  press('test'); assert(/Testing/.test(byId('form').querySelector('[data-action="test"]').textContent));
  key(K.BACK); assert(shown('view-setup'), 'first RETURN only cancels the test');
  assert.strictEqual(byId('form').querySelector('[data-action="test"]').textContent, 'Test connection');
  assert(/cancelled/.test(msg().textContent));
  key(K.BACK); assert(shown('view-cameras'));
  console.log('5 cancel ok');
  console.log('ALL NVR/TEST OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
