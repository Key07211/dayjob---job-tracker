import { ANTIGRAVITY_MODELS, ASSISTANT_ENGINES } from '../server/jobs/scoring/models.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { fixture } from './helpers.mjs';
import { HELPER_SYSTEM, HELPER_TOOLS } from '../server/assistant/helper.mjs';
import { createApiEngine } from '../server/assistant/engine-api.mjs';
import { SYSTEM_PROMPT } from '../server/assistant/prompt.mjs';

// 跑腿 and 长列表: the main model plans, a helper model fills in, Dayjob's code checks; and a long list answers with
// its closest options. No model is called: the engines are stand-ins that play their part.
const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const PAGE = { url: 'https://jobs.example.com/apply/42', title: 'Apply · Data Analyst' };
// On Windows git may hand the file out with CRLF line ends.
const COUNTRIES = fixture('countries.txt').trim().split(/\r?\n/);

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
      // As the real engines do: a stopped reply ends here.
      if (request.signal?.aborted) throw request.signal.reason || new Error('Stopped.');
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
    return { page: { ...PAGE }, ...(value || {}) };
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

// What Dayjob reads back from a form (the "values" of desktop/browser.cjs).
const FORM = (changes = {}) => ({ fields: [
  { ref: 'e1', label: 'First name', kind: 'text', value: 'Mei', required: true },
  { ref: 'e2', label: 'Country', kind: 'choice', value: changes.country ?? 'United States', required: true },
  { ref: 'e3', label: 'I agree', kind: 'check', checked: true },
  { ref: 'e4', label: 'Password', kind: 'secret', filled: true },
  { ref: 'e5', label: 'Salary', kind: 'text', required: true },
], shown: Object.fromEntries((changes.names || []).map(name => [name, changes.shown ?? true])) });
const PLAN = { fields: [{ label: 'First name', ref: 'e1', value: 'Mei' }, { label: 'Country', ref: 'e2', value: 'United States' }, { label: 'I agree', ref: 'e3', checked: true },
  { label: 'Salary', ref: 'e5', value: '80000' }], resume: true };

test('browser_check_plan reads the form itself and says only what differs; its values stay out of the feedback file and the bill', async t => {
  let form = FORM();
  const browser = fakeBrowser({ values: input => ({ ...form, shown: Object.fromEntries(input.names.map(name => [name, true])) }),
    upload: () => ({ uploaded: { resume: 'Mei Lin Resume.pdf', field: 'Resume' } }) });
  const { app, chat, call, engines } = await start({ browser });
  t.after(() => app.close());
  const first = await chat(`call:browser_check_plan ${JSON.stringify(PLAN)}`);
  // No file went in here, and no resume is kept: the resume is "no file went in".
  assert.deepEqual(last(engines).value, { check: '3 of 5 match', differ: [{ label: 'Salary', ref: 'e5', planned: '80000', actual: null, why: 'empty' }],
    uploads: [{ what: 'resume', names: [], why: 'no file went in' }] });
  assert.deepEqual(browser.calls.at(-1).input, { names: [] });
  await chat('call:browser_upload_resume {}', first.id);
  form = { ...FORM(), fields: FORM().fields.map(field => (field.ref === 'e5' ? { ...field, value: '80,000' } : field)) };
  await chat(`call:browser_check_plan ${JSON.stringify(PLAN)}`, first.id);
  assert.deepEqual(browser.calls.at(-1).input, { names: ['Mei Lin Resume.pdf'] }, 'the file is looked for by the name it went in with');
  assert.deepEqual(last(engines).value, { check: 'all 5 match' });
  form = FORM({ country: 'United States Minor Outlying Islands' });
  const third = await chat(`call:browser_check_plan ${JSON.stringify(PLAN)}`, first.id);
  assert.equal(last(engines).value.check, '3 of 5 match');
  assert.deepEqual(last(engines).value.differ.map(item => [item.label, item.planned, item.actual]), [['Country', 'United States', 'United States Minor Outlying Islands'], ['Salary', '80000', null]]);
  assert.equal(third.reply.tools[0].label[1], 'Checked the form: 3 of 5 match');
  // A mismatch is an answer, not a failure: nothing of it goes to the feedback file.
  assert.ok(!JSON.stringify((await call('/api/assistant/feedback')).body).includes('Minor Outlying'));
  // An empty plan is refused before anything is read.
  await chat('call:browser_check_plan {}', first.id);
  assert.match(last(engines).value.error, /nothing to fill in/);
});

test('each message carries the current terms setting independently of who sends', async t => {
  const { app, call, chat, engines } = await start({ browser: fakeBrowser() });
  t.after(() => app.close());
  let id;
  for (const apply of ['confirm', 'takeover']) for (const acceptTerms of [true, false]) {
    await call('/api/assistant/settings', { method: 'PATCH', body: { apply, acceptTerms } });
    id = (await chat('Continue', id)).id;
    const { text, notes } = engines[app.repo.getMeta('assistant').engine].sent.at(-1);
    assert.ok(text.includes(notes));
    assert.match(notes, /privacy policy or notice.*processing of application data.*answers are true.*name or initials.*date/);
    assert.match(notes, /optional boxes unticked.*marketing.*newsletters.*SMS.*talent community/);
    assert.match(notes, /work permit.*criminal record.*non-compete.*question.*profile or memory.*ask the user/);
    assert.match(notes, /Never click a payment or attempt a human check/);
    if (acceptTerms) assert.match(notes, /Accept required terms: on.*without asking or stopping.*scroll.*final report/);
    else assert.match(notes, /Accept required terms: off.*one message.*approval before ticking or signing/);
  }
});

