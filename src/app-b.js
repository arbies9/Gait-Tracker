/* Gait Tracker app, part B: the skeleton overlay and the charts. */

/* ------------------------------------------------------------------ skeleton overlay and replay */
const BONES = [[11, 12], [11, 23], [12, 24], [23, 24], [11, 13], [13, 15], [12, 14], [14, 16],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31], [24, 26], [26, 28], [28, 30], [30, 32], [28, 32]];
const cssVar = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
const legOf = (j) => (j >= 25 ? (j % 2 ? 'L' : 'R') : null);

function drawPose(ctx, pose, W, opt) {
  const L = (opt && opt.limbs) || limbs(), fixed = opt && opt.colors, colA = fixed ? fixed[0] : cssVar('--p'), colB = fixed ? fixed[1] : cssVar('--i');
  // About 3 screen pixels thick, however much the picture is scaled down to fit the stage.
  // A picture that is saved to a file gives its own thickness (opt.lw) and colours (opt.colors), and
  // says which leg is which (opt.limbs) once, so a change on the form part-way cannot swap the colours.
  const cv = ctx.canvas, shown = cv && cv.clientWidth ? Math.max(cv.width / cv.clientWidth, cv.height / Math.max(1, cv.clientHeight)) : W / 420;
  const lw = opt && opt.lw ? opt.lw : clamp(3 * shown, 2, 18);
  const colorOf = (a, b) => { const s = legOf(b) || legOf(a); return !s ? '#f2f2ee' : (s === L.a ? colA : colB); };
  // opt.faint: a leg the camera cannot see (behind a bike). The model's guess at it is shown as a thin broken line, not as a measurement.
  const faint = (opt && opt.faint) || null;
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  for (const pass of [0, 1]) {
    for (const [a, b] of BONES) {
      const p = pose[a], q = pose[b];
      ctx.beginPath(); ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]);
      if (faint && (legOf(b) || legOf(a)) === faint) {
        if (pass === 1) { ctx.strokeStyle = 'rgba(242,242,238,0.5)'; ctx.lineWidth = Math.max(1, lw * 0.5); ctx.setLineDash([lw * 1.2, lw * 1.8]); ctx.stroke(); ctx.setLineDash([]); }
        continue;
      }
      if (pass === 0) { ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = lw + 3; }
      else { ctx.strokeStyle = opt && opt.dim ? 'rgba(242,242,238,0.45)' : colorOf(a, b); ctx.lineWidth = lw; ctx.globalAlpha = Math.min(p[2], q[2]) < 0.5 ? 0.55 : 1; }
      ctx.stroke(); ctx.globalAlpha = 1;
    }
  }
  const dot = (j, r) => { ctx.beginPath(); ctx.arc(pose[j][0], pose[j][1], r, 0, 7); ctx.fillStyle = '#f2f2ee'; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.stroke(); };
  if (!(opt && opt.dim)) for (const j of [23, 24, 25, 26, 27, 28, 11, 12]) if (!(faint && legOf(j) === faint)) dot(j, lw * 0.9);
  dot(0, lw * 1.6);
  // A bar under a foot while the engine says it is on the ground: a check you can see.
  if (opt && opt.down) {
    for (const s of ['L', 'R']) {
      if (!opt.down[s]) continue;
      const heel = pose[s === 'L' ? 29 : 30], toe = pose[s === 'L' ? 31 : 32];
      const y = Math.max(heel[1], toe[1]) + lw * 2.5;
      ctx.beginPath(); ctx.moveTo(Math.min(heel[0], toe[0]) - lw, y); ctx.lineTo(Math.max(heel[0], toe[0]) + lw, y);
      ctx.strokeStyle = 'rgba(0,0,0,0.55)'; ctx.lineWidth = lw * 2 + 3; ctx.stroke();
      ctx.strokeStyle = s === L.a ? colA : colB; ctx.lineWidth = lw * 2; ctx.stroke();
    }
  }
}

