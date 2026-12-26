// Calibration and the standing notice, in headless Chrome with the real pose model.
//   A: a chosen video: mark a distance and an upright, see the results use them, the files carry them.
//   B: a live camera: calibrate before recording, the walk keeps it, it is picked up again later that day.
//   C: the notice is on every screen, and nothing sits under it.
//   D: History when some sessions were calibrated and some were not.
// Usage: node test/calib.mjs [A|B|C|D]   (all four by default)
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const MODEL = '/home/claude/gait/dl/models/full_a.task';
const VIDEO = '/home/claude/gait/dl/crop/walk_crop.mp4';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const PAGE = 'file:///home/claude/gait/dist/gait-tracker.html';
const OUT = '/home/claude/gait/test/shots';
fs.mkdirSync(OUT, { recursive: true });
const only = process.argv[2];
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };
const near = (a, b, tol) => typeof a === 'number' && Math.abs(a - b) <= tol;

async function open(args, viewport, opt) {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--use-fake-ui-for-media-stream'].concat(args || []) });
  const ctx = await browser.newContext(Object.assign({ viewport: viewport || { width: 1280, height: 900 }, deviceScaleFactor: 1, acceptDownloads: true }, opt || {}));
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => {
    const file = path.join(LIB, new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1]);
    route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) });
  });
  await ctx.route(/huggingface\.co\/litert-community\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(MODEL) }));
  await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  page.on('console', (m) => { const t = m.text(); if (m.type() === 'error' && !/favicon|^INFO: |XNNPACK|Failed to load resource|GL Driver/.test(t)) problems.push('console: ' + t.slice(0, 200)); });
  await page.goto(PAGE);
  await page.waitForSelector('#actions button');
  return { browser, ctx, page };
}
const text = (page, sel) => page.locator(sel).innerText();
const state = (page, fn) => page.evaluate(fn);
/** Where a spot of the picture (fractions of its width and height) is on the screen. */
async function spot(page, x, y) {
  const b = await page.locator('#stage').boundingBox();
  const size = await page.evaluate(() => { const S = window.GaitTracker.state, c = window.GaitTracker.cam; return c && c.mode === 'live' ? [c.W, c.H] : [S.capture.W, S.capture.H]; });
  const k = Math.min(b.width / size[0], b.height / size[1]), w = size[0] * k, h = size[1] * k;
  return [b.x + (b.width - w) / 2 + x * w, b.y + (b.height - h) / 2 + y * h];
}
async function clickAt(page, x, y) { const [px, py] = await spot(page, x, y); await page.mouse.move(px, py); await page.mouse.down(); await page.mouse.up(); }
async function measured(page, ms) { await page.waitForFunction(() => { const S = window.GaitTracker.state; return !S.job && !!S.result; }, null, { timeout: ms || 240000 }); }
const calText = (page) => page.evaluate(() => [...document.querySelectorAll('#results h3.sub')].map((h) => { const out = [h.textContent]; let n = h.nextElementSibling; while (n && !/^H[23]$/.test(n.tagName)) { out.push(n.innerText.replace(/\n+/g, ' | ')); n = n.nextElementSibling; } return out.join('  ||  '); }).join(''));

