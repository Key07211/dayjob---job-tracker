import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createHttp } from '../server/jobs/scrapers/http-client.mjs';
import { memoryRepo, clock, fakeHttp, fakeFetch } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createTracker } from '../server/jobs/tracker.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { sameOpening } from '../server/jobs/posting-sources.mjs';
import { jobKeys } from '../server/jobs/posting-url.mjs';
import { createLedger } from '../server/review/ledger.mjs';

const hour = 3600_000;
function setup(t) {
  const now = clock('2026-12-30T20:00:00Z');
  const { db, repo } = memoryRepo(now);
  t.after(() => db.close());
  const add = (externalId, extras = {}) => {
    const value = posting({ site: 'manual', externalId, company: 'Example', title: 'Developer', city: 'LA',
      jobUrl: 'https://jobs.example.com/jobs/' + externalId, ...extras });
    return repo.getPosting(repo.upsertPosting(value).id);
  };
  const batch = (...jobs) => jobs.map(expected => ({ id: expected.id, status: 404, expected }));
  return { repo, now, add, db, batch, ledger: createLedger(db) };
}

test('a saved job defers closure only for a real alternate, not a weak sibling', async t => {
  for (const kind of ['direct', 'sibling', 'weak']) {
    const { repo, now, add } = setup(t);
    const address = 'https://careers.example.org/jobs/R-6375';
    const job = add('R-6375', kind === 'direct' ? { applyUrl: address } : {});
    const other = kind !== 'direct' && add('alternate', { site: 'linkedin', jobUrl: kind === 'weak' ? address + '0' : address });
    repo.setPostingStatus(job.id, 'saved');
    now.advance(2 * hour);
    const http = { sleep: async () => {}, request: async url => ({ url, status: url === address ? 200 : 404, body: '' }) };
    const report = await createTracker({ repo, now, http }).checkPostings({ scope: ['saved'] });
    if (other) assert.equal(repo.getPosting(other.id).closedAt, null);
    if (kind === 'weak') {
      assert.deepEqual(report.closed, [job.id]);
      continue;
    }
    assert.deepEqual([report.tried, report.unknown, report.closed], [1, 1, []]);
    assert.equal(repo.getPosting(job.id).closedAt, null);
    assert.equal(repo.postingCache(job.id), 'unknown');
  }
});

test('a confirmed closed source retains its reason, and unseen or changed URLs cannot inherit an open result', t => {
  const { repo, add, now } = setup(t);
  const job = add('old');
  assert.equal(repo.postingCache(job.id), null);
  repo.cachePosting(job.id, 'open', { expected: job });
  assert.equal(repo.postingCache(job.id), 'open');
  now.advance(6 * hour);
  assert.equal(repo.postingCache(job.id), null);
  const close = repo.closePosting(job.id, { status: 404, expected: job });
  assert.equal(close.changed, true);
  assert.equal(repo.postingCache(job.id), 'closed');
  assert.equal(repo.getPosting(job.id).closedReason, 'http-404');
  assert.equal(repo.listPostings().items[0].closedReason, 'http-404');
  assert.equal(add('old').closedAt, close.closedAt);
  const moved = add('old', { applyUrl: 'https://example.com/apply/923' });
  assert.equal(moved.closedAt, close.closedAt);
  assert.equal(repo.postingCache(job.id), null);
  assert.equal(repo.cachePosting(job.id, 'open', { expected: job }), false);
  assert.equal(repo.reopenPosting(job.id, { closedAt: close.closedAt }), false);
  assert.equal(repo.markChecked(job.id, true).changed, true);
  assert.equal(repo.getPosting(job.id).closedAt, null);
  assert.equal(repo.postingCache(job.id), null);
  assert.equal(repo.closePosting(job.id, { expected: job, status: 404 }).changed, false);
});

