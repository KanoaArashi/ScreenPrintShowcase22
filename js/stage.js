/* 3D 舞台：衣服成品、網版、列印機、網印機四個視圖，共用一個繪圖器。
   畫面只在需要時重畫（轉動視角、資料改變、播放中），閒置時不耗電。
   單位：公尺，Y 朝上。衣服與版型的座標是 mm（x 置中、y 朝下），進到這裡才換算。

   用法見檔案最後的 createStage()；資料格式：
   data = { garment, fabric, side, print: { cx, cy, w, h }, set, inkAlpha, bed: { x, y }, plastic }
   garment 來自 pattern.js 的 garmentFor()，set 來自 pipeline.js 的 finishPlates()。 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { PAD, PX_PER_MM } from './imaging.js';
import { PLATE } from './stencil.js';

/* ── 小工具 ── */
const MM = 0.001, TAU = Math.PI * 2;
const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const span = (t, a, b) => clamp((t - a) / (b - a));
const ease = (t) => { t = clamp(t); return t * t * (3 - 2 * t); };
const step = (t, a, b) => ease(span(t, a, b));
const tri = (x) => { const f = x / 2 - Math.floor(x / 2); return 1 - Math.abs(f * 2 - 1); };       // 0 → 1 → 0，週期 2
/* 起步、停止平順，中段等速（氣壓缸、步進馬達走起來是等速的） */
function glide(t) {
  const a = 0.18;
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  const v = 1 / (1 - a);
  if (t < a) return 0.5 * v * t * t / a;
  if (t > 1 - a) return 1 - 0.5 * v * (1 - t) * (1 - t) / a;
  return v * (t - 0.5 * a);
}
const hexRgb = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const rgbHex = (c) => '#' + c.map((v) => Math.round(clamp(v, 0, 255)).toString(16).padStart(2, '0')).join('');
const luma = (h) => { const [r, g, b] = hexRgb(h); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
/* amt > 0 往白色靠，< 0 往黑色靠 */
const shade = (h, amt) => rgbHex(hexRgb(h).map((v) => (amt > 0 ? v + (255 - v) * amt : v * (1 + amt))));
function bounds(poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  return [x0, y0, x1, y1];
}
function disposeTree(o) {
  o.traverse((m) => { if (m.geometry && !m.userData.sharedGeometry) m.geometry.dispose(); });
  o.removeFromParent();
}

/* ══ 輪廓 → 三角網格 ══
   在輪廓上鋪一張方格，格點在輪廓內的留下，跨過輪廓的格子沿著輪廓切開（marching squares）。
   每個頂點記下「離縫線多遠」（d），之後用它決定布料鼓起多高；下擺、袖口、領口是開口不是縫線，不算。
   回傳 { x, y, d: Float32Array, index: Uint32Array, box: [x0, y0, x1, y1] }（mm） */
function gridOutline(poly, open, cell) {
  const n = poly.length, box = bounds(poly);
  const P = new Float64Array(n * 2), len2 = new Float64Array(n);
  poly.forEach((p, i) => { P[i * 2] = p[0]; P[i * 2 + 1] = p[1]; });
  for (let j = 0; j < n; j++) { const i = (j + 1) % n; len2[j] = (P[i * 2] - P[j * 2]) ** 2 + (P[i * 2 + 1] - P[j * 2 + 1]) ** 2 || 1e-9; }
  // 方格左右對稱於 x = 0：正面和（左右相反的）背面切出來的邊緣才會一模一樣，側邊不會有縫
  const half = Math.max(Math.abs(box[0]), Math.abs(box[2]));
  const nx = 2 * (Math.ceil(half / cell) + 2), ox = -((nx - 1) / 2) * cell;
  const ny = Math.ceil((box[3] - box[1]) / cell) + 4, oy = box[1] - 1.37 * cell;

  // 一個點對輪廓的關係：在不在裡面、離輪廓多遠、離縫線多遠、最近的那一段是不是開口
  const info = (px, py) => {
    let inside = false, dAll = Infinity, dSeam = Infinity, nearOpen = false;
    for (let j = 0; j < n; j++) {
      const i = j + 1 === n ? 0 : j + 1, ax = P[j * 2], ay = P[j * 2 + 1], bx = P[i * 2], by = P[i * 2 + 1];
      if ((ay > py) !== (by > py) && px < (bx - ax) * (py - ay) / (by - ay) + ax) inside = !inside;
      const dx = bx - ax, dy = by - ay, t = clamp(((px - ax) * dx + (py - ay) * dy) / len2[j]);
      const ex = px - ax - t * dx, ey = py - ay - t * dy, d2 = ex * ex + ey * ey;
      if (d2 < dAll) { dAll = d2; nearOpen = !!open[j]; }
      if (!open[j] && d2 < dSeam) dSeam = d2;
    }
    return { inside, dAll: Math.sqrt(dAll), dSeam: Math.sqrt(dSeam), nearOpen };
  };
  const phi = new Float32Array(nx * ny), seam = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const q = info(ox + i * cell, oy + j * cell);
    phi[j * nx + i] = q.inside ? q.dAll : -q.dAll;
    seam[j * nx + i] = q.dSeam;
  }

  const vx = [], vy = [], vd = [], idx = [];
  const nodeId = new Int32Array(nx * ny).fill(-1), hEdge = new Int32Array(nx * ny).fill(-1), vEdge = new Int32Array(nx * ny).fill(-1);
  const node = (k) => {
    if (nodeId[k] < 0) { nodeId[k] = vx.length; vx.push(ox + (k % nx) * cell); vy.push(oy + ((k / nx) | 0) * cell); vd.push(seam[k]); }
    return nodeId[k];
  };
  const cross = (k0, k1, store, at) => {
    if (store[at] >= 0) return store[at];
    const t = clamp(phi[k0] / (phi[k0] - phi[k1]), 0.04, 0.96);
    const x = lerp(ox + (k0 % nx) * cell, ox + (k1 % nx) * cell, t), y = lerp(oy + ((k0 / nx) | 0) * cell, oy + ((k1 / nx) | 0) * cell, t);
    const q = info(x, y);
    store[at] = vx.length; vx.push(x); vy.push(y); vd.push(q.nearOpen ? q.dSeam : 0);      // 落在縫線上的點高度是 0，前後兩片才會合起來
    return store[at];
  };
  const tri3 = (a, b, c) => idx.push(a, c, b);                 // 反過來排：從正面（+Z）看是逆時針
  for (let j = 0; j < ny - 1; j++) for (let i = 0; i < nx - 1; i++) {
    const ka = j * nx + i, kb = ka + 1, kd = ka + nx, kc = kd + 1;
    const A = phi[ka] > 0, B = phi[kb] > 0, C = phi[kc] > 0, D = phi[kd] > 0;
    if (!A && !B && !C && !D) continue;
    const p = [];
    if (A) p.push(node(ka)); if (A !== B) p.push(cross(ka, kb, hEdge, ka));
    if (B) p.push(node(kb)); if (B !== C) p.push(cross(kb, kc, vEdge, kb));
    if (C) p.push(node(kc)); if (C !== D) p.push(cross(kd, kc, hEdge, kd));
    if (D) p.push(node(kd)); if (D !== A) p.push(cross(ka, kd, vEdge, ka));
    if (p.length === 6 && A === C && A !== B) {                // 對角兩個角在裡面：切成兩個小三角
      if (A) { tri3(p[0], p[1], p[5]); tri3(p[2], p[3], p[4]); } else { tri3(p[0], p[1], p[2]); tri3(p[3], p[4], p[5]); }
      continue;
    }
    for (let k = 1; k < p.length - 1; k++) tri3(p[0], p[k], p[k + 1]);
  }
  return { x: Float32Array.from(vx), y: Float32Array.from(vy), d: Float32Array.from(vd), index: Uint32Array.from(idx), box };
}

/* 哪些邊是開口（不縫合）：下擺、袖口、領口。內建 T 恤知道確切位置；上傳的輪廓只認得出最底下的下擺。 */
function openEdges(g, poly, side) {
  const n = poly.length, open = new Uint8Array(n), box = bounds(poly);
  if (g.kind === 'piece') return open;
  if (g.neck) {
    const drop = (side === 'back' ? g.neck.back : g.neck.front) + 0.5, far = Math.max(Math.abs(box[0]), Math.abs(box[2])) - 0.5;
    for (let j = 0; j < n; j++) {
      const a = poly[j], b = poly[(j + 1) % n];
      if (a[1] >= g.length - 0.5 && b[1] >= g.length - 0.5) open[j] = 1;                                   // 下擺
      else if (Math.abs(a[0]) <= g.neck.half + 0.5 && Math.abs(b[0]) <= g.neck.half + 0.5 && a[1] <= drop && b[1] <= drop) open[j] = 1;   // 領口
      else if ((Math.abs(a[0]) >= far && b[1] > a[1]) || (Math.abs(b[0]) >= far && a[1] > b[1])) open[j] = 1;   // 袖口：從袖子最外側的點往下的那一段
    }
    return open;
  }
  const y = box[3] - 0.04 * (box[3] - box[1]);
  for (let j = 0; j < n; j++) if (poly[j][1] >= y && poly[(j + 1) % n][1] >= y) open[j] = 1;
  return open;
}

