/* Gait Tracker app: calibration, and the notice that goes with every reading.

   A calibration belongs to one camera position. It has two parts, and either can be left out:
   - Distance: two marks on the floor on the line the patient walks along, a measured distance
     apart, clicked in the picture. Step length and speed then come from a real length instead of
     an estimate from the patient's height. Side view only.
   - Level: the two ends of something that stands upright, clicked in the picture. That gives how
     far the picture is turned, which is then taken out of the lean and tilt angles. Any view.
   A phone used as the camera also reports how it is held, from its own sensor: that is shown and
   recorded, and used to notice when the phone has been moved, but not to correct the numbers.

   Positions are kept as fractions of the picture (0,0 top left to 1,1 bottom right), so they hold
   when the same picture arrives larger or smaller. */

/* The line that goes wherever a reading goes: every screen, the phone, the tracking video, the Excel files. */
const NOTICE = 'Gait Tracker is a tool and can make mistakes. Check its numbers against the video and your own judgement before relying on them.';
const NOTICE_BRIEF = 'A tool that can make mistakes. Check its numbers before relying on them.';
const NOTICE_VIDEO = 'Made by Gait Tracker, a tool that can make mistakes. Check the tracking against the picture.';

const CAL_KEY = 'gait-tracker/calibration', UNIT_KEY = 'gait-tracker/unit';
const LENGTH_UNITS = { m: ['metres', 1], cm: ['centimetres', 0.01], ft: ['feet', 0.3048], in: ['inches', 0.0254] };
const LEVEL_FINE = 1, LEVEL_POOR = 2;      // degrees off level by a phone's sensor: fine up to the first, flagged beyond the second
const MOVED_DEG = 1.5;                     // a phone held this differently from when it was calibrated has been moved
const SLANT_NOTE = 3, SLANT_MOST = 12;     // degrees the line between the floor marks may slope: remarked on, refused
const SPAN_LEAST = 15, SPAN_GOOD = 30;     // share of the picture's width between the floor marks, in percent

let calEdit = null;        // the calibration being marked, while its panel is open
let lastFileCal = null;    // the calibration of the video before this one, in case the camera had not moved

const degWords = (v) => Math.abs(v).toFixed(1) + '°';
const clockWords = (ms) => { const d = new Date(ms); return pad2(d.getHours()) + ':' + pad2(d.getMinutes()); };
const CAL_KEEP_MS = 12 * 3600 * 1000;      // a live camera's calibration is offered again for this long: a working day, not the next morning
const stillFresh = (ms) => isNum(ms) && Date.now() - ms < CAL_KEEP_MS && ms - Date.now() < 60000;
const sameShape = (aspect, W, H) => isNum(aspect) && W > 0 && H > 0 && Math.abs(aspect / (W / H) - 1) < 0.06;
/** The measured distance as it was entered: "2.00 m", "200 cm", "10 ft (3.05 m)". */
function distWords(d) {
  if (!d || !isNum(d.m)) return '';
  const unit = LENGTH_UNITS[d.unit] ? d.unit : 'm', n = isNum(d.value) ? d.value : d.m;
  if (unit === 'm') return n.toFixed(2) + ' m';
  return (+n.toFixed(2)) + ' ' + unit + (unit === 'cm' ? '' : ' (' + d.m.toFixed(2) + ' m)');
}

/* Calibrations of live cameras are kept for twelve hours, one for each camera. */
const calShelf = {
  all() { try { const a = JSON.parse(localStorage.getItem(CAL_KEY) || '{}'); return a && typeof a === 'object' ? a : {}; } catch (e) { return {}; } },
  get(key) { const c = this.all()[key]; return c && stillFresh(c.at) ? c : null; },
  put(key, cal) {
    const a = this.all();
    if (cal) a[key] = cal; else delete a[key];
    for (const k of Object.keys(a)) if (!a[k] || !stillFresh(a[k].at)) delete a[k];
    try { localStorage.setItem(CAL_KEY, JSON.stringify(a)); } catch (e) { /* kept for this visit only */ }
  },
};
const camKey = (me) => (me.kind === 'phone' ? 'phone' : 'cam:' + (me.deviceId || 'default'));
function savedUnit() { try { const u = localStorage.getItem(UNIT_KEY); return LENGTH_UNITS[u] ? u : 'm'; } catch (e) { return 'm'; } }

/** This camera position's calibration no longer fits: the picture changed shape, or the phone switched lens. */
function dropCal(me) {
  me.cal = null; me.calRestored = false; me.calMoved = false; me.farCount = 0;
  calShelf.put(camKey(me), null);
  if (calEdit && calEdit.kind === 'live') closeCalibration();
}
/** What can be calibrated right now: the live picture, or the video on the stage. Null if neither. */
function calTarget() {
  if (S.job) return null;
  if (cam) {
    if (cam.mode === 'live' && cam.ready && !cam.recording && cam.W > 0) return { kind: 'live', W: cam.W, H: cam.H, cal: cam.cal || null };
    if (cam.mode === 'review' && S.capture && S.source && S.source.kind === 'video') return { kind: 'footage', W: S.capture.W, H: S.capture.H, cal: S.capture.cal || null };
    return null;
  }
  if (S.capture && !S.capture.simulated && S.source && S.source.kind === 'video') return { kind: 'video', W: S.capture.W, H: S.capture.H, cal: S.capture.cal || null };
  return null;
}
/** The calibration that applies to what is on the stage. */
function calNow() {
  if (cam && cam.mode === 'live') return cam.cal || null;
  return (S.capture && S.capture.cal) || null;
}
/** What the engine needs from a walk's calibration. */
function calOpts(cap) {
  const c = cap && cap.cal;
  if (!c || !cap.W || !cap.H) return {};
  const k = E.calibrate(c, cap.W, cap.H);
  return { mPerPx: k.mPerPx, rollDeg: isNum(k.rollDeg) && Math.abs(k.rollDeg) <= E.MAX_ROLL ? k.rollDeg : null };
}
const analyzeOpts = (cap) => Object.assign({ view: S.form.camera, heightCm: parseFloat(S.form.heightCm) || null, stepCm: parseFloat(S.form.stepCm) || null }, calOpts(cap));
/** A short text that changes whenever the calibration does. */
const calSig = (c) => (c ? JSON.stringify([c.dist && [c.dist.a, c.dist.b, c.dist.m], c.up && [c.up.a, c.up.b]]) : '');

