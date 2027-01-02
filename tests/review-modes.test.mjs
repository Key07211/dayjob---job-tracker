import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { createProtection } from '../server/protection.mjs';
import { ASSISTANT_ENGINES, ASSISTANT_PROVIDERS } from '../server/jobs/scoring/models.mjs';
import { parsePolicy, readPolicy } from '../server/review/settings.mjs';
import { reviewerModels } from '../server/review/provider.mjs';
import { authBilling } from '../server/jobs/scoring/claude-cli.mjs';
import fill from '../desktop/autofill.cjs';
import { createGuard } from '../desktop/application-guard.cjs';

test('old review settings upgrade to smart and preserve memory organization settings', () => {
  for (const value of [undefined, false, {}, { review: false }, { mode: 'other' }, { review: 'yes' },
    { mode: 'smart', daily: -1 }, { mode: 'other', service: 'other' }, { mode: 'smart', unexpected: true }])
    assert.equal(readPolicy(value).mode, 'basic');
  for (const model of reviewerModels) {
    const converted = readPolicy({ review: true, model, daily: 9, limit: 1 });
    assert.equal(converted.mode, 'smart');
    assert.equal(converted.organizer, model);
    assert.ok(converted.model === model);
    assert.equal(converted.daily, 9);
    assert.equal(converted.limit, 1);
    assert.ok(ASSISTANT_PROVIDERS[converted.service].models.some(m => m.id === model));
    assert.ok(!Object.hasOwn(converted, 'review'));
  }
});

test('only basic and smart can be written, including after upgrading a saved mode', async t => {
  for (const input of [{ mode: 'independent' }, { review: true }, { review: false }, {}, { mode: 'other' },
    { mode: 'smart', service: 'unknown' }, { mode: 'smart', model: 'unlisted' }]) {
    assert.equal(parsePolicy(input), null);
  }
  for (const mode of ['basic', 'smart']) assert.equal(parsePolicy({ mode }).mode, mode);
  for (const saved of [{ mode: 'independent', service: 'openai-api', model: 'gpt-6.3-astra' },
    { review: true, model: 'gpt-6.3-astra' }]) {
    const { db } = openDatabase(':memory:');
    const repo = createRepository(db);
    const memory = { organize: true, organizer: 'claude-opus-5-6', daily: 8, limit: 1 };
    repo.setMeta('applicationReview', { ...saved, ...memory });
    const service = createProtection({ db, repo, now: () => new Date(), options: {
      reviewTransport: () => assert.fail('migrating settings must not contact a provider'),
    } });
    t.after(async () => { await service.close(); db.close(); });
    const view = await service.manage({ type: 'view' });
    assert.equal(service.profile().reviewMode, 'smart');
    assert.deepEqual(view.review, { mode: 'smart', service: 'openai-api', model: 'gpt-6.3-astra', ...memory });
    assert.deepEqual(repo.getMeta('applicationReview'), view.review);
    for (const settings of [{ mode: 'independent' }, { review: true }]) {
      const { nonce, profile } = await service.manage({ type: 'view' });
      await assert.rejects(service.manage({ type: 'policy', settings, nonce, baseRevision: profile.revision }), /REVIEW_INVALID/);
    }
    assert.deepEqual(repo.getMeta('applicationReview'), view.review);
    const { nonce, profile } = await service.manage({ type: 'view' });
    const basic = await service.manage({ type: 'policy', settings: { mode: 'basic' }, nonce, baseRevision: profile.revision });
    assert.deepEqual(basic.review, { ...view.review, mode: 'basic' });
  }
  for (const saved of [{ mode: 'independent', service: 'retired' }, { review: true, model: 'retired' }])
    assert.equal(readPolicy(saved).mode, 'smart');
});

test('every mode resolves combined authorization and abstains on country and qualified-option mismatches', () => {
  for (const reviewMode of ['basic', 'smart']) {
    const profile = { reviewMode, workAuthorized: 'yes', needsSponsorship: 'no',
      eligibility: { country: 'US', authorized: 'yes', now: 'no', future: 'no' } };
    const fields = ['Are you legally authorized to work in the United States and do not require sponsorship?',
      'Can you work in the US without needing employer sponsorship?', 'Are you legally authorized to work in Canada?',
      'Are you legally authorized to work in the US?'].map((label, index) => ({
        frame: 0, index, label, kind: 'radio', options: index === 3 ? ['Yes, US citizen', 'Yes, permanent resident'] : ['No', 'Yes'],
      }));
    const result = fill.planFill(fields, profile);
    assert.deepEqual(result.fills.map(f => [f.index, f.option]), [[0, 1], [1, 1]]);
  }
});

