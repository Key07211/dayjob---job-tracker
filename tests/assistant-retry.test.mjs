import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHttpEngine } from '../server/assistant/engine-http.mjs';

// The engine uses native fetch against a loopback server. Do not read or
// record any request content. Advance the backoff immediately in tests.
async function fixture(t, responses, options = {}) {
  const waits = [];
  let attempts = 0;
  const server = http.createServer((request, response) => {
    request.resume();
    const reply = responses[attempts++];
    if (typeof reply === 'function') return reply(response);
    response.writeHead(reply ?? 400, { 'content-type': 'application/json' });
    response.end(JSON.stringify(reply === 200 ? {
      choices: [{ message: { role: 'assistant', content: 'Done' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 12, completion_tokens: 1 },
    } : { error: { message: 'Example' } }));
  });
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const engine = createHttpEngine({
    id: 'compatible-api', getSettings: () => ({ ai: { compatibleBaseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
      compatibleApiKey: 'example', compatibleModel: 'example/model' } }),
    sleep: ms => waits.push(ms), ...options,
  });
  const send = callbacks => engine.send({ id: 'example', system: 'Example', text: 'Start', tools: [], ...callbacks });
  return { send, waits, attempts: () => attempts };
}

test('rate limits and overloads share a two-retry budget', async t => {
  const h = await fixture(t, [429, 529, 200, 500, 503, 429, 200]);
  const result = await h.send();
  assert.equal(result.rounds, 1);
  assert.equal(result.usage.inputTokens, 12);
  await assert.rejects(h.send(), { code: 'rate-limit' });
  assert.equal(h.attempts(), 6);
  assert.deepEqual(h.waits, [250, 500, 250, 500]);
});

test('a dropped connection and a dropped stream cost one retry each and dispatch nothing provisional', async t => {
  let socket;
  const h = await fixture(t, [
    response => response.destroy(),
    response => {
      socket = response.socket;
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('data: ' + JSON.stringify({ choices: [{ delta: { content: 'Draft', tool_calls: [
        { index: 0, id: 'a', function: { name: 'check', arguments: '{}' } },
      ] } }] }) + '\n\n');
    },
    200,
  ]);
  const order = [];
  await h.send({
    tools: [{ name: 'check', description: 'Example', input_schema: { type: 'object', properties: {} } }],
    onText(text) { order.push(text); if (text === 'Draft') socket.destroy(); },
    onDiscard() { order.push('rewind'); },
    onStep() { order.push('step'); },
    callTool() { order.push('unexpected tool'); },
  });
  assert.deepEqual(order, ['Draft', 'rewind', 'Done', 'step']);
  assert.deepEqual(h.waits, [250, 500]);
  assert.equal(h.attempts(), 3);
});

test('a long Retry-After fails immediately and a stop cancels a pending backoff', async t => {
  const wait = seconds => response => {
    response.writeHead(429, { 'retry-after': String(seconds) });
    response.end();
  };
  const sleeping = Promise.withResolvers();
  const h = await fixture(t, [wait(61), wait(10), 200], {
    sleep: (ms, signal) => new Promise((resolve, reject) => {
      sleeping.resolve(ms);
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }),
  });
  await assert.rejects(h.send(), { code: 'rate-limit' });
  assert.equal(h.attempts(), 1);
  const stop = new AbortController();
  const pending = h.send({ signal: stop.signal });
  assert.equal(await sleeping.promise, 10000);
  stop.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(h.attempts(), 2);
});
