import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { settingsPatch } from '../server/validation.mjs';
import { ADJUST_LIMIT, BANDS, DEFAULT_ADJUST_MAX, DEFAULT_BLOCKER_CAP, DEFAULT_WEIGHTS, SCORE_PARTS, adjustMaxOf, adjustWithin, capOf, cleanAdjust, cleanParts, formulaOf, shares, totalScore, verdictFor, weightsOf } from '../server/jobs/scoring/formula.mjs';
import { SCORE_SCHEMA, SYSTEM_PROMPT, buildUserPrompt, formulaText, normalizeScore } from '../server/jobs/scoring/prompt.mjs';
import { createClaudeCliProvider } from '../server/jobs/scoring/claude-cli.mjs';
import { memoryRepo } from './helpers.mjs';

// 评分公式: total = Σ weight × part ÷ Σ weight over the parts the posting speaks of, capped when a hard requirement is unmet.
const PARTS = { skills: 90, experience: 80, level: 70, domain: 60, education: null, logistics: 100 };
const ALL = { skills: 80, experience: 60, level: 100, domain: 40, education: 100, logistics: 100 };
const RESUME = `Jane Doe, Data Scientist\n${'Python, SQL, PyTorch, experimentation, forecasting, dashboards. '.repeat(10)}`;
const JOB = { site: 'linkedin', externalId: 'ml-1', title: 'Machine Learning Engineer', company: 'Nimbus', jobUrl: 'https://nimbus.example/jobs/1',
  description: 'PyTorch, Python, SQL and forecasting models. You run experiments and build dashboards.' };
const only = part => Object.fromEntries(SCORE_PARTS.map(name => [name, name === part ? 100 : 0]));

test('the total is the weighted mean of the rated parts', () => {
  assert.deepEqual(DEFAULT_WEIGHTS, { skills: 30, experience: 25, level: 15, domain: 10, education: 10, logistics: 10 });
  assert.equal(Object.values(DEFAULT_WEIGHTS).reduce((sum, weight) => sum + weight, 0), 100);
  assert.equal(DEFAULT_BLOCKER_CAP, 39);
  // 30×80 + 25×60 + 15×100 + 10×40 + 10×100 + 10×100 = 7800; ÷ 100.
  assert.equal(totalScore(ALL), 78);
  // Education is not rated, so it has no share: (30×90 + 25×80 + 15×70 + 10×60 + 10×100) ÷ 90 = 81.67.
  assert.equal(totalScore(PARTS), 82);
  assert.equal(totalScore(PARTS, { weights: only('domain') }), 60);
  assert.equal(totalScore(PARTS, { weights: { ...DEFAULT_WEIGHTS, skills: 100 } }), 85, 'weights need not add up to 100');
  // Every weighted part is one the posting says nothing about: the rated parts count alike, so there is a total.
  assert.equal(totalScore(PARTS, { weights: only('education') }), 80);
  assert.equal(totalScore(null), null);
  assert.equal(totalScore(cleanParts({ skills: -1 })), null);

  // A hard requirement unmet: no more than the cap, and never raised to it.
  assert.equal(totalScore(PARTS, { blocker: true }), 39);
  assert.equal(totalScore(PARTS, { blocker: true, cap: 60 }), 60);
  assert.equal(totalScore(PARTS, { blocker: true, cap: 100 }), 82);
  assert.equal(totalScore({ ...PARTS, skills: 0, experience: 0, level: 0 }, { blocker: true }), 18);

  assert.deepEqual(BANDS, [['strong', 85], ['good', 65], ['stretch', 40], ['weak', 0]]);
  assert.deepEqual([100, 85, 84, 65, 64, 40, 39, 0].map(verdictFor), ['strong', 'strong', 'good', 'good', 'stretch', 'stretch', 'weak', 'weak']);
});

