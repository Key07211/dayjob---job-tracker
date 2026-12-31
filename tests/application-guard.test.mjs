import { test } from 'node:test';
import assert from 'node:assert/strict';
import { explanation, rememberFailures } from '../desktop/review-errors.cjs';
import { runInNewContext } from 'node:vm';
import reader from '../desktop/review-page.cjs';
import fields from '../desktop/review-fields.cjs';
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

test('the isolated reader only accesses binary eligibility candidates in the form being sent', () => {
  const input = (name, value, props = {}) => ({
    name, type: 'hidden', getAttribute() {}, matches: selector => selector === 'input,select',
    get value() { assert.notEqual(value, undefined, 'accessed ' + name); return value; }, ...props,
  });
  const button = { form: { elements: [
    input('salary'), input('consent'), input('sponsorship_privacy'), input('trackingId'),
    input('work_authorization', '0'), input('sponsorship', ''), input('needs_sponsorship', 'TRUE'),
    input('question_4', '44', { id: 'workAuthorized', selectedOptions: [{ text: 'No' }] }),
  ] }, getAttribute() {}, matches: () => false };
  const controls = [button];
  const make = runInNewContext(reader.INVENTORY_SOURCE, { document: { body: {} } });
  const inventory = make({
    roots: () => ({ found: [], frames: [] }), controls: () => controls, refFor: node => node === button ? 'send' : 'visible',
    ownerOfField: () => 'form', name: () => 'Submit', role: node => node === button ? 'button' : 'select',
    factOf: () => ({ label: 'Do you require sponsorship in the US?' }), secret: () => false,
    around() {}, editable: () => false, disabled: () => false, shown: () => false,
  });
  assert.equal(inventory().hidden.length, 0);
  assert.equal(inventory({ sendRef: 'other' }).hidden.length, 0);
  assert.deepEqual(structuredClone(inventory({ sendRef: 'send' }).hidden), [
    { label: 'needs_sponsorship', value: 'yes' }, { label: 'workAuthorized', value: 'no' },
  ]);
  controls.push({ ...input('public', 'yes'), tagName: 'SELECT', type: 'select-one', options: [], selectedIndex: -1 });
  button.form.elements = [input('needs_sponsorship')];
  assert.equal(inventory({ sendRef: 'send' }).hidden.length, 0);
});

test('an unrelated frame or an incomplete inventory leaves a readable write under review', async () => {
  const calls = [];
  const page = { fields: [{ ref: 'e1', kind: 'text', label: 'Name', value: '' }],
    frames: ['https://captcha.example/'], incomplete: true, document: 1 };
  const guard = createGuard({
    profile: () => ({ epoch: 'boot', revision: 1, reviewEnabled: true, reviewMode: 'smart' }),
    current: () => true, inventory: async () => structuredClone(page),
    review: async ({ op }) => { calls.push(op); return { receipt: op }; },
  });
  const result = await guard.write({}, {}, [{ ref: 'e1', value: 'Sam' }], async () => {
    page.fields[0].value = 'Sam';
    return {};
  });
  assert.deepEqual(calls, ['before', 'after']);
  assert.equal(result.reviewNote, undefined);
  page.fields = [];
  for (const ctx of [{}, { batch: {} }, { scheduled: true }]) {
    const local = await guard.write({}, ctx, [{ ref: 'missing', value: 'Sam' }], async () => ({ typed: true }));
    assert.ok(local.typed && local.reviewNote);
  }
  assert.deepEqual(calls, ['before', 'after']);
});

test('a reviewed replacement compares the full current value, even for a previously invalid input', () => {
  const proof = { kind: 'text', label: 'Nickname', value: 'wrong', invalid: true };
  assert.ok(fields.matchesProof({ ...proof, label: 'Nickname (5/50)', identity: 2 }, proof));
  for (const value of ['manual', '', 'wrong ']) assert.ok(!fields.matchesProof({ ...proof, value }, proof));
  assert.ok(!fields.matchesProof({ ...proof, label: 'Last name' }, proof));
  const choice = { kind: 'choice', label: 'Location', value: 'CA', options: ['CA', 'FL'] };
  assert.ok(!fields.matchesProof({ ...choice, options: ['FL', 'CA'] }, choice));
});

