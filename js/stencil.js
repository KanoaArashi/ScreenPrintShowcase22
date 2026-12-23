/* 模板的立體模型：把輪廓變成封閉實體（STL 和 3D 預覽用同一份），以及 STL、ZIP 檔的寫入。
   座標單位 mm：X 向右、Y 向圖案上緣、Z 向上；原點在模板中心，Z = 0 是貼著被印物的那一面。
   從上方看下去就是印出來的樣子，不需要鏡像。 */
import { area, insidePoly } from './imaging.js';

export const PLATE = {
  layer: 0.2,          // 層高
  thick: 0.4,          // 圖案區厚度（2 層，中間夾網布）
  rimW: 10,            // 邊框寬
  rimH: 4,             // 邊框高（含圖案區厚度）
  marginX: 18,         // 圖案左右到邊框內緣：油墨和刮刀起落的地方
  marginY: 10,         // 圖案上下到邊框內緣
  bedMargin: 3,        // 模板四周到熱床邊緣（貼網布用）
};
export const plateSize = (w, h) => [w + 2 * (PLATE.marginX + PLATE.rimW), h + 2 * (PLATE.marginY + PLATE.rimW)];
export const maxImage = (bedX, bedY) => [bedX - 2 * PLATE.bedMargin - 2 * (PLATE.marginX + PLATE.rimW), bedY - 2 * PLATE.bedMargin - 2 * (PLATE.marginY + PLATE.rimW)];

const rect = (w, h) => [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]];

/* 輪廓 → 塑膠區塊：[{ outer, holes }]。第 0 塊是模板本體（outer = null，之後填外框），其餘是開口裡的孤島。 */
export function plasticRegions(loops, imgW, imgH, seed = 0) {
  // 每個點挪動不到 1 微米：不同開口的邊剛好落在同一條直線上時（例如一排文字的上緣），
  // 三角化會產生沒對齊的邊，實體就有破口；錯開之後就不會。
  let n = seed * 7919;
  const jit = () => { n++; const v = Math.sin(n * 12.9898) * 43758.5453; return (v - Math.floor(v) - 0.5) * 0.0016; };
  const L = loops.map((p) => ({ p: p.map(([x, y]) => [x - imgW / 2 + jit(), imgH / 2 - y + jit()]), ink: area(p) > 0, a: Math.abs(area(p)) }));
  for (const l of L) { let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; for (const [x, y] of l.p) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } l.b = [x0, y0, x1, y1]; }
  const body = { outer: null, holes: [] };
  const islands = new Map();
  L.filter((l) => !l.ink).forEach((l) => islands.set(l, { outer: l.p, holes: [] }));
  for (const l of L) {
    if (!l.ink) continue;
    let host = null;
    islands.forEach((_, q) => {
      if (q.a <= l.a || (host && q.a >= host.a)) return;
      if (l.b[0] < q.b[0] || l.b[1] < q.b[1] || l.b[2] > q.b[2] || l.b[3] > q.b[3]) return;
      if (insidePoly(q.p, l.p[0][0], l.p[0][1])) host = q;
    });
    (host ? islands.get(host) : body).holes.push(l.p);
  }
  return [body, ...islands.values()];
}

function triangulate(THREE, outer, holes) {
  const v = (p) => p.map(([x, y]) => new THREE.Vector2(x, y));
  const all = outer.concat(...holes);
  const tris = THREE.ShapeUtils.triangulateShape(v(outer), holes.map(v));
  // 三角形的繞向整批一致；用總面積決定要不要整批翻面（逐一判斷會把面積為零的三角形翻錯，留下破口）
  let sum = 0;
  for (const [a, b, c] of tris) { const A = all[a], B = all[b], C = all[c]; sum += (B[0] - A[0]) * (C[1] - A[1]) - (C[0] - A[0]) * (B[1] - A[1]); }
  const out = [];
  for (const [a, b, c] of tris) out.push(all[a], sum >= 0 ? all[b] : all[c], sum >= 0 ? all[c] : all[b]);   // 一律逆時針
  return out;
}
const cap = (out, tris, z, up) => { for (let i = 0; i < tris.length; i += 3) { const [a, b, c] = up ? [tris[i], tris[i + 1], tris[i + 2]] : [tris[i], tris[i + 2], tris[i + 1]]; out.push(a[0], a[1], z, b[0], b[1], z, c[0], c[1], z); } };
/* 側壁。solid = 'in'：實體在折線內側（外框、孤島外緣）；'out'：實體在外側（開口） */
function wall(out, loop, z0, z1, solid) {
  const ccw = area(loop) > 0;                                   // 這裡 y 朝上，正面積 = 逆時針
  const p = (solid === 'in') === ccw ? loop : loop.slice().reverse();
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    out.push(a[0], a[1], z0, b[0], b[1], z0, b[0], b[1], z1, a[0], a[1], z0, b[0], b[1], z1, a[0], a[1], z1);
  }
}

