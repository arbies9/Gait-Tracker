/*
 * Gait Tracker measurement engine: cycling.
 *
 * The same input and first stage as level walking (see engine.js), for a rider on a bike that
 * stays where it is (an exercise bike, or a bike on a trainer), filmed from the side.
 *
 * What is measured, and how:
 *  - Only the leg on the camera's side. The other leg is behind the bike and behind the near leg
 *    for most of every turn; the pose model still reports joints for it, but they are guesses
 *    (they follow the leg it can see). To measure the other leg, film from the other side.
 *  - A turn of the pedals runs from one moment the ankle is at its highest to the next. Turns are
 *    counted from those moments, so the count does not depend on where the centre of the pedals'
 *    circle is taken to be, or on the foot tipping as it goes round.
 *  - The pedalling rate is the number of turns each minute, turn by turn.
 *  - Knee, hip and ankle angles are read on every frame and laid over one another turn by turn
 *    (each turn stretched to the same length), which gives the angle through the turn and its
 *    largest and smallest values.
 *  - How far the hip moves on the saddle, and how much the trunk rocks, are taken from the
 *    average turn, so that frame-to-frame jitter does not inflate them.
 *
 * Checked against a simulated rider with known answers (test/cycle.test.cjs) and against a real
 * recording, in which the turns were also counted from the brightness of the picture where the
 * foot passes, without the pose model. Joint angles have not been checked against a second
 * measurement (a motion laboratory, a goniometer), nor on prosthetic limbs.
 *
 * Adds analyzeCycling to GaitEngine. Pure functions, no DOM.
 */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./engine.js') : root.GaitEngine);
  if (node) module.exports = api; else Object.assign(root.GaitEngine, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';
  const I = E._internal, LM = E.LM;
  const { median, mean, sd, percentile, findPeaks, dominantPeriod, refine, round, clamp, isNum, DEG } = I;

  const POINTS = 101;        // samples along one turn, top to top
  const SLOWEST = 2.5;       // seconds: a turn slower than this (24 a minute) is not looked for
  const FASTEST = 0.3;       // seconds: nor one faster than this (200 a minute)
  const FEW_TURNS = 8;       // fewer whole turns than this and the averages come with a warning
  const ROUND_MIN = 0.45;    // how much of its box the ankle's path must enclose in one turn to count as going round
  const CLOSE_MAX = 0.3;     // how far from its start the ankle may end a turn, as a share of the box
  const SHAPE_MIN = 0.45;    // the box is not more than about twice as long one way as the other

  const LEGS = {
    L: { sh: LM.lSh, hip: LM.lHip, knee: LM.lKnee, ank: LM.lAnk, heel: LM.lHeel, toe: LM.lToe },
    R: { sh: LM.rSh, hip: LM.rHip, knee: LM.rKnee, ank: LM.rAnk, heel: LM.rHeel, toe: LM.rToe },
  };

  /**
   * Analyse one rider on a bike that stays in place, filmed from the side.
   * input: { times, poses, width, height }   as for GaitEngine.analyze
   * opts:  { view: 'auto'|'side'|'front', heightCm, rollDeg, leg: 'L'|'R' (the leg toward the camera, if known) }
   */
  function analyzeCycling(input, opts) {
    opts = opts || {};
    const c = I.setup(input, Object.assign({}, opts, { seated: true }));
    if (c.ok === false) return c;
    const { fs, n, X, Y, ok, T, quality, flag, result, legByHeight } = c;
    result.activity = 'cycle';
    result.cycling = null;
    result.events = { tops: [] };
    // The first stage speaks of walkers.
    for (const f of quality.flags) {
      if (f.code === 'oblique') f.text = 'The camera is at an angle to the bike. Film straight from the side: at an angle, knee and hip bend read smaller than they are.';
      if (f.code === 'fps') f.text = 'Only ' + Math.round(c.d.native) + ' frames per second were analysed. The pedal stroke is followed less exactly below about 25.';
    }
    if (c.view !== 'side') {
      flag('bad', 'cycle_front', 'The rider seems to be filmed from the front or the back. Cycling is measured from the side: stand the camera beside the bike, level with the pedals and square to the bike.');
      return result;
    }

    /* ---- which leg is toward the camera */
    const vis = quality.legVisibility || { L: 0, R: 0 };
    const facing = median(Array.from(c.face).filter(isNum));
    const faces = facing < 0 ? -1 : 1;                                         // -1: the rider faces the left of the picture
    // A rider who faces left in the picture has the left side toward the camera: that names the
    // leg. The joints followed are the ones the pose model sees best, which is nearly always the
    // same leg; where the model has put the wrong name on it, the name is put right here.
    const byFacing = faces < 0 ? 'L' : 'R', sure = Math.abs(facing) >= 0.12;
    const bySight = Math.abs(vis.L - vis.R) >= 0.12 ? (vis.L > vis.R ? 'L' : 'R') : null;
    const forced = opts.leg === 'L' || opts.leg === 'R' ? opts.leg : null;
    const near = forced || (sure ? byFacing : bySight || byFacing);
    const tracked = forced || bySight || near;
    const far = near === 'L' ? 'R' : 'L';
    const J = LEGS[tracked];
    const each = (fn) => { const o = new Float64Array(n).fill(NaN); for (let i = 0; i < n; i++) if (ok[i]) o[i] = fn(i); return o; };
    const len = (a, b, i) => Math.hypot(X[a][i] - X[b][i], Y[a][i] - Y[b][i]);
    // The yardstick is the near leg alone: the far one is not to be trusted.
    const S = median(Array.from(each((i) => len(J.hip, J.knee, i) + len(J.knee, J.ank, i))).filter(isNum));
    result.legPx = round(S, 1);
    quality.personPx = round(S / E.LEG_TO_HEIGHT, 0);
    const legM = legByHeight || null;
    if (legM) { result.scale.source = 'height'; result.scale.legM = round(legM, 3); }

    /* ---- the turns: from one highest point of the ankle to the next */
    const ay = Array.from(Y[J.ank]), ax = Array.from(X[J.ank]);
    const good = []; for (let i = 0; i < n; i++) if (ok[i]) good.push(i);
    const ys = good.map((i) => ay[i]), xs = good.map((i) => ax[i]);
    const tall = percentile(ys, 0.95) - percentile(ys, 0.05), wide = percentile(xs, 0.95) - percentile(xs, 0.05);
    // The rhythm is looked for where it is steadiest: the longest stretch without a break.
    let run = [0, -1];
    for (const sgm of c.d.segments) if (sgm[1] - sgm[0] > run[1] - run[0]) run = sgm;
    const rhythm = dominantPeriod(ay.slice(run[0], run[1] + 1), fs, FASTEST, SLOWEST);
    const none = (why) => {
      flag('bad', 'no_turns', why);
      quality.turns = 0;
      return result;
    };
    if (!rhythm || !(tall > 0.12 * S)) return none('No pedalling was found: the foot on the camera’s side does not go round. Check that Cycling is the right choice for this video, and that the whole leg down to the foot is in the picture.');
    const up = ay.map((v) => (isNum(v) ? -v : NaN));
    const peaks = findPeaks(up, Math.max(2, Math.round(0.5 * rhythm.period * fs)), 0.3 * tall);
    const tops = peaks.map((p) => refine(up, p.i));
    // A turn counts when the rider was followed all through it and it is not several turns run together.
    const spans = [];
    for (let k = 1; k < tops.length; k++) {
      const a = tops[k - 1], b = tops[k];
      let whole = true;
      for (let i = Math.ceil(a); i <= Math.floor(b); i++) if (!ok[i]) { whole = false; break; }
      if (whole) spans.push({ a, b, dur: (b - a) / fs });
    }
    const usual = spans.length ? median(spans.map((s) => s.dur)) : NaN;
    const timely = spans.filter((s) => s.dur > 0.55 * usual && s.dur < 1.8 * usual);
    // Going round, not just up and down or along: over one turn the ankle comes back to where it
    // began, and its path encloses a fair part of the box it fits in (a circle or an oval fills
    // about three quarters of its box; a foot that only swings to and fro encloses next to none).
    const pos = (y, q) => { const i = Math.floor(q), f = q - i; return i + 1 < n && isNum(y[i + 1]) ? y[i] * (1 - f) + y[i + 1] * f : y[i]; };
    for (const s of timely) {
      const px = [], py = [];
      for (let q = 0; q <= 40; q++) { const at = s.a + (s.b - s.a) * q / 40; px.push(pos(ax, at)); py.push(pos(ay, at)); }
      let sum = 0;
      for (let q = 0; q < px.length; q++) { const k = (q + 1) % px.length; sum += px[q] * py[k] - px[k] * py[q]; }
      const w = Math.max(...px) - Math.min(...px), h = Math.max(...py) - Math.min(...py);
      s.fill = w > 0 && h > 0 ? Math.abs(sum) / 2 / (w * h) : 0;
      s.gap = Math.hypot(px[px.length - 1] - px[0], py[py.length - 1] - py[0]) / Math.max(w, h, 1e-9);
      s.shape = w > 0 ? h / w : 0;
      s.round = s.fill >= ROUND_MIN && s.gap <= CLOSE_MAX && s.shape >= SHAPE_MIN && s.shape <= 1 / SHAPE_MIN;
    }
    const turns = timely.filter((s) => s.round);
    quality.turns = turns.length;
    quality.roundness = timely.length ? round(median(timely.map((s) => s.fill)), 2) : 0;
    if (turns.length < 3 || turns.length < 0.5 * timely.length) return none('No pedalling was found: the foot on the camera’s side does not go round steadily. Check that Cycling is the right choice for this video, and that the rider pedals for at least a few turns.');

    /* ---- the pedalling rate, turn by turn */
    const durs = turns.map((s) => s.dur);
    const rates = durs.map((d) => 60 / d);
    const change = [];
    for (let k = 1; k < turns.length; k++) if (Math.abs(turns[k].a - turns[k - 1].b) < 1e-6) change.push(Math.abs(durs[k] - durs[k - 1]));
    result.events.tops = tops.map((i) => round(T(i), 3));
    result.traces.cadence = { t: turns.map((s) => round(T((s.a + s.b) / 2), 2)), rate: rates.map((r) => round(r, 1)) };

    /* ---- angles on every frame, then turn by turn */
    const angle = (a, b, cc, i) => {            // the angle at b, in degrees
      const ux = X[a][i] - X[b][i], uy = Y[a][i] - Y[b][i], vx = X[cc][i] - X[b][i], vy = Y[cc][i] - Y[b][i];
      const d = Math.hypot(ux, uy) * Math.hypot(vx, vy);
      return d > 0 ? Math.acos(clamp((ux * vx + uy * vy) / d, -1, 1)) * DEG : NaN;
    };
    const sig = {
      knee: each((i) => 180 - angle(J.hip, J.knee, J.ank, i)),                  // 0 = leg straight
      hip: each((i) => 180 - angle(J.sh, J.hip, J.knee, i)),                    // 0 = thigh in line with the trunk
      ankle: each((i) => angle(J.knee, J.ank, J.toe, i)),                       // between shin and foot
      lean: each((i) => Math.atan2(Math.abs(X[J.sh][i] - X[J.hip][i]), Y[J.hip][i] - Y[J.sh][i]) * DEG),   // trunk, forward from upright
      hipUp: each((i) => -Y[J.hip][i] / S), hipAlong: each((i) => faces * X[J.hip][i] / S),               // in leg lengths
    };
    const at = (y, pos) => { const i = Math.floor(pos), f = pos - i; return i + 1 < n ? y[i] * (1 - f) + y[i + 1] * f : y[i]; };
    const through = (y) => {
      // Every turn stretched to the same length and laid over the others.
      const rows = turns.map((s) => { const r = new Float64Array(POINTS); for (let q = 0; q < POINTS; q++) r[q] = at(y, s.a + (s.b - s.a) * q / (POINTS - 1)); return r; });
      const m = new Array(POINTS), dev = new Array(POINTS);
      for (let q = 0; q < POINTS; q++) { const col = rows.map((r) => r[q]).filter(isNum); m[q] = col.length ? mean(col) : NaN; dev[q] = col.length > 1 ? sd(col) : 0; }
      const most = rows.map((r) => Math.max(...r)), least = rows.map((r) => Math.min(...r));
      return { rows, mean: m, sd: dev, most, least };
    };
    const span = (a) => Math.max(...a) - Math.min(...a);
    const curve = (w) => ({ mean: w.mean.map((v) => round(v, 1)), sd: w.sd.map((v) => round(v, 1)), n: turns.length });
    const knee = through(sig.knee), hip = through(sig.hip), ankle = through(sig.ankle), lean = through(sig.lean);
    const hipUp = through(sig.hipUp), hipAlong = through(sig.hipAlong);
    const upDown = span(hipUp.mean), foreAft = span(hipAlong.mean);

    result.cycling = {
      leg: near, facing: faces, turns: turns.length,
      cadence: round(60 / median(durs), 1),                                    // the usual rate
      cadenceLow: round(percentile(rates, 0.1), 1), cadenceHigh: round(percentile(rates, 0.9), 1),
      unevenPct: change.length ? round(100 * median(change) / median(durs), 1) : null,          // usual change from one turn to the next
      knee: { top: round(median(knee.most), 1), bottom: round(median(knee.least), 1), range: round(median(knee.most.map((v, k) => v - knee.least[k])), 1), topSd: round(sd(knee.most), 1), bottomSd: round(sd(knee.least), 1) },
      hip: { most: round(median(hip.most), 1), least: round(median(hip.least), 1), range: round(median(hip.most.map((v, k) => v - hip.least[k])), 1) },
      ankle: { most: round(median(ankle.most), 1), least: round(median(ankle.least), 1), range: round(span(ankle.mean), 1) },
      trunkLean: round(mean(lean.mean), 1), trunkRock: round(span(lean.mean), 1),
      pelvis: { upDownPct: round(100 * upDown, 1), foreAftPct: round(100 * foreAft, 1), upDownCm: legM ? round(100 * upDown * legM, 1) : null, foreAftCm: legM ? round(100 * foreAft * legM, 1) : null },
      curves: { knee: curve(knee), hip: curve(hip), ankle: curve(ankle) },
    };
    result.cycling.perTurn = turns.map((s, k) => ({ t0: round(T(s.a), 3), dur: round(s.dur, 3), rate: round(rates[k], 1), kneeMost: round(knee.most[k], 1), kneeLeast: round(knee.least[k], 1), hipMost: round(hip.most[k], 1), hipLeast: round(hip.least[k], 1) }));
    const r1 = (y) => Array.from(y, (v) => (isNum(v) ? round(v, 1) : null));
    result.traces.cycle = { knee: r1(sig.knee), hip: r1(sig.hip), ankle: r1(sig.ankle), lean: r1(sig.lean) };
    quality.farLegVisibility = round(vis[far], 2);
    quality.trackedAs = tracked;

    /* ---- what to tell the reader */
    const name = (s) => (s === 'L' ? 'left' : 'right');
    if (tracked !== near) flag('info', 'renamed', 'The tracking labelled the leg on the camera’s side as the ' + name(tracked) + ' leg. By the way the rider faces it is the ' + name(near) + ' leg, and it is reported as that.');
    flag('info', 'far_leg', 'Only the ' + name(near) + ' leg, on the camera’s side, is measured. The ' + name(far) + ' leg is hidden behind the bike for most of each turn, and the skeleton drawn for it is a guess. Film from the other side to measure it.');
    if (turns.length < FEW_TURNS) flag('warn', 'few_turns', 'Only ' + turns.length + ' whole turns of the pedals were measured. Record at least 20 seconds of steady pedalling for dependable averages.');
    if (spans.length - turns.length > 0.2 * spans.length) flag('warn', 'broken_turns', 'The pedalling stopped and started, or the foot was lost in places: ' + (spans.length - turns.length) + ' of ' + spans.length + ' turns were left out.');
    return result;
  }

  return { analyzeCycling };
});
