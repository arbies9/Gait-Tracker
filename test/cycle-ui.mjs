// Cycling on the built page, in headless Chrome: the example, the form, saving, History, Progress,
// the Excel files and the filming guide. Takes screenshots.
// Usage: node test/cycle-ui.mjs [mobile|desktop] [light|dark]
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');

const device = process.argv[2] || 'mobile', scheme = process.argv[3] || 'light';
const vp = device === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 900 };
const out = '/home/claude/gait/test/shots', OUT = '/tmp/cycle-ui-' + device;
fs.mkdirSync(out, { recursive: true }); fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const tag = 'cycle-' + device + '-' + scheme;
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: device === 'mobile' ? 2 : 1, colorScheme: scheme, hasTouch: device === 'mobile', acceptDownloads: true });
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text().slice(0, 300)); });
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
const shot = async (name, opts) => { await page.screenshot(Object.assign({ path: `${out}/${tag}-${name}.png` }, opts || {})); };
const step = async (name, fn) => { try { await fn(); console.log('ok   ' + name); } catch (e) { problems.push(name + ': ' + e.message.split('\n')[0]); console.log('FAIL ' + name + ' -> ' + e.message.split('\n')[0]); } };
const need = (cond, what) => { if (!cond) throw new Error(what); };
const state = (fn) => page.evaluate(fn);
const tilesNow = () => page.$$eval('#results .tile', (els) => els.map((e) => e.innerText.replace(/\n/g, ' | ')));
const flagsNow = () => state(() => window.GaitTracker.state.result.quality.flags.map((f) => f.level + ':' + f.code));
const grab = async (click) => { const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), click()]); const f = path.join(OUT, d.suggestedFilename()); await d.saveAs(f); return f; };
const py = (code) => JSON.parse(execFileSync('python3', ['-c', code], { maxBuffer: 1 << 26 }).toString());
const noSideways = async (where) => { const o = await state(() => ({ w: document.documentElement.scrollWidth, v: window.innerWidth })); need(o.w <= o.v + 1, where + ': the page is wider than the screen (' + o.w + ' against ' + o.v + ')'); };

await page.goto('file:///home/claude/gait/dist/gait-tracker.html');
await page.waitForSelector('#actions button');

await step('Cycling is one of the three things to measure', async () => {
  const labels = await page.$$eval('input[name="activity"] + label', (els) => els.map((e) => e.textContent));
  need(labels.join('|') === 'Walking on the level|Stairs|Cycling', labels.join('|'));
  need(/exercise bike/.test(await page.locator('#stage-empty').innerText()), 'the empty stage does not mention a bike');
});

