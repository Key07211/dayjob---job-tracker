import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import records from '../desktop/form-records.cjs';

const { createRecorder, makeScrub, cleanPath, refusalCode, isForm, wayIn, elementOf, CAPS, REFUSALS } = records;

// Made-up person: none of this is anyone's.
const PROFILE = {
  firstName: 'Mara', lastName: 'Quillfeather', preferredName: 'Mo', email: 'mara.q@example.org', phone: '+1 415 555 0142',
  address: '12 Larkspur Lane', city: 'Fernhollow', state: 'Oregon', postalCode: '97999', linkedin: 'https://www.linkedin.com/in/maraq-demo',
  education: [{ school: 'Northfield Institute', major: 'Applied Statistics' }],
  experience: [{ company: 'Bramblecote Analytics', title: 'Data Wrangler', location: 'Saltmarsh' }],
};
const FILES = ['Mara_Quillfeather_CV_2026.pdf', 'Bramblecote cover letter.docx'];
const PLANTED = ['Mara', 'Quillfeather', 'mara.q@example.org', '415 555 0142', 'Larkspur Lane', 'Fernhollow', '97999', 'maraq-demo',
  'Northfield Institute', 'Applied Statistics', 'Bramblecote', 'Data Wrangler', 'Saltmarsh', 'Mara_Quillfeather_CV_2026', 'cover letter.docx'];

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-form-records-'));
const allBytes = dir => {
  let text = '';
  const walk = folder => { for (const item of fs.readdirSync(folder, { withFileTypes: true })) { const at = path.join(folder, item.name); if (item.isDirectory()) walk(at); else text += `${item.name}\n${fs.readFileSync(at, 'utf8')}\n`; } };
  if (fs.existsSync(dir)) walk(dir);
  return text;
};
const recordsIn = dir => (fs.existsSync(dir) ? fs.readdirSync(dir).map(name => JSON.parse(fs.readFileSync(path.join(dir, name, 'record.json'), 'utf8'))) : []);
const recorder = (dir, { caps = {}, ...extra } = {}) => createRecorder({ dir, profile: () => PROFILE, storedFiles: () => FILES, google: host => host === 'accounts.google.test',
  handshake: host => host === 'handshake.test' || host.endsWith('.handshake.test'), caps: { ...CAPS, writeMs: 5, ...caps }, ...extra });

// A form as browser-page.cjs's snapshot gives it, values and all.
const FORM = {
  url: 'https://jobs.example.test/apply/3f2c9d1e-1b2a-4c3d-9e8f-0123456789ab/step?email=mara.q@example.org#top',
  title: 'Apply: Data Wrangler at Bramblecote Analytics', headings: ['Your details', 'Signed in as mara.q@example.org'],
  items: [
    { ref: 'e1', role: 'textbox', name: 'First name', value: 'Mara', required: true },
    { ref: 'e2', role: 'textbox', name: 'Email', type: 'email', value: 'mara.q@example.org' },
    { ref: 'e3', role: 'select', name: 'Country', value: 'United States', options: ['Select…', 'Canada', 'United States'] },
    { ref: 'e4', role: 'checkbox', name: 'I agree to the terms', checked: true },
    { ref: 'e5', role: 'radio', name: 'Yes', group: 'Are you authorized to work?', checked: true },
    { ref: 'e6', role: 'radio', name: 'No', group: 'Are you authorized to work?' },
    { ref: 'e7', role: 'button', name: 'Upload resume' },
    { ref: 'e8', role: 'button', name: 'Next' },
    { ref: 'e9', role: 'textbox', name: 'Password', type: 'password', value: '(filled)' },
    { ref: 'e10', role: 'combobox', name: 'United States', opens: 'list' },
    { ref: 'e11', role: 'button', name: 'Mara Quillfeather' },
  ],
  facts: { e1: { tag: 'INPUT', labelFrom: 'label element' }, e2: { tag: 'INPUT', labelFrom: 'label element' }, e3: { tag: 'SELECT', labelFrom: 'label element', shadow: 2 },
    e7: { tag: 'BUTTON', upload: true, labelFrom: 'text' }, e9: { tag: 'INPUT', secret: true, password: true }, e10: { tag: 'DIV', labelFrom: 'text', noLabel: true } },
  spots: [{ ref: 'e7', name: 'Upload resume', about: 'Resume Upload resume' }],
  files: [{ ref: null, label: 'Mara_Quillfeather_CV_2026.pdf', accept: '.pdf,.docx', multiple: false, hidden: true }],
};

