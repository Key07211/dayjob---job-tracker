import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from './assistant-stand-ins.mjs';
import { spawn as processSpawn } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

test('assistant and helper can switch between CLI sign-ins and APIs without switching the scoring service', async t => {
  const { app, call } = await start({ settings: null });
  t.after(() => app.close());
  const scoring = app.repo.getSettings().ai.provider;
  const models = { 'codex-cli': 'gpt-6.3-astra', 'gemini-cli': 'gemini-3.5-flash-lite' };
  const switchTo = body => call('/api/assistant/settings', { method: 'PATCH', body });
  for (const [engine, helper] of [
    ['codex-cli', 'gemini-cli|gemini-3.5-flash-lite'],
    ['gemini-cli', 'codex-cli|gpt-6.1-terra'],
    ['openai-api', 'codex-cli|gpt-6.1-terra'],
  ]) {
    const saved = await switchTo({ engine, helper, models });
    assert.equal(saved.status, 200);
    const { settings } = (await call('/api/assistant')).body;
    assert.equal(settings.engine, engine);
    assert.equal(settings.helper, helper);
    for (const [name, model] of Object.entries(models)) assert.equal(settings.models[name], model);
    assert.equal(app.repo.getSettings().ai.provider, scoring);
    assert.equal(settings.mailCodes, false);
  }
  for (const patch of [
    { models: { 'gemini-cli': 'gpt-6.2-sol' } },
    { models: { 'codex-cli': '--help' } },
    { helper: 'codex-cli|gemini-helium' },
    { engine: 'unrecognized-cli' },
  ])
    assert.equal((await switchTo(patch)).status, 400);
});

// Replace only the external programs. Keep stdin, the real conversation
// loop, JSON validation, tool dispatch and cancellation in the test.
function program(id, replies, { signedIn = true, version = '0.180.0', timeoutMs = 6000 } = {}) {
  const calls = [];
  const deleted = [];
  const getSettings = () => ({ ai: { codexCommand: 'codex', geminiCommand: 'gemini' } });
  function run(command, args, options, cb) {
    if (args[0] === '--delete-session') {
      deleted.push({ id: args[1], cwd: options.cwd });
      return cb(null, 'Deleted synthetic session', '');
    }
    if (args[0] === '--version') return cb(null, id === 'codex-cli' ? 'codex-cli ' + version : '0.74.1', '');
    if (args[0] === 'exec')
      return cb(
        null,
        version === '0.100.0' ? '--json' : '--ignore-user-config --ephemeral --sandbox --json --output-schema',
        ''
      );
    if (args[0] === 'features')
      return cb(
        null,
        [
          'shell_tool',
          'view_image',
          'hooks',
          'apps',
          'plugins',
          'browser_use',
          'computer_use',
          'image_generation',
          'multi_agent',
          'shell_snapshot',
        ]
          .map(name => name + ' stable false')
          .join('\n'),
        ''
      );
    if (args[0] === 'login')
      return cb(signedIn ? null : Error('signed out'), '', signedIn ? 'Logged in using ChatGPT' : 'Not logged in');
    cb(
      null,
      '--admin-policy --skip-trust --session-id --delete-session --output-format --approval-mode --allowed-mcp-server-names --extensions',
      ''
    );
  }
  function spawn(command, args, opts) {
    const reply = replies.shift();
    const call = { command, args, cwd: opts.cwd, env: Object.keys(opts.env || {}), prompt: '' };
    if (id === 'gemini-cli') {
      call.rules = readFileSync(path.resolve(opts.cwd, 'tools.toml'), 'utf8');
      call.settings = JSON.parse(readFileSync(path.resolve(opts.cwd, '.gemini', 'settings.json'), 'utf8'));
    }
    calls.push(call);
    const child = processSpawn(
      process.execPath,
      [
        '-e',
        reply === 'hold'
          ? 'setTimeout(()=>{}, 60000)'
          : 'process.stdin.resume();process.stdin.on("end",()=>{process.stdout.write(' + JSON.stringify(reply) + ')})',
      ],
      { ...opts, shell: false }
    );
    call.exited = new Promise(resolve => child.once('close', resolve));
    const write = child.stdin.end.bind(child.stdin);
    child.stdin.end = input => {
      call.prompt = input;
      return write(input);
    };
    return child;
  }
  const logs = [];
  return { calls, deleted, logs, config: { id, getSettings, run, spawn, timeoutMs, log: line => logs.push(line) } };
}
const envelope = (text, name = '', args = {}) => JSON.stringify({ text, name, arguments: JSON.stringify(args) });
const codex = (text, extra = []) =>
  [
    { type: 'thread.started', thread_id: 'fixture' },
    { type: 'turn.started' },
    ...extra,
    { type: 'item.completed', item: { type: 'agent_message', text } },
    { type: 'turn.completed', usage: { input_tokens: 120, cached_input_tokens: 30, output_tokens: 8 } },
  ]
    .map(o => JSON.stringify(o))
    .join('\n');
