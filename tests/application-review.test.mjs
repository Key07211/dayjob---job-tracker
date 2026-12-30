import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { createProtection } from '../server/protection.mjs';
import { createGuard, reviewAction } from '../desktop/application-guard.cjs';
import { createTools } from '../server/assistant/tools.mjs';
import { createMemory } from '../server/assistant/memory.mjs';
import { planFill, factVerdict } from '../desktop/autofill.cjs';
import { createLedger } from '../server/review/ledger.mjs';
import { createReviewPolicy } from '../server/review/policy.mjs';

function setup(t, seed = () => {}) {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  seed(repo);
  const service = createProtection({ db, repo, now: () => new Date(), publish() {},
    options: { reviewTransport: async ({ packet }) => ({
      text: JSON.stringify({ fields: packet.questions.map(q => ({
        id: q.id, meaning: 'unknown', answer: '', evidence: [], status: 'UNSURE',
      })) }),
      usage: { inputTokens: 10, outputTokens: 10 },
    }) } });
  t.after(async () => {
    await service.close();
    db.close();
  });
  const guard = createGuard({
    profile: service.profile,
    review: service.review,
    current: () => true,
    inventory: async () => ({
      fields: [{ ref: 'e1', kind: 'text', label: 'City', value: '' }],
      document: 1,
      url: 'https://example.test/jobs/123',
    }),
  });
  return { guard, service, repo, tab: { id: 1 } };
}

test('default settings allow an ordinary automatic fill as in f8daefb', async t => {
  const { guard, tab } = setup(t);
  await guard.begin(tab, {}, [{ ref: 'e1', value: 'test' }]);
});

test('a desktop upgrade without a switch leaves fields, navigation and file writes alone', async () => {
  const guard = createGuard({
    review: () => assert.fail('review called while off'),
    inventory: () => assert.fail('form read while off'),
    profile: () => ({}),
    current: () => true,
  });
  const tab = {};
  assert.ok(!await guard.read(tab, {}));
  for (const ctx of [{}, { batch: {} }, { takeover: true }, { scheduled: true }]) {
    assert.ok(await guard.write(tab, ctx, [{ ref: 'e1', value: true }], async () => true));
    assert.ok(!await guard.ready(tab, ctx));
  }
});

test('only send controls and choices in a form get reviewed', () => {
  const page = { fields: [{ ref: 'e1' }], actions: [{ ref: 'b', submits: true }], browse: ['search'] };
  for (const name of ['Next', 'Add another', 'Accept all cookies', 'Menu']) {
    assert.ok(!reviewAction(page, { name, ref: 'b' }));
  }
  for (const name of ['Apply', 'Apply now']) {
    assert.ok(!reviewAction({ ...page, fields: [] }, { name, ref: 'b' }));
    assert.equal(reviewAction(page, { name, ref: 'b' }), 'send');
  }
  assert.ok(!reviewAction({ ...page, password: true }, { name: 'Sign up', ref: 'b' }));
  assert.ok(!reviewAction(page, { ref: 'search', choice: true }));
  assert.equal(reviewAction(page, { ref: 'e1', choice: true }), 'choice');
});

test('missing facts end a batch at the guard, without ending an interactive request', async () => {
  const guard = createGuard({
    profile: () => ({ reviewEnabled: true, epoch: 'test', revision: 1 }),
    current: () => true,
    review: async () => { throw new Error('FACT_MISSING'); },
    inventory: async () => ({ fields: [{ ref: 'e1', label: 'City', kind: 'text' }] }),
  });
  await assert.rejects(guard.begin({}, { batch: {} }, []), { ends: 'needs-user', why: 'FACT_MISSING' });
  await assert.rejects(guard.begin({}, {}, []), error => error.message === 'FACT_MISSING' && !error.ends);
});

function reviewPage(t, field, decide) {
  const { db } = openDatabase(':memory:');
  t.after(() => db.close());
  const ledger = createLedger(db);
  const profile = () => ({ epoch: 'test', revision: 1, yearsExperience: '3' });
  const data = { epoch: 'test', revision: 1, task: 'run', tab: 1, url: 'https://example.test/jobs/1',
    fields: [{ kind: 'text', ref: 'e1', ...field }] };
  const reviewer = { ask: async (op, { questions, facts }) => ({
    fields: questions.map(q => ({ id: q.id, meaning: 'unknown', answer: '', evidence: [], status: 'UNSURE',
      ...decide?.(op, q, facts) })),
  }) };
  const policy = createReviewPolicy({ db, ledger, profile, reviewer });
  const before = value => policy.run({ op: 'before', data, edits: value ? [{ ref: 'e1', value }] : [] });
  const after = (expected, value) => {
    data.fields[0].value = value;
    return policy.run({ op: 'after', expected, data });
  };
  return { data, before, after, policy, ledger };
}

test('a narrative is checked for contradictions before and after writing without requiring a matching fact', async t => {
  const field = { label: 'Why are you interested in this role?', required: true };
  const phases = [];
  const draft = 'I enjoy solving problems.';
  const { before, after } = reviewPage(t, field, (op, q, facts) => {
    assert.ok(q.draft === draft);
    assert.ok(facts.some(f => f.key === 'yearsExperience'));
    phases.push(op);
    return { meaning: 'open', status: 'SUPPORTED' };
  });
  const pre = await before(draft);
  assert.ok((await after(pre.receipt, draft)).ready);
  assert.deepEqual(phases, ['before', 'after']);
  const conflict = reviewPage(t, field, () => ({ meaning: 'open', status: 'CONFLICT' }));
  conflict.data.confirm = true;
  await assert.rejects(conflict.before(draft), /REVIEW_MISMATCH/);
});

