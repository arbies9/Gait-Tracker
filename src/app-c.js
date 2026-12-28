/* Gait Tracker app, part C: the three screens and what the buttons do. */

/* ------------------------------------------------------------------ stage (video area) */
let videoUrl = null;
const ui = {};
function say(text, strong) { ui.status.replaceChildren(strong ? el('strong', { text: strong + ' ' }) : '', text || ''); }
function setProgress(f) { ui.progress.hidden = f === null; if (f !== null) ui.progress.firstElementChild.style.width = (100 * clamp(f, 0, 1)).toFixed(1) + '%'; }
function shapeStage(W, H) {
  if (!W || !H) { ui.stage.style.aspectRatio = ''; ui.stage.classList.remove('tall'); return; }
  ui.stage.style.aspectRatio = W + ' / ' + H;
  ui.stage.classList.toggle('tall', H > W);
}

/* The camera session, while one is open.
   kind: 'local' (a camera this computer can see) or 'phone' (a phone sending its picture).
   mode: 'starting', 'pair' (waiting for a phone), 'live', or 'review' (looking at the walk just
   recorded; the camera is switched off, and Record another walk opens it again). */
let cam = null;
let camList = [];          // cameras this computer can see: [{ id, label }]
let liveRun = 0;           // goes up whenever the live loop must stop or restart
let awake = null;          // a screen wake lock while a live camera is open, where the browser offers one
async function stayAwake(on) {
  try {
    if (!on) { if (awake) awake.release(); awake = null; return; }
    if (!awake && navigator.wakeLock && !document.hidden) { awake = await navigator.wakeLock.request('screen'); awake.addEventListener('release', () => { awake = null; }); }
  } catch (e) { awake = null; /* the screen may dim; nothing else depends on this */ }
}
const CAM_KEY = 'gait-tracker/camera';
const KEEP_KEY = 'gait-tracker/footage', TRACKED_KEY = 'gait-tracker/tracked';
/* Two choices under Camera, remembered between visits and both on to begin with: save the footage
   of each walk, and also save a copy of it with the tracking drawn on. */
const keeps = {};
for (const key of [KEEP_KEY, TRACKED_KEY]) { try { keeps[key] = localStorage.getItem(key) !== '0'; } catch (e) { keeps[key] = true; } }
function setKeep(key, on) { keeps[key] = on; try { localStorage.setItem(key, on ? '1' : '0'); } catch (e) { /* for this visit only */ } }
const keepFootage = () => keeps[KEEP_KEY];
const keepTracked = () => keeps[KEEP_KEY] && keeps[TRACKED_KEY];
let pendingClip = null;    // footage the phone is still passing over: { id, progress(f), done(blob) }
function newCam(kind) {
  // W, H: the picture's size right now. refW, refH: the size a recording's joint positions are kept in.
  return { kind, mode: 'starting', stream: null, ready: false, recording: false, frames: [], t0: null, lastT: -Infinity, recAt: 0, W: 0, H: 0, refW: 0, refH: 0,
    deviceId: '', label: '', clock: {}, link: null, pair: null, up: false, net: null, longs: [], fullLong: 0, own: null, shot: null,
    // cal: this camera position's calibration. level: how a phone says it is held, and levels: its readings during a walk.
    // resume: set when the camera was only switched off between two walks and is opened again for the next.
    cal: null, calRestored: false, calMoved: false, calLooked: false, farCount: 0, level: null, levelNone: false, levels: [], levelAtStart: null, resume: null,
    stat: { ticks: [], shown: [], body: [], live: null, liveAt: 0, liveCost: 0, paintAt: 0 } };
}

function renderStage() {
  if (calEdit && !calTarget()) closeCalibration();         // what was being calibrated has gone
  const busy = !!S.job, kind = S.source && S.source.kind, marking = !!calEdit;
  const pairing = !!cam && cam.mode === 'pair', live = !!cam && cam.mode === 'live';
  ui.stage.hidden = pairing;
  ui.pair.hidden = !pairing;
  if (pairing) renderPair();
  ui.empty.hidden = !!S.source;
  ui.video.hidden = !(kind === 'video' || live);
  ui.burn.hidden = !(busy && S.job.copy);
  ui.player.hidden = !(S.capture && !busy && (!cam || cam.mode === 'review'));
  const L = limbs();
  let keys = [
    el('span', { class: 'key', style: '--c:var(--p)' }, el('i'), L.A + ' leg' + (L.sided ? ' (' + (L.a === 'L' ? 'left' : 'right') + ')' : '')),
    el('span', { class: 'key', style: '--c:var(--i)' }, el('i'), L.B + ' leg' + (L.sided ? ' (' + (L.b === 'L' ? 'left' : 'right') + ')' : ''))];
  // A measured ride: one leg is in colour and the other is the thin broken line, so the key names them that way.
  const ride = !live && S.form.activity === 'cycle' && S.result && S.result.ok && S.result.cycling ? S.result.cycling.leg : null;
  if (ride) keys = [keys[ride === L.a ? 0 : 1]];
  if (!live) keys.push(el('span', { class: 'key' }, ride ? 'The ' + (ride === L.a ? L.bLong : L.aLong) + ' leg is drawn as a thin broken line: the bike hides it, and it is not measured'
    : S.form.activity === 'cycle' ? 'The leg away from the camera is drawn as a thin broken line: the bike hides it, and it is not measured'
    : S.form.activity === 'stairs' ? (legsUnread() ? 'The legs could not be followed in this video, so nothing is measured from the legs drawn here' : 'A bar under a foot means it was measured as standing on a step or the floor') : 'A bar under a foot means it was measured as on the ground'));
  ui.keyline.replaceChildren(...keys);
  ui.keyline.hidden = (!S.capture && !live) || marking;

  const b = (text, cls, fn, extra) => el('button', Object.assign({ class: 'btn ' + (cls || ''), type: 'button', text, on: { click: fn } }, extra || {}));
  const seeResults = () => b('See the results', 'only-narrow', () => ui.results.scrollIntoView({ behavior: 'smooth', block: 'start' }));
  const acts = [];
  // Calibrating is the first thing to do with a camera that has just been set up, so until it is done it is the main button.
  const canMark = !marking && !!calTarget(), calibrate = (main) => b(calNow() ? 'Calibrate again' : 'Calibrate', main ? 'primary' : '', () => openCalibration(), { id: 'calibrate' });
  if (marking) { /* the calibration panel has its own buttons */ }
  else if (busy) acts.push(b('Stop', '', () => S.job && S.job.cancel()));
  else if (live) {
    const due = canMark && (!cam.cal || cam.calMoved);
    if (due) acts.push(calibrate(true));
    acts.push(cam.recording ? b('Stop and measure', 'primary', () => finishCamera()) : b('Start recording', due ? '' : 'primary', () => startRecording(), { disabled: !cam.ready }));
    if (canMark && !due) acts.push(calibrate(false));
    acts.push(b('Close camera', '', () => closeCamera()));
  } else if (cam && cam.mode === 'review') {
    acts.push(b('Record another walk', 'primary', () => recordAgain()));
    if (canMark) acts.push(calibrate(false));
    acts.push(b('Back to the start', '', () => closeCamera()));       // the camera itself is already off
    if (S.result) acts.push(seeResults());
  } else if (cam) {
    acts.push(b('Close camera', '', () => closeCamera()));
  } else {
    acts.push(b(S.source ? 'Choose another video' : 'Choose or record video', 'primary', () => ui.file.click()));
    acts.push(b('Live camera', '', () => openCamera()));
    acts.push(b('Phone as camera', '', () => openPhone()));
    if (canMark) acts.push(calibrate(false));
    if (canBurn()) acts.push(b(trackedNow() ? 'Save the copy with tracking again' : 'Save a copy with tracking', '', () => saveTracked()));
    if (S.result) acts.push(seeResults());
    acts.push(el('span', { style: 'flex-basis:100%;height:0' }));
    acts.push(b('Side-view example', 'quiet small', () => runExample('side')));
    acts.push(b('Front-view example', 'quiet small', () => runExample('front')));
    acts.push(b('Stairs example', 'quiet small', () => runExample('stairsSide')));
    acts.push(b('Stairs, from the foot', 'quiet small', () => runExample('stairsFront')));
    acts.push(b('Cycling example', 'quiet small', () => runExample('cycle')));
  }
  ui.actions.replaceChildren(...acts);
  ui.actions.hidden = marking;
  // With the calibration panel open the column is taller than usual: it scrolls with the page, so its foot can always be reached.
  ui.left.classList.toggle('marking', marking);
  renderCamRow();
  renderLive();
  renderFootage();
  renderCalLine();
  renderCalPanel();
  renderMarks();

  // More than one person: say who is being measured and offer the next one.
  const cap = S.capture;
  ui.people.replaceChildren();
  ui.people.hidden = true;
  if (cap && !busy && !marking) {
    const coarse = cap.people && cap.people.length > 1;
    const others = !coarse && cap.tracks ? cap.tracks.filter((t) => t.duration >= 1.5).length : 0;
    const n = coarse ? cap.people.length : others;
    if (n > 1) {
      const cur = coarse ? cap.person : (cap.pick || 0);
      ui.people.hidden = false;
      ui.people.append(el('span', { text: 'Measuring person ' + (cur + 1) + ' of ' + n + ' (drawn in colour).' }),
        b('Measure the next person', 'small', () => { if (coarse) runTracking({ people: cap.people, person: (cur + 1) % n }); else { cap.pick = (cur + 1) % n; compute(); } }));
    }
  }
}

/* ------------------------------------------------------------------ running an analysis */
function resetSession(source) {
  if (S.job) S.job.cancel();
  closeCalibration();
  Replay.reset();
  S.source = source; S.capture = null; S.result = null; S.savedId = null;
}
/** The analysis for what the form says the recording shows: a walk on level ground, stairs, or a rider on a bike. */
const analyse = (input, opts) => (S.form.activity === 'stairs' ? E.analyzeStairs(input, opts) : S.form.activity === 'cycle' ? E.analyzeCycling(input, opts) : E.analyze(input, opts));
/* Leaving a field by pressing a button fires the field's change event before the press is over.
   Rebuilding the page at that moment takes the button away from under the pointer, and the press
   never becomes a click: the first press on Save after typing a height did nothing. So a rebuild
   that a field asks for waits until a press that is under way has ended. The numbers themselves
   are worked out at once, so that press on Save saves the new reading. On a touch screen the field
   loses its place a moment after the finger lifts, so the wait runs a little past that. */
let holdUntil = 0;
const heldBack = [];
function releaseHeld() { holdUntil = 0; for (const fn of heldBack.splice(0)) fn(); }
function afterPress(fn) {
  const now = performance.now();
  if (now >= holdUntil) { fn(); return; }
  if (!heldBack.includes(fn)) heldBack.push(fn);
  setTimeout(() => { if (heldBack.length && performance.now() >= holdUntil) releaseHeld(); }, holdUntil - now + 5);
}
window.addEventListener('pointerdown', () => { holdUntil = performance.now() + 800; }, true);
for (const ev of ['pointerup', 'pointercancel']) window.addEventListener(ev, () => { holdUntil = performance.now() + 350; if (heldBack.length) setTimeout(() => { if (heldBack.length && performance.now() >= holdUntil) releaseHeld(); }, 360); }, true);
window.addEventListener('click', () => { holdUntil = 0; if (heldBack.length) setTimeout(releaseHeld, 0); }, true);
const redraw = () => { renderStage(); renderResults(); Replay.refresh(); };
/** Work out the numbers for the recording on the stage and show them. late: asked for by a field, so the page is rebuilt only once a press under way has ended. */
function compute(late) {
  const cap = S.capture;
  if (!cap) return;
  if (!cap.tracks) cap.tracks = E.buildTracks(cap.frames);
  const tr = cap.tracks[cap.pick || 0];
  if (!tr) S.result = { ok: false, error: 'no_person', message: 'No person could be tracked in this video.', quality: { flags: [] } };
  else {
    const one = seriesFor(cap.frames, tr);
    S.result = analyse({ times: one.times, poses: one.poses, width: cap.W, height: cap.H }, analyzeOpts(cap));
    calFlags(S.result, cap);
    if (S.result.ok && cap.softPct > 15) S.result.quality.flags.push({ level: 'warn', code: 'soft', text: 'For ' + cap.softPct + '% of this walk the wireless picture was less sharp than the phone’s camera, which makes the joint positions less exact. Give the link a few seconds to settle before recording, and keep the phone near the Wi-Fi router.' });
  }
  S.savedId = null;
  if (late === true) afterPress(redraw); else { if (heldBack.includes(redraw)) heldBack.splice(heldBack.indexOf(redraw), 1); redraw(); }
}
function explain(err) {
  const msg = String((err && err.message) || err || '');
  // Without WebGL the tracking engine cannot start at all, and its own error says nothing useful.
  let webgl = false;
  try { const c = document.createElement('canvas'); webgl = !!(c.getContext('webgl2') || c.getContext('webgl')); } catch (e) { webgl = false; }
  if (!webgl || /activeTexture|kGpuService|WebGL/i.test(msg)) {
    return CONFIG.desktop ? 'The body tracking could not start because this computer’s graphics are not available to the app. Update the graphics driver, or try another computer.'
      : 'The body tracking could not start because this browser has no graphics acceleration (WebGL). Turn on “Use graphics acceleration when available” in the browser’s settings and restart it, or try another browser or computer.';
  }
  if (/import|fetch|module|network|load|HTTP|Failed/i.test(msg)) {
    if (CONFIG.desktop) return 'The tracking engine inside this app could not be started. Close Gait Tracker and open it again; if that does not help, install it again.';
    return 'The tracking engine could not be downloaded. Check the internet connection. If this page is open inside an app preview (a chat app or a mail attachment viewer), save the file and open it in a browser such as Chrome, Edge, Safari or Firefox instead.';
  }
  return 'Something went wrong while tracking: ' + msg.slice(0, 160);
}
async function runTracking(o) {
  const ctrl = new AbortController(), keep = !!(o && o.keep);
  if (S.job) S.job.cancel();
  // keep: the reading already on screen stays there until the new one is ready.
  const job = S.job = { cancel: () => ctrl.abort(), keep };
  if (!keep) S.result = null;
  renderStage(); if (!keep) renderResults();
  setProgress(0);
  try {
    const cap = await trackVideo(ui.video, {
      say: (t) => say(t + '…'), progress: setProgress, signal: ctrl.signal, people: o && o.people, person: o && o.person,
      onFrame: (t, poses) => Replay.live(poses, ui.video.videoWidth, ui.video.videoHeight),
    });
    if (S.job !== job) return false;          // something else has taken over the stage meanwhile
    S.job = null; setProgress(null);
    if (!cap) { say('Stopped.'); renderStage(); return false; }
    // The same picture read again (the footage of a live walk, or another person in the same video) keeps its calibration.
    const before = S.capture && S.capture.cal;
    if (before && sameShape(before.aspect || S.capture.W / S.capture.H, cap.W, cap.H)) cap.cal = before;
    if (keep && measured(S.result)) {
      // A second reading never takes the place of a first one that measured the walk unless it measured it too.
      cap.tracks = E.buildTracks(cap.frames);
      const tr = cap.tracks[0], one = tr ? seriesFor(cap.frames, tr) : null;
      const again = one ? analyse({ times: one.times, poses: one.poses, width: cap.W, height: cap.H }, analyzeOpts(cap)) : null;
      if (!measured(again)) { say('The footage could not be measured.'); renderStage(); return false; }
    }
    // A second reading of a walk: if the first was saved meanwhile, this one takes its place.
    if (o && o.clip) { cap.clip = o.clip; cap.replaces = S.savedId || (S.capture && S.capture.replaces) || null; }
    S.capture = cap;
    compute();
    // Show a moment where the walker is in view, so the overlay can be checked straight away.
    const tr = cap.tracks && cap.tracks[0];
    await seekTo(ui.video, tr ? Math.min(tr.times[0] + 0.8, tr.times[tr.times.length - 1]) : 0);
    say('Done. Play it back to check that the skeleton follows the patient.');
    Replay.refresh();
    return true;
  } catch (e) {
    if (S.job !== job) return false;
    S.job = null; setProgress(null);
    say('Tracking could not run.');
    if (keep) { renderStage(); return false; }
    S.result = { ok: false, error: 'engine', message: explain(e), quality: { flags: [] } };
    renderStage(); renderResults();
    return false;
  }
}
/** Put a video (a chosen file, or footage just recorded) on the stage. False if it cannot be played. */
async function showVideo(blob) {
  const v = ui.video;
  if (videoUrl) URL.revokeObjectURL(videoUrl);
  videoUrl = URL.createObjectURL(blob);
  v.srcObject = null; v.src = videoUrl;
  // Size and length are enough to start; phones do not load any picture data until playback begins.
  const ok = await new Promise((res) => {
    const timer = setTimeout(() => res(v.videoWidth > 0), 15000);
    v.onloadedmetadata = () => { clearTimeout(timer); res(true); };
    v.onerror = () => { clearTimeout(timer); res(false); };
    v.load();
  });
  if (!ok || !v.videoWidth) return false;
  if (!isFinite(v.duration)) {
    // A video recorded in a browser can come without its length. Asking for the far end makes the browser work it out.
    await new Promise((res) => {
      const check = () => { if (isFinite(v.duration)) done(); };
      const done = () => { v.removeEventListener('durationchange', check); clearTimeout(timer); res(); };
      const timer = setTimeout(done, 6000);
      v.addEventListener('durationchange', check);
      v.currentTime = 1e7;
    });
    if (!isFinite(v.duration)) return false;
    await seekTo(v, 0);
  }
  return v.duration > 0;
}
async function useVideoFile(file) {
  if (!file) return;
  closeCamera(true);
  resetSession({ kind: 'video', name: file.name });
  renderStage(); renderResults(); say('Opening the video…');
  if (!(await showVideo(file))) {
    S.result = { ok: false, error: 'video', message: 'This browser cannot play this video file. Try an MP4 or MOV recorded by a phone, or open this page in a different browser.', quality: { flags: [] } };
    say('The video could not be opened.'); renderResults(); return;
  }
  shapeStage(ui.video.videoWidth, ui.video.videoHeight);
  if (ui.video.duration > 180) say('This video is ' + Math.round(ui.video.duration / 60) + ' minutes long. Tracking will take a while; a clip of the walking part is quicker.');
  await runTracking({});
}
function runExample(which) {
  closeCamera(true);
  const ex = EXAMPLES[which];
  resetSession({ kind: 'example', name: ex.label });
  ui.video.onloadedmetadata = null; ui.video.onerror = null;
  ui.video.removeAttribute('src'); ui.video.load();
  S.form.side = 'left'; S.form.camera = 'auto';
  S.form.activity = ex.activity || 'walk';
  if (ex.stepCm) S.form.stepCm = ex.stepCm;
  if (!S.form.heightCm) S.form.heightCm = '175';
  if (!S.form.patient) S.form.patient = 'EXAMPLE';
  syncForm();
  S.capture = simulateCapture(ex.sim);
  shapeStage(S.capture.W, S.capture.H);
  say(ex.label + '. Not a real patient.');
  compute();
  Replay.play(true);
}

