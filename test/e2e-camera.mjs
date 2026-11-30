// Live-camera path, using Chrome's fake camera fed from a real walking video, then a set of
// fake cameras to check that a separate camera can be picked and is remembered.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const PAGE = 'file:///home/claude/gait/dist/gait-tracker.html';
const problems = [];
const reports = [];      // sizes of the usage reports the tracking library tried to send
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };

async function open(args, viewport) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-fake-ui-for-media-stream'].concat(args) });
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1 });
  await ctx.addInitScript(() => { try { localStorage.setItem('gait-tracker/tracked', '0'); } catch (e) { /* no storage */ } });      // the copy with tracking has its own test (tracked.mjs)
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => {
    const file = path.join(LIB, new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1]);
    route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) });
  });
  await ctx.route(/huggingface\.co\/litert-community\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync('/home/claude/gait/dl/models/full_a.task') }));
  // The tracking library's own usage reports to Google: answered here, and kept to look at.
  await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => { const body = route.request().postDataBuffer(); reports.push(body ? body.length : 0); route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  // The tracking library prints its start-up notes as errors; they are not problems.
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|^INFO: |XNNPACK/.test(m.text())) problems.push('console: ' + m.text().slice(0, 200)); });
  const hosts = new Set();
  page.on('request', (r) => { try { const u = new URL(r.url()); if (/^https?:$/.test(u.protocol)) hosts.add(u.host); } catch (e) { /* not a web address */ } });
  await page.goto(PAGE);
  return { browser, page, hosts };
}
const status = (page) => page.locator('#status').textContent();
const readouts = (page) => page.$$eval('#live .ro', (els) => els.map((e) => e.innerText.replace(/\n/g, ' | ')));
const ready = (page) => page.waitForFunction(() => /Camera ready|cannot|not allowed|could not|No camera/i.test(document.querySelector('#status').textContent), null, { timeout: 90000 });