const modes = ['basic', 'smart'];
const field = { ref: 'a', kind: 'choice', required: true, label: 'Are you authorized to work in the US?', options: ['No', 'Yes'] };
function setup(t, options = {}) {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  const calls = [];
  const reply = packet => ({
    fields: packet.questions.map(q => {
      const evidence = packet.facts.find(f => f.key === 'authorized');
      if (!evidence || !q.options.length) return { id: q.id, status: 'UNSURE', evidence: [], answer: '', meaning: 'unknown' };
      return { id: q.id, meaning: 'authorized', status: 'SUPPORTED', answer: q.options.find(option => option.text === 'Yes')?.id, evidence: [evidence.id] };
    }),
  });
  const service = createProtection({ db, repo, now: () => new Date(), publish() {}, options: {
    reviewTransport: async request => {
      calls.push(request);
      return { value: reply(request.packet), usage: { inputTokens: 100, outputTokens: 25 } };
    }, ...options,
  } });
  t.after(async () => { await service.close(); db.close(); });
  async function manage(type, patch = {}) {
    const { nonce, profile, review } = await service.manage({ type: 'view' });
    return service.manage({ nonce, baseRevision: profile.revision, changeId: crypto.randomUUID(), type,
      ...(type === 'policy' ? { settings: { ...review, ...patch } } : patch) });
  }
  const permit = () => manage('decision', { choice: 'save', value: {
    country: 'US', authorized: 'yes', now: 'no', future: 'no', indefinite: '',
  } });
  const page = (fields = [field]) => {
    const { revision, epoch } = service.profile();
    return { task: 'run', tab: 1, document: 1, url: 'https://example.test/application', fields, revision, epoch };
  };
  const write = async (data, value = 'Yes') => {
    const before = await service.review({ op: 'before', data, edits: [{ ref: 'a', value }] });
    const fields = data.fields.map(f => f.ref === 'a' && !before.deferred.includes(f.ref) ? { ...f, value } : f);
    return service.review({ op: 'after', expected: before.receipt, local: before.local, edits: [{ ref: 'a', value }], data: { ...data, fields } });
  };
  return { service, repo, calls, manage, permit, page, write, db };
}

test('the three local tiers and all review modes can be combined independently', async t => {
  const h = setup(t);
  let current = 'basic';
  for (const tier of ['low', 'ultra', 'persistent']) {
    assert.equal((await h.manage('models', { tier, operation: 'select' })).review.mode, current);
    for (const mode of modes) {
      const result = await h.manage('policy', { mode });
      assert.equal(result.local.selected, tier);
      assert.equal(result.review.mode, mode);
      current = mode;
    }
  }
  assert.equal(h.calls.length, 0);
});

test('basic detects definite contradictions and changed readback, leaving unreadable questions to a person', async t => {
  const h = setup(t);
  await h.permit();
  await h.write(h.page());
  const data = h.page();
  const before = await h.service.review({ op: 'before', data, edits: [{ ref: 'a', value: 'Yes' }] });
  await assert.rejects(h.service.review({ op: 'after', edits: [{ ref: 'a', value: 'Yes' }],
    data: { ...data, fields: [{ ...field, value: 'No' }] } }), /REVIEW_NOT_KEPT/);
  assert.ok(before.local && !before.receipt);
  assert.equal(h.db.prepare('SELECT count(*) n FROM review_receipts').get().n, 0);
  const odd = h.page([{ ...field, label: 'Do you not require sponsorship?' }]);
  assert.ok((await h.service.review({ op: 'before', data: odd })).local);
  await assert.rejects(h.service.review({ op: 'before', data: { ...odd, batch: true } }), /FACT_MISSING/);
  await assert.rejects(h.write(h.page(), 'No'), /REVIEW_MISMATCH/);
  assert.equal(h.calls.length, 0);
});

for (const mode of modes) test(mode + ' autofill skips an unanswered pick and checks retained eligibility', async t => {
  const h = setup(t);
  await h.permit();
  await h.manage('policy', { mode });
  const pick = { ...field, value: '' };
  const name = { ref: 'name', kind: 'text', label: 'First name', value: '' };
  const guard = createGuard({
    profile: h.service.profile, review: h.service.review, current: () => true,
    inventory: async () => structuredClone(h.page([pick, name])),
  });
  const tab = { id: 1 };
  const edits = [{ ref: pick.ref, value: 'Yes' }, { ref: name.ref, value: 'Pat' }];
  async function fill(ctx, picked, typed) {
    name.value = pick.value = '';
    const start = await guard.begin(tab, ctx, edits);
    pick.value = picked;
    name.value = typed;
    return guard.finish(tab, ctx, start, [], new Set([pick.ref]));
  }
  for (const ctx of [{}, { batch: {} }]) {
    const result = await fill(ctx, '', 'Pat');
    assert.deepEqual(result.data.fields.map(f => f.ref), [name.ref]);
    await assert.rejects(fill(ctx, 'No', 'Pat'), /REVIEW_NOT_KEPT/);
  }
  const rewritten = await fill({}, '', 'PATRICIA');
  assert.equal(rewritten.data.fields[0].value, 'PATRICIA');
  await assert.rejects(fill({}, '', ''), /REVIEW_NOT_KEPT/);
});

