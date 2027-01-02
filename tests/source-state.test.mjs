import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHttp } from '../server/jobs/scrapers/http-client.mjs';
import { createSourceState } from '../server/jobs/source-state.mjs';
import { createSearchRunner } from '../server/jobs/search-runner.mjs';
import { createScheduler, localDay } from '../server/jobs/scheduler.mjs';
import { createSchedules } from '../server/jobs/schedules.mjs';
import { createTracker } from '../server/jobs/tracker.mjs';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createApp } from '../server/app.mjs';
import { clock } from './helpers.mjs';

const HOUR = 3600000;
const start = () => new Date(2026, 10, 14, 7, 0);
const cards = (key, count) => Array.from({ length: count }, (_, i) =>
  `<div class="base-search-card" data-entity-urn="job:${key}${i}">
    <h3 class="base-search-card__title">Role ${key}${i}</h3><h4 class="base-search-card__subtitle">Board</h4>
  </div>`).join('');
const page = '<div class="show-more-less-html__markup">Job details</div>';
const apply = '<code id="applyUrl"><!--"https://www.linkedin.com/redir/redirect?url=https%3A%2F%2Fexample.invalid%2Fapply%3Fa%3D1%26b%3D2&x=1"--></code>';
const opened = new Map();
const directory = t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'search-'));
  t.after(() => {
    for (const db of opened.get(dir) || []) if (db.isOpen) db.close();
    opened.delete(dir);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  opened.set(dir, []);
  return dir;
};
const refused = (status, hours = 0) => ({ ok: false, status, headers: new Headers({ 'retry-after': String(hours * 3600) }) });
function setup(t, { dir = ':memory:', now = clock(start()), count = 0, respond, bridge, score = 80, log = () => {} } = {}) {
  const calls = [], sleeps = [], notes = [], scores = [], updates = [];
  const { db } = openDatabase(dir);
  opened.get(dir)?.push(db);
  t.after(() => { if (db.isOpen) db.close(); });
  const repo = createRepository(db, { now });
  const sources = createSourceState({ repo, now });
  const http = createHttp({ now: () => +now(), sleep: async ms => { sleeps.push(ms); }, fetch: async (url, options) => {
    const { searchParams, pathname } = new URL(url);
    const key = searchParams.get('keywords');
    const call = { key, url, pathname, options };
    calls.push(call);
    return await respond?.(call, calls) ?? new Response(key ? cards(key, count) : page);
  } });
  const tracker = createTracker({ repo, now, http, sources, log });
  const runner = createSearchRunner({ repo, now, http, sources, bridge, log });
  const scorer = { async scoreBatch(ids, { limit }) {
    scores.push({ ids, limit });
    return { scored: ids.length, results: ids.map(id => ({ id, score })) };
  } };
  const scheduler = createScheduler({ repo, runner, tracker: { run: async () => updates.push(+now()) },
    scorer, now, notify: note => notes.push(note), log });
  const add = (n, sites = ['linkedin'], extra = {}) => Array.from({ length: n }, (_, i) =>
    repo.saveSearch({ name: 'Search ' + i, keywords: String(100 + i), sites, ...extra }));
  const state = (site = 'linkedin') => sources.state(site);
  return { db, repo, sources, runner, scheduler, tracker, http, now, calls, sleeps, add, state, notes, scores, updates };
}

test('third refusal stages all 11 unfinished searches, restart and a late first retry keep the +6h deadline', async t => {
  const dir = directory(t);
  const now = clock(start());
  const others = [];
  const bridge = () => ({ search: async site => { others.push(site); return { postings: [] }; } });
  const first = setup(t, { dir, now, bridge, respond: ({ key }) => key === '102' ? refused(429) : null });
  const searches = first.add(13, ['linkedin', 'google']);
  await first.scheduler.daily();
  assert.equal(first.calls.length, 3);
  assert.equal(others.length, 13);
  const entries = first.repo.listRuns()[0].detail.filter(entry => entry.site === 'linkedin');
  assert.deepEqual(entries.map(e => e.status), ['ok', 'ok', 'limited', ...Array(10).fill('deferred')]);
  assert.equal(first.state().leftSearches, 11);
  assert.equal(Date.parse(first.state().retryAt), +now() + 3 * HOUR);
  assert.equal(first.repo.getMeta('source:linkedin').size, 40);
  assert.equal(first.sleeps.length, 2);
  assert.ok(first.sleeps.every(ms => ms >= 20000 && ms <= 40000));
  first.db.close();
  const second = setup(t, { dir, now, bridge, respond: ({ key }) => key === '102' ? refused(403) : null });
  now.advance(3 * HOUR - 1);
  assert.equal(second.scheduler.retry(), undefined);
  now.advance(1 + HOUR);
  assert.equal(second.state().status, 'limited');
  assert.deepEqual(second.runner.due().only.linkedin.map(item => item.id), searches.slice(2).map(item => item.id));
  assert.equal(second.runner.due().only.linkedin.length, 11, 'selection is not consumption');
  const retry = await second.scheduler.retry();
  assert.equal(retry.run.trigger, 'retry');
  assert.equal(second.calls.length, 1);
  assert.equal(second.repo.getMeta('source:linkedin').size, 20);
  assert.equal(Date.parse(second.state().retryAt), +now() + 2 * HOUR);
  second.db.close();
  const last = setup(t, { dir, now, bridge });
  now.advance(2 * HOUR);
  const result = await last.scheduler.retry();
  assert.equal(result.run.status, 'succeeded');
  assert.deepEqual(last.calls.map(call => call.key), searches.slice(2).map(s => s.keywords));
  assert.equal(last.state().status, 'ok');
  assert.equal(last.state().leftSearches, 0);
  assert.equal(others.length, 13);
  assert.equal(last.repo.listRuns().length, 3);
});

test('first +3h retry completes exactly 11, keeping limited until the last result is stored', async t => {
  const h = setup(t, { respond: (call, calls) => {
    if (calls.length === 3) return refused(999);
    if (calls.length > 3) observed.push(h.state());
  } });
  const observed = [];
  const searches = h.add(13);
  await h.scheduler.daily();
  h.now.advance(3 * HOUR);
  const result = await h.scheduler.retry();
  assert.deepEqual(h.calls.slice(3).map(c => c.key), searches.slice(2).map(s => s.keywords));
  assert.equal(result.run.newCount, 0);
  assert.deepEqual(observed.map(s => s.leftSearches), Array.from({ length: 11 }, (_, i) => 11 - i));
  assert.ok(observed.every(s => s.status === 'limited'));
  assert.equal(h.state().status, 'ok');
});

test('403, 429 and 999 honor a longer Retry-After once, with no further retries until daily', async t => {
  for (const status of [429, 403, 999]) {
    const h = setup(t, { respond: () => refused(status, 8) });
    h.add(2);
    await h.scheduler.daily();
    assert.equal(h.calls.length, 1);
    assert.equal(Date.parse(h.state().retryAt), +h.now() + 8 * HOUR);
    h.now.advance(7 * HOUR);
    assert.equal(h.scheduler.retry(), undefined);
    h.now.advance(HOUR);
    await h.scheduler.retry();
    assert.equal(h.calls.length, 2);
    assert.equal(h.state().retryAt, null);
    h.now.advance(24 * HOUR);
    assert.equal(h.scheduler.retry(), undefined);
    await h.scheduler.daily();
    assert.equal(h.calls.length, 3);
  }
});

test('Glassdoor retries just once, another 429 stops only its own source, healthy boards finish', async t => {
  const asked = [];
  const h = setup(t, { bridge: () => ({ async search(site) {
    asked.push(site);
    if (site === 'glassdoor') throw Object.assign(new Error('Declined'), { status: 403 });
    return { postings: [] };
  } }), respond: () => refused(429) });
  h.add(3, ['glassdoor', 'indeed', 'google']);
  await h.scheduler.daily();
  assert.equal(h.calls.length, 1);
  assert.equal(h.state('indeed').leftSearches, 0);
  assert.equal(h.state('indeed').lastSuccessAt, null);
  h.now.advance(3 * HOUR);
  await h.scheduler.retry();
  h.now.advance(12 * HOUR);
  assert.equal(h.scheduler.retry(), undefined);
  assert.deepEqual(asked, ['glassdoor', 'google', 'google', 'google', 'glassdoor']);
});

test('a detail refusal keeps cards, defers checks and resumes only pages after restart', async t => {
  const dir = directory(t), now = clock(start());
  const first = setup(t, { dir, now, count: 2, respond: ({ key }) => key ? null : refused(429) });
  first.add(3);
  await first.scheduler.daily();
  assert.equal(first.repo.listPostings().total, 6);
  assert.deepEqual(first.calls.map(c => c.key), ['100', '101', '102', null]);
  assert.equal(first.state().leftSearches, 0);
  assert.equal(first.state().leftDetails, 6);
  const post = first.repo.getPosting('li-1000');
  await first.tracker.checkOne(post, { freshDays: 0 });
  assert.equal(first.repo.postingCache(post.id), null);
  assert.equal(first.calls.length, 4);
  first.db.close();
  const next = setup(t, { dir, now });
  now.advance(3 * HOUR);
  await next.scheduler.retry();
  assert.equal(next.calls.length, 6);
  assert.ok(next.calls.every(call => !call.key));
  assert.equal(next.state().status, 'ok');
  assert.equal(next.repo.getPosting(post.id).description, 'Job details');
});

test('a refusal on a later list page resumes at the unread offset and retains the original quota', async t => {
  const h = setup(t, { respond: ({ key, url }, calls) => {
    if (!key) return;
    if (calls.length === 2) return refused(403);
    return new Response(cards(new URL(url).searchParams.get('start') === '0' ? '20' : '30', 10));
  } });
  h.add(1, ['linkedin'], { resultsWanted: 12 });
  await h.scheduler.daily();
  assert.equal(h.repo.listPostings().total, 10);
  assert.equal(h.state().leftDetails, 10);
  h.repo.updateSettings({ sources: { mode: 'count', counts: { linkedin: 50 } } });
  h.now.advance(3 * HOUR);
  await h.scheduler.retry();
  assert.deepEqual(h.calls.filter(c => c.key).map(c => new URL(c.url).searchParams.get('start')), ['0', '10', '10']);
  assert.equal(h.repo.listPostings().total, 12);
  assert.equal(h.state().leftDetails, 0);
});

test('300 distinct requests in four batches, one daily score budget, one report and no backlog on continuations', async t => {
  const dir = directory(t);
  const h = setup(t, { dir, count: 9, score: 50 });
  const { repo, now, scheduler } = h;
  repo.updateSettings({ language: 'en', ai: { maxPerRun: 175 } });
  repo.addResume({ name: 'cv', mime: 'text/plain', size: 5, text: 'Role' });
  h.add(30);
  await scheduler.daily();
  assert.equal(h.calls.length, 80);
  assert.ok(h.calls.slice(0, 30).every(call => call.key));
  assert.equal(h.state().leftDetails, 220);
  now.advance(1);
  const backlog = repo.upsertPosting(posting({ site: 'manual', externalId: '0', title: 'Role', jobUrl: 'https://example.invalid', description: 'Details' }));
  const day = localDay(now());
  for (const size of [160, 240, 300]) {
    assert.equal(h.state().status, 'spread');
    const due = +start() + (h.calls.length / 80) * 3 * HOUR;
    assert.equal(Date.parse(h.state().retryAt), due);
    now.set(due - 1);
    assert.equal(scheduler.retry(), undefined);
    now.advance(1);
    const { run } = await scheduler.retry();
    assert.equal(run.trigger, 'spread');
    assert.equal(h.calls.length, size);
  }
  assert.equal(scheduler.retry(), undefined);
  assert.equal(h.state().leftDetails, 0);
  assert.equal(h.state().status, 'ok');
  assert.equal(new Set(h.calls.map(c => c.url)).size, 300);
  assert.equal(repo.getMeta('linkedinRequests').count, 300);
  assert.equal(h.updates.length, 1);
  assert.equal(h.notes.length, 1);
  const ids = h.scores.flatMap(batch => batch.ids);
  assert.deepEqual(h.scores.map(batch => batch.ids.length), [50, 80, 45]);
  assert.equal(new Set(ids).size, 175);
  assert.ok(!ids.includes(backlog.id));
  assert.ok(ids.every(id => repo.getPosting(id).description));
  const runs = repo.runsOn(now());
  assert.equal(runs.length, 4);
  assert.equal(runs.flatMap(r => r.detail).reduce((sum, e) => sum + e.requests, 0), 300);
  const folder = path.join(dir, 'search-reports');
  assert.deepEqual(fs.readdirSync(folder), [day + '.md']);
  const report = fs.readFileSync(path.join(folder, day + '.md'), 'utf8');
  assert.ok(report.includes('Finished · 0 searches and 0 descriptions left'));
  assert.ok(report.includes('New jobs ' + runs.reduce((n, row) => n + row.newCount, 0) + ' · Scored ' + runs.reduce((n, row) => n + row.scored, 0)));
  assert.ok(report.includes('| LinkedIn | 30/30 | 300 | 270 | 0 | 0 | 270 |'));
  assert.equal(report.match(/Spread/g).length, 3);
  assert.match(report, /No problems/);
  await scheduler.runNow({ searchIds: [repo.listSearches()[0].id] });
  assert.equal(h.scores.at(-1).limit, 175);
  assert.ok(h.scores.at(-1).ids.includes(backlog.id));
  assert.equal(h.updates.length, 1);
});

test('a second daily schedule searches again while manual can ask a zero-share search', async t => {
  const h = setup(t);
  const searches = h.add(2);
  h.repo.updateSettings({ sources: { mode: 'count', counts: { linkedin: 1 } } });
  await h.scheduler.daily();
  await h.scheduler.daily();
  assert.deepEqual(h.calls.map(c => c.key), ['100', '100']);
  await h.scheduler.runNow({ searchIds: [searches[1].id] });
  assert.deepEqual(h.calls.map(c => c.key), ['100', '100', '101']);
  assert.equal(h.updates.length, 2);
});

test('a second daily schedule leaves LinkedIn to its own time and asks the other sites', async t => {
  const indeed = () => Response.json({ data: { jobSearch: { results: [] } } });
  for (const limited of [true, false]) {
    const h = setup(t, { respond: ({ key }, calls) => key ? (limited && calls.filter(call => call.key).length === 1 ? refused(429) : null) : indeed() });
    h.add(limited ? 2 : 83, ['linkedin']);
    h.add(1, ['indeed']);
    await h.scheduler.daily();
    const { retryAt } = h.state(), before = h.calls.filter(call => call.key).length;
    h.now.advance(HOUR);
    await h.scheduler.daily();
    assert.equal(h.calls.filter(call => call.key).length, before);
    assert.equal(h.calls.filter(call => !call.key).length, 2);
    assert.equal(h.state().status, limited ? 'limited' : 'spread');
    assert.equal(h.state().retryAt, retryAt);
    h.now.advance(2 * HOUR);
    await h.scheduler.retry();
    assert.ok(h.calls.filter(call => call.key).length > before);
  }
});

test('a page without a description is done, a broken connection waits for the next batch, a dismissed job is not read', async t => {
  let down = true;
  const h = setup(t, { count: 6, respond: ({ key, pathname }) => {
    if (key) return null;
    if (pathname.endsWith('1000')) return new Response('<p>Nothing</p>');
    if (pathname.endsWith('1001')) return { ok: false, status: 400, headers: new Headers() };
    if (down) throw new TypeError('fetch failed');
  } });
  h.repo.addResume({ name: 'r', mime: 'text/plain', size: 1, text: 'resume' });
  h.add(1);
  await h.scheduler.daily();
  assert.equal(h.calls.filter(call => !call.key).length, 5, 'three failures in a row end the batch');
  assert.equal(h.state().leftDetails, 4);
  assert.equal(h.state().status, 'spread');
  assert.equal(Date.parse(h.state().retryAt), +h.now() + 3 * HOUR);
  const scored = h.scores.at(-1).ids.map(id => h.repo.getPosting(id).externalId).sort();
  assert.deepEqual(scored, ['1000', '1001'], 'only the jobs still waiting for a description are left out');
  h.repo.setPostingStatus(h.repo.pendingDetails()[0].id, 'dismissed');
  down = false;
  h.now.advance(3 * HOUR);
  await h.scheduler.retry();
  assert.equal(h.calls.filter(call => !call.key).length, 8);
  assert.equal(h.state().status, 'ok');
  assert.equal(h.scores.at(-1).ids.length, 3);
});

test('a sign-in page instead of the job keeps the description for later', async t => {
  const h = setup(t, { count: 1, respond: ({ key }) => key ? null
    : Object.defineProperty(new Response('<form></form>'), 'url', { value: 'https://www.linkedin.com/authwall?x=1' }) });
  h.add(1);
  await h.scheduler.daily();
  assert.equal(h.state().leftDetails, 1);
  assert.equal(h.state().status, 'spread');
});

test('switching off one of two search schedules, or stopping a manual run, keeps what is left', async t => {
  const h = setup(t, { respond: (_, calls) => {
    if (calls.length === 1) return refused(429);
    if (calls.length === 2) h.scheduler.cancel();
  } });
  const searches = h.add(3);
  const schedules = createSchedules({ db: h.db, repo: h.repo, now: h.now,
    kinds: { search: { pause: h.scheduler.pause, run: h.scheduler.daily } } });
  const other = schedules.create({ kind: 'search', name: 'Evening', rule: { kind: 'daily', time: '19:00' } });
  await h.scheduler.daily();
  await h.scheduler.runNow({ searchIds: [searches[2].id] });
  assert.equal(h.state().leftSearches, 3);
  schedules.update(schedules.builtin('search').id, { enabled: false });
  assert.equal(h.state().leftSearches, 3);
  schedules.remove(other.id);
  assert.equal(h.state().leftSearches, 0);
});

test('switching the schedules off lets a manual run finish', async t => {
  const h = setup(t, { respond: (_, calls) => { if (calls.length === 1) h.scheduler.pause(); } });
  h.add(3);
  const result = await h.scheduler.runNow();
  assert.equal(result.cancelled, undefined);
  assert.equal(h.calls.length, 3);
});

test('a refusal from an open check clears at the next daily run even without a LinkedIn search', async t => {
  const h = setup(t, { respond: (_, calls) => calls.length === 1 ? refused(403) : new Response(page) });
  const { id } = h.repo.upsertPosting(posting({ site: 'linkedin', title: 'Role', externalId: '123', jobUrl: 'https://www.linkedin.com/jobs/view/123' }));
  await h.tracker.checkOne(h.repo.getPosting(id), { freshDays: 0 });
  assert.equal(h.state().status, 'limited');
  h.now.advance(24 * HOUR);
  await h.scheduler.daily();
  assert.equal(h.state().status, 'ok');
  await h.tracker.checkOne(h.repo.getPosting(id), { freshDays: 0 });
  assert.equal(h.calls.length, 2);
});

test('a long Retry-After across midnight merges the next daily plan at the advertised time', async t => {
  const h = setup(t, { respond: (_, calls) => calls.length === 1 ? refused(429, 28) : null });
  h.add(3);
  await h.scheduler.daily();
  h.now.advance(24 * HOUR);
  await h.scheduler.daily();
  assert.equal(h.calls.length, 1);
  assert.equal(h.state().leftSearches, 3);
  h.now.advance(4 * HOUR);
  await h.scheduler.retry();
  assert.equal(h.calls.length, 4);
  assert.equal(h.state().status, 'ok');
});

test('an unreadable retry keeps its pending search for tomorrow without additional retries', async t => {
  const h = setup(t, { respond: (_, calls) => {
    if (calls.length === 1) return refused(403);
    if (calls.length === 2) return refused(500);
  } });
  h.add(2);
  await h.scheduler.daily();
  h.now.advance(3 * HOUR);
  await h.scheduler.retry();
  assert.equal(h.state().leftSearches, 1);
  assert.equal(h.state().status, 'limited');
  assert.equal(h.state().retryAt, null);
  h.now.advance(21 * HOUR);
  assert.equal(h.scheduler.retry(), undefined);
  await h.scheduler.daily();
  assert.equal(h.state().status, 'ok');
  assert.deepEqual(h.calls.map(c => c.key), ['100', '100', '101', '100', '101']);
});

test('two refused retries exhaust the original clock and only the next daily can start a new one', async t => {
  const h = setup(t, { respond: () => refused(429) });
  h.add(3);
  await h.scheduler.daily();
  for (const hours of [3, 6]) {
    h.now.set(+start() + hours * HOUR);
    await h.scheduler.retry();
  }
  assert.equal(h.calls.length, 3);
  assert.equal(h.state().retryAt, null);
  assert.equal(h.state().leftSearches, 3);
  h.now.advance(18 * HOUR);
  assert.equal(h.scheduler.retry(), undefined);
  await h.scheduler.daily();
  assert.equal(h.calls.length, 4);
  assert.equal(Date.parse(h.state().retryAt), +h.now() + 3 * HOUR);
});

test('60 requests finish in one run, and the old request counter has no ceiling', async t => {
  const h = setup(t, { count: 9 });
  h.add(6);
  h.repo.setMeta('linkedinRequests', { day: localDay(h.now()), count: 149 });
  await h.scheduler.daily();
  assert.equal(h.calls.length, 60);
  assert.equal(h.state().status, 'ok');
  assert.equal(h.repo.getMeta('linkedinRequests').count, 209);
  assert.equal(h.runner.report.latest(), null);
});

test('batch two refusal halves the size, a clean full batch grows it and no spread timer replaces a refusal', async t => {
  const h = setup(t, { count: 9, respond: (_, calls) => calls.length === 95 ? refused(403) : null });
  h.add(32);
  await h.scheduler.daily();
  h.now.advance(3 * HOUR);
  await h.scheduler.retry();
  assert.equal(h.calls.length, 95);
  assert.equal(h.state().status, 'limited');
  assert.equal(h.repo.getMeta('source:linkedin').size, 40);
  h.now.advance(3 * HOUR);
  const { run } = await h.scheduler.retry();
  assert.equal(run.trigger, 'retry');
  assert.equal(h.calls.length, 135);
  assert.equal(h.repo.getMeta('source:linkedin').size, 50);
  assert.equal(h.state().status, 'spread');
  assert.equal(h.state().reason, null);
  for (const size of [60, 70, 80]) {
    h.now.advance(3 * HOUR);
    assert.equal((await h.scheduler.retry()).run.trigger, 'spread');
    assert.equal(h.repo.getMeta('source:linkedin').size, size);
  }
  assert.equal(h.calls.length, 315);
  h.now.advance(3 * HOUR);
  await h.scheduler.retry();
  assert.equal(h.state().status, 'ok');
  assert.equal(new Set(h.calls.map(call => call.url)).size, 320);
  assert.equal(h.calls.length, 321);
});

test('tomorrow merges missed searches before productive and wide ones, and reads each missing page once', async t => {
  const h = setup(t, { count: 1 });
  h.add(83);
  await h.scheduler.daily();
  assert.equal(h.state().leftSearches, 3);
  assert.equal(h.state().leftDetails, 80);
  assert.equal(h.calls.length, 80);
  h.now.advance(24 * HOUR);
  await h.scheduler.daily();
  assert.deepEqual(h.calls.slice(80, 83).map(c => c.key), ['180', '181', '182']);
  for (let i = 0; i < 2; i++) {
    h.now.advance(3 * HOUR);
    await h.scheduler.retry();
  }
  assert.equal(h.state().leftSearches + h.state().leftDetails, 0);
  const lists = h.calls.slice(80).filter(c => c.key);
  assert.equal(lists.length, 83);
  assert.equal(new Set(lists.map(c => c.key)).size, 83);
  const pages = h.calls.filter(c => !c.key);
  assert.equal(pages.length, 83);
  assert.equal(new Set(pages.map(c => c.url)).size, 83);
});

test('manual while limited makes a real request without moving retries, and clears its own pending searches', async t => {
  const h = setup(t, { respond: (_, calls) => calls.length <= 2 ? refused(429) : null });
  const searches = h.add(4);
  await h.scheduler.daily();
  const retryAt = h.state().retryAt;
  h.now.advance(HOUR);
  await h.scheduler.runNow({ searchIds: [searches[0].id] });
  assert.equal(h.calls.length, 2);
  assert.equal(h.state().retryAt, retryAt);
  await h.scheduler.runNow({ searchIds: [searches[1].id] });
  assert.equal(h.state().leftSearches, 3);
  assert.equal(h.state().retryAt, retryAt);
  h.now.advance(2 * HOUR);
  await h.scheduler.retry();
  assert.deepEqual(h.calls.slice(-3).map(c => c.key), ['100', '102', '103']);
  assert.equal(h.state().status, 'ok');
});

test('manual queues behind an active run and bypasses the list size, pages wait for the next tick', async t => {
  const gate = Promise.withResolvers(), ready = Promise.withResolvers();
  const h = setup(t, { count: 1, respond: async (_, calls) => {
    if (calls.length === 1) { ready.resolve(); await gate.promise; return refused(429); }
  } });
  const searches = h.add(82);
  const first = h.scheduler.runNow({ searchIds: [searches[0].id] });
  await ready.promise;
  const second = h.scheduler.runNow();
  assert.notEqual(first, second);
  assert.equal(h.calls.length, 1);
  gate.resolve();
  assert.equal((await first).run.status, 'partial');
  assert.equal((await second).run.trigger, 'manual');
  assert.equal(h.calls.length, 83);
  assert.equal(h.state().leftSearches, 0);
  assert.equal(h.state().leftDetails, 82);
  h.now.advance(3 * HOUR);
  await h.scheduler.retry();
  assert.ok(h.calls.length > 83);
});

test('LinkedIn and Indeed windows use their last successes, rotate looks only on schedules, reset on edits', async t => {
  let block = false;
  const h = setup(t, { respond: ({ key }) => key ? null : block ? refused(429) : Response.json({ data: { jobSearch: { results: [] } } }) });
  const searches = h.add(13, ['linkedin', 'indeed'], { hoursOld: 12 });
  const run = async () => (await h.runner.run({ trigger: 'schedule' })).run;
  const first = await run();
  assert.ok(first.detail.every(entry => entry.hours === 12));
  h.now.advance(2 * HOUR);
  block = true;
  const manual = await h.runner.run();
  assert.equal(manual.run.detail.filter(e => e.hours === 26).length, 14);
  block = false;
  h.now.advance(24 * HOUR);
  const second = await run();
  h.now.advance(3 * 24 * HOUR);
  const third = await run();
  for (const site of ['linkedin', 'indeed']) {
    const windows = row => row.detail.filter(e => e.site === site);
    assert.equal(windows(second).filter(e => e.hours === 720).length, 1);
    assert.equal(windows(second).filter(e => e.hours >= 168).length, 2);
    assert.equal(windows(second)[0].hours, site === 'linkedin' ? 48 : 50);
    assert.equal(windows(third)[0].hours, 96);
    const earlier = windows(second).filter(e => e.hours >= 168).map(e => e.searchId);
    const later = windows(third).filter(e => e.hours >= 168);
    assert.equal(later.length, 2);
    assert.ok(later.every(e => !earlier.includes(e.searchId)));
  }
  h.now.advance(50 * 24 * HOUR);
  const edited = h.repo.saveSearch({ ...searches[0], location: 'Remote' }, searches[0].id);
  assert.equal(h.sources.hoursOld(edited), 12);
  assert.equal(h.sources.hoursOld(edited, 'indeed'), 12);
  assert.equal(h.sources.hoursOld(searches[1]), 720);
  assert.equal(h.sources.hoursOld(searches[1], 'indeed'), 720);
});

test('disabled, changed and deleted searches leave the retry list', async t => {
  const h = setup(t, { respond: () => refused(403) });
  const [a, b, c] = h.add(3);
  await h.scheduler.daily();
  h.repo.saveSearch({ ...a, enabled: false }, a.id);
  h.repo.saveSearch({ ...b, keywords: 'changed' }, b.id);
  h.repo.deleteSearch(c.id);
  assert.equal(h.state().leftSearches, 0);
  assert.equal(h.state().status, 'ok');
  h.now.advance(4 * HOUR);
  assert.equal(h.scheduler.retry(), undefined);
});

test('stopping or pausing drops searches, holds descriptions for the next daily run and leaves no due retry', async t => {
  for (const action of ['stop', 'pause']) {
    const h = setup(t, { count: 1, respond: (_, calls) => {
      if (calls.length === 2) {
        if (action === 'stop') h.scheduler.cancel();
        return refused(429);
      }
    } });
    h.add(4);
    const schedules = createSchedules({ db: h.db, repo: h.repo, now: h.now,
      kinds: { search: { pause: h.scheduler.pause, run: h.scheduler.daily } } });
    const result = await h.scheduler.daily();
    if (action === 'pause') {
      assert.equal(h.state().leftSearches, 3);
      schedules.update(schedules.builtin('search').id, { enabled: false });
    } else assert.equal(result.state, 'stopped');
    assert.equal(h.state().leftSearches, 0);
    assert.equal(h.state().leftDetails, 1);
    h.now.advance(4 * HOUR);
    assert.equal(h.scheduler.retry(), undefined);
    h.now.advance(20 * HOUR);
    await h.scheduler.daily();
    assert.equal(h.state().leftDetails, 0);
    assert.equal(h.calls.filter(call => !call.key).length, 4);
  }
});

test('on the same tick scheduled applying and a continuation both start before either finishes', async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const h = setup(t, { respond: async (_, calls) => {
    if (calls.length === 1) return refused(429);
    started.resolve();
    await release.promise;
  } });
  h.add(1);
  h.repo.updateSettings({ schedule: { time: '12:00' } });
  let applying = false, retry;
  const schedules = createSchedules({ db: h.db, repo: h.repo, now: h.now, onTick: () => { retry = h.scheduler.retry(); },
    kinds: { search: { run: h.scheduler.daily }, apply_batch: { run: async () => {
      applying = true;
      await started.promise;
      release.resolve();
      return { state: 'done' };
    } } } });
  const applyJob = schedules.create({ kind: 'apply_batch', rule: { kind: 'daily', time: '10:00' } });
  await h.scheduler.daily();
  h.now.advance(3 * HOUR);
  schedules.tick();
  assert.ok(applying);
  assert.ok(retry);
  await schedules.wait();
  assert.equal((await retry).run.status, 'succeeded');
  assert.equal(schedules.get(applyJob.id).lastResult.state, 'done');
});

