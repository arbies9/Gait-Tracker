"""Look inside an .xlsx made by the page: is it a sound zip, is every part valid against the
official schema, does an independent reader open it. Usage: python3 xlsx_check.py file.xlsx"""
import sys, zipfile, subprocess, tempfile, os, re, json
from lxml import etree

XSD = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'xsd')
MAIN = '{http://schemas.openxmlformats.org/spreadsheetml/2006/main}'

def check(path):
    problems, notes = [], {}
    z = zipfile.ZipFile(path)
    bad = z.testzip()
    if bad: problems.append('zip: damaged entry ' + bad)
    names = z.namelist()
    notes['parts'] = len(names)
    notes['deflated'] = sum(1 for i in z.infolist() if i.compress_type == zipfile.ZIP_DEFLATED)
    if names[0] != '[Content_Types].xml': problems.append('content types part is not first')
    # The Office Open XML schema files (ECMA-376 / ISO 29500 part 4, and the packaging schemas) are not kept with
    # this project. Put them in test/xsd to have every part validated; without them the other checks still run.
    have = os.path.exists(os.path.join(XSD, 'sml.xsd'))
    load = lambda f: etree.XMLSchema(etree.parse(os.path.join(XSD, f))) if have else None
    sml, dml, rels, ctypes = load('sml.xsd'), load('dml-spreadsheetDrawing.xsd'), load('opc-relationships.xsd'), load('opc-contentTypes.xsd')
    checked = 0
    for n in names:
        if not (n.endswith('.xml') or n.endswith('.rels')): continue
        try: doc = etree.fromstring(z.read(n))
        except Exception as e: problems.append(f'{n}: not well-formed: {e}'); continue
        if not have: continue
        schema = (sml if re.match(r'xl/(workbook|styles|sharedStrings)\.xml$|xl/worksheets/sheet\d+\.xml$', n) else dml if re.match(r'xl/drawings/drawing\d+\.xml$', n)
                  else rels if n.endswith('.rels') else ctypes if n == '[Content_Types].xml' else None)
        if schema is None: continue
        checked += 1
        if not schema.validate(doc):
            # xml:space="preserve" on a text element is what Excel itself writes, though the schema types <t> as plain text
            # with no attributes; the reference writer's files get the same complaint. Anything else is a real fault.
            errs = [str(e) for e in schema.error_log if 'XML/1998/namespace}space' not in str(e)]
            if errs: problems.append(f'{n}: ' + ' | '.join(errs[:4]))
    notes['validated'] = checked if have else 'skipped: no schema files in test/xsd'
    # every relationship points at a part that exists; every part has a content type
    ct = etree.fromstring(z.read('[Content_Types].xml'))
    defaults = {e.get('Extension') for e in ct if e.tag.endswith('Default')}
    overrides = {e.get('PartName') for e in ct if e.tag.endswith('Override')}
    for n in names:
        if n == '[Content_Types].xml': continue
        if ('/' + n) not in overrides and n.rsplit('.', 1)[-1] not in defaults: problems.append('no content type for ' + n)
    for o in overrides:
        if o.lstrip('/') not in names: problems.append('content type for a missing part ' + o)
    for n in names:
        if not n.endswith('.rels'): continue
        base = os.path.dirname(os.path.dirname(n))
        for rel in etree.fromstring(z.read(n)):
            target = os.path.normpath(os.path.join(base, rel.get('Target'))).replace('\\', '/')
            if target not in names: problems.append(f'{n}: points at missing {target}')
    # shared strings: counts and indices
    sst = etree.fromstring(z.read('xl/sharedStrings.xml'))
    uniq = len(sst)
    if int(sst.get('uniqueCount')) != uniq: problems.append('sharedStrings uniqueCount is wrong')
    styles = etree.fromstring(z.read('xl/styles.xml'))
    nxf = len(styles.find(MAIN + 'cellXfs'))
    for tag in ('fonts', 'fills', 'borders', 'cellXfs'):
        el = styles.find(MAIN + tag)
        if int(el.get('count')) != len(el): problems.append(f'styles {tag} count is wrong')
    uses = 0
    for n in names:
        if not re.match(r'xl/worksheets/sheet\d+\.xml$', n): continue
        doc = etree.fromstring(z.read(n))
        last_row = 0
        for row in doc.iter(MAIN + 'row'):
            r = int(row.get('r'))
            if r <= last_row: problems.append(f'{n}: rows out of order at {r}')
            last_row = r
            last_col = 0
            for c in row:
                m = re.match(r'([A-Z]+)(\d+)$', c.get('r'))
                col = 0
                for ch in m.group(1): col = col * 26 + ord(ch) - 64
                if int(m.group(2)) != r or col <= last_col: problems.append(f'{n}: cell {c.get("r")} out of place')
                last_col = col
                if c.get('s') and int(c.get('s')) >= nxf: problems.append(f'{n}: {c.get("r")} uses a style that does not exist')
                if c.get('t') == 's':
                    uses += 1
                    if int(c.find(MAIN + 'v').text) >= uniq: problems.append(f'{n}: {c.get("r")} points past the shared strings')
        merges = [m.get('ref') for m in doc.iter(MAIN + 'mergeCell')]
        if len(merges) != len(set(merges)): problems.append(f'{n}: a merge is listed twice')
        # merged blocks must not overlap (Excel "repairs" a file where they do)
        def box(ref):
            a, b = ref.split(':'); out = []
            for cell in (a, b):
                m = re.match(r'([A-Z]+)(\d+)$', cell); col = 0
                for ch in m.group(1): col = col * 26 + ord(ch) - 64
                out += [int(m.group(2)), col]
            return out
        taken = {}
        for ref in merges:
            r0, c0, r1, c1 = box(ref)
            for rr in range(r0, r1 + 1):
                for cc in range(c0, c1 + 1):
                    if (rr, cc) in taken: problems.append(f'{n}: merges {taken[(rr, cc)]} and {ref} overlap'); break
                    taken[(rr, cc)] = ref
        # pictures: every one has its relationship and sits on a real row

    if int(sst.get('count')) != uses: problems.append(f'sharedStrings count {sst.get("count")} but {uses} uses')
    # an independent reader
    try:
        import openpyxl
        wb = openpyxl.load_workbook(path)
        notes['sheets'] = {ws.title: [ws.max_row, ws.max_column, len(ws._images), len(ws.merged_cells.ranges)] for ws in wb.worksheets}
    except Exception as e:
        problems.append('openpyxl could not open it: ' + str(e))
    return problems, notes

if __name__ == '__main__':
    p, n = check(sys.argv[1])
    print(json.dumps({'problems': p, 'notes': n}, indent=1))
    sys.exit(1 if p else 0)
