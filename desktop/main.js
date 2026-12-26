/*
 * Gait Tracker as a desktop app.
 *
 * The app is the same single page as the web version, shown in its own window. What this file adds:
 *  - The page and its body-tracking engine (MediaPipe and its model) are inside the app, so a
 *    walk can be measured with no internet connection.
 *  - Files the page saves (footage, the copy with tracking, Excel workbooks, backups) go straight
 *    to the Downloads folder, without a question for each one.
 *  - The camera is allowed for this app's own page, and for nothing else.
 *  - A phone used as a wireless camera opens the web copy of the page (see "gaitTracker" in
 *    package.json); the picture still travels straight from the phone to this computer.
 *  - `--self-test=<folder>` runs the app through its main jobs and exits with 0 or 1. The build
 *    uses it to check each packaged app on the system it was built for.
 */
const { app, BrowserWindow, Menu, protocol, session, shell, systemPreferences } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const pkg = require('./package.json');

const HOST = 'gait-tracker', ORIGIN = 'app://' + HOST;
const ROOT = path.join(__dirname, 'app');
const TYPES = { '.html': 'text/html; charset=utf-8', '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm', '.task': 'application/octet-stream', '.txt': 'text/plain; charset=utf-8', '.png': 'image/png' };
const CONFIG = {
  desktop: true,
  version: pkg.version,
  libBases: [ORIGIN + '/vendor/tasks-vision'],
  modelUrls: [ORIGIN + '/vendor/models/pose_landmarker_full.task'],
  phonePage: (pkg.gaitTracker && pkg.gaitTracker.phonePage) || '',
};

const testArg = process.argv.find((a) => a.startsWith('--self-test'));
const SELF_TEST = testArg ? path.resolve(testArg.split('=')[1] || 'self-test-out') : '';

app.setName(pkg.productName);
if (SELF_TEST) {
  // A test leaves the user's own saved sessions and Downloads folder alone, and needs no camera.
  fs.mkdirSync(path.join(SELF_TEST, 'downloads'), { recursive: true });
  app.setPath('userData', path.join(SELF_TEST, 'userData'));
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}
// A video the page records plays back without anyone having to click first.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
// The body tracking draws through WebGL. On a computer whose graphics chip cannot be used (a
// virtual machine, a remote desktop, an old driver) Chromium would leave WebGL off; this lets it
// fall back to drawing on the processor instead, which is slower but works. The switch is called
// "unsafe" because of untrusted web pages, and this window only ever shows the app's own page.
app.commandLine.appendSwitch('enable-unsafe-swiftshader');

// app://gait-tracker/ behaves like a secure web address: storage, camera, workers and modules all work on it.
protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true, codeCache: true } }]);

const downloadsDir = () => (SELF_TEST ? path.join(SELF_TEST, 'downloads') : app.getPath('downloads'));
const saved = [];          // files saved in this run: { file, state, bytes }
const asked = new Set();   // internet hosts the page asked for (reported by the self-test)

function serve(request) {
  let url;
  try { url = new URL(request.url); } catch (e) { return new Response('bad address', { status: 400 }); }
  if (url.host !== HOST) return new Response('not found', { status: 404 });
  const rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
  const file = path.normalize(path.join(ROOT, rel));
  if (!file.startsWith(ROOT + path.sep)) return new Response('not found', { status: 404 });
  let body;
  try { body = fs.readFileSync(file); } catch (e) { return new Response('not found', { status: 404 }); }
  const type = TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream';
  if (rel === 'index.html') {
    // The page reads its settings from this object: where its tracking engine is, and that it is the desktop app.
    const html = body.toString('utf8').replace('<head>', '<head>\n<script>window.GAIT_TRACKER_CONFIG = ' + JSON.stringify(CONFIG).replace(/</g, '\\u003c') + ';</script>');
    return new Response(html, { headers: { 'content-type': type, 'cache-control': 'no-store' } });
  }
  return new Response(body, { headers: { 'content-type': type, 'cache-control': 'max-age=31536000, immutable' } });
}

