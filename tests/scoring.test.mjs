import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import Anthropic from '@anthropic-ai/sdk';
import { memoryRepo } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { buildUserPrompt, normalizeScore, parseScoreText, SCORE_SCHEMA, SYSTEM_PROMPT, withSchema } from '../server/jobs/scoring/prompt.mjs';
import { anthropicUsage, claudeCodeUsage, openAiUsage } from '../server/jobs/scoring/usage.mjs';
import { claudeCandidates, cliArgs, createClaudeCliProvider, detectClaude, parseCliOutput, stopProcess } from '../server/jobs/scoring/claude-cli.mjs';
import { apiRequest, createApiProvider } from '../server/jobs/scoring/anthropic-api.mjs';
import { createChatProvider } from '../server/jobs/scoring/chat-api.mjs';
import { codexArgs, codexCandidates, createCodexCliProvider } from '../server/jobs/scoring/codex-cli.mjs';
import { createOpenAiProvider, openAiRequest } from '../server/jobs/scoring/openai-api.mjs';
import { PROVIDERS, effortFor, modelInfo, scoringChoice } from '../server/jobs/scoring/models.mjs';
import { createScorer } from '../server/jobs/scoring/index.mjs';

const RESULT = { score: 78, verdict: 'good', summary: '匹配大部分要求。', strengths: ['Python'], gaps: ['No Spark'], missing_keywords: ['Spark'] };
// The shape the scorers return since the score formula: the fit part by part (-1: the posting does not speak of it).
const PARTS_RESULT = { parts: { skills: 90, experience: 80, level: 70, domain: 60, education: -1, logistics: 100 }, blocker: false, summary: 's', strengths: [], gaps: [], missing_keywords: [] };
const settings = (ai = {}) => () => ({ ai: { provider: 'claude-cli', claudeCommand: '', codexCommand: '', model: '', apiKey: '', openaiApiKey: '', language: 'zh', maxPerRun: 40, effort: 'medium', ...ai } });

test('score replies are validated and clamped', () => {
  // A reply with a total of its own (Claude through MCP, an older shape) keeps it; it has no parts.
  assert.deepEqual(normalizeScore(RESULT), { score: 78, verdict: 'good', parts: null, blocker: false, adjust: 0, adjustReason: '', summary: '匹配大部分要求。', strengths: ['Python'], gaps: ['No Spark'], missingKeywords: ['Spark'] });
  // What the scorers are asked for: the parts. The total and the verdict are Dayjob's, from the weights.
  assert.deepEqual(SCORE_SCHEMA.required, ['parts', 'blocker', 'adjust', 'adjust_reason', 'summary', 'strengths', 'gaps', 'missing_keywords']);
  assert.deepEqual(SCORE_SCHEMA.properties.parts.required, ['skills', 'experience', 'level', 'domain', 'education', 'logistics']);
  assert.equal(SCORE_SCHEMA.properties.score, undefined);
  const rated = normalizeScore({ ...PARTS_RESULT, score: 12, verdict: 'weak' });
  assert.deepEqual([rated.score, rated.verdict, rated.blocker], [82, 'good', false], 'with parts, a total the reply gives is not used');
  assert.deepEqual(rated.parts, { skills: 90, experience: 80, level: 70, domain: 60, education: null, logistics: 100 });
  assert.equal(normalizeScore(PARTS_RESULT, { weights: { skills: 0, experience: 0, level: 0, domain: 100, education: 0, logistics: 0 }, cap: 39 }).score, 60);
  assert.deepEqual([normalizeScore({ ...PARTS_RESULT, blocker: true }).score, normalizeScore({ ...PARTS_RESULT, blocker: true }).verdict], [39, 'weak']);
  assert.equal(normalizeScore({ ...PARTS_RESULT, blocker: true }, { cap: 55 }).score, 55);
  assert.equal(normalizeScore({ score: 140, summary: 'x' }).score, 100);
  assert.equal(normalizeScore({ score: '30' }).verdict, 'weak');
  assert.throws(() => normalizeScore({ score: 'high' }), /numeric/);
  assert.equal(parseScoreText(`Here you go:\n\`\`\`json\n${JSON.stringify(RESULT)}\n\`\`\``).score, 78);
  assert.throws(() => parseScoreText('no json here'), /JSON/);
  assert.equal(SCORE_SCHEMA.additionalProperties, false);
  const prompt = buildUserPrompt({ resume: 'R'.repeat(30000), posting: { title: 'DS', company: 'Acme', description: null }, language: 'en' });
  assert.match(prompt, /<resume>/);
  assert.match(prompt, /no description/);
  assert.match(prompt, /in English/);
  assert.ok(prompt.length < 26000, 'long resumes are trimmed');
});

test('all four providers send the injected local day and the same degree and blocker rules', async () => {
  const degree = SCORE_SCHEMA.properties.parts.properties.education.description;
  const blocker = SCORE_SCHEMA.properties.blocker.description;
  assert.match(degree, /within 12 months of today.*as held.*as if complete.*no degree gap.*never a blocker/);
  assert.match(degree, /when applying.*starts before graduation.*lower logistics.*gaps.*blocker false/);
  assert.match(degree, /further off as in progress.*current student meets/);
  assert.match(blocker, /BOTH.*must.*preferred.*a plus.*ideally.*or equivalent experience.*resume itself shows/);
  assert.match(blocker, /citizenship.*work authorization.*clearance.*licence.*degree level.*staff.*principal.*director.*8\+ years.*new graduate/);
  assert.match(blocker, /does not say.*skill or tool.*fewer years.*related field.*location.*not blockers/);
  assert.ok(SYSTEM_PROMPT.includes(blocker));
  assert.ok(SYSTEM_PROMPT.includes(degree.slice(degree.indexOf('If the resume'))));
  for (const make of [createClaudeCliProvider, createCodexCliProvider, createApiProvider, createOpenAiProvider]) {
    let day = 27;
    const provider = make({ getSettings: settings(), now: () => new Date(2026, 11, day, 23, 59) });
    const prompts = [];
    provider.ask = async ({ prompt, system, schema }) => {
      prompts.push(prompt);
      assert.equal(system, SYSTEM_PROMPT);
      assert.deepEqual(schema, SCORE_SCHEMA);
      return { value: PARTS_RESULT, provider: provider.id };
    };
    for (; day <= 28; day += 1) await provider.score({ resume: 'r', posting: { title: 'DS' } });
    assert.match(prompts[0], /<today>2026-12-27<\/today>/);
    assert.match(prompts[1], /<today>2026-12-28<\/today>/);
  }
});

