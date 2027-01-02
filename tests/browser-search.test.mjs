import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parse } from 'node-html-parser';
import { boardUrl, readBoard, createBoardSearch, BOARD_PARTITION } from '../desktop/board-search.cjs';
import { createBrowserSearch, DESKTOP_ONLY } from '../server/jobs/scrapers/browser-search.mjs';
import { createSearchRunner } from '../server/jobs/search-runner.mjs';
import { createScheduler } from '../server/jobs/scheduler.mjs';
import { createApp } from '../server/app.mjs';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { fixture, memoryRepo } from './helpers.mjs';

const sites = ['google', 'zip_recruiter', 'glassdoor'];
const sample = { name: 'Example', keywords: 'analyst', location: 'Boston', resultsWanted: 1, sites };
const check = fixture('board-check.html');
const empty = '<p>No matching jobs found</p>';
const description = '<section class="HBvzbc">Forecast demand for Example Works.</section>';
const directory = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-boards-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

function harness(t, dataDir) {
  const pages = { google: fixture('google-jobs.html'), zip_recruiter: fixture('zip-jobs.html'), glassdoor: fixture('glassdoor-jobs.html') };
  const details = { google: description, zip_recruiter: fixture('zip-detail.html'), glassdoor: fixture('glassdoor-detail.html') };
  const tabs = new Set(), opened = [], loaded = [], scored = [];
  const controls = { full: false, pause() {} };
  const action = createBoardSearch({
    open() {
      if (controls.full) return null;
      const tab = { id: opened.length + 1 };
      tabs.add(tab);
      opened.push(tab);
      return tab;
    },
    load(tab, url) {
      assert.equal(tab.waiting, undefined);
      tab.url = url;
      loaded.push(url);
      return controls.load?.(tab, url);
    },
    read(tab, { site, resultsWanted, detail }) {
      const html = detail ? details[site] : pages[site];
      return readBoard(parse(html), tab.url, site, resultsWanted, detail);
    },
    close(tab) { tabs.delete(tab); action.closed(tab); },
    park(tab) { tab.waiting = true; },
    reclaim(tab) { delete tab.waiting; return true; },
    pause: signal => controls.pause(signal),
  });
  const browser = { run(name, input, ctx) { assert.equal(name, 'boardSearch'); return action(input, ctx); } };
  const browserSearch = createBrowserSearch(browser, dataDir);
  const { repo, db } = memoryRepo();
  t.after(() => db.close());
  const runner = createSearchRunner({ repo, browserSearch, http: {} });
  const scheduler = createScheduler({ repo, runner, notify() {}, tracker: { run() {} },
    scorer: { scoreBatch(ids) { scored.push(...ids); return { scored: ids.length, results: [] }; } } });
  return { pages, details, tabs, opened, loaded, controls, action, browser, browserSearch, repo, runner, scheduler, scored };
}

test('one isolated worker reads all boards and fills new cards before closing, without visiting known jobs', async t => {
  assert.notEqual(BOARD_PARTITION, 'persist:dayjob-browser');
  const { repo, runner, opened, tabs, loaded, controls } = harness(t);
  repo.saveSearch(sample);
  const saved = [];
  controls.load = (_tab, url) => {
    if (url.includes('htidocid=')) saved.push(repo.getPosting('go-job-001')?.description);
  };
  const { run, newIds } = await runner.run();
  assert.deepEqual(run.detail.map(row => [row.engine, row.site, row.status, row.requests, row.raw, row.new]),
    sites.map(site => ['browser', site, 'ok', 2, 1, 1]));
  assert.deepEqual(saved, [null]);
  assert.deepEqual(newIds, ['go-job-001', 'zr-zip-001', 'gd-123']);
  const [google, zip, glass] = newIds.map(id => repo.getPosting(id));
  assert.match(google.description, /Forecast demand/);
  assert.match(google.jobUrl, /htidocid=job-001/);
  assert.equal(google.company, 'Example Works');
  assert.equal(zip.jobUrl, 'https://www.ziprecruiter.com/jobs/example/1');
  assert.equal(zip.isRemote, true);
  assert.match(zip.description, /Track shipments/);
  assert.equal(zip.salary.interval, 'hourly');
  assert.equal(zip.companyUrl, 'https://example.invalid/logistics');
  assert.equal(zip.datePosted, '2026-10-20');
  assert.equal(glass.description, 'Plan experiments at Example Research.');
  assert.equal(glass.companyUrl, 'https://example.invalid/research');
  assert.equal(glass.applyUrl, 'https://example.invalid/apply/123');
  assert.equal(glass.datePosted, '2026-10-19');
  assert.deepEqual(glass.salary, { min: 100000, max: 130000, interval: 'yearly', currency: 'USD', source: 'board' });
  assert.equal(opened.length, 1);
  assert.equal(tabs.size, 0);
  assert.equal(loaded.length, 6);
  const again = await runner.run();
  assert.deepEqual(again.run.detail.map(row => row.known), [1, 1, 1]);
  assert.equal(loaded.length, 9);
  assert.equal(tabs.size, 0);
});