/* ------------------------------------------------------------------ live camera: choosing one */
function camPrefs() { try { return JSON.parse(localStorage.getItem(CAM_KEY) || 'null') || {}; } catch (e) { return {}; } }
function saveCamPrefs(p) { try { localStorage.setItem(CAM_KEY, JSON.stringify(p)); } catch (e) { /* remembered for this visit only */ } }
async function listCameras() {
  try {
    const all = await navigator.mediaDevices.enumerateDevices();
    camList = all.filter((d) => d.kind === 'videoinput' && d.deviceId).map((d, i) => ({ id: d.deviceId, label: d.label || 'Camera ' + (i + 1) }));
  } catch (e) { camList = []; }
  return camList;
}
function renderCamRow() {
  const show = !!cam && cam.mode !== 'review' && !S.job && !calEdit;
  ui.camrow.hidden = !show;
  if (!show) return;
  const opts = camList.length ? camList.map((c) => ({ value: c.id, text: c.label })) : [{ value: '__local', text: 'A camera connected to this computer' }];
  opts.push({ value: '__phone', text: 'A phone, over Wi-Fi' });
  const cur = cam.kind === 'phone' ? '__phone' : camList.some((c) => c.id === cam.deviceId) ? cam.deviceId : opts[0].value;
  const sig = JSON.stringify(opts);
  if (ui.camsel.dataset.sig !== sig) {       // rebuilt only when the list changes, so an open menu is not disturbed
    ui.camsel.dataset.sig = sig;
    ui.camsel.replaceChildren(...opts.map((o) => el('option', { value: o.value, text: o.text })));
  }
  ui.camsel.value = cur;
  ui.camsel.disabled = !!cam.recording;
  ui.keep.checked = keepFootage();
  ui.keep2.checked = keeps[TRACKED_KEY];
  ui.keep2.disabled = !keepFootage();
}
function readyText(me) {
  const what = S.form.activity === 'stairs' ? 'the whole flight of stairs' : S.form.activity === 'cycle' ? 'the rider and the whole bike, from the side' : 'the whole walkway';
  const next = me.cal && !me.calMoved ? ' Frame ' + what + ', then press Start recording.' : ' Frame ' + what + ', calibrate, then press Start recording.';
  if (me.kind === 'phone') return 'Phone connected' + (me.net && me.net.route === 'internet' ? ', over the internet' : '') + '.' + next;
  return (me.label ? 'Camera ready: ' + me.label + '.' : 'Camera ready.') + next;
}

/** Open a camera this computer can see: a given one, the one used last time, or the default. */
async function openCamera(deviceId, chosen) {
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { say('This page cannot use a camera here. Record with the camera app and choose the video instead.'); return; }
  closeCamera(true);
  resetSession({ kind: 'camera', name: 'Live camera' });
  const me = cam = newCam('local');
  shapeStage(0, 0);
  Replay.paint(0);
  renderStage(); renderResults();
  say('Asking for the camera…');
  const size = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } };
  const want = deviceId || camPrefs().id || '';
  const tries = (want ? [Object.assign({ deviceId: { exact: want } }, size)] : []).concat([Object.assign({ facingMode: { ideal: 'environment' } }, size)]);
  let stream = null, err = null;
  for (const video of tries) { try { stream = await navigator.mediaDevices.getUserMedia({ audio: false, video }); break; } catch (e) { err = e; } }
  if (cam !== me) { if (stream) stream.getTracks().forEach((t) => t.stop()); return; }
  if (!stream) {
    const text = String(err && (err.name + ' ' + err.message));
    closeCamera();
    say(/NotAllowed|Permission|denied/i.test(text) ? 'Camera use was not allowed. Allow it in the browser and try again, use Phone as camera, or record with the camera app and choose the video.'
      : /NotFound|not found|Overconstrained/i.test(text) ? 'No camera was found on this computer. Plug one in and try again, or use Phone as camera.'
      : 'The camera could not be started. Another program may be using it.');
    return;
  }
  const track = stream.getVideoTracks()[0], set = track.getSettings ? track.getSettings() : {};
  me.stream = stream; me.deviceId = set.deviceId || '';
  await listCameras();
  if (cam !== me) { stream.getTracks().forEach((t) => t.stop()); return; }
  const known = camList.find((c) => c.id === me.deviceId);
  me.label = (known && known.label) || track.label || '';
  if (chosen && me.deviceId) saveCamPrefs({ id: me.deviceId, label: me.label });
  track.addEventListener('ended', () => {
    if (cam !== me) return;
    me.gone = true;
    // Unplugged mid-walk: keep what was recorded.
    if (me.recording && me.frames.length >= 20) { finishCamera(); say('The camera stopped, so the recording ended there.'); return; }
    if (me.mode === 'review') return;
    closeCamera();
    say('The camera stopped. Check that it is still connected, then open it again.');
  });
  attach(me);
}

/* ------------------------------------------------------------------ live camera: a phone, over Wi-Fi */
const PAIR_BLOCKED = {
  file: ['A phone can only join from a web address',
    'The phone has to open this page too, and it cannot open a file that is saved on this computer. Put this page on a website with an https address, open it from there on this computer, and a code for the phone appears here.',
    'A camera connected to this computer needs none of that: choose it under Camera.'],
  insecure: ['This address is not secure',
    'Phones only allow camera use on https addresses, and this page is open on a plain http one. Open it from an https address to use a phone as the camera.'],
  unsupported: ['This browser cannot make a direct video link', 'Try a current version of Chrome, Edge, Safari or Firefox.'],
  nopage: ['The camera page for phones is not online',
    'A phone joins by opening a web page in its browser, and that page was not found at ' + PHONE_PAGE + '. It may not have been published yet.',
    'A camera connected to this computer needs none of that: choose it under Camera. On a Mac, an iPhone signed in to the same Apple account appears there too.'],
};
const PAIR_WORDS = {
  opening: 'Getting ready to pair…',
  waiting: 'Waiting for the phone…',
  offline: 'No pairing service can be reached from this computer. Trying again…',
  nonet: 'This computer is offline. Check its internet connection. Trying again…',
  blocked: 'This computer is online, but something is stopping it from reaching the pairing services: a VPN, a firewall or an ad blocker. Switch it off for this page, or try another network. Trying again…',
  refused: 'The pairing services turned the connection down. Close the camera and try again in a minute.',
  taken: 'Phone pairing is already open in another tab of this browser. Close it there, or press New code.',
  connecting: 'Phone found. Connecting…',
  picture: 'Phone found. Connecting…',
  connected: 'Connected. Waiting for the picture…',
  stalled: 'The connection is interrupted. Waiting for it to come back…',
  failed: 'The phone and this computer could not reach each other. Put both on the same Wi-Fi network (guest networks often block this). The phone keeps trying.',
  left: 'The phone stopped sending. Press Start the camera on the phone, or scan the code again.',
};
function renderPair() {
  const p = cam.pair, box = ui.pair, blocked = PAIR_BLOCKED[p.nopage ? 'nopage' : p.state];
  if (blocked) {
    delete box.dataset.url;
    box.replaceChildren(el('div', { class: 'pair-text' }, el('h3', { text: blocked[0] }), blocked.slice(1).map((t) => el('p', { text: t }))));
    return;
  }
  const key = (p.back ? 'back ' : '') + p.url;
  if (box.dataset.url !== key) {              // built once for each code; after that only the status line changes
    box.dataset.url = key;
    const copy = () => { try { navigator.clipboard.writeText(p.url).then(() => toast('Link copied. Open it on the phone.'), () => toast('Copying is blocked here. Scan the code instead.')); } catch (e) { toast('Copying is blocked here. Scan the code instead.'); } };
    box.replaceChildren(
      el('div', { class: 'pair-code' }, qrSvg(p.url, 'Code that opens the camera page on a phone')),
      el('div', { class: 'pair-text' },
        el('h3', { text: p.back ? 'Calling the phone back' : 'Use a phone as the camera' }),
        p.back ? [
          el('p', { text: 'The phone that was paired before is being called, and its camera comes back on by itself. Nothing needs scanning again.' }),
          el('p', { text: 'If its picture is not here after a few seconds, wake the phone and, on its camera page, tap Turn the camera on or Try again. If that page was closed, scan this code again.' })]
          : el('ol', {},
            el('li', { text: 'Open the Camera app on the phone, point it at this code and tap the link that appears.' }),
            el('li', { text: 'On the phone, tap Start the camera and allow camera use.' }),
            el('li', { text: 'Stand the phone at hip height, side-on to the walkway.' })),
        el('p', { class: 'pair-status', id: 'pair-status', role: 'status' }),
        el('div', { class: 'pair-more' },
          el('button', { class: 'btn small', type: 'button', text: 'Copy the link', on: { click: copy } }),
          el('button', { class: 'btn quiet small', type: 'button', text: 'New code', on: { click: () => openPhone(true) } })),
        p.back ? null : el('p', { text: 'Nothing is installed on the phone: the link opens a camera page in its browser. Both devices need the internet to find each other. The picture then travels straight from the phone to this computer and is not stored. The code stops working when this ' + (CONFIG.desktop ? 'window' : 'tab') + ' is closed.' })));
  }
  $('#pair-status').textContent = (p.state === 'offline' && PAIR_WORDS[p.net]) || PAIR_WORDS[p.state] || '';
}
function openPhone(renew) {
  closeCamera(true);
  resetSession({ kind: 'camera', name: 'Phone camera' });
  const me = cam = newCam('phone');
  me.mode = 'pair';
  const why = Link.blocker();
  me.pair = { state: why || 'opening', url: '' };
  shapeStage(0, 0);
  say('');
  if (!why) {
    me.link = Link.host({
      state: (s, detail) => { if (cam === me) linkState(me, s, detail); },
      stream: (stream, size) => {
        if (cam !== me) return;
        me.stream = stream; me.clock = {};
        me.fullLong = size ? Math.max(size[0], size[1]) : 0;      // the long side of the phone's own picture
        if (me.mode === 'review') return;      // picked up when the next walk is recorded
        if (me.mode === 'pair') { me.pair.state = 'picture'; renderStage(); }
        attach(me);
      },
      stats: (x) => { if (cam === me) me.net = x; },
      recording: (m) => { if (cam === me && me.shot && me.shot.id === m.id) me.shot.phone = m.ok ? 'on' : 'off'; },
      level: (m) => { if (cam === me) phoneLevel(me, m); },
      // The phone switched to its other camera: a different lens in a different place.
      lens: () => { if (cam === me && me.cal) { dropCal(me); if (me.mode === 'live') { say('The phone switched cameras, so the calibration was cleared. Calibrate again.'); renderStage(); } } },
      progress: (id, f) => { if (pendingClip && pendingClip.id === id) pendingClip.progress(f); },
      clip: (c) => { if (pendingClip && pendingClip.id === c.id) pendingClip.done(c.blob); },
    }, renew === true);
    me.pair.url = me.link.url;
    me.pair.back = me.link.known;        // a phone paired earlier in this tab is being called back: nothing to scan
    // The desktop app sends phones to a web page. If that page is not there, say so instead of showing a code that leads nowhere.
    if (PHONE_PAGE) fetch(PHONE_PAGE, { cache: 'no-store' }).then((r) => (r.ok ? r.text() : ''), () => null).then((text) => {
      if (text === null || /Gait Tracker/.test(text) || cam !== me || me.mode !== 'pair') return;       // null: no answer at all; the pairing status covers being offline
      me.pair.nopage = true; renderStage();
    });
    Pose.ensure(() => {}).catch(() => {});   // fetch the tracking engine while the phone is being set up
  }
  renderStage(); renderResults();
}
function linkState(me, s, detail) {
  me.pair.state = s === 'refused' && detail === 'taken' ? 'taken' : s;
  // With no pairing service in reach, find out whether this computer is offline altogether and say which it is.
  if (s === 'offline') Link.online().then((yes) => { if (cam !== me || !me.pair) return; me.pair.net = yes ? 'blocked' : 'nonet'; if (me.mode === 'pair' && me.pair.state === 'offline') renderStage(); });
  if (s === 'connected') { me.up = true; if (me.mode === 'live' && me.ready) say(me.recording ? 'Recording. Have the patient walk, then press Stop and measure.' : readyText(me)); }
  else if (s === 'stalled') { if (me.mode === 'live') say('The phone’s picture is interrupted. Waiting for it to come back…'); }
  else if (s === 'failed' || s === 'left') {
    me.up = false; me.stream = null;
    if (s === 'left') me.pair.back = false;       // the phone was stopped by hand: it is not there to be called back
    if (me.mode === 'live' || me.mode === 'starting') {
      if (me.recording && me.frames.length >= 20) { finishCamera(); say('The phone’s picture stopped, so the recording ended there.'); return; }
      me.recording = false; me.mode = 'pair'; liveRun++;
      ui.video.srcObject = null;
      shapeStage(0, 0); say('');
    }
  }
  if (me.mode === 'pair') renderStage();
}

