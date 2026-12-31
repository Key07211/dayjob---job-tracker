import test from 'node:test';
import assert from 'node:assert/strict';
import fill from '../desktop/autofill.cjs';
import eligibility from '../desktop/eligibility.cjs';

const base = { country: 'US', authorized: 'yes', now: 'no', future: 'yes' };
const plan = (label, scope = {}, options = ['No', 'Yes']) => {
  const field = { label, required: true, kind: 'select', type: 'select', options, frame: 0, index: 0 };
  const profile = { eligibility: { ...base, ...scope }, workAuthorized: 'yes', needsSponsorship: 'yes' };
  const entry = fill.planFill([field], profile).fills[0];
  if (entry) assert.ok(fill.factVerdict(field, options[entry.option], profile).ok);
  return options[entry?.option];
};

for (const [key, label, yes, no, unreadable] of [
  ['workAuthorized', 'Are you legally authorized to work in the US?',
    ['Yes, I am authorized', 'Yes, I am legally authorized to work in the United States.', 'Yes, I am authorized to work in the U.S.'],
    ['No, I am not authorized', 'No, I am not legally authorised to work in the United States'],
    ['No, I am authorized', 'Yes, I am not authorized', 'Yes, I need sponsorship', 'Yes, I am authorized until June']],
  ['needsSponsorship', 'Do you require sponsorship in the US?',
    ['Yes, I will require sponsorship now or in the future', 'Yes, I need visa sponsorship', 'I require sponsorship'],
    ['No, I will not require sponsorship', "No, I don't need employer sponsorship", 'No, I do not require sponsorship now or in the future'],
    ['Yes, I will not require sponsorship', 'No, I need sponsorship', 'Yes, I am authorized', 'No, I do not need sponsorship unless my visa expires']],
  ['authorizedWithoutSponsorship', 'Are you authorized to work in the US without sponsorship?',
    ['Yes, I am authorized to work without sponsorship', 'Yes, I can work in the US without employer sponsorship'],
    ['No, I am not authorized to work without sponsorship', 'No, I cannot work without visa sponsorship'],
    ['No, I can work without sponsorship', 'Yes, I cannot work without sponsorship', 'Yes, I am authorized', 'Yes, I require sponsorship']],
]) test(key + ' accepts a row only when the statement agrees with its leading answer', () => {
  for (const row of yes) assert.equal(eligibility.optionValue(row, key), 'yes', row);
  for (const row of no) assert.equal(eligibility.optionValue(row, key), 'no', row);
  for (const row of [...unreadable, 'Yes, but only with a permit', 'Yes, with sponsorship', 'Yes, if approved', 'No, I am authorized'])
    assert.equal(eligibility.optionValue(row, key), '', row);
  for (const [authorized, now] of [['yes', 'no'], ['no', 'yes']]) {
    const profile = { eligibility: { ...base, authorized, now }, reviewMode: 'smart' };
    const list = { ref: 'box', kind: 'combo', label, frame: 0, index: 0 };
    const [pick] = fill.planFill([list], profile).picks;
    const answer = key === 'needsSponsorship' ? now : authorized;
    for (const rows of [[yes[0], no[0]], [no[0], yes[0]]]) {
      const expected = answer === 'yes' ? yes[0] : no[0];
      assert.equal(rows[fill.rowFor(pick, rows)], expected);
      assert.equal(plan(label, { authorized, now }, rows), expected);
    }
    assert.equal(fill.rowFor(pick, ['Yes, with sponsorship', no[0]]), -1);
  }
});

test('a row naming another country cannot be picked for a scoped work permit', () => {
  const label = 'Are you authorized to work in the US?';
  const rows = ['Yes, I am authorized to work in Canada', 'No, I am not authorized to work in Canada'];
  const profile = { reviewMode: 'smart', eligibility: base };
  assert.equal(plan(label, {}, rows), undefined);
  const list = { ref: 'box', label, kind: 'combo', frame: 0, index: 0 };
  const [pick] = fill.planFill([list], profile).picks;
  assert.equal(fill.rowFor(pick, rows), -1);
  assert.equal(fill.factVerdict(list, rows[0], profile, { kept: true }).ok, false);
  assert.equal(plan(label.replace('the US', 'Canada'), { country: 'CA' }, rows), rows[0]);
});

test('a filtered authorization list can verify a kept answer but cannot approve a new pick', () => {
  const profile = { reviewMode: 'smart', eligibility: base, reviewEnabled: false };
  const field = { kind: 'combo', label: 'Are you authorized to work in the US?', options: ['Yes'] };
  assert.equal(fill.factVerdict(field, 'Yes', profile).missing, true);
  assert.equal(fill.factVerdict(field, 'Yes', profile, { kept: true }).ok, true);
  assert.equal(fill.factVerdict(field, 'No', profile, { kept: true }).ok, false);
  assert.equal(fill.factVerdict(field, 'Yes', { ...profile, eligibility: null }, { kept: true }).missing, true);
});

