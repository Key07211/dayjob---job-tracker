import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { QUICK, aborted, delay, endedIn, fakeBrowser, cliLike, forever, say, start, use, wellFormed } from './assistant-stand-ins.mjs';
import { HELPER_SYSTEM } from '../server/assistant/helper.mjs';
import { MAIL_SYSTEM } from '../server/assistant/mail-code.mjs';

const GMAIL = { name: 'claude.ai Gmail', status: 'connected', tools: ['search_threads', 'get_thread'] };

// 停止: the stop button ends a reply within about a second, whatever the reply is doing, and the conversation can be
// written to again at once.

// ---------- S1: whatever the reply is doing, it ends within about a second ----------

test('stopping while the model is still writing ends the reply within a second and keeps what it wrote', async t => {
  const { app, open, idOf, stop } = await start({ respond: async (body, { signal, text }) => { text('Starting'); await aborted(signal); return say('never'); } });
  t.after(() => app.close());
  const chat = open('Tell me about my week');
  const id = await idOf(chat);
  await delay(50);
  const asked = Date.now();
  assert.equal((await stop(id)).status, 200);
  const { events } = await chat.ended;
  assert.ok(endedIn(events, asked) < QUICK, `ended ${endedIn(events, asked)} ms after the stop`);
  const reply = events.at(-1).conversation.turns.at(-1);
  assert.equal(reply.stopped, true);
  assert.equal(reply.text, 'Starting');
});

test('Claude API: stopping while a tool never returns ends the reply within a second, and nothing more is done in the browser', async t => {
  const browser = fakeBrowser({ read: () => forever() });
  const { app, open, idOf, stop, until } = await start({ browser, respond: (body, { index }) => (index === 1 ? use('toolu_1', 'browser_read') : say('Read it.')) });
  t.after(() => app.close());
  const chat = open('Read the page in the browser');
  const id = await idOf(chat);
  await until(() => browser.calls.length === 1, 'the tool starting');
  const asked = Date.now();
  await stop(id);
  await Promise.race([chat.ended, delay(3000)]);
  const end = chat.events.find(event => event.type === 'end');
  assert.ok(end, 'the reply ended');
  assert.ok(end.heardAt - asked < QUICK, `ended ${end.heardAt - asked} ms after the stop`);
  assert.equal(end.conversation.turns.at(-1).stopped, true);
  await delay(200);
  assert.equal(browser.calls.length, 1, 'no browser action after the stop');
});

test('Claude Code: a tool call that came over MCP is given up on at the stop', async t => {
  const browser = fakeBrowser({ read: () => forever() });
  const cli = cliLike();
  const { app, open, idOf, stop, until } = await start({ browser, cli, engine: 'claude-cli' });
  t.after(() => app.close());
  const chat = open('tool:browser_read {}');
  const id = await idOf(chat);
  await until(() => cli.calls.length === 1 && browser.calls.length === 1, 'the tool starting');
  const asked = Date.now();
  await stop(id);
  const settled = await Promise.race([cli.calls[0].settled, delay(3000).then(() => null)]);
  assert.ok(settled, 'the tool call came back');
  assert.ok(settled.at - asked < QUICK, `came back ${settled.at - asked} ms after the stop`);
  assert.equal(settled.outcome.ok, false);
  assert.match(settled.outcome.content, /stopped/i);
  await chat.ended;
});

test('stopping a compaction ends it within a second', async t => {
  const cli = cliLike();
  const { app, open, listen, idOf, stop } = await start({ cli, engine: 'claude-cli' });
  t.after(() => app.close());
  const first = open('hello');
  const id = await idOf(first);
  await first.ended;
  cli.send = async ({ signal, onRound }) => { onRound(); await aborted(signal); throw signal.reason || new Error('Stopped.'); };
  const compacting = listen(`/api/assistant/conversations/${id}/compact`, {});
  await delay(100);
  const asked = Date.now();
  await stop(id);
  const { events } = await compacting.ended;
  assert.ok(endedIn(events, asked) < QUICK, `ended ${endedIn(events, asked)} ms after the stop`);
});

// ---------- S3, S8: the next message goes through at once, and what the model is sent is whole ----------

test('a message sent right after a stop is answered, and every tool_use the model is sent has its result', async t => {
  const browser = fakeBrowser({ read: () => forever() });
  const { app, open, idOf, stop, until, claude } = await start({ browser,
    respond: (body, { index }) => (index === 1 ? use('toolu_1', 'browser_read') : say('Here again.')) });
  t.after(() => app.close());
  const chat = open('Read the page in the browser');
  const id = await idOf(chat);
  await until(() => browser.calls.length === 1, 'the tool starting');
  await stop(id);
  await until(() => chat.events.some(event => event.type === 'end'), 'the reply ending');
  const next = open('And now?', id);
  const { status, events } = await next.ended;
  assert.equal(status, 200);
  assert.equal(events.at(-1).conversation.turns.at(-1).text, 'Here again.');
  for (const body of claude.requests) wellFormed(body);
  assert.match(JSON.stringify(claude.requests.at(-1).messages), /stopped your previous reply/);
});