/* ------------------------------------------------------------------ live camera: the picture, the skeleton, the running numbers */
function pictureArrives(v, me) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const check = () => {
      if (cam !== me || v.srcObject !== me.stream) return resolve(false);
      if (v.videoWidth > 0 && v.readyState >= 2) return resolve(true);
      if (me.kind === 'local' && performance.now() - t0 > 10000) return resolve(false);
      return setTimeout(check, 100);
    };
    check();
  });
}
/** A stream is in hand: show it, get the tracking ready, start the live loop. */
async function attach(me) {
  const v = ui.video, stream = me.stream;
  liveRun++;
  v.onloadedmetadata = null; v.onerror = null;
  v.removeAttribute('src'); v.srcObject = stream; v.muted = true;
  v.play().catch(() => {});
  if (!(await pictureArrives(v, me))) {
    if (cam === me && me.kind === 'local' && me.stream === stream) { closeCamera(); say('The camera gave no picture. Check that it is connected and that no other program is using it.'); }
    return;
  }
  me.W = v.videoWidth; me.H = v.videoHeight;
  if (!(me.recording && me.refW && Math.abs((me.refW / me.refH) / (me.W / me.H) - 1) < 0.06)) { me.refW = me.W; me.refH = me.H; }
  if (!me.calLooked) {
    // A calibration made in the last twelve hours for this camera is picked up again, to be checked against the picture.
    me.calLooked = true;
    const kept = calShelf.get(camKey(me));
    // Between two walks of one sitting the camera was only switched off: its calibration stands as it stood.
    if (kept && sameShape(kept.aspect, me.W, me.H)) { me.cal = kept; me.calRestored = me.resume ? me.resume.calRestored : true; }
  } else if (me.cal && !sameShape(me.cal.aspect, me.W, me.H)) dropCal(me);
  me.mode = 'live';
  shapeStage(me.W, me.H);
  renderStage();
  if (!me.ready) {
    // One preparation per camera session, even if the stream is replaced while it runs.
    if (!me.preparing) me.preparing = (async () => { await Pose.ensure((t) => { if (cam === me) say(t + '…'); }); await Pose.people(1); await Pose.tune(v, 1); Pose.newPass(); })();
    try { await me.preparing; } catch (e) {
      me.preparing = null;
      if (cam === me) { closeCamera(); say(explain(e)); }
      return;
    }
    if (cam !== me) return;
    me.ready = true;
  }
  if (me.stream !== stream || me.mode !== 'live') return;
  say(readyText(me));
  renderStage();
  stayAwake(true);
  runLive(me);
}
/** When a frame was captured, in seconds on a steady clock. */
function frameSeconds(now, meta, me) {
  const c = me.clock;
  if (me.kind === 'phone' && meta && isNum(meta.rtpTimestamp)) {
    // The phone stamps every frame on a 90 kHz clock; that timing survives delays on the network.
    if (c.first === undefined) { c.first = c.last = meta.rtpTimestamp; c.wraps = 0; c.base = now / 1000; }
    if (meta.rtpTimestamp < c.last - 2147483648) c.wraps++;
    c.last = meta.rtpTimestamp;
    return c.base + (meta.rtpTimestamp - c.first + c.wraps * 4294967296) / 90000;
  }
  return (meta && isNum(meta.captureTime) ? meta.captureTime : meta && isNum(meta.presentationTime) ? meta.presentationTime : now) / 1000;
}
/** Is the whole body in the picture? */
function framing(pose, W, H) {
  if (!pose) return 'none';
  const y = (j) => pose[j][1];
  const lowest = Math.max(y(27), y(28), y(29), y(30), y(31), y(32)), tall = lowest - y(0);
  if (lowest > H * 0.985) return 'feet';
  if (y(0) - 0.1 * tall < 0) return 'head';
  if (tall < 0.2 * H) return 'far';
  return 'ok';
}
const BODY_WORDS = {
  ok: ['In view', 'the whole body is in the picture'],
  feet: ['Feet cut off', 'move the camera back or tilt it down'],
  head: ['Head cut off', 'move the camera back or tilt it up'],
  far: ['Too far away', 'move the camera closer'],
  none: ['Nobody found', 'waiting for someone to walk into the picture'],
};
function buildLive() {
  ui.ro = {};
  const cell = (key, label) => { const k = el('span', { class: 'k', text: label }), v = el('b', { text: '–' }), d = el('span', { class: 'd' }); ui.ro[key] = { k, v, d }; return el('div', { class: 'ro' }, k, v, d); };
  ui.live.replaceChildren(cell('body', 'Body'), cell('fps', 'Frames analysed'), cell('steps', 'Steps'), cell('cadence', 'Cadence'));
}
function renderLive() {
  const me = cam, on = !!me && me.mode === 'live' && me.ready;
  ui.live.hidden = !on || !!calEdit;
  ui.rec.hidden = !(on && me.recording);
  if (!on) return;
  const st = me.stat, n = st.ticks.length, k = st.shown.length;
  const done = n > 3 ? (n - 1) * 1000 / (st.ticks[n - 1] - st.ticks[0]) : NaN;
  const arriving = k > 1 && st.shown[k - 1][0] > st.shown[0][0] ? (st.shown[k - 1][1] - st.shown[0][1]) * 1000 / (st.shown[k - 1][0] - st.shown[0][0]) : NaN;
  const tally = {};
  let body = 'none';
  for (const x of st.body) { tally[x] = (tally[x] || 0) + 1; if (tally[x] > (tally[body] || 0)) body = x; }
  const set = (key, v, d) => { const r = ui.ro[key]; if (r.v.textContent !== v) r.v.textContent = v; if (r.d.textContent !== d) r.d.textContent = d; };
  set('body', BODY_WORDS[body][0], BODY_WORDS[body][1]);
  set('fps', isNum(done) ? Math.round(done) + ' a second' : '–', (isNum(arriving) ? 'of ' + Math.round(Math.max(arriving, done || 0)) + ' arriving, ' : '') + me.W + ' × ' + me.H);
  const lv = me.recording ? st.live : null;
  const stairs = S.form.activity === 'stairs', cycle = S.form.activity === 'cycle';
  ui.ro.steps.k.textContent = cycle ? 'Turns of the pedals' : stairs ? 'Steps of the stairs' : 'Steps';
  ui.ro.cadence.k.textContent = cycle ? 'Pedalling rate' : stairs ? 'Pace' : 'Cadence';
  set('steps', lv && isNum(lv.steps) ? String(lv.steps) : '–', !me.recording ? 'counted while recording' : cycle && lv && lv.view === 'front' ? 'needs a view from the side' : !stairs && !cycle && lv && lv.view === 'front' ? 'not counted from the front' : 'in this recording');
  set('cadence', lv && isNum(lv.cadence) ? Math.round(lv.cadence) + (cycle ? ' turns/min' : ' steps/min') : '–', lv ? (lv.view === 'side' ? 'read as a side view' : 'read as a front or back view') : me.recording ? (cycle ? 'needs a few turns' : 'needs a few steps') : 'shown while recording');
  if (me.recording) { const s = Math.floor((performance.now() - me.recAt) / 1000); ui.rec.textContent = 'Recording ' + Math.floor(s / 60) + ':' + pad2(s % 60); }
}
/** The same analysis as at the end, run on what has been recorded so far. */
function liveMeasure(me) {
  const t0 = performance.now();
  let out = null;
  try {
    const tr = E.buildTracks(me.frames)[0];
    if (tr && tr.times.length >= 20) {
      const one = seriesFor(me.frames, tr);
      const r = analyse({ times: one.times, poses: one.poses, width: me.refW, height: me.refH }, { view: S.form.camera });
      if (r.ok && r.activity === 'cycle') out = { view: r.view, cycle: true, steps: r.cycling ? r.cycling.turns : null, cadence: r.cycling ? r.cycling.cadence : null };
      else if (r.ok && r.activity === 'stairs') {
        const st = r.stairs, last = st.down && (!st.up || st.down.t1 > st.up.t1) ? st.down : st.up;
        out = { view: r.view, stairs: true, steps: (st.up ? st.up.steps : 0) + (st.down ? st.down.steps : 0), cadence: last ? last.pace : null };
      } else if (r.ok) out = { view: r.view, steps: r.footfalls ? r.footfalls.hs.L.length + r.footfalls.hs.R.length : null, cadence: r.timing ? r.timing.cadence : r.balance ? r.balance.cadence : null };
    }
  } catch (e) { /* the running numbers are a convenience; the full analysis follows at the end */ }
  me.stat.liveCost = performance.now() - t0;
  me.stat.live = out;
}
function runLive(me) {
  const v = ui.video, run = ++liveRun, st = me.stat;
  st.ticks = []; st.shown = []; st.body = [];
  const next = () => { if (hasFrameCallback()) v.requestVideoFrameCallback(tick); else requestAnimationFrame((n) => tick(n, null)); };
  const tick = (now, meta) => {
    if (cam !== me || run !== liveRun || me.mode !== 'live') return;
    const W = v.videoWidth, H = v.videoHeight;
    if (!W || !H) { next(); return; }
    if (W !== me.W || H !== me.H) {
      const sameShape = me.W > 0 && Math.abs((W / H) / (me.W / me.H) - 1) < 0.06;
      me.W = W; me.H = H; shapeStage(W, H);
      if (!sameShape) {
        // The picture changed shape (a phone was turned). A recording cannot span that, and the calibration no longer fits.
        me.refW = W; me.refH = H;
        if (me.cal) { dropCal(me); say('The picture changed shape, so the calibration was cleared. Calibrate again.'); renderStage(); }
        if (me.recording) { me.frames = []; me.longs = []; me.t0 = null; me.recAt = performance.now(); st.live = null; dropFootage(me); startFootage(me); say('The picture changed shape, so the recording started again.'); }
      }
      // Same shape but a different size: a wireless link sharpens and softens the picture as it
      // goes. The recording carries on, with positions scaled to the size it started in.
    }
    const t = frameSeconds(now, meta, me);
    let poses = [];
    try { poses = Pose.detect(v, null, t); } catch (e) { /* skip this frame */ }
    Replay.live(poses, W, H);
    if (me.recording && t > me.lastT) {
      if (me.t0 === null) me.t0 = t;
      const kx = me.refW / W, ky = me.refH / H;
      me.frames.push({ t: t - me.t0, poses: kx === 1 && ky === 1 ? poses : poses.map((p) => p.map((q) => [q[0] * kx, q[1] * ky, q[2]])) });
      me.longs.push(Math.max(W, H));
    }
    if (t > me.lastT) me.lastT = t;
    st.ticks.push(now); while (st.ticks.length > 2 && st.ticks[0] < now - 2000) st.ticks.shift();
    if (meta && isNum(meta.presentedFrames)) { st.shown.push([now, meta.presentedFrames]); while (st.shown.length > 2 && st.shown[0][0] < now - 2000) st.shown.shift(); }
    st.body.push(framing(poses[0], W, H)); if (st.body.length > 14) st.body.shift();
    if (me.recording && me.frames.length >= 30 && now - st.liveAt > Math.max(1000, 25 * st.liveCost)) { st.liveAt = now; liveMeasure(me); }
    if (now - st.paintAt > 250) { st.paintAt = now; renderLive(); }
    next();
  };
  next();
}
function startRecording() {
  const me = cam;
  if (!me || me.mode !== 'live' || !me.ready) return;
  me.frames = []; me.longs = []; me.t0 = null; me.recording = true; me.recAt = performance.now();
  me.refW = me.W; me.refH = me.H;
  me.stat.live = null; me.stat.liveAt = 0;
  me.levels = []; me.levelAtStart = me.level ? [me.level.roll, me.level.pitch] : null;
  startFootage(me);
  say(S.form.activity === 'cycle' ? 'Recording. Have the patient pedal steadily for 20 seconds or more, then press Stop and measure.'
    : S.form.activity === 'stairs' ? 'Recording. Have the patient go up and come down the stairs, then press Stop and measure.' : 'Recording. Have the patient walk, then press Stop and measure.');
  renderStage();
}

/* ------------------------------------------------------------------ live camera: footage of the walk */
/* The walk is recorded as a video while it is measured. With a camera on this computer that is one
   recording. With a phone there are two: the phone records its own sharp picture and passes it over
   afterwards, and this computer records the picture as it arrives, in case the phone's copy fails. */
function startFootage(me) {
  me.own = startRecorder(me.stream, me.kind === 'phone' ? FOOTAGE_SHIFTING : FOOTAGE_STEADY);
  me.shot = null;
  if (me.kind === 'phone' && me.link) {
    me.shot = { id: randomChars(6), phone: 'asked' };
    if (!me.link.order({ op: 'rec', on: true, id: me.shot.id })) me.shot.phone = 'off';
  }
}
function dropFootage(me) {
  const own = me.own, shot = me.shot;
  me.own = null; me.shot = null;
  endRecorder(own);
  if (shot && me.link) me.link.order({ op: 'rec', on: false, id: '' });      // an empty id: stop, and send nothing
}
/** Wrap up the footage of the walk just recorded. Returns at once; the clip fills in as it arrives. */
function finishFootage(me) {
  // The patient code and date are noted now: the phone's recording can arrive after the form has moved on to the next patient.
  const clip = { state: 'wait', blob: null, from: '', at: new Date(), code: fileSafe(S.form.patient), day: S.form.date || todayISO(), savedAs: '', pct: null };
  const own = me.own, shot = me.shot, phoneCam = me.kind === 'phone';
  me.own = null; me.shot = null;
  let ownBlob, phoneBlob = null, waiting = false, timer = 0;
  const settle = () => {
    if (ownBlob === undefined || waiting || clip.state !== 'wait') return;
    releaseCamera(me);                 // both recordings have ended: nothing needs the camera any more
    const blob = phoneBlob || ownBlob;
    clip.pct = null;
    if (!blob) clip.state = 'none';
    else {
      clip.blob = blob; clip.state = 'ready';
      clip.from = phoneBlob ? 'phone' : phoneCam ? 'computer' : 'camera';
      if (keepFootage()) saveClip(clip);
      if (keepTracked()) setTimeout(() => trackedFromFootage(clip, true), 0);
    }
    renderFootage();
  };
  endRecorder(own).then((b) => { ownBlob = b; settle(); });
  if (shot && shot.phone !== 'off' && me.link && me.link.order({ op: 'rec', on: false, id: shot.id })) {
    waiting = true;
    const over = (blob) => { clearTimeout(timer); if (pendingClip && pendingClip.id === shot.id) pendingClip = null; phoneBlob = blob || null; waiting = false; settle(); };
    const arm = () => { clearTimeout(timer); timer = setTimeout(() => over(null), 9000); };     // nothing for a while: use this computer's copy
    arm();
    pendingClip = { id: shot.id, progress: (f) => { clip.pct = f; arm(); renderFootage(); }, done: over };
  }
  return clip;
}
const fileSafe = (text) => String(text || '').trim().replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '');
function footageName(clip) {
  // The code as it was when the walk was recorded; if there was none yet, the code on the form now.
  const current = S.capture && S.capture.clip === clip ? fileSafe(S.form.patient) : '';
  const d = clip.at;
  return (clip.code || current || 'walk') + '_' + clip.day + '_' + pad2(d.getHours()) + '-' + pad2(d.getMinutes()) + '-' + pad2(d.getSeconds()) + (/webm/.test(clip.blob.type) ? '.webm' : '.mp4');
}
function saveClip(clip) {
  if (!clip || !clip.blob) return;
  clip.savedAs = footageName(clip);
  download(clip.savedAs, clip.blob);
  // A session already saved for this walk learns the name of its footage.
  if (S.capture && S.capture.clip === clip && S.savedId) { const done = S.data.sessions.find((x) => x.id === S.savedId); if (done) { done.video = clip.savedAs; persist(); } }
  renderFootage();
}
function renderFootage() {
  const box = ui.footage, clip = S.capture && S.capture.clip;
  const show = !!clip && !S.job && !!cam && cam.mode === 'review' && !calEdit;
  box.hidden = !show;
  if (!show) return;
  const b = (text, cls, fn) => el('button', { class: 'btn small ' + cls, type: 'button', text, on: { click: fn } });
  const acts = [];
  let text;
  if (clip.state === 'wait') text = clip.pct !== null ? 'Getting the footage from the phone, ' + Math.round(100 * clip.pct) + '%…' : 'Getting the footage…';
  else if (clip.state === 'none') text = 'No footage: this browser cannot record video.';
  else {
    const what = clip.from === 'phone' ? 'Footage, recorded on the phone' : clip.from === 'computer' ? 'Footage, as this computer received it' : 'Footage';
    const tracked = trackedNow();
    text = (clip.savedAs ? what + ', saved to this computer as ' + clip.savedAs : what + ', kept only until the next walk unless you save it') + '.';
    if (tracked) text += ' The copy with tracking is saved as ' + tracked.name + '.';
    // The live reading skips frames when the computer cannot keep up; the footage has them all.
    const live = !(S.source && S.source.clip) && S.result && S.result.ok && S.result.quality && S.result.quality.fps;
    if (live && live < 25) text += ' The live reading used ' + Math.round(live) + ' frames a second; measuring again from the footage uses every frame.';
    acts.push(b(clip.savedAs ? 'Save it again' : 'Save the footage', clip.savedAs ? '' : 'primary', () => saveClip(clip)));
    if (typeof MediaRecorder !== 'undefined') acts.push(b(tracked ? 'Save the copy with tracking again' : 'Save a copy with tracking', '', () => trackedFromFootage(clip)));
    if (!(S.source && S.source.clip)) acts.push(b('Measure again from the footage', '', () => measureClip()));
  }
  box.replaceChildren(el('span', { text }), ...acts);
}
/** Run the frame-by-frame analysis on the footage: every frame, with the skeleton exactly on the picture.
    The first reading stays on screen until this one is ready. Resolves to whether it worked. */
