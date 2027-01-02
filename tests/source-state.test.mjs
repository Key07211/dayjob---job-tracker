import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHttp } from '../server/jobs/scrapers/http-client.mjs';
import { createSourceState, LINKEDIN_DAILY_LIMIT } from '../server/jobs/source-state.mjs';
import { createSearchRunner } from '../server/jobs/search-runner.mjs';
import { createScheduler, localDay } from '../server/jobs/scheduler.mjs';
import { createTracker } from '../server/jobs/tracker.mjs';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { clock, fixture, memoryRepo } from './helpers.mjs';

const HOUR = 3600000;
const start = '2026-12-30T08:10:00Z';
function setup(repo, now, fetch, bridge, sleeps = []) {
  const sources = createSourceState({ repo, now });
  const http = createHttp({ fetch, now: () => +now(), sleep: async ms => { sleeps.push(ms); } });
  const tracker = createTracker({ repo, now, http, sources, log() {} });
  const runner = createSearchRunner({ repo, now, http, sources, bridge, log() {} });
  const scheduler = createScheduler({ repo, runner, tracker, scorer: {}, now, notify() {}, log() {} });
  return { sources, runner, scheduler, tracker, http };
}

test('429 in a detail stops lists, details and concurrent checks. Restart catches up just the missing pairs at +3 and +6 hours', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-test-'));
  const now = clock(start);
  const calls = [], others = [];
  let blocks = 2;
  const fetch = async url => {
    calls.push(url);
    if (url.includes('jobs-guest')) return new Response(fixture('linkedin-search.html'));
    if (blocks-- > 0) return new Response('', { status: 429 });
    return new Response(fixture('linkedin-job.html'));
  };
  const open = () => {
    const { db } = openDatabase(dir);
    const repo = createRepository(db, { now });
    return { db, repo, ...setup(repo, now, fetch, () => ({ search: async site => { others.push(site); return { postings: [] }; } })) };
  };
  const first = open();
  first.repo.updateSettings({ ai: { scoreMode: 'manual' } });
  const ids = ['one', 'two', 'three'].map(name => first.repo.saveSearch({ name, keywords: name, sites: ['linkedin', 'glassdoor'] }).id);
  const { run } = await first.runner.run();
  const lis = run.detail.filter(e => e.site === 'linkedin');
  assert.deepEqual(lis.map(e => e.status), ['limited', 'deferred', 'deferred']);
  assert.deepEqual(lis.map(e => e.found), [2, null, null]);
  assert.equal(lis[0].new, 2);
  assert.equal(run.status, 'partial');
  assert.equal(others.length, 3);
  assert.equal(calls.length, 2);
  const posting = first.repo.getPosting('li-4012345678');
  await first.tracker.checkOne(posting, { freshDays: 0 });
  assert.equal(calls.length, 2);
  first.db.close();
  const next = open();
  t.after(() => next.db.close());
  assert.deepEqual(next.sources.state('linkedin').pendingSearchIds, ids);
  assert.equal(next.sources.state('linkedin').failureCount, 1);
  now.advance(3 * HOUR - 1);
  assert.equal(next.scheduler.retry(), undefined);
  now.advance(1);
  const retry = await next.scheduler.retry();
  assert.equal(retry.run.trigger, 'retry');
  assert.equal(retry.run.detail.length, 3);
  assert.equal(next.sources.state('linkedin').failureCount, 2);
  assert.equal(next.sources.state('linkedin').retryAt, new Date(+now() + 6 * HOUR).toISOString());
  now.advance(6 * HOUR);
  const last = await next.scheduler.retry();
  assert.equal(last.run.status, 'succeeded');
  assert.equal(others.length, 3);
  assert.deepEqual(next.sources.state('linkedin').pendingSearchIds, []);
  assert.equal(next.sources.state('linkedin').failureCount, 0);
  assert.equal(next.repo.listRuns().length, 3);
});

