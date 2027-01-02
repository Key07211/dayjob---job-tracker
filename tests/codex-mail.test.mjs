import test from 'node:test';
import assert from 'node:assert/strict';
import { standIn } from './codex-stand-in.mjs';
import { cliLike, fakeBrowser, start } from './assistant-stand-ins.mjs';
import { createMailCodes } from '../server/assistant/mail-code.mjs';
import { ASSISTANT_ENGINES, CODEX_MODELS } from '../server/jobs/scoring/models.mjs';

const gmail = 'connector_2128aebfecb84f64a069897515042a44';
const outlook = 'connector_4aaab2856305417b993eca9a216aaf6e';
const site = 'jobs.example.com';
const service = 'codex-cli';
const fast = CODEX_MODELS.find(model => model.tag === 'fast').id;
const usage = { usage: { inputTokens: 35, cachedInputTokens: 10, outputTokens: 6, totalTokens: 41 } };
const call = (tool = 'gmail.search_emails', status = 'completed', server = 'codex_apps', phase = 'completed') => ({ method: 'item/' + phase, params: {
  item: { type: 'mcpToolCall', server, tool, status, result: { content: ['private mail'] } },
} });
const code = 'CODE 771492\nFROM example.com';
const link = 'https://jobs.example.com/confirm?key=private-link';
const mailTool = { tool: 'browser_mail_code' };

async function setup(t, flags, turns, cli = cliLike()) {
  let app;
  const browser = fakeBrowser({
    codebox: { status: 'field', site, length: 6, boxes: 6 }, codefill: { status: 'filled', boxes: 6 },
    resetwait: { status: 'asked', site, since: Date.now() }, resetopen: { status: 'opened', site },
    linkwait: { status: 'asked', site, since: Date.now() }, linkopen: { status: 'opened', site },
  });
  const h = standIn(t, { flags, turns, mcpUrl: () => app.url + '/api/assistant/mcp' });
  app = await start({ cli, browser, engine: service, settings: { mailCodes: true },
    extraEngines: { [service]: h.engine }, log: text => h.logs.push(text) });
  const logged = [];
  const write = app.app.repo.logUsage;
  app.app.repo.logUsage = entry => { logged.push(entry); return write(entry); };
  t.after(() => app.app.close());
  return { ...app, ...h, logged };
}

for (const [tool, action] of [[mailTool, 'codefill'], [{ tool: 'browser_reset_sign_in', input: { step: 'link' } }, 'resetopen'],
  [{ tool: 'browser_mail_link' }, 'linkopen']]) {
  test(tool.tool + ' uses a separate read-only thread and keeps the answer out of the applying chat', async t => {
    const isCode = action === 'codefill';
    const h = await setup(t, ['gmail', 'outlook', 'extra'], [[usage, tool, 'Done'], [call(), usage, isCode ? code : `LINK ${link}\nFROM example.com`]]);
    const chat = await h.open('Continue the application').ended;
    const { conversation } = chat.events.at(-1);
    const [record] = conversation.turns.at(-1).tools;
    assert.deepEqual(record.mail, { service, state: 'connected' });
    const called = h.browser.calls.at(-1);
    assert.equal(called.action, action);
    assert.equal(isCode ? called.input.code : called.input.url, isCode ? '771492' : link);
    assert.equal(h.children.length, 1);
    assert.equal(h.starts().length, 3);
    const applying = h.starts()[1];
    assert.equal(applying.config.features.apps, false);
    assert.equal(applying.config.apps, undefined);
    assert.deepEqual(applying.config.features.code_mode.direct_only_tool_namespaces, ['mcp__dayjob_app']);
    const reader = h.starts().at(-1);
    assert.equal(reader.model, fast);
    assert.equal(reader.ephemeral, true);
    assert.equal(reader.approvalPolicy, 'never');
    assert.equal(reader.sandbox, 'read-only');
    assert.equal(reader.config.features.apps, true);
    assert.deepEqual(reader.config.features.code_mode.direct_only_tool_namespaces, ['mcp__codex_apps__gmail']);
    assert.deepEqual(reader.config.mcp_servers, { dayjob: { enabled: false }, 'other server': { enabled: false } });
    assert.deepEqual(reader.config.apps, { _default: { enabled: false }, [gmail]: {
      enabled: true, default_tools_enabled: false, destructive_enabled: false, default_tools_approval_mode: 'approve',
      tools: { 'gmail.search_emails': { enabled: true }, 'gmail.read_email': { enabled: true }, 'gmail.read_email_thread': { enabled: true } },
    } });
    assert.match(reader.baseInstructions, /gmail\.search_emails, gmail\.read_email, gmail\.read_email_thread/);
    assert.doesNotMatch(reader.baseInstructions + h.prompts()[1], /search_threads|get_thread/);
    assert.match(h.prompts()[1], /gmail\.search_emails/);
    const threadId = h.lines.filter(e => e.method === 'turn/start')[1].params.threadId;
    assert.ok(h.lines.some(e => e.method === 'thread/unsubscribe' && e.params.threadId === threadId));
    const request = { serverName: 'codex_apps', detail: 'toolsAndAuthOnly' };
    assert.deepEqual(h.lines.filter(e => e.method === 'mcpServerStatus/list').map(e => e.params), [request, { ...request, cursor: 'other' }]);
    assert.ok(h.lines.findLastIndex(e => e.method === 'mcpServerStatus/list') < h.lines.findLastIndex(e => e.method === 'thread/start'));
    assert.ok(h.logged.some(entry => entry.provider === service && entry.model === fast && entry.usage.inputTokens === 25));
    const result = h.messages.find(m => m.tool).response.result;
    assert.equal(JSON.parse(result.content[0].text).status, isCode ? 'filled' : 'opened');
    const kept = await h.call(`/api/assistant/conversations/${conversation.id}/keep`, { method: 'POST', body: { keep: true } });
    assert.equal(kept.status, 200);
    const saved = h.app.db.prepare('SELECT turns FROM assistant_conversations WHERE id=?').get(conversation.id);
    assert.ok(saved.turns.length);
    assert.doesNotMatch(JSON.stringify([result, chat, saved, h.logged, h.logs, h.app.repo.listSteps(conversation.id)]), /771492|private-link|private mail/);
  });
}