let first;
await step('the cycling example is measured and shown', async () => {
  await page.getByRole('button', { name: 'Cycling example' }).click();
  await page.waitForSelector('#results .tiles', { timeout: 15000 });
  const tiles = await tilesNow();
  console.log('     tiles: ' + tiles.join('  ;  '));
  for (const k of ['Pedalling rate', 'Turns measured', 'Change from turn to turn', 'Trunk forward lean', 'Knee bend, most', 'Knee bend, least', 'Hip range', 'Ankle movement', 'Hip on the saddle', 'Trunk rocking']) need(tiles.some((t) => t.startsWith(k + ' |')), 'no tile ' + k);
  const charts = await page.$$eval('#results figure.chart h3', (els) => els.map((e) => e.textContent));
  need(charts.join('|') === 'Pedalling rate through the recording|Knee bend|Hip bend|Ankle', charts.join('|'));
  const h2 = await page.$$eval('#results h2', (els) => els.map((e) => e.textContent));
  need(h2.join('|') === 'Tracking check|Pedalling|Joint movement through one turn', h2.join('|'));
  first = await state(() => { const r = window.GaitTracker.state.result; return { c: Object.assign({}, r.cycling, { curves: null, perTurn: null }), act: r.activity, view: r.view, scale: r.scale, flags: r.quality.flags.map((f) => f.code) }; });
  need(first.act === 'cycle' && first.view === 'side' && first.c.leg === 'L', JSON.stringify([first.act, first.view, first.c.leg]));
  need(Math.abs(first.c.cadence - 74) < 2 && first.c.turns >= 26, 'rate ' + first.c.cadence + ', turns ' + first.c.turns);
  need(first.c.ankle.range < 4, 'the held ankle reads ' + first.c.ankle.range);
  need(first.flags.join() === 'far_leg', first.flags.join());
  const verdicts = await page.$$eval('#results .verdict strong', (els) => els.map((e) => e.textContent));
  need(verdicts.join('|') === 'Tracking looks good|Calibrated for level', verdicts.join('|'));
  const meters = await page.$$eval('#results .meter', (els) => els.map((e) => e.innerText.replace(/\n/g, ' ')));
  need(meters.length === 2 && /^Prosthetic leg in clear view/.test(meters[1]), meters.join(' || '));
  need(/Simulated rider/.test(await page.locator('#results .callout').first().innerText()), 'no word that this is a simulated rider');
  // The key under the picture: the measured leg in its colour, and the other named as the thin broken line. No colour is promised for a leg that is not drawn in it.
  const keyText = await page.locator('#keyline').innerText(), keySamples = await page.locator('#keyline .key i').count();
  need(/Prosthetic leg \(left\)/.test(keyText) && /The intact \(right\) leg is drawn as a thin broken line: the bike hides it, and it is not measured/.test(keyText) && !/Intact leg \(right\)/.test(keyText) && keySamples === 1, 'the key under the picture: ' + keyText.replace(/\n/g, ' | ') + ' (' + keySamples + ' colour samples)');
  await page.waitForTimeout(1200);
  await shot('1-example-top');
  await shot('1-example-full', { fullPage: true });
  await noSideways('cycling results');
});

await step('the form follows: no step height, no view from the front', async () => {
  const f = await state(() => ({ act: document.querySelector('input[name=activity]:checked').value, front: document.querySelector('#cam-front').disabled, step: document.querySelector('#field-step').hidden, cam: window.GaitTracker.state.form.camera }));
  need(f.act === 'cycle' && f.front && f.step && f.cam === 'auto', JSON.stringify(f));
});

await step('the hidden leg is drawn faint, the measured one in colour', async () => {
  // Stop the replay at a moment, then look at the colours on the canvas along the two shins.
  await page.locator('#play').click();
  const seen = await state(() => {
    const S = window.GaitTracker.state, cap = S.capture, tr = cap.tracks[0], i = 40, pose = tr.poses[i];
    const sc = document.querySelector('#scrub'); sc.value = String(tr.times[i]); sc.dispatchEvent(new Event('input', { bubbles: true }));
    const cv = document.querySelector('#overlay'), ctx = cv.getContext('2d');
    const mid = (a, b) => [Math.round((pose[a][0] + pose[b][0]) / 2), Math.round((pose[a][1] + pose[b][1]) / 2)];
    const at = (p) => { let best = [0, 0, 0, 0]; for (let dx = -3; dx <= 3; dx++) for (let dy = -3; dy <= 3; dy++) { const d = ctx.getImageData(p[0] + dx, p[1] + dy, 1, 1).data; if (d[3] && Math.max(d[0], d[1], d[2]) - Math.min(d[0], d[1], d[2]) > Math.max(best[0], best[1], best[2]) - Math.min(best[0], best[1], best[2])) best = [d[0], d[1], d[2], d[3]]; } return best; };
    return { near: at(mid(25, 27)), far: at(mid(26, 28)), w: cv.width, h: cv.height };
  });
  const spread = (c) => Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
  need(spread(seen.near) > 80 && seen.near[2] > seen.near[0], 'the near shin is not drawn in the first leg’s blue: ' + seen.near.join(','));
  need(spread(seen.far) < 40, 'the far shin is drawn in colour: ' + seen.far.join(','));
  console.log('     near shin ' + seen.near.join(',') + ' ; far shin ' + seen.far.join(','));
  await page.locator('#stage').screenshot({ path: `${out}/${tag}-2-stage.png` });
});