test('Claude Code output envelopes', () => {
  assert.equal(parseCliOutput(JSON.stringify({ type: 'result', is_error: false, structured_output: RESULT, result: '', modelUsage: { 'claude-opus-5-5': {} } })).model, 'claude-opus-5-5');
  assert.equal(parseCliOutput(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(RESULT) })).value.score, 78);
  assert.equal(parseCliOutput(JSON.stringify([{ type: 'system' }, { type: 'result', result: JSON.stringify(RESULT) }])).value.score, 78);
  assert.throws(() => parseCliOutput(JSON.stringify({ is_error: true, result: 'Not logged in' })), /Not logged in/);
  assert.ok(cliArgs({}).includes('--json-schema'));
  assert.ok(!cliArgs({ shell: true }).includes('--system-prompt'), 'cmd shims never get long arguments');
  assert.deepEqual(cliArgs({ shell: true, basic: true, model: 'bad model; rm' }), ['-p', '--output-format', 'json']);
  assert.ok(claudeCandidates('', { USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32').includes('C:\\Users\\me\\.local\\bin\\claude.exe'));
});

test('Claude Code detection skips missing absolute paths', async () => {
  const seen = [];
  const run = (command, _args, _options, done) => { seen.push(command); done(command === 'claude' ? null : new Error('nope'), '2.1.0 (Claude Code)'); };
  const found = await detectClaude('/missing/claude', { run, exists: () => false, env: { HOME: '/home/me' }, platform: 'linux' });
  assert.deepEqual(found, { available: true, command: 'claude', version: '2.1.0 (Claude Code)' });
  assert.ok(!seen.includes('/missing/claude'));
});

function fakeSpawn(replies) {
  const calls = [];
  const spawn = (command, args, options) => {
    const reply = replies[Math.min(calls.length, replies.length - 1)];
    let stdin = '';
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    child.stdin = new Writable({ write(chunk, _encoding, done) { stdin += chunk; done(); } });
    child.stdin.on('finish', () => {
      const files = Object.fromEntries(fs.readdirSync(options.cwd).map(name => [name, fs.readFileSync(path.join(options.cwd, name), 'utf8')]));
      if (reply.file) fs.writeFileSync(path.join(options.cwd, 'reply.txt'), reply.file);
      calls.push({ command, args, options, stdin, files });
      setImmediate(() => { child.stdout.end(reply.stdout || ''); child.stderr.end(reply.stderr || ''); setImmediate(() => child.emit('close', reply.code ?? 0)); });
    });
    return child;
  };
  return { spawn, calls };
}

test('Claude Code provider sends the prompt over stdin from an empty folder', async () => {
  const { spawn, calls } = fakeSpawn([{ stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: RESULT }) }]);
  const provider = createClaudeCliProvider({ getSettings: settings(), spawn, detect: async () => ({ available: true, command: 'claude', version: 'x' }) });
  const result = await provider.score({ resume: 'My resume', posting: { title: 'DS', company: 'Acme', description: 'Python' } });
  assert.equal(result.score, 78);
  assert.equal(result.provider, 'claude-cli');
  assert.match(calls[0].stdin, /My resume/);
  assert.ok(calls[0].args.includes('--tools'));
  assert.equal(calls[0].options.shell, false);
  assert.equal(fs.existsSync(calls[0].options.cwd), false, 'the temporary folder is removed');
});

test('Claude Code provider falls back for older CLIs and reports failures', async () => {
  const { spawn, calls } = fakeSpawn([{ code: 1, stderr: "error: unknown option '--json-schema'" }, { stdout: JSON.stringify({ result: JSON.stringify(RESULT) }) }]);
  const provider = createClaudeCliProvider({ getSettings: settings(), spawn, detect: async () => ({ available: true, command: 'claude', version: 'x' }) });
  assert.equal((await provider.score({ resume: 'r', posting: { title: 'x' } })).score, 78);
  assert.deepEqual(calls[1].args, ['-p', '--output-format', 'json']);
  assert.match(calls[1].stdin, /career advisor/, 'the system prompt moves into stdin');

  const shim = fakeSpawn([{ stdout: JSON.stringify({ result: JSON.stringify(RESULT) }) }]);
  const viaCmd = createClaudeCliProvider({ getSettings: settings(), spawn: shim.spawn, detect: async () => ({ available: true, command: 'C:\\npm\\claude.cmd', version: 'x' }) });
  await viaCmd.score({ resume: 'r', posting: { title: 'x' } });
  assert.equal(shim.calls[0].options.shell, true);
  assert.ok(shim.calls[0].args.every(arg => !/\s/.test(arg)), 'no argument needs quoting for cmd.exe');

  const failing = fakeSpawn([{ code: 1, stderr: 'Invalid API key · Please run /login' }]);
  const broken = createClaudeCliProvider({ getSettings: settings(), spawn: failing.spawn, detect: async () => ({ available: true, command: 'claude', version: 'x' }) });
  await assert.rejects(broken.score({ resume: 'r', posting: { title: 'x' } }), /signed out/);
  assert.equal((await broken.status()).available, false);
  // A check that knows nothing (no `claude auth status` here) does not end it; Claude Code answering does.
  assert.equal((await broken.status(true)).signedOut, true);
  const missing = createClaudeCliProvider({ getSettings: settings(), detect: async () => ({ available: false }) });
  assert.equal((await missing.status()).available, false);
  await assert.rejects(missing.score({ resume: 'r', posting: { title: 'x' } }), /Claude Code was not found/);
});

test('Claude API provider uses structured output with server-side fallback', async () => {
  let request;
  const createClient = () => ({ beta: { messages: { create: async body => { request = body; return { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(RESULT) }] }; } } } });
  const provider = createApiProvider({ getSettings: settings({ provider: 'anthropic-api', apiKey: 'sk-test', effort: 'low' }), createClient });
  const result = await provider.score({ resume: 'r', posting: { title: 'DS' } });
  assert.equal(result.score, 78);
  assert.equal(request.model, 'claude-opus-5-6');
  assert.deepEqual(request.betas, ['server-side-fallback-2026-07-01']);
  assert.equal(request.fallbacks, 'default');
  assert.equal(request.output_config.effort, 'low');
  assert.equal(request.output_config.format.type, 'json_schema');

  const refusing = createApiProvider({ getSettings: settings({ apiKey: 'k' }), createClient: () => ({ beta: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } } }) });
  await assert.rejects(refusing.score({ resume: 'r', posting: { title: 'x' } }), /declined/);
  // A reply that missed the schema (Opus 5.6, Sonnet 5.6) is asked again once, then given up on.
  const replies = [{ stop_reason: 'schema_enforcement_failed', content: [{ type: 'text', text: '{"sc' }] }, { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(RESULT) }] }];
  let asked = 0;
  const strict = createApiProvider({ getSettings: settings({ apiKey: 'k' }), createClient: () => ({ beta: { messages: { create: async () => replies[asked++] } } }) });
  assert.equal((await strict.score({ resume: 'r', posting: { title: 'x' } })).score, 78);
  assert.equal(asked, 2);
  const missing = createApiProvider({ getSettings: settings({ apiKey: 'k' }), createClient: () => ({ beta: { messages: { create: async () => replies[0] } } }) });
  await assert.rejects(missing.score({ resume: 'r', posting: { title: 'x' } }), /did not match the score format/);
  const unauthorized = createApiProvider({ getSettings: settings({ apiKey: 'k' }), createClient: () => ({ beta: { messages: { create: async () => {
    throw new Anthropic.AuthenticationError(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }, 'invalid x-api-key', new Headers());
  } } } }) });
  await assert.rejects(unauthorized.score({ resume: 'r', posting: { title: 'x' } }), /API key was rejected/);
  const previous = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  assert.equal(createApiProvider({ getSettings: settings() }).status().available, false);
  if (previous !== undefined) process.env.ANTHROPIC_API_KEY = previous;
});

