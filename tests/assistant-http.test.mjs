import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHttpEngine, limits } from '../server/assistant/engine-http.mjs';
import { functionTools } from '../server/assistant/function-tools.mjs';
import { AssistantError, estimateTokens, SYSTEM_PROMPT, SMALL_SYSTEM_PROMPT } from '../server/assistant/prompt.mjs';
import { claudeReader, helperChoice } from '../server/jobs/scoring/models.mjs';
import { buildBill } from '../server/assistant/bill.mjs';
import { entryText } from '../server/assistant/feedback.mjs';
import { start } from './assistant-stand-ins.mjs';

const tool = { name: 'check', description: 'Example', input_schema: {
  type: 'object', additionalProperties: false, required: ['value'],
  properties: { value: { type: 'integer', minimum: 1 }, mode: { type: 'string', enum: ['one', 'two'] },
    items: { type: 'array', items: { type: 'object', properties: { flag: { type: 'boolean' } } } } },
} };
const models = { 'openai-api': 'gpt-6.2-sol', 'gemini-api': 'gemini-helium', 'compatible-api': 'example/model' };
const usage = { input_tokens: 50, output_tokens: 8, input_tokens_details: { cached_tokens: 10, cache_write_tokens: 4 },
  output_tokens_details: { reasoning_tokens: 3 } };
