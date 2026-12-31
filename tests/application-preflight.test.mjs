import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreflight } from '../server/assistant/preflight.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { clock, memoryRepo } from './helpers.mjs';

const job = (id, url = 'https://jobs.example.org/' + id) => ({ id, jobUrl: url, title: 'Analyst ' + id, site: 'manual' });
const missing = (url, status = 404) => ({ page: { id: 'tab', url, title: 'Not Found' }, status, facts: { applyOpen: false } });
const live = url => ({ page: { id: 'tab', url, title: 'Apply' } });

function setup(items, { wait, sources = [] } = {}) {
  const now = clock('2026-12-30T10:00:00Z');
  const records = new Map([...items, ...sources].map(item => [item.id, { ...item }]));
  const cache = new Map(), applied = new Set(), waits = [];
  const repo = {
    stillCurrent: item => records.get(item.id).jobUrl === item.jobUrl && records.get(item.id).applyUrl === item.applyUrl,
    applicationForPosting: id => applied.has(id) ? { id } : null,
    postingCache: id => cache.get(id),
    cachePosting(id, state) { cache.set(id, state); },
    postingSources: () => sources,
    hasApplicationForSource: (id, { again }) => applied.has(id) && !again,
    closePostings(entries) {
      const closedAt = now().toISOString();
      for (const { id } of entries) {
        records.get(id).closedAt = closedAt;
        cache.set(id, 'closed');
      }
      return { closed: true, changed: true, closedAt, ids: entries.map(item => item.id) };
    },
    holdPosting(id, { closedAt }) {
      const posting = records.get(id);
      if (posting.closedAt !== closedAt) return { changed: false };
      posting.closedAt = null;
      cache.set(id, 'unknown');
      return { changed: true };
    },
  };
  const preflight = createPreflight({ repo, now, wait: wait || (async ms => waits.push(ms)) });
  return { preflight, waits, records, cache, applied, now };
}

test('a healthy job opens once and the very same browser result is available to the assistant', async () => {
  const posting = job('normal');
  const { preflight, waits } = setup([posting]);
  const opened = live(posting.jobUrl), calls = [];
  const result = await preflight({ posting, open: url => { calls.push(url); return opened; } });
  assert.equal(result.outcome, 'open');
  assert.equal(result.page, opened);
  assert.deepEqual(calls, [posting.jobUrl]);
  assert.deepEqual(waits, []);
});

for (const status of [404, 410]) test(status + ' needs two readings of the same job before closing', async () => {
  const posting = job('obsolete');
  const { preflight, waits, records } = setup([posting]);
  const calls = [];
  const result = await preflight({ posting, open: (url, opts) => { calls.push([url, opts]); return missing(url, status); } });
  assert.equal(result.outcome, 'gone');
  assert.equal(result.reason, `The job's page answered ${status}.`);
  assert.equal(result.dropped, true);
  assert.deepEqual(waits, [1500]);
  assert.deepEqual(calls, [[posting.jobUrl, undefined], [posting.jobUrl, { replace: true }]]);
  const again = await preflight({ posting: records.get(posting.id), open: () => assert.fail('cache hit opened a tab') });
  assert.equal(again.outcome, 'gone');
  assert.equal(again.page, null);
});

test('a delayed recovery or an enabled Apply on a 404 keeps the posting open', async () => {
  const posting = job('temporary');
  for (const second of [live(posting.jobUrl), { ...missing(posting.jobUrl), facts: { applyOpen: true } }]) {
    const { preflight, waits, records } = setup([posting]);
    const pages = [missing(posting.jobUrl), second];
    const result = await preflight({ posting, open: () => pages.shift() });
    assert.equal(result.page, second);
    assert.equal(result.outcome, 'open');
    assert.equal(result.uncertain, false);
    assert.deepEqual(waits, [1500]);
    assert.ok(!records.get(posting.id).closedAt);
  }
});

