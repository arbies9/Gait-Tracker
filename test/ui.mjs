// Drive the built page in headless Chrome: example mode, saving, history, guide. Takes screenshots.
// Usage: node test/ui.mjs [mobile|desktop] [light|dark]
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');

const device = process.argv[2] || 'mobile', scheme = process.argv[3] || 'light';
const vp = device === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 900 };
const out = '/home/claude/gait/test/shots';
fs.mkdirSync(out, { recursive: true });
const tag = device + '-' + scheme;
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
const ctx = await browser.newContext({ viewport: vp, deviceScaleFactor: device === 'mobile' ? 2 : 1, colorScheme: scheme, hasTouch: device === 'mobile' });
const page = await ctx.newPage();
const problems = [];
page.on('console', (m) => { if (m.type() === 'error') problems.push('console: ' + m.text().slice(0, 300)); });
page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
const shot = async (name, opts) => { await page.screenshot(Object.assign({ path: `${out}/${tag}-${name}.png` }, opts || {})); };
const step = async (name, fn) => { try { await fn(); console.log('ok   ' + name); } catch (e) { problems.push(name + ': ' + e.message.split('\n')[0]); console.log('FAIL ' + name + ' -> ' + e.message.split('\n')[0]); } };

await page.goto('file:///home/claude/gait/dist/gait-tracker.html');
await step('page loads with the Measure tab', async () => { await page.waitForSelector('#actions button'); await shot('1-empty'); });

await step('side example produces results', async () => {
  await page.getByRole('button', { name: 'Side-view example' }).click();
  await page.waitForSelector('#results .tiles', { timeout: 15000 });
  const tiles = await page.$$eval('#results .tile', (els) => els.map((e) => e.innerText.replace(/\n/g, ' | ')));
  console.log('     tiles: ' + tiles.join('  ;  '));
  const charts = await page.$$eval('#results figure.chart h3', (els) => els.map((e) => e.textContent));
  console.log('     charts: ' + charts.join(', '));
  if (charts.length < 4) throw new Error('expected 4 charts, got ' + charts.length);
  await page.waitForTimeout(2200);
  await shot('2-side-top');
  await shot('2-side-full', { fullPage: true });
});

await step('the slider under the picture moves the replay', async () => {
  // A real click on its track, then the keyboard: each has to pause the replay and move it there.
  const box = await page.locator('#scrub').boundingBox(), max = parseFloat(await page.locator('#scrub').getAttribute('max'));
  await page.mouse.click(box.x + box.width * 0.75, box.y + box.height / 2);
  await page.waitForTimeout(300);
  const a = await page.evaluate(() => ({ clock: parseFloat(document.querySelector('#clock').textContent), play: document.querySelector('#play').textContent }));
  if (!(Math.abs(a.clock - 0.75 * max) < 0.06 * max) || a.play !== 'Play') throw new Error('after a click three quarters along a ' + max + ' s walk: ' + JSON.stringify(a));
  await page.locator('#scrub').focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press('ArrowLeft');
  await page.waitForTimeout(300);
  const b = parseFloat(await page.locator('#clock').textContent());
  if (!(b < a.clock && b > a.clock - 1)) throw new Error('after ten presses of the left arrow: ' + b + ' s, from ' + a.clock + ' s');
  console.log('     a click at three quarters of ' + max + ' s: ' + a.clock + ' s, paused; ten arrow presses back: ' + b + ' s');
});

await step('table view opens', async () => {
  const b = page.locator('figure.chart .table-toggle').first();
  await b.click();
  const rows = await page.locator('figure.chart .tbl-wrap table tbody tr').count();
  if (rows < 4) throw new Error('table rows ' + rows);
  await b.click();
});

await step('tooltip appears on the knee chart', async () => {
  const svg = page.locator('figure.chart svg[aria-label^="Knee bend"]');
  await svg.scrollIntoViewIfNeeded();
  const box = await svg.boundingBox();
  await page.mouse.move(box.x + box.width * 0.72, box.y + box.height * 0.4);
  await page.waitForSelector('figure.chart .tip:not([hidden])', { timeout: 3000 });
  const text = await page.locator('figure.chart .tip:not([hidden])').innerText();
  console.log('     tip: ' + text.replace(/\n/g, ' | '));
  await shot('3-knee-tip');
  await page.mouse.move(2, 2);
});

await step('saving a session', async () => {
  const code = await page.inputValue('#f-patient');
  if (!code) await page.fill('#f-patient', 'P-014');
  await page.getByRole('button', { name: 'Save this session' }).click();
  await page.waitForSelector('#savebar >> text=Saved for');
});

await step('front example produces balance results', async () => {
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole('button', { name: 'Front-view example' }).click();
  await page.waitForSelector('#results .tiles', { timeout: 15000 });
  const tiles = await page.$$eval('#results .tile', (els) => els.map((e) => e.innerText.replace(/\n/g, ' | ')));
  console.log('     tiles: ' + tiles.join('  ;  '));
  await page.waitForTimeout(400);
  await shot('4-front-top');
  await shot('4-front-full', { fullPage: true });
});

