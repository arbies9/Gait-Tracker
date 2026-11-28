/* Gait Tracker app, part A: helpers, saved data, the pose model, and getting joint positions
   out of a video, the camera or the built-in example. */

const E = window.GaitEngine, Synth = window.GaitSynth;

/* ------------------------------------------------------------------ small helpers */
const $ = (sel, root) => (root || document).querySelector(sel);
function el(tag, props, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k === 'on') for (const [ev, fn] of Object.entries(v)) n.addEventListener(ev, fn);
    else if (k === 'style') n.setAttribute('style', v);
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c);
  return n;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function sv(tag, attrs, ...kids) {
  const n = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'text') n.textContent = v; else n.setAttribute(k, v);
  }
  for (const c of kids.flat()) if (c) n.append(c);
  return n;
}
const isNum = (v) => typeof v === 'number' && isFinite(v);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const fix = (v, d) => (isNum(v) ? v.toFixed(d === undefined ? 1 : d) : '–');
const pad2 = (n) => String(n).padStart(2, '0');
const todayISO = () => { const d = new Date(); return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
function niceDate(iso, withYear) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
  if (!m) return iso || '';
  return +m[3] + ' ' + MONTHS[+m[2] - 1] + (withYear ? ' ' + m[1] : '');
}
const dayNumber = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 : NaN; };
function toast(text) {
  const old = $('.toast'); if (old) old.remove();
  const t = el('div', { class: 'toast', role: 'status', text });
  document.body.append(t);
  setTimeout(() => t.remove(), 4200);
}

/* ------------------------------------------------------------------ state and saved sessions */
const STORE_KEY = 'gait-tracker/v1';
const Store = {
  works: true,
  read() {
    try { const raw = localStorage.getItem(STORE_KEY); const d = raw ? JSON.parse(raw) : null; return d && Array.isArray(d.sessions) ? d : { sessions: [] }; }
    catch (e) { this.works = false; return { sessions: [] }; }
  },
  write(data) {
    try { localStorage.setItem(STORE_KEY, JSON.stringify(data)); this.works = true; }
    catch (e) { this.works = false; }
    return this.works;
  },
};
const S = {
  tab: 'analyze',
  form: { patient: '', side: 'left', camera: 'auto', heightCm: '', date: todayISO(), note: '' },
  source: null,        // { kind: 'video' | 'camera' | 'example', name }
  job: null,           // { cancel() } while tracking
  capture: null,       // { frames, tracks, people, person, W, H, duration }
  result: null,        // engine output for the chosen person
  savedId: null,
  data: Store.read(),
  history: { patient: '', metric: 'cadence', from: '', to: '' },
};

/* Which limb is "first" (blue) and "second" (orange), and what to call them. */
function limbs(side) {
  const s = side || S.form.side;
  if (s === 'left') return { a: 'L', b: 'R', A: 'Prosthetic', B: 'Intact', aLong: 'prosthetic (left)', bLong: 'intact (right)', sided: true };
  if (s === 'right') return { a: 'R', b: 'L', A: 'Prosthetic', B: 'Intact', aLong: 'prosthetic (right)', bLong: 'intact (left)', sided: true };
  return { a: 'L', b: 'R', A: 'Left', B: 'Right', aLong: 'left', bLong: 'right', sided: false };
}

/* ------------------------------------------------------------------ the pose model (MediaPipe Pose Landmarker) */
const LIB_VERSION = '1.2.3';
const CONFIG = window.GAIT_TRACKER_CONFIG || {};
const LIB_BASES = CONFIG.libBases || [
  'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + LIB_VERSION,
  'https://unpkg.com/@mediapipe/tasks-vision@' + LIB_VERSION,
];
const MODEL_URLS = CONFIG.modelUrls || [
  'https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Full/resolve/main/pose_landmarker_full.task',
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task',
];

function makeCanvas(w, h) {
  if (typeof OffscreenCanvas !== 'undefined') return new OffscreenCanvas(w, h);
  const c = document.createElement('canvas'); c.width = w; c.height = h; return c;
}

/* Note on the tracking library: while it runs, MediaPipe sends Google statistics about its own use
   (that it ran, the kind of device, how fast it was). It does not send pictures or joint positions.
   Google's terms for the library say not to interfere with that reporting, so this page leaves it
   alone and says so in its privacy section. */