test('the model list knows which efforts each model takes', () => {
  for (const [id, provider] of Object.entries(PROVIDERS)) {
    assert.ok(!provider.defaultModel || provider.models.some(item => item.id === provider.defaultModel), `${id} defaults to a listed model`);
    assert.equal(new Set(provider.models.map(item => item.id)).size, provider.models.length);
  }
  assert.equal(effortFor('anthropic-api', '', 'max'), 'max', 'Claude Opus 5.5 takes every level');
  assert.equal(effortFor('anthropic-api', 'claude-opus-4-6', 'xhigh'), '', 'a level the model lacks becomes its default');
  assert.equal(effortFor('claude-cli', 'claude-haiku-4-5', 'low'), '');
  assert.equal(effortFor('openai-api', 'gpt-5-mini', 'max'), '');
  assert.equal(effortFor('codex-cli', '', 'high'), 'high', 'the CLI\'s own model is left to accept or refuse');
  assert.equal(effortFor('openai-api', 'gpt-7-preview', 'max'), 'max', 'typed-in ids pass through');
  assert.equal(effortFor('claude-cli', 'claude-opus-5-5', ''), '');
  assert.equal(modelInfo('codex-cli', 'gpt-6-luna').name, 'GPT-6 Luna');
});

test('the Claude list leads with the current models: one recommended, one most capable', () => {
  const claude = PROVIDERS['anthropic-api'].models;
  assert.deepEqual(claude.filter(item => item.tag !== 'older').map(item => item.id), ['claude-opus-5-6', 'claude-fable-5-2', 'claude-sonnet-5-6', 'claude-haiku-5-5']);
  assert.deepEqual(claude.filter(item => item.tag === 'top').map(item => item.name), ['Claude Fable 5.2']);
  assert.deepEqual(claude.filter(item => item.tag === 'recommended').map(item => item.id), [PROVIDERS['anthropic-api'].defaultModel]);
  assert.equal(modelInfo('claude-cli', 'claude-fable-5-1').tag, 'older', 'the Fable before it is still offered');
  assert.deepEqual(['claude-opus-5-5', 'claude-sonnet-5-5'].map(id => [modelInfo('claude-cli', id).tag, modelInfo('claude-cli', id).fallback]), [['older', true], ['older', true]], 'the 5.5 models stay on offer');
  assert.equal(effortFor('claude-cli', 'claude-fable-5-2', 'xhigh'), 'xhigh');
  // Current models come first, so the older ones sit together at the end of the list.
  const firstOlder = claude.findIndex(item => item.tag === 'older');
  assert.ok(claude.slice(firstOlder).every(item => item.tag === 'older'));
});

test('Claude Code gets the chosen model and effort', async () => {
  assert.deepEqual(cliArgs({ model: 'claude-sonnet-5-5', effort: 'high' }).slice(-4), ['--effort', 'high', '--model', 'claude-sonnet-5-5']);
  assert.ok(!cliArgs({ basic: true, effort: 'high' }).includes('--effort'), 'older releases get no --effort');
  const { spawn, calls } = fakeSpawn([{ stdout: JSON.stringify({ result: JSON.stringify(RESULT) }) }]);
  const haiku = createClaudeCliProvider({ getSettings: settings({ model: 'claude-haiku-4-5', effort: 'high' }), spawn, detect: async () => ({ available: true, command: 'claude', version: 'x' }) });
  await haiku.score({ resume: 'r', posting: { title: 'x' } });
  assert.ok(!calls[0].args.includes('--effort'), 'Haiku 4.5 has no effort setting');
  assert.equal(calls[0].args[calls[0].args.indexOf('--model') + 1], 'claude-haiku-4-5');
  assert.match((await haiku.status()).detail, /claude-haiku-4-5/);
});

test('Claude API requests follow the chosen model', () => {
  const base = { system: 's', prompt: 'p', schema: SCORE_SCHEMA };
  const opus = apiRequest({ ai: { model: '', effort: '' }, ...base });
  assert.equal(opus.model, 'claude-opus-5-6');
  assert.equal(opus.output_config.effort, undefined, 'no effort sent means the model default');
  assert.equal(opus.fallbacks, 'default');
  const deep = apiRequest({ ai: { model: 'claude-fable-5-2', effort: 'max' }, ...base });
  assert.deepEqual([deep.model, deep.output_config.effort, deep.max_tokens], ['claude-fable-5-2', 'max', 32000]);
  assert.deepEqual([deep.fallbacks, deep.betas], ['default', ['server-side-fallback-2026-07-01']], 'Fable 5.2 has a server-side fallback');
  assert.equal(apiRequest({ ai: { model: 'claude-fable-5-1', effort: 'xhigh' }, ...base }).output_config.effort, 'xhigh', 'Fable 5.1 still works');
  const sonnet = apiRequest({ ai: { model: 'claude-sonnet-5-6', effort: 'high' }, ...base });
  assert.deepEqual([sonnet.model, sonnet.output_config.effort, sonnet.fallbacks], ['claude-sonnet-5-6', 'high', 'default'], 'Sonnet 5.6 has a server-side fallback');
  const haiku = apiRequest({ ai: { model: 'claude-haiku-5-5', effort: 'low' }, ...base });
  assert.equal(haiku.fallbacks, undefined, 'Haiku 5.5 has no server-side fallback');
  assert.equal(haiku.betas, undefined);
  assert.equal(haiku.output_config.effort, 'low');
  assert.equal(apiRequest({ ai: { model: 'claude-haiku-4-5', effort: 'high' }, ...base }).output_config.effort, undefined);
});

test('Codex scores through codex exec with the schema in its folder', async () => {
  const args = codexArgs({ model: 'gpt-6.1-sol', effort: 'high' });
  assert.deepEqual(args.slice(0, 4), ['exec', '--skip-git-repo-check', '--sandbox', 'read-only']);
  assert.deepEqual(args.slice(-5), ['--model', 'gpt-6.1-sol', '-c', 'model_reasoning_effort=high', '-']);
  assert.ok(args.every(arg => !/\s/.test(arg)), 'no argument needs quoting for cmd.exe');
  assert.ok(codexCandidates('', { USERPROFILE: 'C:\\Users\\me', APPDATA: 'C:\\Users\\me\\AppData\\Roaming' }, 'win32').includes('C:\\Users\\me\\AppData\\Roaming\\npm\\codex.cmd'));

  const run = (_command, _args, _options, done) => done(null, 'Logged in using ChatGPT', '');
  const { spawn, calls } = fakeSpawn([{ stdout: 'working…', file: `\`\`\`json\n${JSON.stringify(RESULT)}\n\`\`\`` }]);
  const provider = createCodexCliProvider({ getSettings: settings({ provider: 'codex-cli', model: 'gpt-6-luna', effort: 'xhigh' }), spawn, run,
    detect: async () => ({ available: true, command: 'C:\\npm\\codex.cmd', version: 'codex-cli 0.60.1' }) });
  assert.equal((await provider.status()).detail, 'Codex 0.60.1 · gpt-6-luna');
  const result = await provider.score({ resume: 'My resume', posting: { title: 'DS', company: 'Acme', description: 'Python' } });
  assert.deepEqual([result.score, result.provider, result.model], [78, 'codex-cli', 'gpt-6-luna']);
  assert.match(calls[0].stdin, /career advisor[\s\S]*Do not run commands[\s\S]*My resume/);
  assert.deepEqual(JSON.parse(calls[0].files['schema.json']), SCORE_SCHEMA);
  assert.equal(calls[0].options.shell, true);
  assert.ok(calls[0].args.includes('model_reasoning_effort=xhigh'));
  assert.equal(fs.existsSync(calls[0].options.cwd), false, 'the temporary folder is removed');
});

