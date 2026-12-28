import test from 'node:test';
import assert from 'node:assert/strict';
import { channel } from '../desktop/backend-channel.cjs';
import { setTimeout as delay } from 'node:timers/promises';

function pair(left = {}, right = {}) {
  const messages = [];
  const link = other => value => {
    const copy = structuredClone(value);
    messages.push(copy);
    queueMicrotask(() => other().receive(copy));
  };
  const a = channel('generation', link(() => b), left);
  const b = channel('generation', link(() => a), right);
  return { a, b, messages };
}

test('nested reverse call, concurrent controls and out-of-order replies', async () => {
  const gate = Promise.withResolvers();
  const { a, b } = pair({ pick: id => id + 1 }, {
    attachment: async id => { await gate.promise; return b.call('pick', id); },
    status: () => 'ok',
  });
  const slow = a.call('attachment', 1);
  assert.equal(await a.call('status'), 'ok');
  gate.resolve();
  assert.equal(await slow, 2);
  await assert.rejects(a.call('constructor'), /Unsupported/);
  await assert.rejects(a.call('runScript'), /Unsupported/);
  assert.equal(a.size(), 0);
});

test('cancellation reaches the other side; late completion cannot replay a write', async () => {
  let writes = 0;
  const stopped = Promise.withResolvers(), started = Promise.withResolvers();
  const { a, b, messages } = pair({}, { upload: async (_, signal) => {
    writes++;
    started.resolve();
    await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
    stopped.resolve();
    return 'late';
  } });
  const controller = new AbortController();
  const work = a.call('upload', null, { signal: controller.signal });
  await started.promise;
  controller.abort();
  await assert.rejects(work, { name: 'AbortError' });
  await stopped.promise;
  b.receive(messages[0]);
  await delay(5);
  assert.equal(writes, 1);
  assert.equal(b.size(), 0);
});

test('deadline, stale generation and disconnect release waiters with no replay', async () => {
  const { a, b, messages } = pair({}, { block: () => new Promise(() => {}) });
  const first = a.call('block', {}, { timeout: 20 });
  a.receive({ ...messages[0], kind: 'result', epoch: 'old', value: 'stale' });
  await assert.rejects(first, /timed out/);
  const next = a.call('block');
  a.dispose();
  b.dispose();
  await assert.rejects(next, /disconnected/);
  await assert.rejects(a.call('block'), /disconnected/);
  assert.equal(a.size() + b.size(), 0);
});

test('an already sent action can report its receipt after stop without repeating the write', async () => {
  const started = Promise.withResolvers();
  let attempts = 0;
  const { a, b } = pair({}, {
    action: async (_, signal) => {
      attempts++;
      started.resolve();
      await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      return { recorded: true };
    },
  });
  const controller = new AbortController();
  const pending = a.call('action', {}, { signal: controller.signal, settleOnStop: true, timeout: 250 });
  await started.promise;
  controller.abort();
  assert.deepEqual(await pending, { recorded: true });
  assert.equal(attempts, 1);
  assert.equal(a.size() + b.size(), 0);
});

test('expired or malformed operations cannot write, even before the caller notices the timeout', async () => {
  let writes = 0;
  const { b } = pair({}, { save: () => { writes++; } });
  const op = { kind: 'request', epoch: 'generation', version: 1, op: 'save' };
  b.receive({ ...op, id: 1, deadline: Date.now() - 1 });
  b.receive({ ...op, id: 2, deadline: Infinity });
  await Promise.resolve();
  assert.equal(writes, 0);
  b.dispose();
});
