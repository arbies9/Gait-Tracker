// Stairs on the built page, in headless Chrome: the two examples, a walker whose legs the camera
// cannot follow (as behind a railing), saving, History, the Excel file and the filming guide.
// Usage: node test/stairs-ui.mjs [mobile|desktop] [light|dark]
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');

const device = process.argv[2] || 'mobile', scheme = process.argv[3] || 'light';
const vp = device === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 900 };
const out = '/home/claude/gait/test/shots', OUT = '/tmp/stairs-ui-' + device;
fs.mkdirSync(out, { recursive: true }); fs.rmSync(OUT, { recursive: true, force: true }); fs.mkdirSync(OUT, { recursive: true });
const tag = 'stairs-' + device + '-' + scheme;
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: device === 'mobile' ? 2 : 1, colorScheme: scheme, hasTouch: device === 'mobile', acceptDownloads: true });
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text().slice(0, 300)); });
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
const shot = async (name, opts) => { await page.screenshot(Object.assign({ path: `${out}/${tag}-${name}.png` }, opts || {})); };
const step = async (name, fn) => { try { await fn(); console.log('ok   ' + name); } catch (e) { problems.push(name + ': ' + e.message.split('\n')[0]); console.log('FAIL ' + name + ' -> ' + e.message.split('\n')[0]); } };
const need = (cond, what) => { if (!cond) throw new Error(what || 'not so'); };
const state = (fn, arg) => page.evaluate(fn, arg);
const tilesNow = () => page.$$eval('#results .tile', (els) => els.map((e) => e.innerText.replace(/\n/g, ' | ')));
const headings = () => page.$$eval('#results h2', (els) => els.map((e) => e.textContent));
const chartsNow = () => page.$$eval('#results figure.chart h3', (els) => els.map((e) => e.textContent));
const flagsNow = () => state(() => window.GaitTracker.state.result.quality.flags.map((f) => f.level + ':' + f.code));
const grab = async (click) => { const [d] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), click()]); const f = path.join(OUT, d.suggestedFilename()); await d.saveAs(f); return f; };
const py = (code) => JSON.parse(execFileSync('python3', ['-c', code], { maxBuffer: 1 << 26 }).toString());
const xcheck = (f) => { try { return JSON.parse(execFileSync('python3', ['test/xlsx_check.py', f]).toString()); } catch (e) { return JSON.parse(e.stdout.toString()); } };
const noSideways = async (where) => { const o = await state(() => ({ w: document.documentElement.scrollWidth, v: window.innerWidth })); need(o.w <= o.v + 1, where + ': the page is wider than the screen (' + o.w + ' against ' + o.v + ')'); };
const tab = (name) => page.locator('nav button, .nav button, [data-tab]').filter({ hasText: name }).first().click();
const stairsReady = () => page.waitForFunction(() => { const r = window.GaitTracker.state.result; return r && r.activity === 'stairs'; }, null, { timeout: 20000 });

await page.goto('file:///home/claude/gait/dist/gait-tracker.html');
await page.waitForSelector('#actions button');