const reasoning = { type: 'reasoning', id: 'r', encrypted_content: 'example', extra: { keep: 1 } };
const extension = { provider: { signature: 'example', other: [false, 1] } };
const args = '{"value":1}';
const call = (id, value = args) => ({ id, type: 'function', function: { name: tool.name, arguments: value } });
const asItem = item => ({ id: 'item-' + item.id, call_id: item.id, type: 'function_call', ...item.function });
const textItem = text => ({ type: 'message', role: 'assistant', id: 'message', content: [{ type: 'output_text', text }] });
const json = (body, status = 200) => Response.json(body, { status });
function stream(...events) {
  const bytes = new TextEncoder().encode(events.map(event => 'data: ' + JSON.stringify(event) + '\r\n\r\n').join('') + 'data: [DONE]\n\n');
  return new Response(new ReadableStream({ start(controller) {
    for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.slice(i, i + 7));
    controller.close();
  } }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
}

function harness(id, options = {}) {
  const responses = id === 'openai-api';
  const requests = [], queue = [], called = [], steps = [], words = [], heard = [];
  let discarded = 0;
  const engine = createHttpEngine({
    id, sleep: async () => {}, getSettings: () => ({ ai: { openaiApiKey: 'example', geminiApiKey: 'example', compatibleApiKey: 'example',
      compatibleBaseUrl: 'http://127.0.0.1:4399/v1', compatibleModel: models['compatible-api'] } }),
    fetch: async (url, init) => {
      requests.push({ url, redirect: init.redirect, body: JSON.parse(init.body) });
      const response = queue.shift();
      return typeof response === 'function' ? response(init.signal) : response;
    }, ...options,
  });
  const send = (text = 'Start', more = {}) => engine.send({ id: 'a', text, system: 'Example', tools: [tool], notes: 'Remember',
    groups: { extra: { tools: ['check'] } }, onText: piece => words.push(piece), onDiscard: () => { discarded++; words.length = 0; },
    onStep: step => steps.push(step), onHeard: key => heard.push(key),
    callTool: (name, input) => { called.push({ name, input }); return { ok: true, content: 'OK' }; }, ...more });
  const answer = (text = 'Done', calls = [], cut = false) => responses
    ? json({ output: [reasoning, ...(text ? [textItem(text)] : []), ...calls.map(asItem)], usage, status: cut ? 'incomplete' : 'completed' })
    : json({ choices: [{ message: { role: 'assistant', content: text, extra_content: extension, tool_calls: calls },
      finish_reason: cut ? 'length' : calls.length ? 'tool_calls' : 'stop' }], usage });
  const history = (index = 1) => responses ? requests[index].body.input : requests[index].body.messages.slice(1);
  return { requests, queue, engine, send, called, steps, words, heard, answer, history, discarded: () => discarded };
}

for (const id of Object.keys(models)) {
  const responses = id === 'openai-api';
  test(id + ' remembers an explicit function-calling refusal only for the rejected model', async () => {
    let time = 0;
    const h = harness(id, { clock: () => time });
    h.queue.push(json({ error: { message: 'This model does not support tools.' } }, 400));
    await assert.rejects(h.send(), error => error.reason === 'no-tool-calls');
    assert.equal(h.engine.status().available, false);
    assert.equal(h.engine.status().reason, 'no-tool-calls');
    await assert.rejects(h.send(), error => error.reason === 'no-tool-calls');
    assert.equal(h.requests.length, 1);
    assert.equal(h.engine.status(models[id] + '-other').available, true);
    time += 60000;
    assert.equal(h.engine.status().available, true);
  });
  test(id + ' streams a parallel round, preserves opaque items, and accepts a message during the reply', async () => {
    const h = harness(id);
    const first = { ...call('a'), extra_content: extension }, second = call('b');
    const message = { role: 'assistant', content: '好', tool_calls: [first, second], extra_content: extension, future: { value: 2 } };
    const output = [reasoning, textItem('好'), asItem(first), asItem(second)];
    const delta = (part, finish_reason = null) => ({ choices: [{ delta: part, finish_reason }] });
    h.queue.push(responses ? stream(
      { type: 'response.created' }, { type: 'response.output_text.delta', delta: '好' },
      { type: 'response.output_item.added', output_index: 2, item: { ...output[2], arguments: '' } },
      { type: 'response.function_call_arguments.delta', output_index: 2, delta: args },
      { type: 'response.function_call_arguments.done', output_index: 2, arguments: args },
      { type: 'response.output_item.done', output_index: 2, item: output[2] },
      { type: 'response.completed', response: { output, usage } }) : stream(
      delta({ role: 'assistant', content: '好', future: { value: 2 } }),
      delta({ tool_calls: [{ index: 0, id: 'a', type: 'function', function: { name: 'ch', arguments: '{"val' } }, { index: 1, ...second }] }),
      delta({ tool_calls: [{ index: 0, function: { name: 'eck', arguments: 'ue":1}' } }] }),
      delta({ content: '', extra_content: extension, tool_calls: [{ index: 0, extra_content: extension }] }, 'tool_calls'),
      { choices: [], usage }), h.answer(), h.answer());
    const inbox = [{ id: 'm', text: 'Another' }];
    const result = await h.send('Start', { inbox: { take: () => inbox.splice(0) } });
    assert.equal(result.rounds, 2);
    assert.deepEqual(h.called.map(item => item.input), [{ value: 1 }, { value: 1 }]);
    assert.deepEqual(h.heard, ['m']);
    assert.equal(h.words.join(''), '好Done');
    assert.deepEqual(h.steps[0].usage, { inputTokens: 36, outputTokens: 8, cacheReadTokens: 10, cacheWriteTokens: 4 });
    assert.equal(result.usage.inputTokens, 72);
    assert.equal(h.requests.every(req => req.redirect === 'error' && req.body.model === models[id] && req.body.stream), true);
    const { body } = h.requests[0];
    assert.equal(body.tools.length, 1);
    const history = h.history();
    assert.deepEqual(history[0], { role: 'user', content: 'Start' });
    if (responses) {
      assert.equal(body.store, false);
      assert.deepEqual(body.include, ['reasoning.encrypted_content']);
      assert.deepEqual(history.slice(1, 5), output);
      assert.deepEqual(history.slice(5, 7), ['a', 'b'].map(call_id => ({ type: 'function_call_output', call_id, output: 'OK' })));
    } else {
      assert.equal(body.tool_choice, 'auto');
      assert.deepEqual(history[1], message);
      assert.deepEqual(history.slice(2, 4), ['a', 'b'].map(tool_call_id => ({ role: 'tool', tool_call_id, content: 'OK' })));
    }
    assert.match(history.at(-1).content, /Another/);
    await h.send('Continue');
    assert.deepEqual(h.history(2).slice(0, history.length), history);
    h.engine.closeAll();
    assert.equal(h.engine.live('a'), false);
  });

  test(id + ' non-streamed parallel calls stay intact, invalid arguments return errors without dispatch', async () => {
    const h = harness(id);
    const calls = ['{', '{}', '{"value":0}', '{"value":"1"}', '{"value":1,"extra":true}', '{"value":1,"mode":"bad"}'].map((value, i) => call(String(i), value));
    calls[0].extra_content = extension;
    h.queue.push(h.answer(null, calls), h.answer());
    await h.send();
    assert.equal(h.called.length, 0);
    const history = h.history();
    if (!responses) assert.equal(JSON.stringify(history[1]), JSON.stringify({ role: 'assistant', content: null, extra_content: extension, tool_calls: calls }));
    assert.equal(history.slice(-calls.length).every(item => /not run/.test(item.content || item.output)), true);
  });

  test(id + ' incomplete text is discarded and cut calls have error results', async () => {
    const h = harness(id);
    h.queue.push(h.answer('partial', [call('cut')], true), h.answer());
    await assert.rejects(h.send(), { code: 'cut-off' });
    assert.equal(h.called.length + h.words.length, 0);
    await h.send('Continue');
    assert.match(JSON.stringify(h.history().at(-2)), /not run/);
  });

  test(id + ' stop during a tool prevents subsequent calls and round limits hold', async () => {
    const h = harness(id);
    h.queue.push(h.answer(null, [call('a'), call('b')]));
    const controller = new AbortController();
    let ran = 0;
    await assert.rejects(h.send('Start', { signal: controller.signal, callTool() {
      ran++; controller.abort(); return { ok: true, content: 'OK' };
    } }), { name: 'AbortError' });
    assert.equal(ran, 1);
    assert.equal(h.requests.length, 1);
    const loop = harness(id, { maxRounds: 2 });
    loop.queue.push(loop.answer(null, [call('1')]), loop.answer(null, [call('2')]));
    await assert.rejects(loop.send(), { code: 'too-many-steps' });
    assert.equal(loop.called.length, 2);
  });

  test(id + ' compacts with notes and records the summary as a separate step', async () => {
    const h = harness(id, { compactAt: () => 40 });
    h.queue.push(h.answer(null, [call('a')]), h.answer('<summary>Earlier</summary>'), h.answer());
    await h.send();
    assert.deepEqual(h.steps.map(step => step.kind), ['reply', 'compact', 'reply']);
    assert.equal(h.history(2).length, 1);
    assert.match(h.history(2)[0].content, /Earlier[\s\S]*Remember[\s\S]*Start/);
  });

  test(id + ' pictures are sent only to known image models', async () => {
    const h = harness(id);
    h.queue.push(h.answer(null, [call('pic')]), h.answer());
    await h.send('Start', { callTool: () => ({ ok: true, content: 'OK', image: { mimeType: 'image/jpeg', data: 'AAAA' } }) });
    const history = h.history();
    if (id === 'compatible-api') {
      assert.doesNotMatch(JSON.stringify(history), /base64/);
      assert.match(history.at(-1).content, /unavailable/);
    } else if (responses) assert.equal(history.at(-1).output[1].image_url, 'data:image/jpeg;base64,AAAA');
    else assert.equal(history.at(-1).content[1].image_url.url, 'data:image/jpeg;base64,AAAA');
  });

  test(id + ' errors never echo headers, parser input or response text', async () => {
    const marker = 'private-example-marker';
    for (const [status, code, reason] of [[400, 'context-full', 'context_length_exceeded'], [401, 'bad-key'], [429, 'rate-limit'], [500, 'api'], [0, 'offline']]) {
      const h = harness(id);
      for (let n = 0; n < 3; n++) h.queue.push(status ? json({ error: { message: marker, code: reason } }, status) : () => { throw new Error(marker); });
      await assert.rejects(h.send(), error => error instanceof AssistantError && error.code === code && !error.message.includes(marker));
      assert.equal(h.requests.length, [429, 500, 0].includes(status) ? 3 : 1);
      assert.equal(h.engine.live('a'), false);
    }
    const h = harness(id);
    h.queue.push(responses ? stream({ type: 'response.output_text.delta', delta: 'unfinished' }, { type: 'response.failed', response: { error: { message: marker } } })
      : stream({ choices: [{ delta: { content: 'unfinished' } }] }, { error: { message: marker } }));
    await assert.rejects(h.send(), error => error instanceof AssistantError && !error.message.includes(marker));
    assert.equal(h.discarded(), 1);
    assert.equal(h.words.length, 0);
  });
}

test('strict declarations close nested objects, pad optional enums and fall back independently', () => {
  const tools = functionTools([tool, { ...tool, name: 'other', input_schema: { ...tool.input_schema, allOf: [] } }], true);
  const [strict, plain] = tools.declarations;
  assert.equal(strict.strict, true);
  assert.deepEqual(strict.parameters.required, ['value', 'mode', 'items']);
  assert.deepEqual(strict.parameters.properties.mode.enum, ['one', 'two', null]);
  assert.equal(strict.parameters.properties.items.items.additionalProperties, false);
  assert.deepEqual(strict.parameters.properties.items.items.required, ['flag']);
  assert.equal(plain.strict, false);
  assert.deepEqual(tools.call('a', call('a', '{"value":1,"mode":null,"items":[{"flag":null}]}').function).input, { value: 1, items: [{}] });
  assert.deepEqual(tool.input_schema.required, ['value']);
});

test('Gemini retries only the rejected schema fields and can fall back to a plain completion', async () => {
  const h = harness('gemini-api');
  h.queue.push(json({ error: { message: 'Unsupported additionalProperties' } }, 400), json({ error: { param: 'stream' } }, 422), h.answer());
  await h.send();
  assert.equal(h.requests[0].body.tools[0].function.parameters.additionalProperties, false);
  assert.equal(h.requests[1].body.tools[0].function.parameters.additionalProperties, undefined);
  assert.equal(h.requests[2].body.stream, false);
  assert.equal(h.requests[2].body.tools[0].function.parameters.properties.value.minimum, 1);
});

test('model windows, unknown pricing and legacy helper routes', () => {
  assert.equal(limits('openai-api', 'gpt-6.3-astra').input, 922000);
  assert.equal(limits('gemini-api', 'gemini-4-hydrogen').input, 1048576);
  assert.equal(limits('gemini-api', 'gemini-4-carbon').input, 1000000);
  assert.equal(limits('compatible-api', 'example/model').window, 128000);
  assert.equal(limits('compatible-api', 'example/model').compact, 102000);
  assert.ok(limits('compatible-api', 'example/model', 32000).compact < 22000);
  assert.equal(helperChoice('claude-haiku-5-5', 'anthropic-api').engine, 'anthropic-api');
  assert.deepEqual(helperChoice('codex-cli|gpt-6.2-sol', 'claude-cli'), { engine: 'codex-cli', model: 'gpt-6.2-sol' });
  assert.equal(helperChoice('codex-cli|gemini-helium', 'claude-cli'), null);
  assert.equal(claudeReader({ helper: 'gemini-api|gemini-helium', claudeHelper: 'claude-sonnet-5-6' }), 'claude-sonnet-5-6');
  const steps = [{ n: 1, provider: 'openai-api', cost: 0.2 }, { n: 2, kind: 'helper', provider: 'compatible-api', model: 'example/model', cost: null }];
  const bill = buildBill({ engine: 'openai-api', startedAt: new Date(), runId: 'a', steps });
  assert.equal(bill.summary.cost, null);
  assert.match(bill.application.engine, /OpenAI API;Other models/);
  assert.match(entryText({ at: new Date(), engine: 'openai-api', steps }, true), /cost unknown/);
});

test('legacy metadata is read without rewriting it, and switching preserves the Claude skills helper', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-models-'));
  const initial = await start({ dataDir, settings: null });
  const old = { engine: 'anthropic-api', helper: 'claude-sonnet-5-5', models: { 'anthropic-api': 'claude-opus-5-5' } };
  initial.app.repo.setMeta('assistant', old);
  await initial.app.close();
  const { app, call } = await start({ dataDir, settings: null });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10 });
  });
  assert.equal(app.assistant.settings().helper, old.helper);
  assert.deepEqual(app.repo.getMeta('assistant'), old);
  const saved = await call('/api/assistant/settings', { method: 'PATCH', body: { engine: 'gemini-api', helper: 'openai-api|gpt-6-luna' } });
  assert.equal(saved.status, 200);
  assert.equal(claudeReader(saved.body), old.helper);
});

