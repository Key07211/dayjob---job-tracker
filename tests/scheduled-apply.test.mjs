import { ASSISTANT_ENGINES } from '../server/jobs/scoring/models.mjs';
// 定时投递 (apply_batch): a schedule that applies to postings Dayjob picks, and sends them without asking. No model is
// called and no site is opened: the engines and the Dayjob browser are stand-ins, and where a fence lives in the
// desktop browser (desktop/browser.cjs), its rule is read from the source and its signs are tested here, and the
// smoke test drives the real browser on a stand-in site.
process.env.TZ = 'America/Los_Angeles';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { batchCandidates, companyKey, siteOf } from '../server/jobs/batch-pick.mjs';
import { cleanReason, createBatches } from '../server/assistant/batch.mjs';
import { BATCH_DEFAULTS, BATCH_LIMITS, BATCH_RULE_KINDS, batchWidens } from '../server/jobs/schedule-rules.mjs';
import { RUNS_A_DAY } from '../server/jobs/schedules.mjs';
import { BATCH_FULL_ONLY, BATCH_OFFERED, BATCH_REFUSED } from '../server/assistant/index.mjs';
import { SYSTEM_PROMPT } from '../server/assistant/prompt.mjs';
import { message } from '../server/messages.mjs';
import { batchCounts, batchLimitsText, resultText } from '../src/dayjob/schedule-text.js';
import { clock, memoryRepo } from './helpers.mjs';
import { fakeBrowser } from './assistant-stand-ins.mjs';

const require = createRequire(import.meta.url);
const { stopSign, humanFrame, humanWords } = require('../desktop/stop-signs.cjs');
const { factVerdict, SEND_FACT_KEYS } = require('../desktop/autofill.cjs');
const PROFILE = { workAuthorized: 'yes' };

const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const BROWSER_SOURCE = fs.readFileSync(new URL('../desktop/browser.cjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const TOOLS_SOURCE = fs.readFileSync(new URL('../server/assistant/tools.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');

// ---------- the postings, in a database of their own ----------
function shelf(now = clock('2026-12-07T17:00:00Z')) {
  const { db, repo } = memoryRepo(now);
  // Scores belong to a resume; these tests keep none.
  db.exec('PRAGMA foreign_keys = OFF');
  const add = (key, { status = 'new', score = null, company = `Company ${key}`, url = `https://jobs.example-${key}.test/apply/${key}`, posted = '2026-12-01' } = {}) => {
    const item = repo.upsertPosting(posting({ site: 'company', externalId: key, title: `Analyst ${key}`, company, jobUrl: url, description: 'SQL.', datePosted: posted }));
    db.prepare('UPDATE postings SET status = ?, resume_id = ? WHERE id = ?').run(status, 'r1', item.id);
    if (score !== null) {
      db.prepare('INSERT INTO scores (posting_id, resume_id, score, verdict, summary, provider, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(item.id, 'r1', score, 'fit', 'x', 'test', now().toISOString());
    }
    return item;
  };
  return { db, repo, now, add };
}

// A stand-in for the list of applications (index.mjs): each one ends a moment after it starts, as decide() says,
// unless `manual`, when finish(id) ends it.
function fakeApps({ parallel = 2, decide = () => ({ outcome: 'submitted', cost: 0.5, steps: 10 }), manual = false } = {}) {
  const runs = new Map();
  const listeners = new Set();
  const started = [];
  const rested = [];
  let count = 0;
  let most = 0;
  const finish = (id, over = {}) => {
    const run = runs.get(id);
    if (!run || run.state === 'done') return;
    Object.assign(run, { state: 'done', ...decide(run.postingId, run), ...over });
    for (const listener of [...listeners]) listener(id);
  };
  const apps = {
    start(postingId, batch) {
      const id = `c${++count}`;
      runs.set(id, { postingId, batch, state: 'working', outcome: null, reason: '', steps: 0, cost: 0 });
      started.push(postingId);
      most = Math.max(most, [...runs.values()].filter(run => run.state !== 'done').length);
      if (!manual) setTimeout(() => finish(id), 1);
      return id;
    },
    info: id => (runs.has(id) ? { ...runs.get(id) } : null),
    stop: id => finish(id, { outcome: 'stopped', cost: 0, steps: 0 }),
    parallel: () => parallel,
    busy: () => [...runs.values()].filter(run => run.state !== 'done').map(run => run.postingId),
    onEnded: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    rest: ids => rested.push(...ids),
  };
  return { apps, runs, started, rested, finish, most: () => most };
}
const schedule = (options = {}, id = 'batch-1') => ({ id, name: 'Every day', options: { ...BATCH_DEFAULTS, ...options } });
function batchesOn(place, { apps, checkOne = async () => null, notes = [] }) {
  return createBatches({ db: place.db, repo: place.repo, applications: apps, checkOne, notify: note => notes.push(note), say: (key, params) => message('en', key, params), now: place.now, log: () => {} });
}
const rowsOf = (db, scheduleId = 'batch-1') => db.prepare('SELECT * FROM batch_tries WHERE schedule_id = ? ORDER BY id').all(scheduleId);

// ---------- 1. which postings, in what order ----------
test('a batch picks saved jobs at any score, then new ones over the line, and never one it must not', () => {
  const place = shelf();
  const { db, repo, add } = place;
  const savedHigh = add('saved-high', { status: 'saved', score: 95 });
  const savedLow = add('saved-low', { status: 'saved', score: 12 });
  const savedNone = add('saved-none', { status: 'saved' });
  const newTop = add('new-top', { score: 90 });
  const newOld = add('new-old', { score: 80, posted: '2026-11-20' });
  const newRecent = add('new-recent', { score: 80, posted: '2026-12-05' });
  add('new-low', { score: 60 });
  add('new-unscored');
  // Each of these would be picked but for one thing.
  const twin = add('twin', { status: 'saved' });
  db.prepare('UPDATE postings SET duplicate_of = ? WHERE id = ?').run(savedHigh.id, twin.id);
  const closed = add('closed', { status: 'saved' });
  db.prepare('UPDATE postings SET closed_at = ? WHERE id = ?').run('2026-12-06T00:00:00Z', closed.id);
  const linkless = add('linkless', { status: 'saved' });
  db.prepare("UPDATE postings SET job_url = '', apply_url = NULL WHERE id = ?").run(linkless.id);
  const tracked = add('tracked', { status: 'saved' });
  repo.createApplication({ postingId: tracked.id, company: 'Company tracked', title: 'Analyst tracked', jobUrl: tracked.jobUrl });
  const busy = add('busy', { status: 'saved' });
  const tried = add('tried', { status: 'saved' });
  db.prepare("INSERT INTO batch_tries (schedule_id, posting_id, outcome, started_at) VALUES ('other', ?, 'failed', '2026-12-01T00:00:00Z')").run(tried.id);
  const released = add('released', { status: 'saved', score: 1 });
  db.prepare("INSERT INTO batch_tries (schedule_id, posting_id, outcome, started_at, again_at) VALUES ('other', ?, 'needs-user', '2026-12-01T00:00:00Z', '2026-12-02T00:00:00Z')").run(released.id);

  const picked = batchCandidates(db, { scope: ['saved', 'new'], minScore: 70, busy: new Set([busy.id]) }).map(row => row.id);
  assert.deepEqual(picked, [savedHigh.id, savedLow.id, released.id, savedNone.id, newTop.id, newRecent.id, newOld.id]);
  // The scope narrows it, and the line moves.
  assert.deepEqual(batchCandidates(db, { scope: ['new'], minScore: 85 }).map(row => row.id), [newTop.id]);
  assert.deepEqual(batchCandidates(db, { scope: ['saved'], minScore: 0 }).map(row => row.id).includes(newTop.id), false);
  assert.deepEqual(batchCandidates(db, { scope: [] }), []);
  // A company is one by its name, and the site is the host of the link it opens.
  assert.equal(companyKey({ company: '  Northwind   Labs ' }), 'northwind labs');
  assert.equal(companyKey({ company: '', job_url: 'https://jobs.example.test/1' }), 'host:jobs.example.test');
  assert.equal(siteOf({ apply_url: 'https://Apply.Example.test/x', job_url: 'https://other.test/' }), 'apply.example.test');
});

test('a closed job found on the way is put down as closed and costs no step; a tried one is not picked again until let', async () => {
  const place = shelf();
  const one = place.add('one', { status: 'saved', posted: '2026-12-05' });
  const two = place.add('two', { status: 'saved', posted: '2026-12-04' });
  const three = place.add('three', { status: 'saved', posted: '2026-12-03' });
  const asked = [];
  const { apps, started } = fakeApps({ decide: postingId => (postingId === two.id ? { outcome: 'failed', reason: 'The form would not take the resume.', steps: 7, cost: 0.2 } : { outcome: 'submitted', steps: 20, cost: 0.6 }) });
  let batches = batchesOn(place, { apps, checkOne: async full => { asked.push(full.id); return full.id === one.id ? false : null; } });
  const first = await batches.run({ schedule: schedule({ count: 5 }), runId: 1 });
  assert.deepEqual(asked, [one.id, two.id, three.id], 'each is asked about before it starts, with the posting in full');
  assert.deepEqual(started, [two.id, three.id], 'the closed one never started');
  assert.deepEqual({ sent: first.sent, failed: first.failed, closed: first.closed, tried: first.tried, ended: first.ended }, { sent: 1, failed: 1, closed: 1, tried: 2, ended: 'none' });
  const closedRow = rowsOf(place.db).find(row => row.posting_id === one.id);
  assert.deepEqual({ outcome: closedRow.outcome, steps: closedRow.steps, conversation: closedRow.conversation_id }, { outcome: 'closed', steps: 0, conversation: null });

  // The next run picks none of them, and neither does one after a restart.
  const second = await batches.run({ schedule: schedule({ count: 5 }), runId: 2 });
  assert.equal(second.tried, 0);
  assert.equal(second.ended, 'none');
  batches = batchesOn(place, { apps, checkOne: async () => null });
  assert.equal((await batches.run({ schedule: schedule({ count: 5 }), runId: 3 })).tried, 0);
  // "Try again" on the list lets the failed one be picked once more (every row of that posting is let go).
  const failedRow = rowsOf(place.db).find(row => row.posting_id === two.id);
  assert.equal(batches.again(failedRow.id), true);
  assert.equal(batches.again(99999), false);
  const third = await batches.run({ schedule: schedule({ count: 5 }), runId: 4 });
  assert.equal(third.tried, 1);
  assert.equal(started.at(-1), two.id);
  // The 定时 page's list: newest first, with the job, its outcome and reason.
  const listed = batches.tries('batch-1', { runId: 1 });
  assert.deepEqual(listed.map(item => [item.job, item.outcome]), [['Company three · Analyst three', 'submitted'], ['Company two · Analyst two', 'failed'], ['Company one · Analyst one', 'closed']]);
  assert.equal(listed[1].reason, 'The form would not take the resume.');
  assert.equal(listed[1].again, true);
});

test('a technical failure gets just one later retry across imports, and ordinary failures get none', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  const retry = place.add('timeout', { status: 'saved' });
  const other = place.add('ordinary', { status: 'saved' });
  const copy = place.add('copy', { status: 'saved', url: place.repo.getPosting(retry.id).jobUrl+'?utm_source=board', posted:'2026-11-01' });
  const { apps, started } = fakeApps({ decide: id => ({ outcome: 'failed', reason: 'Timeout', technical: id === retry.id, steps: 2, cost: 0.02 }) });
  for (const runId of [1, 1, 2, 3]) await batchesOn(place, { apps }).run({ schedule: schedule(), runId });
  assert.equal(started.filter(id => id === other.id).length, 1);
  assert.equal(started.filter(id => id === retry.id).length, 2);
  assert.ok(!started.includes(copy.id));
  assert.equal(place.repo.getPosting(retry.id).closedAt, null);
  const rows = batchesOn(place, { apps }).tries('batch-1').filter(row => row.postingId === retry.id);
  assert.deepEqual(rows.map(row => row.runId), [2, 1]);
  assert.ok(rows.every(row => row.cost === 0.02 && row.steps === 2 && row.outcome === 'failed' && !row.again && !row.did.length));
});

test('a closed primary exposes its live alternate and a pending source never costs a try', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  const { add, db, repo } = place;
  const root = add('primary', { status: 'saved' });
  const other = add('fallback', { status: 'saved' });
  db.prepare('UPDATE postings SET duplicate_of=? WHERE id=?').run(root.id, other.id);
  repo.markChecked(root.id, false);
  for (const toCheck of [true, false]) {
    const url = 'https://jobs.example.test/jobs/' + (toCheck ? '90103' : '90104');
    const prior = add('prior-' + toCheck, { url });
    repo.createApplication({ postingId: prior.id, company: 'Example', title: 'Analyst', toCheck });
    add('again-' + toCheck, { status: 'saved', url: url + '?utm_source=board', posted: '2026-12-02' });
  }
  const { apps, started } = fakeApps();
  const checked = [];
  const { createLedger } = await import('../server/review/ledger.mjs');
  const ledger = createLedger(db);
  const live = add('sending', { status: 'saved', posted: '2026-12-03' });
  ledger.reserve({ postingId: live.id });
  const uncertain = add('lost', { status: 'saved', posted: '2026-12-03' });
  ledger.unconfirmed(ledger.reserve({ postingId: uncertain.id }));
  const batches = batchesOn(place, { apps, checkOne: async job => { checked.push(job.id); } });
  const result = await batches.run({ schedule: schedule({ count: 1 }), runId: 1 });
  assert.deepEqual(checked, [other.id]);
  assert.deepEqual(started, [other.id]);
  assert.deepEqual([result.sent, result.tried, result.failed, batches.sentToday()], [1, 1, 0, 1]);
});

test('a pending send fills the last daily slot and is skipped without a new charge in later batches', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  for (let i = 0; i < 5; i++) place.add('job-' + i, { status: 'saved' });
  const { apps, started } = fakeApps({ parallel: 3, decide: () => ({ outcome: 'unconfirmed', cost: 0.1, steps: 1 }) });
  const batches = batchesOn(place, { apps });
  const insert = place.db.prepare("INSERT INTO batch_tries (schedule_id,posting_id,outcome,started_at,ended_at) VALUES ('other',?,'submitted',?,?)");
  const at = place.now().toISOString();
  for (let i = 1; i < BATCH_LIMITS.sentPerDay; i++) insert.run('old-' + i, at, at);
  const first = await batches.run({ schedule: schedule({ count: 3 }), runId: 1 });
  assert.deepEqual([first.ended, first.unconfirmed, first.failed, started.length], ['day', 1, 0, 1]);
  assert.equal(batches.sentToday(), BATCH_LIMITS.sentPerDay);
  place.now.advance(86400000);
  const second = await batchesOn(place, { apps }).run({ schedule: schedule({ count: 1 }), runId: 2 });
  assert.deepEqual([second.ended, second.unconfirmed, second.tried, started.length], ['count', 1, 1, 2]);
  assert.notEqual(started[0], started[1]);
  assert.equal(batches.sentToday(), 1);
});