async function measureClip(unasked) {
  const cap0 = S.capture, src0 = S.source, clip = cap0 && cap0.clip;
  if (!clip || !clip.blob || S.job || (src0 && src0.clip)) return false;
  let stopped = false;
  const hold = S.job = { cancel: () => { stopped = true; }, keep: true };
  Replay.reset();
  S.source = { kind: 'video', name: clip.savedAs || 'footage', clip: true };
  renderStage();
  say(unasked ? 'Now measuring from the footage, frame by frame…' : 'Opening the footage…');
  let done = await showVideo(clip.blob);
  if (S.job === hold) S.job = null;
  if (done && !stopped && S.capture === cap0) { shapeStage(ui.video.videoWidth, ui.video.videoHeight); done = await runTracking({ clip, keep: true }); } else done = false;
  if (done) { updateSaved(); renderSaveBar(); return true; }
  // Could not be played here, or stopped part-way: the first reading stays as it is.
  if (S.capture === cap0 && S.source && S.source.clip) {
    S.source = src0;
    ui.video.removeAttribute('src'); ui.video.load();
    shapeStage(cap0.W, cap0.H);
    say(stopped || /^Stopped/.test(ui.status.textContent) ? 'Stopped. The reading from the live picture stays.' : 'The footage could not be measured here, so the reading from the live picture stays.');
    renderStage();
    Replay.play(true);
  }
  return false;
}
/** A walk whose live reading was saved before the reading from the footage was ready: the saved
    session is brought up to date, unless the form has moved on to someone else meanwhile. */
function updateSaved() {
  const cap = S.capture, id = cap && cap.replaces, i = id ? S.data.sessions.findIndex((x) => x.id === id) : -1;
  if (i < 0 || !measured(S.result)) return;
  const old = S.data.sessions[i], f = S.form;
  if (old.patient !== f.patient.trim() || old.side !== f.side || (old.heightCm || null) !== (parseFloat(f.heightCm) || null)) return;
  if ((old.activity || 'walk') !== (S.result.activity || 'walk')) return;
  const fresh = sessionFrom(S.result, { patient: old.patient, date: old.date, side: old.side, note: old.note || '', heightCm: String(old.heightCm || ''), stepCm: String(old.stepCm || '') }, old.source);
  fresh.id = old.id; fresh.savedAt = old.savedAt;
  S.data.sessions[i] = fresh;
  cap.replaces = null; S.savedId = fresh.id;
  persist();
  toast('The saved session now holds the reading from the footage.');
}

/* ------------------------------------------------------------------ the second video: the footage with the tracking drawn on */
const canBurn = () => !!(S.capture && S.capture.tracks && S.capture.tracks.length && S.source && S.source.kind === 'video' && typeof MediaRecorder !== 'undefined');
/* What the drawing depends on. If any of it changes, a copy made earlier no longer matches the screen. */
const burnKey = () => S.form.side + '|' + S.form.camera + '|' + S.form.activity + '|' + ((S.capture && S.capture.pick) || 0) + '|' + calSig(S.capture && S.capture.cal);
const trackedNow = () => { const t = S.capture && S.capture.tracked; return t && t.key === burnKey() ? t : null; };
/** Make the copy from the video on the stage and save it beside the footage. Resolves to whether it was made. */
async function saveTracked() {
  const cap = S.capture;
  if (S.job || !canBurn()) return false;
  const have = trackedNow();
  if (have) { download(have.name, have.blob); return true; }       // already made for what is on screen: save it again
  const v = ui.video, ctrl = new AbortController(), at = v.currentTime, key = burnKey();
  v.pause();
  const job = S.job = { cancel: () => ctrl.abort(), keep: true, copy: true };
  renderStage(); setProgress(0);
  say('Making the copy with the tracking drawn on. The walk plays through once at its own speed…');
  let blob = null;
  try { blob = await burnVideo(v, ui.burn, { signal: ctrl.signal, progress: setProgress }); } catch (e) { blob = null; }
  if (S.job !== job) return false;
  S.job = null; setProgress(null);
  if (blob && S.capture === cap) {
    const name = walkStem() + '_tracking' + (/webm/.test(blob.type) ? '.webm' : '.mp4');
    cap.tracked = { name, blob, key };
    download(name, blob);
    // After a live walk the line under the player lists both files; for a chosen video this line is the only place.
    say(cap.clip ? 'Done. Play it back to check that the skeleton follows the patient.' : 'The copy with tracking is saved as ' + name + '.');
  } else say(ctrl.signal.aborted ? 'Stopped. The copy with tracking was not made.' : 'The copy with tracking could not be made in this browser.');
  await seekTo(v, at);
  renderStage(); Replay.refresh();
  return !!blob;
}
/** For a live walk: measure from the footage first, so the skeleton sits exactly on the picture, then make the copy.
    unasked: this follows a walk by itself because the box is ticked, so it gives way if the user has moved on. */
async function trackedFromFootage(clip, unasked) {
  const mine = () => !!cam && cam.mode === 'review' && !!S.capture && S.capture.clip === clip && !S.job;
  if (!mine() || typeof MediaRecorder === 'undefined') return;
  if (!(S.source && S.source.clip) && !(await measureClip(unasked))) return;
  if (mine() && canBurn()) await saveTracked();
}
function finishCamera() {
  const me = cam;
  if (!me || !me.recording) return;
  const frames = me.frames;
  me.recording = false;
  if (frames.length < 20) { me.frames = []; dropFootage(me); say('That recording was too short to measure. Press Start recording and record ' + (S.form.activity === 'cycle' ? '20 seconds or more of pedalling.' : S.form.activity === 'stairs' ? 'the whole flight of stairs.' : 'a longer walk.')); renderStage(); return; }
  liveRun++;
  me.mode = 'review';
  const clip = finishFootage(me);
  // How much of the walk arrived softer than the camera's own picture (a wireless link does that while it settles or struggles).
  const full = me.longs.reduce((a, b) => Math.max(a, b), me.fullLong || 0), soft = me.longs.filter((x) => x < 0.7 * full).length;
  S.capture = { frames, people: null, person: 0, W: me.refW, H: me.refH, duration: frames[frames.length - 1].t, softPct: Math.round(100 * soft / Math.max(1, me.longs.length)), clip, cal: calSnapshot(me) };
  S.source = { kind: 'camera', name: me.kind === 'phone' ? 'Phone camera' : 'Live camera' };
  compute();
  me.done = doneText();
  say(me.done);
  Replay.play(true);
}
/* A camera that nobody is using is switched off. Once a walk is recorded and its footage is in
   hand, the camera is let go of: a camera on this computer stops (its light goes out), and a phone
   is told that the computer has finished, at which it turns its own camera off. Record another walk
   opens the same camera again; its calibration is kept. */
const WALK_DONE = 'Walk measured from the live picture.';
/** What the status line says once a live recording has been read: what was measured, or that nothing could be. */
function doneText() {
  const stairs = S.form.activity === 'stairs', cycle = S.form.activity === 'cycle';
  if (!measured(S.result)) return 'Recorded from the live picture, but ' + (cycle ? 'no pedalling could be measured' : stairs ? 'no stairs could be measured' : 'the walk could not be measured') + '. The results below say why.';
  return cycle ? 'Pedalling measured from the live picture.' : stairs ? 'Stairs measured from the live picture.' : WALK_DONE;
}
function releaseCamera(me) {
  if (cam !== me || me.mode !== 'review' || me.released) return;        // not if the next walk has already been started
  me.released = true;
  stayAwake(false);
  const stream = me.stream;
  if (me.kind === 'local') { if (stream) stream.getTracks().forEach((t) => t.stop()); }
  else if (me.link) { me.link.close(); me.link = null; me.up = false; }
  me.stream = null;
  if (stream && ui.video.srcObject === stream) ui.video.srcObject = null;
  // Say so, unless the status line has moved on to something else meanwhile.
  const done = me.done || WALK_DONE;
  if (ui.status.textContent === done) say(done + (me.kind === 'phone' ? ' The phone’s camera is off until the next ' : ' The camera is off until the next ') + (S.form.activity === 'walk' ? 'walk.' : 'recording.'));
}
/** Back from the results to the live picture. The camera was switched off when the last walk was
    done, so it is opened again: the same one, and a phone is called back. */
function recordAgain() {
  const me = cam;
  if (!me || me.mode !== 'review') return;
  if (S.job) S.job.cancel();
  Replay.reset();
  S.capture = null; S.result = null; S.savedId = null;
  S.source = { kind: 'camera', name: me.kind === 'phone' ? 'Phone camera' : 'Live camera' };
  me.frames = []; me.longs = []; me.t0 = null; me.recording = false;
  renderResults();
  if (me.kind === 'local' && me.gone) { openCamera(); return; }       // it was unplugged meanwhile: start afresh
  if (me.released) {
    const resume = { calRestored: me.calRestored };
    if (me.kind === 'local') openCamera(me.deviceId); else openPhone();
    if (cam && cam !== me) cam.resume = resume;
    return;
  }
  if (me.kind === 'phone' && !(me.stream && me.up)) { me.mode = 'pair'; shapeStage(0, 0); say(''); renderStage(); return; }
  me.mode = 'starting';
  renderStage();
  attach(me);
}
function closeCamera(quiet) {
  if (!cam) return;
  const me = cam;
  closeCalibration();
  cam = null; liveRun++;
  stayAwake(false);
  if (me.recording) dropFootage(me);
  if (me.link) me.link.close();
  if (me.stream && me.kind === 'local') me.stream.getTracks().forEach((t) => t.stop());
  ui.video.srcObject = null;
  if (quiet) return;
  if (S.job) S.job.cancel();
  ui.video.removeAttribute('src'); ui.video.load();
  S.source = null; S.capture = null; S.result = null;
  say(''); shapeStage(0, 0); Replay.paint(0);
  renderStage(); renderResults();
}

/* ------------------------------------------------------------------ results */
function tile(k, v, unit, d) { return el('div', { class: 'tile' }, el('div', { class: 'k', text: k }), el('div', { class: 'v' }, v, unit ? el('small', { class: unit === '°' ? 'deg' : '', text: unit }) : null), d ? el('div', { class: 'd', text: d }) : null); }
function meter(name, pct) { return el('div', { class: 'meter' }, el('span', { text: name }), el('span', { class: 'num', text: Math.round(pct) + '%' }), el('div', { class: 'bar' }, el('i', { style: 'width:' + clamp(pct, 0, 100) + '%' }))); }

function checkSection(r, L) {
  const lvl = verdict(r), q = r.quality;
  const title = lvl === 'good' ? 'Tracking looks good' : lvl === 'warn' ? 'Usable, with cautions' : 'Not enough to rely on';
  const viewWords = r.view === 'side' ? 'Read as a side view' : 'Read as a front or back view';
  const bike = r.activity === 'cycle', seen = bike && r.cycling ? r.cycling.leg : null;
  const sub = viewWords + (S.form.camera === 'auto' ? ', detected automatically. ' : '. ') + (q.fps ? Math.round(q.fps) + ' frames per second analysed.' : '');
  const order = { bad: 0, warn: 1, info: 2 };
  const flags = q.flags.slice().sort((a, b) => order[a.level] - order[b.level]);
  return el('section', { class: 'section' },
    el('h2', { text: 'Tracking check' }),
    S.capture && S.capture.simulated ? (bike
      ? el('p', { class: 'callout' }, el('strong', { text: 'Simulated rider. ' }), 'These numbers come from a computer-made stick figure on an exercise bike, with an ankle that does not move on the side toward the camera, to show what a session looks like. They are not from a patient.')
      : el('p', { class: 'callout' }, el('strong', { text: 'Simulated walker. ' }), 'These numbers come from a computer-made stick figure with a deliberately uneven ' + (r.activity === 'stairs' ? 'way of taking stairs' : 'walk') + ', to show what a session looks like. They are not from a patient.')) : null,
    el('div', { class: 'verdict' }, el('span', { class: 'badge ' + (lvl === 'good' ? '' : lvl), 'aria-hidden': 'true', text: lvl === 'good' ? '✓' : '!' }), el('div', {}, el('strong', { text: title }), el('span', { class: 'note', text: sub }))),
    flags.length ? el('ul', { class: 'flags' }, flags.map((f) => el('li', { text: f.text }))) : null,
    el('div', { class: 'meters' },
      meter('Body found in the frames', q.poseFoundPct),
      // On a bike only the leg toward the camera can be in clear view, so only that one is rated.
      q.legVisibility && (!bike || seen === L.a) ? meter(L.A + ' leg in clear view', 100 * q.legVisibility[bike ? q.trackedAs || L.a : L.a]) : null,
      q.legVisibility && (!bike || seen === L.b) ? meter(L.B + ' leg in clear view', 100 * q.legVisibility[bike ? q.trackedAs || L.b : L.b]) : null),
    calBlock(r));
}
/** How the camera was calibrated for this walk, in the same shape as the tracking verdict above it. */
function calBlock(r) {
  const c = calSummary(r, S.capture);
  return [
    el('h3', { class: 'sub', text: 'Calibration' }),
    el('div', { class: 'verdict' }, el('span', { class: 'badge ' + (c.tone === 'good' ? '' : 'warn'), 'aria-hidden': 'true', text: c.tone === 'good' ? '✓' : '!' }), el('div', {}, el('strong', { text: c.title }), el('span', { class: 'note', text: c.sub }))),
    el('ul', { class: 'flags' }, c.lines.map((t) => el('li', { text: t }))),
  ];
}