const sample = {
  id: 'case',
  text: 'where is the synthetic listing?',
  system: 'Look up a job using the provided function.',
  tools: [
    {
      name: 'list_postings',
      description: 'Read listings',
      input_schema: {
        type: 'object',
        additionalProperties: false,
        required: ['limit'],
        properties: { limit: { type: 'integer', minimum: 1, maximum: 10 } },
      },
    },
  ],
};

test('Codex sign-in can ask for a declared tool, reuse its result, and report cached input only once', async () => {
  const { createAgentEngine } = await import('../server/assistant/engine-agent.mjs');
  const h = program('codex-cli', [codex(envelope('', 'list_postings', { limit: 2 })), codex(envelope('Found two.'))]);
  const engine = createAgentEngine(h.config);
  let shown = '';
  const actions = [];
  const result = await engine.send({
    ...sample,
    model: 'gpt-6.3-astra',
    onText: text => {
      shown += text;
    },
    callTool: async (name, input) => {
      actions.push({ name, input });
      return { ok: true, content: 'two synthetic jobs' };
    },
  });
  assert.deepEqual(actions, [{ name: 'list_postings', input: { limit: 2 } }]);
  assert.equal(shown, 'Found two.');
  assert.deepEqual(result.usage, { inputTokens: 180, cacheReadTokens: 60, outputTokens: 16, cacheWriteTokens: 0 });
  assert.equal(result.rounds, 2);
  assert.match(h.calls[1].prompt, /two synthetic jobs/);
  for (const c of h.calls) {
    assert.ok(!existsSync(c.cwd));
    assert.ok(!c.args.join(' ').includes(sample.text));
    assert.deepEqual(
      c.env.filter(v => /API_KEY|TOKEN/.test(v)),
      []
    );
    for (const flag of [
      '--ignore-user-config',
      '--sandbox',
      'read-only',
      '--ephemeral',
      '--json',
      '--output-schema',
      'shell_tool',
      'view_image',
      'hooks',
    ]) {
      assert.ok(c.args.includes(flag), 'missing ' + flag);
    }
  }
});

