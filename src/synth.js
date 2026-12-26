/*
 * Simulated walker.
 *
 * Builds a 3D stick figure that walks with chosen timing, step lengths and sway, then "films" it
 * with a virtual camera to produce the same 33 joint positions the pose model would report.
 * Used two ways: to test the measurement engine against known answers, and to power the
 * built-in example. Feet are planted on the ground during stance and the knee angle follows from
 * the leg geometry, so heel strike and toe-off are physical events, not artefacts of the engine's
 * own detection rule.
 *
 * Lengths are in leg lengths (hip joint to ankle joint = 1).
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.GaitSynth = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const RAD = Math.PI / 180;
  const BODY = {
    thigh: 0.5, shank: 0.5, ankleH: 0.08, ball: 0.15, heelBack: 0.06, toeFwd: 0.23,
    hipW: 0.2, shoulderW: 0.41, trunk: 0.587, upperArm: 0.379, forearm: 0.297,
  };
  const DEFAULTS = {
    strideTime: 1.15,                    // seconds
    rightOffset: 0.5,                    // right heel strike, as a fraction of the stride after left heel strike
    stance: { L: 0.62, R: 0.62 },        // fraction of the stride each foot is on the ground
    stepLength: { L: 0.68, R: 0.68 },    // leg lengths
    lift: { L: 0.11, R: 0.11 },          // extra ankle lift in early swing (drives knee bend)
    toePitch: { L: 50, R: 50 },          // foot pitch at toe-off, degrees
    heelOff: 0.62,                       // fraction of stance at which the heel starts to rise
    leanForward: 4,                      // degrees
    leanSide: 0,                         // constant trunk lean toward the walker's left, degrees
    swaySide: 2,                         // trunk sway toward the stance leg, degrees (amplitude)
    pelvisDrop: 3,                       // pelvic drop on the swing side, degrees (amplitude)
    pelvisShift: 0.025,                  // pelvis shift toward the stance leg
    stepWidth: 0.12,
    armSwing: 18,                        // degrees
  };

  /** Small seeded random generator so simulated videos are repeatable. */
  function makeRng(seed) {
    let a = (seed >>> 0) || 1;
    const u = () => { a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    const gauss = () => { let x = 0; while (x === 0) x = u(); return Math.sqrt(-2 * Math.log(x)) * Math.cos(2 * Math.PI * u()); };
    return { u, gauss };
  }

  const hermite = (p0, m0, p1, m1, t) => { const t2 = t * t, t3 = t2 * t; return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * m0 + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * m1; };
  /** Rotate a (forward, up) vector so the heel comes up (clockwise seen with forward to the right). */
  const pitch = (v, a) => [v[0] * Math.cos(a) + v[1] * Math.sin(a), -v[0] * Math.sin(a) + v[1] * Math.cos(a)];

  /**
   * One stretch of steady walking in a straight line.
   * Returns { at(t) -> { pts[33] in local (forward, up, right), knee:{L,R}, hip:{L,R} }, events, params }.
   * Local forward position 0 is where the left foot lands at t = tRef.
   */
  function makeBout(gait, tRef, tStart, tEnd) {
    const g = gait, B = BODY;
    const Tst = g.strideTime;
    const SL = g.stepLength.L + g.stepLength.R;
    const v = SL / Tst;
    const hs0 = { L: tRef, R: tRef + g.rightOffset * Tst };
    const plant0 = { L: 0, R: g.stepLength.R };
    const stDur = { L: g.stance.L * Tst, R: g.stance.R * Tst };
    const pelvisS = (t) => v * (t - tRef) - g.stepLength.L / 2;
    const tLmid = tRef + 0.5 * stDur.L;

    /** Ankle of one leg at time t: forward position, height, foot pitch, and whether it is on the ground. */
    function ankle(side, t) {
      const k = Math.floor((t - hs0[side]) / Tst);
      const hs = hs0[side] + k * Tst, plant = plant0[side] + k * SL;
      const st = stDur[side], sw = Tst - st, a = g.heelOff, pTO = g.toePitch[side] * RAD;
      const tau = (t - hs) / st;
      if (tau < a) {
        const settle = tau < 0.12 ? -15 * RAD * (1 - tau / 0.12) * (1 - tau / 0.12) : 0;
        return { s: plant, y: B.ankleH, pitch: settle, stance: true };
      }
      const heelRise = (u) => {
        const ps = pTO * u * u;
        return { s: plant + B.ball - B.ball * Math.cos(ps) + B.ankleH * Math.sin(ps), y: B.ball * Math.sin(ps) + B.ankleH * Math.cos(ps), ps };
      };
      if (tau <= 1) { const h = heelRise((tau - a) / (1 - a)); return { s: h.s, y: h.y, pitch: h.ps, stance: true }; }
      const end = heelRise(1);
      const rate = 2 * pTO / ((1 - a) * st);
      const vx = (B.ball * Math.sin(pTO) + B.ankleH * Math.cos(pTO)) * rate;
      const vy = (B.ball * Math.cos(pTO) - B.ankleH * Math.sin(pTO)) * rate;
      const ts = (t - hs - st) / sw;
      const bump = g.lift[side] * (ts / 0.22) * Math.exp(1 - ts / 0.22) * (1 - ts);
      return {
        s: hermite(end.s, vx * sw, plant + SL, 0.4 * v * sw, ts),
        y: hermite(end.y, vy * sw, B.ankleH, -0.25 * sw, ts) + bump,
        pitch: pTO * (1 - ts) * (1 - ts) - 15 * RAD * ts * ts,
        stance: false,
      };
    }

    // Hip height: the pelvis rides over whichever leg is on the ground, like an inverted pendulum.
    const fsSim = 240, n = Math.ceil((tEnd - tStart + 0.4) * fsSim) + 1, tSim0 = tStart - 0.2;
    const Leff = 0.995;
    const raw = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      const t = tSim0 + i / fsSim, sp = pelvisS(t);
      let h = Infinity;
      for (const side of ['L', 'R']) {
        const an = ankle(side, t);
        if (!an.stance) continue;
        const dx = sp - an.s;
        h = Math.min(h, an.y + Math.sqrt(Math.max(0.05, Leff * Leff - dx * dx)));
      }
      raw[i] = isFinite(h) ? h : (i ? raw[i - 1] : B.ankleH + Leff);
    }
    const hipH = new Float64Array(n), w = Math.round(0.05 * fsSim);
    for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let k = Math.max(0, i - w); k <= Math.min(n - 1, i + w); k++) { s += raw[k]; c++; } hipH[i] = s / c; }
    const hipHeight = (t) => { const x = (t - tSim0) * fsSim, i = Math.max(0, Math.min(n - 2, Math.floor(x))); return hipH[i] + (hipH[i + 1] - hipH[i]) * (x - i); };

    function at(t) {
      const ph = 2 * Math.PI * (t - tLmid) / Tst;
      const sp = pelvisS(t), cp = -g.pelvisShift * Math.cos(ph), h = hipHeight(t);
      const drop = -g.pelvisDrop * RAD * Math.cos(ph);           // + = left hip lower
      const beta = g.leanForward * RAD;
      const gamma = (g.leanSide + g.swaySide * Math.cos(ph)) * RAD; // + = toward the walker's left
      const P = new Array(33);
      const put = (i, a, b, c) => { P[i] = [a, b, c]; };

      const hipL = [sp, h - (B.hipW / 2) * Math.sin(drop), cp - (B.hipW / 2) * Math.cos(drop)];
      const hipR = [sp, h + (B.hipW / 2) * Math.sin(drop), cp + (B.hipW / 2) * Math.cos(drop)];
      put(23, ...hipL); put(24, ...hipR);

      let nrm = Math.hypot(Math.tan(beta), 1, Math.tan(gamma));
      const dir = [Math.tan(beta) / nrm, 1 / nrm, -Math.tan(gamma) / nrm];
      const mh = [sp, h, cp];
      const ms = [mh[0] + B.trunk * dir[0], mh[1] + B.trunk * dir[1], mh[2] + B.trunk * dir[2]];
      const shL = [ms[0], ms[1] - (B.shoulderW / 2) * Math.sin(gamma), ms[2] - (B.shoulderW / 2) * Math.cos(gamma)];
      const shR = [ms[0], ms[1] + (B.shoulderW / 2) * Math.sin(gamma), ms[2] + (B.shoulderW / 2) * Math.cos(gamma)];
      put(11, ...shL); put(12, ...shR);

      const along = (k, fwd, c) => [ms[0] + k * dir[0] + fwd, ms[1] + k * dir[1], ms[2] + k * dir[2] + c];
      put(0, ...along(0.19, 0.14, 0));
      put(7, ...along(0.22, 0, -0.087)); put(8, ...along(0.22, 0, 0.087));
      put(1, ...along(0.24, 0.10, -0.02)); put(2, ...along(0.24, 0.10, -0.037)); put(3, ...along(0.24, 0.10, -0.055));
      put(4, ...along(0.24, 0.10, 0.02)); put(5, ...along(0.24, 0.10, 0.037)); put(6, ...along(0.24, 0.10, 0.055));
      put(9, ...along(0.14, 0.11, -0.03)); put(10, ...along(0.14, 0.11, 0.03));

      // Arms swing opposite to the legs.
      const arm = (sh, alpha, out, ids) => {
        const e = alpha + (25 + 10 * Math.sin(alpha)) * RAD;
        const el = [sh[0] + B.upperArm * Math.sin(alpha), sh[1] - B.upperArm * Math.cos(alpha), sh[2] + out * 0.03];
        const fd = [Math.sin(e), -Math.cos(e)];
        const wr = [el[0] + B.forearm * fd[0], el[1] + B.forearm * fd[1], el[2]];
        put(ids[0], ...el); put(ids[1], ...wr);
        put(ids[2], wr[0] + 0.08 * fd[0], wr[1] + 0.08 * fd[1], wr[2] + out * 0.02);
        put(ids[3], wr[0] + 0.10 * fd[0], wr[1] + 0.10 * fd[1], wr[2]);
        put(ids[4], wr[0] + 0.05 * fd[0] + 0.03, wr[1] + 0.05 * fd[1], wr[2]);
      };
      const A = g.armSwing * RAD;
      arm(shL, A * Math.cos(2 * Math.PI * (t - hs0.R) / Tst), -1, [13, 15, 17, 19, 21]);
      arm(shR, A * Math.cos(2 * Math.PI * (t - hs0.L) / Tst), 1, [14, 16, 18, 20, 22]);

      // Legs: ankle from the foot path, knee from two-link geometry (knee bends forward).
      const knee = {}, hip = {};
      const leg = (side, hipP, c, ids) => {
        const an = ankle(side, t);
        let dx = an.s - hipP[0], dy = an.y - hipP[1], dd = Math.hypot(dx, dy);
        const reach = (B.thigh + B.shank) * 0.9999;
        if (dd > reach) { dx *= reach / dd; dy *= reach / dd; dd = reach; }
        const cosA = (B.thigh * B.thigh + dd * dd - B.shank * B.shank) / (2 * B.thigh * dd);
        const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
        const ux = dx / dd, uy = dy / dd;
        const kn = [hipP[0] + B.thigh * (cosA * ux - sinA * uy), hipP[1] + B.thigh * (cosA * uy + sinA * ux)];
        const ak = [hipP[0] + dx, hipP[1] + dy];
        put(ids[0], kn[0], kn[1], (hipP[2] + c) / 2);
        put(ids[1], ak[0], ak[1], c);
        const heel = pitch([-B.heelBack, -B.ankleH], an.pitch), toe = pitch([B.toeFwd, -B.ankleH], an.pitch);
        put(ids[2], ak[0] + heel[0], Math.max(0, ak[1] + heel[1]), c);
        put(ids[3], ak[0] + toe[0], Math.max(0, ak[1] + toe[1]), c);
        const th = [kn[0] - hipP[0], kn[1] - hipP[1]], sk = [ak[0] - kn[0], ak[1] - kn[1]];
        knee[side] = Math.atan2(th[0] * sk[1] - th[1] * sk[0], th[0] * sk[0] + th[1] * sk[1]) / RAD * -1;
        const td = [-dir[0], -dir[1]];
        hip[side] = Math.atan2(td[0] * th[1] - td[1] * th[0], td[0] * th[0] + td[1] * th[1]) / RAD;
      };
      leg('L', hipL, -g.stepWidth / 2, [25, 27, 29, 31]);
      leg('R', hipR, g.stepWidth / 2, [26, 28, 30, 32]);
      return { pts: P, knee, hip, leanSide: gamma / RAD, pelvisTilt: drop / RAD };
    }

    // Physical events inside the bout.
    const events = { L: { hs: [], to: [] }, R: { hs: [], to: [] } };
    for (const side of ['L', 'R']) {
      for (let k = Math.floor((tStart - hs0[side]) / Tst) - 1; ; k++) {
        const hs = hs0[side] + k * Tst;
        if (hs > tEnd) break;
        if (hs >= tStart) events[side].hs.push(hs);
        const to = hs + stDur[side];
        if (to >= tStart && to <= tEnd) events[side].to.push(to);
      }
    }
    return { at, events, speed: v, strideLength: SL, pelvisS };
  }

  /** A standing figure, used while turning around between passes. */
  function standingPose(gait) {
    const g = Object.assign({}, gait, { stepLength: { L: 0.02, R: 0.02 }, lift: { L: 0, R: 0 }, toePitch: { L: 0, R: 0 }, armSwing: 2, swaySide: 0, pelvisDrop: 0, pelvisShift: 0 });
    const b = makeBout(g, 0, 0, 1);
    const p = b.at(0.3).pts;
    const s0 = b.pelvisS(0.3);
    return p.map((q) => [q[0] - s0, q[1], q[2]]);
  }

  /**
   * Simulate a filmed walk.
   * opts: gait parameters (see DEFAULTS) plus
   *   view: 'side' | 'front' | 'back'      camera position
   *   passes, stridesPerPass               side view walks back and forth; front/back walks one way
   *   fps, width, height, personFrac       camera
   *   noisePx, dropout, seed               tracking imperfections
   * Returns { frames: [{ t, poses: [pose] }], width, height, fps, truth }.
   */
  function simulate(opts) {
    // rollDeg: the camera is not level, and turns the picture clockwise by this much.
    const o = Object.assign({ view: 'side', passes: 2, stridesPerPass: 5, fps: 30, noisePx: 0, dropout: 0, seed: 7, legMeters: 0.86, firstHeading: 0, rollDeg: 0 }, opts || {});
    const g = Object.assign({}, DEFAULTS, opts || {});
    for (const k of ['stance', 'stepLength', 'lift', 'toePitch']) g[k] = Object.assign({}, DEFAULTS[k], (opts || {})[k]);
    const side = o.view === 'side';
    const W = o.width || (side ? 1280 : 720), H = o.height || (side ? 720 : 1280);
    const rng = makeRng(o.seed);
    const SL = g.stepLength.L + g.stepLength.R, Tst = g.strideTime;
    const passLen = o.stridesPerPass * SL;                 // leg lengths
    const passDur = o.stridesPerPass * Tst;
    const turnDur = 1.4, blend = 0.35;
    const nPass = side ? o.passes : 1;

    // Camera. World: X along the walkway, Y up, Z to the right of someone walking in +X.
    let cam;
    if (side) {
      // A phone's main lens sees roughly 65 degrees across; stand far enough back to fit the walkway.
      const f = W / (2 * Math.tan(32.5 * RAD));
      const visible = passLen + 1.6 / o.legMeters;
      cam = { C: [passLen / 2, 1.0, f * visible / W], d: [0, 0, -1], r: [1, 0, 0], f };
    } else {
      const sign = o.view === 'back' ? -1 : 1;             // front: walker comes toward the camera
      const far = passLen + 3 / o.legMeters;
      cam = sign > 0
        ? { C: [far, 1.0, 0], d: [-1, 0, 0], r: [0, 0, -1], f: 0.6 * H * (3 / o.legMeters) / 2.04 }
        : { C: [-3 / o.legMeters, 1.0, 0], d: [1, 0, 0], r: [0, 0, 1], f: 0.6 * H * (3 / o.legMeters) / 2.04 };
    }
    const rollC = Math.cos(o.rollDeg * RAD), rollS = Math.sin(o.rollDeg * RAD);
    const project = (p) => {
      const rel = [p[0] - cam.C[0], p[1] - cam.C[1], p[2] - cam.C[2]];
      const depth = rel[0] * cam.d[0] + rel[2] * cam.d[2];
      const x = rel[0] * cam.r[0] + rel[2] * cam.r[2];
      const dx = cam.f * x / depth, dy = -cam.f * rel[1] / depth;
      return [W / 2 + dx * rollC - dy * rollS, H * 0.5 + dx * rollS + dy * rollC, depth];
    };
    // What a calibration would mark in this picture: two spots on the floor on the walking line, a
    // known distance apart, and something upright beside the walkway. As fractions of the picture.
    const spot = (p) => { const q = project(p); return [q[0] / W, q[1] / H]; };
    const apart = Math.min(3, Math.floor(passLen * o.legMeters)) / o.legMeters;      // 3 m where the walkway is long enough
    const scene = side
      ? { dist: { a: spot([passLen / 2 - apart / 2, 0, 0]), b: spot([passLen / 2 + apart / 2, 0, 0]), m: apart * o.legMeters }, up: { a: spot([passLen / 2 + 0.2 * apart, 2.2, -1.2]), b: spot([passLen / 2 + 0.2 * apart, 0, -1.2]) } }
      : { dist: null, up: { a: spot([0, 2.2, -0.9]), b: spot([0, 0, -0.9]) } };

    // Build the timeline: pass, turn, pass, ...
    const stand = standingPose(g);
    const segs = [];
    let heading = o.firstHeading === 180 ? Math.PI : 0;
    let t = 0.3, X = heading ? passLen : 0;
    const truth = { events: { L: { hs: [], to: [] }, R: { hs: [], to: [] } }, passes: [] };
    for (let p = 0; p < nPass; p++) {
      const tRef = t + 0.15 * Tst;                          // enter mid-step, not on a heel strike
      const bout = makeBout(g, tRef, t, t + passDur);
      const s0 = bout.pelvisS(t);
      segs.push({ kind: 'walk', t0: t, t1: t + passDur, bout, heading, X0: X, s0 });
      for (const sd of ['L', 'R']) { truth.events[sd].hs.push(...bout.events[sd].hs); truth.events[sd].to.push(...bout.events[sd].to); }
      truth.passes.push({ t0: t, t1: t + passDur, dir: Math.cos(heading) > 0 ? 1 : -1 });
      X += Math.cos(heading) * (bout.pelvisS(t + passDur) - s0);
      t += passDur;
      if (p < nPass - 1) { segs.push({ kind: 'turn', t0: t, t1: t + turnDur, X0: X, h0: heading, h1: heading + Math.PI }); t += turnDur; heading += Math.PI; }
    }
    const tEnd = t + 0.3;

    const world = (local, hd, X0, s0) => {
      const f = [Math.cos(hd), Math.sin(hd)], r = [-Math.sin(hd), Math.cos(hd)];
      return local.map((q) => [X0 + (q[0] - s0) * f[0] + q[2] * r[0], q[1], (q[0] - s0) * f[1] + q[2] * r[1]]);
    };
    const poseAt = (tt) => {
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (tt < s.t0 || tt > s.t1) continue;
        if (s.kind === 'walk') {
          let pts = world(s.bout.at(tt).pts, s.heading, s.X0, s.s0);
          // Ease between standing and walking at the ends of a turn.
          const prev = segs[i - 1], next = segs[i + 1];
          const mix = (k, hd, Xs) => { const st = world(stand, hd, Xs, 0); pts = pts.map((q, j) => [q[0] * (1 - k) + st[j][0] * k, q[1] * (1 - k) + st[j][1] * k, q[2] * (1 - k) + st[j][2] * k]); };
          if (prev && tt - s.t0 < blend) mix(1 - (tt - s.t0) / blend, s.heading, s.X0);
          if (next && s.t1 - tt < blend) mix(1 - (s.t1 - tt) / blend, s.heading, next.X0);
          return pts;
        }
        const k = (tt - s.t0) / (s.t1 - s.t0);
        return world(stand, s.h0 + (s.h1 - s.h0) * (0.5 - 0.5 * Math.cos(Math.PI * k)), s.X0, 0);
      }
      return null;
    };

    // Film it.
    const frames = [];
    const wander = new Float64Array(66);
    for (let i = 0; ; i++) {
      const tt = i / o.fps;
      if (tt > tEnd) break;
      const pts = poseAt(tt);
      if (!pts || rng.u() < o.dropout) { frames.push({ t: tt, poses: [] }); continue; }
      const pose = new Array(33);
      // In a side view the leg farther from the camera is harder for a real model to see.
      const depthL = project(pts[25])[2], depthR = project(pts[26])[2];
      for (let j = 0; j < 33; j++) {
        const q = project(pts[j]);
        const isLeg = j >= 25;
        const far = side && isLeg && ((j % 2 === 1) ? depthL > depthR : depthR > depthL);
        const sigma = o.noisePx * (far ? 1.8 : 1);
        wander[2 * j] = 0.94 * wander[2 * j] + 0.2 * sigma * rng.gauss();
        wander[2 * j + 1] = 0.94 * wander[2 * j + 1] + 0.2 * sigma * rng.gauss();
        pose[j] = [q[0] + sigma * rng.gauss() + wander[2 * j], q[1] + sigma * rng.gauss() + wander[2 * j + 1], far ? 0.72 : 0.97];
      }
      frames.push({ t: tt, poses: [pose] });
    }

    // Known answers.
    const st = { L: g.stance.L * Tst, R: g.stance.R * Tst };
    const stepT = { L: (1 - g.rightOffset) * Tst, R: g.rightOffset * Tst };
    const ref = makeBout(g, 0, 0, 3 * Tst);
    const ang = { knee: { L: [], R: [] }, hip: { L: [], R: [] } };
    for (let k = 0; k <= 400; k++) { const a = ref.at(Tst + Tst * k / 400); for (const sd of ['L', 'R']) { ang.knee[sd].push(a.knee[sd]); ang.hip[sd].push(a.hip[sd]); } }
    const span = (a) => Math.max(...a) - Math.min(...a);
    // Distance between the ankles at the moment each foot lands (what a camera can measure;
    // slightly less than plant-to-plant because the trailing heel has already started to rise).
    const eps = 1e-4;
    const gapAt = (tt, lead, trail) => { const p = ref.at(tt).pts; return p[lead][0] - p[trail][0]; };
    const ankleGap = { L: gapAt(Tst - eps, 27, 28), R: gapAt(Tst + g.rightOffset * Tst - eps, 28, 27) };
    Object.assign(truth, {
      strideTime: Tst, cadence: 120 / Tst,
      stepTime: stepT, stanceTime: st, swingTime: { L: Tst - st.L, R: Tst - st.R },
      stancePct: { L: 100 * g.stance.L, R: 100 * g.stance.R },
      doubleSupportPct: 100 * ((g.stance.L - g.rightOffset) + (g.stance.R - (1 - g.rightOffset))),
      stepLength: { L: g.stepLength.L, R: g.stepLength.R }, ankleGap, speed: SL / Tst,
      kneeRange: { L: span(ang.knee.L), R: span(ang.knee.R) }, kneePeak: { L: Math.max(...ang.knee.L), R: Math.max(...ang.knee.R) },
      hipRange: { L: span(ang.hip.L), R: span(ang.hip.R) },
      trunkLeanMean: g.leanSide, trunkSwayRange: 2 * g.swaySide, pelvicTiltRange: 2 * g.pelvisDrop, stanceWidth: g.stepWidth,
      leanForward: g.leanForward,
    });
    return { frames, width: W, height: H, fps: o.fps, truth, legMeters: o.legMeters, scene };
  }

  return { simulate, DEFAULTS, BODY, _internal: { makeRng, hermite, pitch } };
});
