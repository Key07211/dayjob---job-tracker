import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { openDatabase, SCHEMA_VERSION } from '../server/jobs/db.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { OUTCOMES, OUTCOME_STATUS, RUN_STATUSES, STATUS_WORDS, runStatus } from '../server/assistant/run-status.mjs';
import { goneOn, goneSign, goneWords } from '../server/assistant/gone.mjs';
import { bareAddress } from '../server/assistant/run-store.mjs';
import { entryText } from '../server/assistant/feedback.mjs';

// 助手的状态 (工作中, 未完成, 工作已不在, 申请失败, 已投递), 一键恢复, and the job found gone.

const PAGE = { url: 'https://jobs.example.com/apply/42', title: 'Apply · Data Analyst' };
const step = (input, output) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 });

// A stand-in engine: a reply does what plan({ text, said, conversation }) lists ({ step }, { call: [tool, input] },
// { wait: name }, { say }).
function staged(id) {
  const seen = [];
  const results = [];
  const waits = new Map();
  const engine = {
    id, seen, results, plan: () => [{ say: 'Done.' }],
    waiting: name => waits.has(name),
    open(name) { waits.get(name)?.(); waits.delete(name); },
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send({ id: conversation, text, callTool, onStep = () => {}, onText, onRound, signal, inbox, onHeard }) {
      const said = text.split(/<\/earlier_conversation>|<\/dayjob_note>/).at(-1).trim();
      seen.push({ conversation, text, said });
      onRound();
      for (const act of engine.plan({ conversation, text, said })) {
        if (signal?.aborted) throw signal.reason || new Error('Stopped.');
        if (act.step) onStep({ model: 'claude-opus-5-5', usage: act.step });
        if (act.call) { const outcome = await callTool(act.call[0], act.call[1] || {}); results.push({ conversation, tool: act.call[0], ok: outcome.ok, value: JSON.parse(outcome.content) }); }
        if (act.wait) {
          await new Promise((resolve, reject) => {
            waits.set(act.wait, resolve);
            signal?.addEventListener('abort', () => { waits.delete(act.wait); reject(signal.reason || new Error('Stopped.')); }, { once: true });
          });
        }
        if (act.readInbox) {
          for (const item of inbox.take()) {
            act.readInbox.push(item.text);
            onHeard(item.id);
          }
        }
        if (act.say) onText(act.say);
      }
      return { usage: step(10, 5), model: 'claude-opus-5-5', rounds: 1 };
    },
  };
  return engine;
}

// The Dayjob browser, standing in: what it was asked, which applications it was told are over and how, and what
// an application's tabs show (pages, for runPages).
function fakeBrowser({ answers = {}, pages = () => [], address = () => 'https://jobs.example.com/apply/42?token=abc#step2' } = {}) {
  const calls = [];
  const ended = [];
  return { calls, ended, answers,
    async run(action, input, context) {
      calls.push({ action, input, context });
      const answer = answers[action];
      const value = typeof answer === 'function' ? await answer(input, context) : answer;
      return { page: { ...PAGE }, ...(value || {}) };
    },
    endRun(key, options = {}) { ended.push({ key, ...options }); },
    runPages: async key => pages(key),
    runAddress: key => address(key) };
}

async function start(t, { browser = fakeBrowser(), dataDir = ':memory:', site = 404, language, now, notify = () => {} } = {}) {
  const engine = staged('claude-cli');
  const asked = [];
  // The job's site, as tracker.checkOne asks it (a page that is gone answers 404).
  const http = { request: async (url, options) => { asked.push(url); if (site === 'hang') return new Promise(() => {}); return { status: site, url, text: async () => '' }; } };
  const app = await createApp({ dataDir, startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), notify, now, log: () => {}, http,
    detectJobspy: async () => ({ available: false }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('No scoring in these tests.'); } } },
    assistantEngines: { 'claude-cli': engine, 'anthropic-api': staged('anthropic-api') }, browser });
  t.after(() => app.close());
  if (language) app.repo.updateSettings({ language });
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const headers = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const call = async (pathname, { method = 'GET', body } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: method === 'GET' ? {} : headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const add = (key, fields = {}) => app.repo.getPosting(app.repo.upsertPosting(posting({ site: 'manual', externalId: key, title: `Data Analyst ${key}`, company: `Company ${key}`, jobUrl: `https://jobs.example.com/jobs/${key}`,
    description: 'Analyse product data with SQL and Python.', ...fields })).id);
  const apply = async item => call('/api/assistant/applications', { method: 'POST', body: { postingId: item.id } });
  const runs = async () => (await call('/api/assistant/runs')).body.runs;
  const runOf = async item => (await runs()).find(run => run.postingId === item.id);
  const until = async (check, what = 'it') => {
    for (let attempt = 0; attempt < 300; attempt += 1) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`${what} did not happen`);
  };
  const over = async item => until(async () => (await runOf(item))?.state === 'done', 'the application to end');
  const talk = async (text, conversationId) => {
    const response = await fetch(url + '/api/assistant/chat', { method: 'POST', headers, body: JSON.stringify({text,conversationId}) });
    assert.ok(response.ok);
    return JSON.parse((await response.text()).trim().split('\n').at(-1)).conversation;
  };
  const live = async id => {
    const response = await fetch(`${url}/api/assistant/conversations/${id}/live`, {
      method: 'POST', headers, body: '{}', signal: AbortSignal.timeout(2000),
    });
    assert.equal(response.status, 200);
    return (await response.text()).trim().split('\n').map(line => JSON.parse(line));
  };
  return { app, call, add, apply, runs, runOf, until, over, engine, browser, asked, talk, live };
}

// ---------- K1: one status for every application ----------
test('every way an application can end has one status, with its words in both languages', () => {
  assert.deepEqual(RUN_STATUSES, ['working', 'parked', 'unconfirmed', 'unfinished', 'gone', 'failed', 'sent']);
  assert.deepEqual(STATUS_WORDS, { unconfirmed: ['待核实', 'Unconfirmed'], parked: ['等待处理', 'Waiting for you'], working: ['工作中', 'Working'], unfinished: ['未完成', 'Unfinished'], gone: ['工作已不在', 'Job gone'], failed: ['申请失败', 'Failed'], sent: ['已投递', 'Sent'] });
  assert.equal(runStatus({ state: 'parked', outcome: null }), 'parked');
  assert.equal(runStatus({ state: 'queued', outcome: null }), 'working');
  assert.equal(runStatus({ state: 'working', outcome: 'stopped' }), 'working');
  const expected = { submitted: 'sent', stopped: 'unfinished', 'needs-user': 'unfinished', unconfirmed: 'unconfirmed', error: 'unfinished', unclear: 'unfinished', limit: 'unfinished',
    window: 'unfinished', interrupted: 'unfinished', gone: 'gone', failed: 'failed', skipped: 'failed' };
  assert.deepEqual(OUTCOME_STATUS, expected);
  for (const outcome of OUTCOMES) assert.equal(runStatus({ state: 'done', outcome }), expected[outcome], outcome);
  // What Dayjob does not know was not sent, and can be taken up again.
  assert.equal(runStatus({ state: 'done', outcome: 'something new' }), 'unfinished');
  assert.equal(runStatus({ state: 'done', outcome: null }), 'unfinished');
  // The feedback file says the status of each entry, in the app's language.
  const entry = { at: new Date(2026, 11, 10, 9, 5), job: 'Acme · Analyst', outcome: 'gone', reason: '', problems: [], failures: [], engine: 'claude-cli', model: 'claude-opus-5-5', durationMs: 1000, steps: [] };
  assert.match(entryText(entry), /- 状态: 工作已不在\n- 结果: 工作已不在：/);
  assert.match(entryText({ ...entry, outcome: 'interrupted' }, true), /- Status: Unfinished\n- Result: Not sent: Dayjob was closed before it finished/);
  assert.match(entryText({ ...entry, outcome: 'window', resumed: true }), /（接着上一次）[^]*- 状态: 未完成\n- 结果: 没投出去：Dayjob 的窗口没有显示/);
});