await step('the charts open as tables and answer the keyboard', async () => {
  const figs = page.locator('#results figure.chart');
  for (let i = 0; i < 4; i++) {
    const b = figs.nth(i).locator('.table-toggle');
    await b.click();
    const rows = await figs.nth(i).locator('.tbl-wrap table tbody tr').count();
    need(rows >= 11, 'chart ' + i + ' table has ' + rows + ' rows');
    await b.click();
  }
  const svg = figs.nth(0).locator('svg');
  await svg.focus(); await page.keyboard.press('ArrowRight');
  const tip = await figs.nth(0).locator('.tip').innerText();
  need(/Turn \d+, at [\d.]+ s/.test(tip) && /turns a minute/.test(tip), 'tip: ' + tip);
  await svg.blur();
  // The ankle hardly moves, and its axis must not blow that up into a mountain range, nor draw hundreds of rules.
  const rules = await figs.nth(3).locator('svg line.grid, svg line.base').count();
  need(rules >= 3 && rules <= 9, 'the ankle chart has ' + rules + ' rules');
  await figs.nth(3).screenshot({ path: `${out}/${tag}-3-ankle.png` });
  await figs.nth(0).screenshot({ path: `${out}/${tag}-3-rate.png` });
});

await step('a height typed just before pressing Save is used, and the first press saves', async () => {
  await page.locator('#f-height').fill('190');                 // the field keeps the caret: its change comes with the press on Save
  await page.getByRole('button', { name: 'Save this session' }).click();
  await page.waitForTimeout(500);
  const s = await state(() => { const x = window.GaitTracker.state.data.sessions; return { n: x.length, last: x[x.length - 1] || null, bar: document.querySelector('#savebar').innerText }; });
  need(s.n === 1, 'sessions saved: ' + s.n);
  need(/^Saved for EXAMPLE/.test(s.bar), 'the bar says: ' + s.bar);
  const m = s.last.m;
  need(s.last.activity === 'cycle' && s.last.cycle.leg === 'L' && s.last.heightCm === 190, JSON.stringify([s.last.activity, s.last.cycle, s.last.heightCm]));
  need(Math.abs(m.cyHipUpCmL - m.cyHipUpL * 1.9 * 0.491) < 0.12, 'centimetres not scaled from the new height: ' + m.cyHipUpCmL + ' for ' + m.cyHipUpL + '%');
  need(m.cyCadence === first.c.cadence && m.cyKneeTopL === first.c.knee.top && m.cyKneeTopR === undefined, JSON.stringify(m));
  need(s.last.curves.kneeCyL.length === 101 && s.last.curves.ankleCyL.length === 101 && s.last.q.turns === first.c.turns, 'curves or turn count missing');
});

await step('History lists the ride and names the leg', async () => {
  await page.getByRole('button', { name: 'Open history' }).click();
  await page.waitForSelector('#view-history table');
  const row = await page.$$eval('#view-history table tbody tr', (trs) => trs[0] ? [...trs[0].children].map((td) => td.textContent) : []);
  need(row[1] === 'Cycling, prosthetic leg' && /^7\d turns$/.test(row[2]) && row[3] === '–' && row[4] === '–' && row[5] === 'Good', row.join(' | '));
  const opts = await page.$$eval('#h-metric option', (els) => els.map((e) => e.textContent));
  need(opts.length === 10 && opts.every((t) => /^Cycling: /.test(t)), opts.join(' | '));
  await noSideways('history with one ride');
});

