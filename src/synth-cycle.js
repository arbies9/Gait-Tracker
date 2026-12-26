/*
 * Simulated rider on a bike that stays in place.
 *
 * A stick figure sits on a saddle with its feet on the pedals; the pedals go round at a chosen
 * rate and the legs follow (the knee angle comes from the leg's geometry, not from a drawn
 * curve). A virtual camera beside the bike "films" it and produces the same 33 joint positions
 * the pose model would report, with the answers known. Used to test the cycling measurement and
 * to power the built-in example.
 *
 * By default the leg away from the camera is reported the way the real pose model reports a leg
 * it cannot see behind a bike: as a low-confidence guess that trails after the visible leg.
 *
 * Lengths are in leg lengths (hip joint to ankle joint = 1). Adds simulateCycling to GaitSynth.
 */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./synth.js') : root.GaitSynth);
  if (node) module.exports = api; else Object.assign(root.GaitSynth, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (G) {
  'use strict';
  const RAD = Math.PI / 180, DEG = 180 / Math.PI, B = G.BODY, { makeRng } = G._internal;

  const CYCLE_DEFAULTS = {
    side: 'L',            // which side of the rider the camera stands on: that leg is the one seen
    duration: 20,         // seconds
    cadence: 80,          // turns of the pedals each minute
    cadenceTo: null,      // if set, the rate changes steadily from cadence to this over the recording
    kneeAtBottom: 35,     // knee bend with the pedal at the bottom, degrees (sets the saddle height)
    seatAngle: 73,        // how steeply the saddle sits above the pedals' centre, degrees from level
    crankM: 0.17,         // crank length, metres
    lean: 40,             // trunk, degrees forward from upright
    leanRock: 1.5,        // how far the trunk rocks with the pedalling, degrees each way
    rock: 0.008,          // how far the hip moves up and down on the saddle, leg lengths each way
    shift: 0.006,         // and forward and back
    pitchMean: 18,        // the foot's tilt, toes down, degrees
    ankling: 14,          // how far that tilt changes through the turn, degrees each way
    anklingAt: 300,       // where in the turn the toes point furthest down, degrees from the top
    ankleFixed: null,     // degrees: the leg on the camera's side holds this angle between shin and foot all the way round (an ankle that does not move)
    hidden: true,         // the far leg is hidden by the bike, and the pose model guesses at it
    fps: 30, noisePx: 0, dropout: 0, seed: 11, legMeters: 0.86, rollDeg: 0, camYawDeg: 0, camDistM: 2.6,
  };

  /**
   * opts: see CYCLE_DEFAULTS, plus width, height (the picture; 720 x 1280 upright by default).
   * Returns { frames, width, height, fps, truth, legMeters, scene }.
   */
  function simulateCycling(opts) {
    const o = Object.assign({}, CYCLE_DEFAULTS, opts || {});
    const W = o.width || 720, H = o.height || 1280, rng = makeRng(o.seed);
    const L = o.legMeters, cr = o.crankM / L, t = B.thigh, s = B.shank;
    const sgn = o.side === 'R' ? -1 : 1;                   // +1: the camera is on the rider's left
    const nearSide = o.side === 'R' ? 'R' : 'L';

    /* ---- the pedals' angle through time (0 = top, a quarter turn later = forward) */
    const rate = (tt) => (o.cadenceTo === null ? o.cadence : o.cadence + (o.cadenceTo - o.cadence) * clamp01(tt / o.duration));
    const angleAt = (tt) => {                              // radians turned since t = 0 (the rate changes in a straight line)
      const k = o.cadenceTo === null ? 0 : (o.cadenceTo - o.cadence) / o.duration;
      return 2 * Math.PI * (o.cadence * tt + 0.5 * k * tt * tt) / 60 + 0.4;
    };

    /* ---- the rider */
    // The foot on its pedal: the ball of the foot sits on the pedal, the ankle behind and above it.
    const footAt = (th, tiltDeg) => {
      const tilt = (tiltDeg === undefined ? o.pitchMean + o.ankling * Math.cos(th - o.anklingAt * RAD) : tiltDeg) * RAD;   // toes furthest down as the pedal comes up at the back
      const px = cr * Math.sin(th), py = cr * Math.cos(th);
      const rot = (fx, fy) => [fx * Math.cos(tilt) + fy * Math.sin(tilt), -fx * Math.sin(tilt) + fy * Math.cos(tilt)];
      const a = rot(-B.ball, B.ankleH), ank = [px + a[0], py + a[1]];
      const h = rot(-B.heelBack, -B.ankleH), toe = rot(B.toeFwd, -B.ankleH);
      return { ank, heel: [ank[0] + h[0], ank[1] + h[1]], toe: [ank[0] + toe[0], ank[1] + toe[1]], tilt };
    };
    // The saddle is set so that the knee has the chosen bend with the pedal at the bottom.
    const reach = Math.sqrt(t * t + s * s + 2 * t * s * Math.cos(o.kneeAtBottom * RAD));
    const sa = o.seatAngle * RAD, ux = -Math.cos(sa), uy = Math.sin(sa);
    const seatFor = (low) => {                              // hip = k * (ux, uy) with |hip - low| = reach
      const bq = -2 * (ux * low[0] + uy * low[1]), cq = low[0] * low[0] + low[1] * low[1] - reach * reach;
      const k = (-bq + Math.sqrt(Math.max(0, bq * bq - 4 * cq))) / 2;
      return [k * ux, k * uy];
    };
    let seat = seatFor(footAt(Math.PI).ank);
    const kneeOf = (hip, ank) => {
      const dx = ank[0] - hip[0], dy = ank[1] - hip[1], d = Math.min(Math.hypot(dx, dy), t + s - 1e-6);
      const al = Math.acos(Math.max(-1, Math.min(1, (t * t + d * d - s * s) / (2 * t * d)))), psi = Math.atan2(dy, dx);
      const k1 = [hip[0] + t * Math.cos(psi + al), hip[1] + t * Math.sin(psi + al)], k2 = [hip[0] + t * Math.cos(psi - al), hip[1] + t * Math.sin(psi - al)];
      return k1[0] > k2[0] ? k1 : k2;                      // the knee bends forward
    };
    const elbowOf = (sh, hand) => {
      const a = B.upperArm, b = B.forearm, dx = hand[0] - sh[0], dy = hand[1] - sh[1], d = Math.min(Math.hypot(dx, dy), a + b - 1e-6);
      const al = Math.acos(Math.max(-1, Math.min(1, (a * a + d * d - b * b) / (2 * a * d)))), psi = Math.atan2(dy, dx);
      const e1 = [sh[0] + a * Math.cos(psi + al), sh[1] + a * Math.sin(psi + al)], e2 = [sh[0] + a * Math.cos(psi - al), sh[1] + a * Math.sin(psi - al)];
      return e1[1] < e2[1] ? e1 : e2;                      // the elbow hangs down
    };

    const between = (a, b, c) => { const ux = a[0] - b[0], uy = a[1] - b[1], vx = c[0] - b[0], vy = c[1] - b[1]; return Math.acos(Math.max(-1, Math.min(1, (ux * vx + uy * vy) / (Math.hypot(ux, uy) * Math.hypot(vx, vy))))) * DEG; };
    /** The foot of a leg whose ankle is held at one angle: the tilt is found that keeps it. */
    const footHeld = (th, hip) => {
      let tilt = o.pitchMean, f = footAt(th, tilt);
      for (let it = 0; it < 60; it++) {
        const err = between(kneeOf(hip, f.ank), f.ank, f.toe) - o.ankleFixed;
        if (Math.abs(err) < 1e-4) break;
        tilt -= 0.7 * err; f = footAt(th, tilt);
      }
      return f;
    };

    // With an ankle that does not move, the saddle is set for that foot.
    // (The leg is then at its longest a little before or after the bottom, so the saddle is moved
    // along its line until the straightest the knee gets is the bend asked for.)
    if (o.ankleFixed !== null) {
      const least = (k) => {
        let m = Infinity;
        for (let q = 0; q < 72; q++) {
          const a = 2 * Math.PI * q / 72, hip = [k * ux + o.shift * Math.sin(a), k * uy + o.rock * Math.cos(a)], f = footHeld(a, hip), kn = kneeOf(hip, f.ank);
          m = Math.min(m, 180 - between(hip, kn, f.ank));
        }
        return m;
      };
      let lo = 0.5, hi = 1.3;                              // a higher saddle straightens the knee
      for (let it = 0; it < 40; it++) { const mid = (lo + hi) / 2; if (least(mid) > o.kneeAtBottom) lo = mid; else hi = mid; }
      seat = [(lo + hi) / 2 * ux, (lo + hi) / 2 * uy];
    }
    const bars = [seat[0] + 0.95, seat[1] + 0.12];        // where the hands hold on

    /** All 33 joints in the world: [forward, up, to the rider's right]. th: the left pedal's angle. */
    function pose(th) {
      const P = new Array(33), put = (i, x, y, z) => { P[i] = [x, y, z]; };
      const legs = { L: th, R: th + Math.PI }, zOf = { L: -B.hipW / 2, R: B.hipW / 2 };
      const mid = [0, 0];
      for (const sd of ['L', 'R']) {
        const a = legs[sd], odd = sd === 'L' ? 1 : 0;
        // The hip sinks a little toward the pedal as that leg reaches the bottom.
        const hip = [seat[0] + o.shift * Math.sin(a), seat[1] + o.rock * Math.cos(a)];
        const f = o.ankleFixed !== null && sd === nearSide ? footHeld(a, hip) : footAt(a), knee = kneeOf(hip, f.ank), z = zOf[sd];
        put(24 - odd, hip[0], hip[1], z); put(26 - odd, knee[0], knee[1], z); put(28 - odd, f.ank[0], f.ank[1], z);
        put(30 - odd, f.heel[0], f.heel[1], z); put(32 - odd, f.toe[0], f.toe[1], z);
        mid[0] += hip[0] / 2; mid[1] += hip[1] / 2;
      }
      const lean = (o.lean + o.leanRock * Math.cos(2 * th)) * RAD;
      const ms = [mid[0] + B.trunk * Math.sin(lean), mid[1] + B.trunk * Math.cos(lean)];
      for (const sd of ['L', 'R']) {
        const odd = sd === 'L' ? 1 : 0, z = (sd === 'L' ? -1 : 1) * B.shoulderW / 2, hand = bars, el = elbowOf(ms, hand);
        put(12 - odd, ms[0], ms[1], z); put(14 - odd, el[0], el[1], z); put(16 - odd, hand[0], hand[1], z * 0.9);
        put(18 - odd, hand[0] + 0.04, hand[1], z * 0.9); put(20 - odd, hand[0] + 0.05, hand[1] + 0.01, z * 0.9); put(22 - odd, hand[0] + 0.02, hand[1] + 0.02, z * 0.9);
      }
      // The head, looking ahead and a little down.
      const neck = [ms[0] + 0.1 * Math.sin(lean * 0.6), ms[1] + 0.12], hd = [neck[0] + 0.05, neck[1] + 0.12];
      put(0, hd[0] + 0.11, hd[1], 0);
      for (const [i, dx, dy, z] of [[1, 0.09, 0.035, -0.03], [2, 0.085, 0.04, -0.045], [3, 0.08, 0.035, -0.06], [4, 0.09, 0.035, 0.03], [5, 0.085, 0.04, 0.045], [6, 0.08, 0.035, 0.06], [7, 0, 0.01, -0.085], [8, 0, 0.01, 0.085], [9, 0.09, -0.04, -0.03], [10, 0.09, -0.04, 0.03]]) put(i, hd[0] + dx, hd[1] + dy, z);
      return P;
    }

    /* ---- the camera: beside the bike, level, aimed at the middle of rider and bike */
    const centre = [seat[0] + 0.35, seat[1] * 0.55, 0], dist = o.camDistM / L, yaw = o.camYawDeg * RAD;
    const C = [centre[0] + dist * Math.sin(yaw), centre[1], -sgn * dist * Math.cos(yaw)];
    const fl = Math.hypot(centre[0] - C[0], centre[2] - C[2]), fwd = [(centre[0] - C[0]) / fl, 0, (centre[2] - C[2]) / fl];
    const right = [-fwd[2], 0, fwd[0]];                    // forward x up
    const focal = Math.min(0.74 * H / 2.35, 0.86 * W / 1.5) * dist;       // the rider and the bike fill about three quarters of the picture
    const roll = o.rollDeg * RAD;
    const project = (p) => {
      const v = [p[0] - C[0], p[1] - C[1], p[2] - C[2]], depth = v[0] * fwd[0] + v[2] * fwd[2];
      let x = focal * (v[0] * right[0] + v[2] * right[2]) / depth, y = -focal * v[1] / depth;
      if (roll) { const xr = x * Math.cos(roll) - y * Math.sin(roll), yr = x * Math.sin(roll) + y * Math.cos(roll); x = xr; y = yr; }
      return [W / 2 + x, H / 2 + y, depth];
    };

    /* ---- film it */
    const frames = [], wander = new Float64Array(66);
    const farLeg = nearSide === 'L' ? [26, 28, 30, 32] : [25, 27, 29, 31], nearLeg = nearSide === 'L' ? [25, 27, 29, 31] : [26, 28, 30, 32];
    // Where the near leg's joints sit on average: the guess at the hidden leg hovers round there.
    const home = nearLeg.map((j) => { let x = 0, y = 0; for (let q = 0; q < 24; q++) { const p = project(pose(2 * Math.PI * q / 24 + (nearSide === 'L' ? 0 : Math.PI))[j]); x += p[0] / 24; y += p[1] / 24; } return [x, y]; });
    const legPxTrue = focal / dist;                        // one leg length in the picture, at the bike
    for (let i = 0; ; i++) {
      const tt = i / o.fps;
      if (tt > o.duration) break;
      if (rng.u() < o.dropout) { frames.push({ t: tt, poses: [] }); continue; }
      const pts = pose(angleAt(tt)), out = new Array(33);
      for (let j = 0; j < 33; j++) {
        const q = project(pts[j]);
        const k = farLeg.indexOf(j);
        let x = q[0], y = q[1], vis = 0.96, sigma = o.noisePx;
        if (k >= 0 && o.hidden) {
          // The model's guess at the hidden leg: half-way between where the visible leg's joint is and where it usually is, a little lower, and unsteady.
          const nq = project(pts[nearLeg[k]]);
          x = 0.5 * nq[0] + 0.5 * home[k][0] + 0.02 * legPxTrue; y = 0.5 * nq[1] + 0.5 * home[k][1] + 0.1 * legPxTrue;
          vis = 0.6; sigma = Math.max(o.noisePx * 4, 0.02 * legPxTrue);
        } else if (k >= 0) { vis = 0.8; sigma = o.noisePx * 1.8; }
        else if ((j === 23 || j === 24 || j === 11 || j === 12) && (nearSide === 'L' ? j % 2 === 0 : j % 2 === 1)) sigma = o.noisePx * 2.5;      // the far hip and shoulder
        wander[2 * j] = 0.94 * wander[2 * j] + 0.2 * sigma * rng.gauss();
        wander[2 * j + 1] = 0.94 * wander[2 * j + 1] + 0.2 * sigma * rng.gauss();
        out[j] = [x + sigma * rng.gauss() + wander[2 * j], y + sigma * rng.gauss() + wander[2 * j + 1], vis];
      }
      frames.push({ t: tt, poses: [out] });
    }

    /* ---- known answers: what a perfect tracker would read off this picture for the near leg */
    const idx = nearSide === 'L' ? { sh: 11, hip: 23, knee: 25, ank: 27, toe: 31 } : { sh: 12, hip: 24, knee: 26, ank: 28, toe: 32 };
    const ang = (a, b, c) => { const u = [a[0] - b[0], a[1] - b[1]], v = [c[0] - b[0], c[1] - b[1]]; return Math.acos(Math.max(-1, Math.min(1, (u[0] * v[0] + u[1] * v[1]) / (Math.hypot(u[0], u[1]) * Math.hypot(v[0], v[1]))))) * DEG; };
    const one = { knee: [], hip: [], ankle: [], lean: [], hipY: [], hipX: [], leg: [] };
    for (let q = 0; q < 720; q++) {
      const th = 2 * Math.PI * q / 720, p = pose(nearSide === 'L' ? th : th + Math.PI).map(project);
      one.knee.push(180 - ang(p[idx.hip], p[idx.knee], p[idx.ank])); one.hip.push(180 - ang(p[idx.sh], p[idx.hip], p[idx.knee])); one.ankle.push(ang(p[idx.knee], p[idx.ank], p[idx.toe]));
      one.lean.push(Math.atan2(Math.abs(p[idx.sh][0] - p[idx.hip][0]), p[idx.hip][1] - p[idx.sh][1]) * DEG);
      one.hipY.push(p[idx.hip][1]); one.hipX.push(p[idx.hip][0]);
      one.leg.push(Math.hypot(p[idx.hip][0] - p[idx.knee][0], p[idx.hip][1] - p[idx.knee][1]) + Math.hypot(p[idx.knee][0] - p[idx.ank][0], p[idx.knee][1] - p[idx.ank][1]));
    }
    const span = (a) => Math.max(...a) - Math.min(...a), avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;
    const legPx = one.leg.slice().sort((a, b) => a - b)[360];
    // The moments the near pedal is at the top.
    const tops = [];
    const nearAngle = (tt) => angleAt(tt) + (nearSide === 'L' ? 0 : Math.PI);
    for (let k = Math.ceil(nearAngle(0) / (2 * Math.PI)); ; k++) {
      let lo = 0, hi = o.duration;
      if (nearAngle(hi) < 2 * Math.PI * k) break;
      for (let it = 0; it < 50; it++) { const m = (lo + hi) / 2; if (nearAngle(m) < 2 * Math.PI * k) lo = m; else hi = m; }
      tops.push((lo + hi) / 2);
    }
    const turnTimes = tops.slice(1).map((v, i) => v - tops[i]).sort((a, b) => a - b);
    const truth = {
      leg: nearSide, facing: sgn > 0 ? -1 : 1, tops, turns: Math.max(0, tops.length - 1),
      cadence: turnTimes.length ? 60 / turnTimes[turnTimes.length >> 1] : rate(o.duration / 2),
      cadenceStart: rate(0), cadenceEnd: rate(o.duration),
      knee: { top: Math.max(...one.knee), bottom: Math.min(...one.knee), range: span(one.knee) },
      hip: { most: Math.max(...one.hip), least: Math.min(...one.hip), range: span(one.hip) },
      ankle: { range: span(one.ankle) },
      trunkLean: avg(one.lean), trunkRock: span(one.lean),
      pelvis: { upDownPct: 100 * span(one.hipY) / legPx, foreAftPct: 100 * span(one.hipX) / legPx },
      legPx,
    };

    /* ---- the bike, as lines in the picture, for the example's backdrop */
    const at = (x, y) => { const p = project([x, y, 0]); return [p[0], p[1]]; };
    const ring = (cx, cy, r, nPts) => Array.from({ length: nPts + 1 }, (_, q) => at(cx + r * Math.cos(2 * Math.PI * q / nPts), cy + r * Math.sin(2 * Math.PI * q / nPts)));
    const floor = -0.34 / L - cr * 0.2, wheel = [0.62, floor + 0.3];
    const scene = {
      lines: [
        [at(-1.1, floor), at(1.5, floor)],
        ring(wheel[0], wheel[1], 0.3, 40), ring(0, 0, cr, 32),
        [at(0, 0), at(seat[0] * 1.02, seat[1] - 0.08), at(seat[0] - 0.12, seat[1] - 0.07), at(seat[0] + 0.14, seat[1] - 0.06)],
        [at(0, 0), at(wheel[0], wheel[1]), at(bars[0] - 0.08, bars[1] - 0.25), at(bars[0], bars[1] - 0.03), at(bars[0] + 0.1, bars[1])],
        [at(seat[0] * 1.02, seat[1] - 0.3), at(bars[0] - 0.08, bars[1] - 0.25)],
        [at(-0.55, floor), at(0, 0), at(0.25, floor)],
      ],
      seat: at(seat[0], seat[1]), legPx: focal / dist,
      // Something that stands straight up behind the bike (a door frame), for levelling the picture.
      up: { a: project([-0.95, floor + 2.3, sgn * 0.9]).slice(0, 2), b: project([-0.95, floor, sgn * 0.9]).slice(0, 2) },
    };
    return { frames, width: W, height: H, fps: o.fps, truth, legMeters: L, scene };
  }

  function clamp01(v) { return Math.max(0, Math.min(1, v)); }

  return { simulateCycling, CYCLE_DEFAULTS };
});
