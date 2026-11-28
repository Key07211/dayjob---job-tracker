import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { BROWSER_ACTIONS, browserInput } from '../server/validation.mjs';
import { leanReading } from '../server/assistant/page-lean.mjs';

const require = createRequire(import.meta.url);
const { searchTerms } = require('../desktop/search-terms.cjs');
const { pickOption } = require('../desktop/page-pick.cjs');
const { planFill, placeRow, rowFor, searchFor } = require('../desktop/autofill.cjs');
const { PAGE_SOURCE } = require('../desktop/browser-page.cjs');

// Dropdowns drawn as a box to type in that keeps only a row of its list (every choice of a form built on the
// React-Select library is one). They are chosen from, and typed in only to search a list.

test('a list that is searched is looked in for shorter parts of the answer', () => {
  // The whole answer first (by the caller), then what stands before its first comma, bracket or dash, then its most telling word.
  assert.deepEqual(searchTerms('University of California, Berkeley'), ['University of California', 'Berkeley']);
  assert.deepEqual(searchTerms('San Jose, CA'), ['San Jose']);
  assert.deepEqual(searchTerms('Stanford University'), ['Stanford']);
  assert.deepEqual(searchTerms('Massachusetts Institute of Technology (MIT)'), ['Massachusetts Institute of Technology', 'MIT']);
  // Nothing shorter worth a search.
  assert.deepEqual(searchTerms('Master of Science'), []);
  assert.deepEqual(searchTerms('Yes'), []);
  assert.deepEqual(searchTerms(''), []);
});

test('of the rows a search found, the first that starts with the words wins; in a plain list the shortest', () => {
  const places = ['San Francisco, California, United States', 'San Francisco Bay Area, California, United States', 'San Francisco de Macorís, Duarte, Dominican Republic',
    'San Francisco, Córdoba, Argentina', 'Coacalco, Mexico, Mexico'];
  assert.equal(pickOption(places, 'San Francisco', true), 0, 'the site lists its best match first');
  assert.equal(pickOption(places, 'San Francisco'), 3, 'unranked: the shortest');
  // A row that reads just so still wins, and so does the only row that holds every word.
  assert.equal(pickOption(['Berkeley College', 'Berkeley'], 'Berkeley', true), 1);
  assert.equal(pickOption(['Acupuncture and Integrative Medicine College - Berkeley', 'Berkeley College', 'University of California - Berkeley'], 'University of California, Berkeley', true), 2);
});

test('several answers in one call are checked before they reach the browser', () => {
  assert.ok(BROWSER_ACTIONS.includes('answers') && BROWSER_ACTIONS.includes('options'));
  assert.deepEqual(browserInput('answers', { answers: [{ ref: 'e2', value: 'Yuan' }, { ref: 'e5', checked: true }, { ref: 'e7', value: '', checked: null }] }),
    { answers: [{ ref: 'e2', value: 'Yuan' }, { ref: 'e5', checked: true }, { ref: 'e7', value: '' }] });
  assert.throws(() => browserInput('answers', {}), /one to 40/);
  assert.throws(() => browserInput('answers', { answers: [] }), /one to 40/);
  assert.throws(() => browserInput('answers', { answers: Array.from({ length: 41 }, () => ({ ref: 'e1', value: 'x' })) }), /one to 40/);
  assert.throws(() => browserInput('answers', { answers: [{ ref: 'input#first', value: 'x' }] }), /ref of its field/);
  assert.throws(() => browserInput('answers', { answers: [{ ref: 'e2' }] }), /value .* or checked/);
  assert.throws(() => browserInput('answers', { answers: [{ ref: 'e2', value: 7 }] }), /value must be text/);
  assert.throws(() => browserInput('answers', { answers: [{ ref: 'e2', checked: 'yes' }] }), /checked/);
  // Nothing else of an answer is passed on.
  assert.deepEqual(browserInput('answers', { answers: [{ ref: 'e2', value: 'x', script: 'alert(1)' }] }), { answers: [{ ref: 'e2', value: 'x' }] });
  assert.deepEqual(browserInput('options', {}), {});
  assert.deepEqual(browserInput('options', { refs: ['e3', 'e9'] }), { refs: ['e3', 'e9'] });
  assert.throws(() => browserInput('options', { refs: [] }), /one to 30/);
  assert.throws(() => browserInput('options', { refs: ['e3', '#x'] }), /one to 30/);
});

