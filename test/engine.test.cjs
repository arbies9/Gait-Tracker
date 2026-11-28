// Tests of the measurement engine against simulated walkers with known answers.
// Run: node test/engine.test.cjs
const assert = require('node:assert');
const E = require('../src/engine.js');
const S = require('../src/synth.js');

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
function run(simOpts, anOpts, mutate) {
  const sim = S.simulate(simOpts);
  if (mutate) mutate(sim);
  const tracks = E.buildTracks(sim.frames);
  const tr = tracks[0];
  const r = E.analyze({ times: tr.times, poses: tr.poses, width: sim.width, height: sim.height }, anOpts || {});
  return { sim, r, tracks, t: sim.truth };
}
const AMPUTEE = { stance: { L: 0.58, R: 0.66 }, rightOffset: 0.47, stepLength: { L: 0.72, R: 0.62 }, lift: { L: 0.04, R: 0.11 }, toePitch: { L: 30, R: 50 } };

/* ---------- helpers ---------- */
{
  const g = 'helpers';
  const fs = 60, n = 600;
  const slow = Float64Array.from({ length: n }, (_, i) => 5 + Math.sin(2 * Math.PI * 1 * i / fs));
  const mixed = Float64Array.from({ length: n }, (_, i) => slow[i] + 0.5 * Math.sin(2 * Math.PI * 20 * i / fs));
  const f = E._internal.lowpass(mixed, fs, 6);
  let err = 0; for (let i = 60; i < n - 60; i++) err = Math.max(err, Math.abs(f[i] - slow[i]));
  check(g, 'low-pass keeps 1 Hz, removes 20 Hz (max error)', err, 0, 0.03);
  const pk = E._internal.findPeaks(slow, 10, 0.5);
  check(g, 'peaks found in 10 s of a 1 Hz wave', pk.length, 10, 0);
  const per = E._internal.dominantPeriod(Array.from(slow), fs, 0.4, 3);
  check(g, 'period of a 1 Hz wave', per.period, 1.0, 0.01, 's');
  const noisy = Float64Array.from({ length: 300 }, (_, i) => 2 + 4 * Math.sin(2 * Math.PI * i / 30 / 1.2) + 3 * Math.sin(i * 12.9898) * Math.cos(i * 78.233));
  check(g, 'cyclic range of a jittery wave of amplitude 4', E._internal.cyclicRange(noisy, 30, 1.2), 8, 0.8);
  check(g, 'asymmetry(1.1, 0.9)', E.asymmetry(1.1, 0.9), 20, 0.01, '%');
}

