// The Excel download: made by the page for the two built-in examples, then opened with independent
// tools. Usage: node test/excel.mjs [dark]
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const OUT = '/tmp/excel-test';
const dark = process.argv[2] === 'dark';
fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };
const py = (code) => JSON.parse(execFileSync('python3', ['-c', code], { maxBuffer: 1 << 26 }).toString());
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, colorScheme: dark ? 'dark' : 'light' });
const page = await ctx.newPage();
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
const grab = async (click) => { const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), click()]); const f = path.join(OUT, d.suggestedFilename()); await d.saveAs(f); return f; };

try {
  await page.goto('file:///home/claude/gait/dist/gait-tracker.html');
  // ---------------- side view
  await page.getByRole('button', { name: 'Side-view example' }).click();
  await page.waitForSelector('#excel');
  await page.fill('#f-patient', 'P-014');
  await page.fill('#f-note', 'new socket & "liner" <test>');
  const side = await grab(() => page.click('#excel'));
  check('the file is named after the walk', /^P-014_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_data\.xlsx$/.test(path.basename(side)), path.basename(side));
  let res; try { res = JSON.parse(execFileSync('python3', ['test/xlsx_check.py', side]).toString()); } catch (e) { res = JSON.parse(e.stdout.toString()); }
  check('side view: sound zip, valid against the official schema, opens in openpyxl', res.problems.length === 0, res.problems.join(' || ') || JSON.stringify(res.notes.sheets));
  const names = Object.keys(res.notes.sheets || {});
  check('sheets: the report first, then the numbers behind it', names.join() === 'Report,Numbers,Foot contacts,Stride curves,Joint angles,Joint positions', names.join());
  check('the report carries the four charts and three meters as pictures', res.notes.sheets.Report[2] === 7, res.notes.sheets.Report[2] + ' pictures');

  // what the page shows, to compare with
  const shown = await page.evaluate(() => {
    const S = window.GaitTracker.state, r = S.result, c = S.capture, tr = c.tracks[c.pick || 0];
    return { tiles: [...document.querySelectorAll('#results .tile')].map((t) => [t.querySelector('.k').textContent, t.querySelector('.v').textContent, t.querySelector('.d') ? t.querySelector('.d').textContent : '']),
      h2: [...document.querySelectorAll('#results h2')].map((h) => h.textContent), charts: [...document.querySelectorAll('#results figure.chart h3')].map((h) => h.textContent),
      timing: r.timing, lengths: r.lengths, knee: { L: r.angles.knee.L.mean, R: r.angles.knee.R.mean, Lsd: r.angles.knee.L.sd, Lr: r.angles.knee.L.range, Rr: r.angles.knee.R.range }, hip: { L: r.angles.hip.L.mean },
      bars: { L: r.footfalls.L, R: r.footfalls.R }, passes: r.footfalls.passes, frames: tr.times.length, t10: tr.times[10], knee10: tr.poses[10][25], W: c.W, H: c.H, fps: r.quality.fps, found: r.quality.poseFoundPct };
  });
  const book = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${side}')
wv = openpyxl.load_workbook('${side}', data_only=True)
rep = wb['Report']
texts = [str(c.value) for row in rep.iter_rows() for c in row if c.value is not None]
num = {}
for row in wv['Numbers'].iter_rows(min_row=2, values_only=True):
    if row[0]: num[row[0]] = list(row[1:6])
formulas = [c.value for row in wb['Numbers'].iter_rows() for c in row if isinstance(c.value, str) and c.value.startswith('=')]
fc = [list(r) for r in wv['Foot contacts'].iter_rows(min_row=2, values_only=True)]
fcf = [c.value for row in wb['Foot contacts'].iter_rows() for c in row if isinstance(c.value, str) and c.value.startswith('=')]
sc = wv['Stride curves']; jp = wv['Joint positions']; ja = wv['Joint angles']
print(json.dumps({
 'texts': texts, 'fonts': sorted({c.font.name for ws in wb.worksheets for row in ws.iter_rows(max_row=60) for c in row if c.value is not None}),
 'num': num, 'formulas': formulas, 'fc': fc, 'fcf': len(fcf),
 'sc_head': [c.value for c in sc[1]], 'sc_rows': sc.max_row, 'sc_0': [c.value for c in sc[2]], 'sc_50': [c.value for c in sc[52]], 'sc_100': [c.value for c in sc[102]],
 'jp_head': [c.value for c in jp[1]][:6], 'jp_rows': jp.max_row, 'jp_cols': jp.max_column, 'jp_11': [c.value for c in jp[12]][:1] + [jp.cell(12, 20).value, jp.cell(12, 21).value],
 'ja_head': [c.value for c in ja[1]], 'ja_rows': ja.max_row, 'ja_mid': [c.value for c in ja[ja.max_row // 2]],
 'pics': [[im.anchor._from.row, im.anchor._from.col, round(im.anchor.ext.width / 9525), round(im.anchor.ext.height / 9525)] for im in rep._images],
 'merged': len(rep.merged_cells.ranges), 'rows': rep.max_row, 'grid': rep.sheet_view.showGridLines,
 'date': str(wv['Numbers'].cell([i for i, r in enumerate(wv['Numbers'].iter_rows(values_only=True), 1) if r[0] == 'Session date'][0], 3).value),
}, default=str))`);
  const T = book.texts.join(' \n ');
  check('the report has the page’s sections, in the page’s order', shown.h2.every((h) => book.texts.includes(h)) && book.texts.indexOf('Tracking check') < book.texts.indexOf('Walking pattern') && book.texts.indexOf('Walking pattern') < book.texts.indexOf('Joint movement through the stride'), shown.h2.join(' / '));
  check('every figure on the page is on the report, with its label, value and note', shown.tiles.every(([k, v, d]) => book.texts.includes(k) && T.includes(v.replace(/([\d–])(steps|m\/s|% of|leg lengths|%)/, '$1 $2')) && (!d || book.texts.includes(d))), shown.tiles.map((t) => t[1]).join(' | '));
  check('every chart on the page is on the report, by name', shown.charts.every((h) => book.texts.includes(h)) && shown.charts.length === 4, shown.charts.join(' / '));
  check('the session details are on the report, special characters intact', book.texts.includes('P-014') && book.texts.includes('new socket & "liner" <test>') && T.includes('simulated walker') && book.texts.includes('Left'), '');
  check('everything is set in Arial', book.fonts.join() === 'Arial', book.fonts.join());
  const L = shown.timing, n = book.num;
  check('Numbers: the same values the page worked out, as real numbers', n['Cadence'][4] === L.cadence && n['Step time'][1] === L.stepTime.L && n['Step time'][2] === L.stepTime.R && n['Time on the ground'][1] === L.stanceTime.L && n['Walking speed'][4] === shown.lengths.speedMps && n['Knee bend range'][1] === shown.knee.Lr && n['Knee bend range'][2] === shown.knee.Rr && n['Strides measured'][1] === L.strides.L,
    'cadence ' + n['Cadence'][4] + ', step time ' + n['Step time'][1] + ' / ' + n['Step time'][2]);
  const d = 200 * (L.stepTime.L - L.stepTime.R) / (L.stepTime.L + L.stepTime.R);
  check('the difference between the legs is a formula, with its value', book.formulas.some((f) => /^=IF\(\(C\d+\+D\d+\)=0,"",200\*\(C\d+-D\d+\)\/\(C\d+\+D\d+\)\)$/.test(f)) && Math.abs(n['Step time'][3] - d) < 1e-9 && n['Strides measured'][4] === L.strides.L + L.strides.R, book.formulas.length + ' formulas; step time difference ' + n['Step time'][3].toFixed(2) + '%');
  const bars = shown.bars.L.map((b) => ['Prosthetic', 'left', b.t0, b.t1]).concat(shown.bars.R.map((b) => ['Intact', 'right', b.t0, b.t1])).sort((a, b) => a[2] - b[2]);
  const fcRows = book.fc.filter((r) => typeof r[2] === 'number');
  check('Foot contacts: every bar of the timeline, in time order', fcRows.length === bars.length && bars.every((b, i) => fcRows[i][0] === b[0] && fcRows[i][1] === b[1] && fcRows[i][2] === b[2] && fcRows[i][3] === b[3] && Math.abs(fcRows[i][4] - (b[3] - b[2])) < 1e-9) && book.fcf === bars.length, bars.length + ' contacts');
  const ps = book.fc.filter((r) => r[6] !== null);
  check('Foot contacts: the stretches of walking', ps.length === shown.passes.length && ps[0][6] === shown.passes[0].t0 && /left to right|right to left/.test(ps[0][8]), ps.length + ' stretches');
  check('Stride curves: 0 to 100% for knee and hip, both legs', book.sc_rows >= 102 && book.sc_head.length === 9 && book.sc_0[0] === 0 && book.sc_100[0] === 100 && book.sc_50[1] === shown.knee.L[50] && book.sc_50[2] === shown.knee.Lsd[50] && book.sc_50[3] === shown.knee.R[50] && book.sc_50[5] === shown.hip.L[50], book.sc_head[1] + ' | 50%: ' + book.sc_50.slice(0, 4).join(', '));
  check('Joint positions: every frame, every joint', book.jp_rows === shown.frames + 1 && book.jp_cols === 35 && Math.abs(book.jp_11[0] - shown.t10) < 0.001 && Math.abs(book.jp_11[1] - shown.knee10[0]) < 0.06 && Math.abs(book.jp_11[2] - shown.knee10[1]) < 0.06, book.jp_rows - 1 + ' frames x ' + book.jp_cols + ' columns; ' + book.jp_head.join(', '));
  check('Joint angles: moment by moment', book.ja_rows > 300 && book.ja_head.length === 5 && typeof book.ja_mid[0] === 'number', book.ja_rows + ' rows; ' + JSON.stringify(book.ja_mid));
  check('the session date is a real date', /^\d{4}-\d{2}-\d{2} 00:00:00$/.test(book.date), book.date);
  const gridW = 864;
  check('chart pictures span the report’s width and sit below one another without overlapping', book.pics.filter((p) => p[2] >= gridW).length === 4 && book.pics.filter((p) => p[2] >= gridW).every((p, i, a) => !i || p[0] >= a[i - 1][0] + Math.ceil(a[i - 1][3] / 20)), JSON.stringify(book.pics));

  // LibreOffice recalculates: no errors, same values
  const recalc = '/root/.claude/skills/synced/ab7761c2-8275-479a-a22b-2e0a658338ca_a12e36dc-bf8e-4418-88b5-8fbead6e0f4c/xlsx/scripts/recalc.py';
  const copy = path.join(OUT, 'recalc.xlsx'); fs.copyFileSync(side, copy);
  let rc; try { rc = JSON.parse(execFileSync('python3', [recalc, copy, '120']).toString()); } catch (e) { rc = { error: String(e.stdout || e.message).slice(0, 300) }; }
  check('LibreOffice recalculates every formula without an error', rc.status === 'success' && rc.total_errors === 0 && rc.total_formulas === book.formulas.length + book.fcf, JSON.stringify(rc).slice(0, 160));
  const after = py(`
import openpyxl, json
n = openpyxl.load_workbook('${copy}', data_only=True)['Numbers']
print(json.dumps({r[0]: list(r[1:6]) for r in n.iter_rows(min_row=2, values_only=True) if r[0]}, default=str))`);
  check('and arrives at the values the file carried', ['Step time', 'Time on the ground', 'Knee bend range', 'Hip range'].every((k) => Math.abs(after[k][3] - n[k][3]) < 1e-9) && after['Strides measured'][4] === n['Strides measured'][4], 'step time difference ' + after['Step time'][3].toFixed(3));

  // ---------------- front view
  await page.getByRole('button', { name: 'Front-view example' }).click();
  await page.waitForFunction(() => window.GaitTracker.state.result && window.GaitTracker.state.result.view === 'front');
  const front = await grab(() => page.click('#excel'));
  try { res = JSON.parse(execFileSync('python3', ['test/xlsx_check.py', front]).toString()); } catch (e) { res = JSON.parse(e.stdout.toString()); }
  const fnames = Object.keys(res.notes.sheets || {});
  check('front view: valid, with the balance sheets', res.problems.length === 0 && fnames.join() === 'Report,Numbers,Trunk lean,Joint positions', res.problems.join(' || ') || fnames.join());
  const fshown = await page.evaluate(() => ({ tiles: [...document.querySelectorAll('#results .tile')].map((t) => [t.querySelector('.k').textContent, t.querySelector('.v').textContent]), b: window.GaitTracker.state.result.balance, sway: window.GaitTracker.state.result.traces.sway.t.length }));
  const fbook = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${front}', data_only=True)
print(json.dumps({'texts': [str(c.value) for row in wb['Report'].iter_rows() for c in row if c.value is not None], 'num': {r[0]: list(r[1:6]) for r in wb['Numbers'].iter_rows(min_row=2, values_only=True) if r[0]}, 'lean': wb['Trunk lean'].max_row, 'pics': len(openpyxl.load_workbook('${front}')['Report']._images)}, default=str))`);
  check('front view: the balance figures and the trunk lean chart', fshown.tiles.every(([k]) => fbook.texts.includes(k)) && fbook.texts.includes('Balance') && fbook.texts.includes('Trunk lean, side to side') && fbook.pics === 4 && fbook.lean === fshown.sway + 1 && fbook.num['Trunk sway, side-to-side range each stride'][4] === fshown.b.trunkSwayRange, fshown.tiles.map((t) => t[1]).join(' | '));
  fs.copyFileSync(side, path.join(OUT, 'side.xlsx')); fs.copyFileSync(front, path.join(OUT, 'front.xlsx'));

  // ---------------- the History page
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Add example history' }).click();
  await page.waitForSelector('#h-excel');
  const hist = await grab(() => page.click('#h-excel'));
  try { res = JSON.parse(execFileSync('python3', ['test/xlsx_check.py', hist]).toString()); } catch (e) { res = JSON.parse(e.stdout.toString()); }
  check('History: a valid workbook named for the patient, with the progress sheet, the sessions sheet and the two legs on the bike', res.problems.length === 0 && Object.keys(res.notes.sheets || {}).join() === 'Progress,Sessions,Both legs on the bike' && /^gait-tracker_EXAMPLE_\d{4}-\d{2}-\d{2}\.xlsx$/.test(path.basename(hist)), res.problems.join(' || ') || path.basename(hist) + ' ' + JSON.stringify(res.notes.sheets));
  const hshown = await page.evaluate(() => ({
    sum: document.querySelector('#history-body .p-sum').textContent, rows: [...document.querySelectorAll('#history-body .prow')].map((x) => [x.querySelector('.p-link').textContent, x.querySelector('.p-vals b').textContent, x.querySelector('.p-call b').textContent]),
    measures: [...document.querySelectorAll('#h-metric option')].map((o) => o.textContent), sessions: window.GaitTracker.state.data.sessions.map((x) => [x.patient, x.date, x.m.cadence, x.m.stepTimeL, x.note]) }));
  const hbook = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${hist}'); wv = openpyxl.load_workbook('${hist}', data_only=True)
rep = wb['Progress']; ses = wv['Sessions']
head = [c.value for c in ses[1]]
print(json.dumps({'texts': [str(c.value) for row in rep.iter_rows() for c in row if c.value is not None], 'pics': [[round(im.anchor.ext.width / 9525), round(im.anchor.ext.height / 9525)] for im in rep._images],
  'head': head, 'rows': [[r[0], str(r[1])[:10], r[head.index('Cadence (steps/min)')], r[head.index('Step time (s), left leg')], r[head.index('Note')]] for r in ses.iter_rows(min_row=2, values_only=True) if r[0] and r[1]],
  'breaks': len(rep.row_breaks.brk), 'fonts': sorted({c.font.name for row in rep.iter_rows() for c in row if c.value is not None})}, default=str))`);
  const HT = hbook.texts.join(' \n ');
  // A session on stairs or on an exercise bike has no walking cadence: an empty cell on the sheet, nothing on the page.
  const same = (a, b) => (a == null && b == null) || a === b;
  check('History: the count of changes and every measure’s row, as the page words them', hbook.texts.includes(hshown.sum) && hshown.rows.length > 5 && hshown.rows.every(([name, to, call]) => HT.includes(name) && HT.includes(to) && HT.includes(call)), hshown.sum);
  const charts = hbook.pics.filter((p) => p[0] >= 864).length, sparks = hbook.pics.filter((p) => p[0] === 124).length;
  // Besides a chart for every measure: the four charts of the two legs on the bike, as the page shows them for the visit filmed from each side.
  const sideCharts = await page.locator('#h-sides figure.chart h3').allInnerTexts();
  check('History: a small line for every row, a chart for every measure the page offers, and the charts of both legs on the bike', sparks === hshown.rows.length && sideCharts.length === 4 && charts === hshown.measures.length + sideCharts.length && hshown.measures.every((m) => hbook.texts.includes(m + ' over time')) && sideCharts.every((t) => hbook.texts.includes(t)), sparks + ' small lines, ' + charts + ' charts, of which ' + sideCharts.length + ' for both legs');
  check('History: every saved session with its numbers, dates as dates', hbook.rows.length === hshown.sessions.length && hshown.sessions.every((x) => hbook.rows.some((r) => r[0] === x[0] && r[1] === x[1] && same(r[2], x[2]) && same(r[3], x[3]) && (r[4] || '') === (x[4] || ''))) && hbook.fonts.join() === 'Arial', hbook.rows.length + ' sessions; ' + hbook.head.length + ' columns');
  fs.copyFileSync(hist, path.join(OUT, 'history.xlsx'));
  // a patient with a single visit, and an awkward code
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await page.fill('#f-patient', 'Tom & "Jerry" <1>');
  await page.getByRole('button', { name: 'Save this session' }).click();       // the front-view example, saved once under this code
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.selectOption('#h-patient', 'Tom & "Jerry" <1>');
  const one = await grab(() => page.click('#h-excel'));
  try { res = JSON.parse(execFileSync('python3', ['test/xlsx_check.py', one]).toString()); } catch (e) { res = JSON.parse(e.stdout.toString()); }
  const onebook = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${one}')
print(json.dumps({'texts': [str(c.value) for row in wb['Progress'].iter_rows() for c in row if c.value is not None], 'footer': wb['Progress'].oddFooter.left.text, 'pics': len(wb['Progress']._images), 'rows': wb['Sessions'].max_row}))`);
  check('History for a patient with one visit, and a code full of awkward characters', res.problems.length === 0 && onebook.texts.includes('Tom & "Jerry" <1>') && onebook.texts.some((t) => /One visit is saved for this patient so far/.test(t)) && /history for Tom Jerry <1>\nA tool that can make mistakes\. Check its numbers before relying on them\.$/.test(onebook.footer) && onebook.pics > 3 && path.basename(one).startsWith('gait-tracker_Tom-Jerry-1_'), res.problems.join(' || ') || path.basename(one) + ', ' + onebook.pics + ' charts, footer: ' + onebook.footer);
} catch (e) {
  problems.push('test stopped: ' + e.message.split('\n')[0]);
  console.log('FAIL test stopped -> ' + e.stack.split('\n').slice(0, 6).join(' | '));
}
console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall Excel checks passed' + (dark ? ' (dark screen)' : ''));
await browser.close();
process.exit(problems.length ? 1 : 0);