test('the steps for applying put the helper first: a form goes to browser_fill_plan before any other filling tool', () => {
  const step = SYSTEM_PROMPT.split('\n').find(line => line.startsWith('5. '));
  assert.match(step, /your first filling call is browser_fill_plan\. Not browser_answers/);
  assert.match(step, /On the form's next page, write a new plan/);
  // The helper comes before the words about answering the fields oneself, which hold only without it.
  assert.ok(step.indexOf('your first filling call is browser_fill_plan') < step.indexOf('Without browser_fill_plan among your tools, you fill in yourself'));
  assert.ok(step.indexOf('Without browser_fill_plan among your tools') < step.indexOf('browser_answers takes every field'));
});

test('with the helper model off, the plan tools are not offered and cannot be called', async t => {
  const browser = fakeBrowser({ values: () => FORM() });
  const { app, chat, call, engines } = await start({ browser });
  t.after(() => app.close());
  assert.equal((await call('/api/assistant')).body.settings.helper, 'claude-haiku-5-5', 'on by default');
  await chat('hello');
  assert.ok(engines['claude-cli'].sent.at(-1).tools.some(tool => tool.name === 'browser_check_plan'));
  // While the helper is on, every message says so, and that a form goes to browser_fill_plan first.
  assert.match(engines['claude-cli'].sent.at(-1).text, /<dayjob_note>[\s\S]*Helper model: on\. When you fill in a form, browser_fill_plan comes first[\s\S]*<\/dayjob_note>/);
  assert.equal((await call('/api/assistant/settings', { method: 'PATCH', body: { helper: 'off' } })).body.helper, 'off');
  assert.equal((await call('/api/assistant/settings', { method: 'PATCH', body: { helper: 'claude-opus-5-5' } })).status, 400);
  await chat('hello again');
  const offered = engines['claude-cli'].sent.at(-1).tools.map(tool => tool.name);
  assert.ok(!offered.includes('browser_check_plan') && !offered.includes('browser_fill_plan'));
  assert.doesNotMatch(engines['claude-cli'].sent.at(-1).text, /Helper model/);
  assert.ok(!(await call('/api/assistant')).body.tools.some(tool => tool.name.endsWith('_plan')));
  await chat(`call:browser_check_plan ${JSON.stringify(PLAN)}`);
  assert.equal(last(engines).value.error, 'There is no tool named browser_check_plan.');
  assert.ok(!browser.calls.some(item => item.action === 'values'));
});

// ---------- 跑腿: the helper run ----------
// The main engine plays "call:" messages; a conversation with the helper's system prompt is played by `play`, which
// gets the request as the engine would (its tools, its model, callTool, onStep, onText, signal).
const HUSAGE = { inputTokens: 900, outputTokens: 30, cacheReadTokens: 0, cacheWriteTokens: 0 };
function playing(play) {
  const engine = scripted('claude-cli');
  const main = engine.send.bind(engine);
  Object.assign(engine, { helpers: [], closed: [], tokens: new Map() });
  engine.conversationFor = token => engine.tokens.get(token) || null;
  engine.close = id => { engine.closed.push(id); };
  engine.hold = () => {};
  engine.send = async request => {
    if (request.system !== HELPER_SYSTEM) return main(request);
    engine.helpers.push(request);
    return play(request, engine);
  };
  return engine;
}
const FILLED = { fields: [
  { ref: 'e1', label: 'First name', kind: 'text', value: 'Mei', required: true },
  { ref: 'e2', label: 'Country', kind: 'choice', value: 'United States', required: true },
  { ref: 'e3', label: 'I agree', kind: 'check', checked: true },
] };
const HPLAN = { fields: [{ label: 'First name', ref: 'e1', value: 'Mei' }, { label: 'Country', ref: 'e2', value: 'United States' }, { label: 'I agree', ref: 'e3', checked: true }],
  resume: true, next: { text: 'Next' } };
function formBrowser(extra = {}) {
  const state = { form: { fields: FILLED.fields.map(field => ({ ...field, value: field.kind === 'text' || field.kind === 'choice' ? '' : undefined, checked: field.kind === 'check' ? false : undefined })) } };
  const browser = fakeBrowser({
    answers: input => {
      for (const answer of input.answers) Object.assign(state.form.fields.find(field => field.ref === answer.ref), answer.checked !== undefined ? { checked: answer.checked } : { value: answer.value });
      return { answered: input.answers.length, failed: 0, answers: input.answers };
    },
    upload: () => { state.uploaded = true; return { uploaded: { resume: 'Mei Lin Resume.pdf', field: 'Resume' } }; },
    values: input => ({ ...state.form, shown: Object.fromEntries(input.names.map(name => [name, Boolean(state.uploaded)])) }),
    click: (input, context) => {
      if (context.helper && input.text === 'Submit application') throw Object.assign(new Error('Nothing happened: “Submit application” would send or submit something, and this step only fills in.'), { status: 403 });
      return { clicked: { name: input.text || input.ref }, page: { title: 'Step 2 of 3', url: 'https://jobs.example.com/apply/42/2' } };
    },
    ...extra,
  });
  return { browser, state };
}
const doneHelper = async ({ callTool, onStep, onText, model }) => {
  onStep({ model, usage: HUSAGE });
  await callTool('browser_answers', { answers: [{ ref: 'e1', value: 'Mei' }, { ref: 'e2', value: 'United States' }, { ref: 'e3', checked: true }] });
  onStep({ model, usage: { ...HUSAGE, cacheReadTokens: 900 } });
  await callTool('browser_upload_resume', {});
  onStep({ model, usage: { ...HUSAGE, cacheReadTokens: 1800 } });
  onText('DONE');
  return { usage: HUSAGE, model, rounds: 3 };
};
const withEngine = engine => ({ 'claude-cli': engine, 'anthropic-api': scripted('anthropic-api') });

test('the helper carries a plan out, Dayjob checks it and goes on to the next page; every request is a helper step of the reply', async t => {
  const { browser } = formBrowser();
  const engine = playing(doneHelper);
  const { app, chat } = await start({ browser, engines: withEngine(engine) });
  t.after(() => app.close());
  const { reply } = await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  const result = last({ 'claude-cli': engine }).value;
  assert.deepEqual(result, { check: 'all 4 match', helper: [{ model: 'claude-haiku-5-5', ended: 'done', rounds: 3 }],
    next: { clicked: 'Next', page: { title: 'Step 2 of 3', url: 'https://jobs.example.com/apply/42/2' }, note: 'Read the new page before planning it.' } });
  // The helper: a conversation of its own, on the same engine, with the helper model, its own prompt, and only its tools.
  const asked = engine.helpers[0];
  assert.equal(asked.model, 'claude-haiku-5-5');
  assert.match(asked.id, /^helper-/);
  assert.deepEqual(asked.tools.map(tool => tool.name).sort(), [...HELPER_TOOLS].sort());
  assert.ok(!asked.text.includes('Next'), 'the helper is not told of the next button: Dayjob clicks it');
  assert.ok(engine.closed.includes(asked.id), 'its conversation is let go of afterwards');
  // Its calls ran in the browser as the helper's; Dayjob's click on next was its own, and never sends.
  const helperCalls = browser.calls.filter(item => ['answers', 'upload'].includes(item.action));
  assert.ok(helperCalls.length === 2 && helperCalls.every(item => item.context.helper === true));
  const next = browser.calls.find(item => item.action === 'click');
  assert.equal(next.context.noSend, true);
  assert.equal(next.context.helper, undefined);
  // On the reply: the helper's calls like any other, each on the helper step that asked for it, and the helper's
  // requests as steps of kind 'helper' with its model.
  assert.deepEqual(reply.tools.map(tool => tool.name), ['browser_answers', 'browser_upload_resume', 'browser_fill_plan']);
  assert.deepEqual(reply.steps.map(step => [step.n, step.kind || 'reply', step.model]), [[1, 'reply', 'claude-opus-5-5'], [2, 'helper', 'claude-haiku-5-5'], [3, 'helper', 'claude-haiku-5-5'],
    [4, 'helper', 'claude-haiku-5-5'], [5, 'reply', 'claude-opus-5-5']]);
  assert.deepEqual(reply.tools.map(tool => tool.stepNo), [2, 3, 1]);
  assert.equal(new Set(reply.steps.filter(step => step.kind === 'helper').map(step => step.run)).size, 1);
  assert.deepEqual(reply.steps[1].tools, ['browser_answers']);
  // Logged in the step table with the kind and the helper's model.
  const logged = app.repo.listSteps([...app.assistant.conversations.keys()][0]);
  assert.ok(logged.some(step => step.kind === 'helper' && step.model === 'claude-haiku-5-5'));
});

test('the helper stops at what the plan does not settle, and the check says what is left', async t => {
  const { browser } = formBrowser();
  const engine = playing(async ({ callTool, onStep, onText, model }) => {
    onStep({ model, usage: HUSAGE });
    await callTool('browser_answers', { answers: [{ ref: 'e1', value: 'Mei' }, { ref: 'e3', checked: true }] });
    onStep({ model, usage: HUSAGE });
    onText('LEFT Country: no option is “United Statess” as written\nLEFT Salary: not in the plan');
    return { usage: HUSAGE, model, rounds: 2 };
  });
  const { app, chat } = await start({ browser, engines: withEngine(engine) });
  t.after(() => app.close());
  await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  const result = last({ 'claude-cli': engine }).value;
  assert.equal(engine.helpers.length, 1, 'a helper that stopped on purpose is not tried again');
  assert.deepEqual(result.helper, [{ model: 'claude-haiku-5-5', ended: 'left', rounds: 2, left: ['Country: no option is “United Statess” as written', 'Salary: not in the plan'] }]);
  assert.equal(result.check, '2 of 4 match');
  assert.deepEqual(result.differ, [{ label: 'Country', ref: 'e2', planned: 'United States', actual: null, why: 'empty' }]);
  assert.deepEqual(result.uploads, [{ what: 'resume', names: [], why: 'no file went in' }]);
  assert.deepEqual(result.next, { notClicked: 'Dayjob goes on to the next page only when everything matches.' });
  assert.ok(!browser.calls.some(item => item.action === 'click'));
});

for (const engineId of ASSISTANT_ENGINES) test(engineId + ' the helper cannot send, nor use a tool that is not its own', async t => {
  const { browser } = formBrowser();
  const tried = [];
  const engine = playing(async ({ callTool, onStep, onText, model }) => {
    onStep({ model, usage: HUSAGE });
    for (const [name, input] of [['browser_sign_in', {}], ['update_profile', { salary: '1' }], ['remember', { text: 'x' }], ['browser_open', { url: 'https://elsewhere.example.com' }],
      ['browser_navigate', { action: 'back' }], ['start_applications', { ids: ['x'] }], ['report_application', { outcome: 'failed' }], ['browser_mail_code', {}], ['browser_sign_up', {}],
      ['browser_click', { text: 'Submit application' }], ['browser_answers', { answers: [{ ref: 'e1', value: 'Mei' }] }]]) tried.push([name, await callTool(name, input)]);
    onStep({ model, usage: HUSAGE });
    onText('LEFT Country: not done');
    return { usage: HUSAGE, model, rounds: 2 };
  });
  engine.id = engineId;
  const engines = { 'claude-cli': scripted('claude-cli'), [engineId]: engine };
  const { app, chat, call } = await start({ browser, engines });
  t.after(() => app.close());
  const model = { 'antigravity-cli': ANTIGRAVITY_MODELS[0].id, 'codex-cli': 'gpt-6.1-terra', 'gemini-cli': 'gemini-helium', 'openai-api': 'gpt-6-luna', 'gemini-api': 'gemini-helium', 'compatible-api': 'example/model' }[engineId] || 'claude-haiku-5-5';
  assert.equal((await call('/api/assistant/settings', { method: 'PATCH', body: { helper: engineId + '|' + model } })).status, 200);
  const before = app.repo.getSettings().applicant.salary;
  await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  for (const [name, outcome] of tried.slice(0, 9)) {
    assert.equal(outcome.ok, false, name);
    assert.match(JSON.parse(outcome.content).error, /^The helper cannot use /, name);
  }
  const [, send] = tried[9];
  assert.equal(send.ok, false);
  assert.match(JSON.parse(send.content).error, /would send or submit something/);
  assert.equal(tried[10][1].ok, true);
  assert.equal(app.repo.getSettings().applicant.salary, before);
  assert.deepEqual(browser.calls.map(item => item.action).filter(action => !['values'].includes(action)), ['click', 'answers'], 'nothing else reached the browser');
});

test('a helper that breaks off is tried once more with Claude Sonnet 5.6, and one that runs out of rounds counts as broken off', async t => {
  const { browser } = formBrowser();
  const engine = playing(async ({ callTool, onStep, onText, model, signal }) => {
    if (model === 'claude-haiku-5-5') {
      // Round after round without an end: stopped at 25.
      for (let round = 0; round < 40; round += 1) {
        if (signal.aborted) throw signal.reason;
        onStep({ model, usage: HUSAGE });
        await callTool('browser_read', {});
      }
      onText('DONE');
      return { usage: HUSAGE, model, rounds: 40 };
    }
    return doneHelper({ callTool, onStep, onText, model });
  });
  browser.answers.read = () => ({ elements: [] });
  const { app, chat } = await start({ browser, engines: withEngine(engine) });
  t.after(() => app.close());
  const { reply } = await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  const result = last({ 'claude-cli': engine }).value;
  assert.deepEqual(engine.helpers.map(item => item.model), ['claude-haiku-5-5', 'claude-sonnet-5-6']);
  assert.deepEqual(result.helper.map(item => [item.model, item.ended, item.rounds]), [['claude-haiku-5-5', 'broke', 25], ['claude-sonnet-5-6', 'done', 3]]);
  assert.match(result.helper[0].why, /25 rounds/);
  assert.equal(result.check, 'all 4 match');
  const helperSteps = reply.steps.filter(step => step.kind === 'helper');
  assert.equal(helperSteps.length, 28);
  assert.equal(new Set(helperSteps.map(step => step.run)).size, 2, 'each run of a helper is told apart');
  assert.deepEqual([...new Set(helperSteps.map(step => step.model))], ['claude-haiku-5-5', 'claude-sonnet-5-6']);
});

test('a helper that did nothing, or failed, is tried again with Sonnet; a Sonnet helper is not tried twice', async t => {
  const { browser } = formBrowser();
  let mode = 'nothing';
  const engine = playing(async ({ onStep, onText, model }) => {
    onStep({ model, usage: HUSAGE });
    if (mode === 'error') throw new Error('The helper fell over.');
    onText('DONE');
    return { usage: HUSAGE, model, rounds: 1 };
  });
  const { app, chat, call } = await start({ browser, engines: withEngine(engine) });
  t.after(() => app.close());
  await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  let result = last({ 'claude-cli': engine }).value;
  assert.deepEqual(result.helper.map(item => [item.model, item.ended, item.why]), [['claude-haiku-5-5', 'broke', 'it did nothing'], ['claude-sonnet-5-6', 'broke', 'it did nothing']]);
  assert.equal(result.check, '0 of 4 match');
  mode = 'error';
  await call('/api/assistant/settings', { method: 'PATCH', body: { helper: 'claude-sonnet-5-5' } });
  await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  result = last({ 'claude-cli': engine }).value;
  assert.deepEqual(result.helper.map(item => [item.model, item.ended, item.why]), [['claude-sonnet-5-5', 'broke', 'it ran into a problem']]);
});

test('the parent\'s stop button stops the helper', async t => {
  const { browser } = formBrowser();
  let started = false;
  let stoppedWith = null;
  const engine = playing(({ onStep, model, signal }) => new Promise((resolve, reject) => {
    onStep({ model, usage: HUSAGE });
    started = true;
    signal.addEventListener('abort', () => { stoppedWith = signal.reason; reject(signal.reason); }, { once: true });
  }));
  const { app, url, call } = await start({ browser, engines: withEngine(engine) });
  t.after(() => app.close());
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const controller = new AbortController();
  const replying = fetch(`${url}/api/assistant/chat`, { method: 'POST', signal: controller.signal, headers: { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken },
    body: JSON.stringify({ text: `call:browser_fill_plan ${JSON.stringify(HPLAN)}` }) }).then(response => response.text()).catch(() => 'aborted');
  for (let wait = 0; wait < 100 && !started; wait += 1) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(started);
  const [id] = app.assistant.conversations.keys();
  assert.equal((await call(`/api/assistant/conversations/${id}/stop`, { method: 'POST' })).status, 200);
  controller.abort();
  await replying;
  for (let wait = 0; wait < 100 && !stoppedWith; wait += 1) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(stoppedWith, 'the helper\'s signal was aborted');
  const conversation = [...app.assistant.conversations.values()][0];
  for (let wait = 0; wait < 100 && conversation.flight; wait += 1) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(conversation.turns.at(-1).stopped, true);
  assert.ok(!browser.calls.some(item => item.action === 'values'), 'nothing is checked or clicked after a stop');
  assert.ok(engine.closed.includes(engine.helpers[0].id));
});

test('on Claude Code the helper\'s process is offered only the helper\'s tools over MCP, run on the parent\'s reply', async t => {
  const { browser } = formBrowser();
  let listed = null;
  let called = null;
  let base = '';
  const engine = playing(async ({ id, onStep, onText, model }, self) => {
    self.tokens.set('tok-helper', id);
    const rpc = body => fetch(`${base}/api/assistant/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer tok-helper' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, ...body }) }).then(response => response.json());
    onStep({ model, usage: HUSAGE });
    listed = (await rpc({ method: 'tools/list', params: {} })).result.tools.map(tool => tool.name);
    called = await rpc({ method: 'tools/call', params: { name: 'browser_answers', arguments: { answers: [{ ref: 'e1', value: 'Mei' }] } } });
    onStep({ model, usage: HUSAGE });
    onText('DONE');
    self.tokens.delete('tok-helper');
    return { usage: HUSAGE, model, rounds: 2 };
  });
  const { app, url, chat } = await start({ browser, engines: withEngine(engine) });
  base = url;
  t.after(() => app.close());
  const { reply } = await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  assert.deepEqual(listed.sort(), [...HELPER_TOOLS].sort());
  assert.equal(called.result.isError, undefined);
  assert.equal(browser.calls.find(item => item.action === 'answers').context.helper, true);
  assert.deepEqual(reply.tools.map(tool => tool.name), ['browser_answers', 'browser_fill_plan']);
  // Once the helper is done, its token names nothing.
  const after = await fetch(`${url}/api/assistant/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer tok-helper' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }) });
  assert.equal(after.status, 401);
});

// ---------- 看页面: a picture of the page, for the main model only ----------
const PICTURE = Buffer.from('a stand-in for a small JPEG '.repeat(60)).toString('base64');
const lookBrowser = () => fakeBrowser({ look: (input, context) => {
  if (context.helper) throw Object.assign(new Error('No such browser action.'), { status: 404 });
  return { image: PICTURE, mimeType: 'image/jpeg', width: 1280, height: 860 };
} });

test('browser_look gives the main model one picture beside a few words; the reply, the steps and the feedback keep only a line', async t => {
  const browser = lookBrowser();
  const { app, chat, call, engines } = await start({ browser });
  t.after(() => app.close());
  const { reply, id } = await chat('call:browser_look {}');
  const got = last(engines);
  assert.equal(got.ok, true);
  assert.deepEqual(got.outcome.image, { data: PICTURE, mimeType: 'image/jpeg' });
  assert.deepEqual(got.value, { page: PAGE, width: 1280, height: 860, note: 'The picture of the page is attached.' });
  assert.ok(!got.content.includes(PICTURE), 'the words do not carry the picture');
  assert.match(JSON.parse(got.outcome.stale).picture, /^An older picture of “Apply · Data Analyst” was here/);
  assert.equal(reply.tools[0].label[1], 'Looked at the page');
  assert.deepEqual(browser.calls.map(item => [item.action, item.context.helper]), [['look', undefined]]);
  // Nothing kept holds it: the conversation (which a handover is made from), its steps, the feedback file.
  const conversation = app.assistant.conversations.get(id);
  assert.ok(!JSON.stringify(conversation.turns).includes(PICTURE));
  assert.match(conversation.turns.at(-1).tools[0].summary, /An older picture/);
  assert.ok(!JSON.stringify(app.repo.listSteps(id)).includes(PICTURE));
  assert.ok(!JSON.stringify((await call('/api/assistant/feedback')).body).includes(PICTURE));
  assert.ok(!JSON.stringify((await call(`/api/assistant/conversations/${id}`)).body || '').includes(PICTURE));
});

test('the helper is never offered browser_look, and cannot call it', async t => {
  assert.ok(!HELPER_TOOLS.includes('browser_look'));
  const browser = lookBrowser();
  let tried = null;
  const engine = playing(async ({ callTool, onStep, onText, model, tools }) => {
    assert.ok(!tools.some(tool => tool.name === 'browser_look'));
    onStep({ model, usage: HUSAGE });
    tried = await callTool('browser_look', {});
    onText('LEFT First name: not done');
    return { usage: HUSAGE, model, rounds: 1 };
  });
  const { app, chat } = await start({ browser, engines: withEngine(engine) });
  t.after(() => app.close());
  await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  assert.equal(tried.ok, false);
  assert.match(JSON.parse(tried.content).error, /^The helper cannot use browser_look/);
  assert.ok(!browser.calls.some(item => item.action === 'look'));
});

test('on Claude Code a picture is image content of the MCP result', async t => {
  const browser = lookBrowser();
  let base = '';
  let answered = null;
  const engine = scripted('claude-cli');
  const tokens = new Map();
  engine.conversationFor = token => tokens.get(token) || null;
  engine.send = async ({ id, onStep, onText }) => {
    tokens.set('tok-main', id);
    onStep({ model: 'claude-opus-5-5', usage: USAGE });
    answered = await fetch(`${base}/api/assistant/mcp`, { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: 'Bearer tok-main' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'browser_look', arguments: {} } }) }).then(response => response.json());
    onText('Seen.');
    return { usage: USAGE, model: 'claude-opus-5-5', rounds: 1 };
  };
  const { app, url, chat } = await start({ browser, engines: withEngine(engine) });
  base = url;
  t.after(() => app.close());
  await chat('look');
  const content = answered.result.content;
  assert.equal(content[0].type, 'text');
  assert.ok(!content[0].text.includes(PICTURE));
  assert.deepEqual(content[1], { type: 'image', data: PICTURE, mimeType: 'image/jpeg' });
});

test('on the Claude API a picture is an image block, and only the newest one stays once the cache has run out', async () => {
  const requests = [];
  const rounds = [
    { content: [{ type: 'tool_use', id: 'p1', name: 'browser_look', input: {} }], stop_reason: 'tool_use' },
    { content: [{ type: 'tool_use', id: 'p2', name: 'browser_look', input: {} }], stop_reason: 'tool_use' },
    { content: [{ type: 'text', text: 'Seen twice.' }] },
    { content: [{ type: 'text', text: 'Bye.' }] },
  ];
  let time = 1_000_000;
  const engine = createApiEngine({ getSettings: () => ({ ai: { apiKey: 'sk-ant-test' } }), clock: () => time, createClient: () => ({ messages: { stream(body) {
    requests.push(structuredClone(body));
    const next = rounds.shift();
    return { on() { return this; }, async finalMessage() { return { model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 5 }, stop_reason: 'end_turn', ...next }; } };
  } } }) });
  let n = 0;
  const send = text => engine.send({ id: 'c1', text, system: 'Be brief.', model: '', tools: [{ name: 'browser_look', description: 'Look.', input_schema: { type: 'object', properties: {} } }],
    onText() {}, onRound() {}, onThinking() {}, onDiscard() {},
    callTool: async () => { n += 1; return { ok: true, content: `{"note":"picture ${n}"}`, stale: `{"picture":"An older picture ${n} was here."}`, image: { data: `${PICTURE}${n}`, mimeType: 'image/jpeg' } }; } });
  await send('look twice');
  const first = requests[1].messages.at(-1).content[0];
  assert.deepEqual(first, { type: 'tool_result', tool_use_id: 'p1', content: [{ type: 'text', text: '{"note":"picture 1"}' },
    { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: `${PICTURE}1` } }] });
  // Within the reply nothing is cut (the cache would be lost): both pictures are there.
  assert.equal(JSON.stringify(requests[2].messages).split('"type":"image"').length - 1, 2);
  time += 6 * 60 * 1000;
  await send('thanks');
  const held = requests[3].messages.flatMap(message => (Array.isArray(message.content) ? message.content : [])).filter(block => block.type === 'tool_result');
  assert.deepEqual(held.map(block => (typeof block.content === 'string' ? block.content : 'image')), ['{"picture":"An older picture 1 was here."}', 'image']);
});