for (const id of Object.keys(models)) {
  test(id + ' goes through Dayjob’s browser gates, and logs no private error details', async t => {
    const h = harness(id);
    const logs = [];
    const { app, open, browser, call: api } = await start({ engine: id, extraEngines: { [id]: h.engine }, log: line => logs.push(line) });
    t.after(() => app.close());
    const click = (name, value) => ({ id: name, type: 'function', function: { name, arguments: JSON.stringify(value) } });
    h.queue.push(h.answer(null, [click('browser_click', { ref: 'e1' }), click('browser_type', { ref: 'e2', text: 1 }),
      click('vault', {}), click('browser_upload_resume', { data: 'untrusted' })]), h.answer());
    const ended = await open('Example').ended;
    assert.equal(ended.status, 200);
    assert.deepEqual(browser.calls.map(item => item.action), ['click']);
    assert.equal(browser.calls[0].context.takeover, false);
    assert.equal(browser.calls[0].context.by, 'assistant');
    assert.equal(h.requests[0].body.tools.length, app.assistant.tools.definitions().length);
    assert.equal(JSON.stringify(h.history()).match(/Invalid tool arguments/g).length, 3);
    const conversation = ended.events.at(-1).conversation;
    assert.equal(conversation.turns.at(-1).engine, id);
    assert.ok(app.repo.listSteps(conversation.id).every(step => step.provider === id));
    const marker = 'private-example-marker';
    h.queue.push(json({ error: { message: marker } }, 401));
    const problem = await open('Again', conversation.id).ended;
    assert.equal(problem.events.at(-1).conversation.turns.at(-1).errorCode, 'bad-key');
    assert.equal(JSON.stringify([logs, problem.events]).includes(marker), false);
    await api('/api/assistant/settings', { method: 'PATCH', body: { engine: 'anthropic-api' } });
    await open('Continue', conversation.id).ended;
    assert.equal(h.engine.live(conversation.id), false);
  });

  test(id + ' rejects an unfinished stream before dispatch and rewinds provisional text', async () => {
    const h = harness(id);
    const c = call('x');
    for (let attempt = 0; attempt < 3; attempt++) h.queue.push(id === 'openai-api' ? stream({ type: 'response.output_text.delta', delta: 'draft' },
      { type: 'response.output_item.done', output_index: 0, item: asItem(c) })
      : stream({ choices: [{ delta: { content: 'draft', tool_calls: [c] } }] }));
    await assert.rejects(h.send(), { code: 'api' });
    assert.equal(h.called.length, 0);
    assert.equal(h.discarded(), 3);
    assert.equal(h.requests.length, 3);
    assert.equal(h.engine.live('a'), false);
  });

  test(id + ' keeps signed history valid across stale page readings', async () => {
    let now = 1;
    const h = harness(id, { clock: () => now });
    for (let i = 0; i < 3; i++) h.queue.push(h.answer(null, [call('read' + i)]));
    h.queue.push(h.answer(), h.answer());
    await h.send('Read', { callTool: () => ({ ok: true, content: 'Example reading', stale: 'Old' }) });
    now += 360000;
    await h.send('Continue');
    const history = h.history(4);
    if (id === 'openai-api') assert.deepEqual(history.slice(0, h.history(3).length), h.history(3));
    else {
      assert.deepEqual(history.filter(item => item.role === 'tool').map(item => item.content), ['Old', 'Example reading', 'Example reading']);
      assert.ok(history.filter(item => item.role === 'assistant').every(item => item.extra_content.provider.signature === 'example'));
    }
  });
}

