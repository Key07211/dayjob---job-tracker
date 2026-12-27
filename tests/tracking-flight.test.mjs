import test from 'node:test';
import assert from 'node:assert/strict';
import { createScheduler } from '../server/jobs/scheduler.mjs';
import { createTracker } from '../server/jobs/tracker.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { clock, memoryRepo } from './helpers.mjs';

test('same manual check shares one cancellable flight including shutdown', async () => {
  const ready = Promise.withResolvers(), gate = Promise.withResolvers();
  let calls = 0;
  const scheduler = createScheduler({ tracker: { async run({ signal }) {
    calls++;
    ready.resolve();
    await gate.promise;
    return signal.aborted;
  } } });
  const first = scheduler.track();
  assert.equal(first, scheduler.track());
  await ready.promise;
  let finished = false;
  const idle = scheduler.wait().then(() => { finished = true; });
  assert.equal(scheduler.tracking.running, true);
  assert.equal(scheduler.running, false);
  assert.equal(scheduler.cancelTracking(), true);
  assert.equal(finished, false);
  gate.resolve();
  assert.equal(await first, true);
  await idle;
  assert.equal(calls, 1);
  assert.equal(scheduler.tracking.running, false);
});
test('the only due posting among 2100 is checked, cancellation discards late 404', async t => {
  const now = clock('2026-01-01');
  const { db, repo } = memoryRepo(now);
  t.after(() => db.close());
  const save = i => repo.upsertPosting(posting({ site: 'manual', title: 'Example', externalId: String(i), jobUrl: 'https://example.invalid/' + i })).id;
  const id = save(0);
  now.advance(86400000);
  for (let i = 1; i < 2100; i++) save(i);
  db.exec("UPDATE postings SET status='saved'");
  const stop = new AbortController(), calls = [];
  const tracker = createTracker({ repo, now, http: { request: async url => {
    calls.push(url);
    stop.abort();
    return { status: 404, url };
  } } });
  await tracker.checkPostings({ scope: ['saved'], signal: stop.signal });
  assert.deepEqual(calls, ['https://example.invalid/0']);
  assert.equal(repo.getPosting(id).closedAt, null);
  assert.equal(repo.getPosting(id).lastCheckedAt, null);
  await tracker.checkPostings({ scope: ['saved'] });
  assert.ok(repo.getPosting(id).closedAt);
});