test('only the same destination or a matching employer requisition establishes an alternate', t => {
  const { repo, add } = setup(t);
  const first = add('one', { jobUrl: 'https://jobs.example.com/post?reqId=R-3141' });
  const other = add('alt', { site: 'indeed', applyUrl: 'https://example.net/apply?requisitionId=R-3141' });
  assert.equal(repo.postingSources(first.id)[0].safeToSwitch, true);
  repo.setPostingStatus(other.id, 'dismissed');
  assert.deepEqual(repo.postingSources(first.id), []);
  const check = (job, expected) => {
    assert.equal(sameOpening(first, job), expected);
    assert.equal(sameOpening(job, first), expected);
  };
  check({ ...other, title: 'Developer II', applyUrl: 'https://other.test/jobs/R-3141' }, true);
  check({ ...other, company: 'Example Technologies' }, false);
  for (const tail of ['apply','jobs/8111','apply?reqId=R-0888','jobs/7999?reqId=R-3141',
    'apply?reqId=R-3141&jobId=7999','roles/R-3141/jobs/R-4652']) {
    check({ ...first, externalId: 'R-3141', applyUrl: 'https://other.test/' + tail }, false);
  }
  const applyUrl = 'https://example.net/positions/64041';
  assert.equal(sameOpening({ ...first, applyUrl }, { ...other, jobUrl: 'https://board.test/jobs/R-9999', applyUrl }), true);
});

test('the sole surviving alternate is visible without remapping IDs or reviving a confirmed closed source', t => {
  const { repo, add } = setup(t);
  const a = add('old');
  const b = add('newer', { site: 'indeed' });
  assert.equal(b.duplicateOf, a.id);
  repo.closePosting(a.id, { status: 404, expected: a });
  assert.deepEqual(repo.listPostings({ includeClosed: false }).items.map(item => item.id), [b.id]);
  assert.equal(repo.findPostingByUrl(b.jobUrl)?.id, b.id);
  assert.ok(repo.reopenPosting(a.id));
  assert.deepEqual(repo.listPostings({ includeClosed: false }).items.map(item => item.id), [a.id]);
});

test('the same actual application URL in separate groups blocks a second start and a late send', t => {
  const { repo, add, ledger } = setup(t);
  const applyUrl = 'https://careers.example.org/jobs/882001';
  const one = add('first', { applyUrl });
  const two = add('second', { applyUrl: applyUrl + '?utm_source=feed' });
  assert.equal(two.duplicateOf, null);
  assert.equal(repo.hasApplicationForSource(two.id), false);
  repo.createApplication({ postingId: one.id, company: one.company, title: one.title });
  assert.equal(repo.hasApplicationForSource(two.id), true);
  assert.throws(() => ledger.reserve({ postingId: two.id }), /ALREADY_SENT/);
  assert.equal(ledger.status().pending.length, 0);
  const other = add('third', { applyUrl: 'https://careers.example.org/jobs/882002' });
  assert.equal(repo.hasApplicationForSource(other.id), false);
  const generic = add('generic', { applyUrl: 'https://careers.example.org/jobs/apply' });
  const separate = add('other', { applyUrl: generic.applyUrl });
  repo.createApplication({ postingId: generic.id, company: generic.company, title: generic.title });
  assert.equal(repo.hasApplicationForSource(separate.id), false);
});

test('query-only jobs have distinct receipts across imports, even with an unrecognized selector', t => {
  const { add, repo, ledger, db } = setup(t);
  const form = 'https://example.test/careers/form';
  // Existing releases omitted unknown selectors. A bare alias cannot establish which opening was sent.
  const old = createHash('sha256').update('link:' + form + '?').digest('hex');
  db.prepare("INSERT INTO submission_attempts VALUES(?,?,'confirmed','','',NULL)").run(old, old);
  db.prepare('INSERT INTO submission_aliases VALUES(?,?)').run(old, old);
  assert.equal(ledger.previous({ url: form + '?opening=78' }), undefined);
  const first = add('source', { applyUrl: form + '?opening=77&board=us' });
  const same = add('same', { applyUrl: form + '/?board=us&opening=77&utm_medium=list&source=board' });
  const next = add('next', { applyUrl: form + '?opening=78&board=us' });
  repo.createApplication({ postingId: first.id, company: first.company, title: first.title });
  assert.equal(repo.hasApplicationForSource(same.id), true);
  assert.equal(repo.hasApplicationForSource(next.id), false);
  assert.throws(() => ledger.reserve({ postingId: next.id, url: first.applyUrl }), /ALREADY_SENT/);
  ledger.confirmed(ledger.reserve({ postingId: next.id }));
  assert.throws(() => ledger.reserve({ url: form + '?board=us&src=search&opening=78' }), /ALREADY_SENT/);
  for (const param of ['code', 'vendor_field']) {
    ledger.confirmed(ledger.reserve({ url: form + '?' + param + '=77' }));
    assert.equal(ledger.previous({ url: form + '?' + param + '=78' }), undefined);
  }
});