/* 網格 + 形狀函式 → BufferGeometry。fn(x, y, d) 回傳 [X, Y, Z]（公尺）。UV：輪廓外框的左上角是 (0, 0)、右下角是 (1, 1)。 */
function shapeGeometry(flat, fn, old) {
  const n = flat.x.length, pos = new Float32Array(n * 3), [x0, y0, x1, y1] = flat.box;
  for (let i = 0; i < n; i++) { const p = fn(flat.x[i], flat.y[i], flat.d[i]); pos[i * 3] = p[0]; pos[i * 3 + 1] = p[1]; pos[i * 3 + 2] = p[2]; }
  if (old && old.getAttribute('position').count === n) {       // 同一張網格只是換形狀：直接改寫位置
    old.getAttribute('position').array.set(pos); old.getAttribute('position').needsUpdate = true;
    old.computeVertexNormals(); old.computeBoundingSphere(); old.computeBoundingBox();
    return old;
  }
  const uv = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) { uv[i * 2] = (flat.x[i] - x0) / (x1 - x0); uv[i * 2 + 1] = (flat.y[i] - y0) / (y1 - y0); }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setIndex(new THREE.BufferAttribute(flat.index, 1));
  geo.computeVertexNormals();
  return geo;
}

/* ══ 布料貼圖 ══
   畫在一張和衣服外框同比例的畫布上：布色、細微的針織顆粒；內建款再加領口羅紋和車縫線；有照片就把照片貼上去。 */
let grain = null;
function grainTile() {
  if (grain) return grain;
  grain = document.createElement('canvas');
  grain.width = grain.height = 96;
  const g = grain.getContext('2d'), im = g.createImageData(96, 96);
  let s = 12345;
  for (let i = 0; i < 96 * 96; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    const v = (s >>> 24) / 255, row = ((i / 96) | 0) % 2;
    im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v > 0.5 ? 255 : 0;
    im.data[i * 4 + 3] = 10 + 26 * Math.abs(v - 0.5) + (row ? 6 : 0);
  }
  g.putImageData(im, 0, 0);
  return grain;
}
function drawFabric(canvas, g, poly, side, fabric) {
  const [x0, y0, x1, y1] = bounds(poly), w = x1 - x0, h = y1 - y0;
  const ppm = Math.min(2, 2048 / Math.max(w, h));
  canvas.width = Math.max(8, Math.ceil(w * ppm)); canvas.height = Math.max(8, Math.ceil(h * ppm));
  const c = canvas.getContext('2d');
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.fillStyle = fabric; c.fillRect(0, 0, canvas.width, canvas.height);
  c.fillStyle = c.createPattern(grainTile(), 'repeat'); c.fillRect(0, 0, canvas.width, canvas.height);
  c.setTransform(ppm, 0, 0, ppm, -x0 * ppm, -y0 * ppm);       // 之後都用衣服的 mm 座標畫
  if (g.photo && side === 'front') {
    const b = g.photo.box;
    try { c.drawImage(g.photo.canvas, b[0], b[1], b[2] - b[0], b[3] - b[1]); } catch (e) { /* 照片還沒準備好就先只畫布色 */ }
  }
  if (!g.neck || g.kind === 'piece') return;
  const light = luma(fabric) > 0.45, k = g.chest / 510;
  const line = light ? shade(fabric, -0.2) : shade(fabric, 0.22), rib = light ? shade(fabric, -0.055) : shade(fabric, 0.07);
  // 領口羅紋：沿著領口線畫一條兩倍寬的帶子，露在衣服裡面的那一半就是羅紋
  const drop = (side === 'back' ? g.neck.back : g.neck.front) + 0.5;
  const neck = poly.filter((p) => Math.abs(p[0]) <= g.neck.half + 0.5 && p[1] <= drop).sort((a, b) => a[0] - b[0]);
  const path = () => { c.beginPath(); neck.forEach((p, i) => (i ? c.lineTo(p[0], p[1]) : c.moveTo(p[0], p[1]))); };
  c.lineJoin = c.lineCap = 'round';
  path(); c.strokeStyle = line; c.lineWidth = 2 * g.neck.rib + 2.4 * k; c.stroke();
  path(); c.strokeStyle = rib; c.lineWidth = 2 * g.neck.rib; c.stroke();
  // 車縫線：下擺和兩個袖口
  c.strokeStyle = line; c.lineWidth = 1.1 * k; c.setLineDash([5 * k, 3 * k]);
  c.beginPath(); c.moveTo(-g.chest / 2, g.length - 22 * k); c.lineTo(g.chest / 2, g.length - 22 * k); c.stroke();
  let ti = 0;
  poly.forEach((p, i) => { if (p[0] > poly[ti][0]) ti = i; });
  const T = poly[ti], U = poly[(ti + 1) % poly.length], S = poly[(ti - 1 + poly.length) % poly.length];
  const sl = Math.hypot(S[0] - T[0], S[1] - T[1]) || 1, ix = (S[0] - T[0]) / sl * 18 * k, iy = (S[1] - T[1]) / sl * 18 * k;
  for (const m of [1, -1]) { c.beginPath(); c.moveTo(m * (T[0] + ix), T[1] + iy); c.lineTo(m * (U[0] + ix), U[1] + iy); c.stroke(); }
  c.setLineDash([]);
}

