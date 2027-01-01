import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import guard from '../desktop/application-guard.cjs';
import os from 'node:os';
import path from 'node:path';
import autofill from '../desktop/autofill.cjs';
import { createApp } from '../server/app.mjs';
import { contactFromResume, DEFAULT_APPLICANT, migrateApplicant, monthOf, normalizeProfile, PROFILE_SCHEMA } from '../server/jobs/applicant.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { settingsPatch } from '../server/validation.mjs';
import { memoryRepo } from './helpers.mjs';

const { autofillScript, keyFor, optionFor, planFill } = autofill;

test('an upload needs a stable receipt within the original six-second wait', async () => {
  async function run(shown, pendingUntil = 0) {
    let time = 0, finalReads = 0;
    const accepted = await autofill.waitForUpload({
      now: () => time,
      delay: ms => { time += ms; },
      active: () => true,
      net: { heard: true, open: () => time < pendingUntil, last: () => Math.min(time, pendingUntil) },
      receipt: probe => {
        if (!probe) finalReads++;
        return shown(time, probe);
      },
    });
    assert.equal(finalReads, 1);
    return { accepted, time };
  }
  assert.deepEqual(await run(at => at >= 2500), { accepted: true, time: 3000 });
  assert.deepEqual(await run(at => at < 1200, 2500), { accepted: false, time: 6000 });
  assert.deepEqual(await run(at => at >= 2500 && at < 2700), { accepted: false, time: 6000 });
  assert.deepEqual(await run(at => at < 400 || at >= 700), { accepted: true, time: 1200 });
  assert.deepEqual(await run(at => at >= 5800), { accepted: false, time: 6000 });
  assert.equal((await run((at, probe) => probe)).accepted, false, 'the final read can still reject an upload');
});

const PROFILE = { ...DEFAULT_APPLICANT, firstName: 'Jane', lastName: 'Doe', email: 'jane@example.com', phone: '+1 510 555 0100',
  city: 'Pinehaven', state: 'CA', country: 'United States', linkedin: 'https://www.linkedin.com/in/jane', website: 'https://jane.example',
  education: [{ school: 'Example University, Pinehaven', degree: 'Master of Engineering', major: 'Industrial Engineering', start: '2025-08', end: '2026-05', gpa: '3.9/4.0' },
    { school: 'Maplecrest University', degree: 'Bachelor of Science', major: 'Mathematics', start: '2021-09', end: '2025-06', gpa: '' }],
  experience: [{ company: 'Acme', title: 'Data Science Intern', location: 'San Francisco, CA', start: '2025-06', end: '', current: true, summary: 'Built churn models\nShipped a dashboard' },
    { company: 'Beta Labs', title: 'Analyst', location: 'Beijing', start: '2023-01', end: '2024-12', current: false, summary: '' }],
  eligibility: { country: 'US', authorized: 'yes', now: 'no', future: 'no' },
  yearsExperience: '3', workAuthorized: 'yes', needsSponsorship: 'no', willingToRelocate: 'yes', startDate: 'June 2026', heardFrom: 'LinkedIn' };

let next = 0;
const field = (label, extra = {}) => ({ index: next++, frame: 0, kind: 'text', type: 'text', label, name: '', id: '', placeholder: '', autocomplete: '', required: false, filled: false, ...extra });
const choice = (label, options, extra = {}) => field(label, { kind: 'select', type: 'select', options, ...extra });