test('current and future sponsorship stay independent, with three-valued OR', () => {
  const both = 'Will you now or at any time in the future require employment visa sponsorship?';
  for (const now of ['no', 'yes', ''])
    for (const future of ['no', 'yes', '']) {
      assert.equal(plan(both, { now, future }), now === 'yes' || future === 'yes' ? 'Yes' : now && future ? 'No' : undefined);
    }
  assert.equal(plan('Do you require sponsorship today?'), 'No');
  assert.equal(plan('Will you require employment visa sponsorship in the future?'), 'Yes');
  assert.equal(plan('Will you need employer sponsorship in the future?'), 'Yes');
  assert.equal(plan('Are you legally authorized to work in the U.S. without requiring employment visa sponsorship?'), 'Yes');
  assert.equal(plan('目前在美国是否需要公司担保？', {}, ['是', '否']), '否');
  assert.equal(plan('未来是否需要雇主担保？', {}, ['是', '否']), '是');
  assert.equal(
    plan('Do you require sponsorship?', {}, ['I require sponsorship', "I don't require sponsorship"]),
    "I don't require sponsorship"
  );
});

const withoutFuture = [
  'Are you able to work in the United States without visa sponsorship now or in the future?',
  'Can you work in the US without sponsorship now or in the future?',
  'Are you authorized to work in the US without sponsorship in the future?',
];

function checkAnswer(label, profile, expected) {
  const options = ['No', 'Yes'];
  const field = { label, required: true, kind: 'select', type: 'select', options, frame: 0, index: 0 };
  const { fills } = fill.planFill([field], profile);
  const index = expected === 'yes' ? 1 : expected === 'no' ? 0 : -1;
  assert.equal(eligibility.answer(field, profile), expected);
  assert.deepEqual(fills.map(f => f.option), index < 0 ? [] : [index]);
  for (const [i, option] of options.entries()) {
    const verdict = fill.factVerdict(field, option, profile);
    assert.equal(verdict.key, 'authorizedWithoutSponsorship');
    assert.equal(verdict.missing, index < 0);
    assert.equal(verdict.ok, i === index);
    assert.equal(verdict.expected, options[index]);
  }
}

test('working without sponsorship through the future requires both periods to be clear', () => {
  for (const label of withoutFuture) {
    const q = eligibility.question(label);
    assert.deepEqual(q, { key: 'authorizedWithoutSponsorship', meaning: 'withoutFuture', country: 'US' });
    for (const authorized of ['yes', 'no']) for (const now of ['yes', 'no', '']) for (const future of ['yes', 'no', '']) {
      const scope = { country: 'US', authorized, now, future };
      const expected = authorized === 'no' || now === 'yes' || future === 'yes' ? 'no'
        : now === 'no' && future === 'no' ? 'yes' : '';
      assert.equal(eligibility.resolve(q, scope, 'US'), expected);
      checkAnswer(label, { reviewMode: 'smart', scopes: [scope], workAuthorized: 'yes', needsSponsorship: 'no' },
        future ? expected : '');
    }
  }
});

test('basic and unreviewed autofill use the same flat facts for work without future sponsorship', () => {
  for (const label of withoutFuture) for (const workAuthorized of ['yes', 'no', '']) {
    for (const needsSponsorship of ['yes', 'no', '']) {
      const flat = { reviewEnabled: false, workAuthorized, needsSponsorship };
      const expected = workAuthorized === 'no' || needsSponsorship === 'yes' ? 'no'
        : workAuthorized === 'yes' && needsSponsorship === 'no' ? 'yes' : '';
      checkAnswer(label, { ...flat, reviewMode: 'basic', scopes: [] }, expected);
      checkAnswer(label, flat, expected);
    }
  }
});

test('only explicit alternative periods or future sponsorship qualify for the combined rule', () => {
  for (const time of ['now or in future', 'currently or in the future']) {
    const label = 'Can you work in the US without employer sponsorship ' + time + '?';
    assert.equal(eligibility.question(label).meaning, 'withoutFuture');
    checkAnswer(label, { reviewEnabled: false, workAuthorized: 'yes', needsSponsorship: 'no' }, 'yes');
  }
  for (const label of [
    'Can you work in the US without sponsorship now and in the future?',
    'Can you work without sponsorship or will you need it in the future?',
    'Can you work in the US without sponsorship now or in the future unless your visa changes?',
    'Can you work in the US without sponsorship in the future until graduation?',
    'Are you not authorized to work in the US without sponsorship in the future?',
    'Are you unable to work in the US without sponsorship now or in the future?',
    'Can you work in the US without sponsorship later?',
  ]) {
    assert.equal(eligibility.question(label).key, 'eligibilityReview');
    assert.equal(plan(label), undefined);
  }
});

