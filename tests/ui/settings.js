// Settings overlay: opens from the toolbar and the Red key, lists the items, toggles are remembered.
const assert = require('assert');
const K = { L: 37, U: 38, R: 39, D: 40, OK: 13, BACK: 10009, RED: 403 };
const cam = { id: 'c1', name: 'Cam 1', host: '10.0.0.1', user: 'a', password: 'b', channel: 0, port: '80', scheme: 'http', mode: 'flv', stream: 'sub', audio: 'off', rtspPort: '554', rtspPath: '', rtspPlayer: 'auto', autoconnect: 'off' };
const t = require('./harness.js').run({ 'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam] }) });
const { key, byId, store } = t;
const shown = id => !byId(id).classList.contains('hidden');
const items = () => byId('settings-items').children.filter(c => c.attrs.id).map(c => c.attrs.id.replace('set-', ''));

assert(!shown('settings'));
// the toolbar has only Add camera and Settings
assert.strictEqual(byId('cam-add').textContent, '+ Add camera');
key(K.U); for (let i = 0; i < 4; i++) key(K.R); assert(byId('cam-settings').classList.contains('focused')); key(K.OK);
assert(shown('settings') && byId('settings').classList.contains('open'));
assert.deepStrictEqual(items(), ['grow', 'online', 'badge', 'launch', 'diag', 'update', 'about']);
assert.deepStrictEqual(['grow', 'online', 'badge'].map(t.setting), ['on', 'on', 'on']);
// Manage cameras, Live view and View stay on the main screen
assert.deepStrictEqual(['cam-edit', 'cam-live', 'cam-view'].map(id => byId(id).textContent), ['Manage cameras: off', 'Live view: off', 'View: 4']);
console.log('1 overlay opens with all items ok');

// focus grow: class on the grid, saved
assert(/\bgrow\b/.test(byId('cam-grid').className));
assert(byId('set-grow').classList.contains('focused'));
key(K.OK); assert.strictEqual(t.setting('grow'), 'off'); assert.strictEqual(store['rtsp-viewer-focus-grow'], 'off');
assert(!/\bgrow\b/.test(byId('cam-grid').className));
key(K.L); assert.strictEqual(t.setting('grow'), 'on'); assert(/\bgrow\b/.test(byId('cam-grid').className));
// online status and stream badge
key(K.D); key(K.OK); assert.strictEqual(store['rtsp-viewer-online-status'], 'off');
key(K.D); key(K.OK); assert.strictEqual(store['rtsp-viewer-stream-badge'], 'off');

console.log('2 toggles change and are saved ok');

// keys do not leak to the tiles while open; RETURN and Red close
key(K.BACK); assert(!shown('settings'));
key(K.RED); assert(shown('settings')); key(K.RED); assert(!shown('settings'));
key(K.RED); key(K.OK); assert.strictEqual(t.setting('grow'), 'off'); key(K.BACK);
assert(shown('view-cameras'));
console.log('3 closing and Red key ok');

// settings come back after a restart
delete require.cache[require.resolve('./harness.js')];
const t2 = require('./harness.js').run(Object.assign({}, store));
assert.deepStrictEqual(['grow', 'online', 'badge'].map(t2.setting), ['off', 'off', 'off']);
console.log('4 remembered across launches ok');

// Open camera on launch: off, then each camera by name; the choice is kept and the camera opens at start
delete require.cache[require.resolve('./harness.js')];
const two = Object.assign({}, cam, { id: 'c2', name: 'Garden', host: '10.0.0.2' });
const l = require('./harness.js').run({ 'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam, two] }) });
const lshown = id => !l.byId(id).classList.contains('hidden');
assert(lshown('view-cameras') && !lshown('view-player'), 'off by default: the camera list opens');
l.key(403); l.key(40); l.key(40); l.key(40);
assert(l.byId('set-launch').classList.contains('focused'));
assert.strictEqual(l.setting('launch'), 'off');
assert.strictEqual(l.byId('set-menu'), null, 'the list is closed');
l.key(13);                                                    // OK opens the dropdown
const options = () => l.byId('set-menu').children.filter(c => c.attrs.id).map(c => c.textContent);
assert.deepStrictEqual(options(), ['Off', 'Cam 1', 'Garden']);
assert(l.byId('set-option-0').classList.contains('focused') && l.byId('set-option-0').classList.contains('chosen'), 'the current choice starts highlighted');
l.key(40); assert(l.byId('set-option-1').classList.contains('focused'));
l.key(13); assert.strictEqual(l.setting('launch'), 'Cam 1'); assert.strictEqual(l.byId('set-menu'), null, 'OK picks and closes the list');
l.key(13); l.key(40); l.key(13); assert.strictEqual(l.setting('launch'), 'Garden');
assert.strictEqual(l.store['rtsp-viewer-launch-camera'], 'c2');
l.key(13); l.key(10009);                                      // RETURN closes just the list
assert.strictEqual(l.byId('set-menu'), null); assert(!l.byId('settings').classList.contains('hidden'), 'Settings stays open');
assert.strictEqual(l.setting('launch'), 'Garden', 'nothing changed');
l.key(13); l.key(38); l.key(38); l.key(13); assert.strictEqual(l.setting('launch'), 'off', 'wraps round to Off');
assert(!/autoconnect|Connect automatically/.test(require('fs').readFileSync(require('path').resolve(__dirname, '..', '..', 'index.html'), 'utf8')), 'the add / edit screen no longer has the option');
delete require.cache[require.resolve('./harness.js')];
l.key(13); l.key(40); l.key(40); l.key(13); assert.strictEqual(l.setting('launch'), 'Garden');
const l2 = require('./harness.js').run(Object.assign({}, l.store));
assert(!l2.byId('view-player').classList.contains('hidden') && /Garden/.test(l2.byId('now-playing').textContent), 'Garden opens at start');
assert.strictEqual(l2.setting('launch'), 'Garden');
// a 1.0.0 camera that was set to connect on launch is carried over
delete require.cache[require.resolve('./harness.js')];
const l3 = require('./harness.js').run({ 'rtsp-viewer-cameras': JSON.stringify({ cameras: [cam, Object.assign({}, two, { autoconnect: 'on' })] }) });
assert(!l3.byId('view-player').classList.contains('hidden') && /Garden/.test(l3.byId('now-playing').textContent));
assert.strictEqual(l3.store['rtsp-viewer-launch-camera'], 'c2');
console.log('5 open camera on launch ok');
console.log('ALL SETTINGS OK'); process.exit(0);
