// Put together what goes inside the desktop app: the page, and the body-tracking engine it would
// otherwise download (MediaPipe's library from the npm package, and its pose model).
//   node prepare.mjs
// The model is taken from GAIT_TRACKER_MODEL (a file on this computer) if that is set, and
// otherwise downloaded. Either way it has to be one of the two published copies named below.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(here, 'app');
const lib = path.join(here, 'node_modules', '@mediapipe', 'tasks-vision');
const MODEL = [
  { url: 'https://huggingface.co/litert-community/MediaPipe-PoseLandmarker-Full/resolve/main/pose_landmarker_full.task', sha256: '4eaa5eb7a98365221087693fcc286334cf0858e2eb6e15b506aa4a7ecdcec4ad' },
  { url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/latest/pose_landmarker_full.task', sha256: '5134a3aad27a58b93da0088d431f366da362b44e3ccfbe3462b3827a839011b1' },
];
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const known = (buf) => MODEL.some((m) => m.sha256 === sha(buf));
const copy = (from, to) => { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); };

fs.rmSync(out, { recursive: true, force: true });

// 1. The page. It must be the build that knows about the desktop app.
const page = path.join(here, '..', 'index.html');
const html = fs.readFileSync(page, 'utf8');
if (!html.includes('GAIT_TRACKER_CONFIG') || !html.includes('data-desktop-only') || !html.includes('<head>')) throw new Error('index.html is not a current build of the page. Run "node build.mjs" in the folder above first.');
copy(page, path.join(out, 'index.html'));

// 2. The tracking library, in the version the page asks for.
const want = /const LIB_VERSION = '([^']+)'/.exec(html);
const have = JSON.parse(fs.readFileSync(path.join(lib, 'package.json'), 'utf8')).version;
if (!want || want[1] !== have) throw new Error('The page asks for MediaPipe ' + (want && want[1]) + ' but ' + have + ' is installed. Change the version in package.json to match and run "npm install".');
copy(path.join(lib, 'vision_bundle.mjs'), path.join(out, 'vendor', 'tasks-vision', 'vision_bundle.mjs'));
for (const f of fs.readdirSync(path.join(lib, 'wasm'))) copy(path.join(lib, 'wasm', f), path.join(out, 'vendor', 'tasks-vision', 'wasm', f));

// 3. The pose model.
let model = null;
const local = process.env.GAIT_TRACKER_MODEL;
if (local) {
  model = fs.readFileSync(local);
  if (!known(model)) throw new Error(local + ' is not one of the published copies of the pose model (sha256 ' + sha(model) + ').');
} else {
  for (const m of MODEL) {
    try {
      const r = await fetch(m.url, { redirect: 'follow' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      if (sha(buf) !== m.sha256) throw new Error('unexpected contents (sha256 ' + sha(buf) + ', ' + buf.length + ' bytes)');
      model = buf;
      console.log('pose model from ' + new URL(m.url).host);
      break;
    } catch (e) { console.log('could not use ' + m.url + ': ' + e.message); }
  }
  if (!model) throw new Error('The pose model could not be downloaded. Download it by hand and set GAIT_TRACKER_MODEL to the file.');
}
fs.mkdirSync(path.join(out, 'vendor', 'models'), { recursive: true });
fs.writeFileSync(path.join(out, 'vendor', 'models', 'pose_landmarker_full.task'), model);

// 4. Whose work this is.
fs.writeFileSync(path.join(out, 'vendor', 'NOTICE.txt'), [
  'Gait Tracker includes the following work by others.',
  '',
  'MediaPipe Tasks Vision ' + have + ' and the MediaPipe Pose Landmarker (full) model',
  'Copyright The MediaPipe Authors. Licensed under the Apache License, Version 2.0.',
  'https://www.apache.org/licenses/LICENSE-2.0',
  'https://github.com/google-ai-edge/mediapipe',
  '',
  'QR Code Generator for JavaScript, by Kazuhiko Arase. MIT License.',
  'https://github.com/kazuhikoarase/qrcode-generator',
  '',
  'The app itself runs on Electron (MIT License) and Chromium; their licences are in the',
  'LICENSE and LICENSES.chromium.html files that come with the app.',
  '',
].join('\n'));

const size = (dir) => fs.readdirSync(dir, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? size(path.join(dir, e.name)) : fs.statSync(path.join(dir, e.name)).size), 0);
console.log('app/ is ready: ' + (size(out) / 1048576).toFixed(1) + ' MB (page ' + (html.length / 1024).toFixed(0) + ' KB, MediaPipe ' + have + ', model ' + (model.length / 1048576).toFixed(1) + ' MB)');