/* ------------------------------------------------------------------ A: a chosen video */
if (!only || only === 'A') {
  console.log('\nA: a chosen video');
  const { browser, page } = await open();
  await page.setInputFiles('#file', VIDEO);
  await measured(page);
  const before = await state(page, () => { const r = window.GaitTracker.state.result; return { ok: r.ok, view: r.view, scale: r.lengths && r.lengths.scale, speed: r.lengths && r.lengths.speed, step: r.lengths && r.lengths.stepLength, legPx: r.legPx, stepTime: r.timing && r.timing.stepTime, lean: r.angles && r.angles.trunkLeanForward, knee: r.angles && r.angles.knee.R && r.angles.knee.R.range, W: window.GaitTracker.state.capture.W, H: window.GaitTracker.state.capture.H }; });
  check('the video is measured, with no calibration and no height', before.ok && before.view === 'side' && before.scale === null, JSON.stringify(before));
  check('the line under the video says so', /^Not calibrated\..*press Calibrate/i.test(await text(page, '#calline')), await text(page, '#calline'));
  console.log('     ' + await calText(page));
  check('the results say so, and what still holds', /Not calibrated/.test(await calText(page)) && /do not depend on calibration/.test(await calText(page)) && /leg lengths/.test(await calText(page)));
  check('speed is offered in metres only after calibrating', /calibrate, or add height/.test(await text(page, '#results .tiles')));

  await page.getByRole('button', { name: 'Calibrate', exact: true }).click();
  await page.waitForSelector('#calib:not([hidden]) #c-save');
  await page.waitForTimeout(250);
  check('the panel opens in place of the buttons', await page.locator('#actions').isHidden() && await page.locator('#player').isVisible() && await page.locator('#marks.edit').count() === 1);
  check('it asks for the first floor mark, and cannot be saved yet', /first floor mark/.test(await text(page, '#c-read-dist')) && await page.locator('#c-save').isDisabled(), await text(page, '#c-read-dist'));
  // The first mark: press, see the magnifier, drag a little, let go.
  { const [x, y] = await spot(page, 0.21, 0.87); await page.mouse.move(x, y); await page.mouse.down(); await page.waitForTimeout(120);
    check('a magnifier shows while a mark is being placed', await page.locator('#loupe').isVisible());
    const [x2, y2] = await spot(page, 0.2, 0.86); await page.mouse.move(x2, y2, { steps: 4 }); await page.locator('#stage').screenshot({ path: OUT + '/calib-A-loupe.png' }); await page.mouse.up(); }
  check('the magnifier goes when the mark is let go', await page.locator('#loupe').isHidden());
  check('then it asks for the second', /second floor mark/.test(await text(page, '#c-read-dist')), await text(page, '#c-read-dist'));
  await clickAt(page, 0.8, 0.86);
  check('then for the distance, with the box ready to type in', /Enter the measured distance/.test(await text(page, '#c-read-dist')) && await page.evaluate(() => document.activeElement && document.activeElement.id === 'c-m'), await text(page, '#c-read-dist'));
  await page.keyboard.type('3');
  let read = await text(page, '#c-read-dist');
  check('3 m across 60% of the picture: about 5.0 m of floor in view', /Scale set\. The picture shows about 5\.0 m of floor/.test(read) && await page.locator('#c-read-dist').getAttribute('data-tone') === 'good', read);
  check('saving is possible with the distance alone', await page.locator('#c-save').isEnabled());
  // Nudge the second mark with the keyboard: 10 pixels with Shift, then back.
  await page.locator('#marks .hit[data-part="dist"][data-end="b"]').focus();
  check('a mark that has the keyboard shows the magnifier', await page.locator('#loupe').isVisible());
  const x0 = await state(page, () => +document.querySelector('#marks .hit[data-part="dist"][data-end="b"]').getAttribute('cx'));
  await page.keyboard.press('Shift+ArrowRight'); await page.keyboard.press('ArrowRight');
  const x1 = await state(page, () => +document.querySelector('#marks .hit[data-part="dist"][data-end="b"]').getAttribute('cx'));
  check('arrow keys move it one pixel, ten with Shift, and it keeps the keyboard', near(x1 - x0, 11, 0.01) && await page.evaluate(() => document.activeElement && document.activeElement.classList.contains('hit')), (x1 - x0).toFixed(2));
  await page.keyboard.press('Shift+ArrowLeft'); await page.keyboard.press('ArrowLeft');
  // Marks too close together are refused.
  await page.getByRole('button', { name: 'Mark them again' }).click();
  await clickAt(page, 0.45, 0.86); await clickAt(page, 0.55, 0.86);
  read = await text(page, '#c-read-dist');
  check('marks a tenth of the picture apart are refused', /too close together/.test(read) && await page.locator('#c-save').isDisabled(), read);
  await page.getByRole('button', { name: 'Mark them again' }).click();
  await clickAt(page, 0.2, 0.86); await clickAt(page, 0.8, 0.995);       // 69 px down over 1061 px across: 3.7°
  read = await text(page, '#c-read-dist');
  check('a line that slopes across the picture is remarked on', /slopes \d\.\d° in the picture/.test(read) && await page.locator('#c-read-dist').getAttribute('data-tone') === 'warn', read);
  await page.getByRole('button', { name: 'Mark them again' }).click();
  await clickAt(page, 0.2, 0.86); await clickAt(page, 0.8, 0.86);
  // The level: an upright that leans (refused when it leans too far), then a true one.
  await page.getByRole('button', { name: 'Mark an upright' }).click();
  check('it asks for the top of the upright', /top of the upright/.test(await text(page, '#c-read-up')), await text(page, '#c-read-up'));
  await clickAt(page, 0.30, 0.10); await clickAt(page, 0.2375, 0.58);
  read = await text(page, '#c-read-up');
  check('a line far from upright is refused', /off upright/.test(read) && await page.locator('#c-save').isDisabled(), read);
  await page.getByRole('button', { name: 'Mark it again' }).click();
  // 3 degrees: over 0.48 of the height (247 px of 514), the top sits 12.9 px to the right.
  const lean = Math.tan(3 * Math.PI / 180) * 0.48 * before.H / before.W;
  await clickAt(page, 0.2375 + lean, 0.10); await clickAt(page, 0.2375, 0.58);
  read = await text(page, '#c-read-up');
  check('an upright leaning 3° reads as a picture 3° off level', /The picture is (2\.[89]|3\.[01])° off level\. Lean and tilt angles will be corrected/.test(read), read);
  await page.locator('.stage-wrap').screenshot({ path: OUT + '/calib-A-panel.png' });
  await page.locator('#c-save').click();
  await measured(page, 20000);
  const after = await state(page, () => { const S = window.GaitTracker.state, r = S.result, c = S.capture; return { scale: r.lengths.scale, stepM: r.lengths.stepLengthM, speedMps: r.lengths.speedMps, step: r.lengths.stepLength, speed: r.lengths.speed, legPx: r.legPx, legByMarks: r.scale.legByMarks, level: r.level, stepTime: r.timing.stepTime, lean: r.angles.trunkLeanForward, knee: r.angles.knee.R && r.angles.knee.R.range, cal: c.cal, status: document.querySelector('#status').textContent }; });
  const mPerPx = 3 / (0.6 * before.W);
  check('the panel closes and the status says what was done', await page.locator('#calib').isHidden() && await page.locator('#actions').isVisible() && /Calibrated for the distance and the level/.test(after.status), after.status);
  check('lengths now come from the marks', after.scale === 'marks');
  check('the picture was levelled by about 3°', after.level.corrected && near(Math.abs(after.level.rollDeg), 3, 0.15), JSON.stringify(after.level));
  check('leg length is its pixels times the scale', near(after.legByMarks, after.legPx * mPerPx * Math.cos(3 * Math.PI / 180) ** -1, 0.01) || near(after.legByMarks, after.legPx * mPerPx, 0.01), after.legByMarks + ' m; ' + after.legPx + ' px at ' + mPerPx.toFixed(5));
  check('step length and speed are their leg-length values times that leg', near(after.stepM.L, after.step.L * after.legByMarks, 0.011) && near(after.stepM.R, after.step.R * after.legByMarks, 0.011) && near(after.speedMps, after.speed * after.legByMarks, 0.011), JSON.stringify([after.stepM, after.speedMps]));
  check('step timing is untouched by calibrating', near(after.stepTime.L, before.stepTime.L, 0.004) && near(after.stepTime.R, before.stepTime.R, 0.004));
  check('knee range is untouched by levelling', near(after.knee, before.knee, 0.5), before.knee + ' -> ' + after.knee);
  check('forward lean moved by the 3° the picture was turned', near(Math.abs(after.lean - before.lean), 3, 0.5), before.lean + ' -> ' + after.lean);
  const cal = await calText(page);
  console.log('     ' + cal);
  check('the results say how it was calibrated', /Calibrated for distance and level/.test(cal) && /floor marks 3\.00 m apart/.test(cal) && /leg measures \d+ cm from hip to ankle\./.test(cal) && /picture was (2\.[89]|3\.[01])° off level/.test(cal));
  check('the line under the video says it too', /^Calibrated at \d\d:\d\d: floor marks 3\.00 m apart; picture levelled by (2\.[89]|3\.[01])°\.$/.test(await text(page, '#calline')), await text(page, '#calline'));
  check('speed is in metres per second, by the marks', /m\/s\s*by the calibrated floor marks/.test(await text(page, '#results .tiles')));
  check('the marks stay on the picture, out of the way of the pointer', await page.locator('#marks:not(.edit) .end').count() === 4 && await page.evaluate(() => getComputedStyle(document.querySelector('#marks')).pointerEvents === 'none'));
  await page.locator('#stage').screenshot({ path: OUT + '/calib-A-stage.png' });

  // A height that disagrees with the marks is caught.
  const legCm = Math.round(100 * after.legByMarks);
  await page.fill('#f-height', String(Math.round(legCm / 0.491 * 0.7))); await page.locator('#f-height').dispatchEvent('change');
  await measured(page, 20000);
  let flags = await text(page, '#results .flags >> nth=0');
  check('a height that puts the leg 30% shorter is flagged', /By the floor marks the patient’s leg measures about \d+ cm from hip to ankle, but the height entered suggests about \d+ cm/.test(flags), flags.slice(0, 200));
  await page.fill('#f-height', String(Math.round(legCm / 0.491))); await page.locator('#f-height').dispatchEvent('change');
  await measured(page, 20000);
  check('a height that agrees is not', !/By the floor marks/.test(await text(page, '#results .section >> nth=0')) && /the height entered suggests \d+ cm/.test(await calText(page)));

  // Saved with the session, shown in History, written to the CSV.
  await page.fill('#f-patient', 'P-CAL'); await page.locator('#f-patient').dispatchEvent('input');
  await page.getByRole('button', { name: 'Save this session' }).click();
  const saved = await state(page, () => window.GaitTracker.state.data.sessions.slice(-1)[0]);
  check('the session keeps how it was calibrated', saved.cal && saved.cal.dist === 3 && saved.cal.level === true && saved.cal.how === 'marked' && near(Math.abs(saved.cal.roll), 3, 0.15) && saved.cal.legCm === legCm, JSON.stringify(saved.cal));

  // The Excel workbook: the notice, the calibration, valid against the schema.
  const xlsx = await page.evaluate(async () => { const b = await window.GaitTracker.walkWorkbook(); return Array.from(new Uint8Array(await b.arrayBuffer())); });
  fs.writeFileSync('/tmp/calib-walk.xlsx', Buffer.from(xlsx));
  const py = (code) => execFileSync('python3', ['-c', code], { encoding: 'utf8' });
  const sheets = JSON.parse(py(`
import openpyxl, json
wb = openpyxl.load_workbook('/tmp/calib-walk.xlsx')
out = {}
for ws in wb.worksheets:
    out[ws.title] = {'foot': ws.oddFooter.left.text or '', 'cells': [str(c.value) for row in ws.iter_rows(min_row=1, max_row=min(ws.max_row, 80)) for c in row if c.value is not None][:400]}
print(json.dumps(out))`));
  const rep = sheets.Report.cells.join('\n'), nums = sheets.Numbers.cells.join('\n');
  check('the report carries the notice near its top', sheets.Report.cells.slice(0, 4).some((c) => /Gait Tracker is a tool and can make mistakes\. Check its numbers against the video/.test(c)), sheets.Report.cells.slice(0, 4).join(' / ').slice(0, 160));
  check('the report says how the walk was calibrated', /Calibrated for distance and level/.test(rep) && /Distance: floor marks 3\.00 m apart/.test(rep) && /Level: the picture was/.test(rep));
  check('every sheet prints the notice at the foot of its pages', Object.values(sheets).every((s) => /A tool that can make mistakes\. Check its numbers before relying on them\./.test(s.foot)), Object.entries(sheets).map(([k, v]) => k + ':' + (v.foot ? 'yes' : 'NO')).join(' '));
  check('the Numbers sheet holds the calibration as numbers', /Distance between the floor marks\nm\n3\b/.test(nums) && /Leg length by the floor marks/.test(nums) && /Picture off level, by the upright marked/.test(nums) && /scaled from the floor marks, 3\.00 m apart/.test(nums) && /Gait Tracker is a tool and can make mistakes/.test(nums));
  let valid = '';
  try { valid = execFileSync('python3', ['/home/claude/gait/test/xlsx_check.py', '/tmp/calib-walk.xlsx'], { encoding: 'utf8' }); } catch (e) { valid = 'FAILED ' + (e.stdout || e.message); }
  check('the workbook is a valid Excel file', !/FAIL|Error|error/.test(valid), valid.trim().split('\n').slice(-1)[0]);

  // The copy with tracking: the marks on the picture and a second line in the strip.
  const dl = page.waitForEvent('download', { timeout: 120000 });
  await page.getByRole('button', { name: 'Save a copy with tracking' }).click();
  await page.waitForFunction(() => { const c = document.querySelector('#burn'); return !c.hidden && c.width > 0; }, null, { timeout: 20000 });
  await page.waitForTimeout(1500);
  const burn = await page.evaluate(() => { const c = document.querySelector('#burn'), S = window.GaitTracker.state; return { w: c.width, h: c.height, W: S.capture.W, H: S.capture.H, png: c.toDataURL('image/png') }; });
  fs.writeFileSync(OUT + '/calib-A-burn.png', Buffer.from(burn.png.split(',')[1], 'base64'));
  const strip = burn.h - Math.round(burn.H * burn.w / burn.W);
  check('the strip under the tracking video has room for a second line', strip >= 50 && strip <= 110, 'strip ' + strip + ' px on a ' + burn.w + ' px wide picture');
  const file = await dl;
  check('the copy with tracking is saved', /_tracking\.(mp4|webm)$/.test(file.suggestedFilename()), file.suggestedFilename());
  await measured(page, 60000);

  // History: a column, and the CSV.
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const row = await page.locator('#history-body table tbody tr').first().innerText();
  check('History shows what the session was calibrated for', /Distance and level/.test(row) && /Calibration/.test(await page.locator('#history-body table thead').innerText()), row.replace(/\s+/g, ' ').slice(0, 120));
  const csvDl = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download as CSV' }).click();
  const csv = fs.readFileSync(await (await csvDl).path(), 'utf8').split('\n');
  const col = (name) => csv[1].split(',')[csv[0].split(',').indexOf(name)];
  check('the CSV has the calibration in columns', col('calibrated_distance_m') === '3' && col('level_checked') === 'yes' && col('lengths_scaled_from') === 'marks' && near(Math.abs(+col('picture_off_level_deg')), 3, 0.15), [col('calibrated_distance_m'), col('level_checked'), col('picture_off_level_deg'), col('lengths_scaled_from')].join(' | '));

  // Calibrate again: the marks and the distance are still there; feet work; removing it works.
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await page.getByRole('button', { name: 'Calibrate again' }).click();
  await page.waitForSelector('#calib:not([hidden]) #c-save');
  await page.waitForTimeout(250);
  check('opening it again shows what was marked', await page.inputValue('#c-m') === '3' && await page.locator('#marks.edit .hit').count() === 4 && await page.locator('#c-save').isEnabled() && await page.locator('#c-remove').isVisible());
  await page.selectOption('#c-unit', 'ft'); await page.fill('#c-m', '10');
  read = await text(page, '#c-read-dist');
  check('feet are understood', /Scale set\. The picture shows about 5\.1 m \(17 ft\) of floor/.test(read), read);
  await page.locator('#c-save').click();
  await measured(page, 20000);
  check('and shown as they were entered', /floor marks 10 ft \(3\.05 m\) apart/.test(await calText(page)), (await calText(page)).slice(0, 160));
  check('a session saved before is replaced, not doubled, when saved again', /in place of the one already saved/.test(await text(page, '#savebar')), await text(page, '#savebar'));
  await page.getByRole('button', { name: 'Save this session' }).click();
  const count = await state(page, () => window.GaitTracker.state.data.sessions.filter((s) => s.patient === 'P-CAL').map((s) => s.cal.dist));
  check('one session, with the new distance', count.length === 1 && near(count[0], 3.048, 0.001), JSON.stringify(count));
  await page.getByRole('button', { name: 'Calibrate again' }).click();
  await page.locator('#c-remove').click();
  await measured(page, 20000);
  const gone = await state(page, () => { const S = window.GaitTracker.state; return { cal: S.capture.cal, scale: S.result.lengths.scale, roll: S.result.level.rollDeg }; });
  check('removing the calibration puts the height back in charge', gone.cal === null && gone.scale === 'height' && gone.roll === 0 && /^Not calibrated/.test(await text(page, '#calline')), JSON.stringify(gone));
  check('the results name the height as the source', /Distance: not calibrated\. Lengths and speed are estimated from the patient’s height/.test(await calText(page)));

  // The same video again: the marks of the last one are on offer.
  await page.setInputFiles('#file', VIDEO);
  await measured(page);
  await page.getByRole('button', { name: 'Calibrate', exact: true }).click();
  await page.waitForSelector('#calib:not([hidden]) #c-save');
  await page.waitForTimeout(250);
  check('the next video offers the marks of the last one', await page.getByRole('button', { name: 'Use the marks from the last video' }).isVisible());
  await page.getByRole('button', { name: 'Use the marks from the last video' }).click();
  check('and takes them over for checking', await page.inputValue('#c-m') === '10' && await page.inputValue('#c-unit') === 'ft' && await page.locator('#marks.edit .hit').count() === 4 && await page.locator('#c-save').isEnabled());
  await page.getByRole('button', { name: 'Cancel' }).click();
  check('cancelling changes nothing', await page.locator('#calib').isHidden() && await state(page, () => window.GaitTracker.state.capture.cal === null || window.GaitTracker.state.capture.cal === undefined));
  // A front view needs only the level.
  await page.locator('label[for="cam-front"]').click();
  await measured(page, 20000);
  await page.getByRole('button', { name: 'Calibrate', exact: true }).click();
  await page.waitForSelector('#calib:not([hidden]) #c-save');
  await page.waitForTimeout(250);
  check('set to a front view, only the level is asked for', await page.locator('#c-m').count() === 0 && /top of the upright/.test(await text(page, '#c-read-up')), await text(page, '#calib h4'));
  await page.getByRole('button', { name: 'Cancel' }).click();
  await browser.close();
}