function sideSections(r, L) {
  const t = r.timing, l = r.lengths, a = r.angles, hasM = isNum(l.speedMps);
  const stepLen = (s) => (l.stepLengthM ? 100 * l.stepLengthM[s] : l.stepLength[s]);
  const rows = [
    { label: 'Step time', unit: 's', d: 2, a: t.stepTime[L.a], b: t.stepTime[L.b], more: 'longer' },
    { label: 'Time on the ground', unit: 's', d: 2, a: t.stanceTime[L.a], b: t.stanceTime[L.b], more: 'longer' },
    { label: 'Time in the air', unit: 's', d: 2, a: t.swingTime[L.a], b: t.swingTime[L.b], more: 'longer' },
    { label: 'Step length', unit: l.stepLengthM ? 'cm' : 'leg lengths', d: l.stepLengthM ? 0 : 2, a: stepLen(L.a), b: stepLen(L.b), from: [l.stepLength[L.a], l.stepLength[L.b]], more: 'longer' },
    { label: 'Knee bend range', unit: '°', d: 0, a: a.knee[L.a] ? a.knee[L.a].range : null, b: a.knee[L.b] ? a.knee[L.b].range : null, more: 'larger' },
    { label: 'Hip range', unit: '°', d: 0, a: a.hip[L.a] ? a.hip[L.a].range : null, b: a.hip[L.b] ? a.hip[L.b].range : null, more: 'larger' },
  ];
  const curve = (joint, s) => a[joint][s];
  const series = (joint) => [
    { name: L.A, color: 'var(--p)', curve: curve(joint, L.a), liftPct: t.stancePct[L.a] },
    { name: L.B, color: 'var(--i)', curve: curve(joint, L.b), liftPct: t.stancePct[L.b] },
  ];
  const liftNote = ' The shaded band is the spread between strides; the short marks on the bottom edge show when each foot lifts off.';
  return [
    el('section', { class: 'section' },
      el('h2', { text: 'Walking pattern' }),
      el('div', { class: 'tiles' },
        tile('Cadence', fix(t.cadence, 0), 'steps/min'),
        tile('Walking speed', fix(hasM ? l.speedMps : l.speed, 2), hasM ? 'm/s' : 'leg lengths/s', hasM ? (l.scale === 'marks' ? 'by the calibrated floor marks' : 'approximate, scaled from height') : 'calibrate, or add height, for metres per second'),
        tile('Double support', fix(t.doubleSupportPct, 0), '% of stride', 'both feet on the ground'),
        tile('Stride time variability', isNum(t.strideTimeCv) ? fix(t.strideTimeCv, 1) : '–', isNum(t.strideTimeCv) ? '%' : '', isNum(t.strideTimeCv) ? 'spread from stride to stride' : 'needs at least 4 strides'),
        tile(a.trunkLeanForward < -0.5 ? 'Trunk backward lean' : 'Trunk forward lean', fix(Math.abs(a.trunkLeanForward), 0), '°', 'average, from upright'),
        tile('Strides measured', t.strides[L.a] + ' + ' + t.strides[L.b], '', L.A.toLowerCase() + ' + ' + L.B.toLowerCase())),
      footfallChart(r, L),
      differenceChart(rows, L)),
    el('section', { class: 'section' },
      el('h2', { text: 'Joint movement through the stride' }),
      el('p', { class: 'lede', text: a.bothWays ? 'Each leg is measured from the passes where it was the leg nearest the camera.' : 'Only one walking direction was filmed, so one leg was always on the far side of the body and its angles are less exact.' }),
      cycleChart({ title: 'Knee bend', sub: '0° is a straight knee.' + liftNote, series: series('knee') }),
      cycleChart({ title: 'Hip angle', sub: 'Thigh relative to the trunk. Positive is the thigh forward of the trunk line, negative behind it.', series: series('hip') })),
  ];
}

function frontSections(r, L) {
  const b = r.balance;
  const toward = (v) => { if (!isNum(v) || Math.abs(v) < 0.05) return 'upright on average'; const left = v > 0; return 'toward the ' + (L.sided ? ((left ? 'left' : 'right') === S.form.side ? 'prosthetic' : 'intact') : (left ? 'left' : 'right')) + ' side, on average'; };
  return [
    el('section', { class: 'section' },
      el('h2', { text: 'Balance' }),
      el('p', { class: 'lede', text: 'Measured from how the trunk, hips and feet move side to side. These describe steadiness while walking; they are not the same as a force-plate balance test.' }),
      el('div', { class: 'tiles' },
        tile('Trunk lean', fix(Math.abs(b.trunkLeanMean), 1), '°', toward(b.trunkLeanMean)),
        tile('Trunk sway', fix(b.trunkSwayRange, 1), '°', b.perStride ? 'side-to-side range each stride' : 'side-to-side range over the walk'),
        tile('Shoulder tilt', fix(b.shoulderTiltRange, 1), '°', b.perStride ? 'range each stride' : 'range over the walk'),
        tile('Pelvic tilt', fix(b.pelvicTiltRange, 1), '°', (b.perStride ? 'range each stride' : 'range over the walk') + '; rough, the hips sit close together in the picture'),
        tile('Stance width', isNum(b.stanceWidthCm) ? fix(b.stanceWidthCm, 0) : fix(100 * b.stanceWidth, 0), isNum(b.stanceWidthCm) ? 'cm' : '% of leg length', 'sideways distance between the ankles'),
        tile('Cadence', fix(b.cadence, 0), isNum(b.cadence) ? 'steps/min' : '', isNum(b.cadence) ? '' : 'no steady rhythm found')),
      swayChart(r, L),
      el('p', { class: 'note', style: 'margin-top:14px', text: 'Step timing, left and right differences and joint angles need a video from the side.' })),
  ];
}

/* ------------------------------------------------------------------ results: stairs */
/** A tile whose value is a word, not a number. */
function wordTile(k, word, d) { const t = tile(k, word, '', d); t.querySelector('.v').classList.add('word'); return t; }
const WAYS = [['up', 'Going up', 'going up'], ['down', 'Coming down', 'coming down']];
function stairsSections(r, L) {
  const side = r.view === 'side', st = r.stairs, out = [];
  const legWord = (s) => (s === L.a ? L.A : L.B).toLowerCase();
  out.push(el('section', { class: 'section' },
    el('h2', { text: 'On the stairs' }),
    el('p', { class: 'lede', text: 'Going up and coming down are measured apart. ' + (r.footfalls ? 'Each foot is followed from one step to the next, and the steps are counted a second time from the way the trunk rises.' : 'The steps are read from the way the trunk rises and sinks: one rise or fall for each step.')
      + (isNum(st.step.cm) ? ' One step is ' + (+st.step.cm.toFixed(1)) + ' cm high, as entered' + (isNum(st.step.depthCm) ? ', and looks about ' + st.step.depthCm + ' cm deep in the picture.' : '.')
        : isNum(st.step.seenCm) ? ' By the patient’s height, one step looks about ' + st.step.seenCm + ' cm high' + (isNum(st.step.depthCm) ? ' and ' + st.step.depthCm + ' cm deep.' : '.') : '') }),
    r.footfalls ? footfallChart(r, L) : null,
    trunkChart(r)));
  for (const [w, Title, way] of WAYS) {
    const m = st[w];
    if (!m) continue;
    if (m.source === 'trunk') {
      // The legs could not be followed: what the trunk shows, and nothing that needs a leg.
      const tiles = [
        tile(w === 'up' ? 'Steps climbed' : 'Steps descended', String(m.steps), '', m.flights > 1 ? 'in ' + m.flights + ' flights' : 'in one flight'),
        tile('Pace', fix(m.pace, 0), isNum(m.pace) ? 'steps/min' : '', 'steps of the stairs each minute'),
        tile(w === 'up' ? 'Climbing speed' : 'Speed of descent', fix(m.speedMps, 2), isNum(m.speedMps) ? 'm/s' : '', isNum(m.speedMps) ? 'straight ' + w + ', from the step height' : 'enter the height of one step'),
      ];
      if (isNum(m.trunkLeanForward)) tiles.push(tile(m.trunkLeanForward < -0.5 ? 'Trunk backward lean' : 'Trunk forward lean', fix(Math.abs(m.trunkLeanForward), 0), '°', 'average, from upright'));
      out.push(el('section', { class: 'section' }, el('h2', { text: Title }), el('div', { class: 'tiles' }, tiles),
        el('p', { class: 'note', style: 'margin-top:14px', text: 'Read from the trunk alone, because the legs could not be followed ' + way + ' (the Tracking check says why). The stepping pattern, how long each foot stands on a step, and knee and hip bend are not given.' })));
      continue;
    }
    const pattern = m.pattern === 'stepTo' ? wordTile('Stepping pattern', PATTERN_WORDS.stepTo, 'both feet on every step, ' + legWord(m.lead) + ' leg first')
      : m.pattern === 'alternate' ? wordTile('Stepping pattern', PATTERN_WORDS.alternate, 'one foot on each step')
      : m.pattern === 'mixed' ? wordTile('Stepping pattern', PATTERN_WORDS.mixed, 'some steps with one foot, some with both')
      : wordTile('Stepping pattern', '–', 'too few steps to tell');
    const tiles = [
      tile(w === 'up' ? 'Steps climbed' : 'Steps descended', String(m.steps), '', m.flights > 1 ? 'in ' + m.flights + ' flights' : 'in one flight'),
      tile('Pace', fix(m.pace, 0), 'steps/min', 'steps of the stairs each minute'),
      pattern,
      tile(w === 'up' ? 'Climbing speed' : 'Speed of descent', fix(m.speedMps, 2), isNum(m.speedMps) ? 'm/s' : '', isNum(m.speedMps) ? 'straight ' + w + ', from the step height' : 'enter the height of one step'),
    ];
    const charts = [];
    if (side) {
      tiles.push(tile('Both feet down', fix(m.doubleSupportPct, 0), '% of the time', r.quality.flags.some((f) => f.code === 'coarse_landings' || f.code === 'shaky_feet') ? 'on the stairs; rough in this video' : 'on the stairs'),
        tile(m.trunkLeanForward < -0.5 ? 'Trunk backward lean' : 'Trunk forward lean', fix(Math.abs(m.trunkLeanForward), 0), '°', 'average, from upright'));
      const ang = (joint, key) => (s) => (m[joint] && m[joint][s] ? m[joint][s][key] : null);
      const row = (label, unit, d, get, more) => ({ label, unit, d, a: get(L.a), b: get(L.b), more });
      charts.push(differenceChart([
        row('Step time', 's', 2, (s) => m.stepTime[s], 'longer'),
        row('Time on a step', 's', 2, (s) => m.stanceTime[s], 'longer'),
        row('Time in the air', 's', 2, (s) => m.swingTime[s], 'longer'),
        row('Peak knee bend', '°', 0, ang('knee', 'peak'), 'larger'),
        row('Knee bend at landing', '°', 0, ang('knee', 'atLanding'), 'larger'),
        row('Hip range', '°', 0, ang('hip', 'range'), 'larger'),
      ], L, { title: 'Side-to-side differences, ' + way, more: ' On one flight of stairs, a difference in timing between the legs smaller than about 0.1 seconds is within what the video can show.' }));
      const series = (joint) => [L.a, L.b].map((s, i) => ({ name: i ? L.B : L.A, color: i ? 'var(--i)' : 'var(--p)', curve: m[joint] ? m[joint][s] : null, liftPct: m[joint] && m[joint][s] ? m[joint][s].liftPct : null }));
      const cyc = { one: 'step cycle', many: 'step cycles', axis: 'share of the step cycle, from one landing of the foot to its next', axisShort: 'share of the step cycle, landing to landing' };
      const far = m.farLeg ? ' The ' + legWord(m.farLeg) + ' leg was on the far side of the body here, so its angles are less exact.' : '';
      charts.push(
        cycleChart(Object.assign({ title: 'Knee bend, ' + way, sub: '0° is a straight knee. The shaded band is the spread between step cycles; the short marks on the bottom edge show when each foot leaves its step.' + far, series: series('knee') }, cyc)),
        cycleChart(Object.assign({ title: 'Hip angle, ' + way, sub: 'Thigh relative to the trunk. Positive is the thigh forward of the trunk line.', series: series('hip') }, cyc)));
    } else {
      const b = m.balance;
      const toward = (v) => { if (!isNum(v) || Math.abs(v) < 0.05) return 'upright on average'; const left = v > 0; return 'toward the ' + (L.sided ? ((left ? 'left' : 'right') === S.form.side ? 'prosthetic' : 'intact') : (left ? 'left' : 'right')) + ' side, on average'; };
      const knee = (s) => { const v = b.kneeIn[s]; return tile(cap1(legWord(s)) + ' knee', fix(Math.abs(v), 0), isNum(v) ? '°' : '', !isNum(v) ? 'could not be measured' : Math.abs(v) < 1.5 ? 'on the line from hip to ankle' : (v > 0 ? 'inside' : 'outside') + ' the line from hip to ankle'); };
      tiles.push(
        tile('Trunk lean', fix(Math.abs(b.trunkLeanMean), 1), '°', toward(b.trunkLeanMean)),
        tile('Trunk sway', fix(b.trunkSwayRange, 1), '°', 'side-to-side range each pair of steps'),
        tile('Pelvic tilt', fix(b.pelvicTiltRange, 1), '°', 'range each pair of steps; rough, the hips sit close together in the picture'),
        tile('Width between the feet', isNum(b.stanceWidthCm) ? fix(b.stanceWidthCm, 0) : fix(100 * b.stanceWidth, 0), isNum(b.stanceWidthCm) ? 'cm' : '% of leg length', 'sideways, where they stand on the steps'),
        knee(L.a), knee(L.b));
      charts.push(el('p', { class: 'note', style: 'margin-top:14px', text: 'Step time: ' + legWord(L.a) + ' leg ' + fix(m.stepTime[L.a], 2) + ' s, ' + legWord(L.b) + ' leg ' + fix(m.stepTime[L.b], 2) + ' s. The patient was ' + (m.facing === 'away' ? 'seen from behind' : 'facing the camera') + '.' }));
    }
    out.push(el('section', { class: 'section' }, el('h2', { text: Title }), el('div', { class: 'tiles' }, tiles), charts));
  }
  const sway = side ? null : swayChart(r, L);
  if (sway) out.push(el('section', { class: 'section' },
    el('h2', { text: 'Balance on the stairs' }),
    sway,
    el('p', { class: 'note', style: 'margin-top:14px', text: 'How long each foot stands on a step, and knee and hip bend, need a video from the side.' })));
  return out;
}
function stairsMethodNote(r) {
  const side = r.view === 'side';
  return el('details', { class: 'method' },
    el('summary', { text: 'How these numbers are made, and how far to trust them' }),
    el('p', { text: 'A body-tracking model marks the joints in every frame. On stairs a foot that bears weight stands still on its step, so the toes of each foot are followed from one resting place to the next. How high each resting place is gives the steps, and whether the feet alternate or meet on every step. Going up and coming down are measured apart.' }),
    side ? el('p', { text: 'The moment a foot leaves a step or lands on the next cannot be read straight off an ordinary video: close to its place, a foot that is still arriving looks the same as one at rest. The page reads when the foot is clearly on its way and works the two moments out from that, taking a foot to speed up and slow down the way feet were seen to on level ground. A patient who sets the foot down very slowly reads as landing a little early, so time on a step reads a little long. Both legs, and every visit, are read the same way.' })
      : el('p', { text: 'From the foot of the stairs a foot is moving toward or away from the camera as it lands, which cannot be seen, so how long each foot stands on a step is not reported from this view. The knee figure is the angle at the knee between thigh and shank as the picture shows it, while that leg bears weight (the frontal plane projection angle used in movement screening). It is not the anatomical varus or valgus angle, and it grows as the knee bends. Steps on the level floor before or after the stairs cannot be told apart from stairs in this view: start and stop the recording with the patient at the stairs.' }),
    el('p', { text: 'The steps are counted a second time without the feet. The trunk goes up a flight one step at a time: it rises while a leg pushes and waits while the other leg is brought up, so each rise is one step (and each fall, coming down). The trunk is the part of the body a camera follows best. Where the two readings disagree, where neither leg was in clear view, or where the feet’s rhythm does not fit the trunk’s, the page gives the steps and the pace from the trunk alone and nothing for either leg.' }),
    el('p', { text: 'In this tool’s checks on simulated stair walkers, filmed as the Filming guide describes, step counts and the stepping pattern came out right on steps of ordinary height. On steps lower than about 13 cm the count from the feet was sometimes one step off, and the page then says so. The count from the trunk was right in every one of those checks.' }),
    el('p', { text: 'On one real recording, a flight filmed from the side through a railing, the body tracking could not follow the legs: it drew both on one leg, or along a bar of the railing. The count and the pace from the trunk matched the footfalls read off the frames by hand (four steps each way, about 55 a minute), and nothing was reported for the legs. That is one recording of one person.' }),
    side ? el('p', { text: 'In a simulated video of ordinary sharpness, lift-offs were typically within about 0.02 seconds, a leg’s step time averaged over a flight within about 0.02 seconds, and knee and hip angles within about 5 degrees for the leg nearer the camera. Landings coming down were typically within about 0.03 seconds. Going up they read early: by about 0.1 seconds with the feet alternating, and by 0.1 to 0.2 seconds with one step at a time, in both legs alike. Time on a step then reads long by as much and both feet down by 10 to 20 points, and less so in a sharper video. The difference between the legs held better: it was within about 0.1 seconds nine times in ten. Whether real feet arrive on a step the way the simulated ones do is not known.' }) : null,
    el('p', { text: 'Very little stair-walking data has been published to compare with. The timing of each foot and the joint angles on stairs have not yet been checked on real footage, and nothing here has been tested against a gait laboratory or pressure insoles, or on prosthetic limbs. Treat differences between the legs smaller than about 0.1 seconds or 5 degrees as noise, compare time on a step only between videos filmed alike, and record several trips up and down.' }),
    el('p', { text: 'The camera has to stand still. A camera that leans makes the trunk lean by as much, so mark an upright when calibrating. The height of one step, when entered, gives the climbing speed.' }),
    el('p', { text: 'The numbers are most useful for following one patient over time, filmed the same way at each visit. Gait Tracker is a tool and can make mistakes: check its numbers against the video and your own judgement before relying on them. It is not a medical device and does not replace a clinical gait assessment.' }));
}