const Replay = (() => {
  let raf = 0, playing = false, slow = false, t = 0, lastNow = 0;
  const video = () => $('#video'), canvas = () => $('#overlay');
  const track = () => (S.capture && S.capture.tracks ? S.capture.tracks[S.capture.pick || 0] : null);
  /** Where a tracked person is at one moment. Between two readings that are close together in time
      the joints are placed part-way between them, so the skeleton moves smoothly over frames the
      tracking did not get to (a slow computer skips some). Across a longer gap nothing is made up. */
  function poseAt(tr, time) {
    const ts = tr.times;
    let lo = 0, hi = ts.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= time) lo = m; else hi = m; }
    const gap = ts[hi] - ts[lo];
    if (time > ts[lo] && time < ts[hi] && gap <= 0.25) {
      const a = tr.poses[lo], b = tr.poses[hi], f = (time - ts[lo]) / gap;
      return a.map((p, j) => [p[0] + (b[j][0] - p[0]) * f, p[1] + (b[j][1] - p[1]) * f, Math.min(p[2], b[j][2])]);
    }
    const k = Math.abs(ts[hi] - time) < Math.abs(ts[lo] - time) ? hi : lo;
    return Math.abs(ts[k] - time) <= 0.12 ? tr.poses[k] : null;
  }
  /** On a bike: which leg is hidden, and whether the model called the visible leg by the other leg's name. */
  function seated() {
    const r = S.result, c = r && r.ok && r.activity === 'cycle' ? r.cycling : null;
    if (!c) return null;
    return { faint: c.leg === 'L' ? 'R' : 'L', renamed: !!(r.quality.trackedAs && r.quality.trackedAs !== c.leg) };
  }
  const SWAPS = [[1, 4], [2, 5], [3, 6], [7, 8], [9, 10], [11, 12], [13, 14], [15, 16], [17, 18], [19, 20], [21, 22], [23, 24], [25, 26], [27, 28], [29, 30], [31, 32]];
  const swapSides = (pose) => { const out = pose.slice(); for (const [a, b] of SWAPS) { out[a] = pose[b]; out[b] = pose[a]; } return out; };
  function downAt(time) {
    const f = S.result && S.result.footfalls;
    if (!f) return null;
    const on = (bars) => bars.some((b) => time >= b.t0 && time <= b.t1);
    return { L: on(f.L), R: on(f.R) };
  }
  function size(W, H) { const c = canvas(); if (c.width !== W || c.height !== H) { c.width = W; c.height = H; } }
  /** Draw whatever belongs on the stage at time `time`. */
  /** Before any video is chosen: one frame of the simulated walker, as a picture of what tracking looks like. */
  let idlePose = null;
  function idle() {
    const W = 960, H = 600;
    size(W, H);
    const ctx = canvas().getContext('2d');
    ctx.clearRect(0, 0, W, H);
    try {
      if (!idlePose) { const demo = Synth.simulate({ view: 'side', passes: 1, stridesPerPass: 2, fps: 30 }); idlePose = demo.frames[Math.floor(demo.frames.length * 0.46)].poses[0]; }
      const ys = idlePose.map((p) => p[1]), xs = idlePose.map((p) => p[0]);
      const k = 0.66 * H / (Math.max(...ys) - Math.min(...ys)), cx = (Math.max(...xs) + Math.min(...xs)) / 2, cy = (Math.max(...ys) + Math.min(...ys)) / 2;
      drawPose(ctx, idlePose.map((p) => [0.19 * W + (p[0] - cx) * k, 0.5 * H + (p[1] - cy) * k, p[2]]), W, { down: { L: true, R: false } });
    } catch (e) { /* decoration only */ }
  }
  function paint(time) {
    const cap = S.capture, c = canvas();
    if (!cap) { if (!S.source) idle(); else c.getContext('2d').clearRect(0, 0, c.width, c.height); return; }
    size(cap.W, cap.H);
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, cap.W, cap.H);
    if (!S.source || S.source.kind !== 'video') {
      ctx.fillStyle = '#101214'; ctx.fillRect(0, 0, cap.W, cap.H);
      // An example has no video behind it. Where it shows stairs, they are drawn in, so the figure is not climbing thin air.
      if (cap.backdrop) {
        const shown = c.clientWidth ? Math.max(c.width / c.clientWidth, c.height / Math.max(1, c.clientHeight)) : cap.W / 420;
        ctx.strokeStyle = 'rgba(242,242,238,0.3)'; ctx.lineWidth = clamp(1.5 * shown, 1.5, 9); ctx.lineJoin = 'round'; ctx.lineCap = 'round';
        for (const line of cap.backdrop) { ctx.beginPath(); line.forEach((q, i) => (i ? ctx.lineTo(q[0], q[1]) : ctx.moveTo(q[0], q[1]))); ctx.stroke(); }
      }
    }
    draw(ctx, time);
  }
  /** The tracking at one moment, in the recording's own pixels: anyone else in grey, the walker in
      colour, and a bar under each foot that was measured as on the ground. */
  function draw(ctx, time, opt) {
    const cap = S.capture, tr = track();
    if (!cap) return;
    (cap.tracks || []).forEach((other) => { if (other !== tr && other.duration >= 1) { const p = poseAt(other, time); if (p) drawPose(ctx, p, cap.W, Object.assign({ dim: true }, opt)); } });
    if (tr) { const p = poseAt(tr, time), bike = seated(); if (p) drawPose(ctx, bike && bike.renamed ? swapSides(p) : p, cap.W, Object.assign({ down: downAt(time), faint: bike ? bike.faint : null }, opt)); }
  }
  /** Poses arriving while tracking is still running. */
  function live(poses, W, H) {
    size(W, H);
    const ctx = canvas().getContext('2d');
    ctx.clearRect(0, 0, W, H);
    for (const p of poses) drawPose(ctx, p, W, {});
  }
  // One player for all three sources. With a video, the video element keeps the time; with a
  // camera recording or an example there is no video, so the time is kept here.
  const isVideo = () => !!(S.source && S.source.kind === 'video');
  const now = () => (isVideo() ? video().currentTime : t);
  const isPlaying = () => (isVideo() ? !video().paused && !video().ended : playing);
  function syncPlayer() {
    const r = $('#scrub');
    if (!r || !S.capture) return;
    r.max = S.capture.duration.toFixed(2); r.value = now().toFixed(2);
    $('#play').textContent = isPlaying() ? 'Pause' : 'Play';
    $('#clock').textContent = now().toFixed(1) + ' s';
    const sl = $('#slow'); sl.setAttribute('aria-pressed', String(slow)); sl.textContent = slow ? 'Slow motion: on' : 'Slow motion';
  }
  function loop(stamp) {
    raf = 0;
    if (S.job) return;
    if (!isVideo() && playing && S.capture) {
      t += Math.min(0.1, (stamp - lastNow) / 1000) * (slow ? 0.25 : 1); lastNow = stamp;
      if (t > S.capture.duration) t = 0;
    }
    paint(now()); syncPlayer();
    if (isPlaying()) raf = requestAnimationFrame(loop);
  }
  function refresh() {
    cancelAnimationFrame(raf); raf = 0;
    if (S.job) return;
    paint(now()); syncPlayer();
    if (isPlaying()) { lastNow = performance.now(); raf = requestAnimationFrame(loop); }
  }
  function play(on) {
    if (S.job) return;        // the video is being read or copied; leave it alone
    if (isVideo()) { const v = video(); v.playbackRate = slow ? 0.25 : 1; if (on) { if (v.ended) v.currentTime = 0; v.play().catch(() => {}); } else v.pause(); }
    else { playing = on; lastNow = performance.now(); }
    refresh();
  }
  function seek(time) { if (S.job) return; if (isVideo()) video().currentTime = time; else t = time; refresh(); }
  function setSlow(on) { slow = on; if (isVideo()) video().playbackRate = slow ? 0.25 : 1; syncPlayer(); }
  function reset() { playing = false; t = 0; cancelAnimationFrame(raf); raf = 0; }
  return { paint, draw, live, refresh, play, seek, reset, setSlow, get time() { return now(); }, get playing() { return isPlaying(); }, get slow() { return slow; } };
})();

/* ------------------------------------------------------------------ chart frame: title, legend, tooltip, table view */
function legendEl(items, box) {
  return el('div', { class: 'legend' }, items.map((it) => el('span', {}, el('i', { class: box ? 'box' : '', style: '--c:' + it.color }), it.name)));
}
function tableEl(head, rows) {
  return el('table', {},
    el('thead', {}, el('tr', {}, head.map((h) => el('th', { class: h.num ? 'num' : '', text: h.text })))),
    el('tbody', {}, rows.map((r) => el('tr', {}, r.map((c, i) => {
      const td = el('td', { class: head[i].num ? 'num' : '' });
      if (c && typeof c === 'object' && c.color) td.append(el('span', { class: 'sw', style: '--c:' + c.color }), c.text); else td.textContent = c === null || c === undefined ? '–' : String(c);
      return td;
    })))));
}
/**
 * A chart with a heading, optional legend, a plot that redraws to fit its width, a tooltip,
 * and a "Show as table" switch so every value can be read without hovering.
 */
