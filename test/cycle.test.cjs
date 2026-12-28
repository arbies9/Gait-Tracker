// Tests of the cycling measurement against simulated riders with known answers, and, when their
// tracked joints are at hand (test/data/bike1-frames.json and bike2-frames.json, not kept in the
// repository), against two real recordings, one from each side of the bike, whose turns were also
// counted without the pose model.
// Run: node test/cycle.test.cjs
const fs = require('node:fs');
const path = require('node:path');
const E = require('../src/engine.js');
Object.assign(E, require('../src/engine-stairs.js'), require('../src/engine-cycle.js'));
const S = require('../src/synth.js');
Object.assign(S, require('../src/synth-stairs.js'), require('../src/synth-cycle.js'));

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
const measure = (sim, opts) => {
  const tr = E.buildTracks(sim.frames)[0];
  return E.analyzeCycling({ times: tr.times, poses: tr.poses, width: sim.width, height: sim.height }, Object.assign({ view: 'auto' }, opts));
};
function ride(simOpts, anOpts, mutate) {
  const sim = S.simulateCycling(simOpts);
  if (mutate) mutate(sim);
  return { sim, r: measure(sim, anOpts), k: sim.truth };
}
const codes = (r, level) => r.quality.flags.filter((f) => !level || f.level === level).map((f) => f.code);
const has = (r, code) => r.quality.flags.some((f) => f.code === code);
const pct = (a, p) => { const s = a.slice().sort((x, y) => x - y), i = p * (s.length - 1), lo = Math.floor(i); return s[lo] + (s[Math.min(s.length - 1, lo + 1)] - s[lo]) * (i - lo); };
/** The checks every measured ride gets: the leg, the count, the rate and the angles against what is known. */
function compare(g, x, tol) {
  const m = x.r.cycling, k = x.k;
  truthy(g, 'measured', !!m, codes(x.r).join(','));
  if (!m) return;
  truthy(g, 'the leg on the camera’s side', m.leg === k.leg, m.leg + ' (known ' + k.leg + ')');
  check(g, 'whole turns counted', m.turns, k.turns, tol.turns || 0);
  check(g, 'pedalling rate', m.cadence, k.cadence, tol.rate, '/min');
  check(g, 'knee bend, most', m.knee.top, k.knee.top, tol.angle, '°');
  check(g, 'knee bend, least', m.knee.bottom, k.knee.bottom, tol.angle, '°');
  check(g, 'hip bend, most', m.hip.most, k.hip.most, tol.angle, '°');
  check(g, 'hip bend, least', m.hip.least, k.hip.least, tol.angle + 0.5, '°');
  check(g, 'ankle movement', m.ankle.range, k.ankle.range, tol.ankle, '°');
  check(g, 'trunk forward lean', m.trunkLean, k.trunkLean, tol.lean, '°');
  check(g, 'trunk rocking', m.trunkRock, k.trunkRock, tol.lean, '°');
  check(g, 'hip up and down on the saddle', m.pelvis.upDownPct, k.pelvis.upDownPct, tol.pelvis, '% leg');
  check(g, 'hip forward and back', m.pelvis.foreAftPct, k.pelvis.foreAftPct, tol.pelvis, '% leg');
  check(g, 'leg length in the picture', 100 * x.r.legPx / k.legPx, 100, tol.leg || 1.5, '%');
}
const EXACT = { rate: 0.2, angle: 1, ankle: 1.5, lean: 0.5, pelvis: 0.3, leg: 0.5 };
const VIDEO = { rate: 0.6, angle: 2.5, ankle: 3, lean: 1, pelvis: 0.6, leg: 1.5 };

