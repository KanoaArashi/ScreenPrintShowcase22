// 3D 舞台的截圖檢查（開發用）： node tools/stage-shots.mjs <輸出資料夾> [只跑名稱含這個字串的]
// 用無頭瀏覽器開 tools/stage-test.html，各種視圖、尺碼、布色各截一張；three.js 改由 node_modules 提供。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const TOOLS = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(TOOLS, '..'), THREE_DIR = path.join(TOOLS, 'node_modules', 'three');
const out = path.resolve(process.argv[2] || path.join(TOOLS, 'shots')), only = process.argv[3] || '';
fs.mkdirSync(out, { recursive: true });
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.glb': 'model/gltf-binary', '.png': 'image/png', '.json': 'application/json' };

const SHOTS = [
  ['garment-white', 'view=garment'],
  ['garment-white-side', 'view=garment&az=55&el=10'],
  ['garment-black-base', 'view=garment&fabric=1f2023&base=1'],
  ['garment-black-nobase', 'view=garment&fabric=1f2023'],
  ['garment-1plate', 'view=garment&k=1&fabric=d9a425'],
  ['garment-S', 'view=garment&size=S'],
  ['garment-2XL-bed350', 'view=garment&size=2XL&bed=350'],
  ['garment-Y110', 'view=garment&size=Y110'],
  ['garment-chest', 'view=garment&pos=chest&zoom=1.6'],
  ['garment-back', 'view=garment&pos=back&look=back&fabric=1f2c4a&base=1'],
  ['garment-back-from-front', 'view=garment&pos=back&fabric=1f2c4a&base=1'],
  ['garment-photo', 'view=garment&kind=photo'],
  ['garment-piece', 'view=garment&kind=piece&fabric=e6dfcf'],
  ['garment-below', 'view=garment&el=-55&az=25'],
  ['garment-dark-theme', 'view=garment&dark=1&fabric=7a1f2b&base=1'],
  ['garment-phone', 'view=garment', [390, 520]],
  ['plates-3', 'view=plates'],
  ['plates-4-black', 'view=plates&fabric=1f2023&base=1'],
  ['plates-1', 'view=plates&k=1'],
  ['plates-explode', 'view=plates&explode=1&az=35'],
  ['plates-focus', 'view=plates&focus=1&explode=0.6'],
  ['plates-back', 'view=plates&az=180'],
  ['plates-bed350', 'view=plates&bed=350&size=2XL'],
  ['plates-dark', 'view=plates&dark=1'],
  ...[0, 0.12, 0.25, 0.38, 0.44, 0.6, 0.8, 0.93, 1].map((t) => [`printer-t${String(t).replace('.', '')}`, `view=printer&t=${t}`]),
  ['printer-close-t06', 'view=printer&t=0.6&zoom=2.2&el=10'],
  ['printer-bed350-t06', 'view=printer&t=0.6&bed=350&size=2XL'],
  ['printer-bed180-t1', 'view=printer&t=1&bed=180&size=Y110'],
  ['printer-dark-t08', 'view=printer&t=0.8&dark=1'],
  ...[0, 0.06, 0.12, 0.17, 0.21, 0.26, 0.3, 0.34, 0.5, 0.75, 0.97, 1].map((t) => [`press-t${String(t).replace('.', '')}`, `view=press&t=${t}`]),
  ['press-close-flood', 'view=press&t=0.17&zoom=2.4&el=12'],
  ['press-close-print', 'view=press&t=0.225&zoom=2.4&el=12'],
  ['press-top-done', 'view=press&t=1&el=40&zoom=1.3'],
  ['press-black-4-t1', 'view=press&t=1&fabric=1f2023&base=1'],
  ['press-black-4-t03', 'view=press&t=0.3&fabric=1f2023&base=1'],
  ['press-1plate-t05', 'view=press&k=1&t=0.5'],
  ['press-2XL-bed350-t1', 'view=press&size=2XL&bed=350&t=1'],
  ['press-2XL-bed350-t02', 'view=press&size=2XL&bed=350&t=0.2'],
  ['press-Y110-t1', 'view=press&size=Y110&t=1'],
  ['press-chest-t1', 'view=press&pos=chest&t=1'],
  ['press-back-t1', 'view=press&pos=back&t=1&fabric=1f2c4a&base=1'],
  ['press-piece-t1', 'view=press&kind=piece&t=1&fabric=e6dfcf'],
  ['press-photo-t1', 'view=press&kind=photo&t=1'],
  ['press-behind-t1', 'view=press&t=1&az=150&el=5'],
  ['press-phone-t03', 'view=press&t=0.3', [390, 520]],
].filter((s) => s[0].includes(only));

const server = http.createServer((req, res) => {
  const p = decodeURIComponent(new URL(req.url, 'http://x').pathname), file = path.join(ROOT, p);
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/tools/stage-test.html?`;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
let bad = 0;
for (const [name, query, size] of SHOTS) {
  const ctx = await browser.newContext({ viewport: { width: size ? size[0] : 1100, height: size ? size[1] : 720 }, deviceScaleFactor: 1 });
  const page = await ctx.newPage(), logs = [];
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) logs.push(`[${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => logs.push(`[pageerror] ${e.message}`));
  await page.route(/^https?:\/\/(?!127\.0\.0\.1)/, (route) => {
    const m = route.request().url().match(/\/npm\/three@[^/]+\/(.*)$/);
    const f = m && path.join(THREE_DIR, m[1].split('?')[0]);
    return f && fs.existsSync(f) ? route.fulfill({ status: 200, contentType: 'text/javascript', body: fs.readFileSync(f) }) : route.abort();
  });
  const t0 = Date.now();
  await page.goto(base + query, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 90000 }).catch(() => logs.push('[shots] 90 秒內沒有就緒'));
  logs.push(...(await page.evaluate(() => window.__errors || [])).map((e) => '[window] ' + e));
  await page.screenshot({ path: path.join(out, name + '.png') });
  const noise = logs.filter((l) => !/GPU stall|swiftshader|Automatic fallback to software/i.test(l));
  if (noise.length) bad++;
  console.log(name, `${Date.now() - t0} ms`, noise.length ? '\n  ' + noise.slice(0, 6).join('\n  ') : 'ok');
  await ctx.close();
}
await browser.close(); server.close();
console.log(bad ? `${bad} 張有警告或錯誤` : '全部沒有錯誤訊息', '→', out);
