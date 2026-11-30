// A phone as the camera when a pairing service is down, blocked on one device, or gone for
// everybody: two browser windows (the computer and the phone) on the real page, with a PeerJS
// server and two MQTT brokers started here and each window told which of them it can reach.
import { createRequire } from 'node:module';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { startServer } from './server.mjs';
const require = createRequire('/opt/npm-tools/node_modules/');
const vendor = createRequire('/home/claude/gait/vendor/node_modules/');
const { chromium } = require('playwright');
const { PeerServer } = vendor('peer');
const aedes = vendor('aedes');
const { WebSocketServer, createWebSocketStream } = vendor('ws');
const LIB = '/home/claude/gait/vendor/node_modules/@mediapipe/tasks-vision';
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const freePort = () => new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

const { srv, port } = await startServer(0);
const peerPort = await freePort(), mqttPort = await freePort(), mqtt2Port = await freePort(), deadPort = await freePort(), mutePort = await freePort();
const peerSeen = [];
const peerServer = PeerServer({ host: '127.0.0.1', port: peerPort, path: '/' });
peerServer.on('message', (client, m) => { if (m.type !== 'HEARTBEAT') peerSeen.push({ from: client.getId(), type: m.type }); });
function startBroker(p) {
  const broker = aedes(), published = [];
  broker.on('publish', (packet, client) => { if (client) { let t = '?'; try { t = JSON.parse(packet.payload).t; } catch (e) { /* not ours */ } published.push({ topic: packet.topic, type: t }); } });
  const wss = new WebSocketServer({ port: p, host: '127.0.0.1' });
  wss.on('connection', (socket) => broker.handle(createWebSocketStream(socket)));
  return { published };
}
const b1 = startBroker(mqttPort), b2 = startBroker(mqtt2Port);
const mute = net.createServer(() => {}); mute.listen(mutePort, '127.0.0.1');        // takes the connection, never answers
await sleep(400);

// A gate in front of a broker: a way to that broker that can be cut off and put back, like a
// phone that falls asleep or loses its Wi-Fi for a while.
function gate(toPort) {
  const socks = new Set();
  let open = true;
  const g = net.createServer((c) => {
    if (!open) { c.destroy(); return; }
    const u = net.connect(toPort, '127.0.0.1');
    const end = () => { c.destroy(); u.destroy(); socks.delete(c); socks.delete(u); };
    socks.add(c); socks.add(u);
    c.pipe(u); u.pipe(c);
    for (const x of [c, u]) { x.on('error', end); x.on('close', end); }
  });
  return new Promise((res) => g.listen(0, '127.0.0.1', () => res({ port: g.address().port, cut() { open = false; for (const x of [...socks]) x.destroy(); }, mend() { open = true; } })));
}
const way = await gate(mqttPort);
const GATED = { kind: 'mqtt', url: 'ws://127.0.0.1:' + way.port + '/mqtt' };
const PEER = { kind: 'peer', host: '127.0.0.1', port: peerPort, path: '/', secure: false };
const MQTT = { kind: 'mqtt', url: 'ws://127.0.0.1:' + mqttPort + '/mqtt' };
const MQTT2 = { kind: 'mqtt', url: 'ws://127.0.0.1:' + mqtt2Port + '/mqtt' };
const DEAD = { kind: 'peer', host: '127.0.0.1', port: deadPort, path: '/', secure: false };
const MUTE = { kind: 'mqtt', url: 'ws://127.0.0.1:' + mutePort + '/mqtt' };