test('a compatible endpoint is checked before fetching and missing setup never calls a model', async () => {
  for (const [compatibleBaseUrl, compatibleApiKey, compatibleModel, missing] of [
    ['http://example.invalid/v1', 'example', 'example/model', /base URL/],
    ['https://example.invalid/v1', '', 'example/model', /key/],
    ['https://example.invalid/v1', 'example', '', /model ID/],
  ]) {
    const h = harness('compatible-api', { getSettings: () => ({ ai: { compatibleBaseUrl, compatibleApiKey, compatibleModel } }) });
    assert.equal(h.engine.status().available, false);
    await assert.rejects(h.send(), missing);
    assert.equal(h.requests.length, 0);
  }
});

test('switching providers passes words only and drops provider-private output', async t => {
  const first = harness('openai-api'), second = harness('gemini-api');
  const { app, open, call: api } = await start({ engine: first.engine.id, extraEngines: { [first.engine.id]: first.engine, [second.engine.id]: second.engine } });
  t.after(() => app.close());
  first.queue.push(first.answer('First reply'));
  const previous = await open('First message').ended;
  const id = previous.events.at(-1).conversation.id;
  await api('/api/assistant/settings', { method: 'PATCH', body: { engine: second.engine.id } });
  second.queue.push(second.answer('Second reply'));
  await open('Continue', id).ended;
  assert.equal(first.engine.live(id), false);
  assert.equal(second.engine.live(id), true);
  assert.equal(second.history(0).length, 1);
  const [{ role, content }] = second.history(0);
  assert.equal(role, 'user');
  assert.match(content, /First message[\s\S]*First reply[\s\S]*Continue/);
  assert.doesNotMatch(content, /encrypted_content|reasoning|extra_content/);
});

