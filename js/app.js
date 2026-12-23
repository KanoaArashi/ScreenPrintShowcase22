/* 操作介面：狀態、六個步驟的面板、和 3D 舞台之間的資料傳遞、自動存檔、下載。 */
import { SIZE_TABLE, GROUPS, POSITIONS, EDGE_CLEAR, FABRICS, DARK_FABRIC_L, BEDS, PLASTIC, MAX_IMAGE_PX, MIN_SOURCE_PX_PER_MM } from './config.js';
import { sampleArt, sampleTone } from './sample.js';
import { createPipeline, composePrint } from './pipeline.js';
import { lightness, hexRgb, rgbHex, PAD, MIN_INK_MM, MIN_GAP_MM, TONE_MIN_INK, TONE_MIN_GAP, TONE_MIN_PITCH } from './imaging.js';
import { PLATE, maxImage, toSTL, zip } from './stencil.js';
import * as P from './pattern.js';

const $ = (id) => document.getElementById(id);
const clone = (o) => JSON.parse(JSON.stringify(o));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const cm = (mm, d = 1) => (mm / 10).toFixed(d);
const TONE_DEFAULT = { mode: 'flat', style: 'straight', pitch: 3.5, angle: 45, lo: 10, hi: 85, invert: false, dash: true };
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } },
};

/* ── 狀態（會自動存檔的部分） ── */
const S = {
  step: 'art', view: 'garment',
  artName: '範例圖稿', artIsSample: true, artSample: 'flat',
  bg: { on: true, tol: 14, inner: false },
  k: 3, colors: [],
  // 明暗表現：flat = 實色色塊；line = 線條粗細；dot = 網點大小。lo、hi 是百分比（比 lo 淺不印、比 hi 深印滿）
  tone: { mode: 'flat', style: 'straight', pitch: 3.5, angle: 45, lo: 10, hi: 85, invert: false, dash: true },
  tplId: 'tee', table: clone(SIZE_TABLE), size: 'M',
  fabric: FABRICS[0].hex, usePhoto: true, pos: 'front',
  widths: {}, place: {},
  base: 'auto', fix: true, bed: '256', plate: 0, theme: null,
};
/* ── 執行期間的資料（不存檔） ── */
const R = { art: null, an: null, set: null, sets: new Map(), printUrl: '', templates: [], gcache: new Map(), stage: null, token: 0, busy: 0, dl: undefined, tl: null, side: 'front' };
const pipe = createPipeline();

/* ══════ 小工具 ══════ */
let toastTimer = 0;
function toast(msg, ms = 4200) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, ms); }
function setBusy(on) { R.busy = on; $('busy').hidden = !on; }
function colorName(hex) {
  const [r, g, b] = hexRgb(hex).map((v) => v / 255), mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn, s = d ? d / (1 - Math.abs(2 * l - 1)) : 0;
  if (l > 0.88 && s < 0.35) return '白'; if (l < 0.13) return '黑'; if (s < 0.14) return l > 0.6 ? '淺灰' : '灰';
  let h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; h = (h * 60 + 360) % 360;
  if (h >= 15 && h < 50 && l < 0.42) return '棕';
  const n = h < 10 ? '紅' : h < 38 ? '橘' : h < 68 ? '黃' : h < 165 ? '綠' : h < 200 ? '青' : h < 258 ? '藍' : h < 292 ? '紫' : h < 345 ? '桃紅' : '紅';
  return (l < 0.3 ? '深' : l > 0.72 ? '淺' : '') + n;
}
const urlToCanvas = (url) => new Promise((yes, no) => { const im = new Image(); im.onload = () => { const c = document.createElement('canvas'); c.width = im.naturalWidth; c.height = im.naturalHeight; c.getContext('2d').drawImage(im, 0, 0); yes(c); }; im.onerror = () => no(new Error('IMAGE')); im.src = url; });
async function fileToCanvas(file, max) {
  const url = URL.createObjectURL(file);
  try {
    const im = new Image(); im.src = url; await im.decode();
    const svg = /svg/.test(file.type) || /\.svg$/i.test(file.name), w0 = im.naturalWidth || 800, h0 = im.naturalHeight || 800;
    const s = svg ? max / Math.max(w0, h0) : Math.min(1, max / Math.max(w0, h0));
    const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w0 * s)); c.height = Math.max(1, Math.round(h0 * s));
    c.getContext('2d').drawImage(im, 0, 0, c.width, c.height);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

/* ══════ 由狀態算出來的東西 ══════ */
const tpl = () => R.templates.find((t) => t.id === S.tplId) || P.BUILTIN;
const rows = () => S.table.filter((r) => r.on);
const row = () => S.table.find((r) => r.id === S.size && r.on) || rows()[0] || S.table[0];
const groupRows = (g) => S.table.filter((r) => r.on && r.group === g);
const activeGroups = () => GROUPS.filter((g) => groupRows(g).length);
const bed = () => BEDS.find((b) => b.id === S.bed) || BEDS[2];
const aspect = () => (R.an && R.an.bbox ? (R.an.bbox[3] - R.an.bbox[1]) / (R.an.bbox[2] - R.an.bbox[0]) : 1);
function garmentOf(r) {
  const t = tpl(), key = `${t.id}|${r.id}|${r.chest}|${r.length}|${r.shoulder}|${r.sleeve}|${S.usePhoto}`;
  if (!R.gcache.has(key)) {
    if (R.gcache.size > 24) R.gcache.clear();
    const g = P.garmentFor(t, r, S.table);
    if (!S.usePhoto) g.photo = null;
    R.gcache.set(key, g);
  }
  return R.gcache.get(key);
}
const fabricHex = () => { const t = tpl(); return t.photo && S.usePhoto && t.fabric ? t.fabric : S.fabric; };
const darkFabric = () => lightness(fabricHex()) < DARK_FABRIC_L;
/* 油墨全部都是白色或很淺的顏色（例如深色布上反相印白墨）：本身就是白的，不必再墊白底 */
const paleInks = () => { const p = inkPlan(); return p.inks.length > 0 && p.inks.every((k) => lightness(k.hex) >= 88); };
const baseOn = () => S.base === 'on' || (S.base === 'auto' && darkFabric() && !paleInks());
const inkAlpha = () => (baseOn() ? 1 : darkFabric() ? 0.68 : 0.97);
function bedMaxWidth() { const [mw, mh] = maxImage(bed().x, bed().y); return Math.max(20, Math.min(mw, mh / aspect())); }
function recWidth(g) { const rs = groupRows(g); return (rs.length ? Math.min(...rs.map((r) => r.chest)) : row().chest) * 10 * POSITIONS[S.pos].ratio; }
function widthFor(g) { const w = S.widths[S.pos + '|' + g]; return clamp(w == null ? Math.min(recWidth(g), bedMaxWidth()) : w, 20, 600); }
function placement(r = row(), g = garmentOf(r)) {
  const pos = POSITIONS[S.pos], k = g.chest / 510, w = widthFor(r.group), h = w * aspect(), pl = S.place[S.pos] || { dx: 0, dy: 0 };
  const collar = P.collarY(g, pos.side, 0), top = collar + ((r.youth ? pos.topYouth : pos.top) + pl.dy) * k, cx = (pos.cx + pl.dx) * k;
  return { cx, cy: top + h / 2, w, h, top, collar, k, side: pos.side, base: r.youth ? pos.topYouth : pos.top, pos };
}
function inkPlan() {
  const root = (i) => { let n = 0; while (S.colors[i].into >= 0 && S.colors[S.colors[i].into] && n++ < 6) i = S.colors[i].into; return i; };
  const roots = [...new Set(S.colors.map((c, i) => root(i)))].filter((i) => S.colors[i].print);
  roots.sort((a, b) => lightness(S.colors[b].ink) - lightness(S.colors[a].ink));            // 先淺後深
  return { map: S.colors.map((c, i) => roots.indexOf(root(i))), inks: roots.map((i) => ({ hex: S.colors[i].ink, solid: toneOn() && !!S.colors[i].solid })), roots };
}
/* 明暗表現 */
const TONE_NAME = { flat: '色塊', line: '線條', dot: '網點' }, STYLE_NAME = { straight: '直線', wave: '波浪', ring: '同心圓' };
const toneOn = () => S.tone.mode !== 'flat';
function toneArg() {
  const t = S.tone;
  return toneOn() ? { mode: t.mode, style: t.mode === 'line' ? t.style : 'straight', pitch: t.pitch, angle: t.angle, lo: t.lo / 100, hi: t.hi / 100, invert: t.invert, dash: t.dash } : null;
}
function toneText() {
  const t = S.tone;
  if (!toneOn()) return '色塊（每個顏色整塊印滿）';
  return `${TONE_NAME[t.mode]}${t.mode === 'line' ? `（${STYLE_NAME[t.style]}${t.dash ? '，亮部虛線' : ''}）` : ''}，間距 ${t.pitch} 公釐${t.mode === 'line' && t.style === 'ring' ? '' : `，角度 ${t.angle}°`}，比 ${t.lo}% 淺的地方不印、比 ${t.hi}% 深的地方印滿${t.invert ? '，反相' : ''}`;
}
/* 這個顏色有沒有深淺可以表現（幾乎是單一實色的就沒有） */
const hasRange = (c) => c.light - c.dark >= 12 && (S.tone.invert ? c.light >= 8 : c.dark <= 92);
/* 油墨的預設顏色：色塊用原圖的平均色；線條和網點用那個顏色裡最深的地方（反相時是最亮的），印滿時才會和原圖一樣深。
   使用者自己改過的顏色不動。 */
