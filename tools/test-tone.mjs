// 明暗表現（線條、網點）的測試：node tools/test-tone.mjs [輸出資料夾]
// 用一張程式畫的漸層圖跑各種設定，檢查每片版都是封閉實體、線寬和間距沒有低於可印下限，
// 有給輸出資料夾時順便把每片版存成 PNG 方便用眼睛看。
import * as THREE from './node_modules/three/build/three.module.js';
import * as I from '../js/imaging.js';
import * as S from '../js/stencil.js';
import fs from 'node:fs';
import zlib from 'node:zlib';
import assert from 'node:assert/strict';

const out = process.argv[2];
function png(path, W, H, rgb) {
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) { raw[y * (W * 3 + 1)] = 0; rgb.copy(raw, y * (W * 3 + 1) + 1, y * W * 3, (y + 1) * W * 3); }
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b) => { let c = -1; for (const v of b) c = crcT[(c ^ v) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(W, 0); head.writeUInt32BE(H, 4); head[8] = 8; head[9] = 2;
  fs.writeFileSync(path, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

// 測試圖：一顆有明暗的球、一塊左右漸層、一條細外框、一塊實色
const w = 900, h = 900, rgba = new Uint8ClampedArray(w * h * 4);
for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
  const o = (y * w + x) * 4;
  let v = 255;
  const dx = x - 330, dy = y - 330, r = Math.hypot(dx, dy);
  if (r < 250) { const nx = dx / 250, ny = dy / 250, nz = Math.sqrt(Math.max(0, 1 - nx * nx - ny * ny)); v = 20 + 225 * Math.max(0, Math.min(1, -0.45 * nx - 0.5 * ny + 0.74 * nz)); }
  else if (x > 80 && x < 820 && y > 640 && y < 800) v = 20 + 235 * (x - 80) / 740;
  else if (x > 640 && x < 820 && y > 120 && y < 520) v = 30;
  const ring = Math.abs(Math.hypot(x - 450, y - 450) - 435);
  if (ring < 2.2) v = 30;
  rgba[o] = v * 0.42 + 12; rgba[o + 1] = v * 0.62 + 20; rgba[o + 2] = v * 0.75 + 40; rgba[o + 3] = 255;
  if (v === 255) { rgba[o] = rgba[o + 1] = rgba[o + 2] = 255; }
}
let t = Date.now();
const an = I.analyze({ rgba, w, h, k: 1, bg: { on: true, tol: 14 } });
console.log('analyze', Date.now() - t, 'ms', an.palette.map((p) => `${p.hex} 深 ${p.deep}(${p.dark}) 淺 ${p.pale}(${p.light})`).join(' | '));
assert.ok(an.palette[0].light - an.palette[0].dark > 40, '漸層圖應該量得到深淺範圍');

const base = { mode: 'line', style: 'straight', pitch: 3.5, angle: 45, lo: 0.1, hi: 0.85, invert: false, dash: true };
const cases = [
  ['line-45', base], ['line-nodash', { ...base, dash: false }], ['line-0', { ...base, angle: 0 }], ['line-20', { ...base, angle: 20 }], ['line-fine', { ...base, pitch: 2.5 }], ['line-coarse', { ...base, pitch: 6 }],
  ['wave', { ...base, style: 'wave', angle: 0 }], ['ring', { ...base, style: 'ring' }],
  ['dot-45', { ...base, mode: 'dot' }], ['dot-0-4mm', { ...base, mode: 'dot', angle: 0, pitch: 4 }], ['dot-fine', { ...base, mode: 'dot', pitch: 2.5 }],
  ['line-invert', { ...base, invert: true }],
];
for (const [name, tone] of cases) {
  for (const withBase of name === 'line-45' || name === 'dot-45' ? [false, true] : [false]) {
    t = Date.now();
    const r = I.makePlates(an, { map: [0], inks: [{ hex: an.palette[0].deep }], widthMm: 194, base: withBase, fix: true, tone });
    const dt = Date.now() - t;
    r.plates.forEach((p, k) => {
      let t2 = Date.now();
      const built = S.buildStencil(THREE, p.loops, r.wMm, r.hMm), solid = built.tris;
      const tb = Date.now() - t2;
      // 再檢查一次：線寬、間距都沒有低於可印下限
      const again = I.makePrintable(p.mask, r.W, r.H, false);
      let diff = 0; for (let i = 0; i < p.mask.length; i++) diff += again.mask[i] !== p.mask[i] ? 1 : 0;
      let vol = 0;
      for (let i = 0; i < solid.length; i += 9) { const s = solid.subarray(i, i + 9); vol += (s[0] * (s[4] * s[8] - s[5] * s[7]) - s[1] * (s[3] * s[8] - s[5] * s[6]) + s[2] * (s[3] * s[7] - s[4] * s[6])) / 6; }
      const ideal = built.W * built.H * .4 - p.areaMm2 * .4 + (built.W * built.H - (built.W - 20) * (built.H - 20)) * 3.6;
      const pts = p.loops.reduce((a, l) => a + l.length, 0), open = S.openEdges(solid);
      console.log(`${name}${withBase ? '+base' : ''} [${p.kind}]`, `覆蓋 ${(p.areaMm2 / (r.wMm * r.hMm) * 100).toFixed(1)}%`, `輪廓 ${p.loops.length} 點 ${pts} 孤島 ${built.regions.length - 1}`, `三角 ${solid.length / 9}`,
        `未封閉邊 ${open}`, `體積誤差 ${((vol / ideal - 1) * 100).toFixed(2)}%`, `再檢查 細 ${again.nThin} 窄 ${again.nGap} 改動 ${diff}px`, `分色 ${dt} ms 建模 ${tb} ms`);
      assert.equal(open, 0, `${name}：模板要是封閉實體`);
      assert.ok(Math.abs(vol / ideal - 1) < 0.02, `${name}：體積要對得上開口面積`);
      assert.ok(again.nThin + again.nGap === 0, `${name}：不該有低於可印下限的地方`);
      if (out) {
        const rgb = Buffer.alloc(r.W * r.H * 3);
        for (let i = 0; i < r.W * r.H; i++) { const m = p.mask[i]; rgb[i * 3] = m ? 28 : 255; rgb[i * 3 + 1] = m ? 53 : 255; rgb[i * 3 + 2] = m ? 87 : 255; }
        png(`${out}/tone-${name}${withBase ? '-base' + k : ''}.png`, r.W, r.H, rgb);
      }
    });
  }
}
console.log('tone tests passed');
