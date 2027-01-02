import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { standIn } from './codex-stand-in.mjs';
import { serviceStatus } from '../server/jobs/scoring/availability.mjs';

const options = { id: 'chat', text: 'Read the posting.', system: 'Help.' };
const one = { inputTokens: 80, cachedInputTokens: 12, outputTokens: 8, totalTokens: 88 };
const two = { inputTokens: 104, cachedInputTokens: 80, outputTokens: 4, totalTokens: 108 };
const item = (type, fields = {}, event = 'completed') => ({ method: 'item/' + event, params: { item: { type, ...fields } } });
async function until(check) {
  for (let i = 0; i < 300; i++) { if (check()) return; await delay(10); }
  assert.fail('Expected protocol event did not arrive');
}

test('one process and one thread per chat, incremental usage, compaction and refused requests', async t => {
  const h = standIn(t, { turns: [[
    { method: 'error', params: { willRetry: true } }, item('reasoning', {}, 'started'),
    { method: 'item/agentMessage/delta', params: { itemId: 'a', delta: 'First.' } },
    item('agentMessage', { id: 'a', text: 'First.' }), { usage: one },
    item('contextCompaction', {}, 'started'), { usage: { inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, totalTokens: 30 } }, item('contextCompaction'),
    item('commandExecution', { command: 'private' }), item('fileChange', { changes: ['private'] }), item('other'),
    item('mcpToolCall', { tool: 'browser_click' }), { request: 'item/commandExecution/requestApproval' },
    { request: 'mcpServer/elicitation/request' }, { request: 'item/tool/requestUserInput' }, { request: 'other' },
    'Done.', { usage: two },
  ], ['More.']] });
  const steps = [], compact = [], text = [];
  const result = await h.engine.send({ ...options, onText: s => text.push(s), onStep: s => steps.push(s),
    onCompacting: trigger => compact.push(trigger), onCompact: marker => compact.push(marker), callTool: assert.fail });
  assert.deepEqual(text, ['First.', 'Done.']);
  assert.deepEqual(steps.map(s => s.usage.inputTokens), [68, 24]);
  assert.deepEqual(result, { model: 'astra', rounds: 2, usage: { inputTokens: 92, outputTokens: 12, cacheReadTokens: 92, cacheWriteTokens: 0 },
    context: { tokens: 108, limit: 90000 } });
  assert.deepEqual(compact, ['auto', { trigger: 'auto', summary: '', before: 88, after: null }]);
  await until(() => h.messages.filter(m => m.answer).length === 4);
  const answers = h.messages.filter(m => m.answer).map(m => m.answer);
  assert.equal(answers[0].result.decision, 'decline');
  assert.equal(answers[1].result.action, 'decline');
  assert.deepEqual(answers[2].result.answers, {});
  assert.equal(answers[3].error.code, -32601);
  await h.engine.send({ ...options, text: 'Next' });
  assert.equal(h.children.length, 1);
  assert.equal(h.starts().length, 2); // capability probe and chat
  const thread = h.starts()[1];
  assert.equal(thread.baseInstructions, options.system);
  assert.equal(thread.model, 'astra');
  assert.equal(thread.serviceTier, null);
  assert.equal(thread.config.model_reasoning_effort, 'low');
  assert.equal(thread.ephemeral, true);
  assert.equal(thread.sandbox, 'read-only');
  assert.equal(thread.approvalPolicy, 'never');
  const { features, mcp_servers: servers } = thread.config;
  assert.deepEqual(features.code_mode.direct_only_tool_namespaces, ['mcp__dayjob_app']);
  for (const name of ['shell_tool', 'view_image', 'hooks', 'plugins', 'apps', 'browser_use', 'computer_use', 'image_generation',
    'multi_agent', 'shell_snapshot', 'goals']) assert.equal(features[name], false);
  assert.deepEqual(servers.dayjob, { enabled: false });
  assert.deepEqual(servers['other server'], { enabled: false });
  assert.equal(servers.dayjob_app.tool_timeout_sec, 4000);
  const token = servers.dayjob_app.http_headers.Authorization.slice(7);
  assert.equal(h.engine.conversationFor(token), 'chat');
  assert.ok(!JSON.stringify([h.calls, h.logs]).includes(token));
  assert.doesNotMatch(JSON.stringify([h.starts(), h.logs]), /private/);
  assert.match(h.logs.join(), /commandExecution/);
  assert.deepEqual(h.calls.map(c => c.args), [['--version'], ['login', 'status'], ['app-server'], ['mcp', 'list', '--json']]);
  assert.equal(h.calls[2].opts.cwd, h.calls[3].opts.cwd);
  assert.deepEqual(h.calls[2].opts.env, h.calls[3].opts.env);
  await h.engine.closeIdle();
  assert.equal(h.engine.conversationFor(token), null);
  assert.equal(existsSync(thread.cwd), false);
});