function syncInks() {
  S.colors.forEach((c) => {
    const a = !toneOn() ? c.src : S.tone.invert ? c.pale : c.deep;
    if (c.ink === (c.auto || c.src)) c.ink = a;
    c.auto = a;
  });
}
const plateName = (p, i) => `${i + 1} ${p.kind === 'base' ? '白底' : colorName(p.hex)}`;
const fileName = (g, p, i) => `${g}_${i + 1}_${p.kind === 'base' ? 'base' : 'ink'}_${p.hex.slice(1)}.stl`;
const fitsBed = (set) => set.plateW <= bed().x - 2 * PLATE.bedMargin + 0.01 && set.plateH <= bed().y - 2 * PLATE.bedMargin + 0.01;

/* ══════ 圖稿 ══════ */
async function loadArt(canvas, name, isSample) {
  R.art = { canvas, w: canvas.width, h: canvas.height };
  S.artName = name; S.artIsSample = isSample;
  S.widths = {}; S.place = {};
  await analyze(false);
}
async function analyze(keepColors) {
  if (!R.art) return;
  setBusy(true);
  const my = ++R.token, { canvas, w, h } = R.art;
  try {
    const rgba = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
    const an = await pipe.analyze({ rgba, w, h, k: S.k, bg: S.bg });
    if (my !== R.token) return;
    R.an = an; R.sets.clear();
    const same = keepColors && S.colors.length === an.palette.length && S.colors.every((c, i) => c.src === an.palette[i].hex);
    if (!same) S.colors = an.palette.map((p) => ({ src: p.hex, ink: p.hex, print: true, into: -1, solid: false, auto: p.hex }));
    S.colors.forEach((c, i) => { const p = an.palette[i]; c.share = p.share; c.deep = p.deep; c.pale = p.pale; c.dark = p.dark; c.light = p.light; });
    syncInks();
  } catch (e) { if (my === R.token) { R.an = null; toast('這張圖讀不進來，請換一張試試。'); } }
  if (my === R.token) await recompute();
}

/* ══════ 網版 ══════ */
function setKey(w) { const p = inkPlan(); return JSON.stringify([Math.round(w * 2) / 2, p.map, p.inks, baseOn(), S.fix, toneArg()]); }
async function ensureSet(w) {
  const key = setKey(w);
  if (R.sets.has(key)) return R.sets.get(key);
  const p = inkPlan();
  if (!p.inks.length) return null;
  const set = await pipe.plates({ map: p.map, inks: p.inks, widthMm: Math.round(w * 2) / 2, base: baseOn(), baseHex: '#ffffff', fix: S.fix, tone: toneArg() });
  if (R.sets.size > 8) R.sets.delete(R.sets.keys().next().value);
  R.sets.set(key, set);
  return set;
}
let timer = 0;
function schedule(ms = 160) { clearTimeout(timer); setBusy(true); timer = setTimeout(recompute, ms); }
async function recompute() {
  const my = ++R.token;
  let set = null;
  if (R.an && R.an.bbox && S.colors.length) {
    try { set = await ensureSet(widthFor(row().group)); } catch (e) { if (my === R.token) toast('計算網版時出了問題，請調整設定再試一次。'); }
  }
  if (my !== R.token) return;
  R.set = set;
  S.plate = set ? clamp(S.plate, 0, set.plates.length - 1) : 0;
  R.printUrl = set ? composePrint(set, undefined, inkAlpha()).toDataURL() : '';
  setBusy(false);
  render(); pushStage(); save();
}

