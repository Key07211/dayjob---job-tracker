import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import records from '../desktop/form-records.cjs';
import replay from '../desktop/form-replay.cjs';
import autofill from '../desktop/autofill.cjs';
import { anonymise } from '../scripts/anonymise-record.mjs';

// 申请页面记录, PR B: the skeleton as a record keeps it (form-records.cjs skeletonOf), the page built again from it
// (form-replay.cjs), the fixtures (desktop/form-record-fixtures) and the anonymiser that makes them.
const { createRecorder, makeScrub, skeletonOf, inList, lengthStep, CAPS } = records;
const { pageOf, itemOf, spotOf, filler } = replay;
const { keyFor, pickUploader } = autofill;

// Made-up person and posting: none of this is anyone's.
const PROFILE = { firstName: 'Mara', lastName: 'Quillfeather', email: 'mara.q@example.org', phone: '+1 415 555 0142', city: 'Fernhollow' };
const FILES = ['Mara_Quillfeather_CV_2026.pdf'];
const POSTING = { company: 'Bramblecote Analytics Inc.', title: 'Senior Data Wrangler' };
const PLANTED = ['Mara', 'Quillfeather', 'mara.q@example.org', '415 555 0142', 'Fernhollow', 'Bramblecote', 'Senior Data Wrangler', 'tok-9183', 'Prefer not to say',
  'secret-note', 'Hi Mara'];
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-form-replay-'));
const fixtureDir = new URL('../desktop/form-record-fixtures/', import.meta.url);
const fixtures = fs.readdirSync(fixtureDir).filter(name => name.endsWith('.json')).sort().map(name => JSON.parse(fs.readFileSync(new URL(name, fixtureDir), 'utf8')));

// A step as saw() makes it, and a raw skeleton as the page sends it (browser-page.cjs recordSkeleton).
const STEP = {
  n: 1, headings: ['Your application'], elements: [
    { ref: 'r7', kind: 'text', label: 'Full name', labelFrom: 'label element' },
    { ref: 'r9', kind: 'list', label: 'Current city', choices: { count: 3, first: ['Choose…', 'Elsewhere', '«city-1» North'] } },
    { ref: 'r12', kind: 'radio group', label: 'Preferred shift', choices: { count: 2, first: ['Days', 'Nights'] } },
  ],
};
const RAW = {
  path: 'body>main>form',
  tree: { t: 'form', a: { 'data-email': 'mara.q@example.org', class: 'apply', onsubmit: 'steal()', style: 'color:red' }, k: [
    { t: 'h1', k: [{ x: 'Your application' }] },
    { t: 'p', k: [{ x: 'Signed in as mara.q@example.org', w: 2 }, { t: 'a', a: { href: true } }] },
    { t: 'label', a: { for: 'Mara-name' }, k: [{ x: 'Full name' }] },
    { t: 'input', a: { id: 'Mara-name', class: 'Mara-box', 'aria-checked': 'true', value: 'Mara Quillfeather', 'aria-label': 'Full name Mara' }, e: 'r7', over: 'none', box: [1, 2, 3, 4], secret: 'x' },
    { t: 'select', e: 'r9', over: { kind: 'cookie', box: 'o1' }, k: [{ t: 'option', r: 1, k: [{ x: 'Choose…', r: 1 }] }, { t: 'option', r: 1, k: [{ x: 'Fernhollow North', r: 1 }] }] },
    // (A choice's words outside a row: an answer shown again, a length.)
    { t: 'dl', k: [{ t: 'dt', k: [{ x: 'Home city' }] }, { t: 'dd', k: [{ x: 'Fernhollow North' }] }] },
    { t: 'div', a: { role: 'radiogroup', 'aria-activedescendant': 'row-2' }, e: 'r12', k: [{ t: 'div', a: { role: 'radio' }, r: 1, k: [{ x: 'Days', r: 1 }] }, { t: 'div', a: { role: 'radio' }, r: 1, k: [{ x: 'Nights', r: 1 }] }] },
    { t: 'div', k: [{ x: 'secret-note about Bramblecote and a lot more words here' }] },
    { t: 'script', k: [{ x: 'tok-9183' }] },
  ] },
  overlays: [{ id: 'o1', box: [0, 0, 400, 80], tree: { t: 'div', pos: 'fixed', k: [{ x: 'Hi Mara, we use cookies' }, { t: 'button', k: [{ x: 'Accept all', b: 1 }] }] } }],
};