for (const mode of modes) test(mode + ' accepts rows appearing after a profile pick and narrowing during readback', async t => {
  const h = setup(t);
  await h.manage('policy', { mode });
  const list = { ref: 'a', kind: 'choice', label: 'Country', value: '' };
  const guard = createGuard({
    profile: h.service.profile, current: () => true,
    inventory: async () => structuredClone(h.page([list])),
    review: async request => {
      const result = await h.service.review(request);
      if (request.op === 'after') list.options = ['United States'];
      return result;
    },
  });
  const tab = {};
  const start = await guard.begin(tab, {}, [{ ref: 'a', value: 'US' }]);
  list.options = ['Canada', 'United Kingdom', 'United States'];
  list.value = 'United States';
  const result = await guard.finish(tab, {}, start, [{ ref: 'a', selected: 'United States' }]);
  assert.equal(result.ready, true);
  assert.equal(!!result.local, mode === 'basic');
  assert.equal(h.calls.length, 0);
});

test('smart review reuses the verdict across list changes but asks about a new question', async t => {
  const h = setup(t);
  await h.permit();
  await h.manage('policy', { mode: 'smart' });
  const list = { ...field, value: 'Yes' };
  const page = h.page([list]);
  const tab = { id: page.tab };
  const guard = createGuard({
    profile: h.service.profile, review: h.service.review, current: () => true,
    inventory: async () => structuredClone(page),
  });
  const start = await guard.begin(tab, {}, [{ ref: list.ref, value: 'Yes' }]);
  list.options = ['Yes'];
  assert.ok((await guard.finish(tab, {}, start)).ready);
  const send = await guard.ready(tab, {});
  assert.deepEqual(send.issues, []);
  assert.equal(h.calls.length, 1);
  delete list.options;
  const renewed = await guard.refresh(tab, {}, send);
  assert.equal(renewed.changed, undefined);
  list.options = ['Yes', 'No'];
  await guard.commit(tab, {}, renewed.ticket, 'send');
  assert.equal(h.calls.length, 1);
  page.fields.push({ ref: 'b', kind: 'text', label: 'Desired salary' });
  await guard.begin(tab, {}, []);
  assert.equal(h.calls.length, 2);
});

test('smart review leaves required agreements and signatures to the switch on write and send', async t => {
  const reviewed = [];
  const h = setup(t, { reviewTransport: async ({ packet }) => {
    reviewed.push(...packet.questions.map(q => q.label));
    return { value: { fields: packet.questions.map(q =>
      ({ id: q.id, meaning: 'manual', status: 'MANUAL', evidence: [], answer: '' })) }, usage: { inputTokens: 20, outputTokens: 10 } };
  } });
  await h.manage('policy', { mode: 'smart' });
  const fields = [
    { ref: 'a', kind: 'check', label: 'I agree to the privacy policy', required: true },
    { ref: 'b', kind: 'text', label: 'Electronic signature', required: true },
  ];
  const edits = [{ ref: 'a', value: true }, { ref: 'b', value: 'Sample Applicant' }];
  const tab = { id: 1 };
  const guard = createGuard({ profile: h.service.profile, review: h.service.review, current: () => true,
    inventory: async () => structuredClone(h.page(fields)) });
  const start = await guard.begin(tab, {}, edits);
  assert.deepEqual(start.before.deferred, []);
  fields.forEach((f, i) => { f.value = edits[i].value; });
  assert.ok((await guard.finish(tab, {}, start)).ready);
  const ticket = await guard.ready(tab, { batch: {} });
  assert.deepEqual(ticket.issues, []);
  await guard.commit(tab, { batch: {} }, ticket, 'send');
  await guard.outcome(ticket, { notDispatched: true });
  assert.deepEqual(reviewed, []);

  const pending = await guard.begin(tab, {}, edits);
  h.repo.setMeta('assistant', { acceptTerms: false });
  await assert.rejects(guard.live(tab, {}, pending), /PROFILE_STALE/);
  const off = await guard.begin(tab, {}, edits);
  assert.deepEqual(off.before.deferred, ['a', 'b']);
  assert.deepEqual(reviewed, fields.map(f => f.label));
  assert.deepEqual((await guard.ready(tab, { batch: {} })).issues.filter(i => i.required).map(i => i.ref), ['a', 'b']);
  await assert.rejects(guard.begin(tab, { batch: {} }, edits), /FACT_MISSING/);
});