/* 給 STL 用的完整實體（mm） */
export function stencilSolid(THREE, regions, W, H) {
  const out = [], R = PLATE;
  const outer = rect(W, H), inner = rect(W - 2 * R.rimW, H - 2 * R.rimW);
  const [body, ...islands] = regions;
  cap(out, triangulate(THREE, outer, body.holes), 0, false);
  cap(out, triangulate(THREE, inner, body.holes), R.thick, true);
  body.holes.forEach((h) => wall(out, h, 0, R.thick, 'out'));
  wall(out, outer, 0, R.rimH, 'in');
  wall(out, inner, R.thick, R.rimH, 'out');
  cap(out, triangulate(THREE, outer, [inner]), R.rimH, true);
  for (const r of islands) {
    const t = triangulate(THREE, r.outer, r.holes);
    cap(out, t, 0, false); cap(out, t, R.thick, true);
    wall(out, r.outer, 0, R.thick, 'in');
    r.holes.forEach((h) => wall(out, h, 0, R.thick, 'out'));
  }
  return new Float32Array(out);
}

/* 給 3D 預覽用：單層塑膠（z 0–1，顯示時再縮放成實際厚度）和邊框 */
export function stencilParts(THREE, regions, W, H) {
  const layer = [], rim = [];
  const outer = rect(W, H), inner = rect(W - 2 * PLATE.rimW, H - 2 * PLATE.rimW);
  regions.forEach((r, i) => {
    const o = i ? r.outer : outer, t = triangulate(THREE, o, r.holes);
    cap(layer, t, 0, false); cap(layer, t, 1, true);
    wall(layer, o, 0, 1, 'in'); r.holes.forEach((h) => wall(layer, h, 0, 1, 'out'));
  });
  const t = triangulate(THREE, outer, [inner]);
  cap(rim, t, 0, false); cap(rim, t, 1, true); wall(rim, outer, 0, 1, 'in'); wall(rim, inner, 0, 1, 'out');
  return { layer: new Float32Array(layer), rim: new Float32Array(rim) };
}

/* 輪廓 → 區塊 + 封閉實體。萬一實體有破口，換一組微小偏移再試。回傳 { regions, tris, open } */
export function buildStencil(THREE, loops, imgW, imgH) {
  const [W, H] = plateSize(imgW, imgH);
  let best = null;
  for (let seed = 0; seed < 4; seed++) {
    const regions = plasticRegions(loops, imgW, imgH, seed), tris = stencilSolid(THREE, regions, W, H), open = openEdges(tris);
    if (!best || open < best.open) best = { regions, tris, open, W, H };
    if (!open) break;
  }
  return best;
}

export function toSTL(tris, name) {
  const n = tris.length / 9, buf = new ArrayBuffer(84 + n * 50), dv = new DataView(buf);
  for (let i = 0; i < Math.min(79, name.length); i++) dv.setUint8(i, name.charCodeAt(i) & 127);
  dv.setUint32(80, n, true);
  for (let i = 0, o = 84; i < n; i++, o += 50) {
    const t = tris.subarray(i * 9, i * 9 + 9);
    const ux = t[3] - t[0], uy = t[4] - t[1], uz = t[5] - t[2], vx = t[6] - t[0], vy = t[7] - t[1], vz = t[8] - t[2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const l = Math.hypot(nx, ny, nz) || 1;
    [nx / l, ny / l, nz / l, ...t].forEach((v, k) => dv.setFloat32(o + k * 4, v, true));
  }
  return new Uint8Array(buf);
}

/* 檢查是不是封閉實體：每一條有向邊都要有剛好一條反向的邊。回傳沒配對的邊數。 */
export function openEdges(tris) {
  const E = new Map(), key = (i) => `${tris[i].toFixed(4)},${tris[i + 1].toFixed(4)},${tris[i + 2].toFixed(4)}`;
  for (let i = 0; i < tris.length; i += 9) {
    const k = [key(i), key(i + 3), key(i + 6)];
    for (let q = 0; q < 3; q++) {
      const a = k[q], b = k[(q + 1) % 3];
      if (a === b) continue;
      const rev = b + '|' + a;
      if (E.get(rev)) { if (E.get(rev) === 1) E.delete(rev); else E.set(rev, E.get(rev) - 1); } else E.set(a + '|' + b, (E.get(a + '|' + b) || 0) + 1);
    }
  }
  let n = 0; E.forEach((v) => { n += v; });
  return n;
}

/* ZIP（不壓縮）：files = [{ name, data: Uint8Array | string }] */
const CRC = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
export function zip(files) {
  const enc = new TextEncoder(), parts = [], dir = [];
  let off = 0;
  for (const f of files) {
    const name = enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    let c = 0xFFFFFFFF;
    for (let i = 0; i < data.length; i++) c = CRC[(c ^ data[i]) & 255] ^ (c >>> 8);
    c = (c ^ 0xFFFFFFFF) >>> 0;
    const head = (sig, extra) => {
      const b = new DataView(new ArrayBuffer(extra ? 46 : 30));
      let o = 0; const u16 = (v) => { b.setUint16(o, v, true); o += 2; }, u32 = (v) => { b.setUint32(o, v, true); o += 4; };
      u32(sig); if (extra) u16(20); u16(20); u16(0x0800); u16(0); u16(0); u16(0x5A21); u32(c); u32(data.length); u32(data.length); u16(name.length); u16(0);
      if (extra) { u16(0); u16(0); u16(0); u32(0); u32(off); }
      return new Uint8Array(b.buffer);
    };
    const local = head(0x04034b50, false), central = head(0x02014b50, true);
    parts.push(local, name, data); dir.push(central, name);
    off += local.length + name.length + data.length;
  }
  const size = dir.reduce((a, b) => a + b.length, 0), e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true); e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...dir, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