/* ---------- side view ---------- */
{
  const g = 'side: clean, 60 fps';
  const { r, t } = run({ view: 'side', passes: 1, stridesPerPass: 8, fps: 60, noisePx: 0 });
  check(g, 'cadence', r.timing.cadence, t.cadence, 0.5, 'steps/min');
  check(g, 'step time L', r.timing.stepTime.L, t.stepTime.L, 0.01, 's');
  check(g, 'step time R', r.timing.stepTime.R, t.stepTime.R, 0.01, 's');
  check(g, 'stance time L (method reads long)', r.timing.stanceTime.L - t.stanceTime.L, 0.022, 0.025, 's');
  check(g, 'stance time, left minus right', r.timing.stanceTime.L - r.timing.stanceTime.R, 0, 0.01, 's');
  check(g, 'step length L vs ankle gap', r.lengths.stepLength.L, t.ankleGap.L, 0.04, 'leg');
  check(g, 'speed', r.lengths.speed, t.speed, 0.025, 'leg/s');
  truthy(g, 'speed taken from travel across the picture', r.lengths.speedMethod === 'travel', r.lengths.speedMethod);
  check(g, 'knee range R (near leg)', r.angles.knee.R.range, t.kneeRange.R, 3, 'deg');
  check(g, 'knee peak R', r.angles.knee.R.peak, t.kneePeak.R, 3, 'deg');
  check(g, 'hip range R', r.angles.hip.R.range, t.hipRange.R, 3, 'deg');
  check(g, 'trunk forward lean', r.angles.trunkLeanForward, t.leanForward, 1, 'deg');
  truthy(g, 'far leg noted (one direction only)', r.angles.farLeg === 'L', r.angles.farLeg);
}
{
  const g = 'side: typical jitter, 30 fps, 2 passes';
  const { r, t } = run({ view: 'side', passes: 2, stridesPerPass: 5, fps: 30, noisePx: 1.2 });
  check(g, 'cadence', r.timing.cadence, t.cadence, 1, 'steps/min');
  check(g, 'step time L', r.timing.stepTime.L, t.stepTime.L, 0.015, 's');
  check(g, 'step time R', r.timing.stepTime.R, t.stepTime.R, 0.015, 's');
  check(g, 'stance % L', r.timing.stancePct.L, t.stancePct.L, 4, '%');
  check(g, 'stance %, left minus right', r.timing.stancePct.L - r.timing.stancePct.R, 0, 1.5, 'pts');
  check(g, 'double support %', r.timing.doubleSupportPct, t.doubleSupportPct, 6, '%');
  check(g, 'speed', r.lengths.speed, t.speed, 0.04, 'leg/s');
  check(g, 'knee range L', r.angles.knee.L.range, t.kneeRange.L, 5, 'deg');
  check(g, 'knee range R', r.angles.knee.R.range, t.kneeRange.R, 5, 'deg');
  truthy(g, 'both directions used for joint angles', r.angles.bothWays === true);
  truthy(g, 'two passes found', r.quality.passes === 2, r.quality.passes);
}
{
  const g = 'side: uneven gait (short stance, long step, stiff knee on left)';
  const { r, t } = run(Object.assign({ view: 'side', passes: 4, stridesPerPass: 5, fps: 30, noisePx: 1.2 }, AMPUTEE));
  check(g, 'cadence', r.timing.cadence, t.cadence, 1, 'steps/min');
  const dStep = r.timing.stepTime.L - r.timing.stepTime.R, dStepT = t.stepTime.L - t.stepTime.R;
  check(g, 'step time, left minus right', dStep, dStepT, 0.035, 's');
  truthy(g, 'step time difference has the right sign', dStep > 0.015, dStep.toFixed(3));
  const dSt = r.timing.stancePct.R - r.timing.stancePct.L, dStT = t.stancePct.R - t.stancePct.L;
  check(g, 'stance %, right minus left', dSt, dStT, 4.5, 'pts');
  truthy(g, 'stance difference has the right sign', dSt > 2, dSt.toFixed(1));
  check(g, 'step length ratio L/R', r.lengths.stepLength.L / r.lengths.stepLength.R, t.ankleGap.L / t.ankleGap.R, 0.05);
  check(g, 'knee range L (stiff)', r.angles.knee.L.range, t.kneeRange.L, 5, 'deg');
  check(g, 'knee range R', r.angles.knee.R.range, t.kneeRange.R, 5, 'deg');
  truthy(g, 'stiff knee reads smaller', r.angles.knee.L.range < r.angles.knee.R.range - 3, (r.angles.knee.R.range - r.angles.knee.L.range).toFixed(1));
  check(g, 'speed', r.lengths.speed, t.speed, 0.04, 'leg/s');
}
{
  const g = 'side: slow walk (1.8 s strides)';
  const { r, t } = run({ view: 'side', passes: 2, stridesPerPass: 4, fps: 30, noisePx: 1.2, strideTime: 1.8, stance: { L: 0.68, R: 0.70 }, stepLength: { L: 0.5, R: 0.5 }, lift: { L: 0.07, R: 0.07 } });
  check(g, 'cadence', r.timing.cadence, t.cadence, 1, 'steps/min');
  check(g, 'step time L', r.timing.stepTime.L, t.stepTime.L, 0.03, 's');
  check(g, 'stance % R', r.timing.stancePct.R, t.stancePct.R, 4, '%');
  check(g, 'speed', r.lengths.speed, t.speed, 0.03, 'leg/s');
}
{
  const g = 'side: first pass walking left';
  const { r, t } = run(Object.assign({ view: 'side', passes: 2, stridesPerPass: 5, fps: 30, noisePx: 1.2, firstHeading: 180 }, AMPUTEE));
  truthy(g, 'first pass direction is leftward', r.footfalls.passes[0].dir === -1, r.footfalls.passes[0].dir);
  check(g, 'step time, left minus right', r.timing.stepTime.L - r.timing.stepTime.R, t.stepTime.L - t.stepTime.R, 0.035, 's');
  check(g, 'knee range R', r.angles.knee.R.range, t.kneeRange.R, 6, 'deg');
  check(g, 'trunk forward lean', r.angles.trunkLeanForward, t.leanForward, 1.5, 'deg');
}
{
  const g = 'side: poor tracking (3 px jitter, 5% lost frames)';
  const { r, t } = run({ view: 'side', passes: 3, stridesPerPass: 5, fps: 30, noisePx: 3, dropout: 0.05 });
  check(g, 'cadence', r.timing.cadence, t.cadence, 2, 'steps/min');
  check(g, 'step time L', r.timing.stepTime.L, t.stepTime.L, 0.03, 's');
  check(g, 'step time R', r.timing.stepTime.R, t.stepTime.R, 0.03, 's');
  check(g, 'speed', r.lengths.speed, t.speed, 0.06, 'leg/s');
}
{
  const g = 'side: 15 frames per second';
  const { r, t } = run({ view: 'side', passes: 2, stridesPerPass: 5, fps: 15, noisePx: 1.2 });
  check(g, 'cadence', r.timing.cadence, t.cadence, 1.5, 'steps/min');
  check(g, 'step time L', r.timing.stepTime.L, t.stepTime.L, 0.03, 's');
  truthy(g, 'low frame rate flagged', r.quality.flags.some((f) => f.code === 'fps'));
}
{
  const g = 'side: camera follows the walker';
  const { r, t } = run({ view: 'side', passes: 1, stridesPerPass: 8, fps: 30, noisePx: 1.2 }, {}, (sim) => {
    for (const f of sim.frames) for (const p of f.poses) { const dx = (p[23][0] + p[24][0]) / 2 - sim.width / 2; for (const q of p) q[0] -= dx; }
  });
  check(g, 'cadence', r.timing.cadence, t.cadence, 1, 'steps/min');
  truthy(g, 'speed falls back to step length', r.lengths.speedMethod === 'steps', r.lengths.speedMethod);
  truthy(g, 'moving camera noted', r.quality.flags.some((f) => f.code === 'moving_camera'));
  check(g, 'speed (rougher)', r.lengths.speed, t.speed, 0.12, 'leg/s');
}
{
  const g = 'side: legs mislabelled in 6% of frames';
  let swapped = 0;
  const { r, t } = run({ view: 'side', passes: 2, stridesPerPass: 5, fps: 30, noisePx: 1.2 }, {}, (sim) => {
    sim.frames.forEach((f, i) => { if (f.poses.length && i % 17 === 5) { const p = f.poses[0]; for (const [a, b] of [[23, 24], [25, 26], [27, 28], [29, 30], [31, 32]]) { const tmp = p[a]; p[a] = p[b]; p[b] = tmp; } swapped++; } });
  });
  truthy(g, 'swapped frames repaired', r.quality.swapsFixed >= swapped * 0.7, r.quality.swapsFixed + ' of ' + swapped);
  check(g, 'cadence', r.timing.cadence, t.cadence, 1, 'steps/min');
  check(g, 'step time L', r.timing.stepTime.L, t.stepTime.L, 0.02, 's');
  check(g, 'knee range R', r.angles.knee.R.range, t.kneeRange.R, 6, 'deg');
}
{
  const g = 'side: garbage poses in 4% of frames';
  let junk = 0;
  const { r, t } = run({ view: 'side', passes: 2, stridesPerPass: 5, fps: 30, noisePx: 1.2 }, {}, (sim) => {
    sim.frames.forEach((f, i) => { if (f.poses.length && i % 25 === 11) { const p = f.poses[0]; for (const j of [25, 26, 27, 28, 29, 30, 31, 32]) { p[j][1] = p[23][1] - 40 + (j % 5) * 9; p[j][0] += 30; } junk++; } });
  });
  truthy(g, 'garbage frames screened out', r.quality.glitchFrames >= junk, r.quality.glitchFrames + ' of ' + junk);
  check(g, 'cadence', r.timing.cadence, t.cadence, 1, 'steps/min');
  check(g, 'step time R', r.timing.stepTime.R, t.stepTime.R, 0.02, 's');
  check(g, 'knee range L', r.angles.knee.L.range, t.kneeRange.L, 6, 'deg');
}
{
  const g = 'two people in view';
  const { r, t, tracks } = run({ view: 'side', passes: 2, stridesPerPass: 5, fps: 30, noisePx: 1.2 }, {}, (sim) => {
    const first = sim.frames.find((f) => f.poses.length).poses[0];
    sim.frames.forEach((f, i) => {
      const by = first.map((q) => [q[0] * 0.9 + 60 + Math.sin(i * 0.7), q[1] * 0.9 - 30 + Math.cos(i * 0.9), 0.9]); // a bystander standing still
      if (i % 2) f.poses.push(by); else f.poses.unshift(by);
    });
  });
  truthy(g, 'two people separated', tracks.length === 2, tracks.length);
  truthy(g, 'the walker is picked first', tracks[0].travel > 3 * tracks[1].travel, tracks.map((x) => x.travel.toFixed(1)).join(' vs '));
  check(g, 'cadence', r.timing.cadence, t.cadence, 1, 'steps/min');
  check(g, 'step time L', r.timing.stepTime.L, t.stepTime.L, 0.015, 's');
}

