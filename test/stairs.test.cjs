// Tests of the stairs measurement against simulated stair walkers with known answers, and, when
// its tracked joints are at hand (test/data/stairs1-*.json, not kept in the repository), against a
// real recording whose footfalls were read from the frames by hand.
// Run: node test/stairs.test.cjs
const fs = require('node:fs');
const path = require('node:path');
const E = require('../src/engine.js');
Object.assign(E, require('../src/engine-stairs.js'));
const S = require('../src/synth.js');
Object.assign(S, require('../src/synth-stairs.js'));

const results = [];
let failed = 0;
function check(group, name, got, want, tol, unit) {
  const ok = typeof got === 'number' && isFinite(got) && Math.abs(got - want) <= tol;
  if (!ok) failed++;
  results.push({ group, name, got, want, tol, unit: unit || '', ok });
}
function truthy(group, name, cond, detail) {
  if (!cond) failed++;
  results.push({ group, name, got: detail === undefined ? String(!!cond) : detail, want: 'true', tol: '', unit: '', ok: !!cond });
}
const analyse = (sim, opts) => { const tr = E.buildTracks(sim.frames)[0]; return E.analyzeStairs({ times: tr.times, poses: tr.poses, width: sim.width, height: sim.height }, Object.assign({ heightCm: 175 }, opts)); };
function climb(simOpts, anOpts, mutate) {
  const sim = S.simulateStairs(simOpts);
  if (mutate) mutate(sim);
  return { sim, r: analyse(sim, anOpts), k: sim.truth };
}
const codes = (r, level) => r.quality.flags.filter((f) => !level || f.level === level).map((f) => f.code);
const has = (r, code) => r.quality.flags.some((f) => f.code === code);
const WAYS = ['up', 'down'];

/** The checks every flight seen from the side gets, against what is known. tol: { stance: { up, down }, ... } */
function compareSide(g, x, tol) {
  tol = Object.assign({ pace: 2.5, cadence: 1.5, step: 0.06, stance: { up: 0.12, down: 0.06 }, swing: 0.12, knee: 5, lean: 1 }, tol);
  truthy(g, 'read as a side view', x.r.ok && x.r.view === 'side' && x.r.activity === 'stairs', x.r.ok ? x.r.view : x.r.error);
  for (const w of WAYS) {
    const m = x.r.stairs && x.r.stairs[w], k = x.k[w];
    if (!k) { truthy(g, w + ': not walked, and not reported', !m); continue; }
    truthy(g, w + ': measured', !!m, codes(x.r).join(','));
    if (!m) continue;
    check(g, w + ': steps', m.steps, k.steps, tol.steps || 0);
    truthy(g, w + ': read from the feet', m.source === 'feet', m.source);
    check(g, w + ': steps, by the rise of the trunk', m.trunkSteps, k.steps, 0);
    check(g, w + ': pace, by the rise of the trunk', m.trunkPace, k.pace, 3, '/min');
    truthy(g, w + ': one rise of the trunk for each step', Array.isArray(m.rises) && m.rises.length === k.steps && m.rises.every((t, i) => !i || t > m.rises[i - 1]), m.rises && m.rises.length);
    truthy(g, w + ': stepping pattern', m.pattern === k.pattern && (m.lead || null) === (k.lead || null), m.pattern + (m.lead ? ' ' + m.lead : '') + ' (known ' + k.pattern + (k.lead ? ' ' + k.lead : '') + ')');
    check(g, w + ': pace', m.pace, k.pace, tol.pace, '/min');
    check(g, w + ': foot landings a minute', m.cadence, k.cadence, tol.cadence, '/min');
    for (const s of ['L', 'R']) {
      check(g, w + ': step time, ' + s, m.stepTime[s], k.stepTime[s], tol.step, 's');
      check(g, w + ': time on a step, ' + s, m.stanceTime[s], k.stanceTime[s], tol.stance[w], 's');
      check(g, w + ': time in the air, ' + s, m.swingTime[s], k.swingTime[s], tol.swing, 's');
    }
    // The leg nearer the camera is the one whose angles are held to account.
    const near = m.farLeg === 'L' ? 'R' : 'L';
    if (m.knee && m.knee[near]) check(g, w + ': peak knee bend, near leg (' + near + ')', m.knee[near].peak, k.kneePeak[near], tol.knee, '°');
    check(g, w + ': trunk forward lean', m.trunkLeanForward, k.leanForward, tol.lean, '°');
    truthy(g, w + ': times make sense', m.t1 > m.t0 && ['L', 'R'].every((s) => !(m.stepTime[s] <= 0) && !(m.stanceTime[s] <= 0) && !(m.swingTime[s] <= 0)), JSON.stringify([m.t0, m.t1, m.stepTime, m.stanceTime, m.swingTime]));
  }
  // Every stretch of standing is a stretch: it ends after it begins, and a foot's stretches do not overlap.
  const f = x.r.footfalls;
  if (f) for (const s of ['L', 'R']) truthy(g, 'foot contacts in order, ' + s, f[s].every((b, i) => b.t1 > b.t0 && (!i || b.t0 >= f[s][i - 1].t1 - 1e-6)), f[s].map((b) => b.t0 + '-' + b.t1).join(' '));
}