test('Outlook is used when only it is callable, with the same three looks and a single thread', async t => {
  const search = call('mail_graph.search_messages');
  const h = standIn(t, { flags: ['outlook', 'needs-auth'], turns: [[search, 'NONE'], [search, 'NONE'], [search, code]] });
  const reader = createMailCodes({ selected: () => service, codex: h.engine, wait: async () => {}, mailbox: async () => ({ source: 'claude' }) });
  const result = await reader.fetch({ site });
  assert.equal(result.code, '771492');
  assert.equal(result.looks, 3);
  assert.equal(h.starts().length, 2);
  const thread = h.starts()[1];
  assert.deepEqual(Object.keys(thread.config.apps[outlook].tools), ['mail_graph.search_messages', 'mail_graph.messages.fetch_message']);
  assert.deepEqual(thread.config.features.code_mode.direct_only_tool_namespaces, ['mcp__codex_apps__mail_graph']);
  assert.match(thread.baseInstructions, /Outlook/);
  assert.match(h.prompts()[0], /mail_graph\.search_messages/);
  assert.doesNotMatch(h.prompts()[0] + thread.baseInstructions, /Gmail|newer_than|get_thread/);
});

for (const [scenario, flags, actions, status] of [
  ['missing', [], [], 'mail-missing'],
  ['installed but not callable', ['needs-auth'], [], 'mail-needs-auth'],
  ['no catalogue', ['gmail', 'no-catalogue'], [], 'mail-failed'],
  ['incomplete catalogue', ['gmail', 'extra', 'second-page-error'], [], 'mail-failed'],
  ['no eligible tools', ['gmail', 'empty'], [], 'mail-failed'],
  ['no search', ['gmail'], [code], 'no-mail'],
  ['only a read', ['gmail'], [call('gmail.read_email'), code], 'no-mail'],
  ['catalogue with reads but no search', ['gmail', 'read-only'], [call('gmail.read_email'), code], 'no-mail'],
  ['failed search', ['gmail'], [call('gmail.search_emails', 'failed'), code], 'no-mail'],
]) test('no code from ' + scenario, async t => {
  const h = standIn(t, { flags, turns: [actions] });
  const used = [];
  const reader = createMailCodes({ selected: () => service, codex: h.engine, logUsage: row => used.push(row) });
  assert.deepEqual(await reader.fetch({ site }), { status });
  assert.equal(h.prompts().length, actions.length ? 1 : 0);
  if (!actions.length) {
    assert.equal(used.length, 0);
    assert.equal(h.starts().length, 1, 'only the capability probe ran');
    assert.equal(h.starts()[0].config.features.apps, false);
  }
  assert.doesNotMatch(JSON.stringify([used, h.logs]), /771492|private mail/);
});