test('smart review keeps optional opt-ins and factual declarations out of required agreements', async t => {
  const h = setup(t);
  await h.manage('policy', { mode: 'smart' });
  const labels = ['I agree to receive marketing emails', 'I certify that I have a work permit',
    'I certify that I have no criminal record', 'I declare I have no relatives at the company',
    'I agree to the terms and certify I have no non-compete'];
  const fields = labels.map((label, i) => ({ ref: 'q' + i, kind: 'check', required: i > 0, label }));
  fields.push({ ref: 'terms', kind: 'check', required: true, label: 'I accept the terms' },
    { ref: 'data', kind: 'check', required: true, label: 'I consent to processing of my application data' },
    { ref: 'true', kind: 'check', required: true, label: 'I certify that my answers are true' });
  const before = await h.service.review({ op: 'before', data: h.page(fields), edits: fields.map(f => ({ ref: f.ref, value: true })) });
  assert.deepEqual(before.issues.map(i => i.label), labels);
  assert.deepEqual(h.calls[0].packet.questions.map(q => q.label), labels);
});

test('batch readback checks the kept authorization answer when filtering hides the opposite row', async t => {
  const h = setup(t);
  await h.permit();
  await h.manage('policy', { mode: 'smart' });
  const list = { ...field, value: '' };
  const data = { ...h.page([list]), batch: true };
  const edits = [{ ref: list.ref, value: 'Yes' }];
  const before = await h.service.review({ op: 'before', data, edits });
  list.value = 'Yes';
  list.options = ['Yes'];
  const after = await h.service.review({ op: 'after', data, edits, expected: before.receipt });
  assert.ok(after.ready);
  const send = () => h.service.review({ op: 'before', data: { ...data, operation: 'send' } });
  assert.ok((await send()).ready);
  for (const value of ['No', 'Yes, only for a year']) {
    list.value = value;
    await assert.rejects(send(), /FACT_MISSING|REVIEW_MISMATCH/);
  }
  assert.equal(h.calls.length, 1);
});

test('a closed eligibility list and text box use binary option IDs and scoped evidence', async () => {
  const { questions } = await import('../server/review/questions.mjs');
  const fields = [
    { ref: 'a', label: 'Are you authorized to work in the US?', kind: 'choice' },
    { ref: 'b', label: 'Will you now or in the future require sponsorship?', kind: 'text', options: [] },
  ];
  const profile = { reviewMode: 'smart', scopes: [{ country: 'US', authorized: 'yes', now: 'no', future: 'no' }] };
  const { all, facts } = questions({ fields }, profile);
  const ids = new Set(facts.map(f => f.id));
  for (const item of all) {
    assert.deepEqual(item.q.options.map(option => option.text), ['Yes', 'No']);
    for (const option of item.q.options) {
      assert.ok(option.id && !ids.has(option.id));
      ids.add(option.id);
    }
    assert.ok(item.proof.every(id => facts.some(f => f.id === id && f.scope === 'US')));
  }
  assert.equal(all[0].answer, all[0].q.options[0].id);
  assert.equal(all[1].answer, all[1].q.options[1].id);
  assert.equal(all[1].proof.length, 2);
  assert.ok(all[0].matches('Yes, I am authorized'));
  assert.ok(all[1].matches('No, I will not require sponsorship'));
  assert.ok(!all[0].matches('Yes, but only with sponsorship'));
  assert.ok(!all[1].matches('Yes'));
  assert.equal(fields[0].options, undefined);
});

test('smart reuses a closed-list verdict and checks the actual row, including an opposite choice', async t => {
  const h = setup(t);
  await h.permit();
  await h.manage('policy', { mode: 'smart' });
  const list = { ...field, options: undefined, value: '' };
  const data = h.page([list]);
  const edits = [{ ref: 'a', value: 'Yes' }];
  const before = () => h.service.review({ op: 'before', data, edits });
  const after = (check, selected) => {
    list.value = selected;
    return h.service.review({ op: 'after', expected: check.receipt, data, edits, selected: [{ ref: 'a', selected }] });
  };
  const first = await before();
  assert.deepEqual(first.deferred, []);
  list.options = ['No, I am not authorized', 'Yes, I am authorized'];
  assert.ok((await after(first, list.options[1])).ready);
  const next = await before();
  assert.deepEqual(next.deferred, []);
  await assert.rejects(after(next, list.options[0]), /REVIEW_MISMATCH/);
  assert.equal(h.calls.length, 1);
});

test('smart identifies missing eligibility locally and still asks about other resolved questions', async t => {
  const h = setup(t);
  await h.manage('policy', { mode: 'smart' });
  const missing = { ...field, ref: 'missing', label: 'Are you authorized to work in Canada?', options: [] };
  const check = fields => h.service.review({ op: 'before', data: h.page(fields),
    edits: [{ ref: 'missing', value: 'Yes' }] });
  const absent = await check([missing]);
  assert.deepEqual(absent.deferred, ['missing']);
  assert.equal(absent.issues[0].code, 'FACT_MISSING');
  assert.equal(h.calls.length, 0);
  await h.permit();
  const mixed = await check([missing, field]);
  assert.deepEqual(mixed.deferred, ['missing']);
  assert.deepEqual(h.calls[0].packet.questions.map(q => q.label), [field.label]);
});