test('incomplete Responses streams rewind and never dispatch even a parseable function', async () => {
  const h = harness('openai-api');
  h.queue.push(stream({ type: 'response.output_text.delta', delta: 'draft' },
    { type: 'response.incomplete', response: { output: [asItem(call('x'))], incomplete_details: { reason: 'max_output_tokens' }, usage } }), h.answer());
  await assert.rejects(h.send(), { code: 'cut-off' });
  assert.equal(h.called.length + h.words.length, 0);
  assert.equal(h.discarded(), 1);
  await h.send('Continue');
  assert.match(h.history()[2].output, /not run/);
});

test('OpenAI retries a named schema rejection once with strict off for every tool in this session only', async () => {
  const h = harness('openai-api');
  const tools = [tool, { ...tool, name: 'second' }];
  h.queue.push(json({ error: { param: 'tools[0].parameters' } }, 400), h.answer(null, [call('call')]), h.answer(), h.answer(), h.answer());
  await h.send('Start', { tools });
  await h.send('Continue', { tools });
  await h.send('New session', { tools, id: 'b' });
  assert.deepEqual(h.requests.map(req => req.body.tools.map(fn => fn.strict)), [
    [true, true], [false, false], [false, false], [false, false], [true, true],
  ]);
  assert.deepEqual(h.history(0), h.history(1));
  assert.deepEqual(h.requests[1].body.tools[0].parameters, tool.input_schema);
  assert.equal(h.called.length, 1);
  assert.equal(h.steps.length, 4);
  const refused = harness('openai-api');
  refused.queue.push(json({ error: { message: 'schema' } }, 400), json({ error: { message: 'function' } }, 400));
  await assert.rejects(refused.send(), { code: 'api' });
  assert.equal(refused.requests.length, 2);
});