for (const [scenario, unexpected] of [
  ['another server', call('gmail.search_emails', 'inProgress', 'dayjob_app', 'started')],
  ['extra tool on the second page', call('gmail.delete_message')],
  ['the same suffix on another connector', call('other.search_emails')],
  ['a tool without a positive read-only hint', call('other.read_email')],
  ['an unqualified tool name', call('search_emails')],
]) test('the reader stops on ' + scenario + ' even after a successful search', async t => {
  const h = await setup(t, ['gmail', 'extra'], [[mailTool, 'Done'], [call(), unexpected, code, 'wait']]);
  const { events } = await h.open('Verify').ended;
  const result = JSON.parse(h.messages.find(m => m.tool).response.result.content[0].text);
  assert.deepEqual(result.mail, { service, state: 'failed' });
  assert.deepEqual(h.browser.calls.map(c => c.action), ['codebox']);
  const [main, reader] = h.lines.filter(e => e.method === 'turn/start').map(e => e.params.threadId);
  assert.notEqual(main, reader);
  assert.deepEqual(h.lines.filter(e => e.method === 'turn/interrupt').map(e => e.params.threadId), [reader]);
  assert.ok(h.lines.some(e => e.method === 'thread/unsubscribe' && e.params.threadId === reader));
  assert.equal(events.at(-1).conversation.turns.at(-1).text, 'Done');
  assert.doesNotMatch(JSON.stringify([events, result, h.logs]), /771492|private mail/);
});