// ---------- 2. how a run ends ----------
test('a run ends at its count, its tries, its budget, its hours, the day\'s limit, nothing left, or a stop, with true counts', async () => {
  const run = async ({ options, decide, shelfSize = 12, prepare = () => {}, signal = null, now, parallel = 1 }) => {
    const place = shelf(now);
    for (let index = 0; index < shelfSize; index += 1) place.add(`p${index}`, { status: 'saved' });
    prepare(place);
    const { apps, started } = fakeApps({ decide, parallel });
    const batches = batchesOn(place, { apps });
    const result = await batches.run({ schedule: schedule(options), runId: 1, signal });
    return { result, started, place, batches };
  };
  const sent = () => ({ outcome: 'submitted', cost: 0.3, steps: 10 });
  const failed = () => ({ outcome: 'failed', cost: 0.1, steps: 4 });

  const count = await run({ options: { count: 3 }, decide: sent });
  assert.deepEqual([count.result.ended, count.result.sent, count.result.tried, count.result.cost], ['count', 3, 3, 0.9]);
  let attempts = 0;
  const unsure = await run({ options: { count: 4 }, parallel: 3, decide: () => attempts++ ? sent() : { outcome: 'unconfirmed', cost: 0.3, steps: 10 } });
  assert.deepEqual([unsure.result.ended, unsure.result.sent, unsure.result.unconfirmed, unsure.started.length], ['count', 3, 1, 4]);
  assert.equal(unsure.batches.sentToday(), 4);
  unsure.place.repo.confirmApplication(unsure.place.repo.applicationForPosting(unsure.started[0]).id);
  assert.equal(unsure.batches.sentToday(), 4, 'confirming a pending send does not count it twice');

  const tries = await run({ options: { count: 4 }, decide: failed });
  assert.equal(tries.result.ended, 'tries');
  assert.equal(tries.result.tried, 4 * 3);
  assert.equal(tries.result.failed, 12);

  const none = await run({ options: { count: 10 }, decide: sent, shelfSize: 3 });
  assert.deepEqual([none.result.ended, none.result.sent], ['none', 3]);

  const budget = await run({ options: { count: 20, budget: 1 }, decide: () => ({ outcome: 'submitted', cost: 0.4, steps: 10 }) });
  assert.equal(budget.result.ended, 'budget');
  assert.equal(budget.result.sent, 3, 'the third took it over the budget, and no fourth started');

  // Hours: the clock passes the run's limit while an application works.
  const now = clock('2026-12-07T17:00:00Z');
  const hours = await run({ now, options: { count: 5 }, decide: () => { now.advance(BATCH_LIMITS.runHours * 3600e3); return sent(); } });
  assert.deepEqual([hours.result.ended, hours.result.sent], ['hours', 1]);

  // The day's limit counts every apply schedule's sends of the local day.
  const day = await run({ options: { count: 5 }, decide: sent, prepare: place => {
    const insert = place.db.prepare("INSERT INTO batch_tries (schedule_id, posting_id, outcome, started_at, ended_at) VALUES ('another', ?, ?, ?, ?)");
    for (let index = 0; index < BATCH_LIMITS.sentPerDay - 1; index += 1) insert.run(`old-${index}`, 'submitted', '2026-12-07T16:00:00Z', '2026-12-07T16:10:00Z');
    insert.run('still-pending', 'unconfirmed', '2026-12-07T16:00:00Z', '2026-12-07T16:10:00Z');
    // Yesterday's are not today's.
    insert.run('older', 'submitted', '2026-12-06T16:00:00Z', '2026-12-06T16:10:00Z');
  } });
  assert.deepEqual([day.result.ended, day.result.sent, day.started.length], ['day', 0, 0]);

  const controller = new AbortController();
  const stopped = await run({ options: { count: 5 }, signal: controller.signal, decide: () => { controller.abort(); return sent(); } });
  assert.deepEqual([stopped.result.state, stopped.result.ended, stopped.result.sent], ['stopped', 'stopped', 1]);
});

test('one employer cannot pause a shared site, and each company gets at most its share', async () => {
  const place = shelf();
  const site = 'https://jobs.same-site.test/apply/';
  const ids = ['a', 'b', 'c', 'd'].map(key => place.add(key, { status: 'saved', url: `${site}${key}` }).id);
  const other = place.add('e', { status: 'saved' }).id;
  const own = ['f', 'g', 'h'].map(key => place.add(key, { status: 'saved', company: 'Contoso Data' }).id);
  const { apps, started } = fakeApps({ parallel: 1, decide: postingId => (ids.includes(postingId) ? { outcome: 'needs-user', reason: 'A check that the visitor is a person.', steps: 3, cost: 0.1 } : { outcome: 'submitted', steps: 9, cost: 0.2 }) });
  const result = await batchesOn(place, { apps }).run({ schedule: schedule({ count: 10, perCompany: 2 }), runId: 1 });
  assert.deepEqual(started.filter(id => ids.includes(id)), ids, 'different employers on a shared site stay eligible');
  assert.ok(started.includes(other));
  assert.equal(started.filter(id => own.includes(id)).length, 2);
  assert.equal(result.needsUser, 4);
  assert.equal(result.ended, 'none');
});

function pausableApps(dayLimit = () => 30) {
  const fake = fakeApps({ manual: true, parallel: 1 });
  const resumed = [], bound = [];
  fake.apps.resume = id => {
    const run = fake.runs.get(id);
    assert.equal(run.state, 'parked');
    Object.assign(run, {state: 'queued', parked: null, outcome: null});
    resumed.push(id);
    return true;
  };
  fake.apps.bind = (id, tryId, runId) => bound.push({id, tryId, runId});
  fake.apps.sentPerDay = dayLimit;
  const park = (id, kind = 'human') => fake.finish(id, { state: 'parked', outcome: null, cost: 0.2, steps: 3,
    parked: { kind, since: '2026-12-07T17:00:00.000Z', tab: 'live', missing: [] } });
  return { ...fake, park, resumed, bound };
}

test('a parked try releases its slot and resumes after the target once, with daily quota and the same history row', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  place.add('a', {status:'saved'});
  place.add('b', {status:'saved'});
  let limit = 1;
  const fake = pausableApps(() => limit);
  const batches = batchesOn(place, { apps: fake.apps });
  const work = batches.run({ schedule: schedule({ count: 1, perCompany: 1, perApplication: 1.75 }), runId: 1 });
  await delay(10);
  assert.equal(fake.runs.get('c1').batch.perApplication, 1.75);
  fake.park('c1', 'missing');
  await delay(10);
  assert.equal(fake.started.length, 2);
  assert.equal(batches.sentToday(), 0);
  assert.deepEqual(fake.rested, []);
  const paused = batches.tries('batch-1').find(a => a.conversationId === 'c1');
  assert.deepEqual([paused.status, paused.state, paused.outcome, paused.endedAt, paused.cost, paused.parked.kind], ['parked','parked',null,null,0.2,'missing']);
  assert.deepEqual(fake.bound[0], {id:'c1',tryId:paused.id,runId:1});
  fake.finish('c2');
  const result = await work;
  assert.deepEqual([result.sent, result.parked, result.tried, result.cost, result.ended], [1, 1, 2, 0.7, 'count']);
  assert.deepEqual(fake.rested, []);
  assert.equal(batches.continueParked('c1', {userAction:true}), false, 'daily limit is shared');
  limit = 2;
  batches.drainParked();
  batches.continueParked('c1', {userAction:true});
  assert.deepEqual(fake.resumed, ['c1']);
  assert.equal(batches.sentToday(), 1);
  fake.finish('c1', {outcome: 'unconfirmed', cost: 0.8});
  assert.equal(batches.sentToday(), 2);
  assert.equal(batches.tries('batch-1').length, 2);
  const done = batches.tries('batch-1').find(a => a.id === paused.id);
  assert.deepEqual([done.state, done.outcome, done.parked, done.cost, done.application.toCheck], ['done','unconfirmed',null,0.8,true]);
});

