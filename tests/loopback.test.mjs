import assert from 'node:assert/strict';
import test from 'node:test';
import { createApp } from '../server/app.mjs';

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
