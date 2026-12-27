import test from 'node:test';
import assert from 'node:assert/strict';
import { ordinary, openOrdinary, started, navigationBudget, within } from '../desktop/navigation-budget.cjs';

const url = 'https://site.invalid/jobs/1?role=abc#details';
test('manual navigation keeps the full target and ignores superseded completions', async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const tab = { view: { webContents: { loadURL: target => target === url ? first.promise : second.promise } } };
  openOrdinary(tab, url);
  started(tab, url);
  assert.equal(tab.pendingOpen.target, url);
  openOrdinary(tab, url + '2');
  first.reject(new Error('aborted'));
  await Promise.resolve();
  assert.equal(tab.pendingOpen.target, url + '2');
  started(tab, url + '2');
  started(tab, url + '2');
  assert.equal(tab.pendingOpen, null);
  second.resolve();
  for (const link of ['/oauth/callback', '/verify', '/reset-password', '/login', '/?access_token=x', '/?state=x', '/#code=x']) {
    assert.equal(ordinary(new URL(link, url)), false);
  }
});
test('read reuse requires a successful stable structured job in the same batch and session', () => {
  const budget = navigationBudget();
  const batch = budget.batch();
  const job = { url, structured: true, title: 'Analyst', description: 'SQL' };
  for (const bad of [{ error: 'no' }, { url: url + '2' }, { gate: true }, { here: true }, { structured: false }]) {
    batch.keep(url, { ...job, ...bad }, 0, 200);
    assert.equal(batch.get(url), null);
  }
  batch.keep(url, job, 0, 403);
  assert.equal(batch.get(url), null);
  batch.keep(url, job, 0, 200);
  assert.deepEqual(batch.get(url), job);
  assert.equal(batch.get(url + '2'), null);
  assert.equal(budget.batch().get(url), null);
  budget.changed();
  batch.keep(url, job, 0, 200);
  assert.equal(batch.get(url), null);
});
test('a timed-out caller does not release an unfinished navigation', async () => {
  const budget = navigationBudget(), work = Promise.withResolvers();
  budget.observe(work.promise);
  assert.equal(await within(work.promise, 5), 'timeout');
  assert.equal(budget.stats().active, 1);
  work.resolve();
  await work.promise;
  assert.equal(budget.stats().active, 0);
});
