import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryRepo, clock } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';

function seed(t, count) {
  const { db, repo } = memoryRepo();
  t.after(() => db.close());
  const resume = repo.addResume({ text: 'SQL', name: 'Synthetic', size: 3, mime: 'text/plain' });
  const put = db.prepare("INSERT INTO postings(id, site, external_id, title, job_url, first_seen_at, last_seen_at, resume_id) VALUES(?, 'manual', ?, 'SQL', 'https://example.invalid', '2026-01-01', '2026-01-01', ?)");
  for (let i = 0; i < count; i++) {
    put.run('job-' + i, String(i), resume.id);
    repo.saveScore('job-' + i, resume.id, { score: 30, verdict: 'weak', summary: 'test', strengths: [], gaps: [], missingKeywords: [], provider: 'manual' });
  }
  return { db, repo };
}
test('10000 removals and undo use a small receipt, no duplicate mutations', t => {
  const { db, repo } = seed(t, 10000);
  const receipt = repo.dismissBatch(60, ['job-1', 'missing']);
  assert.deepEqual(receipt.visibleDismissed, ['job-1']);
  assert.equal(receipt.count, 10000);
  assert.equal(repo.listPostings().total, 0);
  assert.equal(repo.restoreBatch(receipt.batchId).restoredCount, 10000);
  assert.equal(repo.listPostings().total, 10000);
  assert.equal(repo.restoreBatch(receipt.batchId).restoredCount, 10000);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
});
test('undo preserves round trips, replacement rows and previous duplicate states', t => {
  const { db, repo } = seed(t, 5);
  db.exec("UPDATE postings SET duplicate_of='job-2',status='saved' WHERE id='job-3'");
  const receipt = repo.dismissBatch(60, []);
  assert.equal(receipt.count, 4);
  assert.equal(repo.getPosting('job-3').status, 'saved', 'a saved duplicate stays saved during dismissal');
  repo.setPostingStatus('job-0', 'saved');
  repo.setPostingStatus('job-0', 'dismissed');
  db.exec("CREATE TEMP TABLE copy AS SELECT * FROM postings WHERE id='job-1'; DELETE FROM postings WHERE id='job-1'; INSERT INTO postings SELECT * FROM copy");
  const result = repo.restoreBatch(receipt.batchId);
  assert.equal(result.restoredCount, 2);
  assert.equal(result.skippedByReason.changed, 2);
  assert.equal(repo.getPosting('job-0').status, 'dismissed');
  assert.equal(repo.getPosting('job-1').status, 'dismissed');
  assert.equal(repo.getPosting('job-3').status, 'saved');
});
test('purge promotes a surviving sibling and rolls back on failed deletion', t => {
  const now = clock('2026-01-01');
  const { db, repo } = memoryRepo(now);
  t.after(() => db.close());
  const add = site => repo.upsertPosting(posting({ site, title: 'Analyst', company: 'Example', jobUrl: 'https://example.invalid/' + site, externalId: '1' })).id;
  const parent = add('linkedin');
  add('manual');
  now.advance(100 * 86400000);
  const child = add('indeed');
  db.exec("CREATE TRIGGER block BEFORE DELETE ON postings BEGIN SELECT RAISE(ABORT,'fixture'); END");
  assert.throws(() => repo.purgeOldPostings(90), /fixture/);
  assert.equal(repo.getPosting(child).duplicateOf, parent);
  db.exec('DROP TRIGGER block');
  assert.equal(repo.purgeOldPostings(90), 2);
  assert.equal(repo.getPosting(child).duplicateOf, null);
  assert.equal(repo.listPostings().total, 1);
});

test('the id-based low-score action and restore also leave saved copies alone', t => {
  const { db, repo } = seed(t, 2);
  db.exec("UPDATE postings SET duplicate_of='job-0',status='saved' WHERE id='job-1'");
  const dismissed = repo.dismissBelowScore(31);
  assert.deepEqual(dismissed, ['job-0']);
  assert.equal(repo.getPosting('job-1').status, 'saved');
  assert.deepEqual(repo.restoreDismissed(dismissed), ['job-0']);
  assert.equal(repo.getPosting('job-1').status, 'saved');
});