test('Codex falls back for older releases and reports a missing sign-in', async () => {
  const detect = async () => ({ available: true, command: 'codex', version: 'codex-cli 0.30.0' });
  const ok = (_command, _args, _options, done) => done(null, 'Logged in', '');
  const older = fakeSpawn([{ code: 2, stderr: "error: unexpected argument '--ignore-user-config' found" }, { file: JSON.stringify(RESULT) }]);
  const provider = createCodexCliProvider({ getSettings: settings({ provider: 'codex-cli' }), spawn: older.spawn, run: ok, detect });
  assert.equal((await provider.score({ resume: 'r', posting: { title: 'x' } })).score, 78);
  assert.ok(!older.calls[1].args.includes('--ignore-user-config'));
  assert.ok(!older.calls[0].args.includes('--model'), 'no model chosen leaves Codex on its own');

  const signedOut = fakeSpawn([{ code: 1, stderr: 'Error: Not logged in. Run `codex login` first.' }]);
  const broken = createCodexCliProvider({ getSettings: settings({ provider: 'codex-cli' }), spawn: signedOut.spawn, run: ok, detect });
  await assert.rejects(broken.score({ resume: 'r', posting: { title: 'x' } }), /Codex is not signed in/);
  assert.equal((await broken.status()).available, false);

  const loggedOut = (_command, _args, _options, done) => done(Object.assign(new Error('exit 1'), { code: 1 }), '', 'Not logged in');
  const checked = createCodexCliProvider({ getSettings: settings({ provider: 'codex-cli' }), spawn: signedOut.spawn, run: loggedOut, detect });
  assert.match((await checked.status()).detail, /not signed in/, '`codex login status` is checked up front');
  const missing = createCodexCliProvider({ getSettings: settings({ provider: 'codex-cli' }), detect: async () => ({ available: false }) });
  await assert.rejects(missing.score({ resume: 'r', posting: { title: 'x' } }), /Codex was not found/);
});

function failingCodex(stderr) {
  const { spawn } = fakeSpawn([{ code: 2, stderr }]);
  return createCodexCliProvider({ getSettings: settings({ provider: 'codex-cli' }), spawn,
    detect: async () => ({ available: true, command: 'codex', version: 'Example' }),
    run: (_command, _args, _options, done) => done(null, 'Example', '') });
}

test('Codex diagnoses plan, usage and version errors without echoing stderr', async () => {
  const plan = 'This model is not available on your ChatGPT plan. Choose another model in Settings → AI → Models.';
  const limit = 'Codex usage limit reached. Try again after it resets.';
  const version = 'The Codex CLI is too old for this model. Update Codex and try again.';
  for (const [detail, expected] of [
    ['THIS MODEL IS NOT AVAILABLE ON YOUR PLAN', plan],
    ['The model is not supported when using Codex with a ChatGPT account.', plan],
    ['USAGE LIMIT REACHED', limit], ["You've hit your usage limit.", limit],
    ['CLI too old for this model', version], ['This model requires Codex CLI 0.159.0 or later.', version],
    ['This model is not supported by this version of Codex.', version],
    ['Warning: approaching your usage limit. Example failure.', 'Codex exited with 2.'],
    ['Example requires a client certificate.', 'Codex exited with 2.'],
    ['Example failure', 'Codex exited with 2.'],
  ]) {
    const codex = failingCodex(`Example diagnostics\n${detail}\nExample detail`);
    await assert.rejects(codex.ask({ system: 'Example', prompt: 'Example', schema: SCORE_SCHEMA }), { message: expected });
  }
});

test('a Codex usage limit or exhausted API credit stops a batch at the first call', async t => {
  const { db, repo } = memoryRepo();
  t.after(() => db.close());
  repo.addResume({ name: 'Example', mime: 'text/plain', size: 7, text: 'Example' });
  const ids = [1, 2, 3].map(n => repo.upsertPosting(posting({ site: 'manual', externalId: String(n), title: 'Example',
    company: 'Example', jobUrl: 'https://example.invalid/' + n })).id);
  const key = crypto.randomUUID();
  const quota = async () => Response.json({ error: { code: 'insufficient_quota' } }, { status: 429 });
  for (const client of [
    failingCodex('usage_limit_reached'),
    createOpenAiProvider({ getSettings: settings({ openaiApiKey: key }), fetch: quota }),
    createChatProvider({ id: 'gemini-api', getSettings: settings({ geminiApiKey: key }), fetch: quota }),
    createChatProvider({ id: 'compatible-api', getSettings: settings({ compatibleApiKey: key, compatibleBaseUrl: 'https://example.invalid/v1', compatibleModel: 'example/model' }),
      fetch: async () => new Response(null, { status: 402 }) }),
  ]) {
    repo.updateSettings({ ai: { provider: client.id } });
    const scorer = createScorer({ repo, providers: { [client.id]: client }, log: () => {} });
    const result = await scorer.scoreBatch(ids);
    assert.deepEqual([result.failed, result.skipped], [1, 2], client.id);
    assert.match(result.reason, client.id === 'codex-cli' ? /usage limit/ : /out of credit/);
    await scorer.close();
  }
});

test('OpenAI API provider uses strict structured output on the Responses API', async () => {
  let sent;
  const reply = (status, body) => ({ ok: status < 400, status, statusText: '', json: async () => body });
  const fetch = async (url, options) => {
    sent = { url, options, body: JSON.parse(options.body) };
    return reply(200, { model: 'gpt-6.1-sol-2026-09-29', status: 'completed', output: [{ type: 'reasoning', summary: [] },
      { type: 'message', content: [{ type: 'output_text', text: JSON.stringify(RESULT) }] }] });
  };
  const provider = createOpenAiProvider({ getSettings: settings({ provider: 'openai-api', openaiApiKey: 'sk-test', effort: 'high' }), fetch });
  const result = await provider.score({ resume: 'r', posting: { title: 'DS' } });
  assert.deepEqual([result.score, result.provider, result.model], [78, 'openai-api', 'gpt-6.1-sol-2026-09-29']);
  assert.equal(sent.url, 'https://api.openai.com/v1/responses');
  assert.equal(sent.options.headers.authorization, 'Bearer sk-test');
  assert.deepEqual([sent.body.model, sent.body.reasoning, sent.body.store], ['gpt-6.2-sol', { effort: 'high' }, false]);
  assert.match(sent.body.instructions, /career advisor/);
  assert.equal(sent.body.text.format.strict, true);
  assert.equal(openAiRequest({ ai: { model: 'gpt-5-mini', effort: 'max' }, system: 's', prompt: 'p', schema: SCORE_SCHEMA }).reasoning, undefined);

  const failing = body => createOpenAiProvider({ getSettings: settings({ openaiApiKey: 'k' }), fetch: async () => body });
  await assert.rejects(failing(reply(401, { error: { message: 'Incorrect API key' } })).score({ resume: 'r', posting: { title: 'x' } }), /OpenAI API key was rejected/);
  await assert.rejects(failing(reply(400, { error: { code: 'unsupported_value' } })).score({ resume: 'r', posting: { title: 'x' } }), { message: 'OpenAI API error 400.' });
  await assert.rejects(failing(reply(200, { status: 'completed', output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'no' }] }] })).score({ resume: 'r', posting: { title: 'x' } }), /declined/);
  await assert.rejects(failing(reply(200, { status: 'incomplete', output: [] })).score({ resume: 'r', posting: { title: 'x' } }), /cut off/);
  const previous = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  assert.equal(createOpenAiProvider({ getSettings: settings() }).status().available, false);
  if (previous !== undefined) process.env.OPENAI_API_KEY = previous;
});

