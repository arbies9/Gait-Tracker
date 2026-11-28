/* Gait Tracker app: a small writer for Excel workbooks (.xlsx).
   Cells with fonts, fills, borders and number formats; merged cells; pictures; formulas that carry
   their worked-out value. Nothing in this part knows about gait. */

const Xlsx = (() => {
  const enc = new TextEncoder();
  const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships';
  const TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  // Characters XML cannot carry are dropped; a cell holds at most 32,767 characters.
  const esc = (s) => String(s).slice(0, 32767).replace(/[\u0000-\u0008\u000B\u000C\u000D\u000E-\u001F￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const attr = (s) => esc(s).replace(/"/g, '&quot;');
  const colName = (c) => { let s = ''; for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + (n - 1) % 26) + s; return s; };
  const ref = (r, c) => colName(c) + (r + 1);
  const num = (v) => String(Number(v.toPrecision(15)));

  /* ---------------------------------------------------------------- the zip container */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC[(c ^ u8[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  async function deflate(u8) {
    if (typeof CompressionStream === 'undefined') return null;
    try { return new Uint8Array(await new Response(new Blob([u8]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()); }
    catch (e) { return null; }      // an older browser: the part is stored as it is, which is just as valid
  }
  /** files: [{ name, data: Uint8Array, store }] -> Blob */
  async function zip(files, type) {
    const parts = [], central = [];
    const now = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = (Math.max(0, now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    let offset = 0;
    for (const f of files) {
      const name = enc.encode(f.name);
      let body = f.data, method = 0;
      if (!f.store && f.data.length > 64) { const d = await deflate(f.data); if (d && d.length < f.data.length) { body = d; method = 8; } }
      const crc = crc32(f.data);
      const local = new DataView(new ArrayBuffer(30));
      local.setUint32(0, 0x04034b50, true); local.setUint16(4, 20, true); local.setUint16(8, method, true);
      local.setUint16(10, time, true); local.setUint16(12, date, true); local.setUint32(14, crc, true);
      local.setUint32(18, body.length, true); local.setUint32(22, f.data.length, true); local.setUint16(26, name.length, true);
      parts.push(new Uint8Array(local.buffer), name, body);
      const cd = new DataView(new ArrayBuffer(46));
      cd.setUint32(0, 0x02014b50, true); cd.setUint16(4, 20, true); cd.setUint16(6, 20, true); cd.setUint16(10, method, true);
      cd.setUint16(12, time, true); cd.setUint16(14, date, true); cd.setUint32(16, crc, true);
      cd.setUint32(20, body.length, true); cd.setUint32(24, f.data.length, true); cd.setUint16(28, name.length, true); cd.setUint32(42, offset, true);
      central.push(new Uint8Array(cd.buffer), name);
      offset += 30 + name.length + body.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, central.reduce((n, p) => n + p.length, 0), true); end.setUint32(16, offset, true);
    return new Blob(parts.concat(central, [new Uint8Array(end.buffer)]), { type });
  }

  /* ---------------------------------------------------------------- a workbook */
  /**
   * workbook({ title, creator, footer }) -> { sheet(name, opt), build() }
   *   footer: printed at the foot of every page of every sheet that does not give its own (opt.footer)
   * A style is a plain object: { font, sz, b, i, color, fill, top, bottom, left, right, fmt, h, v, wrap, indent }.
   * Colours are six hex digits. A border is a colour, or { c: colour, w: 'thin' | 'medium' | 'thick' }.
   */
  function workbook(props) {
    const BASE = { font: 'Arial', sz: 10, color: '16191C' };
    const sheets = [], strings = [], stringAt = new Map();
    const fonts = [], borders = [], numFmts = [], xfs = [], xfAt = new Map();
    const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
    let stringUses = 0;
    const intern = (list, xml) => { let i = list.indexOf(xml); if (i < 0) { i = list.length; list.push(xml); } return i; };
    const BUILT_IN = { '0': 1, '0.00': 2 };

    function style(spec) {
      const s = Object.assign({}, BASE, spec || {});
      const key = JSON.stringify(Object.keys(s).sort().map((k) => [k, s[k]]));
      if (xfAt.has(key)) return xfAt.get(key);
      const fontId = intern(fonts, '<font>' + (s.b ? '<b/>' : '') + (s.i ? '<i/>' : '') + '<sz val="' + s.sz + '"/><color rgb="FF' + s.color + '"/><name val="' + attr(s.font) + '"/><family val="2"/></font>');
      const fillId = s.fill ? intern(fills, '<fill><patternFill patternType="solid"><fgColor rgb="FF' + s.fill + '"/><bgColor indexed="64"/></patternFill></fill>') : 0;
      const edge = (tag, v) => (v ? '<' + tag + ' style="' + (v.w || 'thin') + '"><color rgb="FF' + (v.c || v) + '"/></' + tag + '>' : '<' + tag + '/>');
      const borderId = intern(borders, '<border>' + edge('left', s.left) + edge('right', s.right) + edge('top', s.top) + edge('bottom', s.bottom) + '<diagonal/></border>');
      const numFmtId = !s.fmt ? 0 : BUILT_IN[s.fmt] || 164 + intern(numFmts, s.fmt);
      const al = (s.h ? ' horizontal="' + s.h + '"' : '') + (s.v ? ' vertical="' + s.v + '"' : '') + (s.wrap ? ' wrapText="1"' : '') + (s.indent ? ' indent="' + s.indent + '"' : '');
      const xml = '<xf numFmtId="' + numFmtId + '" fontId="' + fontId + '" fillId="' + fillId + '" borderId="' + borderId + '" xfId="0"'
        + (numFmtId ? ' applyNumberFormat="1"' : '') + ' applyFont="1"' + (fillId ? ' applyFill="1"' : '') + (borderId ? ' applyBorder="1"' : '')
        + (al ? ' applyAlignment="1"><alignment' + al + '/></xf>' : '/>');
      xfs.push(xml); xfAt.set(key, xfs.length - 1);
      return xfs.length - 1;
    }
    style({});      // the workbook's ordinary cell: style 0, font 0, border 0

    const shared = (si) => { let i = stringAt.get(si); if (i === undefined) { i = strings.length; strings.push(si); stringAt.set(si, i); } stringUses++; return i; };
    const tEl = (text) => '<t xml:space="preserve">' + esc(text) + '</t>';
    const runEl = (run) => '<r><rPr>' + (run.b ? '<b/>' : '') + (run.i ? '<i/>' : '') + '<sz val="' + (run.sz || BASE.sz) + '"/><color rgb="FF' + (run.color || BASE.color) + '"/><rFont val="' + attr(run.font || BASE.font) + '"/><family val="2"/></rPr>' + tEl(run.text) + '</r>';

    /** One cell as XML. value: a number, text, { rich: [{ text, b, i, sz, color }] }, { f: formula, v: its value now }, or nothing. */
    function cellXml(r, c, value, spec) {
      const s = style(spec), open = '<c r="' + ref(r, c) + '"' + (s ? ' s="' + s + '"' : '');
      if (value === null || value === undefined || value === '') return s ? open + '/>' : '';
      if (typeof value === 'number') return isFinite(value) ? open + '><v>' + num(value) + '</v></c>' : (s ? open + '/>' : '');
      if (typeof value === 'object' && value.f) {
        const v = value.v;
        if (typeof v === 'number' && isFinite(v)) return open + '><f>' + esc(value.f) + '</f><v>' + num(v) + '</v></c>';
        if (typeof v === 'string') return open + ' t="str"><f>' + esc(value.f) + '</f><v>' + esc(v) + '</v></c>';
        return open + '><f>' + esc(value.f) + '</f></c>';
      }
      if (typeof value === 'object' && value.rich) {
        const runs = value.rich.filter((x) => x && x.text !== '' && x.text !== null && x.text !== undefined);
        return runs.length ? open + ' t="s"><v>' + shared('<si>' + runs.map(runEl).join('') + '</si>') + '</v></c>' : (s ? open + '/>' : '');
      }
      return open + ' t="s"><v>' + shared('<si>' + tEl(value) + '</si>') + '</v></c>';
    }

    function sheet(name, opt) {
      const sh = { name, opt: opt || {}, rows: new Map(), heights: new Map(), merges: [], cols: [], pics: [], breaks: [], frozen: 0, maxR: 0, maxC: 0 };
      const seen = (r, c) => { if (r > sh.maxR) sh.maxR = r; if (c > sh.maxC) sh.maxC = c; };
      const api = {
        /** Put one cell. Rows and columns count from 0. */
        cell(r, c, value, spec) {
          const xml = cellXml(r, c, value, spec);
          if (!xml) return api;
          let row = sh.rows.get(r);
          if (!row) { row = new Map(); sh.rows.set(r, row); }
          row.set(c, xml); seen(r, c);
          return api;
        },
        /** Put a whole row at once, from column 0: the quick way for long tables. specs: one style, or one per column. */
        row(r, values, specs) {
          let xml = '';
          for (let c = 0; c < values.length; c++) xml += cellXml(r, c, values[c], Array.isArray(specs) ? specs[c] : specs);
          sh.rows.set(r, xml); seen(r, Math.max(0, values.length - 1));
          return api;
        },
        /** Merge a block of cells. The style is put on every cell of the block, so borders and fills run right across. */
        merge(r0, c0, r1, c1, spec) {
          for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) { const row = sh.rows.get(r); if (!(row instanceof Map && row.has(c))) api.cell(r, c, null, spec); }
          if (r1 > r0 || c1 > c0) sh.merges.push(ref(r0, c0) + ':' + ref(r1, c1));
          seen(r1, c1);
          return api;
        },
        /** Row height in points. */
        height(r, points) { sh.heights.set(r, Math.round(points * 100) / 100); seen(r, 0); return api; },
        /** Width of columns c0..c1 in screen pixels. */
        width(c0, c1, px) { sh.cols.push([c0, c1, px]); return api; },
        /** A PNG with its top-left corner in cell (r, c), nudged by dx, dy pixels, shown w by h pixels. */
        picture(r, c, png, w, h, alt, dx, dy) { sh.pics.push({ r, c, png, w, h, alt: alt || '', dx: dx || 0, dy: dy || 0 }); seen(r, c); return api; },
        /** Keep the first n rows in view while the rest scrolls. */
        freeze(n) { sh.frozen = n; return api; },
        /** When printed, start a new page at row r. (Printing must use opt.scale, not opt.fit: fitting ignores page breaks.) */
        breakBefore(r) { if (r > 0 && !sh.breaks.includes(r)) sh.breaks.push(r); return api; },
      };
      sheets.push(sh);
      return api;
    }

    async function build() {
      const files = [];
      const add = (name, xml) => files.push({ name, data: enc.encode(xml) });
      const types = [], drawings = [];
      let media = 0;
      const sheetXml = sheets.map((sh, i) => {
        let data = '';
        const ids = [...new Set([...sh.rows.keys(), ...sh.heights.keys()])].sort((a, b) => a - b);
        for (const r of ids) {
          const cells = sh.rows.get(r), ht = sh.heights.get(r);
          const open = '<row r="' + (r + 1) + '"' + (ht ? ' ht="' + ht + '" customHeight="1"' : '');
          const inner = !cells ? '' : typeof cells === 'string' ? cells : [...cells.keys()].sort((a, b) => a - b).map((c) => cells.get(c)).join('');
          data += inner ? open + '>' + inner + '</row>' : open + '/>';
        }
        const o = sh.opt, first = i === 0;
        const pane = sh.frozen ? '<pane ySplit="' + sh.frozen + '" topLeftCell="A' + (sh.frozen + 1) + '" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A' + (sh.frozen + 1) + '" sqref="A' + (sh.frozen + 1) + '"/>' : '';
        const view = '<sheetView' + (o.gridlines === false ? ' showGridLines="0"' : '') + (first ? ' tabSelected="1"' : '') + ' workbookViewId="0"' + (pane ? '>' + pane + '</sheetView>' : '/>');
        const cols = sh.cols.slice().sort((a, b) => a[0] - b[0]).map((c) => '<col min="' + (c[0] + 1) + '" max="' + (c[1] + 1) + '" width="' + (Math.round(c[2] / 7 * 1000) / 1000) + '" customWidth="1"/>').join('');
        let rels = '';
        if (sh.pics.length) {
          const n = drawings.length + 1;
          rels = HEAD + '<Relationships xmlns="' + PKG + '"><Relationship Id="rId1" Type="' + REL + '/drawing" Target="../drawings/drawing' + n + '.xml"/></Relationships>';
          drawings.push(sh.pics);
        }
        return {
          rels,
          xml: HEAD + '<worksheet xmlns="' + MAIN + '" xmlns:r="' + REL + '">'
            + (o.fit ? '<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr>' : '')
            + '<dimension ref="A1:' + ref(sh.maxR, sh.maxC) + '"/>'
            + '<sheetViews>' + view + '</sheetViews><sheetFormatPr defaultRowHeight="12.75"/>'
            + (cols ? '<cols>' + cols + '</cols>' : '')
            + (data ? '<sheetData>' + data + '</sheetData>' : '<sheetData/>')
            + (sh.merges.length ? '<mergeCells count="' + sh.merges.length + '">' + sh.merges.map((m) => '<mergeCell ref="' + m + '"/>').join('') + '</mergeCells>' : '')
            + '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>'
            + (o.fit ? '<pageSetup orientation="' + (o.landscape ? 'landscape' : 'portrait') + '" fitToHeight="0"/>' : o.scale ? '<pageSetup scale="' + o.scale + '" orientation="' + (o.landscape ? 'landscape' : 'portrait') + '"/>' : '')
            + (o.footer || (props && props.footer) ? '<headerFooter><oddFooter>' + esc(o.footer || props.footer) + '</oddFooter></headerFooter>' : '')
            + (sh.breaks.length ? '<rowBreaks count="' + sh.breaks.length + '" manualBreakCount="' + sh.breaks.length + '">' + sh.breaks.sort((a, b) => a - b).map((r) => '<brk id="' + r + '" max="16383" man="1"/>').join('') + '</rowBreaks>' : '')
            + (rels ? '<drawing r:id="rId1"/>' : '') + '</worksheet>',
        };
      });

      const created = new Date().toISOString().replace(/\.\d+Z$/, 'Z'), p = props || {};
      add('[Content_Types].xml', '');     // filled in last, when every part is known
      add('_rels/.rels', HEAD + '<Relationships xmlns="' + PKG + '"><Relationship Id="rId1" Type="' + REL + '/officeDocument" Target="xl/workbook.xml"/>'
        + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>');
      add('docProps/core.xml', HEAD + '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">'
        + '<dc:title>' + esc(p.title || '') + '</dc:title><dc:creator>' + esc(p.creator || '') + '</dc:creator><cp:lastModifiedBy>' + esc(p.creator || '') + '</cp:lastModifiedBy>'
        + '<dcterms:created xsi:type="dcterms:W3CDTF">' + created + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + created + '</dcterms:modified></cp:coreProperties>');
      add('xl/workbook.xml', HEAD + '<workbook xmlns="' + MAIN + '" xmlns:r="' + REL + '"><workbookPr/><bookViews><workbookView xWindow="240" yWindow="15" windowWidth="19200" windowHeight="11640"/></bookViews><sheets>'
        + sheets.map((sh, i) => '<sheet name="' + attr(sh.name) + '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>').join('') + '</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>');
      const n = sheets.length;
      add('xl/_rels/workbook.xml.rels', HEAD + '<Relationships xmlns="' + PKG + '">' + sheets.map((sh, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + REL + '/worksheet" Target="worksheets/sheet' + (i + 1) + '.xml"/>').join('')
        + '<Relationship Id="rId' + (n + 1) + '" Type="' + REL + '/styles" Target="styles.xml"/><Relationship Id="rId' + (n + 2) + '" Type="' + REL + '/sharedStrings" Target="sharedStrings.xml"/></Relationships>');
      add('xl/styles.xml', HEAD + '<styleSheet xmlns="' + MAIN + '">'
        + (numFmts.length ? '<numFmts count="' + numFmts.length + '">' + numFmts.map((f, i) => '<numFmt numFmtId="' + (164 + i) + '" formatCode="' + attr(f) + '"/>').join('') + '</numFmts>' : '')
        + '<fonts count="' + fonts.length + '">' + fonts.join('') + '</fonts><fills count="' + fills.length + '">' + fills.join('') + '</fills><borders count="' + borders.length + '">' + borders.join('') + '</borders>'
        + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="' + xfs.length + '">' + xfs.join('') + '</cellXfs>'
        + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/><tableStyles count="0" defaultTableStyle="TableStyleMedium9" defaultPivotStyle="PivotStyleLight16"/></styleSheet>');
      add('xl/sharedStrings.xml', HEAD + '<sst xmlns="' + MAIN + '" count="' + stringUses + '" uniqueCount="' + strings.length + '">' + strings.join('') + '</sst>');
      sheetXml.forEach((s, i) => {
        add('xl/worksheets/sheet' + (i + 1) + '.xml', s.xml);
        if (s.rels) add('xl/worksheets/_rels/sheet' + (i + 1) + '.xml.rels', s.rels);
        types.push('<Override PartName="/xl/worksheets/sheet' + (i + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>');
      });
      const EMU = 9525;      // drawing units in one screen pixel
      drawings.forEach((pics, d) => {
        let xml = '', rels = '';
        pics.forEach((pic, k) => {
          media++;
          files.push({ name: 'xl/media/image' + media + '.png', data: pic.png, store: true });
          rels += '<Relationship Id="rId' + (k + 1) + '" Type="' + REL + '/image" Target="../media/image' + media + '.png"/>';
          const cx = Math.round(pic.w * EMU), cy = Math.round(pic.h * EMU);
          xml += '<xdr:oneCellAnchor><xdr:from><xdr:col>' + pic.c + '</xdr:col><xdr:colOff>' + Math.round(pic.dx * EMU) + '</xdr:colOff><xdr:row>' + pic.r + '</xdr:row><xdr:rowOff>' + Math.round(pic.dy * EMU) + '</xdr:rowOff></xdr:from>'
            + '<xdr:ext cx="' + cx + '" cy="' + cy + '"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="' + (k + 1) + '" name="Picture ' + (k + 1) + '" descr="' + attr(pic.alt) + '"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>'
            + '<xdr:blipFill><a:blip xmlns:r="' + REL + '" r:embed="rId' + (k + 1) + '"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>'
            + '<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>';
        });
        add('xl/drawings/drawing' + (d + 1) + '.xml', HEAD + '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' + xml + '</xdr:wsDr>');
        add('xl/drawings/_rels/drawing' + (d + 1) + '.xml.rels', HEAD + '<Relationships xmlns="' + PKG + '">' + rels + '</Relationships>');
        types.push('<Override PartName="/xl/drawings/drawing' + (d + 1) + '.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>');
      });
      files[0].data = enc.encode(HEAD + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
        + (media ? '<Default Extension="png" ContentType="image/png"/>' : '')
        + '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
        + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
        + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>'
        + '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>'
        + types.join('') + '</Types>');
      return zip(files, TYPE);
    }
    return { sheet, build };
  }
  return { workbook, colName, ref, zip };
})();
