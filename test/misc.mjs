// Remaining checks: what happens when the tracking engine cannot be downloaded, exports, restore.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/opt/npm-tools/node_modules/');
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
await page.goto('file:///home/claude/gait/dist/gait-tracker.html');

// 1. No way to reach the download servers (as in this workspace): a clear message, no crash.
await ctx.route(/jsdelivr|unpkg|huggingface|googleapis/, (r) => r.abort());
await page.setInputFiles('#file', '/home/claude/gait/dl/crop/walk_crop.mp4');
await page.waitForFunction(() => { const r = window.GaitTracker.state.result; return r && r.ok === false; }, null, { timeout: 60000 });
console.log('engine blocked ->', await page.locator('#results .lede').first().innerText());
console.log('status ->', await page.locator('#status').innerText());

// 2. A file that is not a video.
fs.writeFileSync('/tmp/not-a-video.mp4', 'hello');
await page.setInputFiles('#file', '/tmp/not-a-video.mp4');
await page.waitForFunction(() => { const r = window.GaitTracker.state.result; return r && r.error === 'video'; }, null, { timeout: 20000 });
console.log('bad file ->', await page.locator('#results .lede').first().innerText());

// 3. Example history, then both downloads, then restore into a clean page.
await page.getByRole('button', { name: 'History', exact: true }).click();
await page.getByRole('button', { name: 'Add example history' }).click();
await page.waitForSelector('#history-body table');
const grab = async (name) => { const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name }).click()]); const p = '/tmp/' + d.suggestedFilename(); await d.saveAs(p); return p; };
const csvPath = await grab('Download as CSV'), jsonPath = await grab('Download backup');
const csv = fs.readFileSync(csvPath, 'utf8').split('\n');
console.log('csv file', csvPath, 'rows', csv.length, '| header starts', csv[0].split(',').slice(0, 9).join(','));
console.log('csv row 1 starts', csv[1].split(',').slice(0, 12).join(','));
const backup = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
console.log('backup sessions', backup.sessions.length, '| keys of first', Object.keys(backup.sessions[0]).join(','));
console.log('backup bytes', fs.statSync(jsonPath).size);
const page2 = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
await page2.goto('file:///home/claude/gait/dist/gait-tracker.html#history');
await page2.waitForSelector('#history-body .emptybox');
await page2.setInputFiles('#history-body input[type=file]', jsonPath);
await page2.waitForSelector('#history-body table');
console.log('restored rows', await page2.locator('#history-body table tbody tr').count());
// 4. Delete needs two presses.
const del = page2.locator('#history-body table tbody tr').first().getByRole('button');
await del.click(); console.log('after first press ->', await del.innerText());
await del.click(); await page2.waitForTimeout(200);
console.log('rows after delete', await page2.locator('#history-body table tbody tr').count());
// 5. Sessions survive a reload.
await page2.reload(); await page2.waitForSelector('#history-body table');
console.log('rows after reload', await page2.locator('#history-body table tbody tr').count());
console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'no page errors');
await browser.close();
