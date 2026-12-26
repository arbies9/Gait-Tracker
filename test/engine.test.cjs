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

/* ---------- calibration ---------- */
{
  // A tall walker (leg 0.95 m) whose height is entered wrongly as 175 cm: the height would put the
  // leg at 0.86 m. Floor marks a measured distance apart give the true lengths regardless.
  const g = 'calibration: a measured distance on the floor';
  const simOpts = Object.assign({ view: 'side', passes: 4, stridesPerPass: 4, fps: 30, noisePx: 1.2, seed: 3, legMeters: 0.95 }, AMPUTEE);
  const sim = S.simulate(simOpts);
  const cal = E.calibrate(sim.scene, sim.width, sim.height);
  // The simulated camera shows this much floor across the picture at the walking line.
  const passLen = simOpts.stridesPerPass * (AMPUTEE.stepLength.L + AMPUTEE.stepLength.R);
  const acrossM = (passLen + 1.6 / 0.95) * 0.95;
  check(g, 'marks are 3 m apart', sim.scene.dist.m, 3, 1e-9, 'm');
  check(g, 'floor shown across the picture', cal.acrossM, acrossM, 0.01, 'm');
  check(g, 'metres per pixel', cal.mPerPx, acrossM / sim.width, 1e-6, 'm/px');
  check(g, 'line between the marks is level', cal.slantDeg, 0, 0.01, 'deg');
  check(g, 'the upright in the picture stands straight', cal.rollDeg, 0, 0.01, 'deg');
  truthy(g, 'no upright marked, no level correction', E.calibrate({ dist: sim.scene.dist }, sim.width, sim.height).rollDeg === null);
  const tr = E.buildTracks(sim.frames)[0];
  const input = { times: tr.times, poses: tr.poses, width: sim.width, height: sim.height };
  const t = sim.truth;
  const byMarks = E.analyze(input, { heightCm: 175, mPerPx: cal.mPerPx });
  const byHeight = E.analyze(input, { heightCm: 175 });
  const bare = E.analyze(input, {});
  truthy(g, 'lengths come from the marks', byMarks.lengths.scale === 'marks' && byMarks.scale.source === 'marks', byMarks.lengths.scale);
  // The scale itself: the step length the engine reads in leg lengths, times the true leg length.
  check(g, 'step length L is its length in legs times the true leg', byMarks.lengths.stepLengthM.L, bare.lengths.stepLength.L * 0.95, 0.01, 'm');
  check(g, 'step length R is its length in legs times the true leg', byMarks.lengths.stepLengthM.R, bare.lengths.stepLength.R * 0.95, 0.01, 'm');
  // Against the true gap between the ankles. The reading itself runs a few centimetres short on an
  // uneven gait whatever the scale; calibration does not change that.
  check(g, 'step length L, by the marks, against the truth', byMarks.lengths.stepLengthM.L, t.ankleGap.L * 0.95, 0.07, 'm');
  check(g, 'step length R, by the marks, against the truth', byMarks.lengths.stepLengthM.R, t.ankleGap.R * 0.95, 0.03, 'm');
  check(g, 'walking speed, by the marks', byMarks.lengths.speedMps, t.speed * 0.95, 0.03, 'm/s');
  check(g, 'leg length, by the marks', byMarks.scale.legByMarks, 0.95, 0.03, 'm');
  truthy(g, 'without marks, lengths come from height', byHeight.lengths.scale === 'height', byHeight.lengths.scale);
  check(g, 'walking speed from the wrong height reads low', byHeight.lengths.speedMps / (t.speed * 0.95), 0.859 / 0.95, 0.03);
  truthy(g, 'no marks and no height: no metres', bare.lengths.scale === null && bare.lengths.speedMps === null && bare.lengths.stepLengthM === null, String(bare.lengths.scale));
  check(g, 'timing is the same with or without marks', byMarks.timing.stepTime.L, bare.timing.stepTime.L, 1e-9, 's');
  check(g, 'marks and height disagree by about 10%', byMarks.scale.disagreePct, 10.6, 3, '%');
  truthy(g, 'a 10% disagreement is not flagged', !byMarks.quality.flags.some((f) => f.code === 'scale'), byMarks.quality.flags.map((f) => f.code).join(','));
  // The same marks with the distance typed in wrongly (4 m for 3 m): the leg comes out a third too long.
  const wrong = E.analyze(input, { heightCm: 175, mPerPx: cal.mPerPx * 4 / 3 });
  truthy(g, 'a wrong distance is caught against the height', wrong.quality.flags.some((f) => f.code === 'scale' && f.level === 'warn'), wrong.quality.flags.map((f) => f.code).join(','));
  const wrongNoHeight = E.analyze(input, { mPerPx: cal.mPerPx * 2 });
  truthy(g, 'an unlikely leg length is caught without a height', wrongNoHeight.quality.flags.some((f) => f.code === 'scale'), String(wrongNoHeight.scale.legByMarks));
}
{
  const g = 'calibration: a camera that is not level, side view';
  // One direction only, so a tilted picture shifts the forward lean instead of cancelling out.
  const simOpts = { view: 'side', passes: 1, stridesPerPass: 8, fps: 30, noisePx: 1, seed: 9, leanForward: 6 };
  const level = S.simulate(simOpts), turned = S.simulate(Object.assign({ rollDeg: 4 }, simOpts));
  const cal = E.calibrate(turned.scene, turned.width, turned.height), cal0 = E.calibrate(level.scene, level.width, level.height);
  check(g, 'turn read from the upright', cal.rollDeg, 4, 0.05, 'deg');
  check(g, 'no turn read when the camera is level', cal0.rollDeg, 0, 0.05, 'deg');
  check(g, 'the marks look sloped before levelling', E.calibrate({ dist: turned.scene.dist }, turned.width, turned.height).slantDeg, 4, 0.05, 'deg');
  check(g, 'and level after it', cal.slantDeg, 0, 0.05, 'deg');
  check(g, 'same scale as with a level camera', cal.mPerPx / cal0.mPerPx, 1, 0.001);
  const tr = E.buildTracks(turned.frames)[0];
  const input = { times: tr.times, poses: tr.poses, width: turned.width, height: turned.height };
  const raw = E.analyze(input, {}), fixed = E.analyze(input, { rollDeg: cal.rollDeg, mPerPx: cal.mPerPx });
  const t = turned.truth;
  check(g, 'forward lean is off by the turn when not corrected', Math.abs(raw.angles.trunkLeanForward - t.leanForward), 4, 0.8, 'deg');
  check(g, 'forward lean, corrected', fixed.angles.trunkLeanForward, t.leanForward, 0.8, 'deg');
  truthy(g, 'the result says it was levelled', fixed.level.corrected && fixed.level.rollDeg === cal.rollDeg && !raw.level.corrected, JSON.stringify(fixed.level));
  check(g, 'step time is unchanged by levelling', fixed.timing.stepTime.L, raw.timing.stepTime.L, 0.004, 's');
  check(g, 'knee range is unchanged by levelling', fixed.angles.knee.R.range, raw.angles.knee.R.range, 0.3, 'deg');
  check(g, 'step length, by the marks', fixed.lengths.stepLengthM.L, t.ankleGap.L * 0.86, 0.03, 'm');
  check(g, 'walking speed, by the marks', fixed.lengths.speedMps, t.speed * 0.86, 0.03, 'm/s');
}
{
  const g = 'calibration: a camera that is not level, front view';
  const simOpts = { view: 'front', stridesPerPass: 8, fps: 30, noisePx: 1.5, seed: 4, leanSide: 4, swaySide: 3, pelvisDrop: 3, stepWidth: 0.16 };
  for (const rollDeg of [3, -3]) {
    const sim = S.simulate(Object.assign({ rollDeg }, simOpts));
    const cal = E.calibrate(sim.scene, sim.width, sim.height);
    const tr = E.buildTracks(sim.frames)[0];
    const input = { times: tr.times, poses: tr.poses, width: sim.width, height: sim.height };
    const raw = E.analyze(input, { heightCm: 175 }), fixed = E.analyze(input, { heightCm: 175, rollDeg: cal.rollDeg, mPerPx: 0.004 });
    const t = sim.truth, tag = ' (camera turned ' + rollDeg + '°)';
    check(g, 'turn read from the upright' + tag, cal.rollDeg, rollDeg, 0.05, 'deg');
    check(g, 'trunk lean is off by the turn when not corrected' + tag, Math.abs(raw.balance.trunkLeanMean - t.trunkLeanMean), 3, 0.7, 'deg');
    check(g, 'trunk lean, corrected' + tag, fixed.balance.trunkLeanMean, t.trunkLeanMean, 0.7, 'deg');
    check(g, 'pelvic tilt average, corrected' + tag, fixed.balance.pelvicTiltMean, 0, 0.8, 'deg');
    check(g, 'trunk sway range is unchanged by levelling' + tag, fixed.balance.trunkSwayRange, raw.balance.trunkSwayRange, 0.3, 'deg');
    truthy(g, 'widths stay scaled from height in a front view' + tag, fixed.scale.source === 'height' && Math.abs(fixed.balance.stanceWidthCm - raw.balance.stanceWidthCm) < 0.6, fixed.scale.source + ' ' + fixed.balance.stanceWidthCm + ' ' + raw.balance.stanceWidthCm);
  }
}
{
  const g = 'calibration: marks and how a phone is held';
  const c = E.calibrate({ dist: { a: [0.75, 0.8], b: [0.25, 0.8], m: 2 }, up: { a: [0.5, 0.9], b: [0.5, 0.1] } }, 1000, 500);
  check(g, 'marks may be given in either order', c.mPerPx, 2 / 500, 1e-9, 'm/px');
  check(g, 'share of the picture width between the marks', c.spanPct, 50, 0);
  check(g, 'upright ends may be given in either order', c.rollDeg, 0, 1e-9, 'deg');
  check(g, 'upright leaning right reads as a clockwise turn', E.calibrate({ up: { a: [0.5 + 0.05 * Math.tan(5 * Math.PI / 180) * 0.5 * 2, 0.4], b: [0.5, 0.5] } }, 1000, 500).rollDeg, 5 * 2 > 0 ? Math.atan2(0.05 * Math.tan(5 * Math.PI / 180) * 1000, 50) * 180 / Math.PI : 0, 1e-6, 'deg');
  truthy(g, 'nothing marked gives nothing', E.calibrate({}, 1000, 500).mPerPx === null && E.calibrate(null, 1000, 500).rollDeg === null);
  truthy(g, 'marks with no distance give no scale', E.calibrate({ dist: { a: [0.2, 0.8], b: [0.8, 0.8], m: 0 } }, 1000, 500).mPerPx === null);
  const same = (a, b) => a && Math.abs(a.roll - b[0]) < 0.11 && Math.abs(a.pitch - b[1]) < 0.11;
  truthy(g, 'phone upright: level', same(E.tilt(90, 0, 0), [0, 0]), JSON.stringify(E.tilt(90, 0, 0)));
  truthy(g, 'phone upright, turned 5° clockwise: the picture turns 5° the other way', same(E.tilt(85, 90, 0), [-5, 0]), JSON.stringify(E.tilt(85, 90, 0)));
  truthy(g, 'the same pose as the sensor may also report it', same(E.tilt(95, -90, 0), [-5, 0]), JSON.stringify(E.tilt(95, -90, 0)));
  truthy(g, 'phone on its side: level', same(E.tilt(0, -90, 90), [0, 0]), JSON.stringify(E.tilt(0, -90, 90)));
  truthy(g, 'phone on its other side: level', same(E.tilt(0, 90, 270), [0, 0]), JSON.stringify(E.tilt(0, 90, 270)));
  truthy(g, 'phone on its side, camera looking 10° down', same(E.tilt(0, -80, 90), [0, -10]), JSON.stringify(E.tilt(0, -80, 90)));
  truthy(g, 'phone upright, camera looking 10° up', same(E.tilt(100, 0, 0), [0, 10]), JSON.stringify(E.tilt(100, 0, 0)));
  truthy(g, 'no sensor reading gives nothing', E.tilt(null, 0, 0) === null && E.tilt(undefined, undefined, 0) === null);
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
process.exitCode = failed ? 1 : 0;       // not process.exit: through a pipe that can cut the report short
