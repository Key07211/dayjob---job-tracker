import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepo } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';

const resume = text => ({ name: 'synthetic', mime: 'text/plain', text, size: text.length });
test('a delayed rematch preserves a manual selection, includes intervening rows and rolls back on failure', async t => {
  const { repo, db } = memoryRepo();
  t.after(() => db.close());
  const saved = repo.addResume(resume('design'));
  const add = i => repo.upsertPosting(posting({ site: 'manual', title: 'Python analyst', jobUrl: 'https://example.invalid/' + i, externalId: String(i) })).id;
  const id = add(1);
  const pending = repo.changeResume({ add: resume('python'), threaded: true });
  repo.setPostingResume(id, saved.id);
  const next = add(2);
  const other = await pending;
  assert.equal(repo.getPosting(id).resumeId, saved.id);
  assert.equal(repo.getPosting(next).resumeId, other.id);
  await repo.changeResume({ remove: saved.id, threaded: true });
  assert.equal(repo.getPosting(id).resumeId, other.id);
  db.exec("CREATE TRIGGER reject_update BEFORE UPDATE OF resume_id ON postings BEGIN SELECT RAISE(ABORT, 'fixture'); END");
  assert.throws(() => repo.addResume(resume('other')), /fixture/);
  assert.equal(repo.countResumes(), 1);
  assert.equal(repo.getPosting(id).resumeMatch.ranking.length, 1);
});
test('worker and inline choices agree across pages and cancellation never commits', async t => {
  const { repo, db } = memoryRepo();
  t.after(() => db.close());
  repo.addResume(resume('design'));
  for (let i = 0; i < 310; i++) repo.upsertPosting(posting({ site: 'manual', title: i % 2 ? 'design' : '开发工程师 SQL',
    externalId: String(i), jobUrl: 'https://example.invalid/' + i }));
  await repo.changeResume({ add: resume('开发 SQL'), threaded: true });
  const all = () => db.prepare('SELECT id, resume_id, resume_overlap, resume_manual FROM postings ORDER BY id').all();
  const before = all();
  repo.rematchPostings();
  assert.deepEqual(all(), before);
  const stop = new AbortController();
  const work = repo.changeResume({ add: resume('analytics'), threaded: true, signal: stop.signal });
  stop.abort();
  await assert.rejects(work, { name: 'AbortError' });
  assert.equal(repo.countResumes(), 2);
});
