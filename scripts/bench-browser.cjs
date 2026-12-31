// Run with Electron, in a new temporary profile, against loopback only.
const { app, BrowserWindow } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
const { createBrowser } = require('../desktop/browser.cjs');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dayjob-nav-'));
app.setPath('userData', dir);
app.disableHardwareAcceleration();
let active = 0, peak = 0, hits = 0, images = 0;
const site = http.createServer(async (req, res) => {
  if (req.url === '/pixel') { images++; res.writeHead(204).end(); return; }
  if (!req.url.startsWith('/jobs/')) { res.writeHead(404).end(); return; }
  peak = Math.max(peak, ++active);
  hits++;
  await delay(120);
  const job = { '@type': 'JobPosting', title: 'Analyst ' + req.url, hiringOrganization: { name: 'Example' }, description: 'SQL and analytics '.repeat(50) };
  res.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' });
  res.end('<html><body><img src="/pixel"><script type="application/ld+json">' + JSON.stringify(job) + '</script></body></html>');
  active--;
});
app.whenReady().then(async () => {
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  const base = 'http://127.0.0.1:' + site.address().port + '/jobs/';
  const window = new BrowserWindow({ show: false });
  const browser = createBrowser({ window, appOrigin: 'http://127.0.0.1:1', settingsFile: path.join(dir, 'state.json'), copy: () => ({}) });
  const a = browser.show(base + 'main');
  const b = browser.show(base + 'main');
  await delay(1200);
  const doubleClick = { sameTab: a.id === b.id, hits, peak };
  const before = browser.state().tabs.length;
  hits = peak = images = 0;
  const items = [1,2,3,1,4,1,5,6,7,1,8,9].map(i => ({ url: base + i }));
  const { jobs } = await browser.agent('jobs', { items }, { by: 'assistant' });
  assert.deepEqual(jobs.map(j => j.asked), items.map(i => i.url));
  assert.ok(jobs.every(j => j.structured));
  assert.equal(browser.state().tabs.length, before);
  const traffic = browser.traffic?.();
  console.log(JSON.stringify({ doubleClick, results: jobs.length, hits, peak, images, main: traffic?.groups.mainFrame, navigation: browser.navigationStats?.() }));
  assert.equal(doubleClick.hits, 1);
  assert.equal(hits, 9);
  browser.dispose?.();
  app.exit(0);
}).catch(error => { console.error(error.message); app.exit(1); });