/** Cautions that come from how the camera was held, added to the engine's own. */
function calFlags(r, cap) {
  const c = cap && cap.cal;
  if (!c || !r || !r.ok) return;
  const put = (code, text) => r.quality.flags.push({ level: 'warn', code, text });
  if (c.moved) put('cal_moved', 'The phone was moved after it was calibrated, so the distance scale and the level may not fit this walk. Calibrate again before the next walk.');
  const marked = isNum(E.calibrate(c, cap.W, cap.H).rollDeg);
  if (c.sensor && !marked && Math.abs(c.sensor.roll) > LEVEL_POOR) put('tilted', 'The phone was ' + degWords(c.sensor.roll) + ' off level during this walk and no upright was marked in the picture, so lean and tilt angles are off by about that much. Set the phone level, or mark an upright when calibrating.');
}

/** What the results say about calibration: { tone, title, sub, lines, distOk (null in a front view), levelOk, how }. */
function calSummary(r, cap) {
  const c = (cap && cap.cal) || {}, side = r.view === 'side', sc = r.scale || {}, lines = [];
  const k = cap && cap.W ? E.calibrate(c, cap.W, cap.H) : {};
  const cm = (m) => Math.round(100 * m) + ' cm';
  let distOk = null;
  if (r.activity === 'stairs') {
    // On stairs the steps themselves are the measure: marks on the floor lie nearer or further than the stairs do.
    const st = r.stairs.step;
    if (isNum(st.cm)) lines.push('Step height: ' + (+st.cm.toFixed(1)) + ' cm, as entered.' + (sc.legByStep && sc.legByHeight ? ' By the steps in the picture the patient’s leg would measure ' + cm(sc.legByStep) + ' from hip to ankle; the height entered suggests ' + cm(sc.legByHeight) + '.' : ''));
    else lines.push('Step height: not entered, so the ' + (r.stairs.up && !r.stairs.down ? 'climbing speed' : r.stairs.down && !r.stairs.up ? 'speed of descent' : 'speed on the stairs') + ' is not given.' + (isNum(st.seenCm) ? ' By the patient’s height, one step looks about ' + st.seenCm + ' cm high.' : ''));
  } else if (r.activity === 'cycle') {
    // On a bike nothing is measured along the floor: only how far the hip moves on the saddle has a length.
    lines.push('Distance: not used for cycling. ' + (sc.source === 'height' ? 'How far the hip moves on the saddle is scaled from the patient’s height.' : 'How far the hip moves on the saddle is given as a share of leg length; enter the patient’s height for centimetres.'));
  } else if (side) {
    distOk = sc.source === 'marks';
    if (distOk) lines.push('Distance: floor marks ' + distWords(c.dist) + ' apart. By this scale the patient’s leg measures ' + cm(sc.legByMarks) + ' from hip to ankle' + (sc.legByHeight ? '; the height entered suggests ' + cm(sc.legByHeight) + '.' : '.'));
    else if (sc.source === 'height') lines.push('Distance: not calibrated. Lengths and speed are estimated from the patient’s height, taking the leg as ' + (100 * E.LEG_TO_HEIGHT).toFixed(1) + '% of it.');
    else lines.push('Distance: not calibrated, and no height is entered, so lengths and speed are given in leg lengths.');
  } else lines.push('Distance: not used in a front view, where the patient comes toward the camera. ' + (sc.source === 'height' ? 'Stance width is scaled from the patient’s height.' : 'Stance width is given as a share of leg length.'));
  let levelOk = false, how = null;
  const s = c.sensor;
  if (isNum(k.rollDeg) && Math.abs(k.rollDeg) <= E.MAX_ROLL) {
    levelOk = true; how = 'marked';
    lines.push(Math.abs(k.rollDeg) < 0.3 ? 'Level: checked against an upright marked in the picture. The camera was level to within 0.3°.'
      : 'Level: the picture was ' + degWords(k.rollDeg) + ' off level, by the upright marked in it. Lean and tilt angles are corrected for that.');
  } else if (s && isNum(s.roll)) {
    how = 'sensor';
    levelOk = Math.abs(s.roll) <= LEVEL_FINE;
    lines.push(levelOk ? 'Level: the phone’s own sensor read ' + degWords(s.roll) + ' off level during the walk, which is level enough. No upright was marked.'
      : 'Level: the phone’s own sensor read ' + degWords(s.roll) + ' off level during the walk, and no upright was marked. Lean and tilt angles may be off by about that much.');
  } else lines.push('Level: not checked. Lean and tilt angles assume the camera was level.');
  // From the foot of a flight of stairs the camera is tipped up on purpose.
  if (s && isNum(s.pitch) && Math.abs(s.pitch) > 5 && !(r.activity === 'stairs' && r.view === 'front')) lines.push('The phone pointed ' + Math.abs(s.pitch).toFixed(0) + '° ' + (s.pitch < 0 ? 'downward' : 'upward') + '. A camera that looks up or down changes how long the legs and trunk appear; stand it upright at about hip height.');
  if (c.moved) lines.push('The phone was moved after it was calibrated.');
  const whole = (distOk === null || distOk) && levelOk, all = whole && !c.moved;       // whole: everything this view needs
  const title = whole ? (c.moved ? 'Calibrated, but the phone was moved afterwards' : side && distOk ? 'Calibrated for distance and level' : 'Calibrated for level')
    : !distOk && !levelOk ? 'Not calibrated'
    : distOk ? 'Calibrated for distance, not for level' : 'Calibrated for level, not for distance';
  const sub = all ? (isNum(c.at) ? 'Set at ' + clockWords(c.at) + ' for this camera position.' : 'Set for this camera position.')
    : r.activity === 'stairs' ? 'Step counts, timing and the knee and hip angles do not depend on calibration. Lean and tilt angles depend on the camera being level.'
    : r.activity === 'cycle' ? 'The pedalling rate and the knee, hip and ankle angles do not depend on calibration. Trunk lean depends on the camera being level.'
    : 'Step timing, the differences between the legs and the knee and hip angles do not depend on calibration. Lengths in real units and lean angles do.';
  return { tone: all ? 'good' : 'warn', title, sub, lines, distOk, levelOk, how };
}
/** The few things kept with a saved session. */
function calSaved(r, cap) {
  const c = (cap && cap.cal) || {}, sum = calSummary(r, cap), k = cap && cap.W ? E.calibrate(c, cap.W, cap.H) : {};
  const out = { dist: sum.distOk ? +c.dist.m.toFixed(3) : null, level: sum.levelOk, how: sum.how };
  if (sum.how === 'marked') out.roll = k.rollDeg; else if (sum.how === 'sensor') out.roll = c.sensor.roll;
  if (sum.distOk && isNum(k.slantDeg)) out.slant = k.slantDeg;
  if (sum.distOk && r.scale && isNum(r.scale.legByMarks)) out.legCm = Math.round(100 * r.scale.legByMarks);
  if (c.sensor) out.tilt = [c.sensor.roll, c.sensor.pitch];
  if (c.moved) out.moved = true;
  return out;
}
/** A saved session's calibration in a word or two, and what its lengths were scaled from. */
function calWords(s) {
  const c = s && s.cal;
  if (!c) return 'None';
  return ((c.dist && c.level ? 'Distance and level' : c.dist ? 'Distance' : c.level ? 'Level' : 'None') + (c.moved ? ', phone moved' : ''));
}
const scaleOf = (s) => (s && s.cal && s.cal.dist ? 'marks' : s && s.heightCm ? 'height' : 'none');
const levelOf = (s) => !!(s && s.cal && s.cal.level);

