// 本機測試工具（不屬於發布的網頁）：開一個小伺服器，用無頭瀏覽器打開網頁、執行動作、截圖。
//   node tools/shot.mjs --out /tmp/a.png [--size 1440x900] [--mobile] [--dark] [--do "JS; 可用 await"] [--wait 1500] [--page tools/stage-test.html?view=press]
// three.js 的 CDN 網址會改讀 tools/node_modules/three（只在測試時這樣做，網頁本身不變）。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), THREE_DIR = path.join(ROOT, 'tools/node_modules/three');
const args = {};
for (let i = 2; i < process.argv.length; i++) { const a = process.argv[i]; if (!a.startsWith('--')) continue; const n = process.argv[i + 1]; if (n === undefined || n.startsWith('--')) args[a.slice(2)] = true; else { args[a.slice(2)] = n; i++; } }
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.glb': 'model/gltf-binary', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.dxf': 'text/plain', '.csv': 'text/csv' };
const server = http.createServer((req, res) => {
  const p = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html');
  if (!p.startsWith(ROOT) || !fs.existsSync(p) || fs.statSync(p).isDirectory()) { res.writeHead(404); res.end('404'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(p)] || 'application/octet-stream' }); fs.createReadStream(p).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}/`;
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
const [w, h] = (args.size || (args.mobile ? '390x844' : '1440x900')).split('x').map(Number);
const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: args.mobile ? 2 : 1, colorScheme: args.dark ? 'dark' : 'light', hasTouch: !!args.mobile, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error' || args.verbose) errors.push(`[${m.type()}] ${m.text()}`); });
page.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
page.on('requestfailed', (r) => errors.push('[failed] ' + r.url()));
await page.route('https://cdn.jsdelivr.net/npm/three@*/**', (route) => {
  const f = path.join(THREE_DIR, route.request().url().replace(/^https:\/\/cdn\.jsdelivr\.net\/npm\/three@[^/]+\//, ''));
  fs.existsSync(f) ? route.fulfill({ body: fs.readFileSync(f), contentType: 'text/javascript' }) : route.abort();
});
await page.route('https://fonts.g*/**', (route) => route.abort());
page.on('download', async (d) => { const to = path.join(args.dl || '/tmp', d.suggestedFilename()); await d.saveAs(to); console.log('DOWNLOAD', to); });
await page.goto(base + (args.page || 'index.html'));
await page.waitForTimeout(Number(args.wait || 2500));
if (args.do) { const r = await page.evaluate(`(async () => { ${args.do} })()`); if (r !== undefined) console.log('RESULT', typeof r === 'string' ? r : JSON.stringify(r)); await page.waitForTimeout(Number(args.after || 1200)); }
if (args.upload) { const [sel, file] = args.upload.split('='); await page.setInputFiles(sel, file); await page.waitForTimeout(Number(args.after || 2500)); if (args.do2) { const r = await page.evaluate(`(async () => { ${args.do2} })()`); if (r !== undefined) console.log('RESULT2', typeof r === 'string' ? r : JSON.stringify(r)); await page.waitForTimeout(Number(args.after || 1500)); } }
if (args.out) await page.screenshot({ path: args.out, fullPage: !!args.full });
errors.filter((e) => !/fonts\.g/.test(e)).forEach((e) => console.log(e));
await browser.close(); server.close();