test('open checks count against the same batch and queued checks never send after a refusal', async t => {
  const gate = Promise.withResolvers(), ready = Promise.withResolvers();
  const h = setup(t, { respond: async ({ key }) => {
    if (!key) return new Response(page);
    ready.resolve();
    await gate.promise;
  } });
  const post = h.repo.upsertPosting(posting({ site: 'linkedin', externalId: '555', title: 'Role', jobUrl: 'https://www.linkedin.com/jobs/view/555' }));
  h.add(80);
  const daily = h.scheduler.daily();
  await ready.promise;
  const check = h.tracker.checkOne(h.repo.getPosting(post.id), { freshDays: 0 });
  gate.resolve();
  await daily;
  await check;
  assert.equal(h.calls.length, 80);
  assert.equal(h.calls.filter(c => !c.key).length, 1);
  assert.equal(h.state().leftSearches, 1);
  assert.equal(h.repo.listRuns()[0].detail.reduce((sum, entry) => sum + entry.requests, 0), 80);

  const other = setup(t, { respond: () => refused(429) });
  const client = other.sources.guard(other.http);
  const responses = await Promise.allSettled([1, 2].map(id => client.request('https://www.linkedin.com/jobs/view/' + id)));
  assert.equal(other.calls.length, 1);
  assert.equal(responses[1].reason.skipped, true);
});