/* ------------------------------------------------------------------ the marks on the picture */
/** How many picture pixels one screen pixel covers, with the picture fitted inside the stage. */
function pictureScale(W, H) {
  const sw = ui.stage.clientWidth, sh = ui.stage.clientHeight;
  const shown = sw > 0 && sh > 0 ? Math.min(sw, sh * W / H) : 0;
  return shown > 0 ? W / shown : W / 420;
}
function renderMarks() {
  const svg = ui.marks, ed = calEdit;
  const c = ed || calNow();
  const live = !!cam && cam.mode === 'live';
  const W = ed ? ed.W : live ? cam.W : S.capture ? S.capture.W : 0, H = ed ? ed.H : live ? cam.H : S.capture ? S.capture.H : 0;
  const show = !!c && W > 0 && H > 0 && !(cam && cam.mode === 'pair') && !(S.job && S.job.copy) && (!!ed || !!S.source);
  svg.toggleAttribute('hidden', !show);          // an SVG element has no "hidden" property of its own
  svg.classList.toggle('edit', !!ed);
  if (!show) { svg.replaceChildren(); return; }
  svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
  svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
  if (ed) { svg.setAttribute('role', 'group'); svg.setAttribute('aria-label', 'Calibration marks on the picture'); svg.removeAttribute('aria-hidden'); }
  else { svg.setAttribute('aria-hidden', 'true'); svg.removeAttribute('role'); svg.removeAttribute('aria-label'); }
  const k = pictureScale(W, H), px = (p) => [p[0] * W, p[1] * H];
  const kids = [];
  const pair = (part, pts, label, names) => {
    if (!pts) return;
    const a = pts.a && px(pts.a), b = pts.b && px(pts.b), g = sv('g', { class: 'pair ' + part });
    if (a && b && ed) {
      g.append(sv('line', { class: 'case span', x1: a[0], y1: a[1], x2: b[0], y2: b[1] }), sv('line', { class: 'rule span', x1: a[0], y1: a[1], x2: b[0], y2: b[1] }));
      if (label) {
        const w = (label.length * 7.6 + 16) * k, h = 22 * k, upright = part === 'up';
        const cx = clamp((a[0] + b[0]) / 2 + (upright ? w / 2 + 12 * k : 0), w / 2, W - w / 2), cy = clamp((a[1] + b[1]) / 2 - (upright ? 0 : 20 * k), h / 2, H - h / 2);
        g.append(sv('g', { class: 'tag' }, sv('rect', { x: cx - w / 2, y: cy - h / 2, width: w, height: h, rx: 5 * k }), sv('text', { x: cx, y: cy, 'font-size': 13 * k, text: label })));
      }
    }
    for (const [key, p] of [['a', a], ['b', b]]) {
      if (!p) continue;
      const r = (part === 'up' ? 6 : 8) * k, t0 = r + 3 * k, t1 = r + 10 * k;
      const ticks = 'M' + (p[0] - t1) + ',' + p[1] + 'H' + (p[0] - t0) + 'M' + (p[0] + t0) + ',' + p[1] + 'H' + (p[0] + t1) + 'M' + p[0] + ',' + (p[1] - t1) + 'V' + (p[1] - t0) + 'M' + p[0] + ',' + (p[1] + t0) + 'V' + (p[1] + t1);
      const held = ed && ed.drag && ed.drag.part === part && ed.drag.end === key;
      const end = sv('g', { class: 'end' + (held ? ' held' : '') },
        sv('circle', { class: 'case', cx: p[0], cy: p[1], r }), sv('path', { class: 'case', d: ticks }),
        sv('circle', { class: 'rule', cx: p[0], cy: p[1], r }), sv('path', { class: 'rule', d: ticks }));
      if (ed) end.append(sv('circle', { class: 'hit', cx: p[0], cy: p[1], r: 24 * k, tabindex: 0, role: 'button', 'data-part': part, 'data-end': key, 'aria-label': names[key] + '. The arrow keys move it; hold Shift for bigger steps.' }));
      g.append(end);
    }
    kids.push(g);
  };
  const typed = ed ? calTyped(ed) : null;
  pair('dist', c.dist, ed ? (typed ? distWords(typed) : 'floor marks') : '', { a: 'First floor mark', b: 'Second floor mark' });
  pair('up', c.up, ed ? 'upright' : '', { a: 'Top of the upright', b: 'Bottom of the upright' });
  svg.replaceChildren(...kids);
  // Rebuilding the marks must not take the keyboard away from the one being moved.
  if (ed && ed.focus) { const f = svg.querySelector('.hit[data-part="' + ed.focus.part + '"][data-end="' + ed.focus.end + '"]'); if (f && document.activeElement !== f) f.focus({ preventScroll: true }); }
}
/** The same marks for a picture that is saved to a file: small, and clear of the feet. */
function drawMarks(ctx, cal, W, H, lw) {
  if (!cal) return;
  const end = (p, r) => {
    const x = p[0] * W, y = p[1] * H, t0 = r + 0.6 * lw, t1 = r + 1.9 * lw;
    for (const pass of [0, 1]) {
      ctx.strokeStyle = pass ? '#f2f2ee' : 'rgba(0,0,0,0.6)'; ctx.lineWidth = pass ? lw * 0.4 : lw * 0.4 + 3; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.arc(x, y, r, 0, 7);
      ctx.moveTo(x - t1, y); ctx.lineTo(x - t0, y); ctx.moveTo(x + t0, y); ctx.lineTo(x + t1, y);
      ctx.moveTo(x, y - t1); ctx.lineTo(x, y - t0); ctx.moveTo(x, y + t0); ctx.lineTo(x, y + t1);
      ctx.stroke();
    }
  };
  if (cal.dist) { end(cal.dist.a, lw * 1.3); end(cal.dist.b, lw * 1.3); }
  if (cal.up) { end(cal.up.a, lw); end(cal.up.b, lw); }
}