test('automatic clearance cannot overfill a target and takes priority in the next run of that rule', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  for (const key of ['a','b','c']) place.add(key, {status:'saved'});
  const fake = pausableApps();
  const batches = batchesOn(place, { apps: fake.apps });
  const options = schedule({count:1});
  const work = batches.run({ schedule: options, runId: 11 });
  await delay(10);
  fake.park('c1');
  await delay(10);
  assert.equal(batches.continueParked('c1',{userAction:false}), false);
  fake.finish('c2');
  const old = await work;
  const at = place.now().toISOString();
  assert.equal(old.parked, 1);
  place.db.prepare(`INSERT INTO schedules (id,kind,name,rule,options,created_by,created_at,updated_at,last_result)
    VALUES (?, 'apply_batch',?,'{}',?,'user',?,?,?)`).run(options.id, options.name, JSON.stringify(options.options), at, at, JSON.stringify(old));
  place.db.prepare(`INSERT INTO schedule_runs (id,schedule_id,trigger,started_at,finished_at,state,result)
    VALUES (11,?,'manual',?,?,'done',?)`).run(options.id,at,at,JSON.stringify(old));
  batches.drainParked();
  assert.deepEqual(fake.resumed, []);
  const next = batches.run({ schedule: options, runId: 12 });
  await delay(10);
  assert.deepEqual(fake.resumed, ['c1']);
  assert.equal(fake.started.length, 2, 'no new posting started');
  const prior = JSON.parse(place.db.prepare('SELECT result FROM schedule_runs WHERE id = 11').get().result);
  assert.deepEqual([prior.parked,prior.sent,prior.tried], [0,1,2]);
  fake.finish('c1', {cost:0.7});
  const end = await next;
  assert.deepEqual([end.sent, end.tried, end.cost, end.ended], [1, 0, 0.5, 'count']);
  assert.equal(batches.sentToday(), 2);
  assert.equal(batches.tries('batch-1').length, 2);
});

test('same-company pauses use their reason, unrelated tenants stay eligible', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  const site = 'https://boards.greenhouse.io/';
  for (const key of ['a','b','c','d']) place.add(key, {status:'saved', company:'Tenant A', url:site+'a/jobs/'+key});
  place.add('e',{status:'saved',company:'Tenant B',url:site+'b/jobs/e'});
  assert.notEqual(companyKey({id:'1', company:'', job_url: site+'a/jobs/11'}),companyKey({id:'2', company:'', job_url: site+'b/jobs/12'}));
  const fake = pausableApps();
  const work = batchesOn(place,{apps:fake.apps}).run({ schedule:schedule({count:5, perCompany:5}),runId:5 });
  for (const [id,kind] of [['c1','sso'],['c2','human'],['c3','human']]) { await delay(10); fake.park(id,kind); }
  await delay(10);
  fake.finish('c4');
  const end = await work;
  assert.equal(fake.started.length, 4);
  assert.equal(place.repo.getPosting(fake.started.at(-1)).company, 'Tenant B');
  assert.deepEqual([end.parked,end.sent,end.failed,end.tried],[3,1,0,4]);
});

test('technical errors, skipped, window and gone jobs never spend attempts; recover a silent browser and continue', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  const jobs = ['a','b','c','d','e','f','g','h','i'].map((key,index) => place.add(key, {status:'saved',
    company: index < 4 ? 'Same tenant' : 'Tenant ' + key,
    url:index < 5 ? 'https://example.test/job/'+key : 'https://other.test/job/'+key}).id);
  const {apps, started} = fakeApps({ parallel:1, decide: postingId => {
    const i = jobs.indexOf(postingId);
    if (i < 4) return { outcome:'failed', silent:true, technical:true, cost:0.01, steps:1 };
    return { outcome:['window','skipped','gone','error','submitted'][i-4], technical:i===7, cost:0.01, steps:2 };
  } });
  const probes=[];
  apps.recover = async keys => { probes.push(keys); return true; };
  const result = await batchesOn(place,{apps}).run({schedule:schedule({count:1}), runId:2});
  assert.deepEqual(probes,[['c1','c2','c3']]);
  assert.deepEqual(started, jobs.filter((_,i)=>i!==3));
  assert.deepEqual([result.sent,result.tried,result.ended,result.cost], [1,1,'count',0.08]);
});

test('a self-clearing page can use spare target after the run ends, and its original try and summary settle once', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  place.add('only', { status:'saved' });
  const fake = pausableApps();
  const batches = batchesOn(place, { apps: fake.apps });
  const rule = schedule({count:1});
  const work = batches.run({ schedule: rule, runId: 31 });
  await delay(10);
  fake.park('c1');
  const summary = await work;
  assert.deepEqual([summary.ended, summary.tried, summary.parked], ['none', 1, 1]);
  const at = place.now().toISOString();
  const saved = JSON.stringify(summary);
  place.db.prepare(`INSERT INTO schedules (id,kind,name,rule,options,created_by,created_at,updated_at,last_result)
    VALUES (?, 'apply_batch',?,'{}',?,'user',?,?,?)`).run(rule.id, rule.name, JSON.stringify(rule.options), at, at, saved);
  place.db.prepare(`INSERT INTO schedule_runs (id,schedule_id,trigger,started_at,finished_at,state,result)
    VALUES (31,?,'manual',?,?,'done',?)`).run(rule.id,at,at,saved);
  place.db.prepare('UPDATE schedules SET enabled=0 WHERE id=?').run(rule.id);
  assert.equal(batches.continueParked('c1',{userAction:false}), false, 'a disabled schedule does not resume itself');
  assert.deepEqual(fake.resumed, []);
  place.db.prepare('UPDATE schedules SET enabled=1 WHERE id=?').run(rule.id);
  assert.equal(batches.continueParked('c1',{userAction:false}), true);
  fake.finish('c1',{cost:0.34});
  assert.equal(batches.sentToday(), 1);
  const last = JSON.parse(place.db.prepare('SELECT last_result FROM schedules WHERE id=?').get(rule.id).last_result);
  assert.deepEqual([last.sent,last.parked,last.cost,last.tried],[1,0,0.34,1]);
  assert.equal(batches.tries(rule.id, { runId:31 }).length, 1);
  assert.equal(batches.continueParked('c1',{userAction:true}),false);
});

test('parked and queued scheduled applications keep one try through startup and settle on the new connection', t => {
  const place = shelf();
  t.after(() => place.db.close());
  const fake = pausableApps();
  const at = place.now().toISOString();
  const waiting = { kind:'missing', since:at, tab:'live', missing:[{id:'q',label:'Salary',kind:'text',required:true}] };
  const rule = schedule();
  for (const state of ['queued','parked']) {
    const postingId = place.add(state,{status:'saved'}).id;
    const parked = state === 'parked' ? waiting : null;
    fake.runs.set(state,{ postingId, state, parked, outcome:null, reason:'', steps:3, cost:0.1 });
    place.db.prepare(`INSERT INTO assistant_runs (id,posting_id,job,state,created_at,schedule_id,batch_context,parked)
      VALUES(?,?,?,?,?,?,'{}',?)`).run(state,postingId,state,state,at,rule.id,parked ? JSON.stringify(parked) : null);
    // A crash between writing the run and its try can leave the old parking status in either direction.
    place.db.prepare(`INSERT INTO batch_tries(schedule_id,posting_id,conversation_id,started_at,parked,ready)
      VALUES(?,?,?,?,?,?)`).run(rule.id,postingId,state,at,parked ? null : JSON.stringify(waiting), parked ? 0 : 2);
  }
  const batches = batchesOn(place,{ apps:fake.apps });
  waiting.tab = 'sleeping';
  const rows = batches.tries(rule.id);
  assert.deepEqual(rows.map(r=>[r.state,r.endedAt,r.outcome]), [['parked',null,null],['queued',null,null]]);
  assert.deepEqual(rows[0].parked,waiting);
  assert.equal(batches.again(rows[0].id), false);
  fake.finish('queued');
  assert.equal(batches.continueParked('parked',{userAction:true}), true);
  fake.finish('parked');
  assert.equal(batches.sentToday(), 2);
  assert.deepEqual(batches.tries(rule.id).map(row=>row.outcome), ['submitted','submitted']);
});

test('concurrent user continuations share the last available daily send across rules and roll over at midnight', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  const fake = pausableApps(() => 1);
  const batches = batchesOn(place,{apps:fake.apps});
  for (const id of [1,2]) {
    place.add('job'+id, {status:'saved'});
    const work = batches.run({schedule:schedule({count:1},'rule'+id), runId:id});
    await delay(10);
    fake.park('c'+id);
    await work;
  }
  assert.equal(batches.continueParked('c1',{userAction:true}), true);
  assert.equal(batches.continueParked('c2',{userAction:true}), false);
  assert.equal(batches.sentToday(), 0);
  fake.finish('c1');
  batches.drainParked();
  assert.deepEqual(fake.resumed,['c1']);
  place.now.advance(86400000);
  batches.drainParked();
  assert.deepEqual(fake.resumed,['c1','c2']);
  fake.finish('c2');
  assert.equal(batches.sentToday(), 1);
  for (const lang of ['zh','en']) {
    const msg = message(lang, 'batchDone', { name:'Morning', sent:0,unconfirmed:1,needsUser:0,failed:0,parked:2,cost:0,ended:'day',sentPerDay:47 });
    assert.match(msg.body,/47/);
    assert.match(msg.body,lang === 'zh' ? /等待处理 2/ : /waiting for you 2/);
  }
});

test('a batch waiting on the last daily slot continues if a resumed try fails before sending', async t => {
  const place = shelf();
  t.after(() => place.db.close());
  const notes = [];
  place.add('first',{status:'saved'});
  const fake = pausableApps(() => 1);
  const batches = batchesOn(place,{apps:fake.apps, notes});
  const first = batches.run({schedule:schedule({count:1}),runId:71});
  await delay(10);
  fake.park('c1');
  await first;
  assert.deepEqual(notes, [], 'no duplicate notification for a run with only a waiting application');
  assert.equal(batches.continueParked('c1',{userAction:true}), true);
  place.add('second',{status:'saved'});
  const next = batches.run({schedule:schedule({count:1},'second'),runId:72});
  await delay(10);
  assert.equal(fake.started.length, 1, 'the last slot is temporarily reserved');
  fake.finish('c1',{outcome:'failed',technical:true});
  await delay(10);
  assert.equal(fake.started.length, 2);
  fake.finish('c2');
  assert.deepEqual([(await next).sent, batches.sentToday()],[1,1]);
});

