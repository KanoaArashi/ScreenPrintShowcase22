/* 衣服版型：內建的 T 恤輪廓、依尺寸表放縮、以及（檔案後半）上傳的照片／SVG／DXF 解析。
   座標單位 mm：x = 0 是前中心線，y 朝下，y = 0 是輪廓最高點（內建 T 恤是肩頸點）。
   畫面右邊 = 穿的人的左手邊。

   Garment（某一個尺碼的衣服）：
   { kind: 'garment' | 'piece', front: [[x, y], …], back: [[x, y], …] | null,
     chest: 胸寬 mm, chestY: 胸線高度 mm, length: 衣長 mm,
     neck: { half, front, back, rib } | null,          // 領口半寬、前後領深、羅紋寬（只有內建款有）
     photo: { canvas, box: [x0, y0, x1, y1] } | null } // 上傳照片時，拿照片當衣服表面 */
import { insidePoly, background, components, dilate, erode, traceLoops, simplifyLoop, area as polyArea } from './imaging.js';

export function teeOutline(row) {
  const C = row.chest * 10, Lg = row.length * 10, S = row.shoulder * 10, SL = row.sleeve * 10;
  const nw = 0.36 * C, fd = 0.17 * C, bd = 0.045 * C, sd = 0.085 * C, chestY = Math.max(0.46 * C, sd + 0.3 * C);
  const a = 22 * Math.PI / 180, so = 0.36 * C;
  const T = [S / 2 + SL * Math.cos(a), sd + SL * Math.sin(a)], U = [T[0] - so * Math.sin(a), T[1] + so * Math.cos(a)];
  const half = (drop) => {
    const p = [];
    for (let i = 0; i <= 12; i++) { const t = Math.PI / 2 - (i / 12) * Math.PI / 2; p.push([nw / 2 * Math.cos(t), drop * Math.sin(t)]); }   // 領口：中心最低 → 肩頸點
    p.push([S / 2, sd], T, U);
    const arm = [C / 2, chestY], dl = Math.hypot(U[0] - arm[0], U[1] - arm[1]), r = Math.min(35, dl * 0.4);
    const p0 = [arm[0] + (U[0] - arm[0]) * r / dl, arm[1] + (U[1] - arm[1]) * r / dl], p2 = [C / 2, chestY + r];
    for (let i = 0; i <= 6; i++) { const t = i / 6; p.push([(1 - t) ** 2 * p0[0] + 2 * t * (1 - t) * arm[0] + t * t * p2[0], (1 - t) ** 2 * p0[1] + 2 * t * (1 - t) * arm[1] + t * t * p2[1]]); }
    p.push([C / 2, Lg]);
    return p;
  };
  const full = (drop) => { const h = half(drop); return h.concat(h.slice(1).reverse().map(([x, y]) => [-x, y])); };
  return { kind: 'garment', front: full(fd), back: full(bd), chest: C, chestY, length: Lg, neck: { half: nw / 2, front: fd, back: bd, rib: 0.04 * C }, photo: null };
}

export const BUILTIN = { id: 'tee', name: '圓領 T 恤（內建範例）', kind: 'garment', builtin: true };

/* 版型 + 尺寸表的一列 → 那個尺碼的衣服。上傳的版型對應一個基準尺碼，其他尺碼依胸寬、衣長的比例放縮。 */
export function garmentFor(tpl, row, table) {
  if (tpl.builtin) return teeOutline(row);
  const base = table.find((r) => r.id === tpl.baseSize) || row;
  const sx = row.chest / base.chest, sy = row.length / base.length;
  const sc = (p) => p && p.map(([x, y]) => [x * sx, y * sy]);
  return {
    kind: tpl.kind, front: sc(tpl.front), back: sc(tpl.back), chest: tpl.chest * sx, chestY: tpl.chestY * sy, length: tpl.length * sy, neck: null,
    photo: tpl.photo ? { canvas: tpl.photo.canvas, box: [tpl.photo.box[0] * sx, tpl.photo.box[1] * sy, tpl.photo.box[2] * sx, tpl.photo.box[3] * sy] } : null,
  };
}

