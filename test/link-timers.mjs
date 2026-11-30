// The phone's patience, with the waits shortened: giving up on a computer that never answers,
// resting after the computer closes its camera, and Try again from both.
import { createRequire } from 'node:module';
import { startServer } from './server.mjs';
const require = createRequire('/opt/npm-tools/node_modules/');
const vendor = createRequire('/home/claude/gait/vendor/node_modules/');
const { chromium } = require('playwright');
const { PeerServer } = vendor('peer');
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };

const { srv, port } = await startServer(0);
const signalPort = port + 1;
PeerServer({ host: '127.0.0.1', port: signalPort, path: '/' });
await new Promise((r) => setTimeout(r, 400));
const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
async function context(viewport, mobile) {
  const ctx = await browser.newContext({ viewport, hasTouch: !!mobile, isMobile: !!mobile });
  await ctx.addInitScript((cfg) => { window.GAIT_TRACKER_CONFIG = cfg; }, { signal: { host: '127.0.0.1', port: signalPort, path: '/', secure: false }, iceServers: [], linkTimes: { retry: 1000, giveUp: 9000, standby: 7000 }, libBases: ['http://127.0.0.1:1/none'], modelUrls: ['http://127.0.0.1:1/none'] });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  return page;
}
const APP = 'http://127.0.0.1:' + port + '/dist/gait-tracker.html';
const pillHas = (page, re, ms) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#p-state').textContent), re.source, { timeout: ms || 20000 });

try {
  /* a phone holding a code no computer answers to */
  const lone = await context({ width: 390, height: 844 }, true);
  await lone.goto(APP + '#cam=gt-aaaaaaaaaaaa.AAAAAAAAAAAAAAAAAAAAAA');
  await lone.getByRole('button', { name: 'Start the camera' }).click();
  await pillHas(lone, /not answering yet/);
  check('a phone with no computer says it is still looking', true, await lone.locator('#p-state').textContent());
  await pillHas(lone, /did not answer/, 30000);
  check('it gives up after a while and offers Try again', await lone.locator('#p-again').isVisible(), await lone.locator('#p-state').textContent());
  await lone.getByRole('button', { name: 'Try again' }).click();
  await pillHas(lone, /Looking for the computer|not answering yet/);
  check('Try again starts looking again', !(await lone.locator('#p-again').isVisible()));
  await lone.close();

  /* a paired phone rests after the computer closes its camera, then lets go */
  const station = await context({ width: 1280, height: 900 });
  const phone = await context({ width: 390, height: 844 }, true);
  await station.goto(APP);
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await station.waitForFunction(() => /Waiting for the phone/.test(document.querySelector('#pair-status').textContent));
  await phone.goto(await station.evaluate(() => window.GaitTracker.cam.pair.url));
  await phone.getByRole('button', { name: 'Start the camera' }).click();
  await pillHas(phone, /Sending the picture/, 30000);
  await station.getByRole('button', { name: 'Close camera' }).click();
  await pillHas(phone, /camera is off\. It comes back on/);
  await pillHas(phone, /did not answer/, 30000);
  check('a resting phone lets go of the line after its long wait', await phone.locator('#p-again').isVisible(), await phone.locator('#p-state').textContent());
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await station.waitForFunction(() => /Waiting for the phone/.test(document.querySelector('#pair-status').textContent));
  await station.waitForTimeout(2500);
  check('by then the computer cannot call it back by itself', /Waiting for the phone/.test(await station.locator('#pair-status').textContent()));
  await phone.getByRole('button', { name: 'Try again' }).click();
  await pillHas(phone, /Sending the picture/, 30000);
  check('Try again on the phone reconnects it', true, await phone.locator('#p-state').textContent());
} catch (e) {
  problems.push('test stopped: ' + e.message.split('\n')[0]);
  console.log('FAIL test stopped -> ' + e.message.split('\n').slice(0, 4).join(' | '));
}
console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall link timer checks passed');
await browser.close();
srv.close();
process.exit(problems.length ? 1 : 0);