{
  const g = 'walker leaves the picture between passes';
  const { r, t, tracks } = run({ view: 'side', passes: 4, stridesPerPass: 5, fps: 30, noisePx: 1.2 }, {}, (sim) => {
    const ps = sim.truth.passes;
    for (const f of sim.frames) if (!ps.some((p) => f.t >= p.t0 + 0.2 && f.t <= p.t1 - 0.5)) f.poses = [];   // nobody in view around each turn
  });
  truthy(g, 'still one person', tracks.length === 1, tracks.length);
  truthy(g, 'seen four separate times', tracks[0].sightings === 4, tracks[0].sightings);
  truthy(g, 'all four passes measured', r.quality.passes === 4, r.quality.passes);
  check(g, 'cadence', r.timing.cadence, t.cadence, 1, 'steps/min');
  check(g, 'step time L', r.timing.stepTime.L, t.stepTime.L, 0.015, 's');
  truthy(g, 'both directions used for joint angles', r.angles.bothWays === true);
}

/* ---------- front and back views ---------- */
for (const view of ['front', 'back']) {
  const g = view + ' view: lean 3 deg to the left, sway 4, pelvic drop 4';
  const { r, t } = run({ view, stridesPerPass: 7, fps: 30, noisePx: 1.2, leanSide: 3, swaySide: 4, pelvisDrop: 4, stepWidth: 0.18 });
  truthy(g, 'view recognised', r.view === 'front', r.view);
  truthy(g, 'facing', r.balance.facing === (view === 'front' ? 'toward' : 'away'), r.balance.facing);
  check(g, 'mean trunk lean (+ = walker\'s left)', r.balance.trunkLeanMean, t.trunkLeanMean, 1, 'deg');
  check(g, 'trunk sway range', r.balance.trunkSwayRange, t.trunkSwayRange, 1.5, 'deg');
  check(g, 'pelvic tilt range', r.balance.pelvicTiltRange, t.pelvicTiltRange, 2.5, 'deg');
  check(g, 'stance width', r.balance.stanceWidth, t.stanceWidth, 0.04, 'leg');
  check(g, 'cadence', r.balance.cadence, t.cadence, 2, 'steps/min');
}
{
  const g = 'front view: lean to the right, poor tracking (3 px)';
  const { r, t } = run({ view: 'front', stridesPerPass: 7, fps: 30, noisePx: 3, leanSide: -4, swaySide: 2, pelvisDrop: 2, stepWidth: 0.12 });
  check(g, 'mean trunk lean', r.balance.trunkLeanMean, t.trunkLeanMean, 1.2, 'deg');
  check(g, 'trunk sway range', r.balance.trunkSwayRange, t.trunkSwayRange, 2, 'deg');
  check(g, 'cadence', r.balance.cadence, t.cadence, 3, 'steps/min');
}