test('one exact read-backed plan uses the restricted browser batch and verifies locally without a second model', async t => {
  const { browser } = formBrowser({read: () => ({page:{id:'tab-1',url:PAGE.url}, text:'', elements:[
    {ref:'e1',role:'textbox',name:'First name'},
    {ref:'e2',role:'select',name:'Country',options:['Choose','United States']},
    {ref:'e3',role:'checkbox',name:'I agree',checked:true},
  ]})});
  const engine=playing(doneHelper);
  const {app,chat}=await start({browser,engines:withEngine(engine)});
  t.after(()=>app.close());
  const view=await chat('call:browser_read {}');
  const plan={fields:HPLAN.fields.slice(0,2)};
  await chat(`call:browser_fill_plan ${JSON.stringify(plan)}`,view.id);
  assert.equal(engine.helpers.length,0);
  assert.deepEqual(browser.calls.map(item=>item.action),['read','answers','values']);
  assert.equal(browser.calls[1].context.helper,true);
  assert.equal(browser.calls[1].context.noSend,true);
  assert.equal(browser.calls[1].input.guard.page.id,'tab-1');
  assert.equal(last({'claude-cli':engine}).value.check,'all 2 match');
  assert.equal(last({'claude-cli':engine}).value.local,true);
});

test('a plan sends each required agreement through browser_answers and leaves marketing unticked', async t => {
  const fields = ['I accept the privacy notice', 'I agree to the terms', 'Send me marketing emails']
    .map((label, i) => ({ ref: 'e' + (i + 1), label, kind: 'check', required: i < 2, checked: false }));
  const browser = fakeBrowser({
    read: { page: { id: 'tab-1', url: PAGE.url }, elements: fields.map(({ label, ref, required }) =>
      ({ ref, role: 'checkbox', name: label, required, checked: false })) },
    answers: ({ answers }) => {
      for (const { ref, checked } of answers) fields.find(f => f.ref === ref).checked = checked;
      return { answered: answers.length, failed: 0, answers };
    },
    values: { fields },
  });
  const { app, chat, engines } = await start({ browser });
  t.after(() => app.close());
  const { id } = await chat('call:browser_read {}');
  const plan = { fields: fields.slice(0, 2).map(({ ref, label }) => ({ ref, label, checked: true })) };
  await chat('call:browser_fill_plan ' + JSON.stringify(plan), id);
  assert.equal(last(engines).value.check, 'all 2 match');
  assert.deepEqual(browser.calls.map(c => c.action), ['read', 'answers', 'values']);
  assert.deepEqual(fields.map(f => f.checked), [true, true, false]);
});