test('a skeleton keeps only words its step lists, the rest as a length in steps, and no state, value or event', () => {
  const { scrub, add } = makeScrub(PROFILE, FILES);
  add('company', POSTING.company);
  const { skeleton, over } = skeletonOf(RAW, STEP, scrub);
  const text = JSON.stringify(skeleton);
  for (const word of PLANTED) assert.ok(!text.toLowerCase().includes(word.toLowerCase()), `${word} is not in the skeleton`);
  for (const gone of ['aria-checked', 'aria-activedescendant', 'value', 'onsubmit', 'style', 'data-email', 'secret', 'script']) assert.ok(!text.includes(`"${gone}"`), `${gone} is dropped`);
  // The label's for and the field's id still point at each other, through the same placeholder.
  const form = skeleton.tree;
  const label = form.k.find(node => node.t === 'label');
  const field = form.k.find(node => node.e === 'e1');
  assert.equal(label.a.for, field.a.id);
  assert.match(field.a.id, /^«name-1»-name$/);
  // Refs in the file are the list's own numbering (e1, e2 …); what lies over each goes to the list (by the step's
  // refs, numbered when the record is written) as a kind only.
  assert.deepEqual(over, { r7: 'none', r9: 'cookie' });
  assert.deepEqual(form.k.find(node => node.e === 'e2').over, { kind: 'cookie', box: 'o1' });
  // Words the list has are kept; an attribute that goes on with an answer keeps the label alone, with no length.
  assert.equal(form.k[0].k[0].x, 'Your application');
  assert.equal(field.a['aria-label'], 'Full name');
  assert.deepEqual(form.k.find(node => node.e === 'e2').k[1].k[0], { x: '«city-1» North' });
  assert.deepEqual(form.k.find(node => node.t === 'dl').k.map(item => item.k[0]), [{ n: 20 }, { n: 20 }]);
  assert.deepEqual(form.k[1].k[0], { n: 40, w: 2 });
  assert.deepEqual(form.k.at(-1).k[0], { n: 60 });
  // A box over the form keeps its buttons' words, not its own.
  assert.deepEqual(skeleton.overlays[0].tree.k, [{ n: 40 }, { t: 'button', k: [{ x: 'Accept all' }] }]);
  // Lengths are steps no finer than 20, at the reader's own limits.
  assert.deepEqual([1, 20, 21, 159, 160, 161, 401].map(lengthStep), [20, 20, 40, 160, 160, 200, 600]);
  assert.ok(inList('Country Select One Required', ['country*', 'country']) && inList('*', []) && !inList('Male', ['gender']));
});

