import test from 'node:test';
import assert from 'node:assert/strict';
import { aborted, delay, fakeBrowser, start } from './assistant-stand-ins.mjs';
import { standIn } from './codex-stand-in.mjs';
import { CODEX_MODELS } from '../server/jobs/scoring/models.mjs';
import { HELPER_TOOLS } from '../server/assistant/helper.mjs';

const usage = { usage: { inputTokens: 100, cachedInputTokens: 60, outputTokens: 10, totalTokens: 110 } };
const click = { tool: 'browser_click', input: { ref: 'e1' } };
const fill = { tool: 'browser_type', input: { ref: 'e2', text: 'Boston' } };
const read = { tool: 'browser_read' };
const last = reply => reply.events.at(-1).conversation.turns.at(-1);
async function appWith(t, turns, browser = fakeBrowser(), settings = {}, flags) {
  let app;
  const h = standIn(t, { turns, flags, mcpUrl: () => app.url + '/api/assistant/mcp' });
  app = await start({ browser, engine: h.engine.id, settings, extraEngines: { [h.engine.id]: h.engine } });
  t.after(() => app.app.close());
  return { ...app, ...h };
}

test('real HTTP tools return pictures and errors, run once, and keep the chat on a single thread', async t => {
  const image = 'cGljdHVyZQ==';
  const h = await appWith(t, [[{ tool: 'browser_look' }, usage, click, usage, 'Done.'], ['Again.']],
    fakeBrowser({ look: { image, width: 50, height: 30 }, click() { throw Error('button missing'); } }));
  const reply = await h.open('Look and click').ended;
  assert.equal(last(reply).text, 'Done.');
  assert.equal(last(reply).usage.inputTokens, 80);
  // Codex reports a request after the tools it asked for: each tool belongs to the report that follows it.
  assert.deepEqual(last(reply).steps.map(step => step.tools), [['browser_look'], ['browser_click']]);
  assert.deepEqual(last(reply).tools.map(tool => tool.stepNo), [1, 2]);
  assert.deepEqual(h.browser.calls.map(c => c.action), ['look', 'click']);
  assert.equal(h.browser.calls[1].context.takeover, false);
  assert.equal(h.browser.calls[1].context.by, 'assistant');
  const id = reply.events.at(-1).conversation.id;
  assert.equal(h.app.repo.listSteps(id).length, 2);
  const [picture, error] = h.messages.filter(m => m.tool).map(m => m.response.result);
  assert.deepEqual(picture.content[1], { type: 'image', data: image, mimeType: 'image/jpeg' });
  assert.equal(error.isError, true);
  assert.match(error.content[0].text, /button missing/);
  assert.ok(!JSON.stringify(reply).includes(image));
  assert.equal(last(await h.open('More', id).ended).text, 'Again.');
  assert.equal(h.starts().length, 2);
  assert.equal(h.children.length, 1);
});

test('concurrent application threads use separate tokens for their own postings', async t => {
  const h = await appWith(t, [[usage, read, 'wait'], [usage, read, 'wait']]);
  const jobs = [h.add('one'), h.add('two')];
  const runs = [];
  for (const job of jobs) {
    const reply = await h.call('/api/assistant/applications', { method: 'POST', body: { postingId: job.id } });
    assert.equal(reply.status, 201);
    runs.push(reply.body.run);
  }
  await h.until(() => h.messages.filter(m => m.tool).length === 2);
  assert.equal(h.children.length, 1);
  const tokens = h.starts().slice(1).map(p => p.config.mcp_servers.dayjob_app.http_headers.Authorization.slice(7));
  assert.equal(new Set(tokens).size, 2);
  for (const { id, postingId } of runs) {
    assert.ok(tokens.some(token => h.engine.conversationFor(token) === id));
    assert.equal(h.browser.calls.find(c => c.context.run.key === id).context.run.postingId, postingId);
    await h.stop(id);
  }
});

for (const late of [false, true]) test('an added message is heard once ' + (late ? 'after the turn ends' : 'during the turn'), async t => {
  const h = await appWith(t, [['wait'], ['Answer.']], undefined, {}, late ? ['late'] : []);
  const chat = h.open('Question');
  const id = await h.idOf(chat);
  await h.until(() => h.messages.some(m => m.start));
  assert.equal((await h.tell(id, 'Follow-up')).status, 202);
  if (!late) {
    await h.until(() => chat.events.some(e => e.type === 'heard'));
    h.children[0].send({ threadId: h.messages.find(m => m.start).threadId, actions: ['Answer.'] });
  }
  const reply = await chat.ended;
  assert.equal(reply.events.filter(e => e.type === 'heard').length, 1);
  assert.deepEqual(last(reply).said.map(item => item.text), ['Follow-up']);
  assert.equal(h.prompts().length, late ? 2 : 1);
  if (late) assert.match(h.prompts()[1], /Follow-up/);
});