test('the scorer stores results and stops a batch on a provider-wide failure', async () => {
  const { repo } = memoryRepo();
  for (const id of ['1', '2', '3']) repo.upsertPosting(posting({ site: 'linkedin', externalId: id, title: `Job ${id}`, company: 'Acme', jobUrl: `https://www.linkedin.com/jobs/view/${id}` }));
  let calls = 0;
  const provider = { id: 'claude-cli', status: async () => ({ available: true, detail: 'ok' }),
    score: async ({ posting: item }) => { calls += 1; if (item.title === 'Job 2') throw new Error('Claude Code was not found.'); return { ...normalizeScore(RESULT), provider: 'claude-cli' }; } };
  const scorer = createScorer({ repo, providers: { 'claude-cli': provider }, log: () => {} });
  assert.equal((await scorer.scoreBatch()).reason, 'no-resume');
  repo.addResume({ name: 'r', mime: 'text/plain', size: 1, text: 'resume' });
  const result = await scorer.scoreBatch(['li-1', 'li-2', 'li-3']);
  assert.equal(result.scored, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.skipped, 1);
  assert.equal(calls, 2);
  assert.equal(repo.getPosting('li-1').score.score, 78);
  const again = await scorer.score('li-1');
  assert.equal(again.score, 78);
  assert.equal(calls, 2, 'an existing score is reused unless forced');
});

test('a batch reports postings that could not be scored', async () => {
  const { repo } = memoryRepo();
  for (const id of ['1', '2']) repo.upsertPosting(posting({ site: 'linkedin', externalId: id, title: `Job ${id}`, company: 'Acme', jobUrl: `https://www.linkedin.com/jobs/view/${id}` }));
  repo.addResume({ name: 'r.txt', mime: 'text/plain', size: 10, text: 'resume' });
  const provider = { id: 'claude-cli', status: async () => ({ available: true, detail: 'ok' }),
    score: async ({ posting: item }) => { if (item.title === 'Job 2') throw new Error('The AI reply did not contain JSON.'); return { ...normalizeScore(RESULT), provider: 'claude-cli' }; } };
  const scorer = createScorer({ repo, providers: { 'claude-cli': provider }, log: () => {} });
  const result = await scorer.scoreBatch(null, { limit: 5 });
  assert.equal(result.scored, 1);
  assert.equal(result.failed, 1);
  assert.match(result.reason, /1 of 2 could not be scored: The AI reply did not contain JSON/);
});

test('pausing stops the posting being scored and holds the rest until resumed, across restarts', async () => {
  const { repo } = memoryRepo();
  for (const id of ['1', '2', '3']) repo.upsertPosting(posting({ site: 'linkedin', externalId: id, title: `Job ${id}`, company: `Acme ${id}`, jobUrl: `https://www.linkedin.com/jobs/view/${id}` }));
  repo.addResume({ name: 'r', mime: 'text/plain', size: 1, text: 'resume' });
  let started;
  const running = new Promise(resolve => { started = resolve; });
  const scoredIds = [];
  let first = true;
  // The first call hangs until it is aborted; every later one answers.
  const provider = { id: 'claude-cli', status: async () => ({ available: true, detail: 'ok' }),
    score: ({ posting: item, signal }) => new Promise((resolve, reject) => {
      if (!first) { scoredIds.push(item.title); resolve({ ...normalizeScore(RESULT), provider: 'claude-cli' }); return; }
      first = false;
      started();
      signal.addEventListener('abort', () => reject(new Error('aborted')));
    }) };
  const scorer = createScorer({ repo, providers: { 'claude-cli': provider }, log: () => {} });
  const batch = scorer.scoreBatch(['li-1', 'li-2', 'li-3']);
  await running;
  assert.deepEqual((await scorer.status()).progress, { done: 0, total: 3 });
  assert.deepEqual(scorer.pause(), { paused: true, held: 0 });
  const result = await batch;
  assert.equal(result.paused, true);
  assert.equal(result.scored, 0);
  assert.deepEqual(await scorer.status().then(state => [state.paused, state.held, state.progress]), [true, 3, null]);

  // While paused, new work waits too: a batch is held at once and a single job is refused.
  assert.equal((await scorer.scoreBatch(['li-2'])).paused, true);
  await assert.rejects(scorer.score('li-1'), error => error.status === 409 && /paused/.test(error.message));
  assert.equal(repo.getPosting('li-1').score, null);

  // Dayjob restarts paused, with the same jobs waiting.
  const restarted = createScorer({ repo, providers: { 'claude-cli': provider }, log: () => {} });
  assert.deepEqual(await restarted.status().then(state => [state.paused, state.held]), [true, 3]);
  repo.setPostingStatus('li-3', 'dismissed');
  const ids = await restarted.resume();
  assert.deepEqual(ids, ['li-1', 'li-2'], 'a job dismissed meanwhile is not scored');
  assert.equal((await restarted.status()).paused, false);
  assert.equal(repo.getMeta('scoringPaused'), null);
  assert.equal((await restarted.scoreBatch(ids)).scored, 2);
  assert.deepEqual(scoredIds, ['Job 1', 'Job 2']);
});

test('each score that lands is listed once, numbered, for the app to play', async () => {
  const { repo } = memoryRepo();
  for (const id of ['1', '2']) repo.upsertPosting(posting({ site: 'linkedin', externalId: id, title: `Job ${id}`, company: `Acme ${id}`, jobUrl: `https://www.linkedin.com/jobs/view/${id}` }));
  repo.addResume({ name: 'r', mime: 'text/plain', size: 1, text: 'resume' });
  const provider = { id: 'claude-cli', status: async () => ({ available: true, detail: 'ok' }), score: async () => ({ ...normalizeScore(RESULT), provider: 'claude-cli' }) };
  const scorer = createScorer({ repo, providers: { 'claude-cli': provider }, log: () => {} });
  assert.deepEqual((await scorer.status()).landed, []);
  await scorer.scoreBatch(['li-1', 'li-2']);
  assert.deepEqual((await scorer.status()).landed, [{ seq: 1, id: 'li-1', score: 78, verdict: 'good' }, { seq: 2, id: 'li-2', score: 78, verdict: 'good' }]);
  await scorer.score('li-1');
  assert.equal((await scorer.status()).landed.length, 2, 'asking again for a stored score plays nothing');
  assert.deepEqual(repo.stats().todayScores, [78, 78]);
});