test('the scrub puts the profile, the files and the shapes of personal facts out of sight', () => {
  const { scrub, add } = makeScrub(PROFILE, FILES);
  const said = scrub('Mara Quillfeather (mara.q@example.org, +1 415 555 0142) studied Applied Statistics at Northfield Institute and works at Bramblecote Analytics in Fernhollow.');
  for (const word of PLANTED.slice(0, 12)) assert.ok(!said.includes(word), `${word} in ${said}`);
  assert.match(said, /«name-1»/);
  assert.match(said, /«email-1»/);
  // Whole words only, and any case: a word that holds a name is left alone.
  assert.equal(scrub('Maraschino cherries'), 'Maraschino cherries');
  assert.match(scrub('MARA'), /«name-\d»/);
  // The same value is the same placeholder within one record.
  assert.equal(scrub('Mara'), scrub('mara'));
  // Shapes: an email, a phone number, a long run of digits, a file's name, whatever the profile says.
  assert.equal(scrub('someone.else@example.net'), '«email-2»');
  assert.match(scrub('Call (212) 555-0199'), /«phone-\d»/);
  assert.match(scrub('Requisition 4815162342'), /«digits-\d»/);
  assert.match(scrub('Uploaded: holiday photo.jpg'), /«file-\d»/);
  // A name heard later (a file given during the visit) joins it.
  add('file', 'Quarterly notes final.pdf');
  assert.ok(!scrub('Quarterly notes final.pdf is attached').includes('Quarterly notes'));
  // Chinese text is searched as it is.
  const zh = makeScrub({ lastName: '王', firstName: '小明', city: '杭州' }, []);
  assert.ok(!zh.scrub('王小明 现居杭州市').includes('小明'));
  assert.ok(!zh.scrub('王小明 现居杭州市').includes('杭州'));
});

test('a path keeps its shape without its query, hash, ids or the profile', () => {
  const { scrub } = makeScrub(PROFILE, []);
  assert.equal(cleanPath('https://x.test/apply/3f2c9d1e-1b2a-4c3d-9e8f-0123456789ab/step?email=a@b.c#top', scrub), '/apply/«id»/step');
  assert.equal(cleanPath('https://x.test/jobs/123456/apply', scrub), '/jobs/«id»/apply');
  assert.equal(cleanPath('https://x.test/a/AbC123dEf456GhI789jKl0/b', scrub), '/a/«id»/b');
  assert.equal(cleanPath('https://x.test/people/mara/profile', scrub), '/people/«name-1»/profile');
  assert.equal(cleanPath('not a link', scrub), '/');
});

test('a refusal is one of a few codes, never its words', () => {
  assert.equal(refusalCode('No option like “Fernhollow”. Options: Canada | Mexico'), 'no option');
  assert.equal(refusalCode('The user declined.'), 'declined');
  assert.equal(refusalCode('e4 is covered by a banner'), 'covered');
  assert.equal(refusalCode('No element e9 on this page any more.'), 'missing');
  assert.equal(refusalCode('Something else went wrong'), 'other');
  for (const code of ['no option', 'declined', 'covered', 'missing', 'other']) assert.ok(REFUSALS.includes(code));
});

test('what is a form, and what is only the way into one', () => {
  // One box alone is no form: a newsletter box under a list of jobs asks for an email.
  assert.equal(isForm({ keyed: 1 }), false);
  assert.equal(isForm({ keyed: 0, fileField: true }), false);
  assert.equal(isForm({ keyed: 2 }), true);
  assert.equal(isForm({ keyed: 1, fileField: true }), true);
  assert.equal(isForm({ keyed: 0, spots: [{ ref: 'e1', name: 'Upload resume', about: 'Resume' }] }), true);
  assert.equal(isForm({ keyed: 0, spots: [{ ref: 'e1', name: 'Upload photo', about: 'Profile photo' }] }), false);
  assert.equal(isForm({ watched: true }), true);
  for (const name of ['Apply', 'Apply now', 'Easy Apply', 'Start your application', '立即申请', '一键投递', '投递简历']) assert.equal(wayIn({ role: 'button', name }), true, name);
  for (const name of ['Apply filters', '申请人登录', 'Applying tips', 'Apply with LinkedIn']) assert.equal(wayIn({ role: 'button', name }), false, name);
  assert.equal(wayIn({ role: 'textbox', name: 'Apply' }), false);
});

