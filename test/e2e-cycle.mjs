// End-to-end check of Cycling with the real pose model and a real video, in headless Chrome.
// The page is the shipped file, unchanged; its downloads of the tracking library and the model are
// answered from local copies, because this workspace cannot reach those servers.
// Usage: node test/e2e-cycle.mjs <video path> <tag> [stage times, comma separated]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');

const [videoPath, tag = 'bike', times = '3,9.5,17,26'] = process.argv.slice(2);
const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const MODEL = '/home/claude/gait/dl/models/full_a.task';
const out = '/home/claude/gait/test/shots', dl = '/home/claude/gait/test/out';
fs.mkdirSync(out, { recursive: true }); fs.mkdirSync(dl, { recursive: true });
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => {
  const rel = new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1], file = path.join(LIB, rel);
  route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) });
});
await ctx.route(/huggingface\.co\/litert-community\/MediaPipe-PoseLandmarker-Full\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(MODEL) }));
await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }));
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' && !/XNNPACK|Failed to load resource|GL Driver|INFO:/.test(t)) errors.push('console: ' + t.slice(0, 200)); });
let failed = 0;
const check = (name, ok, detail) => { if (!ok) failed++; console.log((ok ? 'ok   ' : 'FAIL ') + name + (detail !== undefined ? ' -> ' + detail : '')); };

await page.goto('file:///home/claude/gait/dist/gait-tracker.html');
await page.waitForSelector('#actions button');
await page.locator('label[for="act-cycle"]').click();
await page.locator('#f-patient').fill('BIKE-1');
await page.locator('#f-height').fill('175'); await page.locator('#f-height').dispatchEvent('change');
const t0 = Date.now();
await page.setInputFiles('#file', videoPath);
let lastStatus = '';
for (;;) {
  await page.waitForTimeout(2000);
  const st = await page.evaluate(() => ({ status: document.querySelector('#status').textContent, busy: !!window.GaitTracker.state.job, done: !!window.GaitTracker.state.result }));
  if (st.status !== lastStatus) { console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${st.status}`); lastStatus = st.status; }
  if (!st.busy && st.done) break;
  if (Date.now() - t0 > 8.5 * 60 * 1000) { console.log('TIMEOUT'); break; }
}
const info = await page.evaluate(() => {
  const S = window.GaitTracker.state, r = S.result, c = S.capture;
  return { ok: r && r.ok, activity: r && r.activity, view: r && r.view, frames: c && c.frames.length, withPose: c && c.frames.filter((f) => f.poses.length).length, tracks: c && c.tracks ? c.tracks.length : 0,
    cycling: r && r.cycling ? Object.assign({}, r.cycling, { curves: undefined, perTurn: r.cycling.perTurn.length }) : null, quality: r && r.quality, tops: r && r.events ? r.events.tops : null };
});
const cap = await page.evaluate(() => { const c = window.GaitTracker.state.capture; return c ? { W: c.W, H: c.H, frames: c.frames.map((f) => ({ t: f.t, poses: f.poses.map((p) => p.map((q) => [+q[0].toFixed(1), +q[1].toFixed(1), +q[2].toFixed(2)])) })) } : null; });
if (cap) fs.writeFileSync(`/home/claude/gait/test/data/${tag}-frames.json`, JSON.stringify(cap));
console.log(JSON.stringify(info, null, 1).slice(0, 2600));
const c = info.cycling;
check('measured as cycling from the side', info.ok && info.activity === 'cycle' && info.view === 'side' && !!c, info.activity + ' ' + info.view);
if (c) {
  check('a plausible pedalling rate', c.cadence > 30 && c.cadence < 140, c.cadence + ' turns/min over ' + c.turns + ' turns');
  check('knee bend within what a knee can do', c.knee.bottom > 5 && c.knee.top < 150 && c.knee.top - c.knee.bottom > 30, c.knee.bottom + ' to ' + c.knee.top);
}
const tiles = await page.$$eval('#results .tile', (els) => els.map((e) => e.innerText.replace(/\n/g, ' | ')));
console.log('tiles: ' + tiles.join('  ;  '));
check('the results show the pedalling tiles and four charts', tiles.some((t) => /^Pedalling rate/.test(t)) && (await page.locator('#results figure.chart').count()) === 4, tiles.length + ' tiles');
console.log('flags: ' + (await page.$$eval('#results .flags li', (els) => els.map((e) => e.textContent))).join(' || '));
await page.screenshot({ path: `${out}/${tag}-page.png` });
await page.screenshot({ path: `${out}/${tag}-full.png`, fullPage: true });
// The overlay against the picture at a few moments.
for (const t of times.split(',').map(Number)) {
  await page.evaluate((tt) => new Promise((res) => { const v = document.querySelector('#video'); v.onseeked = () => setTimeout(res, 200); v.currentTime = tt; }), t);
  await page.locator('#stage').screenshot({ path: `${out}/${tag}-stage-${t}.png` });
}
// Save, and look at the History row.
await page.getByRole('button', { name: 'Save this session' }).click();
await page.waitForTimeout(300);
const saved = await page.evaluate(() => { const s = window.GaitTracker.state.data.sessions; return s[s.length - 1]; });
check('saved as a cycling session with its leg and numbers', saved && saved.activity === 'cycle' && saved.cycle && saved.cycle.leg && saved.m.cyCadence > 0 && saved.m['cyKneeTop' + saved.cycle.leg] > 0, saved && JSON.stringify({ a: saved.activity, c: saved.cycle, n: Object.keys(saved.m).length, video: saved.video }));
// The Excel workbook.
const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.locator('#excel').click()]);
const xlsx = path.join(dl, tag + '_data.xlsx');
await download.saveAs(xlsx);
check('an Excel workbook was made', fs.statSync(xlsx).size > 20000, download.suggestedFilename() + ', ' + fs.statSync(xlsx).size + ' bytes');
// The copy with the tracking drawn on.
const btn = page.getByRole('button', { name: /Save a copy with tracking/ });
if (await btn.count()) {
  const tA = Date.now();
  const [d2] = await Promise.all([page.waitForEvent('download', { timeout: 180000 }), btn.click()]);
  const vid = path.join(dl, tag + '_tracking' + path.extname(d2.suggestedFilename()));
  await d2.saveAs(vid);
  check('a copy with the tracking drawn on was made', fs.statSync(vid).size > 200000, d2.suggestedFilename() + ', ' + fs.statSync(vid).size + ' bytes, in ' + ((Date.now() - tA) / 1000).toFixed(0) + ' s');
} else check('a copy with the tracking can be made', false, 'no button');
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors');
if (errors.length) failed++;
console.log(failed ? failed + ' FAILED' : 'all passed');
await browser.close();
process.exit(failed ? 1 : 0);