test('unread, blocked, redirected, sign-in and challenge pages cannot confirm a closure', async () => {
  const posting = job('pending');
  const base = missing(posting.jobUrl);
  const overrides = [
    { status: 403 }, { status: 429 }, { status: 502 }, { status: 503 },
    { facts: null }, { facts: {} }, { facts: { applyOpen: false, read: false } },
    { page: { ...base.page, loading: true } }, { page: { ...base.page, stuck: true } },
    { note: 'The page is still loading.' },
    { page: { ...base.page, title: 'Access denied' } },
    { page: { ...base.page, title: 'Sign-in required' } },
    { page: { ...base.page, title: 'Just a moment…' } },
    { page: { ...base.page, title: 'Verify you are a human' } },
    { facts: { applyOpen: false, title: 'Verify you are human' } },
    { facts: { applyOpen: false, headline: 'Too many requests' } },
    { facts: { applyOpen: false, human: true } },
    { facts: { applyOpen: false, gate: true } },
    { page: { url: 'https://jobs.example.org/login?next=/pending' } },
    { page: { url: 'https://jobs.example.org/elsewhere' } },
    { page: { url: 'https://example.net/pending' } },
  ];
  for (const fields of overrides) {
    const { preflight, waits, records } = setup([posting]);
    const result = await preflight({ posting, open: () => ({ ...base, ...fields }) });
    assert.equal(result.outcome, 'open', JSON.stringify(fields));
    assert.equal(result.uncertain, true);
    assert.ok(!records.get(posting.id).closedAt);
    assert.equal(waits.length, 0);
  }
});

test('cancellation, a changed URL or a fresh submission invalidates a pending check', async () => {
  for (const action of ['cancel', 'changed', 'sent']) {
    const posting = job('stale');
    const stop = new AbortController();
    let count = 0;
    const { preflight, records, applied } = setup([posting], { wait: async () => {
      if (action === 'cancel') stop.abort();
      if (action === 'changed') records.get(posting.id).applyUrl = 'https://jobs.example.org/new';
      if (action === 'sent') applied.add(posting.id);
    } });
    const value = preflight({ posting, signal: stop.signal, open: url => { count++; return missing(url); } });
    if (action === 'cancel') await assert.rejects(value, { name: 'AbortError' });
    else assert.equal((await value).outcome, 'needs-user');
    assert.equal(count, 1);
    assert.ok(!records.get(posting.id).closedAt);
  }
});

test('an already tracked posting is never closed, including on explicit reapplication', async () => {
  const posting = job('tracked');
  const { preflight, records, applied } = setup([posting]);
  applied.add(posting.id);
  for (const again of [false, true]) {
    const result = await preflight({ posting, again, open: url => { assert.ok(again); return missing(url); } });
    assert.equal(result.outcome, 'needs-user');
    assert.ok(!records.get(posting.id).closedAt);
  }
});

test('a saved verified alternate can replace a failed URL without closing the original or changing its identity', async () => {
  const posting = job('lost');
  const other = { ...job('twin', 'https://careers.example.org/jobs/455'), safeToSwitch: true };
  const { preflight, records } = setup([posting], { sources: [other] });
  const urls = [];
  const result = await preflight({ posting, open: (url, options) => {
    urls.push(url);
    if (url === posting.jobUrl) return missing(url);
    assert.equal(options.replace, true);
    return { ...live(url), facts: { headline: posting.title } };
  } });
  assert.equal(result.outcome, 'open');
  assert.equal(result.switched, true);
  assert.equal(result.sourceId, other.id);
  assert.equal(result.page.page.url, other.jobUrl);
  assert.ok(!records.get(posting.id).closedAt);
  assert.deepEqual(urls, [posting.jobUrl, posting.jobUrl, other.jobUrl]);
});

