import test from 'node:test';
import assert from 'node:assert/strict';
import { createTools } from '../server/assistant/tools.mjs';
import { createFacts } from '../server/profile/facts.mjs';
import { EMPTY_EDUCATION, EMPTY_EXPERIENCE } from '../server/jobs/applicant.mjs';
import { memoryRepo } from './helpers.mjs';

function setup(t, strict = false) {
  const { repo, db } = memoryRepo();
  const facts = createFacts({ repo, db, reviewEnabled: () => strict });
  t.after(() => { facts.close(); db.close(); });
  const writes = [];
  const browser = { run: async action => action === 'tabs' ? { tabs: [] }
    : { text: 'Sample page', elements: [], page: { id: 'tab-1', title: 'Example' } } };
  const tools = createTools({ repo: { ...repo, updateSettings: facts.saveSettings }, browser, onSettings: settings => writes.push(settings.applicant) });
  const update = (input, context = {}) => tools.run('update_profile', input, context);
  const profile = () => repo.getSettings().applicant;
  return { tools, repo, facts, writes, profile, update };
}

test('numbering the profile leaves the source snapshot unchanged and preserves original numbers for focused reads', async () => {
  const profile = Object.freeze({ education: [], experience: [{ company: 'First' }, { company: 'Second' }] });
  const tools = createTools({ repo: { facts: {
    forAssistant: () => ({ profile, profileRevision: 1 }), current: () => ({ revision: 1 }),
    suggest: async () => ({ sources: ['work-1'] }),
  } } });
  const { result } = await tools.run('get_profile', { focus: 'writing' });
  assert.deepEqual(result.experience, [{ company: 'Second', n: 2 }]);
  assert.equal('n' in profile.experience[1], false);
});

function focusedProfile(t, strict = false) {
  const { tools, repo, facts } = setup(t, strict);
  const experience = [{ company: 'First', title: 'Editor' }, { company: 'Second', title: 'Writer' }];
  facts.saveSettings({ applicant: { city: 'West', experience } }, {}, true);
  repo.facts.e5Ready = () => true;
  repo.facts.suggest = t.mock.fn(async () => ({ sources: ['work-1'] }));
  const read = () => tools.run('get_profile', { focus: 'writing' });
  const full = () => tools.run('get_profile', {});
  return { read, full, facts, search: repo.facts };
}

test('basic review with E5 ready returns the same numbered selection as strict review', async t => {
  const basic = focusedProfile(t);
  const strict = focusedProfile(t, true);
  const { result: { profile } } = await basic.full();
  assert.equal(basic.search.suggest.mock.callCount(), 0);
  const { result } = await basic.read();
  assert.deepEqual(result, (await strict.read()).result);
  assert.equal(result.limited, true);
  assert.equal(result.profileRevision, basic.facts.revision());
  assert.deepEqual(result.experience, [profile.experience[1]]);
  assert.equal(basic.search.suggest.mock.calls[0].arguments[0], 'writing');
});

test('basic review skips search when E5 is unavailable, work history is empty or experience is unconfirmed', async t => {
  const { read, full, facts, search } = focusedProfile(t);
  search.e5Ready = undefined;
  assert.deepEqual(await read(), await full());
  search.e5Ready = () => false;
  assert.deepEqual(await read(), await full());
  search.e5Ready = () => true;
  const snapshot = search.forAssistant();
  facts.saveSettings({ applicant: { experience: [] } });
  assert.deepEqual(await read(), await full());
  search.forAssistant = () => ({ ...snapshot, unconfirmed: { experience: [{ company: 'Pending' }] } });
  assert.deepEqual(await read(), await full());
  assert.equal(search.suggest.mock.callCount(), 0);
});

test('basic review returns the full profile on missing, failed, empty or stale search', async t => {
  const { read, full, facts, search } = focusedProfile(t);
  search.suggest = undefined;
  assert.deepEqual(await read(), await full());
  search.suggest = async () => { throw Error('MODEL_BUSY'); };
  assert.deepEqual(await read(), await full());
  search.suggest = async () => ({ sources: [] });
  assert.deepEqual(await read(), await full());
  search.suggest = async () => ({ sources: ['work-0'], tier: 'low' });
  assert.deepEqual(await read(), await full());
  search.suggest = async () => {
    facts.saveSettings({ applicant: { city: 'East' } });
    return { sources: ['work-0'] };
  };
  assert.deepEqual(await read(), await full());
  assert.equal((await full()).result.profile.city, 'East');
});