await step('the side example: both ways, every measure', async () => {
  await page.getByRole('button', { name: 'Stairs example' }).click();
  await stairsReady();
  need((await headings()).join('|') === 'Tracking check|On the stairs|Going up|Coming down', (await headings()).join('|'));
  const tiles = await tilesNow();
  for (const k of ['Steps climbed | 8', 'Steps descended | 8', 'Stepping pattern | Alternating', 'Both feet down', 'Trunk forward lean']) need(tiles.some((t) => t.startsWith(k)), 'no tile ' + k + ': ' + tiles.join(' ; '));
  need(tiles.filter((t) => /^(Climbing speed|Speed of descent) \| 0\.2\dm\/s/.test(t)).length === 2, 'the speeds from the step height: ' + tiles.filter((t) => /speed/i.test(t)).join(' ; '));
  need((await chartsNow()).join('|') === 'Foot contact timeline|Height of the trunk through the recording|Side-to-side differences, going up|Knee bend, going up|Hip angle, going up|Side-to-side differences, coming down|Knee bend, coming down|Hip angle, coming down', (await chartsNow()).join('|'));
  const r = await state(() => { const st = window.GaitTracker.state.result.stairs; return { up: [st.up.source, st.up.steps, st.up.trunkSteps, st.up.rises.length], down: [st.down.source, st.down.steps, st.down.trunkSteps, st.down.rises.length], form: window.GaitTracker.state.form }; });
  need(r.up.join() === 'feet,8,8,8' && r.down.join() === 'feet,8,8,8', JSON.stringify(r));
  need(r.form.activity === 'stairs' && r.form.stepCm === '17' && !(await state(() => document.querySelector('#field-step').hidden)), 'the form did not follow the example');
  need(!(await flagsNow()).some((f) => /^(warn|bad)/.test(f)), (await flagsNow()).join());
  need(/A bar under a foot means it was measured as standing on a step or the floor/.test(await page.locator('#keyline').innerText()), 'the key under the picture: ' + (await page.locator('#keyline').innerText()).replace(/\n/g, ' | '));
  // The trunk's own count is drawn: a mark for every step, sixteen in all.
  const fig = page.locator('#results figure.chart').nth(1);
  need((await fig.locator('svg line[stroke-width="3"]').count()) === 16, 'marks on the trunk chart: ' + await fig.locator('svg line[stroke-width="3"]').count());
  need(/8 going up, 8 coming down/.test(await fig.locator('.chart-sub').innerText()), await fig.locator('.chart-sub').innerText());
  await fig.locator('.table-toggle').click();
  need((await fig.locator('.tbl-wrap tbody tr').count()) === 16, 'rows in the table of steps');
  await fig.locator('.table-toggle').click();
  await fig.screenshot({ path: `${out}/${tag}-1-trunk.png` });
  await page.waitForTimeout(600);
  await shot('1-side-full', { fullPage: true });
  await noSideways('stairs results');
});

