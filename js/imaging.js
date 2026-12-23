/* 影像核心：去背、減色、依實際尺寸做可印性檢查、疊印與白底、輪廓追蹤。
   全部是純函式，不碰 DOM，所以可以放在背景執行緒（worker.js）或 Node 裡測試。

   名詞：mask（遮罩）= Uint8Array，1 = 這裡印上油墨（模板開口），0 = 模板塑膠。
   解析度固定 5 px/mm：最窄開口 1.0 mm = 5 px、最窄擋墨線 0.8 mm = 4 px。 */

export const PX_PER_MM = 5;
export const MIN_INK_MM = 1.0;
export const MIN_GAP_MM = 0.8;
export const PAD = 12;                 // 遮罩四周多留的空白（px），形態學運算才不會碰到邊界

/* ── 形狀核（以 [dx, dy] 列表表示） ── */
function boxKernel(lo, hi, dropCorners) {
  const k = [];
  for (let y = lo; y <= hi; y++) for (let x = lo; x <= hi; x++) {
    if (dropCorners && (x === lo || x === hi) && (y === lo || y === hi)) continue;
    k.push([x, y]);
  }
  return k;
}
const K_INK = boxKernel(-2, 2, true);        // 5 px 圓角：最窄開口
const K_GAP = boxKernel(-1, 2, true);        // 4 px 圓角：最窄擋墨線
const K_CROSS = [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]];
const K_WIDE = boxKernel(-4, 4, true);       // 9 px：判斷「夠粗」的區域（白底內縮用）
const flip = (k) => k.map(([x, y]) => [-x, -y]);

export function dilate(m, W, H, kernel) {
  const out = m.slice();
  const off = kernel.map(([x, y]) => y * W + x);
  let r = 0;
  for (const [x, y] of kernel) r = Math.max(r, Math.abs(x), Math.abs(y));
  for (let y = r; y < H - r; y++) for (let x = r, i = y * W + r; x < W - r; x++, i++) {
    if (!m[i]) continue;
    if (m[i - 1] && m[i + 1] && m[i - W] && m[i + W]) continue;      // 內部的點不用蓋章
    for (let k = 0; k < off.length; k++) out[i + off[k]] = 1;
  }
  return out;
}
export function invert(m) { const o = new Uint8Array(m.length); for (let i = 0; i < m.length; i++) o[i] = m[i] ? 0 : 1; return o; }
export function erode(m, W, H, kernel) { return invert(dilate(invert(m), W, H, flip(kernel))); }
export function open(m, W, H, k) { return dilate(erode(m, W, H, k), W, H, k); }
export function close(m, W, H, k) { return erode(dilate(m, W, H, k), W, H, k); }
function minus(a, b) { const o = new Uint8Array(a.length); for (let i = 0; i < a.length; i++) o[i] = a[i] && !b[i] ? 1 : 0; return o; }
function orInto(a, b) { for (let i = 0; i < a.length; i++) if (b[i]) a[i] = 1; return a; }
export function count(m) { let n = 0; for (let i = 0; i < m.length; i++) n += m[i] ? 1 : 0; return n; }

/* 連通區塊：對每一塊呼叫 fn(像素索引陣列)。conn = 4 或 8。 */
export function components(m, W, H, conn, fn) {
  const seen = new Uint8Array(m.length);
  const stack = [];
  for (let s = 0; s < m.length; s++) {
    if (!m[s] || seen[s]) continue;
    const px = [];
    seen[s] = 1; stack.push(s);
    while (stack.length) {
      const i = stack.pop();
      px.push(i);
      const x = i % W, y = (i / W) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if ((!dx && !dy) || (conn === 4 && dx && dy)) continue;
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
        const j = ny * W + nx;
        if (m[j] && !seen[j]) { seen[j] = 1; stack.push(j); }
      }
    }
    fn(px);
  }
}
/* 只留下面積 ≥ minPx 的區塊，回傳 { mask, n, long, nLong }。
   long：長度 ≥ LONG px 的那些。尖角的尖端一定會比最小寬度細，那種短短的不算「太細的線」，只默默修圓。 */