test('an element keeps only the facts named for it (a new key never reaches a record)', () => {
  const { scrub } = makeScrub(PROFILE, []);
  const item = { ref: 'e1', role: 'textbox', name: 'First name', value: 'Mara', required: true, brandNewKey: 'PLANTED-NEW-KEY', href: 'https://x.test/?q=PLANTED' };
  const element = elementOf(item, { tag: 'INPUT', labelFrom: 'label element', anotherNewFact: 'PLANTED-FACT' }, { scrub });
  assert.deepEqual(Object.keys(element).sort(), ['filled', 'key', 'kind', 'label', 'labelFrom', 'ref', 'required']);
  assert.equal(element.filled, true);
  assert.ok(!JSON.stringify(element).includes('PLANTED'));
  // A secret field: its kind only.
  assert.deepEqual(elementOf({ ref: 'e2', role: 'textbox', name: 'Password', type: 'password', value: 'hunter2' }, { secret: true }, { scrub }), { ref: 'e2', kind: 'secret' });
  // A single checkbox says nothing of whether it is ticked: that is its answer.
  const box = elementOf({ ref: 'e3', role: 'checkbox', name: 'Subscribe', checked: true }, {}, { scrub });
  assert.equal('filled' in box, false);
  assert.equal(JSON.stringify(box).includes('checked'), false);
  // A list's fixed choices: their count and the first ten. A list of suggestions: the count only.
  const list = elementOf({ ref: 'e4', role: 'select', name: 'Year', value: '2001', options: Array.from({ length: 30 }, (_, at) => String(1990 + at)) }, {}, { scrub });
  assert.equal(list.choices.count, 30);
  assert.equal(list.choices.first.length, 10);
  assert.equal(list.filled, true);
  const suggest = elementOf({ ref: 'e5', role: 'combobox', name: 'City', opens: 'suggestions', value: 'Fernhollow', options: ['Fernhollow', 'Fernhollow Springs'] }, {}, { scrub });
  assert.deepEqual([suggest.kind, suggest.opens, suggest.suggestions, 'choices' in suggest], ['list that opens', 'suggestions', 2, false]);
  // On Handshake a plain button is no element.
  assert.equal(elementOf({ ref: 'e6', role: 'button', name: 'Save' }, {}, { scrub, handshake: true }), null);
  assert.equal(elementOf({ ref: 'e6', role: 'button', name: 'Save' }, {}, { scrub }).kind, 'button');
});