test('an unsupported CLI, built-in action, malformed response or undeclared tool never runs an application action', async () => {
  const { createAgentEngine } = await import('../server/assistant/engine-agent.mjs');
  const go = envelope('', 'list_postings', { limit: 2 });
  for (const reply of [
    codex(go, [{ type: 'item.started', item: { type: 'command_execution' } }]),
    codex(go, [{ type: 'item.completed', item: { type: 'file_change' } }]),
    codex(envelope('', 'browser_submit', {})),
    codex(envelope('', 'list_postings', { limit: 22 })),
    codex(envelope('', 'list_postings', { limit: 1, inject: 'do not echo' })),
    codex(go).split('\n').slice(0, -1).join('\n'),
    codex(go) + '\n' + codex(go),
    codex('malformed do not echo'),
  ]) {
    const h = program('codex-cli', [reply, reply]);
    let count = 0;
    await assert.rejects(
      createAgentEngine(h.config).send({
        ...sample,
        callTool: () => {
          count++;
        },
      }),
      e => !e.message.includes('do not echo') && ['invalid-reply', 'agent-tool'].includes(e.code)
    );
    assert.equal(count, 0);
    assert.equal(h.calls.length, 2, 'one more request, and no third');
    assert.doesNotMatch(h.logs.join(), /do not echo/);
    assert.ok((await createAgentEngine(h.config).status()).available, 'a slip of the model is not a fault of the service');
  }
  const old = program('codex-cli', [codex(go)], { version: '0.100.0' });
  const state = await createAgentEngine(old.config).status();
  assert.equal(state.reason, 'update');
  assert.equal(state.available, false);
  assert.match(state.detail, /Update/);
  const out = program('codex-cli', [], { signedIn: false });
  assert.equal((await createAgentEngine(out.config).status()).reason, 'signed-out');
  await assert.rejects(createAgentEngine(out.config).send(sample), /Sign in to Codex/);
  assert.equal(out.calls.length, 0);
});

test('what Codex notes for itself does not end a reply, and its last message is the answer', async () => {
  const { createAgentEngine } = await import('../server/assistant/engine-agent.mjs');
  const list = { type: 'todo_list', items: [{ text: 'read the page', completed: false }] };
  const extra = [
    { type: 'error', message: 'Reconnecting... 1/5' },
    { type: 'item.started', item: list },
    { type: 'item.updated', item: list },
    { type: 'item.completed', item: { type: 'error', message: 'a warning' } },
    { type: 'item.started', item: { type: 'tool_call', tool: 'exec' } },
    { type: 'item.completed', item: { type: 'tool_call', tool: 'exec' } },
    { type: 'item.completed', item: { type: 'reasoning', text: 'thinking' } },
    { type: 'item.completed', item: { type: 'agent_message', text: 'I will look at the listings first.' } },
  ];
  const h = program('codex-cli', [codex(envelope('', 'list_postings', { limit: 2 }), extra), codex(envelope('Found two.'), extra)]);
  const actions = [];
  let shown = '';
  const result = await createAgentEngine(h.config).send({
    ...sample,
    onText: text => { shown += text; },
    callTool: async (name, input) => { actions.push({ name, input }); return { ok: true, content: 'two' }; },
  });
  assert.deepEqual(actions, [{ name: 'list_postings', input: { limit: 2 } }]);
  assert.equal(shown, 'Found two.');
  assert.equal(result.rounds, 2);
  assert.equal(h.calls.length, 2);
  assert.deepEqual(h.logs, []);
});

test('a word beside a requested function is shown and the function still runs', async () => {
  const { createAgentEngine } = await import('../server/assistant/engine-agent.mjs');
  const h = program('codex-cli', [codex(envelope('Looking. ', 'list_postings', { limit: 2 })), codex(envelope('Found two.'))]);
  const actions = [];
  let shown = '';
  await createAgentEngine(h.config).send({ ...sample, onText: text => { shown += text; },
    callTool: async name => { actions.push(name); return { ok: true, content: 'two' }; } });
  assert.deepEqual(actions, ['list_postings']);
  assert.equal(shown, 'Looking. Found two.');
  assert.equal(h.calls.length, 2);
});