/* ---------- a perfect picture ---------- */
for (const side of ['L', 'R']) {
  const g = 'perfect picture, camera on the rider’s ' + (side === 'L' ? 'left' : 'right');
  const x = ride({ side });
  compare(g, x, EXACT);
  truthy(g, 'no caution', codes(x.r, 'warn').length + codes(x.r, 'bad').length === 0, codes(x.r).join(','));
  truthy(g, 'says only one leg is measured', has(x.r, 'far_leg'));
  truthy(g, 'facing', x.r.cycling.facing === x.k.facing, String(x.r.cycling.facing));
  check(g, 'unevenness of a steady rate', x.r.cycling.unevenPct, 0, 0.6, '%');
  truthy(g, 'activity', x.r.activity === 'cycle' && x.r.view === 'side', x.r.activity + ' ' + x.r.view);
  truthy(g, 'no walking or stairs numbers', !x.r.timing && !x.r.balance && !x.r.stairs && !x.r.footfalls);
  truthy(g, 'a curve for knee, hip and ankle', ['knee', 'hip', 'ankle'].every((j) => x.r.cycling.curves[j].mean.length === 101 && x.r.cycling.curves[j].n === x.r.cycling.turns));
  truthy(g, 'a row for every turn', x.r.cycling.perTurn.length === x.r.cycling.turns && x.r.cycling.perTurn.every((p) => p.kneeMost > p.kneeLeast && p.dur > 0));
  truthy(g, 'frame-by-frame angles', x.r.traces.cycle.knee.length > 500 && x.r.traces.cycle.knee.filter((v) => v !== null).length > 500);
  // Each turn starts where the last one ended.
  const pt = x.r.cycling.perTurn; let joined = true; for (let i = 1; i < pt.length; i++) if (Math.abs(pt[i].t0 - (pt[i - 1].t0 + pt[i - 1].dur)) > 0.002) joined = false;
  truthy(g, 'turns follow on from one another', joined);
}

/* ---------- ordinary video ---------- */
for (const seed of [3, 11, 29]) {
  const x = ride({ noisePx: 3, seed });
  compare('ordinary video, seed ' + seed, x, VIDEO);
  truthy('ordinary video, seed ' + seed, 'no caution', codes(x.r, 'warn').length + codes(x.r, 'bad').length === 0, codes(x.r).join(','));
}
compare('ordinary video, camera on the right', ride({ noisePx: 3, side: 'R', seed: 5 }), VIDEO);
compare('ordinary video, 110 turns a minute', ride({ noisePx: 3, cadence: 110, seed: 6 }), VIDEO);
compare('ordinary video, 45 turns a minute', ride({ noisePx: 3, cadence: 45, duration: 30, seed: 7 }), VIDEO);
compare('ordinary video, low saddle and upright trunk', ride({ noisePx: 3, kneeAtBottom: 55, lean: 20, seed: 8 }), VIDEO);
compare('ordinary video, high saddle and low trunk', ride({ noisePx: 3, kneeAtBottom: 25, lean: 55, seed: 9 }), VIDEO);
compare('ordinary video, short cranks', ride({ noisePx: 3, crankM: 0.15, seed: 10 }), VIDEO);
compare('ordinary video, far leg also in view', ride({ noisePx: 2, hidden: false, seed: 12 }), VIDEO);
compare('ordinary video, wide picture', ride({ noisePx: 2, width: 1280, height: 720, seed: 13 }), Object.assign({}, VIDEO, { angle: 3, ankle: 4 }));
compare('ordinary video, 60 frames a second', ride({ noisePx: 3, fps: 60, seed: 14 }), VIDEO);
{
  const g = 'ordinary video, 15 frames a second';
  const x = ride({ noisePx: 3, fps: 15, seed: 15 });
  compare(g, x, Object.assign({}, VIDEO, { angle: 4 }));
  truthy(g, 'says the frame rate is low, in words for a rider', has(x.r, 'fps') && /pedal/.test(x.r.quality.flags.find((f) => f.code === 'fps').text));
}
{
  const g = 'one frame in five missing';
  const x = ride({ noisePx: 3, dropout: 0.2, seed: 16 });
  compare(g, x, Object.assign({}, VIDEO, { turns: 1 }));
}
{
  const g = 'heavy jitter';
  const x = ride({ noisePx: 8, seed: 17 });
  compare(g, x, { rate: 1, angle: 5, ankle: 8, lean: 2, pelvis: 2.5, leg: 3 });
}

