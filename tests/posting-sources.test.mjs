import assert from 'node:assert/strict';
import test from 'node:test';
import { memoryRepo, clock, fakeHttp } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createTracker } from '../server/jobs/tracker.mjs';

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
  return { repo, now, add, db };
}

test('a scheduled link check cannot close a saved job while another destination remains unchecked', async t => {
  for (const kind of ['direct', 'sibling']) {
    const { repo, now, add } = setup(t);
    const address = 'https://careers.example.org/jobs/R-6375';
    const job = add('R-6375', kind === 'direct' ? { applyUrl: address } : {});
    if (kind === 'sibling') add('alternate', { site: 'linkedin', jobUrl: address });
    repo.setPostingStatus(job.id, 'saved');
    now.advance(2 * hour);
    const http = { sleep: async () => {}, request: async url => ({ url, status: url === address ? 200 : 404, body: '' }) };
    const report = await createTracker({ repo, now, http }).checkPostings({ scope: ['saved'] });
    assert.equal(report.tried, 1);
    assert.equal(report.unknown, 1);
    assert.deepEqual(report.closed, []);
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
  assert.equal(repo.reopenPosting(job.id, { closedAt: close.closedAt }), false);
  assert.equal(repo.markChecked(job.id, true).changed, true);
  assert.equal(repo.getPosting(job.id).closedAt, null);
  assert.equal(repo.postingCache(job.id), null);
  assert.equal(repo.closePosting(job.id, { expected: job, status: 404 }).changed, false);
});

test('a broad display group is never sufficient to automatically change the application destination', t => {
  const { repo, add } = setup(t);
  const primary = add('first', { applyUrl: 'https://jobs.example.com/careers?reqId=R-0777' });
  const matched = add('second', { site: 'linkedin', applyUrl: 'https://example.com/apply?requisitionId=R-0777' });
  const weak = add('other', { site: 'indeed', applyUrl: 'https://jobs.example.com/apply?reqId=R-0888' });
  const conflict = add('third', { site: 'google', jobUrl: 'https://example.com/job?reqId=R-0111', applyUrl: matched.applyUrl });
  const shared = add('shared', { site: 'zip_recruiter', applyUrl: 'https://example.com/apply' });
  const results = new Map(repo.postingSources(primary.id).map(item => [item.id, item.safeToSwitch]));
  assert.equal(results.get(matched.id), true);
  for (const item of [weak, conflict, shared]) assert.equal(results.get(item.id), false);
  repo.setPostingStatus(matched.id, 'dismissed');
  assert.ok(!repo.postingSources(primary.id).some(item => item.id === matched.id));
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

test('the same actual application URL in separate groups blocks a second start and a late send', async t => {
  const { repo, db, add } = setup(t);
  const { createLedger } = await import('../server/review/ledger.mjs');
  const ledger = createLedger(db);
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
  const generic = add('generic', { applyUrl: 'https://careers.example.org/apply' });
  const separate = add('other', { applyUrl: generic.applyUrl });
  repo.createApplication({ postingId: generic.id, company: generic.company, title: generic.title });
  assert.equal(repo.hasApplicationForSource(separate.id), false);
});

test('a pending or confirmed receipt and concurrent work on an alternate block the whole close operation', async t => {
  const { repo, db, add } = setup(t);
  const { createLedger } = await import('../server/review/ledger.mjs');
  const url = 'https://ats.example.com/jobs/5566778';
  const first = add('first', { applyUrl: url });
  const second = add('second', { site: 'linkedin', applyUrl: url + '?utm_campaign=ad' });
  const entries = [first, second].map(expected => ({ id: expected.id, status: 404, expected }));
  db.prepare("INSERT INTO assistant_runs(id, posting_id, job, state, created_at) VALUES('test',?,'Demo','working',?)").run(second.id, first.firstSeenAt);
  assert.equal(repo.hasApplicationForSource(first.id), true);
  assert.equal(repo.hasApplicationForSource(first.id, { exceptId: second.id }), false);
  assert.equal(repo.closePostings(entries).changed, false);
  db.exec("UPDATE assistant_runs SET state='done'");
  const ledger = createLedger(db);
  const held = ledger.reserve({ postingId: second.id });
  assert.equal(repo.closePostings(entries).changed, false);
  ledger.confirmed(held);
  assert.equal(repo.closePostings(entries).changed, false);
  assert.equal(repo.getPosting(first.id).closedAt, null);
});

test('closing and lifting a group is atomic and cannot undo a later manual change', t => {
  const { repo, add } = setup(t);
  const first = add('one', { applyUrl: 'https://jobs.example.com/roles/91102' });
  const second = add('two', { site: 'indeed', applyUrl: first.applyUrl });
  const closed = repo.closePostings([first, second].map(expected => ({ id: expected.id, status: 410, expected })));
  assert.equal(closed.closed, true);
  assert.equal(repo.getPosting(first.id).closedAt, repo.getPosting(second.id).closedAt);
  assert.equal(repo.holdPosting(second.id, { closedAt: closed.closedAt, expected: second }).changed, true);
  assert.equal(repo.postingCache(second.id), 'unknown');
  assert.equal(repo.getPosting(second.id).checkReason, 'site-unavailable');
  repo.setPostingStatus(first.id, 'saved');
  assert.equal(repo.holdPosting(first.id, { closedAt: closed.closedAt, expected: first }).changed, false);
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

test('three distinct 404s on one host roll back only recent HTTP closures and cool the site', async t => {
  const { repo, now, add } = setup(t);
  const jobs = [1, 2, 3, 4].map(num => add('bad-' + num));
  const { http, calls } = fakeHttp([['/jobs/', { status: 404 }]]);
  const tracker = createTracker({ repo, now, http });
  for (const job of jobs) await tracker.checkOne(job);
  assert.equal(calls.length, 6);
  for (const job of jobs) assert.equal(repo.getPosting(job.id).closedAt, null);
  assert.equal(repo.getPosting(jobs[0].id).checkReason, 'site-unavailable');
  const other = add('new', { jobUrl: 'https://independent.example.org/jobs/x' });
  assert.equal(await tracker.checkOne(other), false);
  assert.ok(repo.getPosting(other.id).closedAt);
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
  assert.equal(repo.getPosting(job.id).closedAt,null);
  assert.equal(repo.postingCache(job.id),'open');
});

test('the same role label or noisy employer names never authorize switching, and a generic portal is not a job', t => {
  const { repo, add } = setup(t);
  const original = add('alpha', { company:'Example Technologies', applyUrl:'https://jobs.example.com/jobs/R-1554' });
  const other = add('bravo', { company:'Example', site:'glassdoor', applyUrl:'https://careers.example.net/apply?reqId=R-1554' });
  assert.equal(repo.postingSources(original.id).find(item=>item.id===other.id)?.safeToSwitch, false);
  const generic = add('one', { title:'Analyst', applyUrl:'https://example.com/jobs/apply' });
  add('two',{title:'Analyst',site:'google',applyUrl:generic.applyUrl});
  assert.equal(repo.postingSources(generic.id)[0].safeToSwitch, false);
});

test('a changed listing, a newer status check and user undo all take priority over late automatic writes', async t => {
  const { repo, add, now } = setup(t);
  const first = add('one');
  add('one',{title:'Manager'});
  assert.equal(repo.stillCurrent(first),false);
  assert.equal(repo.closePosting(first.id,{expected:first,status:404}).changed,false);
  const updated = repo.getPosting(first.id);
  const receipt = repo.closePosting(first.id,{expected:updated,status:404});
  now.advance(1000);
  repo.markChecked(first.id,null);
  assert.equal(repo.holdPosting(first.id,{closedAt:receipt.closedAt,expected:updated}).changed,false);
  assert.ok(repo.reopenPosting(first.id,{closedAt:receipt.closedAt}));
  assert.equal(repo.closePosting(first.id,{reason:'withdrawn'}).changed,false);
  assert.ok(repo.closePosting(first.id,{status:404}).changed);
  assert.equal(repo.reopenPosting(first.id,{closedAt:receipt.closedAt}),false);
});

test('a scoreable URL finding is invalidated when the destination changes; pending review never closes an application', t => {
  const { repo, add, now } = setup(t);
  const job=add('one',{applyUrl:'https://example.com/job/1'});
  repo.cachePosting(job.id,'open');
  now.advance(1000);
  add('one',{applyUrl:'https://example.com/job/2'});
  assert.equal(repo.postingCache(job.id),null);
  assert.equal(repo.cachePosting(job.id,'open',{expected:job}),false);
  repo.createApplication({ postingId:job.id, company:job.company, title:job.title, toCheck:true });
  assert.equal(repo.closePosting(job.id,{status:404}).protected,true);
  assert.equal(repo.getPosting(job.id).closedAt,null);
});

test('website incidents do not extend their own cool-down and do not prevent an independent employer from being checked', async t => {
  const { repo, add, now } = setup(t);
  const first=add('job');
  repo.cachePosting(first.id,'unknown',{reason:'site-unavailable'});
  now.advance(14*60000);
  repo.cachePosting(first.id,'unknown',{reason:'site-unavailable'});
  now.advance(60000);
  assert.equal(repo.postingCache(first.id),null);
});

test('a rate-limited response cannot be retried as a fresh outage before the advertised deadline', async t => {
  const { repo, add, now } = setup(t);
  const job=add('throttled');
  const { createHttp } = await import('../server/jobs/scrapers/http-client.mjs');
  let asked=0;
  const http=createHttp({retries:0,now:()=>+now(),fetch:async()=>{asked++;return new Response('',{status:429,headers:{'retry-after':'3600'}})}});
  const tracker=createTracker({repo,now,http,log:()=>{}});
  await tracker.checkOne(job);
  now.advance(30*60000);
  assert.equal(repo.postingCache(job.id),'unknown');
  assert.equal(asked,1);
});

test('explicit review of a sent application cannot bypass a pending receipt or another running application', async t => {
  const { repo, db, add } = setup(t);
  const job = add('sent');
  const options = { exceptId: null, again: true };
  repo.createApplication({ postingId: job.id, company: job.company, title: job.title });
  assert.equal(repo.hasApplicationForSource(job.id), true);
  assert.equal(repo.hasApplicationForSource(job.id, options), false);
  const { createLedger } = await import('../server/review/ledger.mjs');
  const ledger = createLedger(db);
  const pending = ledger.reserve({ postingId: job.id });
  assert.equal(repo.hasApplicationForSource(job.id, options), true);
  ledger.confirmed(pending);
  assert.equal(repo.hasApplicationForSource(job.id, options), false);
  db.prepare("INSERT INTO assistant_runs(id, posting_id, job, state, created_at) VALUES('test',?,'Demo','working',?)").run(job.id, job.firstSeenAt);
  assert.equal(repo.hasApplicationForSource(job.id, options), true);
  assert.equal(repo.closePosting(job.id, { status: 404, again: true }).changed, false);
  const unknown = add('pending');
  repo.createApplication({ postingId: unknown.id, company: unknown.company, title: unknown.title, toCheck: true });
  assert.equal(repo.hasApplicationForSource(unknown.id, options), true);
});

test('an old undo cannot undo a second closure in the same clock tick and a weak sibling cannot be bulk closed', t => {
  const { repo, add } = setup(t);
  const original = add('source1');
  const weak = add('source2', { site: 'linkedin' });
  const uncertain = repo.closePostings([original, weak].map(expected => ({ id: expected.id, status: 404, expected })));
  assert.equal(uncertain.changed, false);
  const first = repo.closePosting(original.id, { status: 404, expected: original });
  assert.equal(repo.reopenPosting(original.id, { closedAt: first.closedAt }), true);
  const second = repo.closePosting(original.id, { status: 410 });
  assert.equal(repo.reopenPosting(original.id, { closedAt: first.closedAt }), false);
  assert.equal(repo.getPosting(original.id).closedAt, second.closedAt);
});

test('a redirect away from the posting and a generic successful board response cannot restore an expired closure', async t => {
  const { repo, now, add } = setup(t);
  const job = add('example-100', { site: 'greenhouse', jobUrl: 'https://boards.greenhouse.io/example/jobs/100' });
  repo.closePosting(job.id, { status: 410, expected: job });
  now.advance(24 * hour);
  let response = { body: 'Service is temporarily unavailable.' };
  const { http } = fakeHttp([['/jobs/100', () => response]]);
  const tracker = createTracker({ repo, now, http });
  await tracker.recheckSource(job.id);
  assert.ok(repo.getPosting(job.id).closedAt);
  now.advance(hour);
  response = { url: 'https://wrong.example.com/other', body: { id: 100 } };
  await tracker.recheckSource(job.id);
  assert.ok(repo.getPosting(job.id).closedAt);
  now.advance(hour);
  response = { body: { id: 100 } };
  await tracker.recheckSource(job.id);
  assert.equal(repo.getPosting(job.id).closedAt, null);
});

test('one persisted group receipt restores all matching sources after re-opening the repository, never a coincident timestamp', async t => {
  const { repo, add, db, now } = setup(t);
  const { createRepository } = await import('../server/jobs/repository.mjs');
  const original = add('main', { applyUrl:'https://jobs.example.com/roles/91111' });
  const related = add('second', { site:'linkedin', applyUrl:original.applyUrl });
  const unrelated = add('third', { title:'Different' });
  const batch = repo.closePostings([original,related].map(expected=>({ id:expected.id, expected, status:404 })));
  repo.closePosting(unrelated.id,{status:404});
  const fresh = createRepository(db,{now});
  assert.ok(fresh.reopenPosting(original.id,{closedAt:batch.closedAt}));
  assert.equal(fresh.getPosting(related.id).closedAt,null);
  assert.equal(fresh.getPosting(original.id).closedAt,null);
  assert.equal(fresh.getPosting(unrelated.id).closedAt,batch.closedAt);
});

test('a similar title or a generic listing mentioning the original job cannot confirm reopening', async t => {
  const { repo, now, add } = setup(t);
  const job = add('original');
  repo.closePosting(job.id, { status:404 });
  const content = [
    '<h1>Senior Developer</h1><button>Apply now</button>',
    '<h1>All vacancies</h1><p>Developer</p><button>Apply now</button>',
    '<h1>Developer</h1><button disabled>Apply</button>',
  ];
  const { http } = fakeHttp([['/jobs/', () => ({ body: content.shift() })]]);
  const tracker = createTracker({repo, now, http});
  for (let i = 0; i < 3; i++) {
    now.advance(24*hour);
    await tracker.recheckSource(job.id);
    assert.ok(repo.getPosting(job.id).closedAt);
  }
});

test('alternate links cannot borrow a requisition from a board page or external ID', t => {
  const { repo, add } = setup(t);
  const first = add('main', { jobUrl: 'https://jobs.example.com/opening?reqId=R-3141' });
  const board = add('second', { site: 'indeed', jobUrl: 'https://jobs.example.net/positions/R-3141',
    applyUrl: 'https://ats.example.net/jobs/7999' });
  const external = add('R-3141', { site: 'google', applyUrl: 'https://ats.example.net/jobs/8111' });
  const other = add('another', { site: 'linkedin', applyUrl: 'https://careers.example.net/roles/R-3141' });
  const byId = new Map(repo.postingSources(first.id).map(item => [item.id, item.safeToSwitch]));
  assert.equal(byId.get(board.id), false);
  assert.equal(byId.get(external.id), false);
  assert.equal(byId.get(other.id), true);
  assert.equal(repo.postingSources(board.id).find(item => item.id === first.id).safeToSwitch, false);
  const closed = repo.closePostings([first, board].map(expected => ({ id: expected.id, status: 404, expected })));
  assert.equal(closed.changed, false);
  repo.createApplication({ postingId: board.id, title: board.title, company: board.company });
  assert.equal(repo.hasApplicationForSource(first.id), true, 'the shared requisition is still a duplicate-send warning');
});

test('conflicting explicit IDs veto even identical application links', t => {
  const { repo, add } = setup(t);
  const applyUrl = 'https://jobs.example.org/positions/64041';
  const primary = add('source', { jobUrl: 'https://one.example.com/jobs/R-1234', applyUrl });
  const mismatch = add('alt', { site: 'linkedin', jobUrl: 'https://two.example.com/jobs/R-6789', applyUrl });
  const noId = add('generic', { site: 'google', jobUrl: 'https://third.example.com/landing', applyUrl });
  const candidates = repo.postingSources(primary.id);
  assert.equal(candidates.find(job => job.id === mismatch.id).safeToSwitch, false);
  assert.equal(candidates.find(job => job.id === noId.id).safeToSwitch, false);
});

test('changing an application URL invalidates the original undo even after cache refresh', t => {
  const { repo, add } = setup(t);
  const applyUrl = 'https://jobs.example.com/roles/4444';
  const first = add('one', { applyUrl });
  const second = add('two', { site: 'indeed', applyUrl });
  const closed = repo.closePostings([first, second].map(expected => ({ id: expected.id, status: 404, expected })));
  assert.equal(closed.changed, true);
  const moved = add('two', { site: 'indeed', applyUrl: 'https://jobs.example.com/roles/5555' });
  assert.equal(repo.reopenPosting(first.id, { closedAt: closed.closedAt }), false);
  repo.cachePosting(moved.id, 'closed', { expected: moved });
  assert.equal(repo.reopenPosting(first.id, { closedAt: closed.closedAt }), false);
  assert.ok(repo.getPosting(first.id).closedAt && repo.getPosting(second.id).closedAt);
});

test('an explicit conflicting destination ID cannot hide behind a matching requisition', t => {
  const { repo, add } = setup(t);
  const first = add('main', { jobUrl: 'https://jobs.example.org/jobs/R-3141' });
  const conflicts = [
    'https://ats.example.org/jobs/7999?reqId=R-3141',
    'https://ats.example.org/apply?reqId=R-3141&jobId=7999',
    'https://ats.example.org/roles/R-3141/jobs/R-4652',
  ];
  for (const [index, jobUrl] of conflicts.entries()) add(String(index), { site: 'indeed', jobUrl });
  const sources = repo.postingSources(first.id);
  assert.equal(sources.length, conflicts.length);
  assert.ok(sources.every(item => !item.safeToSwitch));
});