test('pausing kills the running Claude Code process', async () => {
  const stopped = [];
  const spawn = () => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdin = new Writable({ write(_chunk, _encoding, done) { done(); } });
    return child;
  };
  // A child of the stopped process can hold the output open; the score still ends now.
  const stop = child => { stopped.push(child); };
  const provider = createClaudeCliProvider({ getSettings: settings(), spawn, stop, detect: async () => ({ available: true, command: 'claude', version: 'x' }) });
  const controller = new AbortController();
  const scoring = provider.score({ resume: 'r', posting: { title: 'x' }, signal: controller.signal });
  await new Promise(resolve => setTimeout(resolve, 20));
  controller.abort();
  await assert.rejects(scoring);
  assert.equal(stopped.length, 1);
  await assert.rejects(provider.score({ resume: 'r', posting: { title: 'x' }, signal: controller.signal }), 'an aborted signal never starts Claude Code');
  assert.equal(stopped.length, 1);
  const runs = [];
  stopProcess({ pid: 42, kill: () => runs.push('kill') }, { platform: 'win32', run: (command, args) => runs.push([command, ...args]) });
  stopProcess({ pid: 43, kill: () => runs.push('kill') }, { platform: 'linux' });
  assert.deepEqual(runs, [['taskkill', '/pid', '42', '/T', '/F'], 'kill'], 'on Windows the cmd.exe shim and Claude Code under it both go');
});

const SCHEMA_TEXT = JSON.stringify(SCORE_SCHEMA);
const times = (text, part) => text.split(part).length - 1;

test('the schema is sent once: as text only where no flag or setting carries it', async () => {
  const prompt = buildUserPrompt({ resume: 'r', posting: { title: 'DS' } });
  assert.equal(times(prompt, SCHEMA_TEXT), 0);
  assert.equal(times(withSchema(prompt, SCORE_SCHEMA), SCHEMA_TEXT), 1);
  const detect = command => async () => ({ available: true, command, version: 'x' });
  const envelope = JSON.stringify({ type: 'result', is_error: false, structured_output: RESULT });

  // --json-schema carries it.
  const direct = fakeSpawn([{ stdout: envelope }]);
  await createClaudeCliProvider({ getSettings: settings(), spawn: direct.spawn, detect: detect('claude') }).score({ resume: 'r', posting: { title: 'x' } });
  assert.equal(times(direct.calls[0].stdin, SCHEMA_TEXT), 0);
  assert.equal(times(direct.calls[0].args.join('\n'), SCHEMA_TEXT), 1);
  // A .cmd shim gets no long arguments, and an older CLI no --json-schema.
  const shim = fakeSpawn([{ stdout: envelope }]);
  await createClaudeCliProvider({ getSettings: settings(), spawn: shim.spawn, detect: detect('C:\\npm\\claude.cmd') }).score({ resume: 'r', posting: { title: 'x' } });
  assert.equal(times(shim.calls[0].stdin, SCHEMA_TEXT), 1);
  const older = fakeSpawn([{ code: 1, stderr: "error: unknown option '--strict-mcp-config'" }, { stdout: JSON.stringify({ result: JSON.stringify(RESULT) }) }]);
  await createClaudeCliProvider({ getSettings: settings(), spawn: older.spawn, detect: detect('claude') }).score({ resume: 'r', posting: { title: 'x' } });
  assert.equal(times(older.calls[1].stdin, SCHEMA_TEXT), 1);

  // Codex: schema.json carries it, until the fallback drops --output-schema.
  const run = (_command, _args, _options, done) => done(null, 'Logged in', '');
  const codex = fakeSpawn([{ code: 2, stderr: "error: unexpected argument '--output-schema' found" }, { file: JSON.stringify(RESULT) }]);
  await createCodexCliProvider({ getSettings: settings({ provider: 'codex-cli' }), spawn: codex.spawn, run, detect: detect('codex') }).score({ resume: 'r', posting: { title: 'x' } });
  assert.equal(times(codex.calls[0].stdin, SCHEMA_TEXT), 0);
  assert.equal(times(codex.calls[1].stdin, SCHEMA_TEXT), 1);

  // The APIs enforce it through structured outputs.
  let request;
  const createClient = () => ({ beta: { messages: { create: async body => { request = body; return { stop_reason: 'end_turn', content: [{ type: 'text', text: JSON.stringify(RESULT) }] }; } } } });
  await createApiProvider({ getSettings: settings({ apiKey: 'k' }), createClient }).score({ resume: 'r', posting: { title: 'x' } });
  assert.equal(times(request.messages[0].content, SCHEMA_TEXT), 0);
  assert.deepEqual(request.output_config.format.schema, SCORE_SCHEMA);
  let sent;
  const fetch = async (_url, options) => { sent = JSON.parse(options.body); return { ok: true, status: 200, json: async () => ({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(RESULT) }] }] }) }; };
  await createOpenAiProvider({ getSettings: settings({ openaiApiKey: 'k' }), fetch }).score({ resume: 'r', posting: { title: 'x' } });
  assert.equal(times(sent.input, SCHEMA_TEXT), 0);
  assert.deepEqual(sent.text.format.schema, SCORE_SCHEMA);
});

test('a score starts none of the MCP servers set up in Claude Code', () => {
  assert.ok(cliArgs({}).includes('--strict-mcp-config'));
  assert.ok(cliArgs({ shell: true }).includes('--strict-mcp-config'));
  assert.ok(!cliArgs({}).includes('--mcp-config'), 'with no --mcp-config, strict means none');
  assert.ok(!cliArgs({ basic: true }).includes('--strict-mcp-config'));
});

test('where an organization sets the MCP servers, the score runs without the strict flag', async () => {
  const { spawn, calls } = fakeSpawn([{ code: 1, stderr: 'Error: You cannot use --strict-mcp-config when an enterprise MCP config is present' },
    { stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: RESULT }) }]);
  const provider = createClaudeCliProvider({ getSettings: settings(), spawn, detect: async () => ({ available: true, command: 'claude', version: 'x' }) });
  assert.equal((await provider.score({ resume: 'r', posting: { title: 'x' } })).score, 78);
  assert.equal(calls.length, 2);
  assert.ok(!calls[1].args.includes('--strict-mcp-config'));
  assert.ok(calls[1].args.includes('--json-schema'), 'everything else stays');
});