function chartFigure(o) {
  const plot = el('div', { class: 'plot' + (o.scroll ? ' scroll' : '') });
  const tipBox = el('div', { class: 'tip', hidden: true });
  const tblWrap = el('div', { class: 'tbl-wrap', hidden: true });
  const toggle = o.table ? el('button', { class: 'btn quiet small table-toggle', type: 'button', 'aria-expanded': 'false', text: 'Show as table' }) : null;
  if (toggle) toggle.addEventListener('click', () => {
    const open = tblWrap.hidden;
    if (open && !tblWrap.firstChild) tblWrap.append(o.table());
    tblWrap.hidden = !open; toggle.setAttribute('aria-expanded', String(open)); toggle.textContent = open ? 'Hide table' : 'Show as table';
  });
  const tip = {
    show(x, y, nodes) {
      tipBox.replaceChildren(...nodes); tipBox.hidden = false;
      const w = tipBox.offsetWidth, total = plot.scrollWidth;
      tipBox.style.left = clamp(x, w / 2 + 2, Math.max(w / 2 + 2, total - w / 2 - 2)) + 'px';
      tipBox.style.top = Math.max(y, tipBox.offsetHeight + 12) + 'px';
    },
    hide() { tipBox.hidden = true; },
  };
  let lastW = 0;
  const redraw = () => {
    const w = Math.floor(plot.clientWidth);
    if (w < 60 || w === lastW) return;
    lastW = w; plot.replaceChildren(); o.draw(plot, w, tip); plot.append(tipBox);
  };
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(redraw).observe(plot); else setTimeout(redraw, 0);
  const fig = el('figure', { class: 'chart' },
    el('div', { class: 'chart-head' }, el('h3', { text: o.title }), toggle),
    o.sub ? el('p', { class: 'chart-sub', text: o.sub }) : null,
    o.legend ? legendEl(o.legend, o.legendBox) : null, plot, tblWrap);
  fig._chart = o;       // the Excel file draws the same chart again, as a picture
  return fig;
}
const tipRow = (color, value, name) => el('div', { class: 'row' }, color ? el('i', { style: '--c:' + color }) : null, el('b', { text: value }), ' ' + name);
function niceStep(range, target) {
  const raw = range / Math.max(1, target), mag = Math.pow(10, Math.floor(Math.log10(raw))), n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * mag;
}
/** Let a plot be explored with the pointer or the arrow keys; calls at(xPixel) or at(null). */
function crosshair(svg, x0, x1, at) {
  let cur = null;
  const move = (px) => { cur = clamp(px, x0, x1); at(cur); };
  svg.addEventListener('pointermove', (e) => { const r = svg.getBoundingClientRect(); move(e.clientX - r.left); });
  svg.addEventListener('pointerdown', (e) => { const r = svg.getBoundingClientRect(); move(e.clientX - r.left); });
  svg.addEventListener('pointerleave', () => { cur = null; at(null); });
  svg.setAttribute('tabindex', '0');
  svg.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    move((cur === null ? (x0 + x1) / 2 : cur) + (e.key === 'ArrowRight' ? 1 : -1) * (x1 - x0) / 50);
  });
  svg.addEventListener('blur', () => { cur = null; at(null); });
}

/* ------------------------------------------------------------------ chart: foot contact timeline */
function footfallChart(r, L) {
  const f = r.footfalls, cA = 'var(--p)', cB = 'var(--i)', stairs = r.activity === 'stairs';
  // On stairs a foot is "down" on a step as well as on the floor at either end.
  const where = stairs ? 'down' : 'on the ground';
  const rows = [{ name: L.A + ' foot ' + where, short: L.A, color: cA, bars: f[L.a] }, { name: L.B + ' foot ' + where, short: L.B, color: cB, bars: f[L.b] }];
  const t0 = Math.min(...f.passes.map((p) => p.t0)), t1 = Math.max(...f.passes.map((p) => p.t1));
  const all = rows.flatMap((row, ri) => row.bars.map((b) => ({ b, ri }))).sort((x, y) => x.b.t0 - y.b.t0);
  let fresh = true;
  // Seen along the stairs the moment of landing reads early, so the bars are not offered there as a measure of weight-bearing time.
  const about = stairs && r.view !== 'side'
    ? 'Each bar is one stretch of a foot standing on a step (or on the floor at either end). Seen along the stairs, the moment a foot lands cannot be read exactly, so read the order and rhythm of the steps here; how long each foot stands on a step is measured from the side. The gap between two groups is the turn between going up and coming down.'
    : stairs
      ? 'Each bar is one stretch of a foot standing on a step (or on the floor at either end), from landing to lift-off. Uneven bar lengths between the two rows show uneven weight-bearing time. The gap between two groups is the turn between going up and coming down.'
      : 'Each bar is one stretch of a foot on the ground, from landing to lift-off. Uneven bar lengths between the two rows show uneven weight-bearing time. Gaps between groups are turns or stretches that could not be measured.';
  return chartFigure({
    title: 'Foot contact timeline',
    sub: about + ' Press a bar to move the recording to that moment.', stillSub: about,
    scroll: true,
    draw(plot, w, tip, still) {
      // On the page a long walk scrolls sideways. As a still picture for a file it is fitted to the width.
      const span = Math.max(1, t1 - t0), pps = Math.max(still ? 9 : 34, (w - 20) / span);
      const width = Math.max(w, Math.ceil(span * pps) + 20), rowH = 46, top = stairs ? 20 : 4, H = top + rowH * 2 + 24;
      const x = (t) => 10 + (t - t0) * pps;
      const svg = sv('svg', { width, height: H, viewBox: '0 0 ' + width + ' ' + H, class: fresh && !still ? 'reveal' : '', role: 'group', 'aria-label': 'Foot contact timeline' });
      const step = pps >= 70 ? 1 : pps >= 38 ? 2 : pps >= 15 ? 5 : 10;
      for (let s = Math.ceil(t0 / step) * step; s <= t1; s += step) {
        svg.append(sv('line', { x1: x(s), x2: x(s), y1: top + 14, y2: H - 20, class: 'grid' }), sv('text', { x: x(s), y: H - 5, 'text-anchor': 'middle', text: s + ' s' }));
      }
      // On stairs each group of bars is one flight: say which way it went.
      if (stairs) for (const p of f.passes) svg.append(sv('text', { x: (x(p.t0) + x(p.t1)) / 2, y: 12, 'text-anchor': 'middle', class: 'lab', text: p.way === 'up' ? 'going up' : 'coming down' }));
      rows.forEach((row, ri) => {
        const y0 = top + ri * rowH, by = y0 + 22;
        svg.append(sv('text', { x: 10, y: y0 + 13, class: 'lab', text: row.name }));
        svg.append(sv('line', { x1: 10, x2: width - 10, y1: by + 7, y2: by + 7, class: 'base' }));
        row.bars.forEach((b) => {
          const bx = x(b.t0), bw = Math.max(3, x(b.t1) - bx), n = Math.min(26, all.findIndex((q) => q.b === b));
          svg.append(sv('rect', { x: bx, y: by, width: bw, height: 14, rx: 4, fill: row.color, class: 'stance', style: '--n:' + n }));
          const dur = (b.t1 - b.t0).toFixed(2);
          const hit = sv('rect', { x: bx - 1, y: by - 6, width: bw + 2, height: 26, class: 'hit', tabindex: 0, role: 'img', 'aria-label': row.short + ' foot ' + where + ' for ' + dur + ' seconds, from ' + b.t0.toFixed(2) + ' to ' + b.t1.toFixed(2) });
          const show = () => tip.show(bx + bw / 2, by - 4, [tipRow(row.color, dur + ' s', where), el('div', { class: 'when', text: row.short + ', ' + b.t0.toFixed(2) + ' to ' + b.t1.toFixed(2) + ' s' })]);
          hit.addEventListener('pointerenter', show); hit.addEventListener('focus', show);
          hit.addEventListener('pointerleave', tip.hide); hit.addEventListener('blur', tip.hide);
          const jump = () => { Replay.play(false); Replay.seek(b.t0); };
          hit.addEventListener('click', jump);
          hit.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); jump(); } });
          hit.style.cursor = 'pointer';
          svg.append(hit);
        });
      });
      plot.append(svg);
      if (!still) fresh = false;
    },
    table: () => tableEl([{ text: 'Foot' }, { text: 'Lands (s)', num: true }, { text: 'Lifts (s)', num: true }, { text: (stairs ? 'Down' : 'On the ground') + ' (s)', num: true }],
      all.map(({ b, ri }) => [{ color: rows[ri].color, text: rows[ri].short }, b.t0.toFixed(2), b.t1.toFixed(2), (b.t1 - b.t0).toFixed(2)])),
  });
}