// ---------- G1, G3: Dayjob's own sign that a job is gone ----------
test('a headline that says the job is gone is a sign; a description that names a date, and a page that is no job page, never are', () => {
  for (const words of ['This job is no longer available', 'No longer accepting applications', 'Oops! No longer available', 'Sorry, this opportunity is no longer open', 'This position has been filled.', 'Job not found', 'The posting has been removed',
    'This job has expired', 'Sorry, this job is closed.', 'Applications are now closed', '职位已关闭', '该岗位已停止招聘', '岗位不存在', '职位已下线']) {
    assert.ok(goneWords(words), words);
  }
  for (const words of ['Applications close on January 5', 'Apply by Dec 20, 2026', 'This posting closes on 12/31; the role is not closed yet', 'Deadline: the position will be closed when filled',
    'We are hiring a Data Analyst', 'Write reports no longer than two pages', 'Open until filled', '申请截止：12月20日之前申请', '',
    // A bare "no longer available" not about the job, and a date to come with "after".
    'This feature is no longer available in your region.', 'Jobs you saved that are no longer available are hidden.', 'Apply by December 31. Applications are closed after that date.']) {
    assert.equal(goneWords(words), '', words);
  }
  const page = { url: 'https://jobs.example.com/jobs/1', status: 200, title: 'Data Analyst', headline: 'Data Analyst\nThis job is no longer available', applyOpen: false };
  assert.equal(goneSign(page)?.kind, 'words');
  // An enabled way to apply left on the page: no sign.
  assert.equal(goneSign({ ...page, applyOpen: true }), null);
  // 404 and 410 are signs, wherever the words are, unless the page still shows a way to apply (a site that serves its
  // pages through the not-found page).
  assert.equal(goneSign({ url: page.url, status: 404 })?.kind, 'status');
  assert.equal(goneSign({ url: page.url, status: 410, applyOpen: false })?.kind, 'status');
  assert.equal(goneSign({ url: page.url, status: 404, applyOpen: true }), null);
  assert.equal(goneSign({ url: page.url, status: 410, applyOpen: true }), null);
  // Never a sign (G3): an empty or unloaded tab, a sign-in page, a person check, a password field, 403, 429, 5xx, access denied.
  const never = [
    { url: 'about:blank', status: 0, headline: 'This job is no longer available' },
    { url: 'chrome-error://chromewebdata/', status: 0, headline: 'ERR_NAME_NOT_RESOLVED This job is no longer available' },
    { ...page, loading: true },
    { url: 'https://jobs.example.com/login?next=%2Fjobs%2F1', status: 404, requested: 'https://jobs.example.com/jobs/1' },
    { url: 'https://accounts.example.com/signin', status: 200, headline: 'This job is no longer available' },
    { ...page, human: true },
    { ...page, gate: true },
    { ...page, status: 403 }, { ...page, status: 429 }, { ...page, status: 500 }, { ...page, status: 503 },
    { ...page, title: 'Access denied' },
  ];
  for (const fact of never) assert.equal(goneSign(fact), null, JSON.stringify(fact));
  // Only the job's own address counts, even after a redirect within the tab.
  const posting = { jobUrl: 'https://jobs.example.com/jobs/1', applyUrl: null };
  assert.equal(goneOn([{ ...page, url: 'https://news.example.org/a', trail: ['https://news.example.org/a'] }], posting), null);
  assert.equal(goneOn([{ ...page, url: 'https://ats.example.net/apply', trail: ['https://ats.example.net/apply', 'https://jobs.example.com/jobs/1'] }], posting), null);
  assert.equal(goneOn([{ ...page, url: posting.jobUrl }], posting)?.kind, 'words');
  assert.equal(goneOn([page], { jobUrl: '', applyUrl: '' }), null);
});