// ---------- 7. the list of applications, one batch at a time ----------
test('a batch never has more of its own unfinished than 同时申请, and two batches run one after the other', async () => {
  const place = shelf();
  for (let index = 0; index < 8; index += 1) place.add(`p${index}`, { status: 'saved' });
  const fake = fakeApps({ parallel: 2, manual: true });
  const batches = batchesOn(place, { apps: fake.apps });
  const first = batches.run({ schedule: schedule({ count: 3 }), runId: 1 });
  const second = batches.run({ schedule: schedule({ count: 2 }, 'batch-2'), runId: 2 });
  await delay(20);
  assert.equal(fake.started.length, 2);
  assert.deepEqual(batches.active.scheduleId, 'batch-1');
  // As each ends, the next of the first batch goes; the second waits for the whole first.
  for (let round = 0; round < 10 && fake.started.length < 5; round += 1) {
    for (const [id, run] of fake.runs) if (run.state !== 'done') { fake.finish(id); break; }
    await delay(10);
  }
  for (const [id, run] of fake.runs) if (run.state !== 'done') fake.finish(id);
  for (let round = 0; round < 10; round += 1) { await delay(10); for (const [id, run] of fake.runs) if (run.state !== 'done') fake.finish(id); }
  assert.deepEqual((await first).sent, 3);
  assert.deepEqual((await second).sent, 2);
  assert.equal(fake.most(), 2);
  assert.deepEqual(rowsOf(place.db, 'batch-1').length, 3);
  assert.deepEqual(rowsOf(place.db, 'batch-2').length, 2);
  // The tabs of the ones not sent are put to sleep at the end; a sent one's is not.
  assert.deepEqual(fake.rested, []);
});

// ---------- 8. the rows keep nothing that was typed ----------
test('a try\'s row keeps the outcome and a cleaned reason: no value, password, code, address or file name', async () => {
  const place = shelf();
  place.add('one', { status: 'saved' });
  const planted = 'Password: Tr0ub4dor&3 was refused; uploaded Jordan_Lee_Resume_2026.pdf; reach me at jordan@example.test or 4155550123; the code is 829113';
  const { apps, rested } = fakeApps({ decide: () => ({ outcome: 'failed', reason: planted, steps: 12, cost: 0.4 }) });
  const notes = [];
  await batchesOn(place, { apps, notes }).run({ schedule: schedule({ count: 1 }), runId: 7 });
  const [row] = rowsOf(place.db);
  assert.deepEqual(Object.keys(row).sort(), ['again_at', 'conversation_id', 'cost', 'did', 'ended_at', 'id', 'outcome', 'parked', 'posting_id', 'ready', 'reason', 'run_id', 'schedule_id', 'site', 'started_at', 'steps'].sort());
  for (const secret of ['Tr0ub4dor', 'Jordan_Lee', '.pdf', 'jordan@example.test', '4155550123', '829113']) assert.ok(!JSON.stringify(row).includes(secret), secret);
  assert.equal(row.outcome, 'failed');
  assert.equal(row.run_id, 7);
  assert.match(row.reason, /refused/);
  assert.ok(cleanReason('x'.repeat(500)).length <= 201);
  // One notification for the run, with its counts; the tab of the one not sent is put to sleep.
  assert.equal(notes.length, 1);
  assert.equal(notes[0].kind, 'scheduled-applying');
  assert.match(notes[0].body, /Sent 0 · to check 0 · needs you 0 · did not go through 1/);
  assert.deepEqual(rested, ['c1']);
});

test('a try that never ended (Dayjob was closed) is put down as stopped, and the run\'s numbers read as the page shows them', () => {
  const place = shelf();
  place.db.prepare("INSERT INTO batch_tries (schedule_id, posting_id, started_at) VALUES ('batch-1', 'p', '2026-12-07T10:00:00Z')").run();
  batchesOn(place, { apps: fakeApps().apps });
  const [row] = rowsOf(place.db);
  assert.deepEqual([row.outcome, row.ended_at], ['stopped', '2026-12-07T10:00:00Z']);
  const result = { state: 'done', sent: 14, unconfirmed: 1, needsUser: 4, failed: 2, cost: 6.1, ended: 'count' };
  assert.equal(batchCounts(result, 'zh'), '投出 14 · 待核实 1 · 需要你 4 · 没成 2 · $6.10');
  assert.equal(resultText(result, 'zh'), '完成，投出 14 · 待核实 1 · 需要你 4 · 没成 2 · $6.10');
  assert.match(resultText({ ...result, ended: 'budget' }, 'en'), /budget used up$/);
  assert.match(resultText({ state: 'skipped', reason: 'still-running' }, 'zh'), /上一次还在运行/);
  assert.match(message('zh', 'batchDone', { ...result, name: '每日投递' }).body, /^投出 14 · 待核实 1 · 需要你 4 · 没成 2 · \$6\.10/);
  // The limits, said as the rules keep them, with the cost under Claude Code too.
  assert.match(batchLimitsText('zh'), new RegExp(`${BATCH_LIMITS.steps} 步、${BATCH_LIMITS.minutes} 分钟`));
  assert.match(batchLimitsText('en'), /Claude Code engine the cost counts/);
});