test('a record of a form holds its structure and none of what was planted in it', async () => {
  const dir = temp();
  const rec = recorder(dir);
  const step = rec.saw('tab-1', FORM, 'assistant');
  assert.ok(step);
  rec.did('tab-1', { by: 'assistant', ref: 'e3', did: 'chose a row', ok: false, message: 'No option like “Fernhollow”. Options: Canada | Mexico | Bramblecote' });
  rec.did('tab-1', { by: 'assistant', ref: 'e1', did: 'typed', ok: true });
  rec.did('tab-1', { by: 'autofill', ref: null, did: 'gave a file', file: 'resume', ok: true });
  rec.heard('tab-1', [{ at: Date.now(), what: 'file', kind: 'file', label: '', files: ['Secret plans of Mara.pdf'] }], []);
  await rec.flush();
  const text = allBytes(dir);
  // (A list's own rows are kept: "United States" is one of the country list's. Which one was chosen is not.)
  for (const word of [...PLANTED, 'Canada | Mexico', 'Secret plans', 'hunter2', '(filled)', 'email=', '#top']) assert.ok(!text.includes(word), `${word} is in the record`);
  const [record] = recordsIn(dir);
  assert.equal(record.host, 'jobs.example.test');
  assert.deepEqual(record.source, ['assistant', 'autofill', 'user']);
  const [first] = record.steps;
  assert.equal(first.path, '/apply/«id»/step');
  assert.equal(first.signIn, true);
  // (Refs are written as the list's own numbering, e1 to e11, whatever the page called them: e7 of the page is e6.)
  const kinds = Object.fromEntries(first.elements.map(item => [item.ref, item.kind]));
  assert.deepEqual(kinds, { e1: 'text', e2: 'email', e3: 'list', e4: 'checkbox', e5: 'radio group', e6: 'upload button', e7: 'next', e8: 'secret', e9: 'list that opens', e10: 'button', e11: 'file field' });
  const radio = first.elements.find(item => item.ref === 'e5');
  assert.deepEqual([radio.label, radio.filled, radio.choices.count], ['Are you authorized to work?', true, 2]);
  assert.equal(first.elements.find(item => item.ref === 'e9').label, '');
  assert.equal(first.elements.find(item => item.ref === 'e6').file.takenFor, 'resume');
  assert.equal(first.elements.find(item => item.ref === 'e11').file.hidden, true);
  assert.equal(first.elements.find(item => item.ref === 'e3').shadow, 2);
  // The refusal is a code; the file went to the resume's place.
  assert.deepEqual(first.actions.map(item => [item.by, item.ref, item.did, item.ok ?? null, item.refusal ?? null]),
    [['assistant', 'e3', 'chose a row', false, 'no option'], ['assistant', 'e1', 'typed', true, null], ['autofill', 'e6', 'gave a file', true, null], ['user', null, 'gave a file', null, null]]);
});

// A chip field and a select2 box, as the page reads them with one answer or another: the chips and their "Remove …"
// buttons are drawn for the values held (ofValue), and select2's name is its choice (noLabel, the label beside it).
const ANSWERED = answers => ({
  url: 'https://jobs.example.test/apply/details', title: 'Apply', headings: ['Your details'],
  items: [
    { ref: 'e0', role: 'textbox', name: 'First name', value: 'Mara' },
    { ref: 'e9', role: 'textbox', name: 'Email', type: 'email', value: 'mara.q@example.org' },
    { ref: 'e1', role: 'combobox', name: 'Skills', opens: 'suggestions', value: answers.skills.join(', ') },
    ...answers.skills.flatMap((skill, at) => [{ ref: `c${at}`, role: 'button', name: `Remove ${skill}` }, { ref: `t${at}`, role: 'button', name: skill }]),
    { ref: 'e2', role: 'combobox', name: answers.degree, opens: 'list', value: answers.degree, options: ['Bachelor', 'Master', 'Doctorate'] },
    { ref: 'e3', role: 'combobox', name: answers.degree, opens: 'list', value: answers.degree, options: ['Bachelor', 'Master', 'Doctorate'] },
    { ref: 'e4', role: 'button', name: 'Next' },
  ],
  facts: {
    e0: { tag: 'INPUT', labelFrom: 'label element' }, e9: { tag: 'INPUT', labelFrom: 'label element' },
    e1: { tag: 'INPUT', labelFrom: 'label element' },
    ...Object.fromEntries(answers.skills.flatMap((_, at) => [[`c${at}`, { tag: 'BUTTON', labelFrom: 'aria-label', ofValue: true }], [`t${at}`, { tag: 'SPAN', labelFrom: 'text', ofValue: true }]])),
    e2: { tag: 'SPAN', labelFrom: 'text beside it', noLabel: true, beside: 'Highest degree' },
    e3: { tag: 'SPAN', labelFrom: 'none', noLabel: true },
    e4: { tag: 'BUTTON', labelFrom: 'text' },
  },
});