test('form fields are matched to the application profile by their labels', () => {
  assert.equal(keyFor(field('First Name *')), 'firstName');
  assert.equal(keyFor(field('', { name: 'job_application[last_name]' })), 'lastName');
  assert.equal(keyFor(field('Contact', { autocomplete: 'section-a email' })), 'email');
  assert.equal(keyFor(field('Preferred First Name')), 'preferredName');
  assert.equal(keyFor(field('LinkedIn Profile')), 'linkedin');
  assert.equal(keyFor(field('Are you legally authorized to work in the United States without visa sponsorship?')), 'authorizedWithoutSponsorship');
  assert.equal(keyFor(field('Will you now or in the future require sponsorship for employment visa status (e.g., H-1B)?')), 'needsSponsorship');
  assert.equal(keyFor(field('Emergency contact phone')), null, 'questions about someone else are left alone');
  assert.equal(keyFor(field('Name of referrer')), null);
  assert.equal(keyFor(field("Enter website. This input is for robots only, do not enter if you're human.", { name: 'website' })), null, 'a box that says it is for robots is left empty');
  assert.equal(keyFor(field('Leave this field blank', { name: 'url' })), null);
  assert.equal(keyFor(field('Personal website')), 'website');
  assert.equal(keyFor(field('Referred by')), null);
  assert.equal(keyFor(field('姓名')), 'fullName');
  assert.equal(keyFor(field('Why do you want to work here?')), null);

  assert.equal(optionFor('country', 'USA', ['Select...', 'Canada', 'United States', 'China']), 2);
  assert.equal(optionFor('state', 'CA', ['Arizona', 'California', 'Colorado']), 1);
  assert.equal(optionFor('state', 'California', ['AZ', 'CA', 'CO']), 1);
  assert.equal(optionFor('needsSponsorship', 'no', ['--', 'Yes', 'No']), 2);
  assert.equal(optionFor('yearsExperience', '3', ['Less than 1 year', '1-2 years', '3-5 years', '6+ years']), 2);
  assert.equal(optionFor('yearsExperience', '8', ['0-1', '2-4', '5+']), 2);
  assert.equal(optionFor('degree', 'Master of Engineering', ['High School', "Bachelor's Degree", "Master's Degree", 'PhD']), 2);
  assert.equal(optionFor('graduation', 'May 2026', ['2025', '2026', '2027']), 1);
  assert.equal(optionFor('eeoGender', 'decline', ['Male', 'Female', 'Decline To Self Identify']), 2);
  assert.equal(optionFor('eeoVeteran', 'decline', ['I am a protected veteran', "I don't wish to answer"]), 1);
  assert.equal(optionFor('heardFrom', 'LinkedIn', ['Job board', 'LinkedIn', 'Referral']), 1);
  assert.equal(optionFor('country', 'Narnia', ['United States', 'Canada']), -1);
});

test('the fill plan only answers empty fields it is sure about', () => {
  const fields = [
    field('First Name *', { required: true }), field('Last Name *', { required: true }), field('Email', { type: 'email', required: true }),
    field('Phone', { type: 'tel' }), field('LinkedIn Profile'), field('Website', { filled: true }), field('Resume/CV', { kind: 'file', type: 'file', required: true }),
    choice('Are you legally authorized to work in the United States?', ['Select...', 'Yes', 'No']),
    choice('Will you now or in the future require sponsorship?', ['--', 'Yes', 'No']),
    field('Are you willing to relocate?', { kind: 'radio', type: 'radio', options: ['Yes', 'No'] }),
    field('Do you require sponsorship?'), choice('Country', ['Canada', 'United States']), choice('Gender', ['Male', 'Female', 'Decline To Self Identify']),
    field('Emergency contact phone'), field('Years of experience', { type: 'number' }), field('Expected salary'),
    field('Cover letter', { type: 'text' }), field('Cover letter', { type: 'textarea' }), field('Location (City)'), field('Full legal name'),
    { ...choice('State', ['Arizona', 'California']), frame: 1 },
  ];
  const { fills, used } = planFill(fields, { ...PROFILE, coverLetter: 'Dear team' });
  const byLabel = Object.fromEntries(fills.map(item => [fields.find(entry => entry.index === item.index).label + (item.frame ? ' (frame 1)' : ''), item.value ?? item.option]));
  assert.deepEqual(byLabel, {
    'First Name *': 'Jane', 'Last Name *': 'Doe', Email: 'jane@example.com', Phone: '+1 510 555 0100', 'LinkedIn Profile': 'https://www.linkedin.com/in/jane',
    'Are you legally authorized to work in the United States?': 1, 'Will you now or in the future require sponsorship?': 2, 'Are you willing to relocate?': 0,
    Country: 1, Gender: 2, 'Years of experience': '3', 'Cover letter': 'Dear team', 'Location (City)': 'Pinehaven', 'Full legal name': 'Jane Doe',
    'State (frame 1)': 1,
  });
  assert.equal(fills.find(item => item.frame === 1).index, fields.at(-1).index, 'each fill names the frame its field is in');
  assert.ok(!used.some(item => item.label === 'Do you require sponsorship?'), 'a yes / no answer never goes into a text box');
  assert.ok(!used.some(item => item.key === 'salary'), 'empty profile entries are skipped');
  assert.equal(planFill(fields, { ...PROFILE, declineEeo: false }).fills.some(item => fields.find(entry => entry.index === item.index).label === 'Gender'), false);
  assert.doesNotThrow(() => new Function(autofillScript('dayjobAutofillTest', 'fill', [{ index: 0, value: 'x' }])), 'the page script is valid JavaScript');
});