/* ------------------------------------------------------------------ chart: side-to-side differences */
function differenceChart(rows, L, o) {
  // o.degrees: the measures are angles, and the difference is given in degrees, as shown: first side minus second.
  // A percentage of the average says little for an angle, and nothing sensible when one side hardly moves.
  const deg = !!(o && o.degrees), sign = deg ? '°' : '%';
  const shown = (r, v) => +v.toFixed(r.d);
  // from, when given, is the pair the percentage is worked out from: the same measure before it was rounded for showing.
  const data = rows.map((r) => Object.assign({ asym: deg ? (isNum(r.a) && isNum(r.b) ? shown(r, r.a) - shown(r, r.b) : null) : r.from ? E.asymmetry(r.from[0], r.from[1]) : E.asymmetry(r.a, r.b) }, r));
  const maxAbs = Math.max(10, ...data.map((d) => (isNum(d.asym) ? Math.abs(d.asym) : 0)));
  const D = deg ? Math.ceil(maxAbs / 10) * 10 : Math.min(200, Math.ceil(maxAbs / 10) * 10);
  const val = (r, v) => (isNum(v) ? v.toFixed(r.d) + (r.unit === '°' ? '°' : ' ' + r.unit) : 'not measured');
  const words = (r) => {
    if (!isNum(r.asym)) return 'Could not be compared.';
    if (Math.abs(r.asym) < 0.5) return 'The same on both sides.';
    return Math.abs(r.asym).toFixed(0) + sign + ' ' + r.more + ' on the ' + (r.asym > 0 ? L.aLong : L.bLong) + ' side.';
  };
  return chartFigure({
    title: (o && o.title) || 'Side-to-side differences',
    sub: (deg ? 'How many degrees larger each measure is on one side.' : 'How much larger each measure is on one side, as a percentage of the average of the two sides.') + ' A bar to the right means larger on the ' + L.aLong + ' side; to the left, larger on the ' + L.bLong + ' side.' + ((o && o.more) || ''),
    legend: [{ name: 'Larger on the ' + L.aLong + ' side', color: 'var(--p)' }, { name: 'Larger on the ' + L.bLong + ' side', color: 'var(--i)' }], legendBox: true,
    draw(plot, w, tip) {
      const wide = w >= 640, labelW = wide ? 168 : 0, valW = wide ? 168 : 0;
      const x0 = labelW + 6, x1 = w - valW - 6, cx = (x0 + x1) / 2, half = (x1 - x0) / 2 - 44;
      const rowH = wide ? 34 : 56, top = 8, H = top + rowH * data.length + 26;
      const svg = sv('svg', { width: w, height: H, viewBox: '0 0 ' + w + ' ' + H, role: 'group', 'aria-label': 'Side-to-side differences' });
      const px = (v) => cx + (v / D) * half;
      for (const g of [-D, -D / 2, D / 2, D]) svg.append(sv('text', { x: px(g), y: H - 6, 'text-anchor': 'middle', text: Math.abs(g) + sign }));
      svg.append(sv('text', { x: cx, y: H - 6, 'text-anchor': 'middle', text: 'equal' }));
      // Wide: rules run the full height. Narrow: each row has a text line above its bar, so the
      // rules are drawn only behind the bars and never cross the text.
      const rule = (y1, y2) => { for (const g of [-D, -D / 2, D / 2, D]) svg.append(sv('line', { x1: px(g), x2: px(g), y1, y2, class: 'grid' })); svg.append(sv('line', { x1: cx, x2: cx, y1, y2, class: 'base' })); };
      if (wide) rule(top, H - 22);
      data.forEach((r, i) => {
        const y0 = top + i * rowH, by = wide ? y0 + 11 : y0 + 30, bh = 12, rad = 4;
        if (!wide) rule(by - 6, by + bh + 6);
        const pair = val(r, r.a) + '  vs  ' + val(r, r.b);
        if (wide) {
          svg.append(sv('text', { x: 0, y: by + 10, class: 'lab', text: r.label }), sv('text', { x: w, y: by + 10, 'text-anchor': 'end', text: pair }));
        } else {
          svg.append(sv('text', { x: 0, y: y0 + 16, class: 'lab', text: r.label }), sv('text', { x: w, y: y0 + 16, 'text-anchor': 'end', text: pair }));
        }
        if (isNum(r.asym)) {
          const len = Math.abs(r.asym) / D * half, dir = r.asym >= 0 ? 1 : -1, tipX = cx + dir * len;
          if (len >= 1) {
            const rr = Math.min(rad, len);
            const d = dir > 0
              ? 'M' + cx + ',' + by + 'H' + (tipX - rr) + 'a' + rr + ',' + rr + ' 0 0 1 ' + rr + ',' + rr + 'V' + (by + bh - rr) + 'a' + rr + ',' + rr + ' 0 0 1 ' + (-rr) + ',' + rr + 'H' + cx + 'Z'
              : 'M' + cx + ',' + by + 'H' + (tipX + rr) + 'a' + rr + ',' + rr + ' 0 0 0 ' + (-rr) + ',' + rr + 'V' + (by + bh - rr) + 'a' + rr + ',' + rr + ' 0 0 0 ' + rr + ',' + rr + 'H' + cx + 'Z';
            svg.append(sv('path', { d, fill: dir > 0 ? 'var(--p)' : 'var(--i)' }));
          }
          svg.append(sv('text', { x: tipX + dir * 6, y: by + 10.5, class: 'val', 'text-anchor': dir > 0 ? 'start' : 'end', text: (r.asym > 0 ? '+' : r.asym < 0 ? '−' : '') + Math.abs(r.asym).toFixed(0) + sign }));
        } else {
          svg.append(sv('text', { x: cx + 8, y: by + 10.5, text: 'not measured' }));
        }
        const hit = sv('rect', { x: 0, y: y0, width: w, height: rowH, class: 'hit', tabindex: 0, role: 'img', 'aria-label': r.label + ': ' + L.A + ' ' + val(r, r.a) + ', ' + L.B + ' ' + val(r, r.b) + '. ' + words(r) });
        const show = () => tip.show(clamp(cx, 120, w - 120), by, [el('div', { class: 'when', text: r.label }), tipRow('var(--p)', val(r, r.a), L.A), tipRow('var(--i)', val(r, r.b), L.B), el('div', { text: words(r) })]);
        hit.addEventListener('pointerenter', show); hit.addEventListener('focus', show);
        hit.addEventListener('pointerleave', tip.hide); hit.addEventListener('blur', tip.hide);
        svg.append(hit);
      });
      plot.append(svg);
    },
    table: () => tableEl([{ text: 'Measure' }, { text: L.A, num: true }, { text: L.B, num: true }, { text: 'Difference' }], data.map((r) => [r.label, val(r, r.a), val(r, r.b), words(r)])),
  });
}

