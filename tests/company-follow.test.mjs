import test from 'node:test';
import assert from 'node:assert/strict';
import { clock, fakeHttp, memoryRepo } from './helpers.mjs';
import { createSearchRunner } from '../server/jobs/search-runner.mjs';
import { renderSearchReport } from '../server/jobs/search-report.mjs';
import { localDay } from '../server/jobs/scheduler.mjs';
import { posting } from '../server/jobs/normalize.mjs';

const day = 864e5;
const follow = run => run.detail.find(entry => entry.kind === 'follow');
const listing = (slug, name) => ({ body: { jobs: [
  { id: 1, company_name: name, title: 'Analyst', absolute_url: `https://job-boards.greenhouse.io/${slug}/jobs/1` },
] } });

function setup(t, routes = []) {
  const now = clock(new Date(2026, 11, 8, 12));
  const { repo, db } = memoryRepo(now);
  t.after(() => db.close());
  const { http, calls, sleeps } = fakeHttp(routes);
  const runner = () => createSearchRunner({ repo, http, now, log() {} });
  const search = runner();
  const run = async (options = {}) => (await search.run({ trigger: 'schedule', ...options })).run;
  let seq = 0;
  function add(company, fields = {}, status = 'new') {
    const { id } = repo.upsertPosting(posting({ site: 'manual', title: 'Engineer', company,
      externalId: ++seq, jobUrl: 'https://example.org/postings/' + seq, ...fields }));
    if (status !== 'new') repo.setPostingStatus(id, status);
    return id;
  }
  return { repo, db, run, runner, now, calls, sleeps, add };
}

test('39 linked boards are read once in the same run, 404 is removed and 500 recovers on the next run', async t => {
  let first = true;
  const { repo, run, now, calls, sleeps, add } = setup(t, [
    ['boards-api.greenhouse.io', url => {
      const slug = new URL(url).pathname.split('/')[3];
      if (slug === 'example2') return { status: 404 };
      if (slug === 'example3' && first) return { status: 500 };
      return listing(slug, slug === 'example1' ? 'Example Labs' : undefined);
    }],
  ]);
  repo.saveSearch({ name: 'Analyst', keywords: 'Analyst', sites: [] });
  for (let i = 1; i <= 39; i++) {
    const url = `https://job-boards.greenhouse.io/example${i}/jobs/123`;
    add('Example ' + i, i % 2 ? { jobUrl: url } : { applyUrl: url });
  }
  const result = await run();
  assert.equal(result.status, 'partial');
  assert.equal(result.found, 37);
  assert.equal(result.newCount, 37);
  assert.equal(result.detail.filter(e => e.companyId).length, 39);
  assert.equal(result.detail.filter(e => e.status === 'error').length, 2);
  assert.equal(calls.length, 39);
  assert.equal(new Set(calls.map(c => c.url)).size, 39);
  assert.deepEqual(sleeps, Array(38).fill(800));
  const companies = repo.listCompanies();
  assert.equal(companies.length, 38);
  assert.ok(companies.every(c => c.enabled && c.addedBy === 'link'));
  assert.equal(companies.find(c => c.slug === 'example1').name, 'Example Labs');
  assert.equal(companies.find(c => c.slug === 'example3').name, 'Example 3');
  assert.equal(repo.companyCheck('board:greenhouse/example2'), 'none');
  assert.equal(repo.companyCheck('board:greenhouse/example1'), 'followed');
  assert.deepEqual(follow(result), {
    source: 'companies', site: null, kind: 'follow', status: 'ok', added: 38, looked: 0,
    names: companies.slice(0, 20).map(c => c.name), at: now().toISOString(), requests: 0,
    searchId: null, searchName: null, companyId: null, raw: 0, filtered: 0, known: 0, new: 0, found: 0,
    hours: null, retryAt: null, reason: null, warnings: [],
  });
  assert.deepEqual(follow(repo.listRuns(1)[0]), follow(result));
  first = false;
  calls.length = 0;
  now.advance(day);
  const next = await run();
  assert.equal(next.status, 'succeeded');
  assert.equal(next.newCount, 1);
  assert.equal(follow(next), undefined);
  assert.equal(calls.length, 38);
  assert.equal(new Set(calls.map(c => c.url)).size, 38);
  assert.ok(!calls.some(c => c.url.includes('/example2/')));
  assert.deepEqual(repo.undoAutoCompanies(), { removed: 38, companies: [] });
  assert.equal(repo.getPosting('gh-example1-1').title, 'Analyst');
  calls.length = 0;
  assert.equal(follow(await run()), undefined);
  assert.deepEqual([repo.listCompanies(), calls], [[], []]);
});