test('readable jobs win over challenge text, URL and widgets, including ItemList and malformed JSON-LD', () => {
  const url = 'https://www.glassdoor.com/challenge/';
  const html = '<p>Verify you are human</p><iframe src="/captcha"></iframe>';
  const jobs = { '@type': 'ItemList', itemListElement: [null, { item: { '@type': 'JobPosting', title: 'Bad', url: 'http://[' } },
    { item: { '@type': 'JobPosting', title: 'Engineer', url: '/job-listing/1?jl=66', hiringOrganization: { name: 'Example' } } }] };
  const script = '<script type="application/ld+json">';
  const result = readBoard(parse(html + script + '{</script>' + script + JSON.stringify(jobs) + '</script>'), url, 'glassdoor', 1);
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].externalId, '66');
  assert.equal(readBoard(parse(html + fixture('google-jobs.html')), url, 'google', 2).cards.length, 2);
  assert.equal(readBoard(parse(html + description), url, 'google', 2, {}).detail.description, 'Forecast demand for Example Works.');
});

test('a check waits, the other sites finish, and a tick resumes only the checked searches in the same tab', async t => {
  const { repo, runner, scheduler, pages, loaded, tabs, opened } = harness(t);
  pages.google = check;
  repo.saveSearch(sample);
  repo.saveSearch({ ...sample, name: 'Second', keywords: 'data', sites: ['google'] });
  const { run } = await scheduler.runNow();
  assert.deepEqual(run.detail.map(row => row.status), ['waiting', 'ok', 'ok', 'deferred']);
  assert.equal(run.detail[0].tabId, 1);
  assert.deepEqual(runner.sources.state('google'), { status: 'waiting', tabId: 1, reason: null,
    retryAt: null, leftSearches: 2, leftDetails: 0, lastSuccessAt: null });
  assert.equal(tabs.size, 1);
  assert.equal(loaded.length, 5);
  await scheduler.retry();
  assert.equal(repo.listRuns(10).length, 1);
  assert.equal(loaded.length, 5);
  pages.google = fixture('google-jobs.html');
  const retry = await scheduler.retry();
  assert.deepEqual(retry.run.detail.map(row => [row.site, row.status]), [['google', 'ok'], ['google', 'ok']]);
  assert.equal(loaded.length, 7);
  assert.equal(opened.length, 2);
  assert.equal(tabs.size, 0);
  assert.equal(runner.sources.state('google').status, 'ok');
  assert.equal(scheduler.retry(), undefined);
});

test('a detail challenge keeps both cards, stops only its site and resumes only its unfinished pages', async t => {
  const { repo, runner, scheduler, details, tabs, loaded } = harness(t);
  details.google = check;
  repo.saveSearch({ ...sample, resultsWanted: 2 });
  const { run } = await scheduler.runNow();
  assert.deepEqual(run.detail.map(row => [row.status, row.new]), [['waiting', 2], ['ok', 1], ['ok', 1]]);
  assert.equal(runner.sources.state('google').leftDetails, 2);
  assert.equal(repo.getPosting('go-job-002').title, 'Business Analyst');
  assert.equal(repo.getPosting('go-job-001').description, null);
  assert.equal(tabs.size, 1);
  details.google = description;
  const retry = await scheduler.retry();
  assert.equal(retry.run.newCount, 0);
  assert.equal(retry.run.detail.length, 1);
  assert.equal(loaded.length, 7);
  for (const id of ['go-job-001', 'go-job-002']) assert.match(repo.getPosting(id).description, /Forecast/);
  assert.equal(tabs.size, 0);
});

