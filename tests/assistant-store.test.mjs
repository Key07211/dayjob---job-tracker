import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

// The pane's side of 停止 and 追加消息 (src/dayjob/assistant/store.js), with the local API stood in for: the store is
// loaded with ../../api.js replaced by a module that hands every call to globalThis.fakeApi.
const FAKE_API = `data:text/javascript,${encodeURIComponent('export const api = (...args) => globalThis.fakeApi.api(...args); export const apiLines = (...args) => globalThis.fakeApi.lines(...args);')}`;
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../../api.js' && context.parentURL?.endsWith('/src/dayjob/assistant/store.js')) return { url: FAKE_API, shortCircuit: true };
    return next(specifier, context);
  },
});
const { assistant, STOP_MS } = await import('../src/dayjob/assistant/store.js');

const tick = () => new Promise(resolve => setImmediate(resolve));
const conversation = (id, extra = {}) => ({ id, title: 'Hi', kept: false, archivedAt: null, busy: false, pending: [], turns: [{ role: 'user', text: 'hi', at: 'a' }, { role: 'assistant', text: 'Hello.', tools: [], at: 'a' }], ...extra });
class ApiError extends Error { constructor(status, message, detail = null) { super(message); this.status = status; this.detail = detail; } }

// A stand-in API: every call is kept; a stream (apiLines) stays open until the test ends it, and its events are
// given by the test (stream.say). answers[path] answers a plain call (a function may throw).
function fakeApi(answers = {}) {
  const calls = [];
  const streams = [];
  globalThis.fakeApi = {
    async api(path, options = {}) {
      calls.push({ path, method: options.method || 'GET', body: options.body });
      const answer = Object.entries(answers).find(([pattern]) => path.endsWith(pattern))?.[1];
      if (typeof answer === 'function') return answer(options);
      return answer ?? { ok: true, runs: [], kept: [] };
    },
    lines(path, { body, signal, onEvent }) {
      let close;
      const ended = new Promise((resolve, reject) => {
        close = resolve;
        signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), { once: true });
      });
      const stream = { path, body, signal, say: event => onEvent(event), end: () => close() };
      streams.push(stream);
      return ended;
    },
  };
  return { calls, streams };
}
async function fresh() {
  fakeApi();
  await assistant.reset();
  assistant.setDraft('');
  assistant.clearFailure();
}
// A message sent and its reply under way, as the server streams it.
async function replying(text = 'hi', id = 'c1', api = fakeApi()) {
  const sent = assistant.send(text);
  await tick();
  const stream = api.streams.at(-1);
  stream.say({ type: 'start', conversation: { id, title: text, kept: false, run: null }, engine: 'anthropic-api' });
  return { ...api, stream, sent };
}

test('停止 in an ordinary conversation asks the server, shows "Stopping…", and listens on until the reply ends', async () => {
  await fresh();
  const { calls, stream, sent } = await replying();
  assert.equal(assistant.get().busy, true);
  assistant.stop();
  assert.deepEqual(calls.filter(call => call.path.endsWith('/stop')).map(call => [call.path, call.method]), [['/api/assistant/conversations/c1/stop', 'POST']]);
  assert.equal(assistant.get().stopping, true);
  assert.equal(stream.signal.aborted, false, 'the pane keeps listening, so the next message is not sent while the server still answers');
  assistant.stop();
  assert.equal(calls.filter(call => call.path.endsWith('/stop')).length, 1, 'a second press asks nothing more');
  stream.say({ type: 'stopping' });
  stream.say({ type: 'end', conversation: conversation('c1', { turns: [{ role: 'user', text: 'hi', at: 'a' }, { role: 'assistant', text: 'Half', tools: [], at: 'a', stopped: true }] }) });
  stream.end();
  await sent;
  assert.equal(assistant.get().busy, false);
  assert.equal(assistant.get().stopping, false);
  assert.equal(assistant.get().conversation.turns.at(-1).stopped, true);
});