test('Stop interrupts the active thread during a tool and does not restart', async t => {
  const h = await appWith(t, [[read, 'wait']], fakeBrowser({ read: async (_, context) => { await aborted(context.signal); return {}; } }));
  const chat = h.open('Read');
  const id = await h.idOf(chat);
  await h.until(() => h.browser.calls.length);
  await h.stop(id);
  assert.equal(last(await chat.ended).stopped, true);
  assert.equal(h.prompts().length, 1);
  assert.equal(h.engine.live(id), false);
  assert.equal(h.lines.filter(e => e.method === 'turn/interrupt').length, 1);
});

for (const stage of ['before', 'read', 'fill', 'send', 'twice']) test('one recovery from the current page: ' + stage, async t => {
  const first = { read: [read], fill: [fill], send: [click] }[stage] || [];
  let settled = false;
  const browser = fakeBrowser({
    read: () => ({ text: settled ? 'waiting for receipt' : 'current form' }),
    type: { typed: { name: 'City' } },
    click: async () => {
      if (stage === 'send') {
        h.children[0].kill();
        await delay(70);
        settled = true;
      }
      return { clicked: { name: 'Submit application' }, allowed: 'user' };
    },
  });
  const h = await appWith(t, [['Earlier reply.'], [usage, ...first, 'partial', 'exit'],
    stage === 'twice' ? ['exit'] : [usage, click, 'Resumed.']], browser);
  const previous = await h.open('Previous question').ended;
  const chat = h.open('Continue', previous.events.at(-1).conversation.id);
  const reply = await chat.ended;
  assert.equal(h.children.length, 2);
  assert.equal(h.prompts().length, 3);
  assert.match(h.prompts()[2], /Earlier reply/);
  assert.doesNotMatch(h.prompts()[2], /partial/);
  assert.match(h.prompts()[2], /Continue/);
  if (stage === 'twice') {
    assert.equal(last(reply).errorCode, 'cli-exit');
    assert.equal(last(reply).service, 'codex-cli');
    return;
  }
  assert.equal(last(reply).text, 'Resumed.');
  assert.equal(last(reply).usage.inputTokens, 80);
  assert.equal(last(reply).steps.length, 2);
  assert.equal(browser.calls.filter(c => c.action === 'click').length, 1);
  if (stage === 'send') {
    assert.match(h.prompts()[2], /waiting for receipt/);
    assert.match(h.prompts()[2], /Never submit/);
    assert.equal(h.messages.filter(m => m.tool === 'browser_click').at(-1).response.result.isError, true);
  } else if (stage === 'before') {
    // Nothing was done in this reply, and it is no application: the page is none of its business.
    assert.equal(browser.calls.filter(c => c.action === 'read').length, 0);
    assert.doesNotMatch(h.prompts()[2], /current form/);
  } else {
    assert.match(h.prompts()[2], /current form/);
    assert.equal(browser.calls.filter(c => c.action === 'type').length, stage === 'fill' ? 1 : 0);
  }
});

test('a helper thread has only filling tools and its token expires on completion', async t => {
  const model = CODEX_MODELS.find(m => m.tag === 'fast').id;
  const fields = [{ label: 'City', ref: 'e2', value: 'Boston' }];
  const h = await appWith(t, [[usage, { tool: 'browser_fill_plan', input: { fields } }, 'Finished'], [usage, fill, 'DONE']],
    fakeBrowser({ type: { typed: { name: 'City' } }, values: { fields } }), { helper: 'codex-cli|' + model });
  const reply = await h.open('Fill').ended;
  assert.equal(last(reply).text, 'Finished');
  assert.equal(h.children.length, 1);
  assert.equal(h.starts().length, 3);
  const helper = h.starts().at(-1);
  assert.equal(helper.model, model);
  assert.deepEqual(h.messages.filter(m => m.list).at(-1).list.result.tools.map(tool => tool.name).sort(), [...HELPER_TOOLS].sort());
  assert.deepEqual(h.browser.calls.map(c => c.action), ['type', 'values']);
  assert.equal(h.browser.calls[0].context.helper, true);
  assert.equal(last(reply).steps[1].kind, 'helper');
  const { url, http_headers } = helper.config.mcp_servers.dayjob_app;
  const response = await fetch(url, { method: 'POST', headers: http_headers });
  assert.equal(response.status, 401);
});

for (const [fail, code] of [['unauthorized', 'signed-out'], ['usageLimitExceeded', 'rate-limit']])
  test(code + ' preserves progress without restarting the application', async t => {
    const browser = fakeBrowser({ type: { typed: { name: 'City' } } });
    const closed = [];
    browser.endRun = (id, options) => closed.push(options.close);
    const h = await appWith(t, [[usage, fill, { fail }]], browser);
    const application = await h.call('/api/assistant/applications', { method: 'POST', body: { postingId: h.add('one').id } });
    const id = application.body.run.id;
    await h.until(() => closed.length);
    const view = (await h.call('/api/assistant/conversations/' + id)).body;
    assert.equal(view.turns.at(-1).errorCode, code);
    assert.equal(view.turns.at(-1).service, 'codex-cli');
    assert.deepEqual(closed, [false]);
    assert.equal(h.prompts().length, 1);
    assert.equal(browser.calls.length, 1);
  });