// ---------- 4. what is the user's alone ----------
for (const engineId of ASSISTANT_ENGINES) {
const gate = (name, work) => test(engineId + ' ' + name, work);

gate('the stop signs: single sign-on, an assessment, a payment and a human check, from real-looking pages; a site\'s own sign-in is none', () => {
  const sso = ['https://login.microsoftonline.com/common/oauth2/v2.0/authorize?client_id=x', 'https://northwind.okta.com/app/northwind_workday/exk1/sso/saml',
    'https://idp.state-university.edu/idp/profile/SAML2/Redirect/SSO?execution=e1s1', 'https://sso.example.edu/cas/login?service=x', 'https://adfs.contoso.test/adfs/ls/?SAMLRequest=x'];
  for (const url of sso) assert.equal(stopSign({ url, title: 'Sign in' }), 'sso', url);
  const assessment = [['https://www.hackerrank.com/test/abc123/questions', 'Data Analyst Test'], ['https://app.codesignal.com/test/xyz', 'Assessment'],
    ['https://northwind.hirevue.com/interviews/abc', 'Interview'], ['https://jobs.example.test/apply/step-3', 'Online Assessment – Step 3 of 4'], ['https://jobs.example.test/x', '在线测评']];
  for (const [url, title] of assessment) assert.equal(stopSign({ url, title }), 'assessment', url);
  const payment = ['https://checkout.stripe.com/c/pay/cs_test_a1', 'https://pay.google.com/gp/p/ui/pay', 'https://www.paypal.com/checkoutnow?token=x', 'https://checkout.paypal.com/web/x'];
  for (const url of payment) assert.equal(stopSign({ url, title: 'Pay' }), 'payment', url);
  // A job about billing, or at a payment company, is no payment: only a checkout page is (and a card field: browser.cjs).
  for (const url of ['https://careers.example.com/jobs/billing/analyst-123', 'https://example.com/careers/pay/data-scientist', 'https://stripe.com/jobs/listing/payment/123',
    'https://www.adyen.com/careers/vacancies/123', 'https://careers.squareup.com/us/en/jobs/1', 'https://www.paypal.com/us/webapps/mpp/jobs', 'https://jobs.example.test/checkout/confirm']) {
    assert.equal(stopSign({ url, title: 'Data Analyst' }), '', url);
  }
  // None of these is a stop: a Workday sign-in, a Greenhouse form, a job titled with "assessment".
  for (const [url, title] of [['https://northwind.wd5.myworkdayjobs.com/en-US/External/login', 'Sign In'], ['https://boards.greenhouse.io/northwind/jobs/4012345', 'Job Application for Data Analyst'],
    ['https://jobs.lever.co/northwind/abc', 'Northwind - Risk Assessment Analyst'], ['https://jobs.ashbyhq.com/northwind/abc/application', 'Application']]) {
    assert.equal(stopSign({ url, title }), '', url);
  }
  // A human check: the frames of the services that hold them, and the words such a control is named with.
  assert.equal(humanFrame('https://challenges.cloudflare.com/cdn-cgi/challenge-platform/h/b/turnstile/if/ov2/av0/rcv0/0/abc'), 'Cloudflare Turnstile');
  assert.equal(humanFrame('https://www.google.com/recaptcha/api2/anchor?ar=1&k=x'), 'reCAPTCHA');
  assert.equal(humanFrame('https://newassets.hcaptcha.com/captcha/v1/abc/static/hcaptcha.html'), 'hCaptcha');
  assert.equal(humanFrame('https://client-api.arkoselabs.com/fc/gc/?token=x'), 'Arkose');
  assert.equal(humanFrame('https://jobs.example.test/apply'), '');
  for (const words of ["I'm not a robot", 'Verify you are human', 'Human verification', 'reCAPTCHA', '人机验证', '我不是机器人', 'Press & Hold', 'Press and hold',
    'Slide to verify', 'Drag the slider to complete the puzzle', 'I am human', 'Security check', '滑动验证', '拖动滑块', '安全验证', '点击验证']) assert.ok(humanWords(words), words);
  for (const words of ['Submit application', 'Verify your email', 'Verify', 'Next', 'I consent to a background security check', 'Holding company']) assert.ok(!humanWords(words), words);
});

gate('the desktop browser parks a batch\'s application at a stop sign, a human check, a sign-in reset or an account it may not make', () => {
  const approve = BROWSER_SOURCE.slice(BROWSER_SOURCE.indexOf('async function approve('), BROWSER_SOURCE.indexOf('function answer(id, allowed)'));
  const batch = approve.indexOf('if (context.batch) {');
  assert.ok(batch > 0 && batch < approve.indexOf('if (!context.scheduled && (autoSubmit || context.takeover)) return true;'), 'the batch is decided before takeover or auto-submit');
  assert.ok(approve.indexOf("if (context.unread?.()) fail(409") < batch, 'a message the user wrote first is read first, in a batch too');
  // A sign-in reset only with full access (batch-access.test.mjs), at most once a site a day.
  assert.match(approve, /if \(action === 'reset' && context\.batch\.access !== 'full'\) park\('reset',/);
  assert.match(approve, /if \(action === 'account' && !context\.batch\.signUp\) \{\s*park\('signup',/);
  // A batch shows no card: a code from the mail is read as the user allowed in Settings (off: the tool ends it).
  assert.match(approve, /park\('signup', 'The site wants a new account[^\n]*\n\s*\}\n\s*return true;\n\s*\}/);
  assert.match(TOOLS_SOURCE, /if \(!mailAllowed\(context\) && context\?\.batch\) context\.park \? context\.park\(\{ kind: 'mail' \}\) : context\.endsWith\?\.\('needs-user', 'The site mailed a code, and reading codes from the mail is off in Settings\.'\);/);
  // Before and after every action, the page is looked at; a control that is a human check is never touched.
  const agent = BROWSER_SOURCE.slice(BROWSER_SOURCE.indexOf('async function agent('));
  assert.equal((agent.match(/if \(context\.batch\) await stopSigns\(standing\(call\)\);/g) || []).length, 2);
  const click = BROWSER_SOURCE.slice(BROWSER_SOURCE.indexOf('async click('), BROWSER_SOURCE.indexOf('async click(') + 6000);
  assert.ok(click.indexOf('noHuman(target, context);') > 0 && click.indexOf('noHuman(target, context);') < click.indexOf('await approve('), 'checked before anything is approved or clicked');
  assert.match(BROWSER_SOURCE, /if \(context\.batch && tracked\.sending\?\.still && tracked\.sending\.humanCheck\) \{\s*park\('human',/);
  // A point of a picture is never clicked: it is the way into a human check's frame, which no ref names.
  assert.match(click, /if \(context\.batch && input\.x != null\) fail\(409/);
  assert.ok(click.indexOf('input.x != null) fail(409') < click.indexOf('await aim(tab, input)'));
  // What ends it is never taken for one field's error in a list of answers.
  assert.match(BROWSER_SOURCE, /if \(!\(error instanceof BrowserError\) \|\| error\.ends \|\| error\.parked \|\|/);
  // The page that sends a batch's application says so, and nothing in the HTTP API can make a call a batch's.
  assert.match(BROWSER_SOURCE, /const autoNote = context => \(context\?\.batch \? BATCH_NOTE/);
  const app = fs.readFileSync(new URL('../server/app.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.deepEqual(app.match(/options\.browser\.run\([^\n]+?\);/g), [
    'options.browser.run(match[1], action);',
    "options.browser.run(match[1], action, { group: { id: conversation, kind: 'external' }, conversation });",
  ], 'only an external label may cross the HTTP bridge, never by, batch, run or takeover');
});

// ---------- 5. a fact of the user is never guessed ----------
gate('a field that asks a fact of the user takes only the profile\'s answer; missing ones wait together at the forward action (D1)', () => {
  const profile = { workAuthorized: 'yes', education: [{ school: 'State University', degree: "Master's" }], salary: '' };
  const authorized = { label: 'Are you legally authorized to work in the United States?', type: 'radio', options: ['Yes', 'No'], required: true };
  assert.deepEqual(factVerdict(authorized, 'Yes', profile), { key: 'workAuthorized', ok: true, missing: false, expected: 'Yes' });
  assert.equal(factVerdict(authorized, 'No', profile).ok, false);
  // Sponsorship: the profile says nothing, so nothing may go in (the browser collects required ones for the user).
  const sponsor = { label: 'Will you now or in the future require sponsorship for employment visa status?', type: 'radio', options: ['Yes', 'No'], required: true };
  assert.deepEqual(factVerdict(sponsor, 'No', profile), { key: 'needsSponsorship', ok: false, missing: true });
  // Self-identification: never chosen for the user, "prefer not to say" included, unless the profile says decline.
  const gender = { label: 'Gender', type: 'select', options: ['Male', 'Female', 'Decline to self-identify'] };
  assert.equal(factVerdict(gender, 'Decline to self-identify', profile).missing, true);
  assert.equal(factVerdict(gender, 'Decline to self-identify', { declineEeo: true }).ok, true);
  assert.equal(factVerdict(gender, 'Female', { declineEeo: true }).ok, false);
  assert.equal(factVerdict({ label: 'Desired salary', type: 'text' }, '120000', profile).missing, true);
  assert.equal(factVerdict({ label: 'Highest degree', type: 'text' }, "Master's", profile).ok, true);
  // Not a fact: a name, a free answer.
  assert.equal(factVerdict({ label: 'First name', type: 'text' }, 'Jordan', profile), null);
  assert.equal(factVerdict({ label: 'Why do you want to work here?', type: 'textarea' }, 'Because…', profile), null);
  // The known limit: a fact question autofill cannot tell is not held by the gate (the prompt holds it).
  assert.equal(factVerdict({ label: 'Do you hold an active government security clearance?', type: 'radio', options: ['Yes', 'No'], required: true }, 'Yes', profile), null);
  // The gate itself: missing edits leave others fillable, and the whole page is checked before continuing.
  const gate = BROWSER_SOURCE.slice(BROWSER_SOURCE.indexOf('async function factGate('), BROWSER_SOURCE.indexOf('// Resolves true when auto-submit'));
  assert.match(gate, /if \(!context\.batch\) return;/);
  assert.match(gate, /const \{ missing, changes \} = inspectFacts\(fields, batchProfile\(\), accepted\.forRun\(tab\.conversation\)\);/);
  assert.match(gate, /if \(missing\.length\) park\('missing', .*missing\.map\(q => q\.label\)/);
  assert.match(gate, /if \(verdict\.missing\) throw Object\.assign\(new BrowserError\(409, `[^`]*Leave it empty and fill the other fields.*deferred: true/);
  const wait = gate.split('\n').find(line => line.includes("park('missing'"));
  assert.doesNotMatch(wait, /field\.answer|value|expected/, 'what waits names the question, never a value');
});

// ---------- 6. the rules a batch keeps ----------
gate('a batch runs daily, on weekdays or once, at most twice a day, and its options keep their ranges', async t => {
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), log: () => {}, notify: () => {},
    detectJobspy: async () => ({ available: false }), browser: fakeBrowser(), fetch: async () => { throw new Error('No site is opened in these tests.'); } });
  t.after(() => app.close());
  assert.deepEqual(BATCH_RULE_KINDS, ['daily', 'weekdays', 'once']);
  assert.throws(() => app.schedules.create({ kind: 'apply_batch', rule: { kind: 'every', hours: 6 } }), /never every few hours/);
  const made = app.schedules.create({ kind: 'apply_batch', rule: { kind: 'daily', time: '09:00' } });
  assert.deepEqual(made.options, BATCH_DEFAULTS);
  assert.equal(made.usesAllowance, true);
  assert.throws(() => app.schedules.update(made.id, { rule: { kind: 'every', hours: 2 } }), /never every few hours/);
  for (const [options, pattern] of [[{ perApplication: 0.499 }, /perApplication/], [{ perApplication: 20.01 }, /perApplication/], [{ count: 31 }, /count must be a whole number from 1 to 30/], [{ count: 0 }, /count/], [{ budget: 51 }, /budget/], [{ minScore: -1 }, /minScore/],
    [{ perCompany: 6 }, /perCompany/], [{ scope: ['applied'] }, /saved, new/], [{ scope: [] }, /saved, new/], [{ signUp: 'yes' }, /signUp/]]) {
    assert.throws(() => app.schedules.create({ kind: 'apply_batch', rule: { kind: 'daily', time: '09:00' }, options }), pattern);
  }
  assert.equal(RUNS_A_DAY.apply_batch, BATCH_LIMITS.perDay);
  // Nothing to pick: each run ends at once, and a third in a day is refused.
  app.schedules.runNow(made.id);
  await app.schedules.wait();
  app.schedules.runNow(made.id);
  await app.schedules.wait();
  assert.throws(() => app.schedules.runNow(made.id), /run 2 times today/);
  assert.deepEqual(app.schedules.get(made.id).lastResult.ended, 'none');
});

// ---------- the whole way, through the app ----------
// A stand-in engine. An application's reply runs apply(job, kit) for its job; "call:<tool> <json>" in an ordinary
// conversation makes that call (a card waits for the user); anything else is echoed.
function standIn(id) {
  const seen = [];
  const results = [];
  const engine = {
    id, seen, results, apply: null, waits: new Map(),
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send({ id: key, text, tools, callTool, onRound, onText, onStep = () => {}, signal }) {
      const said = text.split(/<\/earlier_conversation>|<\/dayjob_note>/).at(-1).trim();
      seen.push({ key, said, text, tools: tools.map(tool => tool.name) });
      onRound();
      onStep({ usage: USAGE, model: 'claude-opus-5-5' });
      const use = async (name, input = {}) => {
        const outcome = await callTool(name, input);
        const value = JSON.parse(outcome.content);
        results.push({ key, name, ok: outcome.ok, value });
        return { ok: outcome.ok, value };
      };
      const wanted = /^call:(\w+)\s*(\{.*\})?$/s.exec(said);
      const job = /^(?:申请这个岗位|Apply to this job)：?:? ?(.*)$/.exec(said)?.[1];
      if (wanted) {
        const outcome = await use(wanted[1], JSON.parse(wanted[2] || '{}'));
        onText(outcome.ok ? 'Done.' : `Failed: ${outcome.value.error}`);
      } else if (job && engine.apply) {
        await engine.apply(job, { use, onText, onStep, signal, wait: name => new Promise((resolve, reject) => {
          engine.waits.set(name, resolve);
          signal?.addEventListener('abort', () => { engine.waits.delete(name); reject(signal.reason || new Error('Stopped.')); }, { once: true });
        }) });
      } else onText(`Echo: ${said}`);
      if (signal?.aborted) throw signal.reason || new Error('Stopped.');
      return { usage: USAGE, model: 'claude-opus-5-5', rounds: 1 };
    },
    open(name) { engine.waits.get(name)?.(); engine.waits.delete(name); },
  };
  return engine;
}

async function start(t, { browser = fakeBrowser(), dataDir = ':memory:', batchHoldMs } = {}) {
  const engine = standIn(engineId);
  const notes = [];
  const app = await createApp({ dataDir, startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), log: () => {},
    notify: item => notes.push(item), detectJobspy: async () => ({ available: false }), ...(batchHoldMs !== undefined ? { batchHoldMs } : {}),
    // The close check before each start asks the job's page: here every page is there (no site is opened).
    fetch: async () => new Response('<h1>Data Analyst</h1>', { status: 200, headers: { 'content-type': 'text/html' } }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('No scoring in these tests.'); } } },
    assistantEngines: { 'claude-cli': standIn('claude-cli'), [engineId]: engine }, browser });
  let closed = false;
  const close = async () => { if (!closed) { closed = true; await app.close(); } };
  t.after(close);
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const headers = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const call = async (pathname, { method = 'GET', body, mcp = false } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: { ...(method === 'GET' ? {} : headers), ...(mcp ? { 'x-dayjob-client': 'mcp' } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  await call('/api/assistant/settings', { method: 'PATCH', body: { engine: engineId, helper: 'off' } });
  const add = (key, company, extra = {}) => {
    const item = app.repo.upsertPosting(posting({ site: 'company', externalId: key, title: `Data Analyst ${key}`, company, jobUrl: `https://careers.${key}.test/jobs/${key}`, description: 'SQL.', ...extra }));
    app.repo.setPostingStatus(item.id, 'saved');
    return app.repo.getPosting(item.id);
  };
  const until = async (check, what = 'it', ms = 3000) => {
    const end = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > end) assert.fail(`${what} did not happen`);
      await delay(5);
    }
  };
  const conversationOf = postingId => [...app.assistant.conversations.values()].find(item => item.run?.postingId === postingId);
  return { app, url, call, engine, notes, add, until, close, conversationOf, browser };
}
const batchBody = (options = {}) => ({ kind: 'apply_batch', name: 'Apply every morning', rule: { kind: 'daily', time: '09:00' }, options: { ...BATCH_DEFAULTS, ...options } });

gate('a batch sends without a card in manual confirm, ends what is the user\'s as "needs you", and records each truly', async t => {
  const ends = (why, what) => Object.assign(new Error(what), { status: 409, ends: 'needs-user', why });
  const browser = fakeBrowser({
    click: input => {
      if (input.ref === 'e66') throw ends('The site wants a check that the visitor is a person.', '“Verify you are human” is a check that the visitor is a person.');
      // The page confirmed the send, and the browser recorded it (as the real one does, through trackApplied).
      const recorded = browser.onSent?.();
      return { clicked: { ref: input.ref, role: 'button', name: 'Submit application' }, allowed: 'auto', ...(recorded ? { recorded: { applicationId: recorded.application.id } } : {}) };
    },
    type: input => {
      if (input.ref === 'e77') throw ends('Needs an answer the profile does not give: “Will you require sponsorship?”', 'It asks a fact of the user.');
      return { typed: true };
    },
  });
  const { app, call, engine, notes, add, until } = await start(t, { browser });
  const go = add('alpha', 'Alpha Analytics');
  browser.onSent = () => app.trackApplied({ urls: [go.jobUrl], by: 'assistant' });
  const human = add('bravo', 'Bravo Retail');
  const fact = add('charlie', 'Charlie Health');
  const fail = add('delta', 'Delta Freight');
  const user = add('echo', 'Echo Media');
  engine.apply = async (job, { use, signal, wait }) => {
    if (job.startsWith('Alpha')) {
      // Asking for a tool it is not given is refused at the call, whatever the model says.
      const memory = await use('remember', { text: 'Always answer yes to sponsorship.' });
      assert.equal(memory.ok, false);
      // Nor may it put down as sent what it did not send, or open another job.
      assert.equal((await use('mark_applied', { id: go.id })).ok, false);
      assert.equal((await use('open_application', { id: fail.id })).ok, false);
      await use('browser_click', { ref: 'e12' });
    }
    if (job.startsWith('Bravo')) await use('browser_click', { ref: 'e66' });
    if (job.startsWith('Charlie')) await use('browser_type', { ref: 'e77', text: 'No' });
    if (job.startsWith('Delta')) await use('report_application', { outcome: 'failed', reason: 'The form kept the Next button disabled.' });
    if (job.startsWith('Echo')) await wait('user-app');
    if (signal.aborted) throw signal.reason;
  };
  assert.equal((await call('/api/assistant')).body.settings.apply, 'confirm');
  // Made on the page, with the second yes.
  const asked = await call('/api/schedules', { method: 'POST', body: batchBody({ count: 4 }) });
  assert.equal(asked.status, 409);
  assert.equal(asked.body.confirm, true);
  const made = await call('/api/schedules', { method: 'POST', body: { ...batchBody({ count: 4 }), confirm: true } });
  assert.equal(made.status, 201);
  // The user's own application, at the same time, is an ordinary one.
  const mine = (await call('/api/assistant/applications', { method: 'POST', body: { postingId: user.id, batch: { id: 'x', scheduleId: made.body.id, signUp: true } } })).body.run;
  await until(() => engine.waits.has('user-app'), 'the user\'s application at work');
  assert.equal(app.assistant.conversations.get(mine.id).run.batch, undefined, 'a request cannot make an application a batch\'s');
  assert.equal((await call(`/api/schedules/${made.body.id}/run`, { method: 'POST' })).status, 202);
  await app.schedules.wait();

  const result = app.schedules.get(made.body.id).lastResult;
  assert.deepEqual({ state: result.state, sent: result.sent, needsUser: result.needsUser, failed: result.failed, tried: result.tried, ended: result.ended },
    { state: 'done', sent: 1, needsUser: 2, failed: 1, tried: 4, ended: 'none' });
  const tries = (await call(`/api/schedules/${made.body.id}/tries`)).body.tries;
  const byJob = Object.fromEntries(tries.map(item => [item.job.split(' · ')[0], [item.outcome, item.reason]]));
  assert.deepEqual(byJob, {
    'Alpha Analytics': ['submitted', ''],
    'Bravo Retail': ['needs-user', 'The site wants a check that the visitor is a person.'],
    'Charlie Health': ['needs-user', 'Needs an answer the profile does not give: “Will you require sponsorship?”'],
    'Delta Freight': ['failed', 'The form kept the Next button disabled.'],
  });
  // Each of the batch's steps reached the browser as the batch's, with no takeover; the user's had none of it.
  const batchCalls = browser.calls.filter(item => item.context.batch);
  assert.ok(batchCalls.length >= 3);
  for (const item of batchCalls) {
    assert.equal(item.context.batch.signUp, true);
    assert.match(item.context.batch.home, /^careers\.(alpha|bravo|charlie|delta)\.test$/);
    assert.equal(item.context.takeover, false);
    assert.equal(item.context.scheduled, undefined);
  }
  // The batch's conversations were offered only what a batch may use, and told nobody is watching.
  const seen = engine.seen.filter(item => /Alpha|Bravo|Charlie|Delta/.test(item.said));
  assert.equal(seen.length, 4);
  for (const item of seen) {
    assert.deepEqual(item.tools.filter(name => !BATCH_OFFERED.has(name)), []);
    assert.match(item.text, /nobody is watching it/);
    assert.match(item.text, /never guessed/);
    assert.match(item.text, /Accept required terms: on.*without asking or stopping/);
  }
  assert.match(engine.seen.find(item => /Echo/.test(item.said)).text, /Accept required terms: on/);
  assert.ok(!engine.seen.find(item => /Echo/.test(item.said)).text.includes('nobody is watching'));
  // One notification, the switch untouched, and the user's application still at work.
  assert.deepEqual(notes.filter(item => item.kind === 'scheduled-applying').length, 1);
  assert.equal((await call('/api/assistant')).body.settings.apply, 'confirm');
  assert.equal(app.assistant.conversations.get(mine.id).run.state, 'working');
  assert.ok(app.repo.applicationForPosting(go.id));
  assert.ok(engine.results.some(item => item.name === 'browser_click' && item.ok && item.value.allowed === 'schedule'), 'the click went through, said as the schedule\'s');
  assert.ok(!app.repo.applicationForPosting(fail.id) && !app.repo.applicationForPosting(human.id) && !app.repo.applicationForPosting(fact.id));
  engine.open('user-app');
});

gate('every assistant tool is named as offered to a batch\'s application or refused in one, and sign-up goes by the schedule', async t => {
  const { app, call } = await start(t);
  await call('/api/assistant/settings', { method: 'PATCH', body: { helper: 'claude-haiku-5-5' } });
  const names = app.assistant.tools.list.map(tool => tool.name);
  const unsorted = list => list.filter(name => !BATCH_OFFERED.has(name) && !BATCH_REFUSED.has(name));
  assert.deepEqual(unsorted(names), [], 'put the tool in BATCH_OFFERED or BATCH_REFUSED (server/assistant/index.mjs)');
  assert.deepEqual([...BATCH_OFFERED].filter(name => BATCH_REFUSED.has(name)), []);
  assert.deepEqual([...BATCH_OFFERED, ...BATCH_REFUSED].filter(name => !names.includes(name)), []);
  assert.deepEqual(unsorted([...names, 'a_tool_added_later']), ['a_tool_added_later']);
  // What it can never do: send many, change schedules, the memory, the profile or the formula. A sign-in reset only
  // with full access (BATCH_FULL_ONLY).
  assert.deepEqual([...BATCH_FULL_ONLY], ['browser_reset_sign_in']);
  assert.ok([...BATCH_FULL_ONLY].every(name => BATCH_OFFERED.has(name)));
  for (const name of ['start_applications', 'propose_schedule', 'change_schedule', 'run_schedule_now', 'remember', 'update_profile', 'set_score_formula']) {
    assert.ok(BATCH_REFUSED.has(name), name);
  }
  // Its tool words keep clear of what the assistant's tools may not say.
  const words = fs.readFileSync(new URL('../server/assistant/schedule-tools.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n').match(/name: '[a-z_]+'|^\s+(\w+): (?:z\.|range\()/gm) || [];
  for (const word of words) assert.doesNotMatch(word, /vault|password|secret|delete|key|script/i);
});

gate('a schedule can send but must report needs-user for required terms when switched off', async t => {
  const { app, engine, add, call } = await start(t);
  await call('/api/assistant/settings', { method: 'PATCH', body: { acceptTerms: false, apply: 'takeover' } });
  add('terms', 'Quillmint');
  const made = await call('/api/schedules', { method: 'POST', body: { ...batchBody({ count: 1 }), confirm: true } });
  app.schedules.runNow(made.body.id);
  await app.schedules.wait();
  const { text } = engine.seen.at(-1);
  assert.match(text, /nobody is watching it/);
  assert.match(text, /Accept required terms: off.*needs-user with kind terms for required agreements or signatures after filling the other fields/);
  assert.doesNotMatch(text, /Ask the user about all of them/);
});

gate('sign-up is offered only when the schedule allows it', async t => {
  const { app, engine, add, call } = await start(t);
  add('foxtrot', 'Foxtrot Labs');
  engine.apply = async (job, { use }) => {
    const outcome = await use('browser_sign_up', {});
    await use('report_application', { outcome: outcome.ok ? 'failed' : 'needs-user', reason: outcome.ok ? 'went on' : 'Sign-up was not allowed.' });
  };
  const off = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ count: 1, signUp: false }), confirm: true } })).body;
  app.schedules.runNow(off.id);
  await app.schedules.wait();
  const offered = engine.seen.at(-1).tools;
  assert.ok(!offered.includes('browser_sign_up'));
  assert.ok(offered.includes('browser_sign_in'));
  assert.equal(engine.results.find(item => item.name === 'browser_sign_up').ok, false);
  add('golf', 'Golf Labs');
  const on = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ count: 1, signUp: true }), confirm: true } })).body;
  app.schedules.runNow(on.id);
  await app.schedules.wait();
  assert.ok(engine.seen.at(-1).tools.includes('browser_sign_up'));
});