/* ---------- failure handling ---------- */
{
  const g = 'failure handling';
  const none = E.analyze({ times: [0, 0.1], poses: [null, null], width: 100, height: 100 }, {});
  truthy(g, 'no person -> clear error, no crash', none.ok === false && none.error === 'no_person', none.error);
  const close = S.simulate({ view: 'side', passes: 1, stridesPerPass: 1, fps: 30, noisePx: 1 });  // camera so close the body does not fit
  const ct = E.buildTracks(close.frames)[0];
  const cr = E.analyze({ times: ct.times, poses: ct.poses, width: close.width, height: close.height }, {});
  truthy(g, 'body out of the picture -> says so', cr.ok === false && cr.error === 'out_of_view', cr.error);
  const sim = S.simulate({ view: 'side', passes: 1, stridesPerPass: 2, fps: 30, noisePx: 1 });
  const tr = E.buildTracks(sim.frames)[0];
  const short = E.analyze({ times: tr.times, poses: tr.poses, width: sim.width, height: sim.height }, {});
  truthy(g, 'one stride only -> flagged as too few', short.ok && short.quality.flags.some((f) => f.code === 'few_strides' || f.code === 'no_strides'), short.quality.flags.map((f) => f.code).join(','));
}

/* ---------- report ---------- */
let last = '';
for (const x of results) {
  if (x.group !== last) { console.log('\n' + x.group); last = x.group; }
  const got = typeof x.got === 'number' ? x.got.toFixed(3) : x.got;
  const want = typeof x.want === 'number' ? x.want.toFixed(3) : x.want;
  console.log(`  ${x.ok ? 'ok  ' : 'FAIL'} ${x.name.padEnd(48)} got ${String(got).padStart(9)}  want ${String(want).padStart(8)}${x.tol !== '' ? ' ±' + x.tol : ''} ${x.unit}`);
}
console.log(`\n${results.length - failed} of ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