test('the recorder writes a skeleton once a structure, compact, with no posting word, and none for a sign-in page or while off', async () => {
  const dir = temp();
  let on = true;
  const recorder = createRecorder({ dir, enabled: () => on, profile: () => PROFILE, storedFiles: () => FILES, caps: { ...CAPS, writeMs: 5 } });
  const reading = {
    url: 'https://careers.bramblecote.test/apply/1', title: 'Senior Data Wrangler at Bramblecote Analytics', headings: ['Apply to Bramblecote'], posting: POSTING,
    items: [{ ref: 'r1', role: 'textbox', name: 'First name' }, { ref: 'r2', role: 'textbox', name: 'Email', type: 'email' }], facts: {},
  };
  const step = recorder.saw(1, reading, 'claude');
  assert.ok(recorder.wantsSkeleton(1, step));
  const raw = { path: 'body>form', tree: { t: 'form', k: [{ t: 'h1', k: [{ x: 'Apply to Bramblecote' }] }, { t: 'input', e: 'r1' }, { t: 'input', e: 'r2' }] } };
  assert.equal(recorder.skeleton(1, step, raw), 's1');
  // The same page read again is the same step: no second skeleton.
  assert.equal(recorder.saw(1, reading, 'claude'), null);
  // A sign-in page: its step and list, no skeleton.
  const signIn = recorder.saw(2, { ...reading, url: 'https://careers.bramblecote.test/login', items: [...reading.items, { ref: 'r3', role: 'textbox', name: 'Password', type: 'password' }], facts: { r3: { secret: true, password: true } } }, 'claude');
  assert.ok(signIn?.signIn);
  assert.equal(recorder.wantsSkeleton(2, signIn), false);
  await recorder.flush();
  const [folder] = fs.readdirSync(dir).filter(name => fs.existsSync(path.join(dir, name, 'skeleton-1.json')));
  const body = fs.readFileSync(path.join(dir, folder, 'skeleton-1.json'), 'utf8');
  assert.ok(!body.includes('\n'), 'written compact');
  const record = JSON.parse(fs.readFileSync(path.join(dir, folder, 'record.json'), 'utf8'));
  assert.equal(record.steps[0].skeleton, 's1');
  let bytes = '';
  for (const name of fs.readdirSync(dir)) for (const file of fs.readdirSync(path.join(dir, name))) bytes += fs.readFileSync(path.join(dir, name, file), 'utf8');
  for (const word of ['Bramblecote Analytics', 'Senior Data Wrangler']) assert.ok(!bytes.includes(word), `${word} is not written`);
  assert.match(JSON.stringify(record.steps[0]), /«company-\d+»/);
  // Off: no skeleton is taken, nothing is written.
  on = false;
  assert.equal(recorder.wantsSkeleton(1, step), false);
  assert.equal(recorder.skeleton(1, step, raw), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a page built again holds no value, no script and no handler, and keeps the references and the lengths', () => {
  for (const fixture of fixtures) {
    for (const [id, skeleton] of Object.entries(fixture.skeletons)) {
      const html = pageOf(skeleton, { title: 'Replay' });
      assert.ok(!/<script/i.test(html), `${fixture.name} ${id}: no script`);
      assert.ok(!/\son(?!click="")[a-z]+="/i.test(html), `${fixture.name} ${id}: no handler`);
      assert.ok(!/\svalue="(?!lorem)[^"]*"/.test(html.replace(/<input[^>]*type="(submit|button|reset)"[^>]*>/g, '')), `${fixture.name} ${id}: no value but a button's words`);
      for (const [, target] of html.matchAll(/\sfor="([^"]+)"/g)) assert.ok(html.includes(`id="${target}"`), `${fixture.name} ${id}: for="${target}" points at an id`);
    }
  }
  assert.equal(filler(40).length, 40);
  assert.equal(filler(160).length, 160);
});

test('the fixtures: made-up sites only, under 400 KB, and 自动填写 decides on them as it did on the page', () => {
  assert.ok(fixtures.length >= 6);
  const total = fs.readdirSync(fixtureDir).reduce((sum, name) => sum + fs.statSync(new URL(name, fixtureDir)).size, 0);
  assert.ok(total < 400 * 1024, `${total} bytes`);
  let keys = 0;
  let places = 0;
  for (const fixture of fixtures) {
    const text = JSON.stringify(fixture);
    assert.ok(!/127\.0\.0\.1|localhost/.test(text), `${fixture.name}: no stand-in host`);
    assert.match(fixture.record.host, /^site-\d+\.example$/);
    for (const step of fixture.record.steps) {
      for (const element of step.elements || []) {
        // The key 自动填写 gives a field, from what the record keeps of it. (A field of an education or a work entry is
        // told by the part of the form it is in, which 自动填写's own reading gave: not checked here.)
        if (element.key && !/^(edu|work|exp)/.test(element.key)) { keys += 1; assert.equal(keyFor(itemOf(element)), element.key, `${fixture.name} ${element.label}`); }
        // The file a place is taken for, from its words.
        if (element.file?.takenFor && ['upload button', 'drop zone'].includes(element.kind)) {
          places += 1;
          const want = { resume: 'resume', letter: 'coverLetter', transcript: 'transcript' }[element.file.takenFor];
          assert.ok(pickUploader([spotOf(element)], want), `${fixture.name} ${element.kind} “${element.label}” is taken for ${want}`);
        }
      }
    }
  }
  assert.ok(keys >= 20 && places >= 2, `${keys} keys, ${places} places`);
});

test('the anonymiser: hosts and the company go, a Handshake or sign-in record is refused, and so is one where a company word is left', () => {
  const dir = temp();
  const write = (name, record, skeleton) => {
    const folder = path.join(dir, name);
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, 'record.json'), JSON.stringify(record));
    if (skeleton) fs.writeFileSync(path.join(folder, 'skeleton-1.json'), JSON.stringify(skeleton));
    return folder;
  };
  const step = (extra = {}) => ({ n: 1, path: '/en-US/acme/job/«id»', title: 'Apply · Acme', headings: ['Join ACME'], elements: [{ ref: 'e1', kind: 'text', label: 'Why Acme?' }], skeleton: 's1', ...extra });
  const skeleton = { version: 1, path: 'body>form', tree: { t: 'form', a: { class: 'acme-form' }, k: [{ t: 'iframe', frame: 'scheduler.acmehr.test' }, { x: 'Why Acme?' }] } };
  const careers = anonymise(write('careers', { host: 'careers.acme.com', steps: [step()] }, skeleton));
  assert.ok(!careers.refused, careers.why);
  assert.equal(careers.fixture.record.host, 'site-1.example');
  assert.deepEqual(careers.words, ['acme']);
  const text = JSON.stringify(careers.fixture);
  assert.ok(!/acme/i.test(text), text);
  assert.match(text, /Example Co 1/);
  assert.match(text, /site-2\.example/);
  assert.ok(careers.texts.some(([said]) => said === 'Why Example Co 1?'));
  // Every string, not only the words: refs, tags, paths and ids too.
  assert.ok(['e1', 'form', 'site-1.example'].every(word => careers.texts.some(([said]) => said === word)), 'every string the fixture holds is printed');
  // On the boards that put the company in the path, the first segment is the company.
  const board = anonymise(write('board', { host: 'boards.greenhouse.io', steps: [step({ path: '/globex/jobs/«id»', title: 'Globex', headings: [], elements: [] })] }));
  assert.deepEqual(board.words, ['globex']);
  assert.ok(!JSON.stringify(board.fixture).includes('globex'));
  // A word the host does not say: refused, until it is given with --also.
  const hidden = write('hidden', { host: 'jobs.lever.co', steps: [step({ path: '/initech/«id»', title: 'Initech · Initrode Ltd', headings: [], elements: [] })] });
  assert.ok(!anonymise(hidden).refused);
  assert.ok(JSON.stringify(anonymise(hidden).fixture).includes('Initrode'), 'a word nobody named stays: the printed texts are for a person to read');
  assert.ok(!JSON.stringify(anonymise(hidden, { also: ['Initrode'] }).fixture).includes('Initrode'));
  assert.equal(anonymise(write('handshake', { host: 'app.joinhandshake.com', steps: [step()] })).refused, 2);
  assert.equal(anonymise(write('signin', { host: 'careers.acme.com', steps: [step({ signIn: true })] })).refused, 3);
  // The script itself: exit codes and the texts it prints.
  // (A path of this system's own: on Windows a URL's pathname is /D:/….)
  const script = fileURLToPath(new URL('../scripts/anonymise-record.mjs', import.meta.url));
  const out = path.join(dir, 'out.json');
  const run = spawnSync(process.execPath, [script, path.join(dir, 'careers'), out], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stdout, /Why Example Co 1\?/);
  assert.equal(spawnSync(process.execPath, [script, path.join(dir, 'handshake'), out]).status, 2);
  fs.rmSync(dir, { recursive: true, force: true });
});

