import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { createTools } from '../server/assistant/tools.mjs';
import { createMemory } from '../server/assistant/memory.mjs';
import { createFacts } from '../server/profile/facts.mjs';
import { createProtection } from '../server/protection.mjs';
import fill from '../desktop/autofill.cjs';

test('the latest ordinary answer supersedes a conflicting confirmation across every mode change', async () => {
  const modes = ['basic', 'smart'];
  const edits = [
    ['needsSponsorship', 'yes', 'Do you require visa sponsorship in the US?'],
    ['workAuthorized', 'no', 'Are you authorized to work in the US?'],
  ];
  const sources = ['settings', 'desktop', 'assistant'];
  for (const from of modes) for (const to of modes) for (const via of sources) for (const [key, answer, label] of edits) {
    const { db } = openDatabase(':memory:');
    const repo = createRepository(db);
    const service = createProtection({ db, repo, now: () => new Date(), options: {} });
    try {
      const manage = async (type, data) => {
        const view = await service.manage({ type: 'view' });
        return service.manage({ type, ...data, changeId: crypto.randomUUID(),
          nonce: view.nonce, baseRevision: view.profile.revision });
      };
      await manage('policy', { settings: { mode: from } });
      const saved = await manage('decision', { choice: 'save',
        value: { country: 'US', authorized: 'yes', now: 'no', future: 'no', indefinite: '' } });
      const id = saved.profile.confirmed[0].id;
      const tools = createTools({ repo: { ...repo, updateSettings: service.facts.saveSettings }, memory: createMemory(repo) });
      const applicant = { [key]: answer };
      if (via === 'settings') service.facts.saveSettings({ applicant });
      if (via === 'desktop') await manage('save-profile', { applicant });
      if (via === 'assistant') await tools.run('update_profile', applicant, {});
      await manage('policy', { settings: { mode: to } });
      assert.equal(db.prepare('SELECT status FROM profile_facts WHERE id=?').get(id).status, 'superseded');
      const read = (await tools.run('get_profile', {}, { run: { own: true } })).result;
      const profile = service.profile();
      const field = { label, index: 0, frame: 0, kind: 'select', options: ['No', 'Yes'] };
      const index = answer === 'yes' ? 1 : 0;
      assert.ok(read.profile[key] === answer && profile[key] === answer);
      assert.ok(fill.planFill([field], profile).fills[0]?.option === index);
      assert.ok(fill.factVerdict(field, field.options[index], profile).ok);
      assert.ok(!fill.factVerdict(field, field.options[1 - index], profile).ok);
    } finally {
      await service.close();
      db.close();
    }
  }
});

function setup(t, extra = {}) {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  // These tests exercise the opt-in rules for scoped, confirmed facts.
  const facts = createFacts({ db, repo, reviewEnabled: () => true, ...extra });
  const notes = createMemory(repo);
  t.after(() => {
    facts.close();
    db.close();
  });
  return { facts, repo, notes };
}
const line = '我目前在美国有工作许可，现在不需要公司担保，以后还不确定';
const expected = { country: 'US', authorized: 'yes', now: 'no', future: '', indefinite: '' };

test('a profile correction retires conflicting corroboration and preserves each country and validity period', t => {
  const { facts, notes, repo } = setup(t);
  const decide = action => facts.confirm({ ...action, baseRevision: facts.revision(), changeId: crypto.randomUUID() });
  const prior = { ...expected, future: 'no' };
  decide({ choice: 'save', value: prior });
  const note = notes.add(line);
  decide({ choice: 'accept', id: facts.view().pending[0].id, value: prior });
  decide({ choice: 'save', value: { ...prior, country: 'CA', validThrough: '2020-01-01' } });
  decide({ choice: 'save', value: { ...prior, country: 'GB', authorized: 'no' } });
  facts.saveSettings({ applicant: { needsSponsorship: 'yes' } });
  notes.remove(note.id);
  assert.deepEqual(facts.current().scopes.map(x => x.country).sort(), ['GB', 'US']);
  assert.ok(facts.current().scopes.every(x => x.now === 'yes' && x.future === 'yes'));
  assert.ok(repo.facts.forAssistant().profile.needsSponsorship === 'yes');
  assert.equal(repo.facts.forAssistant().profile.workAuthorized, '');
  const expired = facts.view().confirmed.find(x => x.proposal.country === 'CA');
  assert.ok(expired.expired);
  assert.deepEqual(expired.proposal, { ...prior, country: 'CA', validThrough: '2020-01-01' });
});