test('strict review still searches at low tier and preserves empty results and errors', async t => {
  const { read, facts, search } = focusedProfile(t, true);
  search.e5Ready = () => false;
  search.suggest = async () => ({ sources: [] });
  const { result } = await read();
  assert.equal(result.limited, true);
  assert.deepEqual(result.experience, []);
  search.suggest = async () => { throw Error('MODEL_BUSY'); };
  await assert.rejects(read(), /MODEL_BUSY/);
  search.suggest = async () => {
    facts.saveSettings({ applicant: { city: 'East' } });
    return { sources: ['work-0'] };
  };
  const refreshed = await read();
  assert.equal(refreshed.ok, true);
  assert.deepEqual(refreshed.result.experience, [{company:'First', title:'Editor', n:1}]);
  assert.equal(refreshed.result.profileRevision, facts.current().revision);
  search.suggest = undefined;
  assert.match((await read()).error, /FACT_MISSING/);
});

test('the label and undo omit a list that ended up unchanged', async t => {
  const { repo, update, profile } = setup(t);
  const job = { ...EMPTY_EXPERIENCE, company: 'Example Co' };
  repo.updateSettings({ applicant: { experience: [job] } });
  const saved = await update({ salary: '10', experience: [{ n: 1, was: job.company, remove: true }, job] });
  assert.deepEqual(saved.label, ['更新申请资料：期望薪资', 'Updated the application profile: expected salary']);
  repo.updateSettings({ applicant: { experience: [] } });
  await saved.undo();
  assert.deepEqual(profile().experience, []);
  assert.equal(profile().salary, '');
});

test('one tool call adds, changes and removes numbered entries and its undo preserves unrelated later answers', async t => {
  const { repo, tools, writes, profile, update } = setup(t);
  const school = { ...EMPTY_EDUCATION, school: 'Example College', degree: 'BA' };
  const jobs = ['Old Co', 'Example Co'].map(company => ({ ...EMPTY_EXPERIENCE, company, title: 'Writer', end: '2022' }));
  repo.updateSettings({ applicant: { education: [school], experience: jobs, salary: '10' } });
  const before = profile();
  const { result: { profile: read } } = await tools.run('get_profile', {});
  assert.deepEqual(read.education, [{ ...school, n: 1 }]);
  assert.deepEqual(read.experience.map(job => job.n), [1, 2]);
  const saved = await update({ salary: '20', declineEeo: false, education: [{ n: 1, was: school.school, major: 'Art' }],
    experience: [{ n: 1, was: 'Old Co', remove: true }, { company: 'Next Co', start: 'Aug 2024', current: true, end: '2025' },
      { n: 2, was: 'Example Co', summary: 'Proofread reports.' }] });
  assert.ok(saved.ok, saved.error);
  assert.deepEqual(saved.result.education, { added: [], completed: [1] });
  assert.deepEqual(saved.result.experience, { added: [1], completed: [2] });
  assert.deepEqual(writes, [{ ...before, salary: '20', declineEeo: false, education: [{ ...school, major: 'Art' }],
    experience: [{ ...EMPTY_EXPERIENCE, company: 'Next Co', start: '2024-08', current: true }, { ...jobs[1], summary: 'Proofread reports.' }] }]);
  for (const text of ['Old Co', 'Next Co', 'Proofread reports.', 'Art', '10 → 20']) assert.ok(saved.detail.includes(text), text);
  assert.match(saved.label[1], /3 jobs/);
  repo.updateSettings({ applicant: { city: 'West' } });
  await saved.undo();
  assert.deepEqual(profile(), { ...before, city: 'West' });
  assert.equal(writes.length, 2);
});

test('missing or stale entry names, malformed changes and overflow never save a partial edit', async t => {
  const { repo, tools, update, profile, writes } = setup(t);
  const education = Array.from({ length: 6 }, (_, i) => ({ ...EMPTY_EDUCATION, school: 'Example ' + i }));
  repo.updateSettings({ applicant: { education, experience: [{ ...EMPTY_EXPERIENCE, company: 'Example Co' }] } });
  const before = profile();
  for (const stale of [{ education: [{ n: 2, was: 'Example 0', major: 'Art' }] },
    { experience: [{ n: 1, was: 'Example', remove: true }] }, { experience: [{ n: 2, was: 'Example Co', title: 'Editor' }] }]) {
    assert.throws(() => tools.get('update_profile').run({ salary: '1', ...stale }, {}), { status: 409 });
  }
  for (const change of [{ experience: [{ n: 1, title: 'New' }] }, { experience: [{ remove: true }] },
    { education: [{ n: 0, was: 'Example 0' }] }, { education: [{ school: 'Seventh' }] },
    { experience: [{ company: 'Example Co', password: 'x' }] }, { education: [{}] }]) {
    const outcome = await update({ salary: '1', ...change });
    assert.equal(outcome.ok, false, JSON.stringify(change));
  }
  assert.deepEqual(profile(), before);
  assert.deepEqual(writes, []);
});

