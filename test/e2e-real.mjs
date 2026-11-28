// End-to-end check with the real pose model and a real video, in headless Chrome.
// The page is the shipped file, unchanged. Its downloads of the tracking library and model are
// answered from local copies, because this workspace cannot reach those servers.
// Usage: node test/e2e-real.mjs <video path> <tag> [gpu]
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');

const [videoPath, tag = 'real', gpu] = process.argv.slice(2);
const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const MODEL = '/home/claude/gait/dl/models/full_a.task';
const out = '/home/claude/gait/test/shots';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'].concat(gpu ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : []) });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
const served = [];
await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => {
  const rel = new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1];
  const file = path.join(LIB, rel);
  served.push(rel);
  route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) });
});
await ctx.route(/huggingface\.co\/litert-community\/MediaPipe-PoseLandmarker-Full\//, (route) => {
  served.push('model');
  route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(MODEL) });
});
// The tracking library's own usage reports to Google cannot leave this workspace; they are answered here.
await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }));
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' && !/XNNPACK|Failed to load resource|GL Driver|INFO:/.test(t)) errors.push('console: ' + t.slice(0, 200)); });

await page.goto('file:///home/claude/gait/dist/gait-tracker.html');
await page.waitForSelector('#actions button');
const t0 = Date.now();
await page.setInputFiles('#file', videoPath);
let lastStatus = '';
for (;;) {
  await page.waitForTimeout(2000);
  const st = await page.evaluate(() => ({ status: document.querySelector('#status').textContent, busy: !!window.GaitTracker.state.job, done: !!window.GaitTracker.state.result }));
  if (st.status !== lastStatus) { console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${st.status}`); lastStatus = st.status; }
  if (!st.busy && st.done) break;
  if (Date.now() - t0 > 9 * 60 * 1000) { console.log('TIMEOUT'); break; }
}
const info = await page.evaluate(() => {
  const S = window.GaitTracker.state, r = S.result, c = S.capture;
  return {
    delegate: window.GaitTracker.pose.delegate, reader: c && c.reader, frameGap: c && c.frameGap,
    ok: r && r.ok, error: r && r.error, message: r && r.message, view: r && r.view,
    frames: c && c.frames.length, withPose: c && c.frames.filter((f) => f.poses.length).length, people: c && c.people ? c.people.map((p) => ({ dur: +p.duration.toFixed(1), travel: +p.travel.toFixed(1) })) : null,
    person: c && c.person, tracks: c && c.tracks ? c.tracks.length : 0, duration: c && c.duration,
    fpsGot: c ? +(c.frames.length / c.duration).toFixed(1) : null,
    timing: r && r.timing, lengths: r && r.lengths, quality: r && r.quality,
    knee: r && r.angles ? { L: r.angles.knee.L && [r.angles.knee.L.n, r.angles.knee.L.range, r.angles.knee.L.peak], R: r.angles.knee.R && [r.angles.knee.R.n, r.angles.knee.R.range, r.angles.knee.R.peak] } : null,
  };
});
const cap = await page.evaluate(() => { const c = window.GaitTracker.state.capture; return c ? { W: c.W, H: c.H, frames: c.frames.map((f) => ({ t: f.t, poses: f.poses.map((p) => p.map((q) => [+q[0].toFixed(1), +q[1].toFixed(1), +q[2].toFixed(2)])) })) } : null; });
if (cap) fs.writeFileSync(`/home/claude/gait/test/data/${tag}-frames.json`, JSON.stringify(cap));
console.log('served from local copies:', [...new Set(served)].join(', '));
console.log(JSON.stringify(info, null, 1));
const tiles = await page.$$eval('#results .tile', (els) => els.map((e) => e.innerText.replace(/\n/g, ' | ')));
console.log('tiles:', tiles.join('  ;  '));
await page.screenshot({ path: `${out}/${tag}-page.png` });
// Check the overlay against the picture at a few moments.
for (const t of (process.argv[5] || '2.5,3.3,4.2').split(',').map(Number)) {
  await page.evaluate((tt) => new Promise((res) => { const v = document.querySelector('#video'); v.onseeked = () => setTimeout(res, 150); v.currentTime = tt; }), t);
  await page.locator('#stage').screenshot({ path: `${out}/${tag}-stage-${t}.png` });
}
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors');
await browser.close();