let sideBook;
await step('its Excel file: the report, then the numbers behind it', async () => {
  await page.fill('#f-patient', 'P-014');
  sideBook = await grab(() => page.click('#excel'));
  const res = xcheck(sideBook);
  need(res.problems.length === 0, res.problems.join(' || '));
  const names = Object.keys(res.notes.sheets || {});
  need(names.join() === 'Report,Numbers,Foot contacts,Trunk height,Step-cycle curves,Joint angles,Joint positions', names.join());
  const shown = await state(() => { const r = window.GaitTracker.state.result, st = r.stairs; return { up: { steps: st.up.steps, pace: st.up.pace, stepL: st.up.stepTime.L, kneeL: st.up.knee.L.peak, rises: st.up.rises, tpace: st.up.trunkPace }, down: { steps: st.down.steps, rises: st.down.rises }, trace: r.traces.trunk.t.length, legM: r.scale.legM }; });
  const book = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${sideBook}')
num = {}
for r in wb['Numbers'].iter_rows(min_row=2):
    if r[0].value: num[r[0].value] = [r[2].value, r[3].value, r[4].value, r[5].value]
tr = [[c.value for c in r] for r in wb['Trunk height'].iter_rows(min_row=2) if isinstance(r[0].value, (int, float)) or isinstance(r[3].value, (int, float))]
head = [c.value for c in wb['Trunk height'][1]]
texts = [str(c.value) for row in wb['Report'].iter_rows() for c in row if c.value is not None]
print(json.dumps({'num': num, 'tr': tr, 'head': head, 'texts': texts}, default=str))
`);
  const n = book.num;
  need(n['Going up: steps climbed'][3] === shown.up.steps && n['Going up: pace'][3] === shown.up.pace && n['Going up: steps, counted from the rise of the trunk'][3] === 8 && n['Going up: pace, from the rise of the trunk'][3] === shown.up.tpace, 'steps and pace differ from the page');
  need(n['Going up: step time'][0] === shown.up.stepL && n['Going up: peak knee bend'][0] === shown.up.kneeL, 'the leg numbers differ from the page');
  need(/^The feet, and the trunk/.test(n['Read from, going up'][0]) && /^The feet, and the trunk/.test(n['Read from, coming down'][0]), JSON.stringify(n['Read from, going up']));
  const steps = book.tr.filter((r) => typeof r[3] === 'number');
  need(steps.length === 16 && steps.slice(0, 8).every((r, i) => Math.abs(r[4] - shown.up.rises[i]) < 1e-9 && r[5] === 'going up') && steps.slice(8).every((r, i) => Math.abs(r[4] - shown.down.rises[i]) < 1e-9 && r[5] === 'coming down'), 'the steps on the Trunk height sheet differ from the page');
  need(steps[1][6] === '=E3-E2' && steps[0][6] === null && steps[8][6] === null, 'the time since the step before is not a formula, or runs across the two ways: ' + JSON.stringify([steps[0][6], steps[1][6], steps[8][6]]));
  need(book.tr.filter((r) => typeof r[0] === 'number').length === shown.trace && /\(cm\)$/.test(book.head[1]), 'the trace on the sheet: ' + book.head[1]);
  const t = book.texts.join(' \n ');
  for (const w of ['Stairs analysis from video, for prosthetics follow-up', 'Height of the trunk through the recording', 'The steps are counted a second time without the feet.', 'The height of the trunk through the recording, and each step counted from it']) need(t.includes(w), 'the report lacks: ' + w);
  need(res.notes.sheets.Report[2] === 11, 'pictures on the report: ' + res.notes.sheets.Report[2] + ' (eight charts and three meters expected)');
});

await step('the workbook recalculates without an error', async () => {
  const soffice = fs.existsSync('/usr/bin/soffice') ? '/usr/bin/soffice' : null;
  if (!soffice) { console.log('     (no LibreOffice here: skipped)'); return; }
  const dir = path.join(OUT, 'lo'); fs.mkdirSync(dir, { recursive: true });
  execFileSync(soffice, ['--headless', '--convert-to', 'xlsx:Calc MS Excel 2007 XML', '--outdir', dir, sideBook], { stdio: 'ignore', timeout: 120000, env: Object.assign({}, process.env, { HOME: OUT }) });
  const made = path.join(dir, path.basename(sideBook));
  const r = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${made}', data_only=True)
bad = [sh.title + '!' + c.coordinate + ' ' + c.value for sh in wb for row in sh.iter_rows() for c in row if isinstance(c.value, str) and c.value.startswith('#')]
gaps = [r[6].value for r in wb['Trunk height'].iter_rows(min_row=2) if isinstance(r[6].value, (int, float))]
print(json.dumps({'bad': bad[:10], 'gaps': gaps}))
`);
  need(r.bad.length === 0, 'error cells: ' + r.bad.join(', '));
  need(r.gaps.length === 14 && r.gaps.every((g) => g > 0.4 && g < 1.2), 'times between steps: ' + r.gaps.map((g) => g.toFixed(2)).join(' '));
});

await step('the height of a step: taken away, the speed goes; put back, it returns', async () => {
  await page.locator('#f-step').fill(''); await page.locator('#f-step').blur();
  await page.waitForTimeout(300);
  let tiles = await tilesNow();
  need(tiles.filter((t) => /^(Climbing speed|Speed of descent) \| – \| enter the height of one step/.test(t)).length === 2, tiles.filter((t) => /speed/i.test(t)).join(' ; '));
  await page.locator('#f-step').fill('20'); await page.locator('#f-step').blur();
  await page.waitForTimeout(300);
  tiles = await tilesNow();
  need(tiles.filter((t) => /^(Climbing speed|Speed of descent) \| 0\.2\dm\/s/.test(t)).length === 2, tiles.filter((t) => /speed/i.test(t)).join(' ; '));
  await page.locator('#f-step').fill('17'); await page.locator('#f-step').blur();
});

