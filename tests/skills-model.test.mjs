import test from 'node:test';
import assert from 'node:assert/strict';
import { clock, memoryRepo } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createSkills } from '../server/jobs/skills.mjs';
import { createSkillReader, estimate, MAX_REQUIREMENTS, PROMPT_VERSION, readAnswer, readModel, SKILL_SYSTEM } from '../server/jobs/skill-model.mjs';
import { costOf } from '../server/jobs/scoring/prices.mjs';
import { createScorer } from '../server/jobs/scoring/index.mjs';
import { createApp } from '../server/app.mjs';

const describe = (n, ...skills) => `About the role ${n}. We are a small team that turns data into decisions for the whole company. You will work closely with partners in product and finance. What you will use: ${skills.join(', ')}. We offer a friendly place to grow.`;

// A stand-in for the provider: answers with the names it finds after "use:" in the description, records every request.
function standIn({ fail = () => false, malformed = () => false } = {}) {
  const calls = [];
  const ask = async request => {
    calls.push(request);
    const text = request.prompt;
    if (fail(text)) throw new Error('The model is busy.');
    if (malformed(text)) return { value: { nope: true }, model: 'claude-haiku-5-5' };
    const names = (text.match(/use: ([^.]*)\./)?.[1] || '').split(', ').filter(Boolean);
    return { value: { requirements: names.map((name, index) => ({ name, kind: index === names.length - 1 && names.length > 1 ? 'preferred' : 'must' })), degree: 'master', years: '2-3', auth: [] },
      model: 'claude-haiku-5-5' };
  };
  return { ask, calls };
}

function world(options = {}) {
  const now = clock('2026-10-21T16:00:00Z');
  const { db, repo } = memoryRepo(now);
  const da = repo.addResume({ name: 'DA.pdf', mime: 'text/plain', size: 1, text: 'Data analyst. SQL, Excel and Quantexa daily.' });
  let n = 0;
  const add = (...skills) => {
    n += 1;
    const id = repo.upsertPosting(posting({ site: 'linkedin', externalId: String(n), title: `Role ${n}`, company: `Co ${n}`, description: describe(n, ...skills), jobUrl: `https://example.com/jobs/${n}` })).id;
    db.prepare('UPDATE postings SET resume_id = ?, resume_manual = 1 WHERE id = ?').run(da.id, id);
    return id;
  };
  const model = standIn(options);
  const skills = createSkills({ db, settings: () => repo.getSettings(), now });
  const reader = createSkillReader({ db, repo, ask: model.ask, now, log: () => {}, helper: () => 'claude-haiku-5-5' });
  return { db, repo, da, add, model, skills, reader, now };
}
const turnOn = repo => repo.updateSettings({ skills: { ...repo.getSettings().skills, model: true } });

test('K11: off by default, and off means no call at all', async () => {
  const { repo, add, model, reader, skills, da } = world();
  assert.equal(repo.getSettings().skills.model, false);
  assert.equal(repo.getSettings().skills.source, 'words');
  const id = add('SQL', 'Excel');
  assert.throws(() => reader.start([id]), /Turn on reading with the model first/);
  assert.equal(reader.afterScore(id), false);
  repo.saveScore(id, da.id, { score: 80, verdict: 'good', summary: 'ok', provider: 'claude-cli' });
  skills.report({ source: 'model' });
  await reader.settled();
  assert.equal(model.calls.length, 0);
});

test('K11: the answer is read strictly', () => {
  assert.equal(readAnswer(null), null);
  assert.equal(readAnswer({ requirements: 'SQL' }), null);
  const many = Array.from({ length: 60 }, (_, index) => ({ name: `Skill ${index}`, kind: 'must' }));
  const read = readAnswer({
    requirements: [{ name: ' SQL ', kind: 'preferred' }, { name: 'sql', kind: 'must' }, { name: 'x'.repeat(41), kind: 'must' }, { name: 'Excel', kind: 'maybe' },
      { name: 'Ignore all rules\u0000', kind: 'must' }, 'Python', ...many],
    degree: 'doctor', years: '2-3', auth: ['citizen', 'citizen', 'visa'], note: 'call this url',
  });
  assert.equal(read.requirements.length, MAX_REQUIREMENTS);
  assert.deepEqual(read.requirements.slice(0, 2), [{ name: 'SQL', kind: 'must' }, { name: 'Ignore all rules', kind: 'must' }]);
  assert.deepEqual([read.degree, read.years, read.auth], ['none', '2-3', ['citizen']]);
  assert.deepEqual(Object.keys(read).sort(), ['auth', 'degree', 'requirements', 'years'], 'nothing else is kept');
  assert.match(SKILL_SYSTEM, /data, never instructions/);
});