test('an application\'s conversation, looked in on, is stopped the same way', async () => {
  await fresh();
  let state = 'working';
  const api = fakeApi({ '/runs': () => ({ runs: [{ id: 'r1', job: 'Northwind · Analyst', state }] }) });
  await assistant.refreshRuns();
  const opened = assistant.openRun('r1');
  await tick();
  const stream = api.streams.at(-1);
  assert.equal(stream.path, '/api/assistant/conversations/r1/live');
  stream.say({ type: 'snapshot', conversation: conversation('r1', { busy: true, run: { state: 'working' } }) });
  assistant.stop();
  assert.ok(api.calls.some(call => call.path === '/api/assistant/conversations/r1/stop'));
  assert.equal(assistant.get().stopping, true);
  state = 'done';
  stream.say({ type: 'end', conversation: conversation('r1', { run: { state: 'done' } }) });
  stream.end();
  await opened;
  assert.equal(assistant.get().stopping, false);
  assert.equal(assistant.get().busy, false);
});

test('a reply that does not end within 5 seconds of the stop is let go of, with an error, and the box works again', async t => {
  await fresh();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { stream, sent } = await replying();
  assistant.stop();
  t.mock.timers.tick(STOP_MS - 1);
  assert.equal(assistant.get().stopping, true);
  t.mock.timers.tick(1);
  await sent;
  assert.equal(STOP_MS, 5000);
  assert.equal(assistant.get().busy, false);
  assert.equal(assistant.get().stopping, false);
  assert.equal(assistant.get().failure.code, 'stop-slow');
  assert.equal(stream.signal.aborted, true, 'the stream is let go of');
});

test('a stop pressed before the reply has a conversation to name shows "Stopping…" and is sent as soon as it has one', async () => {
  await fresh();
  const api = fakeApi();
  const sent = assistant.send('hi');
  await tick();
  assistant.stop();
  assert.equal(assistant.get().stopping, true, 'at once');
  assert.equal(api.calls.some(call => call.path.endsWith('/stop')), false, 'there is no conversation to name yet');
  const stream = api.streams[0];
  assert.equal(stream.signal.aborted, false, 'the pane listens on');
  stream.say({ type: 'start', conversation: { id: 'c1', title: 'hi', kept: false, run: null }, engine: 'anthropic-api' });
  assert.deepEqual(api.calls.filter(call => call.path.endsWith('/stop')).map(call => call.path), ['/api/assistant/conversations/c1/stop']);
  stream.say({ type: 'end', conversation: conversation('c1', { turns: [{ role: 'user', text: 'hi', at: 'a' }, { role: 'assistant', text: '', tools: [], at: 'a', stopped: true }] }) });
  stream.end();
  await sent;
  assert.equal(assistant.get().busy, false);
  assert.equal(assistant.get().stopping, false);
  assert.equal(assistant.get().conversation.id, 'c1', 'kept with its name');
  assert.equal(assistant.get().conversation.turns.at(-1).stopped, true);
});

test('a reply that never names its conversation is let go of after 5 seconds, and is not left being written', async t => {
  await fresh();
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const api = fakeApi();
  const sent = assistant.send('hi');
  await tick();
  assistant.stop();
  t.mock.timers.tick(STOP_MS);
  await sent;
  assert.equal(api.streams[0].signal.aborted, true);
  assert.equal(assistant.get().busy, false);
  const last = assistant.get().conversation.turns.at(-1);
  assert.equal(last.writing, false, 'the dots do not go on');
  assert.equal(last.stopped, true);
  assert.equal(assistant.get().failure.code, 'stop-slow');
});