test('parts, weights and the cap are read strictly', () => {
  assert.deepEqual(cleanParts({ skills: '90', experience: 80.4, level: 140, domain: -1, education: null, logistics: 'high' }),
    { skills: 90, experience: 80, level: 100, domain: null, education: null, logistics: null });
  assert.equal(cleanParts({ skills: -1, experience: null }), null);
  assert.equal(cleanParts('82'), null);
  assert.equal(cleanParts(undefined), null);

  assert.deepEqual(weightsOf(undefined), DEFAULT_WEIGHTS);
  assert.deepEqual(weightsOf({ skills: 50, experience: 'x', level: -3, domain: 0, education: 101, logistics: 2.5 }), { ...DEFAULT_WEIGHTS, skills: 50, domain: 0 });
  assert.deepEqual(weightsOf(Object.fromEntries(SCORE_PARTS.map(part => [part, 0]))), DEFAULT_WEIGHTS, 'weights that are all zero are no formula');
  assert.deepEqual([capOf(55), capOf('0'), capOf(101), capOf(undefined), capOf(12.5)], [55, 0, 39, 39, 39]);
  assert.deepEqual(formulaOf({ scoreWeights: only('skills'), blockerCap: 20 }), { weights: only('skills'), cap: 20, adjustMax: 15 });
  assert.deepEqual(formulaOf(undefined), { weights: DEFAULT_WEIGHTS, cap: 39, adjustMax: 15 });

  // Shares in percent: of the weights on their own, and of one score (a part that is not rated has none).
  assert.deepEqual(shares(DEFAULT_WEIGHTS), { skills: 30, experience: 25, level: 15, domain: 10, education: 10, logistics: 10 });
  const ofScore = shares(DEFAULT_WEIGHTS, PARTS);
  assert.equal(ofScore.education, 0);
  assert.equal(Math.round(ofScore.skills * 10) / 10, 33.3);
  assert.equal(Math.round(Object.values(ofScore).reduce((sum, share) => sum + share, 0)), 100);

  assert.deepEqual(settingsPatch({ ai: { scoreWeights: only('skills'), blockerCap: 0 } }).ai, { scoreWeights: only('skills'), blockerCap: 0 });
  assert.throws(() => settingsPatch({ ai: { scoreWeights: { ...DEFAULT_WEIGHTS, skills: 101 } } }), /Weight for skills/);
  assert.throws(() => settingsPatch({ ai: { scoreWeights: { skills: 30 } } }), /Weight for experience/);
  assert.throws(() => settingsPatch({ ai: { scoreWeights: Object.fromEntries(SCORE_PARTS.map(part => [part, 0])) } }), /above zero/);
  assert.throws(() => settingsPatch({ ai: { scoreWeights: [30, 25] } }), /object/);
  assert.throws(() => settingsPatch({ ai: { blockerCap: 120 } }), /cap/i);
});

test('a changed formula works the kept scores out again, and asks no AI', () => {
  const { repo } = memoryRepo();
  assert.deepEqual(formulaOf(repo.getSettings().ai), { weights: DEFAULT_WEIGHTS, cap: 39, adjustMax: 15 });
  const resume = repo.addResume({ name: 'cv', mime: 'text/plain', size: 1, text: RESUME });
  const ids = ['a', 'b', 'c'].map(key => repo.upsertPosting(posting({ ...JOB, externalId: key, jobUrl: `https://nimbus.example/jobs/${key}` })).id);
  const base = { summary: 's', strengths: [], gaps: [], missingKeywords: [], provider: 'claude-cli' };
  const saved = repo.saveScore(ids[0], resume.id, { ...base, score: 82, verdict: 'good', parts: PARTS, blocker: false });
  assert.deepEqual([saved.parts, saved.blocker], [PARTS, false]);
  repo.saveScore(ids[1], resume.id, { ...base, score: 39, verdict: 'weak', parts: PARTS, blocker: true });
  // A score from before the formula, or one Claude wrote whole: it has no parts and stays as it is.
  const whole = repo.saveScore(ids[2], resume.id, { ...base, score: 91, verdict: 'strong' });
  assert.deepEqual([whole.parts, whole.blocker], [null, false]);

  repo.updateSettings({ ai: { scoreWeights: only('domain') } });
  assert.deepEqual([repo.getScore(ids[0], resume.id).score, repo.getScore(ids[0], resume.id).verdict], [60, 'stretch']);
  assert.equal(repo.getScore(ids[1], resume.id).score, 39, 'the cap still holds');
  assert.equal(repo.getScore(ids[2], resume.id).score, 91);
  assert.equal(repo.getPosting(ids[0]).score.score, 60, 'lists and the detail page read the same number');

  repo.updateSettings({ ai: { blockerCap: 50 } });
  assert.deepEqual([repo.getScore(ids[1], resume.id).score, repo.getScore(ids[1], resume.id).verdict], [50, 'stretch']);
  assert.deepEqual(repo.getSettings().ai.scoreWeights, only('domain'), 'the cap alone leaves the weights');

  // Another setting saved: nothing is worked out again.
  const at = repo.getScore(ids[0], resume.id).createdAt;
  repo.updateSettings({ ai: { maxPerRun: 12 } });
  assert.deepEqual([repo.getScore(ids[0], resume.id).score, repo.getScore(ids[0], resume.id).createdAt], [60, at]);
  assert.equal(repo.reweighScores(formulaOf(repo.getSettings().ai)), 0);

  repo.updateSettings({ ai: { scoreWeights: DEFAULT_WEIGHTS, blockerCap: 39 } });
  assert.deepEqual([repo.getScore(ids[0], resume.id).score, repo.getScore(ids[0], resume.id).verdict], [82, 'good']);
  assert.equal(repo.getScore(ids[1], resume.id).score, 39);
});

