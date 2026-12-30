import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGuard } from '../desktop/application-guard.cjs';
function fixture(review) {
  const field = { ref: 'e1', kind: 'text', label: 'First name', value: '' };
  const context = {
    run: { key: 'role', postingId: '1' },
    hold: {
      away: async job => {
        context.away++;
        return job;
      },
    },
    away: 0,
  };
  const tab = { id: 1 };
  const profile = { revision: 1, epoch: 'a', reviewEnabled: true };
  const guard = createGuard({
    review,
    profile: () => profile,
    current: () => true,
    inventory: async () => ({ fields: [{ ...field }], document: 1, url: 'https://jobs.example.test/jobs/123' }),
  });
  return { guard, profile, tab, context, field };
}

test('a form change after reservation but before dispatch releases just that attempt', async () => {
  const calls = [];
  const { guard, profile, tab, context } = fixture(async request => {
    calls.push(request.op);
    if (request.op === 'send') profile.revision++;
    return { receipt: request.op, ready: true, intent: 'attempt', until: Date.now() + 10000 };
  });
  const ticket = await guard.ready(tab, context);
  await assert.rejects(guard.commit(tab, context, ticket, 'send'), /PROFILE_STALE/);
  assert.deepEqual(calls, ['before', 'after', 'send', 'not-dispatched']);
});
test('a paused review cannot continue on another version or overwrite a manual edit', async () => {
  for (const change of ['profile', 'input', 'stopped']) {
    const gate = Promise.withResolvers(),
      waiting = Promise.withResolvers(),
      cancel = new AbortController();
    const { guard, context, field, profile, tab } = fixture(async () => {
      waiting.resolve();
      return gate.promise;
    });
    context.signal = cancel.signal;
    const call = guard.begin(tab, context, [{ ref: 'e1', value: 'Test' }]);
    await waiting.promise;
    if (change === 'profile') profile.revision++;
    if (change === 'input') field.value = 'User';
    if (change === 'stopped') cancel.abort();
    gate.resolve({ receipt: 'one' });
    await assert.rejects(call, /PROFILE_STALE|FRAME_CHANGED|REVIEW_CANCELLED/);
    assert.equal(context.away, 1);
  }
});
test('a reviewed form is re-read after approval and never gets a second send or a second paid check', async () => {
  const calls = [];
  const { guard, context, field, tab } = fixture(async q => {
    calls.push(q.op);
    return { receipt: q.op, ready: true, intent: 'one', until: Date.now() + 10000 };
  });
  const before = await guard.begin(tab, context, [{ ref: 'e1', value: 'Test' }]);
  field.value = 'Test';
  await guard.finish(tab, context, before);
  const approved = await guard.ready(tab, context);
  assert.deepEqual(calls, ['before', 'after', 'before', 'after']);
  field.value = 'Changed';
  await assert.rejects(guard.commit(tab, context, approved, 'send'), /FRAME_CHANGED/);
  assert.deepEqual(calls, ['before', 'after', 'before', 'after']);
  field.value = 'Test';
  const another = await guard.ready(tab, context);
  await guard.commit(tab, context, another, 'send');
  await assert.rejects(guard.commit(tab, context, another, 'send'), /SEND_UNKNOWN|FRAME_CHANGED/);
  assert.equal(calls.filter(op => op === 'send').length, 1);
});