/* ══════ 3D 舞台 ══════ */
function pushStage() {
  if (!R.stage) return;
  const r = row(), g = garmentOf(r), pl = placement(r, g);
  R.stage.setData({ garment: g, fabric: fabricHex(), side: pl.side, print: { cx: pl.cx, cy: pl.cy, w: pl.w, h: pl.h }, set: R.set, inkAlpha: inkAlpha(), bed: { x: bed().x, y: bed().y }, plastic: PLASTIC });
  syncDock();
}
function themeNow() { return document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); }
function applyTheme() {
  if (S.theme) document.documentElement.dataset.theme = S.theme; else delete document.documentElement.dataset.theme;
  const dark = themeNow() === 'dark';
  $('btn-theme').textContent = dark ? '淺色' : '深色';
  if (R.stage) R.stage.setTheme({ dark, bg: getComputedStyle(document.documentElement).getPropertyValue('--stage').trim() || (dark ? '#0d1211' : '#dde4e1') });
}
function setView(v) {
  S.view = v;
  document.querySelectorAll('.tabs [data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === v)));
  if (R.stage) { R.stage.pause(); R.stage.setView(v); if (v === 'plates' || v === 'printer') R.stage.focusPlate(v === 'printer' ? S.plate : null); if (v === 'printer' || v === 'press') startTimeline(); }
  syncDock(); save();
}
/* 進到「列印模板」「上機印刷」時從頭播放；系統設定了減少動態效果的話，就停在完成的畫面 */
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
function startTimeline() {
  if (!R.stage) return;
  R.stage.pause();
  if (calm()) { $('tl-seek').value = 1000; R.stage.seek(1); } else { $('tl-seek').value = 0; R.stage.seek(0); R.stage.play(); }
}
function syncDock() {
  const tl = R.stage && (S.view === 'printer' || S.view === 'press') ? R.stage.timeline() : null;
  R.tl = tl;
  $('timeline').hidden = !tl;
  $('explode').hidden = !(R.stage && S.view === 'plates');
  $('btn-side').hidden = !(R.stage && S.view === 'garment' && tpl().kind !== 'piece');
  $('btn-cam').hidden = !R.stage;
  if (tl) { $('btn-play').textContent = R.stage.playing ? '暫停' : '播放'; if (tl.stages.length) $('tl-label').textContent = tl.stages[stageAt(+$('tl-seek').value / 1000)].label; }
}
function stageAt(t) { let k = 0; if (R.tl) R.tl.stages.forEach((s, j) => { if (t >= s.t - 1e-6) k = j; }); return k; }
function onTick(t, i) {
  $('tl-seek').value = Math.round(t * 1000);
  if (R.tl && !R.tl.stages[i]) i = stageAt(t);
  if (R.tl && R.tl.stages[i]) $('tl-label').textContent = R.tl.stages[i].label;
  $('btn-play').textContent = R.stage && R.stage.playing ? '暫停' : (t >= 0.999 ? '重播' : '播放');
}

/* ══════ 畫面 ══════ */
function render() { renderArt(); renderGarment(); renderPlace(); renderColors(); renderCheck(); renderOut(); renderStrip(); renderChips(); renderDots(); }
const note = (cls, html) => `<div class="note ${cls}">${html}</div>`;

function renderArt() {
  const c = $('art-thumb'), g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  if (R.art) { const s = Math.min(c.width / R.art.w, c.height / R.art.h), w = R.art.w * s, h = R.art.h * s; g.drawImage(R.art.canvas, (c.width - w) / 2, (c.height - h) / 2, w, h); }
  $('art-name').textContent = S.artName;
  $('art-info').textContent = R.art ? `${R.art.w} × ${R.art.h} 像素` : '';
  $('bg-on').checked = S.bg.on; $('bg-tol').value = S.bg.tol; $('bg-inner').checked = S.bg.inner;
  $('bg-tol').disabled = $('bg-inner').disabled = !S.bg.on;
  let h = '';
  if (R.an && !R.an.bbox) h += note('bad', '<b>去背之後沒有剩下圖案。</b>請調低「容許色差」，或關掉自動去背。');
  if (R.an && R.an.bbox) {
    const px = (R.an.bbox[2] - R.an.bbox[0]) / widthFor(row().group);
    if (px < MIN_SOURCE_PX_PER_MM) h += note('warn', `<b>圖片解析度偏低。</b>印成 ${cm(widthFor(row().group))} 公分寬時，每公釐只有 ${px.toFixed(1)} 個像素，邊緣可能有鋸齒。建議換大一點的原圖。`);
    if (R.an.mixed > 0.06 && !toneOn()) h += note('warn', '<b>這張圖看起來是照片或有漸層。</b>網版一次只能印一個實色，用色塊的方式漸層會被切成幾塊。想保留明暗，可以改用線條或網點來表現。<br><button class="btn small" type="button" data-act="use-line" style="margin-top:6px">改用線條表現明暗</button>');
  }
  $('art-notes').innerHTML = h;
}

function renderGarment() {
  const sel = $('tpl'), t = tpl();
  sel.innerHTML = [P.BUILTIN, ...R.templates].map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
  sel.value = t.id;
  $('btn-tpl-del').hidden = !!t.builtin;
  $('sizes').innerHTML = rows().map((r) => `<button type="button" data-size="${esc(r.id)}" aria-pressed="${r.id === row().id}">${esc(r.label)}<small>${r.chest}・${esc(r.group)} 組</small></button>`).join('');
  const photo = !!(t.photo && S.usePhoto);
  $('fabrics').innerHTML = FABRICS.map((f) => `<button type="button" data-hex="${f.hex}" aria-pressed="${!photo && f.hex === S.fabric}" aria-label="${f.name}" title="${f.name}" style="background:${f.hex}"></button>`).join('');
  $('fabric-custom').value = S.fabric;
  $('use-photo-row').hidden = !t.photo; $('use-photo').checked = S.usePhoto;
  $('pos').innerHTML = Object.entries(POSITIONS).map(([k, p]) => `<button type="button" data-v="${k}" aria-pressed="${k === S.pos}">${p.label}</button>`).join('');
  $('tpl-base').innerHTML = S.table.map((r) => `<option value="${esc(r.id)}">${esc(r.label)}</option>`).join('');
  if (T.active) $('tpl-base').value = T.base;
}
function renderTable() {
  $('table').innerHTML = '<tr><th>生產</th><th>尺碼</th><th>胸寬</th><th>衣長</th><th>肩寬</th><th>袖長</th><th>分組</th></tr>' + S.table.map((r, i) =>
    `<tr><td><input type="checkbox" id="tb-on-${i}" data-i="${i}" data-f="on" ${r.on ? 'checked' : ''} aria-label="生產 ${esc(r.label)}"></td>
     <td><input type="text" id="tb-label-${i}" data-i="${i}" data-f="label" value="${esc(r.label)}" maxlength="8" aria-label="尺碼名稱"></td>
     ${['chest', 'length', 'shoulder', 'sleeve'].map((f) => `<td><input type="number" id="tb-${f}-${i}" data-i="${i}" data-f="${f}" value="${r[f]}" min="5" max="150" step="0.5" aria-label="${esc(r.label)} ${f}"></td>`).join('')}
     <td><select id="tb-group-${i}" data-i="${i}" data-f="group" aria-label="${esc(r.label)} 分組">${GROUPS.map((g) => `<option ${g === r.group ? 'selected' : ''}>${g}</option>`).join('')}</select></td></tr>`).join('');
}

function renderPlace() {
  const r = row(), g = garmentOf(r), pl = placement(r, g), rec = recWidth(r.group), max = bedMaxWidth();
  const poly = (pl.side === 'back' && g.back) || g.front, b = P.bounds(poly), pad = 34, vw = b[2] - b[0] + 2 * pad, u = vw / 380;
  const x0 = pl.cx - pl.w / 2, y0 = pl.top, fit = P.fitCheck(poly, [x0, y0, x0 + pl.w, y0 + pl.h], EDGE_CLEAR);
  const svg = $('place-svg'), [bw, bh] = maxImage(bed().x, bed().y);
  svg.setAttribute('viewBox', `${(b[0] - pad).toFixed(1)} ${(b[1] - pad).toFixed(1)} ${vw.toFixed(1)} ${(b[3] - b[1] + 2 * pad).toFixed(1)}`);
  const d = 'M' + poly.map((p) => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') + 'Z', dark = darkFabric(), txt = dark ? '#f2f5f4' : '#17211f', sub = dark ? '#c5cfcc' : '#57645f';
  const col = fit === 'out' ? (dark ? '#ff8c82' : '#b8322a') : fit === 'near' ? (dark ? '#f0b655' : '#9a5b00') : (dark ? '#7fd6ce' : '#1e6f6c');
  const s = P.spanAround(poly, g.chestY + 25 * pl.k) || [-g.chest / 2, g.chest / 2];
  svg.innerHTML = `<path d="${d}" fill="${fabricHex()}" stroke="var(--muted)" stroke-width="1.2" vector-effect="non-scaling-stroke"/>`
    + (g.photo && g.photo.url ? `<image href="${g.photo.url}" x="${g.photo.box[0]}" y="${g.photo.box[1]}" width="${g.photo.box[2] - g.photo.box[0]}" height="${g.photo.box[3] - g.photo.box[1]}" preserveAspectRatio="none" style="pointer-events:none"/>` : '')
    + `<line x1="${s[0]}" x2="${s[1]}" y1="${g.chestY + 25 * pl.k}" y2="${g.chestY + 25 * pl.k}" stroke="${sub}" stroke-dasharray="4 4" stroke-width="1" vector-effect="non-scaling-stroke"/>`
    + `<text x="${s[1] - 4 * u}" y="${g.chestY + 25 * pl.k - 5 * u}" font-size="${11 * u}" text-anchor="end" fill="${sub}" style="paint-order:stroke" stroke="${fabricHex()}" stroke-width="${3 * u}">胸寬 ${cm(g.chest, 0)}</text>`
    + `<rect x="${pl.cx - bw / 2}" y="${y0}" width="${bw}" height="${bh}" fill="none" stroke="${sub}" stroke-width="1" stroke-dasharray="2 5" vector-effect="non-scaling-stroke" style="pointer-events:none"/>`
    + `<text x="${pl.cx - bw / 2 + 3 * u}" y="${y0 + bh - 4 * u}" font-size="${9.5 * u}" fill="${sub}" style="paint-order:stroke;pointer-events:none" stroke="${fabricHex()}" stroke-width="${3 * u}">熱床可印範圍</text>`
    + (R.printUrl ? `<image href="${R.printUrl}" x="${x0}" y="${y0}" width="${pl.w}" height="${pl.h}" preserveAspectRatio="none" style="pointer-events:none"/>` : '')
    + `<rect id="pl-rect" x="${x0}" y="${y0}" width="${pl.w}" height="${pl.h}" fill="transparent" stroke="${col}" stroke-width="1.5" stroke-dasharray="6 4" vector-effect="non-scaling-stroke" style="cursor:move"/>`
    + `<circle id="pl-handle" cx="${x0 + pl.w}" cy="${y0 + pl.h}" r="${9 * u}" fill="${col}" stroke="var(--panel)" stroke-width="2" vector-effect="non-scaling-stroke" style="cursor:nwse-resize"/>`
    + `<text x="${pl.cx}" y="${y0 + pl.h + 17 * u}" font-size="${12.5 * u}" text-anchor="middle" fill="${txt}" style="paint-order:stroke" stroke="${fabricHex()}" stroke-width="${3 * u}">${cm(pl.w)} × ${cm(pl.h)} 公分</text>`;
  const set = (id, v) => { if (document.activeElement !== $(id)) $(id).value = v; };
  set('w-cm', cm(pl.w)); set('w-range', Math.round(pl.w)); set('top-cm', cm(pl.top - pl.collar)); set('off-cm', cm(pl.cx));
  $('h-cm').textContent = `高 ${cm(pl.h)} 公分・${r.label} 號（${r.group} 組）`;
  $('bed').innerHTML = BEDS.map((x) => `<option value="${x.id}">${x.label}</option>`).join(''); $('bed').value = bed().id;
  const [mw, mh] = maxImage(bed().x, bed().y);
  $('bed-hint').textContent = `圖案最大 ${cm(mw)} × ${cm(mh)} 公分`;
  let h = '';
  if (fit === 'out') h += note('bad', '<b>圖案超出衣服範圍。</b>請縮小或移動圖案。');
  else if (fit === 'near') h += note('warn', `圖案離衣服邊緣不到 ${EDGE_CLEAR / 10} 公分，靠近縫線的地方不好印。`);
  if (pl.w > max + 0.5) h += note('bad', `<b>這個寬度超過熱床能印的大小。</b>${bed().label} 的熱床最多印 ${cm(max)} 公分寬。`);
  else if (rec > max + 1 && S.widths[S.pos + '|' + r.group] == null) {
    const need = BEDS.find((x) => { const [a, c] = maxImage(x.x, x.y); return Math.min(a, c / aspect()) >= rec; });
    h += note('', `${POSITIONS[S.pos].label}的建議寬度是 ${cm(rec)} 公分（胸寬的 ${Math.round(POSITIONS[S.pos].ratio * 100)}%），但 ${bed().label} 的熱床最多印 ${cm(max)} 公分，所以先用最大值。${need ? `想印到建議寬度，需要 ${need.label} 以上的熱床。` : '清單裡最大的熱床也印不到建議寬度，可以把圖案拆成兩片版拼接，或改用較小的圖。'}`);
  }
  $('place-notes').innerHTML = h;
  $('group-table').innerHTML = '<tr><th>組</th><th>尺碼</th><th>建議</th><th>圖寬</th></tr>' + activeGroups().map((gr) =>
    `<tr${gr === r.group ? ' style="font-weight:700"' : ''}><td>${gr}</td><td>${groupRows(gr).map((x) => esc(x.label)).join('、')}</td><td class="num">${cm(recWidth(gr))}</td><td class="num">${cm(widthFor(gr))}${S.widths[S.pos + '|' + gr] == null ? '' : '（自訂）'}</td></tr>`).join('');
}

function renderTone() {
  const t = S.tone, on = toneOn(), line = t.mode === 'line';
  document.querySelectorAll('#tone-mode button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === t.mode)));
  document.querySelectorAll('#tone-style button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === t.style)));
  $('tone-hint').textContent = { flat: '每個顏色整塊印滿，適合標誌、文字、插畫這類實色圖案。', line: '用線的粗細表示深淺：越深線越粗，最深的地方印滿，最亮的地方不印。', dot: '用圓點的大小表示深淺：越深點越大，再深就變成滿版裡留白的小圓點。' }[t.mode];
  $('tone-opts').hidden = !on;
  $('tone-style-row').hidden = $('tone-dash-row').hidden = !line;
  $('tone-pitch-lbl').textContent = line ? '線距' : '點距';
  $('tone-pitch').value = t.pitch; $('tone-pitch-v').textContent = `${t.pitch} 公釐`;
  $('tone-angle').value = t.angle; $('tone-angle-v').textContent = `${t.angle}°`;
  $('tone-angle').disabled = line && t.style === 'ring';
  $('tone-lo').value = t.lo; $('tone-lo-v').textContent = `${t.lo}%`;
  $('tone-hi').value = t.hi; $('tone-hi-v').textContent = `${t.hi}%`;
  $('tone-dash').checked = t.dash; $('tone-invert').checked = t.invert;
  let h = '';
  if (on) {
    const plan = inkPlan(), used = S.colors.filter((c, i) => plan.map[i] >= 0);
    if (used.length && !used.some(hasRange)) h += note('warn', '<b>這張圖都是實色，沒有深淺變化。</b>線條和網點要有明暗才會出現，所以現在和色塊看起來一樣。換一張有明暗的圖（照片、漸層、有陰影的插畫），或先看範例。<br><button class="btn small" type="button" data-act="tone-sample" style="margin-top:6px">換成明暗範例</button>');
    else if (plan.inks.length > 1 && R.an && R.an.mixed > 0.06) h += note('', '照片類的圖用 1 個顏色最清楚，也只要做一片版。<br><button class="btn small" type="button" data-act="one-color" style="margin-top:6px">改成 1 色</button>');
    if (darkFabric() && !t.invert) h += note('', '現在是深色布：通常會勾「反相」，改成原圖亮的地方印上淺色油墨。');
    h += `<p class="hint">3D 列印的模板做不出細網點：線最細 ${TONE_MIN_INK} 公釐，線與線之間至少留 ${TONE_MIN_GAP} 公釐的塑膠，所以間距最小 ${TONE_MIN_PITCH} 公釐，印出來是版畫那種粗線條的風格。間距越大層次越多、細節越少。</p>`;
  }
  $('tone-notes').innerHTML = h;
}
function renderColors() {
  renderTone();
  $('k').innerHTML = [1, 2, 3, 4].map((n) => `<button type="button" data-v="${n}" aria-pressed="${n === S.k}">${n}</button>`).join('');
  $('colors').innerHTML = S.colors.map((c, i) => {
    const merged = c.into >= 0, opts = S.colors.map((o, j) => (j === i || o.into >= 0 ? '' : `<option value="${j}" ${c.into === j ? 'selected' : ''}>併入${colorName(o.ink)}色（第 ${j + 1} 個）</option>`)).join('');
    const flat = !hasRange(c), solid = toneOn() && !merged ? `<label class="check" title="${flat ? '這個顏色沒有深淺變化，整塊印滿' : '這個顏色不做線條或網點，整塊印滿'}"><input type="checkbox" id="c-solid-${i}" data-i="${i}" data-solid="1" ${c.solid || flat ? 'checked' : ''} ${flat ? 'disabled' : ''}>實色</label>` : '';
    return `<div class="color ${!c.print && !merged ? 'off' : ''} ${toneOn() ? 'tone' : ''}">
      <span class="src" style="background:${c.src}" title="原圖顏色"></span>
      <label class="check"><input type="checkbox" id="c-print-${i}" data-i="${i}" ${c.print && !merged ? 'checked' : ''} ${merged ? 'disabled' : ''}>印</label>
      <input type="color" id="c-ink-${i}" data-i="${i}" value="${c.ink}" ${merged ? 'disabled' : ''} aria-label="第 ${i + 1} 個顏色的油墨色">
      <select id="c-into-${i}" data-i="${i}" aria-label="第 ${i + 1} 個顏色的處理方式"><option value="-1">獨立一片版（佔圖案 ${Math.round((c.share || 0) * 100)}%）</option>${opts}</select>${solid}
    </div>`;
  }).join('') || '<p class="hint">還沒有偵測到顏色。</p>';
  document.querySelectorAll('#base button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === S.base)));
  $('base-hint').textContent = S.base === 'auto' ? (darkFabric() ? (paleInks() ? '油墨本身就是白色或很淺的顏色，不需要再墊白底。' : '目前是深色布，會自動加一片白底版。') : '目前是淺色布，不需要白底版。') : baseOn() ? '會多一片白底版，最先印。' : (darkFabric() ? '深色布不打白底，顏色會被布色吃掉（預覽已反映）。' : '不加白底版。');
  const plan = inkPlan(), items = (baseOn() && plan.inks.length ? [{ hex: '#ffffff', n: '白底' }] : []).concat(plan.inks.map((k) => ({ hex: k.hex, n: colorName(k.hex) })));
  $('order').innerHTML = items.length ? items.map((x) => `<span><i style="background:${x.hex}"></i>${x.n}</span>`).join('<b>→</b>') : '<span class="hint" style="border:0">沒有要印的顏色，請至少勾選一個。</span>';
}

function renderCheck() {
  $('fix').checked = S.fix;
  const set = R.set;
  let h = '';
  if (set) {
    const thin = set.plates.reduce((a, p) => a + p.nThin, 0), gap = set.plates.reduce((a, p) => a + p.nGap, 0);
    if (!thin && !gap) h += note('', '<b>這一組沒有太細的地方。</b>');
    if (thin) h += note(S.fix ? 'warn' : 'bad', S.fix ? `有 <b>${thin}</b> 處開口不到 ${MIN_INK_MM} 公釐寬，已經自動加粗，印出來的線會比原圖粗一點。` : `有 <b>${thin}</b> 處開口不到 ${MIN_INK_MM} 公釐寬，這些地方<b>印不出來</b>（預覽裡已經消失）。把圖案放大，或打開自動加粗。`);
    if (gap) h += note('warn', `有 <b>${gap}</b> 處擋墨線不到 ${MIN_GAP_MM} 公釐寬，塑膠太細撐不住，已經併成一塊，那裡的空隙會被油墨填滿。`);
    if (set.plates.some((p) => p.toned)) h += note('', `${TONE_NAME[S.tone.mode]}的粗細已經限制在印得出來的範圍：最細 ${TONE_MIN_INK} 公釐，彼此之間至少留 ${TONE_MIN_GAP} 公釐的塑膠。被圖案邊緣切剩的小碎片會自動拿掉。`);
  } else h += note('', '還沒有網版可以檢查。');
  $('check-notes').innerHTML = h;
  if (S.step === 'check') drawMask();
}
function drawMask() {
  const c = $('mask'), set = R.set, g = c.getContext('2d');
  if (!set || !set.plates[S.plate]) { g.clearRect(0, 0, c.width, c.height); return; }
  const p = set.plates[S.plate], { W, H } = set, off = document.createElement('canvas');
  off.width = W; off.height = H;
  const og = off.getContext('2d'), im = og.createImageData(W, H), d = im.data, [pr, pg, pb] = hexRgb(PLASTIC);
  for (let i = 0, o = 0; i < W * H; i++, o += 4) { const m = p.mask[i]; d[o] = m ? 255 : pr; d[o + 1] = m ? 255 : pg; d[o + 2] = m ? 255 : pb; d[o + 3] = 255; }
  og.putImageData(im, 0, 0);
  c.height = Math.round(c.width * H / W);
  g.imageSmoothingQuality = 'high';
  g.drawImage(off, 0, 0, c.width, c.height);
  const s = c.width / W, r = Math.max(1.6, s * 1.6);
  for (const [arr, color] of [[p.gap, '#f0a000'], [p.thin, '#e5392f']]) {
    g.fillStyle = color;
    for (let y = 0; y < H; y++) for (let x = 0, i = y * W; x < W; x++, i++) if (arr[i]) g.fillRect(x * s - r / 2, y * s - r / 2, r + s, r + s);
  }
}

function renderStrip() {
  const el = $('strip'), set = R.set;
  if (!set) { el.innerHTML = '<span class="hint">還沒有網版。</span>'; return; }
  el.innerHTML = set.plates.map((p, i) => `<button type="button" data-plate="${i}" aria-pressed="${i === S.plate}"><canvas width="88" height="88" id="pt-${i}"></canvas><span><b>${plateName(p, i)}</b><br>開口 ${(p.areaMm2 / 100).toFixed(0)} cm²${p.nThin + p.nGap ? `<br><span class="w">${p.nThin + p.nGap} 處已修正</span>` : ''}</span></button>`).join('');
  set.plates.forEach((p, i) => {
    const c = $('pt-' + i), g = c.getContext('2d'), s = Math.min(80 / set.iw, 80 / set.ih), w = set.iw * s, h = set.ih * s;
    g.fillStyle = lightness(p.hex) > 78 ? '#7d8a86' : '#f2f4f3'; g.fillRect(0, 0, 88, 88);
    g.drawImage(p.ink, (88 - w) / 2, (88 - h) / 2, w, h);
  });
}
function renderChips() {
  const set = R.set, r = row(), pl = placement();
  let h = `<span class="chip">${esc(r.label)} 號・${r.group} 組</span><span class="chip">圖案 <span class="num">${cm(pl.w)} × ${cm(pl.h)}</span> 公分</span>`;
  if (set) {
    h += `<span class="chip"><span class="num">${set.plates.length}</span> 片版</span>`;
    h += fitsBed(set) ? `<span class="chip">模板 <span class="num">${Math.round(set.plateW)} × ${Math.round(set.plateH)}</span> 公釐</span>` : `<span class="chip bad">模板 ${Math.round(set.plateW)} × ${Math.round(set.plateH)} 公釐，超出熱床</span>`;
  } else h += '<span class="chip warn">沒有可印的圖案</span>';
  $('chips').innerHTML = h;
}
function renderDots() {
  const dot = (id, cls) => { const b = $(id), old = b.querySelector('.dot'); if (old) old.remove(); if (cls) { const d = document.createElement('span'); d.className = 'dot ' + cls; d.setAttribute('aria-label', '有需要注意的地方'); b.appendChild(d); } };
  const r = row(), g = garmentOf(r), pl = placement(r, g), poly = (pl.side === 'back' && g.back) || g.front;
  const fit = P.fitCheck(poly, [pl.cx - pl.w / 2, pl.top, pl.cx + pl.w / 2, pl.top + pl.h], EDGE_CLEAR);
  dot('st-place', fit === 'out' || (R.set && !fitsBed(R.set)) ? '' : fit === 'near' ? 'warn' : null);
  dot('st-check', R.set && R.set.plates.some((p) => p.nThin) ? (S.fix ? 'warn' : '') : R.set && R.set.plates.some((p) => p.nGap) ? 'warn' : null);
  dot('st-art', R.an && !R.an.bbox ? '' : null);
}

/* 各組的網版規格（輸出頁和規格單共用）。相同圖寬的組共用同一套版。 */
function groupPlan() {
  const seen = new Map();
  return activeGroups().map((g) => { const w = widthFor(g), key = setKey(w), share = seen.get(key) || null; if (!share) seen.set(key, g); return { g, w, h: w * aspect(), key, share, rows: groupRows(g) }; });
}
function renderOut() {
  const plan = groupPlan(), n = R.set ? R.set.plates.length : 0, own = plan.filter((x) => !x.share).length;
  const [mw, mh] = maxImage(bed().x, bed().y);
  $('out-table').innerHTML = '<tr><th>組</th><th>尺碼</th><th>圖案（公分）</th><th>網版</th></tr>' + plan.map((x) => {
    const over = x.w > mw + 0.5 || x.h > mh + 0.5;
    return `<tr><td>${x.g}</td><td>${x.rows.map((r) => esc(r.label)).join('、')}</td><td class="num">${cm(x.w)} × ${cm(x.h)}</td><td>${x.share ? `和 ${x.share} 組共用` : `${n} 片`}${over ? '<br><span style="color:var(--bad)">超出熱床</span>' : ''}</td></tr>`;
  }).join('') + `<tr><th colspan="3">總共要列印</th><td><b class="num">${own * n}</b> 片</td></tr>`;
  let h = '';
  if (!n) h += note('bad', '目前沒有可以輸出的網版。請回到前面的步驟確認圖稿和分色。');
  if (plan.some((x) => x.w > mw + 0.5 || x.h > mh + 0.5)) h += note('bad', '<b>有的組超出熱床。</b>請到「尺寸」把圖寬調小，或換大一點的熱床。');
  if (R.set && R.set.plates.some((p) => p.open)) h += note('warn', '有一片模板的模型沒有完全封閉，切片軟體通常能自動修復；如果切片結果怪怪的，請稍微調整圖寬再輸出一次。');
  $('out-notes').innerHTML = h;
  $('btn-export').disabled = $('btn-export2').disabled = $('btn-one').disabled = !n;
}

/* ══════ 下載 ══════ */
async function saveFile(filename, blob) {
  if (!window.claude || !window.claude.use) {            // 一般網站：直接下載
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = filename; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 30000); toast(`已下載 ${filename}`); return;
  }
  try {
    const dl = R.dl !== undefined ? R.dl : await window.claude.use('downloads');
    if (!dl) { toast('這個檢視畫面沒辦法存檔。請用擁有者的帳號開啟，或把網站放到自己的主機上。', 7000); return; }
    await dl.save({ filename, data: blob });
    toast(`已儲存 ${filename}`);
  } catch (e) {
    const code = e && e.code;
    if (code === 'declined') return;
    toast(code === 'rate_limited' ? '剛才的存檔視窗還開著，請先處理它再試一次。' : code === 'host_unavailable' ? '這個 App 不能存檔，請改用電腦或瀏覽器開啟。' : '沒辦法存檔，請稍後再試。', 6000);
  }
}
async function exportAll() {
  if (!R.set) { toast('目前沒有可以輸出的網版。'); return; }
  setBusy(true);
  try {
    const plan = groupPlan(), files = [], sets = new Map();
    for (const x of plan) {
      if (x.share) continue;
      const set = await ensureSet(x.w);
      if (!set) continue;
      sets.set(x.g, set);
      set.plates.forEach((p, i) => files.push({ name: fileName(x.g, p, i), data: toSTL(p.tris, fileName(x.g, p, i)) }));
      const png = await new Promise((yes) => composePrint(set, undefined, 1).toBlob(yes, 'image/png'));
      if (png) files.push({ name: `${x.g}_print.png`, data: new Uint8Array(await png.arrayBuffer()) });
    }
    files.push({ name: '規格單.html', data: specSheet(plan, sets) });
    await saveFile('screenprint-stencils.zip', zip(files));
  } catch (e) { toast('打包時出了問題，請再試一次。'); }
  setBusy(false);
}
function specSheet(plan, sets) {
  const t = tpl(), pos = POSITIONS[S.pos], th = (...c) => '<tr>' + c.map((x) => `<th>${x}</th>`).join('') + '</tr>', td = (...c) => '<tr>' + c.map((x) => `<td>${x}</td>`).join('') + '</tr>';
  const groups = plan.map((x) => {
    const set = sets.get(x.share || x.g);
    const sizes = x.rows.map((r) => { const pl = placement(r); return td(esc(r.label), r.chest, cm(pl.top - pl.collar), cm(pl.cx)); }).join('');
    const plates = set ? set.plates.map((p, i) => td(i + 1, `<i style="display:inline-block;width:12px;height:12px;border:1px solid #888;background:${p.hex}"></i> ${p.kind === 'base' ? '白底' : colorName(p.hex)} ${p.hex}${toneOn() && p.kind !== 'base' ? (p.toned ? `（${TONE_NAME[S.tone.mode]}）` : '（實色）') : ''}`, fileName(x.share || x.g, p, i), (p.areaMm2 / 100).toFixed(0))).join('') : '';
    return `<h2>${x.g} 組：${x.rows.map((r) => esc(r.label)).join('、')}</h2>
      <p>圖案 ${cm(x.w)} × ${cm(x.h)} 公分${set ? `；模板外框 ${Math.round(set.plateW)} × ${Math.round(set.plateH)} 公釐` : ''}${x.share ? `；<b>和 ${x.share} 組共用同一套網版</b>` : ''}</p>
      <table>${th('尺碼', '胸寬（公分）', '圖案上緣離領口（公分）', '圖案中心離中線（公分）')}${sizes}</table>
      ${x.share ? '' : `<table>${th('印刷順序', '顏色', '檔案', '開口面積（cm²）')}${plates}</table>`}`;
  }).join('');
  return `<!DOCTYPE html><html lang="zh-Hant"><head><meta charset="utf-8"><title>網印規格單</title><style>
body{font:15px/1.7 "Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;max-width:820px;margin:32px auto;padding:0 16px;color:#17211f}
h1{font-size:24px}h2{font-size:18px;margin-top:28px}table{border-collapse:collapse;width:100%;margin:8px 0 14px}th,td{border:1px solid #c9d2ce;padding:5px 8px;text-align:left;font-size:14px}th{background:#eef2f0}
.warn{background:#fbeecf;padding:10px 12px;border-radius:6px}</style></head><body>
<h1>網印規格單</h1>
<p>製表日期：${new Date().toLocaleDateString('zh-TW')}<br>圖稿：${esc(S.artName)}<br>版型：${esc(t.name)}<br>印刷位置：${pos.label}<br>布色：${(FABRICS.find((f) => f.hex === fabricHex()) || { name: '' }).name} ${fabricHex()}${darkFabric() ? '（深色，需要白底版）' : ''}<br>明暗表現：${toneText()}</p>
${groups}
<h2>模板規格（每一片都相同）</h2>
<table>${th('項目', '數值')}
${td('圖案區厚度', `${PLATE.thick} 公釐（2 層 × ${PLATE.layer} 公釐，網布夾在中間）`)}${td('暫停鋪網布的高度', `第 1 層印完（${PLATE.layer} 公釐）`)}
${td('邊框', `寬 ${PLATE.rimW} 公釐、高 ${PLATE.rimH} 公釐`)}${td('圖案到邊框內緣', `左右 ${PLATE.marginX} 公釐（放油墨、刮刀起落）、上下 ${PLATE.marginY} 公釐`)}
${td('最窄開口／最窄擋墨線', `${MIN_INK_MM} 公釐／${MIN_GAP_MM} 公釐`)}${toneOn() ? td(`${TONE_NAME[S.tone.mode]}的最細寬度／最小間隔`, `${TONE_MIN_INK} 公釐／${TONE_MIN_GAP} 公釐`) : ''}${td('熱床', bed().label)}${td('方向', '模板不用鏡像：從上面看下去就是印出來的樣子，平的那一面貼著衣服。')}</table>
<h2>列印與製版步驟</h2>
<ol><li>切片：層高 ${PLATE.layer} 公釐，第一層也用 ${PLATE.layer} 公釐，平放、不需要支撐。</li><li>第 1 層印完後暫停，把網布繃平蓋在模板上，四邊用耐熱膠帶貼在熱床上。</li><li>繼續列印：第 2 層把網布夾住，接著印出邊框。</li><li>冷卻後取下，修掉邊框外多餘的網布。</li><li>依照上表的順序一色一色印，每印完一色先乾燥再印下一色。每片版的外框和圖案位置相同，靠同一組定位點對位。</li></ol>
<p class="warn">這套做法還沒有在實機上驗證過。請先做一片小模板試印，再決定正式的尺寸與設定。尺寸表若使用內建的範例數字，請以實際衣服量到的尺寸為準。</p>
</body></html>`;
}

/* ══════ 版型上傳 ══════ */
const T = { active: false };
function tplError(e) {
  const m = { NO_GEOMETRY: '檔案裡找不到線條。', NO_CLOSED: '檔案裡的線條沒有圍成封閉的輪廓。', NOT_SVG: '這不是有效的 SVG 檔。', NO_GARMENT: '找不到衣服的輪廓。請用素色、和衣服顏色差很多的背景重拍，或調整「背景容許色差」。' };
  toast(m[e && e.message] || '這個檔案讀不進來，請換一個檔案試試。', 6000);
}
async function tplOpen(file) {
  const name = file.name.replace(/\.[^.]+$/, '').slice(0, 30), ext = (file.name.split('.').pop() || '').toLowerCase();
  Object.assign(T, { active: false, name, rot: 0, flip: false, mirror: false, front: 0, back: -1, chestY: null, manualChest: false, base: row().id, real: false, photo: null, text: null, src: ext === 'dxf' ? 'dxf' : ext === 'svg' ? 'svg' : 'photo' });
  try {
    if (T.src === 'dxf') { T.text = await file.text(); tplParse(); }
    else if (T.src === 'svg') { T.text = await file.text(); tplParse(); }
    else { const c = await fileToCanvas(file, 900); T.photo = { canvas: c, rgba: c.getContext('2d').getImageData(0, 0, c.width, c.height).data }; tplParse(); }
  } catch (e) { tplError(e); $('tpl-edit').hidden = true; return; }
  T.active = true;
  T.mirror = T.src !== 'photo' && !!P.foldSide(P.orientPiece(T.pieces[0].pts, {}));
  $('tpl-edit').hidden = false;
  $('tpl-name').value = T.name; $('tpl-base').value = T.base;
  tplAuto(true); tplDraw();
}
function tplParse() {
  if (T.src === 'dxf') { const r = P.parseDXF(T.text, $('tpl-unit').value); T.pieces = r.pieces; T.real = true; T.unitInfo = r; }
  else if (T.src === 'svg') { const r = P.parseSVG(T.text); T.pieces = r.pieces; T.real = r.real; }
  else { const r = P.photoOutline(T.photo.rgba, T.photo.canvas.width, T.photo.canvas.height, +$('tpl-tol').value); T.pieces = [{ name: '衣服', pts: r.pts, w: 0, h: 0 }]; T.photo.info = r; T.real = false; }
  T.front = clamp(T.front, 0, T.pieces.length - 1); if (T.back >= T.pieces.length) T.back = -1;
}
function tplOutline(idx) {
  const pre = P.orientPiece(T.pieces[idx].pts, T.src === 'photo' ? {} : { rot: T.rot, flip: T.flip });
  const side = T.mirror && T.src !== 'photo' ? P.foldSide(pre) : null;
  return side ? P.orientPiece(pre, { mirror: side }) : pre;
}
/* 重新偵測胸線；resetKind：連「整件／裁片」和胸寬一起重設 */
function tplAuto(resetKind) {
  const o = tplOutline(T.front), d = P.detectChest(o);
  if (!T.manualChest) T.chestY = d.y;
  if (resetKind) {
    T.kind = T.src === 'photo' || d.sleeves ? 'garment' : 'piece';
    const s = P.spanAround(o, T.chestY), w = s ? s[1] - s[0] : d.width;
    if (T.real) { const near = S.table.reduce((a, r) => (Math.abs(r.chest * 10 - w) < Math.abs(a.chest * 10 - w) ? r : a)); T.base = near.id; T.chestCm = Math.round(w / 5) / 2; }
    else { T.chestCm = (S.table.find((r) => r.id === T.base) || row()).chest; }
    $('tpl-base').value = T.base; $('tpl-chest').value = T.chestCm;
  }
}
function tplDraw() {
  if (!T.active) return;
  const o = tplOutline(T.front), b = P.bounds(o), pad = (b[2] - b[0]) * 0.06, vw = b[2] - b[0] + 2 * pad, u = vw / 380, svg = $('tpl-svg');
  svg.setAttribute('viewBox', `${b[0] - pad} ${b[1] - pad} ${vw} ${b[3] - b[1] + 2 * pad}`);
  const path = (p) => 'M' + p.map((q) => q[0].toFixed(2) + ' ' + q[1].toFixed(2)).join('L') + 'Z';
  const s = P.spanAround(o, T.chestY) || [b[0], b[2]];
  let h = '';
  if (T.src === 'photo') { const pb = P.bounds(T.pieces[0].pts), cx = (pb[0] + pb[2]) / 2; h += `<image href="${T.photo.url || (T.photo.url = T.photo.canvas.toDataURL('image/jpeg', 0.8))}" x="${-cx}" y="${-pb[1]}" width="${T.photo.canvas.width}" height="${T.photo.canvas.height}" opacity="0.85"/>`; }
  h += `<path d="${path(o)}" fill="${T.src === 'photo' ? 'none' : 'var(--panel)'}" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/>`;
  if (T.back >= 0) h += `<path d="${path(tplOutline(T.back))}" fill="none" stroke="var(--warn)" stroke-width="1.5" stroke-dasharray="6 4" vector-effect="non-scaling-stroke"/>`;
  h += `<line id="tpl-line" x1="${s[0]}" x2="${s[1]}" y1="${T.chestY}" y2="${T.chestY}" stroke="var(--ok)" stroke-width="3" vector-effect="non-scaling-stroke" style="cursor:ns-resize"/>`
    + `<rect id="tpl-grab" x="${b[0] - pad}" y="${T.chestY - 12 * u}" width="${vw}" height="${24 * u}" fill="transparent" style="cursor:ns-resize"/>`;
  svg.innerHTML = h;
  $('tpl-photo-tools').hidden = T.src !== 'photo';
  $('tpl-piece-tools').hidden = T.src === 'photo';
  $('tpl-unit-row').hidden = T.src !== 'dxf';
  $('tpl-rot').parentElement.parentElement.hidden = T.src === 'photo';
  $('tpl-mirror').checked = T.mirror;
  document.querySelectorAll('#tpl-kind button').forEach((x) => x.setAttribute('aria-pressed', String(x.dataset.v === T.kind)));
  if (T.src !== 'photo') $('tpl-pieces').innerHTML = T.pieces.map((p, i) => {
    const q = P.orientPiece(p.pts, { rot: T.rot, flip: T.flip }), qb = P.bounds(q), m = Math.max(qb[2] - qb[0], qb[3] - qb[1]) * 0.05;
    return `<button type="button" data-piece="${i}" data-role="${i === T.front ? 'front' : i === T.back ? 'back' : ''}"><svg viewBox="${qb[0] - m} ${qb[1] - m} ${qb[2] - qb[0] + 2 * m} ${qb[3] - qb[1] + 2 * m}"><path d="${path(q)}" fill="var(--soft)" stroke="var(--ink)" stroke-width="1.2" vector-effect="non-scaling-stroke"/></svg>${i === T.front ? '前片' : i === T.back ? '後片' : esc(p.name)}<br><span class="hint">${cm(p.w, 0)} × ${cm(p.h, 0)}</span></button>`;
  }).join('');
  let n = '';
  if (T.src === 'photo' && T.photo.info.touches) n += note('warn', '衣服碰到照片邊緣了，輪廓可能被切掉。拍的時候四周請留一點背景。');
  if (T.src === 'dxf' && !T.unitInfo.fromHeader && $('tpl-unit').value === 'auto') n += note('', `檔案沒有寫單位，先當成${{ mm: '公釐', cm: '公分', in: '英吋' }[T.unitInfo.unit]}。大小不對的話請改「檔案單位」。`);
  if (T.src === 'svg' && !T.real) n += note('', '這個 SVG 沒有實際尺寸，會用下面填的胸寬來決定大小。');
  $('tpl-notes').innerHTML = n;
}
function tplSave() {
  const chest = parseFloat($('tpl-chest').value);
  if (!(chest >= 15 && chest <= 120)) { toast('請填入胸寬（15 到 120 公分）。'); return; }
  const front = tplOutline(T.front), back = T.back >= 0 ? tplOutline(T.back) : null;
  let photo = null, fabric = null;
  if (T.src === 'photo') {
    // 把衣服從照片裡切出來（背景變透明），當成衣服表面的貼圖
    const { canvas, info } = T.photo, pb = P.bounds(T.pieces[0].pts), x0 = Math.max(0, Math.floor(pb[0])), y0 = Math.max(0, Math.floor(pb[1])), x1 = Math.min(canvas.width, Math.ceil(pb[2])), y1 = Math.min(canvas.height, Math.ceil(pb[3]));
    const c = document.createElement('canvas'); c.width = x1 - x0; c.height = y1 - y0;
    const g = c.getContext('2d'); g.drawImage(canvas, -x0, -y0);
    const im = g.getImageData(0, 0, c.width, c.height);
    for (let y = 0; y < c.height; y++) for (let x = 0; x < c.width; x++) if (!info.mask[(y + y0) * canvas.width + x + x0]) im.data[(y * c.width + x) * 4 + 3] = 0;
    g.putImageData(im, 0, 0);
    const cx = (pb[0] + pb[2]) / 2;
    photo = { canvas: c, box: [x0 - cx, y0 - pb[1], x1 - cx, y1 - pb[1]] };
    fabric = rgbHex(...info.color);
  }
  const t = P.makeTemplate({ id: 'u' + Date.now().toString(36), name: ($('tpl-name').value || T.name || '我的版型').slice(0, 30), kind: T.kind, source: T.src, baseSize: $('tpl-base').value, front, back, chestY: T.chestY, chestMM: chest * 10, photo, fabric });
  if (t.photo) t.photo.url = t.photo.canvas.toDataURL('image/webp', 0.86);
  R.templates.push(t); S.tplId = t.id; S.usePhoto = true; S.place = {}; S.widths = {};
  const base = S.table.find((r) => r.id === t.baseSize); if (base) { base.on = true; S.size = base.id; }
  R.gcache.clear();
  T.active = false; $('tpl-edit').hidden = true; $('tpl-up').open = false; $('file-tpl').value = '';
  if (!saveTemplates()) toast('版型已加入，但瀏覽器的儲存空間不夠，重新整理後會不見。', 7000); else toast(`已加入版型「${t.name}」`);
  renderTable(); schedule(0);
}
function saveTemplates() { return store.set('sps.templates.v1', R.templates.map((t) => ({ ...t, photo: t.photo ? { url: t.photo.url, box: t.photo.box } : null }))); }
async function loadTemplates() {
  for (const o of store.get('sps.templates.v1') || []) {
    try { if (!o || !Array.isArray(o.front) || !o.id) continue; if (o.photo && o.photo.url) o.photo.canvas = await urlToCanvas(o.photo.url); else o.photo = null; R.templates.push(o); } catch (e) { /* 壞掉的資料就跳過 */ }
  }
}

/* ══════ 存檔 ══════ */
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const data = { S: { ...S, colors: S.colors.map(({ src, ink, print, into, solid, auto }) => ({ src, ink, print, into, solid: !!solid, auto })) }, art: null };
    if (!S.artIsSample && R.art) { let url = R.art.canvas.toDataURL('image/png'); if (url.length > 2.4e6) url = R.art.canvas.toDataURL('image/webp', 0.92); if (url.length <= 2.4e6) data.art = url; }
    if (!store.set('sps.project.v1', data) && data.art) { data.art = null; store.set('sps.project.v1', data); }
  }, 700);
}
async function restore() {
  const d = store.get('sps.project.v1');
  if (!d || !d.S) return null;
  for (const k of Object.keys(S)) if (k in d.S && typeof d.S[k] === typeof S[k] && d.S[k] !== null) S[k] = d.S[k];
  S.theme = d.S.theme || null;
  if (!Array.isArray(S.table) || !S.table.length || S.table.some((r) => !(r.chest > 0) || !(r.length > 0))) S.table = clone(SIZE_TABLE);
  if (!POSITIONS[S.pos]) S.pos = 'front';
  if (!['auto', 'on', 'off'].includes(S.base)) S.base = 'auto';
  S.k = clamp(S.k | 0, 1, 4);
  const t = { ...TONE_DEFAULT, ...(S.tone || {}) };
  S.tone = { mode: TONE_NAME[t.mode] ? t.mode : 'flat', style: STYLE_NAME[t.style] ? t.style : 'straight', pitch: clamp(Math.round(+t.pitch * 2) / 2 || 3.5, TONE_MIN_PITCH, 8), angle: clamp(Math.round(+t.angle) || 0, 0, 175),
    lo: clamp(Math.round(+t.lo) || 0, 0, 45), hi: clamp(Math.round(+t.hi) || 85, 55, 100), invert: !!t.invert, dash: t.dash !== false };
  if (S.artSample !== 'tone') S.artSample = 'flat';
  if (!S.artIsSample && d.art) { try { return await urlToCanvas(d.art); } catch (e) { /* 用範例圖 */ } }
  S.artIsSample = true; S.artName = S.artSample === 'tone' ? '明暗範例' : '範例圖稿';
  return null;
}

/* ══════ 步驟 ══════ */
const STEPS = ['art', 'garment', 'place', 'colors', 'check', 'out'];
const STEP_VIEW = { check: 'plates', out: 'printer' };
function setStep(s, auto = true) {
  S.step = s;
  STEPS.forEach((x) => { $('step-' + x).hidden = x !== s; $('st-' + x).setAttribute('aria-selected', String(x === s)); });
  const i = STEPS.indexOf(s);
  $('btn-prev').disabled = i === 0; $('btn-next').textContent = i === STEPS.length - 1 ? '回到第一步' : '下一步';
  if (auto) setView(STEP_VIEW[s] || 'garment');
  if (s === 'check') drawMask();
  document.querySelector('.body').scrollTop = 0;
  save();
}

/* ══════ 事件 ══════ */
function svgPoint(svg, ev) { const m = svg.getScreenCTM(); if (!m) return { x: 0, y: 0 }; const p = new DOMPoint(ev.clientX, ev.clientY).matrixTransform(m.inverse()); return { x: p.x, y: p.y }; }
function wire() {
  const on = (id, type, fn) => $(id).addEventListener(type, fn);
  document.querySelectorAll('.steps [data-step]').forEach((b) => b.addEventListener('click', () => setStep(b.dataset.step)));
  document.querySelectorAll('.tabs [data-view]').forEach((b) => b.addEventListener('click', () => setView(b.dataset.view)));
  on('btn-prev', 'click', () => setStep(STEPS[Math.max(0, STEPS.indexOf(S.step) - 1)]));
  on('btn-next', 'click', () => setStep(STEPS[(STEPS.indexOf(S.step) + 1) % STEPS.length]));
  on('btn-theme', 'click', () => { S.theme = themeNow() === 'dark' ? 'light' : 'dark'; applyTheme(); save(); });
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);
  on('btn-export', 'click', exportAll); on('btn-export2', 'click', exportAll);
  on('btn-one', 'click', () => { const set = R.set, p = set && set.plates[S.plate]; if (p) { const n = fileName(row().group, p, S.plate); saveFile(n, new Blob([toSTL(p.tris, n)], { type: 'model/stl' })); } });

  // 圖稿
  const openArt = async (file) => { if (!file) return; try { await loadArt(await fileToCanvas(file, MAX_IMAGE_PX), file.name.slice(0, 40), false); } catch (e) { toast('這個檔案不是可以讀取的圖片。'); } };
  on('file-art', 'change', (e) => { openArt(e.target.files[0]); e.target.value = ''; });
  const drop = $('drop-art');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); openArt(e.dataTransfer.files[0]); });
  on('btn-sample', 'click', () => { S.artSample = 'flat'; S.k = 3; S.tone.mode = 'flat'; loadArt(sampleArt(), '範例圖稿', true); });
  const toneSample = () => { S.artSample = 'tone'; S.k = 1; if (!toneOn()) S.tone.mode = 'line'; loadArt(sampleTone(), '明暗範例', true); };
  on('btn-sample-tone', 'click', toneSample);
  on('art-notes', 'click', (e) => { if (e.target.closest('[data-act="use-line"]')) { S.tone.mode = 'line'; syncInks(); setStep('colors'); schedule(0); } });
  on('bg-on', 'change', (e) => { S.bg.on = e.target.checked; analyze(false); });
  on('bg-tol', 'change', (e) => { S.bg.tol = +e.target.value; analyze(false); });
  on('bg-inner', 'change', (e) => { S.bg.inner = e.target.checked; analyze(false); });

  // 衣服
  on('tpl', 'change', (e) => { S.tplId = e.target.value; S.place = {}; S.widths = {}; R.gcache.clear(); const t = tpl(), b = S.table.find((r) => r.id === t.baseSize); if (b && !b.on) { b.on = true; renderTable(); } schedule(0); });
  on('btn-tpl-del', 'click', () => { const t = tpl(); if (t.builtin) return; R.templates = R.templates.filter((x) => x !== t); S.tplId = 'tee'; R.gcache.clear(); saveTemplates(); toast(`已刪除版型「${t.name}」`); schedule(0); });
  on('sizes', 'click', (e) => { const b = e.target.closest('[data-size]'); if (b) { S.size = b.dataset.size; schedule(0); } });
  on('fabrics', 'click', (e) => { const b = e.target.closest('[data-hex]'); if (b) { S.fabric = b.dataset.hex; if (tpl().photo) S.usePhoto = false; R.gcache.clear(); schedule(0); } });
  on('fabric-custom', 'change', (e) => { S.fabric = e.target.value; if (tpl().photo) S.usePhoto = false; R.gcache.clear(); schedule(0); });
  on('use-photo', 'change', (e) => { S.usePhoto = e.target.checked; R.gcache.clear(); schedule(0); });
  on('pos', 'click', (e) => { const b = e.target.closest('[data-v]'); if (b) { S.pos = b.dataset.v; R.side = POSITIONS[S.pos].side; if (R.stage) R.stage.setSide(R.side); $('btn-side').textContent = R.side === 'back' ? '看正面' : '看背面'; schedule(0); } });
  on('table', 'change', (e) => {
    const el = e.target, r = S.table[+el.dataset.i], f = el.dataset.f; if (!r) return;
    if (f === 'on') { if (!el.checked && rows().length <= 1) { el.checked = true; toast('至少要保留一個尺碼。'); return; } r.on = el.checked; }
    else if (f === 'label') r.label = el.value.trim().slice(0, 8) || r.id;
    else if (f === 'group') r.group = el.value;
    else { const v = parseFloat(el.value); if (!(v >= 5 && v <= 150)) { el.value = r[f]; return; } r[f] = v; }
    R.gcache.clear(); schedule(0);
  });
  on('btn-table-reset', 'click', () => { S.table = clone(SIZE_TABLE); R.gcache.clear(); renderTable(); schedule(0); });
  on('file-csv', 'change', async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    const lines = (await f.text()).split(/\r?\n/).map((l) => l.split(/[,\t;]/).map((c) => c.trim())).filter((l) => l.length >= 3 && l[0]);
    const out = [];
    for (const l of lines) { const n = l.slice(1).map(parseFloat); if (!(n[0] > 0 && n[1] > 0)) continue; const chest = n[0], length = n[1]; out.push({ id: 'c' + out.length, label: l[0].slice(0, 8), group: GROUPS[Math.min(3, Math.floor(out.length / 2))], on: true, chest, length, shoulder: n[2] > 0 ? n[2] : Math.round(chest * 0.9), sleeve: n[3] > 0 ? n[3] : Math.round(chest * 0.39), youth: chest < 44 }); if (out.length >= 12) break; }
    if (!out.length) { toast('CSV 裡沒有讀到尺寸。每一列請寫：尺碼、胸寬、衣長、肩寬、袖長。', 6000); return; }
    S.table = out; S.size = out[Math.min(1, out.length - 1)].id; R.gcache.clear(); renderTable(); schedule(0); toast(`已讀入 ${out.length} 個尺碼`);
  });

  // 版型上傳
  on('file-tpl', 'change', (e) => { if (e.target.files[0]) tplOpen(e.target.files[0]); });
  on('tpl-tol', 'change', () => { try { tplParse(); T.manualChest = false; tplAuto(false); tplDraw(); } catch (e) { tplError(e); } });
  on('tpl-unit', 'change', () => { try { tplParse(); T.manualChest = false; tplAuto(true); tplDraw(); } catch (e) { tplError(e); } });
  on('tpl-rot', 'click', () => { T.rot = (T.rot + 1) % 4; T.manualChest = false; T.mirror = !!P.foldSide(P.orientPiece(T.pieces[T.front].pts, { rot: T.rot, flip: T.flip })); tplAuto(true); tplDraw(); });
  on('tpl-flip', 'click', () => { T.flip = !T.flip; T.manualChest = false; tplAuto(true); tplDraw(); });
  on('tpl-mirror', 'change', (e) => { T.mirror = e.target.checked; T.manualChest = false; tplAuto(true); tplDraw(); });
  on('tpl-pieces', 'click', (e) => {
    const b = e.target.closest('[data-piece]'); if (!b) return;
    const i = +b.dataset.piece;
    if (i === T.front) { if (T.pieces.length > 1) { T.back = i; T.front = T.pieces.findIndex((_, j) => j !== i); } }
    else if (i === T.back) T.back = -1; else T.front = i;
    if (T.back === T.front) T.back = -1;
    T.manualChest = false; T.mirror = !!P.foldSide(P.orientPiece(T.pieces[T.front].pts, { rot: T.rot, flip: T.flip })); tplAuto(true); tplDraw();
  });
  on('tpl-kind', 'click', (e) => { const b = e.target.closest('[data-v]'); if (b) { T.kind = b.dataset.v; tplDraw(); } });
  on('tpl-base', 'change', (e) => { T.base = e.target.value; if (!T.real) { const r = S.table.find((x) => x.id === T.base); if (r) $('tpl-chest').value = r.chest; } });
  on('tpl-save', 'click', tplSave);
  on('tpl-cancel', 'click', () => { T.active = false; $('tpl-edit').hidden = true; $('file-tpl').value = ''; });
  const ts = $('tpl-svg'); let tdrag = false;
  ts.addEventListener('pointerdown', (e) => { if (e.target.id === 'tpl-grab' || e.target.id === 'tpl-line') { tdrag = true; ts.setPointerCapture(e.pointerId); } });
  ts.addEventListener('pointermove', (e) => { if (!tdrag) return; const b = P.bounds(tplOutline(T.front)); T.chestY = clamp(svgPoint(ts, e).y, b[1] + 1, b[3] - 1); T.manualChest = true; if (T.real) { const s = P.spanAround(tplOutline(T.front), T.chestY); if (s) $('tpl-chest').value = Math.round((s[1] - s[0]) / 5) / 2; } tplDraw(); });
  const tend = () => { tdrag = false; };
  ts.addEventListener('pointerup', tend); ts.addEventListener('pointercancel', tend);

  // 位置與尺寸
  const setW = (mm) => { S.widths[S.pos + '|' + row().group] = clamp(mm, 20, 600); renderPlace(); renderChips(); pushStage(); schedule(260); };
  on('w-cm', 'change', (e) => { const v = parseFloat(e.target.value); if (v > 0) setW(v * 10); });
  on('w-range', 'input', (e) => setW(+e.target.value));
  on('btn-w-rec', 'click', () => setW(recWidth(row().group)));
  on('btn-w-max', 'click', () => setW(Math.floor(bedMaxWidth() * 2) / 2));
  on('btn-pos-reset', 'click', () => { delete S.place[S.pos]; delete S.widths[S.pos + '|' + row().group]; schedule(0); });
  const setPlace = (dx, dy) => { S.place[S.pos] = { dx, dy }; renderPlace(); renderDots(); pushStage(); save(); };
  on('top-cm', 'change', (e) => { const v = parseFloat(e.target.value), pl = placement(); if (Number.isFinite(v)) setPlace((S.place[S.pos] || { dx: 0 }).dx, v * 10 / pl.k - pl.base); });
  on('off-cm', 'change', (e) => { const v = parseFloat(e.target.value), pl = placement(); if (Number.isFinite(v)) setPlace(v * 10 / pl.k - pl.pos.cx, (S.place[S.pos] || { dy: 0 }).dy); });
  on('bed', 'change', (e) => { S.bed = e.target.value; schedule(0); });
  const ps = $('place-svg'); let drag = null;
  ps.addEventListener('pointerdown', (e) => {
    if (e.target.id !== 'pl-rect' && e.target.id !== 'pl-handle') return;
    const pl = placement(), cur = S.place[S.pos] || { dx: 0, dy: 0 };
    drag = { mode: e.target.id === 'pl-handle' ? 'size' : 'move', p0: svgPoint(ps, e), dx: cur.dx, dy: cur.dy, k: pl.k, cx: pl.cx };
    ps.setPointerCapture(e.pointerId); e.preventDefault();
  });
  ps.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = svgPoint(ps, e);
    if (drag.mode === 'move') setPlace(drag.dx + (p.x - drag.p0.x) / drag.k, drag.dy + (p.y - drag.p0.y) / drag.k);
    else setW(Math.max(20, 2 * (p.x - drag.cx)));
  });
  const pend = () => { drag = null; };
  ps.addEventListener('pointerup', pend); ps.addEventListener('pointercancel', pend);

  // 分色
  on('k', 'click', (e) => { const b = e.target.closest('[data-v]'); if (b) { S.k = +b.dataset.v; analyze(false); } });
  on('tone-mode', 'click', (e) => { const b = e.target.closest('[data-v]'); if (b && b.dataset.v !== S.tone.mode) { S.tone.mode = b.dataset.v; syncInks(); schedule(0); } });
  on('tone-style', 'click', (e) => { const b = e.target.closest('[data-v]'); if (b) { S.tone.style = b.dataset.v; schedule(0); } });
  for (const [id, key, unit] of [['tone-pitch', 'pitch', ' 公釐'], ['tone-angle', 'angle', '°'], ['tone-lo', 'lo', '%'], ['tone-hi', 'hi', '%']]) {
    on(id, 'input', (e) => { $(id + '-v').textContent = `${+e.target.value}${unit}`; });
    on(id, 'change', (e) => { S.tone[key] = +e.target.value; schedule(0); });
  }
  on('tone-dash', 'change', (e) => { S.tone.dash = e.target.checked; schedule(0); });
  on('tone-invert', 'change', (e) => { S.tone.invert = e.target.checked; syncInks(); schedule(0); });
  on('tone-notes', 'click', (e) => {
    const b = e.target.closest('[data-act]'); if (!b) return;
    if (b.dataset.act === 'tone-sample') toneSample();
    else if (b.dataset.act === 'one-color') { S.k = 1; analyze(false); }
  });
  on('colors', 'change', (e) => {
    const el = e.target, c = S.colors[+el.dataset.i]; if (!c) return;
    if (el.dataset.solid) c.solid = el.checked; else if (el.type === 'checkbox') c.print = el.checked; else if (el.type === 'color') c.ink = el.value;
    else { c.into = +el.value; if (c.into >= 0) S.colors.forEach((o) => { if (o.into === +el.dataset.i) o.into = -1; }); }
    schedule(0);
  });
  on('base', 'click', (e) => { const b = e.target.closest('[data-v]'); if (b) { S.base = b.dataset.v; schedule(0); } });
  on('fix', 'change', (e) => { S.fix = e.target.checked; schedule(0); });

  // 舞台下方
  on('strip', 'click', (e) => { const b = e.target.closest('[data-plate]'); if (!b) return; S.plate = +b.dataset.plate; renderStrip(); if (S.step === 'check') drawMask(); if (R.stage && (S.view === 'plates' || S.view === 'printer')) { R.stage.focusPlate(S.plate); syncDock(); } });
  on('btn-play', 'click', () => { if (!R.stage) return; if (R.stage.playing) R.stage.pause(); else { if (+$('tl-seek').value >= 999) R.stage.seek(0); R.stage.play(); } $('btn-play').textContent = R.stage.playing ? '暫停' : '播放'; });
  on('tl-seek', 'input', (e) => { if (!R.stage) return; const t = +e.target.value / 1000; R.stage.pause(); R.stage.seek(t); if (R.tl && R.tl.stages.length) $('tl-label').textContent = R.tl.stages[stageAt(t)].label; $('btn-play').textContent = '播放'; });
  on('explode-range', 'input', (e) => { if (R.stage) R.stage.setExplode(+e.target.value / 100); });
  on('btn-side', 'click', () => { R.side = R.side === 'front' ? 'back' : 'front'; if (R.stage) R.stage.setSide(R.side); $('btn-side').textContent = R.side === 'back' ? '看正面' : '看背面'; });
  on('btn-cam', 'click', () => { if (R.stage) R.stage.resetCamera(); });
}