/* ------------------------------------------------------------------ B: a live camera */
if (!only || only === 'B') {
  console.log('\nB: a live camera');
  const { browser, ctx, page } = await open(['--use-fake-device-for-media-stream', '--use-file-for-fake-video-capture=/home/claude/gait/dl/crop/walk.y4m']);
  await ctx.addInitScript(() => { try { localStorage.setItem('gait-tracker/tracked', '0'); localStorage.setItem('gait-tracker/footage', '0'); } catch (e) { /* no storage */ } });
  await page.reload(); await page.waitForSelector('#actions button');
  const ready = () => page.waitForFunction(() => /Camera ready/i.test(document.querySelector('#status').textContent), null, { timeout: 90000 });
  await page.getByRole('button', { name: 'Live camera' }).click();
  await ready();
  const status = await text(page, '#status');
  const acts = await page.$$eval('#actions button', (b) => b.map((x) => x.textContent + (x.classList.contains('primary') ? '*' : '')));
  check('a camera that is not calibrated says to calibrate first', /calibrate, then press Start recording/.test(status) && /^Not calibrated\. Press Calibrate once the camera stands/.test(await text(page, '#calline')), status + ' / ' + await text(page, '#calline'));
  check('Calibrate is the main button until it is done; recording stays possible', acts[0] === 'Calibrate*' && acts[1] === 'Start recording' && await page.getByRole('button', { name: 'Start recording' }).isEnabled(), acts.join(', '));
  await page.getByRole('button', { name: 'Calibrate', exact: true }).click();
  await page.waitForSelector('#calib:not([hidden]) #c-save');
  await page.waitForTimeout(250);
  check('while calibrating, the camera row and readouts step aside', await page.locator('#camrow').isHidden() && await page.locator('#live').isHidden() && /Calibrate this camera position/.test(await text(page, '#calib h3')));
  await clickAt(page, 0.15, 0.9); await clickAt(page, 0.85, 0.9);
  await page.keyboard.type('2.5');
  await page.getByRole('button', { name: 'Mark an upright' }).click();
  await clickAt(page, 0.5, 0.15); await clickAt(page, 0.5, 0.75);
  check('the live picture can be marked', /Scale set/.test(await text(page, '#c-read-dist')) && /level to within 0\.3°/.test(await text(page, '#c-read-up')), await text(page, '#c-read-dist') + ' / ' + await text(page, '#c-read-up'));
  await page.locator('#c-save').click();
  await page.waitForSelector('#calib', { state: 'hidden' });
  const acts2 = await page.$$eval('#actions button', (b) => b.map((x) => x.textContent + (x.classList.contains('primary') ? '*' : '')));
  check('once calibrated, Start recording is the main button', acts2[0] === 'Start recording*' && acts2[1] === 'Calibrate again', acts2.join(', '));
  check('the status and the line under the picture say it is calibrated', /Calibrated for the distance and the level\. Press Start recording/.test(await text(page, '#status')) && /^Calibrated at \d\d:\d\d: floor marks 2\.50 m apart; level checked\. The crosses in the picture should sit on the floor marks/.test(await text(page, '#calline')), await text(page, '#calline'));
  check('the crosses are drawn on the live picture', await page.locator('#marks:not(.edit) .end').count() === 4);
  await page.screenshot({ path: OUT + '/calib-B-live.png' });
  await page.getByRole('button', { name: 'Start recording' }).click();
  check('nothing can be calibrated while recording', await page.getByRole('button', { name: /Calibrate/ }).count() === 0);
  await page.waitForTimeout(9000);
  await page.getByRole('button', { name: 'Stop and measure' }).click();
  await measured(page, 30000);
  const live = await state(page, () => { const S = window.GaitTracker.state, r = S.result; return { ok: r.ok, view: r.view, scale: r.lengths && r.lengths.scale, speed: r.lengths && r.lengths.speedMps, cal: S.capture.cal && S.capture.cal.dist && S.capture.cal.dist.m, W: S.capture.W }; });
  check('the walk is measured with the calibration it was recorded under', live.ok && live.scale === 'marks' && live.cal === 2.5 && live.speed > 0.3 && live.speed < 3, JSON.stringify(live));
  check('the results and the line under the picture agree', /Calibrated for distance and level/.test(await calText(page)) && /^Calibrated at \d\d:\d\d: floor marks 2\.50 m apart; level checked\.$/.test(await text(page, '#calline')), await text(page, '#calline'));
  await page.getByRole('button', { name: 'Record another walk' }).click();
  await ready();
  check('the next walk needs no new calibration', (await page.$$eval('#actions button', (b) => b.map((x) => x.textContent)))[0] === 'Start recording' && /Start recording\.$/.test(await text(page, '#status')) && !/calibrate/i.test(await text(page, '#status')), await text(page, '#status'));
  // The camera was switched off after the walk and on again for this one: the calibration is the same one, not one "from earlier".
  check('and the calibration reads as it did before the camera was switched off', /^Calibrated at \d\d:\d\d: floor marks 2\.50 m apart; level checked\. The crosses in the picture should sit on the floor marks/.test(await text(page, '#calline')) && await page.locator('#marks .end').count() === 4, await text(page, '#calline'));
  await page.getByRole('button', { name: 'Close camera' }).click();
  await page.getByRole('button', { name: 'Live camera' }).click();
  await ready();
  check('opened again the same day, the calibration is carried over and says to check it', /Carried over from earlier: check that the crosses in the picture still sit on the floor marks/.test(await text(page, '#calline')) && await page.locator('#marks .end').count() === 4, await text(page, '#calline'));
  // A calibration from another day is not carried over.
  await page.getByRole('button', { name: 'Close camera' }).click();
  await page.evaluate(() => { const a = JSON.parse(localStorage.getItem('gait-tracker/calibration')); for (const k of Object.keys(a)) a[k].at -= 26 * 3600 * 1000; localStorage.setItem('gait-tracker/calibration', JSON.stringify(a)); });
  await page.getByRole('button', { name: 'Live camera' }).click();
  await ready();
  check('yesterday’s calibration is not', /^Not calibrated/.test(await text(page, '#calline')) && await page.locator('#marks .end').count() === 0, await text(page, '#calline'));
  await browser.close();
}