test('a reply that used a built-in tool, or could not be read, is asked for once more and the work goes on', async () => {
  const { createAgentEngine, createAgentPrompt } = await import('../server/assistant/engine-agent.mjs');
  const go = envelope('', 'list_postings', { limit: 2 });
  const tried = [{ type: 'item.completed', item: { type: 'command_execution', command: 'private-marker' } }];
  for (const [first, why] of [
    [codex(go, tried), /agent-tool \(command_execution\)/],
    [codex('private-marker, not an object'), /invalid-reply/],
    [codex(envelope('', 'browser_submit', {})), /invalid-reply/],
  ]) {
    const h = program('codex-cli', [first, codex(go), codex(envelope('Found two.'))]);
    const actions = [];
    const steps = [];
    let shown = '';
    const result = await createAgentEngine(h.config).send({
      ...sample,
      onText: text => { shown += text; },
      onStep: step => steps.push(step),
      callTool: async name => { actions.push(name); return { ok: true, content: 'two' }; },
    });
    assert.deepEqual(actions, ['list_postings'], 'the discarded reply runs nothing');
    assert.equal(shown, 'Found two.');
    assert.equal(h.calls.length, 3);
    assert.doesNotMatch(h.calls[0].prompt, /discarded/);
    assert.match(h.calls[1].prompt, /Your previous reply was discarded/);
    assert.doesNotMatch(h.calls[2].prompt, /discarded/, 'the reminder is not kept in the conversation');
    assert.match(h.logs.join(), why);
    assert.equal(h.logs.length, 1);
    assert.doesNotMatch(h.logs.join(), /private-marker/);
    // The discarded reply was paid for, and is no part of the conversation's size.
    assert.deepEqual(result.usage, { inputTokens: 270, cacheReadTokens: 90, outputTokens: 24, cacheWriteTokens: 0 });
    assert.equal(result.context.tokens < 250, true);
    assert.equal(steps.length, 3);
  }
  const h = program('codex-cli', [codex('{}', tried), codex('{"score":80}')]);
  const reply = await createAgentPrompt(h.config).ask({ system: 'Check', prompt: 'x', schema: { type: 'object' } });
  assert.deepEqual(reply.value, { score: 80 });
  assert.equal(reply.usage.outputTokens, 16);
  assert.ok(!('discarded' in reply));
});

const gemini = (response, totalCalls = 0) =>
  JSON.stringify({
    response,
    stats: {
      tools: { totalCalls },
      models: { 'gemini-3.5-flash-lite': { tokens: { prompt: 58, cached: 10, candidates: 13, thoughts: 4 } } },
    },
  });

