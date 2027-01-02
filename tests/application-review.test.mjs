import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { createProtection } from '../server/protection.mjs';
import { createGuard, reviewAction, rejectedForm } from '../desktop/application-guard.cjs';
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
  return { guard, service, repo, db, tab: { id: 1 } };
}

async function switchReview(service, review) {
  const state = await service.manage({ type: 'view' });
  return service.manage({ type: 'policy', nonce: state.nonce, baseRevision: state.profile.revision,
    settings: { ...state.review, mode: review ? 'smart' : 'basic' } });
}

test('migration leaves the f8daefb applicant usable before any confirmation', t => {
  const { service, repo } = setup(t, repo => {
    repo.updateSettings({ applicant: { workAuthorized: 'yes', needsSponsorship: 'no' } });
    createMemory(repo).add('Confirm compensation.');
  });
  assert.equal(service.facts.current().blocked, false);
  const { profile } = repo.facts.forAssistant();
  assert.ok(profile.workAuthorized === 'yes' && profile.needsSponsorship === 'no');
  assert.ok(profile.needsSponsorship === repo.getSettings().applicant.needsSponsorship);
});

test('ordinary and severe incidents are recorded without blocking any rule', async t => {
  const { service, db } = setup(t);
  const ledger = createLedger(db);
  for (const [rule, hits] of [['city', 3], ['salary', 1]]) {
    for (let i = 1; i <= hits; i++) {
      ledger.incident(rule, 'REVIEW_MISMATCH');
      const view = await service.manage({ type: 'view' });
      assert.deepEqual(view.issues.blocked, []);
      assert.ok(view.last.issues.some(x => x.code === 'REVIEW_INCIDENT' && x.label.startsWith(rule)));
      assert.deepEqual({ ...view.issues.incidents.find(item => item.rule === rule) },
        { rule, hits: i, reason: 'REVIEW_MISMATCH' });
    }
  }
});

test('a stable application path or posting identifies a send without a recognized job id', async t => {
  const { service, db, guard, tab } = setup(t);
  const ledger = createLedger(db);
  const intent = ledger.reserve({ url: 'https://example.test/join/design/apply?utm_source=one#form' });
  assert.throws(() => ledger.reserve({ url: 'https://example.test/join/design/apply/?utm_source=two' }), /SEND_UNKNOWN/);
  ledger.confirmed(intent);
  assert.throws(() => ledger.reserve({ url: 'https://example.test/join/design/apply' }), /ALREADY_SENT/);
  assert.equal(ledger.previous({ url: 'about:blank' }), undefined);
  assert.ok(ledger.reserve({ url: 'https://example.test/apply' }));
  await switchReview(service, true);
  const ctx = { run: { postingId: 'detached' } };
  await guard.commit(tab, ctx, await guard.ready(tab, ctx), 'send');
});

test('a hand-entered tracker record allows review but not another send', async t => {
  const { service, repo, db, guard, tab } = setup(t);
  db.prepare(`INSERT INTO postings(id,site,external_id,title,company,job_url,first_seen_at,last_seen_at)
    VALUES ('draft','example','draft','Role','','https://example.test/join/design','1','1')`).run();
  repo.createApplication({ postingId: 'draft', company: '', title: 'Role', source: 'user' });
  await switchReview(service, true);
  const ctx = { run: { postingId: 'draft' } };
  const ticket = await guard.ready(tab, ctx);
  await assert.rejects(guard.commit(tab, ctx, ticket, 'send'), /ALREADY_SENT/);
});

test('an automatically recorded receipt still protects an application sent before review was enabled', async t => {
  const { service, repo, db, guard, tab } = setup(t);
  db.prepare(`INSERT INTO postings(id,site,external_id,title,company,job_url,first_seen_at,last_seen_at)
    VALUES ('recorded','example','recorded','Role','','https://example.test/opening','1','1')`).run();
  repo.createApplication({ postingId: 'recorded', company: '', title: 'Role', source: 'auto' });
  await switchReview(service, true);
  await assert.rejects(guard.ready(tab, { run: { postingId: 'recorded' } }), /ALREADY_SENT/);
});

