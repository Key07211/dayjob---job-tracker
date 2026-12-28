import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { memoryRepo, clock } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { openDatabase, transaction } from '../server/jobs/db.mjs';
import { createApp } from '../server/app.mjs';
import { skillSnapshots } from '../server/jobs/skill-snapshots.mjs';

const example = index => posting({ site: 'manual', externalId: String(index), title: 'Engineer ' + index, company: 'Example',
  jobUrl: 'https://example.invalid/' + index, description: index + ' ' + 'Python and SQL. '.repeat(25) });
function setup(t) {
  const { db, repo } = memoryRepo();
  t.after(() => db.close());
  const { id } = repo.upsertPosting(example(1));
  const cache = skillSnapshots(db);
  const all = { state: 'all', days: 0, source: 'words', minScore: 0, resumes: ['all'] };
  let calls = 0;
  const read = (filters = {}, key = 'report') => JSON.parse(cache.read(key, { ...all, ...filters }, () => JSON.stringify({ calls: ++calls })));
  return { db, repo, id, read, cache };
}

test('repeated skill reads share a bounded serialized snapshot, including across unrelated writes', t => {
  const { db, repo, id, read, cache } = setup(t);
  assert.equal(read().calls, 1);
  assert.equal(read().calls, 1);
  repo.setMeta('unrelated', { tick: true });
  assert.equal(read().calls, 1);
  assert.equal(read({ state: 'saved' }).calls, 2);
  repo.setPostingStatus(id, 'saved');
  assert.equal(read().calls, 1);
  assert.equal(read({ state: 'saved' }).calls, 3);
  assert.equal(read({}, 'top').calls, 4);
  assert.equal(read({ days: 7 }).calls, 5);
  assert.equal(read({ days: 7 }).calls, 6, 'rolling windows are never pinned');
  for (let n = 1; n <= 100; n++) read({ minScore: n });
  assert.ok(cache.stats().entries <= 16);
  assert.ok(cache.stats().bytes <= 1024 * 1024);
  db.exec('DELETE FROM postings');
  assert.equal(read().calls, 107);
});

test('all inputs that change a report invalidate snapshots; transactions do not leak rolled-back values', t => {
  const { repo, id, read, db } = setup(t);
  const resume = repo.addResume({ name: 'sample', mime: 'text/plain', text: 'SQL', size: 3 });
  assert.equal(read().calls, 1);
  repo.updateSettings({ skills: { hidden: ['sql'] } });
  assert.equal(read().calls, 2);
  repo.saveScore(id, resume.id, { provider: 'manual', score: 50, verdict: 'weak', summary: 'sample', missingKeywords: ['Hadoop'] });
  assert.equal(read().calls, 3);
  db.prepare('INSERT INTO posting_skills(posting_id,reading,model,prompt_version,read_at) VALUES(?,?,?,?,?)').run(id, '{}', 'test', 1, '2026-12-20');
  assert.equal(read().calls, 4);
  db.prepare('UPDATE resumes SET name=? WHERE id=?').run('changed',resume.id);
  assert.equal(read().calls, 5);
  assert.throws(() => transaction(db, () => {
    db.exec("UPDATE postings SET description='short'");
    assert.equal(read().calls, 6);
    throw new Error('rollback');
  }), /rollback/);
  assert.equal(read().calls, 5);
  db.exec("UPDATE postings SET description='short'");
  assert.equal(read().calls, 7);
  db.exec("UPDATE postings SET duplicate_of='parent'");
  assert.equal(read().calls, 8);
});

test('a separate SQLite writer invalidates the response even with no writes on our connection', t => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'dayjob-revision-'));
  const { db } = openDatabase(dir);
  const other = openDatabase(dir).db;
  t.after(() => { other.close(); db.close(); rmSync(dir, { recursive: true, force: true }); });
  const cache = skillSnapshots(db);
  let n = 0;
  const read = () => JSON.parse(cache.read('report', {}, () => JSON.stringify({ n: ++n })));
  assert.equal(read().n, 1);
  other.exec("INSERT INTO settings(key, value) VALUES ('app','{}')");
  assert.equal(read().n, 2);
});

test('HTTP serves current skills after changes, with cache-control and origin checks still enforced', async t => {
  const now = clock('2026-12-13T12:00:00Z');
  const app = await createApp({ dataDir: ':memory:', now, startScheduler: false });
  t.after(() => app.close());
  const origin = await app.listen(0);
  const read = async query => {
    const response = await fetch(origin + '/api/skills' + query);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return (await response.json()).groups[0];
  };
  const {id} = app.repo.upsertPosting(example(1));
  assert.equal((await read('')).size, 1);
  assert.equal((await read('?state=saved')).size, 0);
  app.repo.setPostingStatus(id, 'saved');
  assert.equal((await read('?state=saved')).size, 1);
  assert.equal((await read('?days=30')).size, 1);
  now.advance(31 * 86400000);
  assert.equal((await read('?days=30')).size, 0);
  assert.equal((await fetch(origin + '/api/skills', {headers: {origin:'https://example.invalid'}})).status, 403);
  app.repo.updateSettings({ skills: { hidden: ['sql'] } });
  assert.ok(!(await read('')).skills.some(item => item.id === 'sql'));
  app.repo.removePosting(id);
  assert.equal((await read('')).size, 0);
});