// ---------- S9: stopping twice, an idle conversation, a kept one that is not open ----------

test('stopping twice, stopping an idle conversation and stopping a kept one that is not loaded all answer 200', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-stop-'));
  const cli = cliLike();
  let first = await start({ cli, engine: 'claude-cli', dataDir });
  const chat = first.open('wait');
  const id = await first.idOf(chat);
  assert.equal((await first.stop(id)).status, 200);
  assert.equal((await first.stop(id)).status, 200);
  await chat.ended;
  assert.equal((await first.stop(id)).status, 200, 'idle');
  assert.equal((await first.call(`/api/assistant/conversations/${id}/keep`, { method: 'POST', body: { keep: true } })).status, 200);
  await first.app.close();
  const again = await start({ cli: cliLike(), engine: 'claude-cli', dataDir });
  t.after(async () => { try { await again.app.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } });
  first = null;
  assert.equal((await again.stop(id)).status, 200, 'a kept conversation that is only in the database');
  assert.equal((await again.stop('no-such-conversation')).status, 404);
});

// ---------- S1 for applications and the status check ----------

test('an application at work stops within a second, and one still waiting never starts', async t => {
  const browser = fakeBrowser({ open: () => forever() });
  const { app, call, add, stop, until } = await start({ browser, respond: (body, { index }) => (index === 1 ? use('toolu_1', 'open_application', { id: body.messages[0].content.match(/posting (\S+) \(/)?.[1] }) : say('Done.')) });
  t.after(() => app.close());
  await call('/api/assistant/settings', { method: 'PATCH', body: { parallel: 1 } });
  const one = add('one');
  const two = add('two');
  const first = (await call('/api/assistant/applications', { method: 'POST', body: { postingId: one.id } })).body.run;
  const second = (await call('/api/assistant/applications', { method: 'POST', body: { postingId: two.id } })).body.run;
  assert.equal(second.state, 'queued');
  await until(() => browser.calls.length === 1, 'the application opening its page');
  const runs = async () => (await call('/api/assistant/runs')).body.runs;
  assert.equal((await stop(second.id)).status, 200);
  assert.equal((await runs()).find(run => run.id === second.id).outcome, 'stopped');
  const asked = Date.now();
  await stop(first.id);
  await until(async () => (await runs()).find(run => run.id === first.id).state === 'done', 'the application ending', QUICK);
  assert.ok(Date.now() - asked < QUICK);
  assert.equal((await runs()).find(run => run.id === first.id).outcome, 'stopped');
  assert.equal(browser.calls.length, 1, 'the one that waited never started');
});

// ---------- S1, S2: the form-filling helper, and a code read from the mail ----------

test('stopping while the helper fills in a form ends the reply, and the helper does nothing more to the page', async t => {
  const browser = fakeBrowser({ type: () => forever() });
  const plan = { fields: [{ label: 'Full name', ref: 'e1', value: 'Ann Lee' }, { label: 'City', ref: 'e2', value: 'Oakland' }] };
  const { app, open, idOf, stop, until } = await start({ browser, settings: { helper: 'claude-haiku-5-5' },
    respond: (body, { index }) => (body.system === HELPER_SYSTEM ? use(`toolu_h${index}`, 'browser_type', { ref: 'e1', text: 'Ann Lee' })
      : index === 1 ? use('toolu_1', 'browser_fill_plan', plan) : say('Filled.')) });
  t.after(() => app.close());
  const chat = open('Fill in the application form');
  const id = await idOf(chat);
  await until(() => browser.calls.some(call => call.action === 'type'), 'the helper typing');
  const asked = Date.now();
  await stop(id);
  await Promise.race([chat.ended, delay(3000)]);
  const end = chat.events.find(event => event.type === 'end');
  assert.ok(end && end.heardAt - asked < QUICK, 'the reply ended within a second');
  await delay(300);
  assert.equal(browser.calls.filter(call => call.stopped).length, 0, 'nothing was asked of the browser after the stop');
  assert.equal(browser.calls.length, 1);
});

test('stopping while Dayjob reads a code from the mail ends the reply within a second', async t => {
  const browser = fakeBrowser({ codebox: { status: 'field', site: 'careers.example.com', boxes: 6, length: 6 } });
  const cli = cliLike({ servers: [GMAIL], mailSystem: MAIL_SYSTEM });
  const { app, open, idOf, stop } = await start({ browser, cli, settings: { mailCodes: true },
    respond: (body, { index }) => (index === 1 ? use('toolu_1', 'browser_mail_code') : say('Done.')) });
  t.after(() => app.close());
  const chat = open('Get the code from my mail');
  const id = await idOf(chat);
  await delay(150);
  const asked = Date.now();
  await stop(id);
  await Promise.race([chat.ended, delay(3000)]);
  const end = chat.events.find(event => event.type === 'end');
  assert.ok(end && end.heardAt - asked < QUICK, 'the reply ended within a second');
  assert.deepEqual(browser.calls.map(call => call.action), ['codebox'], 'no code was typed');
});