test('only validation or an invalid field on the returned form allows a retry', () => {
  const before = { fields: [{ label: 'City', kind: 'text', ref: 'e1' }] };
  const returned = { fields: [{ ...before.fields[0], ref: 'e9' }], validation: true, frames: [], alerts: [] };
  assert.equal(rejectedForm(before, returned), true);
  assert.equal(rejectedForm(before, { ...returned, alerts: ['Timed out'] }), true);
  const unchanged = { ...returned, validation: false };
  assert.equal(rejectedForm(before, unchanged), false);
  assert.equal(rejectedForm(before, { ...unchanged, alerts: ['Timed out'] }), false);
  assert.equal(rejectedForm(before, { ...unchanged, fields: [{ ...returned.fields[0], invalid: true }] }), true);
  for (const change of [{ received: true }, { password: true }, { frames: [{}] },
    { fields: [{ label: 'Password', kind: 'text' }] }, { incomplete: true }]) {
    assert.equal(rejectedForm(before, { ...returned, ...change }), false);
  }
  assert.equal(rejectedForm({ ...before, validation: true }, returned), true);
});

test('a validated form is still the same form after its menu closes', () => {
  const list = { label: 'City', kind: 'choice', value: 'London' };
  const before = { fields: [{ ...list, options: ['London', 'Paris'] }] };
  assert.equal(rejectedForm(before, { fields: [list], validation: true }), true);
  assert.equal(rejectedForm(before, { fields: [list], validation: false }), false);
});

test('settings and MCP patches, including imported profile fields, are available immediately with review off', async t => {
  const { createApp } = await import('../server/app.mjs');
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, log() {}, notify() {},
    detectJobspy: async () => ({ available: false }) });
  t.after(() => app.close());
  const origin = await app.listen(0);
  const boot = await (await fetch(origin + '/api/bootstrap')).json();
  for (const client of ['user', 'mcp']) {
    const applicant = client === 'user'
      ? { education: [{ degree: 'BA' }], experience: [{ title: 'Analyst' }], coverLetter: 'test' }
      : { startDate: 'soon', salary: '1', willingToRelocate: 'no', yearsExperience: '1' };
    const response = await fetch(origin + '/api/settings', {
      method: 'PATCH', body: JSON.stringify({ applicant }),
      headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': boot.csrfToken, 'X-Dayjob-Client': client },
    });
    assert.equal(response.status, 200);
    assert.equal(app.protection.profile().blocked, false);
    const { profile } = app.repo.facts.forAssistant();
    assert.ok(Object.keys(applicant).every(key => JSON.stringify(profile[key]) === JSON.stringify(app.repo.getSettings().applicant[key])));
  }
});

test('untrusted profile edits are available immediately as in f8daefb and checked when review is enabled', async t => {
  const { service, repo } = setup(t);
  const applicant = { salary: '1', startDate: 'soon', yearsExperience: '1', willingToRelocate: 'yes',
    experience: [{ title: 'Analyst' }], education: [{ degree: 'BA' }], coverLetter: 'test' };
  service.facts.saveSettings({ applicant });
  const tools = createTools({ repo: { ...repo, updateSettings: service.facts.saveSettings }, memory: createMemory(repo) });
  await tools.run('update_profile', { salary: '2' }, {});
  const off = () => {
    const state = service.facts.current();
    assert.equal(state.blocked, false);
    assert.equal(state.unverified.length, 0);
    const { profile } = repo.facts.forAssistant();
    assert.ok(JSON.stringify(profile) === JSON.stringify(repo.getSettings().applicant));
    assert.ok(profile.salary === '2');
  };
  off();
  await switchReview(service, true);
  assert.ok(service.facts.current().blocked);
  assert.ok(!repo.facts.forAssistant().profile.salary);
  await switchReview(service, false);
  off();
});

test('standing notes survive applying in both modes and never block a review-off profile', async t => {
  const { service, repo } = setup(t);
  const memory = createMemory(repo);
  for (const topic of ['salary', 'compensation', 'citizen', 'sponsorship', 'availability']) memory.add('Ask about ' + topic);
  assert.equal(service.facts.current().blocked, false);
  const original = memory.note();
  for (const enabled of [false, true, false]) {
    await switchReview(service, enabled);
    assert.ok(memory.note({ applying: true }).includes(original));
    assert.equal(service.facts.current().blocked, enabled);
  }
});

test('default settings allow an ordinary automatic fill as in f8daefb', async t => {
  const { guard, tab } = setup(t);
  await guard.begin(tab, {}, [{ ref: 'e1', value: 'test' }]);
});

