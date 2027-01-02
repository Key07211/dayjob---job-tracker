// Cloud-only Chromium check. Every URL in both partitions is served from fixtures.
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
const output = join(__dirname, '..', 'test-results');
mkdirSync(output, { recursive: true });
const report = join(output, 'boards-fixture.log');
writeFileSync(report, 'Browser source fixtures\n');
function record(text) { appendFileSync(report, text + '\n'); console.log(text); }
const fixture = name => readFileSync(join(__dirname, '..', 'tests', 'fixtures', name + '.html'), 'utf8');

async function check() {
  await app.whenReady();
  const { openDatabase } = await import('../server/jobs/db.mjs');
  const { createRepository } = await import('../server/jobs/repository.mjs');
  const { createSearchRunner } = await import('../server/jobs/search-runner.mjs');
  const { createBrowserSearch } = await import('../server/jobs/scrapers/browser-search.mjs');
  const { createScheduler } = await import('../server/jobs/scheduler.mjs');
  const { createBrowser } = require('../desktop/browser.cjs');
  const { BOARD_PARTITION } = require('../desktop/board-search.cjs');
  const network = session.fromPartition(BOARD_PARTITION);
  const ordinary = session.fromPartition('persist:dayjob-browser');
  assert.notEqual(network, ordinary);
  const visits = [], outside = [];
  const html = body => new Response(body, { headers: { 'content-type': 'text/html; charset=utf-8' } });
  const routes = {
    '/search': 'google-jobs', '/jobs/2': 'zip-detail',
    '/jobs-search': 'zip-jobs', '/jobs/example/1': 'zip-detail',
    '/Job/jobs.htm': 'glassdoor-jobs', '/job-listing/analyst': 'glassdoor-detail',
  };
  let checked = '', googlePage;
  const workers = new Set();
  for (const scheme of ['http', 'https']) {
    ordinary.protocol.handle(scheme, request => {
      outside.push(request.url);
      return html('<h1>Example application</h1>');
    });
    network.protocol.handle(scheme, request => {
      const url = new URL(request.url);
      const name = routes[url.pathname];
      if (!name) return html('');
      visits.push(url.pathname);
      agents.add(request.headers.get('user-agent') || network.getUserAgent());
      if (name === 'google-jobs' && googlePage) return html(googlePage);
      return html(fixture(checked === name ? 'board-check' : name));
    });
  }
  await ordinary.cookies.set({ url: 'https://www.google.com/', name: 'example', value: 'signed-in' });
  assert.deepEqual(await network.cookies.get({ name: 'example' }), []);
  const agents = new Set();

  const win = new BrowserWindow({ show: false, focusable: false, opacity: 0, skipTaskbar: true, width: 1100, height: 800 });
  const browser = createBrowser({ window: win, appOrigin: 'http://127.0.0.1:4318', settingsFile: join(root, 'browser.json'),
    copy: () => ({}), hidePopups: true });
  browser.setBounds({ x: 0, y: 0, width: 1050, height: 760 });
  browser.setAutoTrack(false);
  const { db } = openDatabase(root);
  const searchTabs = () => webContents.getAllWebContents().filter(tab => tab.session === network);
  try {
    const repo = createRepository(db);
    const browserSearch = createBrowserSearch({ async run(action, input, ctx) {
      const result = await browser.agent(action, input, ctx);
      if (!input.finish && !input.probe) {
        for (const page of searchTabs()) workers.add(page.id);
        if (input.detail && !input.resume) {
          const prefix = { google: 'go-', glassdoor: 'gd-', zip_recruiter: 'zr-' }[input.site];
          assert.ok(repo.getPosting(prefix + input.detail.externalId), 'card saved before detail returns');
        }
      }
      return result;
    } }, root);
    const runner = createSearchRunner({ repo, browserSearch, http: {
      request: () => { throw new Error('Unexpected server-side request'); },
    } });
    const scheduler = createScheduler({ repo, runner, notify() {} });
    repo.updateSettings({ ai: { scoreMode: 'manual' } });
    const sites = ['google', 'zip_recruiter', 'glassdoor'];
    const search = repo.saveSearch({ name: 'Example', keywords: 'analyst', location: 'Boston', sites, resultsWanted: 1 });
    const { page: front } = await browser.agent('open', { url: 'https://example.invalid/front' }, { by: 'assistant' });
    const applying = { by: 'assistant', run: { key: 'example', own: true, job: 'Example' } };
    const application = await browser.agent('open', { url: 'https://example.invalid/apply' }, applying);
    const before = browser.state().tabs.map(tab => [tab.id, tab.url]);
    assert.ok(before.some(([id]) => id === application.page.id));
    // The assistant's own pages may bring the window up; a search reads with Dayjob in the tray and leaves it there.
    win.hide();
    const { run } = await runner.run();
    assert.equal(win.isVisible(), false);
    record(JSON.stringify(run.detail));
    assert.deepEqual(run.detail.map(row => [row.engine, row.status, row.found]), sites.map(() => ['browser', 'ok', 1]));
    for (const agent of agents) assert.doesNotMatch(agent, /Electron|Dayjob/i, 'sites that turn Electron away see the same browser as everywhere in Dayjob');
    assert.equal(workers.size, 1, 'same webContents throughout all three lists and details');
    assert.match(repo.getPosting('go-job-001').description, /Forecast demand/);
    assert.match(repo.getPosting('zr-zip-001').description, /Track shipments/);
    assert.match(repo.getPosting('gd-123').description, /Plan experiments/);
    assert.equal(repo.getPosting('gd-123').salary.max, 130000);
    assert.deepEqual(browser.state().tabs.map(tab => [tab.id, tab.url]), before);
    assert.equal(browser.state().activeId, front.id);
    assert.equal(browser.space().open, before.length);
    assert.ok(outside.every(url => new URL(url).hostname === 'example.invalid'));

    checked = 'google-jobs';
    const from = visits.length;
    const blocked = await runner.run();
    assert.deepEqual(blocked.run.detail.map(row => row.status), ['waiting', 'ok', 'ok']);
    assert.equal(browser.state().activeId, front.id);
    const id = runner.sources.state('google').tabId;
    assert.equal(typeof id, 'number');
    assert.equal(browser.command('switch', id).id, id);
    const challenge = searchTabs().find(tab => tab.getURL().startsWith('https://www.google.com/search'));
    assert.ok(challenge);
    assert.notEqual(challenge.getTitle(), 'clicked');
    assert.equal(await scheduler.retry(), undefined);
    assert.notEqual(challenge.getTitle(), 'clicked');
    assert.equal(browser.keptNow().tabs.some(tab => tab.url.includes('google.com/search')), false);
    checked = '';
    // Replace the page as if the person had finished. No button is pressed by the reader.
    await challenge.executeJavaScript('document.body.innerHTML=' + JSON.stringify(fixture('google-jobs')));
    const resumed = await scheduler.retry();
    assert.deepEqual(resumed.run.detail.map(row => [row.site, row.status, row.known]), [['google', 'ok', 1]]);
    assert.deepEqual(visits.slice(from), ['/search', '/jobs-search', '/Job/jobs.htm']);
    assert.equal(browser.state().activeId, front.id);
    assert.equal(browser.space().open, before.length);

    // A new job encounters a check only on its own page.
    checked = 'zip-detail';
    repo.saveSearch({ ...search, resultsWanted: 2 }, search.id);
    const detail = await runner.run();
    assert.equal(detail.run.detail[0].status, 'waiting');
    assert.equal(detail.run.detail[0].new, 1);
    assert.equal(repo.getPosting('go-job-002').description, null);
    assert.equal(detail.run.detail[2].status, 'ok');
    const page = searchTabs().find(tab => tab.getURL().endsWith('/jobs/2'));
    assert.ok(page);
    assert.notEqual(page.getTitle(), 'clicked');
    await page.executeJavaScript('document.body.innerHTML=' + JSON.stringify(fixture('zip-detail')));
    assert.equal((await scheduler.retry()).run.detail.length, 1);
    assert.match(repo.getPosting('go-job-002').description, /Track shipments/);
    checked = '';

    const one = { only: { google: [{ id: search.id, asked: 1 }] } };
    googlePage = '<p>Example change</p><iframe src="/captcha/widget"></iframe>';
    const unreadable = await runner.run(one);
    assert.equal(unreadable.run.detail[0].status, 'unavailable');
    assert.match(readFileSync(join(root, 'search-pages', 'google.html'), 'utf8'), /Example change/);
    googlePage = '<p>No jobs found</p><iframe src="/captcha/widget"></iframe>';
    const empty = await runner.run(one);
    assert.deepEqual(empty.run.detail.map(row => [row.status, row.found]), [['ok', 0]]);
    googlePage = null;

    const limits = browser.setLimits({ tabs: before.length });
    const full = await runner.run();
    assert.deepEqual(full.run.detail.map(row => row.status), sites.map(() => 'deferred'));
    browser.setLimits({ tabs: before.length + 1 });
    // An application gets the last slot immediately, even during navigation.
    const began = Promise.withResolvers();
    const created = (_event, contents) => {
      if (contents.session === network) began.resolve(contents);
    };
    app.on('web-contents-created', created);
    const running = runner.run();
    const worker = await began.promise;
    app.off('web-contents-created', created);
    const another = { by: 'assistant', run: { key: 'another', own: true, job: 'Example two' } };
    await browser.agent('open', { url: 'https://example.invalid/another' }, another);
    assert.equal((await running).run.detail[0].status, 'deferred');
    assert.ok(worker.isDestroyed());
    assert.equal(browser.state().activeId, front.id);
    browser.setLimits(limits);
    const stop = new AbortController();
    const starting = Promise.withResolvers();
    app.once('web-contents-created', () => starting.resolve());
    const stopping = runner.run({ signal: stop.signal });
    await starting.promise;
    stop.abort();
    assert.equal((await stopping).run.cancelled, true);
    assert.equal(browser.space().open, before.length + 1);
    record('PASS isolated browser, three sources, checks, continuation, room and stop');
  } finally {
    browser.dispose();
    win.destroy();
    db.close();
  }
}
app.on('window-all-closed', () => {});
check().then(() => app.exit(0), error => { record(error.stack); app.exit(1); });