test('a changed job blocks the entire undo, even when the scalar and another job are untouched', async t => {
  const { repo, update, profile } = setup(t);
  const saved = await update({ salary: '20', experience: [{ company: 'Example Co' }, { company: 'Other Co' }] });
  assert.deepEqual(saved.label, ['更新申请资料：期望薪资、2 段工作经历', 'Updated the application profile: expected salary, 2 jobs']);
  const [first, second] = profile().experience;
  repo.updateSettings({ applicant: { experience: [first, { ...second, title: 'Analyst' }] } });
  assert.throws(() => saved.undo(), { status: 409, message: /changed again/ });
  assert.equal(profile().salary, '20');
  assert.equal(profile().experience[1].title, 'Analyst');
});

test('resume edits check all saved text, fill gaps once, report conflicts and replace only when asked', async t => {
  const { repo, profile, update, writes } = setup(t);
  repo.updateSettings({ applicant: { firstName: 'Jo', experience: [{ ...EMPTY_EXPERIENCE, company: 'Example Co', location: 'East' }] } });
  for (const text of ['Jane Doe\n(202) 555-0100\nwww.example.test/jane\nExample  College\nGPA 3.8 / 4.0',
    'Example Co\nStaff Writer\nProofread reports.']) repo.addResume({ name: 'sample.txt', mime: 'text/plain', size: 1, text });
  const input = { from: 'resume', firstName: 'Jane', lastName: 'DOE', phone: '2025550100', website: 'https://example.test/Jane',
    education: [{ school: 'Example College', gpa: '3.8/4.0' }], experience: [{ company: 'Example Co', title: 'Staff Writer',
      location: 'West', summary: 'Proofread reports.' }] };
  const saved = await update(input);
  assert.ok(saved.ok, saved.error);
  assert.deepEqual(saved.result.kept, [{ key: 'firstName', stored: 'Jo', resume: 'Jane' },
    { list: 'experience', n: 1, name: 'Example Co', key: 'location', stored: 'East', resume: 'West' }]);
  assert.deepEqual(saved.result.filled, ['lastName', 'phone', 'website']);
  assert.deepEqual(saved.result.education, { added: [1], completed: [] });
  assert.deepEqual(saved.result.experience, { added: [], completed: [1] });
  assert.match(saved.label[1], /and 1 more$/);
  assert.equal(profile().experience[0].summary, 'Proofread reports.');
  const repeat = await update(input);
  assert.equal(repeat.changed, false);
  assert.equal(repeat.undo, null);
  assert.equal(writes.length, 1);
  const replaced = await update({ ...input, replace: true });
  assert.deepEqual(replaced.result.kept, []);
  assert.equal(profile().firstName, 'Jane');
  assert.equal(profile().experience.length, 1);
  assert.equal(profile().experience[0].location, 'West');
  assert.equal(writes.length, 2);
});

test('resume refusals name every unsupported field and every answer reserved for the user', async t => {
  const { repo, tools, writes, update, profile } = setup(t);
  repo.addResume({ name: 'sample.txt', mime: 'text/plain', size: 1, text: 'Jane Doe\nExample Co\n3.85\n202 555 0100' });
  const refuse = (input, keys) => assert.throws(() => tools.get('update_profile').run({ from: 'resume', replace: true, city: 'West', ...input }, {}),
    error => error.status === 400 && keys.every(key => error.message.includes(key)));
  const decisions = { workAuthorized: 'yes', needsSponsorship: 'no', salary: '1', startDate: 'Now',
    willingToRelocate: 'no', heardFrom: 'Referral', declineEeo: false, coverLetter: 'Hello' };
  refuse(decisions, Object.keys(decisions));
  const unsupported = { firstName: 'Jan', lastName: 'Roe', preferredName: 'Jo', email: 'missing', phone: '2025550101',
    website: 'wrong.example.test', github: 'example.test/wrong', linkedin: 'missing' };
  refuse({ ...unsupported, education: [{ school: 'Unknown', gpa: '3.8' }], experience: [{ company: 'Other Co', title: 'Editor' }] },
    [...Object.keys(unsupported), 'school', 'gpa', 'company', 'title']);
  const rejected = await update({ from: 'resume', firstName: 'Jane', city: 'West', experience: [{ company: 'Example Co', title: 'Editor' }] });
  assert.equal(rejected.ok, false);
  assert.match(rejected.error, /experience\[1\]\.title/);
  assert.equal(profile().firstName, '');
  assert.equal(profile().city, '');
  assert.deepEqual(writes, []);
});