/* ---------- a rate that changes ---------- */
{
  const g = 'rate rising from 60 to 100';
  const x = ride({ noisePx: 3, cadence: 60, cadenceTo: 100, seed: 21 }), m = x.r.cycling, k = x.k;
  // The usual rate is the middle turn's, and which turn is the middle one depends on where the first whole turn starts:
  // half a turn's difference there moves it by about 1 a minute while the rate is climbing by 2 a minute every second.
  compare(g, x, Object.assign({}, VIDEO, { rate: 1.6 }));
  const known = k.tops.slice(1).map((t, i) => 60 / (t - k.tops[i]));
  check(g, 'slowest tenth of the turns', m.cadenceLow, pct(known, 0.1), 2.5, '/min');
  check(g, 'quickest tenth of the turns', m.cadenceHigh, pct(known, 0.9), 2.5, '/min');
  // Turn by turn against the rate the simulation had at that moment.
  const tr = x.r.traces.cadence; let worst = 0;
  tr.t.forEach((t, i) => { worst = Math.max(worst, Math.abs(tr.rate[i] - (60 + 40 * t / 20))); });
  check(g, 'worst turn-by-turn rate', worst, 0, 4, '/min');
  truthy(g, 'one rate for every turn', tr.t.length === m.turns && tr.rate.length === m.turns);
}
{
  const g = 'a pause of four seconds in the middle';
  const x = ride({ noisePx: 2, duration: 16, seed: 22 }, {}, (sim) => {
    const out = []; let held = false;
    for (const f of sim.frames) {
      if (f.t < 8) { out.push(f); continue; }
      if (!held) { held = true; const base = out[out.length - 1]; for (let q = 1; q <= 120; q++) out.push({ t: base.t + q / 30, poses: base.poses.map((p) => p.map((v, j) => [v[0] + Math.sin(q * 1.7 + j), v[1] + Math.cos(q * 1.3 + j), v[2]])) }); }
      out.push({ t: f.t + 4, poses: f.poses });
    }
    sim.frames = out;
  });
  const m = x.r.cycling;
  truthy(g, 'measured', !!m);
  if (m) {
    check(g, 'pedalling rate, the pause left out', m.cadence, 80, 0.8, '/min');
    check(g, 'whole turns counted', m.turns, 19, 1);
    truthy(g, 'no turn runs through the pause', m.perTurn.every((p) => p.dur < 1.3), String(Math.max(...m.perTurn.map((p) => p.dur))));
    check(g, 'knee bend, most', m.knee.top, x.k.knee.top, 2.5, '°');
  }
}

/* ---------- an ankle that does not move ---------- */
{
  const g = 'an ankle that does not move';
  const held = ride({ noisePx: 3, ankleFixed: 100, seed: 31 }), free = ride({ noisePx: 3, seed: 31 });
  compare(g, held, VIDEO);
  truthy(g, 'reads as hardly moving', held.r.cycling.ankle.range < 5, held.r.cycling.ankle.range + '°');
  truthy(g, 'a moving ankle reads as moving', free.r.cycling.ankle.range > 14, free.r.cycling.ankle.range + '°');
}