const LONG = 15;
function bigParts(m, W, H, minPx, conn = 8) {
  const out = new Uint8Array(m.length), long = new Uint8Array(m.length);
  let n = 0, nLong = 0;
  components(m, W, H, conn, (px) => {
    if (px.length < minPx) return;
    n++;
    let x0 = W, x1 = 0, y0 = H, y1 = 0;
    for (const i of px) { out[i] = 1; const x = i % W, y = (i / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (Math.max(x1 - x0, y1 - y0) + 1 >= LONG) { nLong++; for (const i of px) long[i] = 1; }
  });
  return { mask: out, n, long, nLong };
}

/* 中軸：到邊界距離的局部最大處。把細線加粗時從中軸往外長，粗細才會一致。 */
function medial(m, W, H) {
  const D = new Uint16Array(m.length);
  for (let i = 0; i < m.length; i++) D[i] = m[i] ? 60000 : 0;
  for (let y = 1; y < H - 1; y++) for (let x = 1, i = y * W + 1; x < W - 1; x++, i++) if (D[i]) D[i] = Math.min(D[i], D[i - 1] + 3, D[i - W] + 3, D[i - W - 1] + 4, D[i - W + 1] + 4);
  for (let y = H - 2; y > 0; y--) for (let x = W - 2, i = y * W + x; x > 0; x--, i--) if (D[i]) D[i] = Math.min(D[i], D[i + 1] + 3, D[i + W] + 3, D[i + W + 1] + 4, D[i + W - 1] + 4);
  const o = new Uint8Array(m.length);
  for (let y = 1; y < H - 1; y++) for (let x = 1, i = y * W + 1; x < W - 1; x++, i++) {
    if (D[i] && D[i] >= D[i - 1] && D[i] >= D[i + 1] && D[i] >= D[i - W] && D[i] >= D[i + W]) o[i] = 1;
  }
  return o;
}

/* ── 顏色 ── */
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const c = i / 255; LIN[i] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }
const fLab = (t) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
export function rgb2lab(r, g, b) {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const x = fLab((0.4124 * R + 0.3576 * G + 0.1805 * B) / 0.95047), y = fLab(0.2126 * R + 0.7152 * G + 0.0722 * B), z = fLab((0.0193 * R + 0.1192 * G + 0.9505 * B) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
export const hexRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
export const rgbHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');
export const lightness = (hex) => rgb2lab(...hexRgb(hex))[0];

function labPlanes(rgba, n) {
  const L = new Float32Array(n), A = new Float32Array(n), B = new Float32Array(n);
  let pr = -1, pg = -1, pb = -1, pl = [0, 0, 0];
  for (let i = 0, j = 0; i < n; i++, j += 4) {
    const r = rgba[j], g = rgba[j + 1], b = rgba[j + 2];
    if (r !== pr || g !== pg || b !== pb) { pl = rgb2lab(r, g, b); pr = r; pg = g; pb = b; }
    L[i] = pl[0]; A[i] = pl[1]; B[i] = pl[2];
  }
  return [L, A, B];
}

/* 外框最常見的顏色（背景色的估計） */
function borderColor(L, A, B, rgba, W, H) {
  const bins = new Map();
  const add = (i) => {
    if (rgba[i * 4 + 3] < 128) return;
    const key = `${Math.round(L[i] / 6)},${Math.round(A[i] / 6)},${Math.round(B[i] / 6)}`;
    const b = bins.get(key) || [0, 0, 0, 0];
    b[0]++; b[1] += L[i]; b[2] += A[i]; b[3] += B[i];
    bins.set(key, b);
  };
  for (let x = 0; x < W; x++) { add(x); add((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { add(y * W); add(y * W + W - 1); }
  let best = null;
  bins.forEach((b) => { if (!best || b[0] > best[0]) best = b; });
  return best ? { lab: [best[1] / best[0], best[2] / best[0], best[3] / best[0]], share: best[0] / (2 * (W + H)) } : null;
}

/* 去背：從四邊往內淹，和背景色相近的都算背景。inner = true 時連圖案內部同色的區域一起去除。 */
export function background(rgba, W, H, { on = true, tol = 14, inner = false } = {}, planes) {
  const n = W * H, out = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (rgba[i * 4 + 3] < 128) out[i] = 1;
  if (!on) return out;
  const [L, A, B] = planes || labPlanes(rgba, n);
  const bc = borderColor(L, A, B, rgba, W, H);
  if (!bc) return out;
  const near = (i) => { const d0 = L[i] - bc.lab[0], d1 = A[i] - bc.lab[1], d2 = B[i] - bc.lab[2]; return d0 * d0 + d1 * d1 + d2 * d2 < tol * tol; };
  if (inner) { for (let i = 0; i < n; i++) if (near(i)) out[i] = 1; return out; }
  const stack = [], seen = new Uint8Array(n);
  const push = (i) => { if (!seen[i] && (out[i] || near(i))) { seen[i] = 1; stack.push(i); } };
  for (let x = 0; x < W; x++) { push(x); push((H - 1) * W + x); }
  for (let y = 0; y < H; y++) { push(y * W); push(y * W + W - 1); }
  while (stack.length) {
    const i = stack.pop(), x = i % W;
    out[i] = 1;
    if (x > 0) push(i - 1);
    if (x < W - 1) push(i + 1);
    if (i >= W) push(i - W);
    if (i < n - W) push(i + W);
  }
  return out;
}

/* 分析圖稿：去背 → 減到 k 色 → 每個像素一個色號（255 = 不印）。
   回傳 { labels, palette: [{ hex, lab, share }], bbox: [x0, y0, x1, y1], w, h, bgFound } */
export function analyze({ rgba, w, h, k = 3, bg = {} }) {
  const n = w * h;
  const planes = labPlanes(rgba, n);
  const [L, A, B] = planes;
  const none = background(rgba, w, h, bg, planes);

  // 色彩直方圖（只取平坦的像素，避開反鋸齒邊緣），再對格子做 k-means；結果固定，不靠亂數
  const hist = (flatOnly) => {
    const bins = new Map();
    let total = 0;
    for (let y = 0; y < h - 1; y++) for (let x = 0, i = y * w; x < w - 1; x++, i++) {
      if (none[i]) continue;
      if (flatOnly && (Math.abs(L[i] - L[i + 1]) + Math.abs(L[i] - L[i + w]) + Math.abs(A[i] - A[i + 1]) + Math.abs(A[i] - A[i + w]) > 9)) continue;
      const key = (Math.round(L[i] / 4) << 16) ^ ((Math.round(A[i] / 5) + 64) << 8) ^ (Math.round(B[i] / 5) + 64);
      let b = bins.get(key);
      if (!b) bins.set(key, b = [0, 0, 0, 0]);
      b[0]++; b[1] += L[i]; b[2] += A[i]; b[3] += B[i]; total++;
    }
    return { total, list: [...bins.values()].map((b) => ({ n: b[0], c: [b[1] / b[0], b[2] / b[0], b[3] / b[0]] })) };
  };
  let H = hist(true);
  if (H.total < 400) H = hist(false);
  const d2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
  let centers = [];
  if (H.list.length) {
    centers.push(H.list.reduce((a, b) => (b.n > a.n ? b : a)).c.slice());
    while (centers.length < k) {
      let best = null, bs = 0;
      for (const b of H.list) { let m = Infinity; for (const c of centers) m = Math.min(m, d2(b.c, c)); const s = m * Math.sqrt(b.n); if (m > 64 && s > bs) { bs = s; best = b; } }
      if (!best) break;
      centers.push(best.c.slice());
    }
    for (let it = 0; it < 14; it++) {
      const acc = centers.map(() => [0, 0, 0, 0]);
      for (const b of H.list) { let bi = 0, bd = Infinity; centers.forEach((c, i) => { const d = d2(b.c, c); if (d < bd) { bd = d; bi = i; } }); const a = acc[bi]; a[0] += b.n; for (let q = 0; q < 3; q++) a[q + 1] += b.c[q] * b.n; }
      centers = centers.map((c, i) => (acc[i][0] ? [acc[i][1] / acc[i][0], acc[i][2] / acc[i][0], acc[i][3] / acc[i][0]] : c));
    }
  }
  const K = centers.length;

  // 每個像素歸到最近的顏色；離每個顏色都遠的（邊緣混色）先不決定
  const labels = new Uint8Array(n).fill(255);
  const unsure = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (none[i]) continue;
    let bi = 0, b1 = Infinity, b2 = Infinity;
    for (let c = 0; c < K; c++) { const q = centers[c], d = (L[i] - q[0]) ** 2 + (A[i] - q[1]) ** 2 + (B[i] - q[2]) ** 2; if (d < b1) { b2 = b1; b1 = d; bi = c; } else if (d < b2) b2 = d; }
    labels[i] = bi;
    if (b1 > 300 && b2 < b1 * 3) unsure[i] = 1;
  }
  // 夾在兩種不同顏色之間、只有 1–2 px 寬的「第三色」是反鋸齒造成的，也不決定
  const R = 2;
  for (let y = R; y < h - R; y++) for (let x = R, i = y * w + R; x < w - R; x++, i++) {
    const c = labels[i];
    if (c === 255) continue;
    for (const s of [1, w, w + 1, w - 1]) {
      const a = labels[i - s] !== c ? labels[i - s] : labels[i - 2 * s], b = labels[i + s] !== c ? labels[i + s] : labels[i + 2 * s];
      if (a !== c && b !== c && a !== b) { unsure[i] = 1; break; }
    }
  }
  // 混色像素佔多少：比例高代表原圖是照片或有漸層，不是實色塊
  let nUnsure = 0, nAll = 0;
  for (let i = 0; i < n; i++) { if (!none[i]) { nAll++; nUnsure += unsure[i]; } }
  // 沒決定的像素由旁邊已決定的往內填；去背邊緣的那一圈也算，才不會留下背景色的白邊
  let front = [];
  const isEdge = (i, x) => (x > 0 && !unsure[i - 1]) || (x < w - 1 && !unsure[i + 1]) || (i >= w && !unsure[i - w]) || (i < n - w && !unsure[i + w]);
  for (let i = 0; i < n; i++) if (unsure[i] && isEdge(i, i % w)) front.push(i);
  while (front.length) {
    const next = [], set = [];
    for (const i of front) {
      if (!unsure[i]) continue;
      const x = i % w, votes = new Map();
      const vote = (j) => { if (!unsure[j]) votes.set(labels[j], (votes.get(labels[j]) || 0) + 1); };
      if (x > 0) vote(i - 1); if (x < w - 1) vote(i + 1); if (i >= w) vote(i - w); if (i < n - w) vote(i + w);
      let best = -1, bv = 0;
      votes.forEach((v, c) => {
        const dist = c === 255 ? 1e9 : (L[i] - centers[c][0]) ** 2 + (A[i] - centers[c][1]) ** 2 + (B[i] - centers[c][2]) ** 2;
        const s = v * 1e6 - Math.min(dist, 9e5);
        if (best < 0 || s > bv) { best = c; bv = s; }
      });
      if (best >= 0) set.push(i, best);
    }
    for (let q = 0; q < set.length; q += 2) { labels[set[q]] = set[q + 1]; unsure[set[q]] = 0; }
    for (let q = 0; q < set.length; q += 2) { const i = set[q], x = i % w; for (const j of [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, i - w, i + w]) if (j >= 0 && j < n && unsure[j]) next.push(j); }
    if (!set.length) break;
    front = [...new Set(next)];
  }

  // 統計、去掉幾乎沒有面積的顏色、依面積排序
  const cnt = new Float64Array(K), rs = new Float64Array(K), gs = new Float64Array(K), bs = new Float64Array(K);
  let x0 = w, y0 = h, x1 = -1, y1 = -1, inked = 0;
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const c = labels[i];
    if (c === 255) continue;
    cnt[c]++; inked++;
    if (d2([L[i], A[i], B[i]], centers[c]) < 200) { rs[c] += rgba[i * 4]; gs[c] += rgba[i * 4 + 1]; bs[c] += rgba[i * 4 + 2]; } else { rs[c] += -1; gs[c] += -1; bs[c] += -1; }
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const order = [...Array(K).keys()].filter((c) => cnt[c] > inked * 0.002).sort((a, b) => cnt[b] - cnt[a]);
  const remap = new Uint8Array(256).fill(255);
  order.forEach((c, i) => { remap[c] = i; });
  for (let i = 0; i < n; i++) labels[i] = remap[labels[i]];
  const palette = order.map((c) => ({ hex: lab2hex(centers[c]), lab: centers[c], share: cnt[c] / Math.max(1, inked) }));

  // 每個顏色自己的深淺範圍，線條和網點模式用它決定「多深算印滿」。只看平坦的像素，反鋸齒邊緣不算。
  const flatAt = (i, x, y) => x < w - 1 && y < h - 1 && Math.abs(L[i] - L[i + 1]) + Math.abs(L[i] - L[i + w]) + Math.abs(A[i] - A[i + 1]) + Math.abs(A[i] - A[i + w]) <= 9;
  const hists = palette.map(() => new Uint32Array(101)), rough = palette.map(() => new Uint32Array(101));
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const c = labels[i];
    if (c === 255) continue;
    const b = Math.max(0, Math.min(100, Math.round(L[i])));
    rough[c][b]++;
    if (flatAt(i, x, y)) hists[c][b]++;
  }
  const pct = (hg, q) => { let n = 0; for (const v of hg) n += v; let a = 0; for (let b = 0; b <= 100; b++) { a += hg[b]; if (a >= n * q) return b; } return 100; };
  const sums = palette.map(() => [0, 0, 0, 0, 0, 0, 0, 0]);
  palette.forEach((p, c) => {
    let n = 0; for (const v of hists[c]) n += v;
    if (n < 40) hists[c] = rough[c];
    p.dark = pct(hists[c], 0.05); p.light = pct(hists[c], 0.95);
  });
  for (let y = 0, i = 0; y < h; y++) for (let x = 0; x < w; x++, i++) {
    const c = labels[i];
    if (c === 255) continue;
    const p = palette[c], a = sums[c], o = i * 4;
    if (L[i] <= p.dark + 3) { a[0]++; a[1] += rgba[o]; a[2] += rgba[o + 1]; a[3] += rgba[o + 2]; }
    if (L[i] >= p.light - 3) { a[4]++; a[5] += rgba[o]; a[6] += rgba[o + 1]; a[7] += rgba[o + 2]; }
  }
  palette.forEach((p, c) => {
    const a = sums[c], flat = p.light - p.dark < 8;
    p.deep = flat || !a[0] ? p.hex : rgbHex(a[1] / a[0], a[2] / a[0], a[3] / a[0]);      // 這個顏色裡最深的地方長什麼樣子
    p.pale = flat || !a[4] ? p.hex : rgbHex(a[5] / a[4], a[6] / a[4], a[7] / a[4]);
  });
  return { labels, palette, bbox: x1 < 0 ? null : [x0, y0, x1 + 1, y1 + 1], w, h, mixed: nAll ? nUnsure / nAll : 0, L };
}

export function lab2hex([L, a, b]) {
  const y = (L + 16) / 116, x = a / 500 + y, z = y - b / 200;
  const g = (t) => (t ** 3 > 0.008856 ? t ** 3 : (t - 16 / 116) / 7.787);
  const X = g(x) * 0.95047, Y = g(y), Z = g(z) * 1.08883;
  const s = (v) => { v = Math.max(0, Math.min(1, v)); return 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055); };
  return rgbHex(s(3.2406 * X - 1.5372 * Y - 0.4986 * Z), s(-0.9689 * X + 1.8758 * Y + 0.0415 * Z), s(0.0557 * X - 0.204 * Y + 1.057 * Z));
}

/* 把色號圖縮放到實際列印尺寸（5 px/mm），每個油墨一張遮罩。
   map[c] = 油墨編號（多個顏色可以合併成同一個油墨），-1 = 不印。 */
export function toPrintSize(an, map, inks, widthMm) {
  const [bx0, by0, bx1, by1] = an.bbox, bw = bx1 - bx0, bh = by1 - by0;
  const iw = Math.max(8, Math.round(widthMm * PX_PER_MM)), ih = Math.max(8, Math.round(iw * bh / bw));
  const W = iw + 2 * PAD, H = ih + 2 * PAD, s = bw / iw;
  const rad = Math.max(1, Math.round(s * 0.5));
  const best = new Float32Array(W * H), who = new Int8Array(W * H).fill(-1);
  // 第 -1 類（不印）也要參加比較，邊緣才會落在一半的位置
  for (let ink = -1; ink < inks; ink++) {
    const f = new Float32Array((bw + 2) * (bh + 2)), fw = bw + 2, fh = bh + 2;
    if (ink < 0) f.fill(1);
    for (let y = 0; y < bh; y++) for (let x = 0, i = (y + by0) * an.w + bx0, j = (y + 1) * fw + 1; x < bw; x++, i++, j++) {
      const c = an.labels[i], v = c === 255 ? -1 : map[c];
      f[j] = v === ink ? 1 : 0;
    }
    blur(f, fw, fh, rad); blur(f, fw, fh, rad);
    for (let y = 0; y < H; y++) {
      const sy = (y - PAD + 0.5) * bh / ih - 0.5 + 1;
      if (sy < 0 || sy > fh - 1.001) { if (ink < 0) for (let x = 0; x < W; x++) best[y * W + x] = 1; continue; }
      const yi = sy | 0, fy = sy - yi;
      for (let x = 0, i = y * W; x < W; x++, i++) {
        const sx = (x - PAD + 0.5) * s - 0.5 + 1;
        if (sx < 0 || sx > fw - 1.001) { if (ink < 0) best[i] = 1; continue; }
        const xi = sx | 0, fx = sx - xi, j = yi * fw + xi;
        const v = (f[j] * (1 - fx) + f[j + 1] * fx) * (1 - fy) + (f[j + fw] * (1 - fx) + f[j + fw + 1] * fx) * fy;
        if (v > best[i]) { best[i] = v; who[i] = ink; }
      }
    }
  }
  const masks = [];
  for (let ink = 0; ink < inks; ink++) { const m = new Uint8Array(W * H); for (let i = 0; i < m.length; i++) m[i] = who[i] === ink ? 1 : 0; masks.push(m); }
  return { masks, W, H, iw, ih };
}
export function blur(f, w, h, r) {
  const t = new Float32Array(Math.max(w, h)), d = 2 * r + 1;
  for (let y = 0; y < h; y++) { const o = y * w; let s = 0; for (let x = -r; x <= r; x++) s += f[o + Math.max(0, Math.min(w - 1, x))]; for (let x = 0; x < w; x++) { t[x] = s / d; s += f[o + Math.min(w - 1, x + r + 1)] - f[o + Math.max(0, x - r)]; } for (let x = 0; x < w; x++) f[o + x] = t[x]; }
  for (let x = 0; x < w; x++) { let s = 0; for (let y = -r; y <= r; y++) s += f[Math.max(0, Math.min(h - 1, y)) * w + x]; for (let y = 0; y < h; y++) { t[y] = s / d; s += f[Math.min(h - 1, y + r + 1) * w + x] - f[Math.max(0, y - r) * w + x]; } for (let y = 0; y < h; y++) f[y * w + x] = t[y]; }
}

/* 有幾「處」：同一條細線常被切成很多小段，相距 3 公釐以內的算同一處 */
function places(m, W, H) {
  let any = false;
  for (let i = 0; i < m.length; i++) if (m[i]) { any = true; break; }
  if (!any) return 0;
  let n = 0;
  components(dilate(dilate(m, W, H, K_WIDE), W, H, K_WIDE), W, H, 8, () => { n++; });
  return n;
}

/* 可印性：太窄的開口、太窄的擋墨線。fix = true 時把太窄的開口加粗，false 時照實捨去（印不出來）。 */
export function makePrintable(m, W, H, fix) {
  const solid = open(m, W, H, K_INK);
  const thin = bigParts(minus(m, solid), W, H, 8);
  let ink = solid;
  if (fix && thin.n) ink = orInto(solid.slice(), dilate(medial(thin.mask, W, H), W, H, K_INK));
  const closed = close(ink, W, H, K_GAP);
  const gap = bigParts(minus(closed, ink), W, H, 8);
  // 小於 1 mm² 的擋墨孤島太小，黏不住網布，直接填掉
  components(invert(closed), W, H, 4, (px) => { if (px.length < PX_PER_MM * PX_PER_MM) for (const i of px) closed[i] = 1; });
  return { mask: closed, thin: thin.long, gap: gap.long, nThin: places(thin.long, W, H), nGap: places(gap.long, W, H) };
}

/* ══════ 明暗表現：用線條的粗細、或網點的大小表示深淺 ══════
   3D 列印的模板有最小尺寸，所以線和點都很粗（間距 2.5 公釐以上），是版畫那種風格，不是照片印刷的細網點。 */
export const TONE_MIN_INK = 1.2;       // 最細的線、最小的點（mm）。比可印下限多留 0.2，斜線取樣之後才不會低於下限
export const TONE_MIN_GAP = 1.0;       // 線與線、點與點之間最少留的塑膠（mm）
export const TONE_MIN_ISLAND = 1.3;    // 深色區留白的小圓點最小直徑（mm）：是黏在網布上的孤島，太小黏不住
export const TONE_MIN_PITCH = 2.5;
const WAVE_AMP = 0.55, WAVE_LEN = 9;   // 波浪線：振幅和波長（都是間距的倍數）
const CUT = 6;                         // 「不印／印滿」分界的陡度

/* 方形窗的侵蝕（all = true）或膨脹（all = false），窗寬 2r + 1；用滑動加總，大窗也很快 */
function boxPass(m, W, H, r, all) {
  const d = 2 * r + 1, t = new Uint8Array(W * H), o = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const row = y * W; let sum = 0;
    for (let x = 0; x <= Math.min(r, W - 1); x++) sum += m[row + x];
    for (let x = 0; x < W; x++) { t[row + x] = all ? (sum === d ? 1 : 0) : (sum > 0 ? 1 : 0); if (x + r + 1 < W) sum += m[row + x + r + 1]; if (x - r >= 0) sum -= m[row + x - r]; }
  }
  for (let x = 0; x < W; x++) {
    let sum = 0;
    for (let y = 0; y <= Math.min(r, H - 1); y++) sum += t[y * W + x];
    for (let y = 0; y < H; y++) { o[y * W + x] = all ? (sum === d ? 1 : 0) : (sum > 0 ? 1 : 0); if (y + r + 1 < H) sum += t[(y + r + 1) * W + x]; if (y - r >= 0) sum -= t[(y - r) * W + x]; }
  }
  return o;
}
const boxOpen = (m, W, H, r) => boxPass(boxPass(m, W, H, r, true), W, H, r, false);

/* 原圖的明度（0–100）縮放到列印尺寸；只平均有圖案的像素，去背的邊緣才不會被背景色拉亮。沒有資料的地方是 −1 */
function printLightness(an, W, H, iw, ih) {
  const [bx0, by0, bx1, by1] = an.bbox, bw = bx1 - bx0, bh = by1 - by0, fw = bw + 2, fh = bh + 2, s = bw / iw;
  const num = new Float32Array(fw * fh), den = new Float32Array(fw * fh);
  for (let y = 0; y < bh; y++) for (let x = 0, i = (y + by0) * an.w + bx0, j = (y + 1) * fw + 1; x < bw; x++, i++, j++) if (an.labels[i] !== 255) { num[j] = an.L[i]; den[j] = 1; }
  const rad = Math.max(1, Math.round(s * 0.5));
  blur(num, fw, fh, rad); blur(den, fw, fh, rad);
  const out = new Float32Array(W * H).fill(-1);
  for (let y = 0; y < H; y++) {
    const sy = (y - PAD + 0.5) * bh / ih - 0.5 + 1;
    if (sy < 0 || sy > fh - 1.001) continue;
    const yi = sy | 0, fy = sy - yi;
    for (let x = 0, i = y * W; x < W; x++, i++) {
      const sx = (x - PAD + 0.5) * s - 0.5 + 1;
      if (sx < 0 || sx > fw - 1.001) continue;
      const xi = sx | 0, fx = sx - xi, j = yi * fw + xi;
      const lerp = (f) => (f[j] * (1 - fx) + f[j + 1] * fx) * (1 - fy) + (f[j + fw] * (1 - fx) + f[j + fw + 1] * fx) * fy;
      const dn = lerp(den);
      if (dn > 0.02) out[i] = lerp(num) / dn;
    }
  }
  return out;
}

/* 一個油墨的深淺（0 = 不用印、1 = 印滿），範圍 region 內；ref = 這個油墨「印滿」對應的明度。
   先平均過（半徑 r），線的邊緣才不會跟著雜訊抖動；但只和深淺相近的鄰居平均，
   所以原圖裡銳利的邊（深色塊接白色）還是銳利的，不會被抹成一排鋸齒。 */
const RANGE = new Float32Array(256);
for (let k = 0; k < 256; k++) RANGE[k] = Math.exp(-((k / 255) ** 2) / (2 * 0.1 * 0.1));
function inkTone(Lp, region, W, H, ref, invert, r) {
  const n = W * H, a = new Float32Array(n), b = new Float32Array(n), ok = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (!region[i] || Lp[i] < 0) continue;
    const t = invert ? Lp[i] / ref : (100 - Lp[i]) / (100 - ref);
    a[i] = t < 0 ? 0 : t > 1 ? 1 : t; ok[i] = 1;
  }
  r = Math.min(r, PAD - 2);                       // 圖案四周有 PAD 的空白，窗不會超出陣列
  const pass = (src, dst, step) => {
    for (let i = 0; i < n; i++) {
      if (!ok[i]) continue;
      const v = src[i];
      let sum = 0, wsum = 0;
      for (let d = -r; d <= r; d++) { const j = i + d * step; if (!ok[j]) continue; const u = src[j], g = RANGE[(Math.abs(u - v) * 255) | 0]; sum += g * u; wsum += g; }
      dst[i] = sum / wsum;
    }
  };
  pass(a, b, 1); pass(b, a, W); pass(a, b, 1); pass(b, a, W);
  return a;
}

/* 網屏：把深淺 T 變成連續場（超過 ISO 的地方是油墨；每個像素差 0.25，所以邊緣位置比像素細）。
   o = { mode: 'line' | 'dot', style: 'straight' | 'wave' | 'ring', pitch（mm）, angle（度）, lo, hi, dash }
   線條由淺到深：一排圓點 → 虛線越來越長 → 連續的線越來越粗 → 印滿。dash = false 時亮部不斷開，直接從最細的線開始。
   網點由淺到深：圓點越來越大 → 換成留白的圓點、越來越小 → 印滿。間距小的時候中間調放不下過渡的大小，會有一階落差。 */
export function screenField(T, W, H, o) {
  const P = o.pitch * PX_PER_MM, wmin = TONE_MIN_INK * PX_PER_MM, gmin = TONE_MIN_GAP * PX_PER_MM, emin = TONE_MIN_ISLAND * PX_PER_MM;
  const th = o.angle * Math.PI / 180, cs = Math.cos(th), sn = Math.sin(th), cx = W / 2, cy = H / 2;
  const lo = o.lo, hi = Math.max(o.hi, lo + 0.05), S = new Float32Array(W * H);
  const wave = o.style === 'wave', ring = o.style === 'ring', kw = 2 * Math.PI / (P * WAVE_LEN), aw = P * WAVE_AMP;
  // 線條各階段的覆蓋率
  const Pa = 2 * P, capA = Math.PI * wmin * wmin / 4, lineMin = wmin / P, lineMax = (P - gmin) / P;
  const dashMin = capA / (P * Pa), dashMax = (wmin * (Pa - gmin - wmin) + capA) / (P * Pa);
  const lc0 = o.dash ? dashMin : lineMin, toLine = (dashMax + lineMin) / 2;
  // 網點各階段的覆蓋率：油墨圓點最大到彼此只剩最窄的塑膠，再深就換成留白的圓點
  const dmax = P - gmin, emax = P - wmin, q4 = Math.PI / (4 * P * P);
  const dc0 = q4 * wmin * wmin, dc3 = 1 - q4 * emin * emin, toHole = (q4 * dmax * dmax + 1 - q4 * emax * emax) / 2;

  for (let y = 0, i = 0; y < H; y++) for (let x = 0; x < W; x++, i++) {
    const t = T[i];
    if (t <= lo - 0.5 / CUT) { S[i] = 0; continue; }
    const X = x - cx, Y = y - cy, tn = t <= lo ? 0 : t >= hi ? 1 : (t - lo) / (hi - lo);
    let s;
    if (o.mode === 'dot') {
      const a = (X * cs - Y * sn) / P, b = (X * sn + Y * cs) / P, c = dc0 + tn * (dc3 - dc0);
      if (c < toHole) {
        const da = a - Math.round(a), db = b - Math.round(b), d = Math.min(dmax, Math.max(wmin, Math.sqrt(c / q4)));
        s = 0.5 + (d / 2 - Math.hypot(da, db) * P) / 4;
      } else {
        const e = Math.min(emax, Math.max(emin, Math.sqrt((1 - c) / q4))), da = a - 0.5 - Math.round(a - 0.5), db = b - 0.5 - Math.round(b - 0.5);
        s = 0.5 + (Math.hypot(da, db) * P - e / 2) / 4;
      }
    } else {
      let q, g = 1, al = X * cs - Y * sn;
      if (ring) q = Math.hypot(X, Y);
      else {
        q = X * sn + Y * cs;
        if (wave) { const ph = al * kw; q += aw * Math.sin(ph); g = Math.hypot(1, aw * kw * Math.cos(ph)); }
      }
      const qn = q / P, k = Math.round(qn), dq = Math.abs(qn - k) * P, c = lc0 + tn * (lineMax - lc0);
      if (o.dash && c < toLine && !(ring && k === 0)) {
        let period = Pa;
        if (ring) { const turn = 2 * Math.PI * k * P, n = Math.max(1, Math.round(turn / Pa)); period = turn / n; al = (Math.atan2(Y, X) / (2 * Math.PI) + 0.5) * turn; }
        const len = Math.min(period - gmin, Math.max(wmin, (c * P * Pa - capA) / wmin + wmin));
        const u = al / period + (k & 1 ? 0.5 : 0), du = Math.max(0, Math.abs(u - Math.round(u)) * period - (len - wmin) / 2);
        s = 0.5 + (wmin / 2 - Math.hypot(du, dq)) / g / 4;
      } else s = 0.5 + (Math.min(P - gmin, Math.max(wmin, c * P)) / 2 - dq) / g / 4;
    }
    S[i] = Math.max(Math.min(s, 0.5 + (t - lo) * CUT), 0.5 + (t - hi) * CUT);
  }
  return S;
}

/* 把一個油墨的範圍 region（已經過可印性處理）變成線條或網點。
   比間距還細的地方（外框線、文字筆畫）放不下圖樣，深的照實印滿、淺的不印。
   回傳 { mask, field }；這個油墨沒有深淺變化可以表現時回傳 null。 */
function tonePlate(region, Lp, W, H, ref, tone, fix) {
  if (tone.invert ? ref < 8 : ref > 92) return null;
  const P = tone.pitch * PX_PER_MM;
  const T = inkTone(Lp, region, W, H, ref, tone.invert, Math.max(1, Math.round(P * 0.2)));
  const S = screenField(T, W, H, tone);
  const fine = open(minus(region, boxOpen(region, W, H, Math.max(2, Math.round(P * 0.45)))), W, H, K_INK);
  const allow = new Uint8Array(W * H), pat = new Uint8Array(W * H);
  for (let i = 0; i < pat.length; i++) {
    if (!region[i]) continue;
    if (fine[i]) { if (T[i] >= 0.5) allow[i] = pat[i] = 1; continue; }
    allow[i] = 1;
    if (S[i] > ISO) pat[i] = 1;
  }
  const field = smooth3(allow, W, H);
  for (let i = 0; i < field.length; i++) if (!fine[i] && S[i] < field[i]) field[i] = S[i];
  // 被範圍邊緣切剩的碎片太小印不出來，直接拿掉；原圖裡細長的線（外框、髮絲）照「自動加粗」的設定處理；靠太近的併起來
  const solid = open(pat, W, H, K_INK);
  let ink = solid;
  if (fix) { const thin = bigParts(minus(pat, solid), W, H, 8); if (thin.n) ink = orInto(solid.slice(), dilate(medial(thin.mask, W, H), W, H, K_INK)); }
  const mask = close(ink, W, H, K_GAP);
  components(invert(mask), W, H, 4, (px) => { if (px.length < PX_PER_MM * PX_PER_MM) for (const i of px) mask[i] = 1; });
  return { mask, field };
}

/* 產生一組網版。inks = [{ hex, solid }]，依印刷順序（先淺後深）；base = 是否加白底版。
   tone = null（實色色塊）或 { mode, style, pitch, angle, lo, hi, invert }；inks[i].solid = 這個油墨維持實色。
   回傳每片版：{ kind, ink, mask, thin, gap, nThin, nGap, areaMm2, loops, toned } */
export function makePlates(an, { map, inks, widthMm, base = false, baseHex = '#ffffff', fix = true, tone = null }) {
  const { masks, W, H, iw, ih } = toPrintSize(an, map, inks.length, widthMm);
  const plates = masks.map((m, i) => ({ kind: 'ink', ink: i, hex: inks[i].hex, toned: false, ...makePrintable(m, W, H, fix) }));
  const fields = plates.map(() => null);
  if (tone && tone.mode !== 'flat') {
    const Lp = printLightness(an, W, H, iw, ih);
    plates.forEach((p, i) => {
      if (inks[i].solid) return;
      // 「印滿」的基準：這個油墨涵蓋的顏色裡最深的（反相時是最亮的）
      let ref = tone.invert ? 0 : 100;
      map.forEach((v, c) => { if (v === i) ref = tone.invert ? Math.max(ref, an.palette[c].light) : Math.min(ref, an.palette[c].dark); });
      const t = tonePlate(p.mask, Lp, W, H, ref, tone, fix);
      if (!t) return;
      p.mask = t.mask; fields[i] = t.field; p.toned = true;
    });
  }
  // 疊印：先印的顏色往後印的顏色底下多延伸 0.4 mm，套印有誤差時才不會露出布色
  for (let i = 0; i < plates.length - 1; i++) {
    const later = new Uint8Array(W * H);
    for (let j = i + 1; j < plates.length; j++) orInto(later, plates[j].mask);
    const grown = dilate(plates[i].mask, W, H, K_INK), m = plates[i].mask;
    for (let q = 0; q < m.length; q++) if (grown[q] && later[q]) m[q] = 1;
  }
  if (base && plates.length) {
    // 白底：所有顏色的聯集往內縮 0.2 mm，白邊才不會露出來；本來就細的地方不縮，否則會斷掉
    const u = new Uint8Array(W * H);
    plates.forEach((p) => orInto(u, p.mask));
    const thick = open(u, W, H, K_WIDE);
    const b = orInto(erode(u, W, H, K_CROSS), minus(u, thick));
    plates.unshift({ kind: 'base', ink: -1, hex: baseHex, toned: false, ...makePrintable(open(b, W, H, K_INK), W, H, true), nThin: 0, nGap: 0 });
    fields.unshift(null);
  }
  plates.forEach((p, k) => {
    const f = fields[k];
    // 解析場和最後的遮罩（清過碎片、加了疊印）不一致的像素，以遮罩為準
    if (f) for (let i = 0; i < f.length; i++) if ((f[i] > ISO) !== (p.mask[i] === 1)) f[i] = p.mask[i] ? 0.75 : 0.25;
    p.areaMm2 = count(p.mask) / (PX_PER_MM * PX_PER_MM);
    p.loops = traceLoops(p.mask, W, H, PX_PER_MM, PAD, 0.05, f);
  });
  return { plates, W, H, wMm: iw / PX_PER_MM, hMm: ih / PX_PER_MM };
}

/* 輪廓追蹤（marching squares，邊緣線性內插）。
   回傳封閉折線 [[x, y], …]（單位 = 像素 ÷ scale，y 朝下）；面積為正 = 油墨的外緣，為負 = 油墨裡的洞。 */
export const ISO = 0.4999;
/* 遮罩 → 連續場（0–1，超過 ISO 的地方是油墨）：3×3 加權平均，輪廓才不會是一格一格的階梯 */
export function smooth3(m, W, H) {
  const f = new Float32Array(W * H);
  for (let y = 1; y < H - 1; y++) for (let x = 1, i = y * W + 1; x < W - 1; x++, i++) {
    f[i] = (4 * m[i] + 2 * (m[i - 1] + m[i + 1] + m[i - W] + m[i + W]) + m[i - W - 1] + m[i - W + 1] + m[i + W - 1] + m[i + W + 1]) / 16;
  }
  return f;
}
/* field：已經算好的連續場（線條、網點用解析式算的，邊緣比遮罩平滑）；沒給就從遮罩 m 算 */
export function traceLoops(m, W, H, scale = 1, pad = 0, tol = 0.05, field = null) {
  const f = field || smooth3(m, W, H);
  const N = W * H, next = new Int32Array(2 * N).fill(-1);     // 橫邊編號 i、直邊編號 N + i
  const iso = ISO;
  const starts = [];
  for (let y = 0; y < H - 1; y++) for (let x = 0, i = y * W; x < W - 1; x++, i++) {
    const a = f[i] > iso, b = f[i + 1] > iso, c = f[i + W + 1] > iso, d = f[i + W] > iso;
    if (a === b && b === c && c === d) continue;
    const T = i, R = N + i + 1, Bo = i + W, Le = N + i;
    const io = [], oi = [];                                   // 順時針走過四角：進→出、出→進
    if (a && !b) io.push(T); if (!a && b) oi.push(T);
    if (b && !c) io.push(R); if (!b && c) oi.push(R);
    if (c && !d) io.push(Bo); if (!c && d) oi.push(Bo);
    if (d && !a) io.push(Le); if (!d && a) oi.push(Le);
    if (io.length === 1) { next[io[0]] = oi[0]; starts.push(io[0]); }
    else if (a) { next[T] = Le; next[Bo] = R; starts.push(T, Bo); }
    else { next[R] = T; next[Le] = Bo; starts.push(R, Le); }
  }
  const pt = (e) => {
    const horiz = e < N, i = horiz ? e : e - N, x = i % W, y = (i / W) | 0;
    const v0 = f[i], v1 = horiz ? f[i + 1] : f[i + W], t = (iso - v0) / (v1 - v0);
    return [((horiz ? x + t : x) + 0.5 - pad) / scale, ((horiz ? y : y + t) + 0.5 - pad) / scale];
  };
  const loops = [];
  for (const s of starts) {
    if (next[s] < 0) continue;
    const pts = [];
    let e = s;
    while (e >= 0 && next[e] >= 0) { pts.push(pt(e)); const q = next[e]; next[e] = -1; e = q; }
    const simp = simplifyLoop(pts, tol);
    if (simp.length >= 3) loops.push(simp);
  }
  return loops;
}
export function area(p) { let a = 0; for (let i = 0, j = p.length - 1; i < p.length; j = i++) a += p[j][0] * p[i][1] - p[i][0] * p[j][1]; return a / 2; }

/* 封閉折線的 Douglas–Peucker 簡化 */
export function simplifyLoop(pts, tol) {
  if (pts.length < 5) return pts;
  let far = 0, fd = -1;
  for (let i = 1; i < pts.length; i++) { const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2; if (d > fd) { fd = d; far = i; } }
  const ring = pts.concat([pts[0]]), keep = new Uint8Array(ring.length);
  keep[0] = keep[far] = keep[ring.length - 1] = 1;
  const stack = [[0, far], [far, ring.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, ay] = ring[a], dx = ring[b][0] - ax, dy = ring[b][1] - ay, len2 = dx * dx + dy * dy || 1e-12;
    let mi = -1, md = tol * tol;
    for (let i = a + 1; i < b; i++) {
      const px = ring[i][0] - ax, py = ring[i][1] - ay, t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
      const d = (px - t * dx) ** 2 + (py - t * dy) ** 2;
      if (d > md) { md = d; mi = i; }
    }
    if (mi > 0) { keep[mi] = 1; stack.push([a, mi], [mi, b]); }
  }
  const out = [];
  for (let i = 0; i < ring.length - 1; i++) if (keep[i]) out.push(ring[i]);
  return out;
}

export function insidePoly(p, x, y) {
  let c = false;
  for (let i = 0, j = p.length - 1; i < p.length; j = i++) if ((p[i][1] > y) !== (p[j][1] > y) && x < (p[j][0] - p[i][0]) * (y - p[i][1]) / (p[j][1] - p[i][1]) + p[i][0]) c = !c;
  return c;
}
