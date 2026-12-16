// Builds the simulation: the real frontend (vite build, unchanged) plus the stand-ins of sim/src and the demo data
// of sim/demo, as a folder of static files that any web host can serve. Usage: node sim/build.mjs [out dir]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
const root = path.join(import.meta.dirname, '..');
const out = path.resolve(process.argv[2] || path.join(root, 'sim', 'out'));
const app = path.join(out, '.app');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
execFileSync(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'build', '--base=./', `--outDir=${app}`, '--emptyOutDir', '--logLevel=warn'], { cwd: root, stdio: 'inherit' });
fs.cpSync(path.join(app, 'assets'), path.join(out, 'assets'), { recursive: true });
for (const file of ['theme-init.js', 'favicon.svg']) fs.copyFileSync(path.join(app, file), path.join(out, file));
const page = fs.readFileSync(path.join(app, 'index.html'), 'utf8');
fs.rmSync(app, { recursive: true });
fs.mkdirSync(path.join(out, 'sim'));
for (const file of ['boot.js', 'pages.js', 'chat.js', 'tour.js', 'tour-meta.js']) fs.copyFileSync(path.join(root, 'sim', 'src', file), path.join(out, 'sim', file));

// A job in the demo data gets a careers page of its own to apply on, the way a posting on a job board leads to the
// company's site.
const slug = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const withApplyUrl = posting => { if (posting && posting.id && posting.company && !posting.applyUrl) posting.applyUrl = `https://${slug(posting.company)}.example/careers/${slug(posting.title)}`; };
for (const lang of ['zh', 'en']) {
  const file = path.join(root, 'sim', 'demo', `${lang}.json`);
  if (!fs.existsSync(file)) continue;
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const [at, value] of Object.entries(data.get)) {
    if (/^\/api\/postings\?/.test(at)) value.items.forEach(withApplyUrl);
    else if (/^\/api\/postings\/[^/]+$/.test(at)) withApplyUrl(value);
  }
  fs.writeFileSync(path.join(out, 'sim', `data-${lang}.js`), `window.__SIM_DATA=${JSON.stringify(data).replace(/</g, '\\u003c')};`);
  const scripts = ['tour-meta.js', `data-${lang}.js`, 'chat.js', 'pages.js', 'boot.js'].map(name => `<script src="./sim/${name}"></script>`).join('\n    ');
  fs.writeFileSync(path.join(out, `app-${lang}.html`), page
    .replace('<script src="./theme-init.js"></script>', `${scripts}\n    <script src="./theme-init.js"></script>`)
    .replace(/ crossorigin/g, '')
    .replace('</body>', '<script src="./sim/tour.js"></script></body>'));
}
// The page around the window uses the app's own fonts, from the files that are there anyway.
const css = fs.readdirSync(path.join(out, 'assets')).filter(name => name.endsWith('.css')).map(name => fs.readFileSync(path.join(out, 'assets', name), 'utf8')).join('\n');
const fonts = (css.match(/@font-face\{[^}]*\}/g) || [])
  .filter(rule => /nunito-latin-wght|lxgw-975-yuan-sc-(500|700)/.test(rule))
  .map(rule => rule.replace(/url\(\.\//g, 'url(./assets/').replace(/font-display:\w+/, 'font-display:swap'));
fs.writeFileSync(path.join(out, 'index.html'), fs.readFileSync(path.join(root, 'sim', 'src', 'index.html'), 'utf8').replace('/*FONTS*/', fonts.join('\n')));
const size = dir => fs.readdirSync(dir, { withFileTypes: true }).reduce((sum, entry) => sum + (entry.isDirectory() ? size(path.join(dir, entry.name)) : fs.statSync(path.join(dir, entry.name)).size), 0);
console.log(out, `${(size(out) / 1048576).toFixed(1)} MB`);