test('a shared unnumbered form has no cross-posting alias, and a distinct non-tracking parameter survives', t => {
  const { ledger } = setup(t);
  for (const path of ['/careers/form', '/form', '/form/wizard', '/apply', '/jobs', '/jobs/apply',
    '/careers/form?utm_source=a', '/apply?company=Example&locale=en', '/job/apply/form?lang=en',
    '/en-US/careers/form', '/apply.html', '/embed/job_app?for=example']) {
    assert.deepEqual(jobKeys('https://example.test' + path, 'Example', { legacy: true }), [], path);
  }
  assert.ok(jobKeys('https://boards.greenhouse.io/embed/job_app?for=example&token=77').length);
  for (const path of ['/jobs/7', '/jobs/7?run=a', '/jobs/7?run=b', '/slow-apply?after=1', '/slow-apply?after=2', '/gate/role', '/gate/role?full=1']) {
    ledger.confirmed(ledger.reserve({ url: 'https://example.test' + path }));
  }
});

test('only a real send or confirmation blocks the same application, not a working conversation', t => {
  const { repo, db, add, ledger, batch } = setup(t);
  const url = 'https://ats.example.com/jobs/5566778';
  const first = add('first', { applyUrl: url });
  const second = add('second', { site: 'linkedin', applyUrl: url + '?utm_campaign=ad' });
  const entries = batch(first, second);
  db.prepare("INSERT INTO assistant_runs(id, posting_id, job, state, created_at) VALUES('test',?,'Demo','working',?)").run(second.id, first.firstSeenAt);
  assert.equal(repo.hasApplicationForSource(first.id), false);
  db.exec("UPDATE assistant_runs SET state='done'");
  const held = ledger.reserve({ postingId: second.id });
  assert.equal(repo.applicationStateForSource(first.id), 'sending');
  assert.throws(() => ledger.reserve({ postingId: first.id }, held), /SEND_UNKNOWN/);
  assert.equal(repo.closePostings(entries).changed, false);
  ledger.confirmed(held);
  assert.equal(repo.closePostings(entries).changed, false);
  assert.equal(repo.getPosting(first.id).closedAt, null);
});

test('a scheduled preflight does not double-fetch and a transient HTTP error cannot close a live role', async t => {
  const { repo, now, add } = setup(t);
  const job = add('live');
  const { http, calls, sleeps } = fakeHttp([['/jobs/live', (_, __, requests) =>
    requests.length === 1 ? { status: 404 } : { body: '<h1>Developer</h1><button>Apply now</button>' }]]);
  const tracker = createTracker({ repo, now, http });
  assert.equal(await tracker.checkOne(job, { preflight: true }), null);
  assert.equal(calls.length, 0);
  assert.notEqual(await tracker.checkOne(job), false);
  assert.equal(calls.length, 2);
  assert.deepEqual(sleeps, [1500]);
  assert.equal(repo.getPosting(job.id).closedAt, null);
});

test('a stale URL, a blocked page, or a live button disables HTTP closures', async t => {
  const { repo, now, add } = setup(t);
  const cases = [
    { status: 404, url: 'https://jobs.example.com/signin' },
    { status: 404, body: '<form><input type=password></form>' },
    { status: 404, body: '<title>Verify you are human</title>' },
    { status: 404, body: '<title>Sign-in required</title>' },
    { status: 404, body: 'Just a moment...' },
    { status: 410, body: '<button>Apply now</button>' },
    { status: 410, url: 'https://other.example.com/jobs/j1' },
  ];
  let i = 0;
  for (const answer of cases) {
    const job = add('j' + i++);
    const { http, calls } = fakeHttp([['/jobs/', answer]]);
    const tracker = createTracker({ repo, now, http });
    assert.notEqual(await tracker.checkOne(job), false);
    assert.equal(calls.length, 1);
    assert.equal(repo.getPosting(job.id).closedAt, null);
  }
});

