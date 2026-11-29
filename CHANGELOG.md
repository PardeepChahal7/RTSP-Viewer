# Changelog

## 1.1.0

- **Settings** button (and Red key): a panel that slides in from the right with
  on / off switches (Focus grow, Online status, Stream badge), an Open camera on
  launch dropdown, and Check for updates and About at the bottom. Manage
  cameras, Live view and View stay on the main toolbar, as in 1.0.0; About moved
  from the toolbar into Settings.
- **Add an NVR once**: address, login and channel count create channels 1 to N.
- **Open camera on launch** moved from each camera's add / edit screen into Settings: off, or one camera chosen by name. A 1.0.0 camera that connected on launch is carried over.
- **Test connection** on the add / edit screen, for RTSP and HTTP-FLV, with
  plain-language errors that highlight the field to fix.
- **Focus grow**: the highlighted tile's frame grows by 3% and its text by 6% (on by default). The picture is never scaled.
- **Duplicate camera** in the hold-OK menu.
- **Online status**: *Online*, or *Offline since 14:32*, on every tile.
- **Stream badge** on every tile (for example *1080p H.264*).
- **Status for every tile**: cameras that are not live are checked once a minute
  while the camera screen is open: a DESCRIBE through the relay for RTSP cameras,
  the first bytes of the stream for HTTP-FLV cameras. No decoder is used, so it
  works in focus mode and over the live limit. The relay is now 1.3.0 (new
  `/probe` endpoint).
- **Check for updates**: asks GitHub for the newest release; when there is one,
  shows QR codes for the GitHub release and the Apps2Samsung install page.
- **Start-up fixes**: the relay is launched once (the first live tile and the
  status check used to launch it at the same time, which could drop the first
  tile); status checks wait until a tile has finished connecting and never start
  the relay; a tile that fails early tries again by itself.
- **Diagnostics** in Settings: a log of the session, kept on the TV, with the
  last events of a session that ended unexpectedly shown first.
- Status checks: a camera that connects but is slow to describe itself is online.
- README links to the Apps2Samsung install page.

## 1.0.0

First release of RTSP Viewer by Pardeep
([project page](https://github.com/PardeepChahal7/RTSP-Viewer)), built on
[Apps2Samsung/ReolinkViewer](https://github.com/Apps2Samsung/ReolinkViewer).

- RTSP is the default connection (HTTP-FLV is still there; the legacy package,
  which has no relay, starts new cameras as HTTP-FLV).
- Hold OK on a camera tile for its options: edit, move (through the list, across
  pages) or remove.
- Camera user names and passwords are encrypted (AES-256-GCM, non-extractable
  key) before they are stored; TVs that cannot do this say so.
- **Show** checkbox next to the password field on the add / edit screen.
- About screen (button in the toolbar, or the Blue key) with the version, the
  project page and a QR code for it, credits and tips; the app icon sits next to
  the title on the main screen.
- Screenshots of the screens in the README (`docs/screenshots/`, retaken with `tools/make_screenshots.py`).
- Save, edit, move and delete any number of cameras.
- NVR-style main screen with **View: 2 / 4 / 8 / 16**, filling the screen, with
  pages for more cameras (CH ▲ / ▼).
- Open a camera full screen and flip through the saved cameras with CH ▲ / ▼.
- RTSP through a relay service that now serves several cameras at once
  (separate slots for the full-screen player and each live tile); HTTP-FLV as before.
- Optional live video in the tiles (**Live view**: off, 2, 4 or focus), off by
  default; the app detects how many streams the TV can play, and starts with
  Live view off after a crash.
- New name, icon and app identity.