test('an edited memory invalidates its prior projection and requires an explicit desktop decision', t => {
  const { facts, notes } = setup(t);
  const item = notes.add(line);
  assert.equal(facts.current().blocked, true);
  const { pending, revision } = facts.view();
  assert.equal(pending.length, 1);
  assert.deepEqual(pending[0].proposal, expected);
  assert.match(pending[0].english, /future.*unconfirmed/i);
  const action = { baseRevision: revision, changeId: 'approve-first', id: pending[0].id, choice: 'accept' };
  facts.confirm(action);
  assert.equal(facts.current().blocked, false);
  assert.deepEqual(facts.current().eligibility, expected);
  const saved = facts.view().revision;
  facts.confirm(action);
  assert.equal(facts.view().revision, saved);
  notes.update(item.id, 'I might need employer sponsorship in Canada.');
  assert.equal(facts.current().blocked, true);
  assert.equal(facts.current().eligibility, null);
  assert.throws(() => facts.confirm({ ...action, changeId: 'a-different-action' }), { status: 409 });
  notes.remove(item.id);
  assert.ok(!JSON.stringify(facts.view()).includes('might need'));
  assert.equal(facts.current().eligibility, null);
});
test('web updates cannot sign off their own correction, stale forms and duplicate events cannot change it', async t => {
  const { createApp } = await import('../server/app.mjs');
  const app = await createApp({
    dataDir: ':memory:',
    startScheduler: false,
    log() {},
    notify() {},
    detectJobspy: async () => ({ available: false }),
  });
  t.after(() => app.close());
  const origin = await app.listen(0);
  const boot = await (await fetch(origin + '/api/bootstrap')).json();
  const headers = { 'Content-Type': 'application/json', 'X-Dayjob-Token': boot.csrfToken };
  const post = (route, body, method = 'POST') =>
    fetch(origin + '/api/' + route, { method, headers, body: JSON.stringify(body) });
  const status = async () => await (await fetch(origin + '/api/profile/sync')).json();
  const ui = input => app.protection.manage(input);
  const first = await status();
  assert.equal(first.pending, 0);
  const added = await post('assistant/memory', { text: line, baseRevision: first.revision, changeId: 'first-event' });
  assert.equal(added.status, 201);
  const pending = await status();
  assert.equal(pending.pending, 1);
  assert.ok(!JSON.stringify(pending).includes(line));
  const view = await ui({ type: 'view' });
  const confirm = {
    type: 'decision',
    choice: 'accept',
    baseRevision: pending.revision,
    changeId: 'my-decision',
    id: view.profile.pending[0].id,
  };
  assert.equal((await post('profile/confirm', confirm)).status, 404);
  await assert.rejects(ui(confirm), { status: 409 });
  await ui({ ...confirm, nonce: view.nonce });
  assert.equal(app.repo.getSettings().applicant.workAuthorized, 'yes');
  assert.equal(app.repo.getSettings().applicant.needsSponsorship, '');
  const revised = await status();
  assert.ok(revised.revision > pending.revision);
  assert.equal(revised.pending, 0);
  assert.equal(
    (
      await post(
        'settings',
        { applicant: { workAuthorized: 'no' }, baseRevision: first.revision, changeId: 'second-event' },
        'PATCH'
      )
    ).status,
    409
  );
  assert.equal(
    (
      await post(
        'settings',
        { applicant: { workAuthorized: 'no' }, baseRevision: revised.revision, changeId: 'second-event' },
        'PATCH'
      )
    ).status,
    200
  );
  const after = await status();
  assert.equal(after.pending, 1);
  assert.equal(
    (
      await post(
        'settings',
        { applicant: { workAuthorized: 'no' }, baseRevision: revised.revision, changeId: 'second-event' },
        'PATCH'
      )
    ).status,
    200
  );
  assert.deepEqual(await status(), after);
});

