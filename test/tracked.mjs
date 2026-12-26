// The second video of a walk: the footage with the tracking drawn on.
// A: for a video chosen from a file. B: by itself after a live walk. C: only when asked, with the box unticked.
// D: the tab is in the background for part of the time.
// Usage: node test/tracked.mjs [A|B|C ...]   (all three when none is named)
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { probe } from './probe.mjs';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const OUT = '/tmp/tracked-test', SHOTS = '/home/claude/gait/test/shots';
const parts = process.argv.slice(2).length ? process.argv.slice(2) : ['A', 'B', 'C', 'D'];
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/home/claude/gait/dl/crop/walk.y4m', '--autoplay-policy=no-user-gesture-required'] });
async function open() {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => { const file = path.join(LIB, new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1]); route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) }); });
  await ctx.route(/huggingface\.co\/litert-community\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync('/home/claude/gait/dl/models/full_a.task') }));
  await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  const saved = [];
  page.on('download', async (d) => { const f = path.join(OUT, d.suggestedFilename()); await d.saveAs(f); saved.push(f); });
  await page.goto('file:///home/claude/gait/dist/gait-tracker.html');
  return { ctx, page, saved };
}
const status = (page) => page.locator('#status').textContent();
const still = (file, t, out) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-ss', String(t), '-i', file, '-frames:v', '1', out]);
const until = async (fn, ms) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) throw new Error('waited ' + Math.round(ms / 1000) + ' s'); await new Promise((r) => setTimeout(r, 100)); } };
/** How much of a picture is close to a given colour: the skeleton's blue and orange are not in the plain footage. */
const share = (png, rgb) => +execFileSync('python3', ['-c', `
from PIL import Image
im = Image.open('${png}').convert('RGB'); px = im.getdata(); n = 0
for p in px:
    if abs(p[0]-${rgb[0]}) < 40 and abs(p[1]-${rgb[1]}) < 40 and abs(p[2]-${rgb[2]}) < 40: n += 1
print(n / len(px))`]).toString();

