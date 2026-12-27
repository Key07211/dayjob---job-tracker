import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { SYSTEM_PROMPT } from '../server/assistant/prompt.mjs';
import { DEFAULT_WEIGHTS, shareShown, shares } from '../server/jobs/scoring/formula.mjs';

// 助手改评分公式: the assistant reads the score formula and sets it to what the user asks for; the scores Dayjob
// has follow at once, with no AI call, and the change can be taken back.
const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const PARTS = { skills: 90, experience: 80, level: 70, domain: 60, education: null, logistics: 100 };

// A stand-in engine: "call:<tool> <json>" runs that tool.
function scripted(id) {
  const results = [];
  return {
    id, results,
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send({ text, callTool, onRound, onText }) {
      const said = text.split(/<\/earlier_conversation>|<\/dayjob_note>/).at(-1).trim();
      onRound();
      const wanted = /^call:(\w+)\s*(\{.*\})?$/s.exec(said);
      if (!wanted) { onText(`Echo: ${said}`); return { usage: USAGE, model: 'test-model', rounds: 1 }; }
      const outcome = await callTool(wanted[1], JSON.parse(wanted[2] || '{}'));
      results.push({ ok: outcome.ok, value: JSON.parse(outcome.content) });
      onText(outcome.ok ? 'Done.' : 'Failed.');
      return { usage: USAGE, model: 'test-model', rounds: 2 };
    },
  };
}

async function start({ onSettings } = {}) {
  const engines = { 'claude-cli': scripted('claude-cli'), 'anthropic-api': scripted('anthropic-api') };
  const scored = [];
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), notify: () => {}, log: () => {},
    detectJobspy: async () => ({ available: false }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { scored.push(1); throw new Error('No scoring in these tests.'); } } },
    assistantEngines: engines, ...(onSettings ? { onSettings } : {}) });
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const writeHeaders = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const call = async (pathname, { method = 'GET', body } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: method === 'GET' ? {} : writeHeaders, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const chat = async text => {
    const response = await fetch(`${url}/api/assistant/chat`, { method: 'POST', headers: writeHeaders, body: JSON.stringify({ text }) });
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    const done = events.find(event => event.type === 'tool' && event.phase === 'done');
    return { id: events.at(-1).conversation.id, tool: done?.tool || null, done };
  };
  const last = () => engines['claude-cli'].results.at(-1).value;
  return { app, call, chat, last, scored };
}

test('a share is shown the same everywhere: one decimal, none when it is whole', () => {
  const said = weights => Object.values(shares(weights)).map(shareShown);
  assert.deepEqual(said(DEFAULT_WEIGHTS), [30, 25, 15, 10, 10, 10]);
  // One box changed (location 10 -> 5): every other coefficient moves, and the line shows it.
  assert.deepEqual(said({ ...DEFAULT_WEIGHTS, logistics: 5 }), [31.6, 26.3, 15.8, 10.5, 10.5, 5.3]);
  assert.deepEqual(said({ ...DEFAULT_WEIGHTS, education: 0 }), [33.3, 27.8, 16.7, 11.1, 0, 11.1]);
  assert.deepEqual(said({ skills: 1, experience: 1, level: 0, domain: 0, education: 0, logistics: 0 }), [50, 50, 0, 0, 0, 0]);
});

