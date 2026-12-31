import test from 'node:test';
import assert from 'node:assert/strict';
import { sameAnswer, keepsWords } from '../desktop/review-values.cjs';
import { factVerdict } from '../desktop/autofill.cjs';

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

test('salary and start date profile checks use the same meaning before and after a write', () => {
  const profile = { salary: '100000', startDate: '2027-01-25', reviewMode: 'smart' };
  for (const kept of [false, true]) for (const [label, good, bad] of [
    ['Desired salary', '100,000.00 USD', '100,000 - 120,000'],
    ['Start date', 'January 25, 2027', 'January 26, 2027'],
  ]) {
    const field = { kind: 'text', label };
    assert.ok(factVerdict(field, good, profile, { kept }).ok);
    assert.ok(!factVerdict(field, bad, profile, { kept }).ok);
  }
});