const Pose = (() => {
  let vision = null, fileset = null, model = null, lm = null, delegate = null, tuned = false, clock = 0, base = 0;
  const work = { canvas: null, ctx: null };

  async function firstThatWorks(list, fn) {
    let err;
    for (const item of list) { try { return await fn(item); } catch (e) { err = e; } }
    throw err || new Error('nothing to try');
  }
  /** Download the library and the model (once per visit; the browser caches both). */
  async function ensure(say) {
    if (!vision) {
      say('Getting the tracking engine ready');
      await firstThatWorks(LIB_BASES, async (b) => {
        const m = await import(b + '/vision_bundle.mjs');
        fileset = await m.FilesetResolver.forVisionTasks(b + '/wasm');
        vision = m;
      });
    }
    if (!model) {
      say(CONFIG.desktop ? 'Loading the body-tracking model' : 'Downloading the body-tracking model (9 MB, first time only)');
      model = await firstThatWorks(MODEL_URLS, async (u) => {
        const r = await fetch(u);
        if (!r.ok) throw new Error('HTTP ' + r.status);
        const bytes = new Uint8Array(await r.arrayBuffer());
        if (bytes.length < 1e6) throw new Error('model file incomplete');
        return bytes;
      });
    }
  }
  /** (Re)create the landmarker for up to n people. A fresh one starts with no tracking memory. */
  async function people(n, force) {
    if (lm) { try { lm.close(); } catch (e) { /* already closed */ } lm = null; }
    let err;
    for (const d of (force ? [force] : delegate ? [delegate] : ['GPU', 'CPU'])) {
      try {
        const x = await vision.PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: model.slice(), delegate: d },
          runningMode: 'VIDEO', numPoses: n,
          minPoseDetectionConfidence: 0.5, minPosePresenceConfidence: 0.5, minTrackingConfidence: 0.5,
        });
        const c = makeCanvas(96, 96);
        c.getContext('2d').fillRect(0, 0, 96, 96);
        clock += 1000;
        x.detectForVideo(c, clock);           // smoke test: some devices accept the GPU path and then fail on use
        lm = x; delegate = d;
        return d;
      } catch (e) { err = e; }
    }
    throw err;
  }
  /** Start a new run through a video: timestamps must keep increasing for the model. */
  function newPass() { base = clock + 5000; }
  /**
   * Find poses in a region of a video frame. box = { x, y, w, h } in video pixels (or null for all).
   * Returns poses as arrays of 33 [x, y, visibility] in video pixels.
   */
  function detect(video, box, mediaSeconds) {
    const W = video.videoWidth, H = video.videoHeight;
    const b = box || { x: 0, y: 0, w: W, h: H };
    const scale = Math.min(1, 1280 / Math.max(b.w, b.h));
    const cw = Math.max(16, Math.round(b.w * scale)), ch = Math.max(16, Math.round(b.h * scale));
    if (!work.canvas || work.canvas.width !== cw || work.canvas.height !== ch) {
      work.canvas = makeCanvas(cw, ch);
      work.ctx = work.canvas.getContext('2d', { alpha: false });
    }
    work.ctx.drawImage(video, b.x, b.y, b.w, b.h, 0, 0, cw, ch);
    const ts = Math.max(clock + 1, base + Math.round(mediaSeconds * 1000));
    clock = ts;
    const res = lm.detectForVideo(work.canvas, ts);
    return (res.landmarks || []).map((p) => p.map((q) => [b.x + q.x * b.w, b.y + q.y * b.h, q.visibility === undefined ? 1 : q.visibility]));
  }
  /** How long one detection takes on this device right now, in seconds (median of a few). */
  function cost(video, box) {
    const ms = [];
    for (let i = 0; i < 4; i++) { const t0 = performance.now(); detect(video, box, -Infinity); ms.push(performance.now() - t0); }
    ms.sort((a, b) => a - b);
    return ms[1] / 1000;
  }
  /**
   * Graphics-chip tracking is normally far quicker, but on a machine without a usable chip the
   * plain processor path can win. Time both once, on a real frame, and keep the quicker.
   */
  async function tune(video, n) {
    if (tuned || delegate !== 'GPU') { tuned = true; return; }
    tuned = true;
    const gpu = cost(video, null);
    if (gpu <= 0.12) return;
    try { await people(n, 'CPU'); if (cost(video, null) > gpu) await people(n, 'GPU'); } catch (e) { await people(n, 'GPU'); }
  }
  return { ensure, people, newPass, detect, cost, tune, get delegate() { return delegate; } };
})();

