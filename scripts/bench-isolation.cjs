// Compare the two desktop backend modes on the same cold, local report.
// Each iteration waits for exit before handing the synthetic database back.
const { app, utilityProcess } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const { startBackend } = require('../desktop/backend-host.cjs');
const { backendClient } = require('../desktop/backend-client.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dayjob-compare-'));
app.setPath('userData', dir);
const config = { dataDir: path.join(dir, 'test'), distDir: dir, startScheduler: false };
const env = { TEMP: dir, TMP: dir, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir,
  SystemRoot: process.env.SystemRoot, PATH: process.platform === 'win32' ? process.env.SystemRoot + '\\System32' : dir };
const desktop = { notify() {}, onSettings() {}, browser: { space: () => null, view: () => null } };
let backend;
app.whenReady().then(async () => {
  const { openDatabase } = await import('../server/jobs/db.mjs');
  const { db } = openDatabase(config.dataDir);
  const add = db.prepare(`INSERT INTO postings (id,site,external_id,title,job_url,description,first_seen_at,last_seen_at)
    VALUES (?,'manual',?,'QA','https://example.invalid',?,'2026-12-01','2026-12-01')`);
  db.exec('BEGIN');
  for (let i = 0; i < 1500; i++) {
    const text = ('Example ' + i + '. ' + 'Required skills: Python SQL React. Preferred: machine learning. '.repeat(100)).slice(0, 5000);
    add.run(String(i), String(i), text);
  }
  db.exec('COMMIT');
  db.close();
  const { createApp } = await import('../server/app.mjs');
  const rows = [];
  let expected;
  for (let round = 0; round < 5; round++) {
    for (const mode of (round % 2 ? ['utility','local'] : ['local','utility'])) {
      const start = performance.now();
      backend = mode === 'local'
        ? backendClient(await createApp({ ...config, ...desktop, allowedOrigins: [] }))
        : await startBackend({ config, desktop, env, fork: utilityProcess.fork, onExit: () => app.exit(2) });
      const origin = await backend.listen(0);
      const ready = performance.now();
      // One delayed 10ms heartbeat per stall. Maxima are reported per
      // round; a handful of cold operations are not meaningful p95 data.
      let tick = ready, worst = 0;
      const sample = () => {
        const t = performance.now();
        worst = Math.max(worst, t - tick - 10);
        tick = t;
      };
      const timer = setInterval(sample, 10);
      try {
        const response = await fetch(origin + '/api/skills?resume=all');
        assert.equal(response.status, 200);
        const report = await response.json();
        const end = performance.now();
        sample();
        expected ??= report;
        assert.deepEqual(report, expected);
        assert.equal(report.groups[0].size, 1500);
        const calls = [];
        for (let i = 0; i < 10; i++) {
          const t = performance.now();
          const res = await fetch(origin + '/api/postings?limit=10');
          assert.equal((await res.json()).items.length, 10);
          calls.push(Math.round((performance.now() - t) * 10) / 10);
        }
        const other = app.getAppMetrics().find(p => p.name === 'Dayjob backend');
        rows.push({ mode, ready: Math.round(ready - start), report: Math.round(end - ready), stall: Math.round(worst),
          extraMiB: other ? Math.round(other.memory.workingSetSize / 1024) : null, calls });
      } finally { clearInterval(timer); await backend.close(); backend = null; }
      await delay(50);
    }
  }
  const percentile = (list, p) => list.sort((a,b) => a-b)[Math.ceil(p * list.length) - 1];
  for (const mode of ['local','utility']) {
    const subset = rows.filter(row => row.mode === mode);
    const median = key => percentile(subset.map(item => item[key]), 0.5);
    console.log(JSON.stringify({ mode, readyMs: median('ready'), reportMs: median('report'),
      worstStalls: subset.map(item => item.stall), medianStallMs: median('stall'), extraMiB: median('extraMiB'),
      listP95Ms: percentile(subset.flatMap(item => item.calls), 0.95) }));
  }
  app.exit(0);
}).catch(async error => { console.error(error.message); await backend?.close().catch(() => {}); app.exit(1); });
