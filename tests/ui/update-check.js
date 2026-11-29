// Settings > Check for updates: newer release -> two QR codes; same -> "up to date"; failures say so.
const assert = require('assert');
const fs = require('fs'), path = require('path');
const K = { U: 38, D: 40, OK: 13, BACK: 10009, RED: 403 };
const sleep = ms => new Promise(r => setTimeout(r, ms));
const version = fs.readFileSync(path.resolve(__dirname, '..', '..', 'config.xml'), 'utf8').match(/<widget[^>]*\sversion="([^"]+)"/)[1];
let answer = { status: 200, body: { tag_name: 'v9.0.0' } }; const urls = [];
function FakeXHR() { const x = this;
  x.open = (m, u) => { urls.push(u); }; x.setRequestHeader = () => {};
  x.send = () => setTimeout(() => { x.readyState = 4; x.status = answer.status; x.responseText = JSON.stringify(answer.body || {}); x.onreadystatechange(); }, 5); }
global.__ctx = { XMLHttpRequest: FakeXHR };
const t = require('./harness.js').run({});
const { key, byId } = t;
const shown = id => !byId(id).classList.contains('hidden');
const check = async () => { key(K.RED); key(K.D); key(K.D); key(K.D); key(K.D); key(K.D); assert(byId('set-update').classList.contains('focused')); key(K.OK); await sleep(40); };

(async () => {
  await check();
  assert.strictEqual(urls[0], 'https://api.github.com/repos/PardeepChahal7/RTSP-Viewer/releases/latest');
  assert(shown('view-update') && !shown('view-cameras'));
  assert.strictEqual(byId('update-title').textContent, 'Update available');
  assert.strictEqual(byId('update-sub').textContent, 'Version 9.0.0 is out. You have ' + version + '.');
  assert(shown('update-qrs') && shown('qr-release') && shown('qr-install'));
  const text = byId('view-update').textContent;
  assert(text.indexOf('github.com/PardeepChahal7/RTSP-Viewer/releases/latest') >= 0 && text.indexOf('apps2samsung.com/install/?app=RTSP%20Viewer') >= 0);
  key(K.BACK); assert(shown('view-cameras') && shown('settings') && byId('set-update').classList.contains('focused'));
  key(K.BACK);
  console.log('1 newer release: both QR codes ok');

  answer = { status: 200, body: { tag_name: 'v' + version } }; await check();
  assert.strictEqual(byId('update-title').textContent, 'You are up to date'); assert(!shown('update-qrs'));
  key(K.BACK); key(K.BACK);
  answer = { status: 200, body: { tag_name: 'v0.9.0' } }; await check();
  assert.strictEqual(byId('update-title').textContent, 'You are up to date'); key(K.BACK); key(K.BACK);
  console.log('2 up to date ok');

  // versions compare as numbers: 1.10.0 is newer than 1.9.0
  answer = { status: 200, body: { tag_name: 'v1.10.0' } }; await check();
  assert.strictEqual(byId('update-title').textContent, version.split('.')[0] === '1' && +version.split('.')[1] < 10 ? 'Update available' : 'You are up to date');
  key(K.BACK); key(K.BACK);

  answer = { status: 0 }; await check();
  assert.strictEqual(byId('update-title').textContent, 'Could not check for updates');
  assert(/internet/.test(byId('update-text').textContent) && shown('qr-release') && !shown('qr-install'));
  answer = { status: 200, body: { tag_name: 'v9.1.0' } }; key(K.OK); await sleep(40);
  assert.strictEqual(byId('update-title').textContent, 'Update available', 'OK tries again');
  key(K.BACK); key(K.BACK);
  answer = { status: 404 }; await check(); assert(/No release/.test(byId('update-text').textContent));
  answer = { status: 403 }; key(K.OK); await sleep(40); assert(/limiting/.test(byId('update-text').textContent));
  key(K.BACK); key(K.BACK);
  console.log('3 failures explained, retry works ok');
  console.log('ALL UPDATE OK'); process.exit(0);
})().catch(e => { console.error(e); process.exit(1); });