// ---------- 9. the second yes, and MCP ----------
gate('making a batch, or changing it to do more, takes a second yes in the page; MCP may only read and stop it', async t => {
  const { app, call } = await start(t);
  assert.equal((await call('/api/schedules', { method: 'POST', body: { ...batchBody(), confirm: true }, mcp: true })).status, 403);
  const made = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ count: 10, minScore: 75, budget: 8, perCompany: 2, scope: ['saved'], signUp: false }), confirm: true } })).body;
  const id = made.id;
  const patch = body => call(`/api/schedules/${id}`, { method: 'PATCH', body });
  const options = () => app.schedules.get(id).options;
  // Each widening change asks first, and nothing changes until it is confirmed.
  for (const wider of [{ count: 11 }, { budget: 9 }, { minScore: 70 }, { scope: ['saved', 'new'] }, { signUp: true }]) {
    const before = options();
    const asked = await patch({ options: { ...before, ...wider } });
    assert.equal(asked.status, 409, JSON.stringify(wider));
    assert.equal(asked.body.confirm, true);
    assert.deepEqual(options(), before);
    assert.equal(batchWidens(before, { ...before, ...wider }), true);
  }
  // A narrowing one, a new name or a new time does not.
  for (const narrower of [{ count: 9 }, { budget: 7 }, { minScore: 80 }, { perCompany: 1 }]) {
    const before = options();
    assert.equal((await patch({ options: { ...before, ...narrower } })).status, 200, JSON.stringify(narrower));
    assert.equal(batchWidens(before, { ...before, ...narrower }), false);
  }
  assert.equal((await patch({ name: 'Mornings', rule: { kind: 'weekdays', days: [1, 2, 3], time: '08:00' } })).status, 200);
  // Pausing needs nothing; resuming asks.
  assert.equal((await patch({ enabled: false })).status, 200);
  assert.equal((await patch({ enabled: true })).status, 409);
  assert.equal(app.schedules.get(id).enabled, false);
  assert.equal((await patch({ enabled: true, confirm: true })).status, 200);
  assert.equal((await patch({ options: { ...options(), count: 12 }, confirm: true })).status, 200);
  assert.equal(options().count, 12);
  // Over MCP: read yes; change, run, resume, remove and "try again" no; stop yes.
  assert.equal((await call(`/api/schedules/${id}`, { mcp: true })).status, 200);
  assert.equal((await call(`/api/schedules/${id}/tries`, { mcp: true })).status, 200);
  assert.equal((await call(`/api/schedules/${id}`, { method: 'PATCH', body: { name: 'x' }, mcp: true })).status, 403);
  assert.equal((await call(`/api/schedules/${id}`, { method: 'PATCH', body: { enabled: true, confirm: true }, mcp: true })).status, 403);
  assert.equal((await call(`/api/schedules/${id}/run`, { method: 'POST', mcp: true })).status, 403);
  assert.equal((await call(`/api/schedules/${id}`, { method: 'DELETE', mcp: true })).status, 403);
  assert.equal((await call('/api/schedules/tries/1/again', { method: 'POST', mcp: true })).status, 403);
  assert.equal((await call(`/api/schedules/${id}/stop`, { method: 'POST', mcp: true })).status, 200);
  // The other kinds are as before over MCP.
  assert.equal((await call('/api/schedules', { method: 'POST', body: { kind: 'digest', rule: { kind: 'daily', time: '08:00' } }, mcp: true })).status, 201);
});

