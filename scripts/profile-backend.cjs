// Run with Electron from a checkout with dist/ built. A new profile, renderer,
// backend and SQLite file for each invocation. Only aggregate measurements
// leave the fixture. No model, JobSpy, credentials, autostart or real web sites.
const { app, BrowserWindow, session, utilityProcess } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { backendClient } = require('../desktop/backend-client.cjs');
const { startBackend } = require('../desktop/backend-host.cjs');
const mode = process.argv[2] || 'utility';
const corpus = process.env.DAYJOB_BENCH_TEXT;
const count = Number(process.argv[3] || 1500);
const repeats = Number(process.argv[4] || 12);
assert.ok(['local', 'utility'].includes(mode));
assert.ok(Number.isInteger(count) && count >= 200 && count <= 20000);
assert.ok(Number.isInteger(repeats) && repeats >= 3 && repeats <= 100);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-bench-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-networking');
const env = { TMP: dir, TEMP: dir, USERPROFILE: dir, HOME: dir, APPDATA: dir, LOCALAPPDATA: dir,
  CLAUDE_CONFIG_DIR: dir, CODEX_HOME: dir, PATH: process.platform === 'win32' ? process.env.SystemRoot + '\\System32' : dir };
Object.assign(process.env, env);
for (const key of ['ANTHROPIC_API_KEY','OPENAI_API_KEY','CLAUDE_BIN','DAYJOB_JOBSPY_DIR','DAYJOB_MATCH_WORKER','DAYJOB_SKILLS_WORKER']) delete process.env[key];
const config = { dataDir: path.join(dir, 'synthetic'), distDir: path.join(__dirname, '..', 'dist'), startScheduler: false };
const desktop = { notify() {}, onSettings() {}, browser: { space: () => null, view: () => null } };
const ms = t => Math.round(t * 100) / 100;
const now = () => performance.now();
const output = { mode, count, repeats, memory: {}, operations: {} };
let backend, win;
function measure(label) {
  const metrics = app.getAppMetrics();
  const sum = key => metrics.reduce((n, p) => n + (p.memory[key] || 0), 0);
  output.memory[label] = {
    processes: metrics.length,
    privateMiB: ms(sum('privateBytes') / 1024),
    rssMiB: ms(sum('workingSetSize') / 1024),
    // Sum of per-process high-water marks, not a simultaneous RSS sample.
    sumPeakMiB: ms(sum('peakWorkingSetSize') / 1024),
    cpuMs: ms(metrics.reduce((n,p) => n + (p.cpu.cumulativeCPUUsage || 0), 0) * 1000),
  };
}
async function seed() {
  const texts = corpus && JSON.parse(fs.readFileSync(corpus, 'utf8'));
  if (texts) assert.equal(texts.length, count);
  const { openDatabase } = await import('../server/jobs/db.mjs');
  const { db } = openDatabase(config.dataDir);
  const put = db.prepare(`INSERT INTO postings(id,site,external_id,title,company,job_url,description,first_seen_at,last_seen_at,status)
    VALUES (?, 'manual', ?, ?, 'Example', 'https://example.invalid/jobs', ?, ?, ?, ?)`);
  const skills = ['SQL', 'TypeScript', 'data analysis', 'Excel', 'Kubernetes', 'Tableau', 'AWS', 'machine learning', 'Java', 'Python', 'React'];
  let state = 18309;
  const word = () => { state = Math.imul(state, 1664525) + 1013904223 >>> 0; return skills[state % skills.length]; };
  db.exec('BEGIN');
  for (let i = 0; i < count; i++) {
    let description = texts ? texts[i] : 'Listing ' + i + '. Minimum qualifications: 4 years of experience in ' + word() + '. Bachelor’s degree.\n';
    while (!texts && description.length < 5000) description += 'Required skills: ' + word() + ' and ' + word() + '. Write documentation and collaborate with engineering teams. Preferred: ' + word() + '.\n';
    const at = new Date(Date.UTC(2026, 10, 30) - i * 60000).toISOString();
    put.run('row-' + i, String(i), 'Analyst ' + i, texts ? description : description.slice(0,5000), at, at, i % 5 ? 'new' : 'saved');
  }
  db.exec("INSERT OR REPLACE INTO settings(key,value) VALUES ('app','{\"language\":\"en\",\"ai\":{\"scoreMode\":\"manual\"}}'); COMMIT");
  db.close();
}