test('a place is the row that agrees with what else is known of it', () => {
  const rows = ['San Jose, Costa Rica', 'San Jose, California, United States', 'San Jose del Monte, Bulacan, Philippines'];
  assert.equal(placeRow(rows, { city: 'San Jose', state: 'CA', country: 'United States' }), 1);
  assert.equal(placeRow(rows, { city: 'San Jose', state: 'California', country: '' }), 1);
  assert.equal(placeRow(rows, { city: 'San Jose', state: '', country: 'USA' }), 1);
  assert.equal(placeRow(rows, { city: 'San Jose', state: '', country: 'Costa Rica' }), 0);
  // Nothing else known: no guess between two San Joses; a single row is taken.
  assert.equal(placeRow(rows, { city: 'San Jose', state: '', country: '' }), -1);
  assert.equal(placeRow(['Berkeley, California, United States'], { city: 'Berkeley', state: '', country: '' }), 0);
  // A state that no row names: none, even when the country fits.
  assert.equal(placeRow(rows, { city: 'San Jose', state: 'TX', country: 'United States' }), -1);
  assert.equal(placeRow(['San Jose, CA'], { city: 'San Jose', state: 'California', country: 'United States' }), 0);
  assert.equal(placeRow(rows, { city: '', state: 'CA', country: '' }), -1);
  // A school is listed the list's own way: the row that holds every word of the answer.
  const schools = ['Acupuncture and Integrative Medicine College - Berkeley', 'Berkeley College', 'University of California - Berkeley'];
  assert.equal(rowFor({ key: 'school', answer: 'University of California, Berkeley' }, schools), 2);
  assert.equal(rowFor({ key: 'school', answer: 'Tsinghua University' }, schools), -1);
  assert.equal(rowFor({ key: 'workAuthorized', answer: 'yes' }, ['Yes', 'No']), 0);
  assert.equal(rowFor({ key: 'eduStart', answer: '08' }, ['January', 'July', 'August']), 2);
  assert.equal(searchFor({ key: 'city', answer: 'San Jose', place: { city: 'San Jose', state: 'CA', country: '' } }), 'San Jose');
  assert.equal(searchFor({ key: 'school', answer: 'Tsinghua University' }), 'Tsinghua University');
});