test('scheduled review needs a matching scope and a confirmed future even when flat facts are present', () => {
  const profile = { reviewMode: 'smart', reviewEnabled: false, workAuthorized: 'yes', needsSponsorship: 'no' };
  for (const scopes of [[], [{ ...base, country: 'CA' }], [{ ...base, now: 'yes', future: 'unknown' }]]) {
    checkAnswer(withoutFuture[0], { ...profile, scopes }, '');
  }
  checkAnswer(withoutFuture[0], { ...profile, scopes: [base] }, 'no');
});

test('a condition, ambiguous polarity, unconfirmed scope or missing evidence never becomes a flat yes/no', () => {
  for (const q of [
    'Do you not need sponsorship?',
    'Will you ever not require sponsorship?',
    'I understand this company cannot offer sponsorship',
    'Do you need sponsorship unless you have a permit?',
    'Do you require sponsorship in Canada?',
    'Are you authorized to work in Japan?',
    'Are you authorized to work in the US or Canada?',
    'Can you work indefinitely without sponsorship?',
    'Do you have sponsorship?',
    'Can you work without not needing sponsorship?',
    'Can you work without sponsorship now and in the future?',
    'Will you require sponsorship after your visa expires?',
    'Are you authorized to work in the US and will you require sponsorship?',
    '是否不需要担保？',
  ])
    assert.equal(plan(q), undefined, q);
  const question = 'Can you work without requiring employer sponsorship?';
  assert.equal(plan(question, { authorized: '' }), undefined);
  assert.equal(plan(question, { now: 'yes', authorized: '' }), undefined);
  assert.equal(plan(question, { country: '' }), undefined);
  assert.equal(plan(question, { blocked: true }), undefined);
  assert.equal(plan(question, {}, ['No', 'Yes with sponsorship']), undefined);
  assert.equal(plan('Do you need sponsorship?', {}, ['Yes', 'No', 'No']), undefined);
  assert.equal(plan('Do you require sponsorship?', {}, ['Yes', 'No, I require sponsorship']), undefined);
  assert.equal(
    fill.planFill([{ label: 'Do you require sponsorship?', type: 'radio', kind: 'radio', options: ['Yes', 'No'] }], {
      needsSponsorship: 'no',
    }).fills.length,
    0
  );
});

test('current compensation, place names and month-only inputs stay distinct', () => {
  const fields = [
    { label: 'Current compensation', kind: 'text', type: 'text' },
    { label: 'Desired base salary (USD)', kind: 'text', type: 'text' },
    {
      label: 'Current work location (city, state)',
      kind: 'select',
      type: 'select',
      options: ['Cambridge, UK', 'Cambridge, MD', 'Cambridge, MA'],
    },
    { label: 'Education from (MM)', kind: 'text', type: 'text' },
    { label: 'Education from (YYYY)', kind: 'text', type: 'text' },
  ].map((field, index) => ({ ...field, frame: 0, index }));
  const profile = {
    salary: '89000',
    city: 'Cambridge',
    state: 'MA',
    country: 'United States',
    education: [{ start: '2024-09' }],
  };
  const result = fill.planFill(fields, profile);
  assert.deepEqual(
    result.fills.map(x => [x.index, x.value ?? x.option]),
    [
      [1, '89000'],
      [2, 2],
      [3, '09'],
      [4, '2024'],
    ]
  );
});

test('unqualified legacy fields and ambiguous countries cannot authorize automation', () => {
  for (const text of [
    'Will you require sponsorship in Japan?',
    'Will you require sponsorship in the US or Japan?',
    'Can you work without employer sponsorship if your visa is extended?',
    'Do you need us to sponsor your visa in France?',
    'Will you need sponsorship starting in 2027?',
    'Are you legally allowed to work without visa sponsorship for 3 years?',
    'Do you require sponsorship now but not in the future?',
    'I certify I can work without visa sponsorship',
    'You do not require sponsorship, correct?',
    'Are you authorized to work without sponsorship upon graduation?',
  ]) {
    assert.equal(plan(text), undefined, text);
  }
});

test('an explicit country selects its own scope regardless of edit order. No personal pronoun grants US authority', () => {
  const scopes = [base, { ...base, country: 'CA', authorized: 'no' }];
  const profile = { eligibility: base, scopes };
  const answer = (label, p = profile) =>
    fill.planFill([{ label, required: true, kind: 'select', type: 'select', options: ['Yes', 'No'], frame: 0, index: 0 }], p)
      .fills[0]?.option;
  assert.equal(answer('Are you authorized to work in Canada?'), 1);
  assert.equal(answer('Are you authorized to work in the US?'), 0);
  assert.equal(answer('Do you require sponsorship?'), undefined);
  assert.equal(answer('Do you require sponsorship?', { ...profile, jobCountry: 'US' }), 1);
  assert.equal(answer('Do you need sponsorship from us?'), undefined);
  assert.equal(answer('Are you authorized to work in Canada?', { ...profile, blocked: true }), undefined);
});