/* ---------- from the side: an even walker ---------- */
for (const seed of [3, 7, 11, 19]) {
  const g = 'side, ordinary video, seed ' + seed;
  const x = climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed });
  compareSide(g, x);
  truthy(g, 'no caution', codes(x.r, 'warn').length + codes(x.r, 'bad').length === 0, codes(x.r).join(','));
}
{
  const g = 'side, perfect picture';
  compareSide(g, climb({ view: 'side', way: 'both', steps: 8, noisePx: 0, seed: 1 }), { step: 0.02, stance: { up: 0.04, down: 0.04 }, swing: 0.04, knee: 1.5, lean: 0.4, pace: 1 });
}

/* ---------- from the side: uneven legs, and one step at a time ---------- */
{
  const g = 'side, legs that differ';
  const x = climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed: 5, cycleTime: 1.5, stance: { L: 0.58, R: 0.66 }, offset: 0.46 });
  compareSide(g, x);
  for (const w of WAYS) {
    const m = x.r.stairs[w], k = x.k[w];
    check(g, w + ': step time, difference between the legs', m.stepTime.R - m.stepTime.L, k.stepTime.R - k.stepTime.L, 0.1, 's');
    truthy(g, w + ': the leg that stands longer is found', (m.stanceTime.R > m.stanceTime.L) === (k.stanceTime.R > k.stanceTime.L));
  }
}
for (const [first, seed, cycleTime] of [['R', 5, 1.9], ['L', 6, 1.7]]) {
  const g = 'side, one step at a time, ' + first + ' leg first';
  const x = climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed, pattern: 'stepTo', first, cycleTime });
  compareSide(g, x, { step: 0.08, stance: { up: 0.16, down: 0.08 }, swing: 0.16 });
}

/* ---------- from the side: flights, speeds and cameras ---------- */
compareSide('side, six steps', climb({ view: 'side', way: 'both', steps: 6, noisePx: 1.2, seed: 8 }));
compareSide('side, twelve steps', climb({ view: 'side', way: 'both', steps: 12, noisePx: 1.2, seed: 9 }));
{
  const g = 'side, four steps';
  const x = climb({ view: 'side', way: 'both', steps: 4, noisePx: 1.2, seed: 9 });
  compareSide(g, x, { knee: 12 });
  truthy(g, 'says the averages rest on few steps', has(x.r, 'few_steps_up') && has(x.r, 'few_steps_down'), codes(x.r).join(','));
}
compareSide('side, going up only', climb({ view: 'side', way: 'up', steps: 8, noisePx: 1.2, seed: 10 }));
compareSide('side, coming down only', climb({ view: 'side', way: 'down', steps: 8, noisePx: 1.2, seed: 12 }));
compareSide('side, 60 frames a second', climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed: 14, fps: 60 }));
compareSide('side, 24 frames a second', climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed: 15, fps: 24 }));
compareSide('side, one frame in ten missing', climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed: 16, dropout: 0.1 }));
compareSide('side, slowly', climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed: 17, cycleTime: 2.2 }));
compareSide('side, briskly', climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed: 18, cycleTime: 1.0 }));
compareSide('side, tall steps', climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed: 21, riser: 0.23 }));
{
  const g = 'side, low steps';
  const x = climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed: 20, riser: 0.15 });
  compareSide(g, x, { steps: 1 });
  truthy(g, 'says the steps are low', has(x.r, 'low_steps'), codes(x.r).join(','));
}
{
  const g = 'side, rough video';
  compareSide(g, climb({ view: 'side', way: 'both', steps: 8, noisePx: 3, seed: 13 }), { step: 0.08, stance: { up: 0.16, down: 0.1 }, swing: 0.16, knee: 8, lean: 1.5 });
}