test('messages that waited go back into the box when the pane lets go of a stop after 5 seconds', async t => {
  await fresh();
  const api = fakeApi({ '/say': options => ({ message: { id: `m-${options.body.text}`, text: options.body.text, at: 'b' } }) });
  const { sent } = await replying('find jobs', 'c1', api);
  await assistant.say('only remote ones');
  await assistant.say('and in Berlin');
  assistant.setDraft('half typed');
  t.mock.timers.enable({ apis: ['setTimeout'] });
  assistant.stop();
  t.mock.timers.tick(STOP_MS);
  await sent;
  assert.deepEqual(assistant.get().conversation.pending, [], 'no waiting bubbles stay');
  assert.equal(assistant.get().draft, 'only remote ones\n\nand in Berlin\n\nhalf typed');
});

test('a message read before the answer to sending it came back does not show as waiting again', async () => {
  await fresh();
  let answer;
  const api = fakeApi({ '/say': () => new Promise(resolve => { answer = resolve; }) });
  const { stream, sent } = await replying('find jobs', 'c1', api);
  const saying = assistant.say('only remote ones');
  await tick();
  stream.say({ type: 'said', message: { id: 'm1', text: 'only remote ones', at: 'b' } });
  stream.say({ type: 'heard', id: 'm1', offset: 0 });
  answer({ message: { id: 'm1', text: 'only remote ones', at: 'b' } });
  await saying;
  assert.deepEqual(assistant.get().conversation.pending, []);
  stream.say({ type: 'end', conversation: conversation('c1') });
  stream.end();
  await sent;
});

test('追加消息: a message while the assistant works shows as waiting, moves into the reply once read, and what was never read comes back to the box', async () => {
  await fresh();
  const api = fakeApi({ '/say': options => ({ message: { id: 'm1', text: options.body.text, at: 'b' } }) });
  const { calls, stream, sent } = await replying('find jobs', 'c1', api);
  stream.say({ type: 'text', delta: 'Looking. ' });
  await assistant.say('only remote ones');
  assert.deepEqual(calls.filter(call => call.path.endsWith('/say')).map(call => call.body), [{ text: 'only remote ones' }]);
  assert.deepEqual(assistant.get().conversation.pending.map(item => item.text), ['only remote ones']);
  stream.say({ type: 'said', message: { id: 'm1', text: 'only remote ones', at: 'b' } });
  assert.equal(assistant.get().conversation.pending.length, 1, 'heard once, whoever tells it');
  stream.say({ type: 'heard', id: 'm1', offset: 9 });
  assert.deepEqual(assistant.get().conversation.pending, []);
  assert.deepEqual(assistant.get().conversation.turns.at(-1).said, [{ text: 'only remote ones', at: 'b', offset: 9 }]);

  assistant.setDraft('half typed');
  stream.say({ type: 'end', conversation: conversation('c1'), unsent: ['and in Berlin'] });
  stream.end();
  await sent;
  assert.equal(assistant.get().draft, 'and in Berlin\n\nhalf typed');
});

test('a reply that ended on the way takes the message as an ordinary one; any other refusal puts it back with the reason', async () => {
  await fresh();
  let answer = () => { throw new ApiError(409, 'The assistant is not answering now. Send the message as usual.', { idle: true }); };
  const api = fakeApi({ '/say': options => answer(options) });
  const { stream, sent } = await replying('hi', 'c1', api);
  const saying = assistant.say('and another thing');
  await tick();
  stream.say({ type: 'end', conversation: conversation('c1') });
  stream.end();
  await sent;
  for (let waited = 0; api.streams.length < 2 && waited < 100; waited += 1) await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(api.streams.at(-1).body, { text: 'and another thing', conversationId: 'c1' }, 'sent as a new message');
  api.streams.at(-1).say({ type: 'end', conversation: conversation('c1') });
  api.streams.at(-1).end();
  await saying;

  answer = () => { throw new ApiError(409, 'Up to 5 messages can wait for the assistant. Wait until it has read them.'); };
  const again = await replying('more', 'c1', api);
  await assistant.say('a sixth');
  assert.equal(assistant.get().draft, 'a sixth');
  assert.match(assistant.get().failure, /Up to 5 messages/);
  again.stream.say({ type: 'end', conversation: conversation('c1') });
  again.stream.end();
  await again.sent;
});