/* ══ 主程式 ══ */
export async function createStage(canvas, opts = {}) {
  const assetBase = opts.assets || 'assets/';
  const onTick = opts.onTick || (() => {}), onReady = opts.onReady || (() => {});
  const reduced = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  /* ── 繪圖器、燈光、地面 ── */
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.toneMapping = THREE.NeutralToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.localClippingEnabled = true;
  const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());

  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#e8ecea');
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 0.8;
  pmrem.dispose();

  const camera = new THREE.PerspectiveCamera(32, 1, 0.03, 60);
  camera.position.set(0, 1, 3);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.09;
  controls.zoomSpeed = 0.8;

  const key = new THREE.DirectionalLight(0xffffff, 2.1);
  key.castShadow = true;
  key.shadow.mapSize.set(2048, 2048);
  key.shadow.bias = -0.0003;
  key.shadow.normalBias = 0.003;
  const fill = new THREE.DirectionalLight(0xdfe9ff, 0.55);
  scene.add(key, key.target, fill, fill.target);

  // 地面：一圈往外淡掉的亮暈，加上只畫影子的平面；顏色跟著頁面主題走
  const haloCv = document.createElement('canvas');
  haloCv.width = haloCv.height = 256;
  const haloTex = new THREE.CanvasTexture(haloCv);
  haloTex.colorSpace = THREE.SRGBColorSpace;
  const halo = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({ map: haloTex, transparent: true, depthWrite: false, toneMapped: false }));
  halo.rotation.x = -Math.PI / 2; halo.renderOrder = -10;
  const catcher = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.ShadowMaterial({ opacity: 0.2, color: 0x000000 }));
  catcher.rotation.x = -Math.PI / 2; catcher.position.y = 0.0005; catcher.receiveShadow = true; catcher.renderOrder = -9;
  scene.add(halo, catcher);
  let theme = { dark: false, bg: '#e8ecea' };
  function applyTheme() {
    scene.background.set(theme.bg);
    const g = haloCv.getContext('2d'), c = hexRgb(shade(theme.bg, theme.dark ? 0.1 : 0.45)).join(',');
    g.clearRect(0, 0, 256, 256);
    const grad = g.createRadialGradient(128, 128, 0, 128, 128, 128);
    grad.addColorStop(0, `rgba(${c},1)`); grad.addColorStop(0.45, `rgba(${c},0.6)`); grad.addColorStop(1, `rgba(${c},0)`);
    g.fillStyle = grad; g.fillRect(0, 0, 256, 256);
    haloTex.needsUpdate = true;
    catcher.material.opacity = theme.dark ? 0.42 : 0.2;
    scene.environmentIntensity = theme.dark ? 0.7 : 0.8;
  }
  applyTheme();

  /* ── 重畫排程 ── */
  let raf = 0, playing = false, lastNow = 0, tween = null, disposed = false;
  const invalidate = () => { if (!raf && !disposed) raf = requestAnimationFrame(frame); };
  controls.addEventListener('change', invalidate);
  let auto = true;                                             // 使用者還沒動過鏡頭：資料變大變小時自動重新取景
  controls.addEventListener('start', () => { auto = false; tween = null; });
  function frame(now) {
    raf = 0;
    const dt = Math.min(0.1, (now - lastNow) / 1000 || 0);
    lastNow = now;
    if (playing && cur.timeline) {
      const tl = cur.timeline();
      cur.t = Math.min(1, cur.t + dt / tl.duration);
      if (cur.t >= 1) playing = false;
      applyTime();
      onTick(cur.t, stageIndexAt(tl, cur.t));
      invalidate();
    }
    if (tween) {
      const k = ease((now - tween.t0) / tween.ms);
      camera.position.setFromSpherical(new THREE.Spherical(lerp(tween.a.radius, tween.b.radius, k), lerp(tween.a.phi, tween.b.phi, k), lerp(tween.a.theta, tween.b.theta, k))).add(controls.target);
      if (k >= 1) tween = null; else invalidate();
    }
    controls.update();
    render();
  }
  function render() {
    if (cur.follow) placeLights();
    halo.visible = catcher.visible = !cur.noFloor;
    renderer.render(scene, camera);
  }
  function resize() {
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) renderer.setSize(w, h, false);
    const was = camera.aspect;
    camera.aspect = w / h; camera.updateProjectionMatrix();
    if (auto && Math.abs(was - camera.aspect) > 0.01) frameCamera(false);
    invalidate();
  }
  const ro = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null;
  if (ro) ro.observe(canvas);

  /* ── 鏡頭 ── */
  /* 每個視圖回報 { center, radius, dir }：把半徑 radius 的球裝進畫面，從 dir 方向看過去 */
  function fitPose(f) {
    const vf = camera.fov * Math.PI / 180, hf = 2 * Math.atan(Math.tan(vf / 2) * camera.aspect);
    const dist = f.half ? Math.max(f.half[0] / Math.tan(hf / 2), f.half[1] / Math.tan(vf / 2)) * 1.17 + (f.half[2] || 0) : f.radius / Math.sin(Math.min(vf, hf) / 2);
    return { target: f.center.clone(), pos: f.center.clone().add(f.dir.clone().normalize().multiplyScalar(dist)), dist };
  }
  function frameCamera(animate) {
    const f = cur.frame();
    if (!f) return;
    const p = fitPose(f);
    controls.minDistance = p.dist * 0.12; controls.maxDistance = p.dist * 3.2;
    controls.minPolarAngle = f.polar ? f.polar[0] : 0.08; controls.maxPolarAngle = f.polar ? f.polar[1] : Math.PI * 0.53;
    if (animate && !reduced.matches) {
      controls.target.copy(p.target);
      const a = new THREE.Spherical().setFromVector3(camera.position.clone().sub(p.target)), b = new THREE.Spherical().setFromVector3(p.pos.clone().sub(p.target));
      while (b.theta - a.theta > Math.PI) b.theta -= TAU;
      while (b.theta - a.theta < -Math.PI) b.theta += TAU;
      tween = { a, b, t0: performance.now(), ms: 520 };
    } else { tween = null; controls.target.copy(p.target); camera.position.copy(p.pos); }
    auto = true;
    placeLights();
    invalidate();
  }
  /* 主燈照著目前視圖的範圍；衣服視圖的燈跟著鏡頭繞，正面背面一樣亮 */
  function placeLights() {
    const f = cur.frame();
    if (!f) return;
    const r = f.shadow || f.radius * 1.25, c = f.center;
    let az = 0.6;
    if (cur.follow) az += Math.atan2(camera.position.x - controls.target.x, camera.position.z - controls.target.z);
    const d = new THREE.Vector3(Math.sin(az) * 0.62, 0.95, Math.cos(az) * 0.62).normalize();
    key.position.copy(c).addScaledVector(d, r * 3); key.target.position.copy(c);
    const sc = key.shadow.camera;
    if (sc.right !== r || sc.far !== r * 6.5) { sc.left = -r; sc.right = r; sc.top = r; sc.bottom = -r; sc.near = r * 0.3; sc.far = r * 6.5; sc.updateProjectionMatrix(); }
    fill.position.copy(c).add(new THREE.Vector3(-Math.sin(az + 0.9) * r * 3, r * 1.2, -Math.cos(az + 0.9) * r * 3)); fill.target.position.copy(c);
    halo.scale.setScalar(Math.max(1.2, r * 2.6)); halo.position.set(c.x, 0, c.z);
    catcher.scale.setScalar(Math.max(2, r * 3)); catcher.position.set(c.x, 0.0005, c.z);
  }

  /* ── 資料與共用資源 ──
     ver 的每一項在對應的資料改變時加一；各個視圖記住自己上次看到的版本，輪到它顯示時才更新需要更新的部分。 */
  let D = null;
  const ver = { garment: 0, fabric: 0, side: 0, print: 0, set: 0, ink: 0, bed: 0, plastic: 0 };
  const seenShared = {};
  const changed = (seen, ...keys) => { let c = false; for (const k of keys) if (seen[k] !== ver[k]) { seen[k] = ver[k]; c = true; } return c; };

  const sideOf = () => (D.side === 'back' ? 'back' : 'front');
  const polyOf = (side) => (side === 'back' ? (D.garment.back || D.garment.front.map(([x, y]) => [-x, y])) : D.garment.front);

  /* 衣服：兩面各一張網格（flat）、一張布料貼圖、一個材質 */
  const G = { flat: {}, canvas: {}, tex: {}, mat: {}, box: {} };
  function fabricMaterial(tex) {
    return new THREE.MeshPhysicalMaterial({ map: tex, roughness: 0.94, metalness: 0, sheen: 0.55, sheenRoughness: 0.7, sheenColor: new THREE.Color(0xffffff), side: THREE.DoubleSide });
  }
  /* 網版：每片版的幾何（一層塑膠、邊框）和油墨貼圖；整組共用一片網布 */
  const P = { plates: [], cloth: null, W: 0, H: 0, n: 0 };
  const weave = (() => {
    const cv = document.createElement('canvas');
    cv.width = cv.height = 32;
    const g = cv.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, 32, 32);
    g.fillStyle = '#b9c0bd'; g.fillRect(0, 0, 32, 6); g.fillRect(0, 0, 6, 32);
    const t = new THREE.CanvasTexture(cv);
    t.colorSpace = THREE.SRGBColorSpace; t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = maxAniso;
    return t;
  })();
  const plastic = new THREE.MeshStandardMaterial({ color: '#2f7c7a', roughness: 0.5, metalness: 0 });
  const clothMat = new THREE.MeshStandardMaterial({ color: '#f1f3f2', map: weave, roughness: 0.85, metalness: 0, transparent: true, opacity: 0.62, side: THREE.DoubleSide, depthWrite: false });

  function soupGeometry(arr) {
    const pos = new Float32Array(arr.length);
    for (let i = 0; i < arr.length; i += 3) { pos[i] = arr[i] * MM; pos[i + 1] = arr[i + 1] * MM; pos[i + 2] = arr[i + 2]; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.computeVertexNormals();
    return g;
  }
  function inkTexture(p, set) {
    const n = set.W * set.H, data = new Uint8Array(n * 4), [r, g, b] = hexRgb(p.hex);
    for (let i = 0, o = 0; i < n; i++, o += 4) { data[o] = r; data[o + 1] = g; data[o + 2] = b; data[o + 3] = p.mask[i] ? 255 : 0; }   // 整張都是油墨色，只有透明度不同，邊緣才不會發黑
    const t = new THREE.DataTexture(data, set.W, set.H, THREE.RGBAFormat);
    t.colorSpace = THREE.SRGBColorSpace; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter; t.generateMipmaps = true; t.anisotropy = maxAniso;
    t.needsUpdate = true;
    return t;
  }
  /* 油墨貼圖對到衣服的 UV：貼圖（含四周留白）蓋住圖案方框，方框外是透明的 */
  function placeInk(tex, box) {
    const s = D.set, pr = D.print, mmW = s.W / PX_PER_MM * (pr.w / s.wMm), mmH = s.H / PX_PER_MM * (pr.h / s.hMm);
    tex.repeat.set((box[2] - box[0]) / mmW, (box[3] - box[1]) / mmH);
    tex.offset.set((box[0] - (pr.cx - mmW / 2)) / mmW, (box[1] - (pr.cy - mmH / 2)) / mmH);
  }
  function shared() {
    if (changed(seenShared, 'garment')) {
      seenShared.fabric = -1;
      const g = D.garment, sides = g.kind === 'piece' ? [sideOf()] : ['front', 'back'];
      G.flat = {}; G.box = {};
      for (const side of sides) {
        const poly = polyOf(side), b = bounds(poly);
        const cell = clamp(Math.max(b[2] - b[0], b[3] - b[1]) / 130, 4.1, 7.3);
        G.flat[side] = gridOutline(poly, openEdges(g, poly, side), cell);
        G.box[side] = G.flat[side].box;
      }
      G.pieceSide = g.kind === 'piece' ? sideOf() : null;
    } else if (D.garment.kind === 'piece' && G.pieceSide !== sideOf()) { ver.garment++; return shared(); }
    if (changed(seenShared, 'fabric')) {
      for (const side of Object.keys(G.flat)) {
        if (!G.canvas[side]) {
          G.canvas[side] = document.createElement('canvas');
          G.tex[side] = new THREE.CanvasTexture(G.canvas[side]);
          G.tex[side].flipY = false; G.tex[side].colorSpace = THREE.SRGBColorSpace; G.tex[side].anisotropy = maxAniso;
          G.mat[side] = fabricMaterial(G.tex[side]);
        }
        const before = G.canvas[side].width + 'x' + G.canvas[side].height;
        drawFabric(G.canvas[side], D.garment, polyOf(side), side, D.fabric);
        if (before !== G.canvas[side].width + 'x' + G.canvas[side].height) {      // 畫布大小變了：貼圖要重新建立
          G.tex[side].dispose();
          G.tex[side] = new THREE.CanvasTexture(G.canvas[side]);
          G.tex[side].flipY = false; G.tex[side].colorSpace = THREE.SRGBColorSpace; G.tex[side].anisotropy = maxAniso;
          G.mat[side].map = G.tex[side];
        }
        G.tex[side].needsUpdate = true;
        G.mat[side].sheenColor.set(shade(D.fabric, 0.5));
      }
    }
    if (changed(seenShared, 'set') && D.set) {
      P.plates.forEach((p) => { p.layer.dispose(); p.rim.dispose(); p.tex.dispose(); });
      if (P.cloth) P.cloth.dispose();
      const s = D.set;
      P.W = s.plateW * MM; P.H = s.plateH * MM; P.n = s.plates.length;
      P.plates = s.plates.map((p) => ({ layer: soupGeometry(p.parts.layer), rim: soupGeometry(p.parts.rim), tex: inkTexture(p, s), hex: p.hex, kind: p.kind }));
      P.cloth = new THREE.PlaneGeometry(P.W - 0.003, P.H - 0.003);
      const uv = P.cloth.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * P.W / 0.0025, uv.getY(i) * P.H / 0.0025);   // 示意用的 2.5 mm 網格
      seenShared.print = -1;
    }
    if (changed(seenShared, 'print', 'side') | (seenShared.inkBox !== G.box[sideOf()])) {
      seenShared.inkBox = G.box[sideOf()];
      if (D.set && seenShared.inkBox) P.plates.forEach((p) => placeInk(p.tex, seenShared.inkBox));
    }
    if (changed(seenShared, 'plastic')) plastic.color.set(D.plastic || '#2f7c7a');
  }

  /* 一塊模板（模板自己的座標：X 向右、Y 向圖案上緣、Z 是厚度方向，Z = 0 是貼著被印物的那一面） */
  function makeStencil(i, mats = {}) {
    const p = P.plates[i], g = new THREE.Group(), T = PLATE.layer * MM;
    const part = (geo, mat, z, sz) => { const m = new THREE.Mesh(geo, mat); m.position.z = z; if (sz) m.scale.z = sz; m.castShadow = true; m.receiveShadow = true; m.userData.sharedGeometry = true; g.add(m); return m; };
    g.userData.layer1 = part(p.layer, mats.layer1 || mats.plastic || plastic, 0, T);
    g.userData.layer2 = part(p.layer, mats.layer2 || mats.plastic || plastic, T, T);
    g.userData.rim = part(p.rim, mats.rim || mats.plastic || plastic, 2 * T, (PLATE.rimH - PLATE.thick) * MM);
    const cloth = part(P.cloth, mats.cloth || clothMat, T);
    cloth.castShadow = false; cloth.renderOrder = 21;
    g.userData.cloth = cloth;
    return g;
  }

  /* ── 機台模型（第一次切到那個視圖才載入；載不到就用簡化的方塊代替，動畫照常） ── */
  const loader = new GLTFLoader();
  const models = {};
  function loadModel(key) {
    if (models[key]) return models[key].promise;
    const m = models[key] = { nodes: {}, scene: null, ok: false };
    m.promise = loader.loadAsync(assetBase + key + '.glb').then((gltf) => {
      const json = gltf.parser.json, assoc = gltf.parser.associations;
      gltf.scene.traverse((o) => {
        o.userData.base = { position: o.position.clone(), quaternion: o.quaternion.clone(), scale: o.scale.clone() };
        if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
        const a = assoc.get(o);
        let name = o.name;
        if (a && a.nodes !== undefined && json.nodes[a.nodes] && json.nodes[a.nodes].name) name = json.nodes[a.nodes].name;   // 用檔案裡的原始名稱
        else if (a && a.nodes === undefined) name = '';
        if (name && !m.nodes[name]) m.nodes[name] = o;
      });
      m.scene = gltf.scene; m.ok = true;
      return m;
    }, (err) => { console.warn('[stage] 載不到 ' + key + '.glb，改用簡化模型', err && err.message ? err.message : err); return m; });
    return m.promise;
  }
  const box = (w, h, d, mat, x = 0, y = 0, z = 0) => { const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); m.position.set(x, y, z); m.castShadow = m.receiveShadow = true; return m; };
  const keepBase = (o) => { o.traverse((c) => { c.userData.base = { position: c.position.clone(), quaternion: c.quaternion.clone(), scale: c.scale.clone() }; }); return o; };
  const meshesOf = (o) => { const out = []; if (o) o.traverse((c) => { if (c.isMesh) out.push(c); }); return out; };
  const grey = () => new THREE.MeshStandardMaterial({ color: 0x9da3a0, roughness: 0.6, metalness: 0.1 });
  const dark = () => new THREE.MeshStandardMaterial({ color: 0x3b3f41, roughness: 0.5, metalness: 0.5 });

  /* ══ 視圖一：衣服成品 ══ */
  function hangShape(g, side) {
    const k = g.chest / 510;
    if (g.kind === 'piece') return (x, y) => [x * MM, -y * MM, 2.5 * k * Math.sin(x / (0.2 * g.chest) * TAU + 1) * clamp(y / g.length) * MM];     // 裁片：平的，只有一點點波浪
    const T = 0.045 * g.chest, lam = 0.11 * g.chest, amp = 0.009 * g.chest, per = 0.24 * g.chest, ph = side === 'back' ? 2.1 : 0.4;
    return (x, y, d) => {
      const rise = 1 - Math.exp(-d / lam), low = ease((y - g.chestY) / (g.length - g.chestY));
      return [x * MM, -y * MM, (T * rise + amp * low * rise * Math.sin(x / per * TAU + ph)) * MM];     // 中間鼓起來，越靠下擺越有垂墜的波浪
    };
  }
  /* 油墨是「整件衣服的表面再畫一次」：同一份網格，所以一定貼合、也不會超出衣服；貼圖範圍以外的地方直接不畫 */
  const cutOutside = (m) => {
    m.onBeforeCompile = (sh) => { sh.fragmentShader = sh.fragmentShader.replace('#include <map_fragment>', '#include <map_fragment>\n\tif ( vMapUv.x < 0.0 || vMapUv.x > 1.0 || vMapUv.y < 0.0 || vMapUv.y > 1.0 ) discard;'); };
    m.customProgramCacheKey = () => 'cut-outside';
    return m;
  };
  const decalMaterial = (i, extra = {}) => cutOutside(new THREE.MeshStandardMaterial({ map: P.plates[i].tex, transparent: true, opacity: P.plates[i].kind === 'base' ? 1 : D.inkAlpha,
    roughness: 0.6, metalness: 0, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -(i + 1), polygonOffsetUnits: -2 * (i + 1), ...extra }));
  function makeGarmentView() {
    const group = new THREE.Group(), front = new THREE.Group(), back = new THREE.Group(), seen = {};
    back.rotation.y = Math.PI;                                 // 背面那一片是「從背後看」的座標，轉 180° 就和正面對齊
    group.add(front, back);
    const surf = {};
    let decals = [], lookBack = false, fr = null;
    return {
      group, follow: true, noFloor: true, t: 0,
      sync() {
        shared();
        const g = D.garment, piece = g.kind === 'piece';
        if (changed(seen, 'garment')) {
          for (const s of ['front', 'back']) if (surf[s]) { disposeTree(surf[s]); surf[s] = null; }
          for (const side of Object.keys(G.flat)) {
            const m = new THREE.Mesh(shapeGeometry(G.flat[side], hangShape(g, side)), G.mat[side]);
            m.castShadow = m.receiveShadow = true;
            (piece || side === 'front' ? front : back).add(m);
            surf[side] = m;
          }
          const b = G.box[Object.keys(G.flat)[0]];
          group.position.y = 1 + (b[1] + b[3]) / 2 * MM;       // 衣服的中心固定在離地 1 公尺，換尺碼時不會上下跳
          fr = { cx: piece ? (b[0] + b[2]) / 2 * MM : 0, r: Math.hypot(b[2] - b[0], b[3] - b[1]) / 2 * MM, half: [(b[2] - b[0]) / 2 * MM, (b[3] - b[1]) / 2 * MM, 0.03] };
          if (piece) lookBack = false;
          seen.set = -1;
        }
        if (changed(seen, 'set', 'side')) {
          decals.forEach((m) => { m.material.dispose(); m.removeFromParent(); });
          decals = [];
          const on = surf[sideOf()];
          if (D.set && on) P.plates.forEach((p, i) => {
            const m = new THREE.Mesh(on.geometry, decalMaterial(i));
            m.renderOrder = i + 1; m.userData.sharedGeometry = true;
            on.parent.add(m); decals.push(m);
          });
          seen.ink = ver.ink;
        }
        if (changed(seen, 'ink')) decals.forEach((m, i) => { m.material.opacity = P.plates[i].kind === 'base' ? 1 : D.inkAlpha; });
      },
      frame: () => fr && { center: new THREE.Vector3(fr.cx, 1, 0), radius: fr.r, half: fr.half, dir: new THREE.Vector3(0, 0.06, lookBack ? -1 : 1), polar: [0.55, 2.05], shadow: fr.r * 1.5 },
      setSide(side) { const b = side === 'back' && D && D.garment.kind !== 'piece'; if (b !== lookBack) { lookBack = b; return true; } return false; },
    };
  }

  /* ══ 視圖二：網版 ══ 每片版立著排成一列，底下的小座是那一版的油墨色 */
  function makePlatesView() {
    const group = new THREE.Group(), seen = {};
    let items = [], explode = 0, focus = null;
    const GAP = 0.04, LEAN = 0.17, BASE = 0.014;
    const pitch = () => P.W + GAP + explode * 0.07;             // 拆開時版與版之間也拉開一點，層次才不會互相擋住
    const layout = () => items.forEach((it, i) => {
      const u = it.stencil.userData, T = PLATE.layer * MM, e = explode * 0.032;
      it.holder.position.x = (i - (P.n - 1) / 2) * pitch();
      u.layer1.position.z = -1.5 * e; u.cloth.position.z = T - 0.5 * e; u.layer2.position.z = T + 0.5 * e; u.rim.position.z = 2 * T + 1.5 * e;
    });
    return {
      group, follow: true, t: 0,
      sync() {
        shared();
        if (!D.set) return;
        if (changed(seen, 'set')) {
          items.forEach((it) => { it.base.geometry.dispose(); it.base.material.dispose(); disposeTree(it.holder); });
          items = P.plates.map((p, i) => {
            const holder = new THREE.Group(), tilt = new THREE.Group(), stencil = makeStencil(i);
            tilt.position.y = BASE; tilt.rotation.x = -LEAN;
            stencil.position.y = P.H / 2;
            const base = box(P.W * 0.82, BASE, 0.07, new THREE.MeshStandardMaterial({ color: p.hex, roughness: 0.55 }), 0, BASE / 2, -0.012);
            tilt.add(stencil); holder.add(tilt, base); group.add(holder);
            return { holder, stencil, base };
          });
          if (focus !== null && focus >= P.n) focus = null;
          layout();
        }
      },
      frame() {
        if (!P.n) return null;
        const row = (P.n - 1) * pitch() + P.W, one = focus !== null, w = one ? P.W : row;
        return { center: new THREE.Vector3(one ? items[focus].holder.position.x : 0, BASE + P.H * 0.47, -P.H * 0.08), radius: Math.hypot(w, P.H) / 2,
          half: [w / 2 * 1.04 + explode * 0.03, P.H / 2 * 1.08, Math.min(w, P.H) * 0.3], dir: new THREE.Vector3(one ? 0.22 : 0.3, 0.26, 1), shadow: Math.max(row, P.H) * 0.8 };
      },
      setExplode(v) { explode = clamp(v); layout(); },
      focusPlate(i) { focus = i === null || i === undefined || !(i >= 0 && i < P.n) ? null : i; },
    };
  }

  /* ══ 視圖三：列印機 ══
     模板在熱床上一層一層長出來：第 1 層 → 暫停鋪網布 → 第 2 層 → 邊框 → 修掉多餘網布。
     「印到哪裡」用一個固定在噴嘴底下的裁切面表示：熱床往前送，通過噴嘴的部分才看得見。 */
  function makePrinterView() {
    const group = new THREE.Group(), seen = {};
    group.position.x = 1.65;                                   // 模型檔裡工作桌在 x = −1.65，搬到正中央
    let rig = null, own = null, focus = 0;
    const clip1 = new THREE.Plane(new THREE.Vector3(0, 0, 1), 1e3), clip2 = new THREE.Plane(new THREE.Vector3(0, 0, 1), 1e3);   // 只留下噴嘴前方（已經印好）的部分
    const mat1 = plastic.clone(), mat2 = plastic.clone(), cloth = clothMat.clone(), excessMat = clothMat.clone(), tapeMat = new THREE.MeshStandardMaterial({ color: 0x3f83c8, roughness: 0.7 });
    mat1.clippingPlanes = [clip1]; mat2.clippingPlanes = [clip2];
    const filament = plastic.clone();
    const STAGES = [[0, '噴頭歸位，熱床就緒'], [0.05, '印第 1 層（0.2 mm）'], [0.30, '暫停，鋪上網布、四邊貼住'], [0.46, '印第 2 層，把網布夾在中間'], [0.72, '加高邊框'], [0.90, '修掉多餘的網布，取下模板']];
    function build(m) {
      if (m.ok) {
        const n = m.nodes;
        group.add(m.scene);
        ['stencil_unit', 'su_mesh_excess', 'tape_1', 'tape_2', 'tape_3', 'tape_4'].forEach((k) => { if (n[k]) n[k].visible = false; });
        ['prn_filament', 'prn_x_filament_strand'].forEach((k) => meshesOf(n[k]).forEach((c) => { c.material = filament; }));
        rig = { root: n.printer_root, bed: n.prn_bed, gantry: n.prn_gantry, head: n.prn_head, laptop: n.laptop_base, bedY: n.prn_bed.position.y };
      } else {
        const root = new THREE.Group(), bed = new THREE.Group(), gantry = new THREE.Group(), head = new THREE.Group();
        root.position.set(-1.65, 0, 0);
        bed.position.y = 0.11; bed.add(box(0.31, 0.003, 0.31, dark(), 0, -0.0015, 0));
        head.add(box(0.06, 0.09, 0.05, grey(), 0, 0.19, 0.01));
        const tip = new THREE.Mesh(new THREE.ConeGeometry(0.006, 0.03, 12), dark()); tip.rotation.x = Math.PI; tip.position.y = 0.1252; head.add(tip);
        gantry.add(head, box(0.6, 0.04, 0.04, grey(), 0, 0.22, -0.04));
        root.add(box(0.52, 0.06, 0.54, grey(), 0, 0.03, 0), box(0.04, 0.5, 0.04, grey(), -0.295, 0.31, -0.04), box(0.04, 0.5, 0.04, grey(), 0.295, 0.31, -0.04), bed, gantry);
        group.add(keepBase(root));
        rig = { root, bed, gantry, head, laptop: null, bedY: 0.11 };
      }
      rig.holder = new THREE.Group();
      rig.root.add(rig.holder);
    }
    function rebuild() {
      if (own) { disposeTree(own.flat); disposeTree(own.excess); own.tapes.forEach(disposeTree); }
      focus = clamp(focus, 0, P.n - 1);
      const flat = new THREE.Group(), stencil = makeStencil(focus, { layer1: mat1, layer2: mat2, cloth });
      flat.rotation.x = -Math.PI / 2;                          // 平放：模板的 Y（圖案上緣）朝機台後方，Z（厚度）朝上
      flat.add(stencil);
      const eg = new THREE.PlaneGeometry(P.W + 0.03, P.H + 0.03), uv = eg.getAttribute('uv');
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (P.W + 0.03) / 0.0025, uv.getY(i) * (P.H + 0.03) / 0.0025);
      const excess = new THREE.Mesh(eg, excessMat);
      excess.rotation.x = -Math.PI / 2; excess.renderOrder = 21;
      const tapes = [-1, 1].flatMap((sx) => [-1, 1].map((sz) => {
        const t = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.0003, 0.05), tapeMat);
        t.position.set(sx * (P.W / 2 + 0.015), 0.00045, sz * P.H * 0.27);
        return t;
      }));
      rig.holder.add(flat, excess, ...tapes);
      own = { flat, stencil, excess, tapes };
    }
    return {
      group, t: 0, ready: false,
      async init() { build(await loadModel('printer')); this.ready = true; },
      sync() {
        shared();
        if (!this.ready || !D.set) return;
        if (changed(seen, 'set')) { rebuild(); seen.bed = -1; }
        if (changed(seen, 'bed')) {
          const s = (Math.max(D.bed.x, D.bed.y) + 10) / 310;   // 模型的熱床是 310 mm 見方，整台等比例放大縮小
          rig.s = s;
          rig.root.scale.setScalar(s);
          rig.bed.scale.set((D.bed.x + 10) / 310 / s, 1, (D.bed.y + 10) / 310 / s);
          rig.holder.scale.setScalar(1 / s);                   // 模板是實際尺寸，不跟著機台縮放
          if (rig.laptop) rig.laptop.position.x = rig.laptop.userData.base.position.x - Math.max(0, s - 1) * 0.32;
        }
        if (changed(seen, 'plastic')) { [mat1, mat2, filament].forEach((m) => m.color.copy(plastic.color)); }
      },
      timeline: () => ({ duration: 26, stages: STAGES.map(([t, label]) => ({ t, label })) }),
      apply(t) {
        if (!this.ready || !own) return;
        const W = P.W, H = P.H, T = PLATE.layer * MM, s = rig.s, rimH = (PLATE.rimH - PLATE.thick) * MM, rw = PLATE.rimW * MM;
        const p0 = ease(span(t, 0, 0.05)), p1 = span(t, 0.05, 0.30), pm = span(t, 0.30, 0.46), p2 = span(t, 0.46, 0.72), pr = span(t, 0.72, 0.90), pd = span(t, 0.90, 1);
        let bz, hx, gy;                                        // 熱床前後位置、噴頭左右位置、龍門高度（實際公尺）
        // 熱床由後往前送：模板前緣先到噴嘴底下，印好的部分朝著鏡頭長出來
        if (t < 0.05) { bz = -H / 2 * p0; hx = -W / 2 * p0; gy = 0.03 * (1 - p0); }
        else if (t < 0.30) { bz = lerp(-H / 2, H / 2, p1); hx = (tri(p1 * 22) - 0.5) * W; gy = 0; }
        else if (t < 0.46) { bz = H / 2 - H * step(pm, 0.8, 1); hx = -W / 2 - 0.03 * step(pm, 0, 0.2) * (1 - step(pm, 0.8, 1)); gy = T + 0.05 * step(pm, 0, 0.2) * (1 - step(pm, 0.82, 1)); }
        else if (t < 0.72) { bz = lerp(-H / 2, H / 2, p2); hx = (tri(p2 * 22) - 0.5) * W; gy = T; }
        else if (t < 0.90) {
          const a = W - rw, b = H - rw, per = 2 * (a + b);
          let u = ((pr * 4) % 1) * per, x, z;                  // 沿著邊框中線繞：左後 → 右後 → 右前 → 左前
          if (u < a) { x = -a / 2 + u; z = -b / 2; } else if ((u -= a) < b) { x = a / 2; z = -b / 2 + u; } else if ((u -= b) < a) { x = a / 2 - u; z = b / 2; } else { x = -a / 2; z = b / 2 - (u - a); }
          const k = step(pr, 0, 0.03);
          hx = lerp(-W / 2, x, k); bz = lerp(H / 2, -z, k); gy = 2 * T + rimH * pr;
        } else { bz = lerp((H - rw) / 2, 0.36 * H, step(pd, 0, 0.4)); hx = lerp(-(W - rw) / 2, -W / 2 - 0.03, step(pd, 0, 0.3)); gy = 2 * T + rimH + 0.11 * step(pd, 0, 0.3); }
        rig.bed.position.z = rig.bed.userData.base.position.z + bz / s;
        rig.holder.position.set(0, rig.bedY, bz / s);
        rig.head.position.x = rig.head.userData.base.position.x + hx / s;
        rig.gantry.position.y = rig.gantry.userData.base.position.y + gy / s;
        // 裁切面固定在噴嘴正下方（世界座標）
        const zn = group.position.z + rig.root.position.z;
        const u = own.stencil.userData;
        u.layer1.visible = t >= 0.05; clip1.constant = p1 < 1 ? -zn : 1e3;
        u.layer2.visible = t >= 0.46; clip2.constant = p2 < 1 ? -zn : 1e3;
        u.rim.visible = pr > 0.002; u.rim.scale.z = Math.max(1e-6, rimH * pr);
        // 網布：先鋪一塊比模板大的，四邊用膠帶貼住；最後沿著模板邊緣修掉
        const trimmed = pd >= 0.45;
        own.excess.visible = pm > 0.25 && !trimmed;
        own.excess.position.y = T + 0.00006 + 0.05 * (1 - step(pm, 0.25, 0.6));
        excessMat.opacity = 0.62 * step(pm, 0.25, 0.45);
        u.cloth.visible = trimmed;
        const tk = step(pm, 0.6, 0.78) * (1 - step(pd, 0.2, 0.4));
        own.tapes.forEach((m) => { m.visible = tk > 0.01; m.scale.set(1, 1, tk); });
        // 取下：模板抬起來、朝鏡頭立起
        const up = step(pd, 0.55, 1);
        own.flat.position.y = 0.11 * up; own.flat.rotation.x = -Math.PI / 2 + 0.95 * up;
      },
      frame() {
        if (!this.ready) return { center: new THREE.Vector3(0, 0.95, 0), radius: 0.5, dir: new THREE.Vector3(0.75, 0.6, 1) };
        const s = rig.s || 1, y = rig.root.position.y + (rig.bedY + 0.07) * s;
        return { center: new THREE.Vector3(group.position.x + rig.root.position.x, y, 0.02), radius: 0.47 * s, dir: new THREE.Vector3(0.72, 0.62, 1), shadow: 1.25 * Math.max(1, s) };
      },
      focusPlate(i) { const k = i === null || i === undefined ? 0 : clamp(Math.round(i), 0, Math.max(0, P.n - 1)); if (k !== focus) { focus = k; seen.set = -1; } },
    };
  }

  /* ══ 視圖四：網印機 ══
     衣服鋪在真空平台上（圖案位置對準模板的開口），每一片版依序：裝版 → 印刷頭下降 → 覆墨（右 → 左）→ 刮印（左 → 右）→ 抬版。
     座標：平台頂面 y = 0.95、模板中心 (0, 0.951, 0.04)；刮刀沿 X 走、刀身沿 Z；圖案上緣朝機台後方（−Z）。 */
  function makePressView() {
    const group = new THREE.Group(), seen = {};
    const HEAD_UP = 0.12, BLADE_UP = 0.03, FRAME_OUT = 0.58, CZ = 0.04;
    const INTRO = 2.5, PER = 9, OUTRO = 2;                    // 動畫各段的長度（秒），只是播放速度，不代表實際作業時間
    const IDENT = new THREE.Quaternion();
    let rig = null, own = null, cloth = null, L = null;
    const fades = [], dyn = [];
    const fadeable = (m, list = fades) => { list.push({ m, o: m.opacity, tr: m.transparent }); return m; };
    const fadeTo = (f) => {
      rig.adapter.visible = f > 0.003;
      for (const list of [fades, dyn]) for (const e of list) { e.m.opacity = e.o * f; e.m.transparent = e.tr || f < 0.999; }
    };
    const filmL = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0), filmR = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0), stainClip = new THREE.Plane(new THREE.Vector3(1, 0, 0), 0);
    const pressPlastic = fadeable(plastic.clone()), pressCloth = fadeable(clothMat.clone());
    const adapterMat = fadeable(new THREE.MeshStandardMaterial({ color: 0x3d4144, roughness: 0.5, metalness: 0.55 }));
    const tabMat = fadeable(new THREE.MeshStandardMaterial({ color: 0xb9bdbf, roughness: 0.35, metalness: 0.8 }));
    const filmMat = fadeable(new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.28, metalness: 0, transparent: true, opacity: 0.95, depthWrite: false, clippingPlanes: [filmL, filmR],
      polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -6 }));
    const beadMat = new THREE.MeshStandardMaterial({ color: 0x222222, roughness: 0.25, metalness: 0 });
    const marksCv = document.createElement('canvas');
    marksCv.width = marksCv.height = 384;
    const marksTex = new THREE.CanvasTexture(marksCv);
    marksTex.flipY = false; marksTex.colorSpace = THREE.SRGBColorSpace;
    const marksMat = cutOutside(new THREE.MeshBasicMaterial({ map: marksTex, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -8, polygonOffsetUnits: -16 }));

    function build(m) {
      if (m.ok) {
        const n = m.nodes;
        group.add(m.scene);
        // 原本展示用的紙、定位點、固定大小的轉接板都收起來，改放自己的衣服和依模板大小開窗的轉接板
        ['substrate', 'reg_pin_1', 'reg_pin_2', 'reg_pin_3', 'press_x_reg_pin_1_base', 'press_x_reg_pin_2_base', 'press_x_reg_pin_3_base', 'adapter_plate', 'adapter_tabs', 'ink_film', 'vac_holes']
          .forEach((k) => { if (n[k]) n[k].visible = false; });
        const cl = new Map();
        ['adapter_profile', 'press_x_adapter_handle'].forEach((k) => meshesOf(n[k]).forEach((c) => {
          if (!cl.has(c.material)) cl.set(c.material, fadeable(c.material.clone()));       // 模型的材質是好幾個零件共用的，要改就先複製
          c.material = cl.get(c.material); c.renderOrder = 20;
        }));
        meshesOf(n.ink_bead).forEach((c) => { c.material = beadMat; });
        rig = { head: n.head, carriage: n.carriage, squeegee: n.squeegee, floodbar: n.floodbar, bead: n.ink_bead, adapter: n.adapter_frame, pedal: n.pedal_plate,
          blades: ['squeegee_blade', 'squeegee_holder', 'floodbar_blade', 'floodbar_holder'].map((k) => n[k]).filter(Boolean) };
      } else {
        const root = new THREE.Group(), head = new THREE.Group(), carriage = new THREE.Group(), adapter = new THREE.Group(), squeegee = new THREE.Group(), floodbar = new THREE.Group();
        const bar = fadeable(dark());
        adapter.position.set(0, 0.951, CZ);
        adapter.add(box(0.62, 0.025, 0.025, bar, 0, 0.0165, -0.2375), box(0.62, 0.025, 0.025, bar, 0, 0.0165, 0.2375), box(0.025, 0.025, 0.45, bar, -0.2975, 0.0165, 0), box(0.025, 0.025, 0.45, bar, 0.2975, 0.0165, 0));
        const sb = box(0.02, 0.048, 0.25, new THREE.MeshStandardMaterial({ color: 0xd3a23f, roughness: 0.5 }), 0.0017, 0.024, 0), fb = box(0.002, 0.045, 0.25, grey(), 0, 0.0225, 0);
        squeegee.position.set(-0.015, 0.9516, CZ); squeegee.add(sb);
        floodbar.position.set(0.015, 0.952, CZ); floodbar.add(fb);
        const bead = box(0.012, 0.008, 0.2, beadMat, 0, 0.9565, CZ);
        carriage.add(squeegee, floodbar, bead, box(0.14, 0.16, 0.08, grey(), 0, 1.2, -0.03));
        head.add(adapter, carriage, box(1.04, 0.14, 0.14, grey(), 0, 1.2, -0.15));
        root.add(box(0.66, 0.74, 0.6, grey(), 0, 0.47, 0), box(0.76, 0.04, 0.58, grey(), 0, 0.88, 0.03), box(0.46, 0.03, 0.36, dark(), 0, 0.935, CZ), head,
          box(0.04, 0.74, 0.04, grey(), -0.19, 1.21, -0.27), box(0.04, 0.74, 0.04, grey(), 0.19, 1.21, -0.27));
        group.add(keepBase(root));
        rig = { head, carriage, squeegee, floodbar, bead, adapter, pedal: null, blades: [sb, fb] };
      }
      rig.flat = new THREE.Group();
      rig.flat.rotation.x = -Math.PI / 2;                      // 模板平放：X 向右、Y（圖案上緣）朝機台後方、Z 朝上
      rig.adapter.add(rig.flat);
    }

    /* 轉接板、模板、油墨層：換一組網版時重做 */
    function rebuild() {
      if (own) {
        [own.plate, own.film, ...own.tabs].forEach(disposeTree);
        own.stencils.forEach(disposeTree);
        own.stains.forEach((m) => { m.material.map.dispose(); m.material.dispose(); disposeTree(m); });
      }
      dyn.length = 0;
      const s = D.set, W = P.W, H = P.H, T = PLATE.layer * MM, rw = PLATE.rimW * MM;
      const ow = Math.max(0.31, W / 2 + 0.03), oh = Math.max(0.25, H / 2 + 0.03), hw = W / 2 + 0.0006, hh = H / 2 + 0.0006;
      const shape = new THREE.Shape([[-ow, -oh], [ow, -oh], [ow, oh], [-ow, oh]].map(([x, y]) => new THREE.Vector2(x, y)));
      shape.holes.push(new THREE.Path([[-hw, -hh], [-hw, hh], [hw, hh], [hw, -hh]].map(([x, y]) => new THREE.Vector2(x, y))));
      const plate = new THREE.Mesh(new THREE.ExtrudeGeometry(shape, { depth: 0.002, bevelEnabled: false }), adapterMat);
      plate.position.z = 0.002; plate.renderOrder = 20; plate.castShadow = plate.receiveShadow = true;
      const tabs = [[0, 1], [0, -1], [1, 0], [-1, 0]].map(([sx, sy]) => {
        const t = new THREE.Mesh(new THREE.BoxGeometry(sx ? 0.016 : 0.03, sx ? 0.03 : 0.016, 0.0032), tabMat);
        t.position.set(sx * (W / 2 - 0.002), sy * (H / 2 - 0.002), 0.0056); t.renderOrder = 20;
        return t;
      });
      const stencils = P.plates.map((p, i) => {
        const st = makeStencil(i, { plastic: pressPlastic, cloth: pressCloth });
        st.children.forEach((c) => { if (c !== st.userData.cloth) c.renderOrder = 20; });
        st.visible = false;
        return st;
      });
      // 吃了墨的網布：只有開口的地方有顏色（和衣服上的油墨用同一張圖）
      const stains = P.plates.map((p) => {
        const tex = p.tex.clone();
        tex.repeat.set(1, -1); tex.offset.set(0, 1); tex.needsUpdate = true;
        const mat = fadeable(new THREE.MeshStandardMaterial({ map: tex, roughness: 0.45, metalness: 0, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide, clippingPlanes: [stainClip],
          polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -4 }), dyn);
        const m = new THREE.Mesh(new THREE.PlaneGeometry(s.W / PX_PER_MM * MM, s.H / PX_PER_MM * MM), mat);
        m.position.z = T + 0.00004; m.renderOrder = 22; m.visible = false;
        return m;
      });
      const bladeLen = H - 2 * rw - 0.008;
      const film = new THREE.Mesh(new THREE.PlaneGeometry(W - 2 * rw - 0.003, bladeLen + 0.004), filmMat);
      film.position.z = 2 * T + 0.00008; film.renderOrder = 23;
      rig.flat.add(plate, ...tabs, ...stencils, ...stains, film);
      own = { plate, tabs, stencils, stains, film };
      const half = s.wMm / 2 * MM;
      L = { xL: -half + 0.004, xRf: half - 0.017, xRp: half + 0.019, inner: W / 2 - rw, bladeLen };
      rig.blades.forEach((b) => { b.scale.z = b.userData.base.scale.z * bladeLen / 0.25; });
    }

    /* 衣服鋪在平台上：平台上是平的，超出平台的部分落到托盤上，再超出托盤就垂下去；機台後方有立柱，布料在那裡擠成皺褶 */
    /* mirror：這一片的左右是否相反（墊在底下的另一片）；inset：比表面那一片往內縮多少（底下那片 0.6 mm），兩片才不會疊在同一個位置 */
    function drape(mirror, inset) {
      const pr = D.print, ZB = -0.19, LB = 0.04;
      const over = (v, edge, r, ins) => {                      // 超出邊緣 v 公尺：先繞著邊緣轉下去，再垂直垂下 → [水平位置, 垂下多少]
        const a = v / r, q = r - ins;
        return a < Math.PI / 2 ? [edge + q * Math.sin(a), r - q * Math.cos(a)] : [edge + q, r + (v - r * Math.PI / 2)];
      };
      return (x, y) => {
        let X = (mirror * x - pr.cx) * MM, Z = CZ + (y - pr.cy) * MM, Y = 0, hung = false;
        if (Z < ZB) { const u = ZB - Z; Z = ZB - LB * (1 - Math.exp(-u / LB)); Y += 0.006 * (1 - Math.exp(-u / 0.03)) * (0.5 - 0.5 * Math.cos(u / 0.05 * TAU)); }
        const dx = Math.max(Math.abs(X) - 0.23, 0), dz = Math.max(Z - 0.22, -0.14 - Z, 0);
        Y += 0.9012 + 0.0495 * (1 - ease(Math.hypot(dx, dz) / 0.05));
        if (Math.abs(X) > 0.38) { const o = over(Math.abs(X) - 0.38, 0.38, 0.03, inset); X = Math.sign(X) * o[0]; Y -= o[1]; hung = true; }
        if (Z > 0.32) { const o = over(Z - 0.32, 0.32, 0.04, hung ? 0 : inset); Z = o[0]; Y -= o[1]; hung = true; }
        if (!hung) Y -= inset;
        return [X, Y, Z];
      };
    }
    function dress() {
      const side = sideOf(), other = side === 'front' ? 'back' : 'front';
      if (!cloth || cloth.flat !== G.flat[side]) {
        if (cloth) { cloth.decals.forEach((m) => { m.material.dispose(); m.removeFromParent(); }); [cloth.top, cloth.bottom, cloth.marks].forEach((m) => m && disposeTree(m)); }
        const top = new THREE.Mesh(shapeGeometry(G.flat[side], drape(1, 0)), G.mat[side]);
        top.castShadow = top.receiveShadow = true;
        let bottom = null;
        if (G.flat[other]) { bottom = new THREE.Mesh(shapeGeometry(G.flat[other], drape(-1, 0.0006)), G.mat[other]); bottom.receiveShadow = true; }
        const marks = new THREE.Mesh(top.geometry, marksMat);
        marks.renderOrder = 12; marks.userData.sharedGeometry = true;
        group.add(top, marks);
        if (bottom) group.add(bottom);
        cloth = { flat: G.flat[side], top, bottom, marks, decals: [], reveal: [] };
        seen.set2 = -1;
      } else {
        shapeGeometry(cloth.flat, drape(1, 0), cloth.top.geometry);
        if (cloth.bottom) shapeGeometry(G.flat[other], drape(-1, 0.0006), cloth.bottom.geometry);
      }
      // 對位記號：圖案方框的四個角
      const pr = D.print, m = 8, tw = pr.w + 2 * m, th = pr.h + 2 * m, b = cloth.flat.box, c = marksCv.getContext('2d');
      c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, 384, 384);
      c.setTransform(384 / tw, 0, 0, 384 / th, 0, 0);
      c.strokeStyle = luma(D.fabric) > 0.45 ? '#16605d' : '#a6ebe6'; c.lineWidth = 1.5; c.lineCap = 'square';
      const len = Math.min(16, pr.w / 4, pr.h / 4);
      for (const [cx, cy, sx, sy] of [[m, m, 1, 1], [tw - m, m, -1, 1], [tw - m, th - m, -1, -1], [m, th - m, 1, -1]]) { c.beginPath(); c.moveTo(cx + sx * len, cy); c.lineTo(cx, cy); c.lineTo(cx, cy + sy * len); c.stroke(); }
      marksTex.needsUpdate = true;
      marksTex.repeat.set((b[2] - b[0]) / tw, (b[3] - b[1]) / th);
      marksTex.offset.set((b[0] - (pr.cx - tw / 2)) / tw, (b[1] - (pr.cy - th / 2)) / th);
    }
    function inks() {
      cloth.decals.forEach((m) => { m.material.dispose(); m.removeFromParent(); });
      cloth.reveal = P.plates.map(() => new THREE.Plane(new THREE.Vector3(-1, 0, 0), 1e3));
      cloth.decals = P.plates.map((p, i) => {
        const m = new THREE.Mesh(cloth.top.geometry, decalMaterial(i, { clippingPlanes: [cloth.reveal[i]] }));
        m.renderOrder = i + 1; m.userData.sharedGeometry = true;
        group.add(m);
        return m;
      });
    }
    const stagesOf = () => {
      const n = Math.max(1, P.n), total = INTRO + PER * n + OUTRO, st = [{ t: 0, label: '衣服鋪上平台，對準印刷位置' }];
      for (let k = 0; k < n; k++) {
        const name = `第 ${k + 1} 版` + (P.plates[k] && P.plates[k].kind === 'base' ? '（白底）' : ''), t0 = INTRO + PER * k;
        st.push({ t: t0 / total, label: name + '：裝上網版，印刷頭下降' }, { t: (t0 + 0.26 * PER) / total, label: name + '：覆墨' },
          { t: (t0 + 0.465 * PER) / total, label: name + '：刮印' }, { t: (t0 + 0.74 * PER) / total, label: name + '：抬版，取下網版' });
      }
      st.push({ t: (INTRO + PER * n) / total, label: '印刷完成' });
      return { duration: total, stages: st };
    };
    return {
      group, t: 0, ready: false,
      async init() { build(await loadModel('press')); this.ready = true; },
      sync() {
        shared();
        if (!this.ready || !D.set) return;
        if (changed(seen, 'set')) { rebuild(); seen.set2 = -1; }
        if (changed(seen, 'garment', 'side', 'print')) dress();
        if (seen.set2 !== ver.set) { seen.set2 = ver.set; inks(); seen.ink = ver.ink; }
        if (changed(seen, 'ink')) cloth.decals.forEach((m, i) => { m.material.opacity = P.plates[i].kind === 'base' ? 1 : D.inkAlpha; });
        if (changed(seen, 'plastic')) pressPlastic.color.copy(plastic.color);
      },
      timeline: stagesOf,
      apply(t) {
        if (!this.ready || !own || !cloth) return;
        const n = P.n, total = INTRO + PER * n + OUTRO, tau = t * total, base = (o) => o.userData.base;
        const k = clamp(Math.floor((tau - INTRO) / PER), 0, n - 1), u = clamp((tau - INTRO - k * PER) / PER);     // 第幾片版、這片版進行到哪裡
        const frameIn = step(u, 0, 0.14), out = step(u, 0.86, 0.97), fade = step(u, 0.005, 0.05) * (1 - step(u, 0.93, 0.985));
        const down = step(u, 0.16, 0.26) - step(u, 0.74, 0.84);
        const floodDn = step(u, 0.26, 0.28) - step(u, 0.445, 0.465), flood = glide(span(u, 0.28, 0.44));
        const sqDn = step(u, 0.465, 0.485) - step(u, 0.70, 0.725), print = glide(span(u, 0.49, 0.69));
        const cx = L.xRf + (L.xL - L.xRf) * flood + (L.xRp - L.xL) * print + (L.xRf - L.xRp) * step(u, 0.84, 0.93);
        rig.head.position.y = base(rig.head).position.y + HEAD_UP * (1 - down);
        rig.adapter.position.z = base(rig.adapter).position.z + FRAME_OUT * (1 - frameIn + out);
        rig.carriage.position.x = base(rig.carriage).position.x + cx;
        rig.squeegee.position.y = base(rig.squeegee).position.y + BLADE_UP * (1 - sqDn);
        rig.floodbar.position.y = base(rig.floodbar).position.y + BLADE_UP * (1 - floodDn);
        if (rig.pedal) rig.pedal.quaternion.copy(base(rig.pedal).quaternion).slerp(IDENT, step(u, 0.14, 0.17) - step(u, 0.76, 0.8));
        fadeTo(fade);
        const hex = P.plates[k].hex;
        // 油墨條：跟著刮刀座走，但不超出邊框
        const bk = step(u, 0.14, 0.2) * (1 - step(u, 0.78, 0.86)), bx = clamp(cx, -L.inner + 0.009, L.inner - 0.009);
        rig.bead.visible = bk > 0.01;
        rig.bead.position.x = base(rig.bead).position.x + bx - cx;
        rig.bead.scale.set(bk, bk, (L.bladeLen - 0.03) / 0.2);
        beadMat.color.set(hex); filmMat.color.set(hex);
        // 覆墨後鋪在模板上的油墨層：左緣跟著回墨刀，刮印時再被刮刀由左往右收走
        const fR = L.xRf + 0.015, floodLeft = fR - (L.xRf - L.xL) * flood;
        const fLeft = u >= 0.465 ? Math.max(floodLeft, L.xL - 0.0133 + (L.xRp - L.xL) * print) : floodLeft;
        own.film.visible = u >= 0.28 && fLeft < fR - 0.0005;
        filmL.constant = -fLeft; filmR.constant = fR;
        stainClip.constant = -(floodLeft - 0.05 * step(u, 0.47, 0.5));
        own.stencils.forEach((s, i) => { s.visible = i === k; });
        own.stains.forEach((s, i) => { s.visible = i === k && u >= 0.28; });
        // 衣服上的油墨：印過的版全部顯示，正在印的這一版只顯示刮刀走過的部分
        const sq = L.xL - 0.0133 + (L.xRp - L.xL) * print;
        cloth.reveal.forEach((pl, i) => { pl.constant = i < k ? 1e3 : i > k ? -1e3 : u < 0.49 ? -1e3 : print >= 1 ? 1e3 : sq; });
        cloth.decals.forEach((m, i) => { m.visible = i < k || (i === k && u >= 0.49); });
        const mk = 1 - step(tau, INTRO * 0.6, INTRO);
        cloth.marks.visible = mk > 0.01; marksMat.opacity = mk;
      },
      frame: () => ({ center: new THREE.Vector3(0, 1.0, 0.1), radius: 0.5, dir: new THREE.Vector3(0.42, 0.88, 1), shadow: 1.35 }),
    };
  }

  /* ── 對外介面 ── */
  const views = { garment: makeGarmentView(), plates: makePlatesView(), printer: makePrinterView(), press: makePressView() };
  Object.values(views).forEach((v) => { v.group.visible = false; scene.add(v.group); });
  let cur = views.garment, curName = 'garment';
  cur.group.visible = true;
  const stageIndexAt = (tl, t) => { let i = 0; tl.stages.forEach((s, k) => { if (s.t <= t + 1e-9) i = k; }); return i; };
  const usable = () => !!(D && D.garment && cur.ready !== false);
  function applyTime() { if (cur.apply && usable() && D.set) cur.apply(cur.t); }
  function syncCur() {
    if (usable()) { cur.sync(); applyTime(); }
    invalidate();
  }

  const api = {
    setData(d) {
      const o = D || {}, set = d.set || o.set || null;
      if (d.garment !== o.garment) ver.garment++;
      if (d.fabric !== o.fabric) ver.fabric++;
      if (d.side !== o.side) ver.side++;
      if (!o.print || !d.print || d.print.cx !== o.print.cx || d.print.cy !== o.print.cy || d.print.w !== o.print.w || d.print.h !== o.print.h) ver.print++;
      if (set !== o.set) ver.set++;
      if (d.inkAlpha !== o.inkAlpha) ver.ink++;
      if (!o.bed || d.bed.x !== o.bed.x || d.bed.y !== o.bed.y) ver.bed++;
      if (d.plastic !== o.plastic) ver.plastic++;
      const resized = d.garment !== o.garment || set !== o.set || !o.bed || d.bed.x !== o.bed.x || d.bed.y !== o.bed.y;
      D = { ...d, set, print: { ...d.print }, bed: { ...d.bed }, inkAlpha: d.inkAlpha === undefined ? 1 : d.inkAlpha };
      syncCur();
      if (resized && auto) frameCamera(false);
    },
    setView(name) {
      const v = views[name];
      if (!v || v === cur) return;
      playing = false; tween = null;
      cur.group.visible = false;
      cur = v; curName = name;
      cur.group.visible = true;
      if (v.init && !v.started) {
        v.started = true;
        v.init().then(() => { if (cur === v) { syncCur(); frameCamera(false); } onReady(name); });
      } else Promise.resolve().then(() => { if (v.ready !== false) onReady(name); });
      syncCur();
      frameCamera(false);
    },
    get view() { return curName; },
    setTheme(t) { theme = { dark: !!(t && t.dark), bg: (t && t.bg) || theme.bg }; applyTheme(); invalidate(); },
    timeline() { return cur.timeline && D && D.set ? cur.timeline() : null; },
    seek(t) { cur.t = clamp(Number(t) || 0); applyTime(); invalidate(); },
    get time() { return cur.t; },
    play() {
      if (!cur.timeline || !usable()) return;
      if (cur.t >= 1) cur.t = 0;
      playing = true; lastNow = performance.now(); invalidate();
    },
    pause() { playing = false; },
    get playing() { return playing; },
    setExplode(v) { views.plates.setExplode(v); if (cur === views.plates && auto) frameCamera(false); invalidate(); },
    focusPlate(i) {
      views.plates.focusPlate(i); views.printer.focusPlate(i);
      if (cur === views.plates) frameCamera(true);
      else if (cur === views.printer) syncCur();
    },
    setSide(side) { if (views.garment.setSide(side) && cur === views.garment) frameCamera(true); },
    resetCamera() { frameCamera(true); },
    resize,
    snapshot() { controls.update(); render(); return canvas.toDataURL('image/png'); },
    dispose() { disposed = true; cancelAnimationFrame(raf); if (ro) ro.disconnect(); controls.dispose(); renderer.dispose(); },
    debug: { THREE, scene, camera, controls, renderer, views, get idle() { return !raf && !tween && !playing; } },      // 測試用
  };
  resize();
  Promise.resolve().then(() => onReady('garment'));
  return api;
}
