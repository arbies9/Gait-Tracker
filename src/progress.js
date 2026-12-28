/* Gait Tracker app, progress: what changed for one patient between two visits. */

/* A visit is one patient on one date. Sessions saved on the same date (a side view and a front
   view, or repeat walks) are read together: for each measure, the average of the sessions that
   have it. Sessions whose tracking was poor are left out when the visit has better ones. */
function visitsOf(sessions) {
  const days = new Map();
  for (const s of sessions) { if (!days.has(s.date)) days.set(s.date, []); days.get(s.date).push(s); }
  return [...days.keys()].sort().map((date) => {
    const list = days.get(date), sound = list.filter((s) => !(s.q && s.q.level === 'bad'));
    return { date, list, use: sound.length ? sound : list, poor: !sound.length, notes: [...new Set(list.map((s) => s.note).filter(Boolean))] };
  });
}
function visitValue(visit, get) {
  const vals = visit.use.map(get).filter(isNum);
  return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
}

const saved = (key) => (s) => (s.m || {})[key];
const firstLimb = (key) => (s) => (s.m || {})[key + limbs(s.side).a];
const secondLimb = (key) => (s) => (s.m || {})[key + limbs(s.side).b];
const leanToFirst = (s) => { const v = (s.m || {}).leanSide; return isNum(v) ? (s.side === 'right' ? -v : v) : undefined; };
const asPercent = (get) => (s) => { const v = get(s); return isNum(v) ? 100 * v : undefined; };

/* The measures compared between visits.
   better: 'up' (higher is the usual aim), 'down' (lower), 'even' (closer to zero), or null (reported
   without a better-or-worse reading). floor: the smallest change treated as real, in the measure's
   own unit. alts: the same measure in its preferred unit first, then a fallback. */
const PROGRESS = [
  { label: 'Walking speed', better: 'up', alts: [
    { get: saved('speedMps'), unit: 'm/s', d: 2, floor: 0.05, metric: 'speedMps' },
    { get: saved('speed'), unit: 'leg lengths/s', d: 2, floor: 0.06, metric: 'speed' }] },
  { label: 'Cadence', better: null, alts: [{ get: saved('cadence'), unit: 'steps/min', d: 0, floor: 3, metric: 'cadence' }] },
  { label: 'Step time, difference between the legs', better: 'even', side: 'longer on', words: ['more even', 'less even'], alts: [{ get: legDifference('stepTime'), unit: '%', d: 0, floor: 5, metric: 'stepTimeDiff' }] },
  { label: 'Time on the ground, difference between the legs', better: 'even', side: 'longer on', words: ['more even', 'less even'], alts: [{ get: legDifference('stanceTime'), unit: '%', d: 0, floor: 5, metric: 'stanceDiff' }] },
  { label: 'Step length, difference between the legs', better: 'even', side: 'longer on', words: ['more even', 'less even'], alts: [{ get: legDifference('stepLen'), unit: '%', d: 0, floor: 8, metric: 'stepLenDiff' }] },
  { label: 'Double support', hint: 'share of the stride with both feet on the ground', better: 'down', alts: [{ get: saved('dsPct'), unit: '%', d: 0, floor: 3, metric: 'dsPct' }] },
  { label: 'Stride time variability', hint: 'spread from stride to stride', better: 'down', alts: [{ get: saved('strideCv'), unit: '%', d: 1, floor: 1, metric: 'strideCv' }] },
  { label: 'Knee bend range', limb: true, better: null, alts: [{ get: firstLimb('kneeRange'), unit: '°', d: 0, floor: 5, metric: 'kneeRange' }] },
  { label: 'Trunk forward lean', better: null, alts: [{ get: saved('leanFwd'), unit: '°', d: 1, floor: 2, metric: 'leanFwd' }] },
  { label: 'Trunk sway, side to side', better: 'down', alts: [{ get: saved('swayRange'), unit: '°', d: 1, floor: 1.5, metric: 'swayRange' }] },
  { label: 'Trunk lean to one side', better: 'even', side: 'toward', words: ['closer to upright', 'further from upright'], alts: [{ get: leanToFirst, unit: '°', d: 1, floor: 1.5, metric: 'leanSide' }] },
  { label: 'Pelvic tilt range', better: null, alts: [{ get: saved('pelvicRange'), unit: '°', d: 1, floor: 2, metric: 'pelvicRange' }] },
  { label: 'Stance width', better: null, alts: [
    { get: saved('stanceWidthCm'), unit: 'cm', d: 0, floor: 3, metric: 'stanceWidth' },
    { get: asPercent(saved('stanceWidth')), unit: '% of leg length', d: 0, floor: 3, metric: 'stanceWidth' }] },
];
/* The same on stairs, going up and coming down apart. A quicker pace and legs that take more
   equal turns are the usual aim; knee bend and trunk lean are reported without a verdict. */
