// Synthetic text, no provider, external files or database from the app.
import assert from 'node:assert/strict';
import { createSkills } from '../server/jobs/skills.mjs';
import { memoryRepo } from '../tests/helpers.mjs';
const { db, repo } = memoryRepo();
const insert = db.prepare(`INSERT INTO postings (id,site,external_id,title,job_url,first_seen_at,last_seen_at,description)
  VALUES (?, 'manual', ?, 'Analyst','https://example.invalid','2026-10-01','2026-10-01',?)`);
const size = 1500;
for (let i = 0; i < size; i++) {
  const line = i % 3 ? 'Required skills: Python SQL Tableau Power BI. Preferred: machine learning.' : 'Required skills: C++ Rust JavaScript. Preferred: SQL, Git.';
  insert.run(String(i), String(i), ('Listing ' + i + '. ' + (line + '\n').repeat(100)).slice(0, 5000));
}
const results = [];
let expected;
for (const threaded of process.argv.includes('--compare') ? [false, true] : [false]) {
  for (let i = 0; i < 5; i++) {
    const skills = createSkills({ db, settings: () => repo.getSettings(), threaded });
    const start = performance.now();
    let tick = start, maxGap = 0;
    const sample = () => { const at = performance.now(); maxGap = Math.max(maxGap, at - tick); tick = at; };
    const timer = setInterval(sample, 2);
    try {
      if (threaded) await skills.prepare({ resumes: ['all'] });
      const result = skills.report({ resumes: ['all'] });
      sample();
      const cold = tick - start;
      assert.equal(result.groups[0].size, size);
      expected ??= result;
      assert.deepEqual(result, expected);
      const again = performance.now();
      if (threaded) await skills.prepare({ resumes: ['all'] });
      skills.report({ resumes: ['all'] });
      results.push({ threaded, cold: Math.round(cold), maxGap: Math.round(maxGap), warm: Math.round(performance.now() - again) });
    } finally { clearInterval(timer); }
  }
}
db.close();
console.log(JSON.stringify(results));