await step('example history: twelve sessions, four of them rides', async () => {
  // Start from an empty history so the example fills it alone.
  await page.locator('nav button, .nav button, [data-tab]').filter({ hasText: 'Measure' }).first().click();
  await page.locator('#f-height').fill('175'); await page.locator('#f-height').blur();
  await state(() => { const S = window.GaitTracker.state; S.data.sessions = []; });
  await page.locator('nav button, .nav button, [data-tab]').filter({ hasText: 'Measure' }).first().click();
  await page.locator('nav button, .nav button, [data-tab]').filter({ hasText: 'History' }).first().click();
  await page.getByRole('button', { name: 'Add example history' }).click();
  await page.waitForSelector('#view-history table');
  const s = await state(() => window.GaitTracker.state.data.sessions.map((x) => ({ a: x.activity || 'walk', leg: x.cycle && x.cycle.leg, date: x.date, m: x.m, q: x.q.level })));
  need(s.length === 12 && s.filter((x) => x.a === 'cycle').length === 4 && s.filter((x) => x.a === 'stairs').length === 3, s.map((x) => x.a).join(','));
  const rides = s.filter((x) => x.a === 'cycle');
  need(rides.map((x) => x.leg).join('') === 'LLLR' && rides.every((x) => x.q === 'good'), rides.map((x) => x.leg + ':' + x.q).join(','));
  need(rides[0].m.cyCadence < rides[1].m.cyCadence && rides[1].m.cyCadence < rides[2].m.cyCadence, 'the rate does not rise: ' + rides.map((x) => x.m.cyCadence).join(', '));
  need(rides[2].m.cyAnkleRangeL < 4 && rides[3].m.cyAnkleRangeR > 12, 'ankles: ' + rides[2].m.cyAnkleRangeL + ' and ' + rides[3].m.cyAnkleRangeR);
  const rows = await page.$$eval('#view-history table tbody tr', (trs) => trs.map((tr) => tr.children[1].textContent));
  need(rows.filter((t) => t === 'Cycling, prosthetic leg').length === 3 && rows.filter((t) => t === 'Cycling, intact leg').length === 1, rows.join(' | '));
});

await step('Progress has a Cycling group, each leg compared with itself', async () => {
  // The rides and the stairs began at the third visit: compare from there.
  const from = await page.$$eval('#h-from option', (els) => els.map((e) => e.value));
  await page.selectOption('#h-from', from[2]);
  await page.waitForTimeout(200);
  const subs = await page.$$eval('#view-history .prog h3.sub', (els) => els.map((e) => e.textContent));
  need(subs.join('|') === 'On stairs|Cycling', subs.join('|'));
  const names = await page.$$eval('#view-history .prog h3.sub:last-of-type + .prows .p-link', (els) => els.map((e) => e.textContent));
  console.log('     cycling rows: ' + names.join(' ; '));
  for (const n of ['Pedalling rate', 'Change from turn to turn', 'Knee bend at its most, prosthetic leg', 'Knee bend at its least, prosthetic leg', 'Ankle movement, prosthetic leg', 'Trunk forward lean on the bike']) need(names.includes(n), 'no row ' + n);
  need(!names.some((n) => /intact leg/.test(n)), 'the intact leg was filmed at one visit only, yet has a row');
  const calls = await page.$$eval('#view-history .prog h3.sub:last-of-type + .prows .prow', (els) => els.map((e) => e.querySelector('.p-link').textContent + ': ' + e.querySelector('.p-call b').textContent + ' (' + e.querySelector('.p-vals').textContent.replace(/\s+/g, ' ').trim() + ')'));
  console.log('     ' + calls.join(' ; '));
  need(calls.some((c) => /^Pedalling rate: Higher/.test(c)), 'the rate is not read as higher');
  need(!calls.some((c) => /^(Pedalling rate|Knee bend|Hip range|Ankle movement|Trunk forward lean)[^:]*: (Better|Worse)/.test(c)), 'a measure without a right direction was called better or worse');
  // A row opens its measure on the chart below.
  await page.locator('#view-history .prog h3.sub:last-of-type + .prows .p-link').first().click();
  await page.waitForTimeout(300);
  const title = await page.locator('#h-trend figure.chart h3').innerText();
  need(title === 'Cycling: pedalling rate over time', title);
  await page.locator('#view-history .prog details.method summary').click();
  need(/On a bike, only a steadier rhythm/.test(await page.locator('#view-history .prog details.method').innerText()), 'the method note says nothing about the bike');
  await page.locator('#view-history .prog details.method summary').click();
  await shot('4-history', { fullPage: true });
  await noSideways('history');
});