test('contact details are read from a resume', () => {
  assert.deepEqual(contactFromResume('Jane Doe\nPinehaven, CA · jane.doe@example.com · (510) 555-0100\nlinkedin.com/in/jane-doe · github.com/janedoe\nEducation 2024 - 2026'), {
    email: 'jane.doe@example.com', phone: '(510) 555-0100', linkedin: 'https://linkedin.com/in/jane-doe', github: 'https://github.com/janedoe', firstName: 'Jane', lastName: 'Doe',
  });
  assert.deepEqual(contactFromResume('林小样\n电话 +86 138 0013 8000'), { phone: '+86 138 0013 8000', lastName: '林', firstName: '小样' });
  assert.deepEqual(contactFromResume('RESUME OF A DATA SCIENTIST WITH TEN YEARS\nCall 2024-2026'), {}, 'a heading is not a name and a year range is not a phone');
});

test('a web page finds the posting it belongs to', () => {
  const { repo } = memoryRepo();
  const add = (site, externalId, jobUrl, applyUrl) => repo.upsertPosting(posting({ site, externalId, title: 'Analyst', company: `Acme ${site}`, jobUrl, applyUrl }));
  add('linkedin', '4100000001', 'https://www.linkedin.com/jobs/view/4100000001');
  add('indeed', 'abc123', 'https://www.indeed.com/viewjob?jk=abc123');
  add('company', 'greenhouse:acme:77', 'https://boards.greenhouse.io/acme/jobs/77', 'https://boards.greenhouse.io/acme/jobs/77#app');
  const found = url => repo.findPostingByUrl(url)?.id ?? null;
  assert.equal(found('https://www.linkedin.com/jobs/view/4100000001/?refId=x'), 'li-4100000001');
  assert.equal(found('https://www.linkedin.com/jobs/view/data-analyst-at-acme-4100000001'), 'li-4100000001');
  assert.equal(found('https://www.linkedin.com/jobs/search/?currentJobId=4100000001&keywords=analyst'), 'li-4100000001');
  assert.equal(found('https://www.indeed.com/viewjob?jk=abc123&from=serp'), 'in-abc123');
  assert.equal(found('https://www.indeed.com/viewjob?jk=zzz'), null, 'another Indeed job on the same path');
  assert.equal(found('https://boards.greenhouse.io/acme/jobs/77?gh_src=1#app'), repo.listPostings({ site: 'company' }).items[0].id);
  assert.equal(found('https://boards.greenhouse.io/acme/jobs/7'), null);
  assert.equal(found('not a url'), null);
});