/* ------------------------------------------------------------------ chart: a joint angle through the stride */
function cycleChart(o) {
  const series = o.series.filter((s) => s.curve);
  if (!series.length) return null;
  // On level ground one cycle is a stride; on stairs it is a step cycle (the same foot from one step to its next).
  const one = o.one || 'stride', many = o.many || 'strides', axis = o.axis || 'share of the stride, from one landing of the foot to its next', axisShort = o.axisShort || 'share of the stride, landing to landing';
  return chartFigure({
    title: o.title, sub: o.sub,
    // o.plain: the name and the count alone. Where the peak and the lowest are listed beside the chart, worked out turn by turn,
    // the peak of the average curve would sit next to them a degree off and read as a mistake.
    legend: series.map((s) => ({ name: s.name + (o.plain ? '' : ': peak ' + Math.round(Math.max(...s.curve.mean)) + '°, lowest ' + Math.round(Math.min(...s.curve.mean)) + '°') + ' (' + s.curve.n + ' ' + (s.curve.n === 1 ? one : many) + ')', color: s.color })),
    draw(plot, w, tip) {
      const H = 230, m = { l: 36, r: 14, t: 16, b: 34 };
      let lo = Infinity, hi = -Infinity;
      for (const s of series) for (let k = 0; k <= 100; k++) { lo = Math.min(lo, s.curve.mean[k] - s.curve.sd[k]); hi = Math.max(hi, s.curve.mean[k] + s.curve.sd[k]); }
      // o.free: an angle for which zero means nothing in particular (shin to foot). Its axis fits the
      // curve, but never spans less than 20 degrees, so that a line that hardly moves looks as flat as it is.
      let st;
      if (o.free) {
        if (hi - lo < 20) { const mid = (hi + lo) / 2; lo = mid - 10; hi = mid + 10; }
        st = niceStep(hi - lo, 4); lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st;
      } else { st = niceStep(hi - lo, 5); lo = lo > -0.3 * st ? 0 : Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st; if ((hi - lo) / st > 12) st = niceStep(hi - lo, 5); }
      const x = (p) => m.l + (w - m.l - m.r) * p / 100, y = (v) => m.t + (H - m.t - m.b) * (1 - (v - lo) / (hi - lo));
      const svg = sv('svg', { width: w, height: H, viewBox: '0 0 ' + w + ' ' + H, role: 'img', 'aria-label': o.title + '. Use the left and right arrow keys to read values.' });
      for (let v = lo; v <= hi + 1e-9; v += st) svg.append(sv('line', { x1: m.l, x2: w - m.r, y1: y(v), y2: y(v), class: Math.abs(v) < 1e-9 ? 'base' : 'grid' }), sv('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end', text: Math.round(v) + '°' }));
      for (const p of [0, 20, 40, 60, 80, 100]) svg.append(sv('text', { x: x(p), y: H - m.b + 16, 'text-anchor': p === 0 ? 'start' : p === 100 ? 'end' : 'middle', text: p + '%' }));
      const caption = sv('text', { x: (m.l + w - m.r) / 2, y: H - 3, 'text-anchor': 'middle', text: axis });
      svg.append(caption);
      for (const s of series) {
        const c = s.curve;
        let up = '', down = '';
        for (let k = 0; k <= 100; k++) { up += (k ? 'L' : 'M') + x(k).toFixed(1) + ',' + y(c.mean[k] + c.sd[k]).toFixed(1); down = 'L' + x(k).toFixed(1) + ',' + y(c.mean[k] - c.sd[k]).toFixed(1) + down; }
        if (c.n > 1) svg.append(sv('path', { d: up + down + 'Z', fill: s.color, 'fill-opacity': 0.1 }));
        svg.append(sv('path', { d: c.mean.map((v, k) => (k ? 'L' : 'M') + x(k).toFixed(1) + ',' + y(v).toFixed(1)).join(''), fill: 'none', stroke: s.color, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
        if (isNum(s.liftPct)) svg.append(sv('line', { x1: x(s.liftPct), x2: x(s.liftPct), y1: H - m.b - 9, y2: H - m.b, stroke: s.color, 'stroke-width': 3, 'stroke-linecap': 'round' }));
      }
      const cross = sv('line', { y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden' });
      const dots = series.map((s) => sv('circle', { r: 4.5, fill: s.color, stroke: 'var(--paper)', 'stroke-width': 2, visibility: 'hidden' }));
      svg.append(cross, ...dots);
      crosshair(svg, m.l, w - m.r, (px) => {
        if (px === null) { cross.setAttribute('visibility', 'hidden'); dots.forEach((d) => d.setAttribute('visibility', 'hidden')); return tip.hide(); }
        const k = clamp(Math.round((px - m.l) / (w - m.l - m.r) * 100), 0, 100);
        cross.setAttribute('x1', x(k)); cross.setAttribute('x2', x(k)); cross.setAttribute('visibility', 'visible');
        series.forEach((s, i) => { dots[i].setAttribute('cx', x(k)); dots[i].setAttribute('cy', y(s.curve.mean[k])); dots[i].setAttribute('visibility', 'visible'); });
        tip.show(x(k), Math.min(...series.map((s) => y(s.curve.mean[k]))) - 6, [el('div', { class: 'when', text: k + '% of the ' + one }), ...series.map((s) => tipRow(s.color, s.curve.mean[k].toFixed(0) + '°', s.name))]);
      });
      plot.append(svg);
      // On a narrow screen the full caption would run past the edge of the chart; a shorter one takes its place.
      try { if (caption.getComputedTextLength() / 2 > w - (m.l + w - m.r) / 2) caption.textContent = axisShort; } catch (e) { /* not laid out yet: the full caption stays */ }
    },
    table: () => tableEl([{ text: 'Share of the ' + one }, ...series.map((s) => ({ text: s.name, num: true }))], [0, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100].map((k) => [k + '%', ...series.map((s) => s.curve.mean[k].toFixed(0) + '°')])),
  });
}

/* ------------------------------------------------------------------ chart: trunk lean over time (front view) */
function swayChart(r, L) {
  const tr = r.traces.sway;
  if (!tr || tr.t.length < 5) return null;
  const sign = S.form.side === 'right' ? -1 : 1; // plot "toward the first limb's side" upward
  const vals = tr.lean.map((v) => sign * v);
  const up = L.sided ? 'toward the prosthetic side' : 'toward the left', down = L.sided ? 'toward the intact side' : 'toward the right';
  const say = (v) => Math.abs(v).toFixed(1) + '° ' + (Math.abs(v) < 0.05 ? 'upright' : v > 0 ? up : down);
  return chartFigure({
    title: 'Trunk lean, side to side',
    sub: 'The angle of the trunk from upright through the ' + (r.activity === 'stairs' ? 'time on the stairs' : 'walk') + '. Above the line is ' + up + '; below is ' + down + '.',
    draw(plot, w, tip) {
      const H = 210, m = { l: 36, r: 12, t: 14, b: 30 };
      const t0 = tr.t[0], t1 = tr.t[tr.t.length - 1];
      let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
      const st = niceStep(hi - lo, 5); lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st;
      const x = (t) => m.l + (w - m.l - m.r) * (t - t0) / Math.max(1e-6, t1 - t0), y = (v) => m.t + (H - m.t - m.b) * (1 - (v - lo) / (hi - lo));
      const svg = sv('svg', { width: w, height: H, viewBox: '0 0 ' + w + ' ' + H, role: 'img', 'aria-label': 'Trunk lean over time. Use the left and right arrow keys to read values.' });
      for (let v = lo; v <= hi + 1e-9; v += st) svg.append(sv('line', { x1: m.l, x2: w - m.r, y1: y(v), y2: y(v), class: Math.abs(v) < 1e-9 ? 'base' : 'grid' }), sv('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end', text: Math.abs(Math.round(v * 10) / 10) + '°' }));
      const ts = niceStep(t1 - t0, Math.max(2, Math.floor(w / 90)));
      for (let s = Math.ceil(t0 / ts) * ts; s <= t1; s += ts) svg.append(sv('text', { x: x(s), y: H - m.b + 16, 'text-anchor': 'middle', text: (Math.round(s * 10) / 10) + ' s' }));
      // Break the line where the walker was out of view.
      let d = '';
      for (let i = 0; i < vals.length; i++) d += (i && tr.t[i] - tr.t[i - 1] < 0.35 ? 'L' : 'M') + x(tr.t[i]).toFixed(1) + ',' + y(vals[i]).toFixed(1);
      svg.append(sv('path', { d, fill: 'none', stroke: 'var(--p)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      const cross = sv('line', { y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden' });
      const dot = sv('circle', { r: 4.5, fill: 'var(--p)', stroke: 'var(--paper)', 'stroke-width': 2, visibility: 'hidden' });
      svg.append(cross, dot);
      crosshair(svg, m.l, w - m.r, (px) => {
        if (px === null) { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); return tip.hide(); }
        const tt = t0 + (px - m.l) / (w - m.l - m.r) * (t1 - t0);
        let k = 0; for (let i = 1; i < tr.t.length; i++) if (Math.abs(tr.t[i] - tt) < Math.abs(tr.t[k] - tt)) k = i;
        cross.setAttribute('x1', x(tr.t[k])); cross.setAttribute('x2', x(tr.t[k])); cross.setAttribute('visibility', 'visible');
        dot.setAttribute('cx', x(tr.t[k])); dot.setAttribute('cy', y(vals[k])); dot.setAttribute('visibility', 'visible');
        tip.show(x(tr.t[k]), y(vals[k]) - 6, [el('div', { class: 'when', text: tr.t[k].toFixed(1) + ' s' }), el('div', {}, el('b', { text: say(vals[k]) }))]);
      });
      plot.append(svg);
    },
    table: () => { const rows = []; let next = -1; tr.t.forEach((t, i) => { if (t >= next) { rows.push([t.toFixed(1) + ' s', say(vals[i])]); next = t + 0.5; } }); return tableEl([{ text: 'Time' }, { text: 'Trunk lean' }], rows); },
  });
}

/* ------------------------------------------------------------------ chart: the trunk's height on stairs */
/* The trunk goes up a flight one step at a time. The line shows it; a mark on the bottom edge
   stands where each step was counted. It is the same reading whether or not the feet were followed. */
function trunkChart(r) {
  const tr = r.traces && r.traces.trunk, st = r.stairs;
  if (!tr || !st || tr.t.length < 10) return null;
  const legM = r.scale && r.scale.legM, k = legM ? 100 * legM : 100, unit = legM ? 'cm' : '% of leg length';
  const h = tr.h.map((v) => v * k);
  const marks = [];
  for (const [w, word] of [['up', 'up'], ['down', 'down']]) if (st[w] && st[w].rises) for (const t of st[w].rises) marks.push({ t, word });
  if (!marks.length) return null;
  const say = (v) => v.toFixed(0) + (legM ? ' cm' : '% of leg length') + ' above its lowest';
  return chartFigure({
    title: 'Height of the trunk through the recording',
    sub: 'The trunk goes up and down a flight one step at a time. Each short mark on the bottom edge is one step counted from it: ' + marks.filter((m) => m.word === 'up').length + ' going up, ' + marks.filter((m) => m.word === 'down').length + ' coming down.' + (legM ? '' : ' Enter the patient’s height for centimetres.'),
    draw(plot, w, tip) {
      const H = 222, m = { l: 40, r: 12, t: 26, b: 30 };
      const t0 = tr.t[0], t1 = tr.t[tr.t.length - 1];
      let lo = 0, hi = Math.max(...h);
      const stp = niceStep(hi - lo, 4); hi = Math.ceil(hi / stp) * stp;
      const x = (t) => m.l + (w - m.l - m.r) * (t - t0) / Math.max(1e-6, t1 - t0), y = (v) => m.t + (H - m.t - m.b) * (1 - (v - lo) / (hi - lo));
      const svg = sv('svg', { width: w, height: H, viewBox: '0 0 ' + w + ' ' + H, role: 'img', 'aria-label': 'Height of the trunk over time. Use the left and right arrow keys to read values.' });
      svg.append(sv('text', { x: 0, y: 10, text: unit }));
      for (let v = lo; v <= hi + 1e-9; v += stp) svg.append(sv('line', { x1: m.l, x2: w - m.r, y1: y(v), y2: y(v), class: v < 1e-9 ? 'base' : 'grid' }), sv('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end', text: String(Math.round(v)) }));
      const ts = niceStep(t1 - t0, Math.max(2, Math.floor(w / 90)));
      for (let q = Math.ceil(t0 / ts) * ts; q <= t1; q += ts) svg.append(sv('text', { x: x(q), y: H - m.b + 16, 'text-anchor': 'middle', text: (Math.round(q * 10) / 10) + ' s' }));
      // The line is broken where the walker was out of view.
      let d = '';
      for (let i = 0; i < h.length; i++) d += (i && tr.t[i] - tr.t[i - 1] < 0.35 ? 'L' : 'M') + x(tr.t[i]).toFixed(1) + ',' + y(h[i]).toFixed(1);
      svg.append(sv('path', { d, fill: 'none', stroke: 'var(--p)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      for (const mk of marks) if (mk.t >= t0 && mk.t <= t1) svg.append(sv('line', { x1: x(mk.t), x2: x(mk.t), y1: H - m.b - 9, y2: H - m.b, stroke: 'var(--ink)', 'stroke-width': 3, 'stroke-linecap': 'round' }));
      const cross = sv('line', { y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden' });
      const dot = sv('circle', { r: 4.5, fill: 'var(--p)', stroke: 'var(--paper)', 'stroke-width': 2, visibility: 'hidden' });
      svg.append(cross, dot);
      crosshair(svg, m.l, w - m.r, (px) => {
        if (px === null) { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); return tip.hide(); }
        const tt = t0 + (px - m.l) / (w - m.l - m.r) * (t1 - t0);
        let q = 0; for (let i = 1; i < tr.t.length; i++) if (Math.abs(tr.t[i] - tt) < Math.abs(tr.t[q] - tt)) q = i;
        cross.setAttribute('x1', x(tr.t[q])); cross.setAttribute('x2', x(tr.t[q])); cross.setAttribute('visibility', 'visible');
        dot.setAttribute('cx', x(tr.t[q])); dot.setAttribute('cy', y(h[q])); dot.setAttribute('visibility', 'visible');
        tip.show(x(tr.t[q]), y(h[q]) - 6, [el('div', { class: 'when', text: tr.t[q].toFixed(1) + ' s' }), el('div', {}, el('b', { text: say(h[q]) }))]);
      });
      plot.append(svg);
    },
    table: () => tableEl([{ text: 'Step', num: true }, { text: 'Counted at', num: true }, { text: 'Way' }, { text: 'Since the step before', num: true }], marks.map((mk, i) => [String(i + 1), mk.t.toFixed(2) + ' s', mk.word === 'up' ? 'going up' : 'coming down', i && marks[i - 1].word === mk.word ? (mk.t - marks[i - 1].t).toFixed(2) + ' s' : '–'])),
  });
}

/* ------------------------------------------------------------------ chart: the pedalling rate through a recording */
function cadenceChart(r) {
  const tr = r.traces && r.traces.cadence, c = r.cycling;
  if (!tr || !c || tr.t.length < 3) return null;
  const say = (v) => v.toFixed(0) + ' turns a minute';
  return chartFigure({
    title: 'Pedalling rate through the recording',
    sub: 'One point for each turn of the pedals, at the middle of the turn. The broken line is the usual rate, ' + c.cadence.toFixed(0) + ' turns a minute.',
    draw(plot, w, tip) {
      const H = 222, m = { l: 36, r: 12, t: 26, b: 30 };
      const t0 = tr.t[0], t1 = tr.t[tr.t.length - 1];
      let lo = Math.min(...tr.rate), hi = Math.max(...tr.rate);
      if (hi - lo < 10) { const mid = (hi + lo) / 2; lo = mid - 5; hi = mid + 5; }
      const st = niceStep(hi - lo, 4); lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st;
      const x = (t) => m.l + (w - m.l - m.r) * (t - t0) / Math.max(1e-6, t1 - t0), y = (v) => m.t + (H - m.t - m.b) * (1 - (v - lo) / (hi - lo));
      const svg = sv('svg', { width: w, height: H, viewBox: '0 0 ' + w + ' ' + H, role: 'img', 'aria-label': 'Pedalling rate over time. Use the left and right arrow keys to read values.' });
      svg.append(sv('text', { x: 0, y: 10, text: 'turns a minute' }));
      for (let v = lo; v <= hi + 1e-9; v += st) svg.append(sv('line', { x1: m.l, x2: w - m.r, y1: y(v), y2: y(v), class: 'grid' }), sv('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end', text: String(Math.round(v)) }));
      const ts = niceStep(t1 - t0, Math.max(2, Math.floor(w / 90)));
      for (let s = Math.ceil(t0 / ts) * ts; s <= t1; s += ts) svg.append(sv('text', { x: x(s), y: H - m.b + 16, 'text-anchor': 'middle', text: (Math.round(s * 10) / 10) + ' s' }));
      svg.append(sv('line', { x1: m.l, x2: w - m.r, y1: y(c.cadence), y2: y(c.cadence), class: 'mark' }));
      // The line is broken where a turn was left out (the pedalling stopped, or the foot was lost).
      const gap = 1.6 * (60 / c.cadence);
      let d = '';
      for (let i = 0; i < tr.t.length; i++) d += (i && tr.t[i] - tr.t[i - 1] < gap ? 'L' : 'M') + x(tr.t[i]).toFixed(1) + ',' + y(tr.rate[i]).toFixed(1);
      svg.append(sv('path', { d, fill: 'none', stroke: 'var(--p)', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
      if ((w - m.l - m.r) / tr.t.length >= 9) for (let i = 0; i < tr.t.length; i++) svg.append(sv('circle', { cx: x(tr.t[i]).toFixed(1), cy: y(tr.rate[i]).toFixed(1), r: 2.5, fill: 'var(--p)' }));
      const cross = sv('line', { y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden' });
      const dot = sv('circle', { r: 4.5, fill: 'var(--p)', stroke: 'var(--paper)', 'stroke-width': 2, visibility: 'hidden' });
      svg.append(cross, dot);
      crosshair(svg, m.l, w - m.r, (px) => {
        if (px === null) { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); return tip.hide(); }
        const tt = t0 + (px - m.l) / (w - m.l - m.r) * (t1 - t0);
        let k = 0; for (let i = 1; i < tr.t.length; i++) if (Math.abs(tr.t[i] - tt) < Math.abs(tr.t[k] - tt)) k = i;
        cross.setAttribute('x1', x(tr.t[k])); cross.setAttribute('x2', x(tr.t[k])); cross.setAttribute('visibility', 'visible');
        dot.setAttribute('cx', x(tr.t[k])); dot.setAttribute('cy', y(tr.rate[k])); dot.setAttribute('visibility', 'visible');
        tip.show(x(tr.t[k]), y(tr.rate[k]) - 6, [el('div', { class: 'when', text: 'Turn ' + (k + 1) + ', at ' + tr.t[k].toFixed(1) + ' s' }), el('div', {}, el('b', { text: say(tr.rate[k]) }))]);
      });
      plot.append(svg);
    },
    table: () => tableEl([{ text: 'Turn', num: true }, { text: 'At', num: true }, { text: 'Rate', num: true }], tr.t.map((t, i) => [String(i + 1), t.toFixed(1) + ' s', say(tr.rate[i])])),
  });
}

/* ------------------------------------------------------------------ chart: one measure across saved sessions */
function trendChart(sessions, metric) {
  const L0 = limbs(sessions[sessions.length - 1].side);
  const pts = sessions.map((s) => ({ s, day: dayNumber(s.date), v: metricValues(metric, s) })).filter((p) => p.v.some(isNum) && isNum(p.day));
  if (!pts.length) return null;
  const names = metric.sided ? [L0.A, L0.B] : [metric.label];
  const colors = ['var(--p)', 'var(--i)'];
  const unit = metric.unit === '°' ? '°' : ' ' + metric.unit;
  const show = (v) => (isNum(v) ? v.toFixed(metric.d) + unit : 'not measured');
  const leanNote = metric.lean ? (L0.sided ? ' Positive is toward the prosthetic side.' : ' Positive is toward the left.')
    : metric.signed ? ' Zero means the two legs are equal; above zero is larger on the ' + (L0.sided ? 'prosthetic' : 'left') + ' side.' : '';
  const noted = pts.some((p) => p.s.note);
  // Where a measure depends on calibration and only some sessions had it, the others are drawn hollow.
  const calibrated = (s) => (metric.needs === 'scale' ? scaleOf(s) === 'marks' : metric.needs === 'level' ? levelOf(s) : true);
  for (const p of pts) p.plain = !calibrated(p.s);
  const mixed = pts.some((p) => p.plain) && pts.some((p) => !p.plain);
  const calNote = !mixed ? '' : metric.needs === 'scale' ? ' Hollow dots are sessions scaled from the patient’s height, not from floor marks; the two do not compare exactly.' : ' Hollow dots are sessions where the camera’s level was not checked.';
  return chartFigure({
    title: metric.label + ' over time',
    sub: (pts.length === 1 ? 'One session so far. Save another to see a trend.' : pts.length + ' sessions, ' + niceDate(pts[0].s.date, true) + ' to ' + niceDate(pts[pts.length - 1].s.date, true) + '.') + leanNote + (noted ? ' Dashed lines mark sessions saved with a note.' : '') + calNote,
    legend: metric.sided ? names.map((n, i) => ({ name: n + ' side', color: colors[i] })) : null,
    draw(plot, w, tip) {
      const H = 268, m = { l: 44, r: 54, t: 36, b: 34 };
      const all = pts.flatMap((p) => p.v.filter(isNum));
      let lo = Math.min(...all), hi = Math.max(...all);
      if (metric.signed) { lo = Math.min(lo, 0); hi = Math.max(hi, 0); }
      if (hi - lo < 1e-9) { lo -= Math.abs(lo) * 0.1 || 1; hi += Math.abs(hi) * 0.1 || 1; }
      const padY = (hi - lo) * 0.15; lo -= padY; hi += padY;
      if (lo > 0 && lo < 0.25 * hi) lo = 0;
      const st = niceStep(hi - lo, 5); lo = Math.floor(lo / st) * st; hi = Math.ceil(hi / st) * st;
      const d0 = pts[0].day, d1 = pts[pts.length - 1].day;
      const x = (dd) => (d1 === d0 ? (m.l + w - m.r) / 2 : m.l + (w - m.l - m.r) * (dd - d0) / (d1 - d0));
      const y = (v) => m.t + (H - m.t - m.b) * (1 - (v - lo) / (hi - lo));
      const svg = sv('svg', { width: w, height: H, viewBox: '0 0 ' + w + ' ' + H, role: 'img', 'aria-label': metric.label + ' over time. Use the left and right arrow keys to read values.' });
      const dec = st < 1 ? (st < 0.1 ? 2 : 1) : 0;
      svg.append(sv('text', { x: 0, y: 10, text: metric.unit === '°' ? 'degrees' : metric.unit }));
      for (let v = lo; v <= hi + 1e-9; v += st) svg.append(sv('line', { x1: m.l, x2: w - m.r, y1: y(v), y2: y(v), class: Math.abs(v) < 1e-9 ? 'base' : 'grid' }), sv('text', { x: m.l - 6, y: y(v) + 4, 'text-anchor': 'end', text: v.toFixed(dec) }));
      // Notes saved with a session (a new socket, an alignment change) are marked along the top.
      let noteEnd = -1e9;
      pts.forEach((p) => {
        if (!p.s.note) return;
        const px = x(p.day), label = p.s.note.length > 18 ? p.s.note.slice(0, 17) + '…' : p.s.note, half = label.length * 3.4;
        svg.append(sv('line', { x1: px, x2: px, y1: m.t - 5, y2: H - m.b, class: 'mark' }));
        const cx = clamp(px, Math.min(m.l + half, w / 2), Math.max(w - half - 2, w / 2));
        if (cx - half > noteEnd + 8) { svg.append(sv('text', { x: cx, y: m.t - 10, 'text-anchor': 'middle', class: 'lab', text: label })); noteEnd = cx + half; }
      });
      let lastX = -1e9;
      pts.forEach((p, i) => { const px = x(p.day); if (px - lastX > 58 || i === pts.length - 1) { if (i === pts.length - 1 && px - lastX <= 58) return; svg.append(sv('text', { x: px, y: H - m.b + 17, 'text-anchor': 'middle', text: niceDate(p.s.date) })); lastX = px; } });
      names.forEach((nm, si) => {
        const ok = pts.filter((p) => isNum(p.v[si]));
        if (!ok.length) return;
        svg.append(sv('path', { d: ok.map((p, i) => (i ? 'L' : 'M') + x(p.day).toFixed(1) + ',' + y(p.v[si]).toFixed(1)).join(''), fill: 'none', stroke: colors[si], 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }));
        for (const p of ok) svg.append(mixed && p.plain ? sv('circle', { cx: x(p.day), cy: y(p.v[si]), r: 4, fill: 'var(--paper)', stroke: colors[si], 'stroke-width': 2 }) : sv('circle', { cx: x(p.day), cy: y(p.v[si]), r: 4.5, fill: colors[si], stroke: 'var(--paper)', 'stroke-width': 2 }));
      });
      // Label the latest value of each line; keep two labels from overlapping.
      const ends = names.map((nm, si) => { const ok = pts.filter((p) => isNum(p.v[si])); const p = ok[ok.length - 1]; return p ? { yy: y(p.v[si]), xx: x(p.day), text: p.v[si].toFixed(metric.d) } : null; }).filter(Boolean);
      if (ends.length === 2 && Math.abs(ends[0].yy - ends[1].yy) < 15) { const midY = (ends[0].yy + ends[1].yy) / 2, firstUp = ends[0].yy <= ends[1].yy; ends[0].yy = midY + (firstUp ? -8 : 8); ends[1].yy = midY + (firstUp ? 8 : -8); }
      for (const e of ends) svg.append(sv('text', { x: e.xx + 9, y: e.yy + 4, class: 'val', text: e.text }));
      const cross = sv('line', { y1: m.t, y2: H - m.b, class: 'cross', visibility: 'hidden' });
      svg.append(cross);
      crosshair(svg, m.l, w - m.r, (px) => {
        if (px === null) { cross.setAttribute('visibility', 'hidden'); return tip.hide(); }
        let k = 0; pts.forEach((p, i) => { if (Math.abs(x(p.day) - px) < Math.abs(x(pts[k].day) - px)) k = i; });
        const p = pts[k];
        cross.setAttribute('x1', x(p.day)); cross.setAttribute('x2', x(p.day)); cross.setAttribute('visibility', 'visible');
        const Lp = limbs(p.s.side), nm = metric.sided ? [Lp.A, Lp.B] : [''];
        tip.show(x(p.day), Math.min(...p.v.filter(isNum).map(y)) - 8, [el('div', { class: 'when', text: niceDate(p.s.date, true) }), ...p.v.map((v, i) => (metric.sided || isNum(v) ? tipRow(metric.sided ? colors[i] : colors[0], show(v), nm[i]) : null)), p.s.note ? el('div', { class: 'when', text: p.s.note.slice(0, 40) }) : null]);
      });
      plot.append(svg);
    },
    table: () => tableEl([{ text: 'Date' }, ...names.map((n) => ({ text: metric.sided ? n + ' side' : metric.unit, num: true })), { text: 'Note' }], pts.map((p) => [niceDate(p.s.date, true), ...names.map((n, i) => show(p.v[i])), p.s.note || ''])),
  });
}