test('autofill chooses in a box that keeps a row of its list, and types only what is free text', () => {
  let next = 0;
  const field = (label, extra = {}) => ({ index: next++, frame: 0, kind: 'text', type: 'text', label, name: '', id: '', placeholder: '', autocomplete: '', required: false, filled: false, section: '', ...extra });
  const combo = (label, extra = {}) => field(label, { kind: 'combo', ref: `e${next + 100}`, ...extra });
  const profile = { firstName: 'Yuan', lastName: 'Li', email: 'yuan@example.com', phone: '+1 510 555 0100', city: 'San Jose', state: 'CA', country: 'China', workAuthorized: 'yes', needsSponsorship: 'no',
    declineEeo: true, startDate: 'June 2026', education: [{ school: 'University of California, Berkeley', degree: 'Master of Science', major: 'Statistics', start: '2024-08', end: '2026-05' }], experience: [] };
  const fields = [field('First Name'), combo('Country', { section: 'Phone' }), field('Phone'), combo('Location (City)'), combo('School', { section: 'Education' }), combo('Degree', { section: 'Education' }),
    combo('Start date month', { section: 'Education' }), field('Start date year', { type: 'number', section: 'Education' }), combo('Are you currently authorized to work in the United States?'),
    combo('Gender'), combo('Preferred first name'), combo('Do you require sponsorship?', { ref: undefined }), combo('Country of residence', { filled: true })];
  const { fills, used, picks } = planFill(fields, profile);
  const labelOf = item => fields.find(entry => entry.index === item.index).label;
  // Free text goes in as before, also into a box that suggests when its answer is no choice (a name).
  assert.deepEqual(fills.map(item => [labelOf(item), item.value]), [['First Name', 'Yuan'], ['Phone', '+1 510 555 0100'], ['Start date year', '2024'], ['Preferred first name', 'Yuan']]);
  assert.deepEqual(used.map(item => [item.key, item.kind]), [['firstName', 'text'], ['phone', 'text'], ['eduStart', 'text'], ['preferredName', 'combo']]);
  // A choice is handed to the mouse, by the box's ref: the country beside the phone is the number's (+1), the
  // city comes with the state and country that tell it apart, a month as the profile holds it.
  assert.deepEqual(picks.map(item => [item.label, item.key, item.answer]), [['Country', 'country', 'United States'], ['Location (City)', 'city', 'San Jose'],
    ['School', 'school', 'University of California, Berkeley'], ['Degree', 'degree', 'Master of Science'], ['Start date month', 'eduStart', '08'],
    ['Are you currently authorized to work in the United States?', 'workAuthorized', 'yes'], ['Gender', 'eeoGender', 'decline']]);
  assert.deepEqual(picks[1].place, { city: 'San Jose', state: 'CA', country: 'China' });
  assert.ok(picks.every(item => /^e\d+$/.test(item.ref)));
  // One that Dayjob's mouse cannot reach (no ref: a form in a frame from another site) is left for the person,
  // never typed in; one that already shows a choice is left alone.
  assert.ok(![...fills, ...picks].some(item => ['Do you require sponsorship?', 'Country of residence'].includes(labelOf(item))));
  // A phone number without a code, or with one Dayjob has no name for, leaves the country as the profile says.
  const plain = planFill([combo('Country', { section: 'Phone' })], { ...profile, phone: '510 555 0100' }).picks[0];
  assert.equal(plain.answer, 'China');
  assert.equal(planFill([combo('Country', { section: 'Phone' })], { ...profile, phone: '+86 138 0000 0000', country: 'United States' }).picks[0].answer, 'China');
  assert.equal(planFill([combo('Country', { section: 'Phone' })], { ...profile, country: 'Canada' }).picks[0].answer, 'Canada');
  assert.equal(planFill([combo('Country')], profile).picks[0].answer, 'China', 'a country asked elsewhere is where the person lives');
});