test('only unknown pages are saved locally, separate per site, overwritten, and distinct from ok zero', async t => {
  const dir = directory(t);
  const { repo, runner, pages } = harness(t, dir);
  const read = site => fs.readFileSync(path.join(dir, 'search-pages', site + '.html'), 'utf8');
  const widget = '<iframe src="/captcha"></iframe><div class="g-recaptcha"></div><input type="password">';
  repo.saveSearch(sample);
  pages.google = widget + '<h1>Example layout</h1>';
  pages.glassdoor = '<main>New layout</main>';
  pages.zip_recruiter = widget + empty;
  const { run } = await runner.run();
  assert.deepEqual(run.detail.map(row => [row.status, row.found]), [['unavailable', 0], ['ok', 0], ['unavailable', 0]]);
  assert.equal(run.status, 'partial');
  assert.equal(JSON.stringify(run).includes('Example layout'), false);
  assert.equal(runner.sources.state('google').reason, run.detail[0].reason);
  assert.equal(runner.sources.state('google').status, 'unavailable');
  assert.equal(runner.sources.state('zip_recruiter').status, 'ok');
  assert.ok(runner.sources.state('zip_recruiter').lastSuccessAt);
  assert.match(read('google'), /Example layout/);
  pages.google = '<h1>Replaced</h1>';
  pages.glassdoor = empty;
  await runner.run();
  assert.equal(read('google'), pages.google);
  assert.equal(read('glassdoor'), '<main>New layout</main>');
  assert.equal(fs.readdirSync(path.join(dir, 'search-pages')).length, 2);
  pages.google = empty;
  assert.equal((await runner.run()).run.status, 'succeeded');
  assert.equal(runner.sources.state('google').reason, null);
});

test('address and visible page-sized challenges count, an embedded or hidden frame alone does not', () => {
  const url = boardUrl({ ...sample, site: 'google' });
  const frame = parse('<iframe src="/captcha"></iframe>');
  assert.equal(readBoard(frame, 'https://www.google.com/sorry/index', 'google', 1).status, 'waiting');
  frame.defaultView = { innerWidth: 900, innerHeight: 600 };
  const el = frame.querySelector('iframe');
  let width = 300, visible = true;
  el.getBoundingClientRect = () => ({ top: 0, left: 0, right: width, bottom: 600 });
  el.checkVisibility = () => visible;
  assert.equal(readBoard(frame, url, 'google', 1).status, 'unavailable');
  width = 900;
  assert.equal(readBoard(frame, url, 'google', 1).status, 'waiting');
  visible = false;
  assert.equal(readBoard(frame, url, 'google', 1).status, 'unavailable');
});

test('missing descriptions are scored as-is, including after a failed navigation, with no later detail visits', async t => {
  const { repo, scheduler, controls, details, scored, loaded } = harness(t);
  repo.saveSearch(sample);
  repo.addResume({ name: 'example.txt', mime: 'text/plain', size: 7, text: 'Analyst' });
  details.google = '<h1>Example</h1>';
  controls.load = (_, url) => { if (url.endsWith('/jobs/example/1')) throw new Error('Page did not load'); };
  const { run } = await scheduler.runNow();
  assert.equal(run.newCount, 3);
  assert.equal(run.detail[1].warnings.length, 1);
  assert.deepEqual(scored.sort(), ['gd-123', 'go-job-001', 'zr-zip-001']);
  assert.equal(repo.getPosting('go-job-001').description, null);
  assert.equal(repo.getPosting('zr-zip-001').description, null);
  assert.match(repo.getPosting('gd-123').description, /experiments/);
  await scheduler.runNow();
  assert.equal(loaded.length, 9);
});

