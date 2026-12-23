// 核心測試：node tools/test-core.mjs
import * as THREE from './node_modules/three/build/three.module.js';
import * as I from '../js/imaging.js';
import * as S from '../js/stencil.js';
import fs from 'node:fs';
import assert from 'node:assert/strict';

const w = 800, h = 900, rgba = new Uint8ClampedArray(w * h * 4);
const SS = 3;                                  // 超取樣，做出反鋸齒邊緣
const color = (x, y) => {
  const dx = x - 400, dy = y - 420, r = Math.hypot(dx, dy);
  if (r < 60) return [250, 245, 230];          // 中央奶油色
  if (Math.abs(dy) < 1.2 && r < 300) return [20, 20, 25];          // 很細的黑線
  if (r < 300 && Math.abs(r - 200) < 40) return [20, 20, 25];      // 黑環
  if (r < 300) return [200, 40, 30];           // 紅圓
  if (y > 760 && y < 860 && x > 150 && x < 650 && (x % 60) < 40) return [20, 20, 25];
  return [255, 255, 255];
};
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const a = [0, 0, 0];
  for (let j = 0; j < SS; j++) for (let i = 0; i < SS; i++) { const c = color(x + (i + .5) / SS, y + (j + .5) / SS); for (let q = 0; q < 3; q++) a[q] += c[q]; }
  const o = (y * w + x) * 4; for (let q = 0; q < 3; q++) rgba[o + q] = a[q] / SS / SS; rgba[o + 3] = 255;
}
let t = Date.now();
const an = I.analyze({ rgba, w, h, k: 4, bg: { on: true, tol: 14 } });
console.log('analyze', Date.now() - t, 'ms', an.palette.map((p) => p.hex + ' ' + (p.share * 100).toFixed(1) + '%').join(' | '), 'bbox', an.bbox);
assert.equal(an.palette.length, 3, '白底去背後應該剩紅、黑、奶油三色');

for (const [width, fix] of [[194, true], [194, false], [60, true], [290, true]]) {
  t = Date.now();
  const r = I.makePlates(an, { map: [0, 2, 1].map((v, i) => i), inks: an.palette, widthMm: width, base: true, fix });
  const dt = Date.now() - t;
  for (const p of r.plates) {
    const K = [];
    const again = I.makePrintable(p.mask, r.W, r.H, false);
    const built = S.buildStencil(THREE, p.loops, r.wMm, r.hMm), reg = built.regions, solid = built.tris, PW = built.W, PH = built.H;
    // 體積和「外形體積 − 開口面積 × 厚度」比對
    let vol = 0;
    for (let i = 0; i < solid.length; i += 9) { const s = solid.subarray(i, i + 9); vol += (s[0] * (s[4] * s[8] - s[5] * s[7]) - s[1] * (s[3] * s[8] - s[5] * s[6]) + s[2] * (s[3] * s[7] - s[4] * s[6])) / 6; }
    const ideal = PW * PH * .4 - p.areaMm2 * .4 + (PW * PH - (PW - 20) * (PH - 20)) * 3.6;
    console.log(`w=${width} fix=${fix}`, p.kind, p.hex, `細開口 ${p.nThin} 細擋墨 ${p.nGap} 殘留 ${again.nThin}/${again.nGap}`, `輪廓 ${p.loops.length} 孤島 ${reg.length - 1}`, `三角 ${solid.length / 9}`, `未封閉邊 ${S.openEdges(solid)}`, `體積誤差 ${((vol / ideal - 1) * 100).toFixed(2)}%`);
    assert.equal(S.openEdges(solid), 0);
    assert.ok(Math.abs(vol / ideal - 1) < 0.01);
  }
  console.log('  plates', dt, 'ms', r.wMm, 'x', r.hMm);
}
const z = S.zip([{ name: '測試.txt', data: '你好' }, { name: 'a/b.stl', data: S.toSTL(new Float32Array(9), 'x') }]);
fs.writeFileSync(process.argv[2] || '/tmp/t.zip', Buffer.from(await z.arrayBuffer()));