/* ---------- what the height of a step adds ---------- */
{
  const g = 'side, step height entered';
  const sim = S.simulateStairs({ view: 'side', way: 'both', steps: 8, noisePx: 1.2, seed: 7 });
  const cm = 100 * sim.riserM, r = analyse(sim, { stepCm: cm }), none = analyse(sim, {});
  check(g, 'step height as entered', r.stairs.step.cm, cm, 0.06, 'cm');
  check(g, 'step height as the picture shows it, by the height entered', none.stairs.step.seenCm, cm, 3, 'cm');
  for (const w of WAYS) {
    const m = r.stairs[w], k = sim.truth[w];
    check(g, w + ': speed straight ' + w, m.speedMps, k.pace / 60 * sim.riserM, 0.02, 'm/s');
    truthy(g, w + ': no speed without the step height', none.stairs[w].speedMps === null || none.stairs[w].speedMps === undefined, String(none.stairs[w].speedMps));
  }
}

/* ---------- from the foot of the stairs ---------- */
{
  const g = 'from the foot of the stairs';
  const x = climb({ view: 'back', way: 'both', steps: 8, noisePx: 1.2, seed: 9, leanSide: 4, swaySide: 4.5, pelvisDrop: 4, stepWidth: 0.2, kneeIn: { L: -2, R: 7 } });
  truthy(g, 'read as a view along the stairs', x.r.ok && x.r.view === 'front', x.r.view);
  for (const w of WAYS) {
    const m = x.r.stairs[w], k = x.k[w];
    truthy(g, w + ': measured', !!m);
    if (!m) continue;
    check(g, w + ': steps', m.steps, k.steps, 0);
    truthy(g, w + ': stepping pattern', m.pattern === k.pattern, m.pattern);
    check(g, w + ': pace', m.pace, k.pace, 3, '/min');
    for (const s of ['L', 'R']) check(g, w + ': step time, ' + s, m.stepTime[s], k.stepTime[s], 0.06, 's');
    truthy(g, w + ': time on a step is not claimed from this view', m.stanceTime.L === null && m.stanceTime.R === null, JSON.stringify(m.stanceTime));
    check(g, w + ': trunk lean to the side', Math.abs(m.balance.trunkLeanMean), 4, 1, '°');
    check(g, w + ': trunk sway range', m.balance.trunkSwayRange, 9, 2, '°');
    check(g, w + ': pelvic tilt range', m.balance.pelvicTiltRange, 8, 3.5, '°');
    check(g, w + ': width between the feet', m.balance.stanceWidth, 0.2, 0.05, 'leg');
    check(g, w + ': left knee, outside the line', m.balance.kneeIn.L, -2, 2.5, '°');
    check(g, w + ': right knee, inside the line', m.balance.kneeIn.R, 7, 2.5, '°');
  }
  truthy(g, 'a trace of the trunk for the chart', x.r.traces.sway && x.r.traces.sway.t.length > 50);
  const y = climb({ view: 'back', way: 'both', steps: 8, noisePx: 1.2, seed: 23, pattern: 'stepTo', first: 'L', cycleTime: 1.8 });
  for (const w of WAYS) { const m = y.r.stairs[w]; truthy(g, w + ', one step at a time: steps, pattern and leading leg', !!m && m.steps === 8 && m.pattern === 'stepTo' && m.lead === 'L', m && (m.steps + ' ' + m.pattern + ' ' + m.lead)); }
}