test('missing connector gives the pane a connect action without reading mail', async t => {
  const h = await setup(t, [], [[mailTool, 'Done']]);
  const { events } = await h.open('Read').ended;
  assert.deepEqual(events.find(e => e.phase === 'done').tool.mail, { service, state: 'missing' });
  const result = JSON.parse(h.messages.find(m => m.tool).response.result.content[0].text);
  assert.deepEqual(result.mail, { service, state: 'missing' });
  assert.match(result.why, /Codex.*Dayjob's mailbox setting/);
  assert.deepEqual(h.browser.calls.map(c => c.action), ['codebox']);
  assert.equal(h.prompts().length, 1);
});

test('mail status follows the assistant immediately, refreshes only the selected agent and never starts a turn', async t => {
  let probes = 0;
  const cli = cliLike();
  cli.servers = async () => { probes++; return [{ name: 'claude.ai Gmail', status: 'needs-auth' }]; };
  const h = await setup(t, [], [], cli);
  const status = async (query = '') => (await h.call('/api/assistant/mail' + query)).body;
  const choose = engine => h.call('/api/assistant/settings', { method: 'PATCH', body: { engine } });
  const missing = await status();
  assert.deepEqual(missing, { engine: service, service, state: 'missing', account: null, connect: [
    { id: 'gmail', url: 'https://chatgpt.com/apps/fixture' },
    { id: 'outlook', url: 'https://chatgpt.com/apps/microsoft-outlook-email/' + outlook },
  ] });
  assert.deepEqual(await status(), missing);
  assert.equal(h.lines.filter(e => e.method === 'app/installed').length, 1);
  assert.deepEqual(await status('?fresh=1'), missing);
  assert.deepEqual(h.lines.filter(e => e.method === 'app/installed').map(e => e.params.forceRefresh), [false, true]);
  assert.equal(probes, 0);
  for (const engine of ASSISTANT_ENGINES.filter(id => id !== service)) {
    await choose(engine);
    const view = await status();
    if (engine === 'anthropic-api' || engine === 'claude-cli') {
      assert.deepEqual(view, { engine, service: 'claude-cli', state: 'needs-auth', account: null,
        connect: [{ id: 'gmail', url: 'https://claude.ai/customize/connectors' }] });
    } else {
      assert.deepEqual(view, { engine, service: null, state: 'unsupported', account: null, connect: [] });
      const reader = createMailCodes({ selected: () => engine, engine: cli, codex: h.engine });
      for (const method of ['fetch', 'fetchLink', 'fetchVerify']) assert.deepEqual(await reader[method]({ site }), { status: 'mail-unsupported' });
    }
  }
  assert.equal(probes, 2);
  assert.equal(h.lines.filter(e => e.method === 'app/installed').length, 2);
  assert.ok(!h.lines.some(e => e.method === 'app/list' || e.method === 'turn/start'));
});

test('connected status prefers Gmail and can select Outlook alone', async t => {
  for (const flags of [['gmail', 'outlook'], ['outlook']]) {
    const h = await setup(t, flags, []);
    const view = (await h.call('/api/assistant/mail')).body;
    assert.equal(view.state, 'connected');
    assert.equal(view.account, flags[0]);
    assert.equal(h.prompts().length, 0);
  }
});

for (const [flags, state] of [
  [['needs-auth'], 'needs-auth'],
  [['gmail', 'empty'], 'failed'],
  [['gmail', 'no-catalogue'], 'failed'],
]) test('mail status shows ' + state + ' for ' + flags.join(' ') + ' without a reader thread', async t => {
  const h = await setup(t, flags, []);
  const view = (await h.call('/api/assistant/mail')).body;
  assert.equal(view.state, state);
  assert.equal(view.account, null);
  assert.equal(h.starts().length, 1);
  assert.equal(h.prompts().length, 0);
  if (state === 'needs-auth') assert.ok(!h.lines.some(e => e.method === 'mcpServerStatus/list'));
});

test('status and simultaneous mail reads share one catalogue per signed-in account', async t => {
  const h = await setup(t, ['gmail', 'switch-owner'], [[call(), code], [call(), code]]);
  const reader = createMailCodes({ selected: () => service, codex: h.engine });
  const responses = await Promise.all([reader.fetch({ site }), reader.fetch({ site })]);
  assert.deepEqual(responses.map(result => result.status), ['found', 'found']);
  const queries = () => h.lines.filter(e => e.method === 'mcpServerStatus/list').length;
  assert.equal(queries(), 1);
  assert.equal((await h.call('/api/assistant/mail')).body.state, 'connected');
  assert.equal(queries(), 1);
  assert.equal((await h.call('/api/assistant/mail?fresh=1')).body.state, 'connected');
  assert.equal(queries(), 2);
  assert.equal((await h.call('/api/assistant/mail?fresh=1')).body.state, 'connected');
  assert.equal(queries(), 2);
});

test('the catalogue survives idle shutdown and is replaced when the binary changes', async t => {
  let mtimeMs = 1;
  const h = standIn(t, { flags: ['gmail'], turns: [[call(), code], [call(), code], [call(), code]],
    fsImpl: { existsSync: () => false, statSync: () => ({ mtimeMs }) } });
  const reader = createMailCodes({ selected: () => service, codex: h.engine });
  assert.equal((await reader.fetch({ site })).status, 'found');
  await h.engine.closeIdle();
  assert.equal((await reader.fetch({ site })).status, 'found');
  assert.equal(h.lines.filter(e => e.method === 'mcpServerStatus/list').length, 1);
  mtimeMs++;
  await h.engine.status(true);
  assert.equal((await reader.fetch({ site })).status, 'found');
  assert.equal(h.lines.filter(e => e.method === 'mcpServerStatus/list').length, 2);
});

test('a missing account id still allows reading without reusing another lookup', async t => {
  const h = standIn(t, { flags: ['gmail', 'no-user-id'], turns: [[call(), code], [call(), code]] });
  const reader = createMailCodes({ selected: () => service, codex: h.engine });
  assert.equal((await reader.fetch({ site })).status, 'found');
  assert.equal((await reader.fetch({ site })).status, 'found');
  assert.equal(h.lines.filter(e => e.method === 'mcpServerStatus/list').length, 2);
});

test('an unsupported assistant never starts a different reader and can still use a direct account', async t => {
  const cli = cliLike();
  let probes = 0;
  cli.servers = async () => { probes++; return []; };
  const engine = { ...cliLike(), id: 'gemini-cli', async send({ callTool }) {
    const result = JSON.parse((await callTool('browser_mail_code', {})).content);
    assert.equal(result.mail.state, 'unsupported');
    assert.match(result.why, /Dayjob's mailbox setting/);
    return { rounds: 1 };
  } };
  const browser = fakeBrowser({ codebox: { status: 'field', site, length: 6, boxes: 6 } });
  const app = await start({ cli, browser, settings: { mailCodes: true }, engine: engine.id, extraEngines: { [engine.id]: engine } });
  t.after(() => app.app.close());
  const chat = await app.open('Verify').ended;
  assert.equal(chat.events.at(-1).conversation.turns.at(-1).error, null);
  assert.deepEqual(chat.events.find(e => e.phase === 'done').tool.mail, { service: null, state: 'unsupported' });
  assert.deepEqual(browser.calls.map(c => c.action), ['codebox']);
  const reader = createMailCodes({ selected: () => engine.id, engine: cli,
    mailbox: async () => ({ source: 'outlook', status: 'found', code: '123456', from: site }) });
  assert.equal((await reader.fetch({ site })).code, '123456');
  assert.equal(probes, 0);
});

test('mail status distinguishes unavailable service from failed connector discovery', async t => {
  const h = await setup(t, ['old'], []);
  assert.equal((await h.call('/api/assistant/mail')).body.state, 'unavailable');
  h.engine.apps = async () => { throw Error('private-error'); };
  const failed = await h.call('/api/assistant/mail?fresh=1');
  assert.equal(failed.body.state, 'failed');
  assert.doesNotMatch(JSON.stringify(failed), /private-error/);
  assert.equal(h.prompts().length, 0);
});