for (const [W, Way] of [['Up', 'Going up'], ['Down', 'Coming down']]) {
  const pre = Way + ': ';
  PROGRESS.push(
    { stairs: true, label: pre + 'pace', hint: 'steps of the stairs each minute', better: 'up', alts: [{ get: saved('stPace' + W), unit: 'steps/min', d: 0, floor: 4, metric: 'stPace' + W }] },
    { stairs: true, label: pre + 'step time, difference between the legs', better: 'even', side: 'longer on', words: ['more even', 'less even'], alts: [{ get: legDifference('stStepTime' + W), unit: '%', d: 0, floor: 15, metric: 'stStepTimeDiff' + W }] },
    { stairs: true, label: pre + 'time on a step, difference between the legs', better: 'even', side: 'longer on', words: ['more even', 'less even'], alts: [{ get: legDifference('stStance' + W), unit: '%', d: 0, floor: 12, metric: 'stStanceDiff' + W }] },
    { stairs: true, label: pre + 'peak knee bend', limb: true, better: null, alts: [{ get: firstLimb('stKneePeak' + W), unit: '°', d: 0, floor: 6, metric: 'stKneePeak' + W }] },
    { stairs: true, label: pre + 'trunk forward lean', better: null, alts: [{ get: saved('stLeanFwd' + W), unit: '°', d: 1, floor: 2, metric: 'stLeanFwd' + W }] },
    { stairs: true, label: pre + 'trunk sway, side to side', better: 'down', alts: [{ get: saved('stSway' + W), unit: '°', d: 1, floor: 1.5, metric: 'stSway' + W }] });
}
/* And on a bike. One recording measures the leg toward the camera, so each leg has rows of its own,
   which show once that leg has been filmed at both visits. Nothing here is called better or worse
   except a steadier rhythm: the rate depends on the resistance, and the right angles on the bike's set-up. */
PROGRESS.push(
  { cycle: true, label: 'Pedalling rate', hint: 'turns of the pedals each minute', better: null, alts: [{ get: saved('cyCadence'), unit: 'turns/min', d: 0, floor: 3, metric: 'cyCadence' }] },
  { cycle: true, label: 'Change from turn to turn', hint: 'how much the time of a turn differs from the one before', better: 'down', alts: [{ get: saved('cyUneven'), unit: '%', d: 1, floor: 1.5, metric: 'cyUneven' }] });
for (const [get, limb] of [[firstLimb, true], [secondLimb, 'b']]) {
  PROGRESS.push(
    { cycle: true, label: 'Knee bend at its most', limb, better: null, alts: [{ get: get('cyKneeTop'), unit: '°', d: 0, floor: 5, metric: 'cyKneeTop' }] },
    { cycle: true, label: 'Knee bend at its least', limb, better: null, alts: [{ get: get('cyKneeBottom'), unit: '°', d: 0, floor: 5, metric: 'cyKneeBottom' }] },
    { cycle: true, label: 'Hip range', limb, better: null, alts: [{ get: get('cyHipRange'), unit: '°', d: 0, floor: 5, metric: 'cyHipRange' }] },
    { cycle: true, label: 'Ankle movement', limb, better: null, alts: [{ get: get('cyAnkleRange'), unit: '°', d: 0, floor: 5, metric: 'cyAnkleRange' }] });
}
PROGRESS.push({ cycle: true, label: 'Trunk forward lean on the bike', better: null, alts: [{ get: saved('cyLean'), unit: '°', d: 1, floor: 2, metric: 'cyLean' }] });
const CALLS = {
  better: { word: 'Better', mark: '✓', tone: 'good' },
  worse: { word: 'Worse', mark: '!', tone: 'bad' },
  same: { word: 'No clear change', mark: '≈', tone: '' },
  higher: { word: 'Higher', mark: '↑', tone: '' },
  lower: { word: 'Lower', mark: '↓', tone: '' },
};

