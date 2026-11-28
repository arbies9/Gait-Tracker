// Footage over the phone link when the phone's own recording is not available:
// (1) a phone whose browser cannot record video, (2) a phone that vanishes before handing its
// recording over. Both times the computer's own copy of the incoming picture must be saved.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './server.mjs';
import { probe } from './probe.mjs';
const require = createRequire('/opt/npm-tools/node_modules/');
const vendor = createRequire('/home/claude/gait/vendor/node_modules/');
const { chromium } = require('playwright');
const { PeerServer } = vendor('peer');
const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const OUT = '/tmp/footage-fallback';
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };
const { srv, port } = await startServer(0);
PeerServer({ host: '127.0.0.1', port: port + 1, path: '/' });
await new Promise((r) => setTimeout(r, 400));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/home/claude/gait/dl/crop/walk.y4m', '--autoplay-policy=no-user-gesture-required'] });
async function context(viewport, noRecorder) {
  const ctx = await browser.newContext({ viewport });
  await ctx.addInitScript(() => { try { localStorage.setItem('gait-tracker/tracked', '0'); } catch (e) { /* no storage */ } });      // the copy with tracking has its own test (tracked.mjs)
  await ctx.addInitScript((cfg) => { window.GAIT_TRACKER_CONFIG = cfg; }, { signal: { host: '127.0.0.1', port: port + 1, path: '/', secure: false }, iceServers: [] });
  if (noRecorder) await ctx.addInitScript(() => { Object.defineProperty(window, 'MediaRecorder', { value: undefined, configurable: true }); });
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => { const file = path.join(LIB, new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1]); route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) }); });
  await ctx.route(/huggingface\.co\/litert-community\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync('/home/claude/gait/dl/models/full_a.task') }));
  await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  return page;
}
const APP = 'http://127.0.0.1:' + port + '/dist/gait-tracker.html';
const station = await context({ width: 1280, height: 900 });
const saved = [];
station.on('download', async (d) => { const f = path.join(OUT, d.suggestedFilename()); await d.saveAs(f); saved.push(f); });
const live = () => station.waitForSelector('#live:not([hidden])', { timeout: 60000 });
const clipDone = () => station.waitForFunction(() => { const c = window.GaitTracker.state.capture; return c && c.clip && c.clip.state !== 'wait'; }, null, { timeout: 40000 });
const clipInfo = () => station.evaluate(() => { const c = window.GaitTracker.state.capture.clip; return { state: c.state, from: c.from, savedAs: c.savedAs, type: c.blob && c.blob.type }; });

try {
  await station.goto(APP);
  await station.fill('#f-patient', 'P-FALL');
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await station.waitForFunction(() => /Waiting for the phone/.test(document.querySelector('#pair-status').textContent));
  const url = await station.evaluate(() => window.GaitTracker.cam.pair.url);

  /* 1. a phone that cannot record */
  const plain = await context({ width: 390, height: 844 }, true);
  await plain.goto(url);
  await plain.getByRole('button', { name: 'Start the camera' }).click();
  await live();
  await station.getByRole('button', { name: 'Start recording' }).click();       // at once: the picture is still sharpening
  await station.waitForFunction(() => window.GaitTracker.cam.W === 1280, null, { timeout: 30000 });
  await station.waitForTimeout(9000);
  await station.getByRole('button', { name: 'Stop and measure' }).click();
  await station.waitForFunction(() => !!window.GaitTracker.state.result, null, { timeout: 20000 });
  await clipDone();
  await station.waitForTimeout(1000);
  const a = await clipInfo();
  check('with a phone that cannot record, the computer’s copy of the picture is saved', a.state === 'ready' && a.from === 'computer' && saved.length === 1, (await station.locator('#footage span').textContent()).slice(0, 110));
  const fa = probe(saved[0]);
  console.log('     ' + JSON.stringify(fa));
  check('that copy plays through cleanly even though the picture changed size while it was recorded', !fa.broken && fa.frames > 100 && fa.sizes.length > 1 && fa.sizes.includes('1280,372'), fa.frames + ' frames, sizes ' + fa.sizes.join(' / '));
  await station.getByRole('button', { name: 'Measure again from the footage' }).click();
  await station.waitForFunction(() => { const S = window.GaitTracker.state; return !S.job && S.result && S.source && S.source.clip && /Done|Kept/.test(document.querySelector('#status').textContent); }, null, { timeout: 150000 });
  const ra = await station.evaluate(() => { const S = window.GaitTracker.state, r = S.result; return { status: document.querySelector('#status').textContent, ok: r.ok, cadence: r.timing && r.timing.cadence, fps: r.quality && r.quality.fps, W: S.capture.W, flags: r.quality.flags.map((f) => f.code) }; });
  console.log('     ' + JSON.stringify(ra));
  check('measuring again works on footage whose size changes part-way', ra.ok && ra.cadence > 92 && ra.cadence < 105, 'cadence ' + ra.cadence + ' at ' + ra.fps + ' frames a second, positions kept ' + ra.W + ' wide');
  await plain.close();

  /* 2. a phone that disappears before handing over its recording */
  await station.waitForSelector('#footage', { timeout: 5000 });
  await station.getByRole('button', { name: 'Record another walk' }).click();
  await station.waitForSelector('#pair:not([hidden])', { timeout: 30000 });
  const phone = await context({ width: 390, height: 844 });
  await phone.goto(url);
  await phone.getByRole('button', { name: 'Start the camera' }).click();
  await live();
  await station.waitForFunction(() => window.GaitTracker.cam.W === 1280, null, { timeout: 30000 });
  await station.getByRole('button', { name: 'Start recording' }).click();
  await station.waitForTimeout(8000);
  check('this phone is recording the walk too', /Recording the walk/.test(await phone.locator('#p-take').textContent()) && await station.evaluate(() => window.GaitTracker.cam.shot.phone) === 'on');
  await Promise.all([station.getByRole('button', { name: 'Stop and measure' }).click(), phone.close()]);
  await station.waitForFunction(() => !!window.GaitTracker.state.result, null, { timeout: 20000 });
  console.log('     while waiting: ' + (await station.locator('#footage span').textContent()));
  await clipDone();
  await station.waitForTimeout(1000);
  const b = await clipInfo();
  check('when the phone vanishes before handing over, the computer’s copy is saved instead', b.state === 'ready' && b.from === 'computer' && saved.length === 2 && !probe(saved[1]).broken, (await station.locator('#footage span').textContent()).slice(0, 110));
} catch (e) {
  problems.push('test stopped: ' + e.message.split('\n')[0]);
  console.log('FAIL test stopped -> ' + e.message.split('\n').slice(0, 5).join(' | '));
  try { console.log('     status: ' + await station.locator('#status').textContent() + ' | footage: ' + await station.locator('#footage').innerText().catch(() => '-')); } catch (x) { /* best effort */ }
}
console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall fallback checks passed');
await browser.close(); srv.close();
process.exit(problems.length ? 1 : 0);