/* 輪廓在高度 y 的左右範圍（取最外側的兩個交點） */
export function spanAt(poly, y) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if ((a[1] > y) === (b[1] > y)) continue;
    const x = a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]);
    if (x < lo) lo = x; if (x > hi) hi = x;
  }
  return hi > lo ? [lo, hi] : null;
}
/* 中心線上領口的位置（輪廓在 x = cx 這條直線上最高的交點） */
export function collarY(g, side = 'front', cx = 0) {
  if (g.neck) return (side === 'back' ? g.neck.back : g.neck.front) + g.neck.rib;
  const poly = (side === 'back' && g.back) || g.front;
  let top = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if ((a[0] > cx) === (b[0] > cx)) continue;
    top = Math.min(top, a[1] + (b[1] - a[1]) * (cx - a[0]) / (b[0] - a[0]));
  }
  return Number.isFinite(top) ? top : 0;
}
export function bounds(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0, y0, x1, y1];
}
function distToPoly(poly, x, y) {
  let d = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i], dx = b[0] - a[0], dy = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy || 1)));
    d = Math.min(d, Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy));
  }
  return d;
}
/* 圖案方框有沒有整個落在衣服裡，而且離邊緣至少 clear mm。回傳 'ok' | 'near'（太靠邊）| 'out'（超出衣服） */
export function fitCheck(poly, rect, clear) {
  const [x0, y0, x1, y1] = rect;
  let worst = 'ok';
  for (let i = 0; i <= 8; i++) for (const [x, y] of [[x0 + (x1 - x0) * i / 8, y0], [x0 + (x1 - x0) * i / 8, y1], [x0, y0 + (y1 - y0) * i / 8], [x1, y0 + (y1 - y0) * i / 8]]) {
    if (!insidePoly(poly, x, y)) return 'out';
    if (distToPoly(poly, x, y) < clear) worst = 'near';
  }
  return worst;
}

/* ════════ 上傳的版型 ════════
   三種來源最後都變成「裁片清單」：[{ name, pts: [[x, y], …]（mm，y 朝下）, w, h, area }]
   再由使用者選哪一片是前片／後片、要不要轉向或對摺展開，然後用胸寬校正成實際大小。 */

/* 中心線左右最近的兩個交點（有袖子的輪廓，胸線要量的是身片，不含袖子） */
export function spanAround(poly, y, cx = 0) {
  let lo = -Infinity, hi = Infinity, nl = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[j], b = poly[i];
    if ((a[1] > y) === (b[1] > y)) continue;
    const x = a[0] + (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]);
    if (x < cx) { nl++; if (x > lo) lo = x; } else if (x < hi) hi = x;
  }
  return nl % 2 === 1 && Number.isFinite(lo) && Number.isFinite(hi) ? [lo, hi] : null;
}

/* 找胸線：有袖子的輪廓，從上往下掃，寬度突然變窄的地方就是腋下；沒有袖子的裁片，取袖襱結束、寬度到頂的地方。 */
export function detectChest(outline) {
  const [, y0, , y1] = bounds(outline), H = y1 - y0, ws = [];
  for (let k = 0; k <= 240; k++) { const y = y0 + H * (0.05 + 0.6 * k / 240), s = spanAround(outline, y); ws.push([y, s ? s[1] - s[0] : 0]); }
  const maxW = Math.max(...ws.map((w) => w[1]));
  if (!(maxW > 0)) return { y: y0 + H * 0.33, width: bounds(outline)[2] - bounds(outline)[0], sleeves: false };
  let bk = -1, bd = 0;
  for (let k = 3; k < ws.length; k++) { const d = ws[k - 3][1] - ws[k][1]; if (ws[k][1] > 0 && d > bd) { bd = d; bk = k; } }
  let y, sleeves = bd > maxW * 0.15;
  if (sleeves) y = ws[bk][0] + H * 0.035;
  else { const k = ws.findIndex((w) => w[1] >= maxW * 0.995); y = ws[Math.max(0, k)][0] + H * 0.02; }
  const s = spanAround(outline, y);
  return { y, width: s ? s[1] - s[0] : maxW, sleeves };
}

