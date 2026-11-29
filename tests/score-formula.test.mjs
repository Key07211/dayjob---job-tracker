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
import { BANDS, DEFAULT_BLOCKER_CAP, DEFAULT_WEIGHTS, SCORE_PARTS, capOf, cleanParts, formulaOf, shares, totalScore, verdictFor, weightsOf } from '../server/jobs/scoring/formula.mjs';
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
  assert.deepEqual(formulaOf({ scoreWeights: only('skills'), blockerCap: 20 }), { weights: only('skills'), cap: 20 });
  assert.deepEqual(formulaOf(undefined), { weights: DEFAULT_WEIGHTS, cap: 39 });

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
  assert.deepEqual(formulaOf(repo.getSettings().ai), { weights: DEFAULT_WEIGHTS, cap: 39 });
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
