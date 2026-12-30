import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { createReviewer } from '../server/review/provider.mjs';

const usage = { inputTokens: 43, outputTokens: 18 };
const task = { task: 'fake-task' };
function setup(t, transport, patch = {}) {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  const settings = { model: 'claude-opus-5-6', review: true, organize: false, limit: 2, daily: 10, ...patch };
  const reviewer = createReviewer({ db, repo, transport, settings: () => settings, timeout: 140 });
  t.after(() => {
    reviewer.close();
    db.close();
  });
  return { db, reviewer, settings, repo };
}
test('organizing memory and reviewing an application require separate consent and a known premium model', async t => {
  let calls = 0;
  const { reviewer, settings } = setup(
    t,
    async () => {
      calls++;
      return { text: '{}', usage };
    },
    { review: false }
  );
  await assert.rejects(reviewer.ask('before', {}, task), /REVIEW_UNAVAILABLE/);
  await assert.rejects(reviewer.ask('organize', {}, task), /REVIEW_UNAVAILABLE/);
  settings.review = true;
  settings.model = 'unknown-endpoint';
  await assert.rejects(reviewer.ask('before', {}, task), /REVIEW_UNAVAILABLE/);
  assert.equal(calls, 0);
});
test('an in-flight reservation excludes the next job, and a timeout never retries', async t => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const { reviewer, settings } = setup(t, async () => {
    calls++;
    await gate.promise;
    return { text: '{}', usage };
  });
  const first = reviewer.ask('before', {}, task);
  const held = reviewer.spend().held;
  assert.ok(held > 0);
  settings.daily = held;
  await assert.rejects(reviewer.ask('before', {}, { task: 'job-2' }), /BUDGET/);
  gate.resolve();
  assert.deepEqual(await first, {});
  assert.equal(calls, 1);
  assert.equal(reviewer.spend().held, 0);
  assert.ok(reviewer.spend().spent > 0);
  let attempts = 0;
  const second = setup(t, async () => {
    attempts++;
    return new Promise(() => {});
  });
  await assert.rejects(second.reviewer.ask('after', {}, task), /REVIEW_TIMEOUT/);
  await assert.rejects(second.reviewer.ask('after', {}, task), /REVIEW_UNKNOWN/);
  assert.equal(attempts, 1);
  assert.equal(second.reviewer.spend().unknown, 1);
});
test('bad JSON and 429 return a reason code, never leak raw provider errors or report an unknown bill as free', async t => {
  for (const fake of [
    () => ({ text: '{} trailing', usage }),
    () => ({ text: '{}' }),
    () => {
      throw Object.assign(Error('secret-api-input'), { status: 429 });
    },
  ]) {
    const { reviewer } = setup(t, fake);
    await assert.rejects(
      reviewer.ask('before', {}, task),
      error => /^REVIEW_/.test(error.message) && !error.message.includes('secret-api-input')
    );
    assert.ok(reviewer.spend().spent > 0 || reviewer.spend().unknown > 0);
  }
});
test('account and scheduled limits include in-flight reservations before a paid request starts', async t => {
  let sent = 0;
  const { reviewer, repo } = setup(t, () => {
    sent++;
    return { text: '{}', usage };
  });
  repo.updateSettings({
    apiKeys: [
      { id: 'test', service: 'anthropic', key: 'fixture', active: true, allowance: { kind: 'monthly', amount: 0.0001 } },
    ],
  });
  await assert.rejects(reviewer.ask('before', {}, task), /REVIEW_BUDGET/);
  assert.equal(sent, 0);
  repo.updateSettings({ apiKeys: [] });
  await assert.rejects(reviewer.ask('after', {}, { ...task, remaining: 0.001 }), /REVIEW_BUDGET/);
  assert.equal(sent, 0);
});

test('a key change while a review is in flight never bills the newly selected account', async t => {
  const gate = Promise.withResolvers();
  const { reviewer, repo, db } = setup(t, async () => {
    await gate.promise;
    return { text: '{}', usage };
  });
  const choose = id =>
    repo.updateSettings({
      apiKeys: ['a', 'b'].map(key => ({ id: key, key: 'fake-' + key, service: 'anthropic', name: key, active: key === id })),
    });
  choose('a');
  const pending = reviewer.ask('before', {}, task);
  choose('b');
  gate.resolve();
  await pending;
  assert.equal(db.prepare('SELECT key_id FROM review_usage').get().key_id, 'a');
  assert.equal(db.prepare('SELECT key_id FROM ai_usage').get().key_id, 'a');
});
test('an interrupted usage write holds the reservation and cannot start a second provider call', async t => {
  let hits = 0;
  const { reviewer, repo } = setup(t, async () => {
    hits++;
    return { text: '{}', usage };
  });
  repo.logUsage = () => {
    throw new Error('simulated storage failure');
  };
  await assert.rejects(reviewer.ask('after', {}, task), /REVIEW_UNAVAILABLE/);
  assert.ok(reviewer.spend().held > 0);
  await assert.rejects(reviewer.ask('after', {}, task), /REVIEW_UNKNOWN/);
  assert.equal(hits, 1);
});