/* 把一堆線段整理成裁片：先把頭尾相接的線段串成封閉輪廓，再去掉落在別的輪廓裡面的（縫份線、口袋位置之類）。 */
function toPieces(paths) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const p of paths) for (const [x, y] of p.pts) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const diag = Math.hypot(x1 - x0, y1 - y0) || 1, tol = diag * 2e-4;
  const loops = [];
  const groups = new Map();
  for (const p of paths) {
    if (p.pts.length < 2) continue;
    const a = p.pts[0], b = p.pts[p.pts.length - 1];
    if (p.closed || (p.pts.length > 3 && Math.hypot(a[0] - b[0], a[1] - b[1]) < tol)) { loops.push({ pts: p.pts, name: p.name }); continue; }
    if (!groups.has(p.grp)) groups.set(p.grp, []);
    groups.get(p.grp).push(p);
  }
  groups.forEach((list) => {
    const cell = tol * 2, key = (x, y) => Math.round(x / cell) + ',' + Math.round(y / cell), ends = new Map();
    const put = (pt, i, e) => { const k = key(pt[0], pt[1]); if (!ends.has(k)) ends.set(k, []); ends.get(k).push([i, e]); };
    list.forEach((p, i) => { put(p.pts[0], i, 0); put(p.pts[p.pts.length - 1], i, 1); });
    const used = new Uint8Array(list.length);
    const near = (pt) => {
      const cx = Math.round(pt[0] / cell), cy = Math.round(pt[1] / cell);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const [i, e] of ends.get((cx + dx) + ',' + (cy + dy)) || []) {
        if (used[i]) continue;
        const q = e ? list[i].pts[list[i].pts.length - 1] : list[i].pts[0];
        if (Math.hypot(q[0] - pt[0], q[1] - pt[1]) <= tol) return [i, e];
      }
      return null;
    };
    list.forEach((p, i) => {
      if (used[i]) return;
      used[i] = 1;
      const pts = p.pts.slice();
      for (;;) {
        const end = pts[pts.length - 1];
        if (pts.length > 2 && Math.hypot(end[0] - pts[0][0], end[1] - pts[0][1]) <= tol) { pts.pop(); loops.push({ pts, name: p.name }); break; }
        const n = near(end);
        if (!n) break;
        used[n[0]] = 1;
        const q = n[1] ? list[n[0]].pts.slice().reverse() : list[n[0]].pts;
        for (let k = 1; k < q.length; k++) pts.push(q[k]);
      }
    });
  });
  const L = loops.map((l) => { const pts = simplifyLoop(l.pts, diag * 1.5e-4), b = bounds(pts); return { name: l.name, pts, area: Math.abs(polyArea(pts)), box: b, w: b[2] - b[0], h: b[3] - b[1] }; })
    .filter((l) => l.pts.length >= 3 && l.area > 0).sort((a, b) => b.area - a.area);
  const out = [];
  for (const l of L) {
    if (l.area < L[0].area * 0.01) break;
    if (out.some((o) => l.box[0] >= o.box[0] && l.box[2] <= o.box[2] && l.box[1] >= o.box[1] && l.box[3] <= o.box[3] && insidePoly(o.pts, l.pts[0][0], l.pts[0][1]))) continue;
    out.push(l);
    if (out.length >= 40) break;
  }
  out.forEach((p, i) => { if (!p.name) p.name = `裁片 ${i + 1}`; });
  return out;
}

