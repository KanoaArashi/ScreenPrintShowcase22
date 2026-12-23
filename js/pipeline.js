/* 把「圖稿 → 網版」串起來：影像運算丟給背景執行緒，回來之後在主執行緒做三角化和預覽用的貼圖。 */
import * as THREE from 'three';
import { PAD } from './imaging.js';
import { buildStencil, stencilParts } from './stencil.js';

export function createPipeline() {
  let worker = null, local = null, seq = 0, alive = false;
  const waiting = new Map();
  // 背景執行緒載入失敗、或一直沒有回應，就把等待中的工作改到主執行緒做
  function giveUp() { if (!worker) return; try { worker.terminate(); } catch (e) { /* 已經停了 */ } const w = [...waiting.values()]; waiting.clear(); worker = null; w.forEach((x) => x.retry()); }
  try {
    worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    worker.onmessage = (ev) => { alive = true; const w = waiting.get(ev.data.id); if (!w) return; waiting.delete(ev.data.id); ev.data.err ? w.no(new Error(ev.data.err)) : w.yes(ev.data.ok); };
    worker.onerror = giveUp;
  } catch (e) { worker = null; }

  // 背景執行緒不能用的環境，就改在主執行緒算（畫面會頓一下，但結果相同）
  async function runLocal(type, arg) {
    const I = await import('./imaging.js');
    if (type === 'analyze') { local = I.analyze(arg); return { palette: local.palette, bbox: local.bbox, w: local.w, h: local.h, mixed: local.mixed }; }
    if (!local || !local.bbox) throw new Error('EMPTY');
    return I.makePlates(local, arg);
  }
  let last = null;
  function call(type, arg) {
    if (type === 'analyze') last = arg;
    if (!worker) return (type === 'plates' && !local && last ? runLocal('analyze', last) : Promise.resolve()).then(() => runLocal(type, arg));
    return new Promise((yes, no) => {
      const id = ++seq;
      waiting.set(id, { yes, no, retry: () => call(type, arg).then(yes, no) });
      worker.postMessage({ id, type, arg });
      if (!alive) setTimeout(() => { if (!alive) giveUp(); }, 9000);
    });
  }

  return {
    /* { rgba, w, h, k, bg: { on, tol, inner } } → { palette: [{ hex, share }], bbox, w, h } */
    analyze: (arg) => call('analyze', arg),
    /* { map, inks: [{ hex, solid }], widthMm, base, baseHex, fix, tone } → 一組網版（見 finishPlates）。tone = null 是實色色塊，否則是線條或網點的設定 */
    plates: async (arg) => finishPlates(await call('plates', arg)),
  };
}

/* 幫每片版加上：立體模型（STL 用的 tris、預覽用的 parts）和油墨貼圖（ink：canvas，顏色 = 油墨、透明度 = 開口） */
export function finishPlates(r) {
  const iw = r.W - 2 * PAD, ih = r.H - 2 * PAD;
  for (const p of r.plates) {
    const b = buildStencil(THREE, p.loops, r.wMm, r.hMm);
    p.regions = b.regions; p.tris = b.tris; p.open = b.open;
    p.parts = stencilParts(THREE, b.regions, b.W, b.H);
    r.plateW = b.W; r.plateH = b.H;
    p.ink = maskCanvas(p.mask, r.W, r.H, p.hex, iw, ih);
  }
  r.iw = iw; r.ih = ih;
  return r;
}
export function maskCanvas(mask, W, H, hex, iw, ih, alpha = 255) {
  const c = document.createElement('canvas');
  c.width = iw; c.height = ih;
  const g = c.getContext('2d'), im = g.createImageData(iw, ih), d = im.data;
  const R = parseInt(hex.slice(1, 3), 16), G = parseInt(hex.slice(3, 5), 16), B = parseInt(hex.slice(5, 7), 16);
  for (let y = 0; y < ih; y++) for (let x = 0, i = (y + PAD) * W + PAD, o = y * iw * 4; x < iw; x++, i++, o += 4) {
    if (!mask[i]) continue;
    d[o] = R; d[o + 1] = G; d[o + 2] = B; d[o + 3] = alpha;
  }
  g.putImageData(im, 0, 0);
  return c;
}
/* 印完第 upTo 片版之後的樣子（透明底）。alpha：油墨遮蓋力，深色布沒打白底時顏色會被布吃掉。 */
export function composePrint(r, upTo = r.plates.length, alpha = 1) {
  const c = document.createElement('canvas');
  c.width = r.iw; c.height = r.ih;
  const g = c.getContext('2d');
  r.plates.slice(0, upTo).forEach((p) => { g.globalAlpha = p.kind === 'base' ? 1 : alpha; g.drawImage(p.ink, 0, 0); });
  return c;
}
