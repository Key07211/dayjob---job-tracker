import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewAttachments } from '../desktop/review-attachments.cjs';
import { createGuard } from '../desktop/application-guard.cjs';

function fixture() {
  const tab = {};
  const calls = [];
  const field = { label: 'Resume', kind: 'file', identity: 1, ref: 'e1', files: [], value: false };
  const guard = createGuard({
    profile: () => ({ reviewEnabled: true, epoch: 'test', revision: 1 }),
    current: () => true,
    inventory: async (tab, ctx, replacing) => {
      const page = { fields: [structuredClone(field)], document: 1 };
      await attachments.inspect(tab, page, replacing);
      return page;
    },
    review: async ({ op }) => {
      calls.push(op);
      return op === 'live' || { receipt: op, ready: true };
    },
  });
  const attachments = reviewAttachments({
    guard, context: () => ({}), formVersion: () => 1, fileVersion: () => 1, fileShown: () => false,
    fail: (_, code) => { throw new Error(code); },
  });
  const send = (size, write) => attachments.send(tab, 'resume', field.ref, null, [{ name: 'test.txt', size }], write);
  function keep(size) {
    field.files = [['test.txt', size, 1]];
    field.value = true;
    return { attached: true };
  }
  return { send, keep, field, calls };
}

test('an unreadable picker uses the original guarded handoff once without a reviewer call', async () => {
  const ctx = {};
  const attachments = reviewAttachments({
    guard: { read: async () => ({ fields: [], unreadable: true }) },
    context: () => ctx, formVersion: () => 1, fileVersion: () => 1,
    fail: (_, code) => { throw new Error(code); },
  });
  let writes = 0;
  const result = await attachments.send({}, 'resume', 'e1', null, [{ name: 'example.txt', size: 4 }], async replace => {
    assert.equal(replace, undefined);
    writes++;
    return { attached: true };
  });
  assert.ok(result.attached && ctx.reviewNote);
  assert.equal(writes, 1);
});

test('a failed upload may be tried again after a fresh attachment check', async () => {
  const { send, keep, calls } = fixture();
  await assert.rejects(send(1, async () => ({ attached: false, reason: 'failed' })), /ATTACHMENT_UNCONFIRMED/);
  await send(1, async () => keep(1));
  assert.deepEqual(calls, ['before', 'live', 'before', 'live', 'after']);
});

test('a replacement picker can receive a new verified file but never silently overwrites a manual choice', async () => {
  const { send, keep, field, calls } = fixture();
  await send(1, async () => keep(1));
  field.identity++;
  field.ref = 'e2';
  field.value = false;
  field.files = [];
  await send(2, async () => keep(2));
  assert.deepEqual(calls, ['before', 'live', 'after', 'before', 'live', 'after']);
  keep(3);
  const kept = await send(4, async () => assert.fail('overwrote manual file'));
  assert.equal(kept.attached, false);
  assert.equal(kept.reason, 'already');
});

test('a server-confirmed file can outlive its picker without a second handoff', async () => {
  const { send, field, calls } = fixture();
  const result = await send(9, async () => {
    field.ref = 'replacement';
    field.identity++;
    return { attached: true, attachmentStatus:'confirmed' };
  });
  assert.equal(result.attachmentStatus, 'confirmed');
  const again = await send(9, () => assert.fail('repeated the upload'));
  assert.equal(again.attachmentStatus, 'confirmed');
  assert.deepEqual(calls,['before','live','after']);
});

test('a missing receipt is reported once without aborting the next review or repeating the upload', async () => {
  const { send, calls } = fixture();
  const result = await send(11, async () => ({attached:false, reason:'unverified', attachmentStatus:'uncertain'}));
  assert.equal(result.attachmentStatus, 'uncertain');
  assert.equal((await send(11, () => assert.fail('repeated a handoff without a visible error'))).attachmentStatus, 'uncertain');
  assert.deepEqual(calls,['before','live']);
});
