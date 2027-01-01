import assert from 'node:assert/strict';
import { test } from 'node:test';
import { entryLabel, fillSummary, sameEntries, takeResume } from '../src/dayjob/profile-fill.js';

const none = { added: [], completed: [] };
const result = values => ({ ai: true, reason: null, filled: [], education: none, experience: none, kept: [], ...values });

test('a fill says what it filled in, added and completed, and where the resume differs', () => {
  assert.deepEqual(fillSummary(result({ filled: ['email', 'phone'], education: { added: [1], completed: [] }, experience: { added: [2, 3], completed: [1] }, kept: [{}] })),
    ['填了 2 项，新增 1 段教育，新增 2 段工作，补全 1 段经历，已保存；1 处和简历不同', '2 filled in, 1 school added, 2 jobs added, 1 entry completed, saved; 1 differs from your resume']);
  assert.deepEqual(fillSummary(result({})), ['没有可填的新内容', 'Nothing new to fill in']);
  assert.deepEqual(fillSummary(result({ kept: [{}, {}] })), ['2 处和简历不同', '2 differ from your resume']);
  assert.deepEqual(fillSummary(result({ ai: false, reason: 'No key', filled: ['email'] }), text => `<${text}>`),
    ['AI 现在用不了（<No key>），只读了联系方式；填了 1 项，已保存', 'The AI is not available (<No key>), so only contact details were read; 1 filled in, saved']);
});

test('what was left out is counted: not in the resume word for word, or no room for it', () => {
  assert.deepEqual(fillSummary(result({ skipped: [{ key: 'website' }, { list: 'experience', name: 'Example Co', key: 'title' }, { list: 'education', name: 'Example University', full: true }] })),
    ['2 项在简历原文里对不上，没填；1 段放不下，没加', '2 not found word for word in your resume, left out; 1 entry does not fit, left out']);
});

test("the resume's side replaces only the box it is about, and nothing that changed since", () => {
  const jobs = [{ company: 'Example Co', title: 'Intern', end: '', current: true }, { company: 'Sample Ltd', title: 'Analyst', end: '2023-05', current: false }];
  const applicant = { phone: '510-555-0100', experience: jobs };
  assert.deepEqual(takeResume(applicant, { key: 'phone', stored: '510-555-0100', resume: '510-555-0199' }), { phone: '510-555-0199' });
  assert.equal(takeResume(applicant, { key: 'phone', stored: '510-555-0111', resume: '510-555-0199' }), null);
  assert.deepEqual(takeResume(applicant, { list: 'experience', n: 2, key: 'title', stored: 'Analyst', resume: 'Data Analyst' }),
    { experience: [jobs[0], { ...jobs[1], title: 'Data Analyst' }] });
  assert.deepEqual(takeResume(applicant, { list: 'experience', n: 2, key: 'current', stored: false, resume: true }).experience[1], { ...jobs[1], current: true, end: '' });
  assert.deepEqual(takeResume(applicant, { list: 'experience', n: 1, key: 'end', stored: '', resume: '2024-08' }).experience[0], { ...jobs[0], current: false, end: '2024-08' });
  assert.equal(takeResume(applicant, { list: 'experience', n: 3, key: 'title', stored: 'Analyst', resume: 'x' }), null);
  assert.equal(takeResume(applicant, { list: 'experience', n: 1, key: 'title', stored: 'Analyst', resume: 'x' }), null);
  assert.equal(jobs[1].title, 'Analyst', 'what is stored is not touched in place');
});

test('an entry is named by its company, and two lists are the same whatever keys the page gave them', () => {
  assert.equal(entryLabel({ list: 'experience', name: 'Example Co', key: 'title' }, 'Title'), 'Example Co · Title');
  assert.equal(entryLabel({ list: 'experience', n: 2, name: 'Example Co', key: 'title' }, 'Title', { experience: [{ company: 'Example Co', start: '2024-05' }, { company: 'Example Co', start: '2023-05' }] }), 'Example Co 2023-05 · Title');
  assert.equal(entryLabel({ key: 'phone' }, 'Phone'), 'Phone');
  assert.equal(sameEntries([{ a: '1', b: '2', _key: 'entry-1' }], [{ b: '2', a: '1' }]), true);
  assert.equal(sameEntries([{ a: '1' }], [{ a: '2' }]), false);
  assert.equal(sameEntries(undefined, []), true);
});