test('the application profile is validated, and pages look up their posting', async () => {
  assert.deepEqual(settingsPatch({ applicant: { firstName: ' Jane ', linkedin: ' jane-doe ', github: 'github.com/jane', workAuthorized: 'yes', declineEeo: false } }).applicant,
    { firstName: 'Jane', linkedin: 'jane-doe', github: 'https://github.com/jane', workAuthorized: 'yes', declineEeo: false }, 'LinkedIn is kept as typed');
  assert.deepEqual(settingsPatch({ applicant: {
    education: [{ school: ' Example University ', degree: 'MEng', start: 'Aug 2025', end: '2026/5', _key: 'entry-1' }, { school: '', degree: '' }],
    experience: [{ company: 'Acme', title: 'Intern', start: '2025-06', end: '2025-09', current: true, summary: 'One\nTwo' }],
  } }).applicant, {
    education: [{ school: 'Example University', degree: 'MEng', major: '', start: '2025-08', end: '2026-05', gpa: '' }],
    experience: [{ company: 'Acme', title: 'Intern', location: '', start: '2025-06', end: '', current: true, summary: 'One\nTwo' }],
  }, 'entries keep their own fields, dates become months, empty entries go and a current job has no end');
  assert.throws(() => settingsPatch({ applicant: { education: [{ school: 'x', end: 'Spring 2026' }] } }), /2024-08 or 2024/);
  assert.throws(() => settingsPatch({ applicant: { experience: Array.from({ length: 11 }, () => ({ company: 'x' })) } }), /up to 10/);
  assert.throws(() => settingsPatch({ applicant: { experience: { company: 'x' } } }), /must be a list/);
  assert.throws(() => settingsPatch({ applicant: { email: 'jane at example' } }), /name@example\.com/);
  assert.throws(() => settingsPatch({ applicant: { website: 'javascript:alert(1)' } }), /web link/);
  assert.throws(() => settingsPatch({ applicant: { github: 'jane doe' } }), /http\(s\) link/);
  assert.throws(() => settingsPatch({ applicant: { needsSponsorship: 'maybe' } }), /yes, no or empty/);
  assert.throws(() => settingsPatch({ applicant: { firstName: 'x'.repeat(81) } }), /80/);

  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')),
    notify: () => {}, log: () => {}, detectJobspy: async () => ({ available: false }) });
  const url = await app.listen(0);
  const { csrfToken, settings } = await (await fetch(`${url}/api/bootstrap`)).json();
  const call = async (pathname, method = 'GET', body) => {
    const response = await fetch(`${url}${pathname}`, { method, body: body && JSON.stringify(body),
      headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-dayjob-token': csrfToken } });
    return { status: response.status, body: await response.json() };
  };
  try {
    assert.deepEqual(settings.applicant, DEFAULT_APPLICANT, 'an empty profile that declines self-identification questions');
    const saved = await call('/api/settings', 'PATCH', { applicant: { firstName: 'Jane', email: 'jane@example.com' } });
    assert.deepEqual([saved.body.applicant.firstName, saved.body.applicant.email, saved.body.applicant.declineEeo], ['Jane', 'jane@example.com', true]);

    const resume = Buffer.from(`Jane Doe\njane@example.com | 510-555-0100\n${'Data scientist. Python, SQL, experimentation, forecasting. '.repeat(12)}`).toString('base64');
    assert.equal((await call('/api/resumes', 'POST', { name: 'cv.txt', mime: 'text/plain', data: resume })).status, 201);
    assert.deepEqual((await call('/api/applicant/from-resume')).body, { email: 'jane@example.com', phone: '510-555-0100', firstName: 'Jane', lastName: 'Doe' });

    const job = (await call('/api/postings', 'POST', { title: 'Data Analyst', company: 'Acme', jobUrl: 'https://jobs.lever.co/acme/1234', status: 'saved' })).body;
    const lookup = page => call(`/api/postings/lookup?url=${encodeURIComponent(page)}`);
    assert.deepEqual((await lookup('https://jobs.lever.co/acme/1234/apply?source=x')).body, { posting: null }, 'the apply page is a different path');
    const known = (await lookup('https://jobs.lever.co/acme/1234?lever-source=LinkedIn')).body.posting;
    assert.deepEqual([known.id, known.title, known.company, known.status, known.application], [job.id, 'Data Analyst', 'Acme', 'saved', null]);
    await call(`/api/postings/${job.id}/apply`, 'POST', {});
    const applied = (await lookup('https://jobs.lever.co/acme/1234')).body.posting;
    assert.equal(applied.application.status, 'applied');
  } finally { await app.close(); }
});

