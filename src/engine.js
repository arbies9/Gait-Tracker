/*
 * Gait Tracker measurement engine.
 *
 * Input: joint positions (the 33 MediaPipe pose landmarks, in pixels) over time for one person.
 * Output: step timing, left/right symmetry, joint angles and trunk sway.
 *
 * Method, in brief:
 *  - Positions are resampled to an even time base and low-pass filtered (zero-phase Butterworth, 6 Hz).
 *  - Side view: heel strike and toe-off are the forward and backward extremes of each ankle
 *    relative to the pelvis (Zeni et al. 2008; applied to video keypoints by Stenum et al. 2021).
 *  - Front/back view: trunk lean, sway, pelvic tilt and stance width, all scaled to body size.
 *  - Calibration: a measured distance between two marks on the floor gives real lengths and speed;
 *    something upright in the picture gives the camera's lean, which is taken out of the angles.
 *
 * Pure functions, no DOM. Runs in the browser (global GaitEngine) and in Node (module.exports).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GaitEngine = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '0.3.0';

  // MediaPipe pose landmark indices.
  const LM = {
    nose: 0, lEar: 7, rEar: 8, lSh: 11, rSh: 12, lElb: 13, rElb: 14, lWr: 15, rWr: 16,
    lHip: 23, rHip: 24, lKnee: 25, rKnee: 26, lAnk: 27, rAnk: 28, lHeel: 29, rHeel: 30, lToe: 31, rToe: 32,
  };
  const N_LM = 33;
  const LEG = {
    L: { hip: LM.lHip, knee: LM.lKnee, ank: LM.lAnk, heel: LM.lHeel, toe: LM.lToe },
    R: { hip: LM.rHip, knee: LM.rKnee, ank: LM.rAnk, heel: LM.rHeel, toe: LM.rToe },
  };
  const OTHER = { L: 'R', R: 'L' };
  // Which landmark times each gait event. 'ankle' follows Stenum et al. 2021 (video keypoints);
  // 'heeltoe' follows Zeni et al. 2008 (heel for contact, toe for lift-off).
  const EVENT_MARKERS = { ankle: { hs: 'ank', to: 'ank' }, heeltoe: { hs: 'heel', to: 'toe' }, ankletoe: { hs: 'ank', to: 'toe' } };
  const DEG = 180 / Math.PI;

  // Leg length (hip joint to ankle joint) as a fraction of standing height.
  // Thigh 0.245 H + shank 0.246 H (Drillis & Contini segment proportions, as tabulated by Winter).
  const LEG_TO_HEIGHT = 0.491;
  // Calibration. A picture turned further than MAX_ROLL is a camera to set straight, not to correct.
  // A leg that the floor marks put this far from what the height suggests points to a wrong scale.
  const MAX_ROLL = 15, SCALE_TOLERANCE = 0.2, LEG_LIKELY = [0.45, 1.15];

  /* ------------------------------------------------------------------ small numeric helpers */

  const isNum = (v) => typeof v === 'number' && isFinite(v);
  function mean(a) { if (!a.length) return NaN; let s = 0; for (const v of a) s += v; return s / a.length; }
  function sd(a) {
    if (a.length < 2) return NaN;
    const m = mean(a); let s = 0; for (const v of a) s += (v - m) * (v - m);
    return Math.sqrt(s / (a.length - 1));
  }
  function percentile(a, p) {
    const b = a.filter(isNum).sort((x, y) => x - y);
    if (!b.length) return NaN;
    const k = (b.length - 1) * p, lo = Math.floor(k), hi = Math.ceil(k);
    return b[lo] + (b[hi] - b[lo]) * (k - lo);
  }
  const median = (a) => percentile(a, 0.5);
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
  const round = (v, d) => (isNum(v) ? +v.toFixed(d) : null);

  /** Linear interpolation of a uniformly sampled signal at fractional index. */
  function sampleAt(y, idx) {
    if (!(idx >= 0 && idx <= y.length - 1)) return NaN;
    const i = Math.floor(idx), f = idx - i;
    if (i >= y.length - 1) return y[y.length - 1];
    return y[i] + (y[i + 1] - y[i]) * f;
  }

  /**
   * Zero-phase low-pass: 2nd-order Butterworth run forward then backward.
   * Coefficients follow Winter (Biomechanics and Motor Control of Human Movement), including
   * the cutoff correction for the double pass.
   */
  function lowpass(x, fs, fc) {
    const n = x.length;
    if (n < 6 || fc >= fs * 0.4) return Float64Array.from(x);
    const C = 0.802; // (2^(1/2) - 1)^(1/4), two passes
    const wc = Math.tan(Math.PI * fc / fs) / C;
    const k1 = Math.SQRT2 * wc, k2 = wc * wc;
    const a0 = k2 / (1 + k1 + k2), a1 = 2 * a0, a2 = a0;
    const k3 = 2 * a0 / k2;
    const b1 = -2 * a0 + k3, b2 = 1 - 2 * a0 - k3;
    const pad = Math.min(n - 1, Math.round(3 * fs / fc));
    const m = n + 2 * pad;
    const ext = new Float64Array(m);
    for (let i = 0; i < pad; i++) ext[i] = 2 * x[0] - x[pad - i];          // odd reflection
    for (let i = 0; i < n; i++) ext[pad + i] = x[i];
    for (let i = 0; i < pad; i++) ext[pad + n + i] = 2 * x[n - 1] - x[n - 2 - i];
    const pass = (src) => {
      const out = new Float64Array(m);
      out[0] = src[0]; out[1] = src[1];
      for (let i = 2; i < m; i++) out[i] = a0 * src[i] + a1 * src[i - 1] + a2 * src[i - 2] + b1 * out[i - 1] + b2 * out[i - 2];
      return out;
    };
    const fwd = pass(ext).reverse();
    const back = pass(fwd).reverse();
    return back.slice(pad, pad + n);
  }

  /** Local maxima with a minimum prominence and minimum spacing (in samples). */
  function findPeaks(y, minDist, minProm) {
    const n = y.length, cand = [];
    for (let i = 1; i < n - 1; i++) {
      if (y[i] > y[i - 1] && y[i] >= y[i + 1]) {
        let j = i;
        while (j + 1 < n - 1 && y[j + 1] === y[i]) j++;
        if (y[j + 1] < y[i]) cand.push((i + j) >> 1);
        i = j;
      }
    }
    const good = [];
    for (const p of cand) {
      let l = y[p], r = y[p];
      for (let i = p - 1; i >= 0 && y[i] <= y[p]; i--) l = Math.min(l, y[i]);
      for (let i = p + 1; i < n && y[i] <= y[p]; i++) r = Math.min(r, y[i]);
      const prom = y[p] - Math.max(l, r);
      if (prom >= minProm) good.push({ i: p, v: y[p], prom });
    }
    good.sort((a, b) => b.v - a.v);
    const kept = [];
    for (const c of good) if (kept.every((k) => Math.abs(k.i - c.i) >= minDist)) kept.push(c);
    kept.sort((a, b) => a.i - b.i);
    return kept;
  }

  /** Sub-sample position of an extremum by fitting a parabola through three points. */
  function refine(y, i) {
    if (i <= 0 || i >= y.length - 1) return i;
    const den = y[i - 1] - 2 * y[i] + y[i + 1];
    if (den === 0) return i;
    return i + clamp(0.5 * (y[i - 1] - y[i + 1]) / den, -0.5, 0.5);
  }

  /**
   * Dominant repetition period of a signal, from its autocorrelation.
   * Returns { period (s), strength (0..1) } or null.
   */
  function dominantPeriod(y, fs, tMin, tMax) {
    const n = y.length;
    if (n < 8) return null;
    const m = mean(y);
    const x = new Float64Array(n);
    let e0 = 0;
    for (let i = 0; i < n; i++) { x[i] = y[i] - m; e0 += x[i] * x[i]; }
    if (!(e0 > 0)) return null;
    const lagMin = Math.max(2, Math.floor(tMin * fs));
    const lagMax = Math.min(Math.floor(n * 0.6), Math.ceil(tMax * fs));
    if (lagMax - lagMin < 3) return null;
    const ac = new Float64Array(lagMax + 2);
    for (let lag = lagMin - 1; lag <= lagMax + 1; lag++) {
      if (lag < 1 || lag >= n) continue;
      let s = 0;
      for (let i = 0; i + lag < n; i++) s += x[i] * x[i + lag];
      ac[lag] = (s / e0) * (n / (n - lag));
    }
    let best = null;
    const peaks = [];
    for (let lag = lagMin; lag <= lagMax; lag++) {
      if (ac[lag] > ac[lag - 1] && ac[lag] >= ac[lag + 1]) {
        peaks.push(lag);
        if (best === null || ac[lag] > ac[best]) best = lag;
      }
    }
    if (best === null || ac[best] < 0.3) return null;
    // Prefer the shortest lag that is nearly as strong (avoids picking 2x the true period).
    let pick = best;
    for (const lag of peaks) if (ac[lag] >= 0.8 * ac[best]) { pick = lag; break; }
    return { period: refine(ac, pick) / fs, strength: clamp(ac[pick], 0, 1) };
  }

  /**
   * Peak-to-peak size of a movement that repeats once per stride, measured so that frame-to-frame
   * jitter does not inflate it. Over windows two strides long, fit a constant plus the stride
   * rhythm and its first overtone by least squares, and take the range of the fitted curve.
   * Returns the median over windows, or null.
   */
  function cyclicRange(y, fs, period) {
    const win = Math.round(2 * period * fs), hop = Math.max(1, Math.round(period * fs)), w = 2 * Math.PI / period;
    const out = [];
    for (let s = 0; s + win <= y.length; s += hop) {
      const A = Array.from({ length: 5 }, () => new Float64Array(6));
      let cnt = 0;
      for (let i = s; i < s + win; i++) {
        if (!isNum(y[i])) continue;
        const t = (i - s) / fs, b = [1, Math.cos(w * t), Math.sin(w * t), Math.cos(2 * w * t), Math.sin(2 * w * t)];
        for (let r = 0; r < 5; r++) { for (let c = 0; c < 5; c++) A[r][c] += b[r] * b[c]; A[r][5] += b[r] * y[i]; }
        cnt++;
      }
      if (cnt < 0.9 * win) continue;
      // Gaussian elimination with partial pivoting.
      let okFit = true;
      for (let c = 0; c < 5 && okFit; c++) {
        let piv = c;
        for (let r = c + 1; r < 5; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
        if (Math.abs(A[piv][c]) < 1e-9) { okFit = false; break; }
        const tmp = A[c]; A[c] = A[piv]; A[piv] = tmp;
        for (let r = 0; r < 5; r++) if (r !== c) { const f = A[r][c] / A[c][c]; for (let k = c; k < 6; k++) A[r][k] -= f * A[c][k]; }
      }
      if (!okFit) continue;
      const k = A.map((row, i) => row[5] / row[i]);
      let lo = Infinity, hi = -Infinity;
      for (let q = 0; q < 48; q++) {
        const a = 2 * Math.PI * q / 48, v = k[0] + k[1] * Math.cos(a) + k[2] * Math.sin(a) + k[3] * Math.cos(2 * a) + k[4] * Math.sin(2 * a);
        lo = Math.min(lo, v); hi = Math.max(hi, v);
      }
      out.push(hi - lo);
    }
    return out.length ? median(out) : null;
  }

  /* ------------------------------------------------------------------ people in the video */

  /** Normalise a pose to an array of 33 [x, y, visibility] triples. Accepts [x,y,vis] or [x,y,z,vis]. */
  function normPose(p) {
    if (!p || p.length < N_LM) return null;
    const out = new Array(N_LM);
    for (let j = 0; j < N_LM; j++) {
      const q = p[j];
      out[j] = q.length >= 4 ? [q[0], q[1], q[3]] : [q[0], q[1], q.length >= 3 ? q[2] : 1];
    }
    return out;
  }
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const mid = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];

  /** Body centre (mid-hip) and a size measure (torso + leg length) that ignores arm position. */
  function poseBox(p) {
    const hip = mid(p[LM.lHip], p[LM.rHip]), sh = mid(p[LM.lSh], p[LM.rSh]);
    const legL = dist(p[LM.lHip], p[LM.lKnee]) + dist(p[LM.lKnee], p[LM.lAnk]);
    const legR = dist(p[LM.rHip], p[LM.rKnee]) + dist(p[LM.rKnee], p[LM.rAnk]);
    let vis = 0;
    for (const j of [LM.lSh, LM.rSh, LM.lHip, LM.rHip, LM.lKnee, LM.rKnee, LM.lAnk, LM.rAnk]) vis += p[j][2];
    return { c: hip, size: dist(hip, sh) + (legL + legR) / 2, vis: vis / 8 };
  }

  /**
   * The different people in one frame. The model sometimes reports the same person twice:
   * the more confident copy is kept. Returns [{ p: pose, box: { c, size, vis } }].
   */
  function distinctPoses(poses) {
    const cands = (poses || []).map(normPose).filter(Boolean).map((p) => ({ p, box: poseBox(p) })).filter((c) => c.box.size > 1);
    cands.sort((a, b) => b.box.vis - a.box.vis);
    const uniq = [];
    for (const c of cands) if (uniq.every((u) => dist(u.box.c, c.box.c) > 0.35 * Math.max(u.box.size, c.box.size))) uniq.push(c);
    return uniq;
  }

  /**
   * Group per-frame detections into people ("tracks"), so one person can be measured when
   * several are in view. frames: [{ t, poses: [pose, ...] }].
   * Returns tracks sorted by how likely each is to be the person walking, best first:
   * [{ id, times: [...], poses: [...], duration, size, travel, score }]
   */
  function buildTracks(frames) {
    const tracks = [];
    let live = [];
    // How long a person may go unseen before their track is closed: longer when the frames
    // themselves are far apart (a quick skim of the video rather than every frame).
    const gaps = [];
    for (let i = 1; i < frames.length; i++) gaps.push(frames[i].t - frames[i - 1].t);
    const step = gaps.length ? median(gaps) : 1 / 30;
    const expire = Math.max(0.5, 3 * step), rejoin = Math.max(1.2, 5 * step);
    for (const f of frames) {
      const cands = distinctPoses(f.poses);

      live = live.filter((tr) => f.t - tr.lastT <= expire);
      const pairs = [];
      for (const tr of live) {
        for (const c of cands) {
          const dt = f.t - tr.lastT;
          const pred = [tr.lastC[0] + tr.vel[0] * dt, tr.lastC[1] + tr.vel[1] * dt];
          const d = Math.min(dist(pred, c.box.c), dist(tr.lastC, c.box.c)) / tr.lastSize;
          const sizeRatio = c.box.size / tr.lastSize;
          if (d < 0.5 + 1.5 * dt && sizeRatio > 0.6 && sizeRatio < 1.67) pairs.push({ tr, c, d });
        }
      }
      pairs.sort((a, b) => a.d - b.d);
      const usedT = new Set(), usedC = new Set();
      for (const { tr, c } of pairs) {
        if (usedT.has(tr) || usedC.has(c)) continue;
        usedT.add(tr); usedC.add(c);
        const dt = Math.max(1e-3, f.t - tr.lastT);
        const v = [(c.box.c[0] - tr.lastC[0]) / dt, (c.box.c[1] - tr.lastC[1]) / dt];
        tr.vel = [0.7 * tr.vel[0] + 0.3 * v[0], 0.7 * tr.vel[1] + 0.3 * v[1]];
        tr.path += dist(c.box.c, tr.lastC);
        tr.lastC = c.box.c; tr.lastSize = c.box.size; tr.lastT = f.t;
        tr.times.push(f.t); tr.poses.push(c.p); tr.sizes.push(c.box.size);
      }
      for (const c of cands) {
        if (usedC.has(c)) continue;
        const tr = { times: [f.t], poses: [c.p], sizes: [c.box.size], firstC: c.box.c, lastC: c.box.c, lastSize: c.box.size, lastT: f.t, vel: [0, 0], path: 0 };
        tracks.push(tr); live.push(tr);
      }
    }
    // Stitch a track that was briefly lost (person passes behind something) back together.
    tracks.sort((a, b) => a.times[0] - b.times[0]);
    for (let i = 0; i < tracks.length; i++) {
      const a = tracks[i];
      if (!a) continue;
      for (let j = i + 1; j < tracks.length; j++) {
        const b = tracks[j];
        if (!b) continue;
        const gap = b.times[0] - a.lastT;
        if (gap <= 0 || gap > rejoin) continue;
        const pred = [a.lastC[0] + a.vel[0] * gap, a.lastC[1] + a.vel[1] * gap];
        const sizeRatio = b.sizes[0] / a.lastSize;
        if (dist(pred, b.firstC) < 1.0 * a.lastSize && sizeRatio > 0.6 && sizeRatio < 1.67) {
          a.times.push(...b.times); a.poses.push(...b.poses); a.sizes.push(...b.sizes);
          a.path += b.path + dist(a.lastC, b.firstC);
          a.lastC = b.lastC; a.lastSize = b.lastSize; a.lastT = b.lastT; a.vel = b.vel;
          tracks[j] = null;
        }
      }
    }
    const parts = tracks.filter(Boolean).filter((tr) => tr.times.length >= 5).map((tr) => {
      const size = median(tr.sizes);
      const duration = tr.lastT - tr.times[0];
      const growth = Math.abs(Math.log(tr.sizes[tr.sizes.length - 1] / tr.sizes[0]));
      const travel = tr.path / size + 3 * growth; // moving across the frame, or toward/away from the camera
      return { tr, t0: tr.times[0], t1: tr.lastT, size, duration, travel, score: duration * (0.5 + Math.min(travel, 8)) * Math.sqrt(size) };
    });
    parts.sort((a, b) => b.score - a.score);
    // A patient who walks out of the picture and comes back is one person, not two. A later
    // sighting joins an earlier one when the two never overlap in time, are of similar size,
    // and the person reappears close to where they left (the same edge of the picture).
    const people = [];
    for (const part of parts) {
      let home = null;
      for (const who of people) {
        const ratio = part.size / who.size;
        if (ratio < 0.5 || ratio > 2) continue;
        if (who.parts.some((q) => Math.min(q.t1, part.t1) - Math.max(q.t0, part.t0) > 0.2)) continue;
        const before = who.parts.filter((q) => q.t1 <= part.t0 + 0.2).sort((a, b) => b.t1 - a.t1)[0];
        const after = who.parts.filter((q) => q.t0 >= part.t1 - 0.2).sort((a, b) => a.t0 - b.t0)[0];
        const near = (a, b) => dist(a.tr.lastC, b.tr.firstC) <= Math.min(3, 1.2 + 1.5 * Math.max(0, b.t0 - a.t1)) * who.size;
        if ((before && !near(before, part)) || (after && !near(part, after))) continue;
        home = who; break;
      }
      if (home) home.parts.push(part); else people.push({ parts: [part], size: part.size });
    }
    const out = people.map((who) => {
      who.parts.sort((a, b) => a.t0 - b.t0);
      const cat = (key) => who.parts.flatMap((q) => q.tr[key]);
      const sum = (key) => who.parts.reduce((s, q) => s + q[key], 0);
      return { times: cat('times'), poses: cat('poses'), sizes: cat('sizes'), duration: sum('duration'), size: who.size, travel: sum('travel'), score: sum('score'), sightings: who.parts.length };
    });
    out.sort((a, b) => b.score - a.score);
    out.forEach((tr, i) => { tr.id = i + 1; });
    return out;
  }

  /* ------------------------------------------------------------------ preparation */

  /**
   * Repair brief left/right leg mix-ups (a known failure of pose models in side views).
   * A mix-up shows as both legs jumping to each other's place while they are well apart. Only
   * short mix-ups are repaired, a few frames that flip and flip back: the model's own labelling
   * is trusted otherwise, so a repair can never spread along the video.
   * With repair = false nothing is changed and the mix-ups still present are counted.
   * Returns { fixed, unmatched }.
   */
  function fixLegSwaps(times, poses, repair) {
    if (repair === undefined) repair = true;
    const pairs = [[LM.lKnee, LM.rKnee], [LM.lAnk, LM.rAnk], [LM.lHeel, LM.rHeel], [LM.lToe, LM.rToe]];
    const idx = [];
    for (let i = 0; i < poses.length; i++) if (poses[i]) idx.push(i);
    const n = idx.length, MAX = 6;
    // Only frames that follow each other closely are compared: over a longer gap a swinging
    // leg can pass the other one, which looks just like a mix-up.
    const joined = (q) => q > 0 && times[idx[q]] - times[idx[q - 1]] < 0.075;
    const flip = new Uint8Array(n);
    for (let q = 1; q < n; q++) {
      if (!joined(q)) continue;
      const p = poses[idx[q]], prev = poses[idx[q - 1]];
      let keep = 0, swap = 0;
      for (const [l, r] of pairs) {
        keep += dist(p[l], prev[l]) + dist(p[r], prev[r]);
        swap += dist(p[l], prev[r]) + dist(p[r], prev[l]);
      }
      const leg = dist(prev[LM.lHip], prev[LM.lKnee]) + dist(prev[LM.lKnee], prev[LM.lAnk]);
      if (dist(prev[LM.lAnk], prev[LM.rAnk]) > 0.25 * leg && swap < 0.4 * keep && keep > 0.5 * leg) flip[q] = 1;
    }
    const swapLegs = (p) => { for (const [l, r] of pairs.concat([[LM.lHip, LM.rHip]])) { const tmp = p[l]; p[l] = p[r]; p[r] = tmp; } };
    let fixed = 0, unmatched = 0;
    for (let q = 1; q < n; q++) {
      if (!flip[q]) continue;
      if (!repair) { unmatched++; continue; }
      let end = -1;
      for (let k = q + 1; k < n && joined(k) && k - q <= MAX; k++) if (flip[k]) { end = k; break; }
      if (end > 0) { for (let k = q; k < end; k++) { swapLegs(poses[idx[k]]); fixed++; } q = end; }
    }
    return { fixed, unmatched };
  }

  /**
   * Throw out frames where the pose model clearly lost the body: a limb folded above the hip,
   * a segment suddenly stretched or shrunk, the body partly outside the picture, or the trunk
   * jumping sideways between frames. Returns { wrong, outside }: frames removed because the
   * pose was implausible, and frames removed because the body was partly out of the picture.
   */
  function screenFrames(times, poses, width, height, shortest, seated) {
    // seated: the person is sitting on a bike. The thigh then comes up level with the hip on every
    // turn of the pedals, the trunk leans far forward, and the leg away from the camera is hidden
    // behind the bike, so the pose model can only guess at it. None of that is a tracking fault.
    // Only the trunk is checked then: that it is in the picture and moves smoothly.
    // How far a thigh or shank may shrink in the picture before the frame is taken for a tracking
    // fault. In level walking a leg never points far toward the camera. On stairs it does (a lifted
    // thigh, or the shank of a leg reaching down a step, seen along the stairs), so the caller allows more.
    const least = shortest || 0.4;
    const idx = [];
    let outside = 0;
    for (let i = 0; i < poses.length; i++) if (poses[i]) idx.push(i);
    if (idx.length < 8) return { wrong: 0, outside: 0 };
    const len = (p, a, b) => dist(p[a], p[b]);
    // Sizes are judged against the trunk length in the same frame, so a walker who grows in
    // the picture (coming toward the camera) is not mistaken for a tracking fault.
    const torsoOf = (p) => Math.max(1, dist(mid(p[LM.lSh], p[LM.rSh]), mid(p[LM.lHip], p[LM.rHip])));
    const segs = [[LM.lHip, LM.lKnee], [LM.rHip, LM.rKnee], [LM.lKnee, LM.lAnk], [LM.rKnee, LM.rAnk]];
    const med = segs.map(([a, b]) => median(idx.map((i) => len(poses[i], a, b) / torsoOf(poses[i]))));
    const thigh = (med[0] + med[1]) / 2, shank = (med[2] + med[3]) / 2, leg = thigh + shank; // in trunk lengths
    const body = [LM.lSh, LM.rSh, LM.lHip, LM.rHip, LM.lKnee, LM.rKnee, LM.lAnk, LM.rAnk];
    const bad = new Set();
    for (const i of idx) {
      const p = poses[i], sz = torsoOf(p);
      let wrong = false;
      if (!seated) {
        segs.forEach(([a, b], k) => { const r = len(p, a, b) / sz / med[k]; if (r < least || r > 1.75) wrong = true; });
        for (const [h, k, a] of [[LM.lHip, LM.lKnee, LM.lAnk], [LM.rHip, LM.rKnee, LM.rAnk]]) {
          if (p[k][1] < p[h][1] + 0.15 * thigh * sz) wrong = true;       // knee not below the hip
          if (p[a][1] < p[k][1] + 0.1 * shank * sz) wrong = true;        // ankle not below the knee
        }
        if (mid(p[LM.lSh], p[LM.rSh])[1] > mid(p[LM.lHip], p[LM.rHip])[1] - 0.5 * sz) wrong = true; // trunk far from upright
      }
      let out = false;
      if (width && height) for (const j of (seated ? body.slice(0, 4) : body)) if (p[j][0] < 0 || p[j][0] > width || p[j][1] < 0 || p[j][1] > height) out = true;
      if (out && !wrong) outside++;
      if (wrong || out) bad.add(i);
    }
    // A knee or ankle that jumps away from where its neighbouring frames put it (relative to the
    // pelvis) and jumps back is a one-off tracking error, often a brief left/right mix-up.
    if (!seated) {
      const ok0 = idx.filter((i) => !bad.has(i));
      const relPos = (p, j) => { const h = mid(p[LM.lHip], p[LM.rHip]), sz = torsoOf(p); return [(p[j][0] - h[0]) / sz, (p[j][1] - h[1]) / sz]; };
      for (let q = 0; q < ok0.length; q++) {
        const i = ok0[q];
        const nb = [];
        for (let k = Math.max(0, q - 3); k <= Math.min(ok0.length - 1, q + 3); k++) if (k !== q && Math.abs(times[ok0[k]] - times[i]) <= 0.125) nb.push(ok0[k]);
        if (nb.length < 4 || !(nb.some((k) => k < i) && nb.some((k) => k > i))) continue;
        for (const j of [LM.lKnee, LM.rKnee, LM.lAnk, LM.rAnk]) {
          const me = relPos(poses[i], j), xs = [], ys = [];
          for (const k of nb) { const r = relPos(poses[k], j); xs.push(r[0]); ys.push(r[1]); }
          if (Math.hypot(me[0] - median(xs), me[1] - median(ys)) > 0.2 * leg) { bad.add(i); break; }
        }
      }
    }
    // The trunk moves smoothly: compare each frame with a straight-line fit through its neighbours.
    // (Seated on a bike, the hip and shoulder away from the camera are guesses that wander, so each
    // side of the trunk is judged by itself and a frame goes only if both sides jump.)
    const centre = (p) => { const h = mid(p[LM.lHip], p[LM.rHip]), sh = mid(p[LM.lSh], p[LM.rSh]); return [h[0], h[1], sh[0], sh[1]]; };
    const sideOf = (hipJ, shJ) => (p) => [p[hipJ][0], p[hipJ][1], p[shJ][0], p[shJ][1]];
    const good = idx.filter((i) => !bad.has(i));
    for (let q = 0; q < good.length; q++) {
      const i = good[q], limit = 0.14 * leg * torsoOf(poses[i]);
      const nb = [];
      for (let k = Math.max(0, q - 6); k <= Math.min(good.length - 1, q + 6); k++) if (k !== q && Math.abs(times[good[k]] - times[i]) <= 0.22) nb.push(good[k]);
      if (nb.length < 4 || !(nb.some((k) => k < i) && nb.some((k) => k > i))) continue;
      const jumps = (where) => {
        const c = where(poses[i]);
        for (let dim = 0; dim < 4; dim++) {
          let sx = 0, sy = 0, sxx = 0, sxy = 0;
          for (const k of nb) { const x = times[k] - times[i], y = where(poses[k])[dim]; sx += x; sy += y; sxx += x * x; sxy += x * y; }
          const den = nb.length * sxx - sx * sx;
          const predicted = den > 1e-12 ? (sy - ((nb.length * sxy - sx * sy) / den) * sx) / nb.length : sy / nb.length;
          if (Math.abs(c[dim] - predicted) > limit) return true;
        }
        return false;
      };
      if (seated ? jumps(sideOf(LM.lHip, LM.lSh)) && jumps(sideOf(LM.rHip, LM.rSh)) : jumps(centre)) bad.add(i);
    }
    for (const i of bad) poses[i] = null;
    return { wrong: bad.size - outside, outside };
  }

  /**
   * Resample to an even time base and smooth.
   * Returns { fs, t0, n, X[33], Y[33], V[33], ok (Uint8Array), segments: [[i0, i1], ...] }.
   */
  function prepare(times, poses) {
    const src = [];
    for (let i = 0; i < times.length; i++) if (poses[i] && (!src.length || times[i] > src[src.length - 1].t + 1e-6)) src.push({ t: times[i], p: poses[i] });
    if (src.length < 12) return null;
    const dts = [];
    for (let i = 1; i < src.length; i++) dts.push(src[i].t - src[i - 1].t);
    const native = 1 / median(dts);
    const fs = clamp(Math.round(native), 10, 120);
    const t0 = src[0].t, t1 = src[src.length - 1].t;
    const n = Math.floor((t1 - t0) * fs) + 1;
    if (n < 12) return null;
    const maxGap = Math.max(0.25, 2.5 / native);
    const X = [], Y = [], V = [];
    for (let j = 0; j < N_LM; j++) { X.push(new Float64Array(n)); Y.push(new Float64Array(n)); V.push(new Float64Array(n)); }
    const ok = new Uint8Array(n);
    let k = 0;
    for (let i = 0; i < n; i++) {
      const tg = t0 + i / fs;
      while (k < src.length - 2 && src[k + 1].t < tg) k++;
      const a = src[k], b = src[Math.min(k + 1, src.length - 1)];
      const span = b.t - a.t;
      if (span > maxGap && tg > a.t + 1e-9 && tg < b.t - 1e-9) continue; // inside a gap in tracking
      const f = span > 0 ? clamp((tg - a.t) / span, 0, 1) : 0;
      for (let j = 0; j < N_LM; j++) {
        X[j][i] = a.p[j][0] + (b.p[j][0] - a.p[j][0]) * f;
        Y[j][i] = a.p[j][1] + (b.p[j][1] - a.p[j][1]) * f;
        V[j][i] = a.p[j][2] + (b.p[j][2] - a.p[j][2]) * f;
      }
      ok[i] = 1;
    }
    const segments = [];
    let s = -1;
    for (let i = 0; i <= n; i++) {
      if (i < n && ok[i]) { if (s < 0) s = i; }
      else if (s >= 0) { if (i - s >= Math.round(0.8 * fs)) segments.push([s, i - 1]); else for (let q = s; q < i; q++) ok[q] = 0; s = -1; }
    }
    const fc = Math.min(6, 0.3 * fs);
    for (const [i0, i1] of segments) {
      for (let j = 0; j < N_LM; j++) {
        X[j].set(lowpass(X[j].subarray(i0, i1 + 1), fs, fc), i0);
        Y[j].set(lowpass(Y[j].subarray(i0, i1 + 1), fs, fc), i0);
      }
    }
    return { fs, native, t0, n, X, Y, V, ok, segments };
  }

  /** Runs of consecutive true values at least minLen long: [[i0, i1], ...]. */
  function runs(mask, minLen) {
    const out = [];
    let s = -1;
    for (let i = 0; i <= mask.length; i++) {
      if (i < mask.length && mask[i]) { if (s < 0) s = i; }
      else if (s >= 0) { if (i - s >= minLen) out.push([s, i - 1]); s = -1; }
    }
    return out;
  }

  function movingAverage(y, w) {
    const n = y.length, out = new Float64Array(n), h = Math.max(0, Math.floor(w / 2));
    for (let i = 0; i < n; i++) {
      let s = 0, c = 0;
      for (let k = Math.max(0, i - h); k <= Math.min(n - 1, i + h); k++) if (isNum(y[k])) { s += y[k]; c++; }
      out[i] = c ? s / c : NaN;
    }
    return out;
  }

  /* ------------------------------------------------------------------ calibration */

  /**
   * Work out a camera calibration from points marked in the picture.
   * cal: { dist: { a: [x, y], b: [x, y], m } | null, up: { a: [x, y], b: [x, y] } | null }
   *   dist: two marks on the floor on the line the patient walks along, m metres apart.
   *   up: the two ends of something that stands upright (a door frame, a plumb line).
   *   Positions are fractions of the picture: 0,0 is its top left corner and 1,1 its bottom right.
   * Returns {
   *   rollDeg:   how far the picture is turned clockwise (a true upright leans right by this), or null
   *   mPerPx:    metres per picture pixel along the walking line, or null
   *   slantDeg:  how far the line between the floor marks is from level, once the picture is levelled
   *              (positive: its right end is lower). A level floor filmed square-on gives about 0.
   *   spanPct:   how much of the picture's width the floor marks span
   *   upPct:     how much of the picture's height the upright spans
   *   acrossM:   how much floor the picture shows from side to side, at the walking line }
   */
  function calibrate(cal, width, height) {
    const out = { rollDeg: null, mPerPx: null, slantDeg: null, spanPct: null, upPct: null, acrossM: null };
    const pt = (p) => (Array.isArray(p) && isNum(p[0]) && isNum(p[1]) && width > 0 && height > 0 ? [p[0] * width, p[1] * height] : null);
    const up = cal && cal.up, dist = cal && cal.dist;
    const ua = up && pt(up.a), ub = up && pt(up.b);
    if (ua && ub && Math.hypot(ua[0] - ub[0], ua[1] - ub[1]) > 1) {
      const top = ua[1] <= ub[1] ? ua : ub, bottom = top === ua ? ub : ua;
      out.rollDeg = round(Math.atan2(top[0] - bottom[0], bottom[1] - top[1]) * DEG, 2);
      out.upPct = round(100 * Math.hypot(ua[0] - ub[0], ua[1] - ub[1]) / height, 0);
    }
    const da = dist && pt(dist.a), db = dist && pt(dist.b);
    if (da && db && isNum(dist.m) && dist.m > 0) {
      // Level the two marks the same way the joint positions will be levelled.
      const a = (out.rollDeg || 0) / DEG, c = Math.cos(a), s = Math.sin(a), cx = width / 2, cy = height / 2;
      const turn = (p) => { const dx = p[0] - cx, dy = p[1] - cy; return [cx + dx * c + dy * s, cy - dx * s + dy * c]; };
      const p = turn(da), q = turn(db), left = p[0] <= q[0] ? p : q, right = left === p ? q : p;
      const dx = right[0] - left[0];
      if (dx > 1) {
        out.mPerPx = dist.m / dx;
        out.slantDeg = round(Math.atan2(right[1] - left[1], dx) * DEG, 2);
        out.spanPct = round(100 * dx / width, 0);
        out.acrossM = round(out.mPerPx * width, 2);
      }
    }
    return out;
  }

  /**
   * How a phone is being held, from its orientation sensor (the beta and gamma angles of a
   * deviceorientation event, in degrees) and the way its screen is turned (screen.orientation.angle).
   * Returns { roll, pitch } in degrees:
   *   roll:  how far the picture of the rear camera is turned clockwise (0 when the phone is level);
   *   pitch: how far the rear camera points above the horizon (negative: it looks downward).
   */
  function tilt(beta, gamma, screenAngle) {
    if (!isNum(beta) || !isNum(gamma)) return null;
    const b = beta / DEG, g = gamma / DEG, a = (isNum(screenAngle) ? screenAngle : 0) / DEG;
    // Which way is up, in the phone's own axes (x: to the right of the screen held upright,
    // y: toward its top, z: out of the screen). Holds at every angle, including a phone standing
    // upright, where the sensor's own gamma angle jumps about.
    const ux = -Math.cos(b) * Math.sin(g), uy = Math.sin(b), uz = Math.cos(b) * Math.cos(g);
    const upOnScreen = ux * Math.sin(a) + uy * Math.cos(a), rightOnScreen = ux * Math.cos(a) - uy * Math.sin(a);
    return { roll: round(Math.atan2(rightOnScreen, upOnScreen) * DEG, 1), pitch: round(Math.asin(clamp(-uz, -1, 1)) * DEG, 1) };
  }

  /* ------------------------------------------------------------------ main analysis */

  /**
   * What every kind of measurement starts with: tidy the joint positions, level the picture, work
   * out the body's size and which way the camera is looking, and note what may make the reading
   * unreliable. Returns a failed result ({ ok: false, error, message }) when there is nothing to
   * measure, or everything the measurements themselves build on.
   * opts: { view: 'auto'|'side'|'front', heightCm, rollDeg, limbsMayShorten (stairs: a leg may point toward the camera),
   *         seated (cycling: only the trunk is checked for tracking faults, and the legs are not swapped) }
   */
  function setup(input, opts) {
    const times = input.times.slice();
    const poses = input.poses.map((p) => (p ? normPose(p) : null));
    const nSrc = times.length;
    const nFound = poses.filter(Boolean).length;
    const quality = { framesTotal: nSrc, poseFoundPct: nSrc ? round(100 * nFound / nSrc, 1) : 0, flags: [] };
    const flag = (level, code, text) => quality.flags.push({ level, code, text });
    const fail = (code, text) => ({ ok: false, error: code, message: text, quality, version: VERSION });

    if (nFound < 12) return fail('no_person', 'No person could be tracked in this video.');
    // (On a bike the legs are not put right against each other: the hidden one is only a guess, and
    // swapping its joints with the visible leg's would spoil the leg that can be measured.)
    const seated = !!(opts && opts.seated);
    quality.swapsFixed = seated ? 0 : fixLegSwaps(times, poses).fixed;
    const screened = screenFrames(times, poses, input.width, input.height, opts && opts.limbsMayShorten ? 0.15 : 0.4, seated);
    quality.glitchFrames = screened.wrong;
    quality.outsideFrames = screened.outside;
    const swapsLeft = seated ? 0 : fixLegSwaps(times, poses, false).unmatched;
    const d = prepare(times, poses);
    if (!d || !d.segments.length) {
      if (screened.wrong + screened.outside > 0.4 * nFound) return fail('out_of_view', 'The body could not be followed: for most of the video it was partly outside the picture or hidden. Film from further back so the whole body stays in view.');
      return fail('too_short', 'The person was tracked for too short a time to measure.');
    }
    const { fs, n, X, Y, V, ok } = d;
    quality.fps = round(d.native, 1);

    // Feet at the frame edge mean the pose model is guessing. Judged on the picture as it was
    // filmed, before any levelling below.
    let clippedPct = null;
    if (input.width && input.height) {
      let clipped = 0, tot = 0;
      for (let i = 0; i < n; i++) {
        if (!ok[i]) continue;
        tot++;
        const lowest = Math.max(Y[LM.lAnk][i], Y[LM.rAnk][i], Y[LM.lHeel][i], Y[LM.rHeel][i]);
        const top = Math.min(Y[LM.lSh][i], Y[LM.rSh][i]);
        if (lowest > input.height * 0.985 || top < input.height * 0.01) clipped++;
      }
      clippedPct = round(100 * clipped / Math.max(1, tot), 0);
    }

    // A camera that is not level turns the whole picture, and every angle measured against
    // "upright" with it. Turning the joint positions back by the measured amount undoes that.
    const roll = isNum(opts.rollDeg) && Math.abs(opts.rollDeg) <= MAX_ROLL ? opts.rollDeg : 0;
    if (roll) {
      const a = roll / DEG, c = Math.cos(a), s = Math.sin(a), cx = (input.width || 0) / 2, cy = (input.height || 0) / 2;
      for (let j = 0; j < N_LM; j++) {
        const xs = X[j], ys = Y[j];
        for (let i = 0; i < n; i++) { const dx = xs[i] - cx, dy = ys[i] - cy; xs[i] = cx + dx * c + dy * s; ys[i] = cy - dx * s + dy * c; }
      }
    }
    const T = (i) => d.t0 + i / fs; // sample index -> seconds
    const each = (fn) => { const o = new Float64Array(n).fill(NaN); for (let i = 0; i < n; i++) if (ok[i]) o[i] = fn(i); return o; };

    const hipX = each((i) => (X[LM.lHip][i] + X[LM.rHip][i]) / 2), hipY = each((i) => (Y[LM.lHip][i] + Y[LM.rHip][i]) / 2);
    const shX = each((i) => (X[LM.lSh][i] + X[LM.rSh][i]) / 2), shY = each((i) => (Y[LM.lSh][i] + Y[LM.rSh][i]) / 2);
    const torso = each((i) => Math.hypot(shX[i] - hipX[i], shY[i] - hipY[i]));
    const seg = (a, b, i) => Math.hypot(X[a][i] - X[b][i], Y[a][i] - Y[b][i]);
    const legLen = each((i) => (seg(LM.lHip, LM.lKnee, i) + seg(LM.lKnee, LM.lAnk, i) + seg(LM.rHip, LM.rKnee, i) + seg(LM.rKnee, LM.rAnk, i)) / 2);
    const shSep = each((i) => Math.abs(X[LM.lSh][i] - X[LM.rSh][i]));
    const viewRatio = movingAverage(each((i) => shSep[i] / Math.max(1, torso[i])), Math.round(0.3 * fs));

    const S = median(Array.from(legLen)); // leg length in pixels: the body-size yardstick
    const viewR = median(Array.from(viewRatio));
    quality.personPx = round(S / LEG_TO_HEIGHT, 0);
    const duration = (n - 1) / fs;

    // Facing direction in the picture: the nose sits ahead of the ears and the toes ahead of the
    // heels. Near zero when the walker faces the camera or walks away from it.
    const face = movingAverage(each((i) => {
      const head = X[LM.nose][i] - (X[LM.lEar][i] + X[LM.rEar][i]) / 2;
      const feet = ((X[LM.lToe][i] - X[LM.lHeel][i]) + (X[LM.rToe][i] - X[LM.rHeel][i])) / 2;
      return (head + 0.5 * feet) / S;
    }), Math.round(0.4 * fs));
    const sideways = median(Array.from(face).filter(isNum).map(Math.abs));

    // Which way is the camera looking at the walker? Seen from the side the shoulders overlap
    // and the body points along the picture; seen from the front or back it is the reverse.
    let view = opts.view;
    const looksSide = sideways >= 0.12 && viewR < 0.6;
    if (view !== 'side' && view !== 'front') view = looksSide ? 'side' : 'front';
    if ((view === 'side' && (viewR > 0.42 || sideways < 0.12)) || (view === 'front' && (viewR < 0.5 || sideways > 0.12))) {
      flag('warn', 'oblique', 'The camera is at an angle to the walker. Film straight from the side or straight from the front for dependable numbers.');
    }

    const visOf = (idx) => { const a = []; for (let i = 0; i < n; i++) if (ok[i]) a.push((V[idx[0]][i] + V[idx[1]][i]) / 2); return mean(a); };
    quality.legVisibility = { L: round(visOf([LM.lKnee, LM.lAnk]), 2), R: round(visOf([LM.rKnee, LM.rAnk]), 2) };

    if (clippedPct !== null) {
      quality.clippedPct = clippedPct;
      if (clippedPct > 15) flag('warn', 'clipped', 'The feet or shoulders leave the frame in part of the video. Step back or zoom out so the whole body stays visible.');
    }
    if (S / LEG_TO_HEIGHT < 0.22 * (input.height || 720)) flag('warn', 'small', 'The person is small in the frame. Move closer or zoom in so they fill at least a third of the picture height.');
    if (quality.poseFoundPct < 60) flag('bad', 'lost', 'The person was lost in ' + Math.round(100 - quality.poseFoundPct) + '% of the frames.');
    else if (quality.poseFoundPct < 85) flag('warn', 'lost', 'The person was lost in ' + Math.round(100 - quality.poseFoundPct) + '% of the frames.');
    if (d.native < 20) flag('warn', 'fps', 'Only ' + Math.round(d.native) + ' frames per second were analysed. Step timing is less exact below about 25.');
    if (swapsLeft > 0) flag('warn', 'swaps', 'The tracking changed its mind about which leg is which partway through. Left and right may be mixed up in part of the video: check the overlay.');
    else if (quality.swapsFixed > Math.max(3, 0.05 * nFound)) flag('warn', 'swaps', 'The left and right legs were briefly mixed up in ' + quality.swapsFixed + ' frames and corrected. Check the overlay.');
    if (quality.glitchFrames > 0.1 * nFound) flag('warn', 'glitches', 'In ' + Math.round(100 * quality.glitchFrames / nFound) + '% of the frames the tracked pose was clearly wrong and was left out.');

    const result = {
      ok: true, version: VERSION, view, viewRatio: round(viewR, 2), sideways: round(sideways, 2), duration: round(duration, 2), fs,
      legPx: round(S, 1), quality, t0: d.t0,
      // Where real lengths come from ('marks': a calibrated distance on the floor; 'height': the
      // patient's height and average body proportions; null: none, so lengths stay in leg lengths),
      // and how far the picture was turned to level it.
      scale: { source: null, legM: null, legByMarks: null, legByHeight: null, disagreePct: null },
      level: { rollDeg: round(roll, 2), corrected: roll !== 0 },
      timing: null, lengths: null, angles: null, balance: null, footfalls: null, traces: {},
    };
    const legByHeight = isNum(opts.heightCm) && opts.heightCm > 50 ? (opts.heightCm / 100) * LEG_TO_HEIGHT : null;
    result.scale.legByHeight = legByHeight ? round(legByHeight, 3) : null;

    return { input, opts, times, poses, d, fs, n, X, Y, V, ok, T, each, hipX, hipY, shX, shY, torso, legLen, viewRatio, S, viewR, face, sideways, view, quality, flag, result, legByHeight, roll, duration };
  }

  /**
   * Analyse one person's walk.
   * input: { times: number[], poses: (pose|null)[], width, height }
   * opts:  { view: 'auto'|'side'|'front', heightCm: number|null,
   *          mPerPx: metres per picture pixel along the walking line (from calibrate), or null,
   *          rollDeg: how far the picture is turned clockwise (from calibrate), or null }
   */
  function analyze(input, opts) {
    opts = Object.assign({ view: 'auto', heightCm: null, mPerPx: null, rollDeg: null }, opts || {});
    const c = setup(input, opts);
    if (c.ok === false) return c;            // nothing to measure: setup has said why
    const { d, fs, n, X, Y, ok, T, each, hipX, hipY, shX, shY, legLen, viewRatio, S, face, quality, flag, result, legByHeight, view } = c;
    if (view === 'side') analyzeSide(); else analyzeFront();
    return result;

    /* -------------------------------------------------------------- side view */
    function analyzeSide() {
      // A rider on a bike is not a walker, though the legs go round in a rhythm that could be read
      // as steps. Walking, a foot travels far along and little up and down under its hip; on the
      // pedals it goes up and down at least as far as it goes along.
      {
        const vis = quality.legVisibility || { L: 1, R: 1 }, hipJ = vis.L >= vis.R ? LM.lHip : LM.rHip, ankJ = vis.L >= vis.R ? LM.lAnk : LM.rAnk;
        const xs = [], ys = [];
        for (let i = 0; i < n; i++) if (ok[i]) { xs.push(X[ankJ][i] - X[hipJ][i]); ys.push(Y[ankJ][i] - Y[hipJ][i]); }
        const wide = percentile(xs, 0.95) - percentile(xs, 0.05), tall = percentile(ys, 0.95) - percentile(ys, 0.05);
        quality.footUpDown = round(tall / S, 2);
        if (tall > 0.3 * S && tall > 0.9 * wide) {
          flag('bad', 'pedalling', 'This does not look like walking: the feet go up and down more than they go along. If the patient is riding a bike, choose Cycling under Session details.');
          return;
        }
      }
      const dirMask = (sgn) => { const m = new Uint8Array(n); for (let i = 0; i < n; i++) m[i] = ok[i] && sgn * face[i] > 0.08 && viewRatio[i] < 0.6 ? 1 : 0; return m; };
      const passes = [];
      for (const sgn of [1, -1]) for (const [i0, i1] of runs(dirMask(sgn), Math.round(1.0 * fs))) passes.push({ i0, i1, dir: sgn });
      passes.sort((a, b) => a.i0 - b.i0);
      if (!passes.length) {
        flag('bad', 'no_walk', 'No stretch of sideways walking was found. Check that the camera view is set correctly.');
        return;
      }

      const relOf = (j) => each((i) => (X[j][i] - hipX[i]) / S);
      const rel = { L: relOf(LM.lAnk), R: relOf(LM.rAnk) };
      // Signals used to time foot contact and lift-off (ankle by default; see EVENT_MARKERS).
      const mk = EVENT_MARKERS[opts.eventMarkers] || EVENT_MARKERS.ankle;
      const relHs = { L: relOf(LEG.L[mk.hs]), R: relOf(LEG.R[mk.hs]) };
      const relTo = { L: relOf(LEG.L[mk.to]), R: relOf(LEG.R[mk.to]) };
      const ev = { L: { hs: [], to: [] }, R: { hs: [], to: [] } }; // each: { t, pass }
      const periods = [];
      passes.forEach((p, pi) => {
        const len = p.i1 - p.i0 + 1;
        const a = { L: new Float64Array(len), R: new Float64Array(len) };
        const b = { L: new Float64Array(len), R: new Float64Array(len) };
        for (let i = 0; i < len; i++) {
          a.L[i] = p.dir * relHs.L[p.i0 + i]; a.R[i] = p.dir * relHs.R[p.i0 + i];
          b.L[i] = -p.dir * relTo.L[p.i0 + i]; b.R[i] = -p.dir * relTo.R[p.i0 + i];
        }
        const diff = new Float64Array(len);
        for (let i = 0; i < len; i++) diff[i] = a.L[i] - a.R[i];
        const per = dominantPeriod(diff, fs, 0.6, 3.5);
        if (per) periods.push(per.period);
        const minDist = Math.round((per ? 0.55 * per.period : 0.45) * fs);
        for (const s of ['L', 'R']) {
          const span = (y) => percentile(Array.from(y), 0.95) - percentile(Array.from(y), 0.05);
          const neg = b[s];
          const edge = Math.round(0.04 * fs);
          for (const pk of findPeaks(a[s], minDist, 0.3 * span(a[s]))) if (pk.i > edge && pk.i < len - 1 - edge) ev[s].hs.push({ t: T(p.i0 + refine(a[s], pk.i)), pass: pi });
          for (const pk of findPeaks(neg, minDist, 0.3 * span(neg))) if (pk.i > edge && pk.i < len - 1 - edge) ev[s].to.push({ t: T(p.i0 + refine(neg, pk.i)), pass: pi });
        }
      });

      // Strides: one foot's heel strike to its next, with that foot's toe-off and the other foot's
      // heel strike in between. Anything that does not fit this pattern is left out.
      const rough = [];
      for (const s of ['L', 'R']) for (let i = 1; i < ev[s].hs.length; i++) if (ev[s].hs[i].pass === ev[s].hs[i - 1].pass) rough.push(ev[s].hs[i].t - ev[s].hs[i - 1].t);
      const Tref = rough.length ? median(rough) : (periods.length ? median(periods) : NaN);
      const strides = { L: [], R: [] };
      for (const s of ['L', 'R']) {
        const o = OTHER[s];
        for (let i = 1; i < ev[s].hs.length; i++) {
          const a = ev[s].hs[i - 1], b = ev[s].hs[i];
          if (a.pass !== b.pass) continue;
          const dur = b.t - a.t;
          if (!(dur > 0.6 * Tref && dur < 1.5 * Tref)) continue;
          const tos = ev[s].to.filter((e) => e.t > a.t && e.t < b.t);
          const ohs = ev[o].hs.filter((e) => e.t > a.t && e.t < b.t);
          if (tos.length !== 1 || ohs.length !== 1) continue;
          const oto = ev[o].to.filter((e) => e.t > a.t && e.t < tos[0].t);
          strides[s].push({ side: s, pass: a.pass, t0: a.t, t1: b.t, to: tos[0].t, otherHs: ohs[0].t, otherTo: oto.length === 1 ? oto[0].t : null });
        }
      }

      const passOf = (pi) => passes[pi];
      const idx = (t) => (t - d.t0) * fs;
      const at = (sig, t) => sampleAt(sig, idx(t));
      const nL = strides.L.length, nR = strides.R.length;
      quality.strides = { L: nL, R: nR };
      quality.passes = passes.length;

      result.footfalls = {
        passes: passes.map((p) => ({ t0: round(T(p.i0), 3), t1: round(T(p.i1), 3), dir: p.dir })),
        L: stanceBars('L'), R: stanceBars('R'),
        hs: { L: ev.L.hs.map((e) => round(e.t, 3)), R: ev.R.hs.map((e) => round(e.t, 3)) },
      };
      function stanceBars(s) {
        const bars = [];
        for (const h of ev[s].hs) {
          const to = ev[s].to.find((e) => e.pass === h.pass && e.t > h.t && (!isNum(Tref) || e.t - h.t < 1.2 * Tref));
          const nextHs = ev[s].hs.find((e) => e.pass === h.pass && e.t > h.t);
          if (to && (!nextHs || to.t < nextHs.t)) bars.push({ t0: round(h.t, 3), t1: round(to.t, 3) });
        }
        return bars;
      }

      if (nL + nR === 0) {
        flag('bad', 'no_strides', 'No complete strides were found. Record a longer walk with the whole body in view.');
        return;
      }
      const fewest = Math.min(nL, nR);
      if (fewest < 3) flag('bad', 'few_strides', 'Only ' + nL + ' left and ' + nR + ' right strides could be measured. Averages need at least 3 per side; record more passes.');
      else if (fewest < 6) flag('warn', 'few_strides', 'Averages rest on ' + nL + ' left and ' + nR + ' right strides. Six or more per side gives steadier numbers.');

      const both = strides.L.concat(strides.R);
      const strideT = both.map((s) => s.t1 - s.t0);
      const per = (s, fn) => strides[s].map(fn).filter(isNum);
      const sideStat = (fn) => ({ L: round(mean(per('L', fn)), 4), R: round(mean(per('R', fn)), 4) });
      const meanStride = mean(strideT);

      // Step time is credited to the foot that lands: left step time = right contact -> left contact.
      // A step shows up in the first half of one foot's stride and the second half of the other's;
      // both readings are pooled.
      const stepTime = {
        L: mean(per('R', (s) => s.otherHs - s.t0).concat(per('L', (s) => s.t1 - s.otherHs))),
        R: mean(per('L', (s) => s.otherHs - s.t0).concat(per('R', (s) => s.t1 - s.otherHs))),
      };

      const stance = sideStat((s) => s.to - s.t0);
      const swing = sideStat((s) => s.t1 - s.to);
      const stancePct = sideStat((s) => 100 * (s.to - s.t0) / (s.t1 - s.t0));
      // Double support after a foot lands = until the other foot lifts off.
      const dsAfter = sideStat((s) => (isNum(s.otherTo) ? s.otherTo - s.t0 : NaN));
      const dsPct = (isNum(dsAfter.L) && isNum(dsAfter.R)) ? 100 * (dsAfter.L + dsAfter.R) / meanStride : NaN;

      result.timing = {
        cadence: round(120 / meanStride, 1),
        strideTime: round(meanStride, 3),
        strideTimeCv: strideT.length >= 4 ? round(100 * sd(strideT) / meanStride, 1) : null,
        stepTime: { L: round(stepTime.L, 3), R: round(stepTime.R, 3) },
        stanceTime: { L: round(stance.L, 3), R: round(stance.R, 3) },
        swingTime: { L: round(swing.L, 3), R: round(swing.R, 3) },
        stancePct: { L: round(stancePct.L, 1), R: round(stancePct.R, 1) },
        doubleSupportPct: round(dsPct, 1),
        strides: { L: nL, R: nR },
      };

      // Step length: how far the landing ankle is ahead of the other ankle at heel strike.
      // Only landings that belong to a complete, validated stride are used.
      const stepLen = { L: [], R: [] };
      for (const s of ['L', 'R']) {
        const o = OTHER[s];
        const landings = new Map();
        for (const st of strides[s]) { landings.set(st.t0, st.pass); landings.set(st.t1, st.pass); }
        for (const st of strides[o]) landings.set(st.otherHs, st.pass);
        for (const [tl, pi] of landings) {
          const v = passOf(pi).dir * (at(rel[s], tl) - at(rel[o], tl));
          if (v > 0.1 && v < 1.6) stepLen[s].push(v);
        }
      }
      const sl = { L: mean(stepLen.L), R: mean(stepLen.R) };
      const bySteps = (sl.L + sl.R) / meanStride;
      // Walking speed: how fast the pelvis crosses the picture (needs a camera that stays put).
      let travel = 0, travelW = 0;
      for (const p of passes) {
        const m0 = Math.round(p.i0 + 0.1 * (p.i1 - p.i0)), m1 = Math.round(p.i1 - 0.1 * (p.i1 - p.i0));
        let sx = 0, sy = 0, sxx = 0, sxy = 0, c = 0;
        for (let i = m0; i <= m1; i++) { sx += i; sy += hipX[i]; sxx += i * i; sxy += i * hipX[i]; c++; }
        if (c < 5) continue;
        const slope = (c * sxy - sx * sy) / (c * sxx - sx * sx);          // pixels per sample
        travel += p.dir * slope * fs / S * c; travelW += c;
      }
      const byTravel = travelW ? travel / travelW : NaN;
      // If the pelvis barely crosses the picture although steps are being taken, the camera is
      // following the walker (or it is a treadmill): fall back to step length x cadence.
      const fixedCamera = isNum(byTravel) && isNum(bySteps) && byTravel > 0.7 * bySteps && byTravel < 1.5 * bySteps;
      const speed = fixedCamera ? byTravel : bySteps;
      if (!fixedCamera && isNum(bySteps)) flag('info', 'moving_camera', 'The camera seems to follow the walker, so walking speed is estimated from step length and is less exact.');
      // Real lengths. With a calibrated distance on the floor, a pixel along the walking line is a
      // known length, so the leg (the yardstick everything above is counted in) has a length in
      // metres too. Without one, the leg is taken as an average share of the patient's height.
      const legByMarks = isNum(opts.mPerPx) && opts.mPerPx > 0 ? S * opts.mPerPx : null;
      const legM = legByMarks || legByHeight;
      Object.assign(result.scale, { source: legByMarks ? 'marks' : legByHeight ? 'height' : null, legM: legM ? round(legM, 3) : null, legByMarks: legByMarks ? round(legByMarks, 3) : null });
      if (legByMarks) {
        const cm = (v) => Math.round(100 * v) + ' cm';
        const check = ' Check that the marks lie on the line the patient walks along, that the distance between them is entered correctly, and that the camera has not been moved or zoomed since it was calibrated.';
        if (legByHeight) {
          const off = legByMarks / legByHeight - 1;
          result.scale.disagreePct = round(100 * off, 0);
          if (Math.abs(off) > SCALE_TOLERANCE) flag('warn', 'scale', 'By the floor marks the patient’s leg measures about ' + cm(legByMarks) + ' from hip to ankle, but the height entered suggests about ' + cm(legByHeight) + '. Lengths and speed may be off by that much.' + check + ' Check the height too.');
        } else if (legByMarks < LEG_LIKELY[0] || legByMarks > LEG_LIKELY[1]) {
          flag('warn', 'scale', 'By the floor marks the patient’s leg measures about ' + cm(legByMarks) + ' from hip to ankle, which is not a likely leg length. Lengths and speed may be wrong.' + check);
        }
      }
      result.lengths = {
        stepLength: { L: round(sl.L, 3), R: round(sl.R, 3) },                 // ankle to ankle at foot contact, in leg lengths
        strideLength: round(speed * meanStride, 3),
        speed: round(speed, 3),                                               // leg lengths per second
        speedMethod: fixedCamera ? 'travel' : 'steps',
        scale: result.scale.source,
        stepLengthM: legM ? { L: round(sl.L * legM, 2), R: round(sl.R * legM, 2) } : null,
        strideLengthM: legM ? round(speed * meanStride * legM, 2) : null,
        speedMps: legM ? round(speed * legM, 2) : null,
      };

      // Joint angles, measured in the picture plane.
      const dirAt = new Float64Array(n);
      for (const p of passes) for (let i = p.i0; i <= p.i1; i++) dirAt[i] = p.dir;
      const signedAngle = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) * DEG;
      const knee = {}, hip = {};
      for (const s of ['L', 'R']) {
        const J = LEG[s];
        knee[s] = each((i) => dirAt[i] ? dirAt[i] * signedAngle(X[J.knee][i] - X[J.hip][i], Y[J.knee][i] - Y[J.hip][i], X[J.ank][i] - X[J.knee][i], Y[J.ank][i] - Y[J.knee][i]) : NaN);
        hip[s] = each((i) => dirAt[i] ? -dirAt[i] * signedAngle(hipX[i] - shX[i], hipY[i] - shY[i], X[J.knee][i] - X[J.hip][i], Y[J.knee][i] - Y[J.hip][i]) : NaN);
      }
      const leanFwd = each((i) => dirAt[i] ? Math.atan2(dirAt[i] * (shX[i] - hipX[i]), hipY[i] - shY[i]) * DEG : NaN);
      // A side camera sees the near leg well; the far leg is partly hidden behind it. If the
      // walker went both ways, each leg's angles are taken from the passes where it was nearest.
      const nearSide = (dir) => (dir > 0 ? 'R' : 'L');
      const dirsSeen = new Set(both.map((st) => passOf(st.pass).dir));
      const bothWays = dirsSeen.size === 2;
      const cycle = (sig, s, limits) => {
        const curves = [];
        const usable = bothWays ? strides[s].filter((st) => nearSide(passOf(st.pass).dir) === s) : strides[s];
        for (const st of usable) {
          const c = new Array(101);
          let good = true;
          for (let k = 0; k <= 100; k++) { c[k] = at(sig, st.t0 + (st.t1 - st.t0) * k / 100); if (!isNum(c[k]) || c[k] < limits[0] || c[k] > limits[1]) good = false; }
          if (good) curves.push(c);
        }
        if (!curves.length) return null;
        const m = [], dev = [];
        for (let k = 0; k <= 100; k++) { const col = curves.map((c) => c[k]); m.push(round(mean(col), 1)); dev.push(curves.length > 1 ? round(sd(col), 1) : 0); }
        // Range and peak come from the averaged curve: averaging strides cancels tracking jitter,
        // which would otherwise inflate a max-minus-min taken stride by stride.
        const src = curves.length >= 3 ? [m] : curves;
        const avg = (fn) => round(mean(src.map(fn)), 1);
        return { mean: m, sd: dev, n: curves.length, range: avg((c) => Math.max(...c) - Math.min(...c)), peak: avg((c) => Math.max(...c)), min: avg((c) => Math.min(...c)) };
      };
      const leanVals = Array.from(leanFwd).filter(isNum);
      const farLeg = bothWays ? null : OTHER[nearSide([...dirsSeen][0])];
      if (farLeg) flag('info', 'far_leg', 'Knee and hip angles for the ' + (farLeg === 'L' ? 'left' : 'right') + ' leg were measured from the far side of the body, where they are less exact. Have the patient walk back the other way too, so each leg is measured from its near side.');
      result.angles = {
        farLeg, bothWays,
        knee: { L: cycle(knee.L, 'L', [-25, 130]), R: cycle(knee.R, 'R', [-25, 130]) },
        hip: { L: cycle(hip.L, 'L', [-70, 100]), R: cycle(hip.R, 'R', [-70, 100]) },
        trunkLeanForward: round(mean(leanVals), 1),
        trunkLeanRange: round(percentile(leanVals, 0.95) - percentile(leanVals, 0.05), 1),
      };
      result.traces.debug = { rel, relHs, relTo, face, knee, hip };
      result.events = { L: { hs: ev.L.hs.map((e) => e.t), to: ev.L.to.map((e) => e.t) }, R: { hs: ev.R.hs.map((e) => e.t), to: ev.R.to.map((e) => e.t) } };
    }

    /* -------------------------------------------------------------- front or back view */
    function analyzeFront() {
      const use = new Uint8Array(n);
      for (let i = 0; i < n; i++) use[i] = ok[i] && viewRatio[i] > 0.4 ? 1 : 0;
      const spans = runs(use, Math.round(1.0 * fs));
      if (!spans.length) { flag('bad', 'no_walk', 'No stretch of front-on walking was found. Check that the camera view is set correctly.'); return; }
      const keep = new Uint8Array(n);
      for (const [i0, i1] of spans) for (let i = i0; i <= i1; i++) keep[i] = 1;
      const pick = (sig) => { const a = []; for (let i = 0; i < n; i++) if (keep[i] && isNum(sig[i])) a.push(sig[i]); return a; };

      // +1 when the walker faces the camera (their left side appears on the right of the picture).
      const u = median(pick(each((i) => X[LM.lHip][i] - X[LM.rHip][i]))) >= 0 ? 1 : -1;
      const lean = each((i) => u * Math.atan2(shX[i] - hipX[i], hipY[i] - shY[i]) * DEG);          // + = toward walker's left
      const pelvis = each((i) => Math.atan2(Y[LM.lHip][i] - Y[LM.rHip][i], Math.abs(X[LM.lHip][i] - X[LM.rHip][i])) * DEG); // + = left hip lower
      const shoulders = each((i) => Math.atan2(Y[LM.lSh][i] - Y[LM.rSh][i], Math.abs(X[LM.lSh][i] - X[LM.rSh][i])) * DEG);
      const width = each((i) => u * (X[LM.lAnk][i] - X[LM.rAnk][i]) / Math.max(1, legLen[i]));
      const ankleDiff = each((i) => (Y[LM.lAnk][i] - Y[LM.rAnk][i]) / Math.max(1, legLen[i]));

      const leanV = pick(lean), pelV = pick(pelvis), shV = pick(shoulders);
      const leanMean = mean(leanV);

      // Step rhythm from the alternating rise and fall of the two ankles.
      let period = null;
      const longest = spans.slice().sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]))[0];
      const sl = (sig) => Array.from(sig.subarray(longest[0], longest[1] + 1));
      const detrend = (a) => { const m = movingAverage(a, Math.round(1.6 * fs)); return a.map((v, i) => v - m[i]); };
      const pA = dominantPeriod(detrend(sl(ankleDiff)), fs, 0.6, 3.5);
      const pL = dominantPeriod(detrend(sl(lean)), fs, 0.6, 3.5);
      if (pA && pA.strength >= 0.4) period = pA.period; else if (pL && pL.strength >= 0.4) period = pL.period;
      if (pA && pL && Math.abs(pA.period - pL.period) / pA.period > 0.2) flag('warn', 'rhythm', 'The step rhythm was hard to read from this view. Treat the cadence as approximate.');
      const used = pick(lean).length / fs;
      quality.cycles = period ? round(used / period, 1) : null;
      if (used < 4) flag('bad', 'short', 'Only ' + used.toFixed(0) + ' seconds of front-on walking with the whole body in view could be used. Film a longer straight walk.');
      if (!period) flag('warn', 'no_rhythm', 'No steady step rhythm was found, so cadence is not reported and the sway figures are overall ranges.');
      else if (used / period < 4) flag('warn', 'few_strides', 'Only about ' + Math.round(used / period) + ' strides are in view. Six or more gives steadier numbers.');

      // Side-to-side movement per stride. With a step rhythm, fit it (robust to jitter); without
      // one, fall back to the spread of the heavily smoothed signal.
      const masked = (sig) => { const o = new Float64Array(n).fill(NaN); for (let i = 0; i < n; i++) if (keep[i]) o[i] = sig[i]; return o; };
      const swing = (sig, vals) => {
        if (period) { const r = cyclicRange(masked(sig), fs, period); if (isNum(r)) return r; }
        const sm = lowpass(Float64Array.from(vals), fs, 2);
        return percentile(Array.from(sm), 0.95) - percentile(Array.from(sm), 0.05);
      };
      // The walker comes toward the camera, so no single distance on the floor fits the whole walk:
      // widths are scaled from the patient's height.
      Object.assign(result.scale, { source: legByHeight ? 'height' : null, legM: legByHeight ? round(legByHeight, 3) : null });
      result.balance = {
        facing: u > 0 ? 'toward' : 'away',
        trunkLeanMean: round(leanMean, 1),                 // + = toward the walker's left
        trunkSwayRange: round(swing(lean, leanV), 1),
        pelvicTiltRange: round(swing(pelvis, pelV), 1),
        pelvicTiltMean: round(mean(pelV), 1),              // + = left hip lower
        shoulderTiltRange: round(swing(shoulders, shV), 1),
        stanceWidth: round(median(pick(width)), 3),        // in leg lengths
        stanceWidthCm: legByHeight ? round(median(pick(width)) * legByHeight * 100, 1) : null,
        cadence: period ? round(120 / period, 1) : null,
        perStride: !!period,
        seconds: round(used, 1),
      };
      // Sway trace for plotting, thinned to about 15 points per second.
      const stepN = Math.max(1, Math.round(fs / 15));
      const tr = { t: [], lean: [] };
      for (let i = 0; i < n; i += stepN) if (keep[i] && isNum(lean[i])) { tr.t.push(round(T(i), 2)); tr.lean.push(round(lean[i], 2)); }
      result.traces.sway = tr;
    }
  }

  /**
   * Compare two sides: percent difference of `a` relative to `b`, symmetric about zero
   * (difference divided by the average of the two). 0 means the sides match.
   */
  function asymmetry(a, b) {
    if (!isNum(a) || !isNum(b) || a + b === 0) return null;
    return round(200 * (a - b) / (a + b), 1);
  }

  return { VERSION, LM, LEG_TO_HEIGHT, MAX_ROLL, analyze, calibrate, tilt, buildTracks, distinctPoses, normPose, asymmetry, _internal: { lowpass, findPeaks, dominantPeriod, prepare, fixLegSwaps, screenFrames, cyclicRange, percentile, median, mean, sd, setup, runs, movingAverage, sampleAt, refine, round, clamp, isNum, LEG, OTHER, DEG } };
});
