import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile, spawn } from 'node:child_process';
import { createAgentEngine, createAgentPrompt } from '../server/assistant/engine-agent.mjs';
import { clearAntigravityHomes } from '../server/assistant/antigravity.mjs';
import { fillWithHelper } from '../server/assistant/helper.mjs';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { settingsPatch } from '../server/validation.mjs';
import { costOf, priceOf } from '../server/jobs/scoring/prices.mjs';
import { ANTIGRAVITY_MODELS, GEMINI_MODELS, PROVIDERS, ASSISTANT_NAMES, ASSISTANT_ENGINES, PROVIDER_IDS,
  helperChoice, scoringChoice, effortsFor } from '../server/jobs/scoring/models.mjs';

const id = 'antigravity-cli';
const model = ANTIGRAVITY_MODELS[0].id;
const standIn = fileURLToPath(new URL('./antigravity-stand-in.cjs', import.meta.url));
const request = { system: 'Check', prompt: 'Question', schema: { type: 'object' } };
const usage = { inputTokens: 11, outputTokens: 10, cacheReadTokens: 5, cacheWriteTokens: 0 };

function fixture(t, ...modes) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-agy-'));
  t.after(async () => {
    await state.close?.();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const dataDir = path.join(root, 'app data');
  const env = { AGY_BIN: process.execPath, HOME: root, USERPROFILE: root,
    APPDATA: path.join(root, 'roaming'), LOCALAPPDATA: path.join(root, 'local'),
    DAYJOB_DATA_DIR: dataDir, GEMINI_API_KEY: 'unused', GOOGLE_APPLICATION_CREDENTIALS: 'unused',
    GOOGLE_OTHER: 'unused', CODEX_HOME: root, SystemRoot: process.env.SystemRoot, PATH: process.env.PATH };
  const state = { signedIn: true, time: 0, stopped: 0, command: '' };
  const probes = [], calls = [], children = [];
  const check = (args, { env: child, cwd }) => ({
    args, cwd, privateHome: child.HOME === child.USERPROFILE && child.HOME === cwd &&
      child.HOME.startsWith(dataDir + path.sep) && fs.existsSync(child.HOME),
    userHome: child.HOME === root && child.USERPROFILE === root,
    preserved: child.APPDATA === env.APPDATA && child.LOCALAPPDATA === env.LOCALAPPDATA,
    clean: !Object.keys(child).some(name => /^(GOOGLE_|GEMINI_API_KEY$|CODEX_HOME$)/i.test(name)),
    disabled: child.AGY_CLI_DISABLE_AUTO_UPDATE === '1',
  });
  const options = {
    id, env, dataDir, clock: () => state.time, timeoutMs: 4000,
    getSettings: () => ({ ai: { provider: id, antigravityCommand: state.command } }),
    run(command, args, opts, done) {
      const record = check(args, opts);
      probes.push(record);
      if (command !== process.execPath) return done(Error('unexpected command'), '', '');
      const signedIn = record.userHome ? state.userSignedIn ?? state.signedIn : state.signedIn;
      execFile(process.execPath, [standIn, signedIn ? 'ok' : 'signed-out', ...args], opts, done);
    },
    spawn(command, args, opts) {
      assert.equal(command, process.execPath);
      const mode = modes.shift();
      assert.ok(mode);
      const agent = fs.readFileSync(path.join(opts.cwd, '.agents', 'agents', 'dayjob', 'agent.md'), 'utf8');
      const settings = JSON.parse(fs.readFileSync(path.resolve(opts.cwd, args[args.indexOf('--settings') + 1]), 'utf8'));
      const call = { ...check(args, opts), agent, settings };
      calls.push(call);
      const child = spawn(process.execPath, [standIn, mode, ...args], opts);
      children.push(child);
      const end = child.stdin.end.bind(child.stdin);
      child.stdin.end = input => { call.input = input; return end(input); };
      return child;
    },
    stop(child) { state.stopped++; child.kill(); },
  };
  t.after(() => { for (const child of children) if (child.exitCode === null && !child.killed) child.kill(); });
  function verifyHomes() {
    const records = [...probes, ...calls];
    assert.equal(new Set(records.map(x => x.cwd)).size, records.length);
    for (const item of records) {
      if (item.userHome) {
        assert.deepEqual(item.args, ['login', '--status']);
        assert.ok(item.cwd.startsWith(dataDir + path.sep));
      } else assert.ok(item.privateHome);
      assert.ok(item.preserved && item.clean && item.disabled);
      assert.ok(!fs.existsSync(item.cwd));
    }
  }
  return { options, state, calls, env, dataDir, root, verifyHomes, probes, children };
}

test('a configured wrapper in a path with spaces receives private probes and prompts', async t => {
  const h = fixture(t);
  const dir = path.join(h.root, 'stand in');
  fs.mkdirSync(dir);
  const windows = process.platform === 'win32';
  const wrapper = path.join(dir, windows ? 'stand-in.cmd' : 'stand-in');
  fs.copyFileSync(standIn, path.join(dir, 'fake.cjs'));
  const script = windows ? '@echo off\r\n"' + process.execPath + '" "%~dp0fake.cjs" ok %*\r\n'
    : '#!/bin/sh\nexec "' + process.execPath + '" "' + path.join(dir, 'fake.cjs') + '" ok "$@"\n';
  fs.writeFileSync(wrapper, script, { mode: 0o700 });
  delete h.env.AGY_BIN;
  h.state.command = wrapper;
  const agent = createAgentPrompt({ ...h.options, spawn,
    run(cmd, args, opts, done) {
      // Never fall through to a host executable in this integration test.
      if (cmd.replace(/^"|"$/g, '') !== wrapper) return done(Error('unavailable'), '', '');
      return execFile(cmd, args, opts, done);
    },
  });
  assert.ok((await agent.status()).available);
  const reply = await agent.ask(request);
  assert.deepEqual(reply.usage, usage);
  assert.deepEqual(fs.readdirSync(path.join(h.dataDir, 'dayjob-antigravity')), []);
});

test('catalog, settings, default model, helper, effort validation and unpriced subscription', t => {
  const { root } = fixture(t);
  assert.deepEqual(ASSISTANT_ENGINES, PROVIDER_IDS);
  assert.equal(ASSISTANT_NAMES[id], 'Antigravity');
  assert.equal(PROVIDERS[id].family, 'gemini');
  assert.equal(PROVIDERS[id].defaultModel, '');
  assert.deepEqual(PROVIDERS[id].models.map(m => m.id), [3, 4, 1, 5].map(i => GEMINI_MODELS[i].id));
  const levels = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
  for (const value of ['', ...ANTIGRAVITY_MODELS.map(item => item.id)]) {
    const ai = { provider: id, model: value, antigravityCommand: path.join(root, 'stand-in.cmd') };
    assert.deepEqual(settingsPatch({ ai }).ai, ai);
    assert.deepEqual(helperChoice(id + '|' + value), { engine: id, model: value });
    assert.deepEqual(effortsFor(id, value), levels);
    for (const effort of levels) assert.equal(scoringChoice(ai, { effort }).effort, effort);
    assert.throws(() => scoringChoice(ai, { effort: 'minimal' }));
    assert.equal(priceOf(value, new Date(), id), null);
    assert.equal(costOf(value, usage, 1, new Date(), id), null);
  }
  for (const bad of [GEMINI_MODELS[0].id, GEMINI_MODELS[2].id, '--help', 'unknown']) {
    assert.throws(() => settingsPatch({ ai: { provider: id, model: bad } }));
    assert.throws(() => scoringChoice({}, { provider: id, model: bad }));
    assert.equal(helperChoice(id + '|' + bad), null);
  }
  assert.throws(() => settingsPatch({ ai: { antigravityCommand: 'x'.repeat(1025) } }));
});

test('discovery falls through in order and distinguishes a missing CLI from a missing installation', async t => {
  const { options, state, env } = fixture(t);
  // Exercise Windows lookup with a POSIX-style home on every host. All
  // installation paths are virtual, separate from the private probe homes.
  const root = '/tmp/stand-in';
  env.HOME = env.USERPROFILE = root;
  env.LOCALAPPDATA = path.posix.join(root, 'local');
  env.AGY_BIN = path.posix.join(root, 'override.exe');
  state.command = path.posix.join(root, 'setting.exe');
  const local = path.win32.join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe');
  const last = path.win32.join(root, '.local', 'bin', 'agy.exe');
  const order = [state.command, env.AGY_BIN, 'agy', 'agy.cmd', local, last];
  const present = new Set(order);
  const directories = new Set();
  const tried = [];
  let winner = '';
  const agent = createAgentPrompt({ ...options, platform: 'win32', fsImpl: {
    existsSync: file => present.has(file),
    statSync: file => ({ isDirectory: () => directories.has(file) }),
  }, run(cmd, args, opts, done) {
    const file = cmd.replace(/^"|"$/g, '');
    if (args[0] === '--version') tried.push(file);
    return done(file === winner ? null : Error(), 'stand-in', '');
  } });
  for (const [index, item] of order.entries()) {
    tried.length = 0;
    winner = item;
    assert.equal((await agent.status(undefined, true)).available, true);
    assert.deepEqual(tried, order.slice(0, index + 1));
  }
  present.delete(last);
  winner = '';
  assert.equal((await agent.status()).reason, 'not-installed');
  directories.add(path.win32.join(env.LOCALAPPDATA, 'Programs', 'antigravity'));
  state.time += 2999;
  assert.equal((await agent.status()).reason, 'not-installed');
  state.time++;
  assert.equal((await agent.status()).reason, 'cli-missing');
  directories.clear();
  directories.add(path.win32.join(root, '.gemini', 'antigravity'));
  state.time += 3000;
  assert.equal((await agent.status()).reason, 'cli-missing');
  state.time += 3000;
  winner = state.command;
  assert.equal((await agent.status()).available, true);
});

test('shared probes compare a failed private login once and expire sign-out after three seconds', async t => {
  const h = fixture(t);
  h.state.signedIn = false;
  const agent = createAgentPrompt(h.options);
  const lookup = () => Promise.all(Array.from({ length: 10 }, () => agent.status()));
  assert.ok((await lookup()).every(s => s.reason === 'signed-out' && s.signedOut && !s.available));
  await assert.rejects(agent.ask(request), e => e.reason === 'signed-out');
  h.state.signedIn = true;
  h.state.time = 2999;
  assert.equal((await agent.status()).available, false);
  assert.deepEqual(h.probes.map(p => p.args), [['--version'], ['login', '--status'], ['login', '--status']]);
  assert.deepEqual(h.probes.map(p => p.userHome), [false, false, true]);
  h.state.time++;
  assert.ok((await lookup()).every(s => s.available && s.billing === 'subscription'));
  assert.deepEqual(h.probes.map(p => p.userHome), [false, false, true, false, false]);
  assert.equal(h.calls.length, 0);
  h.verifyHomes();
});

test('a sign-in available only in the user home never starts an agent or asks for another login', async t => {
  const h = fixture(t, 'ok');
  h.state.signedIn = false;
  h.state.userSignedIn = true;
  const agent = createAgentPrompt(h.options);
  const states = await Promise.all(Array.from({ length: 6 }, () => agent.status()));
  for (const status of states) {
    assert.equal(status.available, false);
    assert.equal(status.reason, 'other');
    assert.ok(!status.signedOut);
    assert.match(status.detail, /Dayjob could not use Antigravity's sign-in/);
    assert.doesNotMatch(status.detail, /agy login/i);
  }
  await assert.rejects(agent.ask(request), error => error.reason === 'other');
  assert.deepEqual(h.probes.map(p => p.userHome), [false, false, true]);
  assert.equal(h.calls.length, 0);
  h.state.signedIn = true;
  h.state.time += 3000;
  assert.ok((await agent.ask(request)).value);
  assert.equal(h.calls.length, 1);
  assert.ok(h.calls[0].privateHome);
  assert.deepEqual(h.probes.map(p => p.userHome), [false, false, true, false, false]);
  h.verifyHomes();
});

test('private agent and deny settings are recreated for concurrent stdin requests, including large and fragmented replies', async t => {
  const h = fixture(t, 'ok', 'fragmented');
  const agent = createAgentPrompt({ ...h.options, dataDir: undefined });
  const prompt = 'x'.repeat(190 * 1024);
  const [first, second] = await Promise.all([agent.ask({ ...request, prompt, use: { model, effort: 'none' } }), agent.ask(request)]);
  assert.deepEqual(first.usage, usage);
  assert.equal(first.value.length, h.calls[0].input.length);
  assert.ok(h.calls[0].input.includes(prompt));
  assert.deepEqual(second.value, { value: '完成' });
  const expected = ['--agent', 'dayjob', '--no-server', '--disable-slash-commands', '--settings', 'settings.json',
    '--output-format', 'stream-json'];
  assert.deepEqual(h.calls[0].args, [...expected, '--model', model, '--effort', 'none']);
  assert.deepEqual(h.calls[1].args, expected);
  for (const call of h.calls) {
    const [header, instructions] = call.agent.split('# System Prompt\n');
    assert.equal(header, '---\nname: dayjob\ndescription: Text planner without tools\nmainAgent: true\nsubagent: false\ninheritMcp: false\nexcludeDefaultComponents: true\ntools: []\n---\n');
    assert.match(instructions, /Dayjob.*JSON/);
    assert.deepEqual(call.settings, { agentMode: '', toolPermission: 'strict', showHeadlessSessions: false,
      permissions: { allow: [], deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] } });
  }
  assert.equal(h.probes.length, 2);
  assert.equal(h.calls.length, 2);
  h.verifyHomes();
});

for (const mode of ['tool', 'twice', 'wrong', 'no-init', 'duplicate-init', 'missing', 'duplicate',
  'error', 'garbage', 'trailing', 'hang', 'late']) {
  test('refuse ' + mode + ' before any answer or action escapes and clean the private home', async t => {
    const timeout = mode === 'hang' || mode === 'late';
    const once = timeout || mode === 'error';
    const h = fixture(t, ...(once ? [mode] : [mode, mode]));
    const engine = createAgentEngine({ ...h.options, timeoutMs: timeout ? 300 : 5000 });
    let actions = 0;
    const started = Date.now();
    const tool = ['tool', 'twice'].includes(mode);
    await assert.rejects(engine.send({ id: mode, text: 'Question', system: 'Plan',
      onText() { actions++; }, callTool() { actions++; } }),
      e => e.code === (tool ? 'agent-tool' : mode === 'error' ? 'agent-cli' : 'invalid-reply'));
    assert.equal(actions, 0);
    assert.equal(h.calls.length, once ? 1 : 2);
    assert.equal(h.state.stopped, mode === 'missing' ? 0 : h.calls.length);
    assert.ok((await engine.status()).available);
    if (!timeout) assert.ok(Date.now() - started < 4500);
    h.verifyHomes();
  });
}

test('a reply that used a tool is asked for once more, and an unknown step does no harm', async t => {
  const h = fixture(t, 'tool', 'plan', 'unknown-plan');
  const engine = createAgentEngine({ ...h.options, log() {} });
  let shown = '';
  for (let i = 0; i < 2; i++) await engine.send({ id: 'again', text: 'Question', system: 'Plan', onText: text => { shown += text; } });
  assert.equal(shown, 'ReadyReady');
  assert.equal(h.calls.length, 3);
  assert.match(h.calls[1].input, /Your previous reply was discarded/);
  h.verifyHomes();
});

for (const mode of ['auth', 'auth-no-newline']) {
  test('a zero-turn login error before init marks the shared service signed out: ' + mode, async t => {
    const h = fixture(t, mode, 'ok');
    const agent = createAgentPrompt(h.options);
    const engine = createAgentEngine({ id, agent });
    assert.ok((await engine.status()).available);
    h.state.time += 5000;
    await assert.rejects(agent.ask(request), e => e.reason === 'signed-out' && /agy login/.test(e.message));
    const status = await engine.status();
    assert.equal(status.reason, 'signed-out');
    assert.equal(status.available, false);
    assert.equal(status.signedOut, true);
    await assert.rejects(agent.ask(request), e => e.reason === 'signed-out');
    assert.equal(h.calls.length, 1);
    h.state.time += 3000;
    assert.ok((await agent.ask(request)).value);
    h.verifyHomes();
  });
}

test('result errors give safe messages and only the login failure can precede init', async t => {
  const h = fixture(t, 'early-error', 'early-success', 'early-error', 'early-success', 'quota', 'rate', 'other-error');
  const agent = createAgentPrompt(h.options);
  for (let i = 0; i < 2; i++) await assert.rejects(agent.ask(request), e => e.code === 'invalid-reply' && !e.reason);
  for (let i = 0; i < 2; i++) await assert.rejects(agent.ask(request),
    e => e.code === 'rate-limit' && e.message === 'Antigravity usage limit reached. Try again after it resets.');
  await assert.rejects(agent.ask(request), e => e.code === 'agent-cli' && /Antigravity/.test(e.message)
    && !/private-marker|invalid response/.test(e.message));
  assert.equal((await agent.status()).available, true);
  h.verifyHomes();
});

test('assistant dispatches a declared Dayjob action only from the completed text plan, and the helper shares that engine', async t => {
  const h = fixture(t, 'action', 'plan', 'helper');
  const engine = createAgentEngine(h.options);
  const actions = [], answers = [];
  const result = await engine.send({ id: 'test', system: 'Plan', text: 'Question', model, effort: 'xhigh',
    tools: [{ name: 'check', description: 'Check', input_schema: { type: 'object', properties: {}, additionalProperties: false } }],
    onText: value => answers.push(value), callTool(name) { actions.push(name); return { ok: true, content: '{}' }; } });
  assert.deepEqual(actions, ['check']);
  assert.deepEqual(answers, ['Ready']);
  assert.equal(result.rounds, 2);
  assert.equal(result.usage.inputTokens, 22);
  assert.ok(h.calls[0].agent.includes('text planning step of Dayjob'));
  assert.ok(h.calls[0].input.includes('Question'));
  assert.deepEqual(h.calls[0].args.slice(-2), ['--effort', 'xhigh']);
  const [helper] = await fillWithHelper({ engine, model: '', plan: { fields: [] } });
  assert.equal(helper.status, 'done');
  assert.equal(h.calls.length, 3);
  assert.ok(!h.calls[2].args.includes('--model'));
  h.verifyHomes();
});

test('cancellation removes the private home, and startup cleanup skips live sessions and unrelated files', async t => {
  const h = fixture(t, 'hang');
  const controller = new AbortController();
  const started = Promise.withResolvers();
  const agent = createAgentPrompt({ ...h.options, spawn(...args) {
    const child = h.options.spawn(...args);
    started.resolve();
    return child;
  } });
  const pending = agent.ask({ ...request, signal: controller.signal });
  await started.promise;
  const active = h.calls[0].cwd;
  const stale = path.join(path.dirname(active), 'run-' + process.pid + '-abcdef');
  const unrelated = path.join(path.dirname(active), 'unrelated');
  fs.mkdirSync(stale);
  fs.mkdirSync(unrelated);
  clearAntigravityHomes(h.dataDir);
  assert.ok(fs.existsSync(active) && fs.existsSync(unrelated));
  assert.ok(!fs.existsSync(stale));
  controller.abort(Error('stopped'));
  await assert.rejects(pending, /stopped/);
  assert.equal(h.state.stopped, 1);
  h.verifyHomes();
});

test('app scoring, skills, assistant and review use the selected subscription, with no price and one shared lookup', async t => {
  const h = fixture(t, 'score', 'skills', 'plan', 'review');
  const leftover = path.join(h.dataDir, 'dayjob-antigravity', 'run-' + process.pid + '-abcdef');
  fs.mkdirSync(leftover, { recursive: true });
  const app = await createApp({ dataDir: h.dataDir, antigravityAgent: h.options, startScheduler: false,
    detectJobspy: async () => ({ available: false }), notify() {}, log() {} });
  h.state.close = () => app.close();
  assert.ok(!fs.existsSync(leftover));
  const origin = await app.listen(0);
  const get = async route => (await fetch(origin + route)).json();
  app.repo.updateSettings({ ai: { provider: id, model, effort: 'high', scoreMode: 'manual' }, skills: { model: true } });
  const boot = await get('/api/bootstrap');
  const post = (route, body, method = 'POST') => fetch(origin + route, { method,
    headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': boot.csrfToken }, body: JSON.stringify(body) });
  const selected = await post('/api/assistant/settings', { engine: id, models: { [id]: model }, helper: id + '|' + model }, 'PATCH');
  assert.equal(selected.status, 200);
  assert.equal((await get('/api/scoring/status?provider=' + id)).available, true);
  assert.equal((await get('/api/scoring/status')).billing, 'subscription');
  app.repo.addResume({ name: 'cv', mime: 'text/plain', size: 3, text: 'SQL' });
  const job = app.repo.upsertPosting(posting({ site: 'manual', externalId: 'stand-in', title: 'Role',
    description: 'Requires SQL. '.repeat(20), jobUrl: 'https://example.invalid/role' }));
  const score = await app.scorer.score(job.id);
  assert.equal(score.score, 80);
  assert.equal(score.provider, id);
  assert.equal(score.model, model);
  assert.equal(score.effort, 'high');
  await app.skillReader.settled();
  assert.ok(app.db.prepare('SELECT 1 FROM posting_skills WHERE posting_id=?').get(job.id));
  const chat = await post('/api/assistant/chat', { text: 'Question' });
  assert.equal(chat.status, 200);
  const turn = JSON.parse((await chat.text()).trim().split('\n').at(-1)).conversation.turns.at(-1);
  assert.equal(turn.engine, id);
  assert.equal(turn.text, 'Ready');
  const view = await app.protection.manage({ type: 'view' });
  await app.protection.manage({ type: 'policy', nonce: view.nonce, baseRevision: view.profile.revision,
    settings: { ...view.review, mode: 'smart' } });
  const { epoch, revision } = app.protection.profile();
  await app.protection.review({ op: 'before', data: { epoch, revision, task: 'review', tab: 1, document: 1,
    fields: [{ ref: 'a', label: 'Desired salary', kind: 'text', value: '' }] } });
  const logged = app.db.prepare('SELECT kind, provider, cost_usd, key_id, input_tokens, cache_read_tokens, output_tokens FROM ai_usage ORDER BY id').all();
  assert.deepEqual(logged.map(row => row.kind), ['score', 'skills', 'assistant', 'review-before']);
  assert.ok(logged.every(row => row.provider === id && row.key_id === null && row.cost_usd === null &&
    row.input_tokens === 11 && row.cache_read_tokens === 5 && row.output_tokens === 10));
  assert.equal(h.probes.length, 2);
  assert.equal(h.calls.length, 4);
  for (const call of h.calls) assert.equal(call.args[call.args.indexOf('--model') + 1], model);
  assert.deepEqual(h.calls[0].args.slice(-2), ['--effort', 'high']);
  h.verifyHomes();
});