test('only a pending write depends on the order of known rows', async () => {
  const rows = ['January', 'February', 'March'];
  const { guard, field, tab, context } = fixture(async ({ op }) => {
    field.options = op === 'before' ? [...rows] : ['March'];
    return { receipt: op };
  });
  Object.assign(field, { kind: 'choice', label: 'Start month' });
  const edit = [{ ref: field.ref, value: 'March' }];
  const closed = { ...field };
  const start = await guard.begin(tab, context, edit);
  assert.ok(fields.matchesProof(field, closed));
  assert.ok(fields.matchesProof({ ...field, options: [] }, field));
  field.value = 'March';
  await guard.finish(tab, context, start);
  assert.deepEqual(field.options, ['March']);

  field.options = [...rows].reverse();
  assert.equal(fields.matchesProof(field, { ...field, options: rows }), false);
  await assert.rejects(guard.begin(tab, context, edit), e => e.code === 'FIELD_EDITED');
});

test('a new ref needs a unique question or a unique exact row match among repeated labels', async () => {
  const original = { kind: 'choice', label: 'Location', ref: 'old', options: ['London', 'Paris'], value: '' };
  const page = { document: 1, fields: [original] };
  const guard = createGuard({
    current: () => true, profile: () => ({ epoch: 'a', revision: 1, reviewEnabled: true }),
    inventory: async () => structuredClone(page), review: async ({ op }) => ({ receipt: op }),
  });
  const tab = {};
  async function readback(fields) {
    page.fields = [original];
    const start = await guard.begin(tab, {}, [{ ref: 'old', value: 'Paris' }]);
    page.fields = fields;
    return guard.finish(tab, {}, start);
  }
  const kept = { ...original, ref: 'new', value: 'Paris' };
  const other = { ...original, ref: 'other', options: ['Paris', 'London'] };
  assert.deepEqual((await readback([other, kept])).data.fields, [kept]);
  await assert.rejects(readback([other, { ...kept, options: ['Paris'] }]), /REVIEW_NOT_KEPT/);
  await assert.rejects(readback([kept, { ...kept, ref: 'copy' }]), /REVIEW_NOT_KEPT/);
});

test('readback follows edited questions through a re-render and still stops on another document or posting', async () => {
  const field = { ref: 'e1', kind: 'text', label: 'Nickname', value: 'Old', identity: 1 };
  const page = { fields: [field], document: 1, postingId: 'one' };
  const guard = createGuard({
    profile: () => ({ epoch: 'a', revision: 1, reviewEnabled: true }),
    current: () => true, inventory: async () => structuredClone(page),
    review: async ({ op }) => {
      if (op === 'before') page.fields.push({ ref: 'extra', kind: 'text', label: 'City', value: 'Example' });
      return { receipt: op };
    },
  });
  const tab = {};
  await guard.write(tab, {}, [{ ref: 'e1', value: 'Sam' }], async () => {
    Object.assign(field, { identity: 5, ref: 'e5', label: 'Nickname (3/50)', value: 'Sam' });
    page.fields[1].value = 'Elsewhere';
  });
  for (const key of ['postingId', 'document', 'url']) {
    const start = await guard.begin(tab, {}, [{ ref: 'e5', value: 'Sam' }]);
    page[key] = 'changed';
    await assert.rejects(guard.finish(tab, {}, start), /FRAME_CHANGED/);
  }
});

test('send renews across read-only ticks and new refs, and rechecks a changed answer', async () => {
  const calls = [];
  const fields = [{ ref: 'e1', kind: 'text', label: 'City', value: 'London' },
    { ref: 'time', kind: 'text', label: 'Saved at', readOnly: true, value: 0 }];
  const guard = createGuard({
    profile: () => ({ epoch: 'a', revision: 1, reviewEnabled: true }),
    current: () => true,
    inventory: async () => {
      fields[1].value++;
      return { fields: structuredClone(fields), document: 1 };
    },
    review: async ({ op }) => { calls.push(op); return { receipt: op, ready: true }; },
  });
  const tab = {};
  const ticket = await guard.ready(tab, {});
  fields[0].ref = 'new';
  fields.push({ ref: 'optional', kind: 'text', label: 'Extra' });
  assert.equal((await guard.refresh(tab, {}, ticket)).changed, undefined);
  assert.deepEqual(calls, ['before', 'after', 'renew']);
  fields[0].value = 'Paris';
  assert.deepEqual((await guard.refresh(tab, {}, ticket)).changed, ['City']);
  assert.deepEqual(calls, ['before', 'after', 'renew', 'before', 'after']);
});

