// Copy into scripts/ on a comparison checkout to use exactly the same fixture.
import { memoryRepo } from '../tests/helpers.mjs';
import assert from 'node:assert/strict';
const { db, repo } = memoryRepo();
const count = Number(process.argv[2] || 2100);
const resume = repo.addResume({ name: 'example', mime: 'text/plain', size: 3, text: 'SQL' });
const put = db.prepare("INSERT INTO postings(id,site,external_id,title,job_url,first_seen_at,last_seen_at,resume_id) VALUES (?,'manual',?,'QA','https://example.invalid','2026-12-01','2026-12-01',?)");
for (let i = 0; i < count; i++) put.run('id' + i, String(i), resume.id);
db.exec("INSERT INTO scores(posting_id,resume_id,score,verdict,summary,provider,created_at) SELECT id,resume_id,20,'weak','sample','manual','2026-12-01' FROM postings");
const times = [];
for (let i = -2; i < 10; i++) {
  const start = performance.now();
  const removed = repo.dismissBelowScore(60);
  const restored = repo.restoreDismissed(removed);
  const elapsed = performance.now() - start;
  assert.equal(removed.length, count);
  assert.equal(restored.length, count);
  assert.equal(repo.listPostings().total, count);
  if (i >= 0) times.push(Math.round(elapsed * 10) / 10);
}
const sorted = [...times].sort((a,b) => a-b);
console.log(JSON.stringify({ count, medianMs: (sorted[4] + sorted[5]) / 2, times }));
db.close();
