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
  need(/Film from the other side and save that ride too: History then shows the two legs side by side\./.test(s.bar) && /Open history/.test(s.bar), 'the bar does not say how to get the other leg: ' + s.bar);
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

let hbook;
await step('both legs on the bike: the two rides of the last visit, side by side', async () => {
  const sec = page.locator('#h-sides');
  need(await sec.count() === 1, 'no section for the visit filmed from each side');
  const heads = await page.$$eval('#history-body > section > h2', (els) => els.map((e) => e.textContent));
  need(heads.join('|') === 'Progress|Both legs on the bike|One measure over time|Sessions for EXAMPLE', heads.join('|'));
  const lede = await sec.locator('p.lede').innerText();
  need(/this patient was filmed on the bike from each side/.test(lede) && /the prosthetic \(left\) leg at 7\d turns a minute, the intact \(right\) leg at 7\d\.$/.test(lede), lede);
  need(await sec.locator('p.callout').count() === 0, 'two rides at the same rate are called unlike');
  need(await sec.locator('#h-pair').count() === 0, 'a choice of visit is offered where one visit has both legs');
  const charts = await sec.locator('figure.chart h3').allInnerTexts();
  need(charts.join('|') === 'Side-to-side differences on the bike|Knee bend, both legs|Hip bend, both legs|Ankle, both legs', charts.join('|'));
  // The differences, in degrees and as the two numbers shown give them.
  const fig = sec.locator('figure.chart').first();
  need(/How many degrees larger each measure is on one side\./.test(await fig.locator('.chart-sub').innerText()) && /Each side comes from its own ride\./.test(await fig.locator('.chart-sub').innerText()), await fig.locator('.chart-sub').innerText());
  const marks = await fig.locator('svg text').evaluateAll((els) => els.map((e) => e.textContent));
  need(marks.some((t) => /^[+−]\d+°$/.test(t)) && !marks.some((t) => /%/.test(t)), 'the chart is not in degrees: ' + marks.join(' '));
  await fig.locator('.table-toggle').click();
  const rows = await fig.locator('table tbody tr').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((td) => td.textContent)));
  await fig.locator('.table-toggle').click();
  const kept = await state(() => { const x = window.GaitTracker.state.data.sessions.filter((q) => q.activity === 'cycle'); return { l: x[2].m, r: x[3].m, dl: x[2].date, dr: x[3].date }; });
  need(kept.dl === kept.dr, 'the two rides are not of one visit');
  const keys = ['cyKneeTop', 'cyKneeBottom', 'cyKneeRange', 'cyHipRange', 'cyAnkleRange'];
  need(rows.length === 5 && rows.map((r) => r[0]).join('|') === 'Knee bend at its most|Knee bend at its least|Knee bend range|Hip range|Ankle movement', rows.map((r) => r[0]).join('|'));
  rows.forEach((r, i) => {
    const a = Math.round(kept.l[keys[i] + 'L']), b = Math.round(kept.r[keys[i] + 'R']), d = a - b;
    need(r[1] === a + '°' && r[2] === b + '°', r[0] + ': ' + r[1] + ' and ' + r[2] + ', saved ' + a + ' and ' + b);
    need(r[3] === (d === 0 ? 'The same on both sides.' : Math.abs(d) + '° larger on the ' + (d > 0 ? 'prosthetic (left)' : 'intact (right)') + ' side.'), r[0] + ': ' + r[3] + ' for ' + a + ' and ' + b);
  });
  // The prosthetic foot's ankle does not move in the example and the other one does: the largest difference by far.
  need(/^1\d° larger on the intact \(right\) side\.$/.test(rows[4][3]) && rows.slice(0, 4).every((r) => !/\d\d°/.test(r[3])), rows.map((r) => r[3]).join(' | '));
  console.log('     ' + rows.map((r) => r[0] + ' ' + r[1] + ' / ' + r[2]).join(' ; '));
  // Each curve chart: a line for each leg, named with its turns and no peak, since the peaks stand in the table above.
  for (let i = 1; i <= 3; i++) {
    const c = sec.locator('figure.chart').nth(i);
    need((await c.locator('svg path[fill="none"]').count()) === 2, charts[i] + ': lines ' + await c.locator('svg path[fill="none"]').count());
    const legend = (await c.locator('.legend').innerText()).replace(/\n/g, ' | ');
    need(/^Prosthetic leg \(\d+ turns\) \| Intact leg \(\d+ turns\)$/.test(legend), charts[i] + ': ' + legend);
  }
  need(/sets two rides next to each other and not two legs in the same turn of the pedals/.test(await sec.locator('p.note').last().innerText()), 'no note on what is compared');
  await sec.screenshot({ path: `${out}/${tag}-5b-sides.png` });
  await noSideways('history with both legs');
});

