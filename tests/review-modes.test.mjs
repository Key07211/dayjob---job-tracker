import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { createProtection } from '../server/protection.mjs';
import { ASSISTANT_ENGINES, ASSISTANT_PROVIDERS } from '../server/jobs/scoring/models.mjs';
import { readPolicy } from '../server/review/settings.mjs';
import { reviewerModels } from '../server/review/provider.mjs';
import { authBilling } from '../server/jobs/scoring/claude-cli.mjs';
import fill from '../desktop/autofill.cjs';

test('upgrades preserve the independent payer, model and budgets, and corrupt settings cannot enable review', () => {
  for (const value of [undefined, false, {}, { review: false }, { mode: 'other' }, { review: 'yes' },
    { mode: 'smart', daily: -1 }, { mode: 'independent', service: 'other' }, { mode: 'smart', unexpected: true },
    { mode: 'independent', model: 'unlisted' }])
    assert.equal(readPolicy(value).mode, 'basic');
  for (const model of reviewerModels) {
    const converted = readPolicy({ review: true, model, daily: 9, limit: 1 });
    assert.equal(converted.mode, 'independent');
    assert.ok(converted.model === model);
    assert.equal(converted.daily, 9);
    assert.equal(converted.limit, 1);
    assert.ok(ASSISTANT_PROVIDERS[converted.service].models.some(m => m.id === model));
    assert.ok(!Object.hasOwn(converted, 'review'));
  }
});

test('every mode resolves combined authorization and abstains on country and qualified-option mismatches', () => {
  for (const reviewMode of ['basic', 'smart', 'independent']) {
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

const modes = ['basic', 'smart', 'independent'];
const field = { ref: 'a', kind: 'choice', required: true, label: 'Are you authorized to work in the US?', options: ['No', 'Yes'] };
function setup(t, options = {}) {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  const calls = [];
  const reply = packet => ({
    fields: packet.questions.map(q => {
      const evidence = packet.facts.find(f => f.key === 'authorized');
      if (!evidence || !q.options.length) return { id: q.id, status: 'UNSURE', evidence: [], answer: '', meaning: 'unknown' };
      return { id: q.id, meaning: 'authorized', status: 'SUPPORTED', answer: q.options[1].id, evidence: [evidence.id] };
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
    return service.review({ op: 'after', expected: before.receipt, data: { ...data, fields } });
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
  await assert.rejects(h.service.review({ op: 'after', expected: before.receipt,
    data: { ...data, fields: [{ ...field, value: 'No' }] } }), /REVIEW_NOT_KEPT/);
  const odd = h.page([{ ...field, label: 'Do you not require sponsorship?' }]);
  assert.ok((await h.service.review({ op: 'before', data: odd })).receipt);
  await assert.rejects(h.service.review({ op: 'before', data: { ...odd, batch: true } }), /FACT_MISSING/);
  await assert.rejects(h.write(h.page(), 'No'), /REVIEW_MISMATCH/);
  assert.equal(h.calls.length, 0);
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
  const count = modes.indexOf(mode);
  assert.equal(h.calls.length, count);
  for (const call of h.calls) {
    assert.equal(call.provider, mode === 'smart' ? 'claude-cli' : 'gemini-cli');
    assert.equal(call.packet.questions.length, 1);
    assert.ok(!call.prompt.includes('private'));
    assert.ok(!call.prompt.includes('Gender'));
    assert.ok(call.schema && !call.tools);
  }
  await h.manage('save-profile', { applicant: { city: 'test' } });
  await h.write(h.page());
  assert.equal(h.calls.length, 2 * count);
});

for (const mode of ['smart', 'independent']) test(mode + ' falls back on timeout, rate limits, allowance, login and incomplete answers without retrying', async t => {
  for (const failure of ['timeout', 'rate', 'allowance', 'sign-in', 'incomplete']) {
    const seen = [];
    const h = setup(t, { reviewTimeout: 30, reviewTransport: async ({ provider }) => {
      seen.push(provider);
      if (failure === 'timeout') return new Promise(() => {});
      if (failure === 'incomplete') return { text: '{}' };
      throw Object.assign(new Error(failure), { status: failure === 'rate' ? 429 : 401 });
    } });
    await h.permit();
    await h.manage('policy', { mode, service: mode === 'smart' ? 'openai-api' : 'claude-cli' });
    const data = h.page([field, { ref: 'extra', label: 'Desired salary', kind: 'text', required: true }]);
    const checked = await h.write(data);
    assert.deepEqual(checked.deferred, ['extra']);
    assert.ok(checked.issues.every(issue => /^REVIEW_/.test(issue.code)));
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
  const service = app.protection;
  const view = await service.manage({ type: 'view' });
  await service.manage({ type: 'policy', nonce: view.nonce, baseRevision: view.profile.revision,
    settings: { ...view.review, mode: 'independent', service: provider.id } });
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
      body: JSON.stringify({ applicationReview: { mode: 'independent' }, review: { mode: 'smart' } }),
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