test('each missing posting closes after one retry on its own link and can be undone', async t => {
  const { repo, now, add } = setup(t);
  const { http, calls } = fakeHttp([['/jobs/', (_, __, seen) => ({ status: seen.length % 2 ? 404 : 410 })]]);
  const tracker = createTracker({ repo, now, http });
  for (const n of [1, 2, 3, 4]) {
    const job = add('bad-' + n);
    assert.equal(await tracker.checkOne(job), false);
    assert.deepEqual(calls.splice(0).map(r => r.url), [job.jobUrl, job.jobUrl]);
    assert.ok(repo.reopenPosting(job.id));
  }
});

test('the HTTP client and tracker share one retry and do not infer closure from temporary failures', async t => {
  const { repo, now, add } = setup(t);
  for (const [first, second] of [[0, 404], [404, 0], [503, 410], [410, 500], [0, 0], [500, 500], [408, 408], [403], [429]]) {
    const job = add(first + '-' + second);
    const { fetch, calls } = fakeFetch([['/jobs/', (_, __, seen) => {
      const status = seen.length === 1 ? first : second;
      return status ? { status, body: '<h1>This job is closed</h1>' } : new TypeError('offline');
    }]]);
    const http = createHttp({ fetch, sleep: async () => {} });
    assert.equal(await createTracker({repo, now, http}).checkOne(job), null);
    assert.equal(calls.length, second == null ? 1 : 2);
    assert.equal(repo.getPosting(job.id).closedAt, null);
  }
});

test('only a withdrawal on the actual job heading closes a listing immediately', async t => {
  const { repo, now, add } = setup(t);
  const notice = '<title>This job is closed</title>';
  for (const [i, [body, closed]] of [
    [notice, true], ['<h1>This job is no longer available</h1>', true],
    [notice + '<h1>Sign in</h1>', false], [notice + '<h1>Verify you are human</h1>', false],
    [notice + '<button>Apply now</button>', false], ['<h1>Developer</h1><p>This job is closed</p>', false],
    [notice + '<a href="/apply">Apply for this opening</a>', false],
    ['<h1 hidden>This job is closed</h1>', false], ['<aside><h1>This job is closed</h1></aside>', false],
    ['<main><div role="alert">This job is closed.</div></main>', true],
    [notice + '<input autocomplete="one-time-code">', false],
    [notice + '<input aria-label="Verification code">', false],
    [notice + '<iframe src="https://www.google.com/recaptcha/api2/anchor"></iframe>', false],
    [notice + '<div>登录后申请</div>', false],
  ].entries()) {
    const job = add('words-' + i);
    const { http, calls } = fakeHttp([['/jobs/', { body }]]);
    await createTracker({repo, now, http}).checkOne(job);
    assert.equal(calls.length, 1);
    assert.equal(!!repo.getPosting(job.id).closedAt, closed, body);
    if (closed) {
      assert.equal(repo.getPosting(job.id).closedReason, 'withdrawn');
      assert.ok(repo.reopenPosting(job.id));
    }
  }
});

test('a confirmed closure only reopens after a live page is verified, respecting cooldown', async t => {
  const { repo, now, add } = setup(t);
  const { createSearchRunner } = await import('../server/jobs/search-runner.mjs');
  const item = posting({ site: 'glassdoor', title:'Developer', company:'Example', city:'LA', externalId:'old',
    jobUrl:'https://jobs.example.com/jobs/old' });
  const job = add('old', item);
  repo.saveSearch({name:'Test',keywords:'Developer',sites:['glassdoor'],resultsWanted:1});
  repo.closePosting(job.id, { status:404, expected:job });
  let body = '<h1>Sign in to continue</h1>';
  const { http, calls } = fakeHttp([['/jobs/old', () => ({ body })]]);
  const runner = createSearchRunner({repo,http,now,bridge:()=>({search:async()=>({postings:[item]})})});
  await runner.run();
  assert.equal(calls.length,0);
  assert.ok(repo.getPosting(job.id).closedAt);
  now.advance(24 * hour);
  await runner.run();
  assert.equal(calls.length,1);
  assert.ok(repo.getPosting(job.id).closedAt);
  body = '<h1>Developer</h1><button>Apply now</button>';
  await runner.run();
  assert.equal(calls.length,1);
  now.advance(hour / 4);
  await runner.run();
  assert.equal(calls.length,2);
  assert.equal(repo.getPosting(job.id).closedAt, null);
  assert.equal(repo.postingCache(job.id), 'open');
});