const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
const open = [];
async function context(mobile, cfg) {
  const ctx = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 }, hasTouch: !!mobile, isMobile: !!mobile });
  open.push(ctx);
  await ctx.addInitScript((c) => { window.GAIT_TRACKER_CONFIG = c; }, Object.assign({ iceServers: [], linkTimes: { retry: 1000, giveUp: 60000, standby: 60000 }, wireTimes: { connect: 3000 } }, cfg));
  // The tracking engine, from files kept here: without it the computer closes the camera again.
  await ctx.route(/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@1\.2\.3\//, (route) => { const file = path.join(LIB, new URL(route.request().url()).pathname.split('@mediapipe/tasks-vision@1.2.3/')[1]); route.fulfill({ status: 200, headers: { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync(file) }); });
  await ctx.route(/huggingface\.co\/litert-community\//, (route) => route.fulfill({ status: 200, headers: { 'content-type': 'application/octet-stream', 'access-control-allow-origin': '*' }, body: fs.readFileSync('/home/claude/gait/dl/models/full_a.task') }));
  await ctx.route(/odml\.pa\.googleapis\.com\//, (route) => route.fulfill({ status: 200, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }, body: '' }));
  const page = await ctx.newPage();
  page.on('pageerror', (e) => problems.push('pageerror: ' + e.message));
  return page;
}
const closeAll = async () => { for (const c of open.splice(0)) await c.close(); peerSeen.length = 0; b1.published.length = 0; b2.published.length = 0; await sleep(300); };
const NEW = 'http://127.0.0.1:' + port + '/dist/gait-tracker.html';
const pillHas = (page, re, ms) => page.waitForFunction((src) => new RegExp(src).test(document.querySelector('#p-state').textContent), re.source, { timeout: ms || 20000 });
const pill = (page) => page.locator('#p-state').textContent();
const pairStatus = (page) => page.locator('#pair-status').textContent();
async function showCode(station, app) {
  await station.goto(app);
  await station.getByRole('button', { name: 'Phone as camera' }).click();
  await station.waitForSelector('#pair .pair-code svg');
  return station.evaluate(() => window.GaitTracker.cam.pair.url);
}
async function scan(phone, url, app) {
  await phone.goto((app || NEW) + url.slice(url.indexOf('#')));
  await phone.getByRole('button', { name: 'Start the camera' }).click();
}
// The picture has arrived when the computer's video element has a size.
const picture = async (station, ms) => {
  try { await station.waitForFunction(() => { const c = window.GaitTracker.cam, v = document.querySelector('#video'); return !!c && !!c.link && c.link.connected && v.videoWidth > 0; }, null, { timeout: ms || 30000 }); return true; } catch (e) { return false; }
};
const services = (page, phone) => page.evaluate((p) => (p ? window.GaitTrackerPhone.services : window.GaitTracker.cam.link.services).map((l) => l.name + (l.kind === 'peer' ? ' (PeerJS)' : '') + ': ' + (l.up ? 'up' : 'down, ' + l.why)).join('; '), !!phone);

try {
  /* ---- what happened: the phone cannot reach the first pairing service, the computer can ---- */
  {
    const station = await context(false, { services: [PEER, MQTT, MQTT2] }), phone = await context(true, { services: [DEAD, MQTT] });
    const url = await showCode(station, NEW);
    await station.waitForFunction(() => /Waiting for the phone/.test(document.querySelector('#pair-status').textContent), null, { timeout: 15000 });
    const t0 = Date.now();
    await scan(phone, url);
    await pillHas(phone, /Sending the picture/, 30000);
    const took = Date.now() - t0;
    check('a phone that cannot reach the first pairing service still becomes the camera', await picture(station), 'sending after ' + took + ' ms; phone: ' + await services(phone, true));
    check('without first waiting for a second attempt', took < 8000, took + ' ms');
    await station.waitForFunction(() => /Phone connected/.test(document.querySelector('#status').textContent), null, { timeout: 60000 });
    check('the computer shows the phone as connected and gets ready to record', await station.getByRole('button', { name: 'Start recording' }).isVisible(), (await station.locator('#status').textContent()).slice(0, 90));
    check('it went by the broker: the PeerJS server never heard from the phone', peerSeen.every((m) => /^gt-/.test(m.from)) && b1.published.some((m) => m.type === 'OFFER') && b1.published.some((m) => m.type === 'ANSWER'), 'PeerJS saw ' + peerSeen.length + ' from the phone ' + peerSeen.filter((m) => /^gp-/.test(m.from)).length + '; broker ' + b1.published.map((m) => m.type).join(' ').slice(0, 80));
    await closeAll();
  }

  /* ---- every service up on both: each message is acted on once ---- */
  {
    const station = await context(false, { services: [PEER, MQTT, MQTT2] }), phone = await context(true, { services: [PEER, MQTT, MQTT2] });
    const url = await showCode(station, NEW);
    await station.waitForFunction(() => window.GaitTracker.cam.link.services.every((l) => l.up), null, { timeout: 15000 });
    await scan(phone, url);
    await pillHas(phone, /Sending the picture/, 30000);
    const ok = await picture(station);
    await sleep(6000);                                     // long enough for a second copy to have broken something
    const offers = peerSeen.filter((m) => /^gp-/.test(m.from) && m.type === 'OFFER').length, answers = peerSeen.filter((m) => /^gt-/.test(m.from) && m.type === 'ANSWER').length;
    check('with every service up, the phone connects once and stays connected', ok && offers === 1 && answers === 1 && /Sending the picture/.test(await pill(phone)) && await picture(station, 1000), offers + ' offer, ' + answers + ' answer by way of the PeerJS server; computer: ' + await services(station));
    check('the same messages went by all three services', b1.published.filter((m) => m.type === 'OFFER').length === 1 && b2.published.filter((m) => m.type === 'ANSWER').length === 1, 'broker one ' + b1.published.length + ', broker two ' + b2.published.length + ', PeerJS ' + peerSeen.length);
    // A second phone scans the same code: the first one is told, by whichever service reaches it.
    const second = await context(true, { services: [MQTT2] });
    await scan(second, url);
    await pillHas(second, /Sending the picture/, 30000);
    await pillHas(phone, /Another phone took over/, 15000);
    check('a second phone takes over, and the first is told', true, await pill(phone));
    await closeAll();
  }

  /* ---- the PeerJS server gone for everybody: brokers only ---- */
  {
    const station = await context(false, { services: [DEAD, MQTT, MUTE] }), phone = await context(true, { services: [DEAD, MUTE, MQTT] });
    const url = await showCode(station, NEW);
    await station.waitForFunction(() => /Waiting for the phone/.test(document.querySelector('#pair-status').textContent), null, { timeout: 15000 });
    await scan(phone, url);
    await pillHas(phone, /Sending the picture/, 30000);
    check('with the first service gone for everybody, pairing goes by a broker', await picture(station), 'computer: ' + await services(station));
    // The computer's page is reloaded: it rings the phone, which calls back.
    await station.reload();
    await station.getByRole('button', { name: 'Phone as camera' }).click();
    const back = await picture(station, 40000);
    await pillHas(phone, /Sending the picture/, 30000);
    check('after the computer’s page is reloaded, the phone is called back and reconnects', back, await pill(phone));
    await station.getByRole('button', { name: 'Close camera' }).click();
    await pillHas(phone, /camera is off\. It comes back on/, 15000);
    check('closing the camera on the computer reaches the phone', true, await pill(phone));
    await closeAll();
  }

  /* ---- a phone waiting between walks loses its line and gets it back: it keeps waiting, camera off ---- */
  {
    const station = await context(false, { services: [MQTT] }), phone = await context(true, { services: [GATED] });
    const url = await showCode(station, NEW);
    await station.waitForFunction(() => /Waiting for the phone/.test(document.querySelector('#pair-status').textContent), null, { timeout: 15000 });
    await scan(phone, url);
    await pillHas(phone, /Sending the picture/, 30000);
    await picture(station);
    await station.getByRole('button', { name: 'Close camera' }).click();
    await pillHas(phone, /camera is off\. It comes back on/, 15000);
    way.cut();
    await pillHas(phone, /This phone is online, but|No pairing service can be reached/, 20000);
    const cutWords = await pill(phone);
    way.mend();
    await pillHas(phone, /camera is off\. It comes back on/, 20000);
    await sleep(3000);
    check('a waiting phone that loses its line says so, and when the line is back it waits as before, camera off', await phone.evaluate(() => window.GaitTrackerPhone.cameraOn === false && !document.querySelector('#p-again').hidden) && /camera is off\. It comes back on/.test(await pill(phone)), 'cut off: ' + cutWords.slice(0, 60) + '… then: ' + (await pill(phone)).slice(0, 40) + '…');
    await station.getByRole('button', { name: 'Phone as camera' }).click();
    const back = await picture(station, 40000);
    check('and the computer can still call it back', back && /Sending the picture/.test(await pill(phone)), await pill(phone));
    await closeAll();
  }

  /* ---- a phone that gave up on a computer that never answered: its line coming back does not switch the camera on ---- */
  {
    const lone = await context(true, { services: [GATED], linkTimes: { retry: 500, giveUp: 3000, standby: 60000 } });
    await lone.goto(NEW + '#cam=gt-aaaaaaaaaaaa.AAAAAAAAAAAAAAAAAAAAAA');
    await lone.getByRole('button', { name: 'Start the camera' }).click();
    await pillHas(lone, /did not answer, so the camera is off/, 40000);
    const offAfter = await lone.evaluate(() => window.GaitTrackerPhone.cameraOn);
    way.cut();
    await pillHas(lone, /This phone is online, but|No pairing service can be reached/, 20000);
    way.mend();
    // Watched from the moment the line can come back until well after it has: the camera must not
    // come on by itself, not even for the few seconds of one more call that nobody answers.
    let cameOn = false, backAt = 0;
    for (const t0 = Date.now(); Date.now() - t0 < 40000;) {
      const x = await lone.evaluate(() => ({ on: window.GaitTrackerPhone.cameraOn, text: document.querySelector('#p-state').textContent }));
      if (x.on) cameOn = true;
      if (!backAt && /did not answer, so the camera is off/.test(x.text)) backAt = Date.now();
      if (cameOn || (backAt && Date.now() - backAt > 5000)) break;
      await sleep(250);
    }
    check('a phone that has given up keeps its camera off when its line comes back', offAfter === false && !cameOn && backAt > 0 && await lone.getByRole('button', { name: 'Try again' }).isVisible(), (cameOn ? 'the camera came on by itself; ' : '') + await pill(lone));
    await closeAll();
  }

  /* ---- nothing reachable: each side says whether it is offline, or online with the services blocked ---- */
  {
    const station = await context(false, { services: [DEAD, MUTE] }), phone = await context(true, { services: [DEAD, MUTE] });
    const url = await showCode(station, NEW);
    check('while it is still trying, the computer does not cry wolf', /Getting ready to pair/.test(await pairStatus(station)), await pairStatus(station));
    await station.waitForFunction(() => /This computer is online, but/.test(document.querySelector('#pair-status').textContent), null, { timeout: 15000 });
    check('a computer that is online but cannot reach a pairing service says what may be in the way', /VPN/.test(await pairStatus(station)) && /firewall/.test(await pairStatus(station)) && /Trying again/.test(await pairStatus(station)), await pairStatus(station));
    await scan(phone, url);
    await pillHas(phone, /This phone is online, but/, 15000);
    const words = await pill(phone);
    check('so does the phone, and it does not blame its internet', /VPN or content blocker/.test(words) && /Trying again/.test(words) && !/Check its Wi-Fi/.test(words), words);
    check('and it can say which services it tried, and what came of each', /PeerJS.*down/.test(await services(phone, true)) && /no answer/.test(await services(phone, true)), await services(phone, true));
    await sleep(9000);                                      // several more failed attempts
    check('the message stays put while it keeps trying', /This phone is online, but/.test(await pill(phone)) && /This computer is online, but/.test(await pairStatus(station)));
    // Now really offline.
    await phone.context().setOffline(true);
    await station.context().setOffline(true);
    await pillHas(phone, /This phone is offline/, 25000);
    await station.waitForFunction(() => /This computer is offline/.test(document.querySelector('#pair-status').textContent), null, { timeout: 25000 });
    check('a device that is offline altogether is told that instead', true, (await pill(phone)) + ' / ' + (await pairStatus(station)));
    await closeAll();
  }

} catch (e) {
  problems.push('threw: ' + (e && e.message ? e.message.split('\n')[0] : e));
  console.log('FAIL threw', e);
}
await browser.close();
srv.close();
console.log(problems.length ? '\n' + problems.length + ' problem(s):\n  ' + problems.join('\n  ') : '\nall good');
process.exit(problems.length ? 1 : 0);
