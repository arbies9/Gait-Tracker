// End-to-end run of Stairs with the real pose model and a real video, in headless Chrome.
// The page is the shipped file, unchanged; its downloads of the tracking library and the model are
// answered from local copies, because this workspace cannot reach those servers.
// Usage: node test/e2e-stairs.mjs <video path> <tag> [stage times, comma separated] [step height in cm] [camera: auto|side|front]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');

const [videoPath, tag = 'stairs', times = '2,4,10,12', stepCm = '', camera = 'auto'] = process.argv.slice(2);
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
await page.locator('label[for="act-stairs"]').click();
if (camera !== 'auto') await page.locator('label[for="cam-' + camera + '"]').click();
await page.locator('#f-patient').fill('STAIRS-1');
await page.locator('#f-height').fill('175'); await page.locator('#f-height').dispatchEvent('change');
if (stepCm) { await page.locator('#f-step').fill(stepCm); await page.locator('#f-step').dispatchEvent('change'); }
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
  const way = (x) => (x ? { steps: x.steps, flights: x.flights, pace: x.pace, cadence: x.cadence, pattern: x.pattern, lead: x.lead, stepTime: x.stepTime, stanceTime: x.stanceTime, swingTime: x.swingTime, placements: x.placements, t0: x.t0, t1: x.t1, knee: x.knee ? { L: x.knee.L && [x.knee.L.n, x.knee.L.peak, x.knee.L.atLanding], R: x.knee.R && [x.knee.R.n, x.knee.R.peak, x.knee.R.atLanding] } : null, lean: x.trunkLeanForward, farLeg: x.farLeg } : null);
  return { ok: r && r.ok, error: r && r.error, message: r && r.message, activity: r && r.activity, view: r && r.view, frames: c && c.frames.length, withPose: c && c.frames.filter((f) => f.poses.length).length, tracks: c && c.tracks ? c.tracks.map((t) => +t.duration.toFixed(1)) : [],
    people: c && c.people ? c.people.length : null, step: r && r.stairs ? r.stairs.step : null, up: r && r.stairs ? way(r.stairs.up) : null, down: r && r.stairs ? way(r.stairs.down) : null,
    footfalls: r && r.footfalls ? { L: r.footfalls.L, R: r.footfalls.R, passes: r.footfalls.passes } : null, quality: r && r.quality, legPx: r && r.legPx };
});
const cap = await page.evaluate(() => { const c = window.GaitTracker.state.capture; return c ? { W: c.W, H: c.H, frames: c.frames.map((f) => ({ t: f.t, poses: f.poses.map((p) => p.map((q) => [+q[0].toFixed(1), +q[1].toFixed(1), +q[2].toFixed(2)])) })) } : null; });
if (cap) fs.writeFileSync(`/home/claude/gait/test/data/${tag}-frames.json`, JSON.stringify(cap));
console.log(JSON.stringify(info, null, 1));
const tiles = await page.$$eval('#results .tile', (els) => els.map((e) => e.innerText.replace(/\n/g, ' | ')));
console.log('tiles: ' + tiles.join('  ;  '));
console.log('headings: ' + (await page.$$eval('#results h2', (els) => els.map((e) => e.textContent))).join(' | '));
console.log('flags: ' + (await page.$$eval('#results .flags li', (els) => els.map((e) => e.textContent))).join(' || '));
await page.screenshot({ path: `${out}/${tag}-page.png` });
await page.screenshot({ path: `${out}/${tag}-full.png`, fullPage: true });
for (const t of times.split(',').map(Number)) {
  await page.evaluate((tt) => new Promise((res) => { const v = document.querySelector('#video'); v.onseeked = () => setTimeout(res, 200); v.currentTime = tt; }), t);
  await page.locator('#stage').screenshot({ path: `${out}/${tag}-stage-${t}.png` });
}
// Save, and look at what was kept.
await page.getByRole('button', { name: 'Save this session' }).click();
await page.waitForTimeout(300);
const saved = await page.evaluate(() => { const s = window.GaitTracker.state.data.sessions; return s[s.length - 1]; });
check('saved as a session on stairs, with how each way was read', saved && saved.activity === 'stairs' && saved.stairs && (saved.stairs.up || saved.stairs.down) && ['up', 'down'].every((w) => !saved.stairs[w] || /^(trunk|feet)$/.test(saved.stairs[w].by)), saved && JSON.stringify({ a: saved.activity, st: saved.stairs, n: Object.keys(saved.m).length, video: saved.video, q: saved.q }));
// The Excel workbook: sound, and with the trunk's sheet.
const [download] = await Promise.all([page.waitForEvent('download', { timeout: 60000 }), page.locator('#excel').click()]);
const xlsx = path.join(dl, tag + '_data.xlsx');
await download.saveAs(xlsx);
let res; try { res = JSON.parse(execFileSync('python3', ['test/xlsx_check.py', xlsx]).toString()); } catch (e) { res = JSON.parse(e.stdout.toString()); }
check('an Excel workbook was made, sound and with the Trunk height sheet', res.problems.length === 0 && Object.keys(res.notes.sheets || {}).includes('Trunk height'), download.suggestedFilename() + ', ' + fs.statSync(xlsx).size + ' bytes: ' + (res.problems.join(' || ') || Object.keys(res.notes.sheets).join(', ')));
// The copy with the tracking drawn on.
const btn = page.getByRole('button', { name: /Save a copy with tracking/ });
if (await btn.count()) {
  const tA = Date.now();
  const [d2] = await Promise.all([page.waitForEvent('download', { timeout: 240000 }), btn.click()]);
  const vid = path.join(dl, tag + '_tracking' + path.extname(d2.suggestedFilename()));
  await d2.saveAs(vid);
  check('a copy with the tracking drawn on was made', fs.statSync(vid).size > 200000, d2.suggestedFilename() + ', ' + fs.statSync(vid).size + ' bytes, in ' + ((Date.now() - tA) / 1000).toFixed(0) + ' s');
} else check('a copy with the tracking can be made', false, 'no button');
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors');
if (errors.length) failed++;
console.log(failed ? failed + ' FAILED' : 'all passed');
await browser.close();
process.exitCode = failed ? 1 : 0;
