// The workbook writer on its own, outside the page: build a workbook that uses every feature and
// check it with independent tools.
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import zlib from 'node:zlib';
const Xlsx = new Function(fs.readFileSync(new URL('../src/xlsx.js', import.meta.url), 'utf8') + '\nreturn Xlsx;')();
const problems = [];
const check = (name, ok, got) => { console.log((ok ? 'ok   ' : 'FAIL ') + name + (got === undefined ? '' : '  -> ' + got)); if (!ok) problems.push(name); };

// a small PNG made by hand
function png(w, h, rgb) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(rgb, y * (w * 3 + 1) + 1 + x * 3);
  const chunk = (t, d) => { const len = Buffer.alloc(4); len.writeUInt32BE(d.length); const body = Buffer.concat([Buffer.from(t), d]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0); return Buffer.concat([len, body, crc]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4); head[8] = 8; head[9] = 2;
  return new Uint8Array(Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]));
}

check('column names', Xlsx.colName(0) === 'A' && Xlsx.colName(25) === 'Z' && Xlsx.colName(26) === 'AA' && Xlsx.colName(701) === 'ZZ' && Xlsx.colName(702) === 'AAA' && Xlsx.ref(4, 27) === 'AB5');

const wb = Xlsx.workbook({ title: 'Test & <check>', creator: 'Gait Tracker' });
const a = wb.sheet('Report', { gridlines: false, fit: true });
a.width(0, 11, 72);
a.cell(0, 0, 'Walking pattern', { sz: 15, b: true, top: 'E2E3E0' }).merge(0, 0, 0, 11, { sz: 15, b: true, top: 'E2E3E0' }).height(0, 26);
a.cell(1, 0, { rich: [{ text: '98', b: true, sz: 24 }, { text: ' steps/min', sz: 11, color: '4A5056' }] }, { v: 'bottom' }).merge(1, 0, 1, 2, { v: 'bottom' }).height(1, 32);
a.cell(2, 0, 'Text with "quotes", <angle brackets> & an ampersand, a tab\tand a line\nbreak. Ünïcödé ° ± ▬ ■ and an emoji 😀. ' + 'x'.repeat(40), { wrap: true, v: 'top', color: '4A5056', left: { c: '16191C', w: 'medium' }, indent: 1 }).merge(2, 0, 2, 11, { wrap: true, v: 'top', color: '4A5056', left: { c: '16191C', w: 'medium' }, indent: 1 }).height(2, 40);
a.cell(3, 0, 'control\u0001chars\u000bgone', {});
a.picture(5, 0, png(200, 60, [42, 120, 214]), 200, 60, 'A blue block & its "description"');
a.picture(5, 4, png(20, 6, [74, 80, 86]), 100, 6, 'second picture', 3, 7);
for (let r = 5; r < 9; r++) a.height(r, 15);
const b = wb.sheet('Numbers', {});
b.width(0, 0, 300).width(1, 1, 110).width(2, 5, 130).freeze(1);
const head = { b: true, bottom: '16191C', wrap: true, v: 'center' };
b.row(0, ['Measure', 'Unit', 'Prosthetic (left)', 'Intact (right)', 'Difference between the legs (%)', 'Whole walk'], head);
b.row(1, ['Step time', 's', 0.66, 0.56, { f: 'IF((C2+D2)=0,"",200*(C2-D2)/(C2+D2))', v: 16.4 }, null], [null, null, { fmt: '0.00' }, { fmt: '0.00' }, { fmt: '0.0' }, null]);
b.row(2, ['Cadence', 'steps/min', null, null, null, 98.3], [null, null, null, null, null, { fmt: '0.0' }]);
b.row(3, ['Strides', 'strides', 8, 9, null, { f: 'C4+D4', v: 17 }], [null, null, { fmt: '0' }, { fmt: '0' }, null, { fmt: '0' }]);
b.row(4, ['A text formula', '', null, null, null, { f: 'IF(F3>90,"brisk","slow")', v: 'brisk' }]);
b.row(5, ['Not a number', '', NaN, Infinity, undefined, 0.1 + 0.2], { fmt: '0.000' });
b.row(6, ['A date', '', 46353], [null, null, { fmt: 'd mmm yyyy', h: 'left' }]);
const c = wb.sheet('Joint positions', {});
c.freeze(1);
c.row(0, ['Time (s)'].concat(Array.from({ length: 34 }, (_, i) => 'J' + i)), head);
for (let r = 1; r <= 3000; r++) c.row(r, [r / 30].concat(Array.from({ length: 34 }, (_, i) => Math.round((100 + r * 0.37 + i * 11.13) * 10) / 10)), { fmt: '0.0' });