/** Compare an earlier value a with a later value b for one measure. */
function readChange(row, alt, a, b) {
  const size = (v) => (row.better === 'even' ? Math.abs(v) : v);
  const delta = size(b) - size(a);
  if (Math.abs(delta) < alt.floor) return { call: 'same', delta };
  if (!row.better) return { call: delta > 0 ? 'higher' : 'lower', delta };
  return { call: (row.better === 'up' ? delta > 0 : delta < 0) ? 'better' : 'worse', delta };
}

function progressSection(mine, pickMetric) {
  const wrap = el('section', { class: 'section prog', 'aria-labelledby': 'h-progress' }, el('h2', { id: 'h-progress', text: 'Progress' }));
  const visits = visitsOf(mine);
  if (visits.length < 2) {
    wrap.append(el('p', { class: 'lede', text: 'One visit is saved for this patient so far. After a second visit is saved, this shows what got better, what got worse and what did not clearly change.' }));
    return wrap;
  }
  const dates = visits.map((v) => v.date);
  let from = dates.includes(S.history.from) ? S.history.from : dates[0];
  let to = dates.includes(S.history.to) ? S.history.to : dates[dates.length - 1];
  if (from >= to) { from = dates[0]; to = dates[dates.length - 1]; }
  const va = visits.find((v) => v.date === from), vb = visits.find((v) => v.date === to);
  const L = limbs(vb.list[vb.list.length - 1].side);

  const withUnit = (v, alt) => v.toFixed(alt.d) + (alt.unit === '°' || alt.unit.charAt(0) === '%' ? '' : ' ') + alt.unit;
  // A size of change, without trailing zeros: "7 points", "0.27 m/s", "2°".
  const amount = (v, alt) => { const n = String(+Math.abs(v).toFixed(alt.d)); return alt.unit.charAt(0) === '%' ? n + (n === '1' ? ' point' : ' points') : n + (alt.unit === '°' ? '' : ' ') + alt.unit; };
  const sideName = (v) => (L.sided ? (v > 0 ? 'prosthetic' : 'intact') : (v > 0 ? 'left' : 'right'));
  const shown = (row, alt, v) => (row.better === 'even' ? withUnit(Math.abs(v), alt) : withUnit(v, alt));
  const sideWords = (row, alt, v) => (Math.abs(v) < 0.5 * Math.pow(10, -alt.d) ? 'the same on both sides' : row.side + ' the ' + sideName(v) + ' side');

  // Metres per second from floor marks at one visit and from height at the other are not the same
  // measurement. Speed is then compared in leg lengths, which needs no scale.
  const scales = (v) => [...new Set(v.use.filter((x) => isNum((x.m || {}).speedMps)).map(scaleOf))];
  const sa = scales(va), sb = scales(vb), mixedScale = sa.length > 0 && sb.length > 0 && (sa.length > 1 || sb.length > 1 || sa[0] !== sb[0]);
  const rows = [];
  for (const row of PROGRESS) {
    const alt = row.alts.find((x) => !(mixedScale && x.metric === 'speedMps') && isNum(visitValue(va, x.get)) && isNum(visitValue(vb, x.get)));
    if (!alt) continue;
    const a = visitValue(va, alt.get), b = visitValue(vb, alt.get);
    const series = visits.map((v) => ({ date: v.date, v: visitValue(v, alt.get) })).filter((p) => isNum(p.v));
    rows.push({ row, alt, a, b, series, read: readChange(row, alt, a, b) });
  }

  const option = (v) => ({ value: v.date, text: niceDate(v.date, true) + (v.notes.length ? ' · ' + v.notes.join(', ').slice(0, 28) : '') });
  const pick = (label, id, value, list, fn) => el('div', { class: 'field' }, el('label', { for: id, text: label }),
    el('select', { id, on: { change: (e) => fn(e.target.value) } }, list.map((o) => el('option', { value: o.value, selected: o.value === value, text: o.text }))));
  wrap.append(el('div', { class: 'toolbar' },
    pick('Compare the visit of', 'h-from', from, visits.slice(0, -1).map(option), (v) => { S.history.from = v; S.history.to = v >= to ? dates[dates.length - 1] : to; renderHistory(); }),
    pick('with the visit of', 'h-to', to, visits.slice(1).map(option), (v) => { S.history.to = v; S.history.from = v <= from ? dates[0] : from; renderHistory(); })));

  if (!rows.length) {
    wrap.append(el('p', { class: 'lede', text: 'These two visits have no measure in common, most likely because one was filmed from the side and the other from the front, or one was a walk and the other stairs or cycling. Pick two visits that measured the same thing, filmed the same way.' }));
    return wrap;
  }
  const count = (c) => rows.filter((r) => r.read.call === c).length;
  const days = Math.round(dayNumber(to) - dayNumber(from)), span = days >= 14 ? Math.round(days / 7) + ' weeks' : days + (days === 1 ? ' day' : ' days');
  const other = count('higher') + count('lower');
  wrap.append(el('p', { class: 'p-sum' },
    el('strong', { text: count('better') + ' better, ' + count('worse') + ' worse, ' + count('same') + ' with no clear change' }),
    (other ? ', ' + other + ' changed without a better-or-worse reading' : '') + '. ' + niceDate(from, from.slice(0, 4) !== to.slice(0, 4)) + ' to ' + niceDate(to, true) + ', ' + span + ' apart.'));
  for (const v of [va, vb]) if (v.poor) wrap.append(el('p', { class: 'note', text: 'Tracking was poor at the ' + niceDate(v.date) + ' visit, so its numbers are less dependable.' }));
  if (mixedScale && rows.some((r) => r.alt.metric === 'speed')) wrap.append(el('p', { class: 'note', text: 'Walking speed is compared in leg lengths here: these two visits were not scaled the same way (floor marks at one, the patient’s height at the other), so their metres per second do not compare.' }));
  const levelled = (v) => v.use.some(levelOf), leans = rows.some((r) => r.alt.metric === 'leanFwd' || r.alt.metric === 'leanSide');
  if (leans && levelled(va) !== levelled(vb)) wrap.append(el('p', { class: 'note', text: 'The camera’s level was checked at the ' + niceDate((levelled(va) ? va : vb).date) + ' visit and not at the ' + niceDate((levelled(va) ? vb : va).date) + ' visit, so a change in trunk lean may come partly from the camera.' }));

  const list = (some) => el('div', { class: 'prows', role: 'list' }, some.map((r) => {
    const { row, alt, a, b, read } = r, c = CALLS[read.call];
    const name = row.limb ? row.label + ', ' + (row.limb === 'b' ? L.B : L.A).toLowerCase() + ' leg' : row.label;
    const detail = read.call === 'same' ? 'within about ' + amount(alt.floor, alt)
      : row.better === 'even' ? amount(read.delta, alt) + ' ' + row.words[read.delta < 0 ? 0 : 1]
      : (read.delta > 0 ? '+' : '−') + amount(read.delta, alt);
    const under = row.better === 'even'
      ? (sideWords(row, alt, a) === sideWords(row, alt, b) ? sideWords(row, alt, b) : 'was ' + sideWords(row, alt, a) + ', now ' + sideWords(row, alt, b))
      : row.hint || '';
    return el('div', { class: 'prow', role: 'listitem' },
      el('div', { class: 'p-name' },
        el('button', { class: 'p-link', type: 'button', title: 'Show this measure on the chart below', text: name, on: { click: () => pickMetric(alt.metric) } }),
        under ? el('span', { class: 'p-under', text: under }) : null),
      sparkline(r.series, from, to, row.better === 'even'),
      el('div', { class: 'p-vals' }, el('span', { text: shown(row, alt, a).replace(/ .*$/, '') }), el('span', { class: 'p-arrow', 'aria-hidden': 'true', text: '→' }), el('span', { class: 'sr', text: ' to ' }), el('b', { text: shown(row, alt, b) })),
      el('div', { class: 'p-call' }, el('span', { class: 'p-mark ' + c.tone, 'aria-hidden': 'true', text: c.mark }), el('div', {}, el('b', { text: c.word }), el('span', { class: 'p-under', text: detail }))));
  }));
  // Walking on the level first, then the stairs under a heading of their own.
  const level = rows.filter((r) => !r.row.stairs && !r.row.cycle), stairs = rows.filter((r) => r.row.stairs), bike = rows.filter((r) => r.row.cycle);
  if (level.length) wrap.append(list(level));
  if (stairs.length) wrap.append(el('h3', { class: 'sub', text: 'On stairs' }), list(stairs));
  if (bike.length) wrap.append(el('h3', { class: 'sub', text: 'Cycling' }), list(bike));

  wrap.append(el('details', { class: 'method' },
    el('summary', { text: 'How these calls are made' }),
    el('p', { text: 'Each measure is compared between the two visits picked above. Where a visit has more than one saved session, their average is used, leaving out sessions with poor tracking when the visit has better ones. The small line beside each measure shows every visit, with the two compared visits as solid dots.' }),
    el('p', { text: 'A change is called only when it is bigger than a rough allowance for measuring error: 0.05 m/s for speed, 3 steps a minute for cadence, 5 points for differences between the legs (8 for step length), 3 points for double support, 1 point for stride variability, 5° for knee range and about 2° for trunk angles. Anything smaller is shown as no clear change. The allowances are working values, informed by published tests of video gait analysis and by this tool’s checks on simulated walkers. They have not been validated on patients.' }),
    el('p', { text: 'Better means a move in the direction rehabilitation usually aims for: faster walking, smaller differences between the legs, less double support, a steadier rhythm, less trunk sway. Cadence, joint ranges, forward lean, pelvic tilt and stance width are reported as higher or lower without a verdict, because the right direction depends on the patient. Whether a change matters is a clinical judgement.' }),
    rows.some((r) => r.row.stairs) ? el('p', { text: 'On stairs, a quicker pace and legs that take more equal turns are read as better, with wider allowances: 4 steps a minute for pace, 12 points for differences between the legs and 6° for knee bend, because one or two flights hold few steps and a foot’s landing on a step is timed less exactly than on level ground. A change from one step at a time to foot over foot shows in the list of sessions, not here.' }) : null,
    rows.some((r) => r.row.cycle) ? el('p', { text: 'On a bike, only a steadier rhythm from turn to turn is read as better. The pedalling rate and the knee, hip and ankle angles are reported as higher or lower without a verdict: the rate depends on the resistance, and the angles on the saddle height, so compare only recordings made on the same bike with the same settings. Each leg is compared with itself, from recordings where it was the leg toward the camera. The allowances are 3 turns a minute, 1.5 points for the change from turn to turn, and 5° for the angles.' }) : null));
  return wrap;
}

