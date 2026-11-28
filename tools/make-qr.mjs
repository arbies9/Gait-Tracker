// Shrink the QR code library into src/vendor-qr.js (run once; the result is checked in beside the source).
import { createRequire } from 'node:module';
import fs from 'node:fs';
const require = createRequire('/opt/npm-tools/node_modules/');
const esbuild = require('esbuild');
const src = fs.readFileSync('/home/claude/gait/vendor/node_modules/qrcode-generator/dist/qrcode.js', 'utf8');
// Keep only the generator itself; the module-loader tail is not needed inside the app.
const cut = src.indexOf('(function (factory) {');
const body = src.slice(0, cut > 0 ? cut : undefined);
const out = await esbuild.transform(body, { minify: true, target: 'es2017' });
const head = '/* QR Code Generator for JavaScript. Copyright (c) 2009 Kazuhiko Arase. http://www.d-project.com/\n' +
  '   Licensed under the MIT license: http://www.opensource.org/licenses/mit-license.php\n' +
  '   The word "QR Code" is a registered trademark of DENSO WAVE INCORPORATED. Minified, otherwise unchanged. */\n';
fs.writeFileSync('/home/claude/gait/src/vendor-qr.js', head + out.code);
console.log('src/vendor-qr.js', (head.length + out.code.length) + ' bytes');