test('formatting during a pending readback or send does not undo equivalent answers', async () => {
  const { guard, context, field, tab } = fixture(async ({ op }) => {
    if (op === 'after') field.value = '100,000.00 USD';
    return { receipt: op, ready: true, intent: 'one', until: Date.now() + 10000 };
  });
  Object.assign(field, { label: 'Desired salary', value: '' });
  const start = await guard.begin(tab, context, [{ ref: field.ref, value: '100000' }]);
  field.value = '$100,000';
  await guard.finish(tab, context, start);
  const ticket = await guard.ready(tab, context);
  field.value = '100000';
  assert.equal((await guard.refresh(tab, context, ticket)).changed, undefined);
  field.value = '10,000';
  await assert.rejects(guard.commit(tab, context, ticket, 'send'), /REVIEW_ANSWERS_CHANGED/);
});

test('the second identical tool failure names the question and tells the assistant to stop retrying', () => {
  const explain = rememberFailures();
  const tab = {};
  const field = { label: 'Work authorization', kind: 'choice', ref: 'e1', value: 'old' };
  const data = { document: 1, fields: [field, { label: 'Saved', readOnly: true, value: 0 }] };
  function message(input = { ref: 'e1', text: 'private' }, code = 'FIELD_EDITED') {
    const error = new Error(code);
    error.question = field;
    explain(error, tab, 'type', input, data);
    assert.equal(error.code, code);
    assert.match(error.message, /Work authorization/);
    assert.ok(!error.message.includes('private'));
    return error.message;
  }
  const stop = /stop retrying.*report/i;
  assert.doesNotMatch(message(), stop);
  data.fields[1].value++;
  field.options = ['Yes', 'No'];
  assert.match(message(), stop);
  field.value = 'changed';
  assert.doesNotMatch(message(), stop);
  data.document++;
  assert.doesNotMatch(message(), stop);
  assert.doesNotMatch(message({ ref: 'e1', text: 'different' }), stop);
  assert.doesNotMatch(message(undefined, 'REVIEW_NOT_KEPT'), stop);
  assert.match(explanation('REVIEW_MISMATCH', { label: 'sponsorship', hidden: 'yes' }), /hidden answer "sponsorship: yes".*differs/);
});

test('a cleared validation message releases the old refusal even when answers did not change', async () => {
  const page = { document: 1, fields: [{ ref: 'e1', kind: 'text', label: 'City', value: 'London' }],
    validation: true, validationLabel: 'Phone number' };
  const guard = createGuard({
    profile: () => ({ epoch: 'a', revision: 1, reviewEnabled: true }),
    current: () => true,
    inventory: async () => structuredClone(page),
    review: async ({ op, data }) => ({ receipt: op, ready: !data.validation, until: Date.now() + 5000 }),
  });
  const tab = {};
  await assert.rejects(guard.ready(tab, {}), e => e.code === 'REVIEW_INCOMPLETE' && e.question.label === 'Phone number');
  page.validation = false;
  assert.ok((await guard.ready(tab, {})).ready);
});

test('an unreadable smart write has no reviewer call and does not affect the next write', async () => {
  const calls = [];
  const { guard, profile, tab, field } = fixture(async ({ op }) => {
    calls.push(op);
    return { receipt: op };
  });
  profile.reviewMode = 'smart';
  for (const ctx of [{}, { batch: {} }]) {
    field.label = '';
    const local = await guard.write(tab, ctx, [{ ref: 'e1', value: 'Sam' }], async () => ({ typed: true }));
    assert.ok(local.typed && local.reviewNote);
  }
  assert.deepEqual(calls, []);
  field.label = 'First name';
  await guard.write(tab, {}, [{ ref: 'e1', value: 'Sam' }], async () => { field.value = 'Sam'; });
  assert.deepEqual(calls, ['before', 'after']);
});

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
    await assert.rejects(call, /PROFILE_STALE|FIELD_EDITED|REVIEW_CANCELLED/);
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
  await assert.rejects(guard.commit(tab, context, approved, 'send'), /REVIEW_ANSWERS_CHANGED/);
  assert.deepEqual(calls, ['before', 'after', 'before', 'after']);
  field.value = 'Test';
  const another = await guard.ready(tab, context);
  await guard.commit(tab, context, another, 'send');
  await assert.rejects(guard.commit(tab, context, another, 'send'), /REVIEW_EXPIRED/);
  assert.equal(calls.filter(op => op === 'send').length, 1);
});
