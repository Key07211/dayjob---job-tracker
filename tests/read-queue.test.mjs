import test from 'node:test';
import assert from 'node:assert/strict';
import { readQueue, pollAfter } from '../src/requests/read-queue.js';

test('twenty callers share one read through body completion, nineteen can cancel independently', async () => {
  const queue = readQueue(), body = Promise.withResolvers();
  const controls = Array.from({ length: 20 }, () => new AbortController());
  const work = controls.map(c => queue.read('a', () => body.promise, { signal: c.signal }));
  controls.slice(0, 19).forEach(c => c.abort());
  body.resolve(42);
  const results = await Promise.allSettled(work);
  assert.equal(results.filter(r => r.reason?.name === 'AbortError').length, 19);
  assert.equal(results.at(-1).value, 42);
  assert.deepEqual(queue.stats(), { active: 0, requests: 1, subscribers: 20, queued: 0 });
});
test('invalidation carries readers over to new generation, final abort drops queued reads', async () => {
  const queue = readQueue(), old = Promise.withResolvers();
  const first = queue.read('a', () => queue.stats().requests === 1 ? old.promise : 2);
  queue.invalidate();
  assert.equal(await first, 2);
  old.reject(new Error('late'));
  const stop = new AbortController(), work = Promise.withResolvers();
  const blocked = queue.read('b', () => work.promise, { low: true });
  const other = queue.read('c', () => assert.fail(), { signal: stop.signal, low: true });
  stop.abort();
  await assert.rejects(other, { name: 'AbortError' });
  work.resolve();
  await blocked;
  assert.equal(queue.stats().active, 0);
});
test('polling waits for settlement and retries failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers();
  let count = 0;
  const stop = pollAfter(async () => { count++; if (count === 1) await gate.promise; throw new Error('offline'); }, 10);
  t.mock.timers.tick(50);
  assert.equal(count, 1);
  gate.resolve();
  await new Promise(resolve => setImmediate(resolve));
  t.mock.timers.tick(10);
  stop();
  assert.equal(count, 2);
});