test('schools and jobs fill their own parts of a form, in order', () => {
  const part = (section, label, extra = {}) => field(label, { section, ...extra });
  const months = ['Month', 'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const years = ['Year', '2021', '2022', '2023', '2024', '2025', '2026'];
  const fields = [
    part('My Experience', 'Job Title', { id: 'workExperience-1--jobTitle' }), part('My Experience', 'Company'), part('My Experience', 'Location'),
    part('My Experience', 'I currently work here', { kind: 'checkbox', type: 'checkbox' }),
    part('My Experience', 'From', { placeholder: 'MM/YYYY' }), part('My Experience', 'Role Description', { type: 'textarea' }),
    part('Work Experience 2', 'Job Title'), part('Work Experience 2', 'Company'), part('Work Experience 2', 'I currently work here', { kind: 'checkbox', type: 'checkbox' }),
    part('Work Experience 2', 'From', { placeholder: 'MM/YYYY' }), part('Work Experience 2', 'To', { placeholder: 'MM/YYYY' }),
    part('Education', 'School'), choice('Degree', ['Select', "Bachelor's", "Master's", 'PhD'], { section: 'Education' }), part('Education', 'Discipline'),
    choice('Start Date Month', months, { section: 'Education' }), choice('Start Date Year', years, { section: 'Education' }),
    choice('End Date Month', months, { section: 'Education' }), choice('End Date Year', years, { section: 'Education' }), part('Education', 'GPA'),
    part('Education', 'School', { filled: true }), part('Education', 'Discipline'),
    field('Current company'), field('Graduation date', { type: 'month' }), field('Earliest start date'),
    field('LinkedIn Profile'), field('LinkedIn URL', { type: 'url' }),
  ];
  const { fills } = planFill(fields, { ...PROFILE, linkedin: 'jane-doe', startDate: '' });
  const got = fills.map(item => {
    const asked = fields.find(entry => entry.index === item.index);
    return `${asked.section || '-'} · ${asked.label} = ${item.value ?? (item.check ? 'checked' : asked.options[item.option])}`;
  });
  assert.deepEqual(got, [
    'My Experience · Job Title = Data Science Intern', 'My Experience · Company = Acme', 'My Experience · Location = San Francisco, CA',
    'My Experience · I currently work here = checked', 'My Experience · From = 06/2025', 'My Experience · Role Description = Built churn models\nShipped a dashboard',
    'Work Experience 2 · Job Title = Analyst', 'Work Experience 2 · Company = Beta Labs', 'Work Experience 2 · From = 01/2023', 'Work Experience 2 · To = 12/2024',
    'Education · School = Example University, Pinehaven', "Education · Degree = Master's", 'Education · Discipline = Industrial Engineering',
    'Education · Start Date Month = August', 'Education · Start Date Year = 2025', 'Education · End Date Month = May', 'Education · End Date Year = 2026',
    'Education · GPA = 3.9/4.0', 'Education · Discipline = Mathematics',
    '- · Current company = Acme', '- · Graduation date = 2026-05',
    '- · LinkedIn Profile = https://www.linkedin.com/in/jane-doe', '- · LinkedIn URL = https://www.linkedin.com/in/jane-doe',
  ]);
  const named = planFill([field('LinkedIn'), field('LinkedIn profile URL', { type: 'url' })], { ...PROFILE, linkedin: 'Jane Doe' }).fills;
  assert.deepEqual(named.map(item => item.value), ['Jane Doe'], 'a LinkedIn name goes into a text box but never into a link box');
  assert.equal(keyFor(field('Start date')), 'startDate', 'outside a work or education part, a start date is when one can start');
  assert.equal(keyFor(field('Are you currently employed?', { kind: 'checkbox', type: 'checkbox' })), null);
});

test('the profile is read from the whole resume and old profiles move to lists', async () => {
  assert.deepEqual(['2024-08', '8/2024', 'Aug 2024', 'Sept. 2024', '2024年8月', '2024', 'Spring 2026', ''].map(monthOf), ['2024-08', '2024-08', '2024-08', '2024-09', '2024-08', '2024', null, '']);
  assert.deepEqual(migrateApplicant({ firstName: 'Jane', school: 'EXU', degree: 'MEng', major: 'CSE', graduation: 'Spring 2026', company: 'Acme', title: 'Intern' }), {
    firstName: 'Jane', education: [{ school: 'EXU', degree: 'MEng', major: 'CSE', start: '', end: '2026', gpa: '' }],
    experience: [{ company: 'Acme', title: 'Intern', location: '', start: '', end: '', current: false, summary: '' }],
  });
  assert.ok(PROFILE_SCHEMA.required.includes('experience') && PROFILE_SCHEMA.properties.education.items.additionalProperties === false);
  assert.deepEqual(normalizeProfile({ firstName: ' Jane ', email: 'not an email', yearsExperience: 'about three', linkedin: 'linkedin.com/in/jane',
    education: [{ school: 'Example University', degree: 'MEng', major: 'CSE', start: 'Aug 2025', end: 'May 2026', gpa: '3.9' }, { school: '', degree: 'BS' }],
    experience: [{ company: 'Acme', title: 'Intern', location: 'SF', start: '2025-06', end: 'Present', current: false, summary: '• Built models\n  - Shipped   a dashboard' }] }), {
    firstName: 'Jane', linkedin: 'linkedin.com/in/jane',
    education: [{ school: 'Example University', degree: 'MEng', major: 'CSE', start: '2025-08', end: '2026-05', gpa: '3.9' }],
    experience: [{ company: 'Acme', title: 'Intern', location: 'SF', start: '2025-06', end: '', current: true, summary: 'Built models\nShipped a dashboard' }],
  });

  const asked = [];
  let available = true;
  const reply = { firstName: 'Jane', lastName: 'Doe', preferredName: '', email: '', phone: '', address: '', city: 'Pinehaven', state: 'CA', postalCode: '', country: 'United States',
    linkedin: '', github: '', website: '', yearsExperience: '2',
    education: [{ school: 'Example University', degree: 'Master of Engineering', major: 'CSE', start: '2025-08', end: '2026-05', gpa: '' }],
    experience: [{ company: 'Acme', title: 'Data Analyst', location: '', start: '2023-07', end: '2025-07', current: false, summary: 'Built dashboards' }] };
  const provider = { id: 'claude-cli', status: async () => (available ? { available: true, detail: 'test' } : { available: false, detail: 'Claude Code was not found. Install it and sign in, or set its path under Settings → AI → Accounts & spending.' }),
    ask: async request => { asked.push(request); return { value: reply, provider: 'claude-cli', model: 'claude-opus-5-5' }; } };
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')),
    notify: () => {}, log: () => {}, detectJobspy: async () => ({ available: false }), providers: { 'claude-cli': provider } });
  const url = await app.listen(0);
  const { csrfToken } = await (await fetch(`${url}/api/bootstrap`)).json();
  const fill = async () => {
    const response = await fetch(`${url}/api/applicant/fill`, { method: 'POST', body: '{}', headers: { 'content-type': 'application/json', 'x-dayjob-token': csrfToken } });
    return { status: response.status, body: await response.json() };
  };
  try {
    assert.deepEqual(await fill(), { status: 409, body: { error: 'Upload a resume first.' } });
    app.repo.addResume({ name: 'cv.txt', mime: 'text/plain', size: 1, text: 'Jane Doe\njane@example.com · 510-555-0100\nExample University, MEng CSE 2026\nAcme, Data Analyst 2023–2025' });
    const read = await fill();
    assert.equal(read.status, 200);
    assert.equal(read.body.ai, true);
    assert.deepEqual([read.body.after.email, read.body.after.phone], [PROFILE.email, '510-555-0100'], 'contact details the AI left out still come from the text');
    assert.equal(read.body.after.experience[0].company, reply.experience[0].company);
    assert.deepEqual(app.repo.getSettings().applicant, { ...DEFAULT_APPLICANT, ...read.body.after });
    assert.match(asked[0].prompt, /<resume name="cv.txt">[\s\S]*Acme, Data Analyst/);
    assert.equal(asked[0].schema, PROFILE_SCHEMA);
    available = false;
    app.repo.updateSettings({ applicant: DEFAULT_APPLICANT });
    const basic = await fill();
    assert.deepEqual([basic.body.ai, basic.body.after.firstName, basic.body.education.added], [false, PROFILE.firstName, []]);
    assert.deepEqual(app.repo.getSettings().applicant.education, []);
    assert.match(basic.body.reason, /Claude Code was not found/);

    // A profile saved by 0.11 or earlier opens with its school and job as entries.
    app.repo.saveSettings({ ...app.repo.getSettings(), applicant: { ...DEFAULT_APPLICANT, education: undefined, experience: undefined, school: 'EXU', company: 'Acme', title: 'Analyst' } });
    const { settings } = await (await fetch(`${url}/api/bootstrap`)).json();
    assert.deepEqual([settings.applicant.education.map(item => item.school), settings.applicant.experience.map(item => item.company), 'school' in settings.applicant], [['EXU'], ['Acme'], false]);
  } finally { await app.close(); }
});