/* ------------------------------------------------------------------ reading a video frame by frame */
function seekTo(video, t) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; video.removeEventListener('seeked', finish); clearTimeout(timer); resolve(); };
    const timer = setTimeout(finish, 4000);
    video.addEventListener('seeked', finish);
    video.currentTime = clamp(t, 0, Math.max(0, (video.duration || 0) - 0.01));
  });
}
const hasFrameCallback = () => typeof HTMLVideoElement !== 'undefined' && 'requestVideoFrameCallback' in HTMLVideoElement.prototype;

/** Seconds between frames of this video, measured by watching a short stretch play. */
async function frameInterval(video) {
  if (!hasFrameCallback()) return 1 / 30;
  await seekTo(video, 0);
  video.muted = true; video.playbackRate = 1;
  const ts = [];
  await new Promise((resolve) => {
    let over = false;
    const done = () => { if (over) return; over = true; clearTimeout(timer); video.pause(); resolve(); };
    const timer = setTimeout(done, 1500);
    const cb = (now, meta) => { if (over) return; ts.push(meta.mediaTime); if (ts.length >= 16) return done(); video.requestVideoFrameCallback(cb); };
    video.requestVideoFrameCallback(cb);
    video.play().catch(done);
  });
  const d = [];
  for (let i = 1; i < ts.length; i++) if (ts[i] - ts[i - 1] > 1e-4) d.push(ts[i] - ts[i - 1]);
  d.sort((a, b) => a - b);
  return d.length >= 4 ? clamp(d[d.length >> 1], 1 / 60, 1 / 10) : 1 / 30;
}
/**
 * Play a video once from the start and call each(t) for every frame that can be handled.
 * The playback speed adapts so that slow devices still see nearly every frame.
 * Returns [{ t, poses }].
 */
async function playThrough(video, opt) {
  const out = [];
  const signal = opt.signal;
  await seekTo(video, 0);
  if (!hasFrameCallback()) return stepThrough(video, opt);
  video.muted = true;
  let rate = opt.rate || 0.75;
  video.playbackRate = rate;
  let last = -1, minGap = 1 / 30, busy = [];
  await new Promise((resolve, reject) => {
    let done = false, watchdog = null;
    const finish = (err) => {
      if (done) return; done = true;
      clearTimeout(watchdog); document.removeEventListener('visibilitychange', onVis);
      video.pause();
      if (err) reject(err); else resolve();
    };
    // No frame for five seconds means the video has run out. A tab in the background gets no frames
    // at all, so nothing is concluded there (a last frame can still arrive just after the tab is hidden).
    const arm = () => { clearTimeout(watchdog); if (!document.hidden) watchdog = setTimeout(() => finish(), 5000); };
    const onVis = () => { if (document.hidden) { clearTimeout(watchdog); video.pause(); } else { arm(); video.play().catch(() => {}); } };
    const onFrame = (now, meta) => {
      if (done) return;
      if (signal && signal.aborted) return finish();
      arm();
      const t = meta.mediaTime;
      if (t > last + 1e-4) {
        if (last >= 0) minGap = Math.min(minGap, Math.max(1 / 240, t - last));
        last = t;
        const t0 = performance.now();
        let poses;
        try { poses = opt.each(t); } catch (e) { return finish(e); }
        out.push({ t, poses });
        if (opt.onProgress) opt.onProgress(t / video.duration, t, poses);
        if (opt.adapt !== false) {
          busy.push(performance.now() - t0);
          if (busy.length >= 12) {
            const avg = busy.reduce((a, b) => a + b, 0) / busy.length / 1000;
            busy = [];
            const want = clamp(0.75 * minGap / Math.max(avg, 1e-3), 0.25, opt.maxRate || 1);
            if (Math.abs(want - rate) / rate > 0.15) { rate = want; video.playbackRate = rate; }
          }
        }
      }
      if (video.ended) return finish();
      video.requestVideoFrameCallback(onFrame);
    };
    video.addEventListener('ended', () => finish(), { once: true });
    document.addEventListener('visibilitychange', onVis);
    video.requestVideoFrameCallback(onFrame);
    // A tab in the background is shown no frames. If the reading starts there (it can follow a live
    // walk by itself), it waits for the tab to come back instead of finding nothing.
    if (document.hidden) onVis(); else { arm(); video.play().catch((e) => finish(e)); }
  });
  return out;
}
/**
 * Go through the video by jumping from frame to frame. Slower than playing, but no frame is
 * missed however slow the device is. opt.step is the time between frames to visit.
 */