test('chips and a box named by its choice: the same list whatever the answer, and no answer in it', async () => {
  const lists = [];
  for (const answers of [{ skills: ['Fernhollow Python', 'Saltmarsh SQL'], degree: 'Master' }, { skills: ['Larkspur R'], degree: 'Doctorate' }]) {
    const dir = temp();
    const rec = recorder(dir);
    rec.saw('tab-1', ANSWERED(answers), 'user');
    await rec.flush();
    const [record] = recordsIn(dir);
    const list = record.steps[0].elements.map(({ ref, kind, label, labelFrom }) => ({ ref, kind, label, labelFrom }));
    lists.push(list);
    const text = allBytes(dir);
    for (const word of [...answers.skills, 'Remove']) assert.ok(!text.includes(word), `${word} is in the record`);
  }
  assert.deepEqual(lists[0], lists[1]);
  assert.deepEqual(lists[0].map(item => [item.kind, item.label, item.labelFrom]), [['text', 'First name', 'label element'], ['email', 'Email', 'label element'],
    ['list that opens', 'Skills', 'label element'], ['list that opens', 'Highest degree', 'text beside it'], ['list that opens', '', 'none'], ['next', 'Next', 'text']]);
});

test('the same form read twice is one step; one that changes in place is the next', () => {
  const rec = recorder(temp());
  assert.ok(rec.saw('t', FORM, 'claude'));
  assert.equal(rec.saw('t', FORM, 'claude'), null);
  const next = rec.saw('t', { ...FORM, items: [...FORM.items, { ref: 'e20', role: 'textbox', name: 'Last name' }] }, 'claude');
  assert.equal(next.n, 2);
  assert.equal(next.reached, 'change in place');
  // A page of the same site that is no form, then the way in to one.
  const entry = rec.saw('t2', { url: 'https://jobs.example.test/job/1', items: [{ ref: 'e1', role: 'link', name: 'Jobs' }, { ref: 'e2', role: 'button', name: 'Apply now' }] }, 'user');
  assert.equal(entry.wayInOnly, true);
  assert.deepEqual(entry.elements.map(item => item.kind), ['way in']);
  // A page that is neither: nothing.
  assert.equal(rec.saw('t3', { url: 'https://news.example.test/', items: [{ ref: 'e1', role: 'textbox', name: 'Email', type: 'email' }] }, 'user'), null);
});

test('a step whose skeleton was not taken when first read gets it at the next reading of the same structure', () => {
  const rec = recorder(temp());
  // No password box: a step that gets a skeleton (a sign-in step never does).
  const { e9, ...facts } = FORM.facts;
  const form = { ...FORM, items: FORM.items.filter(item => item.ref !== 'e9'), facts };
  const step = rec.saw('t', form, 'claude');
  assert.ok(step && rec.wantsSkeleton('t', step));
  // The page changed its address in place before the skeleton was read: nothing was taken. The next reading of the
  // same structure gives the step back for its skeleton, and once it has one, it is not given again.
  assert.equal(rec.saw('t', form, 'claude'), step);
  rec.skeleton('t', step, { tree: { t: 'form', c: [] }, path: 'form' });
  assert.ok(step.skeleton);
  assert.equal(rec.saw('t', form, 'claude'), null);
  // A sign-in step is never given back.
  assert.ok(rec.saw('t2', FORM, 'claude'));
  assert.equal(rec.saw('t2', FORM, 'claude'), null);
});

test('Google, payment and card pages are never recorded; Handshake keeps controls and the way in only', async () => {
  const dir = temp();
  const rec = recorder(dir);
  assert.equal(rec.saw('g', { ...FORM, url: 'https://accounts.google.test/signin' }, 'user'), null);
  assert.equal(rec.saw('p', { ...FORM, url: 'https://jobs.example.test/checkout' }, 'user'), null);
  assert.equal(rec.saw('c', { ...FORM, facts: { ...FORM.facts, e2: { card: true } } }, 'user'), null);
  const step = rec.saw('h', { ...FORM, url: 'https://app.handshake.test/jobs/1/apply' }, 'assistant');
  assert.equal('title' in step, false);
  assert.equal('headings' in step, false);
  assert.ok(!step.elements.some(item => item.kind === 'button'));
  await rec.flush();
  assert.equal(recordsIn(dir).length, 1);
});

test('switched off, nothing is read or written', async () => {
  const dir = temp();
  let on = false;
  const rec = recorder(dir, { enabled: () => on });
  assert.equal(rec.saw('t', FORM, 'assistant'), null);
  rec.did('t', { by: 'assistant', ref: 'e1', did: 'typed', ok: true });
  await rec.flush();
  assert.equal(fs.existsSync(dir) && fs.readdirSync(dir).length, 0);
  // Turned off during a visit: what is open is not written either.
  on = true;
  rec.saw('t', FORM, 'assistant');
  on = false;
  rec.stop();
  await rec.flush();
  assert.equal(fs.readdirSync(dir).length, 0);
});

