import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_APPLICANT, EMPTY_EDUCATION, EMPTY_EXPERIENCE, mergeProfile } from '../server/jobs/applicant.mjs';

test('a fill completes matching entries and reports final numbers after newer entries are inserted', () => {
  const job = Object.freeze({ ...EMPTY_EXPERIENCE, company: 'Example Co', title: 'Analyst', start: '2020', location: 'West' });
  const school = { ...EMPTY_EDUCATION, school: 'Example College', end: '2019' };
  const stored = { ...DEFAULT_APPLICANT, firstName: 'Jane', experience: Object.freeze([job]), education: [school] };
  const newer = { ...EMPTY_EXPERIENCE, company: 'Example Co', title: 'Writer', start: '2022', current: true };
  const result = mergeProfile(stored, {
    firstName: 'Jo', lastName: 'Doe', salary: '1', declineEeo: false,
    education: [{ school: 'Example College', major: 'Art' }],
    experience: [{ company: 'Example Co.', title: 'Analyst', location: 'East', summary: 'Made charts.' }, newer],
  });
  assert.deepEqual(result, {
    filled: ['lastName'], education: { added: [], completed: [1] }, experience: { added: [1], completed: [2] },
    skipped: [], kept: [
      { key: 'firstName', stored: 'Jane', resume: 'Jo' },
      { list: 'experience', n: 2, name: 'Example Co', key: 'company', stored: 'Example Co', resume: 'Example Co.' },
      { list: 'experience', n: 2, name: 'Example Co', key: 'location', stored: 'West', resume: 'East' },
    ],
    before: { lastName: '', education: [school], experience: [job] },
    after: { lastName: 'Doe', education: [{ ...school, major: 'Art' }], experience: [newer, { ...job, summary: 'Made charts.' }] },
  });
});

test('equivalent spellings, blank resume fields and personal decisions make no changes or conflicts', () => {
  const stored = { ...DEFAULT_APPLICANT, firstName: 'Jane', city: 'West Port', github: 'https://www.example.test/jane/',
    website: 'https://example.test/', linkedin: 'www.example.test/in/jane',
    education: [{ ...EMPTY_EDUCATION, school: 'East College', degree: 'MA' }],
    experience: [{ ...EMPTY_EXPERIENCE, company: 'Example Co', title: 'Writer', summary: 'Drafts.\nEdits.', current: true }] };
  const result = mergeProfile(stored, { firstName: ' JANE ', city: 'Westport', github: 'example.test/Jane',
    website: 'www.example.test', linkedin: 'https://example.test/in/jane/', workAuthorized: 'yes', coverLetter: 'Hello',
    education: [{ school: 'East  college', degree: '' }],
    experience: [{ company: 'example co', summary: 'Drafts. Edits.', current: false }] });
  assert.deepEqual(result, { filled: [], kept: [], skipped: [], before: {}, after: {},
    education: { added: [], completed: [] }, experience: { added: [], completed: [] } });
});

test('a fill leaves room for matches even at the list limits and drops identical resume entries', () => {
  const education = Array.from({ length: 6 }, (_, i) => ({ ...EMPTY_EDUCATION, school: 'College ' + i }));
  const experience = Array.from({ length: 9 }, (_, i) => ({ ...EMPTY_EXPERIENCE, company: 'Office ' + i, start: '2020' }));
  const result = mergeProfile({ education, experience }, {
    education: [{ school: 'Other' }, { school: 'College 1 North', major: 'Art' }],
    experience: [{ company: 'Studio', start: '2021', title: 'Editor' }, { company: 'Studio', start: '2021', title: 'Editor' }, { company: 'Other' }],
  });
  assert.deepEqual(result.education, { added: [], completed: [2] });
  assert.deepEqual(result.experience, { added: [1], completed: [] });
  assert.equal(result.after.experience[0].title, 'Editor');
  assert.equal(result.after.experience.length, 10);
  assert.deepEqual(result.skipped, [{ list: 'education', name: 'Other', full: true }, { list: 'experience', name: 'Other', full: true }]);
});

function fillTwice(stored, incoming) {
  const result = mergeProfile(stored, incoming);
  const again = mergeProfile({ ...stored, ...result.after }, incoming);
  assert.deepEqual(again.education.added, []);
  assert.deepEqual(again.experience.added, []);
  assert.deepEqual(again.after, {});
  return result;
}

test('a BS and MS at the same school keep their own majors, including when the MS is already saved', () => {
  const school = 'Example College';
  const bs = { ...EMPTY_EDUCATION, school, degree: 'BS', major: 'Math', end: '2022' };
  const ms = { ...EMPTY_EDUCATION, school, degree: 'MS', major: 'Art', end: '2024' };
  const input = { education: [bs, ms] };
  const empty = fillTwice({}, input);
  assert.deepEqual(empty.education, { added: [1, 2], completed: [] });
  assert.deepEqual(empty.after.education, [ms, bs]);
  const partial = fillTwice({ education: [{ ...EMPTY_EDUCATION, school, degree: 'MS' }] }, input);
  assert.deepEqual(partial.education, { added: [2], completed: [1] });
  assert.deepEqual(partial.after.education, [ms, bs]);
  assert.deepEqual(partial.kept, []);
});

