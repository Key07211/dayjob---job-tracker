import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepo } from './helpers.mjs';
import { createSkills } from '../server/jobs/skills.mjs';

function fixture(t) {
  const { db, repo } = memoryRepo();
  t.after(() => db.close());
  const insert = db.prepare(`INSERT INTO postings(id,site,external_id,title,job_url,first_seen_at,last_seen_at,description)
    VALUES (?,'manual',?,'Analyst','https://example.invalid','2026-10-01','2026-10-01',?)`);
  for (let i = 0; i < 260; i++) insert.run('job-' + i, String(i), i + ' ' + 'Python SQL. Preferred: machine learning and React. '.repeat(15));
  const settings = () => repo.getSettings();
  return { db, reference: createSkills({ db, settings, threaded: false }), other: createSkills({ db, settings, threaded: true }) };
}

test('skill worker reads only missing text, serializes concurrent preparation and preserves reports', async t => {
  const { reference, other } = fixture(t);
  const [a,b] = await Promise.all([other.prepare(), other.prepare()]);
  assert.deepEqual([a, b], [260, 0]);
  assert.deepEqual(other.report(), reference.report());
  assert.deepEqual(other.top(), reference.top());
  assert.deepEqual(other.postings('sql'), reference.postings('sql'));
  assert.equal(await other.prepare(), 0);
  assert.equal(await other.prepare({ source: 'model' }), 0);
});
test('edits and deletions during preparation never publish stale values', async t => {
  const { db, reference, other } = fixture(t);
  const preparing = other.prepare();
  await new Promise(resolve => setImmediate(resolve));
  db.exec("UPDATE postings SET description='short' WHERE id='job-2'; DELETE FROM postings WHERE id='job-3'");
  await preparing;
  assert.deepEqual(other.report(), reference.report());
  assert.equal(other.report().groups[0].size, 258);
});
test('shutdown aborts outstanding skill work without requiring database access afterwards', async t => {
  const { other } = fixture(t);
  const controller = new AbortController();
  const work = other.prepare({}, controller.signal);
  await new Promise(resolve => setImmediate(resolve));
  controller.abort();
  await assert.rejects(work, { name: 'AbortError' });
});