test('a form reading can bind selected contact fields without returning their values or invoking another model', async t => {
  const email = 'case@example.invalid';
  const values = [{ ref: 'e1', kind: 'text', label: 'First name *' }, { ref: 'e2', kind: 'text', label: 'Email' }];
  const browser = fakeBrowser({
    read: () => ({ page: { id: 'tab-1', url: PAGE.url }, elements: [
      { ref: 'e1', name: 'First name *', role: 'textbox' }, { ref: 'e2', name: 'Email', role: 'textbox', type: 'email' },
      { ref: 'e3', name: 'Salary', role: 'textbox', required: true }, { ref: 'e4', name: 'Consent', role: 'checkbox', required: true },
      { ref: 'e5', name: 'Last name', role: 'textbox' },
    ] }),
    answers: ({ answers }) => {
      for (const answer of answers) values.find(f => f.ref === answer.ref).value = answer.value;
      return { answered: answers.length, failed: 0, answers };
    },
    values: () => ({ fields: values, shown: {} }),
  });
  const engine = playing(doneHelper);
  const { app, call, chat, engines } = await start({ browser, engines: withEngine(engine) });
  t.after(() => app.close());
  await call('/api/settings', { method: 'PATCH', body: { applicant: { firstName: 'Casey', email, salary: '80000' } } });
  const opened = await chat('call:browser_read {"formOnly":true}');
  const reading = last(engines).value;
  assert.deepEqual(reading.profile?.refs, { e1: 'firstName', e2: 'email' });
  assert.ok(!JSON.stringify(reading).includes(email));
  const plan = { profile: reading.profile.id, profileRefs: ['e2', 'e1'] };
  await chat('call:browser_fill_plan ' + JSON.stringify(plan), opened.id);
  assert.equal(last(engines).value.local, true);
  assert.equal(last(engines).value.check, 'all 2 match');
  assert.equal(values[0].value, 'Casey');
  assert.equal(values[1].value, email);
  assert.equal(engine.helpers.length, 0);
  assert.ok(!last(engines).content.includes(email));
  await chat('call:browser_fill_plan ' + JSON.stringify(plan), opened.id);
  assert.equal(last(engines).ok, false, 'consumed plans never replay');
  assert.equal(browser.calls.filter(c => c.action === 'answers').length, 1);
  assert.equal(engine.helpers.length, 0);

  await chat('call:browser_read {"formOnly":true}', opened.id);
  const next = last(engines).value.profile.id;
  browser.answers.values = { fields: [
    { ref: 'e2', label: 'Email', kind: 'text', value: 'different@example.invalid' },
    { ref: 'e3', label: 'Salary', kind: 'text', required: true },
    { ref: 'e4', label: 'New terms', kind: 'check', required: true },
    { ref: 'e9', label: 'New question', kind: 'text', required: true },
  ] };
  await chat('call:browser_fill_plan ' + JSON.stringify({ profile: next, profileRefs: ['e2'] }), opened.id);
  assert.equal(last(engines).value.differ[0].ref, 'e2');
  assert.ok(!last(engines).content.includes('@example.invalid'), 'local discrepancy does not echo contact values');
  assert.deepEqual(last(engines).value.requiredEmptyRefs, ['e3'], 'only a previously visible, matching requirement can omit its label');
  assert.deepEqual(last(engines).value.requiredEmpty, [{ ref: 'e4', label: 'New terms' }, { ref: 'e9', label: 'New question' }]);
  assert.equal(engine.helpers.length, 0);
});

