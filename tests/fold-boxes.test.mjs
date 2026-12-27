import test from 'node:test';
import assert from 'node:assert/strict';
import { FOLD_REMEMBERS, holdReason, lettersSummary, memorySummary, profileChanged, profileCounts, profileSummary, transcriptsSummary } from '../src/dayjob/fold-rules.js';

// Made-up profile: every value here must stay out of a summary.
const PROFILE = {
  firstName: 'Avery', lastName: 'Quill', email: 'avery.quill@example.com', phone: '555-0100', city: '', salary: 'open',
  coverLetter: 'Dear team, I would love to join.', declineEeo: true,
  education: [{ school: 'Northfield University', degree: 'MS', _key: 'entry-1' }, { school: 'Lakeside College', degree: 'BS', _key: 'entry-2' }],
  experience: [{ company: 'Brightwater Labs', title: 'Analyst', description: 'Built dashboards', _key: 'entry-3' }],
};

test('a folded head says counts in both languages, and something short when there is nothing', () => {
  assert.deepEqual(lettersSummary({ samples: 3, letters: 12 }), ['样本 3 · 已写 12 封', '3 samples · 12 written']);
  assert.deepEqual(lettersSummary({ samples: 1, letters: 0 }), ['样本 1 · 已写 0 封', '1 sample · 0 written']);
  assert.deepEqual(lettersSummary({}), ['还没有', 'None yet']);
  assert.deepEqual(transcriptsSummary(2), ['2 份', '2 files']);
  assert.deepEqual(transcriptsSummary(0), ['还没有', 'None yet']);
  assert.deepEqual(memorySummary(12), ['12 条', '12 notes']);
  assert.deepEqual(memorySummary(1), ['1 条', '1 note']);
  assert.deepEqual(memorySummary(0), ['还没有', 'None yet']);
  assert.deepEqual(profileCounts(PROFILE), { filled: 6, education: 2, experience: 1 }, 'empty boxes and the yes-no switch are not counted');
  assert.deepEqual(profileSummary(PROFILE), ['已填 6 项 · 教育 2 · 工作 1', '6 filled · 2 schools · 1 job']);
  assert.deepEqual(profileSummary({ city: '  ', education: [], experience: [], declineEeo: false }), ['还没填', 'Not filled in yet']);
  assert.deepEqual(profileSummary(undefined), ['还没填', 'Not filled in yet']);
});

test('a summary never holds a value of what is folded', () => {
  const shown = [...profileSummary(PROFILE), ...lettersSummary({ samples: 2, letters: 4 }), ...memorySummary(3), ...transcriptsSummary(1)].join(' | ');
  const values = [];
  const collect = value => {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') Object.entries(value).filter(([key]) => key !== '_key').forEach(([, item]) => collect(item));
    else if (typeof value === 'string' && value.trim()) values.push(value);
  };
  collect(PROFILE);
  for (const value of values) assert.ok(!shown.includes(value), value);
  assert.doesNotMatch(shown, /@|Avery|Quill|Northfield|Brightwater|Dear/);
});

test('the profile is compared with what was stored, leaving out the keys the page gives each school and job', () => {
  const stored = JSON.parse(JSON.stringify(PROFILE));
  for (const list of [stored.education, stored.experience]) for (const entry of list) delete entry._key;
  assert.equal(profileChanged(PROFILE, stored), false, 'only _key differs');
  assert.equal(profileChanged({ ...PROFILE, education: PROFILE.education.map(entry => ({ ...entry, _key: `other-${entry.school}` })) }, stored), false);
  // Key order does not count either.
  assert.equal(profileChanged(Object.fromEntries(Object.entries(PROFILE).reverse()), stored), false);
  assert.equal(profileChanged({ ...PROFILE, phone: '555-0199' }, stored), true, 'a changed box');
  assert.equal(profileChanged({ ...PROFILE, experience: [...PROFILE.experience, { company: '', title: '', _key: 'entry-9' }] }, stored), true, 'an added entry');
  assert.equal(profileChanged({ ...PROFILE, education: PROFILE.education.slice(1) }, stored), true, 'a removed entry');
  assert.equal(profileChanged({ ...PROFILE, experience: [{ ...PROFILE.experience[0], description: 'Built models' }] }, stored), true, 'a changed field inside an entry');
  // After saving, what was stored is the page again.
  const edited = { ...PROFILE, phone: '555-0199' };
  const saved = JSON.parse(JSON.stringify(edited));
  assert.equal(profileChanged(edited, saved), false);
});

test('a box folds only when nothing would be hidden or lost, and folds afresh each time its page opens', () => {
  assert.equal(holdReason({}), null);
  assert.deepEqual(holdReason({ unsaved: true, busy: true, error: true }), ['有未保存的修改', 'Unsaved changes'], 'unsaved changes are named first');
  assert.deepEqual(holdReason({ busy: true }), ['正在进行', 'Still working']);
  assert.deepEqual(holdReason({ error: true }), ['有一条错误提示', 'An error is shown']);
  assert.equal(FOLD_REMEMBERS, false, 'folded every time the page is opened; nothing is stored');
});

test('a box told to fold folds after its animation\'s length even when the window draws no frames, and every pointing opens it', async () => {
  const fs = await import('node:fs');
  const fold = fs.readFileSync(new URL('../src/dayjob/Fold.jsx', import.meta.url), 'utf8');
  // Not from the animation's end alone: a window that is covered or minimised never ends one.
  assert.match(fold, /folding\.current = \{ anim, timer: setTimeout\(fold, length \+ FOLD_SPARE\) \}/);
  assert.match(fold, /const anim = node \? leave\(node, 'fold', fold\) : null;/);
  // Brought into view without waiting for a frame either.
  assert.doesNotMatch(fold, /requestAnimationFrame/);
  // A pointing is a number that changes each time, and the page is not made again for it.
  const main = fs.readFileSync(new URL('../src/main.jsx', import.meta.url), 'utf8');
  assert.match(main, /setFocus\(\{ view: target, id, at: pointings\.current \}\)/);
  assert.match(main, /<SettingsView focus=\{focusFor\('settings'\)\} focusAt=\{focusAt\('settings'\)\}/);
  assert.doesNotMatch(main, /<SettingsView[^>]*\bkey=/, 'even a different target keeps the page and its edits');
});
