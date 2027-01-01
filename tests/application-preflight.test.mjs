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
  for (const reply of [{ status: 403 }, { status: 429 }, { facts: null }, { facts: {} },
    { facts: { applyOpen: false, read: false } }, { facts: { gate: true } }, { facts: { human: true } },
    { page: { ...base.page, title: 'Access denied' } }]) {
    assert.equal((await run(job, () => ({ ...base, ...reply }))).outcome, 'open');
  }
  assert.equal(repo.getPosting(job.id).closedAt, null);
  assert.deepEqual(waits, []);
});

test('a 404 on another opening cannot close a job selected by a query parameter', async t => {
  const { repo, run, add } = session(t);
  for (const key of ['opening', 'code', 'vendor_field']) {
    const form = 'https://example.org/careers/form?' + key + '=';
    const job = add(key, { jobUrl: form + '77' });
    assert.equal((await run(job, () => missing(form + '78'))).outcome, 'open');
    assert.equal(goneOn([{ url: form + '78', title: 'This job is closed' }], job), null);
    assert.equal(repo.getPosting(job.id).closedAt, null);
    assert.equal((await run(job, () => missing(form + '77&utm_source=search'))).dropped, true);
  }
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
    if (calls.length === 1) add('42', { applyUrl: fresh });
    return url === fresh ? live(url) : missing(url);
  });
  assert.equal(result.outcome, 'open');
  assert.deepEqual(calls, [job.jobUrl, fresh]);
  assert.equal(repo.getPosting(job.id).closedAt, null);
});

test('an explicit notice switches to a known alternate without retrying the withdrawn page', async t => {
  const { repo, add, run, waits } = session(t);
  const job = add('R-2210'), other = add('next', { site:'linkedin',title:job.title,jobUrl:'https://other.example/jobs/R-2210' });
  const result = await run(job, url => url === job.jobUrl
    ? { ...live(url), facts: { headline:'This position has been withdrawn', applyOpen:false } } : live(url));
  assert.deepEqual([result.outcome,result.sourceId,waits.length], ['open',other.id,0]);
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

test('all matching hard errors close independently after one retry, with per-job undo', async t => {
  const { repo, add, run, waits } = session(t);
  for (const id of ['1','2','3','4']) {
    const job = add(id);
    let attempts = 0;
    const result = await run(job, url => missing(url, ++attempts === 1 ? 404 : 410));
    assert.equal(attempts, 2);
    assert.equal(result.dropped, true);
    assert.ok(repo.reopenPosting(job.id, { closedAt: result.closedAt }));
  }
  assert.equal(waits.length, 4);
});

test('explicit withdrawal is decisive, but gates, errors, forecasts and unrelated messages are not', async t => {
  const { repo, add, run, waits } = session(t);
  const job = add('notice');
  const notice = (headline, facts = {}, status = 200) => ({ ...live(job.jobUrl), status, facts: { headline, applyOpen: false, ...facts } });
  for (const words of ['This job is no longer available', '该岗位已撤下', '该职位已撤下，您还可以浏览其他在招岗位。', '该职位已停止招聘',
    'This job is no longer available, but you may like these other jobs.', 'We are no longer accepting applications for this position']) {
    const result = await run(job, () => notice(words));
    assert.equal(result.outcome, 'gone', words);
    assert.ok(repo.reopenPosting(job.id, {closedAt: result.closedAt}));
  }
  assert.deepEqual(waits, []);
  for (const text of ['该职位已开放申请', '此岗位将在明年停止招聘', '如果岗位已下线，请尝试搜索', 'This role is not closed yet',
    'If this job is closed, contact us.', 'Another position has been filled.', 'This feature is no longer available.', 'Verify your identity\nThis job is closed']) {
    assert.equal((await run(job, () => notice(text))).outcome, 'open', text);
  }
  for (const facts of [{gate:true}, {human:true}, {applyOpen:true}]) {
    assert.equal((await run(job, () => notice('This job is closed', facts))).outcome, 'open');
  }
  for (const status of [403,429,500,502,503,504,599]) {
    await run(job, () => notice('This job is closed', {}, status));
    assert.equal(repo.getPosting(job.id).closedAt, null);
  }
});

test('one retry budget covers mixed network errors and 404 responses', async t => {
  const { repo, add, run } = session(t);
  const job = add('timeouts');
  const timeout = { ...live(job.jobUrl), note: 'Loading' };
  for (const pair of [[timeout,missing(job.jobUrl)], [missing(job.jobUrl),timeout], [timeout,timeout], [timeout,live(job.jobUrl)]]) {
    let n = 0;
    const result = await run(job, () => pair[n++]);
    assert.equal(n, 2);
    assert.notEqual(result.outcome, 'gone');
    assert.equal(repo.getPosting(job.id).closedAt, null);
  }
  for (const scheduled of [true, false]) {
    let n = 0;
    const result = await run(job, () => { n++; throw Error('offline'); }, { scheduled });
    assert.equal(n, scheduled ? 1 : 2);
    assert.equal(result.outcome, 'unknown');
    assert.match(result.reason,/network|connection/i);
  }
});

test('refresh conflicts do not reset the retry allowance', async t => {
  for (const scheduled of [false, true]) {
    const { run, add, repo } = session(t);
    const job = add('rotating');
    let attempts = 0;
    const result = await run(job, url => {
      add('rotating', { applyUrl: 'https://jobs.example.org/jobs/' + ++attempts });
      return missing(url);
    }, { scheduled });
    assert.equal(attempts, scheduled ? 1 : 2);
    assert.match(result.reason, /link changed/);
    assert.equal(repo.getPosting(job.id).closedAt,null);
  }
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
  assert.deepEqual(waits, [1500,1500]);
});
