"""Makes the QR code images the app shows:
  ../qr-repo.png     About screen: the project page
  ../qr-release.png  Check for updates: the newest GitHub release (the /latest link always points at it)
  ../qr-install.png  Check for updates: the Apps2Samsung install page
Run from this folder: python3 make_qr.py   (needs Pillow and reportlab)
To point a code somewhere else, change its URL below and run it again."""
from PIL import Image
from reportlab.graphics.barcode import qrencoder

CODES = {
    'qr-repo.png': 'https://github.com/PardeepChahal7/RTSP-Viewer',
    'qr-release.png': 'https://github.com/PardeepChahal7/RTSP-Viewer/releases/latest',
    'qr-install.png': 'https://apps2samsung.com/install/?app=RTSP%20Viewer',
}
SCALE = 10        # pixels per module
QUIET = 4         # empty modules around the code, as the QR standard asks

for name, url in CODES.items():
    code = qrencoder.QRCode(None, qrencoder.QRErrorCorrectLevel.M)   # version chosen to fit the text
    code.addData(url)
    code.make()
    n = code.getModuleCount()
    size = (n + 2 * QUIET) * SCALE
    img = Image.new('L', (size, size), 255)
    px = img.load()
    for r in range(n):
        for c in range(n):
            if code.isDark(r, c):
                for y in range(SCALE):
                    for x in range(SCALE):
                        px[(c + QUIET) * SCALE + x, (r + QUIET) * SCALE + y] = 0
    img.convert('1').save('../' + name, optimize=True)
    print('%s: %d modules, %dx%d px  %s' % (name, n, size, size, url))