test('an unreadable eligibility choice takes basic review for just that action', async t => {
  const h = setup(t);
  await h.permit();
  await h.manage('policy', { mode: 'smart' });
  const list = { ...field, options: undefined, value: '' };
  const guard = createGuard({ profile: h.service.profile, review: h.service.review, current: () => true,
    inventory: async () => structuredClone(h.page([list])) });
  const tab = { id: 1 };
  const select = value => guard.write(tab, {}, [{ ref: 'a', value }], async start => {
    list.value = value;
    return { local: start.before.local };
  });
  const result = await select('Yes, but only with sponsorship');
  assert.ok(result.local);
  assert.match(result.reviewNote, /basic/i);
  assert.equal(h.calls.length, 0);
  await assert.rejects(select('No, I am not authorized'), /REVIEW_MISMATCH/);
  assert.equal(h.calls.length, 0);
  await select('Yes, I am authorized');
  assert.equal(h.calls.length, 1);
});

for (const mode of modes) test(mode + ' checks the meaning of reviewed writes and accepts ordinary rewrites', async t => {
  const h = setup(t, { reviewTransport: async ({ packet }) => ({
    value: { fields: packet.questions.map(q => {
      const fact = packet.facts.find(f => f.key === 'salary');
      return { id: q.id, status: 'SUPPORTED', meaning: 'salary', answer: fact.id, evidence: [fact.id] };
    }) },
    usage: { inputTokens: 10, outputTokens: 3 },
  }) });
  await h.manage('save-profile', { applicant: { salary: '100000' } });
  await h.manage('policy', { mode });
  const boxes = [
    ['Phone number', '4155550100', '(415) 555-0100'],
    ['First name', 'Samuel', 'Sam'],
    ['City', 'San Jose', 'San Jose, CA, USA'],
    ['Website', 'example.org', 'https://example.org'],
    ['Gender', 'Not specified', 'Undisclosed'],
    ['Desired salary', '100000', '100,000.00 USD'],
  ];
  const write = async changed => {
    const data = h.page(boxes.map(([label], i) => ({ label, kind: i === 2 ? 'choice' : 'text', ref: 'q' + i, value: '' })));
    const edits = boxes.map(([, value], i) => ({ ref: 'q' + i, value }));
    const start = await h.service.review({ op: 'before', data, edits });
    data.fields.forEach((f, i) => { f.value = boxes[i][2]; });
    if (changed !== undefined) data.fields.at(-1).value = changed;
    return h.service.review({ op: 'after', data, edits, expected: start.receipt, local: start.local });
  };
  assert.ok((await write()).ready);
  for (const value of ['', '10,000', '100,000 - 120,000'])
    await assert.rejects(write(value), e => e.code === 'REVIEW_NOT_KEPT' && e.question.label === 'Desired salary');
});

test('a declined field in answers is reported once and does not invalidate successful siblings', async t => {
  const h = setup(t);
  await h.manage('policy', { mode: 'smart' });
  const page = h.page(['Phone number', 'First name', 'Website'].map((label, i) => ({
    ref: 'f' + i, label, kind: 'text', value: '',
  })));
  const writes = ['4155550100', 'Pat', 'example.org'].map((value, i) => ({ ref: 'f' + i, value }));
  const after = [];
  const guard = createGuard({
    profile: h.service.profile, current: () => true, inventory: async () => structuredClone(page),
    review: async request => {
      const result = await h.service.review(request);
      if (request.op === 'before') page.fields[1].value = 'User';
      if (request.op === 'after') after.push(request.edits.map(edit => edit.ref));
      return result;
    },
  });
  const result = await guard.write({ id: 1 }, {}, writes, async start => {
    assert.equal(guard.deferred(start, 'f1').code, 'FIELD_EDITED');
    page.fields[0].value = '(415) 555-0100';
    page.fields[2].value = 'https://example.org';
    return { answered: 2, failed: 1, answers: [
      { ref: 'f0', value: page.fields[0].value }, { ref: 'f1', error: 'Edited' }, { ref: 'f2', value: page.fields[2].value },
    ] };
  }, new Set());
  assert.deepEqual(after, [['f0', 'f2']]);
  assert.equal(result.answered, 2);
  assert.equal(result.failed, 1);
  assert.equal(page.fields[1].value, 'User');
});