// ---------- K3: the list outlives a restart, with no conversation text ----------
test('the application history migration holds no conversation text; an address is kept without its query', () => {
  const { db } = openDatabase(':memory:');
  const columns = db.prepare('PRAGMA table_info(assistant_runs)').all().map(row => row.name);
  assert.deepEqual(columns, ['id', 'posting_id', 'job', 'state', 'outcome', 'reason', 'stopped_at', 'created_at', 'started_at', 'ended_at', 'schedule_id', 'batch_id', 'last_url', 'steps', 'tokens', 'cost', 'dropped', 'resumed', 'batch_context', 'parked']);
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, SCHEMA_VERSION);
  db.exec('DROP TABLE assistant_runs');
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION - 1}`);
  db.close();
  assert.equal(bareAddress('https://jobs.example.com/apply/42?token=abc#step2'), 'https://jobs.example.com/apply/42');
  assert.equal(bareAddress('https://user:pw@jobs.example.com/x'), '');
  assert.equal(bareAddress('file:///C:/resume.pdf'), '');
});

test('what waited or was at work when Dayjob closed is unfinished after a restart, and is taken up again in a new conversation with a note', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-runs-'));
  const first = await start(t, { dataDir });
  const job = first.add('restart');
  const waiting = first.add('waiting');
  first.app.repo.setMeta('assistant', { parallel: 1 });
  first.engine.plan = () => [{ step: step(100, 10) }, { call: ['open_application', { id: job.id }] }, { wait: 'never' }];
  assert.equal((await first.apply(job)).status, 201);
  assert.equal((await first.apply(waiting)).status, 201);
  await first.until(() => first.engine.waiting('never'), 'the first application to be at work');
  assert.deepEqual((await first.runs()).map(run => [run.status, run.state]), [['working', 'working'], ['working', 'queued']]);
  await first.app.close();

  const second = await start(t, { dataDir, browser: fakeBrowser({ address: () => '' }) });
  // After both apps are closed (the hooks run in the order they were added): Windows keeps an open database's file.
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const after = await second.runs();
  assert.deepEqual(after.map(run => [run.postingId, run.state, run.outcome, run.status]), [[job.id, 'done', 'interrupted', 'unfinished'], [waiting.id, 'done', 'interrupted', 'unfinished']]);
  assert.match(after[0].reason, /Dayjob 关闭时还没做完/);
  assert.equal(after[0].steps, 1);
  // Its conversation is gone (it was not kept): the row alone is left, and resume starts it anew with the note.
  second.engine.plan = () => [{ step: step(50, 5) }, { call: ['report_application', { outcome: 'failed', reason: 'The form would not take it.' }] }, { say: 'It failed.' }];
  const resumed = await second.call(`/api/assistant/runs/${after[0].id}/resume`, { method: 'POST' });
  assert.equal(resumed.status, 200);
  await second.over(job);
  const said = second.engine.seen.at(-1);
  assert.equal(said.conversation, after[0].id);
  assert.equal(said.said, '继续这个申请');
  assert.match(said.text, new RegExp(`one application[^<]*posting ${job.id}`));
  assert.match(said.text, /pressed Resume[^<]*ended as interrupted[^<]*read the page as it stands[^<]*https:\/\/jobs\.example\.com\/apply\/42:/);
  // The address is kept without what came after the path.
  assert.doesNotMatch(said.text, /token=abc/);
  assert.equal((await second.runOf(job)).status, 'failed');
  const feedback = fs.readFileSync(path.join(dataDir, 'feedback', 'apply-feedback.md'), 'utf8');
  assert.match(feedback, /Company restart · Data Analyst restart（接着上一次）\n\n- 状态: 申请失败/);
  // Taken off the list, its row goes too.
  await second.call(`/api/assistant/runs/${after[0].id}`, { method: 'DELETE' });
  assert.equal(second.app.db.prepare('SELECT COUNT(*) AS n FROM assistant_runs WHERE id = ?').get(after[0].id).n, 0);
});

// ---------- R1, R2, R5: resume ----------
test('only an unfinished application can be resumed; it goes on in the same conversation and tab, with the note, and never twice at once', async t => {
  const { app, call, add, apply, runOf, until, over, engine } = await start(t);
  const job = add('resume');
  let first = true;
  engine.plan = ({ said }) => (said === '继续这个申请'
    ? [{ step: step(60, 5) }, { wait: 'resumed' }, { call: ['browser_read', {}] }, { call: ['report_application', { outcome: 'submitted' }] }, { say: 'Sent.' }]
    : first ? (first = false, [{ step: step(100, 10) }, { call: ['open_application', { id: job.id }] }, { call: ['report_application', { outcome: 'needs-user', stoppedAt: 'login', reason: 'The site wants a code.' }] }, { say: 'It needs you.' }])
      : [{ say: 'Nothing.' }]);
  // A run that is not in the list.
  assert.equal((await call('/api/assistant/runs/nothing/resume', { method: 'POST' })).status, 404);
  await apply(job);
  await over(job);
  let run = await runOf(job);
  assert.deepEqual([run.status, run.outcome, run.stoppedAt], ['unfinished', 'needs-user', 'login']);
  const conversation = app.assistant.conversations.get(run.id);
  const before = conversation.turns.length;
  const resumed = await call(`/api/assistant/runs/${run.id}/resume`, { method: 'POST' });
  assert.equal(resumed.status, 200);
  assert.equal(resumed.body.run.status, 'working');
  assert.equal(resumed.body.run.resumed, 1);
  // Under way: asked again, it is refused.
  await until(() => engine.waiting('resumed'), 'the resumed reply at work');
  const again = await call(`/api/assistant/runs/${run.id}/resume`, { method: 'POST' });
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'This application is under way already.');
  engine.open('resumed');
  await until(async () => (await runOf(job)).outcome === 'submitted' || (await runOf(job)).outcome === 'unconfirmed', 'the resumed application to end');
  run = await runOf(job);
  // The same conversation: the earlier turns are there, and the new message with the note.
  assert.ok(conversation.turns.length > before);
  const seen = engine.seen.at(-1);
  assert.equal(seen.conversation, run.id);
  assert.match(seen.text, /Last time it ended as needs-user \(The site wants a code\.\), at signing in\./);
  assert.match(seen.text, /check a field before typing into it again[^<]*do not send it again[^<]*still stands, stop at once/);
  // The first tool of the resumed reply reads the page as it stands, in the same tab (the run's key is the conversation).
  const reads = engine.results.filter(item => item.conversation === run.id);
  assert.equal(reads.at(-2).tool, 'browser_read');
  // A failed application can continue. Sent and gone stay closed.
  conversation.run.outcome = 'submitted';
  assert.equal((await call(`/api/assistant/runs/${run.id}/resume`, { method: 'POST' })).body.error, 'This application was sent already.');
  conversation.run.outcome = 'failed';
  engine.plan = () => [{ say: 'Resumed.' }];
  assert.equal((await call(`/api/assistant/runs/${run.id}/resume`, { method: 'POST' })).status, 200);
  await over(job);
  conversation.run.outcome = 'gone';
  assert.equal((await call(`/api/assistant/runs/${run.id}/resume`, { method: 'POST' })).status, 409);
});

test('resume is refused for a job Dayjob no longer has (404), tracks as applied (the run becomes sent) but a cached closure can be revisited', async t => {
  const { app, call, add, apply, runOf, over, engine, browser } = await start(t);
  const removed = add('removed');
  const applied = add('applied');
  const closed = add('closed');
  engine.plan = () => [{ step: step(10, 1) }, { call: ['report_application', { outcome: 'needs-user', reason: 'A code.' }] }, { say: 'It needs you.' }];
  for (const item of [removed, applied, closed]) { await apply(item); await over(item); }
  const ids = Object.fromEntries(await Promise.all([removed, applied, closed].map(async item => [item.externalId, (await runOf(item)).id])));
  app.repo.removePosting(removed.id);
  assert.equal((await call(`/api/assistant/runs/${ids.removed}/resume`, { method: 'POST' })).status, 404);
  app.repo.createApplication({ postingId: applied.id, company: applied.company, title: applied.title });
  const sent = await call(`/api/assistant/runs/${ids.applied}/resume`, { method: 'POST' });
  assert.equal(sent.status, 409);
  assert.equal((await runOf(applied)).status, 'sent');
  app.repo.markChecked(closed.id, false);
  assert.equal((await call(`/api/assistant/runs/${ids.closed}/resume`, { method: 'POST' })).status, 200);
  await over(closed);
  assert.equal((await runOf(closed)).status, 'unfinished');
});

test('resume all queues every unfinished application in the list\'s order, and the limit at once holds', async t => {
  const { app, call, add, apply, runs, until, over, engine } = await start(t);
  app.repo.setMeta('assistant', { parallel: 1 });
  const jobs = ['a', 'b', 'c'].map(key => add(key));
  const ended = { a: 'needs-user', b: 'failed', c: 'stopped' };
  let resumed = false;
  engine.plan = ({ said }) => (said === '继续这个申请' ? (resumed = true, [{ step: step(10, 1) }, { wait: 'hold' }])
    : [{ step: step(10, 1) }, { call: ['report_application', { outcome: ended[/Analyst (\w)$/.exec(said)[1]] === 'stopped' ? 'needs-user' : ended[/Analyst (\w)$/.exec(said)[1]], reason: 'x' }] }]);
  for (const item of jobs) { await apply(item); await over(item); }
  const list = await runs();
  assert.deepEqual(list.map(run => run.status), ['unfinished', 'failed', 'unfinished']);
  const all = await call('/api/assistant/runs/resume', { method: 'POST' });
  assert.equal(all.body.queued, 2);
  // One at a time: the first is at work, the other waits its turn.
  await until(() => resumed && engine.waiting('hold'), 'the first resumed one at work');
  const states = (await runs()).map(run => run.state);
  assert.deepEqual(states, ['working', 'done', 'queued']);
});

// ---------- R4: a schedule's application, resumed, is the user's own ----------
test('a schedule\'s application the user resumes is theirs: no schedule fences, and the schedule keeps how its try ended', async t => {
  const { app, call, add, runOf, until, engine } = await start(t);
  const job = add('batch');
  engine.plan = ({ said }) => (said === '继续这个申请' ? [{ step: step(10, 1) }, { call: ['get_dashboard', {}] }, { say: 'ok' }]
    : [{ step: step(10, 1) }, { call: ['report_application', { outcome: 'needs-user', reason: 'A human check.' }] }]);
  const { conversation } = app.assistant.startApplication(job.id, { batch: { id: 's1:1', scheduleId: 's1', signUp: false } });
  await until(() => conversation.run.state === 'done', 'the batch application to end');
  assert.ok(conversation.run.batch);
  assert.equal((await call(`/api/assistant/runs/${conversation.id}/resume`, { method: 'POST' })).status, 200);
  assert.equal(conversation.run.batch, undefined);
  assert.equal(conversation.run.scheduleId, 's1');
  await until(async () => (await runOf(job)).state === 'done', 'the resumed one to end');
  // get_dashboard is refused to a schedule's application, and allowed to the user's own.
  const dashboard = engine.results.findLast(item => item.tool === 'get_dashboard');
  assert.equal(dashboard.ok, true);
  assert.match(engine.seen.at(-1).text, /A schedule had started it; the user has taken it over/);
  assert.equal((await runOf(job)).scheduled, true);
});

// ---------- G2, G4: two keys, then the posting is closed and every tab goes ----------
test('the model saying gone ends an application as gone only when Dayjob sees it too; then the posting is closed, every tab goes, and 撤销 opens it again', async t => {
  let pages = [];
  const browser = fakeBrowser({ pages: () => pages });
  const { app, call, add, apply, runOf, over, engine, asked } = await start(t, { browser, site: 200 });
  engine.plan = ({ text }) => [{ step: step(10, 1) }, { call: ['open_application', { id: /posting (\S+) \(/.exec(text)[1] }] },
    { call: ['report_application', { outcome: 'gone', reason: 'The page says it is closed.' }] }, { say: 'Gone.' }];

  // The sign on the job's own page: gone.
  const signed = add('signed');
  pages = [{ id: 'tab-1', url: 'https://jobs.example.com/jobs/signed', status: 200, trail: ['https://jobs.example.com/jobs/signed'], title: 'Data Analyst', headline: 'This job is no longer available', applyOpen: false }];
  await apply(signed);
  await over(signed);
  let run = await runOf(signed);
  assert.deepEqual([run.status, run.outcome, run.dropped], ['gone', 'gone', true]);
  assert.match(run.reason, /The page says: "This job is no longer available"/);
  assert.ok(app.repo.getPosting(signed.id).closedAt);
  assert.ok(browser.ended.some(item => item.key === run.id && item.all), 'every tab of it closed, the one on show too');
  // 撤销: the posting is open again; the row stays.
  assert.equal((await call(`/api/assistant/runs/${run.id}/reopen`, { method: 'POST' })).status, 200);
  assert.equal(app.repo.getPosting(signed.id).closedAt, null);
  run = await runOf(signed);
  assert.deepEqual([run.status, run.dropped], ['gone', false]);
  assert.equal((await call(`/api/assistant/runs/${run.id}/reopen`, { method: 'POST' })).status, 409);

  // No sign on the page, and the site says nothing: failed, nothing dropped, the tab stays.
  const unsure = add('unsure');
  pages = [{ id: 'tab-2', url: 'https://jobs.example.com/jobs/unsure', status: 200, trail: [], title: 'Data Analyst', headline: 'Data Analyst\nApply now', applyOpen: true }];
  await apply(unsure);
  await over(unsure);
  run = await runOf(unsure);
  assert.deepEqual([run.status, run.outcome, run.dropped], ['failed', 'failed', false]);
  assert.match(run.reason, /^助手认为岗位已不在，Dayjob 没能确认：The page says it is closed\./);
  assert.equal(app.repo.getPosting(unsure.id).closedAt, null);
  assert.ok(!browser.ended.some(item => item.key === run.id && item.all));
  assert.ok(!asked.includes(unsure.jobUrl), 'an enabled Apply control vetoes a redundant network check');

  // A sign on a page that is not the job's own does not count.
  const elsewhere = add('elsewhere');
  pages = [{ id: 'tab-3', url: 'https://news.example.org/story', status: 404, trail: ['https://news.example.org/story'], title: 'News' }];
  await apply(elsewhere);
  await over(elsewhere);
  assert.equal((await runOf(elsewhere)).status, 'failed');
});

test('the site saying closed is the second key; a sign without the model\'s word is no gone; an applied job is never closed', async t => {
  let pages = [];
  const browser = fakeBrowser({ pages: () => pages });
  const { app, add, apply, runOf, until, over, engine } = await start(t, { browser, site: 404 });
  let outcome = 'gone';
  engine.plan = () => [{ step: step(10, 1) }, { call: ['report_application', { outcome, reason: 'Closed.' }] }, { say: 'Done.' }];
  // No page sign, but the site answers 404: gone.
  const site = add('site');
  await apply(site);
  await over(site);
  assert.equal((await runOf(site)).status, 'gone');
  assert.ok(app.repo.getPosting(site.id).closedAt);
  // The page shows the sign, but the model reported failed: failed, nothing dropped.
  outcome = 'failed';
  const quiet = add('quiet');
  pages = [{ id: 'tab-9', url: 'https://jobs.example.com/jobs/quiet', status: 404, trail: [] }];
  await apply(quiet);
  await over(quiet);
  assert.equal((await runOf(quiet)).status, 'failed');
  assert.equal(app.repo.getPosting(quiet.id).closedAt, null);
  // Tracked as applied: the application counts as sent, and the posting is not closed.
  outcome = 'gone';
  const applied = add('applied');
  engine.plan = () => [{ step: step(10, 1) }, { wait: 'applied' }, { call: ['report_application', { outcome: 'gone' }] }];
  const started = await apply(applied);
  assert.equal(started.status, 201);
  await until(() => engine.waiting('applied'), 'the application at work');
  app.repo.createApplication({ postingId: applied.id, company: applied.company, title: applied.title });
  engine.open('applied');
  await over(applied);
  assert.equal((await runOf(applied)).status, 'sent');
  assert.equal(app.repo.getPosting(applied.id).closedAt, null);
});

test('a job page that answers 404 at open_application ends the application at once as gone, with no further model step; a sign-in page, 403, a live page or one not read does not', async t => {
  const status = new Map([['/jobs/gone404', 404], ['/jobs/gone410', 410], ['/jobs/locked', 403], ['/jobs/live404', 404], ['/jobs/unread404', 404]]);
  // What the browser read of a page that answered 404 or 410 (none when it could not be read).
  const facts = { '/jobs/gone404': { applyOpen: false }, '/jobs/gone410': { applyOpen: false }, '/jobs/live404': { applyOpen: true }, '/jobs/signin': { applyOpen: false } };
  const browser = fakeBrowser({ answers: { open: input => {
    const at = new URL(input.url).pathname;
    if (at === '/jobs/signin') return { page: { url: 'https://jobs.example.com/login?next=x', title: 'Sign in' }, status: 404, facts: facts[at] };
    return { page: { url: input.url, title: 'Job' }, ...(status.has(at) ? { status: status.get(at) } : {}), ...(facts[at] ? { facts: facts[at] } : {}) };
  } } });
  const { app, add, apply, runOf, over, engine } = await start(t, { browser, site: 200 });
  engine.plan = ({ text }) => {
    const id = /posting (\S+) \(/.exec(text)[1];
    return [{ step: step(10, 1) }, { call: ['open_application', { id }] }, { step: step(10, 1) }, { call: ['browser_read', {}] }, { call: ['report_application', { outcome: 'failed', reason: 'Went on.' }] }];
  };
  for (const key of ['gone404', 'gone410']) {
    const job = add(key);
    await apply(job);
    await over(job);
    const run = await runOf(job);
    assert.deepEqual([run.status, run.reason], ['gone', `The job's page answered ${key.slice(-3)}.`], key);
    // One model step: nothing after open_application ran.
    assert.equal(run.steps, 1, key);
    assert.ok(app.repo.getPosting(job.id).closedAt, key);
    assert.ok(!engine.results.some(item => item.conversation === run.id && item.tool === 'browser_read'), key);
  }
  for (const key of ['signin', 'locked', 'live404', 'unread404']) {
    const job = add(key);
    await apply(job);
    await over(job);
    const run = await runOf(job);
    assert.equal(run.status, 'failed', key);
    assert.equal(app.repo.getPosting(job.id).closedAt, null, key);
    // The model went on past the open.
    assert.ok(engine.results.some(item => item.conversation === run.id && item.tool === 'browser_read'), key);
  }
  // What the page shows is Dayjob's own business: the model is not handed it.
  assert.ok(!engine.results.some(item => item.tool === 'open_application' && "facts" in item.value));
});