test('a resume tool call reports overflow but still completes a matching job at capacity', async t => {
  const { repo, update, profile } = setup(t);
  const experience = Array.from({ length: 10 }, (_, i) => ({ ...EMPTY_EXPERIENCE, company: 'Studio ' + i }));
  repo.updateSettings({ applicant: { experience } });
  repo.addResume({ name: 'sample.txt', mime: 'text/plain', size: 1, text: 'Example Co\nStudio 3\nEditor' });
  const input = { from: 'resume', experience: [{ company: 'Example Co' }, { company: 'Studio 3', title: 'Editor' }] };
  const saved = await update(input);
  assert.deepEqual(saved.result.skipped, [{ list: 'experience', name: 'Example Co', full: true }]);
  assert.deepEqual(saved.result.experience, { added: [], completed: [4] });
  assert.equal(profile().experience.length, 10);
  const again = await update(input);
  assert.deepEqual(again.result.skipped, saved.result.skipped);
  assert.equal(again.changed, false);
});

test('strict review withholds newly edited critical fields and one tool call creates one revision', async t => {
  const { tools, facts, profile, update } = setup(t, true);
  const start = facts.revision();
  const saved = await update({ from: 'user', salary: '10', coverLetter: 'x'.repeat(5000),
    education: [{ school: 'Example College' }], experience: [{ company: 'Example Co' }] });
  assert.ok(saved.ok, saved.error);
  assert.equal(facts.revision(), start + 1);
  assert.equal(profile().coverLetter.length, 5000);
  const read = (await tools.run('get_profile', {})).result;
  assert.ok(read.confirmationRequired);
  for (const key of ['salary', 'coverLetter', 'education', 'experience']) assert.equal(key in read.profile, false);
  assert.equal(read.unconfirmed.salary, '10');
  assert.equal(read.unconfirmed.coverLetter.length, 5000);
  assert.match(read.unconfirmedNote, /only to edit the profile, never to answer a form/i);
  await saved.undo();
  assert.equal(facts.revision(), start + 2);
  assert.deepEqual(facts.current().unverified, []);
});

test('after a strict fill an ordinary chat can edit pending entries by number but application runs cannot see them', async t => {
  const { tools, facts, repo, profile, update } = setup(t, true);
  repo.addResume({ name: 'sample.txt', mime: 'text/plain', size: 1, text: 'Jane Doe\nExample College\nExample Co\nOther Co' });
  const saved = await update({ from: 'resume', firstName: 'Jane', education: [{ school: 'Example College' }],
    experience: [{ company: 'Example Co', start: '2021' }, { company: 'Other Co', start: '2025' }] });
  assert.ok(saved.ok, saved.error);
  const ordinary = { memo: {}, run: { own: false } };
  const { result } = await tools.run('get_profile', {}, ordinary);
  assert.equal(result.profile.firstName, 'Jane');
  assert.equal(result.profile.education, undefined);
  assert.equal(result.profile.experience, undefined);
  assert.deepEqual(result.unconfirmed, {
    education: [{ ...EMPTY_EDUCATION, n: 1, school: 'Example College' }],
    experience: [{ ...EMPTY_EXPERIENCE, n: 1, company: 'Other Co', start: '2025' },
      { ...EMPTY_EXPERIENCE, n: 2, company: 'Example Co', start: '2021' }],
  });
  const focused = await tools.run('get_profile', { focus: 'projects' }, ordinary);
  assert.deepEqual(focused.result.experience, []);
  assert.deepEqual(focused.result.unconfirmed, result.unconfirmed);
  const { n, company } = result.unconfirmed.experience[1];
  assert.ok((await update({ experience: [{ n, was: company, summary: 'Built tools.' }] }, ordinary)).ok);
  assert.equal(profile().experience[1].summary, 'Built tools.');
  assert.equal(profile().experience.length, 2);
  assert.equal('n' in profile().experience[1], false);
  const safe = repo.facts.forAssistant();
  assert.equal('unconfirmed' in safe, false);
  assert.equal('experience' in safe.profile, false);
  assert.ok((await tools.run('browser_read', {}, ordinary)).ok);
  for (const context of [ordinary, { memo: { page: {} } }, { run: { own: true } }, { run: { own: true }, userMessage: true }, { batch: {} },
    { check: true }, { scheduled: true }, { helper: true }]) {
    assert.deepEqual((await tools.run('get_profile', {}, context)).result, safe);
    assert.equal((await update({ salary: '10' }, context)).ok, false);
    assert.equal((await update({ coverLetter: 'Hello' }, context)).ok, false);
    const limited = await tools.run('get_profile', { focus: 'projects' }, context);
    assert.equal(limited.ok, false);
    assert.match(limited.error, /FACT_MISSING/);
  }
  facts.acknowledgeFields();
  const confirmed = (await tools.run('get_profile', {})).result;
  assert.equal('unconfirmed' in confirmed, false);
  assert.equal(confirmed.profile.experience[1].n, 2);
});