/* ---------- how the camera stands ---------- */
{
  const g = 'camera not level by 5 degrees';
  const flat = ride({ noisePx: 2, seed: 41 }), plain = ride({ noisePx: 2, rollDeg: 5, seed: 41 }), fixed = ride({ noisePx: 2, rollDeg: 5, seed: 41 }, { rollDeg: 5 });
  check(g, 'uncorrected, the trunk lean is off by about as much', Math.abs(plain.r.cycling.trunkLean - flat.r.cycling.trunkLean), 5, 1, '°');
  check(g, 'corrected by the calibration', fixed.r.cycling.trunkLean, flat.r.cycling.trunkLean, 0.6, '°');
  check(g, 'knee bend does not depend on it', plain.r.cycling.knee.top, flat.r.cycling.knee.top, 1, '°');
  check(g, 'nor does the rate', plain.r.cycling.cadence, flat.r.cycling.cadence, 0.3, '/min');
}
{
  const g = 'camera far from the bike';
  const x = ride({ noisePx: 1.5, camDistM: 6, seed: 42 });
  compare(g, x, { rate: 0.6, angle: 4, ankle: 5, lean: 1.5, pelvis: 1.5, leg: 2 });
}
{
  const g = 'camera 25 degrees off square';
  const x = ride({ noisePx: 2, camYawDeg: 25, seed: 43 });
  // What the picture shows is measured faithfully; that it is not the true angle is what the caution is for.
  compare(g, x, VIDEO);
  const square = S.simulateCycling({}).truth;
  truthy(g, 'the picture itself shows a smaller hip bend', x.k.hip.most < square.hip.most - 3, x.k.hip.most.toFixed(1) + ' vs ' + square.hip.most.toFixed(1));
}
{
  const g = 'height entered';
  const x = ride({ noisePx: 2, seed: 44 }, { heightCm: 180 }), m = x.r.cycling, legM = 1.80 * E.LEG_TO_HEIGHT;
  check(g, 'hip up and down in centimetres', m.pelvis.upDownCm, m.pelvis.upDownPct * legM, 0.15, 'cm');
  check(g, 'hip forward and back in centimetres', m.pelvis.foreAftCm, m.pelvis.foreAftPct * legM, 0.15, 'cm');
  truthy(g, 'scaled from height', x.r.scale.source === 'height');
  const none = ride({ noisePx: 2, seed: 44 }).r.cycling;
  truthy(g, 'no centimetres without a height', none.pelvis.upDownCm === null && none.pelvis.foreAftCm === null);
}

/* ---------- which leg ---------- */
{
  const g = 'which leg is which';
  for (const side of ['L', 'R']) {
    // The model is equally sure of both legs: the way the rider faces settles it.
    const x = ride({ noisePx: 2, side, seed: 51 }, {}, (sim) => { for (const f of sim.frames) for (const p of f.poses) for (const q of p) q[2] = 0.9; });
    truthy(g, 'camera on the ' + (side === 'L' ? 'left' : 'right') + ', model equally sure of both legs', x.r.cycling && x.r.cycling.leg === side, x.r.cycling && x.r.cycling.leg);
    if (x.r.cycling) check(g, '  knee bend, most', x.r.cycling.knee.top, x.k.knee.top, 2.5, '°');
  }
  // The model calls the visible leg by the wrong name.
  const PAIRS = [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]];
  const x = ride({ noisePx: 2, side: 'L', seed: 52 }, {}, (sim) => { for (const f of sim.frames) for (const p of f.poses) for (const [a, b] of PAIRS) { const t = p[a]; p[a] = p[b]; p[b] = t; } });
  truthy(g, 'model names the visible leg wrongly: named by the way the rider faces', x.r.cycling && x.r.cycling.leg === 'L', x.r.cycling && x.r.cycling.leg);
  truthy(g, '  and says so', has(x.r, 'renamed'));
  if (x.r.cycling) { check(g, '  knee bend, most', x.r.cycling.knee.top, x.k.knee.top, 2.5, '°'); check(g, '  whole turns', x.r.cycling.turns, x.k.turns, 0); }
  const told = ride({ noisePx: 2, side: 'L', seed: 53 }, { leg: 'L' });
  truthy(g, 'leg given by hand', told.r.cycling && told.r.cycling.leg === 'L' && !has(told.r, 'renamed'));
}