/* ---------- legs the camera cannot follow ---------- */
const { makeRng } = S._internal;
/** What a railing between the camera and the walker does to the tracking: for stretches at a time the pose
    model draws one leg on top of the other, and (vis) it is unsure of both. */
function behindRailing(sim, o) {
  o = Object.assign({ share: 0.5, vis: 0.55, seed: 3, offPx: 0.05 }, o);
  const rng = makeRng(o.seed), LEGS = { L: [25, 27, 29, 31], R: [26, 28, 30, 32] };
  const first = sim.frames.find((f) => f.poses.length).poses[0], legPx = Math.hypot(first[23][0] - first[25][0], first[23][1] - first[25][1]) + Math.hypot(first[25][0] - first[27][0], first[25][1] - first[27][1]);
  let left = 0, lost = null;
  for (const f of sim.frames) for (const p of f.poses) {
    if (left <= 0) { lost = rng.u() < o.share ? (rng.u() < 0.5 ? 'L' : 'R') : null; left = Math.round((0.15 + 0.5 * rng.u()) * sim.fps); }
    left--;
    if (lost) { const from = LEGS[lost === 'L' ? 'R' : 'L'], to = LEGS[lost]; for (let q = 0; q < 4; q++) p[to[q]] = [p[from[q]][0] + o.offPx * legPx * rng.gauss(), p[from[q]][1] + o.offPx * legPx * rng.gauss(), p[to[q]][2]]; }
    if (o.vis !== null) for (const j of [25, 26, 27, 28, 29, 30, 31, 32]) p[j][2] = o.vis + 0.08 * (rng.u() - 0.5);
  }
}
/** A flight read from the trunk alone: the steps and the pace are right, and nothing is said of either leg. */
function compareTrunk(g, x, tol) {
  tol = Object.assign({ pace: 3, lean: 1.5 }, tol);
  for (const w of WAYS) {
    const m = x.r.stairs && x.r.stairs[w], k = x.k[w];
    truthy(g, w + ': given, from the trunk alone', !!m && m.source === 'trunk', m ? m.source : codes(x.r).join(','));
    if (!m) continue;
    check(g, w + ': steps', m.steps, k.steps, 0);
    check(g, w + ': pace', m.pace, k.pace, tol.pace, '/min');
    truthy(g, w + ': nothing claimed for either leg', m.pattern === null && m.lead === null && m.knee === null && m.hip === null && m.doubleSupportPct === null && ['L', 'R'].every((s) => m.stepTime[s] === null && m.stanceTime[s] === null && m.swingTime[s] === null), JSON.stringify([m.pattern, m.stepTime, m.stanceTime]));
    if (x.r.view === 'side') check(g, w + ': trunk forward lean', m.trunkLeanForward, k.leanForward, tol.lean, '°');
  }
  truthy(g, 'says the legs were not followed', has(x.r, 'legs_unsure') && x.r.quality.flags.find((f) => f.code === 'legs_unsure').level === 'warn', codes(x.r).join(','));
  truthy(g, 'no bars under the feet, no cautions that speak of the feet', x.r.footfalls === null && !['few_steps_up', 'few_steps_down', 'coarse_landings', 'far_leg', 'low_steps'].some((c) => has(x.r, c)), codes(x.r).join(','));
}
for (const [name, so, ro] of [
  ['behind a railing', { view: 'side', way: 'both', steps: 8, noisePx: 1.5, seed: 7 }, {}],
  ['behind a railing, slow and uneven', { view: 'side', way: 'both', steps: 8, noisePx: 1.5, seed: 9, cycleTime: 2.1, stance: { L: 0.58, R: 0.66 } }, { seed: 5 }],
  ['behind a railing, one step at a time', { view: 'side', way: 'both', steps: 8, noisePx: 1.5, seed: 11, pattern: 'stepTo', cycleTime: 1.9 }, { seed: 8 }],
  ['behind a railing, twelve steps', { view: 'side', way: 'both', steps: 12, noisePx: 1.5, seed: 12 }, { seed: 2, share: 0.7 }],
  ['behind a railing, seen from the foot of the stairs', { view: 'back', way: 'both', steps: 8, noisePx: 1.5, seed: 7 }, {}],
]) {
  const x = climb(so, {}, (sim) => behindRailing(sim, ro));
  compareTrunk(name, x);
  if (name === 'behind a railing') {
    truthy(name, 'the message names the railing and what to do', /railing/.test(x.r.quality.flags.find((f) => f.code === 'legs_unsure').text) && /foot of the stairs/.test(x.r.quality.flags.find((f) => f.code === 'legs_unsure').text));
    const withStep = analyse((() => { const sim = S.simulateStairs({ view: 'side', way: 'both', steps: 8, noisePx: 1.5, seed: 7 }); behindRailing(sim, {}); return sim; })(), { stepCm: 17 });
    check(name, 'climbing speed still follows from the step height', withStep.stairs.up.speedMps, x.k.up.pace / 60 * 0.17, 0.02, 'm/s');
    check(name, 'the size of a step in the picture, from the trunk', x.r.stairs.step.seenCm, 17, 4, 'cm');
    truthy(name, 'a trace of the trunk’s height for the chart', x.r.traces.trunk && x.r.traces.trunk.t.length > 80 && Math.max(...x.r.traces.trunk.h) > 1.2);
  }
}
{
  // The model is sure of the legs, yet loses one for half the time: the feet's reading no longer fits the trunk's, and is not given.
  const g = 'a leg lost half the time, the model none the wiser';
  let trunkOnly = 0, worst = 0, n = 0;
  for (const seed of [3, 5, 8, 13]) {
    const x = climb({ view: 'side', way: 'both', steps: 8, noisePx: 1.5, seed: 7 }, {}, (sim) => behindRailing(sim, { vis: null, share: 0.5, seed }));
    for (const w of WAYS) {
      const m = x.r.stairs[w], k = x.k[w]; n++;
      truthy(g, 'seed ' + seed + ', ' + w + ': the steps are right either way', !!m && m.steps === k.steps, m && m.steps);
      if (m && m.source === 'trunk') trunkOnly++;
      else if (m) worst = Math.max(worst, Math.abs(m.stepTime.L - k.stepTime.L), Math.abs(m.stepTime.R - k.stepTime.R));
    }
  }
  truthy(g, 'most of these flights are given from the trunk alone', trunkOnly >= 0.6 * n, trunkOnly + ' of ' + n);
  check(g, 'where the feet are still given, the worst step time error', worst, 0, 0.15, 's');
}