test('the page reader tells what such a box holds and leaves its unfolding button out', () => {
  // (The reader itself runs in the desktop smoke test, on a form drawn this way; here: that it carries the parts.)
  for (const part of ['function held(', 'function listToggle(', 'handed()', 'const NOTICE =', 'ranked']) assert.ok(PAGE_SOURCE.includes(part), part);
  assert.doesNotThrow(() => new Function(`return ${PAGE_SOURCE}`));
  // The short reading shows the value a box that suggests holds, as it does for any other field.
  const lean = leanReading({ page: { id: 'tab-1', url: 'https://jobs.example.com/apply', title: 'Apply' }, title: 'Apply', text: 'Apply for this job',
    elements: [{ ref: 'e1', role: 'combobox', name: 'Degree*', value: "Master's Degree", expanded: false, opens: 'suggestions', required: true },
      { ref: 'e2', role: 'combobox', name: 'School*', expanded: false, opens: 'suggestions', required: true }, { ref: 'e3', role: 'textbox', name: 'First Name*', required: true },
      { ref: 'e4', role: 'textbox', name: 'Last Name*', required: true }, { ref: 'e5', role: 'textbox', name: 'Email*', required: true }, { ref: 'e6', role: 'button', name: 'Submit application' }] });
  const lines = lean.elements.split('\n');
  assert.match(lines[0], /^e1 combobox "Degree\*" value="Master's Degree".*suggests-list/);
  assert.ok(!/value=/.test(lines[1]) && /suggests-list/.test(lines[1]));
  assert.match(lean.dropdowns, /2 dropdowns show no options yet \(e1 e2\): browser_options reads them in one call, before you answer \(browser_answers/);
});

test('a degree is its own row of the list, not the first that names its level', () => {
  const { optionFor } = require('../desktop/autofill.cjs');
  const list = ["Associate's Degree", "Bachelor's Degree", 'Doctor of Medicine (M.D.)', 'Doctor of Philosophy (Ph.D.)', "Engineer's Degree", 'High School', 'Juris Doctor (J.D.)',
    'Master of Business Administration (M.B.A.)', "Master's Degree", 'Other'];
  const row = degree => list[optionFor('degree', degree, list)];
  // The special degrees of a level stand before the plain one in such a list: they answer only their own kind.
  for (const degree of ['Master of Science', 'M.S.', 'MEng', 'Master of Design']) assert.equal(row(degree), "Master's Degree", degree);
  for (const degree of ['MBA', 'Master of Business Administration']) assert.equal(row(degree), 'Master of Business Administration (M.B.A.)', degree);
  for (const degree of ['PhD', 'Doctor of Philosophy']) assert.equal(row(degree), 'Doctor of Philosophy (Ph.D.)', degree);
  for (const degree of ['MD', 'Doctor of Medicine']) assert.equal(row(degree), 'Doctor of Medicine (M.D.)', degree);
  assert.equal(row('J.D.'), 'Juris Doctor (J.D.)');
  for (const degree of ['Bachelor of Science', 'BA', 'Bachelor of Laws']) assert.equal(row(degree), "Bachelor's Degree", degree);
  // A list without the special ones, and one that reads just as the profile does.
  assert.equal(optionFor('degree', 'MBA', ['Bachelor', 'Master', 'Doctorate']), 1);
  assert.equal(optionFor('degree', 'Other', list), 9);
});

test('self-identification questions are told by what they ask, and a place or school may stand as words', () => {
  const { keyFor } = require('../desktop/autofill.cjs');
  const asked = label => keyFor({ label, name: '', id: '', placeholder: '', autocomplete: '', type: 'text', kind: 'combo', section: '' });
  // The disability question talks of "major life activities": it is no question about a field of study.
  assert.equal(asked('Do you have a disability, that is, a condition that limits one or more major life activities?'), 'eeoDisability');
  assert.equal(asked('Please identify your racial/ethnic background'), 'eeoRace');
  assert.equal(asked('Are you Hispanic/Latino?'), 'eeoRace');
  assert.equal(asked('Veteran status'), 'eeoVeteran');
  assert.equal(asked('What is your sexual orientation?'), 'eeoGender', 'declined with the other questions of its kind');
  assert.equal(asked('Major'), 'major');
  // What a box that suggests gets when its list has no row for the answer: words, where the answer can stand as
  // words (a place), and nothing where only a row of the list is an answer (yes / no, self-identification).
  const combo = (label, index) => ({ index, frame: 0, kind: 'combo', ref: `e${index}`, type: 'text', label, name: '', id: '', placeholder: '', autocomplete: '', required: false, filled: false, section: '' });
  const profile = { firstName: 'Yuan', email: 'yuan@example.com', city: 'San Jose', state: 'CA', country: 'United States', workAuthorized: 'yes', declineEeo: true };
  const picks = planFill([combo('Where are you based?', 1), combo('Are you authorized to work in the United States?', 2), combo('Gender', 3)], profile).picks;
  assert.deepEqual(picks.map(item => [item.key, item.text, item.kind]), [['location', 'San Jose, CA', 'combo'], ['workAuthorized', undefined, 'combo'], ['eeoGender', undefined, 'combo']]);
});
