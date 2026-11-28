// The Excel download for a real walking video (few strides, so the tracking check has cautions to show).
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const OUT = '/tmp/excel-real';
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => { const file = path.join(LIB, new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1]); route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) }); });
await ctx.route(/huggingface\.co\/litert-community\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync('/home/claude/gait/dl/models/full_a.task') }));
await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }));
const page = await ctx.newPage();
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
try {
  await page.goto('file:///home/claude/gait/dist/gait-tracker.html');
  await page.fill('#f-patient', 'P-021');
  await page.fill('#f-height', '168');
  await page.locator('label[for="side-right"]').click();
  await page.setInputFiles('#file', '/home/claude/gait/dl/crop/walk_crop.mp4');
  await page.waitForFunction(() => { const S = window.GaitTracker.state; return !S.job && S.result && /Done/.test(document.querySelector('#status').textContent); }, null, { timeout: 180000 });
  const [d] = await Promise.all([page.waitForEvent('download'), page.click('#excel')]);
  const file = path.join(OUT, d.suggestedFilename()); await d.saveAs(file);
  let res; try { res = JSON.parse(execFileSync('python3', ['test/xlsx_check.py', file]).toString()); } catch (e) { res = JSON.parse(e.stdout.toString()); }
  check('a real video: the workbook is valid', res.problems.length === 0 && path.basename(file) === 'walk_crop_data.xlsx', res.problems.join(' || ') || path.basename(file) + ' ' + JSON.stringify(res.notes.sheets));
  const shown = await page.evaluate(() => { const S = window.GaitTracker.state, r = S.result; return { flags: r.quality.flags.map((f) => f.text), verdict: document.querySelector('#results .verdict strong').textContent, tiles: [...document.querySelectorAll('#results .tile .k')].map((e) => e.textContent), frames: S.capture.tracks[S.capture.pick || 0].times.length, W: S.capture.W, H: S.capture.H, bars: r.footfalls.L.length + r.footfalls.R.length, t: r.timing }; });
  const book = JSON.parse(execFileSync('python3', ['-c', `
import openpyxl, json
wb = openpyxl.load_workbook('${file}'); wv = openpyxl.load_workbook('${file}', data_only=True)
texts = [str(c.value) for row in wb['Report'].iter_rows() for c in row if c.value is not None]
n = wv['Numbers']
print(json.dumps({'texts': texts, 'head': [c.value for c in n[1]], 'num': {r[0]: list(r[1:6]) for r in n.iter_rows(min_row=2, values_only=True) if r[0]}, 'jp': wb['Joint positions'].max_row, 'fc': sum(1 for r in wb['Foot contacts'].iter_rows(min_row=2, values_only=True) if isinstance(r[2], (int, float))), 'breaks': [b.id for b in wb['Report'].row_breaks.brk]}, default=str))`]).toString());
  check('the tracking check and its cautions are on the report, word for word', book.texts.some((t) => t.endsWith(shown.verdict)) && shown.flags.every((f) => book.texts.includes('•  ' + f)), shown.verdict + ' with ' + shown.flags.length + ' cautions');
  check('the legs are named as the form says: prosthetic on the right', book.head[2] === 'Prosthetic (right)' && book.head[3] === 'Intact (left)' && book.num['Step time'][1] === shown.t.stepTime.R && book.num['Step time'][2] === shown.t.stepTime.L, book.head.slice(2, 4).join(' / ') + ': ' + book.num['Step time'].slice(1, 3).join(' / '));
  check('every tracked frame and every foot contact is listed', book.jp === shown.frames + 1 && book.fc === shown.bars && book.texts.some((t) => t.includes('(' + shown.W + ' by ' + shown.H + ')')), shown.frames + ' frames, ' + shown.bars + ' contacts');
  console.log('     page breaks before rows: ' + JSON.stringify(book.breaks));
  fs.copyFileSync(file, OUT + '/real.xlsx');
} catch (e) {
  problems.push('test stopped: ' + e.message.split('\n')[0]);
  console.log('FAIL test stopped -> ' + e.stack.split('\n').slice(0, 5).join(' | '));
}
console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall checks on the real-video workbook passed');
await browser.close();
process.exit(problems.length ? 1 : 0);
