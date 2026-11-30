// Footage of a live walk with a camera on this computer: recorded, saved as a file, linked to the
// saved session, and usable for a second, frame-by-frame measurement.
import { createRequire } from 'node:module';
import { probe } from './probe.mjs';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const OUT = '/tmp/footage-test';
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/home/claude/gait/dl/crop/walk.y4m', '--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
await ctx.addInitScript(() => { try { localStorage.setItem('gait-tracker/tracked', '0'); } catch (e) { /* no storage */ } });      // the copy with tracking has its own test (tracked.mjs)
await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => { const file = path.join(LIB, new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1]); route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) }); });
await ctx.route(/huggingface\.co\/litert-community\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync('/home/claude/gait/dl/models/full_a.task') }));
await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }));
const page = await ctx.newPage();
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
const saved = [];
page.on('download', async (d) => { const f = path.join(OUT, d.suggestedFilename()); await d.saveAs(f); saved.push(f); });
const footage = () => page.locator('#footage').innerText();
const clipReady = () => page.waitForFunction(() => { const c = window.GaitTracker.state.capture; return c && c.clip && c.clip.state !== 'wait'; }, null, { timeout: 20000 });

try {
  await page.goto('file:///home/claude/gait/dist/gait-tracker.html');
  await page.fill('#f-patient', 'P 014/a');
  await page.getByRole('button', { name: 'Live camera' }).click();
  await page.waitForFunction(() => /Camera ready/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
  check('saving footage is on to begin with', await page.isChecked('#keep-footage'));
  await page.getByRole('button', { name: 'Start recording' }).click();
  await page.waitForTimeout(12000);
  await page.getByRole('button', { name: 'Stop and measure' }).click();
  await page.waitForFunction(() => !!window.GaitTracker.state.result, null, { timeout: 20000 });
  await clipReady();
  await page.waitForTimeout(800);
  const first = await page.evaluate(() => { const S = window.GaitTracker.state, c = S.capture.clip; return { state: c.state, from: c.from, savedAs: c.savedAs, type: c.blob && c.blob.type, bytes: c.blob && c.blob.size, cadence: S.result.timing && S.result.timing.cadence, strides: S.result.quality.strides, dur: S.capture.duration, fps: +(S.capture.frames.length / S.capture.duration).toFixed(1) }; });
  console.log('     ' + JSON.stringify(first));
  check('the walk is recorded and saved without being asked', first.state === 'ready' && saved.length === 1 && path.basename(saved[0]) === first.savedAs, await footage());
  check('the file is named for the patient code, date and time', /^P-014-a_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.mp4$/.test(first.savedAs), first.savedAs);
  const f1 = probe(saved[0]);
  console.log('     ' + JSON.stringify(f1));
  check('the saved file is a sound H.264 MP4 of the whole walk at the camera’s own size and rate', f1.codec === 'h264' && /mp4/.test(f1.format) && f1.width === 1280 && f1.height === 372 && !f1.broken && Math.abs(f1.duration - first.dur) < 1.5 && f1.frames / f1.duration > 26, f1.frames + ' frames in ' + f1.duration.toFixed(1) + ' s, live reading used ' + first.fps + ' a second');
  await page.screenshot({ path: '/home/claude/gait/test/shots/footage-1-saved.png' });

  // the session remembers its footage
  await page.getByRole('button', { name: 'Save this session' }).click();
  const linked = await page.evaluate(() => window.GaitTracker.state.data.sessions.slice(-1)[0].video);
  check('the saved session records which file is its footage', linked === first.savedAs, linked);

  // a second, exact measurement from the footage
  await page.getByRole('button', { name: 'Measure again from the footage' }).click();
  await page.waitForFunction(() => { const S = window.GaitTracker.state; return !S.job && S.result && S.source && S.source.clip && /Done/.test(document.querySelector('#status').textContent); }, null, { timeout: 120000 });
  const again = await page.evaluate(() => { const S = window.GaitTracker.state; return { cadence: S.result.timing && S.result.timing.cadence, strides: S.result.quality.strides, fps: S.result.quality.fps, frames: S.capture.frames.length, clip: !!S.capture.clip, review: window.GaitTracker.cam && window.GaitTracker.cam.mode, videoShown: !document.querySelector('#video').hidden, flags: S.result.quality.flags.map((f) => f.code) }; });
  console.log('     ' + JSON.stringify(again));
  check('measuring again from the footage uses every frame and agrees', again.cadence > 94 && again.cadence < 103 && again.fps > 26 && again.clip && again.review === 'review' && again.videoShown, 'cadence ' + again.cadence + ' at ' + again.fps + ' frames a second (live: ' + first.cadence + ' at ' + first.fps + ')');
  const bar = await page.locator('#savebar .msg').textContent();
  const after = await page.evaluate(() => { const l = window.GaitTracker.state.data.sessions; return { n: l.length, video: l[0].video, cadence: l[0].m.cadence, same: l[0].id === window.GaitTracker.state.savedId }; });
  check('the session saved from the live reading now holds the second reading, with no duplicate', /^Saved for/.test(bar) && after.n === 1 && after.same && after.video === first.savedAs && after.cadence === again.cadence, bar + ' -> ' + after.n + ' session, cadence ' + after.cadence);
  check('the box for the copy with tracking can be unticked and stays so', await page.evaluate(() => localStorage.getItem('gait-tracker/tracked')) === '0');
  await page.locator('#scrub').evaluate((el) => { el.value = '4'; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.waitForTimeout(700);
  const held = await page.evaluate(() => ({ video: +document.querySelector('#video').currentTime.toFixed(2), clock: document.querySelector('#clock').textContent, paused: document.querySelector('#video').paused }));
  check('the slider moves the footage to the place asked for, and holds it there', Math.abs(held.video - 4) < 0.1 && held.clock === '4.0 s' && held.paused, JSON.stringify(held));
  await page.locator('#stage').screenshot({ path: '/home/claude/gait/test/shots/footage-2-overlay.png' });

  // with saving switched off, nothing is written until asked
  await page.getByRole('button', { name: 'Record another walk' }).click();
  await page.waitForFunction(() => /Camera ready/.test(document.querySelector('#status').textContent), null, { timeout: 30000 });
  await page.uncheck('#keep-footage');
  await page.getByRole('button', { name: 'Start recording' }).click();
  await page.waitForTimeout(6000);
  await page.getByRole('button', { name: 'Stop and measure' }).click();
  await page.waitForFunction(() => !!window.GaitTracker.state.result, null, { timeout: 20000 });
  await clipReady();
  await page.waitForTimeout(800);
  check('with the box unticked nothing is saved by itself', saved.length === 1 && /until the next walk/.test(await footage()), await footage());
  await page.getByRole('button', { name: 'Save the footage' }).click();
  await page.waitForTimeout(1500);
  check('Save the footage writes the file when asked', saved.length === 2 && !probe(saved[1]).broken, path.basename(saved[1] || ''));
  check('the choice is remembered', await page.evaluate(() => localStorage.getItem('gait-tracker/footage')) === '0');

  // history shows the footage file
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const cell = await page.locator('#history-body table td.file').first().textContent();
  check('History lists the footage file beside the session', cell === first.savedAs, cell);
} catch (e) {
  problems.push('test stopped: ' + e.message.split('\n')[0]);
  console.log('FAIL test stopped -> ' + e.message.split('\n').slice(0, 5).join(' | '));
  try { console.log('     status: ' + await page.locator('#status').textContent() + ' | footage: ' + await footage().catch(() => '-')); } catch (x) { /* best effort */ }
}
console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall footage checks passed');
await browser.close();
process.exit(problems.length ? 1 : 0);