test('a desktop upgrade without a switch leaves fields, navigation and file writes alone', async () => {
  const guard = createGuard({
    review: () => assert.fail('review called while off'),
    inventory: () => assert.fail('form read while off'),
    profile: () => ({ epoch: 'previous', revision: 1 }),
    current: () => true,
  });
  const tab = {};
  assert.ok(!await guard.read(tab, {}));
  for (const ctx of [{}, { batch: {} }, { takeover: true }, { scheduled: true }]) {
    assert.ok(await guard.write(tab, ctx, [{ ref: 'e1', value: true }], async () => true));
    assert.ok(!await guard.ready(tab, ctx));
  }
});

test('live modes abstain from ambiguous eligibility while legacy inputs retain f8daefb behavior', async t => {
  const { service, guard } = setup(t, repo => {
    repo.updateSettings({ applicant: { workAuthorized: 'yes', needsSponsorship: 'no' } });
  });
  const fields = ['Will you require sponsorship in Japan?', 'Do you need sponsorship from us?',
    'Are you authorized to work in the US or Canada?', 'Can you work without visa sponsorship for 3 years?']
    .map((label, index) => ({ label, index, frame: 0, kind: 'radio', options: ['Yes', 'No'], required: true }));
  for (const enabled of [false, true, false]) {
    await switchReview(service, enabled);
    const active = service.profile();
    assert.deepEqual(planFill(fields, active).fills, []);
    for (const field of fields) assert.ok(factVerdict(field, 'Yes', active).missing);
    const { reviewMode, ...profile } = active;
    assert.equal(reviewMode, enabled ? 'smart' : 'basic');
    assert.equal(guard.enabled(), enabled);
    assert.deepEqual(planFill(fields, profile).fills.map(f => f.option), enabled ? [] : [1, 1, 0, 0]);
    for (const [i, field] of fields.entries()) {
      const verdict = factVerdict(field, field.options[i < 2 ? 1 : 0], profile);
      assert.equal(verdict.ok, !enabled);
      assert.equal(verdict.missing, enabled);
    }
  }
});