await step('history shows the saved session and example history', async () => {
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.waitForSelector('#history-body table');
  await page.evaluate(() => { window.GaitTracker.state.data.sessions = []; });
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await page.getByRole('button', { name: 'History', exact: true }).click();
  await page.getByRole('button', { name: 'Add example history' }).click();
  await page.waitForSelector('#history-body figure.chart svg');
  const n = await page.locator('#history-body table tbody tr').count();
  // Five walks, three sessions on stairs and four on an exercise bike.
  if (n !== 12) throw new Error('expected 12 example sessions, got ' + n);
  const metrics = await page.$$eval('#h-metric option', (o) => o.map((x) => x.textContent));
  console.log('     metrics offered: ' + metrics.length);
  await page.waitForTimeout(300);
  await shot('5-history', { fullPage: true });
  await page.selectOption('#h-metric', 'speedMps');
  await page.waitForTimeout(300);
  await shot('5-history-speed');
});

await step('progress between visits is read correctly', async () => {
  const sum = await page.locator('#history-body .p-sum').innerText();
  const rows = await page.$$eval('#history-body .prow', (els) => els.map((e) => e.querySelector('.p-link').textContent + ' = ' + e.querySelector('.p-vals').innerText.replace(/\s+/g, ' ') + ' = ' + e.querySelector('.p-call b').textContent + ' (' + e.querySelector('.p-call .p-under').textContent + ')'));
  console.log('     ' + sum.replace(/\n/g, ' '));
  for (const r of rows) console.log('     ' + r);
  if (!/^3 better, 0 worse, 4 with no clear change/.test(sum)) throw new Error('summary: ' + sum);
  if (rows.length !== 9) throw new Error('expected 9 measures, got ' + rows.length);
  if (!/Walking speed = 0\.67\s*→\s*to 0\.94 m\/s = Better \(\+0\.27 m\/s\)/.test(rows[0])) throw new Error('speed row: ' + rows[0]);
  await shot('5-progress');
  // Compare the last two visits instead: smaller changes, so fewer calls.
  const dates = await page.$$eval('#h-from option', (o) => o.map((x) => x.value));
  await page.selectOption('#h-from', dates[dates.length - 1]);
  const sum2 = await page.locator('#history-body .p-sum').innerText();
  console.log('     last two visits: ' + sum2.replace(/\n/g, ' '));
  if (!/4 weeks apart/.test(sum2)) throw new Error('second summary: ' + sum2);
  // A measure's name puts it on the chart below.
  await page.locator('#history-body .prow .p-link').filter({ hasText: /^Step time, difference between the legs$/ }).click();
  if (await page.inputValue('#h-metric') !== 'stepTimeDiff') throw new Error('chart did not switch');
  const title = await page.locator('#h-trend figure.chart h3').textContent();
  if (!/Step time, difference between the legs over time/.test(title)) throw new Error('chart title ' + title);
  await page.waitForTimeout(500);
  await shot('5-progress-chart');
  await page.locator('#history-body details.method summary').first().click();
  await shot('5-progress-notes', { fullPage: true });
  // The rules, on made-up numbers.
  const logic = await page.evaluate(() => {
    const P = window.GaitTracker.progress, row = (label) => P.rows.find((r) => r.label.indexOf(label) === 0);
    const call = (label, a, b) => { const r = row(label); return P.readChange(r, r.alts[0], a, b).call; };
    const mk = (date, level, cadence) => ({ id: date + level + cadence, patient: 'T', date, side: 'left', view: 'side', q: { level }, m: { cadence } });
    const visits = P.visitsOf([mk('2026-01-05', 'good', 90), mk('2026-01-05', 'warn', 94), mk('2026-01-05', 'bad', 140), mk('2026-02-02', 'bad', 100)]);
    return {
      speedUp: call('Walking speed', 0.80, 0.90), speedNoise: call('Walking speed', 0.80, 0.84), speedDown: call('Walking speed', 0.90, 0.80),
      evenBetter: call('Step time', -12, 4), evenWorse: call('Step time', 3, -10), evenSame: call('Step time', 8, -6),
      dsDown: call('Double support', 34, 29), neutral: call('Cadence', 90, 99), neutralSame: call('Cadence', 90, 92),
      visits: visits.map((v) => v.date + ':' + P.visitValue(v, (s) => s.m.cadence) + ':' + v.poor),
    };
  });
  console.log('     ' + JSON.stringify(logic));
  const want = { speedUp: 'better', speedNoise: 'same', speedDown: 'worse', evenBetter: 'better', evenWorse: 'worse', evenSame: 'same', dsDown: 'better', neutral: 'higher', neutralSame: 'same' };
  for (const k of Object.keys(want)) if (logic[k] !== want[k]) throw new Error(k + ' gave ' + logic[k]);
  if (logic.visits.join(' ') !== '2026-01-05:92:false 2026-02-02:100:true') throw new Error('visits ' + logic.visits.join(' '));
});

await step('guide renders', async () => {
  await page.getByRole('button', { name: 'Filming guide' }).click();
  await page.waitForSelector('#view-guide .steps');
  await shot('6-guide', { fullPage: true });
});

await step('no horizontal overflow', async () => {
  for (const t of ['analyze', 'history', 'guide']) {
    await page.evaluate((x) => { location.hash = x; }, t);
    await page.waitForTimeout(150);
    const over = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (over > 1) throw new Error(t + ' overflows by ' + over + 'px');
  }
});

console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nno console errors, all steps passed');
await browser.close();
process.exit(problems.length ? 1 : 0);
