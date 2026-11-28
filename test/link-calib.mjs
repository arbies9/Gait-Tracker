// Calibration with a phone as the wireless camera: the phone says how it is held (its motion
// sensor is played by hand here), the computer shows it, records it with each walk, and notices
// when the phone has been moved since it was calibrated. Also the notice on the phone's screen.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './server.mjs';
const require = createRequire('/opt/npm-tools/node_modules/');
const vendor = createRequire('/home/claude/gait/vendor/node_modules/');
const { chromium } = require('playwright');
const { PeerServer } = vendor('peer');

const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const SHOTS = '/home/claude/gait/test/shots';
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };

const { srv, port } = await startServer(0);
const signalPort = port + 1;
PeerServer({ host: '127.0.0.1', port: signalPort, path: '/' });
await new Promise((r) => setTimeout(r, 400));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/home/claude/gait/dl/crop/walk.y4m'] });
async function context(viewport, mobile) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, hasTouch: !!mobile, isMobile: !!mobile });
  await ctx.addInitScript((cfg) => { window.GAIT_TRACKER_CONFIG = cfg; }, { signal: { host: '127.0.0.1', port: signalPort, path: '/', secure: false }, iceServers: [] });
  await ctx.addInitScript(() => { try { localStorage.setItem('gait-tracker/tracked', '0'); localStorage.setItem('gait-tracker/footage', '0'); } catch (e) { /* no storage */ } });
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => {
    const file = path.join(LIB, new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1]);
    route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) });
  });
  await ctx.route(/huggingface\.co\/litert-community\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync('/home/claude/gait/dl/models/full_a.task') }));
  await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|^INFO: |XNNPACK/.test(m.text())) problems.push('console: ' + m.text().slice(0, 200)); });
  return page;
}
const station = await context({ width: 1280, height: 900 });
const phone = await context({ width: 390, height: 844 }, true);
const APP = 'http://127.0.0.1:' + port + '/dist/gait-tracker.html';
const status = () => station.locator('#status').textContent();
const calline = () => station.locator('#calline').innerText();
const connected = () => station.waitForFunction(() => /Phone connected/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
/** Hold the phone a certain way: its motion sensor reports these angles until told otherwise. */
const hold = (beta, gamma) => phone.evaluate(([b, g]) => {
  clearInterval(window.__hold);
  const send = () => window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', { alpha: 0, beta: b, gamma: g }));
  for (let i = 0; i < 40; i++) send();          // the reading is smoothed: let it settle at once
  window.__hold = setInterval(send, 100);
}, [beta, gamma]);
// A phone standing upright and turned by r degrees: see the engine test for where these angles come from.
const upright = (r) => (r >= 0 ? hold(90 - r, -90) : hold(90 + r, 90));
const lineSays = (re, ms) => station.waitForFunction((src) => new RegExp(src).test(document.querySelector('#calline').innerText), re.source, { timeout: ms || 8000 }).then(() => true, () => false);
async function spot(x, y) {
  const b = await station.locator('#stage').boundingBox();
  const size = await station.evaluate(() => { const c = window.GaitTracker.cam; return [c.W, c.H]; });
  const k = Math.min(b.width / size[0], b.height / size[1]), w = size[0] * k, h = size[1] * k;
  return [b.x + (b.width - w) / 2 + x * w, b.y + (b.height - h) / 2 + y * h];
}
async function clickAt(x, y) { const [px, py] = await spot(x, y); await station.mouse.move(px, py); await station.mouse.down(); await station.mouse.up(); }
async function calibrateDistance() {
  await station.locator('#calibrate').click();
  await station.waitForSelector('#calib:not([hidden]) #c-save');
  await station.waitForTimeout(250);
  if (await station.locator('#marks.edit .hit').count() === 0) { await clickAt(0.15, 0.9); await clickAt(0.85, 0.9); await station.fill('#c-m', '2.5'); }
}
async function walk(seconds) {
  await station.getByRole('button', { name: 'Start recording' }).click();
  await station.waitForTimeout(seconds * 1000);
  await station.getByRole('button', { name: 'Stop and measure' }).click();
  await station.waitForFunction(() => { const S = window.GaitTracker.state; return !S.job && !!S.result; }, null, { timeout: 30000 });
  return station.evaluate(() => { const S = window.GaitTracker.state, r = S.result; return { ok: r.ok, scale: r.lengths && r.lengths.scale, flags: r.quality.flags.map((f) => f.code), cal: S.capture.cal, text: [...document.querySelectorAll('#results h3.sub ~ *')].slice(0, 2).map((n) => n.innerText.replace(/\n+/g, ' | ')).join('  ||  ') }; });
}
async function again() {
  await station.getByRole('button', { name: 'Record another walk' }).click();
  await connected();
  await station.waitForSelector('#live:not([hidden])', { timeout: 20000 });
}

try {
  await station.goto(APP);
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await station.waitForFunction(() => /Waiting for the phone/.test((document.querySelector('#pair-status') || {}).textContent || ''), null, { timeout: 15000 });
  const url = await station.evaluate(() => window.GaitTracker.cam.pair.url);
  await phone.goto(url);
  await phone.waitForSelector('#p-start');
  check('the phone’s start card carries the notice', /Gait Tracker is a tool and can make mistakes\. Check its numbers before relying on them\./.test(await phone.locator('#p-card').innerText()));
  await phone.getByRole('button', { name: 'Start the camera' }).click();
  await phone.waitForFunction(() => /Sending the picture/.test(document.querySelector('#p-state').textContent), null, { timeout: 30000 });
  await connected();
  await station.waitForSelector('#live:not([hidden])', { timeout: 30000 });
  await station.waitForFunction(() => window.GaitTracker.cam.W === 1280, null, { timeout: 30000 });

  /* ---- a phone with no motion sensor says so ---- */
  check('with no reading from the phone, the computer says so after a moment', await lineSays(/Phone level: no reading from this phone\./, 9000), await calline());
  check('and the phone shows no level line', await phone.locator('#p-level').isHidden());

  /* ---- the level, on the phone and on the computer ---- */
  await upright(0);
  await phone.waitForSelector('#p-level:not([hidden])');
  let lv = await phone.evaluate(() => ({ text: document.querySelector('#p-level-text').textContent, tone: document.querySelector('#p-level').dataset.tone, roll: getComputedStyle(document.querySelector('#p-line')).getPropertyValue('--roll').trim() }));
  check('a phone standing straight reads Level', lv.text === 'Level' && lv.tone === 'on' && /^-?0\.0deg$/.test(lv.roll), JSON.stringify(lv));
  check('the computer shows the phone’s level under the picture', await lineSays(/Phone level: 0\.0° off level\./), await calline());
  await upright(5);
  await phone.waitForFunction(() => /5\.0° off level/.test(document.querySelector('#p-level-text').textContent));
  lv = await phone.evaluate(() => ({ text: document.querySelector('#p-level-text').textContent, tone: document.querySelector('#p-level').dataset.tone, roll: getComputedStyle(document.querySelector('#p-line')).getPropertyValue('--roll').trim() }));
  check('turned 5°, it says so and its line turns to stay with the horizon', lv.tone === 'wait' && lv.roll === '5.0deg', JSON.stringify(lv));
  check('the computer follows', await lineSays(/Phone level: 5\.0° off level\./), await calline());
  await phone.screenshot({ path: SHOTS + '/linkcal-1-phone-tilted.png' });
  check('the phone’s screen carries the notice while it is the camera', /Gait Tracker is a tool and can make mistakes\. Check its numbers\./.test(await phone.locator('#p-bar').innerText()) && await phone.locator('#p-bar .p-warn').isVisible());
  // A phone on its side, pointing a little downward.
  await hold(0, -82);
  await phone.waitForFunction(() => /pointing 8° down/.test(document.querySelector('#p-level-text').textContent)).catch(() => {});
  check('pointing down is reported too', /pointing 8° down/.test(await phone.locator('#p-level-text').textContent()), await phone.locator('#p-level-text').textContent());

  /* ---- calibrated with the phone level; then the phone is moved ---- */
  await upright(0.4);
  await lineSays(/Phone level: 0\.4° off level\./);
  await calibrateDistance();
  check('the calibration panel shows the phone’s own reading', /The phone’s own sensor reads 0\.4° off level\./.test(await station.locator('#c-phone').innerText()), await station.locator('#c-phone').innerText());
  await station.locator('#c-save').click();
  await station.waitForSelector('#calib', { state: 'hidden' });
  const kept = await station.evaluate(() => window.GaitTracker.cam.cal);
  check('the calibration notes how the phone was held', kept && kept.phone && Math.abs(kept.phone.roll - 0.4) < 0.11 && kept.dist.m === 2.5, JSON.stringify(kept && kept.phone));
  const w1 = await walk(9);
  console.log('     ' + w1.text);
  check('a walk with the phone level and a distance marked counts as calibrated for both', w1.ok && w1.scale === 'marks' && /Calibrated for distance and level/.test(w1.text) && /the phone’s own sensor read 0\.4° off level during the walk, which is level enough/.test(w1.text) && !w1.flags.includes('tilted') && !w1.flags.includes('cal_moved'), JSON.stringify(w1.flags));
  check('how the phone was held during the walk is kept with it', w1.cal && w1.cal.sensor && Math.abs(w1.cal.sensor.roll - 0.4) < 0.11, JSON.stringify(w1.cal && w1.cal.sensor));
  await station.fill('#f-patient', 'P-PHONE');
  await station.getByRole('button', { name: 'Save this session' }).click();
  const s1 = await station.evaluate(() => window.GaitTracker.state.data.sessions.slice(-1)[0].cal);
  check('and saved with the session', s1.dist === 2.5 && s1.level === true && s1.how === 'sensor' && Array.isArray(s1.tilt), JSON.stringify(s1));

  await again();
  await upright(3.2);
  check('when the phone is moved, the computer notices', await lineSays(/The phone has moved since it was calibrated\. Calibrate again\./, 10000), await calline());
  const acts = await station.$$eval('#actions button', (b) => b.map((x) => x.textContent + (x.classList.contains('primary') ? '*' : '')));
  check('and Calibrate is the main button again', acts[0] === 'Calibrate again*' && acts[1] === 'Start recording', acts.join(', '));
  await station.screenshot({ path: SHOTS + '/linkcal-2-moved.png' });
  const w2 = await walk(9);
  console.log('     ' + w2.text);
  check('a walk recorded anyway carries the caution', w2.ok && w2.flags.includes('cal_moved') && /Calibrated for distance, not for level|Not calibrated|not for level/.test(w2.text) && /The phone was moved after it was calibrated/.test(w2.text), JSON.stringify(w2.flags));
  check('and, with no upright marked, a caution about the lean angles', w2.flags.includes('tilted') && /3\.2° off level during the walk, and no upright was marked/.test(w2.text));

  /* ---- calibrated again where it now stands, with an upright marked ---- */
  await again();
  await calibrateDistance();
  await station.getByRole('button', { name: 'Mark an upright' }).click();
  await clickAt(0.5, 0.15); await clickAt(0.5, 0.75);
  await station.locator('#c-save').click();
  await station.waitForSelector('#calib', { state: 'hidden' });
  check('calibrating again clears the warning', /^Calibrated at \d\d:\d\d: floor marks 2\.50 m apart; level checked\./.test(await calline()) && !/phone has moved/.test(await calline()), await calline());
  const w3 = await walk(9);
  console.log('     ' + w3.text);
  check('with an upright marked, the picture decides the level and the sensor is only recorded', w3.ok && !w3.flags.includes('tilted') && !w3.flags.includes('cal_moved') && /Calibrated for distance and level/.test(w3.text) && /checked against an upright marked in the picture/.test(w3.text), JSON.stringify(w3.flags));

  /* ---- switching to the phone's other camera clears the calibration ---- */
  await again();
  await phone.getByRole('button', { name: 'Switch camera' }).click();
  await station.waitForFunction(() => /switched cameras/.test(document.querySelector('#status').textContent), null, { timeout: 15000 }).catch(() => {});
  check('switching to the phone’s other camera clears the calibration', /The phone switched cameras, so the calibration was cleared\. Calibrate again\./.test(await status()) && /^Not calibrated/.test(await calline()) && await station.evaluate(() => window.GaitTracker.cam.cal === null && localStorage.getItem('gait-tracker/calibration') === '{}'), await status());
} catch (e) {
  problems.push('test stopped: ' + e.message.split('\n')[0]);
  console.log('FAIL test stopped -> ' + e.message.split('\n').slice(0, 6).join(' | '));
  try { console.log('     station status: ' + await status() + ' / ' + await calline().catch(() => '-')); } catch (x) { /* the page is gone */ }
  await station.screenshot({ path: SHOTS + '/linkcal-fail-station.png' }).catch(() => {});
  await phone.screenshot({ path: SHOTS + '/linkcal-fail-phone.png' }).catch(() => {});
}

console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall phone calibration checks passed');
await browser.close();
srv.close();
process.exit(problems.length ? 1 : 0);
