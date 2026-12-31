import test from 'node:test';
import assert from 'node:assert/strict';
import { sameAnswer, keepsWords } from '../desktop/review-values.cjs';
import { factVerdict, optionFor, planFill } from '../desktop/autofill.cjs';

test('reviewed text compares words, numeric values and unambiguous calendar days', () => {
  const equal = [
    ['  TWO   weeks. ', 'two-weeks'],
    ['No, thank you!', 'no thank you'],
    ['Full-time', 'FULLTIME'],
    ['4 weeks', '4weeks'],
    ['2 weeks', '2.00 WEEKS'],
    ['100000', '$100,000'],
    ['100000', '100,000.00 USD'],
    ['USD 100,000', '$100000.00'],
    ['000450.50', '450.5'],
    ['0', '0.00'],
    ['2028-02-29', 'February 29, 2028'],
    ['2027-01-25', '25 Jan 2027'],
    ['01/25/2027', '25/01/2027'],
    ['2027年1月25日', '2027-01-25'],
  ];
  const different = [
    ['100,000', '10,000'],
    ['100,000', '100,000 - 120,000'],
    ['100,000', '100,000+'],
    ['100000', '100,000 EUR'],
    ['100000', '100,000 per month'],
    ['100.01', '10001'],
    ['100', '-100'],
    ['100', '100%'],
    ['9007199254740993', '9007199254740992'],
    ['2 weeks', '2 months'],
    ['Available immediately', 'Not available immediately'],
    ['June 2027', '2027-06-01'],
    ['2027-03-04', '03/04/2027'],
    ['03/04/2027', '04/03/2027'],
    ['2027-02-29', 'March 1, 2027'],
    ['2027-01-25', '2027-01-26'],
    ['100000', ''],
    [true, false],
  ];
  for (const [pairs, expected] of [[equal, true], [different, false]]) for (const [a, b] of pairs) {
    assert.equal(sameAnswer(a, b), expected, JSON.stringify([a, b]));
    assert.equal(sameAnswer(b, a), expected, JSON.stringify([b, a]));
  }
});

test('a completion must preserve all the typed words in order, including repeats', () => {
  assert.ok(keepsWords('San Jose', 'San Jose, CA, USA'));
  assert.ok(keepsWords('Dear team,\nThank you.', 'DEAR TEAM — thank you!'));
  assert.ok(keepsWords('example.org/me', 'https://example.org/me'));
  assert.ok(!keepsWords('San Jose', 'San Joseph'));
  assert.ok(!keepsWords('Dear team', 'Dea'));
  assert.ok(!keepsWords('We can do more', 'We can'));
  assert.ok(!keepsWords('one two', 'two one'));
  assert.ok(!keepsWords('go go', 'go'));
});

for (const mode of ['basic', 'smart']) for (const [key, label, answer, equal, other, rows] of [
  ['salary', 'Desired salary', '100000', '100,000.00 USD', '10,000', ['$60,000 - $90,000', '$90,000 - $120,000']],
  ['startDate', 'When can you start?', '2027-05-18', 'May 18, 2027', 'May 19, 2027', ['Immediately', 'Summer 2027', 'Fall 2027']],
]) {
  const profile = { [key]: answer, reviewMode: mode, reviewEnabled: mode === 'smart' };
  test(mode + ' ' + key + ' distinguishes a missing list row from a conflicting choice', () => {
    const list = { kind: 'select', label, frame: 0, index: 0, options: rows };
    const exact = { ...list, options: [other, ...rows, equal] };
    assert.deepEqual(planFill([list], profile).fills, []);
    assert.equal(planFill([exact], profile).fills[0].option, exact.options.length - 1);
    for (const kept of [false, true]) {
      for (const row of rows)
        assert.deepEqual(factVerdict(list, row, profile, { kept }), { key, ok: false, missing: true });
      for (const value of [answer, equal, other, ...rows])
        assert.deepEqual(factVerdict(exact, value, profile, { kept }),
          { key, ok: value === answer || value === equal, missing: false, expected: equal });
      // Even a unique prefix of the only row is not the full amount or day.
      const prefix = key === 'salary' ? '10000' : '2027-05';
      assert.deepEqual(factVerdict({ ...list, options: [answer] }, prefix, profile, { kept }),
        { key, ok: false, missing: false, expected: answer });
    }
  });
  test(mode + ' ' + key + ' free text requires the profile value before and after a write', () => {
    for (const kept of [false, true]) for (const options of [undefined, []]) {
      const box = { kind: 'text', label: key === 'startDate' ? 'Start date' : label, options };
      for (const value of [equal, other, ...rows])
        assert.deepEqual(factVerdict(box, value, profile, { kept }),
          { key, ok: value === equal, missing: false, expected: answer });
    }
  });
}

test('salary and start date prefer equal rows and allow partial wording only between digit-free answers', () => {
  for (const review of [false, true]) {
    for (const [key, short, long] of [
      ['startDate', 'Immediately', 'Immediately available'],
      ['salary', 'Negotiable', 'Salary negotiable'],
    ]) {
      assert.equal(optionFor(key, short, [long, short], review), 1);
      assert.equal(optionFor(key, short, [long + ' in 2027', long], review), 1);
      assert.equal(optionFor(key, long, [short], review), 0);
      assert.equal(optionFor(key, short + ' 2027', [short], review), -1);
    }
    assert.equal(optionFor('salary', '100000', ['10,000', '100,000 - 120,000'], review), -1);
    assert.equal(optionFor('salary', '10,000', ['100000'], review), -1);
    assert.equal(optionFor('startDate', '2027-05-18', ['2027', '2027-05'], review), -1);
  }
});
