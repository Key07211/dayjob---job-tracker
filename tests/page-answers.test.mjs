// 页面不应答 (page-answers): a page that does not answer cannot hold the Dayjob browser. Every call into a page has a
// time (browser.cjs answered), every action has its turn's time (turns.cjs), and a schedule's run that meets a
// browser that did not answer three times in a row stops (batch.mjs). No model, site or Electron here: the turn is
// plain Node, the engine and the browser are stand-ins, and what lives in the desktop browser is read from its
// source here and driven in the smoke test (lists: hang*).
process.env.TZ = 'America/Los_Angeles';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { BATCH_DEFAULTS, BATCH_LIMITS } from '../server/jobs/schedule-rules.mjs';
import { message } from '../server/messages.mjs';
import { resultText } from '../src/dayjob/schedule-text.js';
import { fakeBrowser } from './assistant-stand-ins.mjs';

const require = createRequire(import.meta.url);
const { createTurns, LateError } = require('../desktop/turns.cjs');
const source = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));

// ---------- the turn (turns.cjs) ----------
test('an action past its turn\'s time is late: the caller is told at once, the next one gets the turn, and the late one cannot take it again', async () => {
  const turns = createTurns();
  const first = await turns.hold({ allowed: 80 });
  let finished = false;
  const never = new Promise(() => {});
  const raced = first.race(() => never.then(() => { finished = true; }));
  // Another action waits for the turn meanwhile.
  let secondAt = 0;
  const second = turns.hold({ allowed: 1000 }).then(hold => { secondAt = Date.now(); return hold; });
  const at = Date.now();
  assert.equal(await raced, 'late');
  assert.ok(Date.now() - at < 400, 'told within its time');
  assert.equal(first.late.aborted, true);
  assert.equal(finished, false);
  first.release();
  const next = await second;
  assert.ok(secondAt > 0);
  // The late one wants the turn back (as after a question to the user): refused, and the turn stays with the next.
  await assert.rejects(first.away(pause(5)), error => error instanceof LateError && error.status === 504 && error.silent === true);
  assert.equal(await next.race(() => Promise.resolve('done')), 'done');
  next.release();
});

test('the time given back while waiting for the user does not count; the wait for the turn does not either', async () => {
  const turns = createTurns();
  const holder = await turns.hold({ allowed: 1000 });
  // Waiting 150 ms for the turn, behind the holder.
  const waiting = turns.hold({ allowed: 120 });
  await pause(150);
  holder.release();
  const hold = await waiting;
  assert.ok(hold.spent() < 60, `the wait for the turn is not its own (${hold.spent()} ms)`);
  const away = [];
  const result = await hold.race(async () => {
    await pause(40);
    // 300 ms with the user: far past the 120 ms allowed, and not counted.
    await hold.away(pause(300));
    await pause(40);
    return 'answered';
  });
  assert.equal(result, 'answered');
  assert.equal(hold.late.aborted, false);
  hold.release();
  // onAway says when it gives the turn back and takes it again; another action may act in between.
  const turns2 = createTurns();
  const one = await turns2.hold({ allowed: 1000, onAway: value => away.push(value) });
  let between = false;
  const gave = one.away(pause(60));
  const other = await turns2.hold({ allowed: 1000 });
  between = true;
  other.release();
  await gave;
  assert.deepEqual(away, [true, false]);
  assert.equal(between, true);
  one.release();
});

test('an action already past its time when its work would start is not started; giving the turn back twice gives it once', async () => {
  const turns = createTurns();
  const hold = await turns.hold({ allowed: 30 });
  await pause(60); // a look at the page before the work, which counts
  let started = false;
  assert.equal(await hold.race(() => { started = true; return Promise.resolve(1); }), 'late');
  assert.equal(started, false);
  hold.release();
  hold.release();
  // Released once: the next two take it one after the other, not together.
  const a = await turns.hold({ allowed: 1000 });
  let bGot = false;
  const b = turns.hold({ allowed: 1000 }).then(value => { bGot = true; return value; });
  await pause(20);
  assert.equal(bGot, false);
  a.release();
  (await b).release();
});