test('a weak, fenced, tracked or uncertain alternate cannot replace the job', async () => {
  for (const kind of ['weak', 'fence', 'tracked', 'login', 'changed']) {
    const posting = job('lost');
    const other = { ...job('twin'), safeToSwitch: kind !== 'weak' };
    const { preflight, records, applied } = setup([posting], { sources: [other] });
    if (kind === 'tracked') applied.add(other.id);
    let otherTries = 0;
    const result = await preflight({ posting, canSwitch: () => kind !== 'fence', open: url => {
      if (url === posting.jobUrl) return missing(url);
      otherTries++;
      if (kind === 'changed') records.get(posting.id).jobUrl += '/another-role';
      return live(kind === 'login' ? 'https://jobs.example.org/login' : url);
    } });
    assert.equal(result.outcome, 'needs-user', kind);
    assert.equal(otherTries, ['login', 'changed'].includes(kind) ? 1 : 0);
    assert.ok(!records.get(posting.id).closedAt);
  }
});

test('a duplicate destination is checked only twice and all confirmed bad sources close together', async () => {
  const posting = job('lost');
  const sources = [{ ...job('twin'), safeToSwitch: true }, { ...job('another', posting.jobUrl), safeToSwitch: true }];
  const { preflight, waits, records } = setup([posting], { sources });
  const urls = [];
  const result = await preflight({ posting, open: url => { urls.push(url); return missing(url); } });
  assert.deepEqual(urls, [posting.jobUrl, posting.jobUrl, sources[0].jobUrl, sources[0].jobUrl]);
  assert.deepEqual(waits, [1500, 1500]);
  assert.ok(result.closed);
  assert.equal(result.outcome, 'gone');
  for (const item of [posting, ...sources]) assert.equal(records.get(item.id).closedAt, result.closedAt);
});

test('the third distinct double failure holds the first two for review and starts a bounded site cooldown', async () => {
  const jobs = ['a', 'b', 'c', 'd'].map(id => job(id));
  const { preflight, records, now, cache } = setup(jobs);
  const run = posting => preflight({ posting, open: url => missing(url) });
  assert.equal((await run(jobs[0])).outcome, 'gone');
  assert.equal((await run(jobs[1])).outcome, 'gone');
  const third = await run(jobs[2]);
  assert.equal(third.outcome, 'needs-user');
  assert.deepEqual(third.reviewIds.sort(), ['a', 'b']);
  for (const item of jobs.slice(0, 3)) {
    assert.ok(!records.get(item.id).closedAt);
    assert.equal(cache.get(item.id), 'unknown');
  }
  const held = await preflight({ posting: jobs[3], open: () => assert.fail('opened during cooldown') });
  assert.equal(held.outcome, 'needs-user');
  now.advance(15 * 60000);
  const after = await preflight({ posting: jobs[3], open: live });
  assert.equal(after.outcome, 'open');
});

test('outage protection is per employer on a shared portal and resets after a normal response', async () => {
  for (const make of [
    (id, tenant) => 'https://jobs.lever.co/' + tenant + '/' + id,
    (id, tenant) => 'https://boards.greenhouse.io/embed/job_app?for=' + tenant + '&token=' + id,
    (id, tenant) => 'https://career4.successfactors.com/career?Company=' + tenant + '&job=' + id,
    (id, tenant) => 'https://' + tenant + '.wd5.myworkdayjobs.com/jobs/' + id,
  ]) {
    const jobs = ['a', 'b', 'c', 'd', 'e'].map(id => job(id, make(id, id === 'c' ? 'two' : 'one')));
    const { preflight } = setup(jobs);
    const run = p => preflight({ posting: p, open: url => missing(url) });
    for (const item of jobs.slice(0, 3)) assert.equal((await run(item)).outcome, 'gone');
    assert.equal((await preflight({ posting: jobs[3], open: live })).outcome, 'open');
    assert.equal((await run(jobs[4])).outcome, 'gone');
  }
});

test('a parallel late response cannot close another job after the site is held', async () => {
  const jobs = ['a','b','c','d'].map(id => job(id));
  const first = Promise.withResolvers();
  const { preflight, records } = setup(jobs);
  const late = preflight({ posting: jobs[0], open: async url => { await first.promise; return missing(url); } });
  await Promise.all(jobs.slice(1).map(posting => preflight({ posting, open: url => missing(url) })));
  first.resolve();
  assert.equal((await late).outcome, 'needs-user');
  for (const row of records.values()) assert.ok(!row.closedAt);
});