test('another job on the same domain cannot close the requested job', async t => {
  const other = 'https://jobs.example.com/jobs/R-7744';
  const browser = fakeBrowser({ answers: { open: { page: { id: 'other', url: other } } },
    pages: () => [{ url: other, title: 'This job is closed', applyOpen: false, status: 200 }] });
  browser.preflight = true;
  const { app, add, apply, runOf, over, engine, asked } = await start(t, { browser, site: 404 });
  engine.plan = () => [{ call: ['report_application', { outcome: 'gone' }] }];
  const job = add('R-3141');
  await apply(job);
  await over(job);
  assert.notEqual((await runOf(job)).outcome, 'gone');
  assert.equal(app.repo.getPosting(job.id).closedAt, null);
  assert.deepEqual(asked, []);
});

for (const race of ['stop', 'new-link']) {
  test('withdrawal verification respects a concurrent ' + race, async t => {
    const gate = Promise.withResolvers();
    let pending = false;
    const browser = fakeBrowser({ pages: () => { pending = true; return gate.promise; } });
    const { app, add, apply, over, until, runOf, call, engine } = await start(t, { browser });
    engine.plan = () => [{ call: ['report_application', { outcome: 'gone' }] }];
    const job = add('waiting');
    await apply(job);
    await until(() => pending);
    const route = '/api/assistant/conversations/' + (await runOf(job)).id;
    assert.equal((await call(route)).body.busy, true);
    if (race === 'stop') await call(route + '/stop', { method: 'POST' });
    else add('waiting', { jobUrl: 'https://jobs.example.com/jobs/other' });
    gate.resolve([{ url: job.jobUrl, title: 'This job is closed', applyOpen: false }]);
    await over(job);
    assert.equal((await runOf(job)).outcome, race === 'stop' ? 'stopped' : 'failed');
    assert.equal(app.repo.getPosting(job.id).closedAt, null);
    assert.equal(engine.seen.length, 1);
  });
}

test('a manual stop during the dead-link retry is not a closure or a second navigation', async t => {
  const browser = fakeBrowser({answers:{open: ({url}) => ({page:{url},status:410,facts:{applyOpen:false}})}});
  browser.preflight = true;
  const {app, apply, add, runOf, over, until, call, engine} = await start(t,{browser});
  const job = add('stopping');
  await apply(job);
  await until(()=>browser.calls.length);
  const {id} = await runOf(job);
  await call('/api/assistant/conversations/'+id+'/stop',{method:'POST'});
  await over(job);
  assert.equal((await runOf(job)).outcome,'stopped');
  assert.equal(app.repo.getPosting(job.id).closedAt,null);
  assert.equal(browser.calls.length,1);
  assert.equal(engine.seen.length,0);
});

test('a regular chat can close only the unavailable posting and undo that exact closure', async t => {
  const browser=fakeBrowser({answers:{open:({url})=>({page:{url,id:'single'},status:410,facts:{applyOpen:false}})}});
  browser.preflight=true;
  const {app, add, talk, call, engine}=await start(t,{browser});
  const job=add('regular');
  engine.plan=()=>[{step:step(21,1)},{call:['open_application',{id:job.id}]},{call:['browser_click',{ref:'e7'}]}];
  const chat=await talk('Apply to the sample.');
  const turn=chat.turns.at(-1);
  assert.equal(turn.stopped,false);
  assert.equal(turn.endReason.outcome,'gone');
  assert.equal(turn.endReason.canUndo,true);
  assert.equal(browser.calls.length,2);
  engine.plan=()=>[{call:['report_application',{outcome:'failed'}]}];
  await talk('Why did it stop?',chat.id);
  assert.equal(engine.results.at(-1).ok,false);
  assert.ok(app.repo.getPosting(job.id).closedAt);
  assert.equal((await call('/api/assistant/postings/'+job.id+'/reopen',{method:'POST',body:{conversationId:chat.id}})).status,200);
  assert.equal(app.repo.getPosting(job.id).closedAt,null);
  assert.equal((await call('/api/assistant/postings/'+job.id+'/reopen',{method:'POST',body:{conversationId:chat.id}})).body.changed,false);
});


for (const outcome of ['failed', 'needs-user', 'gone', 'submitted']) {
  test('continue in chat and keep profile tools available after ' + outcome, async t => {
    const browser = fakeBrowser({answers: {type: {typed: {name: 'Salary', value: '80000'}}}});
    const {app, add, apply, runOf, over, engine, talk} = await start(t, {browser});
    const job = add('reply-' + outcome);
    engine.plan = () => [{ call: ['report_application', { outcome }] }];
    await apply(job);
    await over(job);
    const { id } = await runOf(job);
    // Include terminal runs even without a browser receipt in the fixture.
    const run = app.assistant.conversations.get(id).run;
    run.outcome = outcome;
    const before = await runOf(job);
    engine.plan = () => [{ step: step(4, 3) }, { say: 'Here is why.' }];
    await talk('Why?', id);
    assert.deepEqual(await runOf(job), before);
    engine.plan = () => [
      { call: ['remember', { text: 'Use the annual rate.' }] },
      { call: ['update_profile', { salary: '80000' }] },
      { call: ['browser_type', { ref: 'e1', text: '80000' }] },
      { call: ['mark_applied', { id: job.id }] },
    ];
    await talk('My salary is 80000. Remember it. I applied myself, record it.', id);
    assert.deepEqual(engine.results.slice(-4).map(r => r.ok), [true,true,!['gone','submitted'].includes(outcome),true]);
    assert.ok(app.repo.applicationForPosting(job.id));
    assert.equal((await runOf(job)).outcome, 'submitted');
  });
}

