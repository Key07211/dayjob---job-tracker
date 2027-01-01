import test from 'node:test';
import assert from 'node:assert/strict';
import { createPreflight } from '../server/assistant/preflight.mjs';
import { goneOn, goneSign } from '../server/assistant/gone.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { clock, memoryRepo } from './helpers.mjs';

const missing = (url, status = 404) => ({ page: { id: 'tab', url, title: 'Not Found' }, status, facts: { applyOpen: false } });
const live = url => ({ page: { id: 'tab', url, title: 'Apply' } });
function session(t, wait) {
  const now = clock('2026-12-30T10:00:00Z'), waits = [];
  const { repo, db } = memoryRepo(now);
  t.after(() => db.close());
  const add = (id, extra = {}) => repo.getPosting(repo.upsertPosting(posting({
    site: 'manual', externalId: id, title: 'Analyst ' + id, company: 'Example',
    jobUrl: 'https://jobs.example.org/jobs/' + id, ...extra,
  })).id);
  const check = createPreflight({ repo, now, wait: wait || (async ms => waits.push(ms)) });
  return { repo, now, add, waits, run: (posting, open, options) => check({ posting, open, ...options }) };
}

test('two missing main documents close only the same job, including ordinary canonical redirects', async t => {
  for (const [status, landing] of [[404, 'https://www.jobs.example.org/jobs/42'], [410, 'https://jobs.example.org/jobs/42/'],
    [404, 'https://jobs.example.org/jobs/42?source=ad&foo=bar']]) {
    const { run, waits, repo, add } = session(t);
    const job = add('42'), calls = [];
    const result = await run(job, (url, opts) => { calls.push(opts); return missing(landing, status); });
    assert.deepEqual([result.outcome, result.closed, result.dropped, result.status], ['gone', true, true, status]);
    assert.deepEqual(calls, [undefined, { replace: true }]);
    assert.deepEqual(waits, [1500]);
    assert.ok(repo.getPosting(job.id).closedAt);
    assert.equal(goneOn([{ url: landing, title: 'This job is closed' }], job)?.kind, 'words');
  }
});

test('a healthy job uses one reading, with one retry for transient 404 or an enabled Apply button', async t => {
  const { run, add, repo } = session(t);
  const job = add('42');
  for (const first of [null, missing(job.jobUrl)]) {
    for (const page of [live(job.jobUrl), { ...missing(job.jobUrl), facts: { applyOpen: true } }]) {
      const replies = first ? [first, page] : [page];
      const result = await run(job, () => replies.shift());
      assert.equal(result.outcome, 'open');
      assert.equal(result.page, page);
      assert.equal(replies.length, 0);
      assert.equal(repo.getPosting(job.id).closedAt, null);
    }
  }
});

test('login, home, wrong posting, unread pages and incomplete evidence always reach the assistant', async t => {
  const { run, waits, add, repo } = session(t);
  const job = add('42', { jobUrl: 'https://example.org/job?jk=42' });
  const base = missing(job.jobUrl);
  for (const url of ['https://example.org/', 'https://example.org/login', 'https://other.example.org/job?jk=42',
    'https://example.org/job?jk=43', 'https://example.org/job', 'https://example.org/jobs/51']) {
    assert.equal(goneSign({ url, requested: job.jobUrl, status: 404 }), null);
    assert.equal(goneOn([{ url, title: 'This job is closed' }], job), null);
    assert.equal((await run(job, () => missing(url))).outcome, 'open');
  }
  for (const reply of [{ status: 403 }, { status: 429 }, { status: 503 }, { facts: null }, { facts: {} },
    { facts: { applyOpen: false, read: false } }, { facts: { gate: true } }, { facts: { human: true } },
    { page: { ...base.page, loading: true } }, { note: 'Loading' }, { page: { ...base.page, title: 'Access denied' } },
    { status: 200, page: { ...base.page, title: 'Job has expired' } }]) {
    assert.equal((await run(job, () => ({ ...base, ...reply }))).outcome, 'open');
  }
  assert.equal(repo.getPosting(job.id).closedAt, null);
  assert.deepEqual(waits, []);
});

test('saving or rediscovering a job while opening does not interrupt the check', async t => {
  const { repo, add, run, now } = session(t);
  const job = add('42');
  const result = await run(job, url => {
    now.advance(4000);
    add('42', { department: 'Analytics', location: 'Remote' });
    repo.setPostingStatus(job.id, 'saved');
    return live(url);
  });
  assert.equal(result.outcome, 'open');
  assert.equal(repo.getPosting(job.id).status, 'saved');
});

