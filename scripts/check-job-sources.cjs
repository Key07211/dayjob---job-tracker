// Without --live every request is answered from a local fixture. Both modes use
// a fresh profile and database, no assistant, scheduler, scoring or Python.
const { app, BrowserWindow, session, webContents } = require('electron');
const assert = require('node:assert/strict');
const { mkdtempSync, readFileSync, writeFileSync, appendFileSync, mkdirSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
require('../desktop/smoke/quiet.cjs')(app);
const root = mkdtempSync(join(tmpdir(), 'dayjob-boards-'));
app.setPath('userData', root);
app.setPath('sessionData', root);
app.commandLine.appendSwitch('disable-background-networking');
const live = process.argv.includes('--live');
const output = join(__dirname, '..', 'test-results');
mkdirSync(output, { recursive: true });
const report = join(output, live ? 'boards-live.log' : 'boards-fixture.log');
writeFileSync(report, 'Profile: ' + root + '\n');
function record(text) { appendFileSync(report, text + '\n'); console.log(text); }
const fixture = name => readFileSync(join(__dirname, '..', 'tests', 'fixtures', name + '.html'), 'utf8');

async function check() {
  await app.whenReady();
  const { openDatabase } = await import('../server/jobs/db.mjs');
  const { createRepository } = await import('../server/jobs/repository.mjs');
  const { createSearchRunner } = await import('../server/jobs/search-runner.mjs');
  const { createBrowserSearch } = await import('../server/jobs/scrapers/browser-search.mjs');
  const { createSourceState } = await import('../server/jobs/source-state.mjs');
  const { createBrowser } = require('../desktop/browser.cjs');
  const network = session.fromPartition('persist:dayjob-browser');
  const visits = [];
  let challenge = false;
  if (!live) for (const scheme of ['http', 'https']) network.protocol.handle(scheme, request => {
    const url = new URL(request.url);
    if (!['/search', '/jobs-search'].includes(url.pathname)) return new Response('', { status: 404 });
    visits.push(url.pathname);
    const name = url.pathname === '/search' ? (challenge ? 'board-check' : 'google-jobs') : 'zip-jobs';
    return new Response(fixture(name), { headers: { 'content-type': 'text/html; charset=utf-8' } });
  });
  const win = new BrowserWindow({ show: false, focusable: false, opacity: 0, skipTaskbar: true, width: 1100, height: 800 });
  const browser = createBrowser({ window: win, appOrigin: 'http://127.0.0.1:4318', settingsFile: join(root, 'browser.json'),
    copy: () => ({}), hidePopups: true });
  browser.setBounds({ x: 0, y: 0, width: 1050, height: 760 });
  browser.setAutoTrack(false);
  const { db } = openDatabase(root);
  try {
    const repo = createRepository(db);
    const sources = createSourceState({ repo });
    const browserSearch = createBrowserSearch({ run: (action, input, ctx) => browser.agent(action, input, ctx) });
    const runner = createSearchRunner({ repo, sources, browserSearch, http: {
      request: () => { throw new Error('Unexpected server-side request'); },
    } });
    const search = repo.saveSearch({ name: 'Browser check', keywords: 'data analyst', location: 'New York, NY',
      sites: ['google', 'zip_recruiter'], resultsWanted: live ? 5 : 1 });
    const { run } = await runner.run();
    record(JSON.stringify({ directory: root, detail: run.detail }, null, 2));
    if (!live) {
      assert.deepEqual(run.detail.map(row => [row.engine, row.status, row.found]), [['browser', 'ok', 1], ['browser', 'ok', 1]]);
      challenge = true;
      const only = { google: [search.id] };
      const blocked = await runner.run({ only });
      assert.equal(blocked.run.detail[0].status, 'waiting');
      const id = sources.state('google').tabId;
      const tab = webContents.getAllWebContents().find(page => page.getURL().startsWith('https://www.google.com/search'));
      assert.ok(tab);
      assert.notEqual(tab.getTitle(), 'clicked');
      assert.equal(await browserSearch.ready('google', search, id), false);
      // Stand in for the user completing the check, with no navigation or button press.
      await tab.executeJavaScript('document.body.innerHTML=' + JSON.stringify(fixture('google-jobs')));
      assert.equal(await browserSearch.ready('google', search, id), true);
      assert.equal((await runner.run({ only })).run.detail[0].status, 'ok');
      assert.deepEqual(visits, ['/search', '/jobs-search', '/search']);
      assert.equal(win.isVisible(), false);
      record('PASS both boards, challenge and resume from fixtures');
    }
  } finally {
    browser.dispose();
    win.destroy();
    db.close();
  }
}
app.on('window-all-closed', () => {});
check().then(() => app.exit(0), error => { record(error.stack); app.exit(1); });