test('smart checks both sponsorship periods against scoped evidence', async t => {
  const question = { ...field, label: 'Are you able to work in the United States without visa sponsorship now or in the future?' };
  const packets = [];
  const h = setup(t, { reviewTransport: async ({ packet }) => {
    packets.push(packet);
    const [q] = packet.questions;
    return { value: { fields: [{ id: q.id, meaning: 'withoutFuture', status: 'SUPPORTED',
      answer: q.options[1].id, evidence: packet.facts.map(f => f.id) }] }, usage: { inputTokens: 20, outputTokens: 10 } };
  } });
  await h.permit();
  await h.manage('policy', { mode: 'smart' });
  const checked = await h.write({ ...h.page([question]), batch: true });
  assert.deepEqual(checked.issues, []);
  assert.deepEqual(packets.map(packet => packet.phase), ['before']);
  for (const packet of packets) {
    assert.deepEqual(packet.facts.map(f => f.key).sort(), ['authorized', 'future', 'now']);
    assert.ok(packet.facts.every(f => f.scope === 'US'));
  }

  const pending = setup(t);
  await pending.manage('decision', { choice: 'save', value: {
    country: 'US', authorized: 'yes', now: 'yes', future: '', indefinite: '',
  } });
  await pending.manage('policy', { mode: 'smart' });
  const data = { ...pending.page([question]), batch: true };
  await assert.rejects(pending.write(data, 'No'), /FACT_MISSING/);
  assert.equal(pending.calls.length, 0);
});

for (const mode of modes) test(mode + ' leaves ordinary batch facts to the browser on local fallback', async t => {
  let calls = 0;
  const h = setup(t, { reviewTransport: async () => {
    calls++;
    throw Object.assign(new Error('rate limit'), { status: 429 });
  } });
  await h.permit();
  await h.manage('policy', { mode });
  const data = { ...h.page([{ ...field, label: 'Were you referred by an employee?' }]), batch: true };
  const edits = [{ ref: 'a', value: 'No' }];
  const before = await h.service.review({ op: 'before', data, edits });
  assert.ok(before.local);
  assert.equal(!!before.failure, mode !== 'basic');
  const after = await h.service.review({ op: 'after', local: true, data, edits });
  assert.ok(after.local);
  assert.deepEqual(after.issues, []);
  const send = await h.service.review({ op: 'before', data: { ...data, operation: 'send' } });
  assert.ok(send.local);
  for (const label of ['Do you not require sponsorship?', 'Are you authorized to work in Canada?']) {
    const odd = { ...h.page([{ ...field, label }]), batch: true };
    await assert.rejects(h.service.review({ op: 'before', data: odd }), /FACT_MISSING/);
  }
  assert.equal(calls, mode === 'basic' ? 0 : 1);
});

for (const mode of modes) test(mode + ' limits calls to important questions and reuses the page verdict', async t => {
  const h = setup(t);
  await h.permit();
  await h.manage('policy', { mode, service: 'gemini-cli', daily: 0.01, limit: 0.01 });
  const privateFields = ['First name', 'Email', 'Gender', 'Veteran status', 'Password', 'Verification code', 'Why this role?']
    .map((label, i) => ({ ref: 'p' + i, kind: 'text', label, value: 'private' }));
  await h.service.review({ op: 'before', data: h.page(privateFields) });
  assert.equal(h.calls.length, 0);
  const data = h.page([field, ...privateFields]);
  await h.write(data);
  await h.write(data);
  const count = mode === 'smart' ? 1 : 0;
  assert.equal(h.calls.length, count);
  for (const call of h.calls) {
    assert.equal(call.provider, 'claude-cli');
    assert.equal(call.packet.questions.length, 1);
    assert.ok(!call.prompt.includes('private'));
    assert.ok(!call.prompt.includes('Gender'));
    assert.ok(call.schema && !call.tools);
  }
  await h.manage('save-profile', { applicant: { city: 'test' } });
  await h.write(h.page());
  assert.equal(h.calls.length, count, 'a change of city does not change a permit verdict');
  await h.write(h.page([{...field, label:'Are you legally authorized to work in the US?'}]));
  assert.equal(h.calls.length, 2 * count, 'a changed permit question gets its own verdict');
});

test('smart falls back on timeout, rate limits, allowance, login and incomplete answers without retrying', async t => {
  for (const failure of ['timeout', 'rate', 'allowance', 'sign-in', 'incomplete']) {
    const seen = [];
    const h = setup(t, { reviewTimeout: 30, reviewTransport: async ({ provider }) => {
      seen.push(provider);
      if (failure === 'timeout') return new Promise(() => {});
      if (failure === 'incomplete') return { text: '{}' };
      throw Object.assign(new Error(failure), { status: failure === 'rate' ? 429 : 401 });
    } });
    await h.permit();
    await h.manage('policy', { mode: 'smart', service: 'openai-api' });
    const data = h.page([field, { ref: 'extra', label: 'Desired salary', kind: 'text', required: true }]);
    const checked = await h.write(data);
    assert.deepEqual(checked.deferred, []);
    assert.deepEqual(checked.issues, []);
    assert.ok(checked.local && !checked.receipt);
    assert.match(checked.failure, /^REVIEW_/);
    assert.deepEqual(seen, ['claude-cli']);
  }
});