/* ------------------------------------------------------------------ results: cycling */
/** The leg a cycling recording measured, in the page's words: "Prosthetic leg (left)", "Left leg". */
function cycleLeg(leg, L) {
  const first = leg === L.a;
  return { name: first ? L.A : L.B, color: first ? 'var(--p)' : 'var(--i)', words: (first ? L.A : L.B).toLowerCase() + ' leg' + (L.sided ? ' (' + (leg === 'L' ? 'left' : 'right') + ')' : '') };
}
function cycleSections(r, L) {
  const c = r.cycling, leg = cycleLeg(c.leg, L), cm = isNum(c.pelvis.upDownCm);
  const cyc = { one: 'turn', many: 'turns', axis: 'share of one turn of the pedals, from the foot’s highest point round to the next', axisShort: 'share of one turn, top to top' };
  const series = (joint) => [{ name: leg.name + ' leg', color: leg.color, curve: c.curves[joint] }];
  const steady = !isNum(c.unevenPct) ? '' : c.unevenPct < 3 ? 'steady' : c.unevenPct < 7 ? 'fairly steady' : 'uneven';
  return [
    el('section', { class: 'section' },
      el('h2', { text: 'Pedalling' }),
      el('p', { class: 'lede', text: 'Measured on the ' + leg.words + ', the one toward the camera.' }),
      el('div', { class: 'tiles' },
        tile('Pedalling rate', fix(c.cadence, 0), 'turns/min', 'the usual rate; ' + fix(c.cadenceLow, 0) + ' to ' + fix(c.cadenceHigh, 0) + ' for most of the recording'),
        tile('Turns measured', String(c.turns), '', 'whole turns of the pedals'),
        tile('Change from turn to turn', isNum(c.unevenPct) ? fix(c.unevenPct, 1) : '–', isNum(c.unevenPct) ? '%' : '', isNum(c.unevenPct) ? steady + ': how much the time of a turn usually differs from the one before' : 'needs turns that follow one another'),
        tile('Trunk forward lean', fix(c.trunkLean, 0), '°', 'average, from upright')),
      cadenceChart(r)),
    el('section', { class: 'section' },
      el('h2', { text: 'Joint movement through one turn' }),
      el('p', { class: 'lede', text: 'The ' + leg.words + ', as the picture shows it from the side. Each turn starts with the foot at its highest.' }),
      el('div', { class: 'tiles' },
        tile('Knee bend, most', fix(c.knee.top, 0), '°', 'as the pedal comes over the top'),
        tile('Knee bend, least', fix(c.knee.bottom, 0), '°', 'near the bottom of the stroke; 0° is a straight knee'),
        tile('Hip range', fix(c.hip.range, 0), '°', fix(c.hip.least, 0) + '° to ' + fix(c.hip.most, 0) + '° between thigh and trunk'),
        tile('Ankle movement', fix(c.ankle.range, 0), '°', 'change in the angle between shin and foot'),
        tile('Hip on the saddle', cm ? fix(c.pelvis.upDownCm, 1) : fix(c.pelvis.upDownPct, 1), cm ? 'cm' : '% of leg length', 'up and down with each turn' + (cm ? ', scaled from height' : '') + '; ' + (cm ? fix(c.pelvis.foreAftCm, 1) + ' cm' : fix(c.pelvis.foreAftPct, 1) + '%') + ' forward and back'),
        tile('Trunk rocking', fix(c.trunkRock, 1), '°', 'how far the lean of the trunk changes with each turn')),
      cycleChart(Object.assign({ title: 'Knee bend', sub: '0° is a straight knee. The shaded band is the spread between turns.', series: series('knee') }, cyc)),
      cycleChart(Object.assign({ title: 'Hip bend', sub: 'The angle between thigh and trunk: 0° is the thigh in line with the trunk.', series: series('hip') }, cyc)),
      cycleChart(Object.assign({ title: 'Ankle', sub: 'The angle between shin and foot. An ankle that does not move, as in most prosthetic feet, shows as a nearly flat line.', series: series('ankle'), free: true }, cyc))),
  ];
}
function cycleMethodNote() {
  return el('details', { class: 'method' },
    el('summary', { text: 'How these numbers are made, and how far to trust them' }),
    el('p', { text: 'A body-tracking model marks the joints in every frame. A turn of the pedals is counted from one moment the ankle toward the camera is at its highest to the next, so the count does not depend on finding the centre of the pedals. The pedalling rate is the number of those turns each minute. Knee, hip and ankle angles are read in every frame and laid over one another turn by turn.' }),
    el('p', { text: 'Only the leg toward the camera is measured. The other leg is behind the bike and behind the near leg for most of every turn. The tracking model still draws it, but as a guess that follows the leg it can see, so it is shown as a thin broken line and is not reported. To compare the legs, film once from each side of the bike, with the same saddle height and resistance and at about the same rate, and save both rides under the same patient code and date. The History page then lays the two legs side by side.' }),
    el('p', { text: 'In this tool’s checks on a simulated rider, in a video of ordinary sharpness, every turn was counted, the pedalling rate came out within about half a turn a minute, and knee and hip angles within about 2 to 3 degrees. On two real recordings of a rider on an exercise bike, one filmed from each side, the turns it found matched, one for one, a separate count made from the picture alone, without the tracking model. The angles have not been checked against a second measurement such as a motion laboratory or a goniometer, and not on prosthetic limbs.' }),
    el('p', { text: 'The angles are the ones the picture shows from the side. With the camera at an angle to the bike, or a knee that moves outward as it bends, they read smaller than the joint angles themselves. The ankle is the roughest of the three: it rests on where the model puts the toes, which a shoe hides.' }),
    el('p', { text: 'The pedalling rate and the joint angles do not depend on calibration. Trunk lean depends on the camera being level, so mark an upright when calibrating. How far the hip moves on the saddle is given in centimetres when the patient’s height is entered, and is approximate.' }),
    el('p', { text: 'The numbers are most useful for following one patient over time, filmed the same way at each visit, on the same bike with the same settings. Gait Tracker is a tool and can make mistakes: check its numbers against the video and your own judgement before relying on them. It is not a medical device and does not replace a clinical assessment.' }));
}
/** The note on method that goes with what was measured. */
const methodFor = (r) => (r.activity === 'stairs' ? stairsMethodNote(r) : r.activity === 'cycle' ? cycleMethodNote() : methodNote());

function methodNote() {
  return el('details', { class: 'method' },
    el('summary', { text: 'How these numbers are made, and how far to trust them' }),
    el('p', { text: 'A body-tracking model marks the joints in every frame. From the side, a foot is counted as landing when its ankle is furthest ahead of the pelvis and as lifting off when it is furthest behind. Everything else is built from those moments and from the joint positions.' }),
    el('p', { text: 'In published tests of this approach on adults without amputation, timing was on average within about 0.02 seconds of a motion-capture laboratory and hip and knee angles within about 4 to 6 degrees. This tool has not been tested against a laboratory, and not on prosthetic limbs, where tracking models can lose the ankle. Treat differences smaller than about 0.03 seconds or 5 degrees as noise.' }),
    el('p', { text: 'Calibration sets the scale of the picture and its level. It does not make the tracking itself more exact: a skeleton that sits wrongly on the patient gives wrong numbers however carefully the camera is calibrated.' }),
    el('p', { text: 'The numbers are most useful for following one patient over time, filmed the same way at each visit. Gait Tracker is a tool and can make mistakes: check its numbers against the video and your own judgement before relying on them. It is not a medical device and does not replace a clinical gait assessment.' }));
}

/** The sections under the tracking check: what was measured, or why nothing was. */
function resultSections(r, L) {
  if (r.activity === 'stairs') {
    if (measured(r)) return stairsSections(r, L);
    return [el('section', { class: 'section' }, el('h2', { text: 'No stairs were measured' }), el('p', { class: 'lede', text: 'The points above explain why. If this recording shows a walk on level ground, choose Walking on the level under Session details.' }))];
  }
  if (r.activity === 'cycle') {
    if (measured(r)) return cycleSections(r, L);
    return [el('section', { class: 'section' }, el('h2', { text: 'No pedalling was measured' }), el('p', { class: 'lede', text: 'The points above explain why. If this recording shows a walk or stairs, choose that under Session details.' }))];
  }
  if (r.view === 'side' && r.timing) return sideSections(r, L);
  if (r.view === 'front' && r.balance) return frontSections(r, L);
  return [el('section', { class: 'section' }, el('h2', { text: 'Nothing measurable in this view' }), el('p', { class: 'lede', text: 'The points above explain why. If the camera view was detected wrongly, set it by hand under Session details.' }))];
}
function renderResults() {
  const box = ui.results;
  box.replaceChildren();
  const r = S.result;
  if (S.job && !S.job.keep) return;
  if (!r) {
    box.append(el('section', { class: 'section' },
      el('h2', { text: 'What you get' }),
      el('p', { class: 'lede', text: 'From a side view: cadence, walking speed, step timing and length for each leg, how the two legs differ, and knee and hip movement through the stride. From a front or back view: trunk lean and sway, pelvic tilt and stance width.' }),
      el('p', { class: 'lede', text: 'On stairs, going up and coming down apart: the steps taken and the pace, whether the feet alternate or meet on every step, how long each foot stands on a step, and knee and hip movement. From the foot of the stairs: trunk lean and sway, pelvic tilt and how each knee lines up over its foot.' }),
      el('p', { class: 'lede', text: 'On an exercise bike, from the side: the pedalling rate turn by turn, and how the knee, hip and ankle of the leg toward the camera move through one turn of the pedals.' }),
      el('p', { class: 'lede', text: 'The video is analysed on this device and is never uploaded. The numbers you choose to save are kept in this browser. The footage of a live walk is saved to this computer as a video file, with a second copy that has the tracking drawn on it, and every walk can be downloaded as an Excel file.' })));
    return;
  }
  const L = limbs();
  if (!r.ok) {
    box.append(el('section', { class: 'section' }, el('h2', { text: S.form.activity === 'walk' ? 'This walk could not be measured' : 'This recording could not be measured' }), el('p', { class: 'lede', text: r.message }),
      r.error === 'engine' || r.error === 'video' ? null : el('p', { class: 'lede' }, 'The filming guide lists what the tracking needs: ', el('a', { href: '#guide', text: 'open the filming guide' }), '.')));
    return;
  }
  box.append(checkSection(r, L));
  box.append(...resultSections(r, L));
  box.append(methodFor(r));
  box.append(el('div', { class: 'savebar', id: 'savebar' }));
  renderSaveBar();
}
function renderSaveBar() {
  const bar = $('#savebar');
  if (!bar) return;
  const has = S.form.patient.trim().length > 0, got = measured(S.result);
  const excel = S.result && S.result.ok ? el('button', { class: 'btn', type: 'button', id: 'excel', text: 'Download as Excel', on: { click: saveWorkbook } }) : null;
  if (S.savedId) {
    // A ride measures one leg. Once the same visit has a ride from each side, History lays the two legs side by side.
    const kept = S.data.sessions.find((x) => x.id === S.savedId), ride = kept && activityOf(kept) === 'cycle';
    const both = ride && bikePairs(S.data.sessions.filter((x) => x.patient === kept.patient)).some((p) => p.date === kept.date);
    const toSides = () => { S.history.patient = kept.patient; S.history.pair = kept.date; go('history'); const sec = $('#h-sides'); if (sec) sec.scrollIntoView({ block: 'start' }); };
    bar.replaceChildren(el('span', { class: 'msg', text: 'Saved for ' + S.form.patient.trim() + ' on ' + niceDate(S.form.date, true) + '.' + (both ? ' Both legs are now saved for this visit.' : ride ? ' Film from the other side and save that ride too: History then shows the two legs side by side.' : '') }),
      both ? el('button', { class: 'btn', type: 'button', text: 'See both legs side by side', on: { click: toSides } }) : el('button', { class: 'btn', type: 'button', text: 'Open history', on: { click: () => go('history') } }), excel || '');
    return;
  }
  bar.replaceChildren(
    el('button', { class: 'btn primary', type: 'button', text: 'Save this session', disabled: !(has && got), on: { click: saveSession } }),
    excel || '',
    el('span', { class: 'msg', text: !got ? 'There is nothing measured to save yet.' : !has ? 'Add a patient code under Session details to save.'
      : S.capture && S.capture.replaces && S.data.sessions.some((x) => x.id === S.capture.replaces) ? 'Saves this reading in place of the one already saved for this walk.'
      : 'Adds these numbers to the history for ' + S.form.patient.trim() + '.' }));
}