test('what the listeners heard while Dayjob acted is not the user\'s', async () => {
  const dir = temp();
  const rec = recorder(dir);
  rec.saw('t', FORM, 'assistant');
  const now = Date.now();
  const spans = [[now - 5000, now - 4000], [now - 1000, Infinity]];
  rec.heard('t', [
    { at: now - 4500, what: 'typed', kind: 'text', label: 'First name' }, // during an action of Dayjob's
    { at: now - 3800, what: 'pressed', kind: 'button', label: 'Next' }, // within the margin after it
    { at: now - 500, what: 'chose', kind: 'select', label: 'Country' }, // during one still going on
    { at: now - 2000, what: 'typed', kind: 'text', label: 'Email' }, // the user's own
  ], spans);
  await rec.flush();
  const [record] = recordsIn(dir);
  const user = record.steps[0].actions.filter(item => item.by === 'user');
  assert.deepEqual(user.map(item => [item.ref, item.did]), [['e2', 'typed']]);
});

test('the user\'s hand after a refusal of Dayjob\'s on the same element is marked as following it', async () => {
  const dir = temp();
  const rec = recorder(dir);
  rec.saw('t', FORM, 'assistant');
  rec.did('t', { by: 'assistant', ref: 'e3', did: 'chose a row', ok: false, message: 'more than one row matches' });
  rec.heard('t', [{ at: Date.now(), what: 'chose', kind: 'select', label: 'Country' }], []);
  rec.heard('t', [{ at: Date.now(), what: 'chose', kind: 'list', label: '' }], []);
  await rec.flush();
  const [record] = recordsIn(dir);
  const [refused, followed, unknown] = record.steps[0].actions;
  assert.equal(refused.refusal, 'ambiguous');
  assert.deepEqual([followed.by, followed.ref, followed.after], ['user', 'e3', refused.i]);
  assert.deepEqual([unknown.ref, 'after' in unknown], [null, false]);
});