test('reports rebuild on restart in either language, discard private errors, and remove only old report files', async t => {
  const dir = directory(t), now = clock(start());
  const first = setup(t, { dir, now, respond: () => refused(429) });
  first.add(1);
  first.repo.finishRun(first.repo.startRun('search', 'manual'), { status: 'failed', newCount: 3,
    detail: [{ source: 'old · google', error: 'private-key\n stack trace' }] });
  await first.scheduler.daily();
  const folder = path.join(dir, 'search-reports'), day = localDay(now()), file = path.join(folder, day + '.md');
  const zh = fs.readFileSync(file, 'utf8');
  assert.match(zh, /拒绝了请求 \(HTTP 429\)/);
  assert.match(zh, /推迟到 10:00/);
  assert.match(zh, /新增岗位 3/);
  assert.doesNotMatch(zh, /private-key|stack trace/);
  first.db.close();
  const next = setup(t, { dir, now });
  assert.deepEqual(next.runner.report.latest(), { day });
  const keep = ['2026-10-15.md', 'notes.md', '1999-12-31.md.bak', '2000-1-01.md', '2000-01-01.txt'];
  for (const name of [...keep, '2026-10-14.md']) fs.writeFileSync(path.join(folder, name), 'keep');
  next.repo.updateSettings({ language: 'en' });
  now.advance(3 * HOUR);
  await next.scheduler.retry();
  now.advance(HOUR);
  await next.scheduler.runNow();
  assert.deepEqual(fs.readdirSync(folder).sort(), [...keep, day + '.md'].sort());
  const en = fs.readFileSync(file, 'utf8');
  assert.match(en, /07:00 · LinkedIn · refused the request \(HTTP 429\), postponed until 10:00/);
  assert.match(en, /10:00–10:00 · Retry/);
  assert.match(en, /11:00–11:00 · Manual/);
  assert.doesNotMatch(en, /private-key|stack trace/);
});