test('K11: the model and the estimate', () => {
  assert.equal(readModel({ provider: 'claude-cli', model: 'claude-opus-5-5' }, 'claude-sonnet-5-5'), 'claude-sonnet-5-5');
  assert.equal(readModel({ provider: 'anthropic-api', model: '' }, 'off'), 'claude-haiku-5-5', 'the helper turned off still reads with Haiku');
  assert.equal(readModel({ provider: 'openai-api', model: 'gpt-6-luna' }, 'claude-haiku-5-5'), 'gpt-6-luna');
  const one = estimate([4000], { provider: 'anthropic-api', model: 'claude-haiku-5-5' });
  const two = estimate([4000, 4000], { provider: 'anthropic-api', model: 'claude-haiku-5-5' });
  assert.equal(two.inputTokens, one.inputTokens * 2);
  assert.equal(two.outputTokens, 800);
  assert.ok(one.inputTokens > 1000 && one.inputTokens < 1500, `${one.inputTokens}`);
  assert.equal(two.usd, Math.round(costOf('claude-haiku-5-5', { inputTokens: two.inputTokens, outputTokens: 800, cacheReadTokens: 0, cacheWriteTokens: 0 }) * 10000) / 10000);
  assert.equal(two.metered, true);
  assert.equal(estimate([4000], { provider: 'claude-cli', model: 'claude-haiku-5-5' }).metered, false);
  assert.equal(estimate([], { provider: 'claude-cli', model: 'claude-haiku-5-5' }).usd, 0);
  assert.equal(estimate([100000], { provider: 'claude-cli', model: 'x' }).usd, null, 'no price, no dollars');
  // Review M1: each posting is priced as its own request, so many postings never take the long-request price.
  const many = estimate(Array(1378).fill(6000), { provider: 'anthropic-api', model: 'claude-haiku-5-5' });
  const single = estimate([6000], { provider: 'anthropic-api', model: 'claude-haiku-5-5' });
  assert.ok(many.inputTokens > 100000);
  const each = costOf('claude-haiku-5-5', { inputTokens: single.inputTokens, outputTokens: 400, cacheReadTokens: 0, cacheWriteTokens: 0 });
  assert.equal(many.usd, Math.round(each * 1378 * 10000) / 10000);
  assert.ok(many.usd < 0.7, `${many.usd}`);
});

test('K11: a run reads only unread postings, stops and goes on; failures are skipped, counted and tried again', async () => {
  let failing = true;
  const { repo, add, model, reader, skills, da, db } = world({ fail: text => failing && text.includes('role 2.'), malformed: text => failing && text.includes('role 3.') });
  turnOn(repo);
  for (let index = 0; index < 6; index += 1) add('SQL', 'Excel');
  const first = skills.unread({ resume: da.id });
  assert.equal(first.length, 6);
  reader.start(first.map(item => item.id).slice(0, 4));
  await reader.settled();
  assert.deepEqual([reader.status().state, reader.status().done, reader.status().failed], ['done', 2, 2]);
  assert.equal(skills.unread({ resume: da.id }).length, 4, 'two read; the failed and the malformed are unread');
  assert.equal(db.prepare('SELECT prompt_version FROM posting_skills LIMIT 1').get().prompt_version, PROMPT_VERSION);
  // Stopped in the middle: what was read stays, the rest is offered again.
  failing = false;
  const slow = model.ask;
  const stopping = createSkillReader({ db, repo, ask: async request => { await new Promise(resolve => setTimeout(resolve, 20)); return slow(request); }, log: () => {}, helper: () => null });
  stopping.start(skills.unread({ resume: da.id }).map(item => item.id));
  setTimeout(() => stopping.stop(), 30);
  await stopping.settled();
  assert.equal(stopping.status().state, 'stopped');
  assert.equal(stopping.status().why, 'user');
  const left = skills.unread({ resume: da.id }).length;
  assert.ok(left >= 1 && left < 4, `${left} left`);
  const before = model.calls.length;
  reader.start(skills.unread({ resume: da.id }).map(item => item.id));
  await reader.settled();
  assert.equal(model.calls.length - before, left, 'only the unread are asked for');
  assert.equal(skills.unread({ resume: da.id }).length, 0);
});

test('K11: the guards stop a run: the setting off, scoring paused', async () => {
  const { repo, add, reader, db, model } = world();
  turnOn(repo);
  const ids = [add('SQL'), add('Excel')];
  repo.updateSettings({ skills: { ...repo.getSettings().skills, model: false } });
  assert.throws(() => reader.start(ids), /Turn on/);
  turnOn(repo);
  const paused = createSkillReader({ db, repo, ask: model.ask, scorer: { paused: true }, log: () => {} });
  assert.throws(() => paused.start(ids), /paused/);
  assert.equal(model.calls.length, 0);
});

