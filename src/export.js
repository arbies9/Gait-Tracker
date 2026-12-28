/* Gait Tracker app: what a walk leaves behind as files.
   1. The results as an Excel workbook whose first sheet looks like the results page, with every
      number behind it on further sheets.
   2. The footage again, with the tracking drawn on it. */

/* Files look the same whatever colours the screen is in: they always use the light set. */
const FILE = { p: '2A78D6', i: 'EB6834', ink: '16191C', ink2: '4A5056', muted: '6C737A', hair: 'E2E3E0', axis: 'C3C6C5', wash: 'F0F1EF', good: '0CA30C', warn: 'FAB219', crit: 'D03B3B' };
const cap1 = (s) => s.charAt(0).toUpperCase() + s.slice(1);

/** What this walk's files are called, without the ending: the same stem as its footage. */
function walkStem() {
  const clip = S.capture && S.capture.clip;
  if (clip && clip.blob) return footageName(clip).replace(/\.(mp4|webm)$/, '');
  if (S.source && S.source.kind === 'video' && S.source.name) return S.source.name.replace(/\.[A-Za-z0-9]{2,5}$/, '') || 'walk';
  const d = new Date();
  return (fileSafe(S.form.patient) || 'walk') + '_' + (S.form.date || todayISO()) + '_' + pad2(d.getHours()) + '-' + pad2(d.getMinutes()) + '-' + pad2(d.getSeconds());
}

/* ------------------------------------------------------------------ pictures for the workbook */
const SVG_LOOK = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity', 'stroke-dasharray', 'stroke-linecap', 'stroke-linejoin', 'opacity', 'font-family', 'font-size', 'font-weight'];
/* The picture is made at once, with toDataURL. toBlob hands the work to the browser's idle time, and a browser
   that finds none (while the page scrolls, or just after a press) waits about a second for each picture: a
   history workbook of sixty charts then took a minute where it takes one second. */
function canvasPng(c) {
  return new Promise((resolve, reject) => {
    try {
      const url = c.toDataURL('image/png'), at = url.indexOf(',');
      if (at < 0 || !/^data:image\/png/.test(url)) return reject(new Error('picture'));
      const bin = atob(url.slice(at + 1)), out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      resolve(out);
    } catch (e) { reject(e); }
  });
}
/** Any drawing from the page (an svg element inside .for-file) as a PNG twice as fine as the screen.
    pad: room added at the sides, for labels the page lets run past the edge of a chart. */
async function svgPng(svg, pad) {
  // Away from the page the picture has no style sheet, so every part carries its own look.
  for (const n of [...svg.querySelectorAll('*')]) {
    if (!n.isConnected) continue;
    const cs = getComputedStyle(n);
    if (n.classList.contains('hit') || cs.visibility === 'hidden' || cs.display === 'none') { n.remove(); continue; }
    n.setAttribute('style', SVG_LOOK.map((k) => k + ':' + cs.getPropertyValue(k)).join(';'));
    n.removeAttribute('class'); n.removeAttribute('tabindex');
  }
  for (const a of ['class', 'tabindex', 'role', 'aria-label', 'aria-hidden']) svg.removeAttribute(a);
  const W = +svg.getAttribute('width') + 2 * pad, H = +svg.getAttribute('height'), k = 2;
  svg.setAttribute('viewBox', (-pad) + ' 0 ' + W + ' ' + H); svg.setAttribute('width', W);
  const xml = new XMLSerializer().serializeToString(svg);
  const img = new Image();
  await new Promise((resolve, reject) => { img.onload = resolve; img.onerror = () => reject(new Error('chart picture')); img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(xml); });
  const c = document.createElement('canvas');
  c.width = Math.round(W * k); c.height = Math.round(H * k);
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(img, 0, 0, c.width, c.height);
  return { png: await canvasPng(c), w: W, h: H };
}
/** One of the page's charts, drawn again in the file colours to be `width` pixels wide, as a PNG. */
async function chartPng(chart, width, box) {
  const PAD = 8, plot = el('div', { class: 'plot' });
  box.append(plot);
  try {
    chart.draw(plot, width - 2 * PAD, { show() {}, hide() {} }, true);
    const svg = plot.querySelector('svg');
    return svg ? await svgPng(svg, PAD) : null;
  } finally { plot.remove(); }
}
/** The thin bar of a tracking-check meter. */
async function barPng(pct, w, h) {
  const k = 2, c = document.createElement('canvas');
  c.width = w * k; c.height = h * k;
  const ctx = c.getContext('2d');
  const pill = (width, color) => { ctx.fillStyle = color; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(0, 0, width, h * k, h * k / 2); else ctx.rect(0, 0, width, h * k); ctx.fill(); };
  ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, c.width, c.height);
  pill(c.width, '#' + FILE.wash);
  if (pct > 0) pill(Math.max(h * k, c.width * clamp(pct, 0, 100) / 100), '#' + FILE.ink2);
  return { png: await canvasPng(c), w, h };
}

/* ------------------------------------------------------------------ the results page, read back as blocks */
/** Turn the results sections (the same elements the page shows) into a flat list of blocks to lay out in cells. */
function blocksFrom(nodes) {
  const out = [];
  const text = (n) => (n ? n.textContent.replace(/\s+/g, ' ').trim() : '');
  const runs = (n) => [...n.childNodes].map((c) => ({ text: c.textContent, b: c.nodeType === 1 && /^(STRONG|B)$/.test(c.tagName) })).filter((x) => x.text);
  const hue = (i) => { const c = i.style.getPropertyValue('--c'); return /--i\b/.test(c) ? FILE.i : /--p\b/.test(c) ? FILE.p : FILE.ink2; };
  const walk = (n) => {
    if (!n || n.nodeType !== 1) return;
    const is = (sel) => n.matches(sel);
    if (is('section')) { out.push({ kind: 'section' }); [...n.children].forEach(walk); }
    else if (is('h2')) out.push({ kind: 'h2', text: text(n) });
    else if (is('h3')) out.push({ kind: 'h3', text: text(n) });
    else if (is('p.callout')) out.push({ kind: 'callout', runs: runs(n) });
    else if (is('p.lede')) out.push({ kind: 'p', text: text(n) });
    else if (is('p.note')) out.push({ kind: 'note', text: text(n) });
    else if (is('.verdict')) out.push({ kind: 'verdict', level: n.querySelector('.badge.bad') ? 'bad' : n.querySelector('.badge.warn') ? 'warn' : 'good', title: text(n.querySelector('strong')), sub: text(n.querySelector('.note')) });
    else if (is('ul.flags')) [...n.children].forEach((li) => out.push({ kind: 'flag', text: text(li) }));
    else if (is('.meters')) out.push({ kind: 'meters', rows: [...n.children].map((m) => ({ name: text(m.children[0]), pct: parseFloat(text(m.children[1])) || 0 })) });
    else if (is('.tiles')) {
      out.push({ kind: 'tiles', tiles: [...n.children].map((t) => {
        const v = t.querySelector('.v'), small = v.querySelector('small');
        return { k: text(t.querySelector('.k')), v: [...v.childNodes].filter((c) => c !== small).map((c) => c.textContent).join('').trim(), unit: text(small), deg: !!(small && small.classList.contains('deg')), d: text(t.querySelector('.d')) };
      }) });
    } else if (is('figure.chart')) {
      out.push({ kind: 'chart', chart: n._chart, title: text(n.querySelector('h3')), sub: (n._chart && n._chart.stillSub) || text(n.querySelector('.chart-sub')),
        legend: [...n.querySelectorAll('.legend > span')].map((s) => ({ name: text(s), color: hue(s.querySelector('i')), box: s.querySelector('i').classList.contains('box') })) });
    } else if (is('details.method')) { out.push({ kind: 'h3', text: text(n.querySelector('summary')) }); n.querySelectorAll('p').forEach((p) => out.push({ kind: 'p', text: text(p) })); }
    // The History page: which two visits are compared, the count of changes, and one row for each measure.
    else if (is('.toolbar')) {
      const picks = [...n.querySelectorAll('select')].map((x) => (x.selectedOptions[0] ? x.selectedOptions[0].textContent.replace(/ · (.*)$/, ' ($1)') : ''));
      if (picks.length === 2) out.push({ kind: 'p', text: 'Comparing the visit of ' + picks[0] + ' with the visit of ' + picks[1] + '.' });
    } else if (is('p.p-sum')) out.push({ kind: 'sum', runs: runs(n) });
    else if (is('.prows')) {
      out.push({ kind: 'prows', rows: [...n.children].map((x) => ({
        name: text(x.querySelector('.p-link')), under: text(x.querySelector('.p-name .p-under')), svg: x.querySelector('.p-spark svg'),
        from: text(x.querySelector('.p-vals span')), to: text(x.querySelector('.p-vals b')),
        mark: text(x.querySelector('.p-mark')), tone: x.querySelector('.p-mark.good') ? 'good' : x.querySelector('.p-mark.bad') ? 'crit' : 'ink2',
        word: text(x.querySelector('.p-call b')), detail: text(x.querySelector('.p-call .p-under')) })) });
    }
  };
  nodes.forEach(walk);
  return out;
}