test('resume verifies an uncertain submission without counting it as sent', async t => {
  const { app, add, apply, runOf, over, engine, call } = await start(t);
  const job = add('uncertain');
  engine.plan = () => [{ call: ['report_application', { outcome: 'submitted' }] }];
  await apply(job);
  await over(job);
  const { id } = await runOf(job);
  app.repo.createApplication({ postingId:job.id, company:job.company, title:job.title, toCheck:true });
  engine.plan = () => [{ call: ['browser_read', {}] }];
  assert.equal((await call('/api/assistant/runs/'+id+'/resume',{method:'POST'})).status, 200);
  await over(job);
  assert.match(engine.seen.at(-1).text, /first find out|verify first/i);
  assert.equal((await runOf(job)).outcome, 'unconfirmed');
  assert.ok(app.repo.applicationForPosting(job.id).toCheckAt);
});

test('a pending submit is a note for the assistant, not a fixed retry phrase', async t => {
  const { createLedger } = await import('../server/review/ledger.mjs');
  const { app, add, apply, runOf, over, engine, browser, talk } = await start(t);
  const job = add('retry');
  const ledger = createLedger(app.db);
  const intent = ledger.reserve({postingId:job.id});
  ledger.unconfirmed(intent);
  engine.plan = () => [{call:['browser_read',{}]}];
  await apply(job);
  await over(job);
  const { id } = await runOf(job);
  browser.answers.click = { clicked: { name: 'Submit', role:'button' } };
  engine.plan = () => [{call:['browser_click',{ref:'e9'}]}];
  for (const text of ['再试试','可以，重新提交吧','继续投','再投一次']) {
    await talk(text,id);
    assert.match(engine.seen.at(-1).text, /verify first/i);
    assert.ok(engine.seen.at(-1).text.includes(text));
    assert.equal(engine.results.at(-1).ok,true);
    const action = browser.calls.at(-1);
    assert.equal(action.action,'click');
    assert.equal(action.context.verifySend,undefined);
    assert.equal(action.context.retry,undefined);
  }
  assert.equal(ledger.previous({postingId:job.id}).id,intent);
});

test('a posting code survives preflight and normal reads while passwords and OTP stay masked', async t => {
  const url = 'https://example.test/careers/form?code=JOB-775&otp=915267&password=NotForAgent';
  const page = {id:'form',url};
  const browser = fakeBrowser({answers:{open:{page},read:{page,text:'Fixture',elements:[]}}});
  browser.preflight = true;
  const {add, apply, over, engine} = await start(t,{browser});
  const job = add('posting-code',{jobUrl:url});
  engine.plan = () => [{call:['browser_read',{}]}];
  await apply(job);
  await over(job);
  for (const reply of [engine.seen[0].text,JSON.stringify(engine.results.at(-1).value)]) {
    assert.match(reply,/code=JOB-775/);
    assert.doesNotMatch(reply,/915267|NotForAgent/);
  }
});

test('a failed preflight falls back to chat and a later retry keeps its real ending', async t => {
  const browser = fakeBrowser({ answers: { open: () => { throw new Error('offline'); } } });
  browser.preflight = true;
  const { add, apply, runOf, over, engine, talk } = await start(t, { browser });
  const job = add('offline');
  engine.plan = () => [{call:['open_application',{id:job.id}]}, {call:['browser_open',{url:job.jobUrl}]}];
  await apply(job);
  await over(job);
  const run = await runOf(job);
  assert.match(engine.seen[0].text, /network connection failed/i);
  assert.equal(browser.calls.length, 2, 'handoff does not give the model another retry budget');
  assert.notEqual(run.outcome, 'needs-user');
  browser.answers.open = ({url}) => ({page: {url}, status: 410, facts: {applyOpen: false}});
  engine.plan = () => [{call: ['open_application', {id: job.id}]}];
  const reply = await talk('Try the link again', run.id);
  assert.equal(reply.turns.at(-1).endReason.outcome, 'gone');
  assert.equal((await runOf(job)).dropped, true);
});

test('read timeouts get at most one retry, shared with opening the page', async t => {
  for (const failedOpen of [true,false]) {
    let first = failedOpen;
    const browser = fakeBrowser({answers: {
      open: ({url}) => {
        if (first) { first = false; throw Error('offline'); }
        return {page:{url,id:'test'}};
      },
      read: () => { throw Object.assign(Error('timeout'), {status:408, silent:true}); },
    }});
    browser.preflight = true;
    const { add, apply, over, engine } = await start(t, {browser});
    const job = add('timed-read');
    await apply(job);
    await over(job);
    assert.equal(browser.calls.filter(c=>c.action==='read').length, failedOpen ? 1 : 2);
    assert.match(engine.seen[0].text, /initial reading was unavailable/);
  }
});

test('withdrawn listings close in ordinary chat without submitting, and can be reopened', async t => {
  const browser = fakeBrowser({ answers: { open: ({url}) => ({page:{id:'notice',url}, facts:{headline:'This position has been filled.',applyOpen:false}}) } });
  const { app, add, talk, call, engine } = await start(t,{browser});
  const job = add('withdrawn');
  engine.plan = () => [{call:['open_application',{id:job.id}]}, {call:['browser_click',{ref:'e1'}]}];
  const chat = await talk('Apply');
  assert.equal(browser.calls.length, 1);
  assert.equal(chat.turns.at(-1).endReason?.canUndo, true);
  assert.equal(app.repo.getPosting(job.id).closedReason, 'withdrawn');
  await call('/api/assistant/postings/'+job.id+'/reopen', {method:'POST', body:{conversationId:chat.id}});
  assert.equal(app.repo.getPosting(job.id).closedAt, null);
});

test('rechecking a cached removal reuses the original closure and undo survives a service restart',async t=>{
  const dataDir=fs.mkdtempSync(path.join(os.tmpdir(),'dj-closed-'));
  const browser=fakeBrowser({answers:{open:({url})=>({page:{url,id:'same'},status:410,facts:{applyOpen:false}})}});
  browser.preflight=true;
  const first=await start(t,{browser,dataDir});
  const job=first.add('cached');
  const result=await first.apply(job);
  await first.over(job);
  const before = await first.runOf(job);
  assert.deepEqual([before.outcome, before.steps, before.tokens, before.dropped], ['gone', 0, 0, true]);
  const reply = (await first.call('/api/assistant/conversations/' + before.id)).body.turns.at(-1);
  assert.deepEqual([reply.stopped, reply.endReason.outcome], [false, 'gone']);
  first.engine.plan = () => [{ step: step(20, 2) }, { call: ['report_application', { outcome: 'failed' }] }];
  await first.talk('Why did that stop?', before.id);
  assert.deepEqual(await first.runOf(job), before);
  const again=await first.apply(job);
  assert.equal(again.status,200);
  assert.equal(again.body.run.id,result.body.run.id);
  assert.equal(first.engine.seen.length,1);
  await first.over(job);
  assert.equal(first.browser.calls.length,4);
  await first.app.close();
  const next=await start(t,{browser,dataDir});
  t.after(()=>fs.rmSync(dataDir,{recursive:true,force:true,maxRetries:10}));
  const run=await next.runOf(job);
  assert.equal(run.dropped,true);
  await next.talk('Why?',run.id);
  assert.match(next.engine.seen[0].text,/410/);
  assert.doesNotMatch(next.engine.seen[0].text,/user stopped/i);
  assert.equal((await next.call('/api/assistant/runs/'+run.id+'/reopen',{method:'POST'})).status,200);
  await next.talk('What happened?', run.id);
  assert.equal(next.app.repo.getPosting(job.id).closedAt,null);
  assert.equal((await next.runOf(job)).dropped, false);
});