/* ── DXF ── */
const DXF_UNITS = { 1: 25.4, 2: 304.8, 4: 1, 5: 10, 6: 1000 };
export function parseDXF(text, unit = 'auto') {
  const lines = text.split(/\r\n|\r|\n/), pairs = [];
  for (let i = 0; i + 1 < lines.length; i += 2) pairs.push([parseInt(lines[i], 10), lines[i + 1].trim()]);
  if (!pairs.some(([c, v]) => c === 0 && /^(LINE|LWPOLYLINE|POLYLINE|ARC|CIRCLE|SPLINE|ELLIPSE|INSERT)$/.test(v))) throw new Error('NO_GEOMETRY');
  let section = 'ENTITIES', ins = 0, cur = null;
  const blocks = new Map(), top = [];
  for (let i = 0; i < pairs.length;) {
    const [code, val] = pairs[i];
    if (code === 0 && val === 'SECTION') { section = pairs[i + 1] ? pairs[i + 1][1] : ''; i += 2; continue; }
    if (code === 0 && val === 'ENDSEC') { section = ''; i++; continue; }
    if (section === 'HEADER' && code === 9 && val === '$INSUNITS' && pairs[i + 1]) ins = parseInt(pairs[i + 1][1], 10) || 0;
    if (code !== 0 || (section !== 'BLOCKS' && section !== 'ENTITIES')) { i++; continue; }
    const e = { type: val, c: [] };
    for (i++; i < pairs.length && pairs[i][0] !== 0; i++) e.c.push(pairs[i]);
    if (e.type === 'BLOCK') { cur = []; blocks.set(get(e, 2), cur); } else if (e.type === 'ENDBLK') cur = null;
    else (section === 'BLOCKS' && cur ? cur : top).push(e);
  }
  function get(e, code, d) { const p = e.c.find((q) => q[0] === code); return p ? p[1] : d; }
  const num = (e, code, d = 0) => { const v = parseFloat(get(e, code)); return Number.isFinite(v) ? v : d; };
  const arc = (cx, cy, r, a0, a1) => { const n = Math.max(3, Math.ceil(Math.abs(a1 - a0) / (Math.PI / 36))), p = []; for (let k = 0; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; p.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]); } return p; };
  const bulged = (v, closed) => {
    const p = [];
    for (let k = 0; k < v.length; k++) {
      const a = v[k], b = v[(k + 1) % v.length];
      p.push([a.x, a.y]);
      if (!a.b || (k === v.length - 1 && !closed)) continue;
      const th = 4 * Math.atan(a.b), d = Math.hypot(b.x - a.x, b.y - a.y), r = d / (2 * Math.sin(th / 2));
      const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2, h = r * Math.cos(th / 2), cx = mx - h * (b.y - a.y) / d, cy = my + h * (b.x - a.x) / d;
      const a0 = Math.atan2(a.y - cy, a.x - cx), seg = arc(cx, cy, Math.abs(r), a0, a0 + th);
      for (let q = 1; q < seg.length - 1; q++) p.push(seg[q]);
    }
    return p;
  };
  const spline = (e) => {
    const fx = e.c.filter((q) => q[0] === 11).map((q) => parseFloat(q[1])), fy = e.c.filter((q) => q[0] === 21).map((q) => parseFloat(q[1]));
    const cx = e.c.filter((q) => q[0] === 10).map((q) => parseFloat(q[1])), cy = e.c.filter((q) => q[0] === 20).map((q) => parseFloat(q[1]));
    const knots = e.c.filter((q) => q[0] === 40).map((q) => parseFloat(q[1])), deg = parseInt(get(e, 71, '3'), 10) || 3;
    if (cx.length > deg && knots.length === cx.length + deg + 1) {
      const p = [], t0 = knots[deg], t1 = knots[cx.length], n = cx.length * 10;
      for (let s = 0; s <= n; s++) {
        const t = Math.min(t0 + (t1 - t0) * s / n, t1 - 1e-9 * (t1 - t0));
        let k = deg; while (k < cx.length - 1 && knots[k + 1] <= t) k++;
        const dx = [], dy = [];
        for (let j = 0; j <= deg; j++) { dx.push(cx[k - deg + j]); dy.push(cy[k - deg + j]); }
        for (let r = 1; r <= deg; r++) for (let j = deg; j >= r; j--) {
          const i0 = k - deg + j, den = knots[i0 + deg - r + 1] - knots[i0], al = den ? (t - knots[i0]) / den : 0;
          dx[j] = (1 - al) * dx[j - 1] + al * dx[j]; dy[j] = (1 - al) * dy[j - 1] + al * dy[j];
        }
        p.push([dx[deg], dy[deg]]);
      }
      return p;
    }
    const X = fx.length > 1 ? fx : cx, Y = fx.length > 1 ? fy : cy, p = [];
    for (let k = 0; k < X.length - 1; k++) {
      const g = (A, i) => A[Math.max(0, Math.min(A.length - 1, i))];
      for (let s = 0; s < 8; s++) { const t = s / 8, t2 = t * t, t3 = t2 * t, f = (A) => 0.5 * (2 * g(A, k) + (g(A, k + 1) - g(A, k - 1)) * t + (2 * g(A, k - 1) - 5 * g(A, k) + 4 * g(A, k + 1) - g(A, k + 2)) * t2 + (3 * g(A, k) - g(A, k - 1) - 3 * g(A, k + 1) + g(A, k + 2)) * t3); p.push([f(X), f(Y)]); }
    }
    if (X.length) p.push([X[X.length - 1], Y[Y.length - 1]]);
    return p;
  };
  const paths = [];
  let grpSeq = 0;
  function emit(list, M, grp, name, depth) {
    const tf = (p) => p.map(([x, y]) => [M[0] * x + M[2] * y + M[4], M[1] * x + M[3] * y + M[5]]);
    for (let i = 0; i < list.length; i++) {
      const e = list[i], layer = get(e, 8, '');
      const add = (pts, closed) => { if (pts.length > 1) paths.push({ pts: tf(pts), closed, grp, name, layer }); };
      if (e.type === 'LINE') add([[num(e, 10), num(e, 20)], [num(e, 11), num(e, 21)]], false);
      else if (e.type === 'LWPOLYLINE') {
        const v = [];
        for (const [c, s] of e.c) { if (c === 10) v.push({ x: parseFloat(s), y: 0, b: 0 }); else if (c === 20 && v.length) v[v.length - 1].y = parseFloat(s); else if (c === 42 && v.length) v[v.length - 1].b = parseFloat(s); }
        const closed = (parseInt(get(e, 70, '0'), 10) & 1) === 1;
        add(bulged(v, closed), closed);
      } else if (e.type === 'POLYLINE') {
        const v = [], closed = (parseInt(get(e, 70, '0'), 10) & 1) === 1;
        for (i++; i < list.length && list[i].type === 'VERTEX'; i++) v.push({ x: num(list[i], 10), y: num(list[i], 20), b: num(list[i], 42) });
        if (i < list.length && list[i].type !== 'SEQEND') i--;
        add(bulged(v, closed), closed);
      } else if (e.type === 'ARC') { let a0 = num(e, 50) * Math.PI / 180, a1 = num(e, 51) * Math.PI / 180; if (a1 <= a0) a1 += 2 * Math.PI; add(arc(num(e, 10), num(e, 20), num(e, 40), a0, a1), false); }
      else if (e.type === 'CIRCLE') add(arc(num(e, 10), num(e, 20), num(e, 40), 0, 2 * Math.PI).slice(0, -1), true);
      else if (e.type === 'ELLIPSE') {
        const mx = num(e, 11), my = num(e, 21), ratio = num(e, 40, 1), a0 = num(e, 41, 0); let a1 = num(e, 42, 2 * Math.PI); if (a1 <= a0) a1 += 2 * Math.PI;
        const n = Math.max(8, Math.ceil((a1 - a0) / (Math.PI / 36))), p = [];
        for (let k = 0; k <= n; k++) { const a = a0 + (a1 - a0) * k / n; p.push([num(e, 10) + mx * Math.cos(a) - my * ratio * Math.sin(a), num(e, 20) + my * Math.cos(a) + mx * ratio * Math.sin(a)]); }
        const full = Math.abs(a1 - a0 - 2 * Math.PI) < 1e-6; add(full ? p.slice(0, -1) : p, full);
      } else if (e.type === 'SPLINE') { const p = spline(e), closed = (parseInt(get(e, 70, '0'), 10) & 1) === 1; add(closed && p.length > 2 ? p.slice(0, -1) : p, closed); }
      else if (e.type === 'INSERT' && depth < 4) {
        const b = blocks.get(get(e, 2));
        if (!b) continue;
        const sx = num(e, 41, 1), sy = num(e, 42, 1), r = num(e, 50) * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), tx = num(e, 10), ty = num(e, 20);
        const m = [c * sx, s * sx, -s * sy, c * sy, tx, ty];
        const N = [M[0] * m[0] + M[2] * m[1], M[1] * m[0] + M[3] * m[1], M[0] * m[2] + M[2] * m[3], M[1] * m[2] + M[3] * m[3], M[0] * m[4] + M[2] * m[5] + M[4], M[1] * m[4] + M[3] * m[5] + M[5]];
        emit(b, N, depth ? grp : ++grpSeq, depth ? name : String(get(e, 2) || ''), depth + 1);
      }
    }
  }
  emit(top, [1, 0, 0, 1, 0, 0], 0, '', 0);
  // 檔案裡只有圖塊定義、沒有放到圖面上時，直接把每個圖塊當成一片
  if (!paths.length) blocks.forEach((b, name) => { if (!/^\*/.test(name)) emit(b, [1, 0, 0, 1, 0, 0], ++grpSeq, String(name), 1); });
  if (!paths.length) throw new Error('NO_GEOMETRY');
  for (const p of paths) for (const q of p.pts) q[1] = -q[1];              // DXF 的 y 朝上
  let pieces = toPieces(paths);
  if (!pieces.length) throw new Error('NO_CLOSED');
  const big = Math.max(pieces[0].w, pieces[0].h);
  const guess = DXF_UNITS[ins] ? null : (big >= 200 ? 'mm' : big >= 35 ? 'cm' : 'in');
  const k = unit === 'mm' ? 1 : unit === 'cm' ? 10 : unit === 'in' ? 25.4 : (DXF_UNITS[ins] || { mm: 1, cm: 10, in: 25.4 }[guess]);
  pieces = pieces.map((p) => scalePiece(p, k));
  return { pieces, unit: unit !== 'auto' ? unit : (DXF_UNITS[ins] ? { 25.4: 'in', 1: 'mm', 10: 'cm' }[k] || 'mm' : guess), fromHeader: unit === 'auto' && !!DXF_UNITS[ins], real: true };
}
function scalePiece(p, k) { const pts = p.pts.map(([x, y]) => [x * k, y * k]), b = bounds(pts); return { name: p.name, pts, area: p.area * k * k, box: b, w: b[2] - b[0], h: b[3] - b[1] }; }

