import assert from 'node:assert/strict';
import test from 'node:test';
import { start } from '../server/app.mjs';
import { measure } from '../server/assistant/bill.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { createSearchRunner } from '../server/jobs/search-runner.mjs';
import { memoryRepo } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';

test('over HTTP: 2100 ids are not truncated, 10k long ids use one receipt, duplicate undo is idempotent', async t => {
  const app = await start({ dataDir: ':memory:', port: 0, startScheduler: false, detectJobspy: async () => ({ available: false }) });
  const { url } = app;
  t.after(() => app.close());
  const { csrfToken } = await (await fetch(url + '/api/bootstrap')).json();
  const post = async (path, body) => {
    const response = await fetch(url + '/api/postings/' + path, { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': csrfToken }, body: JSON.stringify(body) });
    assert.equal(response.status, 200);
    return response.json();
  };
  const res = app.repo.addResume({ name: 'sample', text: 'SQL', mime: 'text/plain', size: 3 });
  const seed = app.db.prepare("INSERT INTO postings (id,site,external_id,title,job_url,first_seen_at,last_seen_at,status,resume_id) VALUES (?,'manual',?,'QA','https://example.invalid','2026-01-01','2026-01-01',?,?)");
  const ids = [];
  for (let i = 0; i < 10000; i++) {
    const id = String(i) + '-'.repeat(72);
    seed.run(id, String(i), i < 2100 ? 'dismissed' : 'new', res.id);
    if (i < 2100) ids.push(id);
  }
  assert.equal((await post('restore', { ids: ids.concat(ids[0]) })).restored.length, 2100);
  app.db.exec("INSERT INTO scores(posting_id,resume_id,score,verdict,summary,provider,created_at) SELECT id,resume_id,20,'weak','fixture','manual','2026-01-01' FROM postings");
  const receipt = await post('dismiss-low', { receipt: true, below: 60, visibleIds: ids.slice(0, 200) });
  assert.equal(receipt.count, 10000);
  assert.equal(receipt.visibleDismissed.length, 200);
  const restored = await post('restore', { batchId: receipt.batchId });
  assert.equal(restored.restoredCount, 10000);
  app.repo.setPostingStatus(ids[0], 'saved');
  assert.deepEqual(await post('restore', { batchId: receipt.batchId }), restored);
  assert.equal(app.repo.getPosting(ids[0]).status, 'saved');
  assert.deepEqual(await (await fetch(url + '/api/skills/model/progress')).json(), { run: null, paused: false });
  assert.equal(app.close(), app.close());
});

test('concurrent usage estimates share two slots per provider', async () => {
  let peak = 0, active = 0;
  const counter = { async count() { peak = Math.max(++active, peak); await delay(3); active--; return 10; } };
  const calls = Array.from({ length: 6 }, (_, id) => ({ name: 'tool' + id, id, chars: 1 }));
  const held = new Map(calls.map(call => [call.id, 'x']));
  const both = await Promise.all([measure(calls, { counter, held }), measure(calls, { counter, held })]);
  assert.equal(peak, 2);
  assert.ok(both.flat().every(call => call.basis === 'counted'));
});

for (const ats of ['greenhouse','lever','ashby']) test(ats + ' malformed 200 never closes a previously open posting', async t => {
  const { db, repo } = memoryRepo();
  t.after(() => db.close());
  const company = repo.addCompany({ ats, slug: 'example', name: 'Example' });
  const id = repo.upsertPosting(posting({ site: ats, externalId: 'example-' + (ats === 'greenhouse' ? '1' : '00000000-0000-4000-8000-000000000001'),
    title: 'QA', jobUrl: 'https://example.invalid' })).id;
  const http = { request: async () => ({ status: 200, body: { error: 'bad' } }) };
  const runner = createSearchRunner({ repo, http });
  const run = () => runner.run({ companyIds: [company.id] });
  const before = repo.getPosting(id);
  assert.equal((await run()).run.status, 'failed');
  assert.deepEqual(repo.getPosting(id), before);
  http.request = async () => ({ status: 200, body: ats === 'lever' ? [] : { jobs: [] } });
  assert.equal((await run()).run.status, 'succeeded');
  assert.ok(repo.getPosting(id).closedAt);
});
