/*
 * RTSP Viewer for Samsung Tizen TVs.
 *
 * Two ways to get the picture:
 *
 *  - HTTP-FLV: the camera's own FLV-over-HTTP live stream (H.264 + AAC), fed
 *    to the TV's decoder through Media Source Extensions by mpegts.js. Works on
 *    every Tizen TV, but H.264 only.
 *  - RTSP: the camera's RTSP stream, fetched by the relay service that ships
 *    inside this package (service/relay.js) and re-served on 127.0.0.1 as
 *    MPEG-TS. That stream is played either by mpegts.js (MSE, low delay) or,
 *    when the browser cannot decode H.265, by Samsung's AVPlay from a live
 *    HLS playlist. Needs Tizen 4.0 (2018 models) for the service.
 *
 * Several cameras (or NVR channels) can be saved. The main screen is a tile grid
 * of them, each with a refreshing snapshot; OK watches, the toolbar adds and edits.
 *
 * Everything stays on the local network; the app talks to the camera / NVR the
 * user typed in and to the relay on the TV itself. The one exception is Settings >
 * Check for updates, which asks GitHub for the newest release, only when chosen.
 */
(function () {
    'use strict';

    var STORAGE_PREFIX = 'rtsp-viewer-';
    var CAMERAS_KEY = STORAGE_PREFIX + 'cameras';      // the saved camera list
    var VIEW_KEY = STORAGE_PREFIX + 'view';            // how many cameras fit on the main screen
    var VIEW_ORDER = ['2', '4', '8', '16'];
    var VIEW_MODES = {                                 // info = height of the name area under each picture
        '2': { cols: 2, rows: 1, info: 132 },          // name, address and the status line
        '4': { cols: 2, rows: 2, info: 112 },
        '8': { cols: 4, rows: 2, info: 98 },
        '16': { cols: 4, rows: 4, info: 64 }
    };
    var TILE_GAP = 16;
    var APP_VERSION = '1.1.0';                         // keep equal to the version in config.xml (a test checks it)
    var LIVE_KEY = STORAGE_PREFIX + 'live';            // live tiles: off | 2 | 4 | focus (one live tile that follows the highlight)
    var LIVE_CHOICES = ['off', '2', '4', 'focus'];
    var LIVE_START_GAP_MS = 700;                       // connect the cameras one after another, not all at once
    var LIVE_TIMEOUT_MS = 15000;                       // give up on a tile that shows no picture by then
    var TILE_STALL_MS = 6000;                          // metadata but no frame this long, next to a working tile: no decoder left
    var FOCUS_DELAY_MS = 600;                          // wait for the highlight to settle before moving the live tile
    var FOCUS_HANDOVER_MS = 1500;                      // give the TV's decoder time to let go before the next stream
    var KEEP_LAST_PICTURE = false;                     // copying a hardware-decoded frame to a canvas is off until it is proven safe on the TV
    var LIVE_GUARD_KEY = STORAGE_PREFIX + 'live-guard';  // present while tiles run; still there at launch = the app died
    var TILE_PAUSED_LIMIT_MS = 4000;                   // frames but still paused after this long: the TV refuses to play
    var RELAY_BASE = 'http://127.0.0.1:8139';
    var LAUNCH_KEY = STORAGE_PREFIX + 'launch-camera'; // Settings: the camera that opens when the app starts ('' = none)
    var GROW_KEY = STORAGE_PREFIX + 'focus-grow';      // Settings: the highlighted tile enlarges slightly (on | off)
    var ONLINE_KEY = STORAGE_PREFIX + 'online-status'; // Settings: Online / Offline since line on live tiles (on | off)
    var BADGE_KEY = STORAGE_PREFIX + 'stream-badge';   // Settings: "1080p H.264" badge on live tiles (on | off)
    var SEEN_KEY = STORAGE_PREFIX + 'seen';            // per camera: last seen online, or offline since
    var RELEASES_API = 'https://api.github.com/repos/PardeepChahal7/RTSP-Viewer/releases/latest';
    var UPDATE_TIMEOUT_MS = 10000;
    var TEST_SLOT = 'test';                            // relay slot used by Test connection
    var TEST_TIMEOUT_MS = 15000;
    var PROBE_MS = 60000;                              // how often every camera is checked while the camera screen is open
    var PROBE_FIRST_MS = typeof window.RTSP_PROBE_FIRST_MS === 'number' ? window.RTSP_PROBE_FIRST_MS : 8000;   // the first check waits, so the first live tile and the relay start undisturbed
    var PROBE_GAP_MS = 300;                            // between two cameras
    var PROBE_TIMEOUT_MS = 7000;
    var LOG_KEY = STORAGE_PREFIX + 'log';              // Diagnostics: the events of this session
    var LOG_PREV_KEY = STORAGE_PREFIX + 'log-previous'; // ... and of the one before it, kept when that one did not end on purpose
    var CLEAN_KEY = STORAGE_PREFIX + 'clean-exit';     // '0' while the app runs, '1' once it was closed on purpose
    var LOG_MAX = 100;
    var LIVE_RETRIES = typeof window.RTSP_LIVE_RETRIES === 'number' ? window.RTSP_LIVE_RETRIES : 2;   // a tile that fails early tries again by itself
    var LIVE_RETRY_WAIT_MS = 1500;
    var SEEN_SAVE_MS = 30000;                          // how often "last seen online" is written to storage while a tile runs
    var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    // Samsung TV remote key codes. Arrows / Enter are standard; the rest are Tizen-specific.
    var KEY = {
        LEFT: 37, UP: 38, RIGHT: 39, DOWN: 40, ENTER: 13,
        RETURN: 10009, EXIT: 10182,
        PLAY: 415, PAUSE: 19, PLAY_PAUSE: 10252, STOP: 413,
        CH_UP: 427, CH_DOWN: 428,
        RED: 403, GREEN: 404, YELLOW: 405, BLUE: 406
    };

    var DEFAULTS = {
        name: '',
        host: '',
        port: '80',
        scheme: 'http',
        user: 'admin',
        password: '',
        stream: 'sub',
        channel: 0,
        audio: 'on',
        mode: 'rtsp',           // 'rtsp' | 'flv'
        rtspPort: '554',
        rtspPath: '',           // '' = the standard paths
        rtspPlayer: 'auto'      // 'auto' | 'mse' | 'avplay'
    };

    // Display names for toggle values that are not self-explanatory.
    var LABELS = {
        camera: 'One camera',
        nvr: 'NVR (all its channels)',
        flv: 'HTTP-FLV (H.264)',
        rtsp: 'RTSP via relay (H.264 / H.265)',
        auto: 'Automatic',
        mse: 'Browser (MSE)',
        avplay: 'TV player (AVPlay)'
    };

    var MPEGTS_CONFIG = {
        enableWorker: false,
        enableStashBuffer: false,
        stashInitialSize: 128,
        isLive: true,
        lazyLoad: false,
        liveBufferLatencyChasing: true,
        liveBufferLatencyMaxLatency: 3.0,
        liveBufferLatencyMinRemain: 0.5,
        autoCleanupSourceBuffer: true,
        autoCleanupMaxBackwardDuration: 30,
        autoCleanupMinBackwardDuration: 10,
        fixAudioTimestampGap: true,
        reuseRedirectedURL: true
    };

    var RECONNECT_BASE_MS = 3000;
    var RECONNECT_MAX_MS = 30000;
    var OVERLAY_HIDE_MS = 4000;

    var RELAY_LAUNCH_TRIES = 25;          // x 300 ms waiting for the service to answer /ping
    var RELAY_START_TIMEOUT_MS = 25000;   // relay must reach 'playing' (first keyframe) in this time
    var RELAY_POLL_MS = 1000;
    var HLS_MIN_SEGMENTS = 3;             // AVPlay wants a few segments before it starts

    var settings = cloneDefaults();   // working copy for the camera being edited or watched
    var cameras = [];                 // the saved camera list

    var el = {
        setup: document.getElementById('view-setup'),
        player: document.getElementById('view-player'),
        form: document.getElementById('form'),
        setupMessage: document.getElementById('setup-message'),
        showPass: document.getElementById('f-showpass'),
        camMenu: document.getElementById('cam-menu'),
        camMenuTitle: document.getElementById('cam-menu-title'),
        camMenuItems: document.getElementById('cam-menu-items'),
        video: document.getElementById('video'),
        avObject: document.getElementById('av-player'),
        overlay: document.getElementById('overlay'),
        status: document.getElementById('status'),
        stats: document.getElementById('stats'),
        nowPlaying: document.getElementById('now-playing'),
        playerKeys: document.getElementById('player-keys'),
        cameras: document.getElementById('view-cameras'),
        camGrid: document.getElementById('cam-grid'),
        camEmpty: document.getElementById('cam-empty'),
        camAdd: document.getElementById('cam-add'),
        camEdit: document.getElementById('cam-edit'),
        camLive: document.getElementById('cam-live'),
        camView: document.getElementById('cam-view'),
        camSettings: document.getElementById('cam-settings'),
        settings: document.getElementById('settings'),
        settingsItems: document.getElementById('settings-items'),
        log: document.getElementById('view-log'),
        logSub: document.getElementById('log-sub'),
        logText: document.getElementById('log-text'),
        update: document.getElementById('view-update'),
        updateTitle: document.getElementById('update-title'),
        updateSub: document.getElementById('update-sub'),
        updateText: document.getElementById('update-text'),
        updateQrs: document.getElementById('update-qrs'),
        qrRelease: document.getElementById('qr-release'),
        qrInstall: document.getElementById('qr-install'),
        updateKeys: document.getElementById('update-keys'),
        about: document.getElementById('view-about'),
        aboutVersion: document.getElementById('about-version'),
        aboutStorage: document.getElementById('about-storage'),
        camPage: document.getElementById('cam-page'),
        camMessage: document.getElementById('cam-message'),
        setupTitle: document.getElementById('setup-title')
    };

    var rows = Array.prototype.slice.call(el.form.querySelectorAll('.focusable'));
    var focusedRow = null;
    var currentView = 'cameras';    // 'cameras' | 'setup' (add / edit) | 'player' | 'about' | 'update'

    var camTiles = [];              // tile elements on the camera screen
    var camTile = 0;                // focused tile
    var camZone = 'grid';           // 'grid' | 'toolbar'
    var camToolbar = 0;             // 0 = Add camera, 1 = Manage cameras, 2 = Live view, 3 = View, 4 = Settings
    var editMode = false;           // OK on a tile edits it instead of watching
    var editingCamera = null;       // camera being edited, null while adding a new one
    var playingIndex = -1;          // index in `cameras` of the camera on screen
    var deleteArmed = false;        // first OK on Delete asks for confirmation
    var liveSetting = loadLiveSetting();
    var viewMode = loadViewMode();
    var launchCameraId = loadLaunch();   // id of the camera to open on launch, '' for none
    var focusGrow = loadFlag(GROW_KEY, true);
    var onlineStatus = loadFlag(ONLINE_KEY, true);
    var streamBadge = loadFlag(BADGE_KEY, true);
    var seen = loadSeen();          // camera id -> { s: 'on' | 'off', t: time, l: last seen online }
    var lastSeenSave = 0;
    var settingsOpen = false;       // the Settings overlay on the camera screen
    var settingsFocus = 0;
    var launchOpen = false;         // the "Open camera on launch" dropdown is showing
    var launchFocus = 0;            // the highlighted option in it
    var returnToSettings = false;   // About / Check for updates were opened from Settings: reopen it on the way back
    var testToken = 0;              // Test connection: bumps on every start and stop, so late answers do nothing
    var testBusy = false;
    var testRelay = false;          // the relay holds the test slot
    var updateToken = 0;            // Check for updates: same idea
    var updateState = null;         // 'checking' | 'uptodate' | 'available' | 'error'
    var idCounter = 0;
    var probeTimer = null;          // the next round of status checks
    var probeRun = 0;               // bumps on every start and stop, so late answers do nothing
    var logLines = [];              // { t, m } of this session, newest last
    var logTimer = null;
    var previousLog = [];           // the previous session's lines, only when it did not end on purpose
    var previousCrashed = false;
    var relayStarting = null;       // callbacks waiting on a relay launch that is already under way
    var relayCanProbe = true;       // false when there is no relay, or an older one that has no /probe
    var camPage = 0;                // page of the camera screen (tiles beyond the view size go to the next page)
    var tileGeo = null;             // where the 16:9 picture sits inside a tile
    var decoderCap = 99;            // lowered when the TV turns out to decode fewer streams at once
    var liveRun = 0;                // bumped on every stop, so late callbacks from an old run do nothing
    var liveTiles = [];             // { tile, index, slot, player, video, relay, live }
    var focusTimer = null;
    var showPassword = false;       // the Show password checkbox on the add / edit form
    var menu = null;                // options menu of one camera: { index, step: 'main' | 'remove', focus }
    var moveState = null;           // while a camera is being moved: { index, from, backup }
    var enterDown = false;          // OK is held down on a camera tile
    var enterDownAt = 0;
    var holdTimer = null;
    var holdFired = false;
    var keyupSeen = false;          // hold-OK needs key-release events; until one arrives OK acts at once
    var HOLD_MS = 700;
    var saveTicket = 0;
    var savedTicket = 0;
    var vault = { key: null, encrypted: false };
    var videoPool = [];             // tile <video> elements are reused, never thrown away: the TV frees a decoder with its element, not before
    var pendingNotice = '';
    var lastLiveIndex = 0;          // the camera that was live last, for focus mode when the toolbar is highlighted

    var player = null;              // mpegts.js player (FLV or relay TS)
    var avplayActive = false;       // AVPlay has a stream open
    var avplayPaused = false;
    var activeBackend = null;       // 'flv' | 'mse' | 'avplay'
    var startToken = 0;             // bumps on every (re)start; stale async steps check it
    var relaySessionId = null;
    var relayPollTimer = null;
    var mseFailedForRelay = false;  // MSE could not decode the relay stream: automatic mode uses AVPlay
    var reconnectTimer = null;
    var reconnectAttempt = 0;
    var overlayTimer = null;
    var lastMediaInfo = null;
    var lastRelayStatus = null;

    // ------------------------------------------------------------------ settings

    function cloneDefaults() {
        var copy = {};
        Object.keys(DEFAULTS).forEach(function (key) { copy[key] = DEFAULTS[key]; });
        return copy;
    }

    // A camera record is the settings fields plus an id.
    function cameraToSettings(cam) {
        var copy = {};
        Object.keys(DEFAULTS).forEach(function (key) {
            copy[key] = cam.hasOwnProperty(key) ? cam[key] : DEFAULTS[key];
        });
        return copy;
    }

    function newCameraId() {
        idCounter += 1;   // an NVR makes dozens of cameras in the same millisecond
        return 'c' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36) + idCounter.toString(36);
    }

    function normalizeCamera(raw) {
        var cam = cameraToSettings(raw || {});
        cam.id = (raw && raw.id) || newCameraId();
        if (!cam.name) {
            cam.name = cam.host;
        }
        return cam;
    }

    // ---- Diagnostics: what the app did, kept on the TV so that a session that ended badly leaves a trail

    function readLog(key) {
        try {
            var data = JSON.parse(window.localStorage.getItem(key) || '[]');
            return Array.isArray(data) ? data : [];
        } catch (e) {
            return [];
        }
    }

    function flushLog() {
        clearTimeout(logTimer);
        logTimer = null;
        try {
            window.localStorage.setItem(LOG_KEY, JSON.stringify(logLines));
        } catch (e) {
            // Storage unavailable: the log lasts until the app closes.
        }
    }

    function logEvent(message) {
        logLines.push({ t: Date.now(), m: String(message).slice(0, 160) });
        if (logLines.length > LOG_MAX) {
            logLines.shift();
        }
        if (!logTimer) {
            logTimer = setTimeout(flushLog, 800);   // not on every event: storage is slow on a TV
        }
    }

    function startLog() {
        var clean = null;
        try {
            clean = window.localStorage.getItem(CLEAN_KEY);
            window.localStorage.setItem(CLEAN_KEY, '0');
        } catch (e) {
            // Ignore.
        }
        var before = readLog(LOG_KEY);
        previousCrashed = clean === '0';
        previousLog = previousCrashed ? before : [];
        try {
            window.localStorage.setItem(LOG_PREV_KEY, JSON.stringify(previousLog));
        } catch (e) {
            // Ignore.
        }
        logEvent('started ' + APP_VERSION + (previousCrashed ? ' (the previous session did not end cleanly)' : ''));
        var lastHeap = 0;
        setInterval(function () {
            // Chromium builds report the JavaScript heap: a number that keeps climbing points at a leak.
            var memory = window.performance && window.performance.memory;
            if (memory && Math.abs(memory.usedJSHeapSize - lastHeap) > 2 * 1024 * 1024) {
                lastHeap = memory.usedJSHeapSize;
                logEvent('heap ' + Math.round(lastHeap / 1048576) + ' MB');
            }
        }, 5000);
    }

    function markCleanExit(clean) {
        flushLog();
        try {
            window.localStorage.setItem(CLEAN_KEY, clean ? '1' : '0');
        } catch (e) {
            // Ignore.
        }
    }

    // null when never chosen (a 1.0.0 per-camera "connect on launch" is then carried over), '' for off.
    function loadLaunch() {
        try {
            var saved = window.localStorage.getItem(LAUNCH_KEY);
            return saved === null ? null : saved;
        } catch (e) {
            return '';
        }
    }

    function saveLaunch() {
        try {
            window.localStorage.setItem(LAUNCH_KEY, launchCameraId || '');
        } catch (e) {
            // Storage unavailable: the choice lasts until the app closes.
        }
    }

    function loadFlag(key, fallback) {
        try {
            var saved = window.localStorage.getItem(key);
            if (saved === 'on' || saved === 'off') {
                return saved === 'on';
            }
        } catch (e) {
            // Storage unavailable: use the default.
        }
        return fallback;
    }

    function saveFlag(key, on) {
        try {
            window.localStorage.setItem(key, on ? 'on' : 'off');
        } catch (e) {
            // Storage unavailable: the choice lasts until the app closes.
        }
    }

    function loadSeen() {
        try {
            var data = JSON.parse(window.localStorage.getItem(SEEN_KEY) || '{}');
            if (data && typeof data === 'object' && !Array.isArray(data)) {
                return data;
            }
        } catch (e) {
            // Unreadable: start empty.
        }
        return {};
    }

    function saveSeen() {
        lastSeenSave = Date.now();
        var keep = {};
        cameras.forEach(function (cam) {
            if (seen[cam.id]) {
                keep[cam.id] = seen[cam.id];
            }
        });
        seen = keep;
        try {
            window.localStorage.setItem(SEEN_KEY, JSON.stringify(seen));
        } catch (e) {
            // Storage unavailable: the times last until the app closes.
        }
    }

    // 14:32 today, "Nov 19 14:32" on another day.
    function clockText(ms) {
        var d = new Date(ms);
        var two = function (n) { return (n < 10 ? '0' : '') + n; };
        var time = two(d.getHours()) + ':' + two(d.getMinutes());
        var now = new Date();
        if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate()) {
            return time;
        }
        return MONTHS[d.getMonth()] + ' ' + d.getDate() + ' ' + time;
    }

    function cameraLabel(cam) {
        return cam.name || cam.host || 'Camera';
    }

    // ---- storage of the camera list, with encrypted logins
    //
    // Usernames and passwords are encrypted with AES-256-GCM before they are written to localStorage,
    // bound to the camera's id. The key is a non-extractable CryptoKey kept in IndexedDB, so it is never
    // written out as bytes. That keeps the logins unreadable in copies of the app's stored data; it cannot
    // protect against code running inside the app itself. Where the TV's browser has no Web Crypto or
    // IndexedDB the logins are stored as plain text, and the app says so.

    function subtleCrypto() {
        var api = window.crypto || window.msCrypto;
        return api && (api.subtle || api.webkitSubtle) ? (api.subtle || api.webkitSubtle) : null;
    }

    function toBytes(text) {
        var binary = unescape(encodeURIComponent(text));
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }

    function fromBytes(bytes) {
        var binary = '';
        for (var i = 0; i < bytes.length; i += 1) {
            binary += String.fromCharCode(bytes[i]);
        }
        return decodeURIComponent(escape(binary));
    }

    function toBase64(bytes) {
        var binary = '';
        for (var i = 0; i < bytes.length; i += 1) {
            binary += String.fromCharCode(bytes[i]);
        }
        return window.btoa(binary);
    }

    function fromBase64(text) {
        var binary = window.atob(text);
        var bytes = new Uint8Array(binary.length);
        for (var i = 0; i < binary.length; i += 1) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    }

    // Find the key, or make one the first time. Always calls done(); vault.encrypted says what happened.
    function initVault(done) {
        var subtle = subtleCrypto();
        if (!subtle || !window.indexedDB) {
            done();
            return;
        }
        var finished = false;
        function finish() {
            if (!finished) {
                finished = true;
                done();
            }
        }
        // A TV whose storage never answers must not leave the app waiting: start without encryption.
        setTimeout(function () {
            if (!finished) {
                vault.key = null;
                vault.encrypted = false;
                finish();
            }
        }, 3000);
        try {
            var open = window.indexedDB.open('rtsp-viewer', 1);
            open.onupgradeneeded = function () {
                open.result.createObjectStore('keys');
            };
            open.onerror = finish;
            open.onsuccess = function () {
                var db = open.result;
                var get = db.transaction('keys', 'readonly').objectStore('keys').get('main');
                get.onerror = finish;
                get.onsuccess = function () {
                    if (finished) {
                        return;
                    }
                    if (get.result) {
                        vault.key = get.result;
                        vault.encrypted = true;
                        finish();
                        return;
                    }
                    subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']).then(function (key) {
                        var tx = db.transaction('keys', 'readwrite');
                        tx.objectStore('keys').put(key, 'main');
                        tx.oncomplete = function () {
                            if (finished) {
                                return;
                            }
                            vault.key = key;
                            vault.encrypted = true;
                            finish();
                        };
                        tx.onerror = finish;
                        tx.onabort = finish;
                    }, finish);
                };
            };
        } catch (e) {
            finish();
        }
    }

    // done(text), or done(null) when encrypting failed
    function sealLogin(cam, done) {
        try {
            var iv = new Uint8Array(12);
            (window.crypto || window.msCrypto).getRandomValues(iv);
            subtleCrypto().encrypt(
                { name: 'AES-GCM', iv: iv, additionalData: toBytes(cam.id) },
                vault.key,
                toBytes(JSON.stringify({ user: cam.user, password: cam.password }))
            ).then(function (buffer) {
                done('v1.' + toBase64(iv) + '.' + toBase64(new Uint8Array(buffer)));
            }, function () {
                done(null);
            });
        } catch (e) {
            done(null);
        }
    }

    // done({ user, password }), or done(null) when the text cannot be read with this key
    function openLogin(cam, text, done) {
        var parts = String(text).split('.');
        if (parts.length !== 3 || parts[0] !== 'v1') {
            done(null);
            return;
        }
        try {
            subtleCrypto().decrypt(
                { name: 'AES-GCM', iv: fromBase64(parts[1]), additionalData: toBytes(cam.id) },
                vault.key,
                fromBase64(parts[2])
            ).then(function (buffer) {
                try {
                    var login = JSON.parse(fromBytes(new Uint8Array(buffer)));
                    done({ user: String(login.user || ''), password: String(login.password || '') });
                } catch (e) {
                    done(null);
                }
            }, function () {
                done(null);
            });
        } catch (e2) {
            done(null);
        }
    }

    // done(list, info): info.unreadable = cameras whose login could not be decrypted,
    // info.resave = plain-text logins that should now be stored encrypted.
    function loadCameras(done) {
        var raw = null;
        try {
            raw = window.localStorage.getItem(CAMERAS_KEY);
        } catch (e) {
            raw = null;
        }
        var items = [];
        if (raw !== null) {
            try {
                var data = JSON.parse(raw);
                if (data && Array.isArray(data.cameras)) {
                    items = data.cameras;
                }
            } catch (e2) {
                // Unreadable list: start empty rather than crash.
            }
        }
        var list = [];
        var info = { unreadable: 0, resave: false };
        var remaining = items.length;
        if (!remaining) {
            done(list, info);
            return;
        }
        items.forEach(function (item, index) {
            item = item || {};
            var cam = normalizeCamera(item);
            list[index] = cam;
            if (item.autoconnect === 'on' && !info.legacyLaunch) {
                info.legacyLaunch = cam.id;   // 1.0.0 kept this on each camera
            }
            function next() {
                remaining -= 1;
                if (!remaining) {
                    done(list, info);
                }
            }
            if (typeof item.secret === 'string') {
                cam.user = '';
                cam.password = '';
                if (!vault.encrypted) {
                    info.unreadable += 1;
                    next();
                    return;
                }
                openLogin(cam, item.secret, function (login) {
                    if (login) {
                        cam.user = login.user;
                        cam.password = login.password;
                    } else {
                        info.unreadable += 1;
                    }
                    next();
                });
                return;
            }
            if (vault.encrypted && (item.password || item.user)) {
                info.resave = true;   // stored in plain text before encryption was available
            }
            next();
        });
    }

    function saveCameras() {
        saveTicket += 1;
        var ticket = saveTicket;
        var snapshot = cameras.map(function (cam) {
            var copy = {};
            Object.keys(cam).forEach(function (key) { copy[key] = cam[key]; });
            return copy;
        });
        var out = new Array(snapshot.length);
        var remaining = snapshot.length;
        var failed = false;
        function write() {
            if (failed) {
                el.camMessage.textContent = 'Could not encrypt the camera logins, so the changes were not saved.';
                return;
            }
            if (ticket < savedTicket) {
                return;   // a newer save already went through
            }
            savedTicket = ticket;
            try {
                window.localStorage.setItem(CAMERAS_KEY, JSON.stringify({ version: 2, encrypted: vault.encrypted, cameras: out }));
            } catch (e) {
                // Storage unavailable: the app still works for this session.
            }
        }
        function check() {
            remaining -= 1;
            if (!remaining) {
                write();
            }
        }
        if (!remaining) {
            write();
            return;
        }
        snapshot.forEach(function (cam, index) {
            if (!vault.encrypted) {
                out[index] = cam;
                check();
                return;
            }
            sealLogin(cam, function (text) {
                if (text === null) {
                    failed = true;
                } else {
                    var stored = {};
                    Object.keys(cam).forEach(function (key) {
                        if (key !== 'user' && key !== 'password') {
                            stored[key] = cam[key];
                        }
                    });
                    stored.secret = text;
                    out[index] = stored;
                }
                check();
            });
        });
    }

    function buildStreamUrl(opts) {
        var defaultPort = opts.scheme === 'https' ? '443' : '80';
        var hostPort = opts.host + (opts.port && opts.port !== defaultPort ? ':' + opts.port : '');
        return opts.scheme + '://' + hostPort +
            '/flv?port=1935&app=bcs' +
            '&stream=channel' + opts.channel + '_' + opts.stream + '.bcs' +
            '&user=' + encodeURIComponent(opts.user) +
            '&password=' + encodeURIComponent(opts.password);
    }

    function maskPassword(url) {
        return url.replace(/password=[^&]*/, 'password=••••');
    }

    // ------------------------------------------------------------------ form rendering

    function visibleRows() {
        return rows.filter(function (row) { return !row.classList.contains('hidden'); });
    }

    // Rows marked data-mode only apply to one connection mode; data-kind to adding one camera or a whole NVR;
    // data-existing (Delete) only exist while editing a saved camera, data-new-only only while adding.
    function rowHidden(row) {
        var mode = row.getAttribute('data-mode');
        if (mode && mode !== settings.mode) {
            return true;
        }
        var kind = row.getAttribute('data-kind');
        if (kind && kind !== settings.kind) {
            return true;
        }
        if (row.hasAttribute('data-existing') && !editingCamera) {
            return true;
        }
        return row.hasAttribute('data-new-only') && !!editingCamera;
    }

    function applyModeVisibility() {
        rows.forEach(function (row) {
            row.classList.toggle('hidden', rowHidden(row));
        });
    }

    function toggleShowPassword() {
        showPassword = !showPassword;
        renderShowPassword();
    }

    function renderShowPassword() {
        var input = document.getElementById('f-password');
        input.type = showPassword ? 'text' : 'password';
        el.showPass.classList.toggle('on', showPassword);
    }

    function renderRow(row) {
        var field = row.getAttribute('data-field');
        if (!field) {
            return;
        }
        var type = row.getAttribute('data-type');
        if (type === 'text') {
            row.querySelector('input').value = settings[field];
        } else {
            var value = String(settings[field]);
            row.querySelector('.value').textContent = LABELS.hasOwnProperty(value) ? LABELS[value] : value;
        }
    }

    function renderForm() {
        applyModeVisibility();
        rows.forEach(renderRow);
        renderShowPassword();
    }

    // target: a row element, or an index into the visible rows.
    function setFocus(target) {
        var list = visibleRows();
        var index = typeof target === 'number' ? target : list.indexOf(target);
        index = Math.max(0, Math.min(list.length - 1, index));
        focusedRow = list[index];
        rows.forEach(function (row) {
            row.classList.toggle('focused', row === focusedRow);
        });
        focusedRow.scrollIntoView({ block: 'nearest' });
    }

    function moveFocus(direction) {
        setFocus(visibleRows().indexOf(focusedRow) + direction);
    }

    function cycleOption(row, direction) {
        var field = row.getAttribute('data-field');
        var options = row.getAttribute('data-options').split(',');
        var index = options.indexOf(String(settings[field]));
        index = (index + direction + options.length) % options.length;
        settings[field] = options[index];
        renderRow(row);
        if (field === 'mode' || field === 'kind') {
            applyModeVisibility();
        }
    }

    function stepValue(row, direction) {
        var field = row.getAttribute('data-field');
        var min = parseInt(row.getAttribute('data-min'), 10);
        var max = parseInt(row.getAttribute('data-max'), 10);
        var value = parseInt(settings[field], 10) + direction;
        settings[field] = Math.max(min, Math.min(max, value));
        renderRow(row);
    }

    function adjustRow(row, direction) {
        var type = row.getAttribute('data-type');
        if (type !== 'text' && row.getAttribute('data-field') !== 'password') {
            clearFieldProblems();
        }
        if (type === 'toggle') {
            cycleOption(row, direction);
        } else if (type === 'stepper') {
            stepValue(row, direction);
        } else if (row.getAttribute('data-field') === 'password') {
            toggleShowPassword();   // the Show checkbox sits in the password row: left / right tick it
        }
    }

    function activateRow(row) {
        var action = row.getAttribute('data-action');
        if (action === 'start') {
            startFromForm();
            return;
        }
        if (action === 'save') {
            saveFromForm();
            return;
        }
        if (action === 'delete') {
            deleteFromForm(row);
            return;
        }
        if (action === 'test') {
            testConnection();
            return;
        }
        var type = row.getAttribute('data-type');
        if (type === 'text') {
            // Hand DOM focus to the input: the TV's on-screen keyboard opens.
            row.querySelector('input').focus();
        } else {
            adjustRow(row, 1);
        }
    }

    function commitInput(input) {
        var field = input.parentNode.getAttribute('data-field');
        var value = input.value.trim();
        if (settings[field] !== value) {
            clearFieldProblems();   // the person fixed something: the marks no longer apply
        }
        settings[field] = value;
    }

    // kind: '' (a problem), 'ok' (it worked) or 'info' (in progress)
    function showSetupMessage(text, kind) {
        el.setupMessage.textContent = text || '';
        el.setupMessage.className = kind || '';
    }

    function fieldRow(name) {
        return el.form.querySelector('[data-field="' + name + '"]');
    }

    function clearFieldProblems() {
        rows.forEach(function (row) {
            row.classList.remove('bad');
            var note = row.querySelector('.row-error');
            if (note) {
                row.removeChild(note);
            }
        });
        showSetupMessage('');
    }

    // Mark the fields that need fixing (red outline), put the plain-language reason under the first
    // one that is on screen, and move the highlight there.
    function flagField(fields, message) {
        clearFieldProblems();
        var shown = (fields || []).map(fieldRow).filter(function (row) {
            return row && !row.classList.contains('hidden');
        });
        shown.forEach(function (row) { row.classList.add('bad'); });
        if (shown.length) {
            var note = document.createElement('div');
            note.className = 'row-error';
            note.textContent = message;
            shown[0].appendChild(note);
            setFocus(shown[0]);
        }
        showSetupMessage(message);
    }

    // null when the form is fine, else { fields: [data-field names], message }
    function validateSettings() {
        if (!settings.host) {
            return { fields: ['host'], message: 'Enter the camera IP address first.' };
        }
        if (settings.mode === 'rtsp') {
            if (settings.rtspPort && !/^\d+$/.test(settings.rtspPort)) {
                return { fields: ['rtspPort'], message: 'The RTSP port must be a number, usually 554.' };
            }
        } else if (settings.port && !/^\d+$/.test(settings.port)) {
            return { fields: ['port'], message: 'The HTTP port must be a number, usually 80.' };
        }
        return null;
    }

    // ---- Test connection: try the camera with what is on the form, before anything is saved

    function setTestButton(text) {
        var row = el.form.querySelector('[data-action="test"]');
        if (row) {
            row.textContent = text;
        }
    }

    function stopTest() {
        testToken += 1;
        if (testBusy) {
            testBusy = false;
            setTestButton('Test connection');
        }
        if (testRelay) {
            testRelay = false;
            relayRequest('POST', '/stop?slot=' + TEST_SLOT, {}, function () {});
        }
    }

    function cancelTest() {
        stopTest();
        showSetupMessage('Test cancelled.', 'info');
    }

    function testFailure(fields, message) {
        return { ok: false, fields: fields, message: message };
    }

    function testChannelField() {
        return settings.kind === 'nvr' ? 'nvrCount' : 'channel';
    }

    // The relay's error code, in words a person can act on. Each one names the field to look at.
    function describeRtspFailure(st, opts) {
        var port = opts.rtspPort || '554';
        switch (st.errorCode) {
            case 'auth':
                return testFailure(['password', 'user'], 'Wrong username or password: the camera refused the login (401).');
            case 'unreachable':
                return testFailure(['host', 'rtspPort'], 'Cannot reach ' + opts.host + ' on RTSP port ' + port +
                    '. Check the IP address, that the TV is on the same network, and that RTSP is switched on in the camera.');
            case 'notfound':
                return opts.rtspPath
                    ? testFailure(['rtspPath'], 'The camera has no stream at that RTSP path (404). Check the path, or leave it empty to try the standard ones.')
                    : testFailure([testChannelField(), 'rtspPath'], 'The camera has no stream at the standard RTSP paths (404). Check the channel number, or fill in the RTSP path.');
            case 'busy':
                return testFailure(['host'], 'The camera has too many viewers right now. Close the camera app elsewhere and test again.');
            default:
                return testFailure([], st.error || 'The camera stopped the stream.');
        }
    }

    function runRtspTest(opts, token, done) {
        ensureRelay(function (err) {
            if (token !== testToken) {
                return;
            }
            if (err) {
                done(testFailure([], err.message));
                return;
            }
            relayRequest('POST', '/start', {
                slot: TEST_SLOT,
                host: opts.host,
                port: parseInt(opts.rtspPort, 10) || 554,
                user: opts.user,
                pass: opts.password,
                channel: opts.channel,
                stream: opts.stream,
                path: opts.rtspPath,
                audio: false
            }, function (err2, data) {
                if (token !== testToken) {
                    return;
                }
                if (err2 || !data.ok) {
                    done(testFailure([], 'The relay could not start the test' + (data && data.error ? ': ' + data.error : '.')));
                    return;
                }
                testRelay = true;
                var since = Date.now();
                (function poll() {
                    relayRequest('GET', '/status?slot=' + TEST_SLOT, null, function (err3, st) {
                        if (token !== testToken) {
                            return;
                        }
                        if (err3) {
                            done(testFailure([], 'Lost contact with the relay.'));
                            return;
                        }
                        if (st.state === 'error') {
                            done(describeRtspFailure(st, opts));
                            return;
                        }
                        if (st.state === 'playing') {
                            var codec = st.video ? codecName(st.video.codec) : '';
                            done({ ok: true, message: 'Connection works' + (codec ? ': ' + codec + ' video' : '') + ' from ' + opts.host + '.' });
                            return;
                        }
                        if (Date.now() - since > TEST_TIMEOUT_MS) {
                            done(st.state === 'waiting'
                                ? testFailure(['stream', 'rtspPath'], 'The camera answered but sent no picture. Try the other stream (Sub or Main), or fill in the RTSP path.')
                                : testFailure(['host', 'rtspPort'], 'The camera did not answer in time. Check the IP address and RTSP port.'));
                            return;
                        }
                        setTimeout(poll, 500);
                    });
                }());
            });
        });
    }

    // HTTP-FLV: ask for the stream and look only at the answer's status line.
    function runFlvTest(opts, token, done) {
        var finished = false;
        var xhr = new XMLHttpRequest();
        var timer = null;
        function end(result) {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(timer);
            try {
                xhr.abort();
            } catch (e) {
                // Ignore.
            }
            if (token === testToken) {
                done(result);
            }
        }
        function unreachable() {
            end(testFailure(['host', 'port'], 'Cannot reach ' + opts.host + (opts.port && opts.port !== '80' ? ':' + opts.port : '') +
                '. Check the IP address, the HTTP port and that the TV is on the same network.'));
        }
        timer = setTimeout(unreachable, TEST_TIMEOUT_MS);
        xhr.open('GET', buildStreamUrl(opts), true);
        xhr.onreadystatechange = function () {
            if (xhr.readyState < 2 || finished) {
                return;
            }
            var status = xhr.status;
            if (status >= 200 && status < 300) {
                end({ ok: true, message: 'Connection works: the camera is sending its FLV stream.' });
            } else if (status === 401 || status === 403) {
                end(testFailure(['password', 'user'], 'Wrong username or password: the camera refused the login (' + status + ').'));
            } else if (status === 404) {
                end(testFailure([testChannelField()], 'The camera is there but has no stream at that channel (404). Check the channel number and that the camera supports FLV.'));
            } else if (status === 0) {
                unreachable();
            } else {
                end(testFailure([], 'The camera answered with error ' + status + '.'));
            }
        };
        xhr.onerror = unreachable;
        xhr.ontimeout = unreachable;
        xhr.send();
    }

    function testConnection() {
        if (testBusy) {
            return;
        }
        clearFieldProblems();
        var problem = validateSettings();
        if (problem) {
            flagField(problem.fields, problem.message);
            return;
        }
        stopTest();
        var token = testToken;
        var opts = {};
        Object.keys(DEFAULTS).forEach(function (key) { opts[key] = settings[key]; });
        if (settings.kind === 'nvr') {
            opts.channel = 1;   // channel 1 stands in for the whole NVR
        }
        testBusy = true;
        setTestButton('Testing…  RETURN cancels');
        showSetupMessage('Testing the connection…', 'info');
        var done = function (result) {
            if (token !== testToken) {
                return;
            }
            stopTest();
            if (result.ok) {
                showSetupMessage(result.message, 'ok');
            } else {
                flagField(result.fields, result.message);
            }
        };
        if (opts.mode === 'rtsp') {
            runRtspTest(opts, token, done);
        } else {
            runFlvTest(opts, token, done);
        }
    }

    // Validate the form and store it: updates the camera being edited, or adds a new one.
    function commitForm() {
        var problem = validateSettings();
        if (problem) {
            flagField(problem.fields, problem.message);
            return null;
        }
        stopTest();
        showSetupMessage('');
        if (!settings.name) {
            settings.name = settings.host;
        }
        var cam = editingCamera;
        if (!cam && settings.kind === 'nvr') {
            cam = addNvrChannels();
        } else {
            if (!cam) {
                cam = { id: newCameraId() };
                cameras.push(cam);
            }
            Object.keys(DEFAULTS).forEach(function (key) { cam[key] = settings[key]; });
        }
        editingCamera = cam;
        saveCameras();
        camTile = cameras.indexOf(cam);
        camZone = 'grid';
        return cam;
    }

    // An NVR is entered once: one camera per channel, 1 to the channel count, all sharing the address and login.
    // The first one is returned.
    function addNvrChannels() {
        var count = Math.max(1, Math.min(63, parseInt(settings.nvrCount, 10) || 1));
        var first = null;
        for (var channel = 1; channel <= count; channel++) {
            var cam = { id: newCameraId(), name: settings.name + ' ' + channel, channel: channel };
            Object.keys(DEFAULTS).forEach(function (key) {
                if (key !== 'name' && key !== 'channel') {
                    cam[key] = settings[key];
                }
            });
            cameras.push(cam);
            first = first || cam;
        }
        pendingNotice = 'Added ' + count + ' channel' + (count === 1 ? '' : 's') + ' from ' + settings.host +
            '. Hold OK on a camera to edit, duplicate or remove it.';
        return first;
    }

    function startFromForm() {
        var cam = commitForm();
        if (cam) {
            openPlayer(cameras.indexOf(cam));
        }
    }

    function saveFromForm() {
        if (commitForm()) {
            showCameras();
        }
    }

    function deleteFromForm(row) {
        if (!editingCamera) {
            return;
        }
        if (!deleteArmed) {
            deleteArmed = true;
            row.textContent = 'Press OK again to delete this camera';
            return;
        }
        cameras.splice(cameras.indexOf(editingCamera), 1);
        saveCameras();
        showCameras();
    }

    function disarmDelete() {
        deleteArmed = false;
        var row = el.form.querySelector('[data-action="delete"]');
        if (row) {
            row.textContent = 'Delete camera';
        }
    }

    // Open the form for a saved camera, or blank to add a new one.
    function openEditor(cam) {
        editingCamera = cam || null;
        settings = cam ? cameraToSettings(cam) : cloneDefaults();
        settings.kind = 'camera';   // not saved with the camera: only used while adding
        settings.nvrCount = 4;
        stopTest();
        clearFieldProblems();
        disarmDelete();
        showPassword = false;
        el.setupTitle.textContent = cam ? 'Edit camera' : 'Add camera';
        showView('setup');
        renderForm();
        setFocus(0);
    }

    // RETURN on the form: back to the camera list, nothing saved.
    function cancelEditor() {
        showCameras();
    }

    // ------------------------------------------------------------------ views

    function showView(name) {
        if (currentView === 'setup' && name !== 'setup') {
            stopTest();   // leaving the form: free the relay slot the test used
        }
        currentView = name;
        el.cameras.classList.toggle('hidden', name !== 'cameras');
        el.setup.classList.toggle('hidden', name !== 'setup');
        el.player.classList.toggle('hidden', name !== 'player');
        el.about.classList.toggle('hidden', name !== 'about');
        el.update.classList.toggle('hidden', name !== 'update');
        el.log.classList.toggle('hidden', name !== 'log');
        logEvent('screen: ' + name);
        if (name === 'cameras') {
            startProbing();
        } else {
            stopProbing();
        }
        if (name !== 'cameras') {
            stopLiveTiles();
        }
    }

    // ---- About screen

    function appVersion() {
        try {
            var version = window.tizen.application.getCurrentApplication().appInfo.version;
            if (version) {
                return version;
            }
        } catch (e) {
            // Not running on a TV: use the built-in number.
        }
        return APP_VERSION;
    }

    function openAbout(fromSettings) {
        returnToSettings = fromSettings === true;
        closeSettings();
        el.aboutVersion.textContent = 'Version ' + appVersion();
        el.aboutStorage.textContent = vault.encrypted
            ? 'Camera user names and passwords are stored encrypted on this TV.'
            : 'This TV cannot encrypt, so camera logins are stored as plain text.';
        showView('about');
    }

    function handleAboutKey(event) {
        switch (event.keyCode) {
            case KEY.RETURN:
            case KEY.ENTER:
            case KEY.BLUE:
                leaveSubScreen();
                break;
            case KEY.EXIT:
                exitApp();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    // Back from About or Check for updates: the camera screen, with Settings open again if that is where we came from.
    function leaveSubScreen() {
        updateToken += 1;
        var back = returnToSettings;
        returnToSettings = false;
        showCameras();
        if (back) {
            openSettings(true);
        }
    }

    function formatLog(lines, count) {
        var two = function (n) { return (n < 10 ? '0' : '') + n; };
        return lines.slice(-count).map(function (line) {
            var d = new Date(line.t);
            return two(d.getHours()) + ':' + two(d.getMinutes()) + ':' + two(d.getSeconds()) + '  ' + line.m;
        }).join('\n');
    }

    function openDiagnostics(fromSettings) {
        returnToSettings = fromSettings === true;
        closeSettings();
        showView('log');
        var text;
        if (previousCrashed) {
            text = 'PREVIOUS SESSION, ended unexpectedly. Its last events:\n' +
                (previousLog.length ? formatLog(previousLog, 14) : '(none were saved: it ended within a second of starting)') +
                '\n\nTHIS SESSION:\n' + formatLog(logLines, 12);
        } else {
            text = 'THIS SESSION:\n' + formatLog(logLines, 28);
        }
        el.logSub.textContent = 'Version ' + appVersion() + (previousCrashed ? '  ·  the last session ended unexpectedly' : '');
        el.logText.textContent = text;
    }

    function handleLogKey(event) {
        switch (event.keyCode) {
            case KEY.RETURN:
            case KEY.ENTER:
            case KEY.BLUE:
                leaveSubScreen();
                break;
            case KEY.EXIT:
                exitApp();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    // ---- Check for updates: ask GitHub for the newest release; if it is newer, show QR codes for it

    function versionParts(text) {
        return String(text || '').replace(/^[^0-9]*/, '').split('.').map(function (n) { return parseInt(n, 10) || 0; });
    }

    // 1 when a is newer than b, -1 when older, 0 when the same.
    function compareVersions(a, b) {
        var x = versionParts(a);
        var y = versionParts(b);
        for (var i = 0; i < Math.max(x.length, y.length); i++) {
            var diff = (x[i] || 0) - (y[i] || 0);
            if (diff) {
                return diff > 0 ? 1 : -1;
            }
        }
        return 0;
    }

    function renderUpdate(view) {
        updateState = view.state;
        el.updateTitle.textContent = view.title;
        el.updateSub.textContent = view.sub || '';
        el.updateText.textContent = view.text || '';
        el.updateQrs.classList.toggle('hidden', !view.release);
        el.qrRelease.classList.toggle('hidden', !view.release);
        el.qrInstall.classList.toggle('hidden', !view.install);
        el.updateKeys.textContent = view.state === 'error' ? 'OK try again   RETURN back' : 'RETURN back';
    }

    function openUpdate(fromSettings) {
        returnToSettings = fromSettings === true;
        closeSettings();
        showView('update');
        runUpdateCheck();
    }

    function runUpdateCheck() {
        updateToken += 1;
        var token = updateToken;
        var mine = appVersion();
        var finished = false;
        renderUpdate({ state: 'checking', title: 'Checking for updates…', sub: 'Version ' + mine + ' is installed.' });
        function fail(text) {
            if (finished || token !== updateToken) {
                return;
            }
            finished = true;
            renderUpdate({ state: 'error', title: 'Could not check for updates', sub: 'Version ' + mine + ' is installed.', text: text, release: true });
        }
        var xhr = new XMLHttpRequest();
        xhr.open('GET', RELEASES_API, true);
        xhr.timeout = UPDATE_TIMEOUT_MS;
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4 || finished || token !== updateToken) {
                return;
            }
            if (xhr.status === 0) {
                fail('GitHub could not be reached. Check that the TV is connected to the internet. The code below opens the releases page on your phone.');
                return;
            }
            if (xhr.status === 404) {
                fail('No release has been published on GitHub yet.');
                return;
            }
            if (xhr.status !== 200) {
                fail(xhr.status === 403 ? 'GitHub is limiting requests right now. Try again in a little while.' : 'GitHub answered with error ' + xhr.status + '.');
                return;
            }
            var data = null;
            try {
                data = JSON.parse(xhr.responseText);
            } catch (e) {
                data = null;
            }
            var latest = data && typeof data.tag_name === 'string' ? data.tag_name.replace(/^[^0-9]*/, '') : '';
            if (!latest) {
                fail('GitHub sent an answer this app could not read.');
                return;
            }
            finished = true;
            if (compareVersions(latest, mine) > 0) {
                renderUpdate({
                    state: 'available',
                    title: 'Update available',
                    sub: 'Version ' + latest + ' is out. You have ' + mine + '.',
                    text: 'Scan a code with your phone. The GitHub release has the package file; the Apps2Samsung page installs the app on your TV.',
                    release: true,
                    install: true
                });
            } else {
                renderUpdate({
                    state: 'uptodate',
                    title: 'You are up to date',
                    sub: 'RTSP Viewer ' + mine + ' is the newest version.',
                    text: compareVersions(latest, mine) < 0 ? 'The newest release on GitHub is ' + latest + '.' : ''
                });
            }
        };
        xhr.ontimeout = function () {
            fail('GitHub did not answer in time. Check that the TV is connected to the internet.');
        };
        xhr.onerror = function () {
            fail('GitHub could not be reached. Check that the TV is connected to the internet. The code below opens the releases page on your phone.');
        };
        xhr.send();
    }

    function handleUpdateKey(event) {
        switch (event.keyCode) {
            case KEY.ENTER:
                if (updateState === 'error') {
                    runUpdateCheck();
                } else {
                    leaveSubScreen();
                }
                break;
            case KEY.RETURN:
            case KEY.BLUE:
                leaveSubScreen();
                break;
            case KEY.EXIT:
                exitApp();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    function exitApp() {
        markCleanExit(true);
        stopLiveTiles();
        stopRelaySession();
        try {
            window.tizen.application.getCurrentApplication().exit();
        } catch (e) {
            // Not running on Tizen (e.g. desktop browser during development).
        }
    }

    // ------------------------------------------------------------------ camera screen

    function describeCamera(cam) {
        return cam.host + (cam.mode === 'rtsp' ? '  ·  RTSP' : '') + '  ·  ch ' + cam.channel + '  ·  ' + cam.stream;
    }

    function showCameras() {
        editingCamera = null;
        editMode = false;
        showView('cameras');
        renderCameraList();
        if (pendingNotice) {
            el.camMessage.textContent = pendingNotice;
            pendingNotice = '';
        }
        startLiveTiles();
    }

    function renderCameraList() {
        el.camGrid.innerHTML = '';
        camTiles = [];
        el.camMessage.textContent = '';
        el.camMessage.className = '';
        cameras.forEach(function (cam, index) {
            var tile = document.createElement('div');
            tile.className = 'tile';
            var thumb = document.createElement('div');
            thumb.className = 'thumb';
            var badge = document.createElement('div');
            badge.className = 'edit-badge';
            badge.textContent = '⋯ Options';
            thumb.appendChild(badge);
            var note = document.createElement('div');
            note.className = 'thumb-note';
            thumb.appendChild(note);
            var streamInfo = document.createElement('div');
            streamInfo.className = 'stream-badge hidden';
            thumb.appendChild(streamInfo);
            tile.badge = streamInfo;
            var info = document.createElement('div');
            info.className = 'tile-info';
            var title = document.createElement('div');
            title.className = 'tile-name';
            title.textContent = cameraLabel(cam);
            var sub = document.createElement('div');
            sub.className = 'tile-sub';
            sub.textContent = describeCamera(cam);
            var liveLine = document.createElement('div');
            liveLine.className = 'tile-live';
            tile.liveLine = liveLine;
            info.appendChild(title);
            info.appendChild(sub);
            info.appendChild(liveLine);
            tile.appendChild(thumb);
            tile.appendChild(info);
            tile.addEventListener('click', function () {
                camZone = 'grid';
                camTile = index;
                applyCamFocus();
                activateCamera();
            });
            el.camGrid.appendChild(tile);
            camTiles.push(tile);
        });
        refreshIdleInfo();
        el.camGrid.classList.toggle('editing', editMode);
        renderSettings();
        el.camEmpty.classList.toggle('hidden', cameras.length > 0);
        if (!cameras.length) {
            camZone = 'toolbar';
            camToolbar = 0;
        }
        camTile = Math.max(0, Math.min(cameras.length - 1, camTile));
        camPage = pageOf(camTile);
        layoutTiles();
        applyCamFocus();
    }

    // ---- options for one camera (hold OK on its tile): edit, duplicate, move, remove

    function openCameraMenu(index) {
        if (!cameras[index]) {
            return;
        }
        menu = { index: index, step: 'main', focus: 0 };
        renderMenu();
    }

    function menuItems() {
        return menu.step === 'remove'
            ? ['Yes, remove this camera', 'No, keep it']
            : ['Edit camera', 'Duplicate camera', 'Move camera', 'Remove camera', 'Close'];
    }

    function renderMenu() {
        var cam = cameras[menu.index];
        el.camMenuTitle.textContent = menu.step === 'remove' ? 'Remove "' + cameraLabel(cam) + '"?' : cameraLabel(cam);
        el.camMenuItems.innerHTML = '';
        menuItems().forEach(function (label, i) {
            var item = document.createElement('div');
            item.className = 'cam-menu-item' + (i === menu.focus ? ' focused' : '') +
                (menu.step === 'remove' && i === 0 ? ' danger' : '');
            item.textContent = label;
            item.addEventListener('click', function () {
                if (menu) {
                    menu.focus = i;
                    chooseMenuItem();
                }
            });
            el.camMenuItems.appendChild(item);
        });
        el.camMenu.classList.remove('hidden');
    }

    function closeCameraMenu() {
        menu = null;
        el.camMenu.classList.add('hidden');
    }

    function chooseMenuItem() {
        var index = menu.index;
        var choice = menu.focus;
        if (menu.step === 'remove') {
            if (choice === 0) {
                closeCameraMenu();
                removeCamera(index);
            } else {
                menu.step = 'main';
                menu.focus = 3;
                renderMenu();
            }
            return;
        }
        if (choice === 0) {
            closeCameraMenu();
            openEditor(cameras[index]);
        } else if (choice === 1) {
            closeCameraMenu();
            duplicateCamera(index);
        } else if (choice === 2) {
            closeCameraMenu();
            startMove(index);
        } else if (choice === 3) {
            menu.step = 'remove';
            menu.focus = 1;   // the safe answer is pre-selected
            renderMenu();
        } else {
            closeCameraMenu();
        }
    }

    function handleMenuKey(event) {
        var count = menuItems().length;
        switch (event.keyCode) {
            case KEY.UP:
                menu.focus = (menu.focus + count - 1) % count;
                renderMenu();
                break;
            case KEY.DOWN:
                menu.focus = (menu.focus + 1) % count;
                renderMenu();
                break;
            case KEY.ENTER:
                chooseMenuItem();
                break;
            case KEY.RETURN:
                if (menu.step === 'remove') {
                    menu.step = 'main';
                    menu.focus = 3;
                    renderMenu();
                } else {
                    closeCameraMenu();
                }
                break;
            case KEY.EXIT:
                exitApp();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    // A copy right after the original, with the same address, login and settings. It does not connect on launch.
    function duplicateCamera(index) {
        var source = cameras[index];
        if (!source) {
            return;
        }
        var copy = {};
        Object.keys(source).forEach(function (key) { copy[key] = source[key]; });
        copy.id = newCameraId();
        copy.name = cameraLabel(source) + ' copy';
        cameras.splice(index + 1, 0, copy);
        saveCameras();
        camTile = index + 1;
        camZone = 'grid';
        pendingNotice = 'Added "' + copy.name + '". Hold OK on it to change its channel or address.';
        showCameras();
    }

    function removeCamera(index) {
        cameras.splice(index, 1);
        saveCameras();
        camTile = Math.max(0, Math.min(cameras.length - 1, index));
        showCameras();
    }

    // Move: the camera is picked up and follows the arrow keys; OK puts it down, RETURN puts it back.
    function startMove(index) {
        stopLiveTiles();
        moveState = { index: index, from: index, backup: cameras.slice() };
        showMoveHint();
        applyMoveHighlight();
    }

    function showMoveHint() {
        el.camMessage.className = 'move-hint';   // an instruction, not a warning
        el.camMessage.textContent = 'Moving "' + cameraLabel(cameras[moveState.index]) +
            '": arrows move it, OK places it, RETURN cancels.';
    }

    function applyMoveHighlight() {
        camTiles.forEach(function (tile, i) {
            tile.classList.toggle('moving', !!moveState && i === moveState.index);
        });
    }

    function moveCameraBy(dx, dy) {
        var target = moveState.index + dx + dy * VIEW_MODES[viewMode].cols;
        target = Math.max(0, Math.min(cameras.length - 1, target));
        if (target === moveState.index) {
            return;
        }
        var cam = cameras.splice(moveState.index, 1)[0];
        cameras.splice(target, 0, cam);
        moveState.index = target;
        camTile = target;
        camZone = 'grid';
        renderCameraList();   // the tiles in their new order, on the page that now holds it
        showMoveHint();
        applyMoveHighlight();
    }

    function finishMove(keep) {
        if (keep) {
            saveCameras();
        } else {
            cameras = moveState.backup;
            camTile = moveState.from;
        }
        moveState = null;
        showCameras();
    }

    function handleMoveKey(event) {
        switch (event.keyCode) {
            case KEY.LEFT:
                moveCameraBy(-1, 0);
                break;
            case KEY.RIGHT:
                moveCameraBy(1, 0);
                break;
            case KEY.UP:
                moveCameraBy(0, -1);
                break;
            case KEY.DOWN:
                moveCameraBy(0, 1);
                break;
            case KEY.ENTER:
                finishMove(true);
                break;
            case KEY.RETURN:
                finishMove(false);
                break;
            case KEY.EXIT:
                exitApp();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    // ---- view size: 2, 4, 8 or 16 cameras fill the screen

    function loadViewMode() {
        try {
            var saved = window.localStorage.getItem(VIEW_KEY);
            if (VIEW_MODES.hasOwnProperty(saved)) {
                return saved;
            }
        } catch (e) {
            // Storage unavailable: use the default.
        }
        return '4';
    }

    function viewPer() {
        return VIEW_MODES[viewMode].cols * VIEW_MODES[viewMode].rows;
    }

    function pageOf(index) {
        return Math.floor(Math.max(0, index) / viewPer());
    }

    function updatePageLabel() {
        var pages = Math.max(1, Math.ceil(cameras.length / viewPer()));
        el.camPage.textContent = pages > 1 ? 'Page ' + (camPage + 1) + ' / ' + pages + '   (CH ▲▼)' : '';
    }

    // Size and place the tiles of the current page so they fill the area under the toolbar.
    function layoutTiles() {
        var mode = VIEW_MODES[viewMode];
        var scroller = el.camGrid.parentNode;
        var areaW = scroller.clientWidth || 1840;
        var areaH = scroller.clientHeight || 880;
        var cellW = Math.floor((areaW - TILE_GAP * (mode.cols - 1)) / mode.cols);
        var cellH = Math.floor((areaH - TILE_GAP * (mode.rows - 1)) / mode.rows);
        var thumbW = cellW - 8;
        var thumbH = Math.max(40, cellH - 8 - mode.info);
        // the picture is 16:9, as large as fits, centred in the tile
        var pictureH = Math.min(thumbH, Math.floor(thumbW * 9 / 16));
        var pictureW = Math.floor(pictureH * 16 / 9);
        tileGeo = {
            vw: pictureW,
            vh: pictureH,
            left: Math.floor((thumbW - pictureW) / 2),
            top: Math.floor((thumbH - pictureH) / 2)
        };
        var per = mode.cols * mode.rows;
        camTiles.forEach(function (tile, index) {
            var onPage = pageOf(index) === camPage;
            tile.style.display = onPage ? 'flex' : 'none';
            if (!onPage) {
                return;
            }
            var slot = index - camPage * per;
            tile.style.width = cellW + 'px';
            tile.style.height = cellH + 'px';
            tile.style.marginRight = ((slot % mode.cols) < mode.cols - 1 ? TILE_GAP : 0) + 'px';
            tile.style.marginBottom = (Math.floor(slot / mode.cols) < mode.rows - 1 ? TILE_GAP : 0) + 'px';
            tile.querySelector('.thumb').style.height = thumbH + 'px';
            tile.querySelector('.tile-info').style.height = mode.info + 'px';
        });
        el.camGrid.className = 'cam-grid v' + viewMode + (editMode ? ' editing' : '') + (focusGrow ? ' grow' : '');
        updatePageLabel();
    }

    function cycleView(direction) {
        viewMode = VIEW_ORDER[(VIEW_ORDER.indexOf(viewMode) + (direction || 1) + VIEW_ORDER.length) % VIEW_ORDER.length];
        try {
            window.localStorage.setItem(VIEW_KEY, viewMode);
        } catch (e) {
            // Storage unavailable: the choice lasts until the app closes.
        }
        renderSettings();
        camPage = pageOf(camTile);
        layoutTiles();
        applyCamFocus();
        startLiveTiles();
    }

    function changePage(direction) {
        var per = viewPer();
        var pages = Math.ceil(cameras.length / per);
        var next = camPage + direction;
        if (next < 0 || next >= pages) {
            return;
        }
        camZone = 'grid';
        camTile = Math.min(cameras.length - 1, next * per);
        afterFocusMove();
    }

    // After the focus moved: switch page if it left this one, then refresh the highlight and live tiles.
    function afterFocusMove() {
        var pageChanged = camZone === 'grid' && pageOf(camTile) !== camPage;
        if (pageChanged) {
            camPage = pageOf(camTile);
            layoutTiles();
        }
        applyCamFocus();
        if (pageChanged) {
            startLiveTiles();
        } else if (liveSetting === 'focus') {
            scheduleFocusLive();
        }
    }

    function applyCamFocus() {
        camTiles.forEach(function (tile, index) {
            tile.classList.toggle('focused', camZone === 'grid' && index === camTile);
        });
        el.camAdd.classList.toggle('focused', camZone === 'toolbar' && camToolbar === 0);
        el.camEdit.classList.toggle('focused', camZone === 'toolbar' && camToolbar === 1);
        el.camLive.classList.toggle('focused', camZone === 'toolbar' && camToolbar === 2);
        el.camView.classList.toggle('focused', camZone === 'toolbar' && camToolbar === 3);
        el.camSettings.classList.toggle('focused', camZone === 'toolbar' && camToolbar === 4);
    }

    function moveCameraFocus(dx, dy) {
        var count = cameras.length;
        var cols = VIEW_MODES[viewMode].cols;
        var rows = VIEW_MODES[viewMode].rows;
        var per = cols * rows;
        var slot = camTile - camPage * per;
        var row = Math.floor(slot / cols);
        if (camZone === 'toolbar') {
            if (dx) {
                camToolbar = Math.max(0, Math.min(4, camToolbar + dx));
            } else if (dy > 0 && count) {
                camZone = 'grid';
            }
        } else if (dx) {
            camTile = Math.max(0, Math.min(count - 1, camTile + dx));
        } else if (dy < 0) {
            if (row === 0) {
                camZone = 'toolbar';
                camToolbar = Math.min(3, slot % cols);
            } else {
                camTile -= cols;
            }
        } else if (dy > 0) {
            if (row === rows - 1) {
                if (camPage * per + per < count) {
                    camTile = camPage * per + per;   // bottom row: on to the next page
                }
            } else {
                camTile = Math.min(count - 1, camTile + cols);
            }
        }
        afterFocusMove();
    }

    function toggleEditMode() {
        editMode = !editMode;
        el.camGrid.classList.toggle('editing', editMode);
        renderSettings();
    }

    function activateCamera() {
        if (camZone === 'toolbar') {
            if (camToolbar === 0) {
                openEditor(null);
            } else if (camToolbar === 1) {
                toggleEditMode();
            } else if (camToolbar === 2) {
                cycleLive();
            } else if (camToolbar === 3) {
                cycleView();
            } else {
                openSettings();
            }
            return;
        }
        var cam = cameras[camTile];
        if (!cam) {
            return;
        }
        if (editMode) {
            openCameraMenu(camTile);
        } else {
            openPlayer(camTile);
        }
    }

    // ---- Probing: status and badge for every tile, not only the live one.
    // The TV decodes one video at a time, but asking a camera "are you there, and what do you stream?" needs no
    // decoder. RTSP cameras: the relay sends a DESCRIBE (no viewer slot is used on the camera). HTTP-FLV cameras:
    // the app reads the first bytes of the stream, then hangs up. A camera that is live on a tile is skipped.

    function SpsBits(nal) {
        var out = [];
        for (var i = 0; i < nal.length; i++) {
            if (i >= 2 && nal[i] === 3 && nal[i - 1] === 0 && nal[i - 2] === 0) {
                continue;   // emulation-prevention byte
            }
            out.push(nal[i]);
        }
        this.b = out;
        this.pos = 0;
    }
    SpsBits.prototype.bit = function () {
        var byte = this.b[this.pos >> 3];
        if (byte === undefined) {
            throw new Error('parameter set ends early');
        }
        var v = (byte >> (7 - (this.pos & 7))) & 1;
        this.pos += 1;
        return v;
    };
    SpsBits.prototype.bits = function (n) {
        var v = 0;
        for (var i = 0; i < n; i++) {
            v = v * 2 + this.bit();
        }
        return v;
    };
    SpsBits.prototype.skip = function (n) { this.pos += n; };
    SpsBits.prototype.ue = function () {
        var zeros = 0;
        while (this.bit() === 0) {
            zeros += 1;
            if (zeros > 32) {
                throw new Error('bad exp-golomb');
            }
        }
        return zeros ? Math.pow(2, zeros) - 1 + this.bits(zeros) : 0;
    };
    SpsBits.prototype.se = function () {
        var k = this.ue();
        return (k & 1) ? (k + 1) / 2 : -(k / 2);
    };

    function h264SpsSize(nal) {
        var r = new SpsBits(nal);
        r.skip(8);
        var profile = r.bits(8);
        r.skip(16);
        r.ue();
        var chroma = 1;
        if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].indexOf(profile) >= 0) {
            chroma = r.ue();
            if (chroma === 3) {
                r.skip(1);
            }
            r.ue();
            r.ue();
            r.skip(1);
            if (r.bit()) {
                for (var i = 0; i < (chroma !== 3 ? 8 : 12); i++) {
                    if (!r.bit()) {
                        continue;
                    }
                    var last = 8;
                    var next = 8;
                    var size = i < 6 ? 16 : 64;
                    for (var j = 0; j < size; j++) {
                        if (next !== 0) {
                            next = (last + r.se() + 256) % 256;
                        }
                        if (next !== 0) {
                            last = next;
                        }
                    }
                }
            }
        }
        r.ue();
        var pocType = r.ue();
        if (pocType === 0) {
            r.ue();
        } else if (pocType === 1) {
            r.skip(1);
            r.se();
            r.se();
            var cycle = r.ue();
            for (var c = 0; c < cycle; c++) {
                r.se();
            }
        }
        r.ue();
        r.skip(1);
        var widthMbs = r.ue() + 1;
        var heightMaps = r.ue() + 1;
        var frameMbsOnly = r.bit();
        if (!frameMbsOnly) {
            r.skip(1);
        }
        r.skip(1);
        var left = 0;
        var right = 0;
        var top = 0;
        var bottom = 0;
        if (r.bit()) {
            left = r.ue();
            right = r.ue();
            top = r.ue();
            bottom = r.ue();
        }
        var unitX = (chroma === 0 || chroma === 3) ? 1 : 2;
        var unitY = (chroma === 1 ? 2 : 1) * (2 - frameMbsOnly);
        return {
            width: widthMbs * 16 - unitX * (left + right),
            height: (2 - frameMbsOnly) * heightMaps * 16 - unitY * (top + bottom)
        };
    }

    function h265SpsSize(nal) {
        var r = new SpsBits(nal);
        r.skip(16);
        r.skip(4);
        var subLayers = r.bits(3);
        r.skip(1);
        r.skip(96);
        var profilePresent = [];
        var levelPresent = [];
        for (var i = 0; i < subLayers; i++) {
            profilePresent.push(r.bit());
            levelPresent.push(r.bit());
        }
        if (subLayers > 0) {
            r.skip(2 * (8 - subLayers));
        }
        for (var k = 0; k < subLayers; k++) {
            if (profilePresent[k]) {
                r.skip(88);
            }
            if (levelPresent[k]) {
                r.skip(8);
            }
        }
        r.ue();
        var chroma = r.ue();
        if (chroma === 3) {
            r.skip(1);
        }
        var width = r.ue();
        var height = r.ue();
        if (r.bit()) {
            var left = r.ue();
            var right = r.ue();
            var top = r.ue();
            var bottom = r.ue();
            width -= ((chroma === 1 || chroma === 2) ? 2 : 1) * (left + right);
            height -= (chroma === 1 ? 2 : 1) * (top + bottom);
        }
        return { width: width, height: height };
    }

    // The start of an HTTP-FLV stream, as text with one character per byte (x-user-defined). Returns what it found:
    // { codec: 'H264' | 'H265' | '', width, height, done }.
    function parseFlvHead(text) {
        var info = { codec: '', width: 0, height: 0, done: false };
        var u8 = function (i) { return text.charCodeAt(i) & 0xff; };
        var u16 = function (i) { return (u8(i) << 8) | u8(i + 1); };
        var u24 = function (i) { return (u8(i) << 16) | (u8(i + 1) << 8) | u8(i + 2); };
        if (text.length < 13 || text.substr(0, 3) !== 'FLV') {
            return info;
        }
        var pos = 13;   // the 9-byte header and the first previous-tag-size
        while (pos + 11 <= text.length) {
            var type = u8(pos);
            var size = u24(pos + 1);
            var start = pos + 11;
            var end = start + size;
            if (end + 4 > text.length) {
                break;   // this tag is not complete yet
            }
            try {
                if (type === 18) {
                    readFlvMetadata(text, start, end, info, u8);
                } else if (type === 9 && size > 5) {
                    readFlvVideoTag(start, u8, u16, info);
                }
            } catch (e) {
                // A tag this reader does not understand: keep what was found.
            }
            pos = end + 4;
            if (type === 9) {
                info.done = true;   // the first picture's tag is the last thing worth reading
                break;
            }
        }
        return info;
    }

    function readFlvMetadata(text, start, end, info, u8) {
        var number = function (name) {
            var at = text.indexOf(name, start);
            while (at >= 2 && at < end) {
                var after = at + name.length;
                if (((u8(at - 2) << 8) | u8(at - 1)) === name.length && u8(after) === 0 && after + 9 <= end) {
                    var view = new DataView(new ArrayBuffer(8));
                    for (var k = 0; k < 8; k++) {
                        view.setUint8(k, u8(after + 1 + k));
                    }
                    return view.getFloat64(0);
                }
                at = text.indexOf(name, at + 1);
            }
            return 0;
        };
        info.width = Math.round(number('width')) || info.width;
        info.height = Math.round(number('height')) || info.height;
        var id = number('videocodecid');
        info.codec = id === 7 ? 'H264' : (id === 12 ? 'H265' : info.codec);
    }

    function readFlvVideoTag(start, u8, u16, info) {
        var first = u8(start);
        var codec = '';
        var packet;
        if (first & 0x80) {   // enhanced FLV: a four-character codec name follows
            var fourcc = String.fromCharCode(u8(start + 1), u8(start + 2), u8(start + 3), u8(start + 4));
            codec = (fourcc === 'hvc1' || fourcc === 'hev1') ? 'H265' : (fourcc === 'avc1' ? 'H264' : '');
            packet = first & 0x0f;
        } else {
            var id = first & 0x0f;
            codec = id === 7 ? 'H264' : (id === 12 ? 'H265' : '');
            packet = u8(start + 1);
        }
        info.codec = codec || info.codec;
        if (packet !== 0 || info.width) {
            return;   // not the codec setup record, or the size is already known from the metadata
        }
        var at = start + 5;
        var bytes = function (from, length) {
            var out = [];
            for (var i = 0; i < length; i++) {
                out.push(u8(from + i));
            }
            return out;
        };
        var size = null;
        if (codec === 'H264') {
            size = h264SpsSize(bytes(at + 8, u16(at + 6)));
        } else if (codec === 'H265') {
            var arrays = u8(at + 22);
            var p = at + 23;
            for (var a = 0; a < arrays && !size; a++) {
                var nalType = u8(p) & 0x3f;
                var count = u16(p + 1);
                p += 3;
                for (var n = 0; n < count; n++) {
                    var length = u16(p);
                    if (nalType === 33 && !size) {
                        size = h265SpsSize(bytes(p + 2, length));
                    }
                    p += 2 + length;
                }
            }
        }
        if (size) {
            info.width = size.width;
            info.height = size.height;
        }
    }

    function probeFlv(cam, cb) {
        var opts = tileSettings(cam);
        var finished = false;
        var timer = null;
        var xhr = new XMLHttpRequest();
        function end(result) {
            if (finished) {
                return;
            }
            finished = true;
            clearTimeout(timer);
            try {
                xhr.abort();
            } catch (e) {
                // Ignore.
            }
            cb(result);
        }
        function fromText() {
            var info = parseFlvHead(xhr.responseText || '');
            return { state: 'online', video: { codec: info.codec, width: info.width, height: info.height }, done: info.done };
        }
        timer = setTimeout(function () { end({ state: 'offline' }); }, PROBE_TIMEOUT_MS);
        xhr.open('GET', buildStreamUrl(opts), true);
        try {
            xhr.overrideMimeType('text/plain; charset=x-user-defined');
        } catch (e) {
            // Without it the bytes are decoded as text and the size cannot be read; the camera is still seen.
        }
        xhr.onreadystatechange = function () {
            if (finished) {
                return;
            }
            if (xhr.readyState === 2 && xhr.status !== 200 && xhr.status !== 0) {
                end({ state: 'online', code: 'http ' + xhr.status });   // answered, so it is there
            } else if (xhr.readyState === 3 || xhr.readyState === 4) {
                if (xhr.status === 0) {
                    end({ state: 'offline' });
                    return;
                }
                var found = fromText();
                if (found.done || xhr.readyState === 4 || (xhr.responseText || '').length > 262144) {
                    end(found);
                }
            }
        };
        xhr.onerror = function () { end({ state: 'offline' }); };
        xhr.send();
    }

    function probeRtsp(cam, cb) {
        relayRequest('POST', '/probe', {
            host: cam.host,
            port: parseInt(cam.rtspPort, 10) || 554,
            user: cam.user,
            pass: cam.password,
            channel: cam.channel,
            stream: 'sub',   // the stream the tile plays, so the badge matches what a live tile shows
            path: cam.rtspPath
        }, function (err, data, status) {
            if (err) {
                cb(null);
            } else if (status === 404) {
                relayCanProbe = false;   // an older relay that does not know /probe
                cb(null);
            } else {
                cb(data && data.state ? data : null);
            }
        }, PROBE_TIMEOUT_MS + 2000);
    }

    function applyProbe(index, cam, result) {
        if (!result) {
            return;
        }
        if (result.state === 'online') {
            var video = result.video;
            markOnline(cam, video ? [resolutionName(video.height), codecName(video.codec)].filter(Boolean).join(' ') : '');
        } else {
            markOffline(cam);
        }
        showIdleInfo(index);
    }

    function stopProbing() {
        probeRun += 1;
        clearTimeout(probeTimer);
    }

    function startProbing() {
        stopProbing();
        if (currentView !== 'cameras' || (!onlineStatus && !streamBadge) || !cameras.length) {
            return;
        }
        var run = probeRun;
        probeTimer = setTimeout(function () { probeRound(run); }, PROBE_FIRST_MS);
    }

    // One pass over the cameras, one at a time, then the next pass after PROBE_MS.
    function probeRound(run) {
        var queue = [];
        cameras.forEach(function (cam, index) {
            if (cam.host) {
                queue.push(index);
            }
        });
        var again = function () {
            if (run === probeRun) {
                probeTimer = setTimeout(function () { probeRound(run); }, PROBE_MS);
            }
        };
        var needsRelay = queue.some(function (i) { return cameras[i].mode === 'rtsp'; });
        logEvent('status check of ' + queue.length + ' cameras');
        var go = function () {
            (function next() {
                if (run !== probeRun || currentView !== 'cameras') {
                    return;
                }
                if (liveTiles.some(function (e) { return !e.live && !e.failed; })) {
                    // A tile is still connecting: leave the cameras alone until it has settled.
                    probeTimer = setTimeout(next, 2000);
                    return;
                }
                if (!queue.length) {
                    again();
                    return;
                }
                var index = queue.shift();
                var cam = cameras[index];
                if (!cam || liveTiles.some(function (e) { return e.index === index; }) || (cam.mode === 'rtsp' && !relayCanProbe)) {
                    next();
                    return;
                }
                var done = function (result) {
                    if (run !== probeRun || !cameras[index] || cameras[index].id !== cam.id) {
                        return;
                    }
                    applyProbe(index, cam, result);
                    setTimeout(next, PROBE_GAP_MS);
                };
                if (cam.mode === 'rtsp') {
                    probeRtsp(cam, done);
                } else {
                    probeFlv(cam, done);
                }
            }());
        };
        if (needsRelay) {
            relayCanProbe = true;
            relayIsUp(function (up) {
                if (run !== probeRun) {
                    return;
                }
                if (!up) {
                    relayCanProbe = false;   // not running (yet): RTSP cameras wait for the next round. Never started from here.
                }
                go();
            });
        } else {
            go();
        }
    }

    // ---- Settings: an overlay that slides in from the right over the camera screen

    // type: 'switch' (on / off), 'select' (a dropdown list), or 'action'. Check for updates and About sit at the bottom.
    var SETTINGS_ITEMS = [
        { id: 'grow', label: 'Focus grow', type: 'switch' },
        { id: 'online', label: 'Online status', type: 'switch' },
        { id: 'badge', label: 'Stream badge', type: 'switch' },
        { id: 'launch', label: 'Open camera on launch', type: 'select' },
        { id: 'diag', label: 'Diagnostics', type: 'action', gap: true },
        { id: 'update', label: 'Check for updates', type: 'action' },
        { id: 'about', label: 'About', type: 'action' }
    ];
    var MENU_ROWS = 6;              // how many options the dropdown shows at once

    function onOff(flag) {
        return flag ? 'on' : 'off';
    }

    function settingValue(id) {
        switch (id) {
            case 'grow': return onOff(focusGrow);
            case 'online': return onOff(onlineStatus);
            case 'badge': return onOff(streamBadge);
            case 'launch': return launchLabel();
            default: return '';
        }
    }

    // The toolbar buttons that show a setting, and the Settings panel.
    // off, then each camera by name. A camera that was removed counts as off.
    function launchLabel() {
        for (var i = 0; i < cameras.length; i++) {
            if (cameras[i].id === launchCameraId) {
                return cameraLabel(cameras[i]);
            }
        }
        return 'off';
    }

    // The dropdown behind "Open camera on launch": Off, then each camera by name.
    function launchOptions() {
        return [{ id: '', label: 'Off' }].concat(cameras.map(function (cam) {
            return { id: cam.id, label: cameraLabel(cam) };
        }));
    }

    function openLaunchMenu() {
        var options = launchOptions();
        launchFocus = 0;
        options.forEach(function (option, i) {
            if (option.id === launchCameraId) {
                launchFocus = i;
            }
        });
        launchOpen = true;
        renderSettings();
    }

    function chooseLaunch(i) {
        var option = launchOptions()[i];
        if (option) {
            launchCameraId = option.id;
            saveLaunch();
        }
        launchOpen = false;
        renderSettings();
    }

    function renderLaunchMenu() {
        var options = launchOptions();
        var first = Math.max(0, Math.min(options.length - MENU_ROWS, launchFocus - 2));
        var menu = document.createElement('div');
        menu.className = 'set-menu';
        menu.setAttribute('id', 'set-menu');
        options.forEach(function (option, i) {
            if (i < first || i >= first + MENU_ROWS) {
                return;
            }
            var row = document.createElement('div');
            row.className = 'set-option' + (i === launchFocus ? ' focused' : '') + (option.id === launchCameraId ? ' chosen' : '');
            row.setAttribute('id', 'set-option-' + i);
            row.textContent = option.label;
            row.addEventListener('click', function (event) {
                event.stopPropagation();
                chooseLaunch(i);
            });
            menu.appendChild(row);
        });
        if (first > 0 || first + MENU_ROWS < options.length) {
            var more = document.createElement('div');
            more.className = 'set-more';
            more.textContent = (first > 0 ? '▲ ' : '') + (first + MENU_ROWS < options.length ? '▼ ' : '') + options.length + ' choices';
            menu.appendChild(more);
        }
        return menu;
    }

    function renderSettings() {
        el.camEdit.textContent = 'Manage cameras: ' + onOff(editMode);
        el.camLive.textContent = 'Live view: ' + liveSetting;
        el.camView.textContent = 'View: ' + viewMode;
        el.settingsItems.innerHTML = '';
        SETTINGS_ITEMS.forEach(function (item, i) {
            if (item.gap) {
                var gap = document.createElement('div');
                gap.className = 'set-gap';
                el.settingsItems.appendChild(gap);
            }
            var row = document.createElement('div');
            row.className = 'set-item ' + item.type + (settingsOpen && i === settingsFocus && !launchOpen ? ' focused' : '') +
                (item.id === 'launch' && launchOpen ? ' open' : '');
            row.setAttribute('id', 'set-' + item.id);
            var label = document.createElement('span');
            label.className = 'set-label';
            label.textContent = item.label;
            row.appendChild(label);
            if (item.type === 'switch') {
                // A switch: green with a tick and the knob on the right when on; grey with a cross and the knob on the left when off.
                var sw = document.createElement('span');
                sw.className = 'sw ' + settingValue(item.id);
                var icon = document.createElement('span');
                icon.className = 'sw-icon';
                var knob = document.createElement('span');
                knob.className = 'knob';
                sw.appendChild(icon);
                sw.appendChild(knob);
                row.appendChild(sw);
            } else {
                var value = document.createElement('span');
                value.className = 'set-value';
                value.textContent = settingValue(item.id);
                row.appendChild(value);
            }
            row.addEventListener('click', function () {
                settingsFocus = i;
                changeSetting(i, 1);
            });
            if (item.id === 'launch' && launchOpen) {
                // The list floats over the items below it (a dropdown), so nothing is pushed off the panel.
                var slot = document.createElement('div');
                slot.className = 'set-slot';
                slot.appendChild(row);
                slot.appendChild(renderLaunchMenu());
                el.settingsItems.appendChild(slot);
            } else {
                el.settingsItems.appendChild(row);
            }
        });
    }

    // keepPlace: coming back from About or Check for updates, the highlight stays where it was
    function openSettings(keepPlace) {
        if (currentView !== 'cameras') {
            return;
        }
        if (keepPlace !== true) {
            settingsFocus = 0;
        }
        settingsOpen = true;
        renderSettings();
        el.settings.classList.remove('hidden');
        void el.settings.offsetWidth;   // let the browser place the panel off screen first, so it slides in
        el.settings.classList.add('open');
    }

    function closeSettings() {
        settingsOpen = false;
        launchOpen = false;
        el.settings.classList.remove('open');
        el.settings.classList.add('hidden');
    }

    // direction: 1 (right / OK) or -1 (left)
    function changeSetting(i, direction) {
        var id = SETTINGS_ITEMS[i].id;
        logEvent('setting: ' + id);
        if (id === 'grow') {
            focusGrow = !focusGrow;
            saveFlag(GROW_KEY, focusGrow);
            layoutTiles();
        } else if (id === 'online') {
            onlineStatus = !onlineStatus;
            saveFlag(ONLINE_KEY, onlineStatus);
            liveTiles.forEach(function (entry) {
                if (entry.live) {
                    showTileStatus(entry);
                } else if (entry.failed) {
                    showOfflineLine(entry);
                }
            });
            refreshIdleInfo();
            startProbing();
        } else if (id === 'badge') {
            streamBadge = !streamBadge;
            saveFlag(BADGE_KEY, streamBadge);
            liveTiles.forEach(updateBadge);
            refreshIdleInfo();
            startProbing();
        } else if (id === 'launch') {
            if (direction === 1) {
                openLaunchMenu();   // the list opens under the item; it is picked from there
            }
            return;
        } else if (direction === 1 && id === 'diag') {
            openDiagnostics(true);
            return;
        } else if (direction === 1 && id === 'update') {
            openUpdate(true);
            return;
        } else if (direction === 1 && id === 'about') {
            openAbout(true);
            return;
        }
        renderSettings();
    }

    // The dropdown is open: ▲▼ choose, OK picks, RETURN closes just the list.
    function handleLaunchMenuKey(event) {
        var count = launchOptions().length;
        switch (event.keyCode) {
            case KEY.UP:
                launchFocus = (launchFocus + count - 1) % count;
                renderSettings();
                break;
            case KEY.DOWN:
                launchFocus = (launchFocus + 1) % count;
                renderSettings();
                break;
            case KEY.ENTER:
                chooseLaunch(launchFocus);
                break;
            case KEY.LEFT:
            case KEY.RETURN:
            case KEY.RED:
                launchOpen = false;
                renderSettings();
                break;
            case KEY.EXIT:
                exitApp();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    function handleSettingsKey(event) {
        if (launchOpen) {
            handleLaunchMenuKey(event);
            return;
        }
        var count = SETTINGS_ITEMS.length;
        switch (event.keyCode) {
            case KEY.UP:
                settingsFocus = (settingsFocus + count - 1) % count;
                renderSettings();
                break;
            case KEY.DOWN:
                settingsFocus = (settingsFocus + 1) % count;
                renderSettings();
                break;
            case KEY.LEFT:
                changeSetting(settingsFocus, -1);
                break;
            case KEY.RIGHT:
            case KEY.ENTER:
                changeSetting(settingsFocus, 1);
                break;
            case KEY.RETURN:
            case KEY.RED:
                closeSettings();
                break;
            case KEY.BLUE:
                openAbout(true);
                break;
            case KEY.EXIT:
                exitApp();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    // ---- live video on the tiles
    //
    // The first N cameras (N = the Live view setting, lowered if the TV cannot decode that many)
    // each get a small muted player. FLV cameras are read directly; RTSP cameras (Eufy and
    // others) go through the relay, one slot per tile. They connect one after another. Leaving the
    // camera screen closes every tile stream, so the full-screen player has the camera to itself.

    function loadLiveSetting() {
        try {
            var saved = window.localStorage.getItem(LIVE_KEY);
            if (LIVE_CHOICES.indexOf(saved) >= 0) {
                return saved;
            }
        } catch (e) {
            // Storage unavailable: use the default.
        }
        return 'off';   // off until chosen: many TVs decode only one or two streams, and some crash when pushed
    }

    function liveLimit() {
        if (liveSetting === 'off') {
            return 0;
        }
        return liveSetting === 'focus' ? 1 : Math.min(parseInt(liveSetting, 10), decoderCap);
    }

    function cycleLive(direction) {
        liveSetting = LIVE_CHOICES[(LIVE_CHOICES.indexOf(liveSetting) + (direction || 1) + LIVE_CHOICES.length) % LIVE_CHOICES.length];
        decoderCap = 99;
        try {
            window.localStorage.setItem(LIVE_KEY, liveSetting);
        } catch (e) {
            // Storage unavailable: the choice lasts until the app closes.
        }
        renderSettings();
        el.camMessage.textContent = '';
        startLiveTiles();
    }

    // ---- stream badge ("1080p H.264") and online status on live tiles

    function codecName(codec) {
        var text = String(codec || '');
        if (/265|hevc|hvc1|hev1/i.test(text)) {
            return 'H.265';
        }
        return /264|avc/i.test(text) ? 'H.264' : '';
    }

    function resolutionName(height) {
        if (!height) {
            return '';
        }
        return height >= 2160 ? '4K' : height + 'p';
    }

    function updateBadge(entry) {
        var badge = entry.tile && entry.tile.badge;
        if (!badge) {
            return;
        }
        var text = '';
        if (streamBadge && entry.live) {
            text = [resolutionName(entry.video ? entry.video.videoHeight : 0), entry.codec].filter(Boolean).join(' ');
        }
        badge.textContent = text;
        badge.classList.toggle('hidden', !text);
        badge.classList.remove('stale');
        var cam = text ? tileCamera(entry) : null;
        if (cam && seen[cam.id]) {
            seen[cam.id].b = text;   // the last known stream, shown on this tile while it is not live
        }
    }

    function tileCamera(entry) {
        var cam = cameras[entry.index];
        return cam && cam.id === entry.camId ? cam : null;
    }

    // The line under a live picture: online, with the picture size and seconds played (the seconds prove that
    // the stream runs, even on a TV that plays the video without drawing it).
    function showTileStatus(entry) {
        var video = entry.video;
        var line = entry.tile.liveLine;
        if (!line) {
            return;
        }
        line.className = 'tile-live';
        line.textContent = onlineStatus && video
            ? '● Online · ' + video.videoWidth + 'x' + video.videoHeight + ' · ' + Math.round(video.currentTime || 0) + ' s'
            : '';
    }

    // "Offline since 14:32" under a tile whose camera did not answer.
    function showOfflineLine(entry) {
        var line = entry.tile.liveLine;
        var cam = tileCamera(entry);
        var info = cam ? seen[cam.id] : null;
        if (!line) {
            return;
        }
        line.className = 'tile-live off';
        line.textContent = onlineStatus && info && info.s === 'off' ? 'Offline since ' + clockText(info.t) : '';
    }

    function markOnline(cam, badge) {
        var now = Date.now();
        var info = seen[cam.id];
        if (!info || info.s !== 'on') {
            seen[cam.id] = info = { s: 'on', t: now, b: info && info.b };
        }
        info.l = now;
        if (badge) {
            info.b = badge;
        }
        if (now - lastSeenSave > SEEN_SAVE_MS) {
            saveSeen();
        }
    }

    function noteOnline(entry) {
        var cam = tileCamera(entry);
        if (cam) {
            markOnline(cam);
        }
    }

    // The camera did not answer. It has been offline since it was last seen online; a camera never seen
    // online is offline since the first failed attempt. The time is kept while it stays offline, and across restarts.
    function markOffline(cam) {
        var info = seen[cam.id];
        if (!info || info.s !== 'off') {
            seen[cam.id] = { s: 'off', t: info && info.s === 'on' ? (info.l || info.t) : Date.now(), b: info && info.b };
            saveSeen();
        }
    }

    function noteOffline(entry) {
        var cam = tileCamera(entry);
        if (!cam) {
            return;
        }
        markOffline(cam);
        showOfflineLine(entry);
    }

    // A tile that is not live right now (focus mode, over the live limit, live view off, or between pictures)
    // still shows what is known: the last stream badge, and when the camera was last seen online or
    // since when it has been offline. These come from the last time it was live, so they can be out of date.
    function showIdleInfo(index) {
        var tile = camTiles[index];
        var cam = cameras[index];
        if (!tile || !cam || !tile.liveLine || liveTiles.some(function (e) { return e.index === index; })) {
            return;
        }
        var info = seen[cam.id];
        var parts = [];
        var off = false;
        if (tile.querySelector('.snap')) {
            parts.push('◐ last picture');
        }
        if (onlineStatus && info) {
            if (info.s === 'off') {
                parts.push('Offline since ' + clockText(info.t));
                off = true;
            } else if (info.s === 'on') {
                // Checked within the last couple of rounds: online. Otherwise say when it was last seen.
                parts.push(Date.now() - (info.l || info.t) < PROBE_MS * 2.5 ? '● Online' : 'Last seen ' + clockText(info.l || info.t));
            }
        }
        tile.liveLine.className = 'tile-live' + (off ? ' off' : '');
        tile.liveLine.textContent = parts.join(' · ');
        var text = streamBadge && info && info.b ? info.b : '';
        tile.badge.textContent = text;
        tile.badge.classList.toggle('hidden', !text);
        tile.badge.classList.toggle('stale', !!text);
    }

    function refreshIdleInfo() {
        camTiles.forEach(function (tile, index) { showIdleInfo(index); });
    }

    function setThumbNote(tile, text) {
        var note = tile.querySelector('.thumb-note');
        if (note) {
            note.textContent = text;
        }
    }

    function tileSettings(cam) {
        var copy = cameraToSettings(cam);
        copy.stream = 'sub';   // tiles are small: the light stream is plenty
        return copy;
    }

    function releaseTilePlayer(entry) {
        clearTimeout(entry.watch);
        clearInterval(entry.poll);
        clearInterval(entry.stat);
        if (entry.live) {
            noteOnline(entry);
            saveSeen();   // when it was last seen online survives a restart
        }
        if (entry.tile && entry.tile.liveLine) {
            entry.tile.liveLine.className = 'tile-live';
            entry.tile.liveLine.textContent = '';
        }
        if (entry.tile && entry.tile.badge) {
            entry.live = false;
            updateBadge(entry);
        }
        if (entry.player) {
            try {
                entry.player.pause();
                entry.player.unload();
                entry.player.detachMediaElement();
                entry.player.destroy();
            } catch (e) {
                // Ignore teardown errors.
            }
            entry.player = null;
        }
        if (entry.video) {
            releaseVideo(entry.video, entry.listeners);
            entry.video = null;
        }
        entry.live = false;
    }

    // One element per concurrent tile, created once and reused for every later stream.
    function acquireVideo() {
        var video = videoPool.pop();
        if (!video) {
            video = document.createElement('video');
            video.muted = true;
            video.defaultMuted = true;
            video.setAttribute('muted', '');
            video.setAttribute('playsinline', '');
            video.setAttribute('autoplay', '');
            video.className = 'snap';
        }
        return video;
    }

    function releaseVideo(video, listeners) {
        (listeners || []).forEach(function (pair) { video.removeEventListener(pair[0], pair[1]); });
        try {
            video.pause();
            video.removeAttribute('src');
            video.load();   // hand the TV's decoder back
        } catch (e) {
            // Ignore.
        }
        if (video.parentNode) {
            video.parentNode.removeChild(video);
        }
        videoPool.push(video);
    }

    // A flag in storage while tiles are running. Normal exits clear it; if it is still there at the
    // next launch the app died while playing tiles, so live view starts switched off.
    function setLiveGuard(on) {
        try {
            if (on) {
                window.localStorage.setItem(LIVE_GUARD_KEY, String(Date.now()));
            } else {
                window.localStorage.removeItem(LIVE_GUARD_KEY);
            }
        } catch (e) {
            // Storage unavailable: no guard.
        }
    }

    function checkLiveGuard() {
        var left = null;
        try {
            left = window.localStorage.getItem(LIVE_GUARD_KEY);
        } catch (e) {
            left = null;
        }
        if (left === null) {
            return;
        }
        setLiveGuard(false);
        if (liveSetting !== 'off') {
            liveSetting = 'off';
            try {
                window.localStorage.setItem(LIVE_KEY, liveSetting);
            } catch (e2) {
                // Ignore.
            }
            pendingNotice = 'The app closed while showing live tiles, so Live view is off. Choose Live view to try again.';
        }
    }

    function stopLiveTiles() {
        liveRun += 1;
        clearTimeout(focusTimer);
        var usedRelay = false;
        liveTiles.forEach(function (entry) {
            releaseTilePlayer(entry);
            if (entry.relay) {
                usedRelay = true;
            }
        });
        liveTiles = [];
        setLiveGuard(false);
        if (usedRelay) {
            relayRequest('POST', '/stop?tiles=1', {}, function () {});
        }
    }

    function startLiveTiles() {
        stopLiveTiles();
        var run = liveRun;
        if (!player) {
            try {
                el.video.removeAttribute('src');
                el.video.load();   // the idle full-screen video must not hold the TV's decoder
            } catch (e) {
                // Ignore.
            }
        }
        var limit = liveLimit();
        camTiles.forEach(function (tile, index) {
            tile.classList.remove('has-thumb');
            setThumbNote(tile, '');
        });
        refreshIdleInfo();
        if (currentView !== 'cameras' || !limit) {
            return;
        }
        var started = 0;
        var focusMode = liveSetting === 'focus';
        var focusIndex = camZone === 'grid' ? camTile : lastLiveIndex;
        if (pageOf(focusIndex) !== camPage) {
            focusIndex = camPage * viewPer();
        }
        camTiles.forEach(function (tile, index) {
            var cam = cameras[index];
            if (pageOf(index) !== camPage || !cam || !cam.host) {
                return;
            }
            if (focusMode ? index !== focusIndex : started >= limit) {
                setThumbNote(tile, focusMode ? 'Highlight to see live' : 'Not live · limit ' + limit);
                return;
            }
            setThumbNote(tile, 'Connecting…');
            // The first start waits a moment so the relay has processed the stop of the previous run.
            setTimeout(function () {
                if (run === liveRun) {
                    startLiveTile(run, index);
                }
            }, 300 + started * LIVE_START_GAP_MS);
            started += 1;
        });
    }

    // A tile that fails for a reason that can pass (the relay still starting, a stream that stalled) tries again by
    // itself, a couple of times, instead of waiting for the person to highlight another tile and come back.
    var RETRY_REASONS = /^(relay|stream error|video error|TV would not|no picture|camera error|player error)/;

    function restartTile(entry) {
        var cam = tileCamera(entry);
        if (!cam) {
            return;
        }
        if (cam.mode === 'rtsp') {
            startRelayTile(entry.run, entry, cam);
        } else {
            attachTilePlayer(entry.run, entry, buildStreamUrl(tileSettings(cam)), 'flv');
        }
    }

    function tryAgain(entry, reason) {
        if (!tileCamera(entry) || entry.run !== liveRun || entry.attempts >= LIVE_RETRIES || currentView !== 'cameras' || !RETRY_REASONS.test(reason)) {
            return false;
        }
        entry.attempts += 1;
        logEvent('tile ' + entry.index + ' retry ' + entry.attempts + ': ' + reason);
        releaseTilePlayer(entry);
        if (entry.relay) {
            entry.relay = false;
            relayRequest('POST', '/stop?slot=' + entry.slot, {}, function () {});
        }
        entry.live = false;
        entry.failed = false;
        entry.tile.classList.remove('has-thumb');
        setThumbNote(entry.tile, 'Connecting… (try ' + (entry.attempts + 1) + ')');
        var run = entry.run;
        setTimeout(function () {
            if (run === liveRun && liveTiles.indexOf(entry) >= 0 && !entry.live && !entry.failed) {
                restartTile(entry);
            }
        }, LIVE_RETRY_WAIT_MS);
        return true;
    }

    // offline: the camera itself did not answer (as opposed to the TV being unable to show it).
    function liveFail(entry, reason, offline) {
        if (tryAgain(entry, reason)) {
            return;
        }
        logEvent('tile ' + entry.index + ' failed: ' + reason);
        entry.failed = true;
        releaseTilePlayer(entry);
        if (entry.relay) {
            entry.relay = false;
            relayRequest('POST', '/stop?slot=' + entry.slot, {}, function () {});
        }
        entry.tile.classList.remove('has-thumb');
        setThumbNote(entry.tile, 'No live view · ' + reason);
        if (offline) {
            noteOffline(entry);
        }
    }

    // The TV could not decode one more stream: remember how many it managed.
    function liveDecoderLimit(entry) {
        var working = liveTiles.filter(function (other) { return other !== entry && other.live; }).length;
        liveFail(entry, 'TV decoder limit');
        if (working === 1) {
            switchToFocusMode();
        } else if (working > 1 && working < decoderCap) {
            decoderCap = working;
            el.camMessage.textContent = 'This TV shows ' + working + ' live views at once.';
        }
    }

    // The TV plays one video at a time: keep one live tile and let it follow the highlight.
    function switchToFocusMode() {
        liveSetting = 'focus';
        try {
            window.localStorage.setItem(LIVE_KEY, liveSetting);
        } catch (e) {
            // Storage unavailable: lasts until the app closes.
        }
        renderSettings();
        el.camMessage.textContent = 'This TV plays one live video at a time: the highlighted camera is live.';
        camTiles.forEach(function (tile) {
            var live = liveTiles.some(function (e) { return e.tile === tile && e.live; });
            if (!live && !tile.classList.contains('has-thumb')) {
                setThumbNote(tile, 'Highlight to see live');
            }
        });
        scheduleFocusLive();
    }

    // Last picture of a tile that is about to stop being live, or null when the TV will not let us copy it.
    function captureStill(entry) {
        if (!KEEP_LAST_PICTURE) {
            return null;
        }
        try {
            var video = entry.video;
            if (!entry.live || !video || !video.videoWidth) {
                return null;
            }
            var canvas = document.createElement('canvas');
            canvas.width = 512;
            canvas.height = Math.max(1, Math.round(512 * video.videoHeight / video.videoWidth));
            var context = canvas.getContext('2d');
            context.drawImage(video, 0, 0, canvas.width, canvas.height);
            // TVs often hand back an all-black copy of a hardware-decoded picture: do not keep that.
            var data = context.getImageData(0, 0, canvas.width, canvas.height).data;
            var lit = 0;
            for (var i = 0; i < data.length; i += 4 * 997) {
                if (data[i] + data[i + 1] + data[i + 2] > 30) {
                    lit += 1;
                }
            }
            return lit >= 3 ? canvas : null;
        } catch (e) {
            return null;
        }
    }

    function placeStill(tile, canvas) {
        var thumb = tile.querySelector('.thumb');
        var old = thumb.querySelector('.snap');
        if (old) {
            thumb.removeChild(old);
        }
        canvas.className = 'snap';
        thumb.insertBefore(canvas, thumb.firstChild);
        tile.classList.add('has-thumb');
        setThumbNote(tile, '');
    }

    function closeEntry(entry) {
        releaseTilePlayer(entry);
        if (entry.relay) {
            entry.relay = false;
            relayRequest('POST', '/stop?slot=' + entry.slot, {}, function () {});
        }
        entry.tile.classList.remove('has-thumb');
    }

    function scheduleFocusLive() {
        clearTimeout(focusTimer);
        focusTimer = setTimeout(function () {
            if (currentView === 'cameras' && liveSetting === 'focus' && camZone === 'grid') {
                retargetLive(camTile);
            }
        }, FOCUS_DELAY_MS);
    }

    // Move the one live tile to another camera.
    function retargetLive(index) {
        var run = liveRun;
        var current = liveTiles[0];
        if (current && current.index === index && !current.failed) {
            return;
        }
        liveTiles.slice().forEach(function (entry) {
            var still = captureStill(entry);
            closeEntry(entry);
            if (still) {
                placeStill(entry.tile, still);
            } else {
                setThumbNote(entry.tile, 'Highlight to see live');
            }
        });
        liveTiles = [];
        refreshIdleInfo();
        var tile = camTiles[index];
        var cam = cameras[index];
        if (!tile || !cam || !cam.host) {
            return;
        }
        setThumbNote(tile, 'Connecting…');
        setTimeout(function () {
            if (run === liveRun && currentView === 'cameras' && liveSetting === 'focus' && !liveTiles.length) {
                startLiveTile(run, index);
            }
        }, FOCUS_HANDOVER_MS);
    }

    function startLiveTile(run, index) {
        var cam = cameras[index];
        var tile = camTiles[index];
        if (!cam || !tile) {
            return;
        }
        var entry = { tile: tile, index: index, camId: cam.id, slot: 't' + index, player: null, video: null, relay: false, live: false, codec: '', run: run, attempts: 0 };
        liveTiles.push(entry);
        logEvent('tile ' + index + ' start: ' + cameraLabel(cam));
        lastLiveIndex = index;
        setLiveGuard(true);
        if (cam.mode === 'rtsp') {
            startRelayTile(run, entry, cam);
        } else {
            attachTilePlayer(run, entry, buildStreamUrl(tileSettings(cam)), 'flv');
        }
    }

    function startRelayTile(run, entry, cam) {
        ensureRelay(function (err) {
            if (run !== liveRun) {
                return;
            }
            if (err) {
                liveFail(entry, 'relay not running');
                return;
            }
            relayRequest('POST', '/start', {
                slot: entry.slot,
                host: cam.host,
                port: parseInt(cam.rtspPort, 10) || 554,
                user: cam.user,
                pass: cam.password,
                channel: cam.channel,
                stream: 'sub',
                path: cam.rtspPath,
                audio: false
            }, function (err2, data) {
                if (run !== liveRun) {
                    return;
                }
                if (err2 || !data.ok) {
                    liveFail(entry, err2 ? 'relay not answering' : 'relay refused' + (data.error ? ': ' + data.error : ''));
                    return;
                }
                if (data.slot !== entry.slot) {
                    liveFail(entry, 'restart the app to update the relay');
                    return;
                }
                entry.relay = true;
                waitForTileStream(run, entry, Date.now());
            });
        });
    }

    function waitForTileStream(run, entry, since) {
        relayRequest('GET', '/status?slot=' + entry.slot, null, function (err, st) {
            if (run !== liveRun || !entry.relay) {
                return;
            }
            if (err) {
                liveFail(entry, 'relay not answering');
                return;
            }
            if (st.state === 'error') {
                liveFail(entry, st.errorCode === 'auth' ? 'wrong login' : (st.errorCode === 'unreachable' ? 'unreachable' : 'camera error'),
                    st.errorCode === 'unreachable' || st.errorCode === 'closed');
                return;
            }
            if (st.state === 'playing') {
                var codec = st.video ? st.video.codec : '';
                entry.codec = codecName(codec);
                if (!mseCanPlay(codec)) {
                    liveFail(entry, codec === 'H265' ? 'H.265 not supported here' : 'cannot decode');
                    return;
                }
                attachTilePlayer(run, entry, RELAY_BASE + '/live.ts?slot=' + entry.slot + '&t=' + Date.now(), 'mpegts');
                return;
            }
            if (Date.now() - since > LIVE_TIMEOUT_MS) {
                liveFail(entry, 'no video', true);
                return;
            }
            setTimeout(function () { waitForTileStream(run, entry, since); }, 500);
        });
    }

    // What the TV's video element is doing, for the note on a tile that never started.
    function describeTileVideo(video, playError) {
        var parts = ['state ' + video.readyState, video.videoWidth + 'x' + video.videoHeight];
        if (video.paused) {
            parts.push('paused');
        }
        if (video.error) {
            parts.push('media error ' + video.error.code);
        }
        if (playError) {
            parts.push(playError);
        }
        return parts.join(', ');
    }

    function markTileLive(entry) {
        if (entry.live) {
            return;
        }
        entry.live = true;
        logEvent('tile ' + entry.index + ' live' + (entry.attempts ? ' (after ' + entry.attempts + ' retries)' : ''));
        clearInterval(entry.poll);
        entry.tile.classList.add('has-thumb');
        setThumbNote(entry.tile, '');
        // A line under the picture, outside the video area, so it is readable even if the TV
        // plays the video without drawing it: size and seconds played prove the stream runs.
        var showStats = function () {
            noteOnline(entry);
            showTileStatus(entry);
            updateBadge(entry);
        };
        showStats();
        entry.stat = setInterval(showStats, 1000);
    }

    function attachTilePlayer(run, entry, url, type) {
        if (!window.mpegts || !window.mpegts.isSupported()) {
            liveFail(entry, 'no stream support');
            return;
        }
        try {
            var video = acquireVideo();
            if (tileGeo) {
                video.style.left = tileGeo.left + 'px';
                video.style.top = tileGeo.top + 'px';
                video.style.width = tileGeo.vw + 'px';
                video.style.height = tileGeo.vh + 'px';
            }
            var thumb = entry.tile.querySelector('.thumb');
            var old = thumb.querySelector('.snap');
            if (old) {
                thumb.removeChild(old);
            }
            thumb.insertBefore(video, thumb.firstChild);
            entry.video = video;
            entry.playError = '';
            entry.pausedSince = 0;
            entry.startedAt = Date.now();
            entry.player = window.mpegts.createPlayer({
                type: type,
                isLive: true,
                url: url,
                hasVideo: true,
                hasAudio: false
            }, MPEGTS_CONFIG);
            entry.player.attachMediaElement(video);
            if (window.mpegts.Events.MEDIA_INFO) {
                entry.player.on(window.mpegts.Events.MEDIA_INFO, function (info) {
                    entry.codec = codecName(info && info.videoCodec);
                    updateBadge(entry);
                });
            }
            entry.player.on(window.mpegts.Events.ERROR, function (errType, errDetail) {
                if (run !== liveRun || entry.video !== video) {
                    return;
                }
                if (errType === 'MediaError') {
                    liveDecoderLimit(entry);
                } else {
                    liveFail(entry, 'stream error (' + errType + (errDetail ? ': ' + errDetail : '') + ')', errType === 'NetworkError');
                }
            });
            var onVideoError = function () {
                if (run === liveRun && entry.video === video) {
                    liveFail(entry, 'video error ' + (video.error ? video.error.code : '?'));
                }
            };
            var onVideoPlaying = function () {
                if (run === liveRun && entry.video === video) {
                    markTileLive(entry);
                }
            };
            video.addEventListener('error', onVideoError);
            video.addEventListener('playing', onVideoPlaying);
            entry.listeners = [['error', onVideoError], ['playing', onVideoPlaying]];

            var tryPlay = function () {
                if (!entry.player) {
                    return;
                }
                var promise = entry.player.play();
                if (promise && typeof promise.catch === 'function') {
                    promise.catch(function (err) {
                        entry.playError = 'play refused: ' + (err && err.name ? err.name : err);
                    });
                }
            };
            entry.player.load();
            tryPlay();

            // Do not wait for one particular event: a picture is a picture. If frames are there
            // but the TV left the video paused, ask again, and only give up after a few seconds.
            entry.poll = setInterval(function () {
                if (run !== liveRun || entry.video !== video) {
                    clearInterval(entry.poll);
                    return;
                }
                var hasFrame = video.readyState >= 2 && video.videoWidth > 0;
                if (hasFrame && !video.paused) {
                    markTileLive(entry);
                    return;
                }
                // Size known but no picture, while another tile plays: the TV has no decoder left.
                if (!hasFrame && video.readyState === 1 && video.videoWidth > 0 &&
                        Date.now() - entry.startedAt > TILE_STALL_MS &&
                        liveTiles.some(function (other) { return other !== entry && other.live; })) {
                    liveDecoderLimit(entry);
                    return;
                }
                if (video.paused && (video.readyState >= 1 || entry.playError)) {
                    tryPlay();   // the TV said no, or the stream arrived paused: ask again
                }
                if (hasFrame && video.paused) {
                    entry.pausedSince = entry.pausedSince || Date.now();
                    if (Date.now() - entry.pausedSince > TILE_PAUSED_LIMIT_MS) {
                        liveFail(entry, 'TV would not start playback' + (entry.playError ? ' (' + entry.playError + ')' : ''));
                    }
                } else {
                    entry.pausedSince = 0;
                }
            }, 400);
            entry.watch = setTimeout(function () {
                if (run === liveRun && !entry.live) {
                    liveFail(entry, 'no picture (' + describeTileVideo(video, entry.playError) + ')');
                }
            }, LIVE_TIMEOUT_MS);
        } catch (e) {
            liveFail(entry, 'player error: ' + (e && e.message ? e.message : e));
        }
    }

    // ---- watching a saved camera

    function updateNowPlaying() {
        var many = cameras.length > 1;
        el.nowPlaying.textContent = cameraLabel(settings) +
            (many ? '  (' + (playingIndex + 1) + ' / ' + cameras.length + ')' : '');
        el.playerKeys.innerHTML = many
            ? 'OK info &nbsp; CH ▲▼ camera &nbsp; RETURN cameras'
            : 'OK info &nbsp; CH ▲▼ channel &nbsp; RETURN cameras';
    }

    function openPlayer(index) {
        var cam = cameras[index];
        if (!cam) {
            return;
        }
        playingIndex = index;
        settings = cameraToSettings(cam);
        var problem = validateSettings();
        if (problem) {
            openEditor(cam);
            flagField(problem.fields, problem.message);
            return;
        }
        mseFailedForRelay = false;
        reconnectAttempt = 0;
        updateNowPlaying();
        showView('player');
        startPlayer();
    }

    // CH up / down: next or previous saved camera (or the NVR channel, when there is only one camera).
    function switchCamera(direction) {
        var count = cameras.length;
        if (count < 2) {
            changeChannel(direction);
            return;
        }
        clearTimeout(reconnectTimer);
        destroyPlayer();   // frees the relay session before the next camera connects
        playingIndex = (playingIndex + direction + count) % count;
        settings = cameraToSettings(cameras[playingIndex]);
        camTile = playingIndex;
        mseFailedForRelay = false;
        reconnectAttempt = 0;
        updateNowPlaying();
        startPlayer();
    }

    // ------------------------------------------------------------------ status overlay

    function setStatus(text, isError) {
        el.status.textContent = text;
        el.status.classList.toggle('error', !!isError);
        showOverlay(!isError);
    }

    function showOverlay(autoHide) {
        el.overlay.classList.remove('faded');
        clearTimeout(overlayTimer);
        if (autoHide) {
            overlayTimer = setTimeout(function () {
                el.overlay.classList.add('faded');
            }, OVERLAY_HIDE_MS);
        }
    }

    function toggleOverlay() {
        if (el.overlay.classList.contains('faded')) {
            showOverlay(true);
        } else {
            el.overlay.classList.add('faded');
        }
    }

    function describeMediaInfo(info) {
        if (!info) {
            return '';
        }
        var parts = [];
        if (info.videoCodec) {
            parts.push(info.videoCodec);
        }
        if (info.width && info.height) {
            parts.push(info.width + 'x' + info.height);
        }
        if (info.fps) {
            parts.push(Math.round(info.fps) + ' fps');
        }
        if (info.audioCodec) {
            parts.push(info.audioCodec);
        }
        return parts.join('  ·  ');
    }

    function bufferLag() {
        if (!el.video.buffered.length) {
            return '';
        }
        var lag = el.video.buffered.end(el.video.buffered.length - 1) - el.video.currentTime;
        return '  ·  buffer ' + lag.toFixed(1) + 's';
    }

    // ------------------------------------------------------------------ codec support

    // Can this TV's browser decode the codec through Media Source Extensions?
    function mseCanPlay(codec) {
        if (!window.MediaSource || !window.mpegts || !window.mpegts.isSupported()) {
            return false;
        }
        var types = codec === 'H265'
            ? ['video/mp4; codecs="hvc1.1.6.L153.B0"', 'video/mp4; codecs="hev1.1.6.L153.B0"']
            : ['video/mp4; codecs="avc1.640028"'];
        for (var i = 0; i < types.length; i++) {
            try {
                if (window.MediaSource.isTypeSupported(types[i])) {
                    return true;
                }
            } catch (e) {
                // Fall through: treat as unsupported.
            }
        }
        return false;
    }

    // ------------------------------------------------------------------ mpegts.js (FLV and relay TS)

    function onMediaInfo(info) {
        lastMediaInfo = info;
        if (activeBackend === 'flv' && /hevc|hvc1|hev1|h265/i.test(info.videoCodec || '') && !mseCanPlay('H265')) {
            setStatus('This stream is H.265 and the TV\'s browser cannot decode it. Switch Connection to RTSP, choose the Sub stream, or set the camera\'s main stream to H.264.', true);
        }
    }

    function onStatistics(stats) {
        if (activeBackend !== 'flv') {
            return;   // relay modes render their stats from the relay's status
        }
        var speed = stats.speed ? (stats.speed / 1024).toFixed(2) + ' MB/s' : '';
        var dropped = stats.droppedFrames ? '  ·  dropped ' + stats.droppedFrames : '';
        el.stats.textContent = describeMediaInfo(lastMediaInfo) +
            (speed ? '\n' + speed : '') + dropped + bufferLag() +
            '\n' + maskPassword(buildStreamUrl(settings));
    }

    function explainError(type, detail, info) {
        var message = (info && info.msg) ? info.msg : '';
        if (type === 'NetworkError') {
            if (activeBackend === 'mse') {
                return 'The relay stream dropped.';
            }
            if (/40[13]/.test(message) || (info && (info.code === 401 || info.code === 403))) {
                return 'Login rejected. Check the username and password.';
            }
            if (info && info.code === 404) {
                return 'Camera reachable but no FLV stream at that URL. Check the channel number and that the firmware supports FLV.';
            }
            return 'Cannot reach the camera at ' + settings.host +
                (settings.port !== '80' ? ':' + settings.port : '') + '. Check the IP, port and that the TV is on the same network.';
        }
        if (type === 'MediaError') {
            if (/codec|not supported|unsupported/i.test(message + ' ' + detail)) {
                return activeBackend === 'mse'
                    ? 'The browser player cannot decode this stream. Set Player to TV player (AVPlay).'
                    : 'The TV cannot decode this stream. Switch Connection to RTSP, use the Sub stream, or set the camera to H.264.';
            }
            return 'Playback error: ' + (detail || message);
        }
        return 'Error: ' + type + ' ' + (detail || '') + ' ' + message;
    }

    function onPlayerError(type, detail, info) {
        if (activeBackend === 'mse' && type === 'MediaError' && settings.rtspPlayer === 'auto' && !mseFailedForRelay) {
            switchToAvPlay();
            return;
        }
        scheduleReconnect(explainError(type, detail, info));
    }

    function startMsePlayer(url, type, hasAudio) {
        if (!window.mpegts || !window.mpegts.isSupported()) {
            setStatus('This TV does not support Media Source Extensions. ' +
                (settings.mode === 'rtsp' ? 'Set Player to TV player (AVPlay).' : 'Switch Connection to RTSP and Player to TV player.'), true);
            return;
        }
        player = window.mpegts.createPlayer({
            type: type,
            isLive: true,
            url: url,
            hasVideo: true,
            hasAudio: hasAudio
        }, MPEGTS_CONFIG);

        player.attachMediaElement(el.video);
        player.on(window.mpegts.Events.ERROR, onPlayerError);
        player.on(window.mpegts.Events.MEDIA_INFO, onMediaInfo);
        player.on(window.mpegts.Events.STATISTICS_INFO, onStatistics);
        player.on(window.mpegts.Events.LOADING_COMPLETE, function () {
            scheduleReconnect(activeBackend === 'mse' ? 'The relay closed the stream.' : 'The camera closed the stream.');
        });

        player.load();
        var playPromise = player.play();
        if (playPromise && typeof playPromise.catch === 'function') {
            playPromise.catch(function (err) {
                setStatus('Playback could not start: ' + (err && err.message ? err.message : err), true);
            });
        }
    }

    function startFlvPlayback() {
        activeBackend = 'flv';
        var url = buildStreamUrl(settings);
        setStatus('Connecting to ' + settings.host + ' (channel ' + settings.channel + ', ' + settings.stream + ' stream)…');
        el.stats.textContent = maskPassword(url);
        startMsePlayer(url, 'flv', settings.audio === 'on');
    }

    function destroyMsePlayer() {
        if (!player) {
            return;
        }
        try {
            player.pause();
            player.unload();
            player.detachMediaElement();
            player.destroy();
        } catch (e) {
            // Ignore teardown errors; a fresh player is created on the next start.
        }
        player = null;
    }

    // ------------------------------------------------------------------ relay service (RTSP mode)

    function relayRequest(method, path, body, cb, timeoutMs) {
        var xhr = new XMLHttpRequest();
        xhr.open(method, RELAY_BASE + path, true);
        xhr.timeout = timeoutMs || 4000;
        xhr.onreadystatechange = function () {
            if (xhr.readyState !== 4) {
                return;
            }
            if (xhr.status === 0) {
                cb(new Error('relay unreachable'));
                return;
            }
            var data = null;
            try {
                data = JSON.parse(xhr.responseText);
            } catch (e) {
                data = null;
            }
            cb(null, data || {}, xhr.status);
        };
        xhr.ontimeout = function () {
            cb(new Error('relay timeout'));
        };
        if (body) {
            xhr.setRequestHeader('Content-Type', 'application/json');
            xhr.send(JSON.stringify(body));
        } else {
            xhr.send();
        }
    }

    function relayServiceId() {
        try {
            var info = window.tizen.application.getCurrentApplication().appInfo;
            return (info.packageId || info.id.split('.')[0]) + '.relay';
        } catch (e) {
            return null;   // desktop browser: run `node service/relay.js` by hand
        }
    }

    function launchRelayService(cb) {
        var id = relayServiceId();
        if (!id) {
            cb(null);
            return;
        }
        try {
            window.tizen.application.launch(id, function () { cb(null); }, function (e) { cb(e); });
        } catch (e) {
            cb(e);
        }
    }

    // Make sure the relay answers; launch it if it is not running yet.
    // Several things ask for the relay at start-up (the first live tile, a test, the status checks). They share one
    // launch: starting a service that is already starting can restart it and drop what had just begun.
    function ensureRelay(cb) {
        if (relayStarting) {
            relayStarting.push(cb);
            return;
        }
        relayStarting = [cb];
        var finish = function (err) {
            var waiting = relayStarting;
            relayStarting = null;
            logEvent(err ? 'relay: ' + err.message : 'relay ready');
            waiting.forEach(function (fn) { fn(err); });
        };
        relayRequest('GET', '/ping', null, function (err, data) {
            if (!err && data.ok) {
                finish(null);
                return;
            }
            logEvent('relay not answering: launching it');
            launchRelayService(function (launchErr) {
                var tries = 0;
                (function poll() {
                    relayRequest('GET', '/ping', null, function (err2, data2) {
                        if (!err2 && data2.ok) {
                            finish(null);
                            return;
                        }
                        if (++tries >= RELAY_LAUNCH_TRIES) {
                            var name = launchErr ? String(launchErr.name || launchErr.message || '') : '';
                            if (/NotFound/i.test(name)) {
                                finish(new Error('RTSP mode needs the full package (RTSPViewer.wgt, 2018 and newer TVs). This installation has no relay service.'));
                            } else {
                                finish(new Error('The relay service did not start' + (name ? ' (' + name + ')' : '') + '.'));
                            }
                            return;
                        }
                        setTimeout(poll, 300);
                    });
                }());
            });
        });
    }

    // Is the relay running right now? Asks only: never launches it (that is for a tile or a test that needs it).
    function relayIsUp(cb) {
        if (relayStarting) {
            cb(false);
            return;
        }
        relayRequest('GET', '/ping', null, function (err, data) { cb(!err && !!data && !!data.ok); });
    }

    function stopRelaySession() {
        clearInterval(relayPollTimer);
        if (relaySessionId) {
            relaySessionId = null;
            relayRequest('POST', '/stop', {}, function () {});
        }
    }

    function explainRelayError(st) {
        var code = st.errorCode;
        if (code === 'auth') {
            return 'Login rejected by the camera. Check the username and password.';
        }
        if (code === 'unreachable') {
            return 'Cannot reach ' + settings.host + ':' + (settings.rtspPort || '554') +
                ' over RTSP. Check the IP, and that RTSP is enabled on the camera (Network → Advanced → Port Settings).';
        }
        if (code === 'notfound') {
            return 'No stream at the known RTSP paths. Check the channel number, or fill in the RTSP path.';
        }
        if (code === 'busy') {
            return 'The camera refused: too many viewers. Close the camera app elsewhere and try again.';
        }
        return st.error || 'Relay error.';
    }

    function startRelayPlayback(token) {
        activeBackend = null;
        lastRelayStatus = null;
        setStatus('Starting the RTSP relay…');
        el.stats.textContent = '';
        ensureRelay(function (err) {
            if (token !== startToken) {
                return;
            }
            if (err) {
                scheduleReconnect(err.message);
                return;
            }
            relayRequest('POST', '/start', {
                host: settings.host,
                port: parseInt(settings.rtspPort, 10) || 554,
                user: settings.user,
                pass: settings.password,
                channel: settings.channel,
                stream: settings.stream,
                path: settings.rtspPath,
                audio: settings.audio === 'on'
            }, function (err2, data) {
                if (token !== startToken) {
                    return;
                }
                if (err2 || !data.ok) {
                    scheduleReconnect('The relay could not start: ' + (err2 ? err2.message : data.error));
                    return;
                }
                relaySessionId = data.id;
                setStatus('Connecting to ' + settings.host + ' over RTSP…');
                el.stats.textContent = data.url || '';
                waitForRelay(token, Date.now());
            });
        });
    }

    // Poll until the relay has video (first keyframe), then pick a player.
    function waitForRelay(token, since) {
        relayRequest('GET', '/status', null, function (err, st) {
            if (token !== startToken) {
                return;
            }
            if (err) {
                scheduleReconnect('Lost contact with the relay.');
                return;
            }
            if (st.state === 'error') {
                scheduleReconnect(explainRelayError(st));
                return;
            }
            if (st.state === 'playing') {
                chooseRelayPlayer(token, st);
                return;
            }
            if (Date.now() - since > RELAY_START_TIMEOUT_MS) {
                scheduleReconnect('The relay got no video from the camera.' + (st.note ? ' ' + st.note + '.' : ''));
                return;
            }
            if (st.state === 'waiting') {
                setStatus('Connected. Waiting for the first keyframe…');
            }
            setTimeout(function () { waitForRelay(token, since); }, 500);
        });
    }

    function chooseRelayPlayer(token, st) {
        var codec = st.video ? st.video.codec : '';
        var choice = settings.rtspPlayer;
        if (choice === 'auto') {
            choice = (!mseFailedForRelay && mseCanPlay(codec)) ? 'mse' : 'avplay';
        }
        lastRelayStatus = st;
        if (choice === 'mse') {
            activeBackend = 'mse';
            setStatus('Opening the browser player (' + (codec === 'H265' ? 'H.265' : 'H.264') + ')…');
            startMsePlayer(RELAY_BASE + '/live.ts?t=' + Date.now(), 'mpegts', !!st.audio);
            startRelayPolling(token);
        } else {
            activeBackend = 'avplay';
            waitForSegments(token, Date.now());
        }
    }

    // MSE gave up on the relay stream mid-way: keep the relay session, hand the
    // stream to AVPlay instead.
    function switchToAvPlay() {
        mseFailedForRelay = true;
        startToken += 1;
        var token = startToken;
        clearInterval(relayPollTimer);
        destroyMsePlayer();
        setStatus('The browser player cannot decode this stream. Switching to the TV player…');
        activeBackend = 'avplay';
        waitForSegments(token, Date.now());
    }

    function waitForSegments(token, since) {
        relayRequest('GET', '/status', null, function (err, st) {
            if (token !== startToken) {
                return;
            }
            if (err) {
                scheduleReconnect('Lost contact with the relay.');
                return;
            }
            if (st.state === 'error') {
                scheduleReconnect(explainRelayError(st));
                return;
            }
            if (st.segments >= HLS_MIN_SEGMENTS) {
                startAvPlayer(token, RELAY_BASE + '/live.m3u8');
                return;
            }
            setStatus('Buffering for the TV player (' + st.segments + '/' + HLS_MIN_SEGMENTS + ')…');
            if (Date.now() - since > 30000) {
                scheduleReconnect('The relay did not produce enough video for the TV player.');
                return;
            }
            setTimeout(function () { waitForSegments(token, since); }, 500);
        });
    }

    // ------------------------------------------------------------------ AVPlay (HLS from the relay)

    function startAvPlayer(token, url) {
        var av = window.webapis && window.webapis.avplay;
        if (!av) {
            scheduleReconnect('AVPlay is not available on this TV. Set Player to Browser (MSE).');
            return;
        }
        try {
            av.open(url);
            av.setDisplayRect(0, 0, window.innerWidth || 1920, window.innerHeight || 1080);
            try {
                av.setDisplayMethod('PLAYER_DISPLAY_MODE_LETTER_BOX');
            } catch (e) {
                // Older firmware: default display method is fine.
            }
            av.setListener({
                onbufferingstart: function () { setStatus('Buffering…'); },
                onbufferingprogress: function () {},
                onbufferingcomplete: function () { reconnectAttempt = 0; setStatus('Live'); },
                oncurrentplaytime: function () {},
                onstreamcompleted: function () { scheduleReconnect('The stream ended.'); },
                onevent: function () {},
                onerror: function (e) { scheduleReconnect('TV player error: ' + e); },
                ondrmevent: function () {},
                onsubtitlechange: function () {}
            });
            avplayActive = true;
            avplayPaused = false;
            document.body.classList.add('avplay');
            el.video.classList.add('hidden');
            el.avObject.classList.remove('hidden');
            setStatus('Opening the TV player…');
            av.prepareAsync(function () {
                if (token !== startToken) {
                    return;
                }
                try {
                    av.play();
                } catch (e) {
                    scheduleReconnect('TV player could not start: ' + (e.message || e));
                    return;
                }
                reconnectAttempt = 0;
                setStatus('Live');
            }, function (e) {
                if (token !== startToken) {
                    return;
                }
                scheduleReconnect('TV player could not open the stream: ' + (e && e.message ? e.message : e));
            });
            startRelayPolling(token);
        } catch (e) {
            scheduleReconnect('TV player error: ' + (e.message || e));
        }
    }

    function stopAvPlayer() {
        if (avplayActive) {
            try { window.webapis.avplay.stop(); } catch (e) { /* already stopped */ }
            try { window.webapis.avplay.close(); } catch (e2) { /* already closed */ }
        }
        avplayActive = false;
        avplayPaused = false;
        document.body.classList.remove('avplay');
        el.video.classList.remove('hidden');
        el.avObject.classList.add('hidden');
    }

    // ------------------------------------------------------------------ relay status polling

    function startRelayPolling(token) {
        clearInterval(relayPollTimer);
        relayPollTimer = setInterval(function () {
            if (token !== startToken) {
                clearInterval(relayPollTimer);
                return;
            }
            relayRequest('GET', '/status', null, function (err, st) {
                if (token !== startToken) {
                    return;
                }
                if (err) {
                    scheduleReconnect('Lost contact with the relay.');
                    return;
                }
                if (st.state === 'error') {
                    scheduleReconnect(explainRelayError(st));
                    return;
                }
                if (st.state === 'stopped' || st.state === 'idle' || (relaySessionId && st.id !== relaySessionId)) {
                    scheduleReconnect('The relay stopped the stream.');
                    return;
                }
                lastRelayStatus = st;
                renderRelayStats(st);
            });
        }, RELAY_POLL_MS);
    }

    function renderRelayStats(st) {
        var parts = [];
        if (st.video) {
            parts.push(st.video.codec === 'H265' ? 'H.265' : 'H.264');
        }
        if (activeBackend === 'mse' && lastMediaInfo && lastMediaInfo.width) {
            parts.push(lastMediaInfo.width + 'x' + lastMediaInfo.height);
        }
        if (st.fps) {
            parts.push(st.fps + ' fps');
        }
        if (st.audio) {
            parts.push('AAC');
        } else if (st.note) {
            parts.push(st.note);
        }
        parts.push(activeBackend === 'avplay' ? 'TV player (HLS)' : 'browser player (MSE)');
        var line2 = st.kbps ? (st.kbps / 1000).toFixed(1) + ' Mbit/s' : '';
        if (st.rtpLost) {
            line2 += '  ·  RTP loss ' + st.rtpLost;
        }
        if (activeBackend === 'mse') {
            line2 += bufferLag();
        }
        el.stats.textContent = parts.join('  ·  ') + (line2 ? '\n' + line2 : '') + '\n' + (st.url || '');
    }

    // ------------------------------------------------------------------ player lifecycle

    function startPlayer() {
        clearTimeout(reconnectTimer);
        startToken += 1;
        clearInterval(relayPollTimer);
        destroyMsePlayer();
        stopAvPlayer();
        lastMediaInfo = null;
        if (settings.mode === 'rtsp') {
            startRelayPlayback(startToken);
        } else {
            startFlvPlayback();
        }
    }

    // Stop everything, including the relay session so the camera's viewer slot is freed.
    function destroyPlayer() {
        startToken += 1;
        destroyMsePlayer();
        stopAvPlayer();
        stopRelaySession();
        activeBackend = null;
    }

    function scheduleReconnect(reason) {
        destroyPlayer();
        reconnectAttempt += 1;
        var delay = Math.min(RECONNECT_MAX_MS, RECONNECT_BASE_MS * Math.pow(2, reconnectAttempt - 1));
        var remaining = Math.round(delay / 1000);
        setStatus(reason + '  Retrying in ' + remaining + 's (attempt ' + reconnectAttempt + '). Press RETURN to go back.', true);

        clearTimeout(reconnectTimer);
        reconnectTimer = setTimeout(function () {
            if (currentView === 'player') {
                startPlayer();
            }
        }, delay);
    }

    function stopAndReturnToList() {
        clearTimeout(reconnectTimer);
        reconnectAttempt = 0;
        destroyPlayer();
        showCameras();
    }

    // Only one camera saved: CH up / down steps the NVR channel, and the camera remembers it.
    function changeChannel(direction) {
        var row = el.form.querySelector('[data-field="channel"]');
        stepValue(row, direction);
        if (cameras[playingIndex]) {
            cameras[playingIndex].channel = settings.channel;
            saveCameras();
        }
        reconnectAttempt = 0;
        startPlayer();
    }

    function togglePlayPause() {
        if (activeBackend === 'avplay') {
            if (avplayPaused) {
                reconnectAttempt = 0;
                startPlayer();
            } else {
                try { window.webapis.avplay.pause(); } catch (e) { /* ignore */ }
                avplayPaused = true;
                setStatus('Paused');
            }
            return;
        }
        if (!player) {
            return;
        }
        if (el.video.paused) {
            // Resuming a live stream from a stale buffer is pointless: reconnect to the live edge.
            reconnectAttempt = 0;
            startPlayer();
        } else {
            player.pause();
            setStatus('Paused');
        }
    }

    // ------------------------------------------------------------------ video element events

    el.video.addEventListener('playing', function () {
        reconnectAttempt = 0;
        setStatus('Live');
    });
    el.video.addEventListener('waiting', function () {
        if (activeBackend !== 'avplay') {
            setStatus('Buffering…');
        }
    });
    el.video.addEventListener('error', function () {
        if (activeBackend === 'avplay') {
            return;
        }
        var err = el.video.error;
        if (activeBackend === 'mse' && settings.rtspPlayer === 'auto' && !mseFailedForRelay && err && err.code === 3) {
            switchToAvPlay();   // MEDIA_ERR_DECODE
            return;
        }
        scheduleReconnect('Video element error' + (err ? ' (code ' + err.code + ')' : '') + '.');
    });

    // ------------------------------------------------------------------ input handling

    function handleSetupKey(event) {
        var active = document.activeElement;
        var editing = active && active.tagName === 'INPUT';

        if (editing) {
            // The on-screen keyboard owns arrow keys. Enter / Return closes it.
            if (event.keyCode === KEY.ENTER || event.keyCode === KEY.RETURN) {
                commitInput(active);
                active.blur();
                event.preventDefault();
            }
            return;
        }

        if (testBusy && event.keyCode === KEY.RETURN) {
            cancelTest();   // the first RETURN stops the test; the next one leaves the form
            event.preventDefault();
            return;
        }

        if (deleteArmed && !(event.keyCode === KEY.ENTER && focusedRow.getAttribute('data-action') === 'delete')) {
            disarmDelete();
        }

        switch (event.keyCode) {
            case KEY.UP:
                moveFocus(-1);
                break;
            case KEY.DOWN:
                moveFocus(1);
                break;
            case KEY.LEFT:
                adjustRow(focusedRow, -1);
                break;
            case KEY.RIGHT:
                adjustRow(focusedRow, 1);
                break;
            case KEY.ENTER:
                activateRow(focusedRow);
                break;
            case KEY.RETURN:
                cancelEditor();
                break;
            case KEY.EXIT:
                exitApp();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    function handleCameraKey(event) {
        if (settingsOpen) {
            handleSettingsKey(event);
            return;
        }
        if (menu) {
            handleMenuKey(event);
            return;
        }
        if (moveState) {
            handleMoveKey(event);
            return;
        }
        switch (event.keyCode) {
            case KEY.LEFT:
                moveCameraFocus(-1, 0);
                break;
            case KEY.RIGHT:
                moveCameraFocus(1, 0);
                break;
            case KEY.UP:
                moveCameraFocus(0, -1);
                break;
            case KEY.DOWN:
                moveCameraFocus(0, 1);
                break;
            case KEY.ENTER:
                activateCamera();
                break;
            case KEY.CH_UP:
                changePage(1);
                break;
            case KEY.CH_DOWN:
                changePage(-1);
                break;
            case KEY.RED:
                openSettings();
                break;
            case KEY.BLUE:
                openAbout();
                break;
            case KEY.GREEN:
                openEditor(null);
                break;
            case KEY.YELLOW:
                if (camZone === 'grid' && cameras[camTile]) {
                    openEditor(cameras[camTile]);
                } else {
                    toggleEditMode();
                }
                break;
            case KEY.RETURN:
            case KEY.EXIT:
                exitApp();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    function handlePlayerKey(event) {
        switch (event.keyCode) {
            case KEY.RETURN:
                stopAndReturnToList();
                break;
            case KEY.EXIT:
                exitApp();
                break;
            case KEY.ENTER:
                toggleOverlay();
                break;
            case KEY.CH_UP:
            case KEY.UP:
                switchCamera(1);
                break;
            case KEY.CH_DOWN:
            case KEY.DOWN:
                switchCamera(-1);
                break;
            case KEY.PLAY_PAUSE:
            case KEY.PLAY:
            case KEY.PAUSE:
                togglePlayPause();
                break;
            case KEY.STOP:
                stopAndReturnToList();
                break;
            default:
                return;
        }
        event.preventDefault();
    }

    document.addEventListener('keydown', function (event) {
        // A held key repeats keydown: one press must never act twice.
        if (event.keyCode === KEY.ENTER && (event.repeat || (enterDown && Date.now() - enterDownAt < 3000))) {
            event.preventDefault();
            return;
        }
        // On a camera tile OK is "tap = watch, hold = options": decided on release, or when the hold time is up.
        // Until the TV has delivered any key release, OK keeps acting at once, so nothing can get stuck.
        if (event.keyCode === KEY.ENTER && keyupSeen && currentView === 'cameras' && !menu && !moveState && !settingsOpen &&
                !editMode && camZone === 'grid' && cameras[camTile]) {
            event.preventDefault();
            enterDown = true;
            enterDownAt = Date.now();
            holdFired = false;
            clearTimeout(holdTimer);
            holdTimer = setTimeout(function () {
                if (enterDown && currentView === 'cameras' && !menu && !moveState && !settingsOpen && cameras[camTile]) {
                    holdFired = true;
                    openCameraMenu(camTile);
                }
            }, HOLD_MS);
            return;
        }
        if (currentView === 'player') {
            handlePlayerKey(event);
        } else if (currentView === 'about') {
            handleAboutKey(event);
        } else if (currentView === 'update') {
            handleUpdateKey(event);
        } else if (currentView === 'log') {
            handleLogKey(event);
        } else if (currentView === 'cameras') {
            handleCameraKey(event);
        } else {
            handleSetupKey(event);
        }
    });

    document.addEventListener('keyup', function (event) {
        keyupSeen = true;
        if (event.keyCode !== KEY.ENTER || !enterDown) {
            return;
        }
        enterDown = false;
        clearTimeout(holdTimer);
        var wasHold = holdFired;
        holdFired = false;
        event.preventDefault();
        if (!wasHold && currentView === 'cameras' && !menu && !moveState && !settingsOpen) {
            activateCamera();
        }
    });

    // Mouse / pointer support (Tizen pointer remote, or a desktop browser during development).
    rows.forEach(function (row) {
        row.addEventListener('click', function (event) {
            setFocus(row);
            if (event.target.tagName !== 'INPUT') {
                activateRow(row);
            }
        });
    });
    Array.prototype.slice.call(el.form.querySelectorAll('input')).forEach(function (input) {
        input.addEventListener('blur', function () {
            commitInput(input);
        });
    });
    el.camAdd.addEventListener('click', function () { openEditor(null); });
    el.camEdit.addEventListener('click', toggleEditMode);
    el.camLive.addEventListener('click', function () { cycleLive(); });
    el.camView.addEventListener('click', function () { cycleView(); });
    el.camSettings.addEventListener('click', function () { openSettings(); });
    el.settings.addEventListener('click', function (event) {
        if (event.target === el.settings) {
            closeSettings();   // a click outside the panel
        }
    });
    el.showPass.addEventListener('click', function (event) {
        event.stopPropagation();   // ticking the box must not also start editing the password
        toggleShowPassword();
    });
    el.about.addEventListener('click', leaveSubScreen);
    el.update.addEventListener('click', leaveSubScreen);
    el.log.addEventListener('click', leaveSubScreen);
    el.overlay.addEventListener('click', toggleOverlay);
    el.video.addEventListener('click', toggleOverlay);

    function registerTvKeys() {
        try {
            ['MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop', 'ChannelUp', 'ChannelDown', 'ColorF0Red', 'ColorF1Green', 'ColorF2Yellow', 'ColorF3Blue']
                .forEach(function (name) {
                    window.tizen.tvinputdevice.registerKey(name);
                });
        } catch (e) {
            // Not on a Tizen TV; the standard keys still work.
        }
    }

    // Free the decoder (and the camera's viewer slot) when the app goes to the
    // background; reconnect when it comes back.
    window.addEventListener('pagehide', function () { setLiveGuard(false); saveSeen(); markCleanExit(true); });

    // An uncaught error is worth a line in the log.
    window.addEventListener('error', function (event) {
        logEvent('ERROR ' + (event && event.message ? event.message : 'unknown') + (event && event.lineno ? ' (line ' + event.lineno + ')' : ''));
    });

    document.addEventListener('visibilitychange', function () {
        markCleanExit(document.hidden);   // in the background is not a crash; back in front, the app runs again
        logEvent(document.hidden ? 'app hidden' : 'app visible');
        if (currentView === 'cameras') {
            if (document.hidden) {
                stopLiveTiles();
            } else {
                startLiveTiles();
            }
            return;
        }
        if (currentView !== 'player') {
            return;
        }
        if (document.hidden) {
            clearTimeout(reconnectTimer);
            destroyPlayer();
        } else {
            reconnectAttempt = 0;
            startPlayer();
        }
    });

    // ------------------------------------------------------------------ boot

    startLog();
    registerTvKeys();
    checkLiveGuard();
    initVault(function () {
        loadCameras(function (list, info) {
            cameras = list;
            if (info.resave) {
                saveCameras();   // plain-text logins from before encryption: store them encrypted now
            }
            if (info.unreadable) {
                pendingNotice = 'Saved logins could not be read on this TV. Edit the cameras and enter the username and password again.';
            } else if (!pendingNotice && !vault.encrypted && cameras.length) {
                pendingNotice = 'This TV cannot encrypt saved logins, so they are stored as plain text.';
            }
            showCameras();
            document.body.classList.add('ready');   // start-up is done (the screen tests wait for this)

            // The camera chosen in Settings goes straight to its picture; RETURN then lands on the list.
            if (launchCameraId === null) {
                launchCameraId = info.legacyLaunch || '';
                saveLaunch();
            }
            var autoIndex = -1;
            cameras.forEach(function (cam, index) {
                if (autoIndex < 0 && cam.id === launchCameraId && cam.host) {
                    autoIndex = index;
                }
            });
            if (autoIndex >= 0) {
                camTile = autoIndex;
                openPlayer(autoIndex);
            }
        });
    });
}());