/* ── SVG ── */
const LEN = { mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6, px: 25.4 / 96, '': 25.4 / 96 };
export function flattenPath(d) {
  const tok = d.match(/[a-zA-Z]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || [], subs = [];
  let i = 0, cmd = '', x = 0, y = 0, sx = 0, sy = 0, px = 0, py = 0, cur = null, prev = '';
  const n = () => parseFloat(tok[i++]);
  const more = () => i < tok.length && !/^[a-zA-Z]$/.test(tok[i]);
  const start = () => { cur = { pts: [[x, y]], closed: false }; subs.push(cur); sx = x; sy = y; };
  const to = (nx, ny) => { if (!cur) start(); x = nx; y = ny; cur.pts.push([x, y]); };
  const cubic = (x1, y1, x2, y2, x3, y3) => { const x0 = x, y0 = y; for (let k = 1; k <= 16; k++) { const t = k / 16, u = 1 - t; to(u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3, u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3); } };
  const arcTo = (rx, ry, rot, large, sweep, x2, y2) => {
    const x1 = x, y1 = y; rx = Math.abs(rx); ry = Math.abs(ry);
    if (!rx || !ry || (x1 === x2 && y1 === y2)) return to(x2, y2);
    const ph = rot * Math.PI / 180, c = Math.cos(ph), s = Math.sin(ph), dx = (x1 - x2) / 2, dy = (y1 - y2) / 2, xp = c * dx + s * dy, yp = -s * dx + c * dy;
    const lam = xp * xp / (rx * rx) + yp * yp / (ry * ry); if (lam > 1) { rx *= Math.sqrt(lam); ry *= Math.sqrt(lam); }
    const q = Math.sqrt(Math.max(0, (rx * rx * ry * ry - rx * rx * yp * yp - ry * ry * xp * xp) / (rx * rx * yp * yp + ry * ry * xp * xp))) * (large === sweep ? -1 : 1);
    const cxp = q * rx * yp / ry, cyp = -q * ry * xp / rx, cx = c * cxp - s * cyp + (x1 + x2) / 2, cy = s * cxp + c * cyp + (y1 + y2) / 2;
    const a0 = Math.atan2((yp - cyp) / ry, (xp - cxp) / rx); let da = Math.atan2((-yp - cyp) / ry, (-xp - cxp) / rx) - a0;
    if (sweep && da < 0) da += 2 * Math.PI; if (!sweep && da > 0) da -= 2 * Math.PI;
    const m = Math.max(2, Math.ceil(Math.abs(da) / (Math.PI / 36)));
    for (let k = 1; k <= m; k++) { const a = a0 + da * k / m; to(cx + rx * Math.cos(a) * c - ry * Math.sin(a) * s, cy + rx * Math.cos(a) * s + ry * Math.sin(a) * c); }
  };
  while (i < tok.length) {
    if (/^[a-zA-Z]$/.test(tok[i])) cmd = tok[i++]; else if (cmd === 'M') cmd = 'L'; else if (cmd === 'm') cmd = 'l';
    const rel = cmd === cmd.toLowerCase(), C = cmd.toUpperCase(), ox = rel ? x : 0, oy = rel ? y : 0;
    if (C === 'Z') { if (cur) cur.closed = true; x = sx; y = sy; cur = null; prev = C; continue; }
    if (!more()) { if (i < tok.length && !/^[a-zA-Z]$/.test(tok[i])) i++; continue; }
    if (C === 'M') { x = ox + n(); y = oy + n(); start(); }
    else if (C === 'L') to(ox + n(), oy + n());
    else if (C === 'H') to(ox + n(), y);
    else if (C === 'V') to(x, oy + n());
    else if (C === 'C') { const a = [n(), n(), n(), n(), n(), n()]; px = ox + a[2]; py = oy + a[3]; cubic(ox + a[0], oy + a[1], px, py, ox + a[4], oy + a[5]); }
    else if (C === 'S') { const a = [n(), n(), n(), n()], rx = /[CS]/.test(prev) ? 2 * x - px : x, ry = /[CS]/.test(prev) ? 2 * y - py : y; px = ox + a[0]; py = oy + a[1]; cubic(rx, ry, px, py, ox + a[2], oy + a[3]); }
    else if (C === 'Q') { const a = [n(), n(), n(), n()], x0 = x, y0 = y; px = ox + a[0]; py = oy + a[1]; cubic(x0 + (px - x0) * 2 / 3, y0 + (py - y0) * 2 / 3, ox + a[2] + (px - ox - a[2]) * 2 / 3, oy + a[3] + (py - oy - a[3]) * 2 / 3, ox + a[2], oy + a[3]); }
    else if (C === 'T') { const a = [n(), n()], x0 = x, y0 = y; px = /[QT]/.test(prev) ? 2 * x - px : x; py = /[QT]/.test(prev) ? 2 * y - py : y; cubic(x0 + (px - x0) * 2 / 3, y0 + (py - y0) * 2 / 3, ox + a[0] + (px - ox - a[0]) * 2 / 3, oy + a[1] + (py - oy - a[1]) * 2 / 3, ox + a[0], oy + a[1]); }
    else if (C === 'A') { const a = [n(), n(), n(), n(), n(), n(), n()]; arcTo(a[0], a[1], a[2], !!a[3], !!a[4], ox + a[5], oy + a[6]); }
    else i++;
    prev = C;
  }
  return subs.filter((s) => s.pts.length > 1);
}
/* 只讀幾何形狀；樣式、腳本、外部連結一律不碰。 */
export function parseSVG(text) {
  const doc = new DOMParser().parseFromString(text, 'image/svg+xml'), root = doc.documentElement;
  if (!root || root.localName !== 'svg' || doc.querySelector('parsererror')) throw new Error('NOT_SVG');
  const NS = 'http://www.w3.org/2000/svg', host = document.createElementNS(NS, 'svg');
  host.setAttribute('style', 'position:absolute;left:-9999px;top:0;width:8px;height:8px;visibility:hidden');
  host.setAttribute('aria-hidden', 'true');
  const paths = [], SKIP = /^(defs|symbol|clipPath|mask|pattern|marker|style|script|foreignObject|text|image|use)$/;
  const f = (el, a, d = 0) => { const v = parseFloat(el.getAttribute(a)); return Number.isFinite(v) ? v : d; };
  const leaves = [];
  (function walk(src, dst) {
    for (const ch of src.children) {
      const tag = ch.localName;
      if (SKIP.test(tag)) continue;
      const g = document.createElementNS(NS, 'g'), t = ch.getAttribute('transform');
      if (t && /^[\w\s(),.+\-eE]*$/.test(t)) g.setAttribute('transform', t);
      dst.appendChild(g);
      if (tag === 'g' || tag === 'svg' || tag === 'a' || tag === 'switch') walk(ch, g); else leaves.push([ch, g]);
    }
  })(root, host);
  document.body.appendChild(host);
  try {
    let grp = 0;
    for (const [el, g] of leaves) {
      const tag = el.localName, m = g.getCTM() || { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }, name = (el.getAttribute('id') || '').slice(0, 40);
      const add = (pts, closed) => paths.push({ pts: pts.map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]), closed, grp, name });
      grp++;
      if (tag === 'path') flattenPath(el.getAttribute('d') || '').forEach((s) => add(s.pts, s.closed));
      else if (tag === 'polygon' || tag === 'polyline') { const v = (el.getAttribute('points') || '').match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) || [], p = []; for (let k = 0; k + 1 < v.length; k += 2) p.push([+v[k], +v[k + 1]]); if (p.length > 1) add(p, tag === 'polygon'); }
      else if (tag === 'rect') { const x = f(el, 'x'), y = f(el, 'y'), w = f(el, 'width'), h = f(el, 'height'); if (w > 0 && h > 0) add([[x, y], [x + w, y], [x + w, y + h], [x, y + h]], true); }
      else if (tag === 'circle' || tag === 'ellipse') { const rx = f(el, tag === 'circle' ? 'r' : 'rx'), ry = f(el, tag === 'circle' ? 'r' : 'ry'), p = []; for (let k = 0; k < 72; k++) p.push([f(el, 'cx') + rx * Math.cos(k * Math.PI / 36), f(el, 'cy') + ry * Math.sin(k * Math.PI / 36)]); if (rx > 0 && ry > 0) add(p, true); }
      else if (tag === 'line') add([[f(el, 'x1'), f(el, 'y1')], [f(el, 'x2'), f(el, 'y2')]], false);
    }
  } finally { host.remove(); }
  if (!paths.length) throw new Error('NO_GEOMETRY');
  // 實際單位：width 有寫 mm／cm／in 才算可信；只有像素就用 96 dpi 換算，之後請使用者用胸寬校正
  const wAttr = /^\s*([\d.]+)\s*([a-z%]*)\s*$/i.exec(root.getAttribute('width') || ''), vb = (root.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  const u = wAttr ? wAttr[2].toLowerCase() : '', real = !!wAttr && ['mm', 'cm', 'in', 'pt', 'pc'].includes(u);
  const k = wAttr && vb.length === 4 && vb[2] > 0 && LEN[u] ? parseFloat(wAttr[1]) * LEN[u] / vb[2] : LEN.px;
  const pieces = toPieces(paths).map((p) => scalePiece(p, k));
  if (!pieces.length) throw new Error('NO_CLOSED');
  return { pieces, real, unit: real ? u : 'px' };
}