function session(t) {
  const now = clock('2026-12-30T10:00:00Z');
  const { repo, db } = memoryRepo(now);
  t.after(() => db.close());
  const add = (site, externalId, jobUrl, extra = {}) => {
    const input = posting({ site, externalId, company: 'Example', title: 'Data Analyst', location: 'Austin, TX', jobUrl, ...extra });
    return repo.getPosting(repo.upsertPosting(input).id);
  };
  const preflight = createPreflight({ repo, now, wait: async () => {} });
  return { preflight, repo, add, now, db };
}

test('only verified saved postings can replace a dead link and an application on a sibling prevents another try', async t => {
  const { preflight, repo, add } = session(t);
  const original = add('manual', 'first', 'https://jobs.example.org/posting?reqId=R-3141');
  const unrelated = add('linkedin', 'second', 'https://employer.example.org/posting?reqId=R-7743');
  const alternate = add('indeed', 'third', 'https://jobs.example.net/positions/R-3141');
  const calls = [];
  const result = await preflight({ posting: original, open: url => {
    calls.push(url);
    return url === original.jobUrl ? missing(url) : { ...live(url), facts: { headline: 'Data Analyst at Example' } };
  } });
  assert.deepEqual(calls, [original.jobUrl, original.jobUrl, alternate.jobUrl]);
  assert.equal(result.outcome, 'open');
  assert.equal(result.sourceId, alternate.id);
  assert.equal(result.switched, true);
  assert.equal(repo.getPosting(original.id).closedAt, null);
  assert.equal(repo.getPosting(alternate.id).duplicateOf, original.id);
  assert.equal(repo.getPosting(unrelated.id).closedAt, null);
  repo.createApplication({ postingId: alternate.id, company: 'Example', title: 'Data Analyst' });
  const repeat = await preflight({ posting: original, open: () => assert.fail('tried to apply twice') });
  assert.equal(repeat.outcome, 'needs-user');
});

test('matching saved IDs cannot substitute for evidence on the actual alternate page', async t => {
  for (const headline of ['', 'Accountant at Other', 'Data Analyst at Other', 'Data Analyst']) {
    const { preflight, repo, add } = session(t);
    const original = add('manual', 'one', 'https://jobs.example.org/jobs/R-3141');
    add('linkedin', 'other', 'https://careers.example.org/jobs/R-3141');
    const result = await preflight({ posting: original, open: url => url === original.jobUrl
      ? missing(url) : { ...live(url), facts: { headline } } });
    assert.equal(result.outcome, 'needs-user', headline);
    assert.equal(result.switched, false);
    assert.equal(repo.getPosting(original.id).closedAt, null);
  }
});

test('a redirect to a login, home, different job or external host never switches to a saved alternate', async t => {
  const { preflight, repo, add } = session(t);
  const original = add('manual', 'first', 'https://jobs.example.org/posting?reqId=R-3141');
  const alternate = add('linkedin', 'other', 'https://careers.example.org/jobs/R-3141');
  for (const landing of ['https://careers.example.org/login', 'https://careers.example.org/', 'https://careers.example.org/jobs/R-3142', 'https://other.example/jobs/R-3141']) {
    const r = await preflight({ posting: original, open: url => url === original.jobUrl ? missing(url) : live(landing) });
    assert.equal(r.switched, false);
    assert.equal(r.outcome, 'needs-user');
    assert.equal(repo.getPosting(original.id).closedAt, null);
    assert.equal(repo.getPosting(alternate.id).closedAt, null);
  }
});