/* ---------- not stairs, or too little ---------- */
{
  const g = 'not stairs';
  const walk = S.simulate({ view: 'side', passes: 4, stridesPerPass: 5, noisePx: 1.2 }), r = analyse(walk);
  truthy(g, 'a walk on level ground: nothing measured, and it says so', r.ok && !(r.stairs && (r.stairs.up || r.stairs.down)) && has(r, 'no_steps'), codes(r).join(','));
  // To the feet, a walk straight toward the camera looks like stairs seen from their foot. The trunk gains no height, which settles it.
  const front = S.simulate({ view: 'front', stridesPerPass: 8, noisePx: 1.2 }), r2 = analyse(front);
  truthy(g, 'a walk toward the camera: no flight invented', r2.ok === false || (!(r2.stairs.up || r2.stairs.down) && has(r2, 'no_steps')), r2.ok === false ? r2.error : JSON.stringify([r2.stairs.up && r2.stairs.up.steps, r2.stairs.down && r2.stairs.down.steps]));
  const rolled = S.simulate({ view: 'side', passes: 4, stridesPerPass: 5, noisePx: 1.2, rollDeg: 5 }), r3 = analyse(rolled);
  truthy(g, 'a walk on level ground filmed with a leaning camera: nothing measured', r3.ok && !(r3.stairs.up || r3.stairs.down), JSON.stringify([r3.stairs.up && r3.stairs.up.steps, r3.stairs.down && r3.stairs.down.steps]));
  const two = climb({ view: 'side', way: 'up', steps: 2, noisePx: 1.2, seed: 4 });
  truthy(g, 'two steps: no averages claimed without a caution', !two.r.ok || !two.r.stairs.up || codes(two.r, 'warn').length + codes(two.r, 'bad').length > 0, two.r.ok ? codes(two.r).join(',') : two.r.error);
}