test('a phone number goes into the number field alone: not into its extension, its country code or its type', () => {
  for (const label of ['Phone Extension', 'Phone Ext.', 'Country Phone Code*', 'Phone Device Type*', 'Phone type', '电话分机', '区号（电话）']) assert.equal(keyFor(field(label)), null, label);
  assert.equal(keyFor(field('', { name: 'phoneExtension' })), null);
  assert.equal(keyFor(field('Mobile', { autocomplete: 'tel-extension' })), null);
  assert.equal(keyFor(field('Phone Number*')), 'phone');
  assert.equal(keyFor(field('Country')), 'country', 'a country of its own is still the country');
  // Workday's four: the number goes in once, and without the country code the form asks for apart.
  const workday = [choice('Phone Device Type*', ['Select One', 'Mobile', 'Landline']), choice('Country Phone Code*', ['Select One', 'United States of America (+1)']), field('Phone Number*'), field('Phone Extension')];
  const filled = planFill(workday, PROFILE).fills.map(item => [workday.find(entry => entry.index === item.index).label, item.value ?? item.option]);
  assert.deepEqual(filled, [['Phone Number*', '510 555 0100']]);
  const numberIn = phone => planFill([field('Country Phone Code'), field('Phone Number')], { ...PROFILE, phone }).fills[0].value;
  assert.equal(numberIn('+1 (510) 555-0100'), '(510) 555-0100');
  assert.equal(numberIn('+1(510) 555-0100'), '(510) 555-0100');
  assert.equal(numberIn('+15105550100'), '5105550100');
  assert.equal(numberIn('+86 138 0013 8000'), '138 0013 8000');
  assert.equal(numberIn('510-555-0100'), '510-555-0100');
  // With no field for the code, the number stays whole.
  assert.equal(planFill([field('Phone'), field('Phone Extension')], PROFILE).fills[0].value, '+1 510 555 0100');
});