test('every provider reports what a call used in one shape', async () => {
  assert.deepEqual(anthropicUsage({ input_tokens: 12, output_tokens: 340, cache_read_input_tokens: 5000, cache_creation_input_tokens: 800 }),
    { inputTokens: 12, outputTokens: 340, cacheReadTokens: 5000, cacheWriteTokens: 800 });
  assert.equal(anthropicUsage(undefined), null);
  assert.equal(anthropicUsage({}), null);
  // Claude Code: every model the call used counts; the plain usage block is the fallback.
  assert.deepEqual(claudeCodeUsage({ usage: { input_tokens: 1, output_tokens: 1 }, modelUsage: {
    'claude-opus-5-5': { inputTokens: 10, outputTokens: 700, cacheReadInputTokens: 6000, cacheCreationInputTokens: 900, costUSD: 0.1 },
    'claude-haiku-5-5': { inputTokens: 30, outputTokens: 20, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 } } }),
  { inputTokens: 40, outputTokens: 720, cacheReadTokens: 6000, cacheWriteTokens: 900 });
  assert.deepEqual(claudeCodeUsage({ usage: { input_tokens: 7, output_tokens: 9, cache_read_input_tokens: 3 }, modelUsage: { 'claude-opus-5-5': {} } }),
    { inputTokens: 7, outputTokens: 9, cacheReadTokens: 3, cacheWriteTokens: 0 });
  assert.equal(claudeCodeUsage({}), null);
  // OpenAI counts cached tokens inside input_tokens.
  assert.deepEqual(openAiUsage({ input_tokens: 9000, output_tokens: 600, input_tokens_details: { cached_tokens: 4000 } }),
    { inputTokens: 5000, outputTokens: 600, cacheReadTokens: 4000, cacheWriteTokens: 0 });

  const parsed = parseCliOutput(JSON.stringify({ type: 'result', is_error: false, num_turns: 2, structured_output: RESULT,
    usage: { input_tokens: 4, output_tokens: 500, cache_read_input_tokens: 100, cache_creation_input_tokens: 7000 } }));
  assert.deepEqual([parsed.usage, parsed.turns], [{ inputTokens: 4, outputTokens: 500, cacheReadTokens: 100, cacheWriteTokens: 7000 }, 2]);
  assert.deepEqual(parseCliOutput(`Here you go:\n${JSON.stringify(RESULT)}`).usage, null, 'a plain-text reply has no envelope to read');

  const createClient = () => ({ beta: { messages: { create: async () => ({ stop_reason: 'end_turn', usage: { input_tokens: 6100, output_tokens: 420 }, content: [{ type: 'text', text: JSON.stringify(RESULT) }] }) } } });
  const viaApi = await createApiProvider({ getSettings: settings({ apiKey: 'k' }), createClient }).score({ resume: 'r', posting: { title: 'x' } });
  assert.deepEqual(viaApi.usage, { inputTokens: 6100, outputTokens: 420, cacheReadTokens: 0, cacheWriteTokens: 0 });
  assert.ok(viaApi.chars > 900, 'the characters sent are counted too');
});

test('the scorer logs what each answered call used', async () => {
  const { repo } = memoryRepo();
  for (const id of ['1', '2', '3']) repo.upsertPosting(posting({ site: 'linkedin', externalId: id, title: `Job ${id}`, company: 'Acme', jobUrl: `https://www.linkedin.com/jobs/view/${id}` }));
  repo.addResume({ name: 'r', mime: 'text/plain', size: 1, text: 'resume' });
  assert.deepEqual(repo.usageSummary(new Date('2026-10-21T16:00:00Z')).today.score, { calls: 0, measured: 0, inputTokens: 0, cachedTokens: 0, outputTokens: 0, costUsd: 0, planUsd: 0, unpriced: 0 });
  const used = { 'Job 1': { inputTokens: 100, outputTokens: 700, cacheReadTokens: 6000, cacheWriteTokens: 900 }, 'Job 2': null };
  const provider = { id: 'claude-cli', status: async () => ({ available: true, detail: 'ok' }),
    score: async ({ posting: item }) => {
      if (item.title === 'Job 3') throw new Error('The reply was cut off.');
      return { ...normalizeScore(RESULT), provider: 'claude-cli', model: 'claude-opus-5-5', usage: used[item.title], turns: 2, chars: 5200 };
    },
    ask: async () => ({ value: {}, provider: 'claude-cli', model: 'claude-opus-5-5', usage: { inputTokens: 50, outputTokens: 60, cacheReadTokens: 0, cacheWriteTokens: 0 } }) };
  const scorer = createScorer({ repo, providers: { 'claude-cli': provider }, log: () => {} });
  const batch = await scorer.scoreBatch(['li-1', 'li-2', 'li-3']);
  assert.deepEqual([batch.scored, batch.failed], [2, 1]);
  await scorer.ask({ kind: 'recommend', system: 's', prompt: 'p', schema: {} });

  const summary = repo.usageSummary(new Date('2026-10-21T16:00:00Z'));
  // Two calls answered, one of them without numbers; the failed one is not a row.
  // Claude Code calls are priced for reference only: 100 in, 6000 read, 900 written and 700 out at Opus 5.5 prices.
  assert.deepEqual(summary.today.score, { calls: 2, measured: 1, inputTokens: 7000, cachedTokens: 6000, outputTokens: 700, costUsd: 0, planUsd: 0.0201, unpriced: 0 });
  assert.deepEqual(summary.today.other, { calls: 1, measured: 1, inputTokens: 50, cachedTokens: 0, outputTokens: 60, costUsd: 0, planUsd: 0.0014, unpriced: 0 });
  assert.deepEqual(summary.month.score, summary.today.score);
  assert.deepEqual([summary.last.measured, summary.last.model, summary.last.turns, summary.last.chars], [false, 'claude-opus-5-5', 2, 5200]);
  assert.equal(repo.getPosting('li-1').score.score, 78, 'the score itself is stored as before');
  // The log is by day: tomorrow starts at nothing, and 30 days still has it.
  const later = repo.usageSummary(new Date('2026-10-23T16:00:00Z'));
  assert.deepEqual([later.today.score.calls, later.month.score.calls], [0, 2]);
  assert.equal(repo.usageSummary(new Date('2026-12-01T16:00:00Z')).month.score.calls, 0);
});

test('one score can ask for its own provider, model and effort; what is left out is as in Settings', () => {
  const ai = { provider: 'claude-cli', model: 'claude-sonnet-5-5', effort: 'medium' };
  assert.equal(scoringChoice(ai, {}), null, 'nothing asked for: Settings as they are');
  assert.equal(scoringChoice(ai, { provider: '', model: null }), null);
  assert.deepEqual(scoringChoice(ai, { effort: 'max' }), { provider: 'claude-cli', model: 'claude-sonnet-5-5', effort: 'max' });
  assert.deepEqual(scoringChoice(ai, { model: 'claude-fable-5-2' }), { provider: 'claude-cli', model: 'claude-fable-5-2', effort: 'medium' });
  // The model in Settings belongs to the provider in Settings: another provider starts from its own default.
  assert.deepEqual(scoringChoice(ai, { provider: 'openai-api' }), { provider: 'openai-api', model: '', effort: 'medium' });
  assert.deepEqual(scoringChoice(ai, { provider: 'anthropic-api', model: 'claude-opus-4-6', effort: 'high' }), { provider: 'anthropic-api', model: 'claude-opus-4-6', effort: 'high' });
  // An effort from Settings that the asked model does not take is left to the model; one asked for is refused.
  assert.equal(scoringChoice({ ...ai, effort: 'xhigh' }, { model: 'claude-opus-4-6' }).effort, '');
  assert.throws(() => scoringChoice(ai, { model: 'claude-opus-4-6', effort: 'xhigh' }), /claude-opus-4-6 takes these efforts: low, medium, high, max/);
  assert.throws(() => scoringChoice(ai, { model: 'claude-haiku-4-5', effort: 'low' }), /takes no effort setting/);
  assert.throws(() => scoringChoice(ai, { effort: 'extreme' }), /effort must be one of/);
  assert.throws(() => scoringChoice(ai, { provider: 'gemini' }), /provider must be one of: claude-cli, anthropic-api, codex-cli, openai-api/);
  assert.throws(() => scoringChoice(ai, { model: 'gpt-6-sol' }), /gpt-6-sol is not a model of claude-cli/);
  assert.throws(() => scoringChoice(ai, { provider: 'codex-cli', model: 'gpt-5.5' }), /not a model of codex-cli/, 'Codex offers fewer models than the OpenAI API');
  assert.throws(() => scoringChoice(ai, { model: 'opus; rm -rf' }), /model must be a model id/);
  assert.throws(() => scoringChoice(ai, { model: 7 }), /model must be a model id/);
  assert.equal(scoringChoice(ai, { model: 'claude-opus-6' }).model, 'claude-opus-6', 'a model newer than the list is let through');
  assert.equal(scoringChoice(ai, { model: 'claude-opus-6', effort: 'max' }).effort, 'max');
  try { scoringChoice(ai, { effort: 'extreme' }); } catch (error) { assert.equal(error.status, 400); }
});