test('only full runs use links, respecting age, dismissal, source, valid slugs, board case and pauses', async t => {
  const { repo, run, now, calls, add } = setup(t, [
    ['api.lever.co', { body: [] }], ['api.ashbyhq.com', { body: { jobs: [] } }],
    ['boards-api.greenhouse.io', { status: 410 }],
  ]);
  const paused = repo.addCompany({ ats: 'lever', name: 'Example Co', slug: 'Paused' });
  repo.setCompanyEnabled(paused.id, false);
  add('Old', { applyUrl: 'https://jobs.lever.co/old/1' });
  now.advance(1);
  add('Boundary', { applyUrl: 'https://jobs.lever.co/boundary/1' });
  now.advance(day * 60);
  add('Dismissed', { applyUrl: 'https://jobs.lever.co/dismissed/1' }, 'dismissed');
  add('Earlier board', { site: 'ashby', applyUrl: 'https://jobs.lever.co/other/1' });
  add('Invalid', { applyUrl: 'https://boards.greenhouse.io/EMBED', jobUrl: 'https://jobs.lever.co/Bad%20Name' });
  add('Duplicate', { applyUrl: 'https://jobs.lever.co/paused/1', jobUrl: 'https://jobs.ashbyhq.com/nIMBus/1' });
  add('Nimbus Analytics', { jobUrl: 'https://jobs.ashbyhq.com/Nimbus/1', applyUrl: 'https://job-boards.greenhouse.io/gone' });
  add('Saved', {}, 'saved');
  for (const options of [{ trigger: 'manual', companyIds: [paused.id] }, { trigger: 'manual', searchIds: ['part'] },
    { trigger: 'spread', only: { linkedin: [] } }, { trigger: 'retry', only: { glassdoor: [] } }]) {
    assert.equal(follow(await run(options)), undefined);
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(repo.listCompanies().map(c => c.id), [paused.id]);
  const manual = await run({ trigger: 'manual' });
  assert.equal(follow(manual).added, 2);
  assert.equal(follow(manual).looked, 0);
  assert.equal(calls.length, 3);
  assert.deepEqual(repo.listCompanies().map(c => [c.slug, c.enabled]), [['boundary', true], ['Paused', false], ['Nimbus', true]]);
  assert.equal(repo.companyCheck('board:greenhouse/gone'), 'none');
  assert.equal(follow(await run({ trigger: 'manual' })), undefined);
  assert.equal(calls.length, 5);
});

test('25 saved and applied companies take three local days, newest first, across restarts and repeated schedules', async t => {
  const { repo, run, runner, now, calls, add, sleeps } = setup(t);
  for (let i = 1; i <= 25; i++) {
    now.advance(1000);
    if (i % 2 === 0) repo.createApplication({ company: 'Example' + i, title: 'Analyst' });
    else add('Example' + i, {}, 'saved');
  }
  add('EXAMPLE25, Inc.', { companyUrl: 'https://www.linkedin.com/company/example25' }, 'saved');
  add('New company');
  now.set(new Date(2026, 11, 8, 23, 59));
  assert.equal(follow(await run({ trigger: 'manual' })), undefined);
  assert.equal(calls.length, 0);
  for (const [i, count] of [10, 10, 5].entries()) {
    if (i) now.set(new Date(2026, 11, 8 + i, 0, 1));
    const before = calls.length;
    const { looked, added, requests, names } = follow(await run());
    assert.deepEqual({ looked, added, requests, names }, { looked: count, added: 0, requests: count * 3, names: [] });
    assert.equal(repo.getMeta('companyLookups').count, count);
    assert.equal(follow((await runner().run({ trigger: 'schedule' })).run), undefined);
    assert.equal(calls.length - before, count * 3);
  }
  assert.deepEqual(calls.filter(c => c.url.includes('greenhouse.io')).map(c => new URL(c.url).pathname.split('/')[3]),
    Array.from({ length: 25 }, (_, i) => 'example' + (25 - i)));
  assert.deepEqual(sleeps, Array(72).fill(800));
  assert.equal(repo.companyCheck('name:example25'), 'none');
  now.advance(day);
  assert.equal(follow(await run()), undefined);
  assert.equal(calls.length, 75);
});

test('a guessed board needs its own matching name, even when jobs are open', async t => {
  const { repo, run, calls, add } = setup(t, [
    ['boards-api.greenhouse.io', listing('nimbus', 'Nimbus Labs')],
    ['api.lever.co', { body: [] }], ['jobs.lever.co', { body: '<title>Nimbus Analytics Jobs</title>' }],
    ['api.ashbyhq.com', { body: { jobs: [] } }], ['jobs.ashbyhq.com', { body: '<title>Jobs at Another Example</title>' }],
  ]);
  add('Nimbus', {}, 'saved');
  const result = await run();
  assert.equal(follow(result).requests, 5);
  assert.equal(repo.companyCheck('name:nimbus'), 'none');
  assert.deepEqual(repo.listCompanies(), []);
  assert.equal(follow(await run()), undefined);
  assert.equal(calls.length, 5);
});

test('a saved posting pointing at a renamed board needs no name lookup, including after undo', async t => {
  const { repo, add, run, calls, now } = setup(t, [
    ['boards-api.greenhouse.io', { body: { jobs: [
      null, { company_name: 'Unreadable' }, ...listing('example', 'Example Labs').body.jobs,
    ] } }],
  ]);
  add('Example Analytics', { applyUrl: 'https://job-boards.greenhouse.io/example/jobs/123' }, 'saved');
  const result = await run();
  assert.deepEqual(follow(result).names, ['Example Labs']);
  assert.equal(follow(result).looked, 0);
  assert.equal(calls.length, 1);
  assert.equal(repo.undoAutoCompanies().removed, 1);
  now.advance(day);
  assert.equal(follow(await run()), undefined);
  assert.equal(calls.length, 1);
});

test('a missing website falls back to guesses and a declined board cannot return under another name', async t => {
  const { repo, add, run, calls } = setup(t, [
    ['https://example.org/old', { status: 410 }],
    ['boards-api.greenhouse.io/v1/boards/example/', listing('example', 'Example Co')],
    ['https://nimbus.example/', { body: '<a href="https://jobs.lever.co/EXAMPLELABS">Careers</a>' }],
  ]);
  const old = repo.addCompany({ name: 'Example Labs', ats: 'lever', slug: 'examplelabs' });
  repo.deleteCompany(old.id);
  add('Example', { companyUrl: 'example.org/old' }, 'saved');
  add('Nimbus', { companyUrl: 'nimbus.example' }, 'saved');
  const result = follow(await run());
  assert.deepEqual([result.looked, result.names, result.requests], [2, ['Example'], 3]);
  assert.equal(calls.length, 3);
  assert.equal(repo.companyCheck('board:lever/examplelabs'), 'declined');
});

test('a board refusal stops name lookups through a restart and the next day retries the refused name', async t => {
  let refused = true;
  const { repo, run, runner, now, calls, add } = setup(t, [
    ['boards-api.greenhouse.io/v1/boards/nimbus/', listing('nimbus', 'Nimbus')],
    ['api.lever.co/v0/postings/example?', { body: [] }],
    ['jobs.lever.co/example', () => refused ? { status: 429 } : { body: '<title>Example Co</title>' }],
  ]);
  add('Later', {}, 'saved');
  add('Example Co', {}, 'saved');
  add('Nimbus', {}, 'saved');
  const first = follow(await run());
  assert.deepEqual([first.added, first.looked, first.requests], [1, 2, 4]);
  assert.equal(repo.companyCheck('name:example'), undefined);
  assert.equal(repo.companyCheck('name:later'), undefined);
  assert.equal(calls.length, 4);
  refused = false;
  const repeated = (await runner().run({ trigger: 'schedule' })).run;
  assert.equal(follow(repeated), undefined);
  assert.equal(calls.length, 5, 'the board already followed is still read');
  now.advance(day);
  const retry = follow(await run());
  assert.deepEqual([retry.added, retry.looked, retry.requests], [1, 2, 6]);
  assert.equal(repo.companyCheck('name:example'), 'followed');
  assert.equal(repo.companyCheck('name:later'), 'none');
});

test('a failed website or network request affects only that name and leaves it for a later day', async t => {
  let offline = true;
  const { repo, run, now, calls, add } = setup(t, [
    ['https://nimbus.example/', { status: 403 }],
    ['boards-api.greenhouse.io/v1/boards/nimbus/', listing('nimbus', 'Nimbus')],
    ['boards-api.greenhouse.io/v1/boards/example/', () => offline ? new Error('offline') : listing('example', 'Example Co')],
    ['api.ashbyhq.com/posting-api/job-board/other?', { body: { jobs: [] } }],
    ['jobs.ashbyhq.com/other', () => offline ? { status: 500 } : { body: '<title>Jobs at Other</title>' }],
    ['boards-api.greenhouse.io/v1/boards/later/', listing('later', 'Later')],
  ]);
  add('Later', {}, 'saved');
  add('Other', {}, 'saved');
  add('Example', {}, 'saved');
  add('Nimbus', { companyUrl: 'nimbus.example' }, 'saved');
  const result = follow(await run());
  assert.deepEqual([result.looked, result.names], [4, ['Later', 'Nimbus']], 'a website that refuses leaves the name to go by');
  assert.equal(calls.filter(c => c.url.includes('nimbus.example')).length, 1);
  for (const key of ['other', 'example']) assert.equal(repo.companyCheck('name:' + key), undefined);
  offline = false;
  assert.equal(follow(await run()), undefined);
  now.advance(day);
  const next = follow(await run());
  assert.deepEqual([next.looked, next.names], [2, ['Example', 'Other']]);
});

test('a later 404 does not undo an established follow, and a refused board leaves other hosts running', async t => {
  let first = true;
  const { repo, run, now, add } = setup(t, [
    ['api.lever.co', () => ({ status: first ? 429 : 404 })],
    ['api.ashbyhq.com', () => first ? { body: { jobs: [] } } : { status: 404 }],
  ]);
  add('A', { jobUrl: 'https://jobs.lever.co/first' });
  add('B', { jobUrl: 'https://jobs.lever.co/deferred' });
  add('C', { jobUrl: 'https://jobs.ashbyhq.com/another' });
  add('Saved', {}, 'saved');
  const result = await run();
  assert.deepEqual(result.detail.filter(e => e.companyId).map(e => e.status), ['limited', 'deferred', 'ok']);
  assert.equal(follow(result).looked, 0);
  assert.equal(repo.companyCheck('board:lever/deferred'), undefined);
  first = false;
  now.advance(day);
  assert.equal(follow(await run()).looked, 1);
  assert.equal(repo.companyCheck('board:lever/deferred'), 'none');
  assert.deepEqual(repo.listCompanies().map(c => c.slug), ['first', 'another']);
});

test('name lookup proceeds after the other boards while the LinkedIn queue is still reading', async t => {
  const gate = Promise.withResolvers();
  const { repo, run, add, calls } = setup(t, [
    ['linkedin.com', async () => { await gate.promise; return { body: '' }; }],
    ['api.lever.co', { body: [] }],
    ['boards-api.greenhouse.io', () => { gate.resolve(); return listing('example', 'Example Co'); }],
  ]);
  repo.saveSearch({ name: 'Analyst', keywords: 'Analyst', sites: ['linkedin'] });
  add('Linked', { applyUrl: 'https://jobs.lever.co/link' });
  add('Example Co', {}, 'saved');
  const result = await run();
  assert.deepEqual(calls.map(c => new URL(c.url).host), ['www.linkedin.com', 'api.lever.co', 'boards-api.greenhouse.io']);
  assert.deepEqual(follow(result).names, ['Example Co', 'Linked']);
  assert.equal(follow(result).requests, 1);
  assert.equal(repo.getMeta('linkedinRequests').count, 1);
});

test('stopping during a name lookup keeps earlier results without a permanent miss', async t => {
  const stop = new AbortController();
  const { repo, run, add, calls } = setup(t, [
    ['boards-api.greenhouse.io/v1/boards/first/', listing('first', 'First')],
    ['boards-api.greenhouse.io', () => { stop.abort(); return { status: 404 }; }],
  ]);
  add('Last', {}, 'saved');
  add('Next', {}, 'saved');
  add('First', {}, 'saved');
  const result = await run({ signal: stop.signal });
  assert.equal(result.status, 'partial');
  assert.equal(calls.length, 2);
  assert.deepEqual(follow(result).names, ['First']);
  assert.equal(repo.companyCheck('name:next'), undefined);
  assert.equal(repo.companyCheck('name:last'), undefined);
});

test('a company website and verified names add boards for the next run and produce one daily report line', async t => {
  const { repo, run, now, calls, sleeps, add } = setup(t, [
    ['https://example.org/company', { body: '<a href="https://jobs.lever.co/different-slug">Jobs</a>' }],
    ['boards-api.greenhouse.io/v1/boards/examplelabs/', listing('examplelabs', 'Example Labs LLC')],
    ['api.lever.co/v0/postings/nimbus?', { body: [] }],
    ['jobs.lever.co/nimbus', { body: '<title>NIMBUS, Inc. - Careers</title>' }],
    ['api.ashbyhq.com/posting-api/job-board/exampletools?', { body: { jobs: [] } }],
    ['jobs.ashbyhq.com/exampletools', { body: '<title>Jobs at EXAMPLE Tools</title>' }],
    ['api.lever.co/v0/postings/different-slug?', { body: [] }],
  ]);
  const id = add('Example Co', { companyUrl: 'https://example.org/company' });
  repo.createApplication({ company: 'Example Co', title: 'Analyst', postingId: id });
  add('Nimbus', { companyUrl: 'https://www.indeed.com/cmp/nimbus' }, 'saved');
  add('Example Tools', {}, 'saved');
  add('Example Labs', {}, 'saved');
  add('Linked', { applyUrl: 'https://jobs.lever.co/link' });
  const result = await run();
  assert.equal(result.detail.filter(entry => entry.kind === 'follow').length, 1);
  const entry = follow(result);
  assert.deepEqual([entry.added, entry.looked, entry.requests], [4, 4, calls.length - 1]);
  assert.deepEqual(entry.names, ['Example Co', 'Example Labs', 'Example Tools', 'Nimbus']);
  assert.equal(calls.filter(c => c.url.includes('example.org/company')).length, 1);
  assert.ok(!calls.some(c => /indeed|different-slug/.test(c.url)));
  assert.deepEqual(sleeps, Array(calls.length - 1).fill(800));
  assert.equal(repo.companyCheck('name:nimbus'), 'followed');
  assert.equal(repo.companyCheck('board:lever/different-slug'), 'followed');
  assert.ok(repo.listCompanies().every(c => c.addedBy === 'name'));
  calls.length = 0;
  const second = await run();
  assert.equal(follow(second), undefined);
  assert.equal(calls.length, 4);
  assert.ok(calls.some(c => c.url.includes('/different-slug?')));
  const report = language => renderSearchReport({ day: localDay(now()), language, states: {}, runs: [result, second] });
  assert.ok(report('en').includes('Companies followed automatically 4 · Looked up by name 4 · Requests ' + entry.requests));
  assert.ok(report('zh').includes('自动关注公司 4 · 按名称查找 4 · 请求 ' + entry.requests));
  assert.ok(!report('en').includes('Nimbus'));
  assert.deepEqual(repo.undoAutoCompanies(), { removed: 4, companies: [] });
  now.advance(day);
  calls.length = 0;
  add('Nimbus, LLC', { applyUrl: 'https://jobs.lever.co/new-slug' });
  assert.equal(follow(await run()), undefined);
  assert.deepEqual(calls, []);
});

test('a company the user follows by hand is no longer one of the automatic ones', async t => {
  const { repo } = setup(t);
  const auto = repo.addCompany({ name: 'Example', ats: 'lever', slug: 'example', addedBy: 'link' });
  repo.addCompany({ name: 'Nimbus', ats: 'lever', slug: 'nimbus', addedBy: 'name' });
  assert.equal(repo.addCompany({ name: 'Example', ats: 'lever', slug: 'example', addedBy: 'link' }).addedBy, 'link');
  assert.equal(repo.addCompany({ name: 'Example', ats: 'lever', slug: 'Example' }).addedBy, null);
  const left = repo.undoAutoCompanies();
  assert.deepEqual([left.removed, left.companies.map(company => company.id)], [1, [auto.id]]);
});