async function stepThrough(video, opt) {
  const out = [], gap = opt.step || 1 / 30, fps = 1 / gap, D = video.duration;
  for (let k = 0; (k + 0.5) / fps < D; k++) {
    if (opt.signal && opt.signal.aborted) break;
    await seekTo(video, (k + 0.5) / fps);     // the middle of the frame, so rounding cannot repeat or skip one
    const t = k / fps, poses = opt.each(t);
    out.push({ t, poses });
    if (opt.onProgress) opt.onProgress(t / D, t, poses);
  }
  return out;
}

/** Where a person (a coarse track) is at time t: a box around them, or null if they are not in view. */
function personBox(person, t, W, H) {
  const ts = person.times, n = ts.length;
  if (t < ts[0] - 0.4 || t > ts[n - 1] + 0.4) return null;
  let k = 0;
  while (k < n - 2 && ts[k + 1] < t) k++;
  // Between two sightings (the person left the picture and came back) there is nobody to follow.
  if (n > 1 && ts[k + 1] - ts[k] > 1.2 && t > ts[k] + 0.4 && t < ts[k + 1] - 0.4) return null;
  const f = n > 1 ? clamp((t - ts[k]) / Math.max(1e-6, ts[k + 1] - ts[k]), -0.5, 1.5) : 0;
  const at = (i) => { const p = person.poses[i]; return { cx: (p[23][0] + p[24][0]) / 2, cy: (p[23][1] + p[24][1]) / 2, size: person.sizes[i] }; };
  const a = at(k), b = at(Math.min(k + 1, n - 1));
  const cx = a.cx + (b.cx - a.cx) * f, cy = a.cy + (b.cy - a.cy) * f, size = a.size + (b.size - a.size) * f;
  const side = 2.7 * size;
  const w = Math.min(W, side), h = Math.min(H, side);
  return { x: Math.round(clamp(cx - w / 2, 0, W - w)), y: Math.round(clamp(cy - h / 2, 0, H - h)), w: Math.round(w), h: Math.round(h) };
}

/**
 * Track the walker through a recorded video.
 * 1. Sample a few frames to see how many people are in view.
 * 2. If more than one, skim the video to work out who is who and pick the person walking.
 * 3. Follow that one person frame by frame (one-person tracking is the steadiest).
 */
async function trackVideo(video, opt) {
  const say = opt.say, signal = opt.signal;
  const W = video.videoWidth, H = video.videoHeight, D = video.duration;
  // Footage recorded from a wireless picture can change size part-way through. Joint positions are
  // kept in the size the video starts with, whatever size a later frame has.
  const find = (box, t) => {
    const kx = video.videoWidth / W, ky = video.videoHeight / H;
    if (!(kx > 0 && ky > 0) || (kx === 1 && ky === 1)) return Pose.detect(video, box, t);
    const there = box ? { x: Math.round(box.x * kx), y: Math.round(box.y * ky), w: Math.round(box.w * kx), h: Math.round(box.h * ky) } : null;
    return Pose.detect(video, there, t).map((p) => p.map((q) => [q[0] / kx, q[1] / ky, q[2]]));
  };
  await Pose.ensure(say);
  const gap = await frameInterval(video);
  let people = opt.people || null;
  if (!people) {
    say('Checking who is in the video');
    await Pose.people(4);
    Pose.newPass();
    const n = clamp(Math.round(D / 0.8), 6, 14);
    let most = 0;
    for (let i = 0; i < n; i++) {
      if (signal.aborted) return null;
      const t = D * (i + 0.5) / n;
      await seekTo(video, t);
      most = Math.max(most, E.distinctPoses(find(null, t)).length);
      opt.progress(0.05 * (i + 1) / n);
    }
    await Pose.tune(video, 4);
    if (most > 1) {
      say('More than one person is in view. Working out who is walking');
      Pose.newPass();
      const skim = await stepThrough(video, { step: 0.25, signal, each: (t) => find(null, t), onProgress: (f) => opt.progress(0.05 + 0.25 * f) });
      if (signal.aborted) return null;
      people = E.buildTracks(skim).filter((p) => p.duration >= 1);
      if (people.length < 2) people = null;
    }
  }
  const who = people ? people[clamp(opt.person || 0, 0, people.length - 1)] : null;
  say(people ? 'Tracking person ' + ((opt.person || 0) + 1) + ' of ' + people.length : 'Tracking the walker');
  await Pose.people(1);
  Pose.newPass();
  // Playing the video is the quick way to read it, but a device that cannot keep up even at
  // quarter speed would miss frames; then go frame by frame instead.
  const mid = who ? who.times[who.times.length >> 1] : D / 2;
  await seekTo(video, mid);
  const cost = Pose.cost(video, who ? personBox(who, mid, W, H) : null);
  Pose.newPass();
  const start = people ? 0.3 : 0.06;
  const read = hasFrameCallback() && cost < 0.7 * gap / 0.25 ? playThrough : stepThrough;
  const frames = await read(video, {
    rate: clamp(0.75 * gap / cost, 0.25, 1), step: gap, signal,
    each: (t) => { const box = who ? personBox(who, t, W, H) : null; return who && !box ? [] : find(box, t); },
    onProgress: (f, t, poses) => { opt.progress(start + (1 - start) * f); if (opt.onFrame) opt.onFrame(t, poses); },
  });
  if (signal.aborted) return null;
  return { frames, people, person: who ? (opt.person || 0) : 0, W, H, duration: D, frameGap: gap, reader: read === playThrough ? 'play' : 'step' };
}