test('autofill can return a current reading in the same model turn and never retries writes when reading fails', async t => {
  const browser = fakeBrowser({
    autofill: { filled: [{ label: 'First name', key: 'firstName' }], left: [], submitted: false },
    read: { text: 'Your details', elements: [{ ref: 'e2', role: 'textbox', name: 'First name' }] },
  });
  const { app, chat, engines } = await start({ browser });
  t.after(() => app.close());
  await chat('call:browser_autofill {"resume":false,"readAfter":true}');
  assert.deepEqual(browser.calls.map(call => call.action), ['autofill', 'read']);
  assert.equal(browser.calls[1].input.formOnly, true);
  assert.equal(browser.calls[0].input.readAfter, undefined);
  const reply = last(engines);
  assert.ok(reply.ok && reply.value.form.elements.includes('First name'));
  assert.ok(reply.outcome.stale && !reply.outcome.stale.includes('e2 textbox'));
  browser.answers.read = () => { throw Object.assign(new Error('unavailable'), { status: 504 }); };
  await chat('call:browser_autofill {"readAfter":true}');
  const failedRead = last(engines);
  assert.ok(failedRead.ok && failedRead.value.readAgain);
  assert.equal(failedRead.value.filled.length, 1);
  assert.deepEqual(browser.calls.map(call => call.action), ['autofill', 'read', 'autofill', 'read']);
  browser.answers.autofill = { filled: [], page: { id: 'tab-1', url: PAGE.url, formVersion: 3 } };
  browser.answers.read = { text: 'A different job', elements: [], page: { id: 'tab-1', url: PAGE.url, formVersion: 4 } };
  await chat('call:browser_autofill {"readAfter":true}');
  const changed = last(engines);
  assert.equal(changed.value.readAgain, true);
  assert.equal(changed.value.form, undefined);
  assert.ok(!changed.content.includes('A different job'));
});

