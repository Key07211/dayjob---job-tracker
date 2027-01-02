import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { startBackend } from '../desktop/backend-host.cjs';
import { channel } from '../desktop/backend-channel.cjs';

async function launch(t, overrides = {}) {
  const exit = [], sent = [], release = [];
  let remote;
  const child = new EventEmitter();
  child.kill = () => queueMicrotask(() => child.emit('exit', 0));
  const fork = (_, [epoch]) => {
    remote = channel(epoch, msg => queueMicrotask(() => child.emit('message', structuredClone(msg))), {
      boot: () => ({ version: 0, preferences: { language: 'en' }, names: [], profile: {} }),
      view: data => sent.push(data),
      current: () => true,
      shutdown: () => {},
      ...overrides.service,
    });
    child.postMessage = msg => queueMicrotask(() => remote.receive(structuredClone(msg)));
    return child;
  };
  const desktop = {
    onSettings() {},
    mailbox: overrides.mailbox,
    keepAwake: () => () => release.push(1),
    browser: { space: () => ({ free: 10 }), view: () => ({ width: 800 }),
      runAddress: () => 'https://example.invalid/job?session=test#secret',
      run: async () => ({ ok: true }), ...overrides.browser },
  };
  const client = await startBackend({ desktop, fork, config: {}, onExit: code => exit.push(code) });
  t.after(async () => { await client.close(); remote.dispose(); });
  return { client, remote, sent, child, exit, release };
}

test('boot allows a database upgrade to take up to 180 seconds', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  const started = Promise.withResolvers(), upgrade = Promise.withResolvers();
  const opening = launch(t, { service: { boot() { started.resolve(); return upgrade.promise; } } });
  await started.promise;
  t.mock.timers.tick(179999);
  upgrade.resolve({ version: 1 });
  const { client } = await opening;
  assert.equal(client.fileVersion(), 1);
});

test('ordinary broadcasts coalesce; a run address never shares a query or fragment', async t => {
  const { client, sent } = await launch(t);
  for (let i = 0; i < 500; i++) client.publish();
  client.publish('one');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sent.length, 2);
  assert.equal(sent[1].address, 'https://example.invalid/job');
});

test('a window disappearing during publication cannot turn a recorded submission into an error', async t => {
  const { remote } = await launch(t, { browser: {
    run: async () => ({ recorded: true }),
    view() { throw new Error('Window already closed'); },
  } });
  const response = await remote.call('run', { key: 'k', context: {}, action: 'click', version: 0 });
  assert.equal(response.recorded, true);
});

test('an unexpected exit releases power blockers and drops stale approval handles exactly once', async t => {
  const { client, remote, child, exit, release } = await launch(t);
  await remote.call('awake', { key: 'request', on: true });
  await remote.call('awake', { key: 'request', on: true });
  child.emit('exit', 1);
  await client.close();
  assert.deepEqual(release, [1]);
  assert.deepEqual(exit, [1]);
  await assert.rejects(client.resumes.pick({}), /disconnected/);
});

test('file lookup that races a replacement must not return stale bytes', async t => {
  const gate = Promise.withResolvers();
  const { client, remote } = await launch(t, { service: { resumeFile: () => gate.promise } });
  const read = client.resumes.file('sample');
  await remote.call('state', { version: 1, preferences: { language: 'en' }, names: ['new.txt'] });
  gate.resolve({ id: 'sample', data: new Uint8Array([1,2]) });
  await assert.rejects(read, /changed/);
  assert.deepEqual(client.fileNames(), ['new.txt']);
});

test('a user message during approval revokes it before the page can send', async t => {
  const gate = Promise.withResolvers(), started = Promise.withResolvers();
  const { remote } = await launch(t, {
    browser: { run: async (_, __, context) => { await context.current(); return 'sent'; } },
    service: { current: () => { started.resolve(); return gate.promise; } },
  });
  const work = remote.call('run', { key: 'k', context: {}, action: 'click', version: 0 });
  await started.promise;
  await remote.call('wrote', 'k');
  gate.resolve(true);
  await assert.rejects(work, /changed/);
});

test('the backend may request a constrained read and cancel it, but not manage a mailbox or export credentials', async t => {
  const received = Promise.withResolvers(),
    cancelled = Promise.withResolvers();
  const { remote, client } = await launch(t, {
    mailbox(input, { signal }) {
      assert.equal(input.type, 'code');
      received.resolve();
      signal.addEventListener('abort', () => cancelled.resolve(), { once: true });
      return cancelled.promise;
    },
  });
  assert.equal(client.mailbox, undefined);
  await assert.rejects(remote.call('mailbox', { type: 'connect', source: 'gmail' }), /Invalid mailbox request/);
  const stop = new AbortController();
  const result = remote.call('mailbox', { type: 'code', site: 'jobs.example.com' }, { signal: stop.signal });
  await received.promise;
  stop.abort();
  await assert.rejects(result);
  await cancelled.promise;
});

test('a scoped reply reaches just the waiting browser card over the backend bridge', async t => {
  const ready = Promise.withResolvers(), done = Promise.withResolvers();
  let seen;
  const { remote } = await launch(t, {
    browser: { run: async (_, __, context) => {
      context.heed(reply => { seen=reply; done.resolve(); });
      ready.resolve();
      await done.promise;
      return seen;
    } },
  });
  const work = remote.call('run', {key:'k',context:{},action:'click',version:0});
  await ready.promise;
  await remote.call('wrote', {key:'k',reply:'approve'});
  done.resolve();
  assert.equal(await work,'approve');
});