test('a changed listing or user undo wins over a late automatic write', t => {
  const { repo, add, now } = setup(t);
  const first = add('one');
  repo.cachePosting(first.id, 'open');
  now.advance(1000);
  add('one', { title: 'Manager', applyUrl: 'https://careers.test/jobs/2' });
  assert.equal(repo.postingCache(first.id), null);
  assert.equal(repo.cachePosting(first.id, 'open', { expected: first }), false);
  assert.equal(repo.stillCurrent(first),false);
  assert.equal(repo.closePosting(first.id,{expected:first,status:404}).changed,false);
  const updated = repo.getPosting(first.id);
  const receipt = repo.closePosting(first.id,{expected:updated,status:404});
  now.advance(1000);
  repo.markChecked(first.id,null);
  assert.ok(repo.reopenPosting(first.id,{closedAt:receipt.closedAt}));
  assert.equal(repo.closePosting(first.id).changed, false);
  assert.ok(repo.closePosting(first.id, {reason: 'withdrawn'}).changed);
  assert.equal(repo.reopenPosting(first.id,{closedAt:receipt.closedAt}),false);
});

test('a 429 response preserves the retry deadline for that posting', async t => {
  const { repo, add, now } = setup(t);
  const job=add('throttled');
  let asked=0;
  const http=createHttp({retries:0,now:()=>+now(),fetch:async()=>{asked++;return new Response('',{status:429,headers:{'retry-after':'3600'}})}});
  const tracker=createTracker({repo,now,http,log:()=>{}});
  await tracker.checkOne(job);
  now.advance(30*60000);
  assert.equal(repo.postingCache(job.id),'unknown');
  assert.equal(asked,1);
  assert.equal(repo.getPosting(job.id).checkReason, 'rate-limited');
  repo.cachePosting(job.id,'unknown',{reason:'rate-limited'});
  now.advance(30*60000);
  assert.equal(repo.postingCache(job.id), null);
});

test('a pending application never becomes confirmed merely by reopening it', t => {
  const { repo, add, ledger } = setup(t);
  const job = add('a', { jobUrl: 'https://example.net/jobs/R-7789' });
  const alt = add('b', { title: 'New title', city: 'NY', jobUrl: 'https://other.net/job?reqId=R-7789' });
  const foreign = add('c', { company:'Other', jobUrl: 'https://agency.net/job?reqId=R-7789' });
  const pending = repo.createApplication({ postingId: job.id, company: job.company, title: job.title, toCheck: true });
  assert.equal(repo.closePosting(job.id,{status:404}).protected, true);
  assert.equal(repo.getPosting(job.id).closedAt, null);
  assert.equal(repo.applicationStateForSource('missing'), null);
  assert.equal(repo.applicationStateForSource(foreign.id), null);
  assert.equal(ledger.recordedElsewhere({postingId:alt.id}), false);
  for (const {id} of [job,alt]) {
    assert.equal(repo.applicationStateForSource(id), 'pending');
    assert.equal(repo.hasApplicationForSource(id), false);
  }
  repo.confirmApplication(pending.id);
  assert.equal(ledger.recordedElsewhere({postingId:alt.id}), true);
  assert.equal(repo.applicationStateForSource(alt.id), 'confirmed');
  assert.throws(() => ledger.reserve({postingId:alt.id}), /ALREADY_SENT/);
});