/* ---------- too little, or not cycling at all ---------- */
{
  const g = 'too little to measure';
  const five = ride({ noisePx: 3, duration: 5, cadence: 60, seed: 61 });
  truthy(g, 'five seconds: measured, with a caution about few turns', !!five.r.cycling && has(five.r, 'few_turns'), codes(five.r).join(','));
  if (five.r.cycling) check(g, 'five seconds: pedalling rate', five.r.cycling.cadence, 60, 2, '/min');
  const three = ride({ noisePx: 3, duration: 2.5, cadence: 60, seed: 62 });
  truthy(g, 'two and a half seconds: not measured', !three.r.cycling && (three.r.ok === false || has(three.r, 'no_turns')), three.r.ok === false ? three.r.error : codes(three.r).join(','));
  const still = ride({ noisePx: 2, duration: 10, seed: 63 }, {}, (sim) => { const base = sim.frames[10]; sim.frames = sim.frames.map((f, q) => ({ t: f.t, poses: base.poses.map((p) => p.map((v, j) => [v[0] + 1.5 * Math.sin(q * 1.7 + j), v[1] + 1.5 * Math.cos(q * 1.3 + j), v[2]])) })); });
  truthy(g, 'sitting still on the bike: not measured', !still.r.cycling && has(still.r, 'no_turns'), codes(still.r).join(','));
}
{
  const g = 'not cycling';
  const walkSide = measure(S.simulate({ view: 'side', passes: 4, stridesPerPass: 5, noisePx: 1.2 }));
  truthy(g, 'a walk filmed from the side', !walkSide.cycling && has(walkSide, 'no_turns'), codes(walkSide).join(','));
  const onePass = measure(S.simulate({ view: 'side', passes: 1, stridesPerPass: 6, noisePx: 1.2 }));
  truthy(g, 'one pass of a walk', !onePass.cycling && has(onePass, 'no_turns'), codes(onePass).join(','));
  const walkFront = measure(S.simulate({ view: 'front', stridesPerPass: 8, noisePx: 1.2 }));
  truthy(g, 'a walk filmed from the front', !walkFront.cycling && has(walkFront, 'cycle_front'), codes(walkFront).join(','));
  const stairs = measure(S.simulateStairs({ stairs: true, view: 'side', way: 'both', steps: 8, noisePx: 1.2 }));
  truthy(g, 'stairs filmed from the side', !stairs.cycling && has(stairs, 'no_turns'), codes(stairs).join(','));
  const stairsBack = measure(S.simulateStairs({ stairs: true, view: 'back', way: 'both', steps: 8, noisePx: 1.2 }));
  truthy(g, 'stairs filmed from the foot', !stairsBack.cycling, codes(stairsBack).join(','));
  // A foot that swings to and fro without going round (as on a treadmill): closed, but flat.
  const tread = S.simulate({ view: 'side', passes: 1, stridesPerPass: 12, noisePx: 1.2 });
  { const first = tread.frames.find((f) => f.poses.length); const hip0 = (first.poses[0][23][0] + first.poses[0][24][0]) / 2;
    for (const f of tread.frames) for (const p of f.poses) { const dx = (p[23][0] + p[24][0]) / 2 - hip0; for (const q of p) q[0] -= dx; } }
  const onBelt = measure(tread);
  truthy(g, 'a walk on a treadmill', !onBelt.cycling && has(onBelt, 'no_turns'), codes(onBelt).join(',') + ' round ' + onBelt.quality.roundness);
}

/* ---------- the other measurements, given a rider ---------- */
{
  const g = 'a rider given to the other measurements';
  for (const [name, o] of [['camera on the left', { noisePx: 2 }], ['camera on the right', { noisePx: 2, side: 'R' }], ['far leg in view', { noisePx: 2, hidden: false }], ['slow', { noisePx: 2, cadence: 45 }]]) {
    const sim = S.simulateCycling(o), tr = E.buildTracks(sim.frames)[0], input = { times: tr.times, poses: tr.poses, width: sim.width, height: sim.height };
    const walk = E.analyze(input, {});
    truthy(g, name + ': walking says it is not a walk', walk.ok && !walk.timing && !walk.balance && has(walk, 'pedalling'), codes(walk).join(','));
    const st = E.analyzeStairs(input, {});
    truthy(g, name + ': stairs measures nothing', !(st.stairs && (st.stairs.up || st.stairs.down)), codes(st).join(','));
  }
  // And walkers are not taken for riders.
  for (const [name, o] of [['even walk', { view: 'side', passes: 4, stridesPerPass: 5, noisePx: 1.2 }], ['uneven walk', { view: 'side', passes: 4, stridesPerPass: 5, noisePx: 1.2, stance: { L: 0.58, R: 0.66 }, lift: { L: 0.04, R: 0.13 }, stepLength: { L: 0.72, R: 0.62 } }], ['short quick steps', { view: 'side', passes: 4, stridesPerPass: 6, noisePx: 1.2, strideTime: 0.9, stepLength: { L: 0.45, R: 0.45 }, lift: { L: 0.12, R: 0.12 } }]]) {
    const sim = S.simulate(o), tr = E.buildTracks(sim.frames)[0];
    const walk = E.analyze({ times: tr.times, poses: tr.poses, width: sim.width, height: sim.height }, {});
    truthy(g, name + ': still measured as a walk', !!walk.timing && !has(walk, 'pedalling'), 'up and down ' + walk.quality.footUpDown);
  }
}