for (const flag of ['ack', 'echo', 'both', 'late', 'last']) test('steering and Stop stay on the active turn: ' + flag, async t => {
  const h = standIn(t, { flags: [flag] });
  const stop = new AbortController(), heard = [], queue = [];
  const sent = h.engine.send({ ...options, signal: stop.signal, inbox: { take: () => queue.splice(0) }, onHeard: id => heard.push(id) });
  await until(() => h.messages.some(m => m.start));
  queue.push({ id: 'extra', text: 'New message' });
  h.engine.nudge('chat');
  if (flag === 'late') { await sent; assert.deepEqual(heard, []); return; }
  if (flag === 'last') { await sent; assert.deepEqual(heard, ['extra']); return; }
  await until(() => heard.length);
  assert.deepEqual(heard, ['extra']);
  stop.abort(Error('Stopped by user'));
  await assert.rejects(sent, /Stopped by user/);
  assert.equal(h.engine.live('chat'), false);
  assert.equal(h.lines.filter(e => e.method === 'turn/interrupt').length, 1);
  assert.equal(h.children.length, 1);
});

test('process death rejects every active chat and the next request starts a fresh process', async t => {
  const h = standIn(t, { turns: [['wait'], ['wait'], ['Finished']] });
  const sent = ['a', 'b'].map(id => assert.rejects(h.engine.send({ ...options, id }), { code: 'cli-exit', service: 'codex-cli' }));
  await until(() => h.messages.filter(m => m.start).length === 2);
  await h.engine.closeIdle();
  assert.equal(h.children[0].killed, false);
  h.children[0].kill();
  await Promise.all(sent);
  assert.equal(h.engine.live('a') || h.engine.live('b'), false);
  await h.engine.send(options);
  assert.equal(h.children.length, 2);
});

test('status probes once per installation, refreshes after an update, and never runs a planner', async t => {
  let reset;
  const flags = ['old'];
  const h = standIn(t, { flags, cliUpdates: { onRefresh(id, fn) { reset = fn; } } });
  const status = await h.engine.status();
  assert.equal(status.available, false);
  assert.equal(status.update, true);
  assert.equal(status.reason, 'update');
  assert.deepEqual(await h.engine.status(true), status);
  await assert.rejects(h.engine.send(options), { code: 'old-cli', reason: 'update' });
  assert.equal(h.children.length, 1);
  flags.pop();
  reset();
  assert.equal((await h.engine.status()).available, true);
  assert.equal(h.children.length, 2);
  assert.equal(h.prompts().length, 0);
  assert.ok(!h.calls.some(c => c.args.includes('exec')));
  const out = standIn(t, { signedIn: false });
  assert.equal((await out.engine.status()).reason, 'signed-out');
  assert.equal(out.children.length, 0);
});

for (const [flag, reason] of [
  ['timeout', 'unavailable'], ['exit', 'unavailable'], ['broken-mcp', 'unavailable'],
  ['signed-out', 'signed-out'], ['limit', 'rate-limit'],
]) test('a temporary probe failure is retried on the next status: ' + flag, async t => {
  const flags = [flag];
  const h = standIn(t, { flags, timeoutMs: 1000 });
  const status = await serviceStatus(h.engine);
  assert.equal(status.available, false);
  assert.equal(status.reason, reason);
  assert.equal(status.service, 'codex-cli');
  assert.equal(Boolean(status.signedOut), reason === 'signed-out');
  assert.ok(!status.update && status.detail);
  assert.doesNotMatch(JSON.stringify(status), /private-token|update codex/i);
  flags.pop();
  assert.equal((await h.engine.status()).available, true);
  assert.equal(h.children.length, 2);
  assert.equal(h.prompts().length, 0);
});