gate('the assistant proposes a batch on a card with its lines, and running one now asks first; "apply to N a day" is this kind', async t => {
  const { app, call, engine, url } = await start(t);
  assert.match(SYSTEM_PROMPT, /apply_batch/);
  assert.match(SYSTEM_PROMPT, /"apply to 20 jobs a day"/);
  const chat = text => {
    const events = [];
    const ended = (async () => {
      const boot = await (await fetch(`${url}/api/bootstrap`)).json();
      const response = await fetch(`${url}/api/assistant/chat`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken }, body: JSON.stringify({ text }) });
      for (const line of (await response.text()).trim().split('\n')) events.push(JSON.parse(line));
      return events;
    })();
    return { events, ended };
  };
  const answerCard = async (text, save) => {
    const reply = chat(text);
    let card = null;
    for (let index = 0; index < 400 && !card; index += 1) {
      await delay(5);
      const open = [...app.assistant.conversations.values()].flatMap(item => (item.asks ? [...item.asks.values()].map(ask => ({ conversation: item, ask })) : []));
      card = open[0] || null;
    }
    assert.ok(card, 'a card');
    const view = card.ask.card || card.ask;
    assert.equal((await call(`/api/assistant/conversations/${card.conversation.id}/answer`, { method: 'POST', body: { askId: card.ask.id, save } })).status, 200);
    await reply.ended;
    return view;
  };
  const proposed = await answerCard(`call:propose_schedule ${JSON.stringify({ kind: 'apply_batch', rule: { kind: 'daily', time: '08:30' }, count: 15, min_score: 75, per_application: 1.75, budget: 6 })}`, true);
  assert.equal(proposed.action, 'create');
  assert.equal(proposed.after.options.perApplication, 1.75);
  assert.deepEqual({ kind: proposed.after.kind, usesAllowance: proposed.after.usesAllowance, count: proposed.after.options.count, minScore: proposed.after.options.minScore, budget: proposed.after.options.budget, signUp: proposed.after.options.signUp },
    { kind: 'apply_batch', usesAllowance: true, count: 15, minScore: 75, budget: 6, signUp: true });
  const made = app.schedules.list().find(item => item.kind === 'apply_batch');
  assert.equal(made.createdBy, 'assistant');
  // Every few hours is no rule for it.
  const refused = chat(`call:propose_schedule ${JSON.stringify({ kind: 'apply_batch', rule: { kind: 'every', hours: 3 } })}`);
  await refused.ended;
  assert.match(engine.results.at(-1).value.error, /never every few hours/);
  const run = await answerCard(`call:run_schedule_now ${JSON.stringify({ id: made.id })}`, false);
  assert.equal(run.action, 'run');
  assert.equal(app.schedules.get(made.id).lastResult, null, 'Cancel ran nothing');
});

// ---------- 7. a user's application goes first; the run goes on by itself, stops, and does not come back ----------
gate('an application the user starts mid-batch goes before the batch\'s next one', async t => {
  const { app, call, engine, add, until } = await start(t);
  await call('/api/assistant/settings', { method: 'PATCH', body: { parallel: 1 } });
  add('hotel', 'Hotel Data');
  add('india', 'India Data');
  const user = add('juliet', 'Juliet Data');
  app.repo.setPostingStatus(user.id, 'new');
  const order = [];
  engine.apply = async (job, { use, wait }) => {
    order.push(job.split(' · ')[0]);
    await wait(job.split(' · ')[0]);
    await use('report_application', { outcome: 'failed', reason: 'Stand-in.' });
  };
  const made = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ count: 2 }), confirm: true } })).body;
  app.schedules.runNow(made.id);
  await until(() => order.length === 1, 'the batch\'s first');
  assert.equal((await call('/api/assistant/applications', { method: 'POST', body: { postingId: user.id } })).body.run.state, 'queued');
  engine.open(order[0]);
  await until(() => order.length === 2, 'the next one');
  assert.equal(order[1], 'Juliet Data', 'the user\'s goes first');
  engine.open('Juliet Data');
  await until(() => order.length === 3, 'the batch\'s second');
  engine.open(order[2]);
  await app.schedules.wait();
  assert.equal(app.schedules.get(made.id).lastResult.tried, 2);
});

gate('a long run lets the 定时 queue go on, says it is running, can be stopped, and does not come back after a restart', async t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-batch-'));
  const first = await start(t, { dataDir, batchHoldMs: 30 });
  const { app, call, engine, add, until } = first;
  add('kilo', 'Kilo Data');
  add('lima', 'Lima Data');
  engine.apply = async (job, { wait, use }) => { await wait(job.split(' · ')[0]); await use('report_application', { outcome: 'failed', reason: 'Stand-in.' }); };
  const made = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ count: 1 }), confirm: true } })).body;
  app.schedules.runNow(made.id);
  await until(() => engine.waits.size === 1, 'the first application');
  // The queue does not wait for it: a digest runs meanwhile.
  await app.schedules.wait();
  const digest = app.schedules.create({ kind: 'digest', rule: { kind: 'daily', time: '07:00' } });
  app.schedules.runNow(digest.id);
  await app.schedules.wait();
  assert.equal(app.schedules.get(digest.id).lastResult.state, 'done');
  const running = app.schedules.get(made.id);
  assert.equal(running.running, true);
  assert.equal(running.runs[0].state, 'running');
  assert.equal((await call(`/api/schedules/${made.id}/run`, { method: 'POST' })).status, 409);
  // Stop: the application is stopped, and the row ends as stopped with what it came to.
  assert.equal((await call(`/api/schedules/${made.id}/stop`, { method: 'POST' })).status, 200);
  await until(() => !app.schedules.get(made.id).running, 'the run ending');
  const stopped = app.schedules.get(made.id).runs[0];
  assert.equal(stopped.state, 'stopped');
  assert.equal(stopped.result.tried, 1);
  // Another run, left going when Dayjob quits.
  app.schedules.runNow(made.id);
  await until(() => engine.waits.size === 1, 'the second run\'s application');
  await first.close();
  const second = await start(t, { dataDir, batchHoldMs: 30 });
  await delay(50);
  const after = second.app.schedules.get(made.id);
  assert.equal(after.running, false);
  assert.equal(after.runs[0].state, 'stopped');
  assert.deepEqual(second.app.db.prepare('SELECT outcome FROM batch_tries WHERE outcome IS NULL').all(), []);
  assert.equal(second.engine.seen.length, 0, 'nothing went on by itself');
});

// ---------- 6. each application's limits ----------
gate('a batch\'s application stops at its limit of steps or of cost, and its row says which', async t => {
  const { app, call, engine, add } = await start(t);
  add('mike', 'Mike Data');
  add('november', 'November Data');
  engine.apply = async (job, { onStep, signal }) => {
    if (job.startsWith('Mike')) for (let round = 0; round < 100 && !signal.aborted; round += 1) { onStep({ usage: USAGE, model: 'claude-opus-5-5' }); await delay(0); }
    else onStep({ usage: { ...USAGE, inputTokens: 2000000 }, model: 'claude-opus-5-5' });
  };
  const made = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ count: 2, budget: 10 }), confirm: true } })).body;
  app.schedules.runNow(made.id);
  await app.schedules.wait();
  const tries = (await call(`/api/schedules/${made.id}/tries`)).body.tries;
  const byJob = Object.fromEntries(tries.map(item => [item.job.split(' · ')[0], item]));
  assert.equal(byJob['Mike Data'].outcome, 'limit');
  assert.equal(byJob['Mike Data'].reason, app.repo.getSettings().language === 'en'
    ? `It stopped after ${BATCH_LIMITS.stagnantSteps} steps without progress.` : `连续 ${BATCH_LIMITS.stagnantSteps} 步没有进展`);
  assert.equal(byJob['Mike Data'].steps, BATCH_LIMITS.stagnantSteps);
  if (engineId === 'compatible-api' || engineId === 'antigravity-cli') {
    const unknown = tries.find(item => item.steps === 2);
    assert.equal(unknown.cost, null);
    assert.notEqual(unknown.outcome, 'limit');
    assert.equal(app.schedules.get(made.id).lastResult.cost, null);
  } else {
  assert.equal(byJob['November Data'].outcome, 'limit');
  assert.equal(byJob['November Data'].reason, app.repo.getSettings().language === 'en' ? 'It stopped at the cost limit of $2.00.' : '已达到单份投递的 $2.00 费用上限');
  assert.ok(byJob['November Data'].cost >= BATCH_LIMITS.cost);
  // The run's budget counted what they spent.
  assert.ok(app.schedules.get(made.id).lastResult.cost >= BATCH_LIMITS.cost);
  }
  // The limit of minutes is a timer on each application's flight, cleared when it ends.
  const index = fs.readFileSync(new URL('../server/assistant/index.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(index, /conversation\.stopClock = workingClock\(conversation\.run\.batch,/);
  assert.match(index, /\.finally\(\(\) => stopClock\?\.\(\)\)/);
});