const d = wb.sheet('Print', { gridlines: false, scale: 75, footer: '&L&"Arial,Regular"&8Tom && Jerry <x>&R&"Arial,Regular"&8Page &P of &N' });
for (let r = 0; r < 60; r++) d.cell(r, 0, 'row ' + (r + 1)).height(r, 30);
d.breakBefore(20).breakBefore(45).breakBefore(20);

const t0 = Date.now();
const blob = await wb.build();
const out = '/tmp/xlsx-unit.xlsx';
fs.writeFileSync(out, Buffer.from(await blob.arrayBuffer()));
check('builds a file', blob.size > 2000 && blob.type.includes('spreadsheetml'), blob.size + ' bytes in ' + (Date.now() - t0) + ' ms');
let res;
try { res = JSON.parse(execFileSync('python3', [new URL('./xlsx_check.py', import.meta.url).pathname, out]).toString()); } catch (e) { res = JSON.parse(e.stdout.toString()); }
check('sound zip, valid against the official schema, opens in an independent reader', res.problems.length === 0, res.problems.join(' || ') || JSON.stringify(res.notes).slice(0, 160));
const py = `
import openpyxl, json
wb = openpyxl.load_workbook('${out}')
r, n, j = wb['Report'], wb['Numbers'], wb['Joint positions']
wv = openpyxl.load_workbook('${out}', data_only=True)['Numbers']
print(json.dumps({
 'a1': r['A1'].value, 'a1font': [r['A1'].font.name, r['A1'].font.sz, r['A1'].font.b], 'l1top': r['L1'].border.top.style,
 'a3': r['A3'].value, 'a4': r['A4'].value, 'wrap': r['A3'].alignment.wrap_text, 'left': r['A3'].border.left.style,
 'merges': sorted(str(m) for m in r.merged_cells.ranges), 'h': [r.row_dimensions[i].height for i in (1, 2, 3)], 'w': r.column_dimensions['A'].width,
 'grid': r.sheet_view.showGridLines, 'fit': r.sheet_properties.pageSetUpPr.fitToPage,
 'pics': [[im.anchor._from.row, im.anchor._from.col, im.anchor._from.colOff, im.anchor._from.rowOff, im.anchor.ext.width, im.anchor.ext.height] for im in r._images],
 'e2': n['E2'].value, 'e2v': wv['E2'].value, 'c2': n['C2'].value, 'c2fmt': n['C2'].number_format, 'f4': n['F4'].value, 'f5v': wv['F5'].value, 'c6': n['C6'].value, 'd6': n['D6'].value, 'f6': n['F6'].value,
 'scale': wb['Print'].page_setup.scale, 'breaks': [b.id for b in wb['Print'].row_breaks.brk], 'footer': [wb['Print'].oddFooter.left.text, wb['Print'].oddFooter.right.text], 'fit2': bool(wb['Print'].sheet_properties.pageSetUpPr and wb['Print'].sheet_properties.pageSetUpPr.fitToPage),
 'c7fmt': n['C7'].number_format, 'frozen': n.freeze_panes, 'jrows': j.max_row, 'jcols': j.max_column, 'jlast': j.cell(3001, 35).value, 'jb2': j['B2'].value,
}))`;
const got = JSON.parse(execFileSync('python3', ['-c', py]).toString());
console.log('     ' + JSON.stringify(got));
check('text survives: quotes, brackets, ampersand, line break, accents, symbols, emoji', got.a3.startsWith('Text with "quotes", <angle brackets> & an ampersand, a tab\tand a line\nbreak. Ünïcödé ° ± ▬ ■ and an emoji 😀.') && got.a4 === 'controlcharsgone', got.a4);
check('fonts, borders, wrapping and merges are as asked', got.a1font.join() === 'Arial,15,true' && got.l1top === 'thin' && got.wrap === true && got.left === 'medium' && got.merges.join() === 'A1:L1,A2:C2,A3:L3', got.merges.join());
check('row heights and column widths', got.h.join() === '26,32,40' && Math.abs(got.w - 72 / 7) < 0.01 && got.grid === false && got.fit === true, got.h.join() + ' / ' + got.w);
check('pictures sit where they were put, at the size asked', got.pics.length === 2 && got.pics[0].join() === '5,0,0,0,' + 200 * 9525 + ',' + 60 * 9525 && got.pics[1].join() === '5,4,' + 3 * 9525 + ',' + 7 * 9525 + ',' + 100 * 9525 + ',' + 6 * 9525, JSON.stringify(got.pics));
check('formulas keep both the formula and its value', got.e2 === '=IF((C2+D2)=0,"",200*(C2-D2)/(C2+D2))' && got.e2v === 16.4 && got.f4 === '=C4+D4' && got.f5v === 'brisk', got.e2 + ' = ' + got.e2v);
check('numbers are plain numbers with their format; non-numbers are left empty', got.c2 === 0.66 && got.c2fmt === '0.00' && got.c6 === null && got.d6 === null && got.f6 === 0.3 && got.c7fmt === 'd mmm yyyy', got.f6);
check('printing: a fixed scale, page breaks where asked, a footer with an ampersand in it', got.scale === 75 && got.breaks.join() === '20,45' && got.footer[0] === 'Tom && Jerry <x>' && /Page &P of &N|Page &\[Page\] of &N/.test(got.footer[1]) && got.fit2 === false, JSON.stringify([got.scale, got.breaks, got.footer]));
check('long tables: frozen header, every row and column there', got.frozen === 'A2' && got.jrows === 3001 && got.jcols === 35 && got.jb2 === 100.4 && typeof got.jlast === 'number', got.jrows + ' x ' + got.jcols);
// LibreOffice opens it and works the formulas out to the same values
const recalc = '/root/.claude/skills/synced/ab7761c2-8275-479a-a22b-2e0a658338ca_a12e36dc-bf8e-4418-88b5-8fbead6e0f4c/xlsx/scripts/recalc.py';
fs.copyFileSync(out, '/tmp/xlsx-unit-recalc.xlsx');
let rc;
try { rc = JSON.parse(execFileSync('python3', [recalc, '/tmp/xlsx-unit-recalc.xlsx', '90']).toString()); } catch (e) { rc = { error: String(e.stdout || e.message).slice(0, 300) }; }
check('LibreOffice recalculates it without a single error', rc.status === 'success' && rc.total_errors === 0 && rc.total_formulas === 3, JSON.stringify(rc).slice(0, 200));
const after = JSON.parse(execFileSync('python3', ['-c', `
import openpyxl, json
n = openpyxl.load_workbook('/tmp/xlsx-unit-recalc.xlsx', data_only=True)['Numbers']
print(json.dumps([n['E2'].value, n['F4'].value, n['F5'].value]))`]).toString());
check('and gets the values the file already carried', Math.abs(after[0] - 16.393) < 0.01 && after[1] === 17 && after[2] === 'brisk', JSON.stringify(after));
console.log(problems.length ? '\nPROBLEMS:\n' + problems.join('\n') : '\nall workbook-writer checks passed');
process.exit(problems.length ? 1 : 0);
