// 版型解析測試（DXF 與路徑攤平是純文字運算，可以在 Node 裡跑）：node tools/test-pattern.mjs
import assert from 'node:assert/strict';
import * as P from '../js/pattern.js';
import { SIZE_TABLE } from '../js/config.js';
import { area } from '../js/imaging.js';

// 1. 內建 T 恤的胸線
const M = P.teeOutline(SIZE_TABLE[1]), d = P.detectChest(M.front);
console.log('tee M chest', d.width.toFixed(1), 'at', d.y.toFixed(0), 'sleeves', d.sleeves, '(expect 510 near', M.chestY.toFixed(0) + ')');
assert.ok(d.sleeves && Math.abs(d.width - 510) < 3);

// 2. DXF：半片前片（對摺），用 LINE + ARC + LWPOLYLINE(bulge) 組成，單位 cm，沒有寫單位
const half = [[0, 0], [25.5, 0], [25.5, 50], [23, 62], [9, 72], [0, 64]];   // y 朝上：下擺在 y=0，肩在上面；x=0 是對摺線
let dxf = '0\nSECTION\n2\nENTITIES\n';
for (let i = 0; i < half.length - 1; i++) dxf += `0\nLINE\n8\n1\n10\n${half[i][0]}\n20\n${half[i][1]}\n11\n${half[i + 1][0]}\n21\n${half[i + 1][1]}\n`;
dxf += `0\nLINE\n8\n1\n10\n0\n20\n64\n11\n0\n21\n0\n`;
dxf += '0\nCIRCLE\n8\n1\n10\n12\n20\n30\n40\n1\n';          // 裁片裡面的小圓（應該被忽略）
dxf += '0\nLWPOLYLINE\n8\n1\n90\n4\n70\n1\n10\n40\n20\n0\n42\n0.4\n10\n60\n20\n0\n10\n60\n20\n20\n10\n40\n20\n20\n';   // 另一片，含圓弧
dxf += '0\nENDSEC\n0\nEOF\n';
const r = P.parseDXF(dxf);
console.log('dxf unit', r.unit, 'pieces', r.pieces.map((p) => `${p.name} ${p.w.toFixed(0)}×${p.h.toFixed(0)} mm ${p.pts.length}pts`).join(' | '));
assert.equal(r.unit, 'cm'); assert.equal(r.pieces.length, 2);
assert.ok(Math.abs(r.pieces[0].w - 255) < 0.5 && Math.abs(r.pieces[0].h - 720) < 0.5);
const fold = P.foldSide(r.pieces[0].pts);
const full = P.orientPiece(r.pieces[0].pts, { mirror: fold });
const b = P.bounds(full), dc = P.detectChest(full);
console.log('fold', fold, 'unfolded', (b[2] - b[0]).toFixed(0), '×', (b[3] - b[1]).toFixed(0), 'pts', full.length, 'area ratio', (Math.abs(area(full)) / r.pieces[0].area).toFixed(3), 'chest', dc.width.toFixed(0), 'at', dc.y.toFixed(0), 'sleeves', dc.sleeves);
assert.equal(fold, 'left'); assert.ok(Math.abs(b[2] - b[0] - 510) < 1); assert.ok(Math.abs(Math.abs(area(full)) / r.pieces[0].area - 2) < 0.01);
assert.ok(!dc.sleeves && Math.abs(dc.width - 510) < 2);
const tpl = P.makeTemplate({ id: 't1', name: '測試前片', kind: 'piece', source: 'dxf', baseSize: 'M', front: full, chestY: dc.y, chestMM: 510 });
const g = P.garmentFor(tpl, SIZE_TABLE[3], SIZE_TABLE);
console.log('template length', tpl.length.toFixed(0), '→ XL chest', g.chest.toFixed(0), 'length', g.length.toFixed(0), 'collarY', P.collarY(g).toFixed(0));
assert.ok(Math.abs(g.chest - 610) < 1);

// 3. DXF：AAMA 式（裁片放在 BLOCK 裡，用 POLYLINE/VERTEX，再 INSERT），單位寫在檔頭（英吋）
let d2 = '0\nSECTION\n2\nHEADER\n9\n$INSUNITS\n70\n1\n0\nENDSEC\n0\nSECTION\n2\nBLOCKS\n0\nBLOCK\n2\nFRONT\n0\nPOLYLINE\n8\n1\n70\n1\n';
for (const [x, y] of [[0, 0], [20, 0], [20, 28], [0, 28]]) d2 += `0\nVERTEX\n8\n1\n10\n${x}\n20\n${y}\n`;
d2 += '0\nSEQEND\n0\nPOLYLINE\n8\n14\n70\n1\n';
for (const [x, y] of [[0.4, 0.4], [19.6, 0.4], [19.6, 27.6], [0.4, 27.6]]) d2 += `0\nVERTEX\n8\n14\n10\n${x}\n20\n${y}\n`;
d2 += '0\nSEQEND\n0\nENDBLK\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n0\nINSERT\n2\nFRONT\n10\n5\n20\n5\n50\n90\n0\nENDSEC\n0\nEOF\n';
const r2 = P.parseDXF(d2);
console.log('aama unit', r2.unit, r2.fromHeader, r2.pieces.map((p) => `${p.name} ${p.w.toFixed(0)}×${p.h.toFixed(0)}`).join(' | '));
assert.equal(r2.pieces.length, 1); assert.equal(r2.pieces[0].name, 'FRONT');
assert.ok(Math.abs(r2.pieces[0].w - 28 * 25.4) < 0.5 && Math.abs(r2.pieces[0].h - 20 * 25.4) < 0.5);   // 轉了 90°
const rot = P.orientPiece(r2.pieces[0].pts, { rot: 1 }), rb = P.bounds(rot);
assert.ok(Math.abs(rb[2] - rb[0] - 508) < 0.5);

// 4. SVG 路徑攤平
const subs = P.flattenPath('M10 10 h80 v80 h-80 z m20 20 c0 -20 40 -20 40 0 a20 20 0 0 1 -40 0 z M0 0 L5 5');
console.log('path subs', subs.map((s) => `${s.pts.length}${s.closed ? 'c' : 'o'}`).join(' '));
assert.equal(subs.length, 3); assert.ok(subs[0].closed && subs[1].closed && !subs[2].closed);
const last = subs[1].pts[subs[1].pts.length - 1]; assert.ok(Math.abs(last[0] - 30) < 1e-6 && Math.abs(last[1] - 30) < 1e-6);
console.log('pattern tests passed');
