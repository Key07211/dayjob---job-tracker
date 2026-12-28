import test from 'node:test';
import { registerHooks } from 'node:module';
import assert from 'node:assert/strict';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name.endsWith('i18n.jsx')) {
      return { url: 'data:text/javascript,export const tr = (a,b) => b, currentLanguage = () => "en"', shortCircuit: true };
    }
    return next(name, context);
  },
});
const api = await import('../src/api.js');
hooks.deregister();

test('a new backend requires a fresh bootstrap and never repeats an interrupted write', async t => {
  const before = globalThis.fetch;
  t.after(() => { globalThis.fetch = before; });
  const gate = Promise.withResolvers();
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push([url, options.headers['X-Dayjob-Token']]);
    if (calls.length <= 2) await gate.promise;
    return Response.json({ ok: true });
  };
  api.setToken('old');
  const reading = api.api('/api/status');
  const writing = api.api('/api/postings/item/apply', { method: 'POST' });
  const finished = Promise.allSettled([reading, writing]);
  api.backendChanged('offline');
  gate.resolve();
  for (const result of await finished) assert.equal(result.status, 'rejected');
  await assert.rejects(api.api('/api/status'));
  await assert.rejects(api.api('/api/settings', { method: 'PATCH' }));
  api.backendChanged('recovered');
  await assert.rejects(api.apiLines('/api/assistant/live', { body: {}, onEvent() {} }));
  await api.api('/api/bootstrap');
  api.setToken('fresh');
  await api.api('/api/settings', { method: 'PATCH' });
  assert.deepEqual(calls, [['/api/status', undefined], ['/api/postings/item/apply','old'],
    ['/api/bootstrap',undefined], ['/api/settings','fresh']]);
});