await step('a sided cycling measure shows a line for each leg', async () => {
  await page.selectOption('#h-metric', 'cyKneeTop');
  await page.waitForTimeout(200);
  const legend = await page.$$eval('#h-trend figure.chart .legend span, #h-trend figure.chart .legend li', (els) => els.map((e) => e.textContent.trim()).filter(Boolean));
  need(/Prosthetic side/.test(legend.join(' ')) && /Intact side/.test(legend.join(' ')), legend.join(' | '));
  const dots = await page.locator('#h-trend figure.chart svg circle[r="4.5"]').count();
  need(dots >= 4, 'dots on the chart: ' + dots);
  await page.locator('#h-trend').screenshot({ path: `${out}/${tag}-5-trend.png` });
});

await step('the CSV carries the cycling columns', async () => {
  const f = await grab(() => page.getByRole('button', { name: 'Download as CSV' }).click());
  const lines = fs.readFileSync(f, 'utf8').split('\n'), head = lines[0].split(',');
  for (const k of ['measured', 'cycling_leg', 'cyCadence', 'cyUneven', 'cyKneeTopL', 'cyKneeTopR', 'cyAnkleRangeL', 'cyAnkleRangeR', 'cyHipUpCmL', 'cyLean']) need(head.includes(k), 'no column ' + k);
  const rides = lines.slice(1).filter((l) => l.split(',')[head.indexOf('measured')] === 'cycling');
  need(rides.length === 4 && lines.length === 13, rides.length + ' rides in ' + (lines.length - 1) + ' rows');
  const cell = (l, k) => l.split(',')[head.indexOf(k)];
  need(rides.filter((l) => cell(l, 'cycling_leg') === 'left').length === 3 && rides.filter((l) => cell(l, 'cycling_leg') === 'right').length === 1, 'legs: ' + rides.map((l) => cell(l, 'cycling_leg')).join(','));
  need(rides.every((l) => +cell(l, 'cyCadence') > 40 && cell(l, 'cadence') === ''), 'a ride has no pedalling rate, or has a walking cadence');
});

