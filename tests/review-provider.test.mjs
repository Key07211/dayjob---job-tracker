import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { createChannels } from '../server/review/channels.mjs';
import { createReviewer } from '../server/review/provider.mjs';

const usage = { inputTokens: 43, outputTokens: 18 };
const task = { task: 'fake-task' };
function setup(t, transport, patch = {}) {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  repo.setMeta('assistant', { engine: 'anthropic-api', models: { 'anthropic-api': 'claude-opus-5-6' } });
  const settings = { mode: 'smart', service: 'openai-api', model: 'gpt-6.3-astra',
    organize: false, organizer: 'gpt-6.3-astra', limit: 2, daily: 10, ...patch };
  const channels = createChannels(repo, { reviewTransport: transport });
  const reviewer = createReviewer({ db, repo, channels, transport, settings: () => settings, timeout: 140 });
  t.after(() => {
    reviewer.close();
    db.close();
  });
  return { db, reviewer, settings, repo };
}
test('memory organization and smart review require separate consent and readback is always local', async t => {
  const calls = [];
  const { reviewer, settings } = setup(t, async ({ provider }) => {
    calls.push(provider);
    return { text: '{}', usage };
  }, { mode: 'basic' });
  await assert.rejects(reviewer.ask('before', {}, task), /REVIEW_UNAVAILABLE/);
  await assert.rejects(reviewer.ask('organize', {}, task), /REVIEW_UNAVAILABLE/);
  settings.organize = true;
  await reviewer.ask('organize', {}, task);
  settings.organizer = 'unknown-endpoint';
  await assert.rejects(reviewer.ask('organize', {}, task), /REVIEW_UNAVAILABLE/);
  settings.mode = 'smart';
  await reviewer.ask('before', {}, task);
  await assert.rejects(reviewer.ask('after', {}, task), /REVIEW_UNAVAILABLE/);
  assert.deepEqual(calls, ['openai-api', 'anthropic-api']);
});

test('only memory organization uses its own key and daily and per-task limits', async t => {
  const calls = [];
  const { db, repo, reviewer, settings } = setup(t, async ({ provider, model }) => {
    calls.push([provider, model]);
    return { text: '{}', usage };
  }, { organize: true, limit: 0.01, daily: 1 });
  repo.updateSettings({ apiKeys: [
    { id: 'assistant', service: 'anthropic', key: 'fake-a', active: true },
    { id: 'organizer', service: 'openai', key: 'fake-b', active: true },
  ] });
  await reviewer.ask('before', {}, task);
  await assert.rejects(reviewer.ask('organize', {}, task), /REVIEW_BUDGET/);
  settings.limit = 1;
  settings.daily = 0.01;
  await assert.rejects(reviewer.ask('organize', {}, task), /REVIEW_BUDGET/);
  // Historical review usage must not spend today's memory budget.
  db.prepare("UPDATE review_usage SET cost=2 WHERE phase='before'").run();
  settings.daily = 1;
  await reviewer.ask('organize', {}, task);
  assert.deepEqual(calls, [['anthropic-api', 'claude-opus-5-6'], ['openai-api', 'gpt-6.3-astra']]);
  assert.deepEqual(db.prepare('SELECT key_id FROM review_usage ORDER BY phase').all().map(x => x.key_id),
    ['assistant', 'organizer']);
});

test('an in-flight organizer reservation excludes the next extraction, and a smart timeout never retries', async t => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const { reviewer, settings } = setup(t, async () => {
    calls++;
    await gate.promise;
    return { text: '{}', usage };
  }, { organize: true });
  const first = reviewer.ask('organize', {}, task);
  const held = reviewer.spend().held;
  assert.ok(held > 0);
  settings.daily = held;
  await assert.rejects(reviewer.ask('organize', {}, { task: 'job-2' }), /BUDGET/);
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
  await assert.rejects(second.reviewer.ask('before', {}, task), /REVIEW_TIMEOUT/);
  await assert.rejects(second.reviewer.ask('before', {}, task), /REVIEW_UNKNOWN/);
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
  await assert.rejects(reviewer.ask('before', {}, { ...task, remaining: 0.001 }), /REVIEW_BUDGET/);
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
  await assert.rejects(reviewer.ask('before', {}, task), /REVIEW_UNAVAILABLE/);
  assert.ok(reviewer.spend().held > 0);
  await assert.rejects(reviewer.ask('before', {}, task), /REVIEW_UNKNOWN/);
  assert.equal(hits, 1);
});