test('strict retry cards bind a lost receipt to the employer and requisition', t => {
  const { repo, add, ledger } = setup(t);
  const job = add('a', { jobUrl: 'https://example.net/jobs/R-7789' });
  const alt = add('b', { jobUrl: 'https://other.net/job?reqId=R-7789' });
  const original = ledger.reserve({postingId:job.id});
  assert.equal(ledger.previous({postingId:alt.id})?.id, original);
  ledger.unconfirmed(original);
  assert.equal(repo.applicationStateForSource(alt.id), 'pending');
  assert.equal(repo.hasApplicationForSource(alt.id), false);
  assert.throws(() => ledger.reserve({postingId:alt.id,batch:true}, original), /SEND_UNKNOWN/);
  const retry = ledger.previous({postingId:alt.id}).id;
  assert.equal(retry, original);
  assert.equal(ledger.previous({postingId:job.id}).id, original);
  assert.equal(ledger.status().pending[0].id, original);
  assert.throws(() => ledger.reserve({postingId:job.id}), /SEND_UNKNOWN/);
  const next = ledger.reserve({postingId:alt.id}, retry);
  assert.equal(ledger.status().pending[0].id, next);
  ledger.unconfirmed(next);
  assert.throws(() => ledger.reserve({postingId:job.id}, retry), /SEND_UNKNOWN/);
  assert.equal(ledger.previous({postingId:job.id}).id, next);
  ledger.confirmed(next);
  assert.equal(repo.applicationStateForSource(job.id), 'confirmed');
});

test('an old undo cannot undo a second closure in the same clock tick and a weak sibling cannot be bulk closed', t => {
  const { repo, add, batch } = setup(t);
  const original = add('source1');
  const weak = add('source2', { site: 'linkedin' });
  const uncertain = repo.closePostings(batch(original, weak));
  assert.equal(uncertain.changed, false);
  const first = repo.closePosting(original.id, { status: 404, expected: original });
  assert.equal(repo.reopenPosting(original.id, { closedAt: first.closedAt }), true);
  const second = repo.closePosting(original.id, { status: 410 });
  assert.equal(repo.reopenPosting(original.id, { closedAt: first.closedAt }), false);
  assert.equal(repo.getPosting(original.id).closedAt, second.closedAt);
});

test('after restart undo only reopens unchanged members of the original group', t => {
  const { repo, add, db, now, batch } = setup(t);
  const common = { applyUrl: 'https://example.net/roles/44' };
  const first = add('a', common);
  const second = add('b', { ...common, site: 'indeed' });
  const saved = add('c', { ...common, site: 'google' });
  const moved = add('d', { ...common, site: 'linkedin' });
  const other = add('other', { title: 'Unrelated' });
  const { closedAt } = repo.closePostings(batch(first, second, saved, moved));
  repo.closePosting(other.id, { status: 404 });
  repo.setPostingStatus(saved.id, 'saved');
  add('d', { site: 'linkedin', applyUrl: 'https://example.net/roles/55' });
  repo.cachePosting(moved.id, 'closed');
  const fresh = createRepository(db, { now });
  assert.equal(fresh.reopenPosting(first.id, { closedAt }), true);
  assert.equal(fresh.reopenPosting(first.id, { closedAt }), false);
  assert.deepEqual([first, second, saved, moved, other].map(j => fresh.getPosting(j.id).closedAt),
    [null, null, closedAt, closedAt, closedAt]);
  assert.equal(fresh.getPosting(saved.id).status, 'saved');
});

test('only a matching board record or live role can restore an expired closure', async t => {
  const { repo, now, add } = setup(t);
  const board = add('example-100', { site: 'greenhouse', jobUrl: 'https://boards.greenhouse.io/example/jobs/100' });
  const original = add('original', { title: 'Developer' });
  let response;
  const { http } = fakeHttp([['/jobs/', () => response]]);
  const tracker = createTracker({ repo, now, http });
  for (const [job, cases] of [[board, [
    { body: 'Service is temporarily unavailable.' },
    { url: 'https://wrong.example.com/other', body: { id: 100 } },
    { body: { id: 100 } },
  ]], [original, [
    { body: '<h1>Senior Developer</h1><button>Apply now</button>' },
    { body: '<h1>All vacancies</h1><p>Developer</p><button>Apply now</button>' },
    { body: '<h1>Developer</h1><button disabled>Apply</button>' },
    { body: '<h1>Developer</h1><button>Apply now</button>' },
  ]]]) {
    repo.closePosting(job.id, { status: 410 });
    for (response of cases) {
      now.advance(24 * hour);
      await tracker.recheckSource(job.id);
      assert.equal(!repo.getPosting(job.id).closedAt, response === cases.at(-1));
    }
  }
});