// ---------- the browser's source (desktop/browser.cjs) ----------
test('every call into a page goes through answered(), and the turn\'s limits are the plan\'s', () => {
  const browser = source('desktop/browser.cjs');
  const calls = browser.split('\n').filter(line => /\.(executeJavaScript|executeJavaScriptInIsolatedWorld|capturePage)\(/.test(line) && !/^\s*\/\//.test(line));
  assert.ok(calls.length >= 10, calls.length);
  for (const line of calls) assert.match(line, /answered\(/, line.trim());
  assert.match(browser, /const PAGE_MS = 20 \* 1000;/);
  assert.match(browser, /const LOAD_MS = 30 \* 1000;/);
  assert.match(browser, /const TURN_MS = 2 \* 60 \* 1000;/);
  // The late action is refused before anything it would still do to a page; the stop is refused as before.
  assert.match(browser, /const halt = \(\) => \{\s+const store = acting\.getStore\(\);\s+if \(store\?\.late\?\.aborted\) failSilent/);
  assert.match(browser, /hold\.race\(\(\) => own\(\(\) => acting\.run\(call/);
  // A view with no address is no page; one still loading past its allowance is stopped.
  assert.match(browser, /if \(!contents\.getURL\(\)\) failSilent\('the tab has no page yet\.'\);/);
  assert.match(browser, /contents\.stop\(\);/);
  // Closing a tab tells the calls waiting on it.
  assert.match(browser, /for \(const gone of tab\.waiters \|\| \[\]\) gone\(\);/);
  // stuck: set when a page did not answer or Chromium says the page is unresponsive, cleared when it answers.
  assert.match(browser, /contents\.on\('unresponsive'/);
  assert.match(browser, /\.\.\.\(tab\.stuck \? \{ stuck: true \} : \{\}\)/);
  // A late action does not wait for the page on its way out.
  assert.match(browser, /if \(!hold\.late\.aborted\) await shown;/);
  // No helper of browser.cjs shadows google-way's (see run-records).
  assert.doesNotMatch(browser, /const placeOf\b/);
});

test('the tab strip marks a tab whose page did not answer', () => {
  const view = source('src/dayjob/BrowserView.jsx');
  assert.match(view, /tab\.stuck \? ' stuck' : ''/);
  assert.match(view, /<Hourglass size=\{13\} className="tab-stuck"/);
});

// ---------- the batch (batch.mjs) and the notification ----------
const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
function standIn(id) {
  const engine = {
    id, apply: null,
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send({ text, callTool, onRound, onText, onStep = () => {}, signal }) {
      const said = text.split(/<\/earlier_conversation>|<\/dayjob_note>/).at(-1).trim();
      onRound();
      onStep({ usage: USAGE, model: 'claude-opus-5-5' });
      const use = async (name, input = {}) => { const outcome = await callTool(name, input); return { ok: outcome.ok, value: JSON.parse(outcome.content) }; };
      const job = /^(?:申请这个岗位|Apply to this job)：?:? ?(.*)$/.exec(said)?.[1];
      if (job && engine.apply) await engine.apply(job, { use });
      else onText(`Echo: ${said}`);
      if (signal?.aborted) throw signal.reason || new Error('Stopped.');
      return { usage: USAGE, model: 'claude-opus-5-5', rounds: 1 };
    },
  };
  return engine;
}
async function start(t, browser) {
  const engine = standIn('claude-cli');
  const notes = [];
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), log: () => {},
    notify: note => notes.push(note), detectJobspy: async () => ({ available: false }),
    fetch: async () => new Response('<h1>Data Analyst</h1>', { status: 200, headers: { 'content-type': 'text/html' } }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('No scoring in these tests.'); } } },
    assistantEngines: { 'claude-cli': engine, 'anthropic-api': standIn('anthropic-api') }, browser });
  t.after(() => app.close());
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const headers = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const call = async (pathname, { method = 'GET', body } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: method === 'GET' ? {} : headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  await call('/api/assistant/settings', { method: 'PATCH', body: { engine: 'claude-cli', helper: 'off', parallel: 1 } });
  const add = key => {
    const item = app.repo.upsertPosting(posting({ site: 'linkedin', externalId: key, title: `Data Analyst ${key}`, company: `Company ${key}`, jobUrl: `https://board.example.test/jobs/${key}`, description: 'SQL.' }));
    app.repo.setPostingStatus(item.id, 'saved');
    return app.repo.getPosting(item.id);
  };
  return { app, engine, call, add, notes };
}
const silentRead = () => { throw Object.assign(new Error('The page does not answer: no answer in 20 seconds.'), { status: 504, silent: true }); };
const batchBody = (options = {}) => ({ kind: 'apply_batch', name: 'Apply every morning', rule: { kind: 'daily', time: '09:00' }, options: { ...BATCH_DEFAULTS, scope: ['saved'], ...options }, confirm: true });

test('a user\'s application whose last step met a page that did not answer says so in Dayjob\'s words, whatever the model said', async t => {
  const { app, engine, call, add } = await start(t, fakeBrowser({ read: silentRead }));
  const job = add('one');
  engine.apply = async (_name, { use }) => {
    await use('open_application', { id: job.id });
    const read = await use('browser_read');
    assert.equal(read.ok, false);
    assert.match(read.value.error, /^The page does not answer/);
    // The model's own words are not the reason.
    await use('report_application', { outcome: 'failed', reason: 'The site is broken, I think.' });
  };
  const started = await call('/api/assistant/applications', { method: 'POST', body: { postingId: job.id } });
  const id = started.body.run.id;
  for (let tries = 0; tries < 150 && app.assistant.conversations.get(id).run.state !== 'done'; tries += 1) await pause(20);
  const { run } = app.assistant.conversations.get(id);
  assert.equal(run.outcome, 'failed');
  assert.equal(run.reason, 'The Dayjob browser did not answer: a page held it past its time.');
  assert.equal(run.silent, true);
  // A refusal by the page (not silent) keeps the model's report.
  const browser = fakeBrowser({ read: () => { throw Object.assign(new Error('No such field.'), { status: 409 }); } });
  const other = await start(t, browser);
  const job2 = other.add('two');
  other.engine.apply = async (_name, { use }) => {
    await use('open_application', { id: job2.id });
    await use('browser_read');
    await use('report_application', { outcome: 'failed', reason: 'The form has no email field.' });
  };
  const id2 = (await other.call('/api/assistant/applications', { method: 'POST', body: { postingId: job2.id } })).body.run.id;
  for (let tries = 0; tries < 150 && other.app.assistant.conversations.get(id2).run.state !== 'done'; tries += 1) await pause(20);
  const run2 = other.app.assistant.conversations.get(id2).run;
  assert.equal(run2.silent, false);
  assert.match(run2.reason, /no email field/);
});

test('a look at the tabs after the page did not answer does not hide it: the last call for a page counts', async t => {
  const { app, engine, call, add } = await start(t, fakeBrowser({ read: silentRead }));
  const job = add('tabs');
  engine.apply = async (_name, { use }) => {
    await use('open_application', { id: job.id });
    await use('browser_read');
    await use('browser_tabs');
    await use('report_application', { outcome: 'failed', reason: 'Stuck.' });
  };
  const id = (await call('/api/assistant/applications', { method: 'POST', body: { postingId: job.id } })).body.run.id;
  for (let tries = 0; tries < 150 && app.assistant.conversations.get(id).run.state !== 'done'; tries += 1) await pause(20);
  const { run } = app.assistant.conversations.get(id);
  assert.equal(run.silent, true);
  assert.equal(run.reason, 'The Dayjob browser did not answer: a page held it past its time.');
});

test('a navigation the site has not answered yet is never stopped, and Dayjob\'s own looks stop nothing', () => {
  const BROWSER = source('desktop/browser.cjs');
  const body = BROWSER.slice(BROWSER.indexOf('  async function answered('), BROWSER.indexOf('  const silent = error =>'));
  // Sent and not answered: the call waits for the answer within its own time, then gives up; no stop() before it.
  assert.match(body, /const unanswered = \(\) => !contents\.isDestroyed\(\) && contents\.isLoadingMainFrame\(\) && contents\.isWaitingForResponse\(\);/);
  assert.match(body, /if \(unanswered\(\)\) failSilent\('the site has not answered yet\.'\);\s+\}/);
  assert.match(body, /if \(unanswered\(\)\) failSilent\('the site has not answered yet\.'\);\s+if \(!stop\) failSilent\('it is still loading\.'\);\s+contents\.stop\(\);/);
  assert.equal(body.split('contents.stop()').length, 2);
  // Only an action through agent() may stop an arrived page; the own looks run as looking, wherever they start.
  assert.match(body, /const stop = given \?\? \(Boolean\(acting\.getStore\(\)\) && !looking\.getStore\(\)\);/);
  for (const name of ['keepTyped', 'lastLook', 'checkLogin', 'leftPosting', 'noteJob', 'watchApplied']) {
    assert.match(BROWSER, new RegExp(`async function ${name}\\(\\.\\.\\.args\\) \\{ return looking\\.run\\(true, \\(\\) => ${name}Now\\(\\.\\.\\.args\\)\\); \\}`), name);
  }
  // The load allowance counts from the document's arrival.
  assert.match(BROWSER, /contents\.on\('did-navigate', \(\) => \{ tab\.loadingSince = Date\.now\(\);/);
  assert.match(BROWSER, /tab\.loadingSince = 0; tab\.navigatedAt = Date\.now\(\);/);
  // R2: the try's last browser call for a page, not a look at the tabs.
  assert.match(source('server/assistant/index.mjs'), /turn\.tools\.findLast\(tool => tool\.tier === 'browser' && tool\.name !== 'browser_tabs'\)\?\.silent/);
});

test('three consecutive silent pages end a run only when the browser fails its recovery check', async t => {
  let reads = 0;
  // A normal refusal, then three silent pages. The blank-page probe also fails.
  const browser = fakeBrowser({ read: () => { reads += 1; if (reads === 1) throw Object.assign(new Error('No such field.'), { status: 400 }); return silentRead(); } });
  const recovered = [];
  browser.recover = async ids => { recovered.push(ids); return false; };
  const { app, engine, call, add, notes } = await start(t, browser);
  const jobs = ['a', 'b', 'c', 'd', 'e', 'f'].map(add);
  engine.apply = async (name, { use }) => {
    const job = jobs.find(item => name.includes(item.title)) || jobs[0];
    await use('open_application', { id: job.id });
    await use('browser_read');
    await use('report_application', { outcome: 'failed', reason: 'It did not go.' });
  };
  const made = (await call('/api/schedules', { method: 'POST', body: batchBody({ count: 6 }) })).body;
  app.schedules.runNow(made.id);
  await app.schedules.wait();
  const tries = app.assistant.batches.tries(made.id);
  assert.equal(tries.length, 4, 'one that failed another way, then three silent ones');
  assert.equal(tries.filter(item => item.reason === 'The Dayjob browser did not answer: a page held it past its time.').length, 3);
  const result = app.schedules.get(made.id).lastResult;
  assert.equal(result.ended, 'browser');
  assert.equal(result.tried, 1);
  assert.equal(result.failed, 4);
  assert.deepEqual(recovered, [tries.slice(0, 3).reverse().map(item => item.conversationId)]);
  const note = notes.find(item => item.kind === 'scheduled-applying');
  assert.ok(note, 'one notification');
  assert.match(note.body, /3 个申请卡在浏览器里的网页上|3 applications in a row were held up by a page in the browser/);
  assert.match(note.body, /一共试了 1 个|1 was tried/);
});

test('a silent try between others does not end the run: only ones in a row count, and a send resets them', async t => {
  let reads = 0;
  // silent, silent, answers (and sends), silent, silent, answers: never three in a row.
  const { app, engine, call, add } = await start(t, fakeBrowser({ read: () => { reads += 1; if (reads % 3 === 0) return { elements: [] }; return silentRead(); } }));
  const jobs = ['g', 'h', 'i', 'j', 'k', 'l'].map(add);
  engine.apply = async (name, { use }) => {
    const job = jobs.find(item => name.includes(item.title)) || jobs[0];
    await use('open_application', { id: job.id });
    const read = await use('browser_read');
    await use('report_application', read.ok ? { outcome: 'submitted' } : { outcome: 'failed', reason: 'It did not go.' });
  };
  const made = (await call('/api/schedules', { method: 'POST', body: batchBody({ count: 4 }) })).body;
  app.schedules.runNow(made.id);
  await app.schedules.wait();
  const result = app.schedules.get(made.id).lastResult;
  assert.notEqual(result.ended, 'browser');
  assert.equal(result.tried, 2);
  assert.equal(result.failed, 4);
  assert.equal(result.unconfirmed, 2);
  assert.equal(app.assistant.batches.tries(made.id).length, 6);
});

test('the words: BATCH_LIMITS.silentTries, the notification in both languages and the 定时 page\'s reason', () => {
  assert.equal(BATCH_LIMITS.silentTries, 3);
  const zh = message('zh', 'batchDone', { name: 'Morning', sent: 0, unconfirmed: 0, needsUser: 0, failed: 3, cost: 0, ended: 'browser', tried: 3 });
  assert.equal(zh.body, '投出 0 · 待核实 0 · 需要你 0 · 没成 3 · $0.00。连续 3 个申请卡在浏览器里的网页上（网页没有响应），恢复浏览器后仍无响应，本轮停止。一共试了 3 个。');
  const en = message('en', 'batchDone', { name: 'Morning', sent: 1, unconfirmed: 0, needsUser: 0, failed: 3, cost: 0, ended: 'browser', tried: 4 });
  assert.match(en.body, /\. 3 applications in a row were held up by a page in the browser that did not answer, and the browser did not recover\. 4 were tried\.$/);
  assert.match(resultText({ state: 'done', ended: 'browser', sent: 0, failed: 3 }, 'zh'), /，连续 3 个申请卡在没有响应的网页上$/);
  assert.match(resultText({ state: 'done', ended: 'browser', sent: 0, failed: 3 }, 'en'), /, 3 applications in a row held up by a page that did not answer$/);
});
