import test from 'node:test';
import assert from 'node:assert/strict';
import { createRepository } from '../server/jobs/repository.mjs';
import { transaction } from '../server/jobs/db.mjs';
import { memoryRepo, clock } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';

function fixture(t) {
  const now = clock('2026-12-01T10:00:00Z');
  const { db, repo } = memoryRepo(now);
  t.after(() => db.close());
  const resume = repo.addResume({ name: 'test', text: 'SQL', size: 3, mime: 'text/plain' });
  const ids = [];
  for (let i = 0; i < 9; i++) {
    const { id } = repo.upsertPosting(posting({ site: 'manual', externalId: String(i), title: 'Analyst ' + i, company: 'Example ' + (9 - i), jobUrl: 'https://example.invalid/' + i }));
    ids.push(id);
    if (i % 2) repo.setPostingStatus(id, 'saved');
    if (i % 3) repo.saveScore(id, resume.id, { score: 40 + i * 5, verdict: 'weak', provider: 'manual', summary: 'sample' });
    if (i % 2) now.advance(60000);
  }
  return { db, repo, ids, now };
}
test('unchanged feed reuses only selected ids, not old job objects or repeated count scans', t => {
  const { db, repo, ids } = fixture(t);
  const prepare = db.prepare.bind(db);
  let scans = 0;
  db.prepare = sql => {
    if (/COUNT\(\*\).*FROM postings p/i.test(sql)) scans++;
    return prepare(sql);
  };
  const query = { status: 'active', includeClosed: false, sort: 'posted', limit: 4 };
  const first = repo.listPostings(query);
  const wanted = structuredClone(first);
  first.items[0].title = 'modified by caller';
  assert.deepEqual(repo.listPostings(query), wanted);
  assert.equal(scans, 1);
  repo.setPostingStatus(ids.at(-1), 'dismissed');
  assert.equal(repo.listPostings(query).total, 8);
  assert.equal(scans, 2);
});
test('feed order, score filters, pagination, rollback and time windows stay coherent', t => {
  const { db, repo, ids, now } = fixture(t);
  for (const sort of ['score','seen','posted','company']) {
    for (const extra of [{}, { unscored: true }, { minScore: 60 }, { status: 'saved' }, { includeClosed: false }]) {
      const query = { sort, limit: 3, ...extra };
      const first = repo.listPostings(query);
      assert.deepEqual(repo.listPostings(query), first);
      const second = repo.listPostings({ ...query, offset: 3 });
      assert.deepEqual(first.items.concat(second.items), createRepository(db, { now }).listPostings({ ...query, limit: 6 }).items);
    }
  }
  const before = repo.listPostings();
  assert.throws(() => transaction(db, () => {
    db.exec("UPDATE postings SET status='dismissed'");
    assert.equal(repo.listPostings().total, 0);
    throw new Error('rollback');
  }), /rollback/);
  assert.deepEqual(repo.listPostings(), before);
  assert.equal(repo.listPostings({ sinceDays: 1 }).total, 9);
  now.advance(2 * 86400000);
  assert.equal(repo.listPostings({ sinceDays: 1 }).total, 0);
  repo.createApplication({ postingId: ids[1], title: 'QA', company: 'Example', appliedAt: now().toISOString() });
  assert.equal(repo.listPostings().total, 8);
  repo.removePosting(ids[3]);
  assert.equal(repo.listPostings().total, 7);
});