/* ── 平拍照片 → 輪廓 ── */
const DISC = (r) => { const k = []; for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) if (x * x + y * y <= r * r + 1) k.push([x, y]); return k; };
export function photoOutline(rgba, W, H, tol = 18) {
  const bg = background(rgba, W, H, { on: true, tol, inner: false });
  // 四周補一圈背景，衣服碰到照片邊緣時也能描出封閉的輪廓
  const P = 6, w = W + 2 * P, h = H + 2 * P;
  let fg = new Uint8Array(w * h);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) fg[(y + P) * w + x + P] = bg[y * W + x] ? 0 : 1;
  const k = DISC(2);
  fg = dilate(erode(fg, w, h, k), w, h, k);                               // 去掉背景上的雜點
  let best = null;
  components(fg, w, h, 8, (px) => { if (!best || px.length > best.length) best = px; });
  if (!best || best.length < W * H * 0.02) throw new Error('NO_GARMENT');
  const body = new Uint8Array(w * h);
  for (const i of best) body[i] = 1;
  // 補洞：從外面淹不到的地方都算衣服（圖案、陰影造成的破洞）
  const out = new Uint8Array(w * h), stack = [0];
  out[0] = 1;
  while (stack.length) { const i = stack.pop(), x = i % w; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < w * h && !out[j] && !body[j]) { out[j] = 1; stack.push(j); } }
  const solid = new Uint8Array(w * h);
  for (let i = 0; i < solid.length; i++) solid[i] = out[i] ? 0 : 1;
  const k3 = DISC(3), smooth = erode(dilate(solid, w, h, k3), w, h, k3);
  const loops = traceLoops(smooth, w, h, 1, P, 0.9).sort((a, b) => polyArea(b) - polyArea(a));
  if (!loops.length || polyArea(loops[0]) <= 0) throw new Error('NO_GARMENT');
  const mask = new Uint8Array(W * H);
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (smooth[(y + P) * w + x + P]) { const i = y * W + x; mask[i] = 1; r += rgba[i * 4]; g += rgba[i * 4 + 1]; b += rgba[i * 4 + 2]; n++; }
  return { pts: loops[0], mask, share: n / (W * H), color: [r / n, g / n, b / n], touches: bounds(loops[0]).some((v, i) => (i < 2 ? v < 1.5 : v > (i === 2 ? W : H) - 1.5)) };
}