test('disagreement defers only its own question and never overrides a local contradiction', async t => {
  const h = setup(t, { reviewTransport: async ({ packet }) => ({ value: { fields: packet.questions.map(q =>
    ({ id: q.id, status: 'CONFLICT', answer: '', meaning: 'authorized', evidence: [] })) } }) });
  await h.permit();
  await h.manage('policy', { mode: 'smart' });
  assert.deepEqual((await h.write(h.page())).deferred, ['a']);
  await assert.rejects(h.write(h.page(), 'No'), /REVIEW_MISMATCH/);
});

test('a failing smart reviewer and basic make identical write and send decisions', async t => {
  const basic = setup(t);
  let calls = 0;
  const smart = setup(t, { reviewTransport: async () => {
    calls++;
    throw Object.assign(new Error('unavailable'), { status: 429 });
  } });
  await basic.permit();
  await smart.permit();
  await smart.manage('policy', { mode: 'smart', daily: 500 });
  async function decisions(h, document, question, answer, kept, ctx) {
    const tab = { id: 1 };
    const page = { document, url: 'https://example.test/jobs/1', fields: [
      { ...question, ref: 'a', value: '' }, { ...field, ref: 'other', value: 'No' },
    ] };
    const guard = createGuard({ profile: h.service.profile, review: h.service.review, current: () => true,
      inventory: async () => structuredClone(page) });
    let wrote = false;
    const write = await guard.write(tab, ctx, [{ ref: 'a', value: answer }], async start => {
      assert.ok(!guard.deferred(start, 'a'));
      wrote = true;
      page.fields[0].value = kept ? answer : '';
      page.fields[1].value = 'Yes';
      page.fields.push({ ref: 'new', kind: 'text', label: 'City' });
      return {};
    }).then(() => 'allowed', e => e.message);
    const send = await guard.ready(tab, ctx).then(ticket => ticket ? 'guarded' : 'allowed', e => e.message);
    return { write, wrote, send };
  }
  let document = 0;
  for (const question of [field, { ...field, label: 'Do you not require sponsorship?' },
    { kind: 'check', label: 'I consent to the privacy terms' }, { kind: 'text', label: 'Desired salary' },
    { ...field, label: 'Have you previously worked here?' }]) {
    for (const answer of question.kind === 'check' ? [true, false] : ['Yes', 'No']) {
      for (const kept of [true, false]) for (const ctx of [{}, { takeover: true }]) {
        const args = [++document, question, answer, kept, ctx];
        const expected = await decisions(basic, ...args);
        assert.equal(expected.send, 'allowed');
        assert.equal(expected.wrote, question !== field || answer !== 'No');
        assert.equal(expected.write, !expected.wrote ? 'REVIEW_MISMATCH' : kept ? 'allowed' : 'REVIEW_NOT_KEPT');
        assert.deepEqual(await decisions(smart, ...args), expected);
      }
    }
  }
  assert.equal(calls, document);
  for (const h of [basic, smart]) for (const table of ['review_receipts', 'submission_attempts'])
    assert.equal(h.db.prepare('SELECT count(*) n FROM ' + table).get().n, 0);
});

test('smart always uses the current service and selected model, with no service fallback', async t => {
  const h = setup(t);
  await h.permit();
  await h.manage('policy', { mode: 'smart', limit: 0.01, daily: 0.01 });
  for (const engine of ASSISTANT_ENGINES) {
    const model = ASSISTANT_PROVIDERS[engine].models[0]?.id || '';
    h.repo.setMeta('assistant', { engine, models: { [engine]: model } });
    const count = h.calls.length;
    await h.write(h.page());
    assert.equal(h.calls.length, count + 1);
    assert.ok(h.calls.at(-1).provider === engine && h.calls.at(-1).use.model === model);
  }
});

test('review uses the selected scoring ask once with a schema, no conversation and no tools', async t => {
  const { createApp } = await import('../server/app.mjs');
  const calls = [];
  const provider = { id: 'openai-api', async ask(request) {
    calls.push(request);
    const packet = JSON.parse(request.prompt);
    return { value: { fields: packet.questions.map(q => ({ id: q.id, status: 'UNSURE', evidence: [],
      meaning: 'unknown', answer: '' })) }, usage: { inputTokens: 100, outputTokens: 10 } };
  } };
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, log() {}, notify() {},
    providers: { [provider.id]: provider }, detectJobspy: async () => ({ available: false }) });
  t.after(() => app.close());
  app.repo.setMeta('assistant', { engine: provider.id });
  const service = app.protection;
  service.facts.confirm({ choice: 'save', baseRevision: service.facts.revision(), changeId: crypto.randomUUID(),
    value: { country: 'US', authorized: 'yes', now: 'no', future: 'no', indefinite: '' } });
  const view = await service.manage({ type: 'view' });
  await service.manage({ type: 'policy', nonce: view.nonce, baseRevision: view.profile.revision,
    settings: { ...view.review, mode: 'smart', service: 'claude-cli' } });
  const { epoch, revision } = service.profile();
  const data = { epoch, revision, task: 'test', tab: 1, document: 1, fields: [field] };
  await service.review({ op: 'before', data });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].schema && calls[0].signal && calls[0].system && calls[0].use.model);
  assert.ok(!('messages' in calls[0]) && !('tools' in calls[0]) && !('browser' in calls[0]));
  assert.ok((await service.manage({ type: 'view' })).usage.spent > 0);
});