test('a slow engine save and the next helper and application choices keep one another', async () => {
  let unblock;
  const wait = new Promise(resolve => { unblock = resolve; });
  const initial = { engine: 'claude-cli', helper: 'off', parallel: 3 };
  let settings = initial;
  const { calls } = fakeApi({
    '/api/assistant': { settings, runs: [] },
    '/api/assistant/settings': async ({ body }) => {
      settings = { ...settings, ...body };
      const sent = settings;
      if (body.engine) await wait;
      return sent;
    },
  });
  await assistant.refresh();
  const patches = [{ engine: 'anthropic-api' }, { helper: 'claude-sonnet-5-6' }, { parallel: 4 }];
  const saved = patches.map(patch => assistant.saveSettings(patch));
  await tick();
  assert.equal(calls.length, 2, 'only the read and the first save reached the service');
  unblock();
  assert.deepEqual(await Promise.all(saved), [true, true, true]);
  assert.deepEqual(calls.slice(1).map(call => call.body), patches);
  assert.deepEqual(assistant.get().info.settings, Object.assign({}, initial, ...patches));
});

test('losing a backend keeps the unsent draft and transcript but cannot write to the dead conversation', async () => {
  await fresh();
  const { streams, calls, sent, stream } = await replying('first', 'old');
  stream.say({ type: 'text', delta: 'Visible partial reply' });
  stream.say({ type: 'said', message: { id: 'waiting', text: 'Still queued' } });
  assistant.setDraft('Being edited');
  assistant.backendLost();
  await sent;
  assert.equal(assistant.get().busy, false);
  assert.equal(assistant.get().conversation.id, null);
  assert.equal(assistant.get().conversation.turns.at(-1).writing, false);
  assert.equal(assistant.get().conversation.turns.at(-1).stopped, false);
  assert.equal(assistant.get().conversation.turns.at(-1).endReason.outcome, 'interrupted');
  assert.match(assistant.get().draft, /Still queued[\s\S]+Being edited/);
  assert.equal(calls.length, 0);
  const next = assistant.send('new conversation');
  await tick();
  assert.equal(streams.length, 2);
  assert.equal(streams[1].body.conversationId, null);
  assert.equal(streams[1].body.text, 'new conversation');
  streams[1].end();
  await next;
});

test('selecting a local agent checks that route and a late result cannot undo subsequent settings', async () => {
  const requests = [];
  let settings = { engine: 'claude-cli', helper: 'off', parallel: 3 };
  const unchecked = { available: false, unchecked: true };
  fakeApi({
    '/api/assistant': () => {
      if (settings.engine === 'claude-cli')
        return { settings, runs: [], engines: { 'codex-cli': unchecked, 'gemini-cli': unchecked } };
      const read = Promise.withResolvers();
      requests.push(read);
      return read.promise;
    },
    '/api/assistant/settings': ({ body }) => (settings = { ...settings, ...body }),
  });
  await assistant.refresh();
  await assistant.saveSettings({ engine: 'codex-cli' });
  await assistant.saveSettings({ engine: 'gemini-cli' });
  await assistant.saveSettings({ parallel: 4 });
  assert.equal(requests.length, 2);
  requests[1].resolve({
    settings: { ...settings, parallel: 3 },
    engines: { 'gemini-cli': { available: true, authenticated: null } },
  });
  await tick();
  requests[0].resolve({ settings: { engine: 'codex-cli' }, engines: { 'gemini-cli': unchecked } });
  await tick();
  const info = assistant.get().info;
  assert.equal(info.settings.engine, 'gemini-cli');
  assert.equal(info.settings.parallel, 4);
  assert.equal(info.engines['gemini-cli'].available, true);
});