/* The magnifier: four times the picture around the point being placed, so a click can land on the mark itself. */
function showLoupe(p) {
  const c = ui.loupe, ed = calEdit;
  if (!ed || !p) { c.hidden = true; return; }
  const size = 132, dpr = Math.min(2, window.devicePixelRatio || 1), zoom = 4;
  if (c.width !== size * dpr) { c.width = c.height = size * dpr; }
  c.hidden = false;
  c.classList.toggle('right', p[0] < 0.5);          // in the top corner away from the point
  const ctx = c.getContext('2d'), k = pictureScale(ed.W, ed.H), sw = size / zoom * k, n = c.width;
  ctx.fillStyle = '#101214'; ctx.fillRect(0, 0, n, n);
  const v = ui.video;
  try {
    if (v.videoWidth > 0) {
      // The video's own pixels may differ from the size the marks are counted in (a wireless picture changes size).
      const kx = v.videoWidth / ed.W, ky = v.videoHeight / ed.H;
      ctx.drawImage(v, (p[0] * ed.W - sw / 2) * kx, (p[1] * ed.H - sw / 2) * ky, sw * kx, sw * ky, 0, 0, n, n);
    }
  } catch (e) { /* the magnifier is a convenience */ }
  const mid = n / 2, gap = 5 * dpr;
  for (const pass of [0, 1]) {
    ctx.strokeStyle = pass ? '#ffffff' : 'rgba(0,0,0,0.7)'; ctx.lineWidth = pass ? 1 * dpr : 3 * dpr;
    ctx.beginPath();
    ctx.moveTo(0, mid); ctx.lineTo(mid - gap, mid); ctx.moveTo(mid + gap, mid); ctx.lineTo(n, mid);
    ctx.moveTo(mid, 0); ctx.lineTo(mid, mid - gap); ctx.moveTo(mid, mid + gap); ctx.lineTo(mid, n);
    ctx.stroke();
  }
}
function loupeLoop() {
  const ed = calEdit;
  const at = ed && (ed.drag || ed.focus);
  if (!at) { ui.loupe.hidden = true; return; }
  showLoupe(ed[at.part][at.end]);
  requestAnimationFrame(loupeLoop);
}
function bindMarks() {
  const svg = ui.marks;
  const spot = (e) => {
    const m = svg.getScreenCTM();
    if (!m || !calEdit) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(m.inverse());
    return [p.x / calEdit.W, p.y / calEdit.H];
  };
  const within = (p) => [clamp(p[0], 0, 1), clamp(p[1], 0, 1)];
  svg.addEventListener('pointerdown', (e) => {
    const ed = calEdit, at = spot(e);
    if (!ed || !at || (e.button !== undefined && e.button > 0)) return;
    const hit = e.target.closest && e.target.closest('.hit');
    let part, end, off = [0, 0];
    if (hit) { part = hit.dataset.part; end = hit.dataset.end; off = [ed[part][end][0] - at[0], ed[part][end][1] - at[1]]; }
    else if (ed.armed) {
      part = ed.armed;
      end = !ed[part].a ? 'a' : !ed[part].b ? 'b' : null;
      if (!end) return;
      ed[part][end] = within(at);
      if (ed[part].a && ed[part].b) ed.armed = null;
    } else return;
    e.preventDefault();
    try { svg.setPointerCapture(e.pointerId); } catch (x) { /* the drag still works while the pointer stays over the picture */ }
    ed.drag = { part, end, id: e.pointerId, off };
    ed.focus = null;
    renderMarks(); refreshCalPanel(); loupeLoop();
  });
  svg.addEventListener('pointermove', (e) => {
    const ed = calEdit, at = spot(e);
    if (!ed || !ed.drag || ed.drag.id !== e.pointerId || !at) return;
    ed[ed.drag.part][ed.drag.end] = within([at[0] + ed.drag.off[0], at[1] + ed.drag.off[1]]);
    renderMarks(); refreshCalPanel();
  });
  const drop = (e) => {
    const ed = calEdit;
    if (!ed || !ed.drag || ed.drag.id !== e.pointerId) return;
    const was = ed.drag;
    ed.drag = null;
    if (!ed.focus) ui.loupe.hidden = true;
    renderMarks(); refreshCalPanel();
    // Both floor marks are in: the measured distance is the next thing to give.
    const box = $('#c-m');
    if (was.part === 'dist' && ed.dist.a && ed.dist.b && box && !box.value && e.pointerType === 'mouse') box.focus();
  };
  svg.addEventListener('pointerup', drop);
  svg.addEventListener('pointercancel', drop);
  svg.addEventListener('focusin', (e) => {
    const ed = calEdit, hit = e.target.closest && e.target.closest('.hit');
    if (!ed || !hit) return;
    const had = ed.focus;
    ed.focus = { part: hit.dataset.part, end: hit.dataset.end };
    if (!had && !ed.drag) loupeLoop();
  });
  svg.addEventListener('focusout', (e) => {
    // Rebuilding the marks drops the focus for a moment; only a real move elsewhere ends it.
    const ed = calEdit;
    if (!ed || !ed.focus) return;
    const to = e.relatedTarget;
    if (to && !(to.closest && to.closest('#marks'))) ed.focus = null;
    else if (!to) setTimeout(() => { if (calEdit === ed && ed.focus && !(document.activeElement && document.activeElement.closest && document.activeElement.closest('#marks'))) ed.focus = null; }, 0);
  });
  svg.addEventListener('keydown', (e) => {
    const ed = calEdit, hit = e.target.closest && e.target.closest('.hit');
    const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
    if (!ed || !hit || !step) return;
    e.preventDefault();
    const n = e.shiftKey ? 10 : 1, part = hit.dataset.part, end = hit.dataset.end, p = ed[part][end];
    ed.focus = { part, end };
    ed[part][end] = within([p[0] + step[0] * n / ed.W, p[1] + step[1] * n / ed.H]);
    renderMarks(); refreshCalPanel();
  });
}

