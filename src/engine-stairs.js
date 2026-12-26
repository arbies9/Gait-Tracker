/*
 * Gait Tracker measurement engine: stairs.
 *
 * The same input and first stage as level walking (see engine.js). What is different on stairs:
 *  - A foot that bears weight stands still on its step. So the toes of each foot are followed from
 *    one resting place to the next, and the moments the foot left one place and landed on the next
 *    are worked out from the part of that move the video shows clearly. (On level ground the engine
 *    times the feet against the pelvis instead, which also works on a treadmill; on stairs there is
 *    no such regular swing to go by, and the camera has to stand still.)
 *  - The height at which each foot comes to rest gives the steps themselves: how many were
 *    climbed, whether the feet alternate or meet on every step, and how big a step is in the picture.
 *  - Going up and coming down are different movements, and are measured apart.
 *  - The trunk goes up a flight one step at a time: it rises while a leg pushes and waits while
 *    the other leg is brought up. So the steps and the pace are read a second time from the rise
 *    of the trunk, without the feet. The trunk is what a camera follows best, also where a railing
 *    stands between the camera and the legs. Where the feet cannot be followed, the steps and the
 *    pace are given from the trunk alone and nothing is claimed for either leg.
 *
 * From the side: the steps, the stepping pattern, timing, and knee and hip angles through the step
 * cycle. From the foot of the stairs: the steps, the pattern and step times again, trunk lean and
 * sway, pelvic tilt, and how far each knee sits inside or outside the line from hip to ankle while
 * the leg bears weight.
 *
 * Checked against simulated stair walkers with known answers (test/stairs.test.cjs), and against
 * recordings of real walkers on level ground for what it must not find. On one real recording of
 * stairs, filmed through a railing, the pose model could not follow the legs (it put both on one
 * leg, or along a bar of the railing): the steps and the pace read from the trunk matched the
 * footfalls read off the frames by hand, and the feet were rightly not reported. Not yet checked
 * against real stair footage with a second measurement beside it (pressure insoles, a gait laboratory).
 *
 * Adds analyzeStairs to GaitEngine. Pure functions, no DOM.
 */