test('local scoring, skill reading and review share the restricted prompt adapter and account for usage', async t => {
  const { createApp } = await import('../server/app.mjs');
  const { posting } = await import('../server/jobs/normalize.mjs');
  const { createChannels } = await import('../server/review/channels.mjs');
  const { ASSISTANT_ENGINES, PROVIDER_IDS, GEMINI_MODELS, scoringChoice } = await import('../server/jobs/scoring/models.mjs');
  const id = 'gemini-cli';
  const model = GEMINI_MODELS[0].id;
  assert.deepEqual(PROVIDER_IDS, ASSISTANT_ENGINES);
  assert.ok(PROVIDER_IDS.includes(id));
  assert.throws(() => scoringChoice({}, { provider: id, effort: 'high' }), /no effort/);
  assert.throws(() => scoringChoice({}, { provider: id, model: '--help' }), { status: 400 });
  const h = program(id, [
    gemini(JSON.stringify({ score: 81, summary: 'match' })),
    gemini(JSON.stringify({ requirements: [{ name: 'SQL', kind: 'must' }] })),
    gemini('{}'), gemini('{}', 1), gemini('{}', 1),
  ]);
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, scoringAgent: h.config, notify() {}, log() {} });
  t.after(() => app.close());
  const origin = await app.listen(0);
  const get = async route => (await fetch(origin + route)).json();
  const status = await get('/api/scoring/status?provider=' + id);
  assert.ok(status.available);
  assert.notEqual(app.repo.getSettings().ai.provider, id);
  app.repo.updateSettings({ ai: { provider: id, model, scoreMode: 'manual' }, skills: { model: true } });
  assert.equal((await get('/api/scoring/status')).provider, id);
  app.repo.addResume({ name: 'cv', mime: 'text/plain', size: 3, text: 'SQL' });
  const job = app.repo.upsertPosting(posting({ site: 'manual', externalId: 'stand-in', title: 'Role',
    description: 'Requires SQL. '.repeat(20), jobUrl: 'https://example.invalid/role' }));
  const result = await app.scorer.score(job.id);
  assert.equal(result.score, 81);
  assert.equal(result.provider, id);
  await app.skillReader.settled();
  assert.equal(app.skillReader.choice().provider, id);
  assert.ok(app.db.prepare('SELECT 1 FROM posting_skills WHERE posting_id=?').get(job.id));
  const usage = app.repo.usageSummary(new Date()).today.score;
  assert.equal(usage.calls, 1);
  assert.equal(usage.measured, 1);
  assert.equal(usage.outputTokens, 17);
  const channels = createChannels(app.repo, { reviewAgent: h.config });
  assert.ok((await channels.status(id)).available);
  const request = { system: 'Check', prompt: '{}', schema: { type: 'object' }, use: { model } };
  assert.deepEqual((await channels.ask(id, request)).value, {});
  await assert.rejects(app.scorer.ask(request), e => e.code === 'agent-tool');
  assert.ok((await app.scorer.providerStatus(id)).available);
  assert.equal(h.calls.length, 5);
  assert.equal(h.deleted.length, 5);
  for (const call of h.calls) {
    assert.equal(call.args[call.args.indexOf('--model') + 1], model);
    assert.match(call.rules, /decision = "deny"/);
    assert.deepEqual(call.settings.tools.core, []);
    assert.equal(call.settings.admin.mcp.enabled, false);
    assert.equal(existsSync(call.cwd), false);
  }
});

test('Gemini CLI remembers a first-reply login failure and can check again without restarting', async () => {
  const { createGeminiCliProvider } = await import('../server/jobs/scoring/gemini-cli.mjs');
  let time = 0;
  const h = program('gemini-cli', [JSON.stringify({ error: { message: 'Authentication required' } }), gemini('{}')]);
  const provider = createGeminiCliProvider({ ...h.config, clock: () => time });
  const request = { system: 'Check', prompt: '{}', schema: {} };
  await assert.rejects(provider.ask(request), error => error.reason === 'signed-out');
  assert.equal((await provider.status()).reason, 'signed-out');
  await assert.rejects(provider.ask(request), error => error.reason === 'signed-out');
  assert.equal(h.calls.length, 1);
  time += 3000;
  assert.deepEqual((await provider.ask(request)).value, {});
  assert.equal((await provider.status()).authenticated, true);
});

test('single-prompt review uses fresh tool-free CLI sessions and rejects native tool activity', async () => {
  const { createAgentPrompt } = await import('../server/assistant/engine-agent.mjs');
  const request = { system: 'Check facts', prompt: '{}', schema: { type: 'object' }, use: { model: '' } };
  for (const id of ['codex-cli', 'gemini-cli']) {
    const reply = id === 'codex-cli' ? codex('{}') : gemini('{}');
    const h = program(id, [reply, reply]);
    const provider = createAgentPrompt(h.config);
    await provider.ask(request);
    await provider.ask(request);
    assert.equal(h.calls.length, 2);
    assert.notEqual(h.calls[0].cwd, h.calls[1].cwd);
    for (const c of h.calls) {
      assert.ok(!c.prompt.includes('messages') && !c.prompt.includes('declarations'));
      if (id === 'codex-cli') {
        assert.ok(c.args.includes('--ignore-user-config') && c.args.includes('--ephemeral'));
        assert.equal(c.args[c.args.indexOf('--web-search') + 1], 'disabled');
        assert.equal(c.args[c.args.indexOf('--sandbox') + 1], 'read-only');
        assert.ok(c.args.filter(arg => arg === '--disable').length >= 10);
      } else {
        assert.deepEqual(c.settings.tools.core, []);
        assert.equal(c.settings.admin.mcp.enabled, false);
        assert.equal(c.settings.admin.extensions.enabled, false);
        assert.match(c.rules, /decision = "deny"/);
      }
    }
  }
  const unsafe = program('gemini-cli', [gemini('{}', 1), gemini('{}', 1)]);
  await assert.rejects(createAgentPrompt(unsafe.config).ask(request), e => e.code === 'agent-tool');
  const unsupported = program('codex-cli', []);
  const run = unsupported.config.run;
  unsupported.config.run = (cmd, args, opts, done) => args[0] === 'features'
    ? done(null, 'shell_tool stable true', '') : run(cmd, args, opts, done);
  const unavailable = createAgentPrompt(unsupported.config);
  assert.equal((await unavailable.status()).update, true);
  assert.equal((await unavailable.status()).reason, 'unsafe-tools');
  await assert.rejects(unavailable.ask(request), /Update/);
  assert.equal(unsupported.calls.length, 0);
});