// The class words a skeleton keeps are those the reader tests for: a class test added to the reader that is neither
// kept nor named as a state word fails here, so a replay never lacks a class the reader goes by.
test('a skeleton keeps the class words the reader tests for, and no other class word', () => {
  const { CLASS_WORDS, CLASS_NAMES, CLASS_STATE } = records;
  const here = path.dirname(fileURLToPath(import.meta.url));
  const tested = new Set();
  for (const file of ['browser-page.cjs', 'autofill.cjs', 'page-overlays.cjs']) {
    const text = fs.readFileSync(path.join(here, '..', 'desktop', file), 'utf8');
    for (const [, word] of text.matchAll(/\[class[*^$~|]?=\s*["']([^"']+)["']/g)) tested.add(word.toLowerCase());
    for (const [, word] of text.matchAll(/["'`]\.([A-Za-z_][\w-]*)["'`]/g)) tested.add(word);
    for (const [, word] of text.matchAll(/classList\.(?:contains|has)\(\s*["']([^"']+)["']/g)) tested.add(word);
    // (A class read some other way, a token of it tested in code, would escape the list above.)
    assert.ok(!/className\??\.(?:includes|startsWith|endsWith|match|split)\(|classList\.(?:contains|has)\(\s*[^"'\s]/.test(text), `${file} tests a class some other way`);
  }
  assert.ok(tested.size >= 20, `the reader's class tests are found (${tested.size})`);
  for (const word of tested) assert.ok(CLASS_WORDS.includes(word) || CLASS_NAMES.includes(word) || CLASS_STATE.includes(word), `the reader tests the class “${word}”: keep it or name it as a state`);
  // What the recorder keeps of a class: those words only, never a state word or a generated one.
  const { skeleton } = skeletonOf({ path: 'body', tree: { t: 'div', k: [
    { t: 'label', a: { class: 'sc-a1 kLmNoP field-label' } },
    { t: 'button', a: { class: '_container_pjyt6_1 _option_y2cw4_33 _active_y2cw4_58' } },
    { t: 'div', a: { class: 'select__option select__option--is-focused highlight-row cc-window' } },
  ] } }, { elements: [] }, text => text);
  assert.deepEqual(skeleton.tree.k.map(node => node.a?.class ?? null), ['field-label', null, 'cc-window']);
});
