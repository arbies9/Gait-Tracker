// Start the app, have it test itself, and report.
//   node self-test.mjs          the packaged app in dist/ (after "npm run dist")
//   node self-test.mjs --dev    the app straight from this folder (after "npm run prepare-app")
// Exits with 0 if every check passed. On GitHub's build machines the failures are also written as
// annotations, so they show on the run's page.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const dev = process.argv.includes('--dev');
const out = path.join(here, 'self-test-out');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });

function packaged() {
  const dist = path.join(here, 'dist');
  const dirs = fs.existsSync(dist) ? fs.readdirSync(dist) : [];
  const first = (list) => list.find((p) => fs.existsSync(p));
  if (process.platform === 'win32') return first(dirs.filter((d) => /^win.*unpacked$/.test(d)).map((d) => path.join(dist, d, 'Gait Tracker.exe')));
  if (process.platform === 'darwin') return first(dirs.filter((d) => /^mac/.test(d)).map((d) => path.join(dist, d, 'Gait Tracker.app', 'Contents', 'MacOS', 'Gait Tracker')));
  return first(dirs.filter((d) => /^linux.*unpacked$/.test(d)).map((d) => path.join(dist, d, 'gait-tracker')));
}

let cmd, args;
if (dev) { cmd = path.join(here, 'node_modules', 'electron', 'dist', process.platform === 'win32' ? 'electron.exe' : process.platform === 'darwin' ? 'Electron.app/Contents/MacOS/Electron' : 'electron'); args = [here]; }
else { cmd = packaged(); args = []; }
if (!cmd || !fs.existsSync(cmd)) { console.log('::error::There is no app to test. ' + (dev ? 'Run "npm install" first.' : 'Run "npm run dist" first.')); process.exit(1); }
args.push('--self-test=' + out);
// Linux only: Chromium will not start its sandbox for the root user, and needs a display to draw on.
if (process.platform === 'linux') {
  if (typeof process.getuid === 'function' && process.getuid() === 0) args.push('--no-sandbox');
  if (!process.env.DISPLAY) { args.unshift('-a', '-s', '-screen 0 1400x1000x24', cmd); cmd = 'xvfb-run'; }
}
console.log('testing ' + (dev ? 'the app from this folder' : path.relative(here, packaged())) + ' on ' + process.platform + ' ' + os.arch());
const run = spawnSync(cmd, args, { cwd: here, encoding: 'utf8', timeout: 8 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });

let report = null;
try { report = JSON.parse(fs.readFileSync(path.join(out, 'self-test.json'), 'utf8')); } catch (e) { report = null; }
if (!report) {
  console.log('::error::The app did not finish its self-test (exit ' + run.status + (run.error ? ', ' + run.error.message : '') + ').');
  console.log(String(run.stdout || '').split('\n').slice(-30).join('\n'));
  console.log(String(run.stderr || '').split('\n').slice(-30).join('\n'));
  process.exit(1);
}
console.log('Electron ' + report.electron + ', Chromium ' + report.chrome + ', app ' + report.version);
for (const s of report.steps) console.log((s.ok ? 'ok   ' : 'FAIL ') + s.name + '  -> ' + s.got + (s.ms ? '  (' + (s.ms / 1000).toFixed(1) + ' s)' : ''));
for (const s of report.steps) if (!s.ok) console.log('::error title=Self-test on ' + process.platform + '::' + s.name + ': ' + String(s.got).replace(/\r?\n/g, ' '));
for (const p of report.problems) console.log('::error title=Self-test on ' + process.platform + '::' + String(p).replace(/\r?\n/g, ' '));
const good = report.ok && run.status === 0;
console.log(good ? '\nself-test passed' : '\nself-test FAILED (exit ' + run.status + ')');
if (good) console.log('::notice title=Self-test on ' + process.platform + '::' + report.steps.length + ' checks passed: ' + report.steps.map((s) => s.name).join('; '));
process.exit(good ? 0 : 1);