await step('from the foot of the stairs: the steps, and the balance', async () => {
  await page.getByRole('button', { name: 'Stairs, from the foot' }).click();
  await stairsReady();
  await page.waitForFunction(() => window.GaitTracker.state.result.view === 'front', null, { timeout: 10000 });
  need((await headings()).join('|') === 'Tracking check|On the stairs|Going up|Coming down|Balance on the stairs', (await headings()).join('|'));
  const tiles = await tilesNow();
  for (const k of ['Steps climbed | 8', 'Steps descended | 8', 'Trunk sway', 'Pelvic tilt', 'Width between the feet', 'Prosthetic knee', 'Intact knee']) need(tiles.some((t) => t.startsWith(k)), 'no tile ' + k);
  need((await chartsNow()).join('|') === 'Foot contact timeline|Height of the trunk through the recording|Trunk lean, side to side', (await chartsNow()).join('|'));
  need(/From the foot of the stairs/.test(await page.locator('#cam-front + label').innerText()), 'the camera view is not named for stairs');
  await shot('2-foot-full', { fullPage: true });
  await noSideways('stairs from the foot');
});

await step('legs the camera cannot follow: the steps and the pace from the trunk, and nothing for either leg', async () => {
  // A simulated walker with the tracking a railing leaves: one leg drawn on the other for stretches, and the model unsure of both.
  const known = await state(() => {
    const GT = window.GaitTracker, S = GT.state, sim = window.GaitSynth.simulateStairs({ view: 'side', way: 'both', steps: 8, noisePx: 1.5, seed: 7, cycleTime: 1.6 });
    let seed = 12345; const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const LEGS = { L: [25, 27, 29, 31], R: [26, 28, 30, 32] };
    let left = 0, lost = null;
    for (const f of sim.frames) for (const p of f.poses) {
      if (left <= 0) { lost = rnd() < 0.5 ? (rnd() < 0.5 ? 'L' : 'R') : null; left = Math.round((0.15 + 0.5 * rnd()) * 30); }
      left--;
      if (lost) { const from = LEGS[lost === 'L' ? 'R' : 'L'], to = LEGS[lost]; for (let q = 0; q < 4; q++) p[to[q]] = [p[from[q]][0] + 6 * (rnd() - 0.5), p[from[q]][1] + 6 * (rnd() - 0.5), p[to[q]][2]]; }
      for (const j of [25, 26, 27, 28, 29, 30, 31, 32]) p[j][2] = 0.5 + 0.1 * rnd();
    }
    S.capture = { frames: sim.frames, people: null, person: 0, W: sim.width, H: sim.height, duration: sim.frames[sim.frames.length - 1].t, simulated: true, backdrop: sim.scene.lines, cal: { at: null, aspect: sim.width / sim.height, dist: null, up: sim.scene.up } };
    S.source = { kind: 'example', name: 'Legs behind a railing (test)' };
    return { up: sim.truth.up.pace, down: sim.truth.down.pace };
  });
  await page.locator('label[for="cam-side"]').click();             // any change on the form measures what is on the stage
  await page.waitForFunction(() => { const r = window.GaitTracker.state.result; return r && r.stairs && r.stairs.up && r.stairs.up.source === 'trunk'; }, null, { timeout: 20000 });
  const tiles = await tilesNow();
  console.log('     tiles: ' + tiles.join('  ;  '));
  need(tiles.length === 8 && tiles.map((t) => t.split(' | ')[0]).join('|') === 'Steps climbed|Pace|Climbing speed|Trunk forward lean|Steps descended|Pace|Speed of descent|Trunk forward lean', tiles.map((t) => t.split(' | ')[0]).join('|'));
  need(tiles[0].startsWith('Steps climbed | 8') && tiles[4].startsWith('Steps descended | 8'), tiles[0] + ' ; ' + tiles[4]);
  const r = await state(() => { const R = window.GaitTracker.state.result, st = R.stairs; return { up: st.up.pace, down: st.down.pace, foot: R.footfalls, vis: R.quality.legVisibility }; });
  need(Math.abs(r.up - known.up) < 3 && Math.abs(r.down - known.down) < 3, 'pace ' + r.up + ' and ' + r.down + ', known ' + known.up.toFixed(1));
  need(r.foot === null, 'bars under the feet are offered');
  need((await chartsNow()).join('|') === 'Height of the trunk through the recording', (await chartsNow()).join('|'));
  const flags = await flagsNow();
  need(flags.includes('warn:legs_unsure') && !flags.some((f) => /^bad/.test(f)) && !flags.some((f) => /few_steps|far_leg|coarse/.test(f)), flags.join());
  const said = await page.locator('#results .flags').first().innerText();
  need(/Neither leg was in clear view/.test(said) && /railing/.test(said) && /from the foot of the stairs/.test(said), said.slice(0, 200));
  need((await page.locator('#results .verdict strong').first().innerText()) === 'Usable, with cautions', await page.locator('#results .verdict strong').first().innerText());
  const notes = await page.$$eval('#results .section .note', (els) => els.map((e) => e.textContent));
  need(notes.filter((t) => /^Read from the trunk alone/.test(t)).length === 2, notes.join(' || '));
  need(/The steps are read from the way the trunk rises and sinks/.test(await page.locator('#results .section').nth(1).innerText()), 'the section does not say how the steps were read');
  // The key under the picture does not promise bars under the feet: none are drawn, and the legs drawn are not what was measured.
  const key = await page.locator('#keyline').innerText();
  need(/The legs could not be followed in this video, so nothing is measured from the legs drawn here/.test(key) && !/A bar under a foot/.test(key), 'the key under the picture: ' + key.replace(/\n/g, ' | '));
  await page.waitForTimeout(500);
  await shot('3-railing-full', { fullPage: true });
  await noSideways('trunk-only results');
});

