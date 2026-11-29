// A phone as the wireless camera, end to end: two browser windows (the computer and the phone),
// a local copy of the pairing service, a real WebRTC link between them, and a real walking video
// fed into the phone's (fake) camera.
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './server.mjs';
import { probe } from './probe.mjs';
const require = createRequire('/opt/npm-tools/node_modules/');
const vendor = createRequire('/home/claude/gait/vendor/node_modules/');
const { chromium } = require('playwright');
const { PeerServer } = vendor('peer');
const jsQR = vendor('jsqr');
const { PNG } = vendor('pngjs');

const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const SHOTS = '/home/claude/gait/test/shots';
const problems = [];
const reports = [];      // sizes of the usage reports the tracking library tried to send
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };

const { srv, port } = await startServer(0);
const signalPort = port + 1;
const peerServer = PeerServer({ host: '127.0.0.1', port: signalPort, path: '/' });
await new Promise((r) => setTimeout(r, 400));
const seen = [];       // what the pairing service gets to see
peerServer.on('message', (client, message) => { if (message.type !== 'HEARTBEAT') seen.push(JSON.stringify(message)); });

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/home/claude/gait/dl/crop/walk.y4m'] });
const hosts = new Set();
async function context(viewport, mobile) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: mobile ? 2 : 1, hasTouch: !!mobile, isMobile: !!mobile });
  await ctx.addInitScript((cfg) => { window.GAIT_TRACKER_CONFIG = cfg; }, { signal: { host: '127.0.0.1', port: signalPort, path: '/', secure: false }, iceServers: [] });
  await ctx.addInitScript(() => { try { localStorage.setItem('gait-tracker/tracked', '0'); } catch (e) { /* no storage */ } });      // off to begin with; ticked further down
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => {
    const file = path.join(LIB, new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1]);
    route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) });
  });
  await ctx.route(/huggingface\.co\/litert-community\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync('/home/claude/gait/dl/models/full_a.task') }));
  // The tracking library's own usage reports to Google: answered here, and kept to look at.
  await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => { const body = route.request().postDataBuffer(); reports.push(body ? body.length : 0); route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|^INFO: |XNNPACK/.test(m.text())) problems.push('console: ' + m.text().slice(0, 200)); });
  page.on('request', (r) => { try { if (/^https?:/.test(r.url())) hosts.add(new URL(r.url()).host); } catch (e) { /* not a web address */ } });      // blob: and data: addresses never leave the page
  return page;
}
const station = await context({ width: 1280, height: 900 });
const phone = await context({ width: 390, height: 844 }, true);
const OUT = '/tmp/footage-link';
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const saved = [];
station.on('download', async (d) => { const f = path.join(OUT, d.suggestedFilename()); await d.saveAs(f); saved.push(f); });
const APP = 'http://127.0.0.1:' + port + '/dist/gait-tracker.html';
const status = () => station.locator('#status').textContent();
const pairStatus = () => station.locator('#pair-status').textContent();
const pill = () => phone.locator('#p-state').textContent();
const connected = () => station.waitForFunction(() => /Phone connected/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });

try {
  /* ---- pairing ---- */
  await station.goto(APP);
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await station.waitForSelector('#pair .pair-code svg');
  await station.waitForFunction(() => /Waiting for the phone/.test(document.querySelector('#pair-status').textContent), null, { timeout: 15000 });
  const url = await station.evaluate(() => window.GaitTracker.cam.pair.url);
  check('the computer shows a pairing code', /#cam=gt-[a-z0-9]{12}\.[\w-]{22}$/.test(url), url.replace(/\.[\w-]{22}$/, '.<secret>'));
  await station.screenshot({ path: SHOTS + '/link-1-pairing.png' });
  const png = PNG.sync.read(await station.locator('#pair .pair-code').screenshot());
  const read = jsQR(new Uint8ClampedArray(png.data), png.width, png.height);
  check('the code on screen scans to the phone link', !!read && read.data === url, read ? 'decoded ' + read.data.length + ' characters' : 'not readable');

  await phone.goto(url);
  await phone.waitForSelector('#p-start');
  const phoneUi = await phone.evaluate(() => ({ header: getComputedStyle(document.querySelector('header.top')).display, card: document.querySelector('#p-card').innerText.split('\n')[0], title: document.title }));
  check('the phone opens a camera page, not the app', phoneUi.header === 'none' && /camera/i.test(phoneUi.card), phoneUi.title + ' / ' + phoneUi.card);
  await phone.screenshot({ path: SHOTS + '/link-2-phone-start.png' });
  await phone.getByRole('button', { name: 'Start the camera' }).click();
  await phone.waitForFunction(() => /Sending the picture/.test(document.querySelector('#p-state').textContent), null, { timeout: 30000 });
  check('the phone reports it is sending', true, await pill());
  await connected();
  check('the computer shows the phone as connected', true, await status());
  await station.waitForSelector('#live:not([hidden])', { timeout: 30000 });
  await station.fill('#f-patient', 'P-LINK');
  // Start recording at once, while the link is still sharpening the picture: the recording has to
  // survive the picture changing size under it.
  await station.getByRole('button', { name: 'Start recording' }).click();
  const early = await station.evaluate(() => { const c = window.GaitTracker.cam; return { W: c.W, H: c.H, refW: c.refW }; });
  await station.waitForFunction(() => window.GaitTracker.cam.W === 1280, null, { timeout: 30000 });
  await station.waitForTimeout(9000);
  const net = await station.evaluate(() => { const c = window.GaitTracker.cam; return { net: c.net, W: c.W, H: c.H, refW: c.refW, rtp: c.clock.first !== undefined, frames: c.frames.length, t: c.frames.length ? +c.frames[c.frames.length - 1].t.toFixed(1) : 0, status: document.querySelector('#status').textContent }; });
  check('the picture arrives directly, reaches full size, and carries the phone’s own frame timing', net.W === 1280 && net.rtp && net.net && net.net.route === 'local', JSON.stringify(net.net) + ' ' + net.W + '×' + net.H);
  check('a recording carries on when the link sharpens the picture', net.refW === early.refW && net.t > 8 && !/changed shape/.test(net.status), 'started at ' + early.W + '×' + early.H + ', now ' + net.W + '×' + net.H + ', kept in ' + net.refW + ' wide units, ' + net.frames + ' frames over ' + net.t + ' s');
  await phone.screenshot({ path: SHOTS + '/link-3-phone-sending.png' });

  /* ---- a walk measured over the link ---- */
  const live = await station.$$eval('#live .ro', (els) => els.map((e) => e.innerText.replace(/\n/g, ' | ')));
  console.log('     live: ' + live.join('  ;  '));
  await station.screenshot({ path: SHOTS + '/link-4-live.png' });
  await station.getByRole('button', { name: 'Stop and measure' }).click();
  await station.waitForFunction(() => !!window.GaitTracker.state.result, null, { timeout: 20000 });
  const info = await station.evaluate(() => { const S = window.GaitTracker.state, r = S.result, c = S.capture; const gaps = c.frames.slice(1).map((f, i) => f.t - c.frames[i].t).sort((a, b) => a - b); return { soft: c.softPct, frames: c.frames.length, fps: +(c.frames.length / c.duration).toFixed(1), medianGap: +gaps[gaps.length >> 1].toFixed(4), ok: r.ok, view: r.view, cadence: r.timing && r.timing.cadence, stepL: r.timing && r.timing.stepTime.L, stepR: r.timing && r.timing.stepTime.R, flags: r.quality.flags.map((f) => f.level + ':' + f.code) }; });
  console.log('     ' + JSON.stringify(info));
  check('a walk is measured over the wireless link', info.ok && info.view === 'side' && info.cadence > 90 && info.cadence < 106, 'cadence ' + info.cadence + ', step ' + info.stepL + ' / ' + info.stepR);
  check('the share of the walk that arrived soft is worked out', info.soft >= 1 && info.soft <= 60, info.soft + '% of frames below full sharpness');
  const order = await station.evaluate(() => window.GaitTracker.state.capture.frames.every((f, i, a) => i === 0 || f.t > a[i - 1].t));
  check('frame times always move forward', order && info.medianGap >= 0.03 && info.medianGap < 0.2, 'median gap ' + info.medianGap + ' s');
  /* ---- the footage: recorded on the phone, passed to the computer, saved there ---- */
  await station.waitForFunction(() => { const c = window.GaitTracker.state.capture; return c && c.clip && c.clip.state !== 'wait'; }, null, { timeout: 40000 });
  await station.waitForTimeout(1000);
  const clip = await station.evaluate(() => { const c = window.GaitTracker.state.capture.clip; return { state: c.state, from: c.from, savedAs: c.savedAs, bytes: c.blob && c.blob.size, type: c.blob && c.blob.type, dur: window.GaitTracker.state.capture.duration }; });
  console.log('     ' + JSON.stringify(clip) + ' | phone says: ' + (await phone.locator('#p-take').textContent() || '(nothing)'));
  check('the phone records the walk and hands the footage to the computer', clip.state === 'ready' && clip.from === 'phone' && saved.length === 1 && path.basename(saved[0]) === clip.savedAs, await station.locator('#footage span').textContent());
  const pf = probe(saved[0]);
  console.log('     ' + JSON.stringify(pf));
  check('that footage is the phone’s own sharp picture throughout, though the live picture started soft', pf.codec === 'h264' && pf.sizes.length === 1 && pf.width === 1280 && !pf.broken && Math.abs(pf.duration - clip.dur) < 2.5 && pf.frames / pf.duration > 24, pf.frames + ' frames in ' + pf.duration.toFixed(1) + ' s at ' + pf.sizes.join(' / '));
  await station.getByRole('button', { name: 'Save this session' }).click();
  await station.waitForSelector('#savebar >> text=Saved for');
  check('the session records its footage file', await station.evaluate(() => window.GaitTracker.state.data.sessions[0].video) === clip.savedAs, clip.savedAs);
  await station.getByRole('button', { name: 'Measure again from the footage' }).click();
  await station.waitForFunction(() => { const S = window.GaitTracker.state; return !S.job && S.result && S.source && S.source.clip && /Done/.test(document.querySelector('#status').textContent); }, null, { timeout: 150000 });
  const again = await station.evaluate(() => { const S = window.GaitTracker.state; return { cadence: S.result.timing && S.result.timing.cadence, stepL: S.result.timing && S.result.timing.stepTime.L, stepR: S.result.timing && S.result.timing.stepTime.R, fps: S.result.quality.fps, flags: S.result.quality.flags.map((f) => f.code) }; });
  console.log('     ' + JSON.stringify(again));
  check('measuring again from the phone’s footage reads every frame', again.cadence > 94 && again.cadence < 103 && again.fps > 24 && !again.flags.includes('soft'), 'cadence ' + again.cadence + ', step ' + again.stepL + ' / ' + again.stepR + ' at ' + again.fps + ' frames a second');
  await station.screenshot({ path: SHOTS + '/link-5-footage.png' });

  await station.getByRole('button', { name: 'Record another walk' }).click();
  await connected();
  await station.waitForSelector('#live:not([hidden])', { timeout: 20000 });
  check('the next walk starts without pairing again', /Sending the picture/.test(await pill()), await status());

  /* ---- with the second box ticked, the copy with tracking follows a walk by itself ---- */
  await station.check('#keep-tracked');
  await station.getByRole('button', { name: 'Start recording' }).click();
  await station.waitForTimeout(9000);
  const before = saved.length, tStop = Date.now();
  await station.getByRole('button', { name: 'Stop and measure' }).click();
  await station.waitForFunction(() => { const S = window.GaitTracker.state; return !S.job && S.capture && S.capture.tracked && S.source && S.source.clip; }, null, { timeout: 300000 });
  await station.waitForTimeout(1000);
  const took = (Date.now() - tStop) / 1000;
  const pair = saved.slice(before).sort();
  const two = await station.evaluate(() => { const S = window.GaitTracker.state; return { from: S.capture.clip.from, fps: S.result.quality.fps, cadence: S.result.timing && S.result.timing.cadence, dur: S.capture.duration, footage: document.querySelector('#footage').innerText.split('\n')[0] }; });
  const pp = pair.length === 2 ? probe(pair[0]) : null, pt = pair.length === 2 ? probe(pair[1]) : null;
  console.log('     ' + JSON.stringify(two) + '\n     plain ' + JSON.stringify(pp) + '\n     copy  ' + JSON.stringify(pt));
  check('over the link too: the phone’s footage and its copy with tracking are both saved, under one name', pair.length === 2 && path.basename(pair[1]) === path.basename(pair[0]).replace('.mp4', '_tracking.mp4') && two.from === 'phone' && /copy with tracking is saved as/.test(two.footage), pair.map((f) => path.basename(f)).join(' + '));
  // The copy is made as the walk plays: with two browser windows busy on this small machine a few frames can be skipped.
  check('the copy is made from the phone’s sharp recording and covers the whole walk', !!pt && !pt.broken && pt.codec === 'h264' && pt.width === 1280 && pt.sizes.length === 1 && Math.abs(pt.duration - pp.duration) < 0.3 && pt.frames >= 0.9 * pp.frames && pt.frames <= pp.frames + 4 && two.fps > 24, pt ? pt.frames + ' frames in ' + pt.duration.toFixed(1) + ' s (footage ' + pp.frames + ' in ' + pp.duration.toFixed(1) + ' s); ' + took.toFixed(0) + ' s after Stop for a ' + two.dur.toFixed(0) + ' s walk on this machine' : 'missing');
  await station.getByRole('button', { name: 'Record another walk' }).click();
  await connected();
  await station.waitForSelector('#live:not([hidden])', { timeout: 20000 });
  await station.uncheck('#keep-tracked');

  /* ---- the computer closes its camera, then opens it again: the phone comes back by itself ---- */
  await station.getByRole('button', { name: 'Close camera' }).click();
  await phone.waitForFunction(() => /closed its camera/.test(document.querySelector('#p-state').textContent), null, { timeout: 15000 });
  check('the phone is told when the computer closes its camera', true, await pill());
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await connected();
  check('reopening the camera on the computer brings the phone straight back', /Sending the picture/.test(await pill()), await status());

  /* ---- the computer's page is reloaded: same code, the phone is called back ---- */
  await station.reload();
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await connected();
  const url2 = await station.evaluate(() => window.GaitTracker.cam.pair.url);
  check('a reload keeps the pairing and the saved session', url2 === url && await station.evaluate(() => window.GaitTracker.state.data.sessions.length === 1), await status());

  /* ---- the phone stops: the computer says so and offers the code again ---- */
  await phone.getByRole('button', { name: 'Stop' }).click();
  await station.waitForSelector('#pair:not([hidden])', { timeout: 15000 });
  await station.waitForFunction(() => /stopped sending/.test(document.querySelector('#pair-status').textContent), null, { timeout: 15000 });
  check('the computer notices when the phone stops', true, await pairStatus());
  await phone.getByRole('button', { name: 'Start the camera' }).click();
  await connected();
  check('starting the phone again reconnects', true, await status());

  /* ---- a new code retires the old one ---- */
  await station.getByRole('button', { name: 'Close camera' }).click();
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await connected();
  await station.selectOption('#cam-source', '__phone');     // stays on the phone
  await station.getByRole('button', { name: 'Close camera' }).click();
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await station.waitForSelector('#pair .pair-code svg, #live:not([hidden])');
  await connected();
  await station.evaluate(() => { window.__old = window.GaitTracker.cam.pair.url; });
  // New code: only reachable from the pairing card, so drop the link first by stopping the phone.
  await phone.getByRole('button', { name: 'Stop' }).click();
  await station.waitForSelector('#pair:not([hidden])', { timeout: 15000 });
  await station.getByRole('button', { name: 'New code' }).click();
  await station.waitForFunction(() => window.GaitTracker.cam && window.GaitTracker.cam.pair.url && window.GaitTracker.cam.pair.url !== window.__old && /Waiting for the phone/.test(document.querySelector('#pair-status').textContent), null, { timeout: 15000 });
  await phone.getByRole('button', { name: 'Start the camera' }).click();      // still holding the old code
  await phone.waitForFunction(() => /not answering/.test(document.querySelector('#p-state').textContent), null, { timeout: 30000 });
  check('after New code, a phone holding the old code cannot connect', /Waiting for the phone/.test(await pairStatus()), await pill());

  /* ---- the pairing service re-attaches a client it still remembers without greeting it ---- */
  const card = await station.evaluate(() => sessionStorage.getItem('gait-tracker/station'));
  const twin = await context({ width: 1280, height: 900 });
  await twin.addInitScript((c) => { sessionStorage.setItem('gait-tracker/station', c); }, card);
  await twin.goto(APP);
  await twin.getByRole('button', { name: 'Phone as camera' }).click();
  await twin.waitForFunction(() => /Waiting for the phone/.test((document.querySelector('#pair-status') || {}).textContent || ''), null, { timeout: 8000 });
  check('a line that is taken up again without a greeting still comes up', true, await twin.locator('#pair-status').textContent());
  await twin.close();

  /* ---- what the pairing service saw ---- */
  const leaked = seen.filter((m) => /candidate:|a=fingerprint|v=0|ice-ufrag|192\.|127\.0/.test(m));
  const shapes = [...new Set(seen.map((m) => { const o = JSON.parse(m); return o.type + ':' + Object.keys(o.payload || {}).sort().join('+'); }))];
  check('the pairing service only ever saw sealed messages', seen.length >= 4 && leaked.length === 0 && shapes.every((s) => /:(box\+iv)?$/.test(s)), seen.length + ' messages, shapes ' + shapes.join(' '));
  check('nothing else on the network was contacted', [...hosts].every((h) => /^127\.0\.0\.1:|cdn\.jsdelivr\.net|huggingface\.co|odml\.pa\.googleapis\.com/.test(h)), [...hosts].join(', ') + '; usage reports: ' + reports.join(', ') + ' bytes');
} catch (e) {
  problems.push('test stopped: ' + e.message.split('\n')[0]);
  console.log('FAIL test stopped -> ' + e.message.split('\n').slice(0, 6).join(' | '));
  try { console.log('     station status: ' + await status()); console.log('     station pair: ' + await station.locator('#pair').innerText().catch(() => '-')); console.log('     phone: ' + await pill()); } catch (x) { /* best effort */ }
  await station.screenshot({ path: SHOTS + '/link-fail-station.png' }).catch(() => {});
  await phone.screenshot({ path: SHOTS + '/link-fail-phone.png' }).catch(() => {});
}

console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall link checks passed');
await browser.close();
srv.close();
process.exit(problems.length ? 1 : 0);
