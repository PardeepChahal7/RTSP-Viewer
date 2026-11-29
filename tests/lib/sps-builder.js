'use strict';
// Builds H.264 / H.265 sequence parameter sets with a known picture size, for the tests.
class Bits {
    constructor() { this.list = []; }
    u(n, v) { for (let i = n - 1; i >= 0; i--) this.list.push(Math.floor(v / Math.pow(2, i)) % 2); return this; }
    ue(v) { const x = v + 1; const len = Math.floor(Math.log2(x)); this.u(len, 0); return this.u(len + 1, x); }
    bytes() {
        const l = this.list.concat([1]);
        while (l.length % 8) l.push(0);
        const out = [];
        for (let i = 0; i < l.length; i += 8) out.push(parseInt(l.slice(i, i + 8).join(''), 2));
        return Buffer.from(out);
    }
}

// 1920x1080 is 120 x 68 macroblocks with the bottom 8 rows cropped (crop units are 2 rows at 4:2:0).
function h264Sps({ profile = 66, widthMbs = 120, heightMbs = 68, cropBottom = 4 } = {}) {
    const b = new Bits().u(8, 0x67).u(8, profile).u(8, 0).u(8, 40).ue(0);
    if (profile >= 100) b.ue(1).ue(0).ue(0).u(1, 0).u(1, 0);   // 4:2:0, 8-bit, no scaling matrices
    b.ue(0).ue(2).ue(1).u(1, 0).ue(widthMbs - 1).ue(heightMbs - 1).u(1, 1).u(1, 1);
    if (cropBottom) b.u(1, 1).ue(0).ue(0).ue(0).ue(cropBottom); else b.u(1, 0);
    b.u(1, 0);
    return b.bytes();
}

function h265Sps({ width = 2560, height = 1440 } = {}) {
    const b = new Bits().u(8, 0x42).u(8, 0x01).u(4, 0).u(3, 0).u(1, 1);
    for (let i = 0; i < 12; i++) b.u(8, 0);   // profile_tier_level: 96 bits
    b.ue(0).ue(1).ue(width).ue(height).u(1, 0);
    return b.bytes();
}

module.exports = { h264Sps, h265Sps };