/* ---------- the built-in example ---------- */
{
  const g = 'bike drawn behind the example';
  const sim = S.simulateCycling({ noisePx: 1.2 });
  truthy(g, 'lines inside the picture', sim.scene.lines.length >= 5 && sim.scene.lines.every((ln) => ln.length >= 2 && ln.every((p) => isFinite(p[0]) && isFinite(p[1]) && p[0] > -sim.width && p[0] < 2 * sim.width && p[1] > -sim.height && p[1] < 2 * sim.height)));
  // The rider is whole and inside the picture in every frame.
  let inside = true;
  for (const f of sim.frames) for (const p of f.poses) for (const j of [0, 11, 12, 23, 24, 25, 26, 27, 28, 29, 30, 31, 32]) if (!(p[j][0] > 0 && p[j][0] < sim.width && p[j][1] > 0 && p[j][1] < sim.height)) inside = false;
  truthy(g, 'the rider stays in the picture', inside);
  truthy(g, 'same seed, same ride', JSON.stringify(S.simulateCycling({ noisePx: 2, seed: 4 }).frames[40]) === JSON.stringify(S.simulateCycling({ noisePx: 2, seed: 4 }).frames[40]));
}

/* ---------- a real recording ---------- */
{
  const g = 'real recording (exercise bike, side view)';
  const file = path.join(__dirname, 'data', 'bike1-frames.json');
  if (fs.existsSync(file)) {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    const tr = E.buildTracks(d.frames)[0];
    const input = { times: tr.times, poses: tr.poses, width: d.W, height: d.H };
    const r = E.analyzeCycling(input, { view: 'auto', heightCm: 175 }), m = r.cycling;
    truthy(g, 'measured', !!m, codes(r).join(','));
    if (m) {
      truthy(g, 'read as a side view of a rider facing left, left leg', r.view === 'side' && m.leg === 'L' && m.facing === -1, r.view + ' ' + m.leg + ' ' + m.facing);
      check(g, 'whole turns counted', m.turns, 32, 0);
      // Counted separately from the brightness of the picture where the foot passes the top of the
      // pedal circle: 30 turns between 3.03 s and 26.43 s.
      const inWindow = m.perTurn.filter((p) => p.t0 > 2.9 && p.t0 + p.dur < 26.6);
      check(g, 'turns between 3.0 and 26.5 s, against the count from picture brightness', inWindow.length, 30, 0);
      check(g, 'rate over that stretch, against the same count', 60 * inWindow.length / inWindow.reduce((a, p) => a + p.dur, 0), 76.9, 0.5, '/min');
      check(g, 'pedalling rate', m.cadence, 76.4, 1, '/min');
      check(g, 'knee bend, most', m.knee.top, 122, 3, '°');
      check(g, 'knee bend, least', m.knee.bottom, 56, 3, '°');
      truthy(g, 'no caution, no frame thrown out', codes(r, 'warn').length + codes(r, 'bad').length === 0 && r.quality.glitchFrames === 0, codes(r).join(','));
      truthy(g, 'the path of the ankle is round', r.quality.roundness > 0.6, String(r.quality.roundness));
    }
    const walk = E.analyze(input, {});
    truthy(g, 'walking says it is not a walk', walk.ok && !walk.timing && has(walk, 'pedalling'), codes(walk).join(','));
    const st = E.analyzeStairs(input, {});
    truthy(g, 'stairs measures nothing', !(st.stairs && (st.stairs.up || st.stairs.down)), codes(st).join(','));
  } else results.push({ group: g, name: 'skipped: test/data/bike1-frames.json is not here', got: '', want: '', tol: '', unit: '', ok: true });
}