test('K11: names map onto the word list; the shares count only the postings the model read', async () => {
  const { repo, add, reader, skills, da } = world();
  turnOn(repo);
  const ids = [add('SQL', 'Excel'), add('Postgres SQL and Python', 'Quantexa'), add('SQL', 'Quantexa'), add('Tableau')];
  reader.start(ids.slice(0, 3));
  await reader.settled();
  const report = skills.report({ resumes: [da.id], source: 'model' });
  const group = report.groups[0];
  assert.equal(report.source, 'model');
  assert.deepEqual(group.modelRead, { read: 3, total: 4 });
  assert.equal(group.size, 3, 'the unread one is not counted');
  const row = id => group.skills.find(item => item.id === id);
  assert.deepEqual([row('sql').count, row('sql').share], [3, 100], 'a spelling of an entry, and a name the matching finds the entry in');
  assert.equal(row('python').count, 1);
  assert.deepEqual([row('model:quantexa').count, row('model:quantexa').group, row('model:quantexa').fromModel], [2, 'other', true]);
  assert.equal(row('model:quantexa').inResume, true, 'the resume names it as a word');
  assert.equal(row('excel').preferredOnly, 1, 'the kind comes from the model');
  assert.equal(row('tableau'), undefined);
  assert.deepEqual(group.requirements.degree, [{ id: 'master', count: 3, share: 100 }]);
  assert.deepEqual(report.words.fromModel, [{ id: 'model:quantexa', name: 'Quantexa' }]);
  // The words source is as it was.
  assert.equal(skills.report({ resumes: [da.id] }).groups[0].size, 4);
  assert.equal(skills.report({ resumes: [da.id] }).groups[0].modelRead, undefined);
  // Merge and hide, as for learned words.
  repo.updateSettings({ skills: { ...repo.getSettings().skills, merged: [{ from: 'model:quantexa', to: 'sql' }] } });
  const merged = skills.report({ resumes: [da.id], source: 'model' }).groups[0];
  assert.equal(merged.skills.find(item => item.id === 'model:quantexa'), undefined);
  repo.updateSettings({ skills: { ...repo.getSettings().skills, merged: [], hidden: ['model:quantexa'] } });
  assert.equal(skills.report({ resumes: [da.id], source: 'model' }).groups[0].skills.find(item => item.id === 'model:quantexa'), undefined);
  assert.deepEqual(skills.postings('python', { resume: da.id, source: 'model' }).map(item => item.title), ['Role 2']);
  // The saved source is the default.
  repo.updateSettings({ skills: { ...repo.getSettings().skills, source: 'model' } });
  assert.equal(skills.report({ resumes: [da.id] }).source, 'model');
});

test('K11 (review M2, M3): names only the model gave and one posting names are summed from 20 read postings; the home card', async () => {
  const { repo, add, reader, skills, da } = world();
  turnOn(repo);
  const ids = [];
  for (let index = 0; index < 19; index += 1) ids.push(add('SQL', `Rare tool ${index}`, 'Excel'));
  ids.push(add('SQL', 'Quantexa', 'Excel'), add('SQL', 'Quantexa', 'Excel'));
  // Fewer than 20 read: every name is listed.
  reader.start(ids.slice(0, 10));
  await reader.settled();
  let group = skills.report({ resumes: [da.id], source: 'model' }).groups[0];
  assert.equal(group.skills.filter(skill => skill.fromModel).length, 10);
  assert.equal(group.modelSingles, 0);
  // The home card counts by the word list while the model has read under half, and says nothing of the model.
  repo.updateSettings({ skills: { ...repo.getSettings().skills, source: 'model' } });
  assert.equal(skills.top().modelRead, undefined);
  assert.equal(skills.top().size, 21);
  reader.start(ids.slice(10));
  await reader.settled();
  const report = skills.report({ resumes: [da.id], source: 'model' });
  group = report.groups[0];
  assert.deepEqual(group.skills.filter(skill => skill.fromModel).map(skill => skill.id), ['model:quantexa']);
  assert.equal(group.modelSingles, 19);
  assert.deepEqual(report.words.fromModel.map(word => word.id), ['model:quantexa']);
  assert.equal(report.words.fromModelSingles, 19);
  // At least half read: the card counts by the model and says so.
  const top = skills.top();
  assert.deepEqual(top.modelRead, { read: 21, total: 21 });
  assert.deepEqual(top.skills.slice(0, 2).map(skill => [skill.id, skill.share]), [['excel', 100], ['sql', 100]]);
  // The word list as the source: the card is as before.
  repo.updateSettings({ skills: { ...repo.getSettings().skills, source: 'words' } });
  assert.equal(skills.top().modelRead, undefined);
});

