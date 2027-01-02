import test from 'node:test';
import assert from 'node:assert/strict';
import { openDatabase } from '../server/jobs/db.mjs';
import { createLedger } from '../server/review/ledger.mjs';
import { createReviewPolicy } from '../server/review/policy.mjs';

const label = 'Are you authorized to work in the US without employer sponsorship?';
const first = () => ({
  tab: 'tab-a',
  document: 1,
  task: 'run-a',
  url: 'https://jobs.example.test/jobs/123',
  epoch: 'boot',
  revision: 1,
  fields: [
    { ref: 'e1', kind: 'choice', label, options: ['No', 'Yes'], required: true },
    { ref: 'e2', kind: 'text', label: 'Email', value: 'sample@example.invalid' },
  ],
});
function setup(t, mutate = x => x) {
  const { db } = openDatabase(':memory:');
  t.after(() => db.close());
  const ledger = createLedger(db);
  const calls = [];
  const who = {
    revision: 1,
    epoch: 'boot',
    email: 'sample@example.invalid',
    eligibility: { country: 'US', authorized: 'yes', now: 'no', future: 'yes', indefinite: '' },
  };
  const reviewer = {
    ask: async (phase, packet) => {
      calls.push({ phase, packet });
      const id = key => packet.facts.find(f => f.key === key)?.id;
      const fields = packet.questions.map(q =>
        q.label === 'Email'
          ? { id: q.id, meaning: 'email', answer: id('email'), evidence: [id('email')], status: 'SUPPORTED' }
          : {
              id: q.id,
              meaning: 'without',
              answer: q.options.find(x => x.text === 'Yes')?.id,
              evidence: [id('authorized'), id('now')],
              status: 'SUPPORTED',
            }
      );
      return mutate({ fields }, phase);
    },
  };
  const policy = createReviewPolicy({ db, reviewer, ledger, profile: () => who });
  return { calls, who, policy, ledger };
}
const pre = (policy, data = first(), answer = 'Yes') =>
  policy.run({ op: 'before', data, edits: [{ ref: 'e1', value: answer }] });

test('hidden eligibility is checked locally only at send, never sent to a reviewer or used over a visible equivalent', async t => {
  const { policy, who, calls } = setup(t, ({ fields }) => ({
    fields: fields.map(row => ({ ...row, meaning: 'authorized', evidence: row.evidence.slice(0, 1) })),
  }));
  who.reviewMode = 'smart';
  const data = first();
  data.fields = data.fields.slice(1);
  data.hidden = [{ label: 'needs_sponsorship', value: 'yes' }];
  const check = () => policy.run({ op: 'before', data });
  assert.ok((await check()).receipt);
  data.operation = 'advance';
  assert.ok((await check()).receipt);
  data.operation = 'send';
  await assert.rejects(check(), e => e.message === 'REVIEW_MISMATCH' &&
    e.extra.label === 'needs_sponsorship' && e.extra.hidden === 'yes');
  data.hidden[0].value = 'no';
  assert.ok((await check()).receipt);
  who.eligibility = null;
  await assert.rejects(check(), e => e.message === 'FACT_MISSING' && e.extra.hidden === 'no');
  assert.equal(calls.length, 0);
  who.eligibility = { country: 'US', authorized: 'yes', now: 'no' };
  data.hidden = [{ label: 'workAuthorized', value: 'no' }];
  data.fields.push({ ...first().fields[0], label: 'Are you authorized to work in the US?' });
  assert.ok((await check()).receipt);
  assert.equal(calls.length, 1);
  assert.ok(!JSON.stringify(calls).includes('workAuthorized'));
});
test('a large or partial inventory reviews the edited and needed questions, with per-action local fallback', async t => {
  const { policy, who, calls } = setup(t);
  who.reviewMode = 'smart';
  const data = first();
  data.incomplete = true;
  const blank = Array.from({ length: 110 }, (_, i) => ({ ref: 'q' + i, kind: 'text', label: 'Salary ' + i }));
  const odd = [
    { ref: 'empty', kind: 'text', label: '' },
    { ref: 'long', kind: 'text', label: 'Salary '.repeat(300) },
    { ref: 'list', kind: 'choice', label: 'Salary', options: Array(181).fill('x') },
    { ref: 'other', kind: 'text', label: 'Salary', overflow: true },
  ];
  data.fields = [...blank, ...odd, ...data.fields];
  for (const field of odd) {
    const local = await policy.run({ op: 'before', data, edits: [{ ref: field.ref, value: 'x' }] });
    assert.ok(local.local && local.failure);
  }
  assert.equal(calls.length, 0);
  assert.ok((await pre(policy, data)).receipt);
  assert.deepEqual(calls[0].packet.questions.map(q => q.label), [label]);
  await assert.rejects(pre(policy, data, 'No'), /REVIEW_MISMATCH/);
  const { questions } = await import('../server/review/questions.mjs');
  const { all } = questions(data, who, new Set(['e1']));
  assert.deepEqual(all.map(item => item.f.ref), ['e1', 'e2']);
});