/* ------------------------------------------------------------------ the calibration panel */
/** The distance as typed, in metres: { m, value, unit }, or null if it is not a length yet. */
function calTyped(ed) {
  const unit = LENGTH_UNITS[ed.unit] ? ed.unit : 'm', value = parseFloat(String(ed.value).replace(',', '.'));
  return isNum(value) && value > 0 ? { m: value * LENGTH_UNITS[unit][1], value, unit } : null;
}
/** Is what has been marked so far usable? { ok, dist, up, distSay: [tone, text], upSay, typed, k } */
function calCheck(ed) {
  const out = { ok: false, dist: false, up: false, distSay: null, upSay: null, typed: calTyped(ed), k: {} };
  const d = ed.dist, u = ed.up;
  let unfinished = false;
  // The level first: the floor marks are judged on the picture once it is levelled.
  let upCal = null;
  if (!u.a) out.upSay = ed.armed === 'up' ? ['next', 'Click the top of the upright in the picture.'] : null;
  else if (!u.b) { out.upSay = ['next', 'Now click the bottom of the same upright.']; unfinished = true; }
  else {
    const k = E.calibrate({ up: u }, ed.W, ed.H);
    if (!isNum(k.rollDeg) || k.upPct < 10) { out.upSay = ['bad', 'Those two points are too close together to read an angle from. Pick a longer upright.']; unfinished = true; }
    else if (Math.abs(k.rollDeg) > E.MAX_ROLL) { out.upSay = ['bad', 'That line is ' + Math.abs(k.rollDeg).toFixed(0) + '° off upright. Pick something that stands straight up, or set the camera straight.']; unfinished = true; }
    else {
      out.up = true; upCal = u;
      out.upSay = Math.abs(k.rollDeg) < 0.3 ? ['good', 'The camera is level to within 0.3°.']
        : Math.abs(k.rollDeg) > 5 ? ['warn', 'The picture is ' + degWords(k.rollDeg) + ' off level. The angles will be corrected for it, but a camera this far off is worth setting straight.']
        : ['good', 'The picture is ' + degWords(k.rollDeg) + ' off level. Lean and tilt angles will be corrected for it.'];
    }
  }
  if (!d.a) out.distSay = ed.armed === 'dist' ? ['next', 'Click the first floor mark in the picture.'] : null;
  else if (!d.b) { out.distSay = ['next', 'Now click the second floor mark.']; unfinished = true; }
  else {
    const t = out.typed, k = E.calibrate({ dist: { a: d.a, b: d.b, m: t ? t.m : 1 }, up: upCal }, ed.W, ed.H);
    out.k = k;
    if (!isNum(k.spanPct) || k.spanPct < SPAN_LEAST) { out.distSay = ['bad', 'The marks are too close together in the picture to set a scale from. Put them a third of the picture apart or more.']; unfinished = true; }
    else if (Math.abs(k.slantDeg) > SLANT_MOST) { out.distSay = ['bad', 'The line between the marks slopes ' + Math.abs(k.slantDeg).toFixed(0) + '° in the picture. Marks on a walkway filmed from the side lie almost level across it: check both points.']; unfinished = true; }
    else if (!t) { out.distSay = ['next', 'Enter the measured distance between the marks.']; unfinished = true; }
    else if (t.m < 0.5 || t.m > 30) { out.distSay = ['bad', 'A walkway distance is between 0.5 and 30 metres. Check the number and the unit.']; unfinished = true; }
    else {
      out.dist = true;
      const across = 'The picture shows about ' + k.acrossM.toFixed(1) + ' m' + (t.unit === 'ft' || t.unit === 'in' ? ' (' + (k.acrossM / 0.3048).toFixed(0) + ' ft)' : '') + ' of floor from side to side at the walking line.';
      out.distSay = Math.abs(k.slantDeg) > SLANT_NOTE ? ['warn', 'Scale set. The line between the marks slopes ' + degWords(k.slantDeg) + ' in the picture: if the floor is level, the camera is tilted or not square to the walkway. Set it straight and mark again for the best accuracy.']
        : k.spanPct < SPAN_GOOD ? ['warn', 'Scale set, but the marks span only ' + k.spanPct + '% of the picture. Further apart gives a more exact scale. ' + across]
        : ['good', 'Scale set. ' + across];
    }
  }
  out.ok = !unfinished && (out.dist || out.up);
  return out;
}
function phoneLevelWords(me) {
  if (!me || me.kind !== 'phone') return '';
  const lv = me.level;
  if (!lv) return me.levelNone ? 'This phone gives no level reading.' : '';
  return 'The phone’s own sensor reads ' + degWords(lv.roll) + ' off level' + (Math.abs(lv.pitch) >= 1 ? ', pointing ' + Math.abs(lv.pitch).toFixed(0) + '° ' + (lv.pitch < 0 ? 'down' : 'up') : '') + '.';
}
function openCalibration() {
  const t = calTarget();
  if (!t) return;
  const cur = t.cal && sameShape(t.cal.aspect, t.W, t.H) ? t.cal : null;
  const copy = (p) => (p ? [p[0], p[1]] : null);
  calEdit = {
    kind: t.kind, W: t.W, H: t.H, had: !!cur,
    dist: { a: copy(cur && cur.dist && cur.dist.a), b: copy(cur && cur.dist && cur.dist.b) },
    up: { a: copy(cur && cur.up && cur.up.a), b: copy(cur && cur.up && cur.up.b) },
    value: cur && cur.dist ? String(+(isNum(cur.dist.value) ? cur.dist.value : cur.dist.m).toFixed(3)) : '',
    unit: (cur && cur.dist && cur.dist.unit) || savedUnit(),
    armed: null, drag: null, focus: null,
  };
  // Start with the part this view needs and does not have yet.
  const front = S.form.camera === 'front';
  calEdit.armed = !front && !calEdit.dist.a ? 'dist' : front && !calEdit.up.a ? 'up' : null;
  if (t.kind !== 'live') Replay.play(false);          // a still picture to mark
  ui.calib.dataset.built = '';
  renderStage();
  ui.stage.scrollIntoView({ block: 'nearest' });       // the picture is what gets clicked: keep all of it in view
}
function closeCalibration() {
  if (!calEdit) return;
  calEdit = null;
  ui.loupe.hidden = true;
}
function cancelCalibration() { closeCalibration(); renderStage(); }
/** Put a calibration in force (or take it away) for what is on the stage, and measure again with it. */
function setCal(cal) {
  const t = calTarget();
  if (!t) return;
  if (t.kind === 'live' || t.kind === 'footage') {
    cam.cal = cal; cam.calRestored = false; cam.calMoved = false; cam.farCount = 0;
    calShelf.put(camKey(cam), cal);
  }
  if (t.kind === 'video') lastFileCal = cal || lastFileCal;
  if (t.kind !== 'live' && S.capture) {
    S.capture.cal = cal ? Object.assign({}, cal, S.capture.cal && S.capture.cal.sensor ? { sensor: S.capture.cal.sensor } : {}) : (S.capture.cal && S.capture.cal.sensor ? { dist: null, up: null, sensor: S.capture.cal.sensor } : null);
    // A session already saved from this walk is replaced by the calibrated reading when it is saved again.
    if (S.savedId) S.capture.replaces = S.savedId;
  }
}
function saveCalibration() {
  const ed = calEdit;
  if (!ed) return;
  const chk = calCheck(ed), t = calTarget();
  if (!chk.ok || !t) return;
  const cal = { at: Date.now(), aspect: ed.W / ed.H,
    dist: chk.dist ? { a: ed.dist.a, b: ed.dist.b, m: chk.typed.m, value: chk.typed.value, unit: chk.typed.unit } : null,
    up: chk.up ? { a: ed.up.a, b: ed.up.b } : null };
  if (cam && cam.kind === 'phone' && cam.level) cal.phone = { roll: cam.level.roll, pitch: cam.level.pitch };
  try { localStorage.setItem(UNIT_KEY, ed.unit); } catch (e) { /* remembered for this visit only */ }
  setCal(cal);
  closeCalibration();
  const parts = [chk.dist ? 'the distance' : '', chk.up ? 'the level' : ''].filter(Boolean).join(' and ');
  if (t.kind === 'live') { say('Calibrated for ' + parts + '. Press Start recording when the patient is ready.'); renderStage(); }
  else { compute(); say('Calibrated for ' + parts + '. The results use it now.'); }
}
function removeCalibration() {
  const t = calTarget();
  if (!t) return;
  setCal(null);
  closeCalibration();
  if (t.kind === 'live') { say('Calibration removed.'); renderStage(); } else { compute(); say('Calibration removed. The results no longer use it.'); }
}
function renderCalPanel() {
  const box = ui.calib, ed = calEdit;
  box.hidden = !ed;
  if (!ed) { box.replaceChildren(); delete box.dataset.built; return; }
  if (box.dataset.built === '1') { refreshCalPanel(); return; }
  box.dataset.built = '1';
  const b = (text, cls, fn, id) => el('button', { class: 'btn ' + cls, type: 'button', text, id, on: { click: fn } });
  const arm = (part) => { ed[part] = { a: null, b: null }; ed.armed = part; ed.focus = null; renderMarks(); refreshCalPanel(); };
  const front = S.form.camera === 'front';
  const dist = el('div', { class: 'c-part' },
    el('h4', {}, 'Distance', el('span', { text: 'for step length and speed, from a side view' })),
    el('p', { text: 'Put two marks on the floor on the line the patient walks along, a measured distance apart. Then click each mark in the picture.' }),
    el('div', { class: 'c-row' },
      el('label', { for: 'c-m', text: 'Distance between the marks' }),
      el('input', { id: 'c-m', type: 'number', inputmode: 'decimal', min: '0', step: 'any', value: ed.value, autocomplete: 'off', on: {
        input: (e) => { ed.value = e.target.value; renderMarks(); refreshCalPanel(); },
        keydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); saveCalibration(); } } } }),
      el('select', { id: 'c-unit', 'aria-label': 'Unit of the distance', on: { change: (e) => { ed.unit = e.target.value; renderMarks(); refreshCalPanel(); } } },
        Object.keys(LENGTH_UNITS).map((u) => el('option', { value: u, text: LENGTH_UNITS[u][0], selected: u === ed.unit }))),
      b('Mark the floor marks', 'small', () => arm('dist'), 'c-again-dist')),
    el('p', { class: 'c-read', id: 'c-read-dist', role: 'status' }));
  const up = el('div', { class: 'c-part' },
    el('h4', {}, 'Level', el('span', { text: 'for lean and tilt angles, in any view' })),
    el('p', { text: 'Click the top and the bottom of something that stands straight up near the middle of the picture: a door frame, a wall corner, a weighted string.' }),
    cam && cam.kind === 'phone' ? el('p', { id: 'c-phone' }) : null,
    el('div', { class: 'c-row' }, b('Mark an upright', 'small', () => arm('up'), 'c-again-up')),
    el('p', { class: 'c-read', id: 'c-read-up', role: 'status' }));
  const reuse = ed.kind === 'video' && lastFileCal && lastFileCal !== (S.capture && S.capture.cal) && sameShape(lastFileCal.aspect, ed.W, ed.H)
    ? b('Use the marks from the last video', 'small', () => {
      const c = lastFileCal, copy = (p) => (p ? [p[0], p[1]] : null);
      ed.dist = { a: copy(c.dist && c.dist.a), b: copy(c.dist && c.dist.b) }; ed.up = { a: copy(c.up && c.up.a), b: copy(c.up && c.up.b) };
      if (c.dist) { ed.value = String(+(isNum(c.dist.value) ? c.dist.value : c.dist.m).toFixed(3)); ed.unit = c.dist.unit || 'm'; $('#c-m').value = ed.value; $('#c-unit').value = ed.unit; }
      ed.armed = null; renderMarks(); refreshCalPanel();
    }) : null;
  box.replaceChildren(...[
    el('h3', { text: ed.kind === 'live' ? 'Calibrate this camera position' : 'Calibrate this video' }),
    el('p', { text: ed.kind === 'live' ? 'Do this once the camera stands where it will stay. It holds until the camera, its zoom or the floor marks move.'
      : 'Mark what the camera saw. Move the slider to a moment where the floor marks are clear of the patient. Drag a point, or use the arrow keys, to adjust it.' }),
    reuse ? el('p', {}, 'Same camera position as the last video? ', reuse) : null,
    front ? null : dist, up,
    el('div', { class: 'c-acts' },
      b('Save calibration', 'primary', saveCalibration, 'c-save'), b('Cancel', '', cancelCalibration, 'c-cancel'),
      ed.had ? b('Remove calibration', 'quiet', removeCalibration, 'c-remove') : null)].filter(Boolean));
  refreshCalPanel();
}
function refreshCalPanel() {
  const ed = calEdit;
  if (!ed || ui.calib.dataset.built !== '1') return;
  const chk = calCheck(ed);
  const read = (id, say) => { const n = $('#' + id); if (!n) return; const text = say ? say[1] : ''; if (n.textContent !== text) n.textContent = text; n.dataset.tone = say ? say[0] : ''; };
  read('c-read-dist', chk.distSay);
  read('c-read-up', chk.upSay);
  const label = (id, text) => { const n = $('#' + id); if (n && n.textContent !== text) n.textContent = text; };
  label('c-again-dist', ed.dist.a ? 'Mark them again' : 'Mark the floor marks');
  label('c-again-up', ed.up.a ? 'Mark it again' : 'Mark an upright');
  const save = $('#c-save'); if (save) save.disabled = !chk.ok;
  const ph = $('#c-phone'); if (ph) { const text = phoneLevelWords(cam) + (cam && cam.level ? ' Set the phone straight first; an upright then takes out what is left.' : ''); if (ph.textContent !== text) ph.textContent = text; ph.hidden = !text; }
}