test('no room or an application taking the worker defers the boards, and a later run works', async t => {
  const { repo, runner, controls, tabs, action, loaded } = harness(t);
  repo.saveSearch(sample);
  controls.full = true;
  const full = await runner.run();
  assert.deepEqual(full.run.detail.map(row => row.status), sites.map(() => 'deferred'));
  assert.equal(loaded.length, 0);
  controls.full = false;
  controls.load = (tab, url) => {
    if (!url.includes('htidocid=')) return;
    tabs.delete(tab);
    action.closed(tab);
    return new Promise(() => {});
  };
  const interrupted = await runner.run();
  assert.deepEqual(interrupted.run.detail.map(row => row.status), sites.map(() => 'deferred'));
  assert.equal(interrupted.run.newCount, 1);
  assert.equal(tabs.size, 0);
  controls.load = null;
  assert.equal((await runner.run()).run.status, 'succeeded');
  assert.equal(runner.sources.state('google').status, 'ok');
});

test('stopping interrupts navigation and pacing immediately, retaining stored cards', async t => {
  for (const stage of ['load', 'pause']) {
    const { controls, scheduler, tabs, repo, scored } = harness(t);
    repo.saveSearch(sample);
    const started = Promise.withResolvers();
    let n = 0;
    controls[stage] = () => {
      if (++n === 2) {
        started.resolve();
        return new Promise(() => {});
      }
    };
    const running = scheduler.runNow();
    await started.promise;
    assert.equal(scheduler.cancel(), true);
    const result = await running;
    assert.equal(result.cancelled, true);
    assert.equal(result.run.newCount, 1);
    assert.equal(tabs.size, 0);
    assert.deepEqual(scored, []);
  }
});

test('closed checks and changed searches never replay the old tab', async t => {
  const { repo, scheduler, pages, action, tabs } = harness(t);
  const search = repo.saveSearch({ ...sample, sites: ['google'] });
  pages.google = check;
  await scheduler.runNow();
  const [tab] = tabs;
  tabs.delete(tab);
  action.closed(tab);
  await scheduler.retry();
  assert.equal(scheduler.retry(), undefined);
  await scheduler.runNow();
  repo.saveSearch({ ...search, keywords: 'different' }, search.id);
  pages.google = fixture('google-jobs.html');
  await scheduler.retry();
  assert.equal(tabs.size, 0);
  assert.equal(repo.listPostings().total, 0);
  assert.equal((await scheduler.runNow()).run.newCount, 1);
});

