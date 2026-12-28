import test from 'node:test';
import assert from 'node:assert/strict';
import { backendSupervisor } from '../desktop/backend-supervisor.cjs';

function world(options = {}) {
  const history = [], changes = [], runs = [], saves = [];
  let active = 0, peak = 0;
  const make = kind => async ({ onExit, recovery }) => {
    peak = Math.max(++active, peak);
    const n = history.length;
    let alive = true;
    const exit = () => {
      if (alive) { alive = false; active--; onExit(1); }
    };
    const port = {
      listen: async p => { await options.listen?.(n); return 'http://127.0.0.1:' + (p || 8765); },
      preferences: () => ({ n }), profile: () => ({ n }), fileNames: () => ['file' + n],
      track: { applied: () => { runs.push(n); return Promise.resolve(n); } },
      resumes: { file: async () => { await options.file?.(n); return n; } },
      saveAttempt: () => saves.push(n), publish() {},
      close: async () => { await options.shutdown?.(n); exit(); },
    };
    history.push({ kind, recovery, exit, port });
    return port;
  };
  const changesAt = new Map();
  const manager = backendSupervisor({
    mode: options.mode ?? 'utility', local: make('local'), utility: make('utility'),
    onState: state => { changes.push(state); changesAt.get(state)?.resolve(); },
  });
  return { manager, changes, history, runs, saves, get active() { return active; }, get peak() { return peak; },
    when(state) {
      const gate = Promise.withResolvers();
      changesAt.set(state, gate);
      return gate.promise;
    } };
}

test('crash rotates one owner at a time, keeps the origin and never replays an application', async () => {
  const next = Promise.withResolvers();
  const w = world({ listen: n => n === 1 ? next.promise : undefined });
  const client = await w.manager.open(0);
  const record = client.track.applied;
  assert.equal(client.origin, 'http://127.0.0.1:8765');
  await record({});
  const ready = w.when('recovered');
  w.history[0].exit();
  await assert.rejects(record({}), /offline/);
  assert.deepEqual(client.profile(), {});
  next.resolve();
  await ready;
  assert.deepEqual(w.runs, [0]);
  assert.equal(await record({}), 1);
  assert.deepEqual(client.profile(), { n: 1 });
  assert.deepEqual(w.history.map(h => [h.kind, h.recovery]), [['utility', false], ['utility', true]]);
  assert.equal(w.peak, 1);
  const fallback = w.when('fallback');
  w.history[1].exit();
  await fallback;
  assert.equal(w.history[2].kind, 'local');
  assert.equal(w.peak, 1);
  await w.manager.close();
  assert.equal(w.active, 0);
  assert.deepEqual(w.changes, ['offline', 'recovered', 'offline', 'fallback']);
});

test('a stale file result cannot cross generations, close during restart never revives an owner', async () => {
  const next = Promise.withResolvers(), attachment = Promise.withResolvers();
  const w = world({ file: () => attachment.promise, listen: n => n === 1 ? next.promise : undefined });
  const client = await w.manager.open(4318);
  const pending = client.resumes.file('cv');
  w.history[0].exit();
  attachment.resolve();
  await assert.rejects(pending, /offline/);
  const close = w.manager.close();
  assert.equal(close, w.manager.close());
  next.resolve();
  await close;
  assert.equal(w.active, 0);
  assert.deepEqual(w.changes, ['offline']);
  await assert.rejects(client.track.applied({}), /offline/);
});

test('occupied port is fatal and does not start a second writer', async () => {
  const w = world({ listen: () => { throw Object.assign(new Error('occupied'), { code: 'EADDRINUSE' }); } });
  await assert.rejects(w.manager.open(4318), /occupied/);
  assert.equal(w.history.length, 1);
  assert.equal(w.active, 0);
});

test('a utility that exits as listen succeeds falls back before startup hands over the client', async () => {
  const w = world({ listen(n) { if (n === 0) w.history[n].exit(); } });
  const client = await w.manager.open(4318);
  assert.equal(client.mode(), 'local');
  assert.equal(client.origin, 'http://127.0.0.1:4318');
  assert.deepEqual(w.changes, ['fallback']);
  assert.equal(w.peak, 1);
  await client.close();
  assert.equal(w.active, 0);
});

test('startup fallback waits for confirmed shutdown and can be forced local', async () => {
  const gate = Promise.withResolvers();
  const w = world({ listen(n) { if (!n) throw Object.assign(new Error('lost channel'), { code: 'BACKEND_OFFLINE' }); },
    shutdown: n => n === 0 ? gate.promise : undefined });
  const startup = w.manager.open(4318);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(w.history.length, 1);
  gate.resolve();
  const client = await startup;
  assert.equal(client.mode(), 'local');
  assert.equal(w.peak, 1);
  await client.close();
  const local = world({ mode: 'local' });
  await local.manager.open(4318);
  assert.equal(local.history[0].kind, 'local');
  await local.manager.close();
});

test('closing while a utility boots cancels the handshake, without trying the local fallback', async () => {
  let launches = 0;
  const started = Promise.withResolvers();
  const manager = backendSupervisor({ mode: 'utility',
    utility({ signal }) {
      launches++;
      started.resolve();
      return new Promise((_, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        const guard = setTimeout(() => reject(new Error('uncancelled handshake')), 500);
        signal?.addEventListener('abort', () => clearTimeout(guard), { once: true });
      });
    },
    local() { assert.fail('no fallback while shutting down'); },
  });
  const opening = manager.open(0);
  await started.promise;
  const closing = manager.close();
  await assert.rejects(opening, { name: 'AbortError' });
  await closing;
  assert.equal(launches, 1);
});

test('a startup failure to open the database must not be retried in another mode', async () => {
  const w = world({ listen() { throw Object.assign(new Error('database unavailable'), { code: 'ERR_SQLITE_ERROR' }); } });
  await assert.rejects(w.manager.open(0), /database unavailable/);
  assert.equal(w.history.length, 1);
  assert.equal(w.active, 0);
});