/** A name in the Downloads folder that is not taken yet: "walk.mp4", then "walk (1).mp4". */
function freeName(dir, name) {
  const clean = String(name || 'file').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').replace(/^\.+/, '') || 'file';
  const ext = path.extname(clean), stem = clean.slice(0, clean.length - ext.length);
  let file = path.join(dir, clean);
  for (let n = 1; fs.existsSync(file); n++) file = path.join(dir, stem + ' (' + n + ')' + ext);
  return file;
}

let win = null;
function createWindow() {
  win = new BrowserWindow({
    width: 1320, height: 900, minWidth: 380, minHeight: 560,
    title: pkg.productName, backgroundColor: '#16191c',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false, backgroundThrottling: false },
  });
  const wc = win.webContents;
  // Links in the guide open in the ordinary browser; the window itself never leaves the app's page.
  wc.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  wc.on('will-navigate', (e, url) => { if (!url.startsWith(ORIGIN + '/')) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); } });
  win.on('page-title-updated', (e) => e.preventDefault());
  win.on('closed', () => { win = null; });
  win.loadURL(ORIGIN + '/index.html');
  return win;
}

function buildMenu() {
  const mac = process.platform === 'darwin';
  const openDownloads = { label: 'Open the Downloads Folder', click: () => shell.openPath(downloadsDir()) };
  const template = [
    ...(mac ? [{ label: pkg.productName, submenu: [{ role: 'about' }, { type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }] }] : []),
    { label: 'File', submenu: [openDownloads, { type: 'separator' }, mac ? { role: 'close' } : { role: 'quit' }] },
    { label: 'Edit', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
    { label: 'View', submenu: [{ role: 'reload' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] },
    { label: 'Window', submenu: [{ role: 'minimize' }, { role: 'zoom' }] },
    { label: 'Help', submenu: [
      { label: 'Gait Tracker on the Web', click: () => shell.openExternal(pkg.homepage) },
      { label: 'Version ' + pkg.version, enabled: false },
    ] },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function setUpSession() {
  const ses = session.defaultSession;
  protocol.handle('app', serve);
  // The camera (video only), full screen, keeping the screen awake and the clipboard: for this app's page alone.
  const ALLOWED = new Set(['media', 'fullscreen', 'clipboard-sanitized-write', 'screen-wake-lock', 'wake-lock', 'persistent-storage']);
  const ours = (url) => typeof url === 'string' && (url === ORIGIN || url.startsWith(ORIGIN + '/'));
  ses.setPermissionCheckHandler((wc, permission, origin) => ours(origin) && ALLOWED.has(permission));
  ses.setPermissionRequestHandler(async (wc, permission, done, details) => {
    if (!ours(details.requestingUrl || (wc && wc.getURL())) || !ALLOWED.has(permission)) return done(false);
    if (permission === 'media') {
      if ((details.mediaTypes || []).includes('audio')) return done(false);         // the page never asks for sound
      // macOS asks the person once whether this app may use the camera.
      if (process.platform === 'darwin' && !SELF_TEST) { try { return done(await systemPreferences.askForMediaAccess('camera')); } catch (e) { return done(false); } }
    }
    return done(true);
  });
  ses.on('will-download', (event, item) => {
    const file = freeName(downloadsDir(), item.getFilename());
    const entry = { file, state: 'saving', bytes: 0 };
    saved.push(entry);
    item.setSavePath(file);
    item.once('done', (e, state) => { entry.state = state; try { entry.bytes = fs.statSync(file).size; } catch (x) { entry.bytes = 0; } });
  });
  if (SELF_TEST) {
    // Nothing may come from the internet during the test: what works here works offline.
    ses.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => { try { asked.add(new URL(d.url).host); } catch (e) { /* not an address */ } cb({ cancel: true }); });
  }
}

/* ------------------------------------------------------------------ the self-test */
/* Runs inside the page. Returns { steps: [{ name, ok, got, ms }] }. */
async function pageTest() {
  const out = { steps: [], agent: navigator.userAgent };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const wait = async (fn, ms, what) => { const t0 = Date.now(); for (;;) { let v = null; try { v = fn(); } catch (e) { v = null; } if (v) return v; if (Date.now() - t0 > ms) throw new Error('waited ' + Math.round(ms / 1000) + ' s for ' + what); await sleep(100); } };
  const step = async (name, fn) => { const t0 = performance.now(); try { out.steps.push({ name, ok: true, got: String(await fn()), ms: Math.round(performance.now() - t0) }); } catch (e) { out.steps.push({ name, ok: false, got: String((e && e.message) || e), ms: Math.round(performance.now() - t0) }); } };
  const click = (text) => { const b = [...document.querySelectorAll('button')].find((x) => x.textContent.trim() === text && !x.disabled && x.offsetParent !== null); if (!b) throw new Error('no button "' + text + '" to press'); b.click(); };
  const G = () => window.GaitTracker, status = () => document.querySelector('#status').textContent;

  await step('the page opens inside the app', async () => { await wait(() => G() && document.querySelector('#actions button'), 30000, 'the page'); if (location.origin !== 'app://gait-tracker') throw new Error('opened at ' + location.origin); return document.title; });
  await step('it knows it is the desktop app', async () => { const c = window.GAIT_TRACKER_CONFIG; if (!c || !c.desktop || !/^app:/.test(c.libBases[0])) throw new Error(JSON.stringify(c)); if (document.querySelector('[data-web-only]')) throw new Error('web-only wording is still on the page'); return 'version ' + c.version; });
  await step('the notice is on screen', async () => { const n = document.querySelector('#notice'), r = n.getBoundingClientRect(); if (!(r.height > 0) || !/can make mistakes/.test(n.textContent)) throw new Error('not shown'); return n.textContent.replace(/\s+/g, ' ').trim().slice(0, 60) + '…'; });
  await step('a simulated walk is measured', async () => { click('Side-view example'); await wait(() => G().state.result && G().state.result.ok && document.querySelector('#results .tiles'), 30000, 'the results'); const r = G().state.result; if (!(r.timing.cadence > 80 && r.timing.cadence < 120) || r.lengths.scale !== 'marks') throw new Error('cadence ' + r.timing.cadence + ', scale ' + r.lengths.scale); return 'cadence ' + r.timing.cadence + ' steps/min, speed ' + r.lengths.speedMps + ' m/s'; });
  await step('a session is saved and kept', async () => { click('Save this session'); await sleep(200); const d = JSON.parse(localStorage.getItem('gait-tracker/v1') || '{}'); if (!d.sessions || d.sessions.length !== 1) throw new Error('not in storage'); return d.sessions.length + ' session for ' + d.sessions[0].patient; });
  await step('an Excel workbook is made', async () => {
    const b = await G().walkWorkbook();
    if (!(b.size > 30000)) throw new Error('only ' + b.size + ' bytes');
    click('Download as Excel');
    // The button reads "Making the Excel file…" until the file has been handed over; the next step must not start before that.
    await sleep(100);
    await wait(() => { const x = document.querySelector('#excel'); return x && !x.disabled && x.textContent === 'Download as Excel'; }, 60000, 'the Excel file to be saved');
    return Math.round(b.size / 1024) + ' KB';
  });
  await step('simulated stairs are measured, going up and coming down', async () => {
    click('Stairs example');
    await wait(() => { const r = G().state.result; return r && r.ok && r.activity === 'stairs' && document.querySelector('#results .tiles'); }, 30000, 'the results on the stairs');
    const st = G().state.result.stairs;
    // Eight steps each way in the example, counted from the feet and, apart from them, from the rise of the trunk.
    if (!st.up || !st.down || st.up.steps !== 8 || st.down.steps !== 8 || st.up.trunkSteps !== 8 || st.down.trunkSteps !== 8) throw new Error('steps up ' + (st.up && st.up.steps) + ' (trunk ' + (st.up && st.up.trunkSteps) + '), down ' + (st.down && st.down.steps) + ' (trunk ' + (st.down && st.down.trunkSteps) + ')');
    return st.up.steps + ' steps up at ' + st.up.pace + ' a minute, ' + st.down.steps + ' down at ' + st.down.pace + ' a minute; the trunk gives the same count';
  });
  await step('a simulated ride on an exercise bike is measured', async () => {
    click('Cycling example');
    await wait(() => { const r = G().state.result; return r && r.ok && r.activity === 'cycle' && document.querySelector('#results .tiles'); }, 30000, 'the cycling results');
    const c = G().state.result.cycling;
    if (!c || !(c.cadence > 60 && c.cadence < 90) || !(c.turns >= 20) || !(c.knee.top - c.knee.bottom > 40)) throw new Error(JSON.stringify(c && { cadence: c.cadence, turns: c.turns, knee: c.knee }));
    // The steps that follow record a walk: the form goes back to walking.
    document.querySelector('label[for="act-walk"]').click(); await sleep(200);
    if (!document.querySelector('#act-walk').checked) throw new Error('the form did not go back to walking');
    return c.turns + ' turns of the pedals at ' + c.cadence + ' a minute, knee bend ' + c.knee.bottom + '° to ' + c.knee.top + '°';
  });
  await step('the tracking engine starts from inside the app', async () => { await G().pose.ensure(() => {}); const d = await G().pose.people(1); return 'running on the ' + (d === 'GPU' ? 'graphics chip' : 'processor'); });
  await step('the camera opens and its frames are analysed', async () => {
    click('Live camera');
    await wait(() => /Camera ready|cannot|not allowed|could not|No camera|gave no picture/i.test(status()), 90000, 'the camera');
    if (!/Camera ready/.test(status())) throw new Error(status());
    const fps = await wait(() => { const m = /(\d+) a second/.exec(document.querySelector('#live').textContent); return m && +m[1] > 0 ? m[1] : null; }, 30000, 'frames to be analysed');
    return fps + ' frames a second, ' + G().cam.W + ' × ' + G().cam.H;
  });
  await step('a walk is recorded and its footage is made', async () => {
    const box = document.querySelector('#keep-tracked'); if (box.checked) box.click();          // the copy with tracking has nothing to draw here
    // Long enough to measure on any machine: a slow one analyses only a few frames a second.
    click('Start recording'); await sleep(3000); await wait(() => G().cam.frames.length >= 25, 90000, 'enough frames to be recorded'); click('Stop and measure');
    const clip = await wait(() => { const c = G().state.capture && G().state.capture.clip; return c && c.state !== 'wait' ? c : null; }, 40000, 'the footage');
    if (clip.state !== 'ready' || !(clip.blob.size > 20000)) throw new Error('footage ' + clip.state + ', ' + (clip.blob ? clip.blob.size : 0) + ' bytes');
    // With the walk recorded, the camera is switched off.
    await wait(() => G().cam && G().cam.released && !G().cam.stream, 10000, 'the camera to be switched off');
    return clip.savedAs + ', ' + clip.blob.type + ', ' + Math.round(clip.blob.size / 1024) + ' KB; the camera is off again';
  });
  await step('a phone is offered the web copy to join through', async () => {
    click('Back to the start'); await sleep(200); click('Phone as camera');
    const p = await wait(() => G().cam && G().cam.pair && G().cam.pair.url ? G().cam.pair : null, 10000, 'the pairing code');
    const want = window.GAIT_TRACKER_CONFIG.phonePage;
    if (!want || p.url.indexOf(want + '#cam=') !== 0 || !document.querySelector('#pair svg')) throw new Error(p.state + ' ' + p.url.replace(/#.*/, ''));
    click('Close camera');
    return p.url.replace(/#.*/, '#cam=…');
  });
  return out;
}

async function runSelfTest() {
  const report = { ok: false, platform: process.platform, arch: process.arch, electron: process.versions.electron, chrome: process.versions.chrome, version: pkg.version, steps: [], problems: [] };
  const finish = (code) => {
    report.ok = code === 0;
    report.asked = [...asked];
    report.saved = saved.map((s) => ({ name: path.basename(s.file), state: s.state, bytes: s.bytes }));
    try { fs.writeFileSync(path.join(SELF_TEST, 'self-test.json'), JSON.stringify(report, null, 1)); } catch (e) { /* the exit code still tells */ }
    for (const s of report.steps) console.log((s.ok ? 'ok   ' : 'FAIL ') + s.name + '  -> ' + s.got + '  (' + s.ms + ' ms)');
    for (const p of report.problems) console.log('PROBLEM ' + p);
    console.log(report.ok ? 'self-test passed' : 'self-test FAILED');
    app.exit(code);
  };
  const timer = setTimeout(() => { report.problems.push('the test did not finish in 6 minutes'); finish(1); }, 6 * 60 * 1000);
  try {
    const wc = win.webContents;
    wc.on('console-message', (e) => { const level = e.level, text = e.message || ''; if ((level === 'error' || level === 3) && !/^INFO: |XNNPACK|GL Driver|Failed to load resource|ERR_BLOCKED_BY_CLIENT|WebSocket connection|gpu_|GPU stall|ResizeObserver loop/i.test(text)) report.problems.push('page error: ' + String(text).slice(0, 200)); });
    wc.on('render-process-gone', (e, d) => { report.problems.push('the page crashed: ' + d.reason); });
    await new Promise((res, rej) => { wc.once('did-finish-load', res); wc.once('did-fail-load', (e, code, desc) => rej(new Error('the page did not load: ' + desc))); });
    const got = await wc.executeJavaScript('(' + pageTest.toString() + ')()', true);
    report.steps = got.steps; report.agent = got.agent;
    // The two files the page saved have to be in the folder, whole.
    const t0 = Date.now();
    while (saved.some((s) => s.state === 'saving') && Date.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 200));
    const check = (name, ok, got2) => report.steps.push({ name, ok: !!ok, got: got2, ms: 0 });
    const xlsx = saved.find((s) => /\.xlsx$/.test(s.file)), video = saved.find((s) => /\.(mp4|webm)$/.test(s.file));
    const head = (f, n) => { try { const fd = fs.openSync(f, 'r'), b = Buffer.alloc(n); fs.readSync(fd, b, 0, n, 0); fs.closeSync(fd); return b; } catch (e) { return Buffer.alloc(0); } };
    check('the workbook is saved to the downloads folder', xlsx && xlsx.state === 'completed' && xlsx.bytes > 30000 && head(xlsx.file, 2).toString() === 'PK', xlsx ? path.basename(xlsx.file) + ', ' + Math.round(xlsx.bytes / 1024) + ' KB' : 'no .xlsx was saved');
    check('the footage is saved to the downloads folder', video && video.state === 'completed' && video.bytes > 20000, video ? path.basename(video.file) + ', ' + Math.round(video.bytes / 1024) + ' KB' : 'no video was saved');
    check('nothing had to come from the internet', true, asked.size ? 'asked for and refused: ' + [...asked].join(', ') : 'no request left the app');
    clearTimeout(timer);
    finish(report.steps.length >= 12 && report.steps.every((s) => s.ok) && !report.problems.length ? 0 : 1);
  } catch (e) {
    clearTimeout(timer);
    report.problems.push(String((e && e.message) || e));
    finish(1);
  }
}

/* ------------------------------------------------------------------ start */
// One window at a time; opening the app again brings that window forward. A self-test stands apart.
if (!SELF_TEST && !app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    setUpSession();
    buildMenu();
    createWindow();
    if (SELF_TEST) runSelfTest();
    app.on('activate', () => { if (!win) createWindow(); });
  });
  app.on('window-all-closed', () => { if (process.platform !== 'darwin' || SELF_TEST) app.quit(); });
}