/* ------------------------------------------------------------------ sheet 1: the report */
const textWidth = (() => {
  let ctx = null;
  return (text, pt, bold) => {
    if (!ctx) ctx = document.createElement('canvas').getContext('2d');
    ctx.font = (bold ? 'bold ' : '') + (pt * 96 / 72) + 'px Arial, Helvetica, sans-serif';
    return ctx.measureText(text).width * 1.07;      // a spreadsheet sets text a little wider than a browser does
  };
})();
/** How many lines a text takes when wrapped to a width in pixels. */
function linesFor(text, pt, widthPx, bold) {
  let lines = 0;
  const space = textWidth(' ', pt, bold);
  for (const para of String(text).split('\n')) {
    let w = 0;
    lines++;
    for (const word of para.split(/\s+/)) {
      const ww = textWidth(word, pt, bold);
      if (w > 0 && w + space + ww > widthPx) { lines++; w = ww; } else w += (w > 0 ? space : 0) + ww;
    }
  }
  return lines;
}
/** What the report says about the session, above the results: the same things the page's form holds. */
function walkFacts(r) {
  const f = S.form, cap = S.capture, src = S.source || {}, now = new Date();
  const video = cap.simulated ? '' : cap.clip ? cap.clip.savedAs || '' : src.kind === 'video' ? src.name || '' : '';
  const how = cap.simulated ? (r.activity === 'cycle' ? 'A simulated rider, not a patient' : 'A simulated walker, not a patient') : src.kind === 'video' ? (src.clip ? 'The footage of the walk, frame by frame' : 'The video, frame by frame') : 'The live picture';
  const fps = r.quality && r.quality.fps;
  return [
    ['Patient code', f.patient.trim() || 'not given'],
    ['Session date', niceDate(f.date, true)],
    ['Prosthetic side', { left: 'Left', right: 'Right', both: 'Both', none: 'None' }[f.side] || ''],
    ['Measured', r.activity === 'stairs' ? 'Stairs' : r.activity === 'cycle' ? 'Cycling, on a bike that stays in place' : 'Walking on the level'],
    ['Leg measured', r.activity === 'cycle' && r.cycling ? cap1(cycleLeg(r.cycling.leg, limbs()).words) + ', the one toward the camera' : ''],
    ['Camera view', (r.view === 'side' ? 'From the side' : r.activity === 'stairs' ? 'From the foot of the stairs' : 'From the front or back') + (f.camera === 'auto' ? ', detected automatically' : ', set by hand')],
    ['Height', parseFloat(f.heightCm) ? parseFloat(f.heightCm) + ' cm' : 'not given'],
    ['Height of one step', r.activity === 'stairs' ? (isNum(r.stairs.step.cm) ? (+r.stairs.step.cm.toFixed(1)) + ' cm' : 'not given') : ''],
    ['Note', f.note.trim()],
    ['Video file', video],
    ['Copy with tracking', (cap.tracked && cap.tracked.name) || ''],
    ['Measured from', how + (fps ? ', ' + Math.round(fps) + ' frames a second' : '')],
    ['Calibration', calSummary(r, cap).title],
    ['Length measured', isNum(r.duration) ? r.duration.toFixed(1) + ' seconds' : ''],
    ['File made', niceDate(todayISO(), true) + ' at ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ', by Gait Tracker ' + E.VERSION],
  ].filter((x) => x[1]);
}
/** Lay a report out in cells. o: { sub, factsTitle, facts: [[label, value]], blocks, othersTitle, othersIntro, others: [[sheet, what it holds]] } */
function writeReport(sh, o) {
  const facts = o.facts, blocks = o.blocks, others = o.others;
  const COLS = 12, PX = 72, PT = 0.75;                 // twelve equal columns; one pixel is three quarters of a point
  sh.width(0, COLS - 1, PX);
  let r = 0;
  // Printed at 75%, which fits the twelve columns across both Letter and A4 paper with room to
  // spare (spreadsheet programs do not agree to the pixel on how wide a column is). One page then
  // holds about 920 points of rows. Where the page will turn is followed row by row, so that a
  // chart, a row of figures or a heading can be moved whole to the next page instead of being cut.
  const PAGE = 920;
  let y = 0, pageTop = 0;
  const tall = (pt) => { if (y + pt > pageTop + PAGE) pageTop = y; sh.height(r, pt); y += pt; r++; };
  // A section heading, with any plain lines of text right under it, that nothing weightier has followed yet.
  // If the first weighty thing has to move to the next page, the heading goes with it.
  let head = null;
  const newPage = (row, at) => { if (head) { row = head.row; at = head.y; head = null; } sh.breakBefore(row); pageTop = at; };
  const whole = (fn) => { const r0 = r, y0 = y, top0 = pageTop; fn(); if (pageTop !== top0 && y0 > top0 && y - y0 < PAGE) newPage(r0, y0); };
  const gap = (pt) => tall(pt);
  const plain = (v) => (typeof v === 'string' ? v : v.rich.filter(Boolean).map((x) => x.text).join(''));
  /** A stretch of text across columns c0..c1 on the current row. Returns the height it needs, in points. */
  const put = (value, spec, c0, c1) => {
    sh.cell(r, c0, value, spec); sh.merge(r, c0, r, c1, spec);
    const sz = spec.sz || 10, room = (c1 - c0 + 1) * PX - 8 - (spec.indent || 0) * 9;
    const tallest = typeof value === 'string' ? sz : Math.max(...value.rich.filter(Boolean).map((x) => x.sz || 10));
    return (spec.wrap ? linesFor(plain(value), sz, room, spec.b || typeof value !== 'string') : 1) * tallest * 1.3 + 4;
  };
  const line = (value, spec, min) => tall(Math.max(min || 0, put(value, spec, 0, COLS - 1)));
  const P = { color: FILE.ink2, wrap: true, v: 'top' }, NOTE = { sz: 9, color: FILE.muted, wrap: true, v: 'top' };
  const H2 = { sz: 15, b: true, v: 'bottom' }, H3 = { sz: 12, b: true, v: 'bottom' };

  line('Gait Tracker', { sz: 18, b: true, v: 'bottom' }, 28);
  line(o.sub, { color: FILE.muted, v: 'top' }, 16);
  gap(6);
  // The same line every screen carries, where nobody can miss it.
  { const cut = NOTICE.indexOf('. ') + 1; line({ rich: [{ text: NOTICE.slice(0, cut), b: true }, { text: NOTICE.slice(cut), color: FILE.ink2 }] }, { color: FILE.ink2, wrap: true, v: 'top', indent: 1, left: { c: FILE.ink, w: 'medium' } }); }
  gap(6);
  line(o.factsTitle, H2, 26);
  for (const [k, v] of facts) tall(Math.max(16, put(k, { color: FILE.ink2, v: 'top' }, 0, 1), put(v, { wrap: true, v: 'top' }, 2, COLS - 1)));

  for (const b of blocks) {
    if (b.kind === 'section') { head = null; if (pageTop + PAGE - y < 170) newPage(r, y); head = { row: r, y }; gap(12); }
    else if (b.kind === 'h2') line(b.text, Object.assign({ top: FILE.hair }, H2), 34);
    else if (b.kind === 'h3') { gap(8); line(b.text, H3, 20); }
    else if (b.kind === 'p') line(b.text, P);
    else if (b.kind === 'note') { gap(4); line(b.text, NOTE); }
    else if (b.kind === 'callout') { gap(4); line({ rich: b.runs.map((x) => ({ text: x.text, b: x.b, color: x.b ? FILE.ink : FILE.ink2 })) }, { color: FILE.ink2, wrap: true, v: 'top', indent: 1, left: { c: FILE.ink, w: 'medium' } }); gap(4); }
    else if (b.kind === 'verdict') {
      gap(4);
      line({ rich: [{ text: '●  ', sz: 12, color: FILE[b.level === 'bad' ? 'crit' : b.level] }, { text: b.title, b: true, sz: 12 }] }, { v: 'bottom' }, 20);
      if (b.sub) line(b.sub, { sz: 9, color: FILE.muted, wrap: true, v: 'top', indent: 2 });
    } else if (b.kind === 'flag') line('•  ' + b.text, Object.assign({ indent: 1 }, P));
    else if (b.kind === 'sum') { gap(4); line({ rich: b.runs.map((x) => ({ text: x.text, b: x.b, color: x.b ? FILE.ink : FILE.ink2 })) }, { color: FILE.ink2, wrap: true, v: 'top' }); }
    else if (b.kind === 'prows') {
      gap(8);
      const hd = { sz: 9, color: FILE.muted, bottom: FILE.hair, v: 'bottom' }, cell = { wrap: true, v: 'center', bottom: FILE.hair };
      put('Measure', hd, 0, 4); put('Every visit', hd, 5, 6); put('Earlier → later', hd, 7, 8); put('Reading', hd, 9, 11);
      tall(16);
      for (const x of b.rows) {
        whole(() => {
          const h = Math.max(30,
            put({ rich: [{ text: x.name, b: true }, x.under ? { text: '\n' + x.under, sz: 9, color: FILE.muted } : null] }, cell, 0, 4),
            put({ rich: [{ text: x.from + '  →  ', color: FILE.ink2 }, { text: x.to, b: true }] }, cell, 7, 8),
            put({ rich: [{ text: x.mark + '  ', b: true, color: FILE[x.tone] }, { text: x.word, b: true }, x.detail ? { text: '\n' + x.detail, sz: 9, color: FILE.muted } : null] }, cell, 9, 11));
          sh.merge(r, 5, r, 6, cell);
          if (x.pic) sh.picture(r, 5, x.pic.png, x.pic.w, x.pic.h, 'Every visit: ' + x.name, 10, Math.max(0, Math.round((h / PT - x.pic.h) / 2)));
          tall(h);
        });
      }
    }
    else if (b.kind === 'meters') {
      gap(6);
      whole(() => {
        for (const m of b.rows) {
          put(m.name, { v: 'center' }, 0, 4);
          sh.cell(r, 5, Math.round(m.pct) + '%', { color: FILE.ink2, h: 'right', v: 'center' });
          if (m.pic) sh.picture(r, 6, m.pic.png, m.pic.w, m.pic.h, m.name + ': ' + Math.round(m.pct) + '%', 10, Math.round((16 / PT - m.pic.h) / 2));
          tall(16);
        }
      });
    } else if (b.kind === 'tiles') {
      gap(8);
      const PER = 4, SPAN = COLS / PER;
      for (let i = 0; i < b.tiles.length; i += PER) {
        const group = b.tiles.slice(i, i + PER);
        whole(() => {
          group.forEach((t, k) => put(t.k, { color: FILE.ink2, v: 'bottom' }, k * SPAN, k * SPAN + SPAN - 1));
          tall(16);
          group.forEach((t, k) => put({ rich: [{ text: t.v, b: true, sz: 24 }, t.unit ? { text: (t.deg ? '' : ' ') + t.unit, sz: t.deg ? 16 : 11, color: FILE.ink2 } : null] }, { v: 'bottom' }, k * SPAN, k * SPAN + SPAN - 1));
          tall(34);
          tall(Math.max(8, ...group.map((t, k) => (t.d ? put(t.d, { sz: 9, color: FILE.muted, wrap: true, v: 'top' }, k * SPAN, k * SPAN + SPAN - 1) : 0))));
        });
        gap(8);
      }
    } else if (b.kind === 'chart') {
      gap(10);
      whole(() => {
        line(b.title, H3, 20);
        if (b.sub) line(b.sub, P);
        if (b.legend.length) {
          const rich = [];
          b.legend.forEach((it, i) => { rich.push({ text: (i ? '      ' : '') + (it.box ? '■ ' : '▬ '), color: it.color, sz: 10 }, { text: it.name, color: FILE.ink2 }); });
          line({ rich }, { wrap: true, v: 'top' }, 16);
        }
        if (b.pic) {
          gap(3);
          sh.picture(r, 0, b.pic.png, b.pic.w, b.pic.h, b.title + '. The values are on the other sheets of this workbook.');
          for (let n = Math.ceil((b.pic.h + 4) / 20); n > 0; n--) gap(15);
        }
      });
    }
    if (!['section', 'h2', 'h3', 'p', 'note', 'sum', 'callout'].includes(b.kind)) head = null;
  }
  head = null;

  if (pageTop + PAGE - y < 120) newPage(r, y);
  gap(12);
  line(o.othersTitle, Object.assign({ top: FILE.hair }, H2), 34);
  line(o.othersIntro, P);
  for (const [name, what] of others) tall(Math.max(16, put(name, { b: true, v: 'top' }, 0, 1), put(what, P, 2, COLS - 1)));
}

/* ------------------------------------------------------------------ the data sheets */
const HEAD = { b: true, bottom: FILE.ink, wrap: true, v: 'bottom' };
const SMALL = { sz: 9, color: FILE.muted };
const sideWord = (s) => (s === 'L' ? 'left' : 'right');
/** "Prosthetic (left)" and "Intact (right)", or "Left" and "Right" when no side is prosthetic. */
const legNames = (L) => [cap1(L.aLong), cap1(L.bLong)];

function numbersSheet(wb, r, L) {
  const sh = wb.sheet('Numbers', {}), rows = [];
  const [A, B] = legNames(L);
  const each = (label, unit, pair, fmt, extra) => { if (pair && (isNum(pair[L.a]) || isNum(pair[L.b]))) rows.push(Object.assign({ label, unit, a: pair[L.a], b: pair[L.b], fmt, diff: true }, extra)); };
  const whole = (label, unit, v, fmt) => { if (isNum(v)) rows.push({ label, unit, whole: v, fmt }); };
  const t = r.timing, l = r.lengths, a = r.angles, b = r.balance, q = r.quality || {};
  if (t) {
    whole('Cadence', 'steps/min', t.cadence, '0.0');
    whole('Walking speed', 'm/s', l.speedMps, '0.00');
    whole('Walking speed, relative to leg length', 'leg lengths/s', l.speed, '0.00');
    whole('Stride time', 's', t.strideTime, '0.00');
    whole('Stride time variability', '%', t.strideTimeCv, '0.0');
    whole('Double support (both feet on the ground)', '% of stride', t.doubleSupportPct, '0.0');
    each('Step time', 's', t.stepTime, '0.00');
    each('Time on the ground', 's', t.stanceTime, '0.00');
    each('Time in the air', 's', t.swingTime, '0.00');
    each('Time on the ground, share of stride', '%', t.stancePct, '0.0', { diff: false });
    // The difference in step length is worked out once, from the relative lengths: the centimetre figures are rounded.
    if (l.stepLengthM) each('Step length', 'cm', { L: 100 * l.stepLengthM.L, R: 100 * l.stepLengthM.R }, '0', { diff: false });
    each('Step length, relative to leg length', 'leg lengths', l.stepLength, '0.000');
    whole('Stride length', 'm', l.strideLengthM, '0.00');
    whole('Stride length, relative to leg length', 'leg lengths', l.strideLength, '0.00');
    const pick = (joint, key) => ({ L: a[joint].L ? a[joint].L[key] : null, R: a[joint].R ? a[joint].R[key] : null });
    each('Knee bend range', '°', pick('knee', 'range'), '0.0');
    each('Peak knee bend in swing', '°', pick('knee', 'peak'), '0.0', { diff: false });
    each('Least knee bend', '°', pick('knee', 'min'), '0.0', { diff: false });
    each('Hip range', '°', pick('hip', 'range'), '0.0');
    each('Hip angle, furthest forward', '°', pick('hip', 'peak'), '0.0', { diff: false });
    each('Hip angle, furthest back', '°', pick('hip', 'min'), '0.0', { diff: false });
    whole('Trunk forward lean, average', '°', a.trunkLeanForward, '0.0');
    whole('Trunk forward lean, range', '°', a.trunkLeanRange, '0.0');
    each('Strides measured', 'strides', t.strides, '0', { diff: false, sum: true });
    each('Strides in the knee curve', 'strides', pick('knee', 'n'), '0', { diff: false });
    each('Strides in the hip curve', 'strides', pick('hip', 'n'), '0', { diff: false });
  }
  if (b) {
    const toFirst = S.form.side === 'right' ? -1 : 1;       // the engine counts toward the walker's left as positive
    whole('Trunk lean, average (positive is toward the ' + (L.sided ? 'prosthetic' : 'left') + ' side)', '°', toFirst * b.trunkLeanMean, '0.0');
    whole('Trunk sway, side-to-side range' + (b.perStride ? ' each stride' : ' over the walk'), '°', b.trunkSwayRange, '0.0');
    whole('Shoulder tilt, range' + (b.perStride ? ' each stride' : ' over the walk'), '°', b.shoulderTiltRange, '0.0');
    whole('Pelvic tilt, range' + (b.perStride ? ' each stride' : ' over the walk'), '°', b.pelvicTiltRange, '0.0');
    whole('Pelvic tilt, average (positive is the left hip lower)', '°', b.pelvicTiltMean, '0.0');
    whole('Stance width', 'cm', b.stanceWidthCm, '0.0');
    whole('Stance width, relative to leg length', 'leg lengths', b.stanceWidth, '0.00');
    whole('Cadence', 'steps/min', b.cadence, '0.0');
    whole('Walking time used', 's', b.seconds, '0.0');
  }
  const st = r.activity === 'stairs' ? r.stairs : null;
  if (st) {
    const toFirst = S.form.side === 'right' ? -1 : 1;
    for (const [w, Way] of [['up', 'Going up'], ['down', 'Coming down']]) {
      const m = st[w];
      if (!m) continue;
      const pre = Way + ': ';
      whole(pre + (w === 'up' ? 'steps climbed' : 'steps descended'), 'steps', m.steps, '0');
      whole(pre + 'flights measured', '', m.flights, '0');
      whole(pre + 'pace', 'steps/min', m.pace, '0.0');
      whole(pre + 'steps, counted from the rise of the trunk', 'steps', m.trunkSteps, '0');
      whole(pre + 'pace, from the rise of the trunk', 'steps/min', m.trunkPace, '0.0');
      if (m.source === 'trunk') { whole(pre + 'trunk forward lean, average', '°', m.trunkLeanForward, '0.0'); whole(pre + 'trunk forward lean, range', '°', m.trunkLeanRange, '0.0'); }
      whole(pre + 'foot landings', 'a minute', m.cadence, '0.0');
      whole(pre + (w === 'up' ? 'climbing speed' : 'speed of descent') + ', straight ' + w, 'm/s', m.speedMps, '0.00');
      whole(pre + 'both feet down', '% of the time', m.doubleSupportPct, '0.0');
      each(pre + 'step time', 's', m.stepTime, '0.00');
      each(pre + 'time on a step', 's', m.stanceTime, '0.00');
      each(pre + 'time in the air', 's', m.swingTime, '0.00');
      each(pre + 'foot placements timed', 'placements', m.placements, '0', { diff: false, sum: true });
      if (m.knee) {
        const pick = (joint, key) => ({ L: m[joint].L ? m[joint].L[key] : null, R: m[joint].R ? m[joint].R[key] : null });
        each(pre + 'peak knee bend', '°', pick('knee', 'peak'), '0.0');
        each(pre + 'knee bend at landing', '°', pick('knee', 'atLanding'), '0.0');
        each(pre + 'knee bend range', '°', pick('knee', 'range'), '0.0', { diff: false });
        each(pre + 'least knee bend', '°', pick('knee', 'min'), '0.0', { diff: false });
        each(pre + 'hip range', '°', pick('hip', 'range'), '0.0');
        each(pre + 'step cycles in the knee curve', 'cycles', pick('knee', 'n'), '0', { diff: false });
        whole(pre + 'trunk forward lean, average', '°', m.trunkLeanForward, '0.0');
        whole(pre + 'trunk forward lean, range', '°', m.trunkLeanRange, '0.0');
      }
      if (m.balance) {
        const bl = m.balance;
        whole(pre + 'trunk lean, average (positive is toward the ' + (L.sided ? 'prosthetic' : 'left') + ' side)', '°', isNum(bl.trunkLeanMean) ? toFirst * bl.trunkLeanMean : null, '0.0');
        whole(pre + 'trunk sway, side-to-side range each pair of steps', '°', bl.trunkSwayRange, '0.0');
        whole(pre + 'shoulder tilt, range', '°', bl.shoulderTiltRange, '0.0');
        whole(pre + 'pelvic tilt, range', '°', bl.pelvicTiltRange, '0.0');
        whole(pre + 'width between the feet', 'cm', bl.stanceWidthCm, '0.0');
        whole(pre + 'width between the feet, relative to leg length', 'leg lengths', bl.stanceWidth, '0.00');
        each(pre + 'knee inside (+) or outside (−) the line from hip to ankle', '°', bl.kneeIn, '0.0', { diff: false });
      }
    }
  }
  const cy = r.activity === 'cycle' ? r.cycling : null;
  if (cy) {
    // One recording measures one leg: its numbers go in that leg's column and the other column stays empty.
    const one = (v) => ({ [cy.leg]: v }), solo = { diff: false };
    whole('Pedalling rate, the usual one', 'turns/min', cy.cadence, '0.0');
    whole('Pedalling rate, slowest tenth of the turns', 'turns/min', cy.cadenceLow, '0.0');
    whole('Pedalling rate, quickest tenth of the turns', 'turns/min', cy.cadenceHigh, '0.0');
    whole('Change in the time of a turn, from one turn to the next', '%', cy.unevenPct, '0.0');
    whole('Whole turns of the pedals measured', 'turns', cy.turns, '0');
    each('Knee bend at its most (as the pedal comes over the top)', '°', one(cy.knee.top), '0.0', solo);
    each('Knee bend at its least (near the bottom of the stroke)', '°', one(cy.knee.bottom), '0.0', solo);
    each('Knee bend range', '°', one(cy.knee.range), '0.0', solo);
    each('Knee bend at its most, spread between turns', '°', one(cy.knee.topSd), '0.0', solo);
    each('Knee bend at its least, spread between turns', '°', one(cy.knee.bottomSd), '0.0', solo);
    each('Hip bend at its most (thigh against trunk)', '°', one(cy.hip.most), '0.0', solo);
    each('Hip bend at its least', '°', one(cy.hip.least), '0.0', solo);
    each('Hip range', '°', one(cy.hip.range), '0.0', solo);
    each('Ankle movement (change in the angle between shin and foot)', '°', one(cy.ankle.range), '0.0', solo);
    each('Hip up and down on the saddle', 'cm', one(cy.pelvis.upDownCm), '0.0', solo);
    each('Hip up and down on the saddle, relative to leg length', '%', one(cy.pelvis.upDownPct), '0.0', solo);
    each('Hip forward and back on the saddle', 'cm', one(cy.pelvis.foreAftCm), '0.0', solo);
    each('Hip forward and back on the saddle, relative to leg length', '%', one(cy.pelvis.foreAftPct), '0.0', solo);
    whole('Trunk forward lean, average', '°', cy.trunkLean, '0.0');
    whole('Trunk rocking with each turn', '°', cy.trunkRock, '0.0');
  }
  sh.width(0, 0, 330).width(1, 1, 96).width(2, 5, 118).freeze(1);
  sh.row(0, ['Measure', 'Unit', A, B, 'Difference between the legs (%)', st ? 'Whole flight' : cy || r.activity === 'cycle' ? 'Whole recording' : 'Whole walk'], HEAD).height(0, 30);
  let n = 1;
  for (const x of rows) {
    const R = n + 1, num = { fmt: x.fmt, h: 'right' };
    const both = x.diff && isNum(x.a) && isNum(x.b);
    const diff = both ? { f: 'IF((C' + R + '+D' + R + ')=0,"",200*(C' + R + '-D' + R + ')/(C' + R + '+D' + R + '))', v: x.a + x.b === 0 ? '' : 200 * (x.a - x.b) / (x.a + x.b) } : null;
    const total = x.sum && isNum(x.a) && isNum(x.b) ? { f: 'C' + R + '+D' + R, v: x.a + x.b } : isNum(x.whole) ? x.whole : null;
    sh.row(n, [x.label, x.unit, isNum(x.a) ? x.a : null, isNum(x.b) ? x.b : null, diff, total], [null, { color: FILE.ink2 }, num, num, { fmt: '0.0', h: 'right' }, num]);
    n++;
  }
  n++;
  sh.row(n, ['Session and tracking check', '', 'Value'], HEAD); n++;
  const f = S.form, day = /^(\d{4})-(\d{2})-(\d{2})/.exec(f.date || '');
  const sc = r.scale || {};
  const fact = (label, unit, v, spec) => { if (v !== null && v !== undefined && v !== '') { sh.row(n, [label, unit, v], [null, { color: FILE.ink2 }, Object.assign({ h: 'left' }, spec)]); n++; } };
  fact('Patient code', '', f.patient.trim());
  if (day) fact('Session date', '', Date.UTC(+day[1], +day[2] - 1, +day[3]) / 86400000 + 25569, { fmt: 'd mmm yyyy' });
  fact('Prosthetic side', '', { left: 'Left', right: 'Right', both: 'Both', none: 'None' }[f.side]);
  fact('Measured', '', st ? 'Stairs' : r.activity === 'cycle' ? 'Cycling' : 'Walking on the level');
  if (cy) fact('Leg measured', '', cap1(cycleLeg(cy.leg, L).words) + ', the one toward the camera');
  fact('Camera view', '', r.view === 'side' ? 'Side' : st ? 'From the foot of the stairs' : 'Front or back');
  fact('Height', 'cm', parseFloat(f.heightCm) || null, { fmt: '0' });
  if (st) {
    fact('Height of one step, as entered', 'cm', st.step.cm, { fmt: '0.0' });
    fact('Height of one step, as the picture shows it by the patient’s height', 'cm', st.step.seenCm, { fmt: '0' });
    fact('Depth of one step, as the picture shows it', 'cm', st.step.depthCm, { fmt: '0' });
    for (const [w, Way] of [['up', 'going up'], ['down', 'coming down']]) if (st[w]) fact('Read from, ' + Way, '', st[w].source === 'trunk' ? 'The trunk alone: the legs could not be followed' : 'The feet, and the trunk for a second count of the steps');
    for (const [w, Way] of [['up', 'going up'], ['down', 'coming down']]) if (st[w] && st[w].pattern) fact('Stepping pattern, ' + Way, '', PATTERN_WORDS[st[w].pattern] + (st[w].pattern === 'stepTo' ? ', ' + (st[w].lead === L.a ? L.A : L.B).toLowerCase() + ' leg first' : st[w].pattern === 'alternate' ? ': one foot on each step' : ''));
    fact('Leg length suggested by the step height (hip to ankle)', 'cm', sc.legByStep ? 100 * sc.legByStep : null, { fmt: '0' });
  }
  fact('Note', '', f.note.trim());
  fact('Tracking check', '', { good: 'Good', warn: 'Usable, with cautions', bad: 'Not enough to rely on' }[verdict(r)]);
  const cal = calSummary(r, S.capture), kept = calSaved(r, S.capture);
  fact('Calibration', '', cal.title);
  fact('Distance between the floor marks', 'm', kept.dist, { fmt: '0.00' });
  fact('Leg length by the floor marks (hip to ankle)', 'cm', sc.legByMarks ? 100 * sc.legByMarks : null, { fmt: '0' });
  fact('Leg length suggested by the height', 'cm', sc.legByHeight ? 100 * sc.legByHeight : null, { fmt: '0' });
  fact('Slope of the line between the floor marks', '°', kept.slant, { fmt: '0.0' });
  fact(kept.how === 'sensor' ? 'Off level, by the phone’s sensor' : 'Picture off level, by the upright marked', '°', isNum(kept.roll) ? Math.abs(kept.roll) : null, { fmt: '0.0' });
  if (kept.tilt) fact('Phone pointing up (+) or down (−)', '°', kept.tilt[1], { fmt: '0' });
  fact('Frames analysed', 'per second', q.fps, { fmt: '0.0' });
  fact('Body found in the frames', '%', q.poseFoundPct, { fmt: '0.0' });
  if (q.legVisibility) { fact(L.A + ' leg in clear view', '%', 100 * q.legVisibility[L.a], { fmt: '0' }); fact(L.B + ' leg in clear view', '%', 100 * q.legVisibility[L.b], { fmt: '0' }); }
  fact('Stretches of walking found', '', q.passes, { fmt: '0' });
  if (cy) fact('How round the path of the ankle is (a circle or an oval is about 0.8)', '', q.roundness, { fmt: '0.00' });
  fact('Trembling of the feet in the picture', '% of leg length', q.footTremblePct, { fmt: '0.0' });
  fact('Share of each move worked out, not seen, at landing and lift-off', '%', q.workedOutPct, { fmt: '0' });
  fact('Length measured', 's', r.duration, { fmt: '0.0' });
  (q.flags || []).forEach((x) => fact(x.level === 'info' ? 'Remark' : 'Caution', '', x.text));
  cal.lines.forEach((x) => fact('Calibration', '', x));
  n++;
  const note = (text) => { sh.row(n, [text], SMALL); n++; };
  if (t || st) note('Difference between the legs: the ' + (L.sided ? 'prosthetic' : 'left') + ' side minus the ' + (L.sided ? 'intact' : 'right') + ' side, as a percentage of the average of the two. Zero means the legs are equal.');
  if (cy) note('One recording measures the leg toward the camera, so the other leg’s column is empty. Film from the other side of the bike, with the same saddle height and resistance, to measure the other leg. A turn runs from one moment the ankle is at its highest to the next.');
  if (st) note('Pace counts the steps of the stairs gained each minute; foot landings count every time a foot is set down. On one flight, a difference in timing between the legs smaller than about 0.1 seconds is within what the video can show.');
  if (t && l.stepLengthM && l.scale === 'marks') note('Lengths in centimetres and metres, and speed in metres per second, are scaled from the floor marks, ' + distWords(S.capture.cal.dist) + ' apart.');
  else if ((t && l.stepLengthM) || (b && isNum(b.stanceWidthCm))) note('Lengths in centimetres and metres are scaled from the height entered (' + parseFloat(f.heightCm) + ' cm), taking the leg as ' + (100 * E.LEG_TO_HEIGHT).toFixed(1) + '% of height. They are approximate.');
  note('Measured from video by Gait Tracker ' + E.VERSION + '. Not validated against a gait laboratory, and not a medical device.');
  note(NOTICE);
}

function contactsSheet(wb, r, L) {
  const f = r.footfalls;
  if (!f) return null;
  const sh = wb.sheet('Foot contacts', {});
  const bars = [L.a, L.b].flatMap((s, i) => f[s].map((x) => ({ foot: i ? L.B : L.A, side: sideWord(s), t0: x.t0, t1: x.t1 }))).sort((x, y) => x.t0 - y.t0);
  sh.width(0, 0, 100).width(1, 1, 70).width(2, 4, 110).width(5, 5, 40).width(6, 7, 100).width(8, 8, 160).freeze(1);
  const stairs = r.activity === 'stairs';
  sh.row(0, stairs ? ['Foot', 'Side', 'Lands (s)', 'Lifts (s)', 'Down (s)', null, 'Flight, from (s)', 'To (s)', 'Going up or coming down']
    : ['Foot', 'Side', 'Lands (s)', 'Lifts (s)', 'On the ground (s)', null, 'Stretch of walking, from (s)', 'To (s)', 'Direction in the picture'], HEAD).height(0, 42);
  const T2 = { fmt: '0.00', h: 'right' };
  for (let i = 0; i < Math.max(bars.length, f.passes.length); i++) {
    const x = bars[i], p = f.passes[i], R = i + 2;
    sh.row(i + 1, [x ? x.foot : null, x ? x.side : null, x ? x.t0 : null, x ? x.t1 : null, x ? { f: 'D' + R + '-C' + R, v: x.t1 - x.t0 } : null, null, p ? p.t0 : null, p ? p.t1 : null, p ? (stairs ? (p.way === 'up' ? 'going up' : 'coming down') : p.dir > 0 ? 'left to right' : 'right to left') : null],
      [null, { color: FILE.ink2 }, T2, T2, T2, null, T2, T2, null]);
  }
  const n = Math.max(bars.length, f.passes.length) + 2;
  sh.row(n, ['Times are seconds from the start of the recording, the same clock the video with tracking shows. Each row is one stretch of a foot ' + (stairs ? 'standing on a step, or on the floor at either end of the stairs' : 'on the ground') + ', from landing to lift-off.'], SMALL);
  if (stairs && r.view !== 'side') {
    sh.row(n + 1, ['This recording was filmed along the stairs, where the moment a foot lands cannot be read exactly: it reads early, by one to two tenths of a second in this tool’s checks.'], SMALL);
    sh.row(n + 2, ['Use these times for the order and rhythm of the steps. For how long each foot stands on a step, or to compare with pressure insoles, film from the side.'], SMALL);
  }
  return ['Foot contacts', stairs ? 'When each foot landed on a step and left it, and the flights that were measured.' : 'When each foot landed and lifted, and the stretches of walking that were measured.'];
}

/** Cycling: every turn of the pedals on a row of its own. */
function turnsSheet(wb, r, L) {
  const c = r.activity === 'cycle' ? r.cycling : null;
  if (!c || !c.perTurn || !c.perTurn.length) return null;
  const sh = wb.sheet('Turns', {}), leg = cycleLeg(c.leg, L).words;
  sh.width(0, 0, 60).width(1, 3, 100).width(4, 7, 116).freeze(1);
  sh.row(0, ['Turn', 'Starts (s)', 'Lasts (s)', 'Rate (turns/min)', 'Knee bend at its most (°)', 'Knee bend at its least (°)', 'Hip bend at its most (°)', 'Hip bend at its least (°)'], HEAD).height(0, 42);
  const N1 = { fmt: '0.0', h: 'right' }, T3 = { fmt: '0.000', h: 'right' };
  c.perTurn.forEach((x, i) => { const R = i + 2; sh.row(i + 1, [i + 1, x.t0, x.dur, { f: '60/C' + R, v: 60 / x.dur }, x.kneeMost, x.kneeLeast, x.hipMost, x.hipLeast], [{ fmt: '0', h: 'right' }, T3, T3, N1, N1, N1, N1, N1]); });
  const n = c.perTurn.length + 2;
  sh.row(n, ['Each row is one whole turn of the pedals, from one moment the ankle of the ' + leg + ' is at its highest to the next. Times are seconds from the start of the recording, the same clock the video with tracking shows. Turns during which the rider was lost, or that ran much longer or shorter than the rest, are left out.'], SMALL);
  return ['Turns', 'Every turn of the pedals: when it started, how long it took, and the most and least knee and hip bend in it.'];
}
/** Cycling: knee, hip and ankle of the measured leg through one turn. */
function cycleCurvesSheet(wb, r, L) {
  const c = r.cycling;
  if (!c) return null;
  const leg = cycleLeg(c.leg, L).words, cols = [['knee', 'Knee bend'], ['hip', 'Hip bend'], ['ankle', 'Ankle, shin to foot']].map(([j, word]) => ({ c: c.curves[j], name: word + ', ' + leg }));
  const sh = wb.sheet('Pedal-stroke curves', {});
  sh.width(0, 0, 90).width(1, cols.length * 2, 112).freeze(1);
  sh.row(0, ['Share of the turn (%)'].concat(cols.flatMap((x) => [x.name + ', average (°)', 'spread between its ' + x.c.n + (x.c.n === 1 ? ' turn' : ' turns') + ' (°)'])), HEAD).height(0, 70);
  const N1 = { fmt: '0.0', h: 'right' };
  for (let k = 0; k <= 100; k++) sh.row(k + 1, [k].concat(cols.flatMap((x) => [x.c.mean[k], x.c.sd[k]])), [{ fmt: '0', h: 'right' }].concat(cols.flatMap(() => [N1, N1])));
  sh.row(103, ['A turn runs from one moment the ankle is at its highest (0%) to the next (100%). Knee: 0° is a straight knee. Hip: the angle between thigh and trunk; 0° is the thigh in line with the trunk. Ankle: the angle between shin and foot. Spread is the standard deviation between turns.'], SMALL);
  return ['Pedal-stroke curves', 'Knee, hip and ankle angle of the leg toward the camera through one turn of the pedals: the curves in the charts.'];
}
/** Cycling: the angles moment by moment. */
function cycleAnglesSheet(wb, r, L) {
  const d = r.traces && r.traces.cycle;
  if (!d || !isNum(r.fs)) return null;
  const sig = [d.knee, d.hip, d.ankle, d.lean], n = sig[0].length;
  let first = -1, last = -1;
  for (let i = 0; i < n; i++) if (sig.some((y) => isNum(y[i]))) { if (first < 0) first = i; last = i; }
  if (first < 0) return null;
  const sh = wb.sheet('Joint angles', {}), leg = cycleLeg(r.cycling.leg, L).words;
  sh.width(0, 0, 80).width(1, 4, 116).freeze(1);
  sh.row(0, ['Time (s)', 'Knee bend, ' + leg + ' (°)', 'Hip bend, ' + leg + ' (°)', 'Ankle, shin to foot, ' + leg + ' (°)', 'Trunk forward lean (°)'], HEAD).height(0, 56);
  const N1 = { fmt: '0.0', h: 'right' }, specs = [{ fmt: '0.000', h: 'right' }, N1, N1, N1, N1];
  let row = 1;
  for (let i = first; i <= last; i++) { sh.row(row, [Math.round((r.t0 + i / r.fs) * 1000) / 1000].concat(sig.map((y) => (isNum(y[i]) ? y[i] : null))), specs); row++; }
  sh.row(row + 1, ['The angles moment by moment, at ' + Math.round(r.fs) + ' readings a second. Cells are empty where the rider was lost.'], SMALL);
  return ['Joint angles', 'Knee, hip and ankle angle of the leg toward the camera, and the lean of the trunk, at every moment of the recording.'];
}

/** Stairs: the height of the trunk through the recording, and each step counted from it. */
function trunkSheet(wb, r) {
  const tr = r.activity === 'stairs' && r.traces ? r.traces.trunk : null;
  if (!tr || !tr.t.length) return null;
  const legM = r.scale && r.scale.legM, k = legM ? 100 * legM : 1;
  const steps = [];
  for (const [w, word] of [['up', 'going up'], ['down', 'coming down']]) if (r.stairs[w] && r.stairs[w].rises) r.stairs[w].rises.forEach((t, i) => steps.push({ t, word, first: i === 0 }));
  const sh = wb.sheet('Trunk height', {});
  sh.width(0, 0, 80).width(1, 1, 150).width(2, 2, 30).width(3, 3, 60).width(4, 4, 110).width(5, 5, 130).width(6, 6, 150).freeze(1);
  sh.row(0, ['Time (s)', 'Height of the trunk above its lowest (' + (legM ? 'cm' : 'leg lengths') + ')', null, 'Step', 'Counted at (s)', 'Way', 'Since the step before (s)'], HEAD).height(0, 56);
  const n = Math.max(tr.t.length, steps.length);
  for (let i = 0; i < n; i++) {
    const s2 = steps[i], R = i + 2;
    sh.row(i + 1, [i < tr.t.length ? tr.t[i] : null, i < tr.t.length ? Math.round(tr.h[i] * k * (legM ? 10 : 1000)) / (legM ? 10 : 1000) : null, null, s2 ? i + 1 : null, s2 ? s2.t : null, s2 ? s2.word : null, s2 && !s2.first ? { f: 'E' + R + '-E' + (R - 1), v: s2.t - steps[i - 1].t } : null],
      [{ fmt: '0.00', h: 'right' }, { fmt: legM ? '0.0' : '0.000', h: 'right' }, null, { fmt: '0', h: 'right' }, { fmt: '0.000', h: 'right' }, null, { fmt: '0.00', h: 'right' }]);
  }
  sh.row(n + 2, ['The trunk is the middle of the line from between the hips to between the shoulders. It goes up a flight one step at a time; a step is counted at the moment it rises (or sinks) fastest. ' + (legM ? 'Centimetres are scaled from the patient’s height and are approximate.' : 'Heights are in leg lengths: enter the patient’s height for centimetres.')], SMALL);
  return ['Trunk height', 'The height of the trunk through the recording, and each step counted from it: the line and the marks in the chart.'];
}

function curvesSheet(wb, r, L) {
  if (r.activity === 'stairs') return stairCurvesSheet(wb, r, L);
  if (r.activity === 'cycle') return cycleCurvesSheet(wb, r, L);
  const a = r.angles;
  if (!a) return null;
  const cols = [];
  for (const [joint, word] of [['knee', 'Knee bend'], ['hip', 'Hip angle']]) [L.a, L.b].forEach((s, i) => { if (a[joint][s]) cols.push({ c: a[joint][s], name: word + ', ' + (i ? L.B : L.A).toLowerCase() + ' (' + sideWord(s) + ')' }); });
  if (!cols.length) return null;
  const sh = wb.sheet('Stride curves', {});
  sh.width(0, 0, 90).width(1, cols.length * 2, 104).freeze(1);
  sh.row(0, ['Share of stride (%)'].concat(cols.flatMap((x) => [x.name + ', average (°)', 'spread between its ' + x.c.n + (x.c.n === 1 ? ' stride' : ' strides') + ' (°)'])), HEAD).height(0, 56);
  const N1 = { fmt: '0.0', h: 'right' };
  for (let k = 0; k <= 100; k++) sh.row(k + 1, [k].concat(cols.flatMap((x) => [x.c.mean[k], x.c.sd[k]])), [{ fmt: '0', h: 'right' }].concat(cols.flatMap(() => [N1, N1])));
  sh.row(103, ['A stride runs from one landing of a foot (0%) to its next landing (100%). Knee: 0° is a straight knee. Hip: the thigh relative to the trunk; positive is forward of the trunk line. Spread is the standard deviation between strides.'], SMALL);
  return ['Stride curves', 'Knee and hip angle through the stride for each leg, from 0 to 100% of the stride: the curves in the charts.'];
}

/** The same for stairs: the knee and hip of each leg through the step cycle, going up and coming down. */
function stairCurvesSheet(wb, r, L) {
  const cols = [];
  for (const [w, way] of [['up', 'going up'], ['down', 'coming down']]) {
    const m = r.stairs[w];
    if (!m || !m.knee) continue;
    for (const [joint, word] of [['knee', 'Knee bend'], ['hip', 'Hip angle']]) [L.a, L.b].forEach((s, i) => { if (m[joint][s]) cols.push({ c: m[joint][s], name: word + ', ' + way + ', ' + (i ? L.B : L.A).toLowerCase() + ' (' + sideWord(s) + ')' }); });
  }
  if (!cols.length) return null;
  const sh = wb.sheet('Step-cycle curves', {});
  sh.width(0, 0, 90).width(1, cols.length * 2, 112).freeze(1);
  sh.row(0, ['Share of the step cycle (%)'].concat(cols.flatMap((x) => [x.name + ', average (°)', 'spread between its ' + x.c.n + (x.c.n === 1 ? ' cycle' : ' cycles') + ' (°)'])), HEAD).height(0, 70);
  const N1 = { fmt: '0.0', h: 'right' };
  for (let k = 0; k <= 100; k++) sh.row(k + 1, [k].concat(cols.flatMap((x) => [x.c.mean[k], x.c.sd[k]])), [{ fmt: '0', h: 'right' }].concat(cols.flatMap(() => [N1, N1])));
  sh.row(103, ['A step cycle runs from one landing of a foot on a step (0%) to its next landing (100%). Knee: 0° is a straight knee. Hip: the thigh relative to the trunk; positive is forward of the trunk line. Spread is the standard deviation between cycles.'], SMALL);
  return ['Step-cycle curves', 'Knee and hip angle through the step cycle for each leg, going up and coming down: the curves in the charts.'];
}

function anglesSheet(wb, r, L) {
  if (r.activity === 'cycle') return r.cycling ? cycleAnglesSheet(wb, r, L) : null;
  const d = r.traces && r.traces.debug;
  if (!d || !d.knee || !isNum(r.fs)) return null;
  const sig = [d.knee[L.a], d.knee[L.b], d.hip[L.a], d.hip[L.b]], n = sig[0].length;
  let first = -1, last = -1;
  for (let i = 0; i < n; i++) if (sig.some((y) => isNum(y[i]))) { if (first < 0) first = i; last = i; }
  if (first < 0) return null;
  const sh = wb.sheet('Joint angles', {}), names = [L.A.toLowerCase() + ' (' + sideWord(L.a) + ')', L.B.toLowerCase() + ' (' + sideWord(L.b) + ')'];
  sh.width(0, 0, 80).width(1, 4, 110).freeze(1);
  sh.row(0, ['Time (s)', 'Knee bend, ' + names[0] + ' (°)', 'Knee bend, ' + names[1] + ' (°)', 'Hip angle, ' + names[0] + ' (°)', 'Hip angle, ' + names[1] + ' (°)'], HEAD).height(0, 42);
  const N1 = { fmt: '0.0', h: 'right' }, specs = [{ fmt: '0.000', h: 'right' }, N1, N1, N1, N1];
  let row = 1;
  for (let i = first; i <= last; i++) { sh.row(row, [Math.round((r.t0 + i / r.fs) * 1000) / 1000].concat(sig.map((y) => (isNum(y[i]) ? Math.round(y[i] * 10) / 10 : null))), specs); row++; }
  sh.row(row + 1, ['The angles moment by moment, at ' + Math.round(r.fs) + ' readings a second. Cells are empty where the walker was turning or out of view.' + (r.activity === 'stairs' ? ' Bending is counted as positive for a walker who faces right in the picture; for one who faces left the signs are the other way round.' : '')], SMALL);
  return ['Joint angles', 'Knee and hip angle of each leg at every moment of the ' + (r.activity === 'stairs' ? 'recording.' : 'walk.')];
}

function swaySheet(wb, r, L) {
  const tr = r.traces && r.traces.sway;
  if (!tr || !tr.t.length) return null;
  const sh = wb.sheet('Trunk lean', {}), toFirst = S.form.side === 'right' ? -1 : 1;
  sh.width(0, 0, 80).width(1, 1, 200).freeze(1);
  sh.row(0, ['Time (s)', 'Trunk lean (°), positive toward the ' + (L.sided ? 'prosthetic' : 'left') + ' side'], HEAD).height(0, 42);
  tr.t.forEach((t, i) => sh.row(i + 1, [t, toFirst * tr.lean[i]], [{ fmt: '0.00', h: 'right' }, { fmt: '0.0', h: 'right' }]));
  return ['Trunk lean', 'The side-to-side angle of the trunk through the ' + (r.activity === 'stairs' ? 'time on the stairs' : 'walk') + ': the line in the chart.'];
}

const JOINTS = [['Nose', 0], ['Left shoulder', 11], ['Right shoulder', 12], ['Left elbow', 13], ['Right elbow', 14], ['Left wrist', 15], ['Right wrist', 16], ['Left hip', 23], ['Right hip', 24],
  ['Left knee', 25], ['Right knee', 26], ['Left ankle', 27], ['Right ankle', 28], ['Left heel', 29], ['Right heel', 30], ['Left toe', 31], ['Right toe', 32]];
const MOST_ROWS = 60000;
function positionsSheet(wb) {
  const cap = S.capture, tr = cap && cap.tracks && cap.tracks[cap.pick || 0];
  if (!tr || !tr.times.length) return null;
  const sh = wb.sheet('Joint positions', {});
  sh.width(0, 0, 70).width(1, JOINTS.length * 2, 74).freeze(1);
  sh.row(0, ['Time (s)'].concat(JOINTS.flatMap((j) => [j[0] + ' x', j[0] + ' y'])), HEAD).height(0, 30);
  const specs = [{ fmt: '0.000', h: 'right' }].concat(JOINTS.flatMap(() => [{ fmt: '0.0', h: 'right' }, { fmt: '0.0', h: 'right' }]));
  const n = Math.min(tr.times.length, MOST_ROWS), r1 = (v) => Math.round(v * 10) / 10;
  for (let i = 0; i < n; i++) { const p = tr.poses[i]; sh.row(i + 1, [Math.round(tr.times[i] * 1000) / 1000].concat(JOINTS.flatMap((j) => [r1(p[j[1]][0]), r1(p[j[1]][1])])), specs); }
  return ['Joint positions', 'Where each joint was in every frame, in pixels of the video picture (' + cap.W + ' by ' + cap.H + '), measured from the top-left corner with y growing downward. Left and right are the walker’s own.'
    + (tr.times.length > MOST_ROWS ? ' Only the first ' + MOST_ROWS + ' frames are listed.' : '')];
}

/* In a page footer, & and " start codes (page number, typeface). A patient code is only a label there, so both are left out. */
const footerText = (text) => String(text).replace(/[&"]/g, '').replace(/\s+/g, ' ').trim();
/** What is printed at the foot of every page: whose file it is, the notice on a second line, and the page number. */
const pageFooter = (who) => '&L&"Arial,Regular"&8' + who + '\n' + NOTICE_BRIEF + '&R&"Arial,Regular"&8Page &P of &N';

/** The walk on screen as an Excel workbook. */
async function walkWorkbook() {
  const r = S.result, L = limbs();
  const box = el('div', { class: 'for-file', 'aria-hidden': 'true' });
  document.body.append(box);
  try {
    // The same sections the page shows, built again in the file colours and read back as blocks.
    const nodes = [checkSection(r, L)].concat(measured(r) ? resultSections(r, L) : [], [methodFor(r)]);
    box.append(...nodes);
    const blocks = blocksFrom(nodes);
    for (const b of blocks) {
      if (b.kind === 'chart' && b.chart) b.pic = await chartPng(b.chart, 864, box);
      if (b.kind === 'meters') for (const m of b.rows) m.pic = await barPng(m.pct, 412, 6);
    }
    const who = footerText([S.form.patient.trim(), niceDate(S.form.date, true)].filter(Boolean).join(', '));
    const footer = pageFooter('Gait Tracker' + (who ? ', ' + who : ''));
    const wb = Xlsx.workbook({ title: 'Gait Tracker: ' + (S.form.patient.trim() || 'walk') + ', ' + niceDate(S.form.date, true), creator: 'Gait Tracker', footer });
    const report = wb.sheet('Report', { gridlines: false, scale: 75, footer });
    const others = [];
    numbersSheet(wb, r, L);
    others.push(['Numbers', r.activity === 'cycle' ? 'Every measure as a number, for the leg toward the camera and for the whole recording.'
      : 'Every measure as a number, for each leg and for the whole ' + (r.activity === 'stairs' ? 'flight' : 'walk') + ', with the difference between the legs worked out by a formula.']);
    for (const made of [contactsSheet(wb, r, L), turnsSheet(wb, r, L), trunkSheet(wb, r), curvesSheet(wb, r, L), anglesSheet(wb, r, L), swaySheet(wb, r, L), positionsSheet(wb)]) if (made) others.push(made);
    writeReport(report, { sub: (r.activity === 'stairs' ? 'Stairs' : r.activity === 'cycle' ? 'Cycling' : 'Walking') + ' analysis from video, for prosthetics follow-up', factsTitle: 'Session details', facts: walkFacts(r), blocks,
      othersTitle: 'The other sheets in this workbook', othersIntro: 'The charts above are pictures. Every number behind them, and behind the figures, is on these sheets as ordinary cells.', others });
    return await wb.build();
  } finally { box.remove(); }
}

/* ------------------------------------------------------------------ one patient's history as a workbook */
/* Every saved number of a session. sided: one column for the left leg and one for the right. */
const SESSION_COLS = [
  ['cadence', 'Cadence (steps/min)', '0.0'], ['speedMps', 'Walking speed (m/s)', '0.00'], ['speed', 'Walking speed (leg lengths/s)', '0.00'], ['strideTime', 'Stride time (s)', '0.00'],
  ['strideCv', 'Stride time variability (%)', '0.0'], ['dsPct', 'Double support (% of stride)', '0.0'],
  ['stepTime', 'Step time (s)', '0.00', true], ['stanceTime', 'Time on the ground (s)', '0.00', true], ['swingTime', 'Time in the air (s)', '0.00', true], ['stancePct', 'Time on the ground (% of stride)', '0.0', true],
  ['stepLen', 'Step length (leg lengths)', '0.000', true], ['stepLenM', 'Step length (m)', '0.00', true],
  ['kneeRange', 'Knee bend range (°)', '0.0', true], ['kneePeak', 'Peak knee bend in swing (°)', '0.0', true], ['hipRange', 'Hip range (°)', '0.0', true],
  ['leanFwd', 'Trunk forward lean (°)', '0.0'], ['leanSide', 'Trunk lean to the side (°), positive toward the left', '0.0'], ['swayRange', 'Trunk sway range (°)', '0.0'],
  ['pelvicRange', 'Pelvic tilt range (°)', '0.0'], ['shoulderRange', 'Shoulder tilt range (°)', '0.0'], ['stanceWidth', 'Stance width (leg lengths)', '0.00'], ['stanceWidthCm', 'Stance width (cm)', '0.0'],
];
/* The stairs numbers, going up and then coming down. */
for (const [W, way] of [['Up', 'going up'], ['Down', 'coming down']]) {
  const pre = 'Stairs, ' + way + ': ';
  SESSION_COLS.push(['stSteps' + W, pre + 'steps', '0'], ['stPace' + W, pre + 'pace (steps/min)', '0.0'], ['stCadence' + W, pre + 'foot landings (a minute)', '0.0'], ['stSpeed' + W, pre + 'speed straight ' + W.toLowerCase() + ' (m/s)', '0.00'],
    ['stDs' + W, pre + 'both feet down (% of the time)', '0.0'], ['stStepTime' + W, pre + 'step time (s)', '0.00', true], ['stStance' + W, pre + 'time on a step (s)', '0.00', true], ['stSwing' + W, pre + 'time in the air (s)', '0.00', true],
    ['stKneePeak' + W, pre + 'peak knee bend (°)', '0.0', true], ['stKneeLand' + W, pre + 'knee bend at landing (°)', '0.0', true], ['stKneeRange' + W, pre + 'knee bend range (°)', '0.0', true], ['stHipRange' + W, pre + 'hip range (°)', '0.0', true],
    ['stLeanFwd' + W, pre + 'trunk forward lean (°)', '0.0'], ['stLeanSide' + W, pre + 'trunk lean to the side (°), positive toward the left', '0.0'], ['stSway' + W, pre + 'trunk sway range (°)', '0.0'], ['stPelvic' + W, pre + 'pelvic tilt range (°)', '0.0'],
    ['stWidth' + W, pre + 'width between the feet (leg lengths)', '0.00'], ['stWidthCm' + W, pre + 'width between the feet (cm)', '0.0'], ['stKneeIn' + W, pre + 'knee inside (+) or outside (−) the hip-to-ankle line (°)', '0.0', true]);
}
/* The cycling numbers: the rate and the trunk for the recording, the angles for the leg that was toward the camera. */
SESSION_COLS.push(['cyCadence', 'Cycling: pedalling rate (turns/min)', '0.0'], ['cyCadenceLow', 'Cycling: rate, slowest tenth of the turns (turns/min)', '0.0'], ['cyCadenceHigh', 'Cycling: rate, quickest tenth of the turns (turns/min)', '0.0'],
  ['cyUneven', 'Cycling: change in the time of a turn, from one turn to the next (%)', '0.0'], ['cyTurns', 'Cycling: whole turns measured', '0'],
  ['cyKneeTop', 'Cycling: knee bend at its most (°)', '0.0', true], ['cyKneeBottom', 'Cycling: knee bend at its least (°)', '0.0', true], ['cyKneeRange', 'Cycling: knee bend range (°)', '0.0', true],
  ['cyHipMost', 'Cycling: hip bend at its most (°)', '0.0', true], ['cyHipLeast', 'Cycling: hip bend at its least (°)', '0.0', true], ['cyHipRange', 'Cycling: hip range (°)', '0.0', true],
  ['cyAnkleRange', 'Cycling: ankle movement (°)', '0.0', true], ['cyHipUp', 'Cycling: hip up and down on the saddle (% of leg length)', '0.0', true], ['cyHipUpCm', 'Cycling: hip up and down on the saddle (cm)', '0.0', true],
  ['cyHipFore', 'Cycling: hip forward and back on the saddle (% of leg length)', '0.0', true], ['cyHipForeCm', 'Cycling: hip forward and back on the saddle (cm)', '0.0', true],
  ['cyLean', 'Cycling: trunk forward lean (°)', '0.0'], ['cyRock', 'Cycling: trunk rocking (°)', '0.0']);
const excelDay = (iso) => { const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 + 25569 : null; };
function sessionsSheet(wb, list) {
  const sh = wb.sheet('Sessions', {}), cols = SESSION_COLS.flatMap((c) => (c[3] ? [[c[0] + 'L', c[1] + ', left leg', c[2]], [c[0] + 'R', c[1] + ', right leg', c[2]]] : [c]));
  sh.width(0, 0, 100).width(1, 1, 90).width(2, 6, 84).width(7, 8, 170).width(9, 9, 130).width(10, 13, 96).width(14, 15, 150).width(16, 16, 96).width(17, 17 + cols.length, 92).freeze(1);
  sh.row(0, ['Patient code', 'Session date', 'Measured', 'Camera view', 'Prosthetic side', 'Height (cm)', 'Tracking', 'Note', 'Footage file', 'Calibration', 'Distance between the floor marks (m)', 'Camera off level (°)', 'Lengths scaled from', 'Height of one step (cm)',
    'Stairs: stepping pattern going up', 'Stairs: stepping pattern coming down', 'Cycling: leg measured'].concat(cols.map((c) => c[1])), HEAD).height(0, 56);
  const specs = [null, { fmt: 'd mmm yyyy', h: 'left' }, null, null, null, { fmt: '0', h: 'right' }, null, null, { color: FILE.ink2 }, null, { fmt: '0.00', h: 'right' }, { fmt: '0.0', h: 'right' }, null, { fmt: '0.0', h: 'right' }, null, null, null].concat(cols.map((c) => ({ fmt: c[2], h: 'right' })));
  list.forEach((x, i) => {
    const m = x.m || {}, c = x.cal || {}, stairs = activityOf(x) === 'stairs', cycle = activityOf(x) === 'cycle';
    sh.row(i + 1, [x.patient, excelDay(x.date), cycle ? 'Cycling' : stairs ? 'Stairs' : 'Walking', x.view === 'side' ? 'Side' : stairs ? 'From the foot of the stairs' : 'Front or back', { left: 'Left', right: 'Right', both: 'Both', none: 'None' }[x.side] || '', x.heightCm || null,
      x.q ? { good: 'Good', warn: 'With cautions', bad: 'Poor' }[x.q.level] || '' : '', x.note || '', x.video || '',
      calWords(x), isNum(c.dist) ? c.dist : null, isNum(c.roll) ? Math.abs(c.roll) : null, { marks: 'Floor marks', height: 'Height', none: 'Nothing: leg lengths only' }[scaleOf(x)], isNum(x.stepCm) ? x.stepCm : null,
      patternWords(x, 'up') || null, patternWords(x, 'down') || null, cycle && x.cycle && x.cycle.leg ? (x.cycle.leg === 'L' ? 'Left' : 'Right') : null].concat(cols.map((c2) => (isNum(m[c2[0]]) ? m[c2[0]] : null))), specs);
  });
  sh.row(list.length + 2, ['One row for each saved session. Left and right are the walker’s own legs; the Prosthetic side column says which one is the prosthesis. Empty cells were not measured in that session.'], SMALL);
  sh.row(list.length + 3, ['Camera off level: read from an upright marked in the picture (and then corrected for), or from a phone’s own sensor. Sessions saved before calibration was added show None.'], SMALL);
  sh.row(list.length + 4, [NOTICE], SMALL);
}
/** The two legs of one visit on the bike, as numbers: each measure for each leg with the difference worked out by a formula, and the curves the charts draw. */
function bikeSidesSheet(wb, mine) {
  const pairs = bikePairs(mine);
  if (!pairs.length) return null;
  const x = bikeSides(pairs.find((p) => p.date === S.history.pair) || pairs[0]), L = x.L, title = 'Both legs on the bike';
  const named = (leg, word) => word + ' leg' + (L.sided ? ' (' + (leg === 'L' ? 'left' : 'right') + ')' : '');
  const nameA = named(L.a, L.A), nameB = named(L.b, L.B);
  const sh = wb.sheet(title, {});
  sh.width(0, 0, 250).width(1, 6, 132);
  sh.row(0, ['Measure', nameA, nameB, 'Difference: ' + nameA.toLowerCase() + ' minus ' + nameB.toLowerCase(), 'Unit'], HEAD).height(0, 56);
  const whole = (s, key) => { const v = (s.m || {})[key]; return isNum(v) ? v : null; };
  const rows = [
    ['Pedalling rate of the ride', x.ra, x.rb, 'turns/min', '0.0'],
    ['Whole turns of the pedals measured', (x.A.cycle || {}).turns, (x.B.cycle || {}).turns, 'turns', '0'],
    ['Knee bend at its most', x.of(x.A, 'cyKneeTop'), x.of(x.B, 'cyKneeTop'), '°', '0.0'],
    ['Knee bend at its least', x.of(x.A, 'cyKneeBottom'), x.of(x.B, 'cyKneeBottom'), '°', '0.0'],
    ['Knee bend range', x.of(x.A, 'cyKneeRange'), x.of(x.B, 'cyKneeRange'), '°', '0.0'],
    ['Hip bend at its most', x.of(x.A, 'cyHipMost'), x.of(x.B, 'cyHipMost'), '°', '0.0'],
    ['Hip bend at its least', x.of(x.A, 'cyHipLeast'), x.of(x.B, 'cyHipLeast'), '°', '0.0'],
    ['Hip range', x.of(x.A, 'cyHipRange'), x.of(x.B, 'cyHipRange'), '°', '0.0'],
    ['Ankle movement', x.of(x.A, 'cyAnkleRange'), x.of(x.B, 'cyAnkleRange'), '°', '0.0'],
    ['Trunk forward lean during the ride', whole(x.A, 'cyLean'), whole(x.B, 'cyLean'), '°', '0.0'],
  ];
  rows.forEach(([label, a, b, unit, fmt], i) => {
    const R = i + 2, N = { fmt, h: 'right' };
    // How many turns a recording held says how long it ran, not how the legs differ: that row gets no difference.
    sh.row(i + 1, [label, isNum(a) ? a : null, isNum(b) ? b : null, isNum(a) && isNum(b) && unit !== 'turns' ? { f: 'B' + R + '-C' + R, v: a - b } : null, unit], [null, N, N, N, null]);
  });
  let r = rows.length + 1;
  sh.row(r, ['Footage file', x.A.video || '', x.B.video || ''], [null, { color: FILE.ink2 }, { color: FILE.ink2 }]);
  r += 2;
  sh.row(r, ['Each leg comes from its own ride on ' + niceDate(x.date, true) + ', filmed from that leg’s side of the bike. The difference sets two rides next to each other, not two legs in the same turn of the pedals.' + (x.unlike ? ' The two rides were at different pedalling rates, so part of a difference between the legs can come from the rides and not from the legs.' : '') + ' Treat a difference smaller than about 5 degrees as within what the video can show.'], SMALL);
  r += 2;
  // The curves as the charts draw them.
  const joints = [['knee', 'Knee bend'], ['hip', 'Hip bend'], ['ankle', 'Ankle, shin to foot']].map(([j, word]) => ({ word, a: x.curve(x.A, j), b: x.curve(x.B, j) })).filter((j) => j.a && j.b);
  if (joints.length) {
    sh.row(r, ['Share of the turn (%)'].concat(joints.flatMap((j) => [j.word + ', ' + nameA.toLowerCase() + ' (°)', j.word + ', ' + nameB.toLowerCase() + ' (°)'])), HEAD).height(r, 56);
    const N1 = { fmt: '0.0', h: 'right' };
    for (let k = 0; k <= 100; k++) sh.row(r + 1 + k, [k].concat(joints.flatMap((j) => [j.a.mean[k], j.b.mean[k]])), [{ fmt: '0', h: 'left' }].concat(joints.flatMap(() => [N1, N1])));
    r += 103;
    sh.row(r, ['The average through one turn of the pedals for each leg’s ride, from one moment the ankle is at its highest (0%) to the next (100%): the lines in the charts on the first sheet. Knee: 0° is a straight knee. Hip: the angle between thigh and trunk. Ankle: the angle between shin and foot, the roughest of the three.'], SMALL);
    r += 1;
  }
  sh.row(r + 1, [NOTICE], SMALL);
  return [title, 'The two legs of the visit of ' + niceDate(x.date, true) + ' on the bike: each measure for each leg with the difference worked out by a formula, and the curves in the charts.'];
}
/** The History page for one patient as an Excel workbook: the progress between the two visits picked on the page, every measure over time, and every saved number. */
async function historyWorkbook(patient) {
  const order = (a, b) => (a.patient + a.date + a.savedAt).localeCompare(b.patient + b.date + b.savedAt);
  const all = S.data.sessions.slice().sort(order), mine = all.filter((x) => x.patient === patient);
  if (!mine.length) throw new Error('no sessions');
  const box = el('div', { class: 'for-file', 'aria-hidden': 'true' });
  document.body.append(box);
  try {
    const usable = METRICS.filter((m) => mine.some((x) => metricValues(m, x).some(isNum)));
    const nodes = [progressSection(mine, () => {}), bikeSidesSection(mine), el('section', { class: 'section' }, el('h2', { text: 'Each measure over time' }), usable.map((m) => trendChart(mine, m)))].filter(Boolean);
    box.append(...nodes);
    box.querySelectorAll('[id]').forEach((n) => n.removeAttribute('id'));       // the page itself holds these ids while the copy exists
    const blocks = blocksFrom(nodes);
    for (const b of blocks) {
      if (b.kind === 'chart' && b.chart) b.pic = await chartPng(b.chart, 864, box);
      if (b.kind === 'prows') for (const x of b.rows) if (x.svg) x.pic = await svgPng(x.svg, 0);
    }
    const now = new Date(), last = mine[mine.length - 1], visits = visitsOf(mine);
    const facts = [
      ['Patient code', patient],
      ['Prosthetic side', { left: 'Left', right: 'Right', both: 'Both', none: 'None' }[last.side] || ''],
      ['Saved sessions', mine.length + (mine.length === 1 ? ' session' : ' sessions') + ' on ' + visits.length + (visits.length === 1 ? ' visit' : ' visits') + ', ' + niceDate(mine[0].date, true) + (visits.length > 1 ? ' to ' + niceDate(last.date, true) : '')],
      ['File made', niceDate(todayISO(), true) + ' at ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()) + ', by Gait Tracker ' + E.VERSION],
    ].filter((x) => x[1]);
    const footer = pageFooter('Gait Tracker, history for ' + footerText(patient));
    const wb = Xlsx.workbook({ title: 'Gait Tracker: history for ' + patient, creator: 'Gait Tracker', footer });
    const report = wb.sheet('Progress', { gridlines: false, scale: 75, footer });
    sessionsSheet(wb, all);
    const sides = bikeSidesSheet(wb, mine);
    writeReport(report, { sub: 'History of saved sessions, for prosthetics follow-up', factsTitle: 'Patient', facts, blocks,
      othersTitle: sides ? 'The other sheets in this workbook' : 'The other sheet in this workbook', othersIntro: sides ? 'The charts above are pictures. The numbers behind them are on these sheets as ordinary cells.' : 'The charts above are pictures. The numbers behind them are on the second sheet as ordinary cells.',
      others: [['Sessions', 'Every saved session with every number it holds, one row for each. It lists all patient codes saved in this browser, not only ' + patient + '.']].concat(sides ? [sides] : []) });
    return await wb.build();
  } finally { box.remove(); }
}

/* ------------------------------------------------------------------ the footage with the tracking drawn on */
/**
 * Play the video once at its own speed and record a second video of it with the tracking on top:
 * the skeleton, the bar under each foot on the ground, the calibration marks, and a strip below the
 * picture saying what the colours mean, with a running clock. A second line in the strip carries
 * the notice that the tool can make mistakes, and how the walk was calibrated: a video travels
 * further than the page it came from. Returns the new video, or null if it could not be made.
 */
async function burnVideo(v, canvas, o) {
  const cap = S.capture, D = v.duration, signal = o.signal;
  if (!cap || !(D > 0) || typeof canvas.captureStream !== 'function') return null;
  const even = (x) => Math.max(2, 2 * Math.round(x / 2));
  const long = Math.max(cap.W, cap.H), k = long > 1920 ? 1920 / long : long < 960 ? 960 / long : 1;
  const OW = even(cap.W * k), PH = even(cap.H * k);
  const L = limbs(), cols = ['#' + FILE.p, '#' + FILE.i];
  const lw = long / 220;                                     // in the recording's own pixels, like the joint positions
  const ctx = canvas.getContext('2d', { alpha: false }), ctx0 = ctx;
  // The strip: as large as the picture allows, and smaller if the words would not fit.
  const words = [[cols[0], L.A + ' leg' + (L.sided ? ' (' + sideWord(L.a) + ')' : '')], [cols[1], L.B + ' leg' + (L.sided ? ' (' + sideWord(L.b) + ')' : '')], S.result && S.result.activity === 'cycle' ? ['dash', 'Thin broken line: hidden leg, not measured'] : [null, S.result && S.result.activity === 'stairs' ? 'Bar under a foot: standing on it' : 'Bar under a foot: on the ground']];
  // A ride: the measured leg in its colour, and the other as it is drawn, with its name.
  if (S.result && S.result.ok && S.result.activity === 'cycle' && S.result.cycling) {
    const first = S.result.cycling.leg === L.a;
    words.splice(0, 3, words[first ? 0 : 1], ['dash', words[first ? 1 : 0][1] + ': hidden, not measured']);
  }
  // Stairs read from the trunk alone: no bars are drawn, and the legs drawn are not what was measured.
  if (legsUnread()) words[2] = ['none', 'Legs not followed in this video: not measured'];
  const label = [S.form.patient.trim(), niceDate(S.form.date, true)].filter(Boolean).join(', ');
  let font = clamp(Math.min(OW / 52, PH / 22), 12, 26), need = 0, withLabel = true;
  const fits = () => {
    ctx0.font = '600 ' + font + 'px Arial, Helvetica, sans-serif';
    const key = words.reduce((w, x) => w + font * 1.5 + ctx0.measureText(x[1]).width + font * 1.2, 0), clock = ctx0.measureText('000.0 s').width + font;
    const lab = ctx0.measureText(label).width + font * 1.5;
    withLabel = !!label && key + clock + lab + font <= OW;
    need = key + clock + (withLabel ? lab : 0) + font;
    return need <= OW;
  };
  while (!fits() && font > 9) font -= 1;
  // The second line: the notice on the left and, if there is room, how the walk was calibrated on the right.
  const calWord = S.result && S.result.ok ? calSummary(S.result, cap).title : '';
  let font2 = Math.max(9, Math.round(font * 0.78)), notice = NOTICE_VIDEO, withCal = !!calWord;
  const fits2 = () => { ctx0.font = '400 ' + font2 + 'px Arial, Helvetica, sans-serif'; return ctx0.measureText(notice).width + (withCal ? ctx0.measureText(calWord).width + font2 * 2 : 0) + font * 1.6 <= OW; };
  if (!fits2()) withCal = false;
  while (!fits2() && font2 > 8) font2 -= 1;
  if (!fits2()) notice = NOTICE_BRIEF;
  const ROW1 = font * 2.2, ROW2 = font2 * 2.1;
  const SH = even(ROW1 + ROW2);
  canvas.width = OW; canvas.height = PH + SH;
  const strip = (t) => {
    ctx.fillStyle = '#16191c'; ctx.fillRect(0, PH, OW, SH);
    ctx.textBaseline = 'middle'; ctx.lineCap = 'round';
    ctx.font = '400 ' + font2 + 'px Arial, Helvetica, sans-serif'; ctx.fillStyle = '#aab1b7';
    const low = PH + ROW1 + ROW2 / 2 - font2 * 0.15;
    ctx.textAlign = 'left'; ctx.fillText(notice, font * 0.8, low);
    if (withCal) { ctx.textAlign = 'right'; ctx.fillText(calWord, OW - font * 0.8, low); }
    ctx.font = '600 ' + font + 'px Arial, Helvetica, sans-serif';
    const mid = PH + ROW1 / 2 + font * 0.1;
    let x = font * 0.8;
    for (const [color, text] of words) {
      if (color === 'none') x -= font * 1.3;          // words alone, with no sample to draw
      else if (color === 'dash') {                    // the hidden leg, as it is drawn on the picture: thin, pale and broken
        ctx.strokeStyle = 'rgba(242,242,238,0.75)'; ctx.lineWidth = Math.max(1.5, font * 0.13); ctx.setLineDash([font * 0.2, font * 0.3]);
        ctx.beginPath(); ctx.moveTo(x + font * 0.12, mid); ctx.lineTo(x + font * 1.1, mid); ctx.stroke(); ctx.setLineDash([]);
      }
      else if (color) { ctx.strokeStyle = color; ctx.lineWidth = font * 0.3; ctx.beginPath(); ctx.moveTo(x + font * 0.15, mid); ctx.lineTo(x + font * 1.05, mid); ctx.stroke(); }
      else {          // the bar, in both leg colours
        ctx.lineWidth = font * 0.42;
        ctx.strokeStyle = cols[0]; ctx.beginPath(); ctx.moveTo(x + font * 0.15, mid); ctx.lineTo(x + font * 0.55, mid); ctx.stroke();
        ctx.strokeStyle = cols[1]; ctx.beginPath(); ctx.moveTo(x + font * 0.7, mid); ctx.lineTo(x + font * 1.05, mid); ctx.stroke();
      }
      x += font * 1.5;
      ctx.fillStyle = '#f2f2ee'; ctx.textAlign = 'left'; ctx.fillText(text, x, mid);
      x += ctx.measureText(text).width + font * 1.2;
    }
    ctx.textAlign = 'right'; ctx.fillStyle = '#f2f2ee';
    const clock = t.toFixed(1) + ' s';
    ctx.fillText(clock, OW - font * 0.8, mid);
    if (withLabel) { ctx.fillStyle = '#aab1b7'; ctx.fillText(label, OW - font * 0.8 - ctx.measureText('000.0 s').width - font, mid); }
  };
  const frame = (t) => {
    ctx.drawImage(v, 0, 0, OW, PH);
    ctx.save(); ctx.scale(OW / cap.W, PH / cap.H);
    drawMarks(ctx, cap.cal, cap.W, cap.H, lw);
    Replay.draw(ctx, t, { lw, colors: cols, limbs: L });
    ctx.restore();
    strip(t);
  };

  await seekTo(v, 0);
  v.muted = true; v.playbackRate = 1;
  frame(0);
  const stream = canvas.captureStream();
  const rec = startRecorder(stream, FOOTAGE_STEADY, OW * PH > 1400000 ? 8000000 : 5000000);
  if (!rec) { stream.getTracks().forEach((t) => t.stop()); return null; }
  let lastT = 0, failed = false;
  await new Promise((resolve) => {
    let over = false, watchdog = 0, raf = 0;
    const finish = (bad) => {
      if (over) return; over = true; failed = !!bad;
      clearTimeout(watchdog); cancelAnimationFrame(raf);
      document.removeEventListener('visibilitychange', onVis); v.removeEventListener('ended', onEnd);
      if (signal) signal.removeEventListener('abort', onStop);
      v.pause();
      resolve();
    };
    // No new frame for a while: the browser has stopped showing the video. Near the end that is the end; anywhere else the copy would be cut short.
    const arm = () => { clearTimeout(watchdog); if (!document.hidden) watchdog = setTimeout(() => finish(lastT < D - 1), 6000); };
    const onVis = () => {
      // A tab in the background is not drawn, so the copy waits there and carries on when the tab is back.
      if (document.hidden) { clearTimeout(watchdog); v.pause(); try { rec.rec.pause(); } catch (e) { /* keeps recording a still picture */ } }
      else { try { rec.rec.resume(); } catch (e) { /* was not paused */ } arm(); v.play().catch(() => finish(true)); }
    };
    const onEnd = () => { frame(lastT); finish(false); };
    const onStop = () => finish(true);
    const step = (t) => { lastT = t; frame(t); o.progress(t / D); arm(); };
    const onFrame = (now, meta) => { if (over) return; step(meta.mediaTime); if (v.ended) return onEnd(); v.requestVideoFrameCallback(onFrame); };
    const onTick = () => { if (over) return; if (!v.paused && v.currentTime !== lastT) step(v.currentTime); raf = requestAnimationFrame(onTick); };
    v.addEventListener('ended', onEnd);
    document.addEventListener('visibilitychange', onVis);
    if (signal) { if (signal.aborted) return finish(true); signal.addEventListener('abort', onStop); }
    if (hasFrameCallback()) v.requestVideoFrameCallback(onFrame); else raf = requestAnimationFrame(onTick);
    if (document.hidden) onVis(); else { arm(); v.play().catch(() => finish(true)); }
  });
  await new Promise((res) => setTimeout(res, 250));           // let the last picture reach the recorder
  const blob = await endRecorder(rec);
  stream.getTracks().forEach((t) => t.stop());
  return failed ? null : blob;
}