/** Every visit's value for one measure as a small line; the two compared visits are solid dots. */
function sparkline(series, from, to, absolute) {
  const box = el('span', { class: 'p-spark' });
  if (series.length < 2) return box;
  const W = 124, H = 32, pad = 5;
  const xs = series.map((p) => dayNumber(p.date)), ys = series.map((p) => (absolute ? Math.abs(p.v) : p.v));
  const x0 = Math.min(...xs), x1 = Math.max(...xs);
  let y0 = Math.min(...ys), y1 = Math.max(...ys);
  if (y1 - y0 < 1e-9) { y0 -= 1; y1 += 1; }
  const X = (d) => pad + (W - 2 * pad) * (x1 === x0 ? 0.5 : (d - x0) / (x1 - x0));
  const Y = (v) => pad + (H - 2 * pad) * (1 - (v - y0) / (y1 - y0));
  const svg = sv('svg', { width: W, height: H, viewBox: '0 0 ' + W + ' ' + H, 'aria-hidden': 'true' });
  svg.append(sv('path', { d: series.map((p, i) => (i ? 'L' : 'M') + X(xs[i]).toFixed(1) + ',' + Y(ys[i]).toFixed(1)).join(''), fill: 'none', stroke: 'var(--ink-2)', 'stroke-width': 1.5, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
  series.forEach((p, i) => {
    const key = p.date === from || p.date === to;
    svg.append(sv('circle', { cx: X(xs[i]).toFixed(1), cy: Y(ys[i]).toFixed(1), r: key ? 3.6 : 2.2, fill: key ? 'var(--ink)' : 'var(--paper)', stroke: key ? 'var(--paper)' : 'var(--ink-2)', 'stroke-width': key ? 1.5 : 1.2 }));
  });
  box.append(svg);
  return box;
}

/* ------------------------------------------------------------------ both legs on the bike */
/* A ride measures the leg toward the camera, so the two legs of one visit come from two rides, one
   filmed from each side. This lays them side by side. */

/** The visits at which this patient was filmed on the bike from each side, newest first. For each
    leg the newest ride of that day is taken, leaving out one whose tracking was poor when the day has a better one. */
function bikePairs(mine) {
  const days = new Map();
  for (const s of mine) {
    const leg = activityOf(s) === 'cycle' && s.cycle ? s.cycle.leg : null;
    if (leg !== 'L' && leg !== 'R') continue;
    if (!days.has(s.date)) days.set(s.date, {});
    const day = days.get(s.date), had = day[leg], poor = (x) => !!(x.q && x.q.level === 'bad');
    if (!had || (poor(had) && !poor(s)) || (poor(had) === poor(s) && String(s.savedAt) >= String(had.savedAt))) day[leg] = s;
  }
  return [...days.keys()].sort().reverse().filter((d) => days.get(d).L && days.get(d).R).map((date) => ({ date, L: days.get(date).L, R: days.get(date).R }));
}
/** One pair of rides read for showing: which is the first limb's, the measures of each, and the curves. */
function bikeSides(pair) {
  const later = String(pair.L.savedAt) > String(pair.R.savedAt) ? pair.L : pair.R, L = limbs(later.side);
  const A = pair[L.a], B = pair[L.b];
  const of = (s, key) => { const v = (s.m || {})[key + s.cycle.leg]; return isNum(v) ? v : null; };
  const rate = (s) => { const v = (s.m || {}).cyCadence; return isNum(v) ? v : null; };
  const flat = new Array(101).fill(0);
  // A curve saved in whole degrees (as version 0.3.0 did) is evened out over five points round the turn, so that it does not draw as steps.
  const even = (c) => (c.every((v) => v === Math.round(v)) ? c.map((_, k) => { let sum = 0; for (let j = -2; j <= 2; j++) sum += c[((k + j) % 100 + 100) % 100]; return sum / 5; }) : c);
  const curve = (s, joint) => { const c = (s.curves || {})[joint + 'Cy' + s.cycle.leg]; return Array.isArray(c) && c.length === 101 && c.every(isNum) ? { mean: even(c), sd: flat, n: (s.cycle && s.cycle.turns) || 1 } : null; };
  const measures = [
    ['cyKneeTop', 'Knee bend at its most'], ['cyKneeBottom', 'Knee bend at its least'], ['cyKneeRange', 'Knee bend range'],
    ['cyHipRange', 'Hip range'], ['cyAnkleRange', 'Ankle movement'],
  ].map(([key, label]) => ({ key, label, unit: '°', d: 0, a: of(A, key), b: of(B, key), more: 'larger' })).filter((r) => isNum(r.a) && isNum(r.b));
  const ra = rate(A), rb = rate(B);
  // Rates more than a tenth apart: the rides were not alike, and the joints move differently at different rates.
  const unlike = isNum(ra) && isNum(rb) && Math.abs(ra - rb) > 0.1 * (ra + rb) / 2;
  return { date: pair.date, L, A, B, ra, rb, unlike, measures, of, curve };
}
function bikeSidesSection(mine) {
  const pairs = bikePairs(mine);
  if (!pairs.length) return null;
  const x = bikeSides(pairs.find((p) => p.date === S.history.pair) || pairs[0]), L = x.L;
  const wrap = el('section', { class: 'section', id: 'h-sides', 'aria-labelledby': 'h-sides-title' }, el('h2', { id: 'h-sides-title', text: 'Both legs on the bike' }));
  if (pairs.length > 1) {
    wrap.append(el('div', { class: 'toolbar' }, el('div', { class: 'field' }, el('label', { for: 'h-pair', text: 'Visit' }),
      el('select', { id: 'h-pair', on: { change: (e) => { S.history.pair = e.target.value; renderHistory(); const again = $('#h-sides'); if (again) again.scrollIntoView({ block: 'start' }); } } },
        pairs.map((p) => el('option', { value: p.date, selected: p.date === x.date, text: niceDate(p.date, true) }))))));
  }
  const turns = (v) => (isNum(v) ? v.toFixed(0) : '–');
  wrap.append(el('p', { class: 'lede', text: 'On ' + niceDate(x.date, true) + ' this patient was filmed on the bike from each side. Each leg comes from its own ride: the ' + L.aLong + ' leg at ' + turns(x.ra) + ' turns a minute, the ' + L.bLong + ' leg at ' + turns(x.rb) + '.' }));
  if (x.unlike) {
    wrap.append(el('p', { class: 'callout' }, el('strong', { text: 'The two rides were at different rates: ' + turns(x.ra) + ' and ' + turns(x.rb) + ' turns a minute.' }),
      ' How far the joints move changes with the rate and the resistance, so part of a difference between the legs can come from the rides and not from the legs. To compare the legs fairly, ride at the same resistance and about the same rate for both.'));
  }
  if (x.measures.length) wrap.append(differenceChart(x.measures, L, { title: 'Side-to-side differences on the bike', degrees: true, more: ' Each side comes from its own ride.' }));
  const cyc = { one: 'turn', many: 'turns', axis: 'share of one turn of the pedals, from the foot’s highest point round to the next', axisShort: 'share of one turn, top to top' };
  const series = (joint) => [{ name: L.A + ' leg', color: 'var(--p)', curve: x.curve(x.A, joint) }, { name: L.B + ' leg', color: 'var(--i)', curve: x.curve(x.B, joint) }];
  for (const [joint, title, sub, free] of [
    ['knee', 'Knee bend, both legs', '0° is a straight knee. Each line is the average of that leg’s ride.', false],
    ['hip', 'Hip bend, both legs', 'The angle between thigh and trunk: 0° is the thigh in line with the trunk. Each line is the average of that leg’s ride.', false],
    ['ankle', 'Ankle, both legs', 'The angle between shin and foot. This is the roughest of the three: it rests on where the tracking puts the toes, which a shoe hides.', true]]) {
    const s = series(joint);
    if (s[0].curve && s[1].curve) wrap.append(cycleChart(Object.assign({ title, sub, series: s, free, plain: true }, cyc)));
  }
  wrap.append(el('p', { class: 'note', style: 'margin-top:14px', text: 'Each side is measured in its own recording, with the camera on that side, so this sets two rides next to each other and not two legs in the same turn of the pedals. Treat a difference smaller than about 5 degrees as within what the video can show.' }));
  return wrap;
}