test('ordinary rewrites survive changed siblings and new refs but still verify a claimed write and the document', async t => {
  const { policy, who } = setup(t);
  who.reviewMode = 'smart';
  const data = first();
  data.fields[0] = { ref: 'e1', label: 'Nickname', kind: 'text', value: 'Old' };
  const check = await pre(policy, data, 'Sam');
  data.fields = [{ ref: 'other', kind: 'text', label: 'City', value: 'London' },
    { ref: 'fresh', kind: 'text', label: 'Nickname (3/50)', value: 'Sam' }];
  const after = { op: 'after', data, expected: check.receipt };
  await assert.rejects(policy.run({ ...after, data: { ...data, postingId: 'other' } }), /FRAME_CHANGED/);
  assert.ok((await policy.run(after)).receipt);
  const next = await policy.run({ op: 'before', data, edits: [{ ref: 'fresh', value: 'New' }] });
  assert.ok((await policy.run({ ...after, expected: next.receipt })).ready);
  const empty = await policy.run({ op: 'before', data, edits: [{ ref: 'fresh', value: 'New' }] });
  data.fields[1].value = '';
  await assert.rejects(policy.run({ ...after, expected: empty.receipt }),
    e => e.message === 'REVIEW_NOT_KEPT' && e.extra.label === 'Nickname (3/50)');
});

test('policy readback accepts a unique re-rendered list with fewer rows and disambiguates repeated labels', async t => {
  const { policy, who } = setup(t);
  who.reviewMode = 'smart';
  const list = { ref: 'e1', label: 'Country', kind: 'choice', options: ['Canada', 'United States'] };
  const kept = { ...list, ref: 'e3', value: 'Canada' };
  const other = { ...list, ref: 'e4', value: 'France', options: ['France', 'Japan'] };
  async function readback(fields) {
    const data = { ...first(), fields: [list] };
    const { receipt } = await pre(policy, data, 'Canada');
    return policy.run({ op: 'after', expected: receipt, data: { ...data, fields } });
  }
  assert.ok((await readback([{ ...kept, options: ['Canada'] }])).ready);
  assert.ok((await readback([other, kept])).ready);
  await assert.rejects(readback([other, { ...kept, options: ['Canada'] }]), /REVIEW_NOT_KEPT/);
  assert.ok((await readback([{ ...kept, value: 'Canada (CA)' }])).ready);
  await assert.rejects(readback([{ ...kept, value: '' }]), /REVIEW_NOT_KEPT/);
});

test('an unreadable write stays local at readback and never masks a later verdict on this page', async t => {
  const { policy, who, calls, ledger } = setup(t);
  who.reviewMode = 'smart';
  const data = first();
  data.fields.push({ ref: 'odd', kind: 'text', label: 'Salary at https://example.org', value: '' });
  const edits = [{ ref: 'e1', value: 'Yes' }];
  data.fields[0].overflow = true;
  const before = await policy.run({ op: 'before', data, edits });
  assert.ok(before.local);
  data.fields[0].overflow = false;
  data.fields[0].value = 'Yes';
  const after = await policy.run({ op: 'after', data, edits, local: before.local });
  assert.ok(after.local);
  assert.equal(calls.length, 0);
  assert.ok((await pre(policy, data)).receipt);
  assert.deepEqual(calls[0].packet.questions.map(q => q.label), [label]);
  ledger.reserve(data);
  await assert.rejects(policy.run({ op: 'before', data: { ...data, operation: 'send', fields: [] } }), /SEND_UNKNOWN/);
});