// ---------- the schedule's rows ----------
test('a schedule counts an application found gone as closed, and its rows carry the status', async t => {
  const { app } = await start(t);
  const job = app.repo.upsertPosting(posting({ site: 'manual', externalId: 'row', title: 'Analyst', company: 'Row Co', jobUrl: 'https://jobs.example.com/jobs/row', description: 'x' }));
  const at = new Date().toISOString();
  app.db.prepare(`INSERT INTO batch_tries (schedule_id, run_id, posting_id, site, outcome, reason, steps, started_at, ended_at) VALUES ('s1', 1, ?, 'jobs.example.com', ?, '', 0, ?, ?)`).run(job.id, 'gone', at, at);
  app.db.prepare(`INSERT INTO batch_tries (schedule_id, run_id, posting_id, site, outcome, reason, steps, started_at, ended_at) VALUES ('s1', 1, ?, 'jobs.example.com', ?, '', 0, ?, ?)`).run(job.id, 'closed', at, at);
  app.db.prepare(`INSERT INTO batch_tries (schedule_id, run_id, posting_id, site, outcome, reason, steps, started_at, ended_at) VALUES ('s1', 1, ?, 'jobs.example.com', ?, '', 0, ?, ?)`).run(job.id, 'window', at, at);
  app.db.prepare(`INSERT INTO batch_tries (schedule_id, run_id, posting_id, site, started_at) VALUES ('s1', 1, ?, 'jobs.example.com', ?)`).run(job.id, at);
  assert.deepEqual(app.assistant.batches.tries('s1').map(item => item.status), ['working', 'unfinished', 'gone', 'gone']);
  const source = fs.readFileSync(new URL('../server/assistant/batch.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(source, /case 'closed': case 'gone': return 'closed';/);
  assert.match(source, /if \(key\) tally\[key\]\+\+/);
});

// ---------- K3: the refusals of 恢复 and 撤销 in a Chinese window ----------
test('every refusal of resume and undo has its Chinese words', () => {
  const index = fs.readFileSync(new URL('../server/assistant/index.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const text = fs.readFileSync(new URL('../src/dayjob/server-text.js', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  const start = index.indexOf('const RESUME_REFUSED');
  const end = index.indexOf('function resumeAll');
  const block = index.slice(start, end) + index.slice(index.indexOf('function reopenGone'), index.indexOf('// ---------- 一键恢复'));
  const refused = block.slice(0, block.indexOf('};'));
  const said = [...refused.matchAll(/: '([^']*)'/g), ...block.matchAll(/HttpError\(\d+, (?:RESUME_REFUSED\[status\] \|\| )?'([^']*)'\)/g)].map(found => found[1]);
  assert.ok(said.length >= 9, said.join(' | '));
  for (const line of said) assert.ok(text.includes(`'${line}':`), line);
});

test('close drains an application still settling after cancellation before releasing SQLite', async t => {
  const { app, add, engine, apply } = await start(t);
  const started = Promise.withResolvers();
  const stopped = Promise.withResolvers();
  const finish = Promise.withResolvers();
  engine.send = async ({ signal }) => {
    signal.addEventListener('abort', () => stopped.resolve(), { once: true });
    started.resolve();
    await finish.promise;
    throw new Error('Controlled shutdown');
  };
  const job = add('drain');
  await apply(job);
  await started.promise;
  const closing = app.close();
  await stopped.promise;
  try {
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.ok(app.db.isOpen, 'DB must remain available until the application has settled');
  } finally { finish.resolve(); await closing; }
  assert.equal(app.db.isOpen, false);
});


const batchRule = (app, options = {}) => app.schedules.create({ kind: 'apply_batch', name: 'Test',
  rule: {kind:'daily',time:'09:00'}, options:{ count:1, ...options } });

test('daily and per-application settings round trip with validation and old schedules gain a default', async t => {
  const { app, call } = await start(t);
  const set = body => call('/api/assistant/settings', {method:'PATCH',body});
  assert.equal((await call('/api/assistant')).body.settings.sentPerDay, 30);
  for (const value of [0, 200.1, 201, 1.5, null, '10']) assert.equal((await set({sentPerDay:value})).status,400);
  for (const value of [1,200]) assert.equal((await set({sentPerDay:value})).body.sentPerDay,value);
  assert.equal((await set({parallel:2})).body.sentPerDay,200);
  const made = batchRule(app);
  app.db.prepare("UPDATE schedules SET options=? WHERE id=?").run(JSON.stringify({...made.options,perApplication:undefined}),made.id);
  const path = '/api/schedules/' + made.id;
  assert.equal((await call(path)).body.options.perApplication,2);
  for (const price of [0.49,20.01,'1']) assert.equal((await call(path, {method:'PATCH',body:{options:{perApplication:price}}})).status,400);
  const body = {options:{perApplication:3.5}};
  assert.equal((await call(path, {method:'PATCH',body})).status,409);
  assert.equal((await call(path, {method:'PATCH',body:{...body,confirm:true}})).status,200);
  assert.equal((await call(path)).body.options.perApplication,3.5);
});

test('a parked job releases the only slot, survives restart, then continues on the original try and permission', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(),'dayjob-hold-'));
  const first = await start(t,{dataDir, site:200});
  await first.call('/api/assistant/settings',{method:'PATCH',body:{parallel:1,sentPerDay:1}});
  for (const name of ['a','b']) first.app.repo.setPostingStatus(first.add(name).id,'saved');
  const rule = batchRule(first.app,{access:'limited',signUp:false,perApplication:3.5});
  const missing = [{label:'Annual salary?',kind:'number'}, {label:'Travel?',kind:'radio'}];
  first.engine.plan = () => [{step:step(10,2)}, {call:['report_application', first.engine.seen.length === 1 ?
    {outcome:'needs-user',kind:'missing',missing} : {outcome:'submitted'}]}];
  first.app.schedules.runNow(rule.id);
  await first.app.schedules.wait();
  const attempts = first.app.assistant.batches.tries(rule.id);
  assert.equal(attempts.length,2);
  const paused = attempts.find(row => row.state === 'parked');
  assert.equal(paused.status,'parked');
  assert.equal(paused.outcome,null);
  assert.equal(paused.endedAt,null);
  assert.deepEqual(paused.parked.missing.map(x => x.label), missing.map(x=>x.label));
  const id = paused.conversationId;
  assert.equal((await first.runs()).find(r=>r.id===id).tryId,paused.id);
  assert.equal(first.app.assistant.batches.sentToday(),1);
  assert.equal(first.app.schedules.get(rule.id).lastResult.parked,1);
  await first.app.close();
  const second = await start(t,{dataDir, site:200});
  t.after(() => fs.rmSync(dataDir,{recursive:true,force:true}));
  const { app, engine, browser, runs, call, until } = second;
  engine.plan = () => [{step:step(5,1)}, {wait:'back'}, {call:['report_application',{outcome:'submitted'}]}];
  const held = (await runs()).find(item => item.id === id);
  assert.equal(held.state,'parked');
  assert.equal(held.parked.missing.length,2);
  assert.equal(held.runId,paused.runId);
  assert.equal(engine.seen.length,0);
  const resume = () => call('/api/assistant/runs/'+id+'/resume',{method:'POST'});
  assert.equal((await resume()).body.run.state,'parked','daily limit still applies');
  assert.equal(engine.seen.length,0);
  await call('/api/assistant/settings',{method:'PATCH',body:{sentPerDay:2}});
  await until(()=>engine.waiting('back'),'continued beyond original target');
  assert.equal((await resume()).status,200);
  const job = app.assistant.conversations.get(id).run;
  assert.equal(job.batch.access,'limited');
  assert.equal(job.batch.signUp,false);
  assert.equal(job.batch.perApplication,3.5);
  assert.equal(engine.seen.length,1);
  assert.equal(browser.calls[0].action,'read');
  assert.equal(browser.calls[0].context.batch.access,'limited');
  assert.match(engine.seen[0].text,/Current application profile/);
  engine.open('back');
  await until(()=>app.assistant.batches.sentToday()===2,'unconfirmed counted once after continuing');
  const rows = app.assistant.batches.tries(rule.id);
  assert.equal(rows.length,2);
  assert.equal(rows.find(x=>x.id===paused.id).steps,2);
  assert.equal(app.schedules.get(rule.id).lastResult.parked,0);
});

test('a blocking human check uses local observations only, with a quiet grace period and one notification', async t => {
  let elapsed = Date.now(), completed = false;
  const notes = [];
  const browser = fakeBrowser({answers:{click(){throw Object.assign(new Error('Human check'), {status:409,parked:{kind:'human'}});}}});
  browser.parkStatus = async () => ({tab:'live',completed,userAction:true});
  const {app,engine,add,runs,until} = await start(t,{browser,site:200,now:()=>new Date(elapsed),notify:item=>notes.push(item)});
  app.repo.setPostingStatus(add('human').id,'saved');
  engine.plan=()=>[{step:step(1,2)},{call:['browser_click',{ref:'e1'}]}];
  app.schedules.runNow(batchRule(app).id);
  await app.schedules.wait();
  const [held] = await runs();
  assert.equal(held.parked.kind,'human');
  assert.equal(held.state, 'parked');
  assert.equal(browser.ended.length,0);
  const notices = () => notes.filter(n=>n.kind==='scheduled-parked').length;
  elapsed += 29000;
  await app.assistant.checkParked();
  assert.equal(notices(),0);
  elapsed += 1001;
  await app.assistant.checkParked();
  await app.assistant.checkParked();
  assert.equal(notices(),1);
  assert.equal(engine.seen.length,1);
  completed = true;
  engine.plan=()=>[{step:step(2,3)},{call:['report_application',{outcome:'submitted'}]}];
  await app.assistant.checkParked();
  await until(()=>app.assistant.batches.sentToday()===1);
  assert.equal(engine.seen.length,2);
  assert.equal(engine.seen[1].conversation,held.id);
  assert.equal(engine.seen[1].conversation, engine.seen[0].conversation);
});

test('a technical review refusal does not park a scheduled application', async t => {
  const browser = fakeBrowser({answers:{click(){throw Object.assign(new Error('FRAME_CHANGED'), {status:409,ends:'needs-user',code:'FRAME_CHANGED'});}}});
  const {app,engine,add,runs} = await start(t,{browser,site:200});
  app.repo.setPostingStatus(add('reread').id,'saved');
  engine.plan=()=>[{call:['browser_click',{ref:'e1'}]},{call:['browser_read',{}]},{call:['report_application',{outcome:'failed'}]}];
  app.schedules.runNow(batchRule(app).id);
  await app.schedules.wait();
  assert.deepEqual(browser.calls.map(c=>c.action),['click','read']);
  assert.equal((await runs())[0].outcome,'failed');
});