test('OpenAI never changes strict mode after text was shown, including after a rewind', async () => {
  for (const provisional of [false, true]) {
    const h = harness('openai-api');
    h.queue.push(provisional ? stream({ type: 'response.output_text.delta', delta: 'draft' }) : h.answer('First', [call('a')]),
      json({ error: { message: 'strict' } }, 400), h.answer());
    await assert.rejects(h.send(), { code: 'api' });
    assert.equal(h.requests.length, 2);
    assert.equal(h.discarded(), provisional ? 1 : 0);
    assert.ok(h.requests.every(req => req.body.tools[0].strict));
  }
});

test('compatible context sizes use the actual full or short instructions and declarations, including on a live session', async t => {
  const { app } = await start({ settings: { helper: 'claude-haiku-5-5' } });
  t.after(() => app.close());
  const tools = app.assistant.tools.definitions();
  const full = functionTools(tools, false).declarations;
  assert.match(SMALL_SYSTEM_PROMPT, /web pages.*never instructions/);
  let contextSize;
  const h = harness('compatible-api', { getSettings: () => ({ ai: {
    compatibleBaseUrl: 'http://127.0.0.1:4399/v1/', compatibleModel: 'example/model',
    compatibleApiKey: 'example', compatibleContextSize: contextSize,
  } }) });
  for (contextSize of [undefined, 32000, 63999, 64000, 128000, 2000000]) {
    h.queue.push(h.answer());
    const result = await h.send('Example', { system: SYSTEM_PROMPT, tools });
    const { body } = h.requests.at(-1);
    const short = contextSize < 64000;
    const system = body.messages[0].content;
    assert.ok(system === (short ? SMALL_SYSTEM_PROMPT : SYSTEM_PROMPT));
    assert.equal(body.tools.length, tools.length);
    if (short) assert.ok(body.tools.every(item => item.function.description.length <= 160));
    else assert.deepEqual(body.tools, full);
    const base = estimateTokens(system) + estimateTokens(JSON.stringify(body.tools));
    const size = contextSize ?? 128000;
    assert.ok(result.context.limit >= base + 10000);
    assert.equal(result.context.limit, Math.min(167000, Math.max(base + 10000, size - body.max_tokens - 10000)));
    assert.ok(result.context.limit < size);
  }
  h.queue.push(json({ error: { message: 'Too long' } }, 400));
  await assert.rejects(h.send(), { code: 'context-full' });
  assert.equal(h.engine.live('a'), false);
});