test('a database and a client from before 0.96 keep their sites, without exposing the retired settings', async t => {
  const dataDir = directory(t);
  const { db } = openDatabase(dataDir);
  const old = createRepository(db);
  old.saveSearch(sample);
  const jobspy = { runner: 'own', pythonCommand: 'unused' };
  db.prepare("INSERT OR REPLACE INTO settings(key,value) VALUES('app',?)").run(JSON.stringify({ language: 'en', jobspy, ai: { scoreMode: 'manual' } }));
  db.close();
  const options = { dataDir, startScheduler: false, notify() {}, log() {}, cliDiscovery: { fetch: null },
    fetch: async () => { throw new Error('Offline'); }, scorer: { status: async () => ({}) } };
  const app = await createApp(options);
  try {
    const base = await app.listen(0);
    const boot = await (await fetch(base + '/api/bootstrap')).json();
    assert.equal('jobspy' in boot.settings, false);
    for (const site of sites) {
      const entry = boot.sites.find(row => row.id === site);
      assert.deepEqual([entry.engine, entry.available, entry.detail], ['browser', false, DESKTOP_ONLY]);
    }
    for (const body of [{ jobspy }, { language: 'zh', jobspy }]) {
      const response = await fetch(base + '/api/settings', { method: 'PATCH', headers: {
        'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken }, body: JSON.stringify(body) });
      assert.equal(response.status, 200);
      assert.equal('jobspy' in await response.json(), false);
    }
    const { run } = await app.scheduler.runNow({ track: false });
    assert.deepEqual(run.detail.map(row => [row.status, row.reason, row.requests]), sites.map(() => ['unavailable', DESKTOP_ONLY, 0]));
    assert.deepEqual(app.repo.listSearches()[0].sites, sites);
  } finally { await app.close(); }
  const desktop = await createApp({ ...options, browser: harness(t).browser });
  try {
    assert.equal(desktop.repo.getSettings().language, 'zh');
    const result = await desktop.scheduler.runNow({ track: false });
    assert.equal(result.run.newCount, 3);
    assert.deepEqual(result.run.detail.map(row => row.site), sites);
  } finally { await desktop.close(); }
});

test('a scheduled Glassdoor check waits for the page instead of starting a timed HTTP retry', async t => {
  const { repo, scheduler, runner, pages, loaded } = harness(t);
  pages.glassdoor = check;
  repo.saveSearch({ ...sample, sites: ['glassdoor'] });
  repo.saveSearch({ ...sample, name: 'Second', keywords: 'data', sites: ['glassdoor'] });
  await scheduler.daily();
  assert.equal(runner.sources.state('glassdoor').status, 'waiting');
  assert.equal(runner.due(), null);
  await scheduler.retry();
  assert.equal(repo.listRuns(10).length, 1);
  assert.equal(loaded.length, 1);
  pages.glassdoor = fixture('glassdoor-jobs.html');
  const result = await scheduler.retry();
  assert.deepEqual(result.run.detail.map(row => [row.site, row.status]), [['glassdoor', 'ok'], ['glassdoor', 'ok']]);
  assert.equal(loaded.length, 3);
  assert.equal(scheduler.retry(), undefined);
});

test('a site closing its own page does not defer or lose jobs from other boards', async t => {
  const { repo, runner, controls, action, tabs } = harness(t);
  repo.saveSearch(sample);
  controls.load = (tab, url) => {
    if (!url.includes('google.com')) return;
    tabs.delete(tab);
    action.closed(tab, false);
  };
  const { run } = await runner.run();
  assert.deepEqual(run.detail.map(row => [row.status, row.new]), [['unavailable', 0], ['ok', 1], ['ok', 1]]);
  assert.equal(tabs.size, 0);
});

test('a later card cannot replace the full description with a snippet', async t => {
  const { repo, runner, pages, loaded } = harness(t);
  repo.saveSearch({ ...sample, sites: ['google'] });
  await runner.run();
  pages.google = pages.google.replace('Boston</div>', 'Boston</div><p class="job_snippet">Short version</p>');
  const { run } = await runner.run();
  assert.equal(run.detail[0].known, 1);
  assert.equal(loaded.length, 3);
  assert.match(repo.getPosting('go-job-001').description, /Forecast demand/);
});

test('when two boards ask for checks the first one solved can go on without the other', async t => {
  const { repo, scheduler, runner, pages, tabs } = harness(t);
  repo.saveSearch(sample);
  pages.glassdoor = pages.google = check;
  const { run } = await scheduler.runNow();
  assert.deepEqual(run.detail.map(row => row.status), ['waiting', 'ok', 'waiting']);
  assert.notEqual(run.detail[0].tabId, run.detail[2].tabId);
  assert.equal(tabs.size, 2);
  pages.google = empty;
  const google = await scheduler.retry();
  assert.deepEqual(google.run.detail.map(row => [row.site, row.status, row.found]), [['google', 'ok', 0]]);
  assert.equal(tabs.size, 1);
  assert.equal(runner.sources.state('glassdoor').status, 'waiting');
  pages.glassdoor = fixture('glassdoor-jobs.html');
  const glassdoor = await scheduler.retry();
  assert.equal(glassdoor.run.detail[0].site, 'glassdoor');
  assert.equal(glassdoor.run.newCount, 1);
  assert.equal(tabs.size, 0);
});

test('a page that fills in late, or whose own look at the browser passes, is read again before it counts', async t => {
  const { repo, runner, pages, details, controls, loaded, tabs } = harness(t);
  repo.saveSearch(sample);
  const jobs = { ...pages }, whole = details.google;
  Object.assign(pages, { google: check, zip_recruiter: '<div id="app"></div>' });
  details.google = '<h1>Example</h1>';
  let looks = 0;
  controls.load = (_tab, url) => { if (url.includes('jobs-search') || url.includes('/search')) looks = 0; };
  controls.pause = () => {
    if (++looks === 3) Object.assign(pages, jobs);
    if (looks === 4) details.google = whole;
  };
  const { run } = await runner.run();
  assert.deepEqual(run.detail.map(row => [row.status, row.new]), [['ok', 1], ['ok', 1], ['ok', 1]]);
  assert.match(repo.getPosting('go-job-001').description, /Forecast/);
  assert.equal(loaded.length, 6, 'read again, never loaded again');
  assert.equal(tabs.size, 0);
});