test('smart review binds one blind check to local readback, versions and a one-use send', async t => {
  const { calls, policy, who } = setup(t);
  who.reviewMode = 'smart';
  const check = await pre(policy);
  assert.equal(calls[0].packet.questions[0].label, label);
  assert.ok(!JSON.stringify(calls[0]).includes('sample@example.invalid'));
  assert.ok(!('actual' in calls[0].packet.questions[0]));
  assert.notEqual(calls[0].packet.questions[0].id, 'e1');
  const data = first();
  data.fields[0].value = 'Yes';
  const review = await policy.run({ op: 'after', data, expected: check.receipt });
  assert.deepEqual(calls.map(c => c.phase), ['before']);
  assert.equal(review.ready, true);
  const send = { op: 'send', data, receipt: review.receipt };
  await assert.rejects(policy.run({ ...send, data: { ...data, tab: 'other' } }), /FRAME_CHANGED/);
  await assert.rejects(policy.run({ ...send, data: { ...data, document: 2 } }), /FRAME_CHANGED/);
  await assert.rejects(policy.run({ ...send, data: { ...data, task: 'other' } }), /FRAME_CHANGED/);
  assert.ok((await policy.run(send)).intent);
  await assert.rejects(policy.run(send), /REVIEW_EXPIRED/);
  assert.equal(calls.length, 1);
});

test('a wrong plan or readback stops just that attempt', async t => {
  const a = setup(t);
  await assert.rejects(pre(a.policy, first(), 'No'), /REVIEW_MISMATCH/);
  assert.ok((await pre(a.policy)).receipt);
  await assert.rejects(pre(a.policy, first(), 'No'), /REVIEW_MISMATCH/);
  assert.equal(a.ledger.status().incidents[0].hits, 2);
  const b = setup(t);
  const before = await pre(b.policy);
  const data = first();
  data.fields[0].value = 'No';
  await assert.rejects(b.policy.run({ op: 'after', expected: before.receipt, data }), /REVIEW_MISMATCH/);
  const c = setup(t, x => {
    x.fields[0].answer = 'nonsense';
    return x;
  });
  await assert.rejects(pre(c.policy, first(), 'No'), /REVIEW_/);
});

test('a malformed or ungrounded result, changed question or stale user facts cannot grant a receipt', async t => {
  for (const mutation of [
    x => ({ ...x, confidence: 1 }),
    x => ({ fields: x.fields.slice(0, 1) }),
    x => ({ fields: [x.fields[0], x.fields[0]] }),
    x => {
      x.fields[0].evidence = ['unknown'];
      return x;
    },
    x => {
      x.fields[0].meaning = 'now';
      return x;
    },
    x => {
      x.fields[0].status = 'UNSURE';
      return x;
    },
  ]) {
    const { policy } = setup(t, mutation);
    await assert.rejects(pre(policy), /REVIEW_|FACT_/);
  }
  const { policy, who } = setup(t);
  const { receipt } = await pre(policy);
  const data = first();
  data.fields[0].label = 'Do you require sponsorship in the US?';
  data.fields[0].value = 'Yes';
  await assert.rejects(policy.run({ op: 'after', data, expected: receipt }), /REVIEW_NOT_KEPT/);
  who.revision++;
  await assert.rejects(pre(policy), /PROFILE_STALE/);
});
test('the same wrong option cannot pass by agreement between a reviewer and a proposed plan', async t => {
  const { policy } = setup(t, x => {
    x.fields[0].answer = 'not-a-real-option';
    return x;
  });
  await assert.rejects(pre(policy, first(), 'No'), /REVIEW_/);
  const bad = setup(t, x => {
    x.fields[0].evidence = [];
    return x;
  });
  bad.who.reviewMode = 'smart';
  const before = await pre(bad.policy);
  assert.deepEqual(before.deferred, ['e1']);
  assert.equal(before.issues[0].code, 'REVIEW_MISMATCH');
  const after = await bad.policy.run({ op: 'after', data: first(), expected: before.receipt });
  assert.deepEqual(after.issues, before.issues);
  assert.deepEqual(bad.calls.map(c => c.phase), ['before']);
});

test('the guard never uploads contact strings, password hints or reset links hidden in labels', async t => {
  const { policy, calls } = setup(t);
  for (const name of [
    'Password',
    'Your email is another@example.invalid',
    'Reset with https://example.test/token',
    'Phone 1234567890',
  ]) {
    const data = first();
    data.fields[1].label = name;
    await assert.rejects(pre(policy, data), /REVIEW_PRIVATE/);
  }
  assert.equal(calls.length, 0);
});