test('observations shared within one repository hold prior closures for review without extending the cooldown', async t => {
  const { preflight, repo, add, now } = session(t);
  const another = createPreflight({ repo, now, wait: async () => {} });
  const [a, b, c] = ['one', 'two', 'three'].map(id => add('manual', id, 'https://jobs.example.org/' + id, { title: 'Role ' + id }));
  const open = url => missing(url);
  assert.equal((await preflight({ posting: a, open })).outcome, 'gone');
  assert.equal((await another({ posting: b, open })).outcome, 'gone');
  const third = await preflight({ posting: c, open });
  assert.equal(third.outcome, 'needs-user');
  assert.equal(third.reviewIds.length, 2);
  for (const job of [a,b,c]) {
    assert.equal(repo.getPosting(job.id).closedAt, null);
    assert.equal(repo.getPosting(job.id).checkReason, 'site-unavailable');
  }
  now.advance(14 * 60000);
  await another({ posting: repo.getPosting(c.id), open: () => assert.fail('site held') });
  now.advance(60000);
  const restored = await preflight({ posting: repo.getPosting(c.id), open: live });
  assert.equal(restored.outcome, 'open');
  assert.equal(repo.postingCache(c.id), 'open');
});

test('a replacement link invalidates a closure during the second navigation', async t => {
  const { preflight, repo, add } = session(t);
  const original = add('manual', 'first', 'https://jobs.example.org/1');
  let calls = 0;
  const r = await preflight({ posting: original, open: url => {
    if (++calls === 2) add('manual', 'first', 'https://jobs.example.org/1', { applyUrl: 'https://careers.example.org/1' });
    return missing(url);
  } });
  assert.equal(r.outcome, 'needs-user');
  assert.equal(repo.getPosting(original.id).closedAt, null);
});

test('words alone never trigger a local closure or suppress the existing two-key check', async () => {
  const posting = job('closed-by-words');
  const { preflight, records, cache } = setup([posting]);
  const result = await preflight({ posting, open: url => ({
    page: { url, title: 'This job is no longer available' }, status: 200, facts: { applyOpen: false },
  }) });
  assert.equal(result.outcome, 'open');
  assert.equal(result.uncertain, false);
  assert.notEqual(cache.get(posting.id), 'open');
  assert.ok(!records.get(posting.id).closedAt);
});

test('an aborted open never triggers a second navigation or late database write', async () => {
  const posting = job('pending');
  const { preflight, records, cache } = setup([posting]);
  const stop = new AbortController();
  const opened = Promise.withResolvers();
  const result = preflight({ posting, open: () => opened.promise, signal: stop.signal });
  stop.abort(Error('user stopped'));
  try {
    await assert.rejects(Promise.race([result, new Promise(resolve => setImmediate(resolve))]), /user stopped/);
  } finally {
    opened.resolve(missing(posting.jobUrl));
    await result.catch(() => {});
  }
  assert.ok(!records.get(posting.id).closedAt);
  assert.equal(cache.size, 0);
});

test('newly saved alternatives are not dropped while a fallback is being checked', async t => {
  const { preflight, repo, add } = session(t);
  const original = add('manual', 'first', 'https://jobs.example.org/posting?reqId=R-3141');
  const alternate = add('indeed', 'second', 'https://careers.example.org/positions/R-3141');
  let count = 0;
  const result = await preflight({ posting: original, open: url => {
    if (url === alternate.jobUrl && ++count === 2) add('linkedin', 'new', 'https://example.net/job/R-3141');
    return missing(url);
  } });
  assert.equal(result.outcome, 'needs-user');
  assert.equal(repo.getPosting(original.id).closedAt, null);
  assert.equal(repo.getPosting(alternate.id).closedAt, null);
});

test('an ordinary conversation cannot reopen or close the job of a concurrent application, even with again', async t => {
  const { preflight, repo, add, db } = session(t);
  const posting = add('manual', 'held', 'https://jobs.example.org/positions/4123');
  db.prepare("INSERT INTO assistant_runs(id, posting_id, job, state, created_at) VALUES('test',?,'Example','working',?)")
    .run(posting.id, posting.firstSeenAt);
  for (const again of [false, true]) {
    const blocked = await preflight({ posting, again, open: () => assert.fail('another run owns the job') });
    assert.equal(blocked.outcome, 'needs-user');
  }
  const owner = await preflight({ posting, own: true, open: live });
  assert.equal(owner.outcome, 'open');
  assert.equal(repo.getPosting(posting.id).closedAt, null);
});