for (const [engineId, model, fallback] of [
  ['openai-api', 'gpt-6-luna', 'gpt-6.2-sol'], ['gemini-api', 'gemini-3.5-flash-lite', 'gemini-helium'],
  ['compatible-api', 'example/model', null],
]) test(engineId + ' helper runs independently, charges its service and stays in family on failure', async t => {
  const { browser } = formBrowser();
  const helper = playing(async request => {
    request.onStep({ model: request.model, usage: HUSAGE });
    if (request.model === model) throw new Error('Example failure');
    return doneHelper(request);
  });
  helper.id = engineId;
  const main = scripted('claude-cli');
  const { app, chat, call } = await start({ browser, engines: { 'claude-cli': main, [engineId]: helper } });
  t.after(() => app.close());
  const save = await call('/api/assistant/settings', { method: 'PATCH', body: { helper: engineId + '|' + model } });
  assert.equal(save.status, 200);
  const charges = [];
  const log = app.repo.logUsage;
  app.repo.logUsage = item => { charges.push(item.provider); return log(item); };
  const { id, reply } = await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  assert.deepEqual(helper.helpers.map(item => item.model), [model, fallback].filter(Boolean));
  assert.ok(helper.helpers.every(item => item.tools.every(tool => HELPER_TOOLS.includes(tool.name))));
  const steps = app.repo.listSteps(id).filter(step => step.kind === 'helper');
  assert.ok(steps.length && steps.every(step => step.provider === engineId));
  assert.equal(charges.filter(provider => provider === engineId).length, steps.length);
  assert.equal(charges.filter(provider => provider === 'claude-cli').length, 1);
  assert.equal(reply.steps.filter(step => step.kind === 'helper').every(step => (step.cost == null) === !fallback), true);
  assert.equal(main.results.at(-1).value.check, fallback ? 'all 4 match' : '0 of 4 match');
});

test('an unavailable helper tells the assistant which service needs setup, without switching', async t => {
  const { browser } = formBrowser();
  const main = scripted('claude-cli');
  const helper = scripted('gemini-api');
  helper.status = () => ({ available: false, detail: 'Add a key for Gemini API under Settings → AI → Accounts & spending.' });
  const { app, chat, call } = await start({ browser, engines: { 'claude-cli': main, 'gemini-api': helper } });
  t.after(() => app.close());
  await call('/api/assistant/settings', { method: 'PATCH', body: { helper: 'gemini-api|gemini-helium' } });
  await chat(`call:browser_fill_plan ${JSON.stringify(HPLAN)}`);
  assert.match(main.results.at(-1).value.error, /key for Gemini/);
  assert.equal(main.sent.length, 1);
  assert.equal(helper.sent.length, 0);
  assert.equal(browser.calls.length, 0);
});