test('Gemini CLI receives only the plan and uses a deny-all local policy, without changing to API billing', async () => {
  const { createAgentEngine } = await import('../server/assistant/engine-agent.mjs');
  const h = program('gemini-cli', [gemini(envelope('', 'list_postings', { limit: 3 })), gemini(envelope('Done.'))]);
  const seen = [];
  const result = await createAgentEngine(h.config).send({
    ...sample,
    model: 'gemini-3.5-flash-lite',
    callTool: async (name, input) => {
      seen.push({ name, input });
      return { ok: true, content: 'three entries' };
    },
  });
  assert.deepEqual(seen, [{ name: 'list_postings', input: { limit: 3 } }]);
  assert.equal(result.model, 'gemini-3.5-flash-lite');
  assert.deepEqual(result.usage, { inputTokens: 96, outputTokens: 34, cacheReadTokens: 20, cacheWriteTokens: 0 });
  for (const c of h.calls) {
    const sid = c.args[c.args.indexOf('--session-id') + 1];
    assert.match(sid, /^[a-f0-9-]{36}$/);
    assert.ok(h.deleted.some(row => row.id === sid && row.cwd === c.cwd));
    assert.match(c.rules, /decision = "deny"/);
    assert.match(c.rules, /toolName = "\*"/);
    assert.ok(c.args.includes('--admin-policy'));
    assert.ok(!c.env.includes('GEMINI_CLI_SYSTEM_SETTINGS_PATH'));
    assert.equal(c.settings.hooksConfig.enabled, false);
    assert.deepEqual(c.settings.tools.core, []);
    assert.ok(!c.env.includes('GEMINI_API_KEY'));
    assert.ok(!c.args.join(' ').includes(sample.text));
    assert.equal(existsSync(c.cwd), false);
  }
  const unsafe = program('gemini-cli', [gemini(envelope('done'), 1), gemini(envelope('done'), 1)]);
  await assert.rejects(createAgentEngine(unsafe.config).send(sample), e => e.code === 'agent-tool');
});