test('explicit reapplication opens only a confirmed original and never a pending submission', async t => {
  const { preflight, repo, add } = session(t);
  const first = add('manual', 'submitted', 'https://jobs.example.org/positions/4123');
  const pending = add('manual', 'pending', 'https://jobs.example.org/positions/4188');
  for (const item of [first, pending]) repo.createApplication({
    postingId: item.id, company: item.company, title: item.title, toCheck: item === pending,
  });
  const allowed = await preflight({ posting: repo.getPosting(first.id), again: true, open: live });
  assert.equal(allowed.outcome, 'open');
  assert.ok(repo.applicationForPosting(pending.id).toCheckAt);
  const held = await preflight({ posting: repo.getPosting(pending.id), again: true, open: () => assert.fail('pending receipt') });
  assert.equal(held.outcome, 'needs-user');
});

test('an expired closure reopens only on the saved job itself with a working Apply control and matching title', async t => {
  const { preflight, add, repo, now } = session(t);
  const original = add('manual', 'expired', 'https://jobs.example.org/jobs/4257');
  assert.ok(repo.closePosting(original.id, { status: 404, expected: original }).closed);
  now.advance(24 * 3600000);
  const item = () => repo.getPosting(original.id);
  for (const [applyOpen, title] of [[false, original.title], [true, 'Senior Data Analyst'], [true, 'Careers']]) {
    const open = url => ({ page: { url, title }, facts: { applyOpen, title } });
    await preflight({ posting: item(), open });
    assert.ok(item().closedAt, title);
  }
  const open = url => ({ page: { url, title: 'Careers' }, facts: { applyOpen: true, headline: 'Data Analyst\nExample' } });
  const restored = await preflight({ posting: item(), open });
  assert.equal(restored.outcome, 'open');
  assert.equal(item().closedAt, null);
  assert.equal(repo.postingCache(original.id), 'open');
});

test('revalidating a missing link refreshes the cache without changing an earlier closure date', async t => {
  const { preflight, add, repo, now } = session(t);
  const original = add('manual', 'expired', 'https://jobs.example.org/jobs/4257');
  const initial = repo.closePosting(original.id, { status: 404, expected: original });
  now.advance(24 * 3600000);
  const result = await preflight({ posting: repo.getPosting(original.id), open: url => missing(url) });
  assert.equal(result.outcome, 'gone');
  assert.equal(result.dropped, false);
  assert.equal(repo.getPosting(original.id).closedAt, initial.closedAt);
  assert.equal(repo.postingCache(original.id), 'closed');
});

test('checking one posting again does not count as a second job in an outage', async t => {
  const { repo, now, add, preflight } = session(t);
  const a = add('manual', 'a', 'https://jobs.example.org/a');
  const b = add('manual', 'b', 'https://jobs.example.org/b');
  const c = add('manual', 'c', 'https://jobs.example.org/c');
  const inspect = row => preflight({ posting: repo.getPosting(row.id), open: url => missing(url) });
  assert.equal((await inspect(a)).outcome, 'gone');
  repo.reopenPosting(a.id);
  now.advance(100);
  assert.equal((await inspect(a)).outcome, 'gone');
  assert.equal((await inspect(b)).outcome, 'gone');
  repo.reopenPosting(b.id);
  const held = await inspect(c);
  assert.equal(held.outcome, 'needs-user');
  assert.deepEqual(held.reviewIds, [a.id]);
  assert.equal(repo.postingCache(b.id), null, 'a manual undo stays intact');
});

test('network failures propagate to the existing browser error path without recording a closure', async () => {
  const posting = job('offline');
  const { preflight, records, waits } = setup([posting]);
  await assert.rejects(preflight({ posting, open: async () => { throw Error('no network'); } }), /no network/);
  assert.ok(!records.get(posting.id).closedAt);
  assert.deepEqual(waits, []);
});