/* ── 轉向、對摺展開、置中 ── */
/* 對摺邊：裁片最左或最右如果是一條又長又直的直線，多半是「對摺裁」的半片 */
export function foldSide(pts) {
  const [x0, y0, x1, y1] = bounds(pts), tol = (x1 - x0) * 0.006, H = y1 - y0;
  let l = 0, r = 0;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const a = pts[j], b = pts[i], len = Math.abs(b[1] - a[1]);
    if (Math.abs(a[0] - x0) < tol && Math.abs(b[0] - x0) < tol) l += len;
    if (Math.abs(a[0] - x1) < tol && Math.abs(b[0] - x1) < tol) r += len;
  }
  return Math.max(l, r) < H * 0.45 ? null : (l >= r ? 'left' : 'right');
}
/* opt: { rot: 0–3（順時針轉幾個 90°）, flip: 上下顛倒, mirror: 'left' | 'right' | null（沿哪一邊對摺展開） }
   回傳置中的輪廓：x = 0 在左右中央（或對摺線），y = 0 在最高點。 */
export function orientPiece(pts, { rot = 0, flip = false, mirror = null } = {}) {
  let p = pts.map(([x, y]) => [x, y]);
  for (let k = 0; k < ((rot % 4) + 4) % 4; k++) p = p.map(([x, y]) => [-y, x]);
  if (flip) p = p.map(([x, y]) => [-x, -y]);
  let [x0, y0, x1] = bounds(p), cx = (x0 + x1) / 2;
  if (mirror) {
    const fx = mirror === 'left' ? x0 : x1, tol = (x1 - x0) * 0.006, on = p.map((q) => Math.abs(q[0] - fx) < tol);
    // 找出貼著對摺線、縱向跨距最大的那一段邊，從它的兩端把輪廓剪開
    let bi = -1, bl = 0;
    for (let i = 0; i < p.length; i++) { const j = (i + 1) % p.length; if (on[i] && on[j] && Math.abs(p[j][1] - p[i][1]) > bl) { bl = Math.abs(p[j][1] - p[i][1]); bi = i; } }
    if (bi >= 0) {
      let s = (bi + 1) % p.length, e = bi;
      while (on[(s + 1) % p.length] && s !== e) s = (s + 1) % p.length;      // 對摺線上連續的點只留最外面的
      while (on[(e - 1 + p.length) % p.length] && e !== s) e = (e - 1 + p.length) % p.length;
      const chain = [];
      for (let i = s; ; i = (i + 1) % p.length) { chain.push(p[i]); if (i === e) break; }
      chain[0] = [fx, chain[0][1]]; chain[chain.length - 1] = [fx, chain[chain.length - 1][1]];
      p = chain.concat(chain.slice(1, -1).reverse().map(([x, y]) => [2 * fx - x, y]));
      cx = fx;
    }
  }
  return p.map(([x, y]) => [x - cx, y - y0]);
}

/* 校正成實際大小，組成版型。outline：orientPiece 的結果（任意單位）；chestY：胸線高度（同單位）；chestMM：實際胸寬 */
export function makeTemplate({ id, name, kind, source, baseSize, front, back = null, chestY, chestMM, photo = null, fabric = null }) {
  const s0 = spanAround(front, chestY), w0 = s0 ? s0[1] - s0[0] : bounds(front)[2] - bounds(front)[0], k = chestMM / w0;
  const sc = (p) => p && p.map(([x, y]) => [Math.round(x * k * 10) / 10, Math.round(y * k * 10) / 10]);
  const f = sc(front), bb = bounds(f);
  // 後片另外給的時候，寬度對齊前片的胸寬（兩片本來就要縫在一起）
  let b = null;
  if (back) { const d = detectChest(back), kb = chestMM / d.width; b = back.map(([x, y]) => [Math.round(x * kb * 10) / 10, Math.round(y * kb * 10) / 10]); }
  return { id, name, kind, source, baseSize, front: f, back: b, chest: chestMM, chestY: chestY * k, length: bb[3] - bb[1], photo: photo ? { canvas: photo.canvas, box: photo.box.map((v) => v * k) } : null, fabric };
}