test('basic review keeps saved answers in the profile without an unconfirmed section', async t => {
  const { tools, update } = setup(t);
  await update({ salary: '10' });
  const { result } = await tools.run('get_profile', {});
  assert.equal(result.profile.salary, '10');
  assert.equal('unconfirmed' in result, false);
});

test('strict review blocks all profile edits and hides pending answers only while the chat has a page open', async t => {
  const { tools, repo, update, writes } = setup(t, true);
  const context = { memo: {}, userMessage: true };
  repo.addResume({ name: 'sample.txt', mime: 'text/plain', size: 1, text: 'Jane Doe' });
  assert.ok((await update({ salary: '10' }, context)).ok);
  assert.ok((await tools.run('browser_read', {}, context)).ok);
  assert.equal(context.memo.page.id, 'tab-1');
  assert.equal('unconfirmed' in (await tools.run('get_profile', {}, context)).result, false);
  const edits = [{ salary: '20' }, { coverLetter: 'Hello' }, { declineEeo: false }, { from: 'resume', firstName: 'Jane' },
    { replace: true, salary: '30' }, { education: [{ school: 'Example College' }] }, { experience: [{ company: 'Example Co' }] }];
  for (const input of edits) {
    const outcome = await update(input, context);
    assert.equal(outcome.ok, false);
    assert.match(outcome.error, /page is open/i);
  }
  assert.equal(writes.length, 1);
  assert.ok((await tools.run('browser_tabs', { action: 'close', tabId: 'tab-1' }, context)).ok);
  assert.equal(context.memo.page, undefined);
  assert.equal((await tools.run('get_profile', {}, context)).result.unconfirmed.salary, '10');
  for (const input of edits) assert.ok((await update(input, context)).changed, JSON.stringify(input));
});

test('basic review blocks the automatic opening edit and keeps schedules, batches, checks and helpers blocked after a user message', async t => {
  const { update, writes } = setup(t);
  const automated = [{ scheduled: true }, { batch: {} }, { check: true }, { helper: true }];
  for (const context of [{ run: { own: true } }, ...automated, ...automated.map(c => ({ ...c, userMessage: true }))]) {
    for (const input of [{ experience: [{ company: 'Example Co' }] }, { salary: '1' }]) {
      const outcome = await update(input, context);
      assert.equal(outcome.ok, false);
      assert.match(outcome.error, /automated/i);
    }
  }
  assert.deepEqual(writes, []);
});

test('the assistant receives the fresh reading with a skip and names a blocked field once at the end', async t => {
  const { repo } = setup(t);
  const context = { memo: {} };
  const reading = { page: { id:'a', title:'New form', url:'https://job.test/apply', favicon:'not needed' },
    elements:[{ref:'e2', name:'City', role:'textbox'}], text:'New form', elementCount:1 };
  const tools = createTools({ repo, applications:{}, browser: {
    run: async action => action === 'type' ? { field:'Old city', skipped:true, reading:structuredClone(reading) } :
      { field:'Add detail', skipped:true, obstructed:{label:'Add detail'} },
  }});
  const typed = await tools.run('browser_type', {ref:'e1',text:'Irvine'}, context);
  assert.ok(typed.ok && typed.result.skipped);
  assert.equal(typed.result.reading.page.title,'New form');
  assert.equal(typed.result.reading.page.favicon,undefined);
  assert.equal(context.memo.planPage.fields.get('e2').name,'City');
  for (let i=0;i<2;i++) assert.ok((await tools.run('browser_click',{ref:'e3'},context)).result.skipped);
  const outcome = await tools.run('report_application',{outcome:'failed'},context);
  assert.deepEqual(outcome.result.skippedFields,['Add detail']);
  assert.equal(context.memo.report.problems.filter(item=>item.what==='Add detail').length,1);
});