await step('which rides are set side by side: the newest of each leg, a sound one before a poor one, and a choice of visit', async () => {
  const made = await state(() => {
    const S = window.GaitTracker.state, rides = S.data.sessions.filter((q) => q.patient === 'EXAMPLE' && q.activity === 'cycle');
    const copy = (src, o) => { const x = JSON.parse(JSON.stringify(src)); x.id = 't' + Math.random().toString(36).slice(2); Object.assign(x, o.top || {}); Object.assign(x.m, o.m || {}); if (o.q) x.q.level = o.q; return x; };
    const Lr = rides[2], Rr = rides[3], out = [];
    // ONE: a ride of one leg alone.
    out.push(copy(Lr, { top: { patient: 'ONE', date: '2026-05-04', savedAt: '2026-05-04T10:00:00.000Z' } }));
    // TWO: two visits filmed from each side, at rates far apart at the later one.
    for (const [date, rl, rr] of [['2026-03-02', 70, 71], ['2026-06-01', 80, 60]]) {
      out.push(copy(Lr, { top: { patient: 'TWO', date, savedAt: date + 'T10:00:00.000Z' }, m: { cyCadence: rl } }), copy(Rr, { top: { patient: 'TWO', date, savedAt: date + 'T10:05:00.000Z' }, m: { cyCadence: rr } }));
    }
    // PICK: on one day, an early ride of the left leg, a later one, a still later one with poor tracking; and one of the right.
    out.push(copy(Lr, { top: { patient: 'PICK', date: '2026-04-06', savedAt: '2026-04-06T09:00:00.000Z' }, m: { cyKneeTopL: 100 } }),
      copy(Lr, { top: { patient: 'PICK', date: '2026-04-06', savedAt: '2026-04-06T09:10:00.000Z' }, m: { cyKneeTopL: 110 } }),
      copy(Lr, { top: { patient: 'PICK', date: '2026-04-06', savedAt: '2026-04-06T09:20:00.000Z' }, m: { cyKneeTopL: 90 }, q: 'bad' }),
      copy(Rr, { top: { patient: 'PICK', date: '2026-04-06', savedAt: '2026-04-06T09:30:00.000Z' }, m: { cyKneeTopR: 104 } }));
    // RIGHT: the prosthesis on the right. PLAIN: no prosthesis.
    out.push(copy(Lr, { top: { patient: 'RIGHT', side: 'right', date: '2026-04-07', savedAt: '2026-04-07T09:00:00.000Z' }, m: { cyKneeTopL: 120, cyCadence: 70 } }), copy(Rr, { top: { patient: 'RIGHT', side: 'right', date: '2026-04-07', savedAt: '2026-04-07T09:05:00.000Z' }, m: { cyKneeTopR: 112, cyCadence: 72 } }));
    out.push(copy(Lr, { top: { patient: 'PLAIN', side: 'none', date: '2026-04-08', savedAt: '2026-04-08T09:00:00.000Z' }, m: { cyKneeTopL: 120, cyCadence: 70 } }), copy(Rr, { top: { patient: 'PLAIN', side: 'none', date: '2026-04-08', savedAt: '2026-04-08T09:05:00.000Z' }, m: { cyKneeTopR: 112, cyCadence: 72 } }));
    S.data.sessions.push(...out);
    return out.length;
  });
  need(made === 13, 'sessions made: ' + made);
  const open = async (code) => { await page.getByRole('button', { name: 'Filming guide' }).click(); await page.getByRole('button', { name: 'History', exact: true }).click(); await page.selectOption('#h-patient', code); await page.waitForTimeout(150); };
  const first = async () => { const fig = page.locator('#h-sides figure.chart').first(); await fig.locator('.table-toggle').click(); const r = await fig.locator('table tbody tr').first().evaluate((tr) => [...tr.children].map((td) => td.textContent)); const h = await fig.locator('table thead th').allInnerTexts(); await fig.locator('.table-toggle').click(); return { r, h }; };
  await open('ONE');
  need((await page.locator('#h-sides').count()) === 0, 'one leg alone is shown as both legs');
  await open('TWO');
  const picks = await page.$$eval('#h-pair option', (els) => els.map((e) => [e.value, e.selected]));
  need(picks.length === 2 && picks[0][0] === '2026-06-01' && picks[0][1] === true && picks[1][0] === '2026-03-02', 'the visits offered: ' + JSON.stringify(picks));
  let lede = await page.locator('#h-sides p.lede').innerText();
  need(/^On 1 Jun 2026 /.test(lede) && /at 80 turns a minute, the intact \(right\) leg at 60\.$/.test(lede), lede);
  const call = await page.locator('#h-sides p.callout').innerText();
  need(/^The two rides were at different rates: 80 and 60 turns a minute\./.test(call) && /ride at the same resistance and about the same rate for both/.test(call), call);
  await page.selectOption('#h-pair', '2026-03-02');
  await page.waitForTimeout(150);
  lede = await page.locator('#h-sides p.lede').innerText();
  need(/^On 2 Mar 2026 /.test(lede) && /at 70 turns a minute, the intact \(right\) leg at 71\.$/.test(lede), lede);
  need((await page.locator('#h-sides p.callout').count()) === 0, 'rides at 70 and 71 turns a minute are called unlike');
  need((await page.$eval('#h-pair', (e) => e.value)) === '2026-03-02', 'the choice of visit did not hold');
  await open('PICK');
  let t = await first();
  need(t.r[1] === '110°' && t.r[2] === '104°' && t.r[3] === '6° larger on the prosthetic (left) side.', 'the left leg should come from its newest sound ride: ' + t.r.join(' | '));
  await open('RIGHT');
  t = await first(); lede = await page.locator('#h-sides p.lede').innerText();
  need(/the prosthetic \(right\) leg at 72 turns a minute, the intact \(left\) leg at 70\.$/.test(lede), lede);
  need(t.h.join('|') === 'Measure|Prosthetic|Intact|Difference' && t.r[1] === '112°' && t.r[2] === '120°' && t.r[3] === '8° larger on the intact (left) side.', t.h.join('|') + ' : ' + t.r.join(' | '));
  await open('PLAIN');
  t = await first(); lede = await page.locator('#h-sides p.lede').innerText();
  need(/the left leg at 70 turns a minute, the right leg at 72\.$/.test(lede), lede);
  need(t.h.join('|') === 'Measure|Left|Right|Difference' && t.r[1] === '120°' && t.r[2] === '112°' && t.r[3] === '8° larger on the left side.', t.h.join('|') + ' : ' + t.r.join(' | '));
  need(/^Left leg \(\d+ turns\) \| Right leg \(\d+ turns\)$/.test((await page.locator('#h-sides figure.chart').nth(1).locator('.legend').innerText()).replace(/\n/g, ' | ')), 'the legs are not named left and right');
  // Leave the page as it was: the test patients go, EXAMPLE is shown again.
  await state(() => { const S = window.GaitTracker.state; S.data.sessions = S.data.sessions.filter((q) => q.patient === 'EXAMPLE'); });
  await page.getByRole('button', { name: 'Filming guide' }).click(); await page.getByRole('button', { name: 'History', exact: true }).click();
  need((await page.$eval('#h-patient', (e) => e.value)) === 'EXAMPLE' && (await page.locator('#h-sides').count()) === 1, 'EXAMPLE is not shown again');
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
  hbook = f;
  // Both legs on the bike: on the report as on the page, and as numbers on a sheet of its own.
  need(book.sheets.join() === 'Progress,Sessions,Both legs on the bike', book.sheets.join());
  const kept = await state(() => { const x = window.GaitTracker.state.data.sessions.filter((q) => q.activity === 'cycle'); return { l: x[2].m, r: x[3].m, tl: x[2].cycle.turns, tr: x[3].cycle.turns, cl: x[2].curves, cr: x[3].curves }; });
  const sides = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${f}')
sh = wb['Both legs on the bike']
rows = [[c.value for c in r] for r in sh.iter_rows(min_row=1, max_row=sh.max_row)]
texts = [str(c.value) for row in wb['Progress'].iter_rows() for c in row if c.value is not None]
print(json.dumps({'rows': rows, 'texts': texts}, default=str))
`);
  const R = sides.rows, find = (label) => R.find((r) => r[0] === label);
  need(R[0].slice(0, 5).join('|') === 'Measure|Prosthetic leg (left)|Intact leg (right)|Difference: prosthetic leg (left) minus intact leg (right)|Unit', R[0].join('|'));
  for (const [label, key, whole] of [['Pedalling rate of the ride', 'cyCadence', true], ['Knee bend at its most', 'cyKneeTop'], ['Knee bend at its least', 'cyKneeBottom'], ['Knee bend range', 'cyKneeRange'], ['Hip bend at its most', 'cyHipMost'], ['Hip bend at its least', 'cyHipLeast'], ['Hip range', 'cyHipRange'], ['Ankle movement', 'cyAnkleRange'], ['Trunk forward lean during the ride', 'cyLean', true]]) {
    const r = find(label), n = R.indexOf(r) + 1;
    need(r && r[1] === kept.l[key + (whole ? '' : 'L')] && r[2] === kept.r[key + (whole ? '' : 'R')], label + ': ' + JSON.stringify(r && r.slice(0, 3)));
    need(r[3] === '=B' + n + '-C' + n, label + ': the difference is not worked out by a formula: ' + r[3]);
  }
  const turns = find('Whole turns of the pedals measured');
  need(turns && turns[1] === kept.tl && turns[2] === kept.tr && turns[3] === null, 'turns: ' + JSON.stringify(turns));
  const h = R.findIndex((r) => r[0] === 'Share of the turn (%)');
  need(h > 0 && R[h].slice(1, 7).join('|') === 'Knee bend, prosthetic leg (left) (°)|Knee bend, intact leg (right) (°)|Hip bend, prosthetic leg (left) (°)|Hip bend, intact leg (right) (°)|Ankle, shin to foot, prosthetic leg (left) (°)|Ankle, shin to foot, intact leg (right) (°)', (R[h] || []).join('|'));
  const curve = R.slice(h + 1, h + 102);
  need(curve.length === 101 && curve[0][0] === 0 && curve[100][0] === 100 && curve.every((r, k) => r[1] === kept.cl.kneeCyL[k] && r[2] === kept.cr.kneeCyR[k] && r[5] === kept.cl.ankleCyL[k] && r[6] === kept.cr.ankleCyR[k]), 'the curves on the sheet are not the saved ones');
  const T = sides.texts.join(' \n ');
  for (const w of ['Both legs on the bike', 'this patient was filmed on the bike from each side', 'Side-to-side differences on the bike', 'Knee bend, both legs', 'Hip bend, both legs', 'Ankle, both legs', 'The other sheets in this workbook', 'each measure for each leg with the difference worked out by a formula']) need(T.includes(w), 'the report lacks: ' + w);
  need(res.notes.sheets.Progress[2] >= 4 + 10, 'pictures on the report: ' + res.notes.sheets.Progress[2]);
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
  // The history workbook: the differences between the legs come out as the first leg less the second.
  if (hbook) {
    execFileSync(soffice, ['--headless', '--convert-to', 'xlsx:Calc MS Excel 2007 XML', '--outdir', dir, hbook], { stdio: 'ignore', timeout: 120000, env: Object.assign({}, process.env, { HOME: OUT }) });
    const h = py(`
import openpyxl, json
wb = openpyxl.load_workbook('${path.join(dir, path.basename(hbook))}', data_only=True)
bad = [sh.title + '!' + c.coordinate + ' ' + c.value for sh in wb for row in sh.iter_rows() for c in row if isinstance(c.value, str) and c.value.startswith('#')]
rows = [[c.value for c in r[:4]] for r in wb['Both legs on the bike'].iter_rows(min_row=2, max_row=11)]
print(json.dumps({'bad': bad[:10], 'rows': rows}))
`);
    need(h.bad.length === 0, 'error cells in the history workbook: ' + h.bad.join(', '));
    const diffs = h.rows.filter((x) => typeof x[3] === 'number');
    need(diffs.length === 9 && diffs.every((x) => Math.abs(x[3] - (x[1] - x[2])) < 1e-6), 'the differences between the legs: ' + JSON.stringify(h.rows));
  }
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