await step('the history workbook opens and holds the rides', async () => {
  const f = await grab(() => page.locator('#h-excel').click());
  let res; try { res = JSON.parse(execFileSync('python3', ['test/xlsx_check.py', f]).toString()); } catch (e) { res = JSON.parse(e.stdout.toString()); }
  need(res.problems.length === 0, res.problems.join(' || '));
  const book = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${f}')
sh = wb['Sessions']
head = [c.value for c in sh[1]]
rows = [[c.value for c in r] for r in sh.iter_rows(min_row=2, max_row=13)]
i = lambda k: head.index(k)
rides = [r for r in rows if r[i('Measured')] == 'Cycling']
print(json.dumps({'sheets': wb.sheetnames, 'rides': len(rides), 'legs': [r[i('Cycling: leg measured')] for r in rides], 'rate': [r[i('Cycling: pedalling rate (turns/min)')] for r in rides],
  'kneeL': [r[i('Cycling: knee bend at its most (°), left leg')] for r in rides], 'kneeR': [r[i('Cycling: knee bend at its most (°), right leg')] for r in rides], 'walkRate': [r[i('Cadence (steps/min)')] for r in rides], 'cols': len(head)}))
`);
  console.log('     ' + JSON.stringify(book));
  need(book.rides === 4 && book.legs.join() === 'Left,Left,Left,Right', JSON.stringify(book.legs));
  need(book.rate.every((v) => v > 40) && book.kneeL.slice(0, 3).every((v) => v > 90) && book.kneeL[3] === null && book.kneeR[3] > 90 && book.kneeR.slice(0, 3).every((v) => v === null), 'numbers in the wrong columns');
  need(book.walkRate.every((v) => v === null), 'a ride has a walking cadence');
});

let xlsx;
await step('the workbook of one ride: report, numbers, turns, curves, angles, positions', async () => {
  await page.locator('nav button, .nav button, [data-tab]').filter({ hasText: 'Measure' }).first().click();
  await page.fill('#f-patient', 'P-021');
  xlsx = await grab(() => page.click('#excel'));
  need(/^P-021_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}_data\.xlsx$/.test(path.basename(xlsx)), path.basename(xlsx));
  let res; try { res = JSON.parse(execFileSync('python3', ['test/xlsx_check.py', xlsx]).toString()); } catch (e) { res = JSON.parse(e.stdout.toString()); }
  need(res.problems.length === 0, res.problems.join(' || '));
  const names = Object.keys(res.notes.sheets || {});
  need(names.join() === 'Report,Numbers,Turns,Pedal-stroke curves,Joint angles,Joint positions', names.join());
  need(res.notes.sheets.Report[2] === 6, 'pictures on the report: ' + res.notes.sheets.Report[2] + ' (four charts and two meters expected)');
  const shown = await state(() => { const r = window.GaitTracker.state.result, c = r.cycling; return { cadence: c.cadence, turns: c.turns, top: c.knee.top, bottom: c.knee.bottom, hipR: c.hip.range, ank: c.ankle.range, lean: c.trunkLean, per: c.perTurn, knee: c.curves.knee.mean, ankSd: c.curves.ankle.sd, fs: r.fs, t0: r.t0, tr: r.traces.cycle.knee, frames: window.GaitTracker.state.capture.tracks[0].times.length }; });
  const book = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${xlsx}')
rep = wb['Report']
texts = [str(c.value) for row in rep.iter_rows() for c in row if c.value is not None]
num = {}
for r in wb['Numbers'].iter_rows(min_row=2):
    if r[0].value: num[r[0].value] = [r[2].value, r[3].value, r[4].value, r[5].value]
head = [c.value for c in wb['Numbers'][1]]
turns = [[c.value for c in r] for r in wb['Turns'].iter_rows(min_row=2) if isinstance(r[0].value, (int, float))]
curves = [[c.value for c in r] for r in wb['Pedal-stroke curves'].iter_rows(min_row=2, max_row=102)]
chead = [c.value for c in wb['Pedal-stroke curves'][1]]
ang = [[c.value for c in r] for r in wb['Joint angles'].iter_rows(min_row=2) if isinstance(r[0].value, (int, float))]
ahead = [c.value for c in wb['Joint angles'][1]]
pos = wb['Joint positions'].max_row
print(json.dumps({'texts': texts, 'num': num, 'head': head, 'turns': turns, 'curves': curves, 'chead': chead, 'ang': [ang[0], ang[100], ang[-1]], 'nang': len(ang), 'ahead': ahead, 'pos': pos}, default=str))
`);
  const t = book.texts.join(' \n ');
  for (const w of ['Cycling analysis from video, for prosthetics follow-up', 'Cycling, on a bike that stays in place', 'Prosthetic leg (left), the one toward the camera', 'Pedalling', 'Joint movement through one turn', 'Pedalling rate', 'Knee bend, most', 'Simulated rider.', 'How these numbers are made, and how far to trust them', 'Only the leg toward the camera is measured.', 'Every turn of the pedals: when it started', 'Gait Tracker is a tool and can make mistakes']) need(t.includes(w), 'the report lacks: ' + w);
  need(book.head.join('|') === 'Measure|Unit|Prosthetic (left)|Intact (right)|Difference between the legs (%)|Whole recording', book.head.join('|'));
  const n = book.num;
  need(n['Pedalling rate, the usual one'][3] === shown.cadence && n['Whole turns of the pedals measured'][3] === shown.turns, 'rate or turns differ from the page');
  need(n['Knee bend at its most (as the pedal comes over the top)'][0] === shown.top && n['Knee bend at its most (as the pedal comes over the top)'][1] === null && n['Knee bend at its most (as the pedal comes over the top)'][2] === null, 'knee bend is not in the measured leg’s column alone');
  need(n['Knee bend at its least (near the bottom of the stroke)'][0] === shown.bottom && n['Hip range'][0] === shown.hipR && n['Ankle movement (change in the angle between shin and foot)'][0] === shown.ank && n['Trunk forward lean, average'][3] === shown.lean, 'an angle differs from the page');
  need(n['Measured'][0] === 'Cycling' && /^Prosthetic leg \(left\)/.test(n['Leg measured'][0]), JSON.stringify([n['Measured'], n['Leg measured']]));
  need(book.turns.length === shown.turns && book.turns.every((r, i) => Math.abs(r[1] - shown.per[i].t0) < 1e-9 && r[2] === shown.per[i].dur && r[3] === '=60/C' + (i + 2) && r[4] === shown.per[i].kneeMost && r[5] === shown.per[i].kneeLeast), 'the Turns sheet differs from the page');
  need(book.curves.length === 101 && book.curves.every((r, k) => r[0] === k && r[1] === shown.knee[k] && r[6] === shown.ankSd[k]) && /^Knee bend, prosthetic leg \(left\), average/.test(book.chead[1]) && /28 turns/.test(book.chead[2]), 'the curves sheet differs from the page: ' + book.chead.join(' | '));
  need(book.ahead.length === 5 && /^Knee bend, prosthetic leg/.test(book.ahead[1]) && book.nang > 600 && Math.abs(book.ang[0][0] - shown.t0) < 0.05, 'the angles sheet: ' + book.ahead.join(' | ') + ', ' + book.nang + ' rows');
  need(book.pos === shown.frames + 1, 'joint positions: ' + book.pos + ' rows for ' + shown.frames + ' frames');
  console.log('     ' + names.join(', ') + ' ; ' + book.turns.length + ' turns, ' + book.nang + ' moments, ' + (book.pos - 1) + ' frames');
});

