/*
 * Simulated stair walker.
 *
 * A 3D stick figure that goes up or down a flight of stairs with chosen timing, then "filmed" by a
 * virtual camera to give the same 33 joint positions the pose model would report. Like the
 * simulated walker on level ground, it is there to test the measurement against known answers and
 * to power a built-in example. Each foot is planted on its step while it bears weight and the knee
 * angle follows from the leg geometry, so "the foot lands" and "the foot lifts" are physical
 * events with known times, not artefacts of the way the engine looks for them.
 *
 * Lengths are in leg lengths (hip joint to ankle joint = 1). Adds simulateStairs to GaitSynth.
 */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./synth.js') : root.GaitSynth);
  if (node) module.exports = api; else Object.assign(root.GaitSynth, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Synth) {
  'use strict';

  const RAD = Math.PI / 180, B = Synth.BODY;
  const { makeRng, hermite, pitch } = Synth._internal;
  const smooth = (u) => { u = Math.min(1, Math.max(0, u)); return u * u * (3 - 2 * u); };
  const OTHER = { L: 'R', R: 'L' };

  const STAIR_DEFAULTS = {
    steps: 8,                              // steps in the flight
    riser: 0.198, tread: 0.326,            // height and depth of one step: 17 cm and 28 cm for a leg of 0.86 m
    way: 'up',                             // 'up', 'down', or 'both' (up, turn round at the top, down again)
    pattern: 'alternate',                  // 'alternate': one foot per step. 'stepTo': both feet on every step
    first: 'R',                            // the foot that takes the first step (in step-to, the foot that always leads)
    cycleTime: 1.3,                        // seconds. alternate: one landing of a foot to its next (two steps); stepTo: one step
    offset: 0.5,                           // when the other foot lands, as a share of the cycle after the first foot
    stance: { L: 0.62, R: 0.62 },          // alternate: share of the cycle each foot spends on a step
    swing: { lead: 0.30, trail: 0.34 },    // stepTo: time in the air, as a share of the cycle
    landPitch: { up: 10, down: 28 },       // how far the heel is still raised when the forefoot lands, degrees
    offPitch: { up: 48, down: 35 },        // heel raise at lift-off, degrees
    clearance: 0.05, kneeMin: 14,          // foot clearance over the step; knee bend when the leg is straightest, degrees
    leanForward: { up: 12, down: 4 },      // degrees
    leanSide: 0, swaySide: 3, pelvisDrop: 3, pelvisShift: 0.03, stepWidth: 0.16, armSwing: 5,
    kneeIn: { L: 0, R: 0 },                // degrees the knee sits inside the line from hip to ankle (+ toward the other leg)
  };

  /**
   * One flight, walked one way. way: +1 up, -1 down.
   * Local frame: x in the direction of travel, y up, z to the walker's right. The walker starts
   * standing at level 0 and ends standing on level `steps`.
   * Returns { at(t) -> { pts[33], knee:{L,R}, hip:{L,R}, over }, t0, t1, contacts, stances, truth }.
   */
  function makeFlight(cfg, way, tStart) {
    const N = cfg.steps, h = cfg.riser, d = cfg.tread, Tc = cfg.cycleTime, Tb = Tc / 2, A = cfg.first, O = OTHER[A];
    const stepTo = cfg.pattern === 'stepTo', up = way > 0;
    const x0 = -0.25, edge = 0.076;                       // where an ankle rests: before the flight, and on a step
    const xr = (level) => (level <= 0 ? x0 : (level - 1) * d + edge);
    const yr = (level) => way * level * h;
    const tFirst = tStart + 0.9;

    // Every landing of a foot on a step, in the order they happen.
    const contacts = [];
    if (stepTo) {
      for (let j = 0; j < N; j++) contacts.push({ foot: A, level: j + 1, t: tFirst + j * Tc, role: 'lead' }, { foot: O, level: j + 1, t: tFirst + (j + cfg.offset) * Tc, role: 'trail' });
    } else {
      for (let k = 0; k <= N; k++) {                      // the last one brings the other foot up beside the first
        const second = k % 2 === 1;
        contacts.push({ foot: second ? O : A, level: Math.min(k + 1, N), t: tFirst + (Math.floor(k / 2) + (second ? cfg.offset : 0)) * Tc, role: 'alt' });
      }
    }
    // Where each foot stands, one after another, and when it leaves each place.
    const place = { L: [{ level: 0, t: -Infinity }], R: [{ level: 0, t: -Infinity }] };
    for (const c of contacts) {
      const P = place[c.foot], rise = c.level - P[P.length - 1].level;
      const sw = stepTo ? cfg.swing[c.role] * Tc : (1 - cfg.stance[c.foot]) * Tc * (rise >= 2 ? 1 : 0.85);
      P.push({ level: c.level, t: c.t, lift: c.t - sw, sw });
    }
    const landP = (up ? cfg.landPitch.up : cfg.landPitch.down) * RAD, offP = (up ? cfg.offPitch.up : cfg.offPitch.down) * RAD;
    const heelRise = (up ? 0.32 : 0.29) * Tb, settle = (up ? 0.14 : 0.3) * Tb;      // seconds

    /** A planted foot whose heel is raised by ps: the ball of the foot stays where it is. */
    const planted = (p, ps) => ({ x: xr(p.level) + B.ball - B.ball * Math.cos(ps) + B.ankleH * Math.sin(ps), y: yr(p.level) + B.ball * Math.sin(ps) + B.ankleH * Math.cos(ps), pitch: ps });
    const MAX_PITCH = 62 * RAD, REACH = 0.997;
    /** How far the heel of the foot on step p is raised at time t. It follows its schedule (down
        after landing, up before lift-off), and comes up further if the leg would otherwise be too
        short to reach the pelvis, as a real foot does behind a body that is moving on. */
    function heelUp(p, q, next, t, hipAt) {
      let ps = 0;
      if (q > 0 && t - p.t < settle) { const u = 1 - (t - p.t) / settle; ps = landP * u * u; }
      if (next && t > next.lift - heelRise) { const u = Math.min(1, (t - (next.lift - heelRise)) / heelRise); ps = Math.max(ps, offP * u * u); }
      if (!hipAt) return ps;
      const far = (a) => { const f = planted(p, a); return Math.hypot(f.x - hipAt[0], f.y - hipAt[1]); };
      if (far(ps) <= REACH) return ps;
      let lo = ps, hi = MAX_PITCH;
      if (far(hi) > REACH) return hi;                      // out of reach whatever the foot does: at() reports it
      for (let i = 0; i < 24; i++) { const mid = (lo + hi) / 2; if (far(mid) > REACH) lo = mid; else hi = mid; }
      return hi;
    }
    /** Ankle of one foot at time t: where it is, how the foot is pitched, and the step it is on (null in the air). */
    function foot(side, t, hips) {
      const P = place[side];
      let q = 0;
      while (q + 1 < P.length && t >= P[q + 1].t) q++;
      const cur = P[q], next = P[q + 1];
      const hipOf = (tt) => (hips ? hips(side, tt) : null);
      if (!next || t < next.lift) return Object.assign(planted(cur, heelUp(cur, q, next, t, hipOf(t))), { on: cur, air: 0 });
      const offNow = heelUp(cur, q, next, next.lift, hipOf(next.lift));
      const ts = (t - next.lift) / next.sw, a = planted(cur, offNow), b = planted(next, landP);
      const rate = 2 * offP / heelRise;                    // how fast the heel was coming up at lift-off
      const vx = (B.ball * Math.sin(offP) + B.ankleH * Math.cos(offP)) * rate;
      const x = hermite(a.x, Math.min(vx * next.sw, 2.5 * (b.x - a.x)), b.x, 0.3 * (b.x - a.x), ts);
      const bump = cfg.clearance * Math.sin(Math.PI * ts);
      const y = up
        ? a.y + (b.y - a.y) * (1 - (1 - Math.min(1, ts / 0.8)) * (1 - Math.min(1, ts / 0.8))) + bump      // up quickly, then over the edge
        : a.y + (b.y - a.y) * smooth((ts - 0.15) / 0.85) + 0.5 * bump;                                    // forward first, then down
      return { x, y, pitch: offNow * (1 - ts) * (1 - ts) + landP * ts * ts, on: null, air: ts, from: cur, to: next };
    }

    // The pelvis. It is over each new step a little after the foot lands there, and it rises while
    // that leg straightens (going up) or sinks while the leg behind bends (going down).
    const beta = up ? 0.7 : 0.3;
    const adv = [];
    { let top = 0; for (const c of contacts) if (c.level > top) { top = c.level; adv.push(c); } }
    const knots = [{ t: adv[0].t + beta * Tb - Tb, x: xr(0) + 0.02 }];
    for (const c of adv) knots.push({ t: c.t + beta * Tb, x: xr(c.level) + 0.02 });
    const rawX = (t) => {
      if (t <= knots[0].t) return knots[0].x;
      for (let i = 1; i < knots.length; i++) {
        const a = knots[i - 1], b = knots[i];
        if (t > b.t) continue;
        const start = Math.max(a.t, b.t - 1.15 * Tb);      // with both feet on a step the body waits over them, then moves on
        return t <= start ? a.x : a.x + (b.x - a.x) * (t - start) / (b.t - start);
      }
      return knots[knots.length - 1].x;
    };
    const c0 = B.ankleH + Math.cos(cfg.kneeMin * RAD / 2);
    const rawY = (t) => {
      let lv = 0;
      for (const c of adv) lv += up ? smooth((t - c.t) / (beta * Tb)) : smooth((t - (c.t - 0.6 * Tb)) / (0.85 * Tb));
      return c0 + way * h * lv;
    };
    // Which leg the weight is on: -1 the left, +1 the right, in between while both feet are down.
    const rawSide = (t) => (foot('R', t).on ? 1 : 0) - (foot('L', t).on ? 1 : 0);

    const t0 = tStart, t1 = contacts[contacts.length - 1].t + 0.9;
    const fsSim = 240, n = Math.ceil((t1 - t0 + 0.8) * fsSim) + 1, tSim0 = t0 - 0.4;
    const track = (fn, win) => {
      const raw = new Float64Array(n), out = new Float64Array(n), w = Math.round(win * fsSim / 2);
      for (let i = 0; i < n; i++) raw[i] = fn(tSim0 + i / fsSim);
      for (let i = 0; i < n; i++) { let s = 0, c = 0; for (let k = Math.max(0, i - w); k <= Math.min(n - 1, i + w); k++) { s += raw[k]; c++; } out[i] = s / c; }
      return (t) => { const x = (t - tSim0) * fsSim, i = Math.max(0, Math.min(n - 2, Math.floor(x))); return out[i] + (out[i + 1] - out[i]) * (x - i); };
    };
    const hipX = track(rawX, 0.12), sideOf = track(rawSide, 0.3);
    // The pelvis can only be as high as the legs that are planted can reach, however far their
    // heels come up. Where the plan above asks for more (a foot that stays down a long time while
    // the body is meant to be rising), the pelvis waits for that foot and catches up afterwards.
    const hipY = (() => {
      const want = track(rawY, 0.12), y = new Float64Array(n), cap = new Float64Array(n), RISE = 1.0 / fsSim, SINK = 1.0 / fsSim;
      for (let i = 0; i < n; i++) {
        const t = tSim0 + i / fsSim, hx = hipX(t);
        let c = Infinity;
        for (const s of ['L', 'R']) {
          const f = foot(s, t);
          if (!f.on) continue;
          const a = planted(f.on, MAX_PITCH), dx = hx - a.x;
          c = Math.min(c, a.y + Math.sqrt(Math.max(0.04, 0.99 * 0.99 - dx * dx)));
        }
        cap[i] = c;
      }
      for (let i = 0; i < n; i++) y[i] = Math.min(want(tSim0 + i / fsSim), cap[i], i ? y[i - 1] + RISE : Infinity);
      for (let i = n - 2; i >= 0; i--) y[i] = Math.min(y[i], y[i + 1] + SINK);
      return (t) => { const x = (t - tSim0) * fsSim, i = Math.max(0, Math.min(n - 2, Math.floor(x))); return y[i] + (y[i + 1] - y[i]) * (x - i); };
    })();
    // The trunk leans as it does on stairs while the walker is on them, and stands up at each end.
    const onStairs = (t) => smooth((t - (adv[0].t - 0.5)) / 0.5) * (1 - smooth((t - (contacts[contacts.length - 1].t - 0.1)) / 0.6));

    function at(t) {
      const lat = sideOf(t), busy = onStairs(t);
      const sp = hipX(t), hh = hipY(t), cp = cfg.pelvisShift * lat;
      const drop = cfg.pelvisDrop * RAD * lat * busy;                                  // + = left hip lower
      const beta2 = (2 + ((up ? cfg.leanForward.up : cfg.leanForward.down) - 2) * busy) * RAD;
      const gamma = (cfg.leanSide - cfg.swaySide * lat) * busy * RAD;                  // + = toward the walker's left
      const P = new Array(33);
      const put = (i, a, b, c) => { P[i] = [a, b, c]; };
      const hipL = [sp, hh - (B.hipW / 2) * Math.sin(drop), cp - (B.hipW / 2) * Math.cos(drop)];
      const hipR = [sp, hh + (B.hipW / 2) * Math.sin(drop), cp + (B.hipW / 2) * Math.cos(drop)];
      put(23, ...hipL); put(24, ...hipR);
      const nrm = Math.hypot(Math.tan(beta2), 1, Math.tan(gamma));
      const dir = [Math.tan(beta2) / nrm, 1 / nrm, -Math.tan(gamma) / nrm];
      const ms = [sp + B.trunk * dir[0], hh + B.trunk * dir[1], cp + B.trunk * dir[2]];
      const shL = [ms[0], ms[1] - (B.shoulderW / 2) * Math.sin(gamma), ms[2] - (B.shoulderW / 2) * Math.cos(gamma)];
      const shR = [ms[0], ms[1] + (B.shoulderW / 2) * Math.sin(gamma), ms[2] + (B.shoulderW / 2) * Math.cos(gamma)];
      put(11, ...shL); put(12, ...shR);
      const along = (k, fwd, c) => [ms[0] + k * dir[0] + fwd, ms[1] + k * dir[1], ms[2] + k * dir[2] + c];
      put(0, ...along(0.19, 0.14, 0));
      put(7, ...along(0.22, 0, -0.087)); put(8, ...along(0.22, 0, 0.087));
      put(1, ...along(0.24, 0.10, -0.02)); put(2, ...along(0.24, 0.10, -0.037)); put(3, ...along(0.24, 0.10, -0.055));
      put(4, ...along(0.24, 0.10, 0.02)); put(5, ...along(0.24, 0.10, 0.037)); put(6, ...along(0.24, 0.10, 0.055));
      put(9, ...along(0.14, 0.11, -0.03)); put(10, ...along(0.14, 0.11, 0.03));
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
      const swingA = cfg.armSwing * RAD * busy * Math.sin(2 * Math.PI * (t - tFirst) / Tc);
      arm(shL, swingA, -1, [13, 15, 17, 19, 21]); arm(shR, -swingA, 1, [14, 16, 18, 20, 22]);

      const knee = {}, hip = {};
      let over = 0;
      const hips = (side, tt) => { const l = sideOf(tt), dr = cfg.pelvisDrop * RAD * l * onStairs(tt); return [hipX(tt), hipY(tt) + (side === 'L' ? -1 : 1) * (B.hipW / 2) * Math.sin(dr)]; };
      const leg = (side, hipP, c, ids) => {
        const an = foot(side, t, hips);
        let dx = an.x - hipP[0], dy = an.y - hipP[1], dd = Math.hypot(dx, dy);
        const reach = (B.thigh + B.shank) * 0.9999;
        if (dd > reach) { if (an.on) over = Math.max(over, dd - reach); dx *= reach / dd; dy *= reach / dd; dd = reach; }
        const cosA = (B.thigh * B.thigh + dd * dd - B.shank * B.shank) / (2 * B.thigh * dd);
        const sinA = Math.sqrt(Math.max(0, 1 - cosA * cosA));
        const ux = dx / dd, uy = dy / dd;
        const kn = [hipP[0] + B.thigh * (cosA * ux - sinA * uy), hipP[1] + B.thigh * (cosA * uy + sinA * ux)];
        const ak = [hipP[0] + dx, hipP[1] + dy];
        // A knee that sits inside (or outside) the line from hip to ankle, as seen from the front.
        const inward = (cfg.kneeIn[side] || 0) * RAD * B.thigh * B.shank / (B.thigh + B.shank);
        put(ids[0], kn[0], kn[1], (hipP[2] + c) / 2 + (side === 'L' ? 1 : -1) * inward);
        put(ids[1], ak[0], ak[1], c);
        const heel = pitch([-B.heelBack, -B.ankleH], an.pitch), toe = pitch([B.toeFwd, -B.ankleH], an.pitch);
        const floor = an.on ? yr(an.on.level) : -Infinity;
        let toeP = [ak[0] + toe[0], Math.max(floor, ak[1] + toe[1])];
        // The toes of a planted foot stay flat on the step while the heel comes up. In the air the
        // foot is one stiff piece; the two are eased into each other just after lift-off and before landing.
        const flat = (p) => [xr(p.level) + B.toeFwd, yr(p.level)];
        if (an.on) toeP = flat(an.on);
        else { const k0 = 1 - smooth(an.air / 0.15), k1 = smooth((an.air - 0.85) / 0.15), fa = flat(an.from), fb = flat(an.to); toeP = [toeP[0] + (fa[0] - toeP[0]) * k0 + (fb[0] - toeP[0]) * k1, toeP[1] + (fa[1] - toeP[1]) * k0 + (fb[1] - toeP[1]) * k1]; }
        put(ids[2], ak[0] + heel[0], Math.max(floor, ak[1] + heel[1]), c);
        put(ids[3], toeP[0], toeP[1], c);
        const th = [kn[0] - hipP[0], kn[1] - hipP[1]], sk = [ak[0] - kn[0], ak[1] - kn[1]];
        knee[side] = Math.atan2(th[0] * sk[1] - th[1] * sk[0], th[0] * sk[0] + th[1] * sk[1]) / RAD * -1;
        const td = [-dir[0], -dir[1]];
        hip[side] = Math.atan2(td[0] * th[1] - td[1] * th[0], td[0] * th[0] + td[1] * th[1]) / RAD;
      };
      leg('L', hipL, -cfg.stepWidth / 2, [25, 27, 29, 31]);
      leg('R', hipR, cfg.stepWidth / 2, [26, 28, 30, 32]);
      return { pts: P, knee, hip, over, leanForward: beta2 / RAD, leanSide: gamma / RAD, pelvisTilt: drop / RAD };
    }

    // Known answers for this flight.
    const mean = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : NaN);
    const stances = { L: [], R: [] }, swings = { L: [], R: [] }, lifts = { L: [], R: [] };
    for (const s of ['L', 'R']) {
      const P = place[s];
      for (let q = 1; q < P.length; q++) {
        // The first step onto the stairs and the one that brings the feet together at the end are
        // shorter than the others where the feet alternate; the known swing time is that of the others.
        if (stepTo || P[q].level - P[q - 1].level >= 2) swings[s].push(P[q].sw);
        lifts[s].push(P[q].lift);
        if (P[q + 1]) stances[s].push({ t0: P[q].t, t1: P[q + 1].lift, level: P[q].level });
      }
    }
    const stepT = { L: [], R: [] };
    for (let i = 1; i < contacts.length; i++) if (contacts[i].foot !== contacts[i - 1].foot) stepT[contacts[i].foot].push(contacts[i].t - contacts[i - 1].t);
    const firstAdv = adv[0], lastAdv = adv[adv.length - 1];
    // Knee and hip through one cycle in the middle of the flight, for each leg.
    const ang = { knee: { L: [], R: [] }, hip: { L: [], R: [] }, kneeAtLanding: {} };
    for (const s of ['L', 'R']) {
      const P = place[s], q = Math.max(1, Math.min(P.length - 2, Math.floor(P.length / 2)));
      if (!P[q + 1]) continue;
      for (let k = 0; k <= 400; k++) { const a = at(P[q].t + (P[q + 1].t - P[q].t) * k / 400); ang.knee[s].push(a.knee[s]); ang.hip[s].push(a.hip[s]); }
      ang.kneeAtLanding[s] = at(P[q].t + 1e-4).knee[s];
    }
    const span = (a) => (a.length ? Math.max(...a) - Math.min(...a) : NaN), peak = (a) => (a.length ? Math.max(...a) : NaN);
    let worst = 0;
    for (let t = t0; t <= t1; t += 1 / 120) worst = Math.max(worst, at(t).over);
    const truth = {
      way: up ? 'up' : 'down', steps: N, pattern: stepTo ? 'stepTo' : 'alternate', lead: stepTo ? A : null,
      pace: 60 * (lastAdv.level - firstAdv.level) / (lastAdv.t - firstAdv.t),                // steps a minute
      cadence: 60 * (contacts.length - 1) / (contacts[contacts.length - 1].t - contacts[0].t),   // foot landings a minute
      stepTime: { L: mean(stepT.L), R: mean(stepT.R) },
      stanceTime: { L: mean(stances.L.map((x) => x.t1 - x.t0)), R: mean(stances.R.map((x) => x.t1 - x.t0)) },
      swingTime: { L: mean(swings.L), R: mean(swings.R) },
      kneePeak: { L: peak(ang.knee.L), R: peak(ang.knee.R) }, kneeRange: { L: span(ang.knee.L), R: span(ang.knee.R) }, kneeAtLanding: ang.kneeAtLanding,
      hipRange: { L: span(ang.hip.L), R: span(ang.hip.R) },
      leanForward: up ? cfg.leanForward.up : cfg.leanForward.down,
      reachOver: worst,                    // how far a planted foot was ever out of the leg's reach (0 when the figure is sound)
    };
    return { at, t0, t1, contacts, stances, lifts, truth, hipX, endX: xr(N) + 0.02, startX: xr(0) + 0.02 };
  }

  /**
   * Simulate a filmed flight of stairs.
   * opts: the stair and gait settings (see STAIR_DEFAULTS) plus
   *   view: 'side' | 'back' | 'front'   camera to the side, or at the foot of the stairs looking up
   *                                     ('back' and 'front' are the same camera: going up it sees
   *                                     the walker's back, coming down their front)
   *   fps, width, height                camera
   *   noisePx, dropout, seed, rollDeg   tracking imperfections and a camera that is not level
   *   camBack, camHeight                from the foot of the stairs: where the camera stands, in metres (3.2 back, 1.2 high)
   *   camYawDeg, fovDeg, camNear        from the side: the camera turned off square, its lens, and standing nearer (1 = fits the flight);
   *                                     camHeight there is the tripod's height in metres (default: level with the middle of the scene)
   * Returns { frames: [{ t, poses: [pose] }], width, height, fps, truth, legMeters, scene }.
   * truth: { up, down } (each as makeFlight's truth, or null), events { L: { fc, fo }, R: ... }.
   */
  function simulateStairs(opts) {
    const o = Object.assign({ view: 'side', fps: 30, noisePx: 0, dropout: 0, seed: 7, legMeters: 0.86, rollDeg: 0 }, opts || {});
    const g = Object.assign({}, STAIR_DEFAULTS, opts || {});
    for (const k of ['stance', 'swing', 'landPitch', 'offPitch', 'leanForward', 'kneeIn']) g[k] = Object.assign({}, STAIR_DEFAULTS[k], (opts || {})[k]);
    const side = o.view === 'side';
    const W = o.width || (side ? 1280 : 720), H = o.height || (side ? 720 : 1280);
    const rng = makeRng(o.seed);
    const N = g.steps, h = g.riser, d = g.tread;

    // The trip: one or two flights with a turn between them. World: X along the stairs (rising
    // toward +X), Y up, Z to the right of someone going up.
    const segs = [];
    let t = 0.3;
    const truth = { up: null, down: null, events: { L: { fc: [], fo: [] }, R: { fc: [], fo: [] } }, flights: [] };
    const add = (way) => {
      const fl = makeFlight(g, way, t);
      const upward = way > 0;
      // Going up, the flight's own frame is the world's. Coming down, the walker has turned round at the top.
      const toWorld = upward
        ? (q) => [q[0], q[1], q[2]]
        : (q) => [(N - 1) * d + 0.096 - (q[0] - fl.startX), N * h + q[1], -q[2]];
      segs.push({ kind: 'flight', fl, toWorld, t0: fl.t0, t1: fl.t1, way });
      truth[upward ? 'up' : 'down'] = fl.truth;
      truth.flights.push({ way: upward ? 'up' : 'down', t0: fl.contacts[0].t, t1: fl.contacts[fl.contacts.length - 1].t, facing: upward ? 1 : -1 });
      for (const c of fl.contacts) truth.events[c.foot].fc.push(c.t);
      for (const s of ['L', 'R']) truth.events[s].fo.push(...fl.lifts[s]);
      t = fl.t1;
    };
    if (g.way === 'down') add(-1);
    else {
      add(1);
      if (g.way === 'both') { const turn = 1.6; segs.push({ kind: 'turn', t0: t, t1: t + turn }); t += turn; add(-1); }
    }
    const tEnd = t + 0.3;
    for (const s of ['L', 'R']) { truth.events[s].fc.sort((a, b) => a - b); truth.events[s].fo.sort((a, b) => a - b); }

    const poseAt = (tt) => {
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (tt < s.t0 || tt > s.t1) continue;
        if (s.kind === 'flight') return s.fl.at(tt).pts.map(s.toWorld);
        // Turning round on the landing: the standing figure the first flight ends with, turned about its own middle.
        const a = segs[i - 1], b = segs[i + 1];
        const from = a.fl.at(a.t1).pts.map(a.toWorld), to = b.fl.at(b.t0).pts.map(b.toWorld);
        const k = (tt - s.t0) / (s.t1 - s.t0), ang = Math.PI * (0.5 - 0.5 * Math.cos(Math.PI * k));
        const cx = (from[23][0] + from[24][0]) / 2, cz = (from[23][2] + from[24][2]) / 2;
        const turned = from.map((q) => { const dx = q[0] - cx, dz = q[2] - cz; return [cx + dx * Math.cos(ang) - dz * Math.sin(ang), q[1], cz + dx * Math.sin(ang) + dz * Math.cos(ang)]; });
        const mix = smooth((k - 0.8) / 0.2);
        return turned.map((q, j) => [q[0] + (to[j][0] - q[0]) * mix, q[1] + (to[j][1] - q[1]) * mix, q[2] + (to[j][2] - q[2]) * mix]);
      }
      return null;
    };

    // Camera. From the side it stands back far enough to see the whole flight; from the foot of the
    // stairs it is on a tripod some way back, tipped up to look along them.
    const body = 1 / 0.491;                                // standing height, in leg lengths
    let cam;
    if (side) {
      // camYawDeg turns the camera's place round the middle of the flight (0 = square to the stairs;
      // + = moved toward the foot of the stairs, looking up along them); fovDeg is the lens (65 = a phone's main camera).
      const f = W / (2 * Math.tan((o.fovDeg || 65) / 2 * RAD));
      const wide = N * d + 2.2, tall = N * h + body + 0.9;
      const dist = Math.max(f * wide / W, f * tall / H) * (o.camNear || 1), yaw = (o.camYawDeg || 0) * RAD, cy = Math.cos(yaw), sy = Math.sin(yaw);
      const mid = [(N - 1) * d / 2, N * h / 2 + body / 2 - 0.1, 0];
      // camHeight (metres) puts the camera at a tripod's height and tips it to keep looking at the middle of the scene, as a person setting it up would.
      const C = [mid[0] - dist * sy, o.camHeight ? o.camHeight / o.legMeters : mid[1], dist * cy];
      const to = [mid[0] - C[0], mid[1] - C[1], mid[2] - C[2]], len = Math.hypot(to[0], to[1], to[2]);
      const fwd = [to[0] / len, to[1] / len, to[2] / len];
      const rl = Math.hypot(fwd[2], fwd[0]), right = [-fwd[2] / rl, 0, fwd[0] / rl];
      const upv = [right[1] * fwd[2] - right[2] * fwd[1], right[2] * fwd[0] - right[0] * fwd[2], right[0] * fwd[1] - right[1] * fwd[0]];
      cam = { C, fwd, right, upv, f, dist: len };
    } else {
      const back = (o.camBack || 3.2) / o.legMeters, camH = (o.camHeight || 1.2) / o.legMeters;     // metres back from the first step, and above the floor
      // From the walker's feet at the bottom to their head at the top: tip the camera to the middle of that, and fit it in.
      const low = Math.atan2(-camH, back - 0.45), high = Math.atan2(N * h + body + 0.1 - camH, back + (N - 1) * d);
      const tip = (low + high) / 2;
      const f = 0.86 * H / (2 * Math.tan((high - low) / 2));
      cam = { C: [-back, camH, 0], fwd: [Math.cos(tip), Math.sin(tip), 0], right: [0, 0, 1], upv: [-Math.sin(tip), Math.cos(tip), 0], f, tipDeg: tip / RAD };
    }
    const rollC = Math.cos(o.rollDeg * RAD), rollS = Math.sin(o.rollDeg * RAD);
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    const project = (p) => {
      const rel = [p[0] - cam.C[0], p[1] - cam.C[1], p[2] - cam.C[2]];
      const depth = dot(rel, cam.fwd), dx = cam.f * dot(rel, cam.right) / depth, dy = -cam.f * dot(rel, cam.upv) / depth;
      return [W / 2 + dx * rollC - dy * rollS, H / 2 + dx * rollS + dy * rollC, depth];
    };
    const spot = (p) => { const q = project(p); return [q[0] / W, q[1] / H]; };
    // Something upright beside the stairs, for checking the camera's level; and one step's height in the picture.
    const scene = side
      ? { up: { a: spot([(N - 1) * d / 2, N * h / 2 + 2.2, -0.9]), b: spot([(N - 1) * d / 2, N * h / 2, -0.9]) }, riserPx: cam.f * h / cam.dist, treadPx: cam.f * d / cam.dist, legPx: cam.f / cam.dist }
      : { up: { a: spot([N * d / 2, N * h / 2 + 2.2, -0.9]), b: spot([N * d / 2, N * h / 2, -0.9]) }, tipDeg: cam.tipDeg };

    // The stairs themselves as lines in the picture, for showing the example on a plain background:
    // from the side their outline, from the foot of the stairs the front edge of every step and the two sides.
    const px = (p) => { const q = project(p); return [Math.round(q[0] * 10) / 10, Math.round(q[1] * 10) / 10]; };
    const half = 0.55;
    if (side) {
      const line = [px([-1.4, 0, 0]), px([0, 0, 0])];
      for (let k = 1; k <= N; k++) line.push(px([(k - 1) * d, k * h, 0]), px([k < N ? k * d : (N - 1) * d + 1.5, k * h, 0]));
      scene.lines = [line];
    } else {
      scene.lines = [[px([0, 0, -half]), px([0, 0, half])]];
      for (let k = 1; k <= N; k++) scene.lines.push([px([(k - 1) * d, k * h, -half]), px([(k - 1) * d, k * h, half])]);
      for (const z of [-half, half]) { const edge = [px([0, 0, z])]; for (let k = 1; k <= N; k++) edge.push(px([(k - 1) * d, k * h, z])); scene.lines.push(edge); }
    }

    const frames = [];
    const wander = new Float64Array(66);
    for (let i = 0; ; i++) {
      const tt = i / o.fps;
      if (tt > tEnd) break;
      const pts = poseAt(tt);
      if (!pts || rng.u() < o.dropout) { frames.push({ t: tt, poses: [] }); continue; }
      const pose = new Array(33);
      const depthL = project(pts[25])[2], depthR = project(pts[26])[2];
      for (let j = 0; j < 33; j++) {
        const q = project(pts[j]);
        const far = side && j >= 25 && ((j % 2 === 1) ? depthL > depthR : depthR > depthL);     // the leg behind the other is harder to see
        const sigma = o.noisePx * (far ? 1.8 : 1);
        wander[2 * j] = 0.94 * wander[2 * j] + 0.2 * sigma * rng.gauss();
        wander[2 * j + 1] = 0.94 * wander[2 * j + 1] + 0.2 * sigma * rng.gauss();
        pose[j] = [q[0] + sigma * rng.gauss() + wander[2 * j], q[1] + sigma * rng.gauss() + wander[2 * j + 1], far ? 0.72 : 0.97];
      }
      frames.push({ t: tt, poses: [pose] });
    }
    return { frames, width: W, height: H, fps: o.fps, truth, legMeters: o.legMeters, scene, riserM: h * o.legMeters };
  }

  return { simulateStairs, STAIR_DEFAULTS };
});