/* ══════ 啟動 ══════ */
async function start() {
  wire();
  await loadTemplates();
  const saved = await restore();
  applyTheme(); renderTable();
  if (window.claude && window.claude.use) window.claude.use('downloads').then((d) => { R.dl = d; }, () => { R.dl = null; });
  // 3D 舞台和第一次分色同時準備，哪個先好都可以
  import('./stage.js').then((m) => m.createStage($('stage'), { assets: 'assets/', onTick, onReady: (v) => { syncDock(); if (R.stage && v === S.view && (v === 'printer' || v === 'press')) startTimeline(); } })).then((st) => {
    R.stage = st; applyTheme(); st.setView(S.view); pushStage();
    R.side = POSITIONS[S.pos].side; st.setSide(R.side); $('btn-side').textContent = R.side === 'back' ? '看正面' : '看背面';
  }).catch(() => { $('nogl').hidden = false; $('stage').hidden = true; document.querySelector('.viewtools').hidden = true; });
  S.view = 'garment';                                   // 每次打開都先看衣服成品
  setStep(STEPS.includes(S.step) ? S.step : 'art', false);
  document.querySelectorAll('.tabs [data-view]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.view === S.view)));
  R.art = { canvas: saved || (S.artSample === 'tone' ? sampleTone() : sampleArt()) }; R.art.w = R.art.canvas.width; R.art.h = R.art.canvas.height;
  await analyze(true);
}
start();