/* ------------------------------------------------------------------ C: the notice */
if (!only || only === 'C') {
  console.log('\nC: the notice');
  for (const [name, vp] of [['desktop', { width: 1280, height: 900 }], ['phone-size', { width: 390, height: 844 }]]) {
    const { browser, page } = await open([], vp, { hasTouch: name !== 'desktop' });
    const seen = async () => page.evaluate(() => { const n = document.querySelector('#notice'), r = n.getBoundingClientRect(); return { text: n.innerText.replace(/\s+/g, ' '), bottom: Math.round(window.innerHeight - r.bottom), top: r.top, h: r.height, shown: getComputedStyle(n).display !== 'none' && r.height > 0, foot: getComputedStyle(document.documentElement).getPropertyValue('--foot') }; });
    for (const tab of ['Measure', 'History', 'Filming guide']) {
      await page.getByRole('button', { name: tab, exact: true }).click();
      await page.evaluate(() => window.scrollTo(0, 400));
      const n = await seen();
      check(name + ', ' + tab + ': the notice is in view at the foot of the window', n.shown && n.bottom === 0 && /Gait Tracker is a tool and can make mistakes\./.test(n.text) && /Check its numbers/.test(n.text), n.text + ' (' + Math.round(n.h) + ' px)');
    }
    await page.getByRole('button', { name: 'Measure', exact: true }).click();
    await page.getByRole('button', { name: 'Side-view example' }).click();
    await page.waitForSelector('#results .tiles');
    await page.locator('#savebar').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -200));
    const gap = await page.evaluate(() => { const s = document.querySelector('#savebar').getBoundingClientRect(), n = document.querySelector('#notice').getBoundingClientRect(); return Math.round(n.top - s.bottom); });
    check(name + ': the save bar sits above the notice, not under it', gap >= 0 && gap <= 2, 'gap ' + gap + ' px');
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const last = await page.evaluate(() => { const m = document.querySelector('#results details.method').getBoundingClientRect(), n = document.querySelector('#notice').getBoundingClientRect(); return Math.round(n.top - m.bottom); });
    check(name + ': the last thing on the page can be scrolled clear of the notice', last >= 0, 'clear by ' + last + ' px');
    await page.screenshot({ path: OUT + '/calib-C-' + name + '.png' });
    await page.locator('#notice-more').click();
    const at = await page.evaluate(() => ({ tab: window.GaitTracker.state.tab, top: Math.round(document.querySelector('#guide-trust').getBoundingClientRect().top) }));
    check(name + ': its link opens the guide at how far to trust the numbers', at.tab === 'guide' && at.top >= 0 && at.top < 200, JSON.stringify(at));
    check(name + ': the guide has the calibration section', /Calibrating the camera/.test(await text(page, '#guide-calibrate h2')) && /does not make the body tracking more exact/.test(await text(page, '#guide-calibrate')));
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    check(name + ': nothing spills sideways', wide <= 0, wide + ' px');
    await browser.close();
  }
}

