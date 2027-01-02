import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { memoryRepo } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createScorer } from '../server/jobs/scoring/index.mjs';
import { createScheduler } from '../server/jobs/scheduler.mjs';
import { settingsPatch } from '../server/validation.mjs';
import { scoreBatchFor } from '../src/dayjob/score-batch.js';

// Calls overlap for real. Synchronize on the stand-in starting a particular
// call so the checks don't depend on how quickly the test host is running.
function pool({ count = 12, ai = {}, failures = {}, slower = {}, cleanup = 0 } = {}) {
  const { repo } = memoryRepo();
  repo.updateSettings({ ai });
  repo.addResume({ name: 'cv', mime: 'text/plain', size: 5, text: 'Sales' });
  const ids = Array.from({ length: count }, (_, i) => repo.upsertPosting(posting({
    description: 'Sales',
    site: 'manual', externalId: String(i), title: `Sales ${i}`, company: `Firm ${i}`, jobUrl: `https://example.test/jobs/${i}`,
  })).id);
  const started = [], answered = [], aborted = [], overlaps = [], active = new Set();
  const changes = new EventTarget();
  let peak = 0;
  const provider = {
    id: 'claude-cli',
    async status() { await wait(15); return { available: true }; },
    async score({ posting, signal, use }) {
      const n = ids.indexOf(posting.id);
      if (active.has(n)) overlaps.push(n);
      active.add(n);
      peak = Math.max(peak, active.size);
      started.push({ n, model: use?.model, active: active.size, answers: answered.length });
      changes.dispatchEvent(new Event('start'));
      try {
        await wait(60 + (slower[n] || 0), undefined, { signal });
        if (failures[n]) throw new Error(failures[n]);
        answered.push(n);
        return { provider: 'claude-cli', model: use?.model || 'default', score: 70 + n % 10, verdict: 'good', summary: 'ok' };
      } catch (error) {
        if (signal.aborted) { await wait(cleanup); aborted.push(n); }
        throw error;
      } finally { active.delete(n); }
    },
  };
  const make = () => createScorer({ repo, providers: { 'claude-cli': provider }, log: () => {} });
  const afterStarts = count => new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Only ${started.length} of ${count} started`)), 3000);
    function check() {
      if (started.length < count) return;
      clearTimeout(timer);
      changes.removeEventListener('start', check);
      resolve();
    }
    changes.addEventListener('start', check);
    check();
  });
  return { repo, ids, scorer: make(), restart: make, started, answered, aborted, overlaps, afterStarts, get peak() { return peak; } };
}

test('first answer opens the pool, arrivals have consecutive numbers and each call has one usage row', async () => {
  const p = pool({ slower: { 1: 45, 2: 20 } });
  const { repo, scorer, ids } = p;
  const batch = scorer.scoreBatch(ids);
  await p.afterStarts(5);
  assert.deepEqual(p.started.map(call => call.answers), [0, 1, 1, 1, 1]);
  assert.deepEqual((await scorer.status()).progress, { done: 1, total: ids.length });
  const result = await batch;
  assert.equal(p.peak, 4);
  assert.equal(result.scored, ids.length);
  assert.deepEqual(result.results.map(r => r.id), p.answered.map(n => ids[n]));
  const { landed, progress, pending } = await scorer.status();
  assert.deepEqual(landed.map(r => [r.seq, r.id]), p.answered.map((n, i) => [i + 1, ids[n]]));
  assert.equal(repo.usageSummary(new Date('2026-10-21T16:00:00Z')).today.score.calls, ids.length);
  assert.deepEqual([progress, pending], [null, 0]);
});

test('a nonfatal first error opens the pool, a fatal first error stops even after a cache hit', async () => {
  const p = pool({ count: 6, failures: { 0: 'Invalid JSON' } });
  const result = await p.scorer.scoreBatch(p.ids);
  assert.deepEqual([result.scored, result.failed, p.peak], [5, 1, 4]);
  const q = pool({ failures: { 1: 'The API key was rejected.' } });
  await q.scorer.score(q.ids[0]);
  const stopped = await q.scorer.scoreBatch(q.ids);
  assert.deepEqual([stopped.scored, stopped.failed, stopped.skipped, stopped.reason], [1, 1, 10, 'The API key was rejected.']);
  assert.deepEqual(q.started.map(call => call.n), [0, 1]);
});

test('a fatal error mid-batch stops new sends and preserves the other running answers', async () => {
  const p = pool({ failures: { 1: 'Codex was not found.' }, slower: { 2: 30, 3: 35, 4: 40 } });
  const result = await p.scorer.scoreBatch(p.ids);
  assert.deepEqual([result.scored, result.failed, result.skipped, result.reason], [4, 1, 7, 'Codex was not found.']);
  assert.equal(p.started.length, 5);
  assert.equal(p.aborted.length, 0);
  for (const n of [0, 2, 3, 4]) assert.equal(p.repo.getPosting(p.ids[n]).score.score, 70 + n);
});

test('pause holds all four active calls and the queue in batch order, including across a restart', async () => {
  const p = pool({ cleanup: 15 });
  const batch = p.scorer.scoreBatch(p.ids);
  await p.afterStarts(5);
  const joined = p.scorer.score(p.ids[2]);
  p.scorer.pause();
  await assert.rejects(joined, { paused: true });
  const result = await batch;
  assert.deepEqual([result.scored, result.skipped, result.paused], [1, 11, true]);
  assert.deepEqual(p.aborted.sort(), [1, 2, 3, 4]);
  assert.deepEqual(p.repo.getMeta('scoringPaused').ids, p.ids.slice(1));
  await p.scorer.close();
  const restart = p.restart();
  assert.ok(restart.paused);
  const ids = await restart.resume();
  assert.deepEqual(ids, p.ids.slice(1));
  assert.equal((await restart.scoreBatch(ids)).scored, 11);
  assert.equal(new Set(p.answered).size, 12);
});

test('an immediate resume waits for aborted calls and a subsequent close drains all slots', async () => {
  const p = pool({ cleanup: 20 });
  const first = p.scorer.scoreBatch(p.ids);
  await p.afterStarts(5);
  p.scorer.pause();
  const held = await p.scorer.resume();
  assert.deepEqual(held, p.ids.slice(1));
  assert.equal(p.aborted.length, 4);
  assert.ok((await first).paused);
  const second = p.scorer.scoreBatch(held);
  await p.afterStarts(10);
  await p.scorer.close();
  assert.equal(p.aborted.length, 8);
  assert.equal(p.scorer.pending, 0);
  assert.ok((await second).cancelled);
  assert.equal(p.repo.getMeta('scoringPaused'), null);
});

test('two batches share the pool, and cancelling one leaves the other running', async () => {
  const p = pool({ ai: { parallel: 3 } });
  const stop = new AbortController();
  const a = p.scorer.scoreBatch(p.ids.slice(0, 6), { signal: stop.signal });
  const b = p.scorer.scoreBatch(p.ids.slice(6));
  await p.afterStarts(2);
  assert.deepEqual(p.started.map(call => call.n), [0, 6]);
  stop.abort();
  assert.ok((await a).cancelled);
  assert.equal((await b).scored, 6);
  assert.deepEqual(p.aborted, [0]);
  assert.equal(p.peak, 3);
});

test('two fully active batches share the cap, and a single gets the next free slot', async () => {
  const p = pool({ ai: { parallel: 4 }, count: 17 });
  const a = p.scorer.scoreBatch(p.ids.slice(0, 8));
  const b = p.scorer.scoreBatch(p.ids.slice(8, 16));
  await p.afterStarts(6);
  const single = p.scorer.score(p.ids[16], { user: true });
  await p.afterStarts(7);
  assert.equal(p.started[6].n, 16);
  const [first, second] = await Promise.all([a, b, single]);
  assert.deepEqual([p.peak, first.scored, second.scored], [4, 8, 8]);
  assert.equal(new Set(p.answered).size, 17);
});

test('pausing during the availability check holds every job, and closing waits for questions outside the pool', async () => {
  const p = pool({ count: 3 });
  const batch = p.scorer.scoreBatch(p.ids);
  p.scorer.pause();
  assert.ok((await batch).paused);
  assert.deepEqual(await p.scorer.resume(), p.ids);
  assert.equal(p.started.length, 0);
  const ready = Promise.withResolvers();
  let finished = false;
  const provider = {
    async status() { await wait(15); return { available: true }; },
    async ask({ signal }) {
      ready.resolve();
      try { await wait(60, undefined, { signal }); }
      finally { await wait(15); finished = true; }
    },
  };
  const scorer = createScorer({ repo: p.repo, providers: { 'claude-cli': provider } });
  const question = assert.rejects(scorer.ask({}), { name: 'AbortError' });
  await ready.promise;
  await scorer.close();
  assert.equal(finished, true);
  await question;
});

test('a shared call survives its first batch stopping, with unique progress and a single arrival', async () => {
  const p = pool({ count: 4 });
  const stop = new AbortController();
  const a = p.scorer.scoreBatch(p.ids, { signal: stop.signal });
  const b = p.scorer.scoreBatch([p.ids[0], ...p.ids]);
  await p.afterStarts(1);
  const single = p.scorer.score(p.ids[0]);
  assert.deepEqual((await p.scorer.status()).progress, { done: 0, total: 4 });
  stop.abort();
  assert.ok((await a).cancelled);
  assert.equal((await single).score, 70);
  assert.equal((await b).scored, 4);
  assert.equal(p.started.length, 4);
  assert.equal((await p.scorer.status()).landed.length, 4);
  assert.deepEqual(p.aborted, []);
});

test('a batch joins a score already running with the user’s chosen model', async () => {
  const p = pool({ count: 6, slower: { 3: 300 } }); // 60 ms base + 300 ms
  const { scorer, ids, repo } = p;
  const model = 'claude-opus-5-6';
  const single = scorer.score(ids[3], { choice: { model }, user: true });
  await p.afterStarts(1);
  const [, batch] = await Promise.all([single, scorer.scoreBatch(ids)]);
  assert.equal(p.started.filter(call => call.n === 3).length, 1);
  assert.equal(repo.getPosting(ids[3]).score.model, model);
  assert.equal(batch.scored, 6);
});

test('duplicate singles share a failure, force and another model wait without holding a slot', async () => {
  const p = pool({ failures: { 0: 'Invalid JSON' }, ai: { parallel: 2 } });
  const [id, other, third] = p.ids;
  await Promise.all([assert.rejects(p.scorer.score(id), /Invalid JSON/), assert.rejects(p.scorer.score(id), /Invalid JSON/)]);
  assert.equal(p.started.length, 1);
  const first = p.scorer.score(other);
  await p.afterStarts(2);
  const again = p.scorer.score(other, { force: true });
  const chosen = p.scorer.score(other, { choice: { model: 'claude-opus-5-6' } });
  await Promise.all([first, again, p.scorer.score(third)]);
  assert.equal((await chosen).model, 'claude-opus-5-6');
  assert.deepEqual(p.started.map(call => call.n), [0, 1, 2, 1, 1]);
  assert.deepEqual(p.overlaps, []);
});

test('a single goes ahead at the next opening, even at parallel 1, and a new limit applies mid-batch', async () => {
  const p = pool({ ai: { parallel: 1 } });
  const batch = p.scorer.scoreBatch(p.ids.slice(0, 10));
  await p.afterStarts(2);
  const single = p.scorer.score(p.ids[10]);
  await p.afterStarts(4);
  assert.equal(p.peak, 1);
  assert.deepEqual(p.started.map(call => call.n), [0, 1, 10, 2]);
  p.repo.updateSettings({ ai: { parallel: 3 } });
  await Promise.all([batch, single]);
  assert.equal(p.peak, 3);
});

test('scoring settings preserve saved limits and accept only whole numbers in range', () => {
  const { repo } = memoryRepo();
  assert.deepEqual([repo.getSettings().ai.maxPerRun, repo.getSettings().ai.parallel], [40, 4]);
  repo.saveSettings({ ...repo.getSettings(), ai: { maxPerRun: 17 } });
  assert.deepEqual([repo.getSettings().ai.maxPerRun, repo.getSettings().ai.parallel], [17, 4]);
  for (const [key, allowed, refused] of [
    ['maxPerRun', [0, 1, 1000], [-1, 1001, 3.5, '0', null]],
    ['parallel', [1, 4, 8], [0, 9, 1.5, '2', null]],
  ]) {
    for (const value of allowed) assert.equal(repo.updateSettings(settingsPatch({ ai: { [key]: value } })).ai[key], value);
    for (const value of refused) assert.throws(() => settingsPatch({ ai: { [key]: value } }), /whole number/);
  }
});

test('unlimited scoring takes the whole backlog, including saved-only scheduled runs', async () => {
  const p = pool({ ai: { maxPerRun: 0, scoreMode: 'saved' }, count: 6 });
  const { repo, scorer, ids } = p;
  for (const id of ids.slice(0, 3)) repo.setPostingStatus(id, 'saved');
  assert.equal(repo.unscoredPostingIds(0).length, 6);
  assert.equal(repo.unscoredPostingIds(1).length, 1);
  const runner = { run: async () => ({ run: { id: 'stand-in', status: 'succeeded', detail: [] }, newIds: ids }) };
  const scheduler = createScheduler({ repo, runner, scorer, notify: () => {}, log: assert.fail });
  assert.equal((await scheduler.runNow({ track: false })).scoring.scored, 3);
  assert.equal(repo.unscoredPostingIds(0, { savedOnly: true }).length, 0);
  assert.equal((await scorer.scoreBatch(undefined, { limit: 1 })).scored, 1);
  assert.equal((await scorer.scoreBatch()).scored, 2);
});

test('the feed button counts the exact request and shows the remainder, with no cap on ticks', () => {
  const items = [{ id: 'a' }, { id: 'b', score: { score: 0 } }, { id: 'c' }, { id: 'd' }];
  const button = (limit, picked = [], t = (_, en) => en) => scoreBatchFor(items, new Set(picked), limit, t);
  assert.deepEqual(button(1), { ids: ['a'], label: 'Score 1 job', title: '2 jobs in this list will remain unscored.' });
  assert.equal(button(0).label, 'Score 3 jobs');
  assert.equal(button(1000, [], zh => zh).label, '给 3 个岗位打分');
  assert.deepEqual(button(1, ['c', 'd']).ids, ['c', 'd']);
});