/* ------------------------------------------------------------------ the line that says how things stand */
function renderCalLine() {
  const box = ui.calline;
  const live = !!cam && cam.mode === 'live' && cam.ready;
  const show = !calEdit && !S.job && !(cam && cam.mode !== 'live' && cam.mode !== 'review') && (live || (!!S.capture && !!S.source));
  box.hidden = !show;
  if (!show) { delete box.dataset.sig; return; }
  const c = calNow(), W = live ? cam.W : S.capture.W, H = live ? cam.H : S.capture.H;
  const k = c ? E.calibrate(c, W, H) : {};
  const has = !!c && (isNum(k.mPerPx) || isNum(k.rollDeg));
  let tone = 'off', head, rest = '';
  if (has) {
    const parts = [];
    if (isNum(k.mPerPx)) parts.push('floor marks ' + distWords(c.dist) + ' apart');
    if (isNum(k.rollDeg)) parts.push(Math.abs(k.rollDeg) < 0.3 ? 'level checked' : 'picture levelled by ' + degWords(k.rollDeg));
    head = 'Calibrated' + (isNum(c.at) ? ' at ' + clockWords(c.at) : '') + ':';
    rest = ' ' + parts.join('; ') + '.';
    tone = 'on';
    if (live && cam.calMoved) { tone = 'off'; head = 'The phone has moved since it was calibrated.'; rest = ' Calibrate again.'; }
    else if (live && cam.calRestored) rest += ' Carried over from earlier: check that the crosses in the picture still sit on the floor marks.';
    else if (live) rest += ' The crosses in the picture should sit on the floor marks; if they do not, the camera has moved.';
  } else {
    head = 'Not calibrated.';
    rest = live ? ' Press Calibrate once the camera stands where it will stay.' : calTarget() ? ' If the floor marks show in this video, press Calibrate for lengths in real units.' : cam ? ' Calibrate on the live picture before the next walk.' : '';
  }
  const phone = live ? phoneLevelWords(cam).replace('The phone’s own sensor reads', 'Phone level:').replace('This phone gives no level reading.', 'Phone level: no reading from this phone.') : '';
  const sig = tone + '|' + head + rest + '|' + phone;
  if (box.dataset.sig === sig) return;          // rebuilt only when what it says changes
  box.dataset.sig = sig;
  box.replaceChildren(...[el('span', { class: 'dot' + (tone === 'on' ? ' on' : ''), 'aria-hidden': 'true' }), el('span', {}, el('strong', { text: head }), rest),
    phone ? el('span', { class: 'more', text: phone }) : null].filter(Boolean));
}