test('a stale or empty country, blank scope and direct attempts to approve invalid responses stay stopped', async t => {
  const { policy, who } = setup(t);
  who.eligibility.country = 'CA';
  await assert.rejects(pre(policy), /FACT_|REVIEW_/);
  const other = setup(t);
  let data = first();
  data.fields.push({ ref: 'e8', label: 'Type of role', kind: 'text', value: '' });
  await assert.rejects(pre(other.policy, data), /REVIEW_INVALID/);
});

test('an incident in another application cannot invalidate a correct check', async t => {
  const { policy, ledger } = setup(t);
  const a = await pre(policy);
  assert.equal(policy.live(a.receipt, first()), true);
  ledger.incident('sponsorship', 'REVIEW_MISMATCH');
  assert.equal(policy.live(a.receipt, first()), true);
});

test('pre-review cannot use a home country as the job country or pass an absent option even on an optional question', async t => {
  const a = setup(t);
  const data = first();
  data.fields[0].label = 'Do you need employer sponsorship?';
  await assert.rejects(pre(a.policy, data, 'No'), /FACT_SCOPE/);
  const b = setup(t, x => {
    x.fields[0].answer = 'no-such-option';
    return x;
  });
  const blank = first();
  blank.fields[0].required = false;
  await assert.rejects(b.policy.run({ op: 'before', data: blank, edits: [] }), /REVIEW_INVALID/);
});

test('a Canadian answer cannot cite US evidence on a mixed-country page', async t => {
  const { questions } = await import('../server/review/questions.mjs');
  const form = {
    fields: ['US', 'Canada'].map((country, index) => ({
      ref: 'e' + index,
      kind: 'choice',
      label: 'Are you authorized to work in ' + country + '?',
      options: ['Yes', 'No'],
    })),
  };
  const { facts, all } = questions(form, {
    scopes: [
      { country: 'US', authorized: 'yes' },
      { country: 'CA', authorized: 'no' },
    ],
  });
  assert.deepEqual(
    facts.map(f => [f.scope, f.value]),
    [
      ['US', 'yes'],
      ['CA', 'no'],
    ]
  );
  assert.notEqual(all[0].proof[0], all[1].proof[0]);
});

test('a profile can expire without a new edit. A pending write and an existing receipt both expire with it', async t => {
  const a = setup(t);
  const before = await pre(a.policy);
  const data = first();
  a.who.eligibility = null;
  assert.throws(() => a.policy.live(before.receipt, data), /PROFILE_STALE/);
  const b = setup(t);
  const saved = await pre(b.policy);
  data.fields[0].value = 'Yes';
  const reply = await b.policy.run({ op: 'after', expected: saved.receipt, data });
  b.who.eligibility = null;
  await assert.rejects(b.policy.run({ op: 'send', receipt: reply.receipt, data }), /PROFILE_STALE/);
  assert.equal(b.ledger.status().pending.length, 0);
});

test('the same smart pre-check cannot authorize a second write or call the reviewer again', async t => {
  const { policy, calls, who } = setup(t);
  who.reviewMode = 'smart';
  const { receipt } = await pre(policy);
  const data = first();
  data.fields[0].value = 'Yes';
  const after = { op: 'after', expected: receipt, data };
  const replies = await Promise.allSettled([policy.run(after), policy.run(after)]);
  assert.equal(replies.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(calls.length, 1);
  assert.throws(() => policy.live(receipt, first()), /REVIEW_EXPIRED/);
});

test('an unchanged approval survives a day of waiting but is still consumed exactly once', async t => {
  const { policy, who, calls } = setup(t);
  who.reviewMode = 'smart';
  let at = Date.now();
  t.mock.method(Date,'now',()=>at);
  const data = { ...first(), operation: 'send' };
  const before = await pre(policy, data);
  data.fields[0].value = 'Yes';
  const ticket = await policy.run({op:'after',data,expected:before.receipt});
  at += 86400000;
  const renewed = await policy.run({op:'renew',data,receipt:ticket.receipt});
  const send = {op:'send',receipt:renewed.receipt,data};
  assert.ok((await policy.run(send)).intent);
  await assert.rejects(policy.run(send),/REVIEW_EXPIRED/);
  assert.equal(calls.length,1);
});