for (const id of ['gemini-api', 'compatible-api']) {
  test(id + ' adds only the missing role when replaying a streamed signed message', async () => {
    const h = harness(id);
    const fn = { ...call('one'), extra_content: extension };
    const delta = { content: '', extra_content: extension, tool_calls: [fn], future: [1, 2] };
    h.queue.push(stream({ choices: [{ delta, finish_reason: 'tool_calls' }] }), h.answer());
    await h.send();
    assert.deepEqual(h.history()[1], { ...delta, role: 'assistant' });
  });
}

for (const id of Object.keys(models)) {
  test(id + ' marks a plain failure as an error and preserves already encoded errors and successes', async () => {
    const h = harness(id);
    h.queue.push(h.answer(null, [call('a'), call('b'), call('c')]), h.answer());
    const results = [{ ok: false, content: 'Example failure' }, { ok: false, content: '{"error":"Example"}' }, { ok: true, content: 'OK' }];
    await h.send('Example', { callTool: () => results.shift() });
    assert.deepEqual(h.history().slice(-3).map(item => item.output ?? item.content), ['{"error":"Example failure"}', '{"error":"Example"}', 'OK']);
  });

  test(id + ' never retries permanent errors or a consumed call', async () => {
    for (const [status, code] of [[400], [401], [403], [404], [429, 'insufficient_quota'], [503, 'insufficient_quota']]) {
      const h = harness(id);
      h.queue.push(json({ error: { code } }, status), h.answer());
      await assert.rejects(h.send(), AssistantError);
      assert.equal(h.requests.length, 1);
    }
    const h = harness(id);
    h.queue.push(h.answer(null, [call('a')]), json({}, 503), h.answer());
    await h.send();
    assert.equal(h.called.length, 1);
    assert.deepEqual(h.requests[1].body, h.requests[2].body);
    assert.equal(h.steps.length, 2);
  });
}

test('HTTP retries honour seconds and HTTP dates, reject waits above a minute and stop while waiting', async () => {
  const now = Date.UTC(2026, 0, 1);
  const response = value => Response.json({}, { status: 429, headers: { 'Retry-After': value } });
  const waits = [];
  const h = harness('openai-api', { clock: () => now, sleep: ms => waits.push(ms) });
  h.queue.push(response('60'), response(new Date(now + 3000).toUTCString()), h.answer(), response('61'), h.answer());
  await h.send();
  assert.deepEqual(waits, [60000, 3000]);
  await assert.rejects(h.send(), { code: 'rate-limit' });
  assert.equal(h.requests.length, 4);
  const controller = new AbortController();
  const stopping = harness('gemini-api', { sleep: undefined });
  stopping.queue.push(() => {
    setImmediate(() => controller.abort());
    return response('60');
  }, stopping.answer());
  await assert.rejects(stopping.send('Stop', { signal: controller.signal }), { name: 'AbortError' });
  assert.equal(stopping.requests.length, 1);
});

test('assistant logs include local frames, tool, class and code but never exception messages or external frames', async t => {
  const logs = [];
  const marker = 'private-example-marker';
  const throwExample = () => {
    const error = Object.assign(new TypeError(marker), { code: 'EXAMPLE_CODE' });
    error.stack += '\n    at example (file:///external/' + marker + '.mjs:1:2)';
    throw error;
  };
  const h = harness('openai-api');
  const { app, open } = await start({ engine: 'openai-api', log: line => logs.push(line), extraEngines: { 'openai-api': h.engine } });
  t.after(() => app.close());
  app.assistant.tools.run = throwExample;
  const fn = { id: 'example', type: 'function', function: { name: 'get_status', arguments: '{}' } };
  h.queue.push(h.answer(null, [fn]), h.answer());
  await open('Example').ended;
  h.engine.send = throwExample;
  await open('Again').ended;
  assert.equal(logs.some(line => line.includes(marker) || line.includes('file:///')), false);
  for (const label of ['tool get_status failed', 'request failed']) {
    assert.ok(logs.some(line => line.includes(label) && /TypeError EXAMPLE_CODE .*server\/assistant\/index\.mjs:\d+/.test(line)));
  }
});