test('Claude billing requires affirmative login evidence', () => {
  const status = data => authBilling(JSON.stringify({ loggedIn: true, ...data }));
  assert.equal(status({}), 'unknown');
  assert.equal(status({ authMethod: 'claude.ai', subscriptionType: 'pro' }), 'subscription');
  assert.equal(status({ authMethod: 'api_key' }), 'api');
  assert.equal(status({ loggedIn: false, authMethod: 'claude.ai' }), 'unknown');
});

test('review policy changes are private to the desktop, including after an upgrade', async t => {
  const { createApp } = await import('../server/app.mjs');
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, log() {}, notify() {},
    detectJobspy: async () => ({ available: false }), assistantEngines: {}, scorer: {
      status: async () => ({ available: false }), close: async () => {},
    } });
  t.after(() => app.close());
  const origin = await app.listen(0);
  const boot = await (await fetch(origin + '/api/bootstrap')).json();
  for (const route of ['settings', 'assistant/settings']) {
    const response = await fetch(origin + '/api/' + route, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': boot.csrfToken, 'X-Dayjob-Client': 'mcp' },
      body: JSON.stringify({ applicationReview: { mode: 'smart' }, review: { mode: 'smart' } }),
    });
    await response.arrayBuffer();
    assert.equal(app.protection.profile().reviewMode, 'basic');
  }
  await assert.rejects(app.protection.manage({ type: 'policy', settings: { mode: 'smart' } }), { status: 409 });
});

test('a CLI sign-in probe timing out leaves the local result intact without invoking a scoring provider', async t => {
  let calls = 0;
  const h = setup(t, { reviewTransport: undefined, reviewTimeout: 30,
    reviewAuth: () => new Promise(() => {}), reviewAsk: async () => { calls++; } });
  await h.permit();
  await h.manage('policy', { mode: 'smart' });
  const checked = await h.write(h.page());
  assert.equal(checked.deferred.length, 0);
  assert.equal(calls, 0);
  assert.equal((await h.service.manage({ type: 'view' })).last.code, 'REVIEW_TIMEOUT');
});

test('only important questions are sent, leaving contact values, codes, attachments and voluntary choices local', async t => {
  const h = setup(t);
  await h.permit();
  await h.manage('policy', { mode: 'smart' });
  const important = ['Willing to relocate?', 'Desired salary', 'Start date', 'I consent to these terms', 'Do you need visa sponsorship?', 'Do you have security clearance?'];
  const fields = [...important, 'Email', 'First name', 'Phone', 'Verification code', 'Gender identity', 'Veteran status',
    'Voluntary disclosure', 'Password', 'Resume'].map((label, i) => ({
      ref: 'q' + i, label, kind: label === 'Resume' ? 'file' : 'text',
      ...(i >= important.length && label !== 'Resume' ? { value: 'private' } : {}),
    }));
  await h.service.review({ op: 'before', data: h.page(fields) });
  assert.equal(h.calls.length, 1);
  assert.ok(!h.calls[0].prompt.includes('private'));
  assert.deepEqual(h.calls[0].packet.questions.map(q => q.label), important);
});

test('a new field or answer during approval rechecks only the affected question', async t => {
  const h = setup(t);
  await h.permit();
  await h.manage('policy', { mode:'smart' });
  const permit = { ...field, value:'Yes' };
  const page = h.page([permit]);
  const tab = { id: page.tab };
  const guard = createGuard({profile:h.service.profile,review:h.service.review,current:()=>true,
    inventory:async()=>structuredClone(page)});
  const initial = await guard.ready(tab,{});
  assert.equal(h.calls.length,1);
  page.fields.push({ref:'salary',kind:'text',label:'Expected salary',value:'100000'});
  const changed = await guard.refresh(tab,{},initial);
  assert.deepEqual(changed.changed,['Expected salary']);
  assert.deepEqual(h.calls.map(c=>c.packet.questions.map(q=>q.label)), [[field.label],['Expected salary']]);
  page.fields[1].value='110000';
  const revised = await guard.refresh(tab,{},changed.ticket);
  assert.deepEqual(h.calls.at(-1).packet.questions.map(q=>q.label),['Expected salary']);
  assert.equal(h.calls.length,3);
  await guard.commit(tab,{},revised.ticket,'send');
  assert.equal(h.calls.length,3,'the last check is local');
});