try {
  if (parts.includes('A')) {
    console.log('--- A: a video chosen from a file');
    const { ctx, page, saved } = await open();
    await page.fill('#f-patient', 'P-014');
    await page.setInputFiles('#file', '/home/claude/gait/dl/crop/walk_crop.mp4');
    await page.waitForFunction(() => { const S = window.GaitTracker.state; return !S.job && S.result && /Done/.test(document.querySelector('#status').textContent); }, null, { timeout: 180000 });
    const src = probe('/home/claude/gait/dl/crop/walk_crop.mp4');
    const btn = page.getByRole('button', { name: 'Save a copy with tracking' });
    check('a chosen video offers Save a copy with tracking', await btn.isVisible());
    const results0 = await page.locator('#results .tile').count();
    await btn.click();
    await page.waitForTimeout(1500);
    const mid = await page.evaluate(() => ({ job: !!window.GaitTracker.state.job, burnShown: !document.querySelector('#burn').hidden, tiles: document.querySelectorAll('#results .tile').length, stop: [...document.querySelectorAll('#actions button')].map((b) => b.textContent).join(), status: document.querySelector('#status').textContent, bar: !document.querySelector('#progress').hidden }));
    check('while the copy is made: progress and Stop on the stage, the results still on screen', mid.job && mid.burnShown && mid.tiles === results0 && results0 > 0 && mid.stop === 'Stop' && mid.bar && /copy with the tracking/.test(mid.status), mid.status);
    await page.locator('#stage').screenshot({ path: SHOTS + '/tracked-A-making.png' });
    await page.waitForFunction(() => !window.GaitTracker.state.job, null, { timeout: 60000 });
    await page.waitForTimeout(800);
    check('one file is saved, named after the video', saved.length === 1 && path.basename(saved[0]) === 'walk_crop_tracking.mp4', saved.map((f) => path.basename(f)).join());
    const f = probe(saved[0]);
    console.log('     source ' + JSON.stringify(src) + '\n     copy   ' + JSON.stringify(f));
    check('the copy is a sound H.264 MP4 with every frame of the walk at its own speed', f.codec === 'h264' && /mp4/.test(f.format) && !f.broken && Math.abs(f.frames - src.frames) <= 3 && Math.abs(f.duration - src.duration) < 0.2, f.frames + ' frames in ' + f.duration.toFixed(2) + ' s (the video: ' + src.frames + ' in ' + src.duration.toFixed(2) + ' s)');
    check('the picture keeps its size, with the strip added below it', f.width === src.width && f.height > src.height + 50 && f.height < src.height + 110 && f.sizes.length === 1, f.width + ' x ' + f.height + ' (the video: ' + src.width + ' x ' + src.height + ')');
    for (const t of [1.5, 2.6, 3.6]) { still(saved[0], t, OUT + '/A-' + t + '.png'); still('/home/claude/gait/dl/crop/walk_crop.mp4', t, OUT + '/A-plain-' + t + '.png'); }
    const blue = share(OUT + '/A-2.6.png', [42, 120, 214]), orange = share(OUT + '/A-2.6.png', [235, 104, 52]), blue0 = share(OUT + '/A-plain-2.6.png', [42, 120, 214]), orange0 = share(OUT + '/A-plain-2.6.png', [235, 104, 52]);
    check('the skeleton is in the picture: blue and orange that the plain video does not have', blue > 0.0015 && orange > 0.0015 && blue0 < blue / 5 && orange0 < orange / 5, 'blue ' + (100 * blue).toFixed(2) + '% (plain ' + (100 * blue0).toFixed(2) + '%), orange ' + (100 * orange).toFixed(2) + '% (plain ' + (100 * orange0).toFixed(2) + '%)');
    fs.copyFileSync(OUT + '/A-2.6.png', SHOTS + '/tracked-A-frame.png');
    const after = await page.evaluate(() => ({ status: document.querySelector('#status').textContent, btn: [...document.querySelectorAll('#actions button')].map((b) => b.textContent), burnHidden: document.querySelector('#burn').hidden, player: !document.querySelector('#player').hidden, tracked: window.GaitTracker.state.capture.tracked && window.GaitTracker.state.capture.tracked.name }));
    check('afterwards the stage is back to the replay and says where the copy went', /saved as walk_crop_tracking\.mp4/.test(after.status) && after.burnHidden && after.player && after.btn.includes('Save the copy with tracking again'), after.status);
    await page.getByRole('button', { name: 'Save the copy with tracking again' }).click();
    await page.waitForTimeout(1200);
    check('saving it again is immediate and gives the same file', saved.length === 2 && fs.statSync(saved[1]).size === fs.statSync(saved[0]).size, saved.length + ' files');
    // changing the prosthetic side changes the colours, so the old copy no longer matches
    await page.locator('label[for="side-right"]').click();
    await page.waitForTimeout(300);
    check('after the prosthetic side changes, the copy is offered afresh', await page.getByRole('button', { name: 'Save a copy with tracking' }).isVisible());
    // stopping part-way saves nothing
    await page.getByRole('button', { name: 'Save a copy with tracking' }).click();
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.waitForFunction(() => !window.GaitTracker.state.job, null, { timeout: 20000 });
    await page.waitForTimeout(600);
    check('Stop part-way: nothing is saved, and the stage says so', saved.length === 2 && /Stopped\. The copy with tracking was not made/.test(await status(page)), await status(page));
    // the Excel file names the copy... after it is made again
    await page.getByRole('button', { name: 'Save a copy with tracking' }).click();
    await page.waitForFunction(() => !window.GaitTracker.state.job, null, { timeout: 60000 });
    await page.waitForTimeout(800);
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('#excel')]);
    await page.waitForTimeout(500);
    const xl = saved.find((x) => /_data\.xlsx$/.test(x));
    const texts = JSON.parse(execFileSync('python3', ['-c', `
import openpyxl, json
wb = openpyxl.load_workbook('${xl}')
print(json.dumps([str(c.value) for row in wb['Report'].iter_rows(max_row=16) for c in row if c.value is not None]))`]).toString());
    check('the Excel file takes the video’s name and lists both video files', path.basename(xl) === 'walk_crop_data.xlsx' && texts.includes('walk_crop.mp4') && texts.includes('walk_crop_tracking.mp4') && texts.some((t) => /^The video, frame by frame, \d+ frames a second$/.test(t)), texts.filter((t) => /mp4|frame/.test(t)).join(' | '));
    await ctx.close();
  }

  if (parts.includes('B')) {
    console.log('--- B: after a live walk, by itself');
    const { ctx, page, saved } = await open();
    await page.fill('#f-patient', 'P-014');
    await page.getByRole('button', { name: 'Live camera' }).click();
    await page.waitForFunction(() => /Camera ready/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
    check('both boxes are ticked to begin with', await page.isChecked('#keep-footage') && await page.isChecked('#keep-tracked') && await page.isEnabled('#keep-tracked'));
    await page.locator('.stage-wrap').screenshot({ path: SHOTS + '/tracked-B-camera-row.png' });
    await page.getByRole('button', { name: 'Start recording' }).click();
    await page.waitForTimeout(12000);
    await page.getByRole('button', { name: 'Stop and measure' }).click();
    await page.waitForFunction(() => !!window.GaitTracker.state.result, null, { timeout: 20000 });
    const live = await page.evaluate(() => { const S = window.GaitTracker.state; return { cadence: S.result.timing && S.result.timing.cadence, fps: S.result.quality.fps, tiles: document.querySelectorAll('#results .tile').length }; });
    // save the live reading straight away, as someone in a hurry would
    await page.getByRole('button', { name: 'Save this session' }).click();
    const first = await page.evaluate(() => { const l = window.GaitTracker.state.data.sessions; return { n: l.length, cadence: l[0].m.cadence, id: l[0].id }; });
    // the second reading starts by itself; the first stays on screen meanwhile
    await page.waitForFunction(() => { const S = window.GaitTracker.state; return S.job && S.source && S.source.clip; }, null, { timeout: 20000 });
    const during = await page.evaluate(() => ({ tiles: document.querySelectorAll('#results .tile').length, status: document.querySelector('#status').textContent, acts: [...document.querySelectorAll('#actions button')].map((b) => b.textContent).join() }));
    check('the live reading shows at once and stays on screen while the footage is measured', live.tiles > 0 && during.tiles === live.tiles && during.acts === 'Stop', during.status);
    await page.waitForFunction(() => { const S = window.GaitTracker.state; return S.job && S.job.copy; }, null, { timeout: 120000 });
    const second = await page.evaluate(() => { const S = window.GaitTracker.state, l = S.data.sessions; return { cadence: S.result.timing && S.result.timing.cadence, fps: S.result.quality.fps, n: l.length, saved: l[0].m.cadence, id: l[0].id, savedId: S.savedId, bar: document.querySelector('#savebar .msg').textContent, video: l[0].video }; });
    // Every frame the footage has: on a computer with little to spare (this one has two processor cores and no graphics chip),
    // the recording can hold fewer frames a second than the camera gave, and the second reading cannot find more than are there.
    await until(() => saved.some((f) => !/_tracking/.test(f)), 20000);
    const footage = probe(saved.find((f) => !/_tracking/.test(f))), footageFps = footage.frames / footage.duration;
    check('then the reading from the footage takes over, every frame', second.fps > Math.min(26, 0.87 * footageFps) && second.cadence > 94 && second.cadence < 103, 'cadence ' + second.cadence + ' at ' + second.fps + ' frames a second; the footage holds ' + footageFps.toFixed(1) + ' a second (live: ' + live.cadence + ' at ' + live.fps + ')');
    check('the session saved from the live reading is brought up to date, not duplicated', second.n === 1 && second.id === first.id && second.saved === second.cadence && second.savedId === first.id && /^Saved for P-014/.test(second.bar), second.n + ' session, cadence ' + first.cadence + ' -> ' + second.saved + '; ' + second.bar);
    await page.waitForFunction(() => !window.GaitTracker.state.job, null, { timeout: 60000 });
    await page.waitForTimeout(1000);
    const names = saved.map((f) => path.basename(f)).sort();
    check('two videos are saved without being asked, under one name', names.length === 2 && /^P-014_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.mp4$/.test(names[0]) && names[1] === names[0].replace('.mp4', '_tracking.mp4'), names.join(' + '));
    const plain = probe(saved.find((f) => !/_tracking/.test(f))), burnt = probe(saved.find((f) => /_tracking/.test(f)));
    console.log('     plain  ' + JSON.stringify(plain) + '\n     copy   ' + JSON.stringify(burnt));
    check('the copy covers the whole walk: same length and frames as the footage', !burnt.broken && burnt.codec === 'h264' && Math.abs(burnt.duration - plain.duration) < 0.25 && Math.abs(burnt.frames - plain.frames) <= 4 && burnt.width === plain.width && burnt.height > plain.height, burnt.frames + ' frames in ' + burnt.duration.toFixed(2) + ' s (footage: ' + plain.frames + ' in ' + plain.duration.toFixed(2) + ' s)');
    // Looked for at three moments, a third of the camera's 4.8-second loop apart: at any one moment the walker may be at the
    // picture's edge, where the skeleton is drawn pale because that stretch of the walk is not measured.
    let blue = -1, blue0 = 0;
    for (const t of [6, 4.4, 2.8].map((x) => Math.min(x, plain.duration - 1))) {
      still(saved.find((f) => /_tracking/.test(f)), t, OUT + '/B-copy-' + t + '.png'); still(saved.find((f) => !/_tracking/.test(f)), t, OUT + '/B-plain-' + t + '.png');
      const b = share(OUT + '/B-copy-' + t + '.png', [42, 120, 214]);
      if (b > blue) { blue = b; blue0 = share(OUT + '/B-plain-' + t + '.png', [42, 120, 214]); fs.copyFileSync(OUT + '/B-copy-' + t + '.png', OUT + '/B-copy.png'); }
    }
    check('with the skeleton in it', blue > 0.0012 && blue0 < blue / 5, 'blue ' + (100 * blue).toFixed(2) + '% (footage ' + (100 * blue0).toFixed(2) + '%)');
    fs.copyFileSync(OUT + '/B-copy.png', SHOTS + '/tracked-B-frame.png');
    const end = await page.evaluate(() => ({ status: document.querySelector('#status').textContent, footage: document.querySelector('#footage').innerText, acts: [...document.querySelectorAll('#actions button')].map((b) => b.textContent).join() }));
    check('the stage names both files and is ready for the next walk', /^Done\./.test(end.status) && /saved to this computer as P-014_.*\.mp4\. The copy with tracking is saved as P-014_.*_tracking\.mp4/.test(end.footage) && /Record another walk/.test(end.acts), end.footage.replace(/\n/g, ' | '));
    await page.locator('.stage-wrap').screenshot({ path: SHOTS + '/tracked-B-done.png' });
    // History lists the footage; the Excel file takes the same name
    const [d] = await Promise.all([page.waitForEvent('download'), page.click('#excel')]);
    await page.waitForTimeout(500);
    check('the Excel file joins them under the same name', saved.some((f) => path.basename(f) === names[0].replace('.mp4', '_data.xlsx')), saved.map((f) => path.basename(f)).filter((f) => /xlsx/.test(f)).join());
    // the next walk works as before
    await page.getByRole('button', { name: 'Record another walk' }).click();
    await page.waitForFunction(() => /Camera ready/.test(document.querySelector('#status').textContent), null, { timeout: 30000 });
    check('Record another walk brings the live picture back', await page.evaluate(() => window.GaitTracker.cam.mode === 'live' && !document.querySelector('#video').hidden && document.querySelector('#burn').hidden));
    await ctx.close();
  }

  if (parts.includes('C')) {
    console.log('--- C: with the second box unticked, only when asked; and Stop during the second reading');
    const { ctx, page, saved } = await open();
    await page.getByRole('button', { name: 'Live camera' }).click();
    await page.waitForFunction(() => /Camera ready/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
    await page.uncheck('#keep-tracked');
    await page.getByRole('button', { name: 'Start recording' }).click();
    await page.waitForTimeout(9000);
    await page.getByRole('button', { name: 'Stop and measure' }).click();
    await page.waitForFunction(() => { const c = window.GaitTracker.state.capture; return c && c.clip && c.clip.state === 'ready'; }, null, { timeout: 20000 });
    await page.waitForTimeout(2500);
    const idle = await page.evaluate(() => ({ job: !!window.GaitTracker.state.job, clip: !!(window.GaitTracker.state.source && window.GaitTracker.state.source.clip), stored: localStorage.getItem('gait-tracker/tracked') }));
    check('unticked: only the footage is saved and nothing more happens by itself', saved.length === 1 && !idle.job && !idle.clip && idle.stored === '0', saved.map((f) => path.basename(f)).join());
    // asked for: Stop during the second reading keeps the first
    const cad0 = await page.evaluate(() => window.GaitTracker.state.result.timing && window.GaitTracker.state.result.timing.cadence);
    await page.getByRole('button', { name: 'Save a copy with tracking' }).click();
    await page.waitForFunction(() => /Tracking (the walker|person)/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
    await page.waitForTimeout(1500);
    await page.getByRole('button', { name: 'Stop' }).click();
    await page.waitForFunction(() => !window.GaitTracker.state.job, null, { timeout: 20000 });
    await page.waitForTimeout(500);
    const back = await page.evaluate(() => { const S = window.GaitTracker.state; return { kind: S.source.kind, clip: !!S.source.clip, cadence: S.result.timing && S.result.timing.cadence, tiles: document.querySelectorAll('#results .tile').length, status: document.querySelector('#status').textContent, videoHidden: document.querySelector('#video').hidden, player: !document.querySelector('#player').hidden }; });
    check('Stop during the second reading: the live reading stays, nothing is saved', back.kind === 'camera' && !back.clip && back.cadence === cad0 && back.tiles > 0 && saved.length === 1 && /^Stopped\. The reading from the live picture stays/.test(back.status) && back.videoHidden && back.player, back.status);
    // asked for again and left to finish
    await page.getByRole('button', { name: 'Save a copy with tracking' }).click();
    await page.waitForFunction(() => { const S = window.GaitTracker.state; return !S.job && S.capture && S.capture.tracked; }, null, { timeout: 180000 });
    await page.waitForTimeout(800);
    const names = saved.map((f) => path.basename(f)).sort();
    check('Save a copy with tracking measures from the footage, then saves the copy', names.length === 2 && /^walk_.*_tracking\.mp4$/.test(names[1]) && names[1] === names[0].replace('.mp4', '_tracking.mp4') && !probe(saved.find((f) => /_tracking/.test(f))).broken, names.join(' + '));
    // with the first box unticked the second cannot be on
    await page.getByRole('button', { name: 'Record another walk' }).click();
    await page.waitForFunction(() => /Camera ready/.test(document.querySelector('#status').textContent), null, { timeout: 30000 });
    await page.check('#keep-tracked');
    await page.uncheck('#keep-footage');
    check('without saving footage, the copy cannot be asked for either', await page.isDisabled('#keep-tracked'));
    await page.getByRole('button', { name: 'Start recording' }).click();
    await page.waitForTimeout(6000);
    await page.getByRole('button', { name: 'Stop and measure' }).click();
    await page.waitForFunction(() => { const c = window.GaitTracker.state.capture; return c && c.clip && c.clip.state === 'ready'; }, null, { timeout: 20000 });
    await page.waitForTimeout(2500);
    check('and nothing at all is saved by itself', saved.length === 2 && !(await page.evaluate(() => !!window.GaitTracker.state.job)), saved.length + ' files');
    await ctx.close();
  }

  if (parts.includes('D')) {
    console.log('--- D: the tab goes to the background while the work that follows a walk is under way');
    const { ctx, page, saved } = await open();
    // Stand-in for switching to another tab: the page is told it is hidden, as a browser would tell it.
    const hide = (on) => page.evaluate((h) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => h }); document.dispatchEvent(new Event('visibilitychange')); }, on);
    await page.fill('#f-patient', 'P-BG');
    await page.getByRole('button', { name: 'Live camera' }).click();
    await page.waitForFunction(() => /Camera ready/.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
    await page.getByRole('button', { name: 'Start recording' }).click();
    await page.waitForTimeout(9000);
    await page.getByRole('button', { name: 'Stop and measure' }).click();
    await page.waitForFunction(() => !!window.GaitTracker.state.result, null, { timeout: 20000 });
    const live = await page.evaluate(() => window.GaitTracker.state.result.timing && window.GaitTracker.state.result.timing.cadence);
    await hide(true);                                   // away from the tab straight after pressing Stop
    await page.waitForFunction(() => /Tracking (the walker|person)/.test(document.querySelector('#status').textContent), null, { timeout: 120000 });
    await page.waitForTimeout(9000);                    // longer than any of the page's own patience
    const waiting = await page.evaluate(() => { const S = window.GaitTracker.state; return { job: !!S.job, clip: !!(S.source && S.source.clip), paused: document.querySelector('#video').paused, cadence: S.result && S.result.timing && S.result.timing.cadence, tiles: document.querySelectorAll('#results .tile').length, status: document.querySelector('#status').textContent }; });
    check('in the background the second reading waits; the first reading stays on screen untouched', waiting.job && waiting.paused && waiting.cadence === live && waiting.tiles > 0 && saved.length === 1, waiting.status);
    await hide(false);
    await page.waitForFunction(() => { const S = window.GaitTracker.state; return S.job && S.job.copy; }, null, { timeout: 180000 });
    const read = await page.evaluate(() => { const S = window.GaitTracker.state; return { fps: S.result.quality.fps, cadence: S.result.timing && S.result.timing.cadence, ok: S.result.ok }; });
    check('back in front, it carries on and measures the whole walk', read.ok && read.fps > 24 && read.cadence > 94 && read.cadence < 103, 'cadence ' + read.cadence + ' at ' + read.fps + ' frames a second');
    await page.waitForTimeout(2500);
    await hide(true);                                   // away again, part-way through the copy
    await page.waitForTimeout(7000);
    const held = await page.evaluate(() => ({ job: !!(window.GaitTracker.state.job && window.GaitTracker.state.job.copy), paused: document.querySelector('#video').paused, t: document.querySelector('#video').currentTime }));
    await page.waitForTimeout(1000);
    const held2 = await page.evaluate(() => document.querySelector('#video').currentTime);
    check('the copy waits in the background too', held.job && held.paused && held2 === held.t && saved.length === 1, 'held at ' + held.t.toFixed(1) + ' s ' + JSON.stringify(held) + ' ' + saved.length);
    await hide(false);
    await page.waitForFunction(() => !window.GaitTracker.state.job, null, { timeout: 90000 });
    await page.waitForTimeout(1000);
    const copy = saved.find((f) => /_tracking/.test(f)), plainF = saved.find((f) => !/_tracking/.test(f));
    const pc = copy ? probe(copy) : null, pp = probe(plainF);
    console.log('     plain  ' + JSON.stringify(pp) + '\n     copy   ' + JSON.stringify(pc));
    check('and the finished copy has no hole and no stretch where it waited', !!pc && !pc.broken && Math.abs(pc.duration - pp.duration) < 0.5 && Math.abs(pc.frames - pp.frames) <= 6, pc ? pc.frames + ' frames in ' + pc.duration.toFixed(2) + ' s (footage: ' + pp.frames + ' in ' + pp.duration.toFixed(2) + ' s)' : 'no copy was saved');
    await ctx.close();
  }
} catch (e) {
  problems.push('test stopped: ' + e.message.split('\n')[0]);
  console.log('FAIL test stopped -> ' + e.stack.split('\n').slice(0, 6).join(' | '));
}
console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall checks on the copy with tracking passed (' + parts.join(', ') + ')');
await browser.close();
process.exit(problems.length ? 1 : 0);