/* ---- A: a real walk through the camera path ---- */
{
  const { browser, page, hosts } = await open(['--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/home/claude/gait/dl/crop/walk.y4m'], { width: 1280, height: 900 });
  await page.getByRole('button', { name: 'Live camera' }).click();
  await ready(page);
  check('camera opens', /Camera ready/.test(await status(page)), await status(page));
  const opts = await page.$$eval('#cam-source option', (o) => o.map((x) => x.textContent));
  check('camera list offers the camera and a phone', opts.length === 2 && /phone/i.test(opts[1]), JSON.stringify(opts));
  await page.waitForTimeout(2500);
  console.log('     live before recording: ' + (await readouts(page)).join('  ;  '));
  check('live readouts show while watching', (await readouts(page)).length === 4 && !/Recording/.test(await page.locator('#rec').textContent()));
  await page.getByRole('button', { name: 'Start recording' }).click();
  await page.waitForTimeout(11000);
  const live = await readouts(page);
  console.log('     live while recording: ' + live.join('  ;  ') + '  ;  badge: ' + await page.locator('#rec').textContent());
  check('running step count and cadence appear', /Steps \| \d+/.test(live[2]) && /Cadence \| \d+ steps\/min/.test(live[3]), live[2] + ' / ' + live[3]);
  await page.screenshot({ path: '/home/claude/gait/test/shots/camera-live.png' });
  await page.evaluate(() => { window.__camera = window.GaitTracker.cam.stream; });        // to see afterwards whether it was really switched off
  await page.getByRole('button', { name: 'Stop and measure' }).click();
  await page.waitForFunction(() => !!window.GaitTracker.state.result, null, { timeout: 20000 });
  const info = await page.evaluate(() => { const S = window.GaitTracker.state, r = S.result, c = S.capture; return { frames: c.frames.length, fps: +(c.frames.length / c.duration).toFixed(1), ok: r.ok, view: r.view, cadence: r.timing && r.timing.cadence, stepL: r.timing && r.timing.stepTime.L, stepR: r.timing && r.timing.stepTime.R, flags: r.quality.flags.map((f) => f.level + ':' + f.code) }; });
  console.log('     ' + JSON.stringify(info));
  check('the walk is measured', info.ok && info.view === 'side' && info.cadence > 90 && info.cadence < 106, 'cadence ' + info.cadence);
  check('live cadence agrees with the final number', Math.abs(parseFloat(live[3].replace(/[^0-9.]+/g, ' ').trim()) - info.cadence) < 6, live[3]);
  await page.waitForFunction(() => window.GaitTracker.cam && window.GaitTracker.cam.released, null, { timeout: 10000 });
  const after = await page.evaluate(() => ({ tracks: window.__camera.getTracks().map((t) => t.readyState), held: !!window.GaitTracker.cam.stream, shown: !!document.querySelector('#video').srcObject, clip: window.GaitTracker.state.capture.clip.state, status: document.querySelector('#status').textContent }));
  check('once the walk is recorded, the camera is switched off', after.tracks.length > 0 && after.tracks.every((x) => x === 'ended') && !after.held && !after.shown, 'camera ' + after.tracks.join(','));
  check('and the page says so', /^Walk measured from the live picture\. The camera is off until the next walk\.$/.test(after.status), after.status);
  check('and its footage was finished first', after.clip === 'ready', 'footage ' + after.clip);
  const acts = await page.$$eval('#actions button', (b) => b.map((x) => x.textContent));
  check('the walk stays on screen, with a way to record another and a way out', acts.includes('Record another walk') && acts.includes('Back to the start') && !acts.includes('Close camera'), acts.join(', '));
  await page.screenshot({ path: '/home/claude/gait/test/shots/camera-after.png' });

  await page.getByRole('button', { name: 'Record another walk' }).click();
  await ready(page);
  await page.waitForSelector('#live:not([hidden])', { timeout: 15000 });
  const again = await page.evaluate(() => ({ live: window.GaitTracker.cam.stream.getTracks().every((t) => t.readyState === 'live'), fresh: window.GaitTracker.cam.stream !== window.__camera, result: window.GaitTracker.state.result }));
  check('Record another walk opens the same camera again, with nothing to set up', /Camera ready: .*walk\.y4m/.test(await status(page)) && again.live && again.fresh && again.result === null, await status(page));
  await page.getByRole('button', { name: 'Start recording' }).click();
  await page.waitForTimeout(7000);
  await page.getByRole('button', { name: 'Stop and measure' }).click();
  await page.waitForFunction(() => !!window.GaitTracker.state.result, null, { timeout: 20000 });
  check('second walk is measured', await page.evaluate(() => window.GaitTracker.state.result.ok === true));

  await page.getByRole('button', { name: 'Back to the start' }).click();
  const idle = await page.evaluate(() => ({ source: window.GaitTracker.state.source, cam: window.GaitTracker.cam, row: document.querySelector('#camrow').hidden, btns: [...document.querySelectorAll('#actions button')].map((b) => b.textContent) }));
  check('Back to the start clears the walk and returns to the start', idle.source === null && idle.cam === null && idle.row && idle.btns.includes('Choose or record video') && idle.btns.includes('Phone as camera'), idle.btns.join(', '));

  await page.getByRole('button', { name: 'Phone as camera' }).click();
  const pair = await page.locator('#pair').innerText();
  check('opened from a file, the phone route explains what it needs', /web address/.test(pair) && !(await page.locator('#pair svg').count()), pair.split('\n')[0]);
  await page.screenshot({ path: '/home/claude/gait/test/shots/pair-file.png' });
  await page.selectOption('#cam-source', { index: 0 });
  await ready(page);
  check('switching back to a connected camera works', /Camera ready/.test(await status(page)), await status(page));
  await page.getByRole('button', { name: 'Close camera' }).click();
  await page.waitForTimeout(1500);
  check('the page only contacts the tracking software’s download servers and its usage log', [...hosts].every((h) => /cdn\.jsdelivr\.net|huggingface\.co|odml\.pa\.googleapis\.com/.test(h)), [...hosts].join(', '));
  check('the library’s usage reports are far too small to hold a picture', reports.length > 0 && Math.max(...reports) < 4000, reports.length + ' reports, largest ' + Math.max(0, ...reports) + ' bytes');
  await browser.close();
}

/* ---- B: several cameras: pick one, and it is remembered ---- */
{
  const { browser, page } = await open(['--use-fake-device-for-media-stream=device-count=3'], { width: 390, height: 844 });
  await page.getByRole('button', { name: 'Live camera' }).click();
  await ready(page);
  const opts = await page.$$eval('#cam-source option', (o) => o.map((x) => x.textContent));
  check('all cameras are listed', opts.length === 4 && opts[2] === 'fake_device_2', JSON.stringify(opts));
  const first = await page.evaluate(() => document.querySelector('#cam-source').selectedOptions[0].textContent);
  const third = await page.$eval('#cam-source option:nth-child(3)', (o) => o.value);
  await page.selectOption('#cam-source', third);
  await page.waitForFunction(() => /Camera ready: fake_device_2/.test(document.querySelector('#status').textContent), null, { timeout: 60000 });
  check('a different camera can be picked', first === 'fake_device_0', 'was ' + first + ', now ' + await status(page));
  await page.waitForTimeout(1500);
  const body = (await readouts(page))[0];
  check('an empty picture says nobody is found', /Nobody found/.test(body), body);
  await page.screenshot({ path: '/home/claude/gait/test/shots/camera-pick-mobile.png' });
  await page.getByRole('button', { name: 'Close camera' }).click();
  await page.getByRole('button', { name: 'Live camera' }).click();
  await page.waitForFunction(() => /Camera ready/.test(document.querySelector('#status').textContent), null, { timeout: 60000 });
  check('the picked camera is remembered', /fake_device_2/.test(await status(page)), await status(page));
  await browser.close();
}

console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall camera checks passed');
process.exit(problems.length ? 1 : 0);