for (const flag of ['unknown-option', 'no-thread', 'no-subcommand']) test('unsupported probe is cached: ' + flag, async t => {
  const flags = [flag];
  const h = standIn(t, { flags });
  const status = await h.engine.status();
  assert.equal(status.reason, 'update');
  assert.equal(status.update, true);
  flags.pop();
  assert.deepEqual(await h.engine.status(true), status);
  assert.equal(h.children.length, 1);
});

test('Codex errors are public categories, with no protocol payload', async t => {
  const cases = [['usageLimitExceeded', 'rate-limit'], ['contextWindowExceeded', 'context-full'], ['other', 'agent-cli'], ['unauthorized', 'signed-out']];
  const h = standIn(t, { turns: cases.map(([fail]) => [{ fail }]) });
  for (const [, code] of cases) await assert.rejects(h.engine.send(options), error =>
    error.code === code && error.service === 'codex-cli' && !error.message.includes('private-error'));
  assert.equal((await h.engine.status()).reason, 'signed-out');
  assert.equal(h.prompts().length, cases.length);
  const named = standIn(t, { turns: [[{ fail: 'serverOverloaded' }], [{ fail: 'private error' }]] });
  await assert.rejects(named.engine.send(options), /request \(serverOverloaded\)/);
  await assert.rejects(named.engine.send(options), error => !error.message.includes('private'));
});

test('a changed binary is probed again even at the same version', async t => {
  let mtimeMs = 1;
  const h = standIn(t, { fsImpl: { existsSync: () => false, statSync: () => ({ mtimeMs }) } });
  assert.ok((await h.engine.status()).available);
  assert.ok((await h.engine.status(true)).available);
  assert.equal(h.starts().length, 1);
  mtimeMs++;
  assert.ok((await h.engine.status(true)).available);
  assert.equal(h.starts().length, 2);
});

test('the other servers of the user are switched off or the conversation does not start', async t => {
  const once = standIn(t, { flags: ['list-once'], turns: [['Done']] });
  await once.engine.send(options);
  assert.deepEqual(once.starts().at(-1).config.mcp_servers['other server'], { enabled: false });
  const never = standIn(t, { names: null });
  const status = await never.engine.status();
  assert.equal(status.reason, 'unavailable');
  assert.match(status.detail, /codex mcp list/);
  assert.equal(never.starts().length, 0);
});

test('a thread runs at its model own effort and on the normal tier, whatever the user set for their own work', async t => {
  const h = standIn(t, { turns: [['Done'], ['Done']] });
  await h.engine.send({ ...options, model: 'luna' });
  await h.engine.send({ ...options, id: 'new', model: 'not-listed' });
  const [luna, other] = h.starts().slice(1);
  assert.deepEqual([luna.model, luna.config.model_reasoning_effort, luna.serviceTier], ['luna', 'medium', null]);
  assert.deepEqual([other.model, 'model_reasoning_effort' in other.config, other.serviceTier], ['not-listed', false, null]);
  const bare = standIn(t, { flags: ['no-models'], turns: [['Done']] });
  await bare.engine.send(options);
  assert.equal('model' in bare.starts().at(-1), false);
});

test('a tool hold pauses the quiet watch and unused threads expire together', async t => {
  const h = standIn(t, { quietMs: 120, idleMs: 80 });
  const sent = h.engine.send(options);
  await until(() => h.messages.some(m => m.start));
  h.engine.hold('chat', true);
  await delay(180);
  assert.ok(h.engine.live('chat'));
  h.engine.hold('chat', false);
  await assert.rejects(sent, { code: 'quiet' });
  await until(() => h.children[0].killed);
});

test('a silent process is replaced for the next message, and a stopped one is kept', async t => {
  const h = standIn(t, { quietMs: 120, turns: [['wait'], ['wait', 'never'], ['Back.']] });
  await assert.rejects(h.engine.send(options), { code: 'quiet' });
  assert.equal(h.children[0].killed, true);
  const stop = new AbortController();
  const sent = h.engine.send({ ...options, signal: stop.signal });
  await until(() => h.messages.filter(m => m.start).length === 2);
  stop.abort(Error('Stopped'));
  await assert.rejects(sent, /Stopped/);
  let text = '';
  await h.engine.send({ ...options, onText: piece => { text += piece; } });
  assert.equal(text, 'Back.');
  assert.equal(h.children.length, 2);
});