/** One tracked person's frames, ready for the engine: every frame between their first and last
    sighting, with a gap (null) where they were lost. */
function seriesFor(frames, track) {
  const seen = new Map(track.times.map((t, i) => [t, track.poses[i]]));
  const first = track.times[0], last = track.times[track.times.length - 1];
  const times = [], poses = [];
  for (const f of frames) if (f.t >= first && f.t <= last) { times.push(f.t); poses.push(seen.get(f.t) || null); }
  return { times, poses };
}

/* ------------------------------------------------------------------ the built-in example */
const EXAMPLES = {
  side: {
    label: 'Simulated walker, filmed from the side',
    sim: { view: 'side', passes: 6, stridesPerPass: 4, fps: 30, noisePx: 1.2, seed: 11, strideTime: 1.22, stance: { L: 0.59, R: 0.66 }, rightOffset: 0.47, stepLength: { L: 0.70, R: 0.62 }, lift: { L: 0.045, R: 0.11 }, toePitch: { L: 30, R: 50 }, leanForward: 6 },
  },
  front: {
    label: 'Simulated walker, filmed from the front',
    sim: { view: 'front', stridesPerPass: 8, fps: 30, noisePx: 1.2, seed: 5, strideTime: 1.22, stance: { L: 0.59, R: 0.66 }, rightOffset: 0.47, leanSide: 4, swaySide: 4.5, pelvisDrop: 3.5, stepWidth: 0.2 },
  },
};
function simulateCapture(simOpts) {
  const sim = Synth.simulate(simOpts);
  // The simulated room has two floor marks a known distance apart and something upright, so an example shows a calibrated reading.
  const cal = { at: null, aspect: sim.width / sim.height, dist: sim.scene.dist ? Object.assign({ value: sim.scene.dist.m, unit: 'm' }, sim.scene.dist) : null, up: sim.scene.up };
  return { frames: sim.frames, people: null, person: 0, W: sim.width, H: sim.height, duration: sim.frames[sim.frames.length - 1].t, simulated: true, cal };
}

