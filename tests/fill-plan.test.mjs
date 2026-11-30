import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { z } from 'zod';
import { fixture } from './helpers.mjs';
import { allMatch, checkResult, closest, closeness, compare, exactOption, planProblem, planShape, rankOptions, sameChoice, sameText, tidy } from '../server/assistant/fill-plan.mjs';

// On Windows git may hand the file out with CRLF line ends.
const COUNTRIES = fixture('countries.txt').trim().split(/\r?\n/);

test('tidying takes case, spaces, accents and punctuation away, and keeps Chinese as it is', () => {
  assert.equal(tidy('  Côte d’Ivoire '), 'cote divoire');
  assert.equal(tidy("Bachelor's Degree"), 'bachelors degree');
  assert.equal(tidy('U.S.'), 'u s');
  assert.equal(tidy('Yes,   I am'), 'yes i am');
  assert.equal(tidy('中国（大陆）'), '中国 大陆');
  assert.equal(tidy(null), '');
});

test('the browser tidies an option as the plan check does, so the helper chooses only what the check will call the same', () => {
  // browser.cjs and the page code each carry their own copy (they cannot import this module): the same function.
  const copies = [['desktop/browser.cjs', /const tidyOption = (text => .*);$/m], ['desktop/browser-page.cjs', /const tidy = (text => .*);$/m]].map(([file, pattern]) => {
    const found = pattern.exec(fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'));
    assert.ok(found, file);
    return (0, eval)(found[1]);
  });
  for (const sample of ['  Côte d’Ivoire ', "Bachelor's Degree", 'U.S.', '中国（大陆）', 'Ｕｎｉｔｅｄ　States', 'São Tomé and Príncipe', null, 'Yes, I am']) {
    for (const copy of copies) assert.equal(copy(sample), tidy(sample), String(sample));
  }
});

test('the closest options: a country among 250', () => {
  assert.equal(COUNTRIES.length, 250);
  const top = wanted => closest(COUNTRIES, wanted, 5);
  assert.deepEqual(top('United States').slice(0, 2), ['United States', 'United States Minor Outlying Islands']);
  for (const wanted of ['US', 'USA', 'U.S.', 'united states', 'United States of America']) assert.equal(top(wanted)[0], 'United States', wanted);
  assert.equal(top('UK')[0], 'United Kingdom');
  assert.equal(top('South Korea')[0], 'Korea, Republic of');
  assert.equal(top('North Korea')[0], "Korea, Democratic People's Republic of");
  // "Korea" alone, and "United" alone, are near several: all of them come back, none far ahead.
  assert.deepEqual(top('Korea').slice(0, 2).sort(), ["Korea, Democratic People's Republic of", 'Korea, Republic of']);
  assert.deepEqual(top('United').slice(0, 4).sort(), ['United Arab Emirates', 'United Kingdom', 'United States', 'United States Minor Outlying Islands']);
  const united = rankOptions(COUNTRIES, 'United');
  assert.ok(united[0].score - united[3].score < 50, 'no United country is far ahead of the others');
  // Accents and spelling: the same name.
  assert.equal(top('Cote dIvoire')[0], 'Côte d’Ivoire');
  assert.equal(top('Viet Nam')[0], 'Vietnam');
  // A slip of the keys still finds it, below anything that reads right.
  assert.equal(top('Untied States')[0], 'United States');
  assert.equal(top('中国')[0], 'China');
  // Never more than asked, and nothing for words that come nowhere near.
  assert.equal(rankOptions(COUNTRIES, 'United', { limit: 3 }).length, 3);
  assert.deepEqual(closest(COUNTRIES, 'qqqzzz'), []);
  assert.deepEqual(closest(COUNTRIES, ''), []);
});

test('the closest options: yes and no, and the answers that say neither', () => {
  const yes = ['Yes', 'Yes, I am authorized to work in the US', 'No', 'No, I will need sponsorship'];
  assert.deepEqual(closest(yes, 'Yes'), ['Yes', 'Yes, I am authorized to work in the US']);
  assert.deepEqual(closest(yes, 'Yes, I am authorized').slice(0, 2), ['Yes, I am authorized to work in the US', 'Yes']);
  assert.equal(closest(yes, 'No')[0], 'No');
  const no = ['No', 'None', 'Not applicable', 'I do not wish to answer', 'Yes'];
  assert.equal(closest(no, 'No')[0], 'No');
  assert.equal(closest(no, 'none')[0], 'None');
  assert.equal(closest(no, 'N/A')[0], 'Not applicable');
  assert.equal(closest(no, 'Prefer not to say')[0], 'I do not wish to answer');
  assert.equal(closest(no, 'Decline to self-identify')[0], 'I do not wish to answer');
  assert.ok(!closest(no, 'No').includes('Yes'));
});

test('the closest options: degrees, Chinese options and near-duplicates', () => {
  const degrees = ["Associate's Degree", "Bachelor's Degree", 'Bachelor of Science', 'Bachelor of Arts', 'B.S.', 'Master of Science', "Master's Degree", 'Doctorate', 'High School'];
  assert.deepEqual(closest(degrees, "Bachelor's").slice(0, 3), ["Bachelor's Degree", 'Bachelor of Science', 'Bachelor of Arts']);
  assert.deepEqual(closest(degrees, 'B.S.').slice(0, 2), ['B.S.', 'Bachelor of Science']);
  assert.deepEqual(closest(degrees, 'BS').slice(0, 2), ['B.S.', 'Bachelor of Science']);
  assert.equal(closest(degrees, 'Bachelor of Science')[0], 'Bachelor of Science');
  assert.equal(closest(degrees, 'MS')[0], 'Master of Science');
  assert.equal(closest(degrees, 'PhD')[0], 'Doctorate');
  const chinese = ['本科', '硕士', '博士', '大专', '高中', '中国大陆', '中国香港', '中国台湾'];
  assert.equal(closest(chinese, '本科')[0], '本科');
  assert.equal(closest(chinese, '硕士研究生')[0], '硕士');
  assert.equal(closest(chinese, '香港')[0], '中国香港');
  assert.equal(closest(chinese, '中国').length, 3);
  // Near-duplicates: the one that reads just so comes first, its twin with more words right after it.
  const twins = ['Software Engineer', 'Software Engineer II', 'Senior Software Engineer', 'Software Engineering Manager'];
  assert.deepEqual(closest(twins, 'Software Engineer').slice(0, 2), ['Software Engineer', 'Software Engineer II']);
  assert.ok(closeness('Software Engineer', 'software  engineer') === 1000);
});

test('Dayjob chooses by itself only what is the wanted value after tidying', () => {
  assert.equal(exactOption(COUNTRIES, 'united states'), 'United States');
  assert.equal(exactOption(COUNTRIES, 'Cote d Ivoire'), null, 'a space where the name has none is another name');
  assert.equal(exactOption(COUNTRIES, 'Côte d’Ivoire'), 'Côte d’Ivoire');
  assert.equal(exactOption(COUNTRIES, 'USA'), null, 'the closest is proposed, never taken');
  assert.equal(exactOption(COUNTRIES, 'United'), null);
  assert.equal(exactOption(['Yes', 'Yes, I am'], 'yes.'), 'Yes');
});

test('text is compared loosely where sites reformat it, choices exactly', () => {
  assert.ok(sameText('Mei  Lin', 'mei lin'));
  assert.ok(sameText('80,000', '80000'));
  assert.ok(sameText('(555) 123-4567', '555-123-4567'));
  assert.ok(sameText('555 123 4567', '+1 555 123 4567'), 'a country code in front');
  assert.ok(!sameText('555 123 4567', '555 123 4568'));
  assert.ok(sameText('2027-01-05', '01/05/2027'));
  assert.ok(sameText('2027-01-05', 'January 5, 2027'));
  assert.ok(sameText('2027-01-05', '5 Jan 2027'));
  assert.ok(!sameText('2027-01-05', '2027-01-06'));
  assert.ok(!sameText('2027-01-13', '01/12/2027'));
  assert.ok(!sameText('01/05/2027', '05/01/2027'), 'day and month the other way round, in the same shape');
  assert.ok(sameText('01/05/2027', '1/5/2027'));
  assert.ok(sameText('https://www.linkedin.com/in/example', 'linkedin.com/in/example/'));
  assert.ok(!sameText('Mei Lin', ''));
  assert.ok(!sameText('Data analyst', 'Data analytics'));
  assert.ok(sameChoice('united states', 'United States'));
  assert.ok(!sameChoice('United States', 'United States Minor Outlying Islands'));
  assert.ok(!sameChoice('US', 'United States'), 'a choice is the option as listed');
  assert.ok(!sameChoice('', ''));
});

const plan = {
  fields: [
    { label: 'First name', ref: 'e1', value: 'Mei' },
    { label: 'Phone', ref: 'e2', value: '(555) 123-4567' },
    { label: 'Country', ref: 'e3', value: 'United States' },
    { label: 'I agree to the terms', ref: 'e4', checked: true },
    { label: 'Are you authorized to work here?', value: 'Yes' },
    { label: 'Start date', value: '2027-01-05' },
  ],
  resume: true,
};
const values = (changes = {}) => ({
  fields: [
    { ref: 'e1', label: 'First name *', kind: 'text', value: 'Mei', required: true },
    { ref: 'e2', label: 'Phone', kind: 'text', value: '555-123-4567' },
    { ref: 'e3', label: 'Country', kind: 'choice', value: 'United States', required: true },
    { ref: 'e4', label: 'I agree to the terms', kind: 'check', checked: true, required: true },
    { ref: 'e5', label: 'Yes', kind: 'radio', group: 'Are you authorized to work here?', checked: true },
    { ref: 'e6', label: 'No', kind: 'radio', group: 'Are you authorized to work here?', checked: false },
    { ref: 'e7', label: 'Start date', kind: 'text', value: '01/05/2027' },
    { ref: 'e8', label: 'Middle name', kind: 'text', value: '' },
    { ref: 'e9', label: 'Resume', kind: 'file', files: [], required: true },
    ...(changes.extra || []),
  ].map(field => ({ ...field, ...(changes[field.ref] || {}) })),
  shown: { 'Mei Lin Resume.pdf': changes.shown ?? true },
});
const uploads = { resume: ['Mei Lin Resume.pdf'] };

test('the check: all as planned is one line', () => {
  const outcome = compare(plan, values(), { uploads });
  assert.ok(allMatch(outcome));
  assert.deepEqual(checkResult(outcome), { check: 'all 7 match' });
  assert.equal(planProblem(plan), null);
});

test('the check: only what differs, with the planned and the actual value', () => {
  const outcome = compare(plan, values({ e3: { value: 'United States Minor Outlying Islands' }, e2: { value: '' }, e4: { checked: false }, e5: { checked: false }, e6: { checked: true },
    shown: false, extra: [{ ref: 'e10', label: 'Salary expectation', kind: 'text', value: '', required: true }, { ref: 'e11', label: 'Password', kind: 'secret', required: true }] }), { uploads });
  assert.ok(!allMatch(outcome));
  const result = checkResult(outcome);
  assert.equal(result.check, '2 of 7 match');
  assert.deepEqual(result.differ.map(item => [item.label, item.planned, item.actual, item.why]), [
    ['Phone', '(555) 123-4567', null, 'empty'],
    ['Country', 'United States', 'United States Minor Outlying Islands', 'another option is chosen'],
    ['I agree to the terms', 'checked', 'not checked', 'not as planned'],
    ['Are you authorized to work here?', 'Yes', 'No', 'another option is chosen'],
  ]);
  assert.deepEqual(result.requiredEmpty.map(item => item.label), ['Salary expectation', 'Password']);
  assert.deepEqual(result.uploads, [{ what: 'resume', names: ['Mei Lin Resume.pdf'], why: 'the page does not show the file\'s name' }]);
});

test('the check: a field found by its label when its ref has moved, one that is gone, and a file that never went in', () => {
  const moved = values();
  moved.fields.find(field => field.ref === 'e1').ref = 'e21';
  const outcome = compare({ ...plan, fields: [...plan.fields, { label: 'Cover letter', value: 'Dear team' }] }, moved, { uploads: {} });
  const result = checkResult(outcome);
  assert.deepEqual(result.differ.map(item => [item.label, item.why]), [['Cover letter', 'not on the page']]);
  assert.deepEqual(result.uploads, [{ what: 'resume', names: [], why: 'no file went in' }]);
  assert.ok(!(result.requiredEmpty || []).length, 'the file field itself is the upload\'s to tell');
});

test('the plan: its shape refuses what it may not hold, and an empty plan says so', () => {
  const schema = z.strictObject(planShape);
  assert.ok(schema.safeParse(plan).success);
  assert.ok(!schema.safeParse({ fields: [{ label: 'x', ref: 'twelve', value: 'y' }] }).success);
  assert.ok(!schema.safeParse({ fields: [{ label: 'x', value: 'y', password: 'z' }] }).success);
  assert.ok(!schema.safeParse({ fields: Array.from({ length: 61 }, (_, index) => ({ label: `f${index}`, value: 'v' })) }).success);
  assert.match(planProblem({}), /nothing to fill in/);
  assert.match(planProblem({ fields: [{ label: 'x' }] }), /neither a value nor checked/);
  assert.match(planProblem({ resume: true, next: {} }), /next needs/);
});