// 公式仅作参考: the posting says something special, and the AI moves the total, within what the person allows.
test('the formula is a reference: the AI may move a total, with a reason and within the range', () => {
  assert.deepEqual([DEFAULT_ADJUST_MAX, ADJUST_LIMIT], [15, 30]);
  // A weight of 0 hands its share to the others in proportion, exactly as a part the posting leaves out does.
  const without = { ...DEFAULT_WEIGHTS, education: 0 };
  assert.equal(totalScore(ALL, { weights: without }), totalScore({ ...ALL, education: null }));
  assert.deepEqual(SCORE_PARTS.map(part => Math.round(shares(without)[part] * 10) / 10), [33.3, 27.8, 16.7, 11.1, 0, 11.1]);

  assert.equal(totalScore(PARTS), 82);
  assert.equal(totalScore(PARTS, { adjust: 6 }), 88);
  assert.equal(totalScore(PARTS, { adjust: -10 }), 72);
  assert.equal(totalScore(PARTS, { adjust: 25 }), 97, 'no further than the range (15 as it comes)');
  assert.equal(totalScore(PARTS, { adjust: 25, adjustMax: 30 }), 100, 'and never past 100');
  assert.equal(totalScore(PARTS, { adjust: 25, adjustMax: 0 }), 82, '0 keeps to the formula');
  assert.equal(totalScore({ ...PARTS, skills: 0, experience: 0, level: 0 }, { adjust: -30, adjustMax: 30 }), 0);
  assert.equal(totalScore(PARTS, { adjust: 15, blocker: true }), 39, 'an adjustment is no way round the cap');
  assert.deepEqual([cleanAdjust('7'), cleanAdjust(4.6), cleanAdjust(99), cleanAdjust(-99), cleanAdjust(null), cleanAdjust(''), cleanAdjust('x'), cleanAdjust(true)], [7, 5, 30, -30, 0, 0, 0, 0]);
  assert.deepEqual([adjustWithin(20, 15), adjustWithin(-20, 15), adjustWithin(5, 0), adjustWithin(undefined, 15)], [15, -15, 0, 0]);
  assert.deepEqual([adjustMaxOf(undefined), adjustMaxOf(0), adjustMaxOf(30), adjustMaxOf(31), adjustMaxOf(-1), adjustMaxOf(''), adjustMaxOf(2.5)], [15, 0, 30, 15, 15, 15, 15]);

  // What the AI is told and what its reply has to carry.
  assert.ok(SCORE_SCHEMA.required.includes('adjust') && SCORE_SCHEMA.required.includes('adjust_reason'));
  assert.match(SYSTEM_PROMPT, /a reference, not a rule/);
  assert.equal(formulaText(), 'total = (30 x skills + 25 x experience + 15 x level + 10 x domain + 10 x education + 10 x logistics) / 100, then adjust. A part given -1 or weighted 0 is left out, and the others share its weight. adjust may be from -15 to 15.');
  assert.match(formulaText({ weights: only('skills'), adjustMax: 0 }), /100 x skills \+ 0 x experience.*\/ 100.*keeps to the formula: give adjust 0/);
  const prompt = buildUserPrompt({ resume: RESUME, posting: posting(JOB), language: 'en', formula: { weights: DEFAULT_WEIGHTS, cap: 39, adjustMax: 8 } });
  assert.match(prompt, /<score_formula>\ntotal = \(30 x skills .* from -8 to 8\.\n<\/score_formula>/);
  assert.ok(prompt.indexOf('<resume>') < prompt.indexOf('<score_formula>'), 'the resume still comes first');

  const reply = { parts: { ...PARTS, education: -1 }, blocker: false, summary: 's', strengths: [], gaps: [], missing_keywords: [] };
  const moved = normalizeScore({ ...reply, adjust: 6, adjust_reason: ' The posting says forecasting experience matters above all. ' });
  assert.deepEqual([moved.score, moved.verdict, moved.adjust, moved.adjustReason], [88, 'strong', 6, 'The posting says forecasting experience matters above all.']);
  assert.deepEqual([normalizeScore({ ...reply, adjust: 6, adjust_reason: '' }).score, normalizeScore({ ...reply, adjust: 6 }).adjust], [82, 0], 'no reason, no adjustment');
  assert.deepEqual([normalizeScore({ ...reply, adjust: 0, adjust_reason: 'nothing special' }).adjustReason, normalizeScore(reply).adjust], ['', 0]);
  const far = normalizeScore({ ...reply, adjust: -40, adjustReason: 'Open to career changers.' }, { adjustMax: 5 });
  assert.deepEqual([far.score, far.adjust], [77, -30], 'what the AI gave is kept; what counts is what the person allows');
  // A score written whole has no formula total to move.
  assert.deepEqual([normalizeScore({ score: 70, verdict: 'good', summary: 's', adjust: 10, adjust_reason: 'x' }).score, normalizeScore({ score: 70, summary: 's', adjust: 10, adjust_reason: 'x' }).adjust], [70, 0]);

  assert.deepEqual(settingsPatch({ ai: { scoreAdjust: 0 } }).ai, { scoreAdjust: 0 });
  assert.throws(() => settingsPatch({ ai: { scoreAdjust: 31 } }), /adjust/i);
  assert.throws(() => settingsPatch({ ai: { scoreAdjust: 2.5 } }), /adjust/i);

  // Kept with the score, and worked out again when the range changes: no AI is asked.
  const { repo } = memoryRepo();
  assert.equal(repo.getSettings().ai.scoreAdjust, 15);
  const resume = repo.addResume({ name: 'cv', mime: 'text/plain', size: 1, text: RESUME });
  const id = repo.upsertPosting(posting(JOB)).id;
  const kept = repo.saveScore(id, resume.id, { ...moved, provider: 'claude-cli' });
  assert.deepEqual([kept.score, kept.adjust, kept.adjustReason, kept.parts], [88, 6, 'The posting says forecasting experience matters above all.', PARTS]);
  repo.updateSettings({ ai: { scoreAdjust: 2 } });
  assert.deepEqual([repo.getScore(id, resume.id).score, repo.getScore(id, resume.id).verdict, repo.getScore(id, resume.id).adjust], [84, 'good', 6]);
  repo.updateSettings({ ai: { scoreAdjust: 0 } });
  assert.equal(repo.getScore(id, resume.id).score, 82);
  repo.updateSettings({ ai: { scoreAdjust: 30 } });
  assert.equal(repo.getScore(id, resume.id).score, 88);
  const plain = repo.saveScore(id, resume.id, { ...normalizeScore(reply), provider: 'claude-cli' });
  assert.deepEqual([plain.score, plain.adjust, plain.adjustReason], [82, 0, '']);
});

test('a scorer\'s parts become a total with the weights in the settings', async () => {
  const reply = { parts: { ...PARTS, education: -1 }, blocker: false, summary: 's', strengths: ['PyTorch'], gaps: [], missing_keywords: [] };
  const run = weights => {
    const calls = [];
    const spawn = (command, args, options) => {
      const child = new EventEmitter();
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.kill = () => {};
      child.stdin = new Writable({ write(chunk, _encoding, done) { done(); } });
      child.stdin.on('finish', () => { calls.push({ command, args, options });
        setImmediate(() => { child.stdout.end(JSON.stringify({ type: 'result', is_error: false, structured_output: reply })); child.stderr.end(''); setImmediate(() => child.emit('close', 0)); }); });
      return child;
    };
    const getSettings = () => ({ ai: { provider: 'claude-cli', claudeCommand: '', model: '', language: 'zh', maxPerRun: 40, effort: '', ...(weights ? { scoreWeights: weights, blockerCap: 39 } : {}) } });
    return createClaudeCliProvider({ getSettings, spawn, detect: async () => ({ available: true, command: 'claude', version: 'x' }) }).score({ resume: 'r', posting: { title: 'DS' } });
  };
  const usual = await run(null);
  assert.deepEqual([usual.score, usual.verdict, usual.parts.education, usual.blocker], [82, 'good', null, false]);
  assert.equal((await run(only('logistics'))).score, 100);
});

test('the formula over the API: settings, a score written through MCP, and the page\'s data', async () => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-'));
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir, notify: () => {}, log: () => {}, detectJobspy: async () => ({ available: false }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('no AI is asked'); } } } });
  const url = await app.listen(0);
  try {
    const boot = await (await fetch(`${url}/api/bootstrap`)).json();
    const call = async (pathname, { method = 'GET', body } = {}) => {
      const response = await fetch(`${url}${pathname}`, { method, headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
      return { status: response.status, body: await response.json().catch(() => null) };
    };
    assert.deepEqual([boot.settings.ai.scoreWeights, boot.settings.ai.blockerCap], [DEFAULT_WEIGHTS, 39]);
    app.repo.addResume({ name: 'cv', mime: 'text/plain', size: 1, text: RESUME });
    const { id } = app.repo.upsertPosting(posting(JOB));
    const analysis = { score: 12, verdict: 'weak', summary: 'From Claude', strengths: [], gaps: [], missingKeywords: [] };

    // Claude through MCP with parts: the total is Dayjob's, by the weights. Without parts, Claude's own score stands.
    const withParts = await call(`/api/postings/${id}/score`, { method: 'POST', body: { result: { ...analysis, parts: { ...PARTS, education: -1 }, blocker: false } } });
    assert.deepEqual([withParts.status, withParts.body.score.score, withParts.body.score.verdict, withParts.body.score.parts], [200, 82, 'good', PARTS]);

    assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { scoreWeights: { ...DEFAULT_WEIGHTS, skills: 101 } } } })).status, 400);
    const changed = await call('/api/settings', { method: 'PATCH', body: { ai: { scoreWeights: only('level'), blockerCap: 30 } } });
    assert.deepEqual([changed.status, changed.body.ai.scoreWeights, changed.body.ai.blockerCap], [200, only('level'), 30]);
    assert.equal((await call(`/api/postings/${id}`)).body.score.score, 70, 'the kept score follows the new weights');
    const blocked = await call(`/api/postings/${id}/score`, { method: 'POST', body: { result: { ...analysis, parts: PARTS, blocker: true } } });
    assert.deepEqual([blocked.body.score.score, blocked.body.score.blocker], [30, true]);

    const whole = await call(`/api/postings/${id}/score`, { method: 'POST', body: { result: analysis } });
    assert.deepEqual([whole.body.score.score, whole.body.score.verdict, whole.body.score.parts], [12, 'weak', null]);
    assert.equal((await call(`/api/postings/${id}/score`, { method: 'POST', body: { result: { summary: 'no number' } } })).status, 400);
  } finally { await app.close(); fs.rmSync(distDir, { recursive: true, force: true }); }
});