/** The history on screen as an Excel file: progress, every measure over time, and every saved number. */
async function saveHistoryWorkbook(e) {
  const btn = e && e.currentTarget, patient = S.history.patient;
  if (btn && btn.disabled) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Making the Excel file…'; }
  try {
    const name = 'gait-tracker_' + (fileSafe(patient) || 'history') + '_' + todayISO() + '.xlsx';
    download(name, await historyWorkbook(patient));
    toast('Saved as ' + name + '.');
  } catch (err) { toast('The Excel file could not be made in this browser.'); }
  if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = 'Download as Excel'; }
}
/** The walk on screen as an Excel file: a report that looks like the results, and every number behind it. */
async function saveWorkbook(e) {
  const btn = e && e.currentTarget;
  if (!S.result || !S.result.ok || (btn && btn.disabled)) return;
  if (btn) { btn.disabled = true; btn.textContent = 'Making the Excel file…'; }
  try {
    const name = walkStem() + '_data.xlsx';
    download(name, await walkWorkbook());
    toast('Saved as ' + name + '.');
  } catch (err) { toast('The Excel file could not be made in this browser.'); }
  if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = 'Download as Excel'; }
}

/* ------------------------------------------------------------------ saved sessions */
function persist() {
  if (!Store.write(S.data)) toast('This browser is not keeping saved sessions here. Download a backup before closing the page.');
}
/** The video file that goes with the walk on screen: saved footage, or the file that was chosen. */
function footageOf(source) {
  if (source === 'example') return '';
  const clip = S.capture && S.capture.clip;
  if (clip) return clip.savedAs || '';
  return S.source && S.source.kind === 'video' ? S.source.name || '' : '';
}
function sessionFrom(r, form, source, cap) {
  const curves = {}, stairs = r.activity === 'stairs';
  if (r.angles) for (const j of ['knee', 'hip']) for (const s of ['L', 'R']) if (r.angles[j][s]) curves[j + s] = r.angles[j][s].mean.map((v) => Math.round(v));
  const out = {
    id: 's' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7), savedAt: new Date().toISOString(),
    patient: form.patient.trim(), date: form.date || todayISO(), side: form.side, view: r.view, source, note: form.note.trim(),
    heightCm: parseFloat(form.heightCm) || null, m: summarize(r), video: footageOf(source), cal: calSaved(r, cap || S.capture),
    q: { level: verdict(r), flags: r.quality.flags.map((f) => f.code), found: r.quality.poseFoundPct, strides: r.quality.strides || null },
    curves, v: E.VERSION,
  };
  if (stairs) {
    // What a stairs session holds besides its numbers: the stepping pattern each way, and the knee and hip curves.
    out.activity = 'stairs';
    out.stepCm = r.stairs.step.cm;
    out.stairs = {};
    for (const w of ['up', 'down']) {
      const x = r.stairs[w];
      if (!x) continue;
      out.stairs[w] = { steps: x.steps, flights: x.flights, pattern: x.pattern, lead: x.lead, by: x.source === 'trunk' ? 'trunk' : 'feet' };
      for (const j of ['knee', 'hip']) for (const sd of ['L', 'R']) if (x[j] && x[j][sd]) curves[j + (w === 'up' ? 'Up' : 'Down') + sd] = x[j][sd].mean.map((v) => Math.round(v));
    }
    out.q.steps = r.quality.steps || null;
    out.q.workedOut = isNum(r.quality.workedOutPct) ? r.quality.workedOutPct : null;
  }
  if (r.activity === 'cycle' && r.cycling) {
    // What a cycling session holds besides its numbers: which leg it measured, and that leg's curves through one turn.
    const c = r.cycling;
    out.activity = 'cycle';
    out.cycle = { leg: c.leg, turns: c.turns };
    // To a tenth of a degree: the two legs' curves are later laid over one another, and whole degrees would show as steps.
    for (const j of ['knee', 'hip', 'ankle']) curves[j + 'Cy' + c.leg] = c.curves[j].mean.map((v) => Math.round(v * 10) / 10);
    out.q.turns = r.quality.turns || null;
  }
  return out;
}
/** What a saved session measured, in a word, and its stepping pattern on stairs in a few. */
const activityOf = (s) => (s && (s.activity === 'stairs' || s.activity === 'cycle') ? s.activity : 'walk');
/** The leg a saved cycling session measured: "prosthetic", "intact", "left" or "right". */
function cycleLegWords(s) {
  const leg = s.cycle && s.cycle.leg;
  if (leg !== 'L' && leg !== 'R') return '';
  const L = limbs(s.side);
  return (leg === L.a ? L.A : L.B).toLowerCase();
}
function patternWords(s, w) {
  const x = s.stairs && s.stairs[w];
  if (!x || !x.pattern) return '';
  const L = limbs(s.side);
  return PATTERN_WORDS[x.pattern] + (x.pattern === 'stepTo' && x.lead ? ', ' + (x.lead === L.a ? L.A : L.B).toLowerCase() + ' leg first' : '');
}
function saveSession() {
  const s = sessionFrom(S.result, S.form, cam ? 'camera' : S.source ? S.source.kind : 'video');
  const old = S.capture && S.capture.replaces;
  if (old) { S.data.sessions = S.data.sessions.filter((x) => x.id !== old); S.capture.replaces = null; }
  S.data.sessions.push(s); S.savedId = s.id; S.history.patient = s.patient; S.history.from = ''; S.history.to = '';
  persist(); renderSaveBar(); toast('Session saved.');
  // Ask the browser not to clear these records on its own when the device runs short of space.
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {}); } catch (e) { /* not offered here */ }
}
function addExampleHistory() {
  const steps = [
    { weeks: 16, note: 'First fitting', g: { strideTime: 1.42, stance: { L: 0.56, R: 0.69 }, rightOffset: 0.455, stepLength: { L: 0.60, R: 0.50 }, lift: { L: 0.03, R: 0.10 }, toePitch: { L: 22, R: 48 }, leanForward: 8 } },
    { weeks: 12, note: 'Socket adjusted', g: { strideTime: 1.36, stance: { L: 0.57, R: 0.68 }, rightOffset: 0.46, stepLength: { L: 0.63, R: 0.54 }, lift: { L: 0.035, R: 0.105 }, toePitch: { L: 25, R: 49 }, leanForward: 7.5 } },
    { weeks: 8, note: '', g: { strideTime: 1.30, stance: { L: 0.58, R: 0.67 }, rightOffset: 0.465, stepLength: { L: 0.66, R: 0.58 }, lift: { L: 0.04, R: 0.11 }, toePitch: { L: 28, R: 50 }, leanForward: 7 } },
    { weeks: 4, note: 'New foot', g: { strideTime: 1.25, stance: { L: 0.59, R: 0.665 }, rightOffset: 0.47, stepLength: { L: 0.68, R: 0.60 }, lift: { L: 0.045, R: 0.11 }, toePitch: { L: 30, R: 50 }, leanForward: 6.5 } },
    { weeks: 0, note: '', g: { strideTime: 1.22, stance: { L: 0.595, R: 0.66 }, rightOffset: 0.475, stepLength: { L: 0.70, R: 0.63 }, lift: { L: 0.05, R: 0.11 }, toePitch: { L: 32, R: 50 }, leanForward: 6 } },
  ];
  steps.forEach((st, i) => {
    const cap = simulateCapture(Object.assign({ view: 'side', passes: 4, stridesPerPass: 5, fps: 30, noisePx: 1.2, seed: 21 + i }, st.g));
    const tr = E.buildTracks(cap.frames)[0];
    const r = E.analyze({ times: tr.times, poses: tr.poses, width: cap.W, height: cap.H }, Object.assign({ heightCm: 175 }, calOpts(cap)));
    const d = new Date(Date.now() - st.weeks * 7 * 86400000);
    const date = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    const s = sessionFrom(r, { patient: 'EXAMPLE', date, side: 'left', note: st.note, heightCm: '175' }, 'example', cap);
    s.id += i;
    S.data.sessions.push(s);
  });
  // The same simulated patient on stairs at the last three visits: one step at a time at first, then foot over foot and quicker.
  const flights = [
    { weeks: 8, note: '', g: { pattern: 'stepTo', first: 'R', cycleTime: 1.9 } },
    { weeks: 4, note: 'New foot', g: { cycleTime: 1.7, stance: { L: 0.57, R: 0.67 }, offset: 0.455 } },
    { weeks: 0, note: '', g: { cycleTime: 1.5, stance: { L: 0.58, R: 0.66 }, offset: 0.46 } },
  ];
  const act = S.form.activity;
  flights.forEach((st, i) => {
    const cap = simulateCapture(Object.assign({ stairs: true, view: 'side', way: 'both', steps: 8, fps: 30, noisePx: 1.2, seed: 41 + i }, st.g));
    const tr = E.buildTracks(cap.frames)[0];
    const r = E.analyzeStairs({ times: tr.times, poses: tr.poses, width: cap.W, height: cap.H }, Object.assign({ heightCm: 175, stepCm: 17 }, calOpts(cap)));
    const d = new Date(Date.now() - st.weeks * 7 * 86400000);
    const date = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    const s = sessionFrom(r, { patient: 'EXAMPLE', date, side: 'left', note: st.note, heightCm: '175' }, 'example', cap);
    s.id += 's' + i;
    S.data.sessions.push(s);
  });
  // And on an exercise bike at the same three visits, filmed from the prosthetic side; at the last one from the other side too.
  const rides = [
    { weeks: 8, note: '', g: { side: 'L', cadence: 56, cadenceTo: 60, ankleFixed: 102, kneeAtBottom: 48, lean: 28 } },
    { weeks: 4, note: 'New foot', g: { side: 'L', cadence: 64, cadenceTo: 68, ankleFixed: 102, kneeAtBottom: 43, lean: 31 } },
    { weeks: 0, note: '', g: { side: 'L', cadence: 71, cadenceTo: 75, ankleFixed: 102, kneeAtBottom: 38, lean: 34 } },
    { weeks: 0, note: '', g: { side: 'R', cadence: 71, cadenceTo: 75, kneeAtBottom: 36, lean: 34 } },
  ];
  rides.forEach((st, i) => {
    const cap = simulateCapture(Object.assign({ cycle: true, duration: 24, fps: 30, noisePx: 1.2, seed: 61 + i }, st.g));
    const tr = E.buildTracks(cap.frames)[0];
    const r = E.analyzeCycling({ times: tr.times, poses: tr.poses, width: cap.W, height: cap.H }, Object.assign({ heightCm: 175 }, calOpts(cap)));
    const d = new Date(Date.now() - st.weeks * 7 * 86400000);
    const date = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
    const s = sessionFrom(r, { patient: 'EXAMPLE', date, side: 'left', note: st.note, heightCm: '175' }, 'example', cap);
    s.id += 'c' + i;
    S.data.sessions.push(s);
  });
  S.form.activity = act;
  S.history.patient = 'EXAMPLE'; S.history.metric = 'stancePct'; S.history.from = ''; S.history.to = '';
  persist(); renderHistory(); toast('Twelve simulated sessions added under the code EXAMPLE: five walks, three on stairs and four on an exercise bike.');
}
const CSV_KEYS = ['cadence', 'speedMps', 'speed', 'strideTime', 'strideCv', 'dsPct', 'stepTimeL', 'stepTimeR', 'stanceTimeL', 'stanceTimeR', 'swingTimeL', 'swingTimeR', 'stancePctL', 'stancePctR', 'stepLenL', 'stepLenR', 'stepLenML', 'stepLenMR', 'kneeRangeL', 'kneeRangeR', 'kneePeakL', 'kneePeakR', 'hipRangeL', 'hipRangeR', 'leanFwd', 'leanSide', 'swayRange', 'pelvicRange', 'shoulderRange', 'stanceWidth', 'stanceWidthCm'];
/* The stairs numbers of a session: going up, then coming down. */
const STAIR_KEYS = ['Up', 'Down'].flatMap((W) => ['stSteps', 'stPace', 'stCadence', 'stSpeed', 'stDs', 'stLeanFwd', 'stLeanSide', 'stSway', 'stPelvic', 'stWidth', 'stWidthCm'].map((k) => k + W)
  .concat(['stStepTime', 'stStance', 'stSwing', 'stKneePeak', 'stKneeRange', 'stKneeLand', 'stHipRange', 'stKneeIn'].flatMap((k) => [k + W + 'L', k + W + 'R'])));
/* The cycling numbers of a session; the ones for one leg are filled for the leg that was toward the camera. */
const CYCLE_KEYS = ['cyCadence', 'cyCadenceLow', 'cyCadenceHigh', 'cyUneven', 'cyTurns', 'cyLean', 'cyRock']
  .concat(['cyKneeTop', 'cyKneeBottom', 'cyKneeRange', 'cyHipMost', 'cyHipLeast', 'cyHipRange', 'cyAnkleRange', 'cyHipUp', 'cyHipFore', 'cyHipUpCm', 'cyHipForeCm'].flatMap((k) => [k + 'L', k + 'R']));
