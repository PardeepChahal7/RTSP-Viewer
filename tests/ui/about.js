// The About screen: reachable from the toolbar and the Blue key, shows the version, the project page, the author.
const assert = require('assert');
const fs = require('fs'), path = require('path');
const K = { L: 37, U: 38, R: 39, D: 40, OK: 13, BACK: 10009, BLUE: 406 };
const root = path.resolve(__dirname, '..', '..');
const cam = { id: 'c1', name: 'Cam 1', host: '10.0.0.1', user: 'a', password: 'b', channel: 0, port: '80', scheme: 'http', mode: 'rtsp', stream: 'sub', audio: 'off', player: 'auto', rtspPort: '554', rtspPath: '', rtspPlayer: 'auto', autoconnect: 'off' };
const t = require('./harness.js').run({ 'rtsp-viewer-cameras': JSON.stringify({ version: 2, encrypted: false, cameras: [cam] }) });
const shown = id => !t.byId(id).classList.contains('hidden');
const REPO = 'https://github.com/PardeepChahal7/RTSP-Viewer';

// 1. the main screen has the icon and a Settings button; About is inside Settings
const icon = t.byId('view-cameras').querySelectorAll('.app-icon')[0];
assert(icon && icon.attrs.src === 'icon.png', 'app icon on the main screen');
assert.strictEqual(t.byId('cam-settings').textContent, 'Settings');
console.log('1 icon and Settings button ok');

// 2. Settings reaches About (the last item) and OK opens it; RETURN comes back to Settings with About still highlighted
t.key(403);
t.key(K.U);                                  // up from the first item wraps to the last
assert(t.byId('set-about').classList.contains('focused'), 'About is the last Settings item');
t.key(K.OK);
assert(shown('view-about') && !shown('view-cameras'));
const text = t.byId('view-about').textContent;
assert(/RTSP Viewer/.test(text) && /Pardeep/.test(text) && text.indexOf(REPO) >= 0, 'name, author and project page are on the screen');
assert(/Apps2Samsung\/ReolinkViewer/.test(text) && /mpegts\.js/.test(text) && /Claude/.test(text), 'credits');
assert(/MIT/.test(text));
t.key(K.BACK);
assert(shown('view-cameras') && !shown('view-about'));
assert(shown('settings') && t.byId('set-about').classList.contains('focused'), 'back in Settings, where we left');
t.key(K.BACK); assert(!shown('settings'));
console.log('2 Settings -> About -> back ok');

// 3. the Blue key opens it from the main screen and closes it again
t.key(K.BLUE); assert(shown('view-about')); t.key(K.BLUE); assert(shown('view-cameras'));
console.log('3 Blue key ok');

// 4. the version shown is the one in config.xml, and the line about stored logins says what is true here
const config = fs.readFileSync(path.join(root, 'config.xml'), 'utf8');
const configVersion = config.match(/<widget[^>]*\sversion="([^"]+)"/)[1];
t.key(K.BLUE);
assert.strictEqual(t.byId('about-version').textContent, 'Version ' + configVersion, 'About shows the version of config.xml');
assert(/cannot encrypt/.test(t.byId('about-storage').textContent), 'the fake TV has no crypto, and the page says so: ' + t.byId('about-storage').textContent);
console.log('4 version', configVersion, 'matches config.xml ok');

// 5. the repository, author and files the About screen needs are in place
assert(/<author href="https:\/\/github\.com\/PardeepChahal7\/RTSP-Viewer">Pardeep<\/author>/.test(config), 'config.xml author');
const page = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
for (const name of ['qr-repo.png', 'qr-release.png', 'qr-install.png']) assert(fs.existsSync(path.join(root, name)) && page.indexOf('src="' + name + '"') >= 0, 'QR image ' + name);
assert(/FILES=\(.*qr-release\.png.*qr-install\.png/.test(fs.readFileSync(path.join(root, 'build.sh'), 'utf8')), 'the new QR images are packaged');
assert(fs.existsSync(path.join(root, 'LICENSE')), 'LICENSE is missing from the repository root: copy it from the release zip');
assert(/Copyright \(c\) 2026 Pardeep/.test(fs.readFileSync(path.join(root, 'LICENSE'), 'utf8')));
assert(/PardeepChahal7\/RTSP-Viewer/.test(fs.readFileSync(path.join(root, 'README.md'), 'utf8')));
console.log('5 author, repository and QR image in place ok');

console.log('ALL ABOUT OK'); process.exit(0);
