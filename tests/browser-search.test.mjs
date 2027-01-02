import test from 'node:test';
import assert from 'node:assert/strict';
import { parse } from 'node-html-parser';
import { boardUrl, readBoard, createBoardSearch } from '../desktop/board-search.cjs';
import { createBrowserSearch } from '../server/jobs/scrapers/browser-search.mjs';
import { createSearchRunner } from '../server/jobs/search-runner.mjs';
import { createSourceState } from '../server/jobs/source-state.mjs';
import { fixture, memoryRepo } from './helpers.mjs';

function harness() {
  const pages = { google: 'google-jobs.html', zip_recruiter: 'zip-jobs.html' };
  const tabs = new Set(), opened = [];
  const action = createBoardSearch({
    open(url) {
      const tab = { url, id: String(opened.length + 1) };
      tabs.add(tab);
      opened.push(tab);
      return { tab, loading: Promise.resolve() };
    },
    read: (tab, site, max) => readBoard(parse(fixture(pages[site])), tab.url, site, max),
    close: tab => tabs.delete(tab), exists: tab => tabs.has(tab),
    pause() {}, free() {}, stopped: ctx => ctx.signal?.aborted,
  });
  const browser = { run(name, input, ctx) { assert.equal(name, 'boardSearch'); return action(input, ctx); } };
  return { pages, tabs, opened, browserSearch: createBrowserSearch(browser) };
}

test('one browser page per source, usable links, wanted limit, no detail visits, no manual-source relabeling', async () => {
  const { browserSearch, tabs, opened } = harness();
  const input = { keywords: 'analyst', location: 'Boston', resultsWanted: 1 };
  const google = await browserSearch('google', input, {});
  assert.equal(google.postings.length, 1);
  assert.equal(google.postings[0].company, 'Example Works');
  assert.match(google.postings[0].jobUrl, /htidocid=job-001/);
  const zip = await browserSearch('zip_recruiter', input, {});
  assert.equal(zip.postings[0].site, 'zip_recruiter');
  assert.equal(zip.postings[0].isRemote, true);
  assert.equal(zip.postings[0].jobUrl, 'https://www.ziprecruiter.com/jobs/example/1');
  assert.equal(tabs.size, 0);
  assert.equal(opened.length, 2);
});

test('the browser leaves a challenge for the user and resumes the same tab while other sources continue', async () => {
  const { browserSearch, tabs, pages, opened } = harness();
  pages.google = 'board-check.html';
  const { repo, db } = memoryRepo();
  const sources = createSourceState({ repo });
  const runner = createSearchRunner({ repo, sources, browserSearch, http: {} });
  const search = repo.saveSearch({ name: 'first', keywords: 'analyst', sites: ['google', 'zip_recruiter'] });
  repo.saveSearch({ name: 'second', keywords: 'engineer', sites: ['google'] });
  const { run } = await runner.run();
  assert.deepEqual(run.detail.map(row => row.status), ['waiting', 'ok', 'deferred']);
  const state = sources.state('google');
  assert.equal(state.tabId, '1');
  assert.equal(tabs.size, 1);
  assert.equal(await browserSearch.ready('google', search, state.tabId), false);
  pages.google = 'google-jobs.html';
  assert.equal(await browserSearch.ready('google', search, state.tabId), true);
  await runner.run({ trigger: 'retry', only: { google: state.pendingSearchIds } });
  assert.equal(opened.length, 3);
  assert.equal(tabs.size, 0);
  assert.equal(sources.state('google').status, 'ok');
  db.close();
});

test('a normal empty page is distinct from an unknown layout or a challenge', () => {
  const url = boardUrl({ site: 'google', keywords: 'analyst' });
  assert.deepEqual(readBoard(parse('<p>No jobs found</p>'), url, 'google', 20), { cards: [] });
  assert.equal(readBoard(parse('<p></p>'), url, 'google', 20).status, 'unavailable');
  assert.equal(readBoard(parse(fixture('board-check.html')), url, 'google', 10).status, 'waiting');
});
