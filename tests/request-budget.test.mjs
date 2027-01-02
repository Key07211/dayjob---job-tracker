import test from 'node:test';
import assert from 'node:assert/strict';
import { createHttp } from '../server/jobs/scrapers/http-client.mjs';
import { checkBoards } from '../server/jobs/recommend.mjs';
import { fetchCompanyBoard, checkCompanyJob } from '../server/jobs/scrapers/company-boards.mjs';
import { setTimeout as delay } from 'node:timers/promises';

test('physical budget spans body consumption, other origins pass blocked siblings', async () => {
  let active = 0, peak = 0;
  const byHost = new Set();
  const http = createHttp({ retries: 0, fetch: async url => {
    const origin = new URL(url).origin;
    assert.ok(!byHost.has(origin));
    byHost.add(origin);
    peak = Math.max(peak, ++active);
    return { ok: true, status: 200, text: async () => { await delay(5); active--; byHost.delete(origin); return 'ok'; } };
  } });
  await Promise.all(['a','a','a','b','c','d','a'].map(host => http.request('https://' + host + '.invalid')));
  assert.equal(peak, 3);
  assert.equal(active, 0);
});
test('ten suggested boards of one origin all checked once and in order', async () => {
  let live = 0, peak = 0, calls = 0;
  const http = createHttp({ fetch: async () => {
    calls++;
    peak = Math.max(++live, peak);
    await delay(2);
    live--;
    return Response.json({ jobs: [] });
  } });
  const list = Array.from({ length: 10 }, (_, i) => ({ slug: String(i), ats: 'greenhouse' }));
  const result = await checkBoards(list, { http });
  assert.deepEqual(result.companies.map(c => c.slug), list.map(c => c.slug));
  assert.deepEqual([peak, calls], [1, 10]);
});
test('Retry-After is reported for every refusal without a second transport cooldown', async () => {
  for (const status of [403, 429, 999]) {
    const http = createHttp({ now: () => 0, fetch: async url => url.endsWith('/1')
      ? { ok: false, status, headers: new Headers({ 'retry-after': new Date(8 * 3600000).toUTCString() }) }
      : new Response('ok') });
    const first = http.request('https://example.invalid/1', { autoRetry: false });
    const second = http.request('https://example.invalid/2');
    await assert.rejects(first, { status, blocked: true, retryAfterMs: 8 * 3600000 });
    assert.equal((await second).body, 'ok');
    assert.equal(http.stats().attempts, 2);
  }
});
test('Retry-After honors dates and seconds without retrying writes, queued abort never hits fetch', async () => {
  for (const header of ['60', new Date(60000).toUTCString()]) {
    let time = 0;
    const attempts = [];
    const http = createHttp({ now: () => time, sleep: async ms => { time += ms; }, fetch: async () => {
      attempts.push(time);
      return attempts.length === 1 ? new Response('', { status: 429, headers: { 'Retry-After': header } }) : new Response('ok');
    } });
    await http.request('https://example.invalid/');
    assert.deepEqual(attempts, [0, 60000]);
  }
  let attempts = 0;
  const hold = Promise.withResolvers();
  const http = createHttp({ fetch: async () => { attempts++; await hold.promise; return new Response('', { status: 503 }); } });
  const first = http.request('https://example.invalid/', { method: 'POST' });
  const stop = new AbortController();
  const waiting = http.request('https://example.invalid/', { signal: stop.signal });
  stop.abort();
  hold.resolve();
  await assert.rejects(waiting, { name: 'AbortError' });
  await assert.rejects(first, /503/);
  assert.equal(attempts, 1);
});
for (const ats of ['greenhouse', 'ashby', 'lever']) test(ats + ' rejects errors and partial results but allows complete empty boards', async () => {
  const read = body => fetchCompanyBoard({ ats, slug: 'test' }, { http: { request: async () => ({ body }) } });
  for (const body of [{ error: 'bad' }, { jobs: [], hasMore: true }, { jobs: [], meta: { total: 9 } }, { jobs: [{}] }, [null]]) {
    await assert.rejects(read(body));
  }
  assert.deepEqual(await read(ats === 'lever' ? [] : { jobs: [] }), []);
});
test('bad Ashby body is never cached as a closed job', async () => {
  const cache = new Map();
  const open = await checkCompanyJob({ site: 'ashby', externalId: 'test-00000000-0000-4000-8000-000000000001' },
    { cache, http: { request: async () => ({ body: { error: 'busy' } }) } });
  assert.equal(open, null);
  assert.equal(cache.size, 0);
});

test('service shutdown aborts an active body, its queued sibling and backoff without a retry', async () => {
  const stop = new AbortController();
  const start = Promise.withResolvers();
  let hits = 0;
  const client = createHttp({ shutdown: stop.signal, fetch: async (url, { signal }) => {
    hits++;
    if (new URL(url).hostname === 'retry.invalid') return new Response('', { status: 503 });
    return { ok: true, status: 200, text: () => new Promise((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      start.resolve();
    }) };
  } });
  const work = Promise.allSettled([client.request('https://slow.invalid/1'), client.request('https://slow.invalid/2'),
    client.request('https://retry.invalid/1')]);
  await start.promise;
  await delay(5);
  stop.abort();
  const outcomes = await work;
  assert.ok(outcomes.every(item => item.reason?.name === 'AbortError'));
  assert.equal(hits, 2);
  assert.equal(client.stats().active + client.stats().queued, 0);
  await assert.rejects(client.request('https://example.invalid'), { name: 'AbortError' });
});