test('a failed report write is logged and cannot fail a search', async t => {
  const dir = directory(t), logs = [];
  fs.writeFileSync(path.join(dir, 'search-reports'), 'occupied');
  const h = setup(t, { dir, log: line => logs.push(line) });
  h.add(1);
  const { run } = await h.scheduler.runNow();
  assert.equal(run.status, 'succeeded');
  assert.equal(h.runner.report.latest(), null);
  assert.ok(logs.some(line => line.includes('search report')));
});

test('old runs, source states, schedule-page manual trigger, explicit description and single scoring while limited', async t => {
  const now = clock(start());
  const seen = [], scored = [];
  const http = createHttp({ sleep: async () => {}, fetch: async url => {
    seen.push(url);
    if (url.includes('jobs-guest')) return new Response(cards('77', 3));
    if (seen.length === 2) return new Response('', { status: 403 });
    return new Response(page + (url.endsWith('770') ? apply : ''));
  } });
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, now, http, notify() {}, log() {},
    detectJobspy: async () => ({ available: false }),
    scorer: { status: async () => ({}), score: async id => scored.push(app.repo.getPosting(id).description) } });
  t.after(() => app.close());
  const base = await app.listen(0);
  const get = async url => (await fetch(base + '/api/' + url)).json();
  const detail = [{ source: 'old · linkedin', error: 'HTTP 429', blocked: true }, { source: 'old · indeed', found: 1, new: 0 }];
  app.repo.finishRun(app.repo.startRun('search', 'manual'), { status: 'partial', detail });
  const boot = await get('bootstrap');
  for (const data of [boot, await get('status')]) {
    assert.equal(data.searchReport, null);
    assert.deepEqual(data.sourceStates.linkedin, { status: 'ok', reason: null, retryAt: null, leftSearches: 0, leftDetails: 0, lastSuccessAt: null });
    assert.deepEqual(data.runs[0].detail, detail);
  }
  assert.deepEqual((await get('runs'))[0].detail, detail);
  const post = async url => {
    const response = await fetch(base + '/api/' + url, { method: 'POST', headers: {
      'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken }, body: '{}' });
    const body = await response.json();
    assert.ok(response.ok, JSON.stringify(body));
    return body;
  };
  app.repo.addResume({ name: 'cv', mime: 'text/plain', size: 5, text: 'Role' });
  app.repo.updateSettings({ ai: { scoreMode: 'manual' } });
  app.repo.saveSearch({ name: 'Search', keywords: 'role', sites: ['linkedin'] });
  now.advance(1000);
  await post('schedules/' + app.schedules.builtin('search').id + '/run');
  await app.schedules.wait();
  const status = await get('status');
  assert.equal(status.runs[0].trigger, 'manual');
  assert.equal(status.scheduler.lastDailyRun, null);
  assert.equal(status.sourceStates.linkedin.leftDetails, 3);
  assert.equal(status.sourceStates.linkedin.status, 'limited');
  assert.equal(seen.length, 2);
  const job = await post('postings/li-770/description');
  assert.equal(job.description, 'Job details');
  assert.equal(job.applyUrl, 'https://example.invalid/apply?a=1&b=2');
  assert.equal(seen.length, 3);
  const second = await post('postings/li-771/score');
  assert.deepEqual(scored, ['Job details']);
  assert.equal(second.applyUrl, null);
  assert.equal(seen.length, 4);
  assert.equal((await get('bootstrap')).sourceStates.linkedin.leftDetails, 1);
});

test('other searches and company boards make progress during the gap between LinkedIn searches', async t => {
  const pause = Promise.withResolvers(), resume = Promise.withResolvers(), read = Promise.withResolvers();
  const sites = [];
  const h = setup(t, { bridge: () => ({ search: async site => {
    sites.push(site);
    return { postings: [] };
  } }), respond: ({ url }) => {
    if (url.includes('greenhouse.io')) {
      read.resolve();
      return Response.json({ jobs: [null, { id: 1, title: '100', absolute_url: 'https://example.invalid/1', content: 'Details' }] });
    }
  } });
  h.add(2, ['linkedin', 'google']);
  h.repo.addCompany({ name: 'Board', ats: 'greenhouse', slug: 'test' });
  h.http.sleep = async ms => { if (ms >= 20000) { pause.resolve(); await resume.promise; } };
  const daily = h.scheduler.daily();
  await Promise.all([pause.promise, read.promise]);
  assert.equal(h.calls.filter(c => c.key).length, 1);
  assert.deepEqual(sites, ['google', 'google']);
  resume.resolve();
  await daily;
  assert.equal(h.calls.filter(c => c.key).length, 2);
  assert.equal(h.repo.listPostings().total, 1);
});

test('closing mid-retry and reopening at the same clock time keeps only uncommitted work due', async t => {
  const dir = directory(t), now = clock(start());
  const h = setup(t, { dir, now, respond: (_, calls) => {
    if (calls.length === 1) return refused(429);
    if (calls.length === 3) h.scheduler.close();
  } });
  h.add(4);
  await h.scheduler.daily();
  now.advance(3 * HOUR);
  const retry = await h.scheduler.retry();
  assert.equal(retry.cancelled, true);
  assert.equal(h.state().leftSearches, 3);
  h.db.close();
  const next = setup(t, { dir, now });
  await next.scheduler.retry();
  assert.deepEqual(next.calls.map(c => c.key), ['101', '102', '103']);
  assert.equal(next.state().status, 'ok');
});

test('a clean retry scores new descriptions without a limit, and notifies only on a strong match', async t => {
  for (const score of [74, 75]) {
    const h = setup(t, { score, count: 2, respond: (_, calls) => calls.length === 1 ? refused(429) : null });
    h.add(2);
    h.repo.addResume({ name: 'cv', mime: 'text/plain', size: 4, text: 'Role' });
    h.repo.updateSettings({ ai: { maxPerRun: 0 }, notifications: { minScore: 75 } });
    await h.scheduler.daily();
    assert.equal(h.scores.length, 0);
    h.now.advance(3 * HOUR);
    const { run } = await h.scheduler.retry();
    assert.equal(run.scored, 4);
    assert.equal(h.scores[0].limit, 0);
    assert.equal(h.notes.length, score === 75 ? 1 : 0);
  }
});

test('a refused wide search only records the look when the retry succeeds', async t => {
  let refuse;
  const h = setup(t, { respond: ({ key }) => key === refuse ? refused(429) : null });
  const searches = h.add(8);
  await h.scheduler.daily();
  h.now.advance(24 * HOUR);
  const last = searches.at(-1);
  refuse = searches.at(-2).keywords;
  await h.scheduler.daily();
  const lookup = () => h.repo.getMeta('linkedinSuccess:' + last.id);
  assert.equal(lookup().month, undefined);
  assert.equal(h.state().leftSearches, 2);
  refuse = null;
  h.now.advance(3 * HOUR);
  await h.scheduler.retry();
  assert.equal(lookup().month, h.now().toISOString());
  assert.equal(lookup().week, lookup().month);
  assert.equal(h.repo.getMeta('linkedinSuccess:' + searches.at(-2).id).week, lookup().week);
});

test('schedule-page run now during a scheduled search is a separate manual run', async t => {
  const first = Promise.withResolvers(), release = Promise.withResolvers();
  const h = setup(t, { respond: async (_, calls) => {
    if (calls.length === 1) { first.resolve(); await release.promise; }
  } });
  h.add(1);
  const schedules = createSchedules({ db: h.db, repo: h.repo, now: h.now, kinds: { search: { run: h.scheduler.daily } } });
  const schedule = schedules.builtin('search');
  h.now.set(schedule.nextRunAt);
  schedules.tick();
  await first.promise;
  schedules.runNow(schedule.id);
  release.resolve();
  await schedules.wait();
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.repo.runsOn(h.now()).map(row => row.trigger), ['schedule', 'manual']);
  assert.equal(h.updates.length, 2);
});