test('429, 403 and 999 stop on the first list request, honor longer Retry-After and stop after two retries', async () => {
  for (const status of [429, 403, 999]) {
    const now = clock(start);
    const { db, repo } = memoryRepo(now);
    repo.updateSettings({ ai: { scoreMode: 'manual' } });
    const calls = [];
    const { runner, scheduler, sources } = setup(repo, now, async url => {
      calls.push(url);
      return { status, headers: new Headers({ 'retry-after': '43200' }), ok: false };
    });
    for (const name of ['x', 'y']) repo.saveSearch({ name, keywords: name, sites: ['linkedin'] });
    await runner.run();
    assert.equal(calls.length, 1);
    assert.equal(Date.parse(sources.state('linkedin').retryAt), +now() + 12 * HOUR);
    for (let i = 1; i <= 2; i++) {
      now.advance(12 * HOUR);
      await scheduler.retry();
      assert.equal(calls.length, 1 + i);
    }
    now.advance(48 * HOUR);
    assert.equal(scheduler.retry(), undefined);
    db.close();
  }
});

test('a successful search narrows only its own window, respects a shorter user filter and resets on changed criteria', async () => {
  const now = clock(start);
  const { db, repo } = memoryRepo(now);
  const calls = [], sleeps = [];
  const { runner } = setup(repo, now, async url => {
    calls.push(new URL(url).searchParams.get('f_TPR'));
    return new Response('');
  }, null, sleeps);
  const one = repo.saveSearch({ name: 'a', keywords: 'a', sites: ['linkedin'] });
  repo.saveSearch({ name: 'b', keywords: 'b', hoursOld: 12, sites: ['linkedin'] });
  await runner.run();
  now.advance(2 * HOUR);
  await runner.run();
  repo.saveSearch({ ...one, location: 'Boston' }, one.id);
  await runner.run();
  assert.deepEqual(calls, [null, 'r43200', 'r93600', 'r43200', null, 'r43200']);
  assert.equal(sleeps.length, 3);
  assert.ok(sleeps.every(ms => ms >= 20000 && ms <= 40000));
  db.close();
});

test('the local daily cap spans listings, details and tracking, including queued requests', async () => {
  const now = clock(start);
  const { db, repo } = memoryRepo(now);
  repo.setMeta('linkedinRequests', { day: localDay(now()), count: LINKEDIN_DAILY_LIMIT - 2 });
  repo.saveSearch({ name: 'a', keywords: 'a', sites: ['linkedin'] });
  let calls = 0;
  const { runner, sources, http } = setup(repo, now, async url => {
    calls++;
    return new Response(fixture(url.includes('guest') ? 'linkedin-search.html' : 'linkedin-job.html'));
  });
  const { run } = await runner.run();
  assert.equal(run.detail[0].status, 'limited');
  assert.equal(calls, 2);
  assert.equal(sources.state('linkedin').retryAt, null);
  await assert.rejects(sources.guard(http).request('https://www.linkedin.com/jobs/view/1'), /daily request limit/);
  assert.equal(calls, 2);
  now.advance(24 * HOUR);
  await runner.run();
  assert.ok(calls > 2);
  db.close();
});

test('Glassdoor retries once and the other board runs only during the original search', async () => {
  const now = clock(start);
  const { db, repo } = memoryRepo(now);
  repo.updateSettings({ ai: { scoreMode: 'manual' } });
  repo.saveSearch({ name: 'a', keywords: 'a', sites: ['glassdoor', 'google'] });
  const calls = [];
  const { runner, scheduler } = setup(repo, now, null, () => ({ async search(site) {
    calls.push(site);
    if (site === 'glassdoor') throw Object.assign(new Error('Declined'), { status: 403 });
    return { postings: [] };
  } }));
  await runner.run();
  now.advance(3 * HOUR);
  await scheduler.retry();
  now.advance(12 * HOUR);
  assert.equal(scheduler.retry(), undefined);
  assert.deepEqual(calls, ['glassdoor', 'google', 'glassdoor']);
  db.close();
});
