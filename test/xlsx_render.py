"""Render a workbook's sheets to PNG pages with LibreOffice, to look at. Usage: python3 xlsx_render.py file.xlsx outdir [dpi]"""
import sys, os, subprocess, glob
sys.path.insert(0, '/root/.claude/skills/synced/ab7761c2-8275-479a-a22b-2e0a658338ca_a12e36dc-bf8e-4418-88b5-8fbead6e0f4c/xlsx/scripts')
from office.soffice import run_soffice
src, out = sys.argv[1], sys.argv[2]
dpi = sys.argv[3] if len(sys.argv) > 3 else '80'
os.makedirs(out, exist_ok=True)
for f in glob.glob(os.path.join(out, '*')): os.remove(f)
r = run_soffice(['--headless', '--convert-to', 'pdf', '--outdir', out, src], capture_output=True, timeout=180)
pdf = os.path.join(out, os.path.splitext(os.path.basename(src))[0] + '.pdf')
if not os.path.exists(pdf): print('no pdf', r.stdout[-300:], r.stderr[-300:]); sys.exit(1)
subprocess.run(['pdftoppm', '-r', dpi, '-png', pdf, os.path.join(out, 'page')], check=True)
print(sorted(os.path.basename(p) for p in glob.glob(os.path.join(out, 'page*.png'))))