test('every provider scores with the model and effort one call asks for, and says which it used', async () => {
  const use = { model: 'claude-fable-5-2', effort: 'max' };
  const { spawn, calls } = fakeSpawn([{ stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: RESULT }) },
    { stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: RESULT }) }]);
  const getSettings = settings({ model: 'claude-sonnet-5-5', effort: 'low' });
  const cli = createClaudeCliProvider({ getSettings, spawn, detect: async () => ({ available: true, command: 'claude', version: 'x' }) });
  const chosen = await cli.score({ resume: 'r', posting: { title: 'x' }, use });
  assert.deepEqual(calls[0].args.slice(-4), ['--effort', 'max', '--model', 'claude-fable-5-2']);
  assert.deepEqual([chosen.model, chosen.effort], ['claude-fable-5-2', 'max']);
  const usual = await cli.score({ resume: 'r', posting: { title: 'x' } });
  assert.deepEqual(calls[1].args.slice(-4), ['--effort', 'low', '--model', 'claude-sonnet-5-5'], 'the next score is back on Settings');
  assert.deepEqual([usual.model, usual.effort], ['claude-sonnet-5-5', 'low']);
  assert.deepEqual([getSettings().ai.model, getSettings().ai.effort], ['claude-sonnet-5-5', 'low']);

  let sent;
  const api = createApiProvider({ getSettings: settings({ apiKey: 'sk-ant-test', model: 'claude-haiku-5-5', effort: '' }),
    createClient: () => ({ beta: { messages: { create: async request => { sent = request; return { stop_reason: 'end_turn', model: request.model, content: [{ type: 'text', text: JSON.stringify(RESULT) }], usage: {} }; } } } }) });
  const viaApi = await api.score({ resume: 'r', posting: { title: 'x' }, use });
  assert.deepEqual([sent.model, sent.output_config.effort, sent.max_tokens], ['claude-fable-5-2', 'max', 32000]);
  assert.deepEqual([viaApi.model, viaApi.effort], ['claude-fable-5-2', 'max']);
  assert.equal((await api.score({ resume: 'r', posting: { title: 'x' } })).effort, null, 'no effort sent: the model\'s own');
  assert.equal(sent.model, 'claude-haiku-5-5');

  let body;
  const openai = createOpenAiProvider({ getSettings: settings({ provider: 'openai-api', openaiApiKey: 'sk-test', model: 'gpt-6-luna', effort: 'low' }),
    fetch: async (_url, options) => { body = JSON.parse(options.body); return { ok: true, status: 200, json: async () => ({ model: body.model, status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(RESULT) }] }], usage: {} }) }; } });
  const viaOpenAi = await openai.score({ resume: 'r', posting: { title: 'x' }, use: { model: 'gpt-6.1-sol', effort: 'high' } });
  assert.deepEqual([body.model, body.reasoning.effort], ['gpt-6.1-sol', 'high']);
  assert.deepEqual([viaOpenAi.model, viaOpenAi.effort], ['gpt-6.1-sol', 'high']);
});

test('the scorer gives one score its own choice, stores what made it, and leaves Settings alone', async () => {
  const { repo } = memoryRepo();
  for (const id of ['1', '2']) repo.upsertPosting(posting({ site: 'linkedin', externalId: id, title: `Job ${id}`, company: 'Acme', jobUrl: `https://www.linkedin.com/jobs/view/${id}` }));
  repo.addResume({ name: 'r', mime: 'text/plain', size: 1, text: 'resume' });
  repo.updateSettings({ ai: { model: 'claude-sonnet-5-5', effort: 'low' } });
  const asked = [];
  const standIn = (id, available = true) => ({ id, status: async () => ({ available, detail: available ? 'ok' : `Add a key for ${id}.` }),
    score: async ({ use }) => { asked.push([id, use]); return { ...normalizeScore(RESULT), provider: id, model: use?.model || 'from-settings', effort: use ? use.effort || null : 'low' }; } });
  const scorer = createScorer({ repo, providers: { 'claude-cli': standIn('claude-cli'), 'anthropic-api': standIn('anthropic-api'), 'openai-api': standIn('openai-api', false) }, log: () => {} });

  const usual = await scorer.score('li-1');
  assert.deepEqual(asked.pop(), ['claude-cli', undefined], 'nothing asked for: the provider reads Settings itself');
  assert.deepEqual([usual.provider, usual.model, usual.effort], ['claude-cli', 'from-settings', 'low']);

  const kept = await scorer.score('li-1', { choice: { model: 'claude-fable-5-2', effort: 'max' } });
  assert.equal(asked.length, 0, 'an existing score comes back as it is unless forced');
  assert.equal(kept.model, 'from-settings');
  const again = await scorer.score('li-1', { force: true, choice: { model: 'claude-fable-5-2', effort: 'max' } });
  assert.deepEqual(asked.pop(), ['claude-cli', { model: 'claude-fable-5-2', effort: 'max' }]);
  assert.deepEqual([again.provider, again.model, again.effort], ['claude-cli', 'claude-fable-5-2', 'max']);
  assert.deepEqual([repo.getPosting('li-1').score.model, repo.getPosting('li-1').score.effort], ['claude-fable-5-2', 'max'], 'the score says what made it');

  const other = await scorer.score('li-2', { choice: { provider: 'anthropic-api' } });
  assert.deepEqual(asked.pop(), ['anthropic-api', { model: '', effort: 'low' }], 'another provider: its own default model, the effort from Settings');
  assert.equal(other.provider, 'anthropic-api');
  await assert.rejects(scorer.score('li-2', { force: true, choice: { provider: 'openai-api' } }), error => error.status === 409 && /Add a key for openai-api/.test(error.message));
  await assert.rejects(scorer.score('li-2', { force: true, choice: { effort: 'extreme' } }), error => error.status === 400);
  assert.equal(asked.length, 0);

  const { ai } = repo.getSettings();
  assert.deepEqual([ai.provider, ai.model, ai.effort], ['claude-cli', 'claude-sonnet-5-5', 'low'], 'Settings are as they were');
  assert.equal(repo.usageSummary(new Date('2026-10-21T16:00:00Z')).today.score.calls, 3, 'each answered call is in the usage log');
});