for (const [id, encode] of [
  ['codex-cli', codex],
  ['gemini-cli', gemini],
]) {
  test(id + ' passes real Dayjob browser gates and never interprets a shell instruction as a second click', async t => {
    const { createAgentEngine } = await import('../server/assistant/engine-agent.mjs');
    const h = program(id, [
      encode(envelope('', 'browser_click', { ref: 'e1' })),
      encode(envelope('Done')),
      encode(envelope('', 'exec_command', { cmd: 'private-test-marker' })),
      encode(envelope('', 'exec_command', { cmd: 'private-test-marker' })),
    ]);
    const engine = createAgentEngine(h.config);
    const { app, browser, open } = await start({ engine: id, extraEngines: { [id]: engine } });
    t.after(() => app.close());
    const end = await open('Open the synthetic job').ended;
    const run = end.events.at(-1).conversation;
    assert.equal(run.turns.at(-1).text, 'Done');
    assert.equal(browser.calls[0].context.takeover, false);
    assert.equal(browser.calls[0].context.by, 'assistant');
    const rejected = await open('Next', run.id).ended;
    assert.equal(rejected.events.at(-1).conversation.turns.at(-1).errorCode, 'invalid-reply');
    assert.doesNotMatch(JSON.stringify(rejected.events), /private-test-marker/);
    assert.deepEqual(
      browser.calls.map(c => c.action),
      ['click']
    );
    assert.ok(app.repo.listSteps(run.id).every(step => step.provider === id));
  });
  test(id + ' stops a waiting local process, without running an action or leaving a live reply', async () => {
    const { createAgentEngine } = await import('../server/assistant/engine-agent.mjs');
    const h = program(id, ['hold']);
    const engine = createAgentEngine(h.config);
    const controller = new AbortController();
    const pending = engine.send({ ...sample, signal: controller.signal });
    const until = Date.now() + 2500;
    while (!h.calls.length && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(h.calls.length, 1);
    controller.abort(Error('manual stop'));
    await assert.rejects(pending, /manual stop/);
    assert.equal(engine.live(sample.id), false);
    await Promise.race([
      h.calls[0].exited,
      new Promise((_, reject) => {
        setTimeout(() => reject(Error('agent did not exit')), 5000).unref();
      }),
    ]);
    if (id === 'gemini-cli') {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(h.deleted.length, 1);
      assert.equal(h.deleted[0].id, h.calls[0].args[h.calls[0].args.indexOf('--session-id') + 1]);
    }
    assert.equal(existsSync(h.calls[0].cwd), false);
  });
  test(id + ' labels the subscription amount as a reference and separates it from API billing', async () => {
    const { billLine } = await import('../src/dayjob/assistant/bill.js');
    assert.match(
      billLine({ engine: id, steps: 1, cost: 0.7 }, (zh, en) => en),
      /≈ \$0.7000/
    );
    assert.doesNotMatch(
      billLine({ engine: 'openai-api', steps: 1, cost: 0.7 }, (zh, en) => en),
      /≈/
    );
  });
}

test('a failed Windows process-tree stop is bounded and still closes the active agent child', async () => {
  const { stopProcess } = await import('../server/jobs/scoring/cli-process.mjs');
  let timeout,
    ended = false;
  stopProcess(
    {
      pid: 431,
      exitCode: null,
      kill: () => {
        ended = true;
      },
    },
    {
      platform: 'win32',
      run(command, args, options, done) {
        timeout = options.timeout;
        done(Error('not available'));
      },
    }
  );
  assert.ok(timeout > 0 && timeout <= 3000);
  assert.equal(ended, true);
});

test('Gemini installation is separate from confirmed login and Stop can interrupt the initial provider probe', async () => {
  const { createAgentEngine } = await import('../server/assistant/engine-agent.mjs');
  const h = program('gemini-cli', [gemini(envelope('Ready'))]);
  const engine = createAgentEngine(h.config);
  assert.equal((await engine.status()).authenticated, null);
  await engine.send(sample);
  assert.equal((await engine.status()).authenticated, true);
  const paused = Promise.withResolvers();
  const stop = new AbortController();
  const slow = createAgentEngine({
    ...h.config,
    run(cmd, args, opts, done) {
      paused.resolve(opts.signal);
      setTimeout(() => done(null, '0.74.1', ''), 550);
    },
  });
  const sent = slow.send({ ...sample, signal: stop.signal });
  const signal = await paused.promise;
  stop.abort(Error('cancel probe'));
  await assert.rejects(sent, /cancel probe/);
  assert.equal(signal.aborted, true);
  assert.equal(h.calls.length, 1);
});