async function main() {
  await app.whenReady();
  await seed();
  const started = now();
  win = new BrowserWindow({ show: false, width: 1440, height: 960,
    webPreferences: { nodeIntegration: false, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
  backend = mode === 'utility'
    ? await startBackend({ config, desktop, env: { ...env, SystemRoot: process.env.SystemRoot || '' }, fork: utilityProcess.fork, onExit: () => app.exit(3) })
    : backendClient(await (await import('../server/app.mjs')).createApp({ ...config, ...desktop, allowedOrigins: [] }));
  const origin = await backend.listen(0);
  output.readyMs = ms(now() - started);
  // Suppress external content. Keep the real client and renderer but start on
  // a list so /skills/top cannot pre-warm the cold report.
  session.defaultSession.webRequest.onBeforeRequest((d, next) => {
    next({ cancel: !(d.url.startsWith(origin + '/') || /^(data|blob):/.test(d.url)) });
  });
  await win.loadURL(origin + '/api/notifications');
  await win.webContents.executeJavaScript("sessionStorage.setItem('dayjob-view','feed')");
  await win.loadURL(origin);
  const until = now()+15000;
  while (!await win.webContents.executeJavaScript("!!document.querySelector('.main-view') && document.body.innerText.includes('Analyst ')")) {
    if (now() > until) throw new Error('The test feed was not visible.');
    await delay(20);
  }
  output.feedMs = ms(now() - started);
  await delay(300);
  measure('idle');
  async function get(route) {
    const res = await fetch(origin + '/api/' + route);
    assert.equal(res.status, 200);
    return res.json();
  }
  const results = {};
  async function run(name, route, times) {
    const values = [];
    for (let i = 0; i < times; i++) {
      const begin = now();
      const item = await get(route);
      values.push(ms(now() - begin));
      results[name] ??= item;
      assert.deepEqual(item, results[name]);
    }
    output.operations[name] = values;
  }
  // Record gaps of the main event loop, not a sample of worker time.
  const beats = [];
  let last = now();
  const sample = () => { const t = now(); beats.push(t - last); last = t; };
  // Use the independent renderer's clock. A timer on the main thread
  // cannot even issue a control request during a long synchronous read.
  await win.webContents.executeJavaScript(`window.__dayjobControl = new Promise(resolve => {
    setTimeout(async () => {
      const start = performance.now();
      const response = await fetch('/api/claude');
      await response.json();
      resolve({ status: response.status, ms: performance.now() - start });
    }, 60);
  }); true`);
  const pulse = setInterval(sample, 5);
  try {
    await run('cold', 'skills?resume=all', 1);
    sample();
  } finally { clearInterval(pulse); }
  output.maxGapMs = ms(Math.max(...beats));
  const control = await win.webContents.executeJavaScript('window.__dayjobControl');
  assert.equal(control.status, 200);
  output.controlMs = ms(control.ms);
  assert.equal(results.cold.groups[0].size, count);
  measure('cold');
  await run('repeat', 'skills?resume=all', repeats);
  assert.deepEqual(results.cold, results.repeat);
  measure('repeat');
  await run('top', 'skills/top', repeats);
  await run('list', 'postings?status=active&sort=posted&includeClosed=0&limit=200', repeats);
  assert.equal(results.list.items.length, 200);
  assert.equal(results.list.total, count);
  measure('warm');
  const { csrfToken } = await get('bootstrap');
  const edit = await fetch(origin + '/api/postings/row-1', { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': csrfToken },
    body: JSON.stringify({ status: 'saved' }) });
  assert.equal(edit.status, 200);
  await run('afterEdit', 'skills?resume=all', 1);
  assert.deepEqual(results.cold,results.afterEdit);
  const saved = await get('skills?resume=all&state=saved');
  assert.equal(saved.groups[0].size, Math.ceil(count / 5) + 1);
  await delay(800);
  measure('settled');
  output.checksums = Object.fromEntries(Object.entries({ ...results, saved }).map(([name, data]) =>
    [name, createHash('sha256').update(JSON.stringify(data)).digest('hex')]));
  win.destroy();
  await backend.close();
  console.log(JSON.stringify(output));
}
main().then(() => app.exit(0), async error => {
  console.error(error.stack);
  await backend?.close().catch(() => {});
  app.exit(1);
});