/* ------------------------------------------------------------------ a phone's own level */
/** The phone says how it is being held (a few times a second, while it changes). */
function phoneLevel(me, m) {
  if (m && m.none) { me.level = null; me.levelNone = true; }
  else if (m && isNum(m.roll) && isNum(m.pitch)) {
    me.level = { roll: m.roll, pitch: m.pitch }; me.levelNone = false;
    if (me.recording) me.levels.push([m.roll, m.pitch]);
    const ref = me.cal && me.cal.phone;
    if (ref) {
      const far = Math.abs(m.roll - ref.roll) > MOVED_DEG || Math.abs(m.pitch - ref.pitch) > MOVED_DEG;
      me.farCount = far ? (me.farCount || 0) + 1 : 0;
      if (me.farCount >= 2 && !me.calMoved) { me.calMoved = true; if (me.mode === 'live' && !me.recording && !calEdit) { say('The phone has moved since it was calibrated. Calibrate again before the next walk.'); renderStage(); } }
    }
  } else return;
  if (calEdit) refreshCalPanel(); else renderCalLine();
}
/** The calibration as it stood for the walk just recorded, with how the phone was held during it. */
function calSnapshot(me) {
  let out = me.cal ? Object.assign({}, me.cal) : null;
  if (me.kind === 'phone') {
    const seen = (me.levelAtStart ? [me.levelAtStart] : []).concat(me.levels || [], me.level ? [[me.level.roll, me.level.pitch]] : []);
    if (seen.length) {
      const mid = (i) => { const a = seen.map((x) => x[i]).sort((x, y) => x - y); return +a[Math.floor(a.length / 2)].toFixed(1); };
      out = Object.assign(out || { dist: null, up: null }, { sensor: { roll: mid(0), pitch: mid(1) } });
    }
    if (out && me.cal && me.calMoved) out.moved = true;
  }
  return out;
}