test('unknown facts are named on a confirm ticket, never silently accepted unattended', async t => {
  for (const label of ['Desired salary', 'Referral code']) {
    const field = { label, required: true };
    const { data, before, after } = reviewPage(t, field);
    data.confirm = true;
    const pre = await before('test');
    const result = await after(pre.receipt, 'test');
    assert.ok(result.ready);
    assert.deepEqual(result.warnings, [label]);
    for (const mode of [{ confirm: false }, { confirm: true, batch: true }, { confirm: true, scheduled: true }]) {
      const other = reviewPage(t, field);
      Object.assign(other.data, mode);
      await assert.rejects(other.before('test'), /FACT_MISSING/);
    }
  }
});

test('consent and voluntary fields keep the existing browser and scheduled rules', async t => {
  for (const label of ['I agree to the terms', 'Voluntary self-identification', 'Gender']) {
    const { before, after } = reviewPage(t, { label, kind: 'check', required: true }, () => ({ status: 'MANUAL' }));
    const pre = await before(true);
    assert.ok((await after(pre.receipt, true)).ready);
  }
});

test('only a definite validation failure releases the matching reservation, exactly once', async t => {
  const { service, guard, tab } = setup(t);
  const view = await service.manage({ type: 'view' });
  await service.manage({ type: 'policy', baseRevision: view.profile.revision, nonce: view.nonce,
    settings: { ...view.review, review: true } });
  const ctx = {};
  const send = async () => {
    const ticket = await guard.ready(tab, ctx);
    await guard.commit(tab, ctx, ticket, 'send');
    return ticket;
  };
  const first = await send();
  await guard.outcome(first, { validation: true });
  const retry = await send();
  await guard.outcome(first, { validation: true });
  await assert.rejects(send(), /SEND_UNKNOWN/);
  await guard.outcome(retry, { confirmed: true });
  await assert.rejects(send(), /ALREADY_SENT/);
  const another = { ...tab, id: 2 };
  const last = await guard.ready(another, ctx);
  await assert.rejects(guard.commit(another, ctx, last, 'send'), /ALREADY_SENT/);
});

test('a rejected answer can be corrected, while a valid manual edit is still protected', async t => {
  const label = 'Why are you interested in this role?';
  const draft = 'I enjoy solving problems.';
  const rejected = reviewPage(t, { label, value: 'test', invalid: true });
  rejected.data.validation = true;
  const pre = await rejected.before(draft);
  rejected.data.validation = false;
  rejected.data.fields[0].invalid = false;
  assert.ok((await rejected.after(pre.receipt, draft)).ready);
  const edited = reviewPage(t, { label, value: 'test' });
  await assert.rejects(edited.before(draft), /FIELD_EDITED/);
});

test('upgrades keep the f8daefb applicant, memory, autofill and scheduled fact gate even with pending facts', async t => {
  const { guard, tab, service, repo } = setup(t, repo => {
    repo.updateSettings({ applicant: { workAuthorized: 'yes', needsSponsorship: 'no' } });
    createMemory(repo).add('Keep work authorization private.');
  });
  const profile = service.profile();
  assert.ok(profile.blocked);
  const ctx = { run: { own: true }, batch: {} };
  await guard.write(tab, ctx, [{ ref: 'e1', value: 'test' }], async start => assert.ok(!start));
  assert.ok(!await guard.ready(tab, ctx));
  const fields = ['Will you need sponsorship in the future?', 'Are you authorized to work without visa sponsorship?']
    .map((label, index) => ({ label, index, frame: 0, kind: 'select', options: ['Yes', 'No'], required: true }));
  assert.deepEqual(planFill(fields, profile).fills.map(x => x.option), [1, 0]);
  for (const [i, field] of fields.entries()) {
    assert.ok(factVerdict(field, field.options[1 - i], profile).ok);
    assert.equal(factVerdict(field, field.options[i], profile).ok, false);
  }
  const memory = createMemory(repo);
  assert.ok(memory.note({ applying: true }) === memory.note());
  const tools = createTools({ repo, memory });
  for (const input of [{}, { focus: 'work' }]) {
    const { result } = await tools.run('get_profile', input, ctx);
    assert.ok(result.profile.needsSponsorship === profile.needsSponsorship);
    assert.ok(!result.confirmationRequired);
  }
  for (const op of ['before', 'live', 'send']) assert.ok((await service.review({ op })).disabled);
});

test('off-mode plans use the f8daefb date, compensation and option matching rules', async t => {
  const { service } = setup(t);
  const view = await service.manage({ type: 'view' });
  await service.manage({ type: 'save-profile', nonce: view.nonce, baseRevision: view.profile.revision,
    applicant: { needsSponsorship: 'no', workAuthorized: 'yes', salary: '1', education: [{ start: '2024-09' }] } });
  const profile = service.profile();
  const fields = [
    { label: 'Current compensation' },
    { label: 'Education from (MM)' },
    { label: 'Education from (YYYY)' },
    { label: 'Do you require sponsorship?', kind: 'select', options: ['Yes', 'No, I do not'] },
  ].map((field, index) => ({ kind: 'text', type: 'text', index, frame: 0, ...field }));
  const { fills } = planFill(fields, profile);
  assert.deepEqual(fills.map(item => item.index), [0, 3]);
  assert.ok(factVerdict(fields[3], 'No', profile).ok);
  assert.ok(!factVerdict(fields[3], 'Yes', profile).ok);
});