test('a challenge appearing after dispatch cannot send a second request or consume two slots', async t => {
  const { createLedger } = await import('../server/review/ledger.mjs');
  const browser = fakeBrowser();
  const {app,engine,add,runs,call} = await start(t,{browser,site:200});
  const item = add('dispatched');
  app.repo.setPostingStatus(item.id,'saved');
  const ledger = createLedger(app.db);
  let sends = 0;
  browser.answers.click = () => {
    const intent = ledger.reserve({postingId:item.id,batch:true},undefined,{local:true});
    sends++;
    ledger.unconfirmed(intent,true);
    throw Object.assign(new Error('Human verification'),{status:409,parked:{kind:'human'}});
  };
  engine.plan = () => [{step:step(10,2)}, {call:['browser_click',{ref:'e12'}]}];
  const rule = batchRule(app);
  app.schedules.runNow(rule.id);
  await app.schedules.wait();
  const [held] = await runs();
  assert.equal(held.state,'parked');
  assert.equal(sends,1);
  assert.equal((await call('/api/assistant/runs/'+held.id+'/resume',{method:'POST'})).body.run.outcome,'unconfirmed');
  assert.equal(app.assistant.batches.sentToday(),1);
  assert.equal(app.assistant.batches.tries(rule.id).length,1);
  assert.equal(engine.seen.length,1);
  assert.equal(sends,1);
});

test('a scheduled job makes progress past 80 steps and hits the 300 step fallback', async t => {
  let page = 0;
  const browser = fakeBrowser({answers:{read:()=>({page:{url:'https://example.test/application/'+(++page)}})}});
  const {app,add,runs,engine} = await start(t,{browser,site:200,language:'en'});
  app.repo.setPostingStatus(add('long-form').id,'saved');
  engine.plan = () => Array.from({length:305},()=>({step:step(1,1),call:['browser_read',{}]}));
  app.schedules.runNow(batchRule(app).id);
  await app.schedules.wait();
  const [done] = await runs();
  assert.equal(done.steps,300);
  assert.equal(done.outcome,'limit');
  assert.equal(done.reason,'It stopped at the limit of 300 steps.');
  assert.equal(page,299);
});

test('the per-application price, unlike the run budget, follows the paused job across turns', async t => {
  const {app,add,call,runs,engine,until} = await start(t,{site:200,language:'en'});
  app.repo.setPostingStatus(add('small-budget').id,'saved');
  const rule = batchRule(app,{perApplication:0.5,budget:10});
  engine.plan = () => [{step:step(100,10)},{call:['report_application',{outcome:'needs-user',kind:'sso'}]}];
  app.schedules.runNow(rule.id);
  await app.schedules.wait();
  const [held] = await runs();
  assert.equal(held.state,'parked');
  engine.plan = () => [{step:step(2000000,10)},{call:['browser_click',{ref:'e12'}]}];
  await call('/api/assistant/runs/'+held.id+'/resume',{method:'POST'});
  await until(async () => (await runs())[0].state==='done');
  const [done] = await runs();
  assert.equal(done.steps,2);
  assert.equal(done.outcome,'limit');
  assert.equal(done.reason,'It stopped at the cost limit of $0.50.');
  assert.equal(app.assistant.batches.tries(rule.id).length,1);
  assert.equal(app.assistant.batches.sentToday(),0);
});


async function parkedApplication(t) {
  // Simulate extra local properties on a desktop field. None belong in waiting metadata.
  const missing = [{ id: 'q1', label: 'Available to travel?', kind: 'radio', required: true,
    value: 'private-manual-value', answer: 'private-manual-answer' }];
  const browser = fakeBrowser({ answers: {
    click() { throw Object.assign(new Error('Required question'), { status: 409, parked: { kind: 'missing', missing } }); },
    read: { text: 'Current fixture form', elements: [] },
  } });
  const fixture = await start(t, { browser, site: 200, language: 'zh' });
  const { app, engine, add, runs } = fixture;
  const job = add('answer');
  app.repo.setPostingStatus(job.id, 'saved');
  const rule = batchRule(app, { access: 'limited', signUp: false, perApplication: 1.75 });
  engine.plan = () => [{ step: step(10, 2) }, { call: ['browser_click', { ref: 'e1' }] }];
  app.schedules.runNow(rule.id);
  await app.schedules.wait();
  const [held] = await runs();
  assert.equal(held.state, 'parked');
  return { ...fixture, job, held, rule };
}

test('GET and live expose the same parked run, without an active stream or private field values', async t => {
  const { app, held, live, call, rule, engine } = await parkedApplication(t);
  const conversation = app.assistant.conversations.get(held.id);
  assert.equal(conversation.flight, null);
  const get = await call('/api/assistant/conversations/' + held.id);
  assert.equal(get.status, 200);
  const events = await live(held.id);
  assert.deepEqual(events.map(event => event.type), ['snapshot']);
  const [attempt] = (await call('/api/schedules/' + rule.id + '/tries')).body.tries;
  for (const chat of [get.body, events[0].conversation]) {
    assert.equal(chat.busy, false);
    assert.equal(chat.stopping, false);
    assert.equal(chat.run.state, 'parked');
    assert.deepEqual(chat.run.parked, held.parked);
  }
  assert.deepEqual(attempt.parked, held.parked);
  assert.equal(held.parked.kind, 'missing');
  const [field] = held.parked.missing;
  assert.equal(held.parked.missing.length, 1);
  assert.deepEqual(Object.keys(field).sort(), ['id', 'kind', 'label', 'required']);
  assert.equal(field.label, 'Available to travel?');
  assert.doesNotMatch(JSON.stringify([get.body, events, attempt]), /private-manual/);
  assert.equal(conversation.listeners.size, 0);
  assert.equal(engine.seen.length, 1);
});

test('answering a parked application resumes the same scheduled try once, even with a Continue click', async t => {
  const { app, held, engine, talk, until, call, browser, rule, over, job } = await parkedApplication(t);
  const message = 'Please preserve my edits. I can travel on Fridays.';
  engine.plan = () => [{ wait: 'reading-answer' }, { call: ['report_application', { outcome: 'submitted' }] }];
  const chat = await talk(message, held.id);
  assert.equal(chat.run.state, 'working');
  await until(() => engine.waiting('reading-answer'));
  const again = await call('/api/assistant/runs/' + held.id + '/resume', { method: 'POST' });
  assert.equal(again.status, 200);
  assert.equal(again.body.run.resumed, 1);
  const { run } = app.assistant.conversations.get(held.id);
  assert.equal(run.batch.scheduleId, rule.id);
  assert.equal(run.batch.tryId, held.tryId);
  assert.equal(run.batch.access, 'limited');
  assert.equal(run.batch.signUp, false);
  assert.equal(run.batch.perApplication, 1.75);
  assert.equal(engine.seen.length, 2);
  const resumed = engine.seen[1];
  assert.equal(resumed.conversation, held.id);
  assert.equal(resumed.text.split(message).length - 1, 1);
  assert.ok(resumed.text.indexOf(message) < resumed.text.indexOf('Current application profile:'));
  assert.match(resumed.text, /Current fixture form/);
  assert.doesNotMatch(resumed.text, /private-manual/);
  assert.deepEqual(browser.calls.map(c => c.action), ['click', 'read']);
  assert.equal(browser.calls[1].context.batch.access, 'limited');
  engine.open('reading-answer');
  await over(job);
  assert.equal(app.assistant.batches.tries(rule.id).length, 1);
  assert.equal(app.assistant.batches.sentToday(), 1);
  assert.equal(engine.seen.length, 2);
  const saved = (await call('/api/assistant/conversations/' + held.id)).body;
  assert.deepEqual(saved.turns.filter(x => x.role === 'user' && x.text.includes(message)).map(x => x.text), [message]);
});

test('a second chat request during the continuation joins its inbox and does not end live followers', async t => {
  const { app, held, engine, talk, live, until, over, job } = await parkedApplication(t);
  const received = [];
  engine.plan = () => [{ wait: 'first-answer' }, { readInbox: received }, { call: ['report_application', { outcome: 'submitted' }] }];
  await talk('I can travel.', held.id);
  await until(() => engine.waiting('first-answer'));
  const following = live(held.id);
  await until(() => app.assistant.conversations.get(held.id).listeners.size === 1);
  await talk('Up to two days a week.', held.id);
  engine.open('first-answer');
  const events = await following;
  await over(job);
  assert.equal(events.at(-1).conversation.run.state, 'done');
  assert.deepEqual(received, ['Up to two days a week.']);
  assert.equal(engine.seen.length, 2);
  assert.equal(app.assistant.batches.sentToday(), 1);
});