// Exercise the injected listener itself, including the submit event following a click.
function watchPress(innerText, click = true) {
  const listeners = {};
  const document = {
    body: { childNodes: [] }, querySelectorAll: () => [],
    addEventListener(type, fn) { listeners[type] = fn; },
  };
  const context = vm.createContext({ document, location: new URL('https://juniper-kite.example.test/apply'), setTimeout });
  const watch = () => vm.runInContext(autofillScript('testWatch', 'watch'), context);
  const submitter = { innerText, type: 'submit', form: {}, closest: () => submitter };
  watch();
  if (click) listeners.click({ target: submitter });
  listeners.submit({ submitter });
  return watch();
}

test('a way out to the employer\'s site is never a send, whatever its words; a send still is', () => {
  const { isWayOut } = autofill;
  for (const words of ['Apply externally', 'Apply on company site', 'Apply on Company Website', 'Apply on employer website', 'Apply on employer’s website', "Apply on employer's site",
    'Apply at company site', 'View application', 'View your application', 'Continue to Wayout Co', 'Step 2: External Application', '外部申请', '前往申请']) {
    assert.equal(isWayOut(words), true, words);
    const { sentAt, advancedAt } = watchPress(words);
    assert.equal(sentAt || advancedAt, 0, words);
  }
  for (const words of ['Apply', 'Apply now', 'Submit application', 'Submit Application', 'Send application', 'Finish', 'Apply for this job', '提交申请', '申请']) {
    assert.equal(isWayOut(words), false, words);
    assert.ok(watchPress(words).sentAt, words);
  }
});

test('a submit with or without a preceding click is classified by its submitter in the page and guard', () => {
  const page = { fields: [{}], actions: [{ ref: 'submit', submits: true }], browse: [] };
  for (const name of ['Next', 'Save and continue', 'Review', '核对', '继续', 'Submit application']) {
    const sends = name === 'Submit application';
    for (const click of [true, false]) {
      const { sentAt, advancedAt } = watchPress(name, click);
      assert.equal(Boolean(sentAt), sends, name);
      assert.equal(Boolean(advancedAt), !sends, name);
    }
    assert.equal(guard.reviewAction(page, { name, ref: 'submit' }), sends ? 'send' : 'advance', name);
  }
  assert.equal(watchPress('Apply externally', false).sentAt, 0);
});

test('aside buttons leave tracking alone and keep the usual guard rules for native submitters', () => {
  const page = { fields: [{ required: true, value: '' }], browse: [] };
  for (const name of ['Back', 'Save', 'Preview', '返回', '保存', '预览']) {
    for (const click of [true, false]) {
      const { sentAt, advancedAt } = watchPress(name, click);
      assert.equal(sentAt || advancedAt, 0, name);
    }
    for (const submits of [true, false]) {
      const target = { name, ref: 'button' };
      page.actions = [{ ref: target.ref, submits }];
      assert.equal(guard.reviewAction(page, target), submits ? 'send' : undefined, name);
    }
  }
});

test('a separate phoneCountry menu gets the dialing country, the tel field only local digits', () => {
  const prefix = choice('Phone number country', ['Choose', 'United States', 'Canada', 'United Kingdom'], { name: 'phoneCountry' });
  const tel = field('Mobile Number', { id: 'login_view_phone', name: 'phone', type: 'tel', autocomplete: 'tel' });
  const profile = { country:'Canada', phone:'+1 (416) 555-0111' };
  assert.equal(keyFor(prefix),'country');
  assert.deepEqual(planFill([prefix,tel],profile).fills.map(x=>x.value??x.option),[2,'4165550111']);
  assert.deepEqual(planFill([prefix,tel],{country:'Canada',phone:'+442012345678'}).fills.map(x=>x.value??x.option),[3,'2012345678']);
  assert.equal(planFill([prefix,{...tel,frame:1}],profile).fills.at(-1).value,profile.phone);
  assert.equal(planFill([prefix,tel],{country:'Canada',phone:'+999123456'}).fills.length,0);
});