test('the assistant reads the score formula and sets it to what the user asks for', async t => {
  const told = [];
  const { app, call, chat, last, scored } = await start({ onSettings: settings => told.push(settings.ai.scoreWeights.skills) });
  t.after(() => app.close());
  const tools = (await call('/api/assistant')).body;
  assert.ok(!tools.error);
  assert.match(SYSTEM_PROMPT, /set_score_formula/);
  assert.match(SYSTEM_PROMPT, /change settings other than the score formula/);
  assert.match(SYSTEM_PROMPT, /Do not change it on your own/);

  const resume = app.repo.addResume({ name: 'cv', mime: 'text/plain', size: 1, text: `Jane Doe, Data Scientist\n${'Python, SQL, PyTorch, forecasting. '.repeat(12)}` });
  const job = key => app.repo.upsertPosting(posting({ site: 'linkedin', externalId: key, title: `Analyst ${key}`, company: 'Nimbus', jobUrl: `https://nimbus.example/jobs/${key}`, description: 'SQL and Python.' })).id;
  const base = { summary: 's', strengths: [], gaps: [], missingKeywords: [], provider: 'claude-cli' };
  const [first, second, whole] = [job('a'), job('b'), job('c')];
  app.repo.saveScore(first, resume.id, { ...base, score: 82, verdict: 'good', parts: PARTS, blocker: false });
  app.repo.saveScore(second, resume.id, { ...base, score: 39, verdict: 'weak', parts: PARTS, blocker: true });
  app.repo.saveScore(whole, resume.id, { ...base, score: 91, verdict: 'strong' });

  const read = await chat('call:get_score_formula {}');
  assert.equal(read.tool.view, 'settings');
  assert.equal(read.tool.undoable, false);
  assert.deepEqual(last().weights, DEFAULT_WEIGHTS);
  assert.deepEqual(last().shares, { skills: 30, experience: 25, level: 15, domain: 10, education: 10, logistics: 10 });
  assert.deepEqual([last().blockerCap, last().adjustMax, last().defaults.weights, last().bands], [39, 15, DEFAULT_WEIGHTS, { strong: 85, good: 65, stretch: 40, weak: 0 }]);

  // "Skills should count for half, and ignore education": the parts named change, the others keep their weights.
  const set = await chat('call:set_score_formula {"weights":{"skills":55,"education":0}}');
  const result = last();
  assert.deepEqual(result.before.weights, DEFAULT_WEIGHTS);
  assert.deepEqual(result.after.weights, { skills: 55, experience: 25, level: 15, domain: 10, education: 0, logistics: 10 });
  assert.deepEqual(result.after.shares, { skills: 47.8, experience: 21.7, level: 13, domain: 8.7, education: 0, logistics: 8.7 });
  assert.equal(result.rescored, 1, 'the capped score and the one without parts stay as they are');
  assert.deepEqual([app.repo.getScore(first, resume.id).score, app.repo.getScore(second, resume.id).score, app.repo.getScore(whole, resume.id).score], [83, 39, 91]);
  assert.equal(scored.length, 0, 'no AI is asked');
  assert.equal(set.tool.view, 'settings');
  assert.equal(set.tool.undoable, true);
  assert.equal(set.done.changed, true);
  assert.deepEqual(set.done.ui, { settings: true }, 'the window reads the settings again');
  assert.equal(set.tool.label[0], '改了评分公式：技能 47.8%、经验 21.7%、级别 13%、领域 8.7%、地点与身份 8.7%');
  assert.equal(set.tool.label[1], 'Changed the score formula: skills 47.8%, experience 21.7%, level 13%, domain 8.7%, location & authorization 8.7%');
  assert.deepEqual(told, [55]);
  assert.deepEqual((await call('/api/bootstrap')).body.settings.ai.scoreWeights.skills, 55);

  // Taken back with one click: the formula and the scores are as they were.
  assert.equal((await call(`/api/assistant/conversations/${set.id}/undo`, { method: 'POST', body: { actionId: set.tool.id } })).status, 200);
  assert.deepEqual(app.repo.getSettings().ai.scoreWeights, DEFAULT_WEIGHTS);
  assert.equal(app.repo.getScore(first, resume.id).score, 82);
  assert.deepEqual(told, [55, 30]);

  // The cap and the range, without a weight.
  await chat('call:set_score_formula {"blockerCap":50,"adjustMax":0}');
  assert.deepEqual([last().after.blockerCap, last().after.adjustMax, last().after.weights, last().rescored], [50, 0, DEFAULT_WEIGHTS, 1]);
  assert.equal(app.repo.getScore(second, resume.id).score, 50);
  const ai = app.repo.getSettings().ai;
  assert.deepEqual([ai.blockerCap, ai.scoreAdjust, ai.maxPerRun, ai.provider], [50, 0, 40, 'claude-cli'], 'nothing else in the settings moves');

  // Exact shares: all six, adding up to 100.
  await chat('call:set_score_formula {"weights":{"skills":50,"experience":20,"level":10,"domain":10,"education":5,"logistics":5}}');
  assert.deepEqual(last().after.shares, { skills: 50, experience: 20, level: 10, domain: 10, education: 5, logistics: 5 });

  // The same again changes nothing, and there is nothing to take back.
  const again = await chat('call:set_score_formula {"weights":{"skills":50}}');
  assert.equal(last().unchanged, true);
  assert.deepEqual([again.tool.undoable, again.done.changed, again.tool.label[1]], [false, false, 'The score formula is unchanged']);

  // Back to the defaults, with one thing on top.
  const reset = await chat('call:set_score_formula {"reset":true,"weights":{"logistics":0}}');
  assert.deepEqual(last().after.weights, { ...DEFAULT_WEIGHTS, logistics: 0 });
  assert.deepEqual([last().after.blockerCap, last().after.adjustMax], [39, 15]);
  // Changed by hand since: taking it back would overwrite that, so it is refused.
  app.repo.updateSettings({ ai: { blockerCap: 45 } });
  assert.equal((await call(`/api/assistant/conversations/${reset.id}/undo`, { method: 'POST', body: { actionId: reset.tool.id } })).status, 409);
  assert.equal(app.repo.getSettings().ai.scoreWeights.logistics, 0);

  // What the page's boxes refuse, the tool refuses.
  await chat('call:set_score_formula {}');
  assert.match(last().error, /Say what to change/);
  await chat('call:set_score_formula {"weights":{"skills":0,"experience":0,"level":0,"domain":0,"education":0,"logistics":0}}');
  assert.match(last().error, /above zero/);
  await chat('call:set_score_formula {"weights":{"skills":101}}');
  assert.match(last().error, /Invalid input/);
  await chat('call:set_score_formula {"weights":{"charm":10}}');
  assert.match(last().error, /Invalid input/);
  await chat('call:set_score_formula {"adjustMax":31}');
  assert.match(last().error, /Invalid input/);
  await chat('call:set_score_formula {"provider":"anthropic-api"}');
  assert.match(last().error, /Invalid input/, 'no other setting can be reached through it');
  assert.equal(app.repo.getSettings().ai.scoreWeights.logistics, 0);
});