await step('the workbook recalculates without an error, and looks like the page', async () => {
  const soffice = fs.existsSync('/usr/bin/soffice') ? '/usr/bin/soffice' : fs.existsSync('/usr/bin/libreoffice') ? '/usr/bin/libreoffice' : null;
  if (!soffice) { console.log('     (no LibreOffice here: skipped)'); return; }
  const dir = path.join(OUT, 'lo'); fs.mkdirSync(dir, { recursive: true });
  execFileSync(soffice, ['--headless', '--convert-to', 'xlsx:Calc MS Excel 2007 XML', '--outdir', dir, xlsx], { stdio: 'ignore', timeout: 120000, env: Object.assign({}, process.env, { HOME: OUT }) });
  const made = path.join(dir, path.basename(xlsx));
  const r = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${made}', data_only=True)
bad = []
rates = []
for sh in wb:
    for row in sh.iter_rows():
        for c in row:
            if isinstance(c.value, str) and c.value.startswith('#'): bad.append(sh.title + '!' + c.coordinate + ' ' + c.value)
for r in wb['Turns'].iter_rows(min_row=2):
    if isinstance(r[0].value, (int, float)): rates.append([r[2].value, r[3].value])
print(json.dumps({'bad': bad[:10], 'rates': rates}))
`);
  need(r.bad.length === 0, 'error cells: ' + r.bad.join(', '));
  need(r.rates.length > 20 && r.rates.every((x) => Math.abs(x[1] - 60 / x[0]) < 1e-6), 'the rate formula does not give 60 over the time of the turn');
  execFileSync(soffice, ['--headless', '--convert-to', 'pdf', '--outdir', dir, xlsx], { stdio: 'ignore', timeout: 120000, env: Object.assign({}, process.env, { HOME: OUT }) });
  const pdf = made.replace(/\.xlsx$/, '.pdf');
  if (fs.existsSync(pdf)) { try { execFileSync('pdftoppm', ['-r', '60', '-png', '-f', '1', '-l', '2', pdf, `${out}/${tag}-6-report`]); } catch (e) { /* a picture of the report is a convenience */ } }
});

await step('the same recording read as a walk, or as stairs, is not measured and says why', async () => {
  await page.locator('label[for="act-walk"]').click();
  await page.waitForTimeout(300);
  let h2 = await page.$$eval('#results h2', (els) => els.map((e) => e.textContent));
  let flags = await flagsNow();
  need(h2.includes('Nothing measurable in this view') && flags.includes('bad:pedalling'), h2.join('|') + ' ; ' + flags.join());
  need(/choose Cycling under Session details/.test(await page.locator('#results .flags').first().innerText()), 'no pointer to Cycling');
  need(await page.locator('#savebar button.primary').isDisabled(), 'Save is offered though nothing was measured');
  need(!(await state(() => document.querySelector('#cam-front').disabled)), 'the front view stays shut off for a walk');
  await page.locator('label[for="act-stairs"]').click();
  await page.waitForTimeout(300);
  h2 = await page.$$eval('#results h2', (els) => els.map((e) => e.textContent));
  need(h2.includes('No stairs were measured'), h2.join('|'));
  await page.locator('label[for="act-cycle"]').click();
  await page.waitForTimeout(300);
  need((await tilesNow()).some((t) => t.startsWith('Pedalling rate |')), 'back on Cycling, nothing is shown');
});

await step('a walk read as cycling is not measured and says why', async () => {
  await page.getByRole('button', { name: 'Side-view example' }).click();
  await page.waitForSelector('#results .tiles', { timeout: 15000 });
  need((await state(() => window.GaitTracker.state.form.activity)) === 'walk', 'the walking example did not switch back to walking');
  await page.locator('label[for="act-cycle"]').click();
  await page.waitForTimeout(400);
  const h2 = await page.$$eval('#results h2', (els) => els.map((e) => e.textContent)), flags = await flagsNow();
  need(h2.includes('No pedalling was measured') && flags.includes('bad:no_turns'), h2.join('|') + ' ; ' + flags.join());
  need(await page.locator('#savebar button.primary').isDisabled(), 'Save is offered though nothing was measured');
  await shot('7-walk-as-cycling');
  // From the front, cycling is not measured: the view cannot be chosen, and a front example says so.
  await page.getByRole('button', { name: 'Front-view example' }).click();
  await page.waitForSelector('#results .tiles', { timeout: 15000 });
  await page.locator('label[for="act-cycle"]').click();
  await page.waitForTimeout(400);
  need((await flagsNow()).includes('bad:cycle_front'), (await flagsNow()).join());
  await page.locator('label[for="act-walk"]').click();
});

await step('the walking and stairs examples still work after all that', async () => {
  await page.getByRole('button', { name: 'Side-view example' }).click();
  await page.waitForSelector('#results .tiles', { timeout: 15000 });
  let tiles = await tilesNow();
  need(tiles.some((t) => t.startsWith('Cadence |')) && (await page.locator('#results figure.chart').count()) === 4, tiles.join(' ; '));
  await page.getByRole('button', { name: 'Stairs example' }).click();
  await page.waitForFunction(() => { const r = window.GaitTracker.state.result; return r && r.activity === 'stairs'; }, null, { timeout: 15000 });
  tiles = await tilesNow();
  need(tiles.some((t) => t.startsWith('Steps climbed |')) && tiles.some((t) => t.startsWith('Steps descended |')), tiles.join(' ; '));
  need(!(await state(() => document.querySelector('#field-step').hidden)), 'the step height is not asked for on stairs');
});

await step('the filming guide has a Cycling section', async () => {
  await page.locator('nav button, .nav button, [data-tab]').filter({ hasText: 'Filming guide' }).first().click();
  await page.waitForSelector('#guide-cycle');
  const text = await page.locator('#guide-cycle').innerText();
  for (const w of ['Choose Cycling under Session details', 'Only the leg toward the camera is measured', '20 seconds or more', 'Floor marks are not used for cycling', 'have not been checked against a motion laboratory']) need(text.includes(w), 'the guide lacks: ' + w);
  await page.locator('#guide-cycle').scrollIntoViewIfNeeded();
  await page.locator('#guide-cycle').screenshot({ path: `${out}/${tag}-8-guide.png` });
  need(/Cycling is read from the path of the ankle/.test(await page.locator('#guide-trust').innerText()), 'the trust section says nothing about cycling');
  await noSideways('guide');
});

console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall passed, no page errors');
await browser.close();
process.exit(problems.length ? 1 : 0);