test('the first street line is not repeated in address suffixes, search helpers, or a second address group', () => {
  const profile={ address:'42 Test Street',city:'Toronto',postalCode:'A1A 1A1' };
  const line=field('Street Address', {name:'addressLine1',autocomplete:'address-line1'});
  const shadows=[
    field('Address Line 2'),field('Address 3'),field('Apt or Suite', {name:'address2',autocomplete:'street-address'}),
    field('Street Address',{autocomplete:'address-line2'}),field('Address lookup'),field('Address city',{autocomplete:'address-level2'}),
    field('Street address',{section:'Billing address'}),field('Address',{section:'Mailing address'}),
  ];
  const steps=planFill([line,...shadows],profile);
  assert.deepEqual(steps.used.map(f=>f.key),['address','city']);
  assert.equal(planFill([{...line,filled:true},...shadows],profile).used.some(f=>f.key==='address'),false);
  assert.equal(planFill([field('Address line 2')],profile).fills.length,0);
  assert.equal(planFill([field('Email address')],{email:'case@example.invalid'}).fills.length,1);
});

test('a different major is never picked by substring or by reordered words', () => {
  const rows=['Select One','Industrial Engineering Technology','Industrial and Systems Engineering','Engineering'];
  assert.equal(optionFor('major','Industrial Engineering',rows),-1);
  assert.equal(autofill.rowFor({key:'major',answer:'Computer Science'}, ['Science of Computer Engineering','Computer Science Education']),-1);
  assert.equal(optionFor('major','Engineering',['Engineering Management','Engineering']),1);
  assert.equal(optionFor('major','Computer-Science',['COMPUTER SCIENCE']),0);
  const major=choice('Field of Study',rows,{section:'Education'});
  assert.equal(planFill([major],PROFILE).fills.length,0);
});

test('a name, a portfolio and a country do not answer different application questions', () => {
  for (const label of [
    'Name Pronunciation | How do you pronounce your name?',
    'Legal Name (if different than above)',
    'Other website',
  ]) assert.equal(keyFor(field(label)), null, label);
  assert.equal(keyFor(field('Are you legally authorized to work in the country for which you are applying?')), 'workAuthorized');
  assert.equal(keyFor(field('Full legal name')), 'fullName');
  assert.equal(keyFor(field('Portfolio URL')), 'website');
  assert.equal(keyFor(field('Country of residence')), 'country');
});

test('a neighbouring phone selector never receives an international number with a different prefix', () => {
  const prefix = field('Search', { kind: 'combo', selectedDial: '+86', filled: true });
  const phone = field('Phone number');
  assert.deepEqual(planFill([prefix, phone], { phone: '+1 416 555 0111' }).fills, []);
  assert.equal(planFill([prefix, phone], { phone: '+86 138 0013 8000' }).fills[0].value, '138 0013 8000');
  assert.equal(planFill([prefix, { ...phone, frame: 1 }], { phone: '+1 416 555 0111' }).fills[0].value, '+1 416 555 0111');
});

test('work eligibility cannot be reversed by the employer modifier or the position of Yes', () => {
  const profile = { workAuthorized: 'yes', needsSponsorship: 'no',
    eligibility: { country: 'US', authorized: 'yes', now: 'no', future: 'no' } };
  const cases = [
    ['Do you require visa sponsorship?', 'No'],
    ['Are you authorized to work in the US without visa sponsorship?', 'Yes'],
    ['Are you authorized to work in the US without employer sponsorship?', 'Yes'],
    ['Can you work in the US without requiring employer sponsorship?', 'Yes'],
    ['Will you now or in the future require sponsorship?', 'No'],
  ];
  for (const kind of ['select', 'radio']) for (const options of [['Yes','No'], ['No','Yes']]) {
    const answers = cases.map(([label, expected]) => {
      const question = choice(label, options, { kind, required: true });
      const answer = autofill.planFill([question], profile).fills[0];
      return [options[answer?.option], autofill.factVerdict(question, expected, profile)?.ok,
        autofill.factVerdict(question, expected === 'Yes' ? 'No' : 'Yes', profile)?.ok];
    });
    assert.deepEqual(answers, cases.map(([, answer]) => [answer, true, false]));
  }
});