test('records past the caps: steps, elements, size, and the oldest records go', async () => {
  const dir = temp();
  const rec = recorder(dir, { caps: { steps: 2, elements: 3, records: 2 } });
  for (let at = 0; at < 4; at += 1) rec.saw('t', { ...FORM, items: [{ ref: `x${at}`, role: 'textbox', name: `Question ${at}` }, ...FORM.items] }, 'claude');
  rec.end('t', 'left');
  await rec.flush();
  const [record] = recordsIn(dir);
  assert.equal(record.steps.length, 2);
  assert.deepEqual(record.cut, ['steps']);
  assert.equal(record.steps[0].cut, 'elements');
  assert.equal(record.steps[0].elements.length, 3);
  // Three more visits: two records are kept, the newest.
  for (const id of ['a', 'b', 'c']) {
    rec.saw(id, { ...FORM, url: `https://${id}.example.test/apply` }, 'claude');
    rec.end(id, 'closed');
    await rec.flush();
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  const hosts = recordsIn(dir).map(item => item.host).sort();
  assert.deepEqual(hosts, ['b.example.test', 'c.example.test']);
  assert.equal(rec.count(), 2);
  // One record past 1 MB loses its last steps, and says so.
  const big = temp();
  const heavy = recorder(big, { caps: { fileBytes: 9000 } });
  for (let at = 0; at < 6; at += 1) heavy.saw('t', { ...FORM, items: [...FORM.items, ...Array.from({ length: 20 }, (_, n) => ({ ref: `y${at}-${n}`, role: 'textbox', name: `Long question number ${at} ${n}` }))] }, 'claude');
  await heavy.flush();
  const [cut] = recordsIn(big);
  assert.ok(cut.cut.includes('size'));
  assert.ok(Buffer.byteLength(JSON.stringify(cut, null, 1)) <= 9000);
});

test('autofill\'s own reading joins the step, and its fields get refs', async () => {
  const dir = temp();
  const rec = recorder(dir);
  rec.saw('t', FORM, 'claude');
  const refs = rec.scanned('t', { url: FORM.url, fields: [
    { frame: 0, index: 0, kind: 'text', type: 'text', label: 'First name *' },
    { frame: 0, index: 1, kind: 'select', type: 'select', label: 'Country', options: ['Canada', 'United States'] },
    { frame: 1, index: 0, kind: 'text', type: 'tel', label: 'Phone' },
  ] });
  assert.deepEqual(refs, ['e1', 'e3', 'a1.0']);
  await rec.flush();
  // (Written as the next of the list's numbering, and marked as only 自动填写's reading had it.)
  const added = recordsIn(dir)[0].steps[0].elements.at(-1);
  assert.deepEqual([added.ref, added.kind, added.frame, added.key, added.autofillOnly], ['e12', 'tel', 'other site', 'phone', true]);
});

// ---------- after the first review (PR #93) ----------

const zonePage = zone => ({
  url: 'https://jobs.example.test/apply', title: 'Apply', headings: [],
  items: [{ ref: 'e1', role: 'textbox', name: 'First name' }, { ref: 'e2', role: 'textbox', name: 'Email', type: 'email' }],
  facts: { e1: { tag: 'INPUT', labelFrom: 'label element' }, e2: { tag: 'INPUT', labelFrom: 'label element' } },
  drops: [{ label: zone, about: `Resume ${zone}` }], spots: [{ ref: null, name: zone, about: `Resume ${zone}` }],
});

test('a file the user gives never reaches a record, read before or after it is heard', async () => {
  for (const by of ['user', 'assistant']) {
    const dir = temp();
    const rec = recorder(dir);
    rec.saw(1, zonePage('Choose a file or drop it here'), by);
    // The tick (and the read hook) hand the names over before the page is read again.
    rec.given(1, ['Offer from Thistle Bank signed.pdf']);
    rec.saw(1, zonePage('Offer from Thistle Bank signed.pdf Remove'), by);
    rec.heard(1, [{ at: Date.now(), what: 'file', kind: 'file', label: 'Resume', files: ['Offer from Thistle Bank signed.pdf'] }], []);
    await rec.flush();
    assert.ok(!/Thistle|Offer from|Remove/.test(allBytes(dir)), by);
  }
  // A name nobody heard (a file from an earlier visit): its shape makes the whole text one placeholder.
  const dir = temp();
  const rec = recorder(dir);
  rec.saw(2, zonePage('Choose a file or drop it here'), 'user');
  rec.saw(2, zonePage('Offer from Thistle Bank signed.pdf Remove'), 'user');
  await rec.flush();
  const zones = recordsIn(dir)[0].steps.map(step => step.elements.find(item => item.kind === 'drop zone').label);
  assert.deepEqual(zones, ['Choose a file or drop it here', '«file-1»']);
  // Names given before the visit began join its scrub when it does.
  const early = recorder(temp());
  early.given(3, ['Quarterly Lantern review.docx']);
  const step = early.saw(3, zonePage('Quarterly Lantern review.docx'), 'user');
  assert.equal(step.elements.find(item => item.kind === 'drop zone').label, '«file-1»');
});

test('an upload hint that only lists kinds of file is no file name', () => {
  const { scrub } = makeScrub({}, []);
  assert.equal(scrub('Drop or select (.doc / .docx / .pdf)'), 'Drop or select (.doc / .docx / .pdf)');
  assert.equal(scrub('cv.pdf'), '«file-1»');
});

test('single sign-on pages are never recorded', () => {
  const rec = recorder(temp());
  for (const url of ['https://acme.okta.com/login', 'https://login.microsoftonline.com/x', 'https://sso.school.test/apply', 'https://idp.school.test/a',
    'https://jobs.example.test/adfs/ls', 'https://jobs.example.test/saml/login', 'https://jobs.example.test/cas/login', 'https://x.onelogin.com/a', 'https://y.auth0.com/u']) {
    assert.equal(rec.saw(url, { ...FORM, url }, 'user'), null, url);
  }
  assert.ok(rec.saw('ok', { ...FORM, url: 'https://jobs.example.test/apply' }, 'user'));
});

test('a step seen again is the current one; the way in to another application starts a new visit; a step says its host', async () => {
  const dir = temp();
  const rec = recorder(dir);
  rec.saw('t', FORM, 'claude');
  rec.saw('t', { ...FORM, url: 'https://apply.other.test/form', items: [...FORM.items, { ref: 'e30', role: 'textbox', name: 'Middle name' }] }, 'claude');
  // Back to the first page: what is done now is the first step's.
  assert.equal(rec.saw('t', FORM, 'claude'), null);
  rec.did('t', { by: 'claude', ref: 'e1', did: 'typed', ok: true });
  // Then a job's page with its way in: a new visit.
  rec.saw('t', { url: 'https://jobs.example.test/job/2', items: [{ ref: 'e1', role: 'button', name: 'Apply now' }] }, 'claude');
  rec.end('t', 'closed');
  await rec.flush();
  const records = recordsIn(dir).sort((a, b) => b.steps.length - a.steps.length);
  assert.equal(records.length, 2);
  const [form, next] = records;
  assert.deepEqual(form.steps[0].actions.map(item => item.ref), ['e1']);
  assert.equal(form.steps[1].actions.length, 0);
  assert.equal(form.steps[1].host, 'apply.other.test');
  assert.equal('host' in form.steps[0], false);
  assert.equal(form.ended, 'left');
  assert.equal(next.steps[0].wayInOnly, true);
});

test('自动填写 reading a box as another kind finds the same element', async () => {
  const rec = recorder(temp());
  rec.saw('t', { url: 'https://jobs.example.test/apply', items: [
    { ref: 'e1', role: 'combobox', name: 'How Did You Hear About Us?*', opens: 'suggestions' }, { ref: 'e2', role: 'textbox', name: 'City' }, { ref: 'e3', role: 'textbox', name: 'Email', type: 'email' },
  ] }, 'claude');
  const refs = rec.scanned('t', { url: 'https://jobs.example.test/apply', fields: [{ frame: 0, index: 0, kind: 'text', type: 'text', label: 'How Did You Hear About Us?' }, { frame: 0, index: 1, kind: 'combo', type: 'text', label: 'City' }] });
  assert.deepEqual(refs, ['e1', 'e2']);
});

test('refusals that name robots or an Apply button get their own codes', () => {
  assert.equal(refusalCode('e7 (“Website”) is a box the page put there to catch robots: its label says to leave it empty.'), 'trap');
  assert.equal(refusalCode('There is no form on this page to fill in. Open the application form first (often behind an “Apply” button).'), 'missing');
  assert.equal(refusalCode('There is nowhere to attach a file on this page. Open the application form first (often behind an “Apply” button).'), 'missing');
  assert.equal(refusalCode('The page shows a check that you are not a robot.'), 'human check');
  assert.equal(refusalCode('e4 is behind a cookie banner'), 'covered');
});

test('the oldest records go even when only the open ones are left over the cap', async () => {
  const dir = temp();
  const rec = recorder(dir, { caps: { records: 0 } });
  rec.saw('t', FORM, 'claude');
  await rec.flush();
  assert.equal(rec.count(), 1);
});

test('a row is named by its own words in sight: a "Selected" only the chosen row has is no part of the choice', async () => {
  const lists = [];
  for (const chosen of [0, 1]) {
    const dir = temp();
    const rec = recorder(dir);
    const rows = ['Remote', 'Office'].map((words, at) => ({ ref: `p${at}`, role: 'radio', group: 'Where do you want to work?', name: at === chosen ? `${words} Selected` : words, checked: at === chosen }));
    rec.saw('tab-1', { ...ANSWERED({ skills: [], degree: 'Master' }), items: [...ANSWERED({ skills: [], degree: 'Master' }).items, ...rows],
      facts: { ...ANSWERED({ skills: [], degree: 'Master' }).facts, ...Object.fromEntries(rows.map((row, at) => [row.ref, { tag: 'DIV', labelFrom: 'text', ...(at === chosen ? { rowWords: ['Remote', 'Office'][at] } : {}) }])) } }, 'user');
    await rec.flush();
    const [record] = recordsIn(dir);
    lists.push(record.steps[0].elements.find(item => item.kind === 'radio group').choices.first);
    assert.ok(!allBytes(dir).includes('Selected'));
  }
  assert.deepEqual(lists, [['Remote', 'Office'], ['Remote', 'Office']]);
});