test('degree level breaks ties without dates, while unknown levels give no conflicting evidence', () => {
  const base = { ...EMPTY_EDUCATION, school: 'Example College' };
  for (const [degree, spelling] of [['MS', 'Master of Science'], ['MA', 'MEng'], ['MBA', '硕士'], ['BS', 'B.Sc.'],
    ['BA', 'Bachelor of Arts'], ['学士', '本科'], ['Ph.D.', '博士'], ['Associate of Arts', 'Associate']]) {
    const stored = { education: [{ ...base, degree }] };
    const same = fillTwice(stored, { education: [{ ...base, degree: spelling, major: 'Art' }] });
    assert.deepEqual(same.education, { added: [], completed: [1] });
    const other = degree === 'Ph.D.' ? 'BA' : 'PhD';
    const separate = fillTwice(stored, { education: [{ ...base, degree: other }] });
    assert.deepEqual(separate.education.added, [2], degree);
  }
  const unknown = fillTwice({ education: [{ ...base, degree: 'Certificate' }] }, { education: [{ ...base, degree: 'Diploma' }] });
  assert.deepEqual(unknown.education.added, []);
});

test('two internships with one title stay separate, including when one summer is already saved', () => {
  const job = { ...EMPTY_EXPERIENCE, company: 'Example Co', title: 'Intern' };
  const first = { ...job, start: '2023-06', end: '2023-08', summary: 'Drafted reports.' };
  const second = { ...job, start: '2024-06', end: '2024-08', summary: 'Edited reports.' };
  const input = { experience: [first, second] };
  const empty = fillTwice({}, input);
  assert.deepEqual(empty.experience, { added: [1, 2], completed: [] });
  assert.deepEqual(empty.after.experience, [second, first]);
  const partial = fillTwice({ experience: [{ ...job, start: '2024', end: '2024' }] }, input);
  assert.deepEqual(partial.experience, { added: [2], completed: [1] });
  assert.deepEqual(partial.after.experience, [{ ...second, start: '2024', end: '2024' }, first]);
});

test('the strongest pairs win before earlier weaker matches and ties follow list order', () => {
  const job = { ...EMPTY_EXPERIENCE, company: 'Example Co', title: 'Intern' };
  const saved = { experience: [{ ...job, start: '2024' }, job] };
  const input = { experience: [{ ...job, summary: 'One' }, { ...job, start: '2024-08', summary: 'Two' }] };
  const best = fillTwice(saved, input);
  assert.deepEqual(best.after.experience.map(item => item.summary), ['Two', 'One']);
  const tied = fillTwice({ experience: [job, job] }, { experience: [{ ...job, summary: 'One' }, { ...job, summary: 'Two' }] });
  assert.deepEqual(tied.after.experience.map(item => item.summary), ['One', 'Two']);
});

test('a partial match can take one entry, and a second, different entry gets its own row', () => {
  const job = { ...EMPTY_EXPERIENCE, company: 'Example Co' };
  const input = { experience: [{ ...job, start: '2021' }, { ...job, title: 'Editor' }] };
  const result = fillTwice({ experience: [job] }, input);
  assert.deepEqual(result.experience, { added: [2], completed: [1] });
  assert.deepEqual(result.after.experience, input.experience);
});

test('a year matches a month in that year and offsets a conflicting date at the zero threshold', () => {
  const school = { ...EMPTY_EDUCATION, school: 'Example College', start: '2020', end: '2024-07' };
  const input = { education: [{ school: school.school, start: 'Aug 2020', end: '2024-08', major: 'Art' }] };
  const matched = fillTwice({ education: [school] }, input);
  assert.deepEqual(matched.education, { added: [], completed: [1] });
  assert.deepEqual(matched.after.education, [{ ...school, major: 'Art' }]);
});

test('formatting the same phone number or month differently does not create a conflict', () => {
  const stored = { phone: '(202) 555-0100', education: [{ ...EMPTY_EDUCATION, school: 'Example College', start: '2020-08' }] };
  const result = mergeProfile(stored, { phone: '2025550100', education: [{ school: 'Example College', start: 'Aug 2020' }] });
  assert.deepEqual(result.kept, []);
  assert.deepEqual(result.after, {});
  assert.deepEqual(mergeProfile(stored, { phone: '2025550101' }).kept, [{ key: 'phone', stored: '(202) 555-0100', resume: '2025550101' }]);
});

test('numbered changes address the original entries and only additions move into date order', () => {
  const jobs = ['First', 'Second', 'Third'].map(company => ({ ...EMPTY_EXPERIENCE, company, end: '2022', title: 'Writer' }));
  const edit = mergeProfile({ ...DEFAULT_APPLICANT, experience: jobs }, { declineEeo: false, experience: [
    { n: 1, was: 'First', remove: true }, { company: 'Third', end: '2023' },
    { n: 3, was: 'Third', summary: 'Drafts.' }, { n: 2, was: 'Second', current: true },
  ] }, { from: 'user' });
  assert.deepEqual(edit.experience, { added: [2], completed: [1, 3] });
  assert.deepEqual(edit.after, { declineEeo: false, experience: [
    { ...jobs[1], current: true, end: '' }, { ...EMPTY_EXPERIENCE, company: 'Third', end: '2023' }, { ...jobs[2], summary: 'Drafts.' },
  ] });
  assert.deepEqual(edit.before, { declineEeo: true, experience: jobs });
});

test('a resume never erases an end date to mark a job current without replacement', () => {
  const job = { ...EMPTY_EXPERIENCE, company: 'Example', end: '2025' };
  const input = { firstName: 'Jo', experience: [{ company: 'Example', current: true }] };
  const stored = { firstName: 'Jane', experience: [job] };
  assert.deepEqual(mergeProfile(stored, input).after, {});
  const edit = mergeProfile(stored, input, { replace: true });
  assert.deepEqual(edit.kept, []);
  assert.deepEqual(edit.after, { firstName: 'Jo', experience: [{ ...job, end: '', current: true }] });
});