await step('that reading saves, lists and exports like any other', async () => {
  await page.getByRole('button', { name: 'Save this session' }).click();
  await page.waitForTimeout(300);
  const s = await state(() => { const x = window.GaitTracker.state.data.sessions; return x[x.length - 1]; });
  need(s && s.activity === 'stairs' && s.stairs.up.by === 'trunk' && s.stairs.up.steps === 8 && s.stairs.up.pattern === null && s.m.stPaceUp > 60 && s.m.stStepTimeUpL === undefined && s.q.level === 'warn' && s.q.flags.includes('legs_unsure'), JSON.stringify(s && { a: s.activity, st: s.stairs, m: s.m, q: s.q }));
  const f = await grab(() => page.click('#excel'));
  const res = xcheck(f);
  need(res.problems.length === 0, res.problems.join(' || '));
  need(Object.keys(res.notes.sheets).join() === 'Report,Numbers,Trunk height,Joint positions', Object.keys(res.notes.sheets).join());
  const book = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${f}')
num = {}
for r in wb['Numbers'].iter_rows(min_row=2):
    if r[0].value: num[r[0].value] = [r[2].value, r[3].value, r[4].value, r[5].value]
print(json.dumps({'keys': list(num.keys()), 'read': num.get('Read from, going up'), 'steps': num.get('Going up: steps climbed'), 'lean': num.get('Going up: trunk forward lean, average')}, default=str))
`);
  need(/^The trunk alone/.test(book.read[0]) && book.steps[3] === 8 && typeof book.lean[3] === 'number', JSON.stringify(book));
  need(!book.keys.some((k) => /step time|time on a step|knee|stepping pattern/i.test(k)), 'the file gives leg numbers: ' + book.keys.filter((k) => /step time|time on a step|knee|pattern/i.test(k)).join(' | '));
  await page.getByRole('button', { name: 'Open history' }).click();
  await page.waitForSelector('#view-history table');
  const row = await page.$$eval('#view-history table tbody tr', (trs) => [...trs[0].children].map((td) => td.textContent));
  need(row[1] === 'Stairs, side' && /^\d\d up, \d\d down$/.test(row[2]) && row[4] === '–' && row[5] === 'With cautions', row.join(' | '));
});

await step('the filming guide warns about railings', async () => {
  await tab('Filming guide');
  const text = await page.locator('#guide-stairs').innerText();
  for (const w of ['Nothing may stand between the camera and the legs', 'Through a railing, even one you can see through', 'film from the foot of the stairs', 'matched a count made by hand']) need(text.includes(w), 'the guide lacks: ' + w);
  need(!/one with a railing you can see through, works from the side/.test(text), 'the guide still says a railing works from the side');
  need(/The steps are also counted from the trunk/.test(await page.locator('#guide-trust').innerText()), 'the trust section says nothing about the trunk');
  await noSideways('guide');
});

console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall passed, no page errors');
await browser.close();
process.exitCode = problems.length ? 1 : 0;
