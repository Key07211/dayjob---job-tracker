// A run's sent application reaches the applications list (plan: batch-access A10 to A12). A10: what an application's
// own run sends is recorded for that run's posting and nothing else. A11: a schedule's application said to be sent
// with no confirmation seen is listed as 待核实, with 已核实 and 没投出. A12: a schedule's sends are recorded whatever
// 自动收录 says. No model, site or mailbox: the engines and the Dayjob browser are stand-ins, and where the rule lives
// in the desktop browser (desktop/browser.cjs) it is read from the source here and driven in the smoke test.
process.env.TZ = 'America/Los_Angeles';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { BATCH_DEFAULTS } from '../server/jobs/schedule-rules.mjs';
import { fakeBrowser } from './assistant-stand-ins.mjs';

const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const source = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

function standIn(id) {
  const engine = {
    id, seen: [], apply: null,
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send({ id: key, text, callTool, onRound, onText, onStep = () => {}, signal }) {
      const said = text.split(/<\/earlier_conversation>|<\/dayjob_note>/).at(-1).trim();
      engine.seen.push({ key, said });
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

async function start(t, { browser = fakeBrowser() } = {}) {
  const engine = standIn('claude-cli');
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), log: () => {},
    notify: () => {}, detectJobspy: async () => ({ available: false }),
    fetch: async () => new Response('<h1>Data Analyst</h1>', { status: 200, headers: { 'content-type': 'text/html' } }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('No scoring in these tests.'); } } },
    assistantEngines: { 'claude-cli': engine, 'anthropic-api': standIn('anthropic-api') }, browser });
  t.after(() => app.close());
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const headers = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const call = async (pathname, { method = 'GET', body, mcp = false } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: { ...(method === 'GET' ? {} : headers), ...(mcp ? { 'x-dayjob-client': 'mcp' } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  await call('/api/assistant/settings', { method: 'PATCH', body: { engine: 'claude-cli', helper: 'off' } });
  const add = (key, { site = 'linkedin', saved = true } = {}) => {
    const item = app.repo.upsertPosting(posting({ site, externalId: key, title: `Data Analyst ${key}`, company: `Company ${key}`, jobUrl: `https://board.example.test/jobs/${key}`, description: 'SQL.' }));
    if (saved) app.repo.setPostingStatus(item.id, 'saved');
    return app.repo.getPosting(item.id);
  };
  return { app, engine, call, add };
}
const batchBody = (options = {}) => ({ kind: 'apply_batch', name: 'Apply every morning', rule: { kind: 'daily', time: '09:00' }, options: { ...BATCH_DEFAULTS, count: 1, ...options }, confirm: true });
const countPostings = app => app.db.prepare('SELECT COUNT(*) AS n FROM postings').get().n;

// ---------- A10: trackApplied with the run's posting ----------
test('a send by an application\'s run is recorded for its posting alone: no address search, no new posting, never unsure; already only for that one', async t => {
  const { app, add } = await start(t);
  const mine = add('mine');
  const other = add('other');
  const before = countPostings(app);
  // The tab went from the board to the employer's site, whose page names another job (and is another posting's).
  const sent = app.trackApplied({ postingId: mine.id, by: 'assistant', urls: ['https://employer.example.test/apply/thanks', other.jobUrl],
    draft: { structured: true, title: 'Senior Platform Engineer', company: 'Employer Inc', url: 'https://employer.example.test/job/77' }, words: 'Thank you for applying to Employer Inc', page: 'https://employer.example.test/apply' });
  assert.equal(sent.status, 'recorded');
  assert.equal(sent.posting.id, mine.id);
  assert.equal(countPostings(app), before, 'no posting was made');
  assert.equal(app.repo.applicationForPosting(mine.id).id, sent.application.id);
  assert.equal(app.repo.applicationForPosting(other.id), null);
  assert.equal(app.repo.getPosting(mine.id).status, 'applied');
  // Again: already, for that same posting, even with another posting's address first in the trail.
  const again = app.trackApplied({ postingId: mine.id, by: 'assistant', urls: [other.jobUrl] });
  assert.deepEqual([again.status, again.posting.id, again.application.id], ['already', mine.id, sent.application.id]);
  // Another posting that has an application is not "already" for this one.
  const third = add('third');
  app.trackApplied({ postingId: other.id, by: 'assistant' });
  assert.equal(app.trackApplied({ postingId: third.id, by: 'assistant', urls: [other.jobUrl] }).posting.id, third.id);
  // Words that name nothing still record it (never unsure); a posting that is gone is unknown.
  const fourth = add('fourth');
  assert.equal(app.trackApplied({ postingId: fourth.id, by: 'assistant', words: 'Thanks!' }).status, 'recorded');
  assert.equal(app.trackApplied({ postingId: 'nothing-here', by: 'assistant', urls: [other.jobUrl] }).status, 'unknown');
  // Without a posting id (the user by hand, Claude over MCP) it goes by address and words, as before.
  const loose = add('loose');
  assert.equal(app.trackApplied({ urls: [loose.jobUrl], words: 'nothing that names it' }).status, 'unsure');
  assert.equal(app.trackApplied({ urls: [loose.jobUrl], words: `Thanks for applying to ${loose.company}` }).status, 'recorded');
});

test('a run ends submitted only when its own posting has an application; a send recorded elsewhere does not count', async t => {
  const holder = {};
  const stray = { id: null };
  const browser = fakeBrowser({
    open: () => ({ opened: true }),
    // The send of the job "right" is recorded as the browser records a run's: for the run's posting. The job "wrong"
    // stands for 0.72.0's fault: a tool says recorded, for an application made on another posting.
    click: (input, context) => {
      if (input.ref === 'e2') {
        const made = holder.app.repo.createApplication({ postingId: stray.id, company: 'Elsewhere', title: 'Other', followUpDays: 7, source: 'auto' });
        return { clicked: { ref: 'e2', role: 'button', name: 'Submit' }, allowed: 'schedule', recorded: { applicationId: made.id } };
      }
      const made = holder.app.trackApplied({ postingId: context.run.postingId, by: 'assistant' });
      return { clicked: { ref: 'e1', role: 'button', name: 'Submit' }, allowed: 'schedule', recorded: { applicationId: made.application.id } };
    },
  });
  const { app, engine, call, add } = await start(t, { browser });
  holder.app = app;
  const right = add('right');
  const wrong = add('wrong');
  stray.id = add('stray', { saved: false }).id;
  engine.apply = async (job, { use }) => {
    const id = job.includes('right') ? right.id : wrong.id;
    await use('open_application', { id });
    await use('browser_click', { ref: job.includes('right') ? 'e1' : 'e2' });
    await use('report_application', { outcome: 'submitted' });
  };
  for (const job of [right, wrong]) {
    const started = await call('/api/assistant/applications', { method: 'POST', body: { postingId: job.id } });
    const id = started.body.run.id;
    for (let tries = 0; tries < 100 && app.assistant.conversations.get(id).run.state !== 'done'; tries += 1) await new Promise(resolve => setTimeout(resolve, 20));
  }
  const outcome = job => [...app.assistant.conversations.values()].find(item => item.run?.postingId === job.id).run.outcome;
  assert.equal(outcome(right), 'submitted');
  assert.ok(app.repo.applicationForPosting(right.id));
  assert.equal(outcome(wrong), 'unconfirmed', 'its own posting has none');
  assert.equal(app.repo.applicationForPosting(wrong.id), null);
  // The invariant: every run that ended submitted has an application for its posting.
  for (const conversation of app.assistant.conversations.values()) {
    if (conversation.run?.outcome === 'submitted') assert.ok(app.repo.applicationForPosting(conversation.run.postingId), conversation.run.postingId);
  }
});

// ---------- A11: 待核实 in the list ----------
test('a schedule\'s unconfirmed application is listed as to be checked, its reminder held; Confirmed takes the mark away, Not sent removes it and lets a batch try again', async t => {
  const { app, engine, call, add } = await start(t);
  const job = add('maybe');
  engine.apply = async (name, { use }) => {
    await use('open_application', { id: job.id });
    await use('report_application', { outcome: 'submitted' });
  };
  const made = (await call('/api/schedules', { method: 'POST', body: batchBody({ scope: ['saved'] }) })).body;
  app.schedules.runNow(made.id);
  await app.schedules.wait();
  const [tried] = app.assistant.batches.tries(made.id);
  assert.equal(tried.outcome, 'unconfirmed');
  const listed = (await call('/api/applications')).body.find(item => item.postingId === job.id);
  assert.ok(listed, 'it is in the applications list');
  assert.ok(listed.toCheckAt);
  assert.equal(listed.nextFollowUpAt, null, 'the follow-up reminder waits');
  assert.match(app.repo.getApplication(listed.id).events[0].note, /no confirmation|没看到/);
  assert.deepEqual(tried.application, { id: listed.id, status: 'unconfirmed', toCheck: true });
  assert.equal(tried.status,'unconfirmed');
  assert.equal((await call('/api/assistant/runs')).body.runs.find(r=>r.id===tried.conversationId).status,'unconfirmed');
  assert.equal((await call('/api/applications?status=unconfirmed')).body[0].status,'unconfirmed');
  assert.equal((await call('/api/applications?status=applied')).body.length,0);
  assert.ok((await call('/api/bootstrap')).body.applicationStatuses.includes('unconfirmed'));
  const pendingCard = (await app.assistant.tools.run('list_applications',{status:'unconfirmed'})).result.applications[0];
  assert.equal(pendingCard.status,'unconfirmed');
  assert.equal(pendingCard.appliedAt,null);
  assert.equal(pendingCard.toCheckAt,listed.toCheckAt);
  const jobCard = (await app.assistant.tools.run('list_postings',{status:'unconfirmed'})).result;
  assert.equal(jobCard.postings[0].status,'unconfirmed');
  const lookup = (await call('/api/postings/lookup?url=' + encodeURIComponent(job.jobUrl))).body.posting;
  assert.deepEqual(lookup.application, {id:listed.id, status:'unconfirmed', appliedAt:null, toCheckAt:listed.toCheckAt});
  const edit = await app.assistant.tools.run('update_application',{id:listed.id,status:'oa'});
  assert.equal(edit.result.status,'oa');
  assert.equal(edit.result.toCheckAt,null);
  await edit.undo();
  assert.equal(app.repo.getApplication(listed.id).toCheckAt, listed.toCheckAt);
  assert.equal(app.repo.getApplication(listed.id).status, 'unconfirmed');
  assert.equal(app.assistant.batches.sentToday(),1);
  // The run's counts stay as they were: one to check, none sent.
  assert.deepEqual([app.schedules.get(made.id).lastResult.sent, app.schedules.get(made.id).lastResult.unconfirmed], [0, 1]);
  // Not sent: only by the user, only for one to check.
  assert.equal((await call(`/api/applications/${listed.id}/not-sent`, { method: 'POST', mcp: true })).status, 403);
  const gone = await call(`/api/applications/${listed.id}/not-sent`, { method: 'POST' });
  assert.equal(gone.status, 200);
  assert.equal(app.repo.applicationForPosting(job.id), null);
  assert.equal(app.repo.getPosting(job.id).status, 'saved');
  assert.equal(app.assistant.batches.tries(made.id)[0].again, true, 'a batch may try it again');
  // Once more, and this time it went: Confirmed.
  app.schedules.runNow(made.id);
  await app.schedules.wait();
  const second = app.repo.applicationForPosting(job.id);
  assert.ok(second?.toCheckAt);
  // Confirmed is the user's word on what they saw on the site: not over MCP either (R4).
  assert.equal((await call(`/api/applications/${second.id}/confirm`, { method: 'POST', mcp: true })).status, 403);
  assert.ok(app.repo.getApplication(second.id).toCheckAt, 'still to check');
  const confirmed = await call(`/api/applications/${second.id}/confirm`, { method: 'POST' });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.toCheckAt, null);
  assert.ok(Date.parse(confirmed.body.nextFollowUpAt) > Date.now(), 'the reminder starts now');
  assert.equal(app.assistant.batches.tries(made.id)[0].application.toCheck, false);
  const [newer, older] = app.assistant.batches.tries(made.id);
  assert.deepEqual([newer.status,newer.outcome,newer.application.status], ['sent','unconfirmed','applied']);
  assert.deepEqual([older.status,older.outcome,older.application],['unfinished','unconfirmed',null]);
  const current = (await call('/api/assistant/runs')).body.runs.find(r=>r.id===newer.conversationId);
  assert.deepEqual([current.status,current.outcome],['sent','unconfirmed']);
  assert.equal((await call(`/api/applications/${second.id}/not-sent`, { method: 'POST' })).status, 409, 'a confirmed application is not "not sent"');
  // A later stage says it was sent: the mark goes with it.
  const third = add('third');
  const marked = app.repo.createApplication({ postingId: third.id, company: 'C', title: 'T', followUpDays: 7, source: 'auto', toCheck: true });
  assert.equal(marked.nextFollowUpAt, null);
  assert.equal(app.repo.updateApplication(marked.id, { status: 'interview' }).toCheckAt, null);
  // An application to check that the browser then sees confirmed is confirmed by it.
  const fourth = add('fourth');
  const held = app.repo.createApplication({ postingId: fourth.id, company: 'C', title: 'T', followUpDays: 7, source: 'auto', toCheck: true });
  const pending = app.trackApplied({ urls: [fourth.jobUrl] });
  assert.equal(pending.status, 'already');
  assert.equal(pending.confirmed, false);
  const seen = app.trackApplied({ postingId: fourth.id, by: 'assistant' });
  assert.equal(seen.confirmed, true);
  assert.deepEqual([seen.status, seen.application.id, app.repo.getApplication(held.id).toCheckAt], ['recorded', held.id, null]);
  // Applications of the user's own runs are not marked: an unconfirmed one of theirs makes no application.
  const own = add('own');
  const started = await call('/api/assistant/applications', { method: 'POST', body: { postingId: own.id } });
  engine.apply = async (name, { use }) => { await use('open_application', { id: own.id }); await use('report_application', { outcome: 'submitted' }); };
  for (let tries = 0; tries < 100 && app.assistant.conversations.get(started.body.run.id).run.state !== 'done'; tries += 1) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(app.repo.applicationForPosting(own.id), null);
});

test('the list, the application\'s page and the run\'s tries show 待核实 with 已核实 and 没投出, in both languages', () => {
  const view = source('src/dayjob/ApplicationsView.jsx');
  assert.match(view, /isUnconfirmed\(item\) \? \(\s*<div className="banner to-check">/);
  assert.match(view, /data-check="confirm" onClick=\{\(\) => checked\('confirm'\)\}[^]*?\{t\('已核实', 'Confirmed'\)\}/);
  assert.match(view, /data-check="not-sent" onClick=\{\(\) => checked\('not-sent'\)\}[^]*?\{t\('没投出', 'Not sent'\)\}/);
  assert.match(source('src/dayjob/format.js'), /zh: \{ unconfirmed: '待核实', applied:/);
  assert.match(source('src/dayjob/format.js'), /en: \{ unconfirmed: 'To check', applied:/);
  const schedules = source('src/dayjob/SchedulesView.jsx');
  assert.match(schedules, /item\.outcome === 'unconfirmed' && item\.application\?\.toCheck \? \(/);
  // After either button the try says how it was settled (R3), and a try that ended without sending but whose job
  // has an application since says so (A13).
  assert.match(schedules, /item\.outcome === 'unconfirmed' && item\.application && !item\.application\.toCheck\) return t\('已核实', 'Confirmed'\)/);
  assert.match(schedules, /item\.outcome === 'unconfirmed' && !item\.application && item\.again\) return t\('没投出 · 可再试', 'Not sent · may try again'\)/);
  assert.match(schedules, /\$\{words\} · \$\{t\('已投出', 'Sent since'\)\}/);
  assert.match(schedules, /\/api\/applications\/\$\{encodeURIComponent\(item\.application\.id\)\}\/\$\{how\}/);
  assert.match(source('src/dayjob/server-text.js'), /'Only an application that is still to be checked can be marked as not sent\.': '/);
});

// ---------- A10 and A12 in the desktop browser ----------
test('the desktop browser gives a run\'s posting to what it records, and records a schedule\'s sends whatever 自动收录 says', () => {
  const browser = source('desktop/browser.cjs');
  // Who sent it comes from the context Dayjob gives a tool (index.mjs), never from the page or the model.
  assert.match(source('server/assistant/index.mjs'), /\.\.\.\(conversation\.run\?\.postingId \? \{ postingId: conversation\.run\.postingId \} : \{\}\), group: groupFor\(conversation\) \} \};/);
  assert.match(browser, /tab\.applying = context\?\.run\?\.postingId \? \{ postingId: String\(context\.run\.postingId\), batch: Boolean\(context\.batch\), run: String\(context\.run\.key \|\| ''\) \} : null;/);
  assert.match(browser, /const tracks = tab => Boolean\(track && tab && \(autoTrack \|\| tab\.applying\?\.batch\)\);/);
  assert.match(browser, /async function watchAppliedNow\(tab = active, own = false\) \{\n    if \(!tracks\(tab\) \|\|/);
  assert.match(browser, /const tracking = tracks\(tab\);/);
  assert.match(browser, /track\.applied\(forPosting \? \{ postingId: forPosting, urls, draft, by, page \} : \{ urls, draft, by, \.\.\.\(open\.own \? \{\} : \{ words \}\), page \}\)/);
  // Every send of a tool is followed with its context: a click, a typed Enter, a key.
  assert.equal((browser.match(/await afterSend\(standing\(context\) \|\| tab, sender\(context\), [^;]*, context(?:, [^;]*)?\)/g) || []).length, 3);
  // The page's confirmation is still the browser's own to see: the posting stands in only for the form.
  assert.match(browser, /if \(!open && confirmed && forPosting && news\) open = /);
});

// ---------- R1, R2 and A13 in the desktop browser (the smoke's records part plays them on pages) ----------
test('a run\'s send counts only when the page\'s word is news; the tab\'s posting is set from open on and dropped when done or taken over', () => {
  const browser = source('desktop/browser.cjs');
  // R1: an application's run looks before it sends, whatever 自动收录 says; words the page said before at the same
  // place are no sign.
  assert.match(browser, /await lastLook\(tab, Boolean\(context\?\.run\?\.postingId\)\);/);
  assert.match(browser, /if \(!track \|\| !\(autoTrack \|\| force \|\| tab\.applying\) \|\| !tabs\.includes\(tab\)\) return;/);
  assert.match(browser, /const news = seen\.here \|\| before \|\| moved;/);
  assert.match(browser, /const prior = tab\.saidBefore \?\? before\?\.said \?\? open\?\.said;/);
  assert.match(browser, /const confirmed = at && Date\.now\(\) - at < SENT_MS && receipts\.accepts\(seen, prior, !!tab\.advancedAt\);/);
  // The look that decides is one made before the send, where it was sent from: a look at the page the site answered
  // with (did-stop-loading) does not take its place (R5).
  assert.match(browser, /tab\.looks\.find\(item => item\.at <= at && at - item\.at < SENT_MS && pageSpot\(item\.url\) === pageSpot\(tab\.sentFrom\)\)/);
  // The address compare has a name of its own: google-way.cjs's placeOf (Google's way back to the site) is another thing.
  assert.match(browser, /const pageSpot = url =>/);
  assert.equal((browser.match(/\bconst placeOf\b|\bfunction placeOf\b/g) || []).length, 0);
  assert.equal((browser.match(/await beforeSend\(tab, sender\(context\), context\);/g) || []).length, 3);
  // A13: the tab is the posting's from open on, and a tab a run's page opens carries it along.
  assert.match(browser, /remember\(tab, target\);\n      applyingFrom\(tab, context\);/);
  assert.match(browser, /if \(run\) \{ run\.tabs\.push\(tab\); tab\.applying = from\.applying \? \{ \.\.\.from\.applying \} : null;/);
  // A hand's send in a schedule's tab is recorded only with 自动收录 on.
  assert.match(browser, /if \(went && !\(autoTrack \|\| byRun\)\) \{ tab\.sentAt = tab\.advancedAt = 0;/);
  assert.match(browser, /if \(!went \|\| !\(autoTrack \|\| byRun\)\) \{\n        noteForm\(tab, url, seen\);\n        return null;/);
  // R2: dropped once recorded or already, when another tool sends there, and when the tab shows another posting's page.
  assert.match(browser, /if \(forPosting && \['recorded', 'already', 'unknown'\]\.includes\(outcome\?\.status\)\) doneApplying\(forPosting\);/);
  assert.match(browser, /if \(context\) applyingFrom\(tab, context\);/);
  assert.match(browser, /if \(other\?\.id && String\(other\.id\) !== tab\.applying\?\.postingId\) tab\.applying = null;/);
});
