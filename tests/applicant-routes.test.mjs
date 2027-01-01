import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../server/app.mjs';
import { DEFAULT_SETTINGS } from '../server/jobs/repository.mjs';
import { EMPTY_EDUCATION, EMPTY_EXPERIENCE } from '../server/jobs/applicant.mjs';

async function start(t, extract) {
  const writes = [];
  const id = DEFAULT_SETTINGS.ai.provider;
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, log() {}, notify() {},
    detectJobspy: async () => ({ available: false }), onSettings: settings => writes.push(settings.applicant),
    providers: { [id]: { id, status: async () => ({ available: true }), ask: async () => ({ value: await extract(), provider: id }) } } });
  t.after(() => app.close());
  const url = await app.listen(0);
  const { csrfToken } = await (await fetch(url + '/api/bootstrap')).json();
  const post = async (name, body = {}) => {
    const response = await fetch(url + '/api/applicant/' + name, { method: 'POST', body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-dayjob-token': csrfToken } });
    return { status: response.status, body: await response.json() };
  };
  app.repo.addResume({ name: 'sample.txt', mime: 'text/plain', size: 1,
    text: 'Jane Doe\nExample College\nExample Co, Editor\nProofread reports.' });
  return { repo: app.repo, post, writes };
}

test('fill reads once at a time, merges into the latest profile, skips a repeat and undoes only the changes', async t => {
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const { repo, post, writes } = await start(t, () => { started.resolve(); return resume.promise; });
  const pending = post('fill');
  await started.promise;
  const school = { ...EMPTY_EDUCATION, school: 'Example College', degree: 'MA' };
  try {
    assert.deepEqual(await post('fill'), { status: 409, body: { error: 'The AI is already reading the resume; wait for it to finish.' } });
    repo.updateSettings({ applicant: { firstName: 'Jo', education: [school] } });
  } finally {
    resume.resolve({ firstName: 'Jane', lastName: 'Doe', salary: '99',
      education: [{ school: 'Example College', degree: 'BA', major: 'Art' }],
      experience: [{ company: 'Example Co', title: 'Editor', summary: 'Proofread reports.' }] });
  }
  const before = { lastName: '', education: [school], experience: [] };
  const after = { lastName: 'Doe', education: [{ ...school, major: 'Art' }],
    experience: [{ ...EMPTY_EXPERIENCE, company: 'Example Co', title: 'Editor', summary: 'Proofread reports.' }] };
  const kept = [{ key: 'firstName', stored: 'Jo', resume: 'Jane' },
    { list: 'education', n: 1, name: 'Example College', key: 'degree', stored: 'MA', resume: 'BA' }];
  assert.deepEqual(await pending, { status: 200, body: { ai: true, reason: '', filled: ['lastName'], kept, before, after,
    education: { added: [], completed: [1] }, experience: { added: [1], completed: [] } } });
  assert.deepEqual(writes, [{ ...DEFAULT_SETTINGS.applicant, firstName: 'Jo', ...after }]);
  const repeat = await post('fill');
  assert.deepEqual(repeat.body, { ai: true, reason: '', filled: [], kept, before: {}, after: {},
    education: { added: [], completed: [] }, experience: { added: [], completed: [] } });
  assert.equal(writes.length, 1);
  repo.updateSettings({ applicant: { city: 'West' } });
  assert.deepEqual(await post('undo', { before, after }), { status: 200, body: { undone: true } });
  assert.deepEqual(repo.getSettings().applicant, { ...DEFAULT_SETTINGS.applicant, firstName: 'Jo', city: 'West', ...before });
  assert.equal(writes.length, 2);
});

test('undo checks whole lists and scalars together and accepts only matching sets of validated applicant keys', async t => {
  const { repo, post, writes } = await start(t, () => ({ experience: [{ company: 'Example Co' }] }));
  const { before, after } = (await post('fill')).body;
  const stale = { status: 409, body: { error: 'This was changed again afterwards, so it cannot be put back automatically.' } };
  repo.updateSettings({ applicant: { experience: [{ ...after.experience[0], summary: 'New' }] } });
  assert.deepEqual(await post('undo', { before, after }), stale);
  assert.equal(repo.getSettings().applicant.firstName, 'Jane');
  repo.updateSettings({ applicant: { ...after, firstName: 'Jo' } });
  assert.deepEqual(await post('undo', { before, after }), stale);
  assert.deepEqual(repo.getSettings().applicant.experience, after.experience);
  for (const body of [{}, { before: { language: 'en' }, after: { language: 'zh' } },
    { before: { salary: '1' }, after: { firstName: 'Jo' } }, { before: { workAuthorized: 'maybe' }, after: { workAuthorized: '' } }]) {
    assert.equal((await post('undo', body)).status, 400);
  }
  assert.equal(writes.length, 1);
});

test('unsubstantiated extracted names, links, titles and grades reject the entire fill', async t => {
  const { post, writes, repo } = await start(t, () => ({ lastName: 'Do', website: 'example.test', city: 'West',
    education: [{ school: 'Example College', gpa: '4.0' }], experience: [{ company: 'Example Co', title: 'Editor in Chief' }] }));
  const { status, body } = await post('fill');
  assert.equal(status, 400);
  for (const field of ['lastName', 'website', 'gpa', 'title']) assert.ok(body.error.includes(field));
  assert.deepEqual(repo.getSettings().applicant, DEFAULT_SETTINGS.applicant);
  assert.deepEqual(writes, []);
});