test('a link changed during recheck is opened instead of closing the refreshed posting', async t => {
  const { repo, add, run } = session(t);
  const job = add('42'), fresh = 'https://careers.example.org/1', calls = [];
  const result = await run(job, url => {
    calls.push(url);
    if (calls.length === 2) add('42', { applyUrl: fresh });
    return url === fresh ? live(url) : missing(url);
  });
  assert.equal(result.outcome, 'open');
  assert.deepEqual(calls, [job.jobUrl, job.jobUrl, fresh]);
  assert.equal(repo.getPosting(job.id).closedAt, null);
});

test('a verified alternate needs no exact title or firm in the landing page; a weak one stays separate', async t => {
  for (const kind of ['safe', 'weak', 'restricted']) {
    const safe = kind === 'safe';
    const { repo, add, run } = session(t);
    const job = add('R-3141');
    const other = add('other', { site: 'linkedin', title: job.title,
      jobUrl: 'https://employer.example.org/jobs/' + (kind === 'weak' ? 'R-4567' : 'R-3141') });
    const calls = [];
    const result = await run(job, url => { calls.push(url); return url === job.jobUrl ? missing(url) : live(url); },
      { canSwitch: () => kind !== 'restricted' });
    assert.equal(result.outcome, safe ? 'open' : 'gone');
    assert.equal(calls.length, safe ? 3 : 2);
    if (safe) assert.equal(result.sourceId, other.id);
    assert.equal(!!repo.getPosting(job.id).closedAt, !safe);
    assert.equal(repo.getPosting(other.id).closedAt, null);
  }
});

test('two imports of one URL use only two reads and one undo for the same closure', async t => {
  const { repo, add, run } = session(t);
  const job = add('R-3141');
  const twin = add('other', { site: 'linkedin', title: job.title, jobUrl: job.jobUrl + '?utm_source=feed' });
  let reads = 0;
  const result = await run(job, url => { reads++; return missing(url); });
  assert.equal(reads, 2);
  assert.equal(repo.getPosting(twin.id).closedAt, result.closedAt);
  assert.ok(repo.reopenPosting(job.id, { closedAt: result.closedAt }));
  assert.equal(repo.getPosting(twin.id).closedAt, null);
});

test('site incidents affect only automatic closure, and a healthy redirect resets the count', async t => {
  const { repo, add, run, now } = session(t);
  const jobs = ['1','2','3','4','5','6','7'].map(id => add(id));
  for (const [i, job] of jobs.slice(0,4).entries()) {
    const result = await run(job, url => missing(url));
    assert.deepEqual([result.outcome, result.closed, result.dropped], ['gone', i < 2, i < 2]);
  }
  assert.ok(repo.getPosting(jobs[0].id).closedAt);
  assert.ok(repo.getPosting(jobs[1].id).closedAt);
  assert.equal((await run(jobs[4], () => live('https://careers.example.org/another'))).outcome, 'open');
  assert.equal((await run(jobs[5], url => missing(url))).closed, true);
  now.advance(15 * 60000);
  assert.equal((await run(jobs[6], url => missing(url))).closed, true);
});

test('a user can revisit a cached closed job without a recognized Apply button', async t => {
  const { repo, add, run } = session(t);
  const job = add('42');
  const initial = await run(job, url => missing(url));
  assert.ok(initial.closedAt);
  const open = await run(repo.getPosting(job.id), live);
  assert.equal(open.outcome, 'open');
  assert.ok(open.page);
  const restored = await run(repo.getPosting(job.id), url => ({ ...live(url), facts: { applyOpen: true } }));
  assert.equal(restored.reopened, true);
  assert.equal(repo.getPosting(job.id).closedAt, null);
});

test('no navigation result hands control to the assistant; an actual stop cancels late work', async t => {
  const { repo, add, run, waits } = session(t);
  const job = add('42');
  for (const open of [async () => { throw Error('offline'); }, () => null]) {
    const result = await run(job, open);
    assert.equal(result.outcome, 'unknown');
    assert.ok(result.reason);
  }
  const stop = new AbortController(), first = Promise.withResolvers();
  const check = run(job, () => first.promise, { signal: stop.signal });
  stop.abort(Error('stopped'));
  await assert.rejects(check, /stopped/);
  first.resolve(missing(job.jobUrl));
  assert.equal(repo.getPosting(job.id).closedAt, null);
  assert.deepEqual(waits, []);
});
