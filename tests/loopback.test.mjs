import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import http from 'node:http';
import { listenLoopback } from '../server/loopback.mjs';

async function simulate(t, ports) {
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, detectJobspy: async () => ({ available: false }) });
  t.after(() => app.close());
  const { server } = app;
  const address = server.address.bind(server);
  let n = -1;
  server.on('listening', () => {
    n++;
  });
  t.mock.method(server, 'address', () => {
    const bound = address();
    return bound && ports[n] ? { ...bound, port: ports[n] } : bound;
  });
  return { app, count: () => n + 1 };
}

test('a dynamic application port rejected by Fetch is replaced before bootstrap', async t => {
  const { app, count } = await simulate(t, [10080, 6667]);
  const origin = await app.listen(0);
  assert.equal(count(), 3);
  assert.equal(new URL(origin).hostname, '127.0.0.1');
  const response = await fetch(origin + '/api/bootstrap');
  assert.ok(response.ok);
  await response.body.cancel();
});

test('if every ephemeral port is blocked the service closes and reports failure', async t => {
  const { app, count } = await simulate(t, Array(20).fill(6000));
  await assert.rejects(app.listen(0), /port/i);
  assert.ok(count() > 1 && count() < 20);
  assert.equal(app.server.listening, false);
});

// A server whose first `refusals` listens fail the way the system reports it.
function withheld(t, code, refusals) {
  const server = http.createServer();
  const listen = server.listen.bind(server);
  let tries = 0;
  t.mock.method(server, 'listen', (...args) => {
    if (++tries > refusals) return listen(...args);
    queueMicrotask(() => server.emit('error', Object.assign(new Error(`listen ${code}: 127.0.0.1:4318`), { code })));
    return server;
  });
  t.after(() => server.close());
  return { server, tries: () => tries };
}

test('a fixed port that is free again a moment later is waited for', async t => {
  for (const code of ['EACCES', 'EADDRINUSE']) {
    const { server, tries } = withheld(t, code, 3);
    const free = http.createServer();
    const port = await listenLoopback(free);
    await new Promise(resolve => free.close(resolve));
    assert.equal(await listenLoopback(server, port, { patience: 2000, pause: 5 }), port);
    assert.equal(tries(), 4);
  }
});

test('a port that stays withheld fails with its own error, at once without patience', async t => {
  const held = withheld(t, 'EACCES', Infinity);
  await assert.rejects(listenLoopback(held.server, 4318, { patience: 60, pause: 10 }), { code: 'EACCES' });
  assert.ok(held.tries() > 1);
  const once = withheld(t, 'EADDRINUSE', Infinity);
  await assert.rejects(listenLoopback(once.server, 4318), { code: 'EADDRINUSE' });
  assert.equal(once.tries(), 1);
  const other = withheld(t, 'EMFILE', Infinity);
  await assert.rejects(listenLoopback(other.server, 4318, { patience: 2000, pause: 5 }), { code: 'EMFILE' });
  assert.equal(other.tries(), 1);
});

test('closing Dayjob ends the wait for the port', async t => {
  const { server } = withheld(t, 'EACCES', Infinity);
  const stop = new AbortController();
  const waiting = assert.rejects(listenLoopback(server, 4318, { patience: 60000, pause: 30000, signal: stop.signal }), { name: 'AbortError' });
  setTimeout(() => stop.abort(), 20);
  await waiting;
});
