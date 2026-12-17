// Takes the demo data the simulation is served from out of a running Dayjob that was started on demo data
// (scripts/seed-demo.mjs). Usage: node sim/tools/capture.mjs <lang> <http://127.0.0.1:port> [first.json] [extra paths file]
// first.json: an earlier recording ({ calls: [{ method, url, text }], bridge }) whose answers win (taken before any chat),
// or an earlier demo file (sim/demo/<lang>.json): same language = add what is missing, another language = keep its bridge only.
import fs from 'node:fs';
import path from 'node:path';
const [lang, base, firstFile, extraFile] = process.argv.slice(2);
const out = path.join(import.meta.dirname, '..', 'demo', `${lang}.json`);
const get = {};
let bridge = {};
if (firstFile) {
  const first = JSON.parse(fs.readFileSync(firstFile, 'utf8'));
  bridge = first.bridge || {};
  // An earlier demo file of the same language: only what is missing gets added. Of another language: only the bridge is kept.
  if (first.get && first.lang === lang) Object.assign(get, first.get);
  for (const call of first.calls || []) {
    if (call.method !== 'GET' || call.status !== 200) continue;
    const at = call.url.replace(/^https?:\/\/[^/]+/, '');
    if (!(at in get)) { try { get[at] = JSON.parse(call.text); } catch { /* not JSON */ } }
  }
}
const take = async at => {
  if (at in get) return get[at];
  const response = await fetch(base + at, { headers: { Accept: 'application/json' } });
  if (!response.ok) { console.log('skip', response.status, at); return null; }
  get[at] = await response.json();
  return get[at];
};
const month = new Date().toISOString().slice(0, 7);
const fixed = ['/api/bootstrap', '/api/status', '/api/sites', '/api/scoring/status', '/api/scoring/usage', '/api/usage/spend', '/api/assistant', '/api/assistant/runs',
  '/api/assistant/check', '/api/assistant/feedback', '/api/dashboard', '/api/goals', `/api/goals?month=${month}`, '/api/skills/top', '/api/applications', '/api/recommendations',
  '/api/runs?limit=10', '/api/schedules', '/api/cover-letters', '/api/transcripts', '/api/skills/model?resume=all', '/api/notifications?limit=60',
  '/api/postings?status=all&sort=posted&limit=500', '/api/skills?state=all&days=0&minScore=0'];
for (const at of fixed) await take(at);
if (extraFile && fs.existsSync(extraFile)) for (const at of fs.readFileSync(extraFile, 'utf8').split('\n').map(line => line.trim()).filter(Boolean)) await take(at);
for (const posting of get['/api/postings?status=all&sort=posted&limit=500']?.items || []) await take(`/api/postings/${encodeURIComponent(posting.id)}`);
for (const application of get['/api/applications'] || []) await take(`/api/applications/${encodeURIComponent(application.id)}`);
for (const group of get['/api/skills?state=all&days=0&minScore=0']?.groups || []) {
  for (const skill of group.skills || []) await take(`/api/skills/${encodeURIComponent(skill.id)}/postings?resume=${encodeURIComponent(group.id)}&state=all&days=0&minScore=0`);
}
for (const schedule of get['/api/schedules']?.schedules || get['/api/schedules']?.items || []) { await take(`/api/schedules/${encodeURIComponent(schedule.id)}`); await take(`/api/schedules/${encodeURIComponent(schedule.id)}/tries`); }

// Nothing of the machine it was taken on stays in the data.
const dataDir = String(get['/api/bootstrap'].dataFile || '').replace(/[\\/]dayjob\.sqlite$/, '');
const home = 'C:\\Users\\Jane\\AppData\\Roaming\\Dayjob\\data';
const scrub = value => {
  if (typeof value === 'string') {
    let text = value;
    if (dataDir) text = text.split(dataDir).join(home);
    text = text.replace(/\/tmp\/[^\s"']*\/Claude\/claude_desktop_config\.json/g, 'C:\\Users\\Jane\\AppData\\Roaming\\Claude\\claude_desktop_config.json')
      .replace(/\/root\/\.claude\.json/g, 'C:\\Users\\Jane\\.claude.json').replace(/127\.0\.0\.1:\d{4}/g, '127.0.0.1:4318');
    return text.startsWith(home) ? text.replace(/\//g, '\\') : text;
  }
  if (Array.isArray(value)) return value.map(scrub);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, scrub(item)]));
  return value;
};
const data = scrub({ lang, at: get['/api/bootstrap'].serverTime, get, bridge });
data.get['/api/bootstrap'].csrfToken = 'simulation';
// The installed Windows app carries its own JobSpy; the machine the data was taken on has none.
const ownJobspy = list => (list || []).map(({ reason, command, ...site }) => (site.engine === 'jobspy'
  ? { ...site, available: true, builtIn: true, using: 'builtin', detail: 'JobSpy' } : site));
data.get['/api/sites'] = ownJobspy(data.get['/api/sites']);
if (data.get['/api/bootstrap'].sites) data.get['/api/bootstrap'].sites = ownJobspy(data.get['/api/bootstrap'].sites);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, JSON.stringify(data));
console.log(out, Object.keys(data.get).length, 'answers', fs.statSync(out).size, 'bytes');
const left = JSON.stringify(data).match(/\/tmp\/[^"]{0,60}|\/root\/[^"]{0,40}|\/home\/[^"]{0,40}/g);
console.log('paths left:', left ? [...new Set(left)].slice(0, 10) : 'none');