test('a late paid extraction cannot reinstate a deleted answer or overwrite a later note', async t => {
  const gate = Promise.withResolvers();
  let calls = 0;
  const { facts, notes } = setup(t, {
    propose: () => (++calls === 1 ? gate.promise : Promise.resolve({ ...expected, now: 'yes' })),
  });
  const entry = notes.add(line);
  notes.update(entry.id, '我目前在美国需要雇主担保');
  gate.resolve(expected);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(facts.view().pending.length, 1);
  assert.equal(facts.view().pending[0].proposal.now, 'yes');
  assert.equal(facts.current().eligibility, null);
  notes.remove(entry.id);
  assert.equal(facts.view().pending.length, 0);
  assert.equal(calls, 2);
});

test('overlap requires a second explicit decision and keeps the original if a corroborating note is forgotten', t => {
  const { facts, notes } = setup(t);
  const save = value => facts.confirm({ choice: 'save', changeId: crypto.randomUUID(), baseRevision: facts.revision(), value });
  save(expected);
  const original = facts.view().confirmed[0];
  const item = notes.add(line);
  const accept = () =>
    facts.confirm({
      choice: 'accept',
      id: facts.view().pending[0].id,
      changeId: crypto.randomUUID(),
      baseRevision: facts.revision(),
    });
  accept();
  notes.remove(item.id);
  assert.deepEqual(facts.current().eligibility, expected);
  notes.add('美国，现在需要担保');
  assert.equal(facts.view().pending[0].conflict, true);
  assert.throws(accept, { status: 409 });
  assert.ok(facts.view().confirmed.some(x => x.id === original.id));
});
test('a legacy sponsorship value or a delayed projection is never promoted by a compatibility patch', t => {
  const { facts, repo } = setup(t);
  const input = { applicant: { workAuthorized: 'yes', needsSponsorship: 'no' } };
  facts.saveSettings(input, { changeId: 'payload-1', baseRevision: 0 });
  assert.equal(facts.current().eligibility, null);
  assert.equal(facts.current().blocked, true);
  const old = facts.view().pending[0];
  facts.confirm({ choice: 'accept', id: old.id, value: expected, baseRevision: facts.revision(), changeId: 'decision-100' });
  assert.equal(repo.getSettings().applicant.needsSponsorship, '');
  facts.saveSettings({ applicant: { salary: '5000' } });
  assert.equal(facts.current().blocked, true, 'unconfirmed important declarations need desktop review');
});

test('a revocation in either language pauses stale authorization even without a visa keyword', t => {
  const { facts, notes } = setup(t);
  facts.confirm({ choice: 'save', value: expected, changeId: crypto.randomUUID(), baseRevision: 0 });
  for (const text of [
    '我已不能在美国工作',
    'I can no longer legally work in the US.',
    '我上个月的许可已过期',
    'My authorization expired.',
  ]) {
    const entry = notes.add(text);
    assert.equal(facts.current().blocked, true, text);
    notes.remove(entry.id);
    assert.equal(facts.current().blocked, false);
  }
});

test('get_profile and the desktop read exactly the same scoped facts and withhold an expired or disputed answer', async t => {
  let time = new Date('2026-01-01T12:00:00Z');
  const { repo, notes, facts } = setup(t, { now: () => time });
  const tools = createTools({ repo, memory: notes });
  const read = async () => (await tools.run('get_profile', {}, { run: { own: true } })).result;
  facts.confirm({
    baseRevision: 0,
    changeId: 'scoped-answer-1',
    choice: 'save',
    value: { ...expected, validThrough: '2026-01-01' },
  });
  const initial = await read();
  assert.deepEqual(initial.eligibility, facts.current().scopes);
  assert.equal(initial.profile.workAuthorized, 'yes');
  assert.equal(initial.profileRevision, facts.revision());
  const item = notes.add('现在美国的工作许可需要核实', 'user');
  const blocked = await read();
  assert.ok(blocked.confirmationRequired);
  assert.deepEqual(blocked.eligibility, []);
  assert.equal(blocked.profile.workAuthorized, '');
  notes.remove(item.id);
  time = new Date('2026-01-02T12:00:00Z');
  const expired = await read();
  assert.equal(expired.profile.workAuthorized, '');
  assert.deepEqual(expired.eligibility, []);
  assert.equal(repo.getSettings().applicant.workAuthorized, 'yes', 'the saved source stays intact for manual review');
});
