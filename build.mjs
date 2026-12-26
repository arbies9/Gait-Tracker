// Assemble the single-file app: node build.mjs  ->  dist/gait-tracker.html, and the same page as index.html
// (the name a web host such as GitHub Pages serves by default).
import fs from 'node:fs';
const read = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');
const safe = (js) => js.replace(/<\/script/gi, '<\\/script');
let html = read('./src/template.html');
const parts = {
  '/*__CSS__*/': read('./src/styles.css'),
  '/*__ENGINE__*/': safe([read('./src/engine.js'), read('./src/engine-stairs.js'), read('./src/engine-cycle.js')].join('\n')),
  '/*__SYNTH__*/': safe([read('./src/synth.js'), read('./src/synth-stairs.js'), read('./src/synth-cycle.js')].join('\n')),
  '/*__APP__*/': safe([read('./src/vendor-qr.js'), read('./src/app-a.js'), read('./src/app-b.js'), read('./src/wire.js'), read('./src/link.js'), read('./src/progress.js'), read('./src/xlsx.js'), read('./src/export.js'), read('./src/calib.js'), read('./src/app-c.js')].join('\n')),
};
for (const [mark, text] of Object.entries(parts)) {
  if (!html.includes(mark)) throw new Error('missing placeholder ' + mark);
  html = html.split(mark).join(text);
}
fs.mkdirSync(new URL('./dist/', import.meta.url), { recursive: true });
fs.writeFileSync(new URL('./dist/gait-tracker.html', import.meta.url), html);
fs.writeFileSync(new URL('./index.html', import.meta.url), html);
console.log('dist/gait-tracker.html', (html.length / 1024).toFixed(0) + ' KB');