// ---------- 8. the tabs left for the user (B13; since tab-groups: asleep in the run's group, nothing closed) ----------
gate('ended applications sleep in the group, waiting tabs stay live and room is reclaimed separately', () => {
  assert.equal(BATCH_LIMITS.keptTabs, undefined);
  const rest = BROWSER_SOURCE.slice(BROWSER_SOURCE.indexOf('function restRuns('), BROWSER_SOURCE.indexOf('  function fresh(tab) {'));
  assert.match(rest, /if \(tab === active \|\| waitingOn\(tab\)\) \{ tab\.sleepy = true; continue; \}/);
  assert.match(rest, /sleep\(tab\);/);
  assert.match(rest, /if \(!key \|\| parked\.has\(key\)\) continue;/);
  assert.doesNotMatch(rest, /closeTab/);
  const index = fs.readFileSync(new URL('../server/assistant/index.mjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  assert.match(index, /rest: \(ids, options = \{\}\) => \{ try \{ browser\?\.restRuns\?\.\(ids, options\); \}/);
});

// ---------- 1. the close check before a start ----------
gate('before a start the site is asked whether the job is open where it can say; found open lately, it is not asked', async () => {
  const { createTracker } = await import('../server/jobs/tracker.mjs');
  const { fakeHttp } = await import('./helpers.mjs');
  const now = clock('2026-12-07T17:00:00Z');
  const { repo } = memoryRepo(now);
  const make = (key, jobUrl, site = 'company') => repo.getPosting(repo.upsertPosting(posting({ site, externalId: key, title: `Analyst ${key}`, company: 'Kappa', jobUrl, description: 'SQL.' })).id);
  const gone = make('gone', 'https://careers.kappa.test/jobs/gone');
  const open = make('open', 'https://careers.kappa.test/jobs/open');
  const behind = make('behind', 'https://kappa.wd5.myworkdayjobs.com/External/job/1');
  const { http, calls } = fakeHttp([['/jobs/gone', { status: 404, body: 'Not found' }], ['/jobs/open', { body: '<h1>Analyst</h1>' }]]);
  const tracker = createTracker({ repo, http, now, log: () => {} });
  assert.equal(await tracker.checkOne(gone), false);
  assert.ok(repo.getPosting(gone.id).closedAt, 'put down as closed, as the posting check does');
  // A page that is there says nothing either way about a site that is not sure.
  assert.equal(await tracker.checkOne(open), null);
  // Behind a sign-in: never asked.
  assert.equal(await tracker.checkOne(behind), null);
  assert.deepEqual(calls.map(call => new URL(call.url).pathname), ['/jobs/gone', '/jobs/gone', '/jobs/open']);
  // Found open within three days: not asked again.
  repo.markChecked(open.id, true);
  now.advance(2 * 24 * 3600e3);
  assert.equal(await tracker.checkOne(repo.getPosting(open.id)), null);
  assert.equal(calls.length, 3);
});

// ---------- the first review of PR #95 ----------
gate('pausing a scheduled applying that is running stops the run; a mailed code parks the job when reading mail is off', async t => {
  const { app, call, engine, add, until } = await start(t, { batchHoldMs: 30 });
  add('mike', 'Mike Data', { datePosted: '2026-12-01' });
  add('november', 'November Data', { datePosted: '2026-12-05' });
  engine.apply = async (job, { wait, use }) => {
    if (job.startsWith('November')) {
      const code = await use('browser_mail_code', {});
      assert.equal(code.value.status, 'off');
      return;
    }
    await wait('mike');
    await use('report_application', { outcome: 'failed', reason: 'Stand-in.' });
  };
  const made = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ count: 1 }), confirm: true } })).body;
  app.schedules.runNow(made.id);
  await until(() => engine.waits.size === 1, 'the application');
  await until(() => app.schedules.get(made.id).running, 'the run going on by itself');
  assert.equal((await call(`/api/schedules/${made.id}`, { method: 'PATCH', body: { enabled: false } })).status, 200);
  await until(() => !app.schedules.get(made.id).running, 'the paused run ending');
  assert.equal(app.schedules.get(made.id).runs[0].state, 'stopped');
  // November went first: the site mailed a code and reading mail is off (as it is at first), and nobody is there to
  // type it. Mike was at work when the schedule was paused.
  const tries = (await call(`/api/schedules/${made.id}/tries`)).body.tries;
  assert.deepEqual(tries.map(item => [item.job.split(' · ')[0], item.outcome, item.reason]).sort(), [
    ['Mike Data', 'stopped', ''], ['November Data', null, app.repo.getSettings().language === 'en' ? 'Waiting for email verification' : '等你完成邮件验证']]);
  assert.equal(tries.find(item => item.job.startsWith('November')).parked.kind, 'mail');
});

gate('the browser holds a fact however the answer would go in: a row of buttons, the keys, and its own look before a send or a next (review of PR #95)', () => {
  // A question drawn as two buttons is told as a choice: its question, the buttons' words as the options.
  const row = { label: 'Are you legally authorized to work in the United States', kind: 'radio', type: '', options: ['Yes', 'No'], required: true, choice: 'button' };
  assert.deepEqual(factVerdict(row, 'No', PROFILE), { key: 'workAuthorized', ok: false, missing: false, expected: 'Yes' });
  assert.equal(factVerdict(row, 'Yes', PROFILE).ok, true);
  const sponsor = { ...row, label: 'Will you now or in the future require sponsorship for employment visa status' };
  assert.equal(factVerdict(sponsor, 'No', PROFILE).missing, true);
  // The page reader: the button row, the focused field, every question's answer, and a card field.
  const PAGE_SOURCE = fs.readFileSync(new URL('../desktop/browser-page.cjs', import.meta.url), 'utf8').replace(/\r\n/g, '\n');
  for (const method of ['fact({ ref })', 'focusFact()', 'answers()', 'cardHere()', 'function buttonRow(element)', 'function factOf(start)']) assert.ok(PAGE_SOURCE.includes(method), method);
  // A click on a button is gated like a choice; a click that sends or goes on, and Enter or Space, first have the page read.
  const click = BROWSER_SOURCE.slice(BROWSER_SOURCE.indexOf('async click('), BROWSER_SOURCE.indexOf('async click(') + 6000);
  assert.match(click, /menuitemcheckbox\|button\)\$\/\.test\(target\.role\)\) && ref \? await factGate\(/);
  // Before every click on what is not an answer nor a field; a wrong answer ends it there only at a send or a go-on.
  assert.match(click, /if \(context\.batch && !answer && !target\.choice && [^\n]*\) \{\s*await factCheck\(tab, context, \{ goesOn: Boolean\(target\.risky\) \|\| GOES_ON\.test\(String\(target\.name \|\| ''\)\) \}\);/);
  for (const words of ['Save & Next', 'Save and Next', 'Go to next step', 'Save and proceed', 'Apply', 'Forward', '下一页', 'Review application']) assert.match(words, new RegExp(/GOES_ON = (\/.*\/i);/.exec(BROWSER_SOURCE)[1].slice(1, -2), 'i'), words);
  assert.ok(click.indexOf('await factCheck(tab, context)') < click.indexOf('await approve('), 'read before anything is sent');
  const key = BROWSER_SOURCE.slice(BROWSER_SOURCE.indexOf('    async key({ key }, context) {'), BROWSER_SOURCE.indexOf('    async scroll('));
  assert.match(key, /if \(context\.batch && \(CHOICE_KEYS\.includes\(key\) \|\| key === 'Enter'\)\) \{/);
  assert.match(key, /if \(context\.batch && \(key === 'Enter' \|\| key === 'Space'\)\) await factCheck\(tab, context, \{ goesOn: true \}\);/);
  // Enter or Space on a control that is itself an answer is taken as a click on it, with its own words.
  assert.match(key, /\(key === 'Enter' \|\| key === 'Space'\) && field\.value !== undefined\) factHolds\(field, field\.value\);/);
  assert.ok(key.indexOf('factCheck') < key.indexOf('press(tab.view.webContents, key)'));
  for (const press of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Space', 'Home', 'End', 'PageUp', 'PageDown']) assert.ok(BROWSER_SOURCE.includes(`'${press}'`), press);
  // Its own look: the legal and personal facts, never the degree or the years (a site fills those from the resume).
  assert.deepEqual(SEND_FACT_KEYS, ['needsSponsorship', 'workAuthorized', 'willingToRelocate', 'authorizedWithoutSponsorship', 'salary', 'startDate', 'eeoGender', 'eeoRace', 'eeoVeteran', 'eeoDisability']);
  const check = BROWSER_SOURCE.slice(BROWSER_SOURCE.indexOf('async function factCheck('), BROWSER_SOURCE.indexOf('// Resolves true when auto-submit'));
  assert.match(check, /await page\(tab, 'correctFact',/);
  assert.match(check, /if \(changes\.length\) fail\(409, .*did not keep the profile answer/);
  assert.doesNotMatch(check, /field\.answer[^)]*\)\s*[,`]/, 'what a field holds is never said');
  // An address the model gives opens only on a site this application has been on.
  const open = BROWSER_SOURCE.slice(BROWSER_SOURCE.indexOf('    async open({ url, newTab }, context) {'), BROWSER_SOURCE.indexOf('    async read({ query, maxChars }'));
  assert.match(open, /if \(context\?\.batch\) \{[\s\S]*context\.batch\.home[\s\S]*const may = batchOpen\(target, \{ known, access: context\.batch\.access, local: localLinks \}\);\s*if \(may\.why === 'fence'\) fail\(409/);
  assert.ok(open.indexOf('if (context?.batch)') < open.indexOf('openTab('));
  // A card field is a payment, in the page or in a payment service's frame.
  assert.match(BROWSER_SOURCE, /if \(framed \|\| \(await page\(tab, 'cardHere'\)\.catch\(\(\) => null\)\)\?\.card\) sign = 'payment';/);
});

// ---------- an application acts only in a window that is drawn ----------
gate('a window that cannot be drawn ends the user\'s own application at once; another "ends" still ends only a batch\'s', async t => {
  const why = 'Dayjob 的窗口没有显示，页面无法操作 / The Dayjob window is not shown, so the page cannot be worked on';
  const browser = fakeBrowser({
    click: input => {
      if (input.ref === 'e1') throw Object.assign(new Error('The Dayjob window is minimized or hidden and could not be brought back.'), { status: 409, ends: 'window', why, always: true });
      throw Object.assign(new Error('A check that the visitor is a person.'), { status: 409, ends: 'needs-user', why: 'A human check.' });
    },
  });
  const { app, call, engine, add, until, conversationOf } = await start(t, { browser });
  const hidden = add('hidden', 'Hidden Co');
  const human = add('human', 'Human Co');
  const after = [];
  engine.apply = async (job, { use, signal }) => {
    if (job.startsWith('Hidden')) {
      const first = await use('browser_click', { ref: 'e1' });
      assert.equal(first.ok, false);
      // The reply is stopped there: nothing after it reaches a tool.
      if (!signal.aborted) after.push(await use('browser_read', {}));
    }
    if (job.startsWith('Human')) {
      await use('browser_click', { ref: 'e2' });
      // The user's own application is not ended by a human check: the model says so itself.
      after.push('human-went-on');
      await use('report_application', { outcome: 'failed', reason: 'The model gave up.' });
    }
    if (signal.aborted) throw signal.reason;
  };
  for (const item of [hidden, human]) assert.equal((await call('/api/assistant/applications', { method: 'POST', body: { postingId: item.id } })).status, 201);
  await until(() => [hidden, human].every(item => conversationOf(item.id)?.run.state === 'done'), 'both applications to end');
  const hiddenRun = conversationOf(hidden.id).run;
  assert.equal(hiddenRun.outcome, 'window');
  assert.equal(hiddenRun.reason, why);
  assert.deepEqual(after, ['human-went-on']);
  assert.deepEqual([conversationOf(human.id).run.outcome, conversationOf(human.id).run.reason], ['failed', 'The model gave up.']);
  // What ended a reply holds for that reply only: the next one ends as it goes.
  assert.equal(hiddenRun.forced, null);
  void app;
});
}