/* ---------- a second real recording: the same bike filmed from the other side ---------- */
{
  const g = 'real recording from the other side (right leg)';
  const file = path.join(__dirname, 'data', 'bike2-frames.json'), other = path.join(__dirname, 'data', 'bike1-frames.json');
  if (fs.existsSync(file)) {
    const read = (f) => { const d = JSON.parse(fs.readFileSync(f, 'utf8')), tr = E.buildTracks(d.frames)[0]; return { times: tr.times, poses: tr.poses, width: d.W, height: d.H }; };
    const input = read(file);
    const r = E.analyzeCycling(input, { view: 'auto', heightCm: 175 }), m = r.cycling;
    truthy(g, 'measured', !!m, codes(r).join(','));
    if (m) {
      truthy(g, 'read as a side view of a rider facing right, right leg', r.view === 'side' && m.leg === 'R' && m.facing === 1, r.view + ' ' + m.leg + ' ' + m.facing);
      check(g, 'whole turns counted', m.turns, 24, 0);
      // Counted separately from the brightness of the picture in eight fixed windows near the crank, as the
      // phase of the once-a-turn rise and fall: 23.95 to 24.05 turns between 2.07 s and 26.64 s.
      const inWindow = m.perTurn.filter((p) => p.t0 > 2.0 && p.t0 + p.dur < 26.7);
      check(g, 'turns between 2.07 and 26.64 s, against the count from picture brightness', inWindow.length, 24, 0);
      check(g, 'rate over that stretch, against the same count', 60 * inWindow.length / inWindow.reduce((a, p) => a + p.dur, 0), 58.6, 0.5, '/min');
      check(g, 'pedalling rate', m.cadence, 60.6, 1, '/min');
      check(g, 'knee bend, most', m.knee.top, 121, 3, '°');
      check(g, 'knee bend, least', m.knee.bottom, 52, 3, '°');
      truthy(g, 'no caution, no frame thrown out', codes(r, 'warn').length + codes(r, 'bad').length === 0 && r.quality.glitchFrames === 0, codes(r).join(','));
      truthy(g, 'the path of the ankle is round', r.quality.roundness > 0.6, String(r.quality.roundness));
      // The same rider on the same bike from the two sides. Nothing says the two knees bend alike, but a reading
      // that changed by tens of degrees with the side of the camera would be the camera's doing, not the knee's.
      if (fs.existsSync(other)) {
        const left = E.analyzeCycling(read(other), { view: 'auto', heightCm: 175 }).cycling;
        truthy(g, 'the knee at the top of the stroke reads within 5° from either side of the bike', !!left && Math.abs(left.knee.top - m.knee.top) <= 5, left ? left.knee.top + ' and ' + m.knee.top : 'the first recording was not measured');
      }
    }
    const walk = E.analyze(input, {});
    truthy(g, 'walking says it is not a walk', walk.ok && !walk.timing && has(walk, 'pedalling'), codes(walk).join(','));
    const st = E.analyzeStairs(input, {});
    truthy(g, 'stairs measures nothing', !(st.stairs && (st.stairs.up || st.stairs.down)), codes(st).join(','));
  } else results.push({ group: g, name: 'skipped: test/data/bike2-frames.json is not here', got: '', want: '', tol: '', unit: '', ok: true });
}

/* ---------- report ---------- */
let last = '';
for (const x of results) {
  if (x.group !== last) { console.log('\n' + x.group); last = x.group; }
  const got = typeof x.got === 'number' ? x.got.toFixed(3) : x.got;
  const want = typeof x.want === 'number' ? x.want.toFixed(3) : x.want;
  console.log(`  ${x.ok ? 'ok  ' : 'FAIL'} ${x.name.padEnd(64)} got ${String(got).padStart(9)}  want ${String(want).padStart(8)}${x.tol !== '' ? ' ±' + x.tol : ''} ${x.unit}`);
}
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exitCode = failed ? 1 : 0;       // not process.exit: through a pipe that can cut the report short