(function (root, factory) {
  const node = typeof module === 'object' && module.exports;
  const api = factory(node ? require('./engine.js') : root.GaitEngine);
  if (node) module.exports = api; else Object.assign(root.GaitEngine, api);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (E) {
  'use strict';

  const LM = E.LM, I = E._internal;
  const { percentile, median, mean, sd, runs, movingAverage, sampleAt, round, clamp, isNum, LEG, OTHER, DEG, cyclicRange, lowpass, findPeaks, refine } = I;

  // A foot that comes to rest this much higher or lower than where it last stood has taken a step
  // up or down (in leg lengths: about 6 cm for an adult). Less is a step on the level.
  const STEP_MIN = 0.07;
  // No stair is lower than about a ninth of the leg's length (10 cm for an adult) or taller than about a third of it (29 cm).
  const LOWEST_STEP = 0.115, TALLEST_STEP = 0.34;
  const CARRY = 0.5;        // how much of a rise’s excess over a whole number of steps is set against the same foot’s next rise
  const COARSE = 0.15;      // side view: from this share of a move worked out at each end, the page says that landings are rough
  const LOW_STEPS = 0.15;   // side view: below this size of one step (13 cm for an adult), the count is given with a warning
  const ADVANCE_MIN = 0.12; // side view: a foot that took a step went at least this far along (leg lengths); no stair is shallower than twice that
  // From the side, a foot on stairs rises at least this much for each unit it moves along (about 11°;
  // the gentlest stairs are about 17°, an ordinary flight 30° or more).
  const STEEP = 0.2;
  // Two resting places of the same foot nearer than this are the same place (in leg lengths: about
  // 10 cm). Seen from the foot of a long flight, the steps near the top are hardly further apart
  // than that in the picture, which is why that view only serves for the lower steps.
  const SAME_PLACE = 0.12;
  // A foot counts as clearly gone from a place once at least this share of the way to its next
  // place is behind it (and as not yet clearly arrived while that share is still ahead of it).
  // A shakier video needs a larger share.
  const CLEAR = 0.05;
  // The trunk: a rise (or a fall) of it counts as a step from this much, in leg lengths (about 7 cm
  // for an adult: the up and down of the trunk in walking on the level is about 4 cm, and is undone at once).
  const TRUNK_STEP = 0.08;
  // Below this, a leg is not in clear view (the pose model's own figure for knee and ankle, 0 to 1).
  // Where neither leg reaches it, something stands between the camera and the legs for much of the video.
  const LEG_SEEN = 0.7;

  /**
   * Analyse one person on stairs.
   * input: { times: number[], poses: (pose|null)[], width, height }
   * opts:  { view: 'auto'|'side'|'front', heightCm, rollDeg (as for analyze),
   *          stepCm: the height of one step in centimetres, or null }
   * The camera stands still, beside the stairs or at the foot of them. (From the top of the
   * stairs the picture is the other way up: going up would read as coming down.)
   */
  function analyzeStairs(input, opts) {
    opts = Object.assign({ view: 'auto', heightCm: null, rollDeg: null, stepCm: null }, opts || {});
    // On stairs a thigh or shank can point well toward the camera and look short in the picture; that is not a tracking fault.
    const c = I.setup(input, Object.assign({}, opts, { limbsMayShorten: true }));
    if (c.ok === false) return c;
    const { d, fs, n, X, Y, ok, T, each, hipX, hipY, shX, shY, legLen, S, face, quality, flag, result, legByHeight, view } = c;
    const stepM = isNum(opts.stepCm) && opts.stepCm >= 5 && opts.stepCm <= 30 ? opts.stepCm / 100 : null;
    result.activity = 'stairs';
    result.stairs = { up: null, down: null, step: { cm: stepM ? round(100 * stepM, 1) : null, px: null, seenCm: null, depthCm: null } };
    result.scale = { source: null, legM: null, legByStep: null, legByHeight: legByHeight ? round(legByHeight, 3) : null, disagreePct: null };

    // The body's size in the picture at each moment. From the side it hardly changes; from the foot
    // of the stairs the walker shrinks and grows, and every distance is judged against it.
    const sizeSm = movingAverage(legLen, Math.round(0.5 * fs));
    const size = (i) => { const v = sizeSm[clamp(Math.round(i), 0, n - 1)]; return isNum(v) && v > 1 ? v : S; };

    /* ---------------------------------------------------------- where and when each foot stands */

    // How a foot gets from one place to the next: it is pulled away quickly and set down with
    // care. Its speed is taken to rise over the first AWAY of the time, hold, and fall over the last
    // IN. AWAY is what the toes of real walkers show on level ground (a twentieth of the way is
    // behind them about 0.08 of the swing after they leave); IN is how a limb is brought to a
    // target. Both are working values: the first thing to set right once stair recordings can be
    // compared with pressure insoles. goneBy(u) is the share of the way covered after the share u
    // of the time; shareAt(q) is the other way round.
    const AWAY = 0.08, IN = 0.27, TOP = 1 / (1 - (AWAY + IN) / 2);
    const goneBy = (u) => (u <= AWAY ? TOP * u * u / (2 * AWAY) : u >= 1 - IN ? 1 - TOP * (1 - u) * (1 - u) / (2 * IN) : TOP * (u - AWAY / 2));
    const shareAt = (q) => { let lo = 0, hi = 1; for (let k = 0; k < 40; k++) { const m = (lo + hi) / 2; if (goneBy(m) < q) lo = m; else hi = m; } return (lo + hi) / 2; };

    // How much the toes of each foot tremble in the picture: how far each sample lies off the line
    // between its neighbours, which a steady movement does not change and trembling does. (It is
    // not the same all through a video: a foot trembles more while it is the far one, or far from
    // the camera. So it is asked for a stretch of the video at a time.)
    const bend = {};
    for (const s of ['L', 'R']) {
      const tx = X[LEG[s].toe], ty = Y[LEG[s].toe], g = Math.max(1, Math.round(0.08 * fs)), b = bend[s] = new Float64Array(n).fill(NaN);
      for (let i = g; i < n - g; i++) if (ok[i - g] && ok[i] && ok[i + g]) b[i] = Math.hypot(tx[i + g] - 2 * tx[i] + tx[i - g], ty[i + g] - 2 * ty[i] + ty[i - g]) / size(i);
    }
    const trembleIn = (s, i0, i1) => { const v = []; for (let i = Math.max(0, Math.round(i0)); i <= Math.min(n - 1, Math.round(i1)); i++) if (isNum(bend[s][i])) v.push(bend[s][i]); return v.length >= 5 ? percentile(v, 0.3) / 1.9 : NaN; };

    /**
     * Every stretch one foot spends on the ground or on a step: [{ side, i0, i1, t0, t1, x, y, sz }].
     *
     * The toes are followed: they are the part of the foot that stays where it is from landing to
     * lifting, while heel and ankle sink after a landing on the forefoot and rise before the foot
     * leaves. First the places where the toes stay are found. Then each move from one place to the
     * next is timed. In a picture the points of the body tremble by a centimetre or two, so the
     * moment a foot stops or starts cannot be read off directly: close to its place a foot that is
     * still arriving looks the same as one at rest. What can be read reliably is when the foot is
     * clearly on its way (a set share of the distance from one place to the other, out and in).
     * From those two moments the start and the end of the move follow, taking the foot to move as
     * feet do (goneBy above). Read this way the result does not shift with how sharp the video is,
     * which it would if "close enough to the place" were the test.
     *
     * What this costs: the start and end of each move are worked out, not seen. If a patient sets
     * the foot down much more slowly (or quickly) than feet usually are, the landing reads a little
     * early (or late). It reads so for both legs and at every visit alike.
     */
    function contactsOf(s) {
      const J = LEG[s], tx = X[J.toe], ty = Y[J.toe], ax = X[J.ank], ay = Y[J.ank];
      const tremble = trembleIn(s, 0, n - 1) || 0;
      // A steadier copy of the path, to find where the toes stay: they are in one place for as long
      // as that path fits in a small box (its width plus its height, in leg lengths).
      const w = Math.max(1, Math.round(0.2 * fs)), sx = movingAverage(tx, w), sy = movingAverage(ty, w);
      const box = Math.max(0.06, 5 * tremble), minLen = Math.max(3, Math.round(0.25 * fs));
      let rests = [];
      for (let i = 0; i + minLen <= n;) {
        if (!ok[i]) { i++; continue; }
        let x0 = sx[i], x1 = sx[i], y0 = sy[i], y1 = sy[i], j = i;
        while (j + 1 < n && ok[j + 1] && (Math.max(x1, sx[j + 1]) - Math.min(x0, sx[j + 1]) + Math.max(y1, sy[j + 1]) - Math.min(y0, sy[j + 1])) / size(j + 1) <= box) {
          j++; x0 = Math.min(x0, sx[j]); x1 = Math.max(x1, sx[j]); y0 = Math.min(y0, sy[j]); y1 = Math.max(y1, sy[j]);
        }
        if (j - i + 1 >= minLen) { rests.push({ a: i, b: j }); i = j + 1; } else i++;
      }
      const place = (r) => {
        const c0 = Math.round(r.a + 0.2 * (r.b - r.a)), c1 = Math.round(r.b - 0.2 * (r.b - r.a)), q = { tx: [], ty: [], ax: [], ay: [] };
        for (let i = c0; i <= c1; i++) if (ok[i]) { q.tx.push(tx[i]); q.ty.push(ty[i]); q.ax.push(ax[i]); q.ay.push(ay[i]); }
        return Object.assign(r, { c0, c1, tx: median(q.tx), ty: median(q.ty), ax: median(q.ax), ay: median(q.ay), sz: size((r.a + r.b) / 2) });
      };
      rests.forEach(place);
      // Two rests close together are one: trembling can split a rest in two, a foot may shift a
      // little on its step, and a foot held just over a step before it is set down has not landed twice.
      const merged = [];
      for (const r of rests) {
        const last = merged[merged.length - 1];
        if (last && Math.hypot(r.tx - last.tx, r.ty - last.ty) / ((r.sz + last.sz) / 2) < SAME_PLACE) place(Object.assign(last, { b: r.b }));
        else merged.push(r);
      }
      rests = merged;
      // Each move from one place to the next. It is timed further down, once it is known which
      // moves belong to one flight (they are all timed alike): here it is only made ready.
      for (let k = 0; k + 1 < rests.length; k++) {
        const A = rests[k], B = rests[k + 1], sz = (A.sz + B.sz) / 2, D = Math.hypot(B.tx - A.tx, B.ty - A.ty) / sz;
        const u = (i) => { const da = Math.hypot(tx[i] - A.tx, ty[i] - A.ty), db = Math.hypot(tx[i] - B.tx, ty[i] - B.ty); return da / Math.max(1e-9, da + db); };
        let half = A.c1;
        while (half < B.c0 && !(ok[half] && u(half) >= 0.5)) half++;
        // The share of the way at which the foot is clearly gone from one place, and not yet clearly
        // at the other: far enough that trembling alone would hardly ever carry the toes there.
        const shake = Math.max(...['L', 'R'].map((f) => { const v = trembleIn(f, A.a - 0.5 * fs, B.b + 0.5 * fs); return isNum(v) ? v : 0; }), 0);
        const cut = (lo, level) => (lo < 0 || lo + 1 >= n || !ok[lo] || !ok[lo + 1] ? clamp(lo + 0.5, 0, n - 1) : lo + clamp((level - u(lo)) / Math.max(1e-9, u(lo + 1) - u(lo)), 0, 1));
        B.move = {
          need: clamp(3.5 * shake / D, CLEAR, 0.3),
          half: ok[half] && half > 0 && ok[half - 1] && u(half) > u(half - 1) ? half - 1 + clamp((0.5 - u(half - 1)) / (u(half) - u(half - 1)), 0, 1) : half,      // the foot is half-way: the moment seen most exactly
          /** When the foot left A and when it landed on B, read at the share q of the way. */
          time: (q) => {
            let i = half, j = half;
            while (i - 1 > A.c0 && ok[i - 1] && u(i - 1) >= q) i--;
            while (j + 1 < B.c1 && ok[j + 1] && u(j + 1) <= 1 - q) j++;
            const out = cut(i - 1, q), inn = cut(j, 1 - q), from = shareAt(q), to = shareAt(1 - q), whole = Math.max(0, inn - out) / (to - from);
            return { off: out - Math.min(from * whole, 0.3 * fs), land: inn + Math.min((1 - to) * whole, 0.3 * fs) };
          },
        };
      }
      if (opts.debug) (result.traces.tremble = result.traces.tremble || {})[s] = { tremble: round(tremble, 4), box: round(box, 3), rests: rests.map((r) => [round(T(r.a), 2), round(T(r.b), 2)]) };
      // Where the foot stands is where its toes are: they stay put on the step, while the ankle
      // rides up and down with the heel. (The ankle's place is kept for the width between the feet.)
      return rests.map((r) => ({ side: s, rest: r, move: r.move || null, half: r.move ? T(r.move.half) : null, x: r.tx, y: r.ty, ax: r.ax, ay: r.ay, sz: r.sz, tremble }));
    }
    /** Time every move: all the moves of one flight at the same share of the way (the least that
        the shakiest of them allows), so that the two legs are read alike. */
    function timeMoves() {
      for (const s of ['L', 'R']) for (const ct of feet[s]) {
        if (!ct.move) continue;
        const q = ct.flight ? ct.flight.clear : ct.move.need, e = ct.move.time(q);
        ct.land = e.land; ct.prev.off = e.off; ct.clear = q;
      }
      for (const s of ['L', 'R']) for (const ct of feet[s]) {
        const r = ct.rest;
        ct.i0 = Math.min(ct.land === undefined ? r.a : ct.land, r.c0); ct.i1 = Math.max(ct.off === undefined ? r.b : ct.off, r.c1);
        ct.t0 = T(ct.i0); ct.t1 = T(ct.i1);
      }
    }

    const feet = { L: contactsOf('L'), R: contactsOf('R') };
    // How each landing compares with where the same foot stood before: a step up, a step down, or level.
    for (const s of ['L', 'R']) feet[s].forEach((ct, q) => {
      const prev = feet[s][q - 1] || null;
      ct.prev = prev; ct.next = feet[s][q + 1] || null;
      ct.rise = prev ? (prev.y - ct.y) / ((prev.sz + ct.sz) / 2) : null;      // + = higher in the picture: up the stairs
      // Seen from the side, a step on stairs also goes up steeply for how far it goes along. A foot
      // that ends a little higher or lower after a long stride has walked on the level in front of
      // a camera that leans, or a little toward or away from it.
      const steep = view !== 'side' || !prev || Math.abs(prev.y - ct.y) >= STEEP * Math.abs(prev.x - ct.x);
      // It also goes along: a step is at least as deep as a foot needs. A foot that ends higher or
      // lower without having gone anywhere has turned round on a landing: as it passes from the
      // near side of the body to the far side, the picture draws it nearer the camera's eye level.
      const along = view !== 'side' || !prev || Math.abs(prev.x - ct.x) / ((prev.sz + ct.sz) / 2) >= ADVANCE_MIN;
      ct.way = !prev ? null : steep && along && ct.rise > STEP_MIN ? 1 : steep && along && ct.rise < -STEP_MIN ? -1 : 0;
    });
    // How steadily the feet were followed decides how exactly their landings can be timed.
    {
      const worst = Math.max(...['L', 'R'].map((s) => (feet[s][0] ? feet[s][0].tremble : 0)));
      quality.footTremblePct = round(100 * worst, 1);
      const how = 'The feet are not followed steadily in this video (they tremble by about ' + Math.round(100 * worst) + '% of the leg’s length)';
      if (worst >= 0.035) flag('bad', 'shaky_feet', how + ', so the steps cannot be timed reliably. Film closer or in better light, with the feet clearly visible against the stairs.');
      else if (worst >= 0.025) flag('warn', 'shaky_feet', how + ', so the moments of landing and lifting are coarse. Filming closer or in better light will help.');
    }
    // In the order the feet arrived (by the moment each was half-way there; a foot standing at the start comes first).
    const order = feet.L.concat(feet.R).sort((a, b) => (a.half === null ? -Infinity : a.half) - (b.half === null ? -Infinity : b.half));
    // A flight: landings one after another that all go the same way.
    const flights = [];
    {
      let cur = null;
      for (const ct of order) {
        if (ct.way && cur && cur.way === ct.way && ct.half - cur.list[cur.list.length - 1].half < 8) cur.list.push(ct);
        else if (ct.way) flights.push(cur = { way: ct.way, list: [ct] });
        else cur = null;
      }
    }
    for (const fl of flights) { fl.clear = Math.max(...fl.list.map((ct) => ct.move.need)); for (const ct of fl.list) ct.flight = fl; }
    timeMoves();
    // How much of each move, at either end, is too close to the foot's resting place to be told
    // from rest. The landing and the lift-off are worked out across that much, not seen, so the
    // larger it is the rougher they are, and the more they depend on how a foot is taken to arrive.
    {
      const share = flights.length ? Math.max(...flights.map((fl) => fl.clear)) : null;
      quality.workedOutPct = share === null ? null : Math.round(100 * share);
      if (view === 'side' && share !== null && share >= COARSE && !quality.flags.some((f) => f.code === 'shaky_feet')) {
        flag('info', 'coarse_landings', 'The moment a foot lands on a step cannot be seen in this video: near its place the foot looks at rest, so the landing is worked out from where it was still clearly moving, ' + quality.workedOutPct + '% short of the step. Time on a step and both feet down are rough here, and read differently in a sharper video: compare them only between videos filmed alike. Step counts, pace and the stepping pattern do not depend on this.');
      }
    }
    if (opts.debug) result.traces.contacts = { L: feet.L.map((ct) => [round(ct.t0, 3), round(ct.t1, 3), ct.clear ? round(ct.clear, 3) : null]), R: feet.R.map((ct) => [round(ct.t0, 3), round(ct.t1, 3), ct.clear ? round(ct.clear, 3) : null]) };

    /* ---------------------------------------------------------- the steps, read from the trunk */

    /**
     * Each rise (going up) or fall (coming down) of the trunk by about one step.
     * Returns { up, down }, each null or { steps, flights, pace, stepLL, times, t0, t1 }.
     *
     * The middle of the trunk (between the hips and the shoulders) is followed. Its speed upward
     * has one peak for each step. A step is the stretch from the slowest moment before a peak to
     * the slowest moment after it; what the trunk gained in between is the step's height in the
     * picture. On level ground the trunk also goes up and down with every step, but gains nothing
     * from one slowest moment to the next, so walking is not taken for stairs. Seen from the side a
     * step also has to be steep for how far it goes along, as for the feet.
     *
     * The frames are screened again for this, by the trunk alone: a frame in which the legs were
     * plainly drawn wrong is no use for the feet, but its trunk is as good as any.
     */
    function trunkSteps() {
      const none = { up: null, down: null };
      const tc = I.setup(input, Object.assign({}, opts, { seated: true }));
      if (tc.ok === false) return none;
      const { fs, n, T, hipX, hipY, shX, shY } = tc;
      // The body's size at each moment, from the trunk's own length (the leg is the usual number of trunks long).
      const perTrunk = S / median(Array.from(c.torso).filter(isNum)), trunkLen = movingAverage(tc.torso, Math.round(0.5 * fs));
      const size = (i) => { const q = trunkLen[clamp(Math.round(i), 0, n - 1)]; return isNum(q) && q > 1 ? perTrunk * q : S; };
      const rawY = Float64Array.from({ length: n }, (_, i) => (tc.ok[i] ? -(hipY[i] + shY[i]) / 2 : NaN)), rawX = Float64Array.from({ length: n }, (_, i) => (tc.ok[i] ? (hipX[i] + shX[i]) / 2 : NaN));     // upward is positive
      // Where the trunk jumps from one frame to the next further than a body can move, the pose
      // model has let go of the walker and caught hold of something else (it happens as a walker
      // leaves the picture). The frames either side are not joined up across the jump.
      const ok = Uint8Array.from(tc.ok);
      for (let i = 1; i < n; i++) if (tc.ok[i] && tc.ok[i - 1] && Math.hypot(rawX[i] - rawX[i - 1], rawY[i] - rawY[i - 1]) / size(i) > 3.5 / fs + 0.03) for (let k = i - 2; k <= i + 1; k++) if (k >= 0 && k < n) ok[k] = 0;
      // A stretch of only a few frames between two breaks is not followed either.
      for (const [a, b] of runs(ok, 1)) if (b - a + 1 < Math.round(0.4 * fs)) for (let k = a; k <= b; k++) ok[k] = 0;
      for (let i = 0; i < n; i++) if (!ok[i]) { rawY[i] = NaN; rawX[i] = NaN; }
      if (!rawY.some(isNum)) return none;

      /** The steps, with the trunk's path smoothed over about twice `sec` seconds. */
      const read = (sec) => {
        const out = { up: null, down: null };
        const w = Math.max(1, Math.round(sec * fs));
        const smooth = (y) => { const o = movingAverage(movingAverage(y, w), w); for (let i = 0; i < n; i++) if (!ok[i]) o[i] = NaN; return o; };
        const cy = smooth(rawY), cx = smooth(rawX);
        const v = new Float64Array(n).fill(NaN);
        for (let i = 1; i < n - 1; i++) if (ok[i - 1] && ok[i] && ok[i + 1]) v[i] = (cy[i + 1] - cy[i - 1]) * fs / 2 / size(i);          // leg lengths a second
        for (const way of [1, -1]) {
          const y = Array.from(v, (q) => (isNum(q) ? way * q : -9));          // where the walker was not followed, nothing is rising
          const fast = percentile(y.filter((q) => q > 0.05), 0.9);
          if (!isNum(fast)) continue;
          const peaks = findPeaks(y, Math.max(2, Math.round(0.3 * fs)), Math.max(0.06, 0.25 * fast)).filter((p) => p.v > Math.max(0.1, 0.3 * fast));
          // The slowest moment on either side of each peak: between two peaks that follow closely it
          // is shared; otherwise it is where the rising has all but stopped.
          const stop = (p, dir) => { let i = p.i; const most = Math.round(1.5 * fs); for (let k = 0; k < most && i + dir > 0 && i + dir < n - 1 && y[i + dir] > -1 && y[i] > 0.12 * p.v; k++) i += dir; return i; };
          const lowestBetween = (a, b) => { let m = a.i; for (let i = a.i; i <= b.i; i++) if (y[i] < y[m]) m = i; return m; };
          const cand = [];
          for (let k = 0; k < peaks.length; k++) {
            const p = peaks[k], prev = peaks[k - 1], next = peaks[k + 1];
            const a = prev && p.i - prev.i < 3 * fs && y[lowestBetween(prev, p)] > -1 ? lowestBetween(prev, p) : stop(p, -1);
            const b = next && next.i - p.i < 3 * fs && y[lowestBetween(p, next)] > -1 ? lowestBetween(p, next) : stop(p, 1);
            if (!isNum(cy[a]) || !isNum(cy[b])) continue;
            const sz = size(p.i), rise = way * (cy[b] - cy[a]) / sz, along = Math.abs(cx[b] - cx[a]) / sz;
            cand.push({ i: refine(y, p.i), a, b, rise, along });
          }
          let steps = cand.filter((q) => q.rise >= TRUNK_STEP && (view !== 'side' || q.rise >= STEEP * q.along));
          if (!steps.length) continue;
          // A rise much smaller than the ones next to it is a step half seen (the walker came into
          // the picture, or left it, part-way); one about twice their size is two steps taken as one.
          // (Next to it, because from the foot of the stairs a step looks bigger the nearer it is.)
          const beside = (k) => { const q = []; for (let j = Math.max(0, k - 2); j <= Math.min(steps.length - 1, k + 2); j++) if (j !== k) q.push(steps[j].rise); return q.length ? median(q) : steps[k].rise; };
          steps = steps.filter((q, k) => q.rise >= 0.55 * beside(k));
          steps.forEach((q, k) => { q.n = Math.max(1, Math.round(q.rise / beside(k))); });
          // Flights: steps that follow one another without a long wait. One rise alone is not a flight.
          const gaps = []; for (let k = 1; k < steps.length; k++) gaps.push((steps[k].i - steps[k - 1].i) / fs);
          const wait = Math.max(3, 2.5 * (gaps.length ? median(gaps) : 1));
          let fl = [];
          for (const q of steps) { const last = fl[fl.length - 1]; if (last && (q.i - last[last.length - 1].i) / fs <= wait) last.push(q); else fl.push([q]); }
          fl = fl.filter((f) => f.length >= 2);
          if (!fl.length) continue;
          steps = fl.flat();
          // The pace: steps gained from the middle of a flight's first step to the middle of its last.
          let count = 0, gained = 0, time = 0;
          for (const f of fl) { let m = 0; for (const q of f) m += q.n; count += m; gained += m - (f[0].n + f[f.length - 1].n) / 2; time += (f[f.length - 1].i - f[0].i) / fs; }
          out[way > 0 ? 'up' : 'down'] = {
            steps: count, flights: fl.length, pace: time > 0 ? round(60 * gained / time, 1) : null, stepLL: round(median(steps.map((q) => q.rise / q.n)), 3), merged: steps.some((q) => q.n > 1),
            times: steps.map((q) => round(T(q.i), 3)), t0: round(T(steps[0].a), 3), t1: round(T(steps[steps.length - 1].b), 3),
            spans: fl.map((f) => ({ t0: T(f[0].a), t1: T(f[f.length - 1].b), dir: Math.sign(cx[f[f.length - 1].b] - cx[f[0].a]) || 1 })),
            each: steps.map((q) => ({ t: round(T(q.i), 3), rise: round(q.rise, 3), n: q.n })),
          };
        }
        return { out, cy };
      };
      let got = read(0.2);
      // A quick walker's steps run together when smoothed this much: where two were taken as one, look again more closely.
      if (['up', 'down'].some((k) => got.out[k] && got.out[k].merged)) {
        const fine = read(0.1);
        for (const k of ['up', 'down']) if (got.out[k] && got.out[k].merged && fine.out[k] && !fine.out[k].merged && fine.out[k].steps >= got.out[k].steps) got.out[k] = fine.out[k];
      }
      // The height of the trunk through the recording, for a chart: in leg lengths above where it was lowest, about ten points a second.
      const cy = got.cy, seen = Array.from(cy).filter(isNum);
      if (seen.length) {
        const lowest = Math.min(...seen), stepN = Math.max(1, Math.round(fs / 10)), tr = { t: [], h: [] };
        for (let i = 0; i < n; i += stepN) if (isNum(cy[i])) { tr.t.push(round(T(i), 2)); tr.h.push(round((cy[i] - lowest) / S, 3)); }
        result.traces.trunk = tr;
      }
      return got.out;
    }
    const trunk = trunkSteps();

    /* ---------------------------------------------------------- the steps themselves */

    /** Number the steps of one flight from the heights the feet came to rest at. */
    /* Seen along the stairs, a step looks bigger the nearer it is to the camera: between the top of
       a flight and the bottom it can double. How big one step looks is, by the geometry of the
       picture, a straight-line function of how high in the picture it is. That line is fitted to
       the landings that follow each other (each is one step beyond the last, whichever way the feet
       take the stairs), so that every rise can be counted against a step at its own height.
       Returns a function of the height in the picture, or null when there are too few landings to tell. */
    function stepSizeAlong(L, above) {
      const pts = [];
      for (let i = 1; i < L.length; i++) {
        if (L[i].side === L[i - 1].side) continue;
        const g = above(L[i - 1], L[i]);
        if (g > 0.8 * STEP_MIN) pts.push([(L[i - 1].y + L[i].y) / 2, g]);
      }
      if (pts.length < 4) return null;
      const ys = pts.map((p) => p[0]), span = Math.max(...ys) - Math.min(...ys);
      if (!(span > 0)) return null;
      // The slope is the middle one of the slopes between pairs of landings, so that one misread landing does not tilt the line.
      const slopes = [];
      for (let i = 0; i < pts.length; i++) for (let j = i + 1; j < pts.length; j++) if (Math.abs(pts[j][0] - pts[i][0]) > 0.15 * span) slopes.push((pts[j][1] - pts[i][1]) / (pts[j][0] - pts[i][0]));
      if (slopes.length < 3) return null;
      const b = median(slopes), a = median(pts.map((p) => p[1] - b * p[0])), mid = median(pts.map((p) => p[1]));
      return (y) => clamp(a + b * y, 0.4 * mid, 2.5 * mid);
    }
    /* Seen from the side, the two feet are not the same distance from the camera. The far one is
       drawn a little smaller, and so sits nearer the camera's eye level than the near foot beside
       it: on the lower steps, which are below the camera, it looks higher than it stands. With the
       feet a hand's width apart and the camera a few metres away that is a quarter of a step or
       more, enough to take two feet on one step for feet on two.
       How much higher is read where the two feet certainly stood on one level: side by side before
       the first step of the flight, or after its last. From there it shrinks in a straight line
       to nothing at eye level, which is taken to be the middle row of the picture.
       unit: about the size of the rises in this flight, to tell a foot that looks higher from a
       foot that stands higher. Returns, for a place where a foot rested, how many leg lengths higher
       it looks than the other foot would on the same level (null when it cannot be told), and
       notes on the flight how far apart in height its two feet looked before the first step. */
    function farFootLift(fl, unit) {
      const L = fl.list, H = input.height || 0, eye = H / 2, pairs = [];
      const first = (s) => L.find((ct) => ct.side === s);
      const last = (s) => { for (let i = L.length - 1; i >= 0; i--) if (L[i].side === s) return L[i]; return null; };
      const fa = first('L'), fb = first('R'), la = last('L'), lb = last('R');
      if (fa && fb && fa.prev && fb.prev) pairs.push({ l: fa.prev, r: fb.prev, start: true });
      if (la && lb) pairs.push({ l: la, r: lb, start: false });
      let best = null;
      fl.startGap = null;
      for (const p of pairs) {
        p.sz = (p.l.sz + p.r.sz) / 2; p.y = (p.l.y + p.r.y) / 2;
        p.d = (p.r.y - p.l.y) / p.sz;                          // + = the left foot looks higher than the right
        p.ok = Math.abs(p.d) < 0.4 * unit;
        if (p.start) fl.startGap = Math.abs(p.d);
        if (p.ok && Math.abs(p.y - eye) > 0.15 * H && (!best || Math.abs(p.y - eye) > Math.abs(best.y - eye))) best = p;
      }
      if (!best) return null;
      const k = clamp(best.d * best.sz / (best.y - eye), -0.25, 0.25);       // lift for each pixel below eye level
      fl.lift = round(k, 3);
      return (ct) => (ct.side === 'L' ? k * (ct.y - eye) / ct.sz : 0);
    }
    function levels(fl) {
      const L = fl.list, w = fl.way, mineOf = (ct) => ct.prev.flight === fl;
      const above = (a, b) => w * (a.y - b.y) / ((a.sz + b.sz) / 2);              // how many leg lengths higher up the stairs b is than a
      const local = view === 'side' ? null : stepSizeAlong(L, above);
      // From the side: how far each foot rose from its own last place, the usual size of that, and
      // the height of one foot above the other with the far foot put back where a near foot would be seen.
      // (The first and the last landing of a flight are left out of "usual" where there are others: those two can be single steps.)
      const rises = L.map((ct) => Math.abs(ct.rise)), M = median(rises.length >= 4 ? rises.slice(1, -1) : rises);
      const lift = view === 'side' ? farFootLift(fl, M) : null;
      const beyond = lift ? (a, b) => above(a, b) - w * (lift(b) - lift(a)) : above;
      // A first idea of one step's size: how far apart landings that follow each other are, on
      // average. The height of a step entered on the page is not used to count: a wrong entry must
      // not change what was seen (the two are compared further down).
      const gaps = [Math.abs(L[0].rise)];
      for (let i = 1; i < L.length; i++) { const g = above(L[i - 1], L[i]); if (g > 0.8 * STEP_MIN) gaps.push(g); }
      let one = mean(gaps);
      if (view === 'side') {
        // From the side that average cannot be trusted: where both feet come to every step, the far
        // foot can look a good part of a step higher than the near one beside it, and would be
        // counted as a step of its own. How far each foot rose from its own last place does not
        // suffer from that, so the size of a step is taken from those rises.
        // The usual rise M is either one step (both feet come to every step) or two (the feet alternate).
        const n = L.length;
        // Feet that alternate take a single step first and a single step last, and two at a time
        // between. Where both are seen that settles it: it does not rest on comparing one foot with the other.
        const ends = [rises[0], rises[n - 1]].filter((r) => r > 0.3 * M && r < 0.75 * M).length;
        if (ends === 2 && n >= 4) { one = M / 2; fl.how = 'ends'; }
        else if (M > TALLEST_STEP) { one = M / 2; fl.how = 'tall'; }           // taller than any stair
        else if (M / 2 < LOWEST_STEP) { one = M; fl.how = 'low'; }             // half of it would be lower than any stair
        else {
          // Either is possible. Feet that come to the same step land beside the other foot and a
          // whole rise beyond it, turn about; feet that alternate always land half a rise beyond.
          const g = [], turn = [];
          for (let i = 1; i < n; i++) if (L[i].side !== L[i - 1].side) g.push(beyond(L[i - 1], L[i]) / M);
          for (let i = 1; i < g.length; i++) turn.push(Math.abs(g[i] - g[i - 1]));
          const T = turn.length >= 2 ? median(turn) : null;
          const two = T !== null && T <= 0.3 ? true : T !== null && T >= 0.5 ? false : ends >= 1 && T !== null ? T < 0.4 : false;
          one = two ? M / 2 : M;
          fl.how = 'turns'; fl.turn = T === null ? null : round(T, 2);
        }
      }
      for (let pass = 0; pass < 3; pass++) {
        // Each foot is numbered by how far it rose from its own last place: from the side the far
        // foot stands a little higher in the picture than the near one on the same step, so a foot
        // is measured against itself and not against the other. From the side the size counted
        // with follows the last steps taken; from the foot of the stairs it is the size of a step
        // at the height in the picture where the foot rose.
        let near = one;
        // One place of a foot read a little too high makes the rise to it too big and the rise
        // from it too small by as much. So what a rise came to above or below a whole number of
        // steps is carried, half of it, to the same foot's next rise.
        const over = { L: 0, R: 0 };
        for (const ct of L) {
          const size = local ? local((ct.prev.y + ct.y) / 2) : near;
          const ratio = Math.abs(ct.rise) / size, kept = ratio + CARRY * over[ct.side];
          ct.gain = Math.max(0, Math.round(kept)); ct.level = (mineOf(ct) ? ct.prev.level : 0) + ct.gain;
          over[ct.side] = kept - ct.gain;
          // (A rise that fell between two counts says little about the size of a step, and is not followed.)
          if (ct.gain >= 1 && Math.abs(ratio - ct.gain) < 0.3) near = 0.6 * near + 0.4 * Math.abs(ct.rise) / ct.gain;
          ct.near = local ? size : near;
        }
        // Both feet are taken to start from the same level. If the landings say otherwise (the
        // video began with the walker already on the stairs), the second foot's numbers are shifted.
        const first = L[0].side, shift = [];
        for (let i = 1; i < L.length; i++) {
          const a = L[i - 1], b = L[i];
          if (a.side === b.side) continue;
          const seen = beyond(a, b) / (a.near || one), counted = b.level - a.level;
          shift.push(b.side === first ? counted - seen : seen - counted);     // how many steps the other foot's numbers are too low
        }
        // That is the unusual case, and the far foot looking higher than it stands must not be
        // taken for it. Where the feet were seen side by side before the first step, the numbers
        // are shifted only if the landings say so plainly (which also puts right a first rise
        // that was counted a step short).
        fl.together = view === 'side' && fl.startGap !== null && fl.startGap !== undefined ? fl.startGap < 0.75 * one : null;
        const lean = shift.length ? median(shift) : 0;
        const by = fl.together === true && Math.abs(lean) < 0.75 ? 0 : Math.round(lean);
        if (by) for (const ct of L) if (ct.side !== first) ct.level += by;
        // The size of one step, for the next pass: the middle one of what the landings say, so
        // that a landing counted wrongly cannot pull the size toward its own mistake.
        const sizes = L.filter((ct) => ct.gain >= 1).map((ct) => Math.abs(ct.rise) / ct.gain);
        if (sizes.length) one = median(sizes);
      }
      let top = 0;
      for (const ct of L) { ct.adv = ct.level > top; if (ct.adv) top = ct.level; }
      fl.top = top;
      fl.one = one;                                                              // one step, in leg lengths
      const adv = L.filter((ct) => ct.adv);
      fl.adv = adv;
      // Both feet on a step, or one? Looked at for every step but the last, where the feet come together anyway.
      let shared = 0;
      for (let k = 0; k + 1 < adv.length; k++) if (L.some((ct) => !ct.adv && ct.side !== adv[k].side && ct.level === adv[k].level && ct.t0 > adv[k].t0 && ct.t0 < adv[k + 1].t0)) shared++;
      fl.shared = shared; fl.between = Math.max(0, adv.length - 1);
      fl.pattern = fl.between < 1 ? null : shared >= 0.7 * fl.between ? 'stepTo' : shared <= 0.3 * fl.between ? 'alternate' : 'mixed';
      // How many steps each landing took its own foot. Feet that alternate go two steps at a time,
      // except the first step onto the stairs and the last one, which brings the feet together.
      // Those two are not like the others, so swing time and the joint curves leave them out.
      const usual = fl.pattern === 'alternate' ? 2 : fl.pattern === 'stepTo' ? 1 : 0;
      for (const ct of L) ct.usual = !usual || ct.gain === usual;
    }
    for (const fl of flights) levels(fl);
    // Low steps are hard to count: the feet are followed to within a few hundredths of the leg's
    // length, and from the side the far foot can look that much again higher than it stands.
    {
      const lowest = view === 'side' && flights.length ? Math.min(...flights.map((fl) => fl.one)) : Infinity;
      if (lowest < LOW_STEPS) flag('warn', 'low_steps', 'The steps are low for how exactly the feet can be followed in this video (one step is about ' + Math.round(100 * lowest) + '% of the leg’s length), so the step count and the stepping pattern can be off by a step. Check them against the video.');
    }
    if (opts.debug) result.traces.flights = flights.map((fl) => ({ way: fl.way, one: round(fl.one, 3), top: fl.top, pattern: fl.pattern, how: fl.how || null, turn: fl.turn === undefined ? null : fl.turn, lift: fl.lift === undefined ? null : fl.lift, together: fl.together === undefined ? null : fl.together, list: fl.list.map((ct) => ({ side: ct.side, t0: round(ct.t0, 2), t1: round(ct.t1, 2), y: round(ct.y, 1), x: round(ct.x, 1), rise: round(ct.rise, 3), level: ct.level, adv: ct.adv, gain: ct.gain, usual: ct.usual })) }));

    /* ---------------------------------------------------------- one direction, all its flights together */

    const sgnAngle = (ux, uy, vx, vy) => Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy) * DEG;
    const idx = (t) => (t - d.t0) * fs;
    const at = (sig, t) => sampleAt(sig, idx(t));

    function measure(way) {
      const mine = flights.filter((fl) => fl.way === way && fl.list.length >= 2);
      if (!mine.length) return null;
      // Averages are taken over the ordinary steps of a flight. Where the feet alternate, the first
      // step onto the stairs and the last, which brings the feet together, are shorter moves than
      // the rest and are timed a little differently; they are used only if there is nothing else.
      const pools = () => ({ L: [], R: [] });
      const stepT = pools(), stance = pools(), swing = pools(), cycles = pools(), spare = { stepT: pools(), stance: pools(), swing: pools(), cycles: pools() };
      let climbed = 0, advTime = 0, advSteps = 0, landings = 0, landTime = 0, both = 0, window = 0, shared = 0, between = 0;
      const leads = { L: 0, R: 0 };
      for (const fl of mine) {
        const L = fl.list, when = (ct) => ct.half;
        climbed += fl.top;
        // Pace and cadence are counted between the moments the feet were half-way to their steps:
        // those are seen directly, and more exactly than the landings.
        if (fl.adv.length >= 2) { advSteps += fl.adv[fl.adv.length - 1].level - fl.adv[0].level; advTime += when(fl.adv[fl.adv.length - 1]) - when(fl.adv[0]); }
        landings += L.length - 1; landTime += when(L[L.length - 1]) - when(L[0]);
        shared += fl.shared; between += fl.between;
        for (const ct of fl.adv) leads[ct.side]++;
        for (let i = 0; i < L.length; i++) {
          const ct = L[i];
          // Step time: from the other foot's landing to this one.
          // (Two landings that come out in the wrong order were not followed well enough to time: they are left out.)
          if (i && L[i - 1].side !== ct.side && ct.t0 - L[i - 1].t0 > 0.05) (ct.usual && L[i - 1].usual ? stepT : spare.stepT)[ct.side].push(ct.t0 - L[i - 1].t0);
          // Time on the step counts when the foot goes on to another step of the same flight.
          if (ct.next && ct.next.flight === fl) {
            (ct.usual ? stance : spare.stance)[ct.side].push(ct.t1 - ct.t0);
            (ct.next.usual ? cycles : spare.cycles)[ct.side].push({ t0: ct.t0, t1: ct.next.t0, off: ct.t1 });
          }
          const air = ct.t0 - ct.prev.t1;
          if (air > 0.08 && air < 3) (ct.usual ? swing : spare.swing)[ct.side].push(air);
        }
        // Both feet down, as a share of the flight.
        const w0 = L[0].t0, w1 = L[L.length - 1].t0;
        const spans = (s) => feet[s].filter((ct) => ct.t1 > w0 && ct.t0 < w1).map((ct) => [Math.max(w0, ct.t0), Math.min(w1, ct.t1)]);
        for (const a of spans('L')) for (const b of spans('R')) both += Math.max(0, Math.min(a[1], b[1]) - Math.max(a[0], b[0]));
        window += w1 - w0;
      }
      for (const s of ['L', 'R']) {
        if (!stepT[s].length) stepT[s] = spare.stepT[s];
        if (!stance[s].length) stance[s] = spare.stance[s];
        if (!swing[s].length) swing[s] = spare.swing[s];
        if (!cycles[s].length) cycles[s] = spare.cycles[s];
      }
      const stat = (o) => ({ L: round(mean(o.L), 3), R: round(mean(o.R), 3) });
      const pattern = between < 1 ? null : shared >= 0.7 * between ? 'stepTo' : shared <= 0.3 * between ? 'alternate' : 'mixed';
      const out = {
        way: way > 0 ? 'up' : 'down',
        flights: mine.length,
        steps: climbed,                                                       // steps gone up or down, all flights together
        pace: advTime > 0 ? round(60 * advSteps / advTime, 1) : null,          // steps a minute
        cadence: landTime > 0 ? round(60 * landings / landTime, 1) : null,     // foot landings a minute
        pattern, lead: pattern === 'stepTo' ? (leads.L > leads.R ? 'L' : 'R') : null,
        stepTime: stat(stepT), stanceTime: stat(stance), swingTime: stat(swing),
        doubleSupportPct: window > 0 ? round(100 * both / window, 1) : null,
        placements: { L: stance.L.length, R: stance.R.length },
        stepLL: round(median(mine.map((fl) => fl.one)), 3),
        t0: round(mine[0].list[0].t0, 3), t1: round(mine[mine.length - 1].list[mine[mine.length - 1].list.length - 1].t0, 3),
      };
      out.speedMps = stepM && out.pace ? round(out.pace * stepM / 60, 3) : null; // how fast the body rises or sinks
      const fewest = Math.min(stance.L.length, stance.R.length), word = out.way === 'up' ? 'going up' : 'coming down';
      if (fewest < 1) flag('bad', 'few_steps_' + out.way, 'Too few steps were seen ' + word + ' to time both feet. Use a longer flight, or record several passes.');
      else if (fewest < 3) flag('warn', 'few_steps_' + out.way, 'The averages ' + word + ' rest on ' + stance.L.length + ' left and ' + stance.R.length + ' right foot placements. Three or more for each foot gives steadier numbers: use a longer flight, or record several passes.');
      return { out, mine, cycles };
    }

    /* ---------------------------------------------------------- report */

    const found = { up: measure(1), down: measure(-1) };

    /* Which reading to give, each way: the feet's, or the trunk's alone.
       The feet give everything (each leg's timing, the stepping pattern, the joint angles), but
       only if the legs were followed. They were not if neither leg was in clear view (a railing
       between the camera and the walker does that: the pose model then puts both legs on one, or
       along a bar), if the feet and the trunk count different numbers of steps, or if the feet's
       timings do not hold together. Then the steps and the pace are given from the trunk, and
       nothing is claimed for either leg. */
    const seenLeg = quality.legVisibility || { L: 1, R: 1 }, hidden = Math.max(seenLeg.L, seenLeg.R) < LEG_SEEN;
    const sound = (o) => o.t1 > o.t0 && ['L', 'R'].every((sd) => ![o.stepTime[sd], o.stanceTime[sd], o.swingTime[sd]].some((q) => isNum(q) && q <= 0.05));
    const use = { up: null, down: null }, why = [];
    for (const w of ['up', 'down']) {
      const F = found[w] ? found[w].out : null, K = trunk[w], word = w === 'up' ? 'going up' : 'coming down';
      if (!K) {
        // The feet seemed to take steps, but the trunk gained no height: that was not a flight of stairs
        // (a walk straight toward the camera looks like it to the feet), or the legs were not followed.
        if (F && !hidden && sound(F) && !trunkSeen(F.t0, F.t1)) use[w] = 'feet';
        continue;
      }
      const apart = F ? Math.abs(F.steps - K.steps) : 0;
      // Do the feet keep the trunk's time? A leg that the pose model lost for part of a flight (it
      // drew it on top of the other leg) leaves landings out or puts them in the wrong place: the
      // feet's pace then drifts from the trunk's, a foot is followed onto fewer steps than the
      // flight has for it, or the landings come neither once nor twice for each step.
      let odd = null;
      if (F && !hidden && sound(F) && apart < 2) {
        const fewest = Math.min(F.placements.L, F.placements.R), perStep = isNum(F.cadence) && K.pace > 0 ? F.cadence / K.pace : null;
        if (isNum(F.pace) && isNum(K.pace) && Math.abs(F.pace - K.pace) > 0.12 * K.pace) odd = 'by the feet the pace ' + word + ' was ' + Math.round(F.pace) + ' steps a minute, by the trunk ' + Math.round(K.pace);
        else if (F.pattern === 'alternate' && K.steps >= 6 && fewest < Math.floor(K.steps / 2) - K.flights) odd = 'one foot was followed onto too few of the steps ' + word;
        else if (F.pattern === 'stepTo' && K.steps >= 4 && fewest < K.steps - 2 * K.flights) odd = 'one foot was followed onto too few of the steps ' + word;
        else if (perStep !== null && ((F.pattern === 'alternate' && Math.abs(perStep - 1) > 0.2) || (F.pattern === 'stepTo' && Math.abs(perStep - 2) > 0.3))) odd = 'the feet’s landings ' + word + ' do not fit the steps the trunk took';
      }
      if (!F || hidden || !sound(F) || apart >= 2 || odd) {
        use[w] = 'trunk';
        if (!hidden) why.push(F && apart >= 2 ? 'by the feet ' + F.steps + ' steps were counted ' + word + ', but the trunk ' + (w === 'up' ? 'rose ' : 'sank ') + K.steps + ' times' : odd || 'the feet were not followed from one step to the next ' + word);
      } else {
        use[w] = 'feet';
        F.stepsByFeet = F.steps;
        if (apart === 1) {
          // One apart: the trunk's count is the one given (in this tool's checks it was the one that held), and the page says so.
          flag('warn', 'count_differs', 'The feet were followed onto ' + F.steps + ' steps ' + word + ', but the trunk ' + (w === 'up' ? 'rose ' : 'sank ') + K.steps + ' times. ' + K.steps + ' is given as the number of steps: check it against the video. The timing of one step may be off.');
          F.steps = K.steps;
        }
      }
    }
    /** Was the trunk followed for most of the time from t0 to t1? (Only then does its staying level mean anything.) */
    function trunkSeen(t0, t1) { const tr = result.traces.trunk; if (!tr || !(t1 > t0)) return false; let k = 0; for (const t of tr.t) if (t >= t0 && t <= t1) k++; return k >= 0.7 * 10 * (t1 - t0); }
    const byTrunk = ['up', 'down'].filter((w) => use[w] === 'trunk'), byFeet = ['up', 'down'].filter((w) => use[w] === 'feet');
    for (const w of ['up', 'down']) if (use[w] !== 'feet') { found[w] = null; quality.flags = quality.flags.filter((f) => f.code !== 'few_steps_' + w); }
    if (!byFeet.length) quality.flags = quality.flags.filter((f) => !['coarse_landings', 'shaky_feet', 'low_steps', 'swaps'].includes(f.code));
    if (!byTrunk.length && !byFeet.length) {
      flag('bad', 'no_steps', 'No steps up or down were found. Check that the camera stands still, that the feet stay in view for the whole flight, and that Stairs is the right choice for this video.'
        + (hidden ? ' Neither leg was in clear view: if something stands between the camera and the legs, such as a railing, film from where nothing does.' : ''));
      result.footfalls = null;
      return result;
    }
    if (byTrunk.length) {
      const both = byTrunk.length === 2 || !byFeet.length, which = both ? '' : byTrunk[0] === 'up' ? ' going up' : ' coming down';
      flag('warn', 'legs_unsure', (hidden
        ? 'Neither leg was in clear view in this video: something stands between the camera and the legs for much of it (a railing does that), and the skeleton’s legs do not stay on the patient’s legs.'
        : 'The legs were not followed well enough' + which + ' to time each foot (' + why.join('; ') + ').')
        + ' The number of steps and the pace' + which + ' are read from the way the trunk rises and sinks, which the video shows well. Nothing is given for either leg' + (both ? '' : which) + ': the stepping pattern, how long each foot stands on a step, and knee and hip bend need the legs.'
        + (hidden ? ' Film from where nothing stands between the camera and the legs, or from the foot of the stairs.' : ' Check that the skeleton sits on the patient in the replay, and film closer, in better light, or from the other side.'));
    }
    /** What is given for one way when only the trunk could be read. */
    const fromTrunk = (w) => {
      const K = trunk[w], leanV = [];
      if (view === 'side') for (const sp of K.spans) for (let i = Math.max(0, Math.round(idx(sp.t0))); i <= Math.min(n - 1, Math.round(idx(sp.t1))); i++) if (ok[i]) leanV.push(sp.dir * Math.atan2(shX[i] - hipX[i], hipY[i] - shY[i]) * DEG);
      const nobody = () => ({ L: null, R: null });
      return {
        way: w, source: 'trunk', flights: K.flights, steps: K.steps, stepsByFeet: null, pace: K.pace, cadence: null, pattern: null, lead: null,
        stepTime: nobody(), stanceTime: nobody(), swingTime: nobody(), doubleSupportPct: null, placements: { L: 0, R: 0 },
        stepLL: K.stepLL, t0: K.t0, t1: K.t1, speedMps: stepM && K.pace ? round(K.pace * stepM / 60, 3) : null,
        facing: view === 'side' ? K.spans[0].dir : null, farLeg: null, knee: null, hip: null, balance: null,
        trunkLeanForward: leanV.length ? round(mean(leanV), 1) : null, trunkLeanRange: leanV.length ? round(percentile(leanV, 0.95) - percentile(leanV, 0.05), 1) : null,
      };
    };
    // Contacts for the timeline and for the bar under each foot in the replay.
    if (!byFeet.length) { result.footfalls = null; quality.steps = { up: use.up ? trunk.up.steps : 0, down: use.down ? trunk.down.steps : 0 }; }
    else {
      const used = flights.filter((fl) => fl.list.length >= 2 && use[fl.way > 0 ? 'up' : 'down'] === 'feet');
      const windows = used.map((fl) => ({ t0: Math.max(T(0), fl.list[0].t0 - 0.6), t1: fl.list[fl.list.length - 1].t0 + 0.8, way: fl.way }));
      const bars = (s) => feet[s].filter((ct) => windows.some((w) => ct.t1 > w.t0 && ct.t0 < w.t1)).map((ct) => { const w = windows.find((v) => ct.t1 > v.t0 && ct.t0 < v.t1); return { t0: round(Math.max(ct.t0, w.t0), 3), t1: round(Math.min(ct.t1, w.t1), 3) }; });
      result.footfalls = {
        passes: windows.map((w) => ({ t0: round(w.t0, 3), t1: round(w.t1, 3), dir: 1, way: w.way > 0 ? 'up' : 'down' })),
        L: bars('L'), R: bars('R'),
        hs: { L: feet.L.filter((ct) => ct.flight).map((ct) => round(ct.t0, 3)), R: feet.R.filter((ct) => ct.flight).map((ct) => round(ct.t0, 3)) },
      };
      result.events = { L: { fc: feet.L.map((ct) => ct.t0), fo: feet.L.map((ct) => ct.t1) }, R: { fc: feet.R.map((ct) => ct.t0), fo: feet.R.map((ct) => ct.t1) } };
      quality.steps = { up: use.up === 'feet' ? found.up.out.steps : use.up ? trunk.up.steps : 0, down: use.down === 'feet' ? found.down.out.steps : use.down ? trunk.down.steps : 0 };
    }

    if (byFeet.length) { if (view === 'side') stairsSide(); else stairsFront(); }
    for (const w of ['up', 'down']) {
      result.stairs[w] = use[w] === 'feet' ? Object.assign(found[w].out, { source: 'feet' }) : use[w] === 'trunk' ? fromTrunk(w) : null;
      // Each rise of the trunk, whichever reading was given: when it was quickest, and how long after the one before.
      if (result.stairs[w] && trunk[w]) Object.assign(result.stairs[w], { trunkSteps: trunk[w].steps, trunkPace: trunk[w].pace, rises: trunk[w].times });
    }

    // Real sizes. Lengths are scaled by the patient's height, as on level ground. The height of a
    // step, when entered, gives a second reading of the leg's length (the step in the picture is a
    // known length): the two are compared, and the step is used alone where no height was entered.
    {
      const ones = flights.filter((fl) => fl.list.length >= 2 && use[fl.way > 0 ? 'up' : 'down'] === 'feet').map((fl) => fl.one).concat(byTrunk.map((w) => trunk[w].stepLL));
      const one = ones.length ? median(ones) : null;
      if (view === 'side' && one) { result.stairs.step.px = round(one * S, 1); if (legByHeight) result.stairs.step.seenCm = round(100 * one * legByHeight, 0); }
      const legByStep = stepM && one && view === 'side' ? stepM / one : null;
      const legM = legByHeight || legByStep;
      Object.assign(result.scale, { source: legByHeight ? 'height' : legByStep ? 'step' : null, legM: legM ? round(legM, 3) : null, legByStep: legByStep ? round(legByStep, 3) : null });
      if (legByStep && legByHeight) {
        const off = legByStep / legByHeight - 1;
        result.scale.disagreePct = round(100 * off, 0);
        if (Math.abs(off) > 0.2) flag('warn', 'scale', 'By the step height entered, the patient’s leg would measure about ' + Math.round(100 * legByStep) + ' cm from hip to ankle, but the height entered suggests about ' + Math.round(100 * legByHeight) + ' cm. Check the step height and the patient’s height, and that the camera is level.');
      }
      if (view === 'side' && one) {
        // How deep a step is: how far along the stairs a foot moves for each step it climbs,
        // against the height of a step (or against the leg, where no step height was entered).
        const ratio = [];
        for (const fl of flights) if (use[fl.way > 0 ? 'up' : 'down'] === 'feet') for (const ct of fl.list) if (ct.gain >= 1 && Math.abs(ct.y - ct.prev.y) > 0) ratio.push(Math.abs(ct.x - ct.prev.x) / Math.abs(ct.y - ct.prev.y));
        const depth = ratio.length ? median(ratio) * (stepM || (legByHeight ? one * legByHeight : NaN)) : NaN;
        if (isNum(depth)) result.stairs.step.depthCm = round(100 * depth, 0);
      }
    }
    return result;

    /* ---------------------------------------------------------- side view: joint angles */
    function stairsSide() {
      const knee = {}, hip = {};
      for (const s of ['L', 'R']) {
        const J = LEG[s];
        // As on level ground: the angle is positive when the knee bends, whichever way the walker faces.
        knee[s] = each((i) => sgnAngle(X[J.knee][i] - X[J.hip][i], Y[J.knee][i] - Y[J.hip][i], X[J.ank][i] - X[J.knee][i], Y[J.ank][i] - Y[J.knee][i]));
        hip[s] = each((i) => -sgnAngle(hipX[i] - shX[i], hipY[i] - shY[i], X[J.knee][i] - X[J.hip][i], Y[J.knee][i] - Y[J.hip][i]));
      }
      const lean = each((i) => Math.atan2(shX[i] - hipX[i], hipY[i] - shY[i]) * DEG);
      for (const w of ['up', 'down']) {
        const f = found[w];
        if (!f) continue;
        // Which way the walker faces on this flight: by the nose and the toes, or failing that by the way they travel.
        const dirs = f.mine.map((fl) => {
          const a = Math.round(idx(fl.list[0].t0)), b = Math.round(idx(fl.list[fl.list.length - 1].t0)), v = [];
          for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) if (isNum(face[i])) v.push(face[i]);
          const m = v.length ? mean(v) : 0;
          return { fl, dir: Math.abs(m) > 0.04 ? Math.sign(m) : Math.sign(fl.list[fl.list.length - 1].x - fl.list[0].x) || 1 };
        });
        const dirOf = (t) => { const q = dirs.find((v) => t >= v.fl.list[0].t0 - 1e-6 && t <= v.fl.list[v.fl.list.length - 1].t0 + 1e-6); return q ? q.dir : dirs[0].dir; };
        const seen = new Set(dirs.map((v) => v.dir));
        const near = (dir) => (dir > 0 ? 'R' : 'L');
        const curve = (sig, s, sign, limits) => {
          const curves = [];
          // A camera at the side sees the nearer leg well. If the walker was filmed going this way
          // in both directions, each leg is measured from the flights where it was the nearer one.
          const usable = seen.size === 2 ? f.cycles[s].filter((cy) => near(dirOf(cy.t0)) === s) : f.cycles[s];
          for (const cy of usable) {
            const k0 = sign(dirOf(cy.t0)), cv = new Array(101);
            let good = true;
            for (let k = 0; k <= 100; k++) { cv[k] = k0 * at(sig, cy.t0 + (cy.t1 - cy.t0) * k / 100); if (!isNum(cv[k]) || cv[k] < limits[0] || cv[k] > limits[1]) good = false; }
            if (good) curves.push({ cv, off: 100 * (cy.off - cy.t0) / (cy.t1 - cy.t0) });
          }
          if (!curves.length) return null;
          const m = [], dev = [];
          for (let k = 0; k <= 100; k++) { const col = curves.map((q) => q.cv[k]); m.push(round(mean(col), 1)); dev.push(curves.length > 1 ? round(sd(col), 1) : 0); }
          const src = curves.length >= 3 ? [m] : curves.map((q) => q.cv);
          const avg = (fn) => round(mean(src.map(fn)), 1);
          return { mean: m, sd: dev, n: curves.length, range: avg((q) => Math.max(...q) - Math.min(...q)), peak: avg((q) => Math.max(...q)), min: avg((q) => Math.min(...q)), atLanding: avg((q) => q[0]), liftPct: round(mean(curves.map((q) => q.off)), 1) };
        };
        const leanV = [];
        for (const v of dirs) { const a = Math.round(idx(v.fl.list[0].t0)), b = Math.round(idx(v.fl.list[v.fl.list.length - 1].t0)); for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) if (isNum(lean[i])) leanV.push(v.dir * lean[i]); }
        const farLeg = seen.size === 2 ? null : OTHER[near([...seen][0])];
        Object.assign(f.out, {
          facing: seen.size === 2 ? 0 : [...seen][0],
          farLeg,
          knee: { L: curve(knee.L, 'L', (dir) => dir, [-25, 140]), R: curve(knee.R, 'R', (dir) => dir, [-25, 140]) },
          hip: { L: curve(hip.L, 'L', (dir) => dir, [-70, 120]), R: curve(hip.R, 'R', (dir) => dir, [-70, 120]) },
          trunkLeanForward: leanV.length ? round(mean(leanV), 1) : null,
          trunkLeanRange: leanV.length ? round(percentile(leanV, 0.95) - percentile(leanV, 0.05), 1) : null,
        });
      }
      const far = ['up', 'down'].map((w) => found[w] && found[w].out.farLeg).filter(Boolean);
      if (far.length) flag('info', 'far_leg', 'Knee and hip angles for the leg on the far side of the body are less exact. To measure both legs from their near side, film the same flight from the other side as well.');
      result.traces.debug = { knee, hip };
    }

    /* ---------------------------------------------------------- front or back view: lean, hips, knees */
    function stairsFront() {
      // +1 when the walker faces the camera (their left side is on the right of the picture).
      const faceCam = each((i) => Math.sign(X[LM.lHip][i] - X[LM.rHip][i]) || 1);
      const lean = each((i) => faceCam[i] * Math.atan2(shX[i] - hipX[i], hipY[i] - shY[i]) * DEG);                 // + = toward the walker's left
      const pelvis = each((i) => Math.atan2(Y[LM.lHip][i] - Y[LM.rHip][i], Math.abs(X[LM.lHip][i] - X[LM.rHip][i])) * DEG);     // + = left hip lower
      const shoulders = each((i) => Math.atan2(Y[LM.lSh][i] - Y[LM.rSh][i], Math.abs(X[LM.lSh][i] - X[LM.rSh][i])) * DEG);
      // How far the knee sits inside the line from hip to ankle, as an angle at the knee: + = toward the other leg.
      const kneeIn = {};
      for (const s of ['L', 'R']) {
        const J = LEG[s], o = LEG[OTHER[s]];
        kneeIn[s] = each((i) => (Math.sign(X[o.hip][i] - X[J.hip][i]) || 1) * sgnAngle(X[J.knee][i] - X[J.hip][i], Y[J.knee][i] - Y[J.hip][i], X[J.ank][i] - X[J.knee][i], Y[J.ank][i] - Y[J.knee][i]));
      }
      for (const w of ['up', 'down']) {
        const f = found[w];
        if (!f) continue;
        const inFlight = new Uint8Array(n);
        for (const fl of f.mine) { const a = Math.round(idx(fl.list[0].t0)), b = Math.round(idx(fl.list[fl.list.length - 1].t0)); for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) if (ok[i]) inFlight[i] = 1; }
        const pick = (sig) => { const a = []; for (let i = 0; i < n; i++) if (inFlight[i] && isNum(sig[i])) a.push(sig[i]); return a; };
        const masked = (sig) => { const o = new Float64Array(n).fill(NaN); for (let i = 0; i < n; i++) if (inFlight[i]) o[i] = sig[i]; return o; };
        // One sway per pair of landings, left then right: the rhythm to fit the side-to-side movement to.
        const period = f.out.cadence ? 120 / f.out.cadence : null;
        const sway = (sig) => {
          const vals = pick(sig);
          if (vals.length < 8) return null;
          if (period) { const r = cyclicRange(masked(sig), fs, period); if (isNum(r)) return r; }
          const sm = lowpass(Float64Array.from(vals), fs, 2);
          return percentile(Array.from(sm), 0.95) - percentile(Array.from(sm), 0.05);
        };
        // Each knee while its own foot is on a step and the other foot is in the air.
        const kneeBy = { L: [], R: [] };
        for (const s of ['L', 'R']) {
          for (const fl of f.mine) for (const ct of fl.list) {
            if (ct.side !== s) continue;
            const a = Math.ceil(ct.i0), b = Math.floor(ct.i1), v = [];
            for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) {
              if (!isNum(kneeIn[s][i])) continue;
              const t = T(i);
              if (feet[OTHER[s]].some((q) => t >= q.t0 && t <= q.t1)) continue;
              v.push(kneeIn[s][i]);
            }
            if (v.length >= 3) kneeBy[s].push(median(v));
          }
        }
        // Sideways distance between the feet where they come to rest, against the body's size at that moment.
        const widths = [];
        for (const fl of f.mine) for (let i = 1; i < fl.list.length; i++) if (fl.list[i].side !== fl.list[i - 1].side) widths.push(Math.abs(fl.list[i].ax - fl.list[i - 1].ax) / ((fl.list[i].sz + fl.list[i - 1].sz) / 2));
        const leanV = pick(lean), pelV = pick(pelvis);
        const facing = median(pick(faceCam)) >= 0 ? 'toward' : 'away';
        Object.assign(f.out, {
          facing,
          // Seen along the stairs, a foot is moving toward or away from the camera as it lands, and
          // that cannot be seen: the landing reads early. Step times hold (every landing reads early
          // alike); how long each foot is on its step and in the air is measured from the side.
          stanceTime: { L: null, R: null }, swingTime: { L: null, R: null }, doubleSupportPct: null,
          balance: {
            trunkLeanMean: leanV.length ? round(mean(leanV), 1) : null,             // + = toward the walker's left
            trunkSwayRange: round(sway(lean), 1),
            pelvicTiltMean: pelV.length ? round(mean(pelV), 1) : null,              // + = left hip lower
            pelvicTiltRange: round(sway(pelvis), 1),
            shoulderTiltRange: round(sway(shoulders), 1),
            stanceWidth: widths.length ? round(median(widths), 3) : null,           // in leg lengths
            stanceWidthCm: widths.length && legByHeight ? round(median(widths) * legByHeight * 100, 1) : null,
            kneeIn: { L: kneeBy.L.length ? round(mean(kneeBy.L), 1) : null, R: kneeBy.R.length ? round(mean(kneeBy.R), 1) : null },   // + = knee inside the hip-to-ankle line
            kneeInN: { L: kneeBy.L.length, R: kneeBy.R.length },
          },
        });
      }
      // Sway trace for plotting, thinned to about 15 points a second (only while on the stairs).
      const on = new Uint8Array(n);
      for (const w of ['up', 'down']) if (found[w]) for (const fl of found[w].mine) { const a = Math.round(idx(fl.list[0].t0)), b = Math.round(idx(fl.list[fl.list.length - 1].t0)); for (let i = Math.max(0, a); i <= Math.min(n - 1, b); i++) on[i] = 1; }
      const stepN = Math.max(1, Math.round(fs / 15)), tr = { t: [], lean: [] };
      for (let i = 0; i < n; i += stepN) if (on[i] && isNum(lean[i])) { tr.t.push(round(T(i), 2)); tr.lean.push(round(lean[i], 2)); }
      result.traces.sway = tr;
      flag('info', 'front_timing', 'Seen along the stairs, a foot is moving toward or away from the camera as it lands, so how long each foot is on its step and in the air is not reported from this view. Film from the side for those.');
      result.traces.debug = { lean, pelvis, kneeIn };
    }
  }

  return { analyzeStairs };
});