/* ------------------------------------------------------------------ from engine output to saved numbers */
/** The flat set of numbers kept for a session (left/right as measured; limbs are mapped when shown). */
function summarize(r) {
  const m = {};
  const put = (k, v) => { if (isNum(v)) m[k] = v; };
  if (r.timing) {
    const t = r.timing, l = r.lengths || {}, a = r.angles || {};
    put('cadence', t.cadence); put('strideTime', t.strideTime); put('strideCv', t.strideTimeCv); put('dsPct', t.doubleSupportPct);
    for (const s of ['L', 'R']) {
      put('stepTime' + s, t.stepTime[s]); put('stanceTime' + s, t.stanceTime[s]); put('swingTime' + s, t.swingTime[s]); put('stancePct' + s, t.stancePct[s]);
      if (l.stepLength) put('stepLen' + s, l.stepLength[s]);
      if (l.stepLengthM) put('stepLenM' + s, l.stepLengthM[s]);
      if (a.knee && a.knee[s]) { put('kneeRange' + s, a.knee[s].range); put('kneePeak' + s, a.knee[s].peak); }
      if (a.hip && a.hip[s]) put('hipRange' + s, a.hip[s].range);
    }
    put('speed', l.speed); put('speedMps', l.speedMps); put('leanFwd', a.trunkLeanForward);
  }
  if (r.balance) {
    const b = r.balance;
    put('cadence', b.cadence); put('leanSide', b.trunkLeanMean); put('swayRange', b.trunkSwayRange); put('pelvicRange', b.pelvicTiltRange);
    put('shoulderRange', b.shoulderTiltRange); put('stanceWidth', b.stanceWidth); put('stanceWidthCm', b.stanceWidthCm);
  }
  return m;
}
function verdict(r) {
  const flags = (r.quality && r.quality.flags) || [];
  if (!r.ok || flags.some((f) => f.level === 'bad')) return 'bad';
  if (flags.some((f) => f.level === 'warn')) return 'warn';
  return 'good';
}

/* Difference between the legs for a per-limb measure, as a percentage of the two-leg average.
   Positive: larger on the first limb (the prosthetic side, or the left when there is none). */
const legDifference = (key) => (session) => { const L = limbs(session.side), m = session.m || {}; return E.asymmetry(m[key + L.a], m[key + L.b]); };

/* Measures that can be followed over time. sided: one value per limb (keys end in L / R).
   calc: worked out from the saved numbers. signed: zero means the two legs are equal. */
const METRICS = [
  { key: 'cadence', label: 'Cadence', unit: 'steps/min', d: 0 },
  { key: 'speedMps', label: 'Walking speed (needs calibration or height)', unit: 'm/s', d: 2, needs: 'scale' },
  { key: 'speed', label: 'Walking speed, relative to leg length', unit: 'leg lengths/s', d: 2 },
  { key: 'stepTime', label: 'Step time', unit: 's', d: 2, sided: true },
  { key: 'stancePct', label: 'Time on the ground, share of stride', unit: '%', d: 0, sided: true },
  { key: 'stepLen', label: 'Step length, relative to leg length', unit: 'leg lengths', d: 2, sided: true },
  { key: 'stepTimeDiff', label: 'Step time, difference between the legs', unit: '%', d: 0, calc: legDifference('stepTime'), signed: true },
  { key: 'stanceDiff', label: 'Time on the ground, difference between the legs', unit: '%', d: 0, calc: legDifference('stanceTime'), signed: true },
  { key: 'stepLenDiff', label: 'Step length, difference between the legs', unit: '%', d: 0, calc: legDifference('stepLen'), signed: true },
  { key: 'kneeRange', label: 'Knee bend range', unit: '°', d: 0, sided: true },
  { key: 'kneePeak', label: 'Peak knee bend in swing', unit: '°', d: 0, sided: true },
  { key: 'hipRange', label: 'Hip range', unit: '°', d: 0, sided: true },
  { key: 'dsPct', label: 'Double support, share of stride', unit: '%', d: 0 },
  { key: 'strideCv', label: 'Stride time variability', unit: '%', d: 1 },
  { key: 'leanFwd', label: 'Trunk forward lean', unit: '°', d: 1, needs: 'level' },
  { key: 'leanSide', label: 'Trunk lean to the side (front view)', unit: '°', d: 1, lean: true, needs: 'level' },
  { key: 'swayRange', label: 'Trunk sway range (front view)', unit: '°', d: 1 },
  { key: 'pelvicRange', label: 'Pelvic tilt range (front view)', unit: '°', d: 1 },
  { key: 'stanceWidth', label: 'Stance width, relative to leg length (front view)', unit: 'leg lengths', d: 2 },
];
/** Values of a metric for one saved session: [first limb, second limb] or [value]. */
function metricValues(metric, session) {
  const m = session.m || {};
  if (metric.calc) return [metric.calc(session)];
  if (metric.sided) { const L = limbs(session.side); return [m[metric.key + L.a], m[metric.key + L.b]]; }
  if (metric.lean) { const v = m[metric.key]; return [isNum(v) ? (session.side === 'right' ? -v : v) : undefined]; }
  return [m[metric.key]];
}