test('only send controls and choices in a form get reviewed', () => {
  const page = { fields: [{ ref: 'e1' }], actions: [{ ref: 'b', submits: true }], browse: ['search'] };
  for (const submits of [true, false]) for (const name of ['Next', 'Continue', 'Save and continue', 'Confirm and continue']) {
    page.actions[0].submits = submits;
    assert.equal(reviewAction(page, { name, ref: 'b' }), 'advance');
  }
  for (const name of ['Add another', 'Accept all cookies', 'Menu']) {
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

test('a narrative is checked once for contradictions and its readback is verified locally', async t => {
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
  assert.deepEqual(phases, ['before']);
  const changed = reviewPage(t, field, () => ({ meaning: 'open', status: 'SUPPORTED' }));
  const checked = await changed.before(draft);
  await assert.rejects(changed.after(checked.receipt, 'A different answer.'), /REVIEW_NOT_KEPT/);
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

test('only explicit retry approval can replace the named unresolved send', async t => {
  const { service, guard, tab, db } = setup(t);
  await switchReview(service, true);
  const ledger = createLedger(db);
  const previous = ledger.reserve({ url: 'https://example.test/jobs/123' });
  ledger.unconfirmed(previous);
  for (const context of [{ batch: {} }, { scheduled: true }, { unattended: true }]) {
    await assert.rejects(guard.ready(tab, context), error => error.ends === 'needs-user' &&
      error.why.includes(previous.slice(0, 8)) && error.why.includes('SEND_UNKNOWN'));
  }
  const ctx = { takeover: true };
  const ticket = await guard.ready(tab, ctx);
  assert.equal(ticket.earlier.id, previous);
  await assert.rejects(guard.commit(tab, ctx, ticket, 'send'), /SEND_UNKNOWN/);
  assert.equal(ledger.status().pending[0].id, previous);
  const stale = await guard.ready(tab, ctx);
  stale.retry = previous;
  ledger.reconcile(previous, 'not-sent');
  const concurrent = ledger.reserve({ url: 'https://example.test/jobs/123' });
  ledger.unconfirmed(concurrent);
  await assert.rejects(guard.commit(tab, ctx, stale, 'send'), /SEND_UNKNOWN/);
  assert.equal(ledger.status().pending[0].id, concurrent);
  const next = await guard.ready(tab, ctx);
  next.retry = next.earlier.id;
  await guard.commit(tab, ctx, next, 'send');
  assert.equal(ledger.status().pending.length, 1);
  assert.notEqual(ledger.status().pending[0].id, concurrent);
  await guard.outcome(next, { confirmed: true });
  assert.equal(ledger.status().pending.length, 0);
});

test('releasing the same form clears the matching reservation exactly once', async t => {
  const { service, guard, tab } = setup(t);
  const view = await service.manage({ type: 'view' });
  await service.manage({ type: 'policy', baseRevision: view.profile.revision, nonce: view.nonce,
    settings: { ...view.review, mode: 'smart' } });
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
  await switchReview(service, true);
  assert.ok(service.profile().blocked);
  await switchReview(service, false);
  const profile = service.profile();
  assert.equal(profile.blocked, false);
  const ctx = { run: { own: true }, batch: {} };
  await guard.write(tab, ctx, [{ ref: 'e1', value: '' }], async start => assert.ok(start.before.local && !start.before.receipt));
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
  assert.equal(planFill(fields, profile).fills.some(item => item.index === 3), false);
  const { reviewMode, ...legacy } = profile;
  const { fills } = planFill(fields, legacy);
  assert.deepEqual(fills.map(item => item.index), [0, 3]);
  assert.ok(factVerdict(fields[3], 'No', legacy).ok);
  assert.ok(!factVerdict(fields[3], 'Yes', legacy).ok);
});

test('basic review permits another send after an uncertain response, but not after confirmation', async t => {
  const { guard, db, tab } = setup(t);
  const ledger = createLedger(db);
  const data = { postingId: 'same-form', url: 'https://example.test/jobs/700' };
  const ctx = { run: {key: 'first'} };
  const first = await guard.reserve(tab, ctx, data);
  await guard.outcome(first, {});
  const second = await guard.reserve(tab, ctx, data);
  await guard.outcome(second, { confirmed: true });
  assert.equal(ledger.state(data), 'confirmed');
  await assert.rejects(guard.reserve(tab, ctx, data), /ALREADY_SENT/);
});

test('basic review leaves earlier pending evidence intact and admits only one simultaneous sender', async t => {
  const { guard, db, tab } = setup(t);
  const ledger = createLedger(db);
  const data = { postingId: 'parallel', url: 'https://example.test/careers/form?opening=77' };
  const old = ledger.reserve(data);
  ledger.unconfirmed(old);
  let sends = 0;
  const results = await Promise.allSettled(['one', 'two'].map(async key => {
    const ticket = await guard.reserve({ ...tab, id: key }, {run:{key}}, data);
    sends++;
    return ticket;
  }));
  assert.equal(sends, 1);
  assert.match(results.find(r => r.status === 'rejected').reason.message, /SEND_UNKNOWN/);
  await guard.outcome(results.find(r => r.status === 'fulfilled').value, {});
  assert.equal(ledger.previous(data).id, old);
  await guard.outcome(await guard.reserve(tab, {}, data), {confirmed: true});
  assert.equal(ledger.state(data), 'confirmed');
});

test('a pending receipt must also cover a new landing address during a basic send', async t => {
  const { guard, db, tab } = setup(t);
  const ledger = createLedger(db);
  const original = { postingId: 'source-1', url: 'https://example.test/jobs/319' };
  const previous = ledger.reserve(original);
  ledger.unconfirmed(previous);
  const url = 'https://other.test/careers/form?opening=77';
  const other = { postingId: 'source-2', url };
  const first = await guard.reserve(tab, {}, { ...original, url });
  await assert.rejects(guard.reserve(tab, {}, other), /SEND_UNKNOWN/);
  await guard.outcome(first, {});
  assert.equal(ledger.state(other), null);
  assert.equal(ledger.previous(original).id, previous);
  await guard.outcome(await guard.reserve(tab, {}, { ...original, url }), { confirmed: true });
  assert.equal(ledger.state(other), 'confirmed');
});

test('a scheduled dispatch still awaiting a receipt is preserved, a failed validation is not', async t => {
  const { guard, db, tab } = setup(t);
  const ledger = createLedger(db);
  const data = { postingId: 'held', url:'https://example.test/jobs/held', batch:true };
  const beforeSend = await guard.reserve(tab, { batch:{} }, data);
  await guard.outcome(beforeSend, { validation:true, awaitingReceipt:true });
  assert.equal(ledger.state(data), null);
  const sent = await guard.reserve(tab, { batch:{} }, data);
  await guard.outcome(sent, { awaitingReceipt:true });
  assert.equal(ledger.state(data), 'pending');
  await guard.outcome(sent, {});
  assert.equal(ledger.state(data), 'pending');
});