test('answers queued behind another application are delivered together without taking another slot', async t => {
  const { app, held, engine, talk, call, add, apply, until, over, job, rule } = await parkedApplication(t);
  await call('/api/assistant/settings', { method: 'PATCH', body: { parallel: 1 } });
  engine.plan = ({conversation}) => conversation === held.id
    ? [{call: ['report_application', {outcome:'submitted'}]}]
    : [{wait: 'other-job'}];
  await apply(add('other'));
  await until(() => engine.waiting('other-job'));
  for (const text of ['Travel is fine.', 'Please use the new address.']) {
    const chat = await talk(text, held.id);
    assert.equal(chat.run.state, 'queued');
    assert.equal(chat.run.resumed, 1);
  }
  assert.equal(engine.seen.length, 2);
  engine.open('other-job');
  await over(job);
  const requests = engine.seen.filter(turn => turn.conversation === held.id);
  assert.equal(requests.length, 2);
  assert.match(requests[1].text, /Travel is fine\.[^]*Please use the new address\./);
  assert.equal(app.assistant.batches.tries(rule.id).length, 1);
});

test('two answers while the daily limit is full wait and reach one continuation in order', async t => {
  const { app, held, engine, talk, call, until, job, over, rule, browser } = await parkedApplication(t);
  const setLimit = sentPerDay => call('/api/assistant/settings', { method: 'PATCH', body: { sentPerDay } });
  await setLimit(1);
  const at = new Date().toISOString();
  app.db.prepare(`INSERT INTO batch_tries (schedule_id, posting_id, outcome, started_at, ended_at)
    VALUES ('other', 'other-job', 'submitted', ?, ?)`).run(at, at);
  const accepted = [];
  browser.acceptAnswers = async id => { accepted.push(id); };
  const first = 'Available on Fridays.';
  const second = 'Also on Tuesdays.';
  for (const answer of [first, second]) {
    const { run, busy } = await talk(answer, held.id);
    assert.equal(run.state, 'parked');
    assert.equal(run.reason, '已准备继续，正在等可用名额');
    assert.equal(run.parked.ready, true);
    assert.equal(app.assistant.batches.tries(rule.id)[0].parked.ready, true);
    assert.deepEqual(accepted, [held.id]);
    assert.equal(busy, false);
  }
  assert.equal(engine.seen.length, 1);
  engine.plan = () => [{ call: ['report_application', { outcome: 'submitted' }] }];
  await setLimit(2);
  await until(() => engine.seen.length === 2);
  await over(job);
  const text = engine.seen[1].text;
  assert.ok(text.includes(first) && text.indexOf(first) < text.indexOf(second));
  assert.deepEqual(accepted, [held.id], 'releasing quota must not capture a later version of the form');
  assert.equal(engine.seen.length, 2);
  assert.equal(app.assistant.batches.tries(rule.id).length, 1);
  assert.equal(app.assistant.batches.sentToday(), 2);
});


test('a repeated background clearance on the same page waits instead of launching more model calls', async t => {
  const browser = fakeBrowser();
  let pageKey = 'first', kind = 'human', userAction = false;
  browser.parkStatus = async () => ({ tab: 'live', completed: true, userAction, pageKey });
  const { app, add, engine, runs, until } = await start(t, { browser, site: 200 });
  app.repo.setPostingStatus(add('repeated-check').id, 'saved');
  engine.plan = () => [{ step: step(2, 1) }, { call: ['report_application', { outcome: 'needs-user', kind }] }];
  app.schedules.runNow(batchRule(app).id);
  await app.schedules.wait();
  const [held] = await runs();
  const run = app.assistant.conversations.get(held.id).run;
  const progress = async expected => {
    await app.assistant.checkParked();
    await until(() => run.state === 'parked' && engine.seen.length === expected);
    assert.ok(!run.parked.ready);
  };
  await progress(2);
  await app.assistant.checkParked();
  await app.assistant.checkParked();
  assert.equal(run.resumed, 1, 'a passive token is not a second user action');
  assert.equal(engine.seen.length, 2);
  pageKey = 'next';
  kind = 'assessment';
  await progress(3);
  await progress(4);
  await app.assistant.checkParked();
  assert.equal(run.resumed, 3);
  userAction = true;
  await progress(5);
});

test('a single automatic continuation preserves the no-progress count', async t => {
  const browser = fakeBrowser();
  browser.parkStatus = async () => ({ tab:'live', completed:true, userAction:false, pageKey:'same' });
  const { app, add, engine, runs, until } = await start(t, { browser, site: 200 });
  app.repo.setPostingStatus(add('stagnant').id, 'saved');
  engine.plan = () => [{ call: ['browser_read', {}] }, ...Array.from({length: 4}, () => ({step: step(2,1)})),
    { call:['report_application',{outcome:'needs-user',kind:'human'}] }];
  app.schedules.runNow(batchRule(app).id);
  await app.schedules.wait();
  const [held] = await runs();
  const run = app.assistant.conversations.get(held.id).run;
  const before = run.batch.stagnant;
  assert.ok(before > 0);
  await app.assistant.checkParked();
  await until(() => run.state === 'parked' && engine.seen.length === 2);
  assert.equal(run.batch.stagnant, before + 4);
});

test('automatic clearance delayed by quota does not announce user readiness', async t => {
  const { app, add, engine, runs, call, browser, until } = await start(t, { site:200 });
  app.repo.setPostingStatus(add('auto-wait').id, 'saved');
  browser.parkStatus = async () => ({ tab:'live', completed:true, userAction:false, pageKey:'one' });
  engine.plan = () => [{call:['report_application',{outcome:'needs-user',kind:'human'}]}];
  const rule = batchRule(app);
  app.schedules.runNow(rule.id);
  await app.schedules.wait();
  await call('/api/assistant/settings', { method:'PATCH', body:{sentPerDay:1} });
  const at = new Date().toISOString();
  app.db.prepare(`INSERT INTO batch_tries (schedule_id, posting_id, outcome, started_at, ended_at)
    VALUES ('other', 'other-job', 'submitted', ?, ?)`).run(at, at);
  await app.assistant.checkParked();
  const [run] = await runs();
  const read = () => app.assistant.batches.tries(rule.id)[0].parked;
  assert.ok(!run.parked.ready && !read().ready);
  const resumed = await call('/api/assistant/runs/' + run.id + '/resume', {method:'POST'});
  assert.equal(resumed.body.run.parked.ready, true);
  assert.equal(read().ready, true);
  assert.equal(engine.seen.length, 1);
  // No automatic continuation actually ran before the user took over.
  await call('/api/assistant/settings', { method:'PATCH', body:{sentPerDay:2} });
  const current = app.assistant.conversations.get(run.id).run;
  await until(() => current.state === 'parked' && engine.seen.length === 2);
  assert.ok(!read().ready);
  await app.assistant.checkParked();
  assert.equal(current.resumed, 2);
  await until(() => current.state === 'parked' && engine.seen.length === 3);
  await app.assistant.checkParked();
  assert.equal(current.resumed, 2);
});

test('one local answer capture precedes simultaneous Continue and chat requests', async t => {
  const { app, held, engine, talk, call, until, browser, over, job } = await parkedApplication(t);
  let captures = 0;
  const release = Promise.withResolvers();
  browser.acceptAnswers = async id => {
    assert.equal(id, held.id);
    captures++;
    await release.promise;
  };
  engine.plan = () => [{wait:'accepted'}, {call:['report_application',{outcome:'submitted'}]}];
  const resume = call('/api/assistant/runs/' + held.id + '/resume', {method:'POST'});
  await until(() => captures || engine.waiting('accepted'));
  const reply = talk('Please use my answer.', held.id);
  try {
    assert.equal(captures, 1);
    const conversation = app.assistant.conversations.get(held.id);
    await until(() => conversation.waitingMessages?.length === 1);
    await app.assistant.checkParked();
    assert.equal(engine.seen.length, 1);
  } finally {
    release.resolve();
    await Promise.all([resume, reply]);
  }
  await until(() => engine.waiting('accepted'));
  assert.equal(captures, 1);
  assert.equal(engine.seen.length, 2);
  assert.match(engine.seen[1].text, /Please use my answer/);
  engine.open('accepted');
  await over(job);
});

test('a repeated tool parse error ends a single scheduled attempt as technical', async t => {
  const { AssistantError } = await import('../server/assistant/prompt.mjs');
  const {app,add,engine} = await start(t,{site:200});
  const job=add('parse-error');
  app.repo.setPostingStatus(job.id,'saved');
  let requests=0;
  engine.send=async ({onStep,onRound})=>{
    requests++;
    onRound();
    onStep({model:'fixture',usage:step(12,2)});
    throw new AssistantError('tool-parse','RAW_TOOL_FIXTURE');
  };
  const rule = batchRule(app);
  app.schedules.runNow(rule.id);
  await app.schedules.wait();
  const result=app.schedules.get(rule.id).lastResult;
  assert.equal(requests,2);
  assert.equal(result.tried,0);
  assert.equal(result.failed,1);
  const rows=app.db.prepare('SELECT * FROM batch_tries').all();
  assert.equal(rows.length,1);
  assert.equal(rows[0].did,'technical');
  assert.doesNotMatch(rows[0].reason,/RAW_TOOL_FIXTURE/);
});
