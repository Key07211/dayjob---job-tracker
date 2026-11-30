import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { fixture } from './helpers.mjs';

// 跑腿 and 长列表: the main model plans, a helper model fills in, Dayjob's code checks; and a long list answers with
// its closest options. No model is called: the engines are stand-ins that play their part.
const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const PAGE = { url: 'https://jobs.example.com/apply/42', title: 'Apply · Data Analyst' };
const COUNTRIES = fixture('countries.txt').trim().split('\n');

// A stand-in engine: "call:<tool> <json>" runs that tool, and the result is kept.
function scripted(id) {
  const results = [];
  return {
    id, results, sent: [],
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send(request) {
      this.sent.push(request);
      const { text, callTool, onRound, onText, onStep = () => {} } = request;
      const said = text.split(/<\/earlier_conversation>|<\/dayjob_note>/).at(-1).trim();
      onRound();
      onStep({ model: 'claude-opus-5-5', usage: USAGE });
      const wanted = /^call:(\w+)\s*(\{.*\})?$/s.exec(said);
      if (!wanted) { onText(`Echo: ${said}`); return { usage: USAGE, model: 'claude-opus-5-5', rounds: 1 }; }
      const outcome = await callTool(wanted[1], JSON.parse(wanted[2] || '{}'));
      results.push({ ok: outcome.ok, content: outcome.content, value: JSON.parse(outcome.content), outcome });
      onStep({ model: 'claude-opus-5-5', usage: USAGE });
      onText(outcome.ok ? 'Done.' : 'Failed.');
      return { usage: USAGE, model: 'claude-opus-5-5', rounds: 2 };
    },
  };
}

// A stand-in for the Dayjob browser: it keeps what it was asked and answers from `answers`.
function fakeBrowser(answers = {}) {
  const calls = [];
  return { calls, answers, async run(action, input, context) {
    calls.push({ action, input, context });
    const answer = answers[action];
    const value = typeof answer === 'function' ? await answer(input, context) : answer;
    return { ...(value || {}), page: { ...PAGE } };
  } };
}

async function start({ browser, engines: given } = {}) {
  const engines = given || { 'claude-cli': scripted('claude-cli'), 'anthropic-api': scripted('anthropic-api') };
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), notify: () => {}, log: () => {},
    detectJobspy: async () => ({ available: false }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('No scoring in these tests.'); } } },
    assistantEngines: engines, ...(browser ? { browser } : {}) });
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const writeHeaders = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const call = async (pathname, { method = 'GET', body } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: method === 'GET' ? {} : writeHeaders, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const chat = async (text, conversationId) => {
    const response = await fetch(`${url}/api/assistant/chat`, { method: 'POST', headers: writeHeaders, body: JSON.stringify({ text, conversationId }) });
    const events = (await response.text()).trim().split('\n').map(line => JSON.parse(line));
    return { events, id: events.at(-1).conversation.id, reply: events.at(-1).conversation.turns.at(-1) };
  };
  const add = key => app.repo.upsertPosting(posting({ site: 'linkedin', externalId: key, title: `Data Analyst ${key}`, company: `Northwind ${key}`, jobUrl: `https://www.linkedin.com/jobs/view/${key}`,
    description: 'Analyse product data with SQL and Python.' }));
  return { app, url, call, chat, engines, add };
}
const last = engines => engines['claude-cli'].results.at(-1);

test('a long list answers with the options closest to the wanted value, and how many it has', async t => {
  const browser = fakeBrowser({ options: input => ({ dropdowns: (input.refs || ['e7']).map(ref => (ref === 'e9' ? { ref, name: 'Remote?', options: ['Yes', 'No'] }
    : ref === 'e8' ? { ref, name: 'School', note: 'It lists nothing until something is typed: it is searched.' } : { ref, name: 'Country', options: input.all ? COUNTRIES : COUNTRIES.slice(0, 40), ...(input.all ? {} : { more: 210 }) })) }) });
  const { app, chat, engines } = await start({ browser });
  t.after(() => app.close());
  await chat('call:browser_options {"refs":["e7","e8","e9"],"wanted":"USA"}');
  const narrowed = last(engines).value;
  assert.equal(browser.calls.at(-1).input.all, true, 'every option is read for the ranking');
  assert.deepEqual(narrowed.dropdowns[0], { ref: 'e7', name: 'Country', closest: ['United States', 'Virgin Islands, U.S.'], of: 250 });
  assert.deepEqual(narrowed.dropdowns[1], { ref: 'e8', name: 'School', note: 'It lists nothing until something is typed: it is searched.' });
  assert.deepEqual(narrowed.dropdowns[2], { ref: 'e9', name: 'Remote?', closest: [], of: 2 });
  await chat('call:browser_options {"refs":["e7"],"wanted":"united states"}');
  assert.equal(last(engines).value.dropdowns[0].exact, 'United States');
  assert.deepEqual(last(engines).value.dropdowns[0].closest.slice(0, 2), ['United States', 'United States Minor Outlying Islands']);
  // Without wanted, as before: the first 40, and how many more.
  await chat('call:browser_options {"refs":["e7"]}');
  assert.equal(last(engines).value.dropdowns[0].options.length, 40);
  assert.equal(last(engines).value.dropdowns[0].more, 210);
  assert.equal(browser.calls.at(-1).input.all, undefined);
  await chat('call:browser_options {"wanted":"USA"}');
  assert.match(last(engines).value.error, /refs/);
});

test('a choice that finds no option like it gives the closest ones back, and takes none of them', async t => {
  const refuse = () => { throw Object.assign(new Error('No option like that in e7. Options: Afghanistan | Åland Islands'), { status: 409,
    choices: { option: 'USA', options: COUNTRIES, count: 250, short: 'No option like “USA” in e7 (“Country”), which has 250 options.' } }); };
  const browser = fakeBrowser({ select: refuse, answers: () => ({ answered: 1, failed: 1, answers: [{ ref: 'e2', name: 'Name', value: 'Mei' },
    { ref: 'e7', name: 'Country', error: 'No option like “United” in e7 (“Country”). Options: …', choices: { option: 'United', options: COUNTRIES, count: 250 } }] }) });
  const { app, chat, engines } = await start({ browser });
  t.after(() => app.close());
  await chat('call:browser_select {"ref":"e7","option":"USA"}');
  assert.equal(last(engines).value.error, 'No option like “USA” in e7 (“Country”), which has 250 options. Closest to “USA” (of 250): United States | Virgin Islands, U.S.. None of them is chosen for you: choose again with the one meant, as it reads.');
  await chat('call:browser_answers {"answers":[{"ref":"e2","value":"Mei"},{"ref":"e7","value":"United"}]}');
  const entry = last(engines).value.answers[1];
  assert.match(entry.error, /^No option like “United” in e7 \(“Country”\)\. Options: … Closest to “United” \(of 250\): United States \| United Kingdom \| United Arab Emirates \| United States Minor Outlying Islands/);
  assert.equal(entry.choices, undefined, 'the options found are not handed on whole');
});