const ACT_WORDS = { walk: 'walking', stairs: 'stairs', cycle: 'cycling' };
function toCsv(list) {
  const q = (v) => { const s = v === null || v === undefined ? '' : String(v); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const head = ['patient', 'date', 'measured', 'camera_view', 'prosthetic_side', 'height_cm', 'step_height_cm', 'tracking', 'note', 'footage_file', 'calibrated_distance_m', 'level_checked', 'picture_off_level_deg', 'lengths_scaled_from', 'stairs_pattern_up', 'stairs_pattern_down', 'cycling_leg'].concat(CSV_KEYS, STAIR_KEYS, CYCLE_KEYS);
  const rows = list.map((s) => { const c = s.cal || {}; return [s.patient, s.date, ACT_WORDS[activityOf(s)], s.view, s.side, s.heightCm, s.stepCm, s.q && s.q.level, s.note, s.video, c.dist, c.level ? 'yes' : 'no', c.roll, scaleOf(s), patternWords(s, 'up'), patternWords(s, 'down'), s.cycle && s.cycle.leg ? (s.cycle.leg === 'L' ? 'left' : 'right') : ''].concat(CSV_KEYS.concat(STAIR_KEYS, CYCLE_KEYS).map((k) => (s.m || {})[k])).map(q).join(','); });
  return [head.join(',')].concat(rows).join('\n');
}
function download(name, data, type) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = el('a', { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}
function restoreFrom(file) {
  const rd = new FileReader();
  rd.onload = () => {
    try {
      const d = JSON.parse(String(rd.result));
      const list = Array.isArray(d) ? d : d.sessions;
      if (!Array.isArray(list)) throw new Error('no sessions');
      const have = new Set(S.data.sessions.map((s) => s.id));
      let added = 0;
      for (const s of list) if (s && s.id && s.patient && s.date && s.m && !have.has(s.id)) { S.data.sessions.push(s); added++; }
      persist(); renderHistory(); toast(added + (added === 1 ? ' session' : ' sessions') + ' restored.');
    } catch (e) { toast('That file is not a Gait Tracker backup.'); }
  };
  rd.readAsText(file);
}

function renderHistory() {
  const box = ui.history;
  box.replaceChildren();
  const all = S.data.sessions;
  const restore = el('input', { type: 'file', accept: '.json,application/json', hidden: true, on: { change: (e) => { if (e.target.files[0]) restoreFrom(e.target.files[0]); e.target.value = ''; } } });
  if (!all.length) {
    box.append(el('div', { class: 'emptybox' }, el('h3', { text: 'No saved sessions yet' }),
      el('p', { text: 'Measure a walk and press Save this session. Each saved session becomes a visit here, so you can see what got better, what got worse and what stayed the same for one patient.' }),
      el('div', { class: 'rowbtns' },
        el('button', { class: 'btn primary', type: 'button', text: 'Measure a walk', on: { click: () => go('analyze') } }),
        el('button', { class: 'btn', type: 'button', text: 'Add example history', on: { click: addExampleHistory } }),
        el('button', { class: 'btn', type: 'button', text: 'Restore a backup', on: { click: () => restore.click() } })), restore));
    return;
  }
  const patients = [...new Set(all.map((s) => s.patient))].sort((a, b) => a.localeCompare(b));
  if (!patients.includes(S.history.patient)) S.history.patient = patients.includes(S.form.patient.trim()) ? S.form.patient.trim() : all[all.length - 1].patient;
  const mine = all.filter((s) => s.patient === S.history.patient).sort((a, b) => (a.date + a.savedAt).localeCompare(b.date + b.savedAt));
  const pick = (label, id, value, opts, fn) => el('div', { class: 'field' }, el('label', { for: id, text: label }),
    el('select', { id, on: { change: (e) => { fn(e.target.value); renderHistory(); } } }, opts.map((o) => el('option', { value: o.value, selected: o.value === value, text: o.text }))));
  box.append(el('div', { class: 'toolbar' },
    pick('Patient code', 'h-patient', S.history.patient, patients.map((p) => ({ value: p, text: p + ' (' + all.filter((s) => s.patient === p).length + ')' })), (v) => { S.history.patient = v; S.history.from = ''; S.history.to = ''; S.history.pair = ''; })));

  // What changed between two visits.
  box.append(progressSection(mine, (key) => {
    S.history.metric = key;
    renderHistory();
    const chart = $('#h-trend');
    if (chart) chart.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));

  // The two legs of one visit on the bike, when it was filmed from each side.
  const sides = bikeSidesSection(mine);
  if (sides) box.append(sides);

  // One measure across every saved session.
  const usable = METRICS.filter((m) => mine.some((s) => metricValues(m, s).some(isNum)));
  if (!usable.some((m) => m.key === S.history.metric)) S.history.metric = usable.length ? usable[0].key : 'cadence';
  const metric = METRICS.find((m) => m.key === S.history.metric);
  const chart = usable.length ? trendChart(mine, metric) : null;
  box.append(el('section', { class: 'section', id: 'h-trend' },
    el('h2', { text: 'One measure over time' }),
    usable.length ? el('div', { class: 'toolbar' }, pick('Measure', 'h-metric', S.history.metric, usable.map((m) => ({ value: m.key, text: m.label })), (v) => { S.history.metric = v; })) : null,
    chart));

  const L = limbs(mine[mine.length - 1].side);
  const cell = (s, key, d) => { const v = (s.m || {})[key]; return isNum(v) ? v.toFixed(d) : '–'; };
  const pair = (s, key, d) => { const Ls = limbs(s.side), m = s.m || {}; return isNum(m[key + Ls.a]) || isNum(m[key + Ls.b]) ? fix(m[key + Ls.a], d) + ' / ' + fix(m[key + Ls.b], d) : '–'; };
  const del = (s) => {
    const btn = el('button', { class: 'btn quiet small', type: 'button', text: 'Delete' });
    btn.addEventListener('click', () => {
      if (btn.dataset.sure) { S.data.sessions = S.data.sessions.filter((x) => x.id !== s.id); persist(); renderHistory(); return; }
      btn.dataset.sure = '1'; btn.textContent = 'Delete for good?'; btn.classList.add('danger');
      setTimeout(() => { if (btn.isConnected) { delete btn.dataset.sure; btn.textContent = 'Delete'; btn.classList.remove('danger'); } }, 4000);
    });
    return btn;
  };
  // A stairs session shows its pace and step time going up, or coming down where it has no way up.
  const way = (s) => (isNum((s.m || {}).stPaceUp) || !isNum((s.m || {}).stPaceDown) ? 'Up' : 'Down');
  const paces = (s) => ['Up', 'Down'].filter((W) => isNum((s.m || {})['stPace' + W])).map((W) => (s.m['stPace' + W]).toFixed(0) + (W === 'Up' ? ' up' : ' down')).join(', ') || '–';
  const head = ['Date', 'Measured', 'Steps or turns a minute', 'Speed', 'Step time, ' + L.A.toLowerCase() + ' / ' + L.B.toLowerCase(), 'Tracking', 'Calibration', 'Note', 'Footage file', ''];
  const tbl = el('table', {}, el('thead', {}, el('tr', {}, head.map((h, i) => el('th', { class: i >= 2 && i <= 4 ? 'num' : '', text: h })))),
    el('tbody', {}, mine.slice().reverse().map((s) => { const stairs = activityOf(s) === 'stairs', cycle = activityOf(s) === 'cycle', pat = stairs ? [patternWords(s, 'up'), patternWords(s, 'down')].filter(Boolean) : []; return el('tr', {},
      el('td', { text: niceDate(s.date, true) }),
      el('td', { text: cycle ? 'Cycling' + (cycleLegWords(s) ? ', ' + cycleLegWords(s) + ' leg' : '') : (stairs ? 'Stairs, ' : 'Walk, ') + (s.view === 'side' ? 'side' : stairs ? 'from the foot' : 'front') + (pat.length ? ' (' + [...new Set(pat)].join('; ').toLowerCase() + ')' : '') }),
      el('td', { class: 'num', text: cycle ? (isNum((s.m || {}).cyCadence) ? cell(s, 'cyCadence', 0) + ' turns' : '–') : stairs ? paces(s) : cell(s, 'cadence', 0) }),
      el('td', { class: 'num', text: cycle ? '–' : stairs ? (isNum((s.m || {})['stSpeed' + way(s)]) ? cell(s, 'stSpeed' + way(s), 2) + ' m/s ' + way(s).toLowerCase() : '–') : isNum((s.m || {}).speedMps) ? cell(s, 'speedMps', 2) + ' m/s' : isNum((s.m || {}).speed) ? cell(s, 'speed', 2) + ' leg/s' : '–' }),
      el('td', { class: 'num', text: cycle ? '–' : stairs ? pair(s, 'stStepTime' + way(s), 2) + (pair(s, 'stStepTime' + way(s), 2) === '–' ? '' : ' ' + way(s).toLowerCase()) : pair(s, 'stepTime', 2) }),
      el('td', { text: s.q ? (s.q.level === 'good' ? 'Good' : s.q.level === 'warn' ? 'With cautions' : 'Poor') : '' }),
      el('td', { text: calWords(s) }),
      el('td', { text: s.note || '' }), el('td', { class: 'file', text: s.video || '' }), el('td', {}, del(s))); })));

  const stamp = todayISO();
  const backup = () => {
    download('gait-tracker-backup-' + stamp + '.json', JSON.stringify({ app: 'gait-tracker', version: E.VERSION, notice: NOTICE, sessions: S.data.sessions }, null, 1), 'application/json');
    S.data.backupAt = new Date().toISOString(); S.data.backupDay = stamp;
    persist(); renderHistory();
  };
  const since = all.filter((s) => !S.data.backupAt || s.savedAt > S.data.backupAt).length;
  const backupLine = S.data.backupAt
    ? 'Last backup downloaded on ' + niceDate(S.data.backupDay || S.data.backupAt.slice(0, 10), true) + (since ? '; ' + since + (since === 1 ? ' session' : ' sessions') + ' saved since.' : '.')
    : 'No backup has been downloaded from this browser yet.';
  box.append(el('section', { class: 'section' },
    el('h2', { text: 'Sessions for ' + S.history.patient }),
    el('div', { class: 'tbl-wrap' }, tbl),
    el('div', { class: 'rowbtns' },
      el('button', { class: 'btn', type: 'button', id: 'h-excel', text: 'Download as Excel', on: { click: saveHistoryWorkbook } }),
      el('button', { class: 'btn', type: 'button', text: 'Download as CSV', on: { click: () => download('gait-tracker-' + stamp + '.csv', toCsv(S.data.sessions), 'text/csv') } }),
      el('button', { class: 'btn', type: 'button', text: 'Download backup', on: { click: backup } }),
      el('button', { class: 'btn', type: 'button', text: 'Copy as spreadsheet', on: { click: () => { try { navigator.clipboard.writeText(toCsv(S.data.sessions)).then(() => toast('Copied. Paste into a spreadsheet.'), () => toast('Copying is blocked here. Use Download as spreadsheet.')); } catch (e) { toast('Copying is blocked here. Use Download as spreadsheet.'); } } } }),
      el('button', { class: 'btn', type: 'button', text: 'Restore a backup', on: { click: () => restore.click() } }), restore),
    el('p', { class: 'note', style: 'margin-top:14px', text: 'Sessions are kept in this browser on this device' + (Store.works ? ', separately for each address this page is opened from' : ', but this browser is not keeping them between visits') + '. Clearing the browser data removes them, so download a backup after each clinic day' + (Store.works ? ', and restore it if you move this page to a new address' : '') + '. ' + backupLine + ' In the CSV file, columns ending in L and R are the left and right legs. The Calibration column says what each session was calibrated for; sessions saved before calibration was added show None.' })));
}

/* ------------------------------------------------------------------ session details form */
function syncForm() {
  $('#f-patient').value = S.form.patient; $('#f-height').value = S.form.heightCm; $('#f-date').value = S.form.date; $('#f-note').value = S.form.note; $('#f-step').value = S.form.stepCm;
  for (const n of ['side', 'camera', 'activity']) { const r = document.querySelector('input[name="' + n + '"][value="' + S.form[n] + '"]'); if (r) r.checked = true; }
  const stairs = S.form.activity === 'stairs', cycle = S.form.activity === 'cycle';
  $('#field-step').hidden = !stairs;                    // the step height is only asked for on stairs
  $('#cam-front + label').textContent = stairs ? 'From the foot of the stairs' : 'From front or back';
  $('#cam-front').disabled = cycle;                     // a rider is measured from the side only
}
function bindForm() {
  $('#f-patient').addEventListener('input', (e) => { S.form.patient = e.target.value; renderSaveBar(); });
  $('#f-date').addEventListener('change', (e) => { S.form.date = e.target.value || todayISO(); afterPress(renderSaveBar); });
  $('#f-note').addEventListener('input', (e) => { S.form.note = e.target.value; });
  $('#f-height').addEventListener('change', (e) => { S.form.heightCm = e.target.value; if (S.capture) compute(true); });
  document.querySelectorAll('input[name="side"]').forEach((r) => r.addEventListener('change', () => { S.form.side = r.value; S.savedId = null; renderStage(); renderResults(); Replay.refresh(); }));
  document.querySelectorAll('input[name="camera"]').forEach((r) => r.addEventListener('change', () => { S.form.camera = r.value; if (S.capture) compute(); }));
  document.querySelectorAll('input[name="activity"]').forEach((r) => r.addEventListener('change', () => { S.form.activity = r.value; if (r.value === 'cycle' && S.form.camera === 'front') S.form.camera = 'auto'; syncForm(); if (S.capture) compute(); else { renderStage(); renderResults(); } }));
  $('#f-step').addEventListener('change', (e) => { S.form.stepCm = e.target.value; if (S.capture && S.form.activity === 'stairs') compute(true); });
}

/* ------------------------------------------------------------------ navigation and start-up */
const TABS = ['analyze', 'history', 'guide'];
function go(tab) {
  S.tab = tab;
  for (const t of TABS) {
    $('#view-' + t).hidden = t !== tab;
    const b = $('#nav-' + t); if (t === tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  if (tab === 'history') renderHistory();
  if (tab === 'analyze') Replay.refresh();
  try { if (location.hash.slice(1) !== tab) history.replaceState(null, '', '#' + tab); } catch (e) { /* previews may forbid this */ }
  window.scrollTo(0, 0);
}
function init() {
  // The page and the desktop app share one file; a few sentences are true of only one of them.
  document.querySelectorAll(CONFIG.desktop ? '[data-web-only]' : '[data-desktop-only]').forEach((n) => n.remove());
  // A phone that scanned the computer's code opens this page as a camera, not as the app.
  const phone = Link.parse(location.hash);
  if (phone) { initPhone(phone); return; }

  Object.assign(ui, { stage: $('#stage'), video: $('#video'), empty: $('#stage-empty'), status: $('#status'), progress: $('#progress'), actions: $('#actions'), people: $('#people'), player: $('#player'), keyline: $('#keyline'), file: $('#file'), results: $('#results'), history: $('#history-body'),
    pair: $('#pair'), camrow: $('#camrow'), camsel: $('#cam-source'), live: $('#live'), rec: $('#rec'), footage: $('#footage'), keep: $('#keep-footage'), keep2: $('#keep-tracked'), burn: $('#burn'),
    marks: $('#marks'), loupe: $('#loupe'), calline: $('#calline'), calib: $('#calib'), left: $('#view-analyze .left') });
  bindMarks();
  // The notice stays at the foot of the window; whatever else sits there moves up by its height.
  const notice = $('#notice'), foot = () => document.documentElement.style.setProperty('--foot', Math.ceil(notice.getBoundingClientRect().height) + 'px');
  foot();
  window.addEventListener('resize', foot);
  if (typeof ResizeObserver !== 'undefined') { new ResizeObserver(foot).observe(notice); new ResizeObserver(() => { if (!ui.marks.hasAttribute('hidden')) renderMarks(); }).observe(ui.stage); }
  $('#notice-more').addEventListener('click', (e) => { e.preventDefault(); go('guide'); const at = $('#guide-trust'); if (at) at.scrollIntoView({ block: 'start' }); });
  ui.keep.addEventListener('change', () => { setKeep(KEEP_KEY, ui.keep.checked); ui.keep2.disabled = !ui.keep.checked; });
  ui.keep2.addEventListener('change', () => setKeep(TRACKED_KEY, ui.keep2.checked));
  buildLive();
  for (const t of TABS) $('#nav-' + t).addEventListener('click', () => go(t));
  window.addEventListener('hashchange', () => { const t = location.hash.slice(1); if (TABS.includes(t) && t !== S.tab) go(t); });
  ui.file.addEventListener('change', (e) => { const f = e.target.files[0]; e.target.value = ''; useVideoFile(f); });
  ui.stage.addEventListener('dragover', (e) => { e.preventDefault(); });
  ui.stage.addEventListener('drop', (e) => { e.preventDefault(); const f = e.dataTransfer && e.dataTransfer.files[0]; if (f && /^video\//.test(f.type)) useVideoFile(f); });
  for (const ev of ['play', 'seeked', 'pause', 'ended']) ui.video.addEventListener(ev, () => { if (!S.job && (!cam || cam.mode === 'review')) Replay.refresh(); });
  $('#play').addEventListener('click', () => Replay.play(!Replay.playing));
  $('#slow').addEventListener('click', () => Replay.setSlow(!Replay.slow));
  // The place asked for is read first: pausing redraws the slider at the place the replay had reached.
  $('#scrub').addEventListener('input', (e) => { const to = parseFloat(e.target.value); Replay.play(false); Replay.seek(to); });
  ui.camsel.addEventListener('change', (e) => { const v = e.target.value; if (v === '__phone') openPhone(); else openCamera(v === '__local' ? '' : v, v !== '__local'); });
  if (navigator.mediaDevices && navigator.mediaDevices.addEventListener) {
    navigator.mediaDevices.addEventListener('devicechange', async () => {
      if (!cam) return;
      const before = camList.map((c) => c.id);
      await listCameras();
      const added = camList.filter((c) => !before.includes(c.id));
      if (cam && before.length && added.length) toast('Camera found: ' + added[0].label + '. Choose it under Camera.');
      if (cam) renderCamRow();
    });
  }
  window.addEventListener('pagehide', () => { if (cam && cam.link) cam.link.close(); });
  document.addEventListener('visibilitychange', () => { if (!document.hidden && cam && cam.mode === 'live') stayAwake(true); });
  bindForm(); syncForm();
  renderStage(); renderResults();
  const start = location.hash.slice(1);
  go(TABS.includes(start) ? start : 'analyze');
  window.GaitTracker = { state: S, useVideoFile, runExample, pose: Pose, get cam() { return cam; }, progress: { rows: PROGRESS, readChange, visitsOf, visitValue }, walkWorkbook, historyWorkbook, saveTracked, Xlsx };   // for testing and debugging
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