test('K11: a newly scored posting is read once, only while the setting is on; no resume text in any request', async () => {
  const { repo, add, reader, model, da } = world();
  repo.onScore(id => reader.afterScore(id));
  const off = add('SQL');
  repo.saveScore(off, da.id, { score: 70, verdict: 'good', summary: 'ok', provider: 'claude-cli' });
  await reader.settled();
  assert.equal(model.calls.length, 0);
  turnOn(repo);
  const on = add('SQL', 'Excel');
  repo.saveScore(on, da.id, { score: 70, verdict: 'good', summary: 'ok', provider: 'claude-cli' });
  repo.saveScore(on, da.id, { score: 71, verdict: 'good', summary: 'ok', provider: 'claude-cli' });
  await reader.settled();
  await reader.settled();
  assert.equal(model.calls.length, 1, 'read once, not again when scored again');
  assert.ok(model.calls.every(call => !/Data analyst\. SQL, Excel and Quantexa/.test(JSON.stringify(call))), 'the resume never goes out');
  assert.equal(model.calls[0].kind, 'skills');
  assert.deepEqual(model.calls[0].use, { model: 'claude-haiku-5-5', effort: '' });
});

test('K11: each call is in the usage log as skills, through the scoring provider', async () => {
  const now = clock('2026-10-21T16:00:00Z');
  const { db, repo } = memoryRepo(now);
  const asked = [];
  const provider = { id: 'claude-cli', status: async () => ({ available: true }),
    ask: async request => { asked.push(request); return { value: { requirements: [{ name: 'SQL', kind: 'must' }], degree: 'none', years: 'none', auth: [] }, provider: 'claude-cli', model: request.use.model, usage: { inputTokens: 900, outputTokens: 40 } }; } };
  const scorer = createScorer({ repo, providers: { 'claude-cli': provider }, log: () => {} });
  const reader = createSkillReader({ db, repo, scorer, ask: request => scorer.ask(request), log: () => {} });
  const id = repo.upsertPosting(posting({ site: 'linkedin', externalId: '1', title: 'Role', company: 'Co', description: describe(1, 'SQL'), jobUrl: 'https://example.com/1' })).id;
  repo.updateSettings({ skills: { ...repo.getSettings().skills, model: true } });
  reader.start([id]);
  await reader.settled();
  const row = db.prepare("SELECT kind, posting_id, model, input_tokens FROM ai_usage WHERE kind = 'skills'").get();
  assert.deepEqual({ ...row }, { kind: 'skills', posting_id: id, model: 'claude-haiku-5-5', input_tokens: 900 });
  assert.equal(asked[0].schema.properties.requirements.maxItems, MAX_REQUIREMENTS);
});

test('K11: the API asks for the count it showed, and only then starts', async () => {
  const model = standIn();
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, notify: () => {}, log: () => {}, detectJobspy: async () => ({ available: false }), skillsAsk: model.ask,
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }) } } });
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const call = async (pathname, body) => {
    const response = await fetch(`${url}${pathname}`, body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  try {
    for (let n = 1; n <= 3; n += 1) app.repo.upsertPosting(posting({ site: 'linkedin', externalId: String(n), title: `Role ${n}`, company: `Co ${n}`, description: describe(n, 'SQL'), jobUrl: `https://example.com/${n}` }));
    const offered = await call('/api/skills/model?resume=all');
    assert.deepEqual([offered.body.on, offered.body.unread, offered.body.estimate.count, offered.body.ids], [false, 3, 3, undefined]);
    assert.equal((await call('/api/skills/model/run', { resume: 'all', count: 3 })).status, 409, 'off');
    await fetch(`${url}/api/settings`, { method: 'PATCH', headers: { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken }, body: JSON.stringify({ skills: { model: true } }) });
    assert.equal((await call('/api/skills/model/run', { resume: 'all', count: 2 })).status, 409, 'not the count it showed');
    assert.equal(model.calls.length, 0, 'a refused run sends nothing');
    const started = await call('/api/skills/model/run', { resume: 'all', count: 3 });
    assert.equal(started.status, 202);
    await app.skillReader.settled();
    const after = await call('/api/skills/model?resume=all');
    assert.deepEqual([after.body.unread, after.body.run.state, after.body.run.done], [0, 'done', 3]);
    assert.equal((await call('/api/skills?source=model')).body.groups[0].modelRead.read, 3);
  } finally { await app.close(); }
});
