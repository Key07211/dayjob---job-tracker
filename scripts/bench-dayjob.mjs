// Synthetic corpus only. Run under the same Node version before and after a change.
import { memoryRepo } from '../tests/helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createHttp } from '../server/jobs/scrapers/http-client.mjs';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';

const { repo, db } = memoryRepo();
const count = 10000;
let active = 0, peak = 0, calls = 0;
const http = createHttp({ fetch: async () => {
  calls++;
  peak = Math.max(peak, ++active);
  await new Promise(resolve => setTimeout(resolve, 5));
  active--;
  return new Response('[]');
} });
await Promise.all(Array.from({ length: 10 }, (_, i) => http.request('https://board.invalid/' + i)));
for (let i = 0; i < count; i++) repo.upsertPosting(posting({ site: 'manual', externalId: String(i), title: 'Analyst ' + i,
  jobUrl: 'https://board.invalid/' + i, company: 'Example', description: ('SQL data python dashboard cloud research project ' + i + ' ').repeat(10) }));
for (const text of ['cloud', 'SQL', 'SQL python dashboard']) repo.addResume({ name: text, mime: 'text/plain', text, size: text.length });
const results = [];
if (process.argv.includes('--worker')) {
  const { planMatches } = await import('../server/jobs/match-plan.mjs');
  const { resumeTerms } = await import('../server/jobs/keywords.mjs');
  const index = repo.listResumes().map(({ id, uploadedAt }) => ({ id, uploadedAt, terms: resumeTerms(repo.getResume(id, true).text) }));
  const expected = db.prepare('SELECT id, resume_id, resume_overlap, resume_manual FROM postings ORDER BY id').all().map(row => Object.values(row));
  for (let i = 0; i < 5; i++) {
    const start = performance.now();
    let tick = start, maxGap = 0;
    function sample() { const at = performance.now(); maxGap = Math.max(maxGap, at - tick); tick = at; }
    const timer = setInterval(sample, 1);
    const { result } = await planMatches(db, index);
    const update = db.prepare('UPDATE postings SET resume_id=?, resume_overlap=?, resume_manual=? WHERE id=?');
    db.exec('BEGIN IMMEDIATE');
    for (const [id, ...choice] of result) update.run(...choice, id);
    db.exec('COMMIT');
    clearInterval(timer);
    sample();
    results.push({ wallMs: Math.round(tick - start), maxGapMs: Math.round(maxGap) });
    assert.deepEqual(result, expected);
  }
} else
for (let i = 0; i < 5; i++) {
  const start = performance.now();
  const before = process.cpuUsage();
  assert.equal(repo.rematchPostings(), count);
  const cpu = process.cpuUsage(before);
  results.push({ wallMs: Math.round(performance.now() - start), cpuMs: Math.round((cpu.user + cpu.system) / 1000) });
}
console.log(JSON.stringify({ node: process.version, count, calls, peak, results, rssMiB: Math.round(process.memoryUsage().rss / 1048576) }));
db.close();
