import test from 'node:test';
import assert from 'node:assert/strict';
import { createCliReleases } from '../server/cli-releases.mjs';

const hour = 60 * 60 * 1000;
const settle = () => new Promise(resolve => setImmediate(resolve));

function registry(reply) {
  let now = 0;
  const calls = [];
  const release = createCliReleases({
    clock: () => now,
    fetch(url, options) {
      calls.push({ url, ...options });
      return reply(calls.length);
    },
  });
  const status = (version = '1.0.0') => release('@openai/codex', version, 'npm');
  return { calls, advance(ms) { now += ms; }, status, read: version => status(version).newer };
}

test('only a strictly newer stable x.y.z is shown, comparing each part numerically', async () => {
  const { read, status, calls } = registry(() => Response.json({ latest: '2.10.3' }));
  assert.equal(read(), '');
  assert.deepEqual(status(), { newer: '', current: false });
  await settle();
  for (const installed of ['1.99.99', '2.9.90', '2.10.2']) assert.equal(read(installed), '2.10.3');
  for (const installed of ['2.10.3', '2.10.4', '2.11.0', '3.0.0', '', '2.10', '2.10.3.1']) assert.equal(read(installed), '');
  for (const installed of ['2.10.3', '2.10.4', '2.11.0', '3.0.0']) assert.equal(status(installed).current, true);
  for (const installed of ['2.9.90', '', '2.10', '2.10.3.1']) assert.equal(status(installed).current, false);
  assert.equal(calls.length, 1);
});

test('ignore prereleases, malformed tags, untrusted commands, malformed JSON and redirects', async () => {
  for (const reply of [
    ...['2.0.0-alpha.5.1', '2.0.0+build', 'v2.0.0', '2.0', '2.0.0.1', ' 2.0.0', '2.0.0\n',
      '2.0.0 & echo unsafe', ['2.0.0'], 2, null, undefined].map(latest => () => Response.json({ latest, next: '9.0.0' })),
    () => new Response('{'),
    () => Response.json({ latest: '2.0.0' }, { status: 503 }),
    () => Response.json({ latest: '2.0.0' }, { status: 302, headers: { location: 'http://other.invalid/' } }),
    () => Object.defineProperty(Response.json({ latest: '2.0.0' }), 'redirected', { value: true }),
  ]) {
    const { read, status, calls } = registry(reply);
    assert.equal(read(), '');
    await settle();
    assert.equal(read(), '');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].redirect, 'error');
    assert.equal(status().current, false);
  }
});

test('the 64 KiB limit applies both to advertised size and to the actual streamed bytes', async () => {
  const limit = 64 * 1024;
  const json = '{"latest":"2.0.0"}';
  const chunked = size => new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.from(json));
      controller.enqueue(Buffer.from(' '.repeat(size - json.length)));
      controller.close();
    },
  }));
  for (const [reply, expected] of [
    [() => new Response(json, { headers: { 'Content-Length': String(limit + 1) } }), ''],
    [() => chunked(limit + 1), ''],
    [() => chunked(limit), '2.0.0'],
  ]) {
    const { read } = registry(reply);
    read();
    await settle();
    assert.equal(read(), expected);
  }
});

test('refresh is demand-driven and shared, with 24 hours for success and one hour for failure', async () => {
  const gate = Promise.withResolvers();
  const { advance, calls, read } = registry(async attempt => {
    if (attempt === 1) return Response.json({ latest: '1.1.0' });
    if (attempt === 2) return gate.promise;
    return Response.json({ latest: '1.2.0' });
  });
  assert.equal(calls.length, 0);
  assert.equal(read(), '');
  await settle();
  advance(24 * hour - 1);
  assert.equal(read(), '1.1.0');
  advance(1);
  await settle();
  assert.equal(calls.length, 1, 'expiry by itself never makes a request');
  assert.equal(read(), '1.1.0');
  assert.equal(read(), '1.1.0');
  assert.equal(calls.length, 2);
  gate.reject(Error('offline'));
  await settle();
  assert.equal(read(), '');
  advance(hour - 1);
  assert.equal(read(), '');
  assert.equal(calls.length, 2);
  advance(1);
  assert.equal(read(), '');
  await settle();
  assert.equal(read(), '1.2.0');
  assert.equal(calls.length, 3);
});

test('a stalled response is aborted after five seconds and cannot overwrite a later retry', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const stalled = Promise.withResolvers();
  const { advance, calls, read } = registry(attempt => attempt === 1 ? stalled.promise : Response.json({ latest: '2.0.0' }));
  assert.equal(read(), '');
  t.mock.timers.tick(4999);
  assert.equal(calls[0].signal.aborted, false);
  t.mock.timers.tick(1);
  await settle();
  assert.equal(calls[0].signal.aborted, true);
  advance(hour - 1);
  assert.equal(read(), '');
  assert.equal(calls.length, 1);
  advance(1);
  assert.equal(read(), '');
  await settle();
  stalled.resolve(Response.json({ latest: '9.0.0' }));
  await settle();
  assert.equal(read(), '2.0.0');
  assert.equal(calls.length, 2);
});