/* ---------- a real recording ---------- */
{
  // One flight filmed from the side through a railing with eight bars. Read off the frames by hand:
  // four steps climbed in view (feet set down at about 0.8, 1.95, 2.95 and 4.05 s), four descended
  // (10.15, 11.2, 12.3 and 13.35 s), about 55 steps a minute both ways, the feet alternating.
  const g = 'real recording (one flight, filmed through a railing)';
  const file = path.join(__dirname, 'data', 'stairs1-frames.json');
  if (fs.existsSync(file)) {
    const d = JSON.parse(fs.readFileSync(file, 'utf8')), tr = E.buildTracks(d.frames)[0];
    const r = E.analyzeStairs({ times: tr.times, poses: tr.poses, width: d.W, height: d.H }, { view: 'auto', heightCm: 175 });
    truthy(g, 'read as a side view', r.ok && r.view === 'side', r.ok ? r.view : r.error);
    truthy(g, 'neither leg in clear view', Math.max(r.quality.legVisibility.L, r.quality.legVisibility.R) < 0.7, JSON.stringify(r.quality.legVisibility));
    for (const [w, pace, landings] of [['up', 55, [0.8, 1.95, 2.95, 4.05]], ['down', 55, [10.15, 11.2, 12.3, 13.35]]]) {
      const m = r.stairs[w];
      truthy(g, w + ': given, from the trunk alone', !!m && m.source === 'trunk', m && m.source);
      if (!m) continue;
      check(g, w + ': steps, against the count by hand', m.steps, 4, 0);
      check(g, w + ': pace, against the hand-read footfalls', m.pace, 60 * 3 / (landings[3] - landings[0]), 3, '/min');
      truthy(g, w + ': nothing claimed for either leg', m.pattern === null && m.stepTime.L === null && m.stepTime.R === null && m.knee === null, JSON.stringify([m.pattern, m.stepTime]));
      // Going up the trunk rises after the foot is set down; coming down it sinks onto the foot as it lands.
      const lag = m.rises.map((t, i) => t - landings[i]);
      truthy(g, w + ': each rise of the trunk goes with one hand-read footfall', m.rises.length === 4 && lag.every((q) => (w === 'up' ? q > 0.3 && q < 0.8 : Math.abs(q) < 0.25)), lag.map((q) => q.toFixed(2)).join(' '));
    }
    truthy(g, 'says the legs were not followed, and nothing worse', has(r, 'legs_unsure') && codes(r, 'bad').length === 0, codes(r).join(','));
    truthy(g, 'no bars under the feet', r.footfalls === null);
    check(g, 'one step in the picture, by the height entered', r.stairs.step.seenCm, 21, 4, 'cm');
  } else results.push({ group: g, name: 'skipped: test/data/stairs1-frames.json is not here', got: '', want: '', tol: '', unit: '', ok: true });
}

/* ---------- report ---------- */
let last = '';
for (const x of results) {
  if (x.group !== last) { console.log('\n' + x.group); last = x.group; }
  const got = typeof x.got === 'number' ? x.got.toFixed(3) : x.got;
  const want = typeof x.want === 'number' ? x.want.toFixed(3) : x.want;
  console.log(`  ${x.ok ? 'ok  ' : 'FAIL'} ${x.name.padEnd(60)} got ${String(got).padStart(9)}  want ${String(want).padStart(8)}${x.tol !== '' ? ' ±' + x.tol : ''} ${x.unit}`);
}
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exitCode = failed ? 1 : 0;       // not process.exit: through a pipe that can cut the report short
