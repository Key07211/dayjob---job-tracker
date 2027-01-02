import test from 'node:test';
import assert from 'node:assert/strict';
import { cliLike, start } from './assistant-stand-ins.mjs';
import { createCliEngine } from '../server/assistant/engine-cli.mjs';
import { createAgentEngine } from '../server/assistant/engine-agent.mjs';
import { AssistantError } from '../server/assistant/prompt.mjs';
import { PLANNER_IDS } from '../server/jobs/scoring/models.mjs';

async function setup(t, loggedIn = true) {
  const cli = cliLike();
  const auth = { loggedIn, mark: 'unchanged' };
  const h = await start({ cli, engine: cli.id, claudeAuth: { status: async () => auth } });
  t.after(() => h.app.close());
  const signIn = h.app.claudeSignIn.state;
  // Use the production status check and the shared app state. Only the
  // executable, auth response and actual conversation are stand-ins.
  cli.status = createCliEngine({ getSettings: () => h.app.repo.getSettings(), signIn,
    detect: async () => ({ available: true, command: 'stand-in' }) }).status;
  await signIn.check({ refresh: true });
  const fail = () => signIn.failed({ by: 'assistant', user: false });
  fail();
  return { ...h, auth, signIn, fail };
}

test('an unchanged login mark leaves display signed out but allows the user to try and clears on success', async t => {
  const { call, open, cli, signIn } = await setup(t);
  const view = (await call('/api/assistant')).body;
  assert.equal(view.engines[cli.id].reason, 'signed-out');
  assert.equal(signIn.view().userTriedAt, null);
  const reply = await open('Hello').ended;
  assert.equal(reply.status, 200);
  assert.equal(reply.events.at(-1).conversation.turns.at(-1).error, null);
  assert.equal(cli.texts.length, 1);
  assert.equal(signIn.signedOut, false);
});

test('a definite logout refuses a user message and triggers the sign-in popup again', async t => {
  const { open, cli, signIn, auth } = await setup(t, false);
  assert.equal(signIn.view().userTriedAt, null);
  const denied = await open('Hello').ended;
  assert.equal(denied.status, 409);
  assert.equal(denied.body.reason, 'signed-out');
  assert.ok(signIn.view().userTriedAt);
  assert.equal(cli.texts.length, 0);
  auth.loggedIn = true;
  await signIn.check({ refresh: true });
  assert.equal((await open('Retry').ended).status, 200);
  assert.equal(cli.texts.length, 1);
});

test('a refused scheduled task does not extend the thirty-minute retry window', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 30) });
  const { app, cli, signIn } = await setup(t);
  const run = trigger => app.assistant.startTask({ schedule: { id: 'example', options: { task: 'Check' } }, trigger });
  t.mock.timers.tick(30 * 60000 - 1);
  const denied = await run('schedule');
  assert.equal(denied.state, 'failed');
  assert.equal(app.assistant.conversations.get(denied.conversationId).turns.at(-1).reason, 'signed-out');
  assert.equal(cli.texts.length, 0);
  assert.equal(signIn.view().userTriedAt, null);
  t.mock.timers.tick(1);
  assert.equal((await run('schedule')).state, 'done');
  assert.equal(cli.texts.length, 1);
  assert.equal(signIn.signedOut, false);
  signIn.failed({ by: 'assistant' });
  assert.equal((await run('manual')).state, 'done');
  assert.equal(cli.texts.length, 2);
});

test('a real failed retry restarts the background delay and records the user attempt', async t => {
  const { open, cli, signIn } = await setup(t);
  cli.send = async () => { throw new AssistantError('signed-out', 'Signed out'); };
  const result = await open('Try').ended;
  assert.equal(result.status, 200);
  assert.equal(result.events.at(-1).conversation.turns.at(-1).errorCode, 'signed-out');
  assert.ok(signIn.view().userTriedAt);
  assert.equal(signIn.mayTry({ user: false }), false);
});

test('application launch and both resume routes keep the user retry permission through the queue', async t => {
  const { add, app, call, cli, fail, until, signIn } = await setup(t);
  const job = add('101');
  const post = (path, body = {}) => call('/api/assistant/' + path, { method: 'POST', body });
  const first = await post('applications', { postingId: job.id });
  assert.equal(first.status, 201);
  const id = first.body.run.id;
  const complete = () => until(() => app.assistant.conversations.get(id).run.state === 'done');
  await complete();
  assert.equal(cli.texts.length, 1);
  assert.equal(signIn.signedOut, false);
  for (const path of ['runs/' + id + '/resume', 'runs/resume']) {
    fail();
    assert.equal((await post(path)).status, 200);
    await complete();
    assert.equal(signIn.signedOut, false);
  }
  assert.equal(cli.texts.length, 3);
});

test('manual compact retries through an inconclusive sign-in and reports a definite refusal', async t => {
  const { open, listen, cli, fail, signIn, auth } = await setup(t);
  signIn.answered();
  const id = (await open('Hello').ended).events.at(-1).conversation.id;
  const compact = async () => (await listen('/api/assistant/conversations/' + id + '/compact', {}).ended).events.at(-1);
  let calls = 0;
  cli.send = async ({ onText }) => { calls++; onText('<summary>Done</summary>'); return { rounds: 1 }; };
  auth.loggedIn = false;
  await signIn.check({ refresh: true });
  assert.equal((await compact()).failure.code, 'signed-out');
  assert.ok(signIn.view().userTriedAt);
  assert.equal(calls, 0);
  auth.loggedIn = true;
  await signIn.check({ refresh: true });
  fail();
  assert.equal((await compact()).failure, undefined);
  assert.equal(calls, 1);
  assert.equal(signIn.signedOut, false);
});

for (const id of PLANNER_IDS) {
  test(id + ' refreshes cached sign-out for a user message and only sends after a positive check', async t => {
    const checks = [];
    let ready = false;
    const agent = { async status(_signal, refresh) {
      checks.push(Boolean(refresh));
      return refresh && ready ? { available: true } : { available: false, signedOut: true, reason: 'signed-out' };
    } };
    const engine = id === 'codex-cli' ? { ...cliLike(), id, status: refresh => agent.status(undefined, refresh) } : createAgentEngine({ id, agent });
    const fake = cliLike();
    engine.send = fake.send;
    const { app, open, call } = await start({ engine: id, extraEngines: { [id]: engine } });
    t.after(() => app.close());
    await call('/api/assistant');
    assert.deepEqual(checks, [false]);
    const refused = await open('Try').ended;
    assert.equal(refused.status, 409);
    assert.equal(refused.body.reason, 'signed-out');
    assert.deepEqual(checks, [false, false, true]);
    assert.equal(fake.texts.length, 0);
    ready = true;
    assert.equal((await open('Try again').ended).status, 200);
    assert.deepEqual(checks.slice(-2), [false, true]);
    assert.equal(fake.texts.length, 1);
  });
}