/* ------------------------------------------------------------------ D: History, when visits were not calibrated the same way */
if (!only || only === 'D') {
  console.log('\nD: History with sessions that were and were not calibrated');
  const { browser, page } = await open();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Add example history' }).click();
  await page.waitForSelector('#history-body .prows');
  const rowOf = (name) => page.evaluate((n) => { const r = [...document.querySelectorAll('#history-body .prow')].find((x) => x.querySelector('.p-link').textContent === n); return r ? r.innerText.replace(/\n+/g, ' | ') : ''; }, name);
  const notes = () => page.$$eval('#history-body .prog p.note', (els) => els.map((e) => e.textContent));
  // The walks are calibrated for distance and level. On stairs and on an exercise bike no distance along the floor is used, so those say Level alone.
  const listed = await page.locator('#history-body table tbody tr').allInnerTexts(), walks = listed.filter((t) => /Walk, /.test(t)), others = listed.filter((t) => !/Walk, /.test(t));
  check('five example walks, all calibrated the same way: speed is compared in metres per second, with no remark', /m\/s/.test(await rowOf('Walking speed')) && (await notes()).length === 0 && walks.length === 5 && walks.every((t) => /Distance and level/.test(t)), await rowOf('Walking speed'));
  check('the sessions on stairs and on the bike say Level: no distance along the floor is used there', others.length === 7 && others.every((t) => /\tLevel\t/.test(t) && !/Distance/.test(t)), others.length + ' rows: ' + (others[0] || '').replace(/\s+/g, ' ').slice(0, 80));
  // The first visit as a session saved before calibration existed: no record of one, lengths from height.
  await page.evaluate(() => { const S = window.GaitTracker.state, first = S.data.sessions.slice().sort((a, b) => a.date.localeCompare(b.date))[0]; delete first.cal; first.m.speedMps = +(first.m.speed * 0.859).toFixed(2); });
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  const speed = await rowOf('Walking speed'), said = await notes();
  check('first visit from height, last from floor marks: speed is compared in leg lengths instead', /leg lengths\/s/.test(speed) && !/m\/s/.test(speed), speed);
  check('and the page says why', said.some((t) => /Walking speed is compared in leg lengths here: these two visits were not scaled the same way/.test(t)), said.join(' / ').slice(0, 200));
  check('it also says the level was checked at only one of the two visits', said.some((t) => /The camera’s level was checked at the .* visit and not at the .* visit, so a change in trunk lean may come partly from the camera/.test(t)));
  const rows = await page.locator('#history-body table tbody tr').allInnerTexts();
  check('the table shows None for the old session', /None/.test(rows[rows.length - 1]) && /Distance and level/.test(rows.find((t) => /Walk, /.test(t))), rows[rows.length - 1].replace(/\s+/g, ' ').slice(0, 90));
  await page.selectOption('#h-metric', 'speedMps');
  await page.waitForSelector('#h-trend .plot svg circle');
  let chart = await page.evaluate(() => ({ sub: document.querySelector('#h-trend .chart-sub').textContent, hollow: [...document.querySelectorAll('#h-trend .plot svg circle')].filter((c) => c.getAttribute('fill') === 'var(--paper)').length, dots: document.querySelectorAll('#h-trend .plot svg circle').length }));
  check('the speed chart draws that session hollow and says what a hollow dot is', chart.hollow === 1 && chart.dots === 5 && /Hollow dots are sessions scaled from the patient’s height, not from floor marks/.test(chart.sub), JSON.stringify(chart));
  await page.selectOption('#h-metric', 'leanFwd');
  await page.waitForSelector('#h-trend .plot svg circle');
  chart = await page.evaluate(() => ({ sub: document.querySelector('#h-trend .chart-sub').textContent, hollow: [...document.querySelectorAll('#h-trend .plot svg circle')].filter((c) => c.getAttribute('fill') === 'var(--paper)').length }));
  check('the lean chart does the same for the level', chart.hollow === 1 && /Hollow dots are sessions where the camera’s level was not checked/.test(chart.sub), JSON.stringify(chart));
  await page.selectOption('#h-metric', 'cadence');
  await page.waitForSelector('#h-trend .plot svg circle');
  chart = await page.evaluate(() => ({ sub: document.querySelector('#h-trend .chart-sub').textContent, hollow: [...document.querySelectorAll('#h-trend .plot svg circle')].filter((c) => c.getAttribute('fill') === 'var(--paper)').length }));
  check('a measure that needs no calibration is drawn as before', chart.hollow === 0 && !/Hollow/.test(chart.sub));
  await page.screenshot({ path: OUT + '/calib-D-history.png', fullPage: true });
  // Picking two visits that were calibrated alike takes the remarks away again.
  const dates = await page.$$eval('#h-from option', (o) => o.map((x) => x.value));
  await page.selectOption('#h-from', dates[1]);
  check('comparing two visits calibrated alike: metres per second again, no remarks', /m\/s/.test(await rowOf('Walking speed')) && (await notes()).length === 0, await rowOf('Walking speed'));
  // The History workbook carries the remarks too.
  await page.selectOption('#h-from', dates[0]);
  const xlsx = await page.evaluate(async () => { const b = await window.GaitTracker.historyWorkbook('EXAMPLE'); return Array.from(new Uint8Array(await b.arrayBuffer())); });
  fs.writeFileSync('/tmp/calib-history.xlsx', Buffer.from(xlsx));
  const cells = JSON.parse(execFileSync('python3', ['-c', `
import openpyxl, json
wb = openpyxl.load_workbook('/tmp/calib-history.xlsx')
print(json.dumps({ws.title: [str(c.value) for row in ws.iter_rows() for c in row if c.value is not None][:600] for ws in wb.worksheets}))`], { encoding: 'utf8' }));
  const prog = cells.Progress.join('\n');
  check('the History workbook carries the notice and both remarks', /Gait Tracker is a tool and can make mistakes/.test(cells.Progress.slice(0, 4).join(' ')) && /compared in leg lengths here/.test(prog) && /level was checked at the/.test(prog) && /Hollow dots are sessions scaled from the patient’s height/.test(prog));
  check('its Sessions sheet says None and Height for the old session', cells.Sessions.includes('None') && cells.Sessions.includes('Height') && cells.Sessions.includes('Floor marks'));
  await browser.close();
}

console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nno problems');
process.exit(problems.length ? 1 : 0);
