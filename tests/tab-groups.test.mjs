// 标签页分组 (tab-groups): the Dayjob browser holds 50 tabs, sleeping ones too; each 定时投递 run has a group of its
// own whose tabs sleep once their try ends (待核实 too) and go by themselves after 7 days; and a run with no room in
// the browser does not start: it waits (said once), starts by itself once there is room, and is skipped when the day
// it was due on ends. No Electron here: the schedules and the batch run with stand-ins, and what lives in the desktop
// browser is read from its source here and driven in the smoke test (groups part).
process.env.TZ = 'America/Los_Angeles';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { clock, memoryRepo } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createSchedules, roomWords } from '../server/jobs/schedules.mjs';
import { BATCH_DEFAULTS, BATCH_LIMITS, BROWSER_TABS } from '../server/jobs/schedule-rules.mjs';
import { createBatches } from '../server/assistant/batch.mjs';
import { message } from '../server/messages.mjs';
import { resultText } from '../src/dayjob/schedule-text.js';

const HOUR = 3600e3;
const local = (...parts) => new Date(...parts);
const source = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BROWSER = source('desktop/browser.cjs');

// ---------- the room rules in schedules.mjs ----------
function center(now, room) {
  const { db, repo } = memoryRepo(now);
  repo.updateSettings({ schedule: { enabled: false }, tracking: { checkClosed: false } });
  const runs = [];
  const waited = [];
  const plain = name => ({ async run({ schedule, trigger }) { runs.push({ kind: name, id: schedule.id, trigger }); return { checked: 1 }; } });
  // The posting check stands in for the batch here: it needs room, as the batch's kind does (app.mjs).
  const roomy = { ...plain('posting_check'), room: () => room.short, waiting: (schedule, short) => waited.push({ id: schedule.id, ...short }) };
  const schedules = createSchedules({ db, repo, now, log: () => {}, kinds: { posting_check: roomy, digest: plain('digest') } });
  const tick = async () => { schedules.tick(); await schedules.wait(); };
  return { schedules, runs, waited, tick };
}

test('a run due with no room waits, said once; it starts by itself once there is room, and other schedules go on meanwhile', async () => {
  const now = clock(local(2026, 11, 14, 8, 0));
  const room = { short: { open: 49, max: 50, free: 1, needed: 6 } };
  const { schedules, runs, waited, tick } = center(now, room);
  const batch = schedules.create({ kind: 'posting_check', rule: { kind: 'daily', time: '09:00' } });
  const other = schedules.create({ kind: 'digest', rule: { kind: 'daily', time: '09:00' } });
  now.set(local(2026, 11, 14, 9, 0));
  await tick();
  assert.deepEqual(runs.map(run => run.id), [other.id], 'the other one ran; this one did not start');
  const last = schedules.get(batch.id).lastResult;
  assert.equal(last.state, 'waiting');
  assert.equal(last.reason, 'no-room');
  assert.deepEqual([last.open, last.max, last.needed, last.free], [49, 50, 6, 1]);
  assert.equal(waited.length, 1);
  // A minute later, and again: still waiting, not said again.
  now.advance(60e3);
  await tick();
  now.advance(60e3);
  await tick();
  assert.equal(waited.length, 1, 'one notification');
  assert.equal(runs.filter(run => run.id === batch.id).length, 0);
  // Room now: it starts by itself.
  room.short = null;
  now.advance(60e3);
  await tick();
  assert.equal(runs.filter(run => run.id === batch.id).length, 1);
  assert.equal(schedules.get(batch.id).lastResult.state, 'done');
  assert.equal(schedules.get(batch.id).nextRunAt, local(2026, 11, 15, 9, 0).toISOString(), 'tomorrow\'s time counts');
});

test('still no room when the day it was due on ends: skipped (no-room), and the next day\'s time counts; run now is refused', async () => {
  const now = clock(local(2026, 11, 14, 8, 0));
  const room = { short: { open: 50, max: 50, free: 0, needed: 6 } };
  const { schedules, runs, waited, tick } = center(now, room);
  const batch = schedules.create({ kind: 'posting_check', rule: { kind: 'daily', time: '21:00' } });
  now.set(local(2026, 11, 14, 21, 0));
  await tick();
  assert.equal(schedules.get(batch.id).lastResult.state, 'waiting');
  now.set(local(2026, 11, 14, 23, 59));
  await tick();
  assert.equal(schedules.get(batch.id).lastResult.state, 'waiting', 'still the same day');
  now.set(local(2026, 11, 15, 0, 1));
  await tick();
  const last = schedules.get(batch.id).lastResult;
  assert.equal(last.state, 'skipped');
  assert.equal(last.reason, 'no-room');
  assert.equal(schedules.get(batch.id).nextRunAt, local(2026, 11, 15, 21, 0).toISOString());
  assert.equal(runs.length, 0);
  assert.equal(waited.length, 1);
  // That day's time with room: it runs as usual.
  room.short = null;
  now.set(local(2026, 11, 15, 21, 0));
  await tick();
  assert.equal(runs.length, 1);
  // Run now with no room: refused, in words that say how many to close.
  room.short = { open: 48, max: 50, free: 2, needed: 9 };
  assert.throws(() => schedules.runNow(batch.id), error => error.status === 409 && error.message === roomWords(room.short));
  assert.equal(roomWords(room.short), 'There is no room in the Dayjob browser: it has 48 tabs open, sleeping ones included (at most 50). Close 7 and run it again.');
});

// ---------- the batch (batch.mjs) ----------
function shelf(now) {
  const { db, repo } = memoryRepo(now);
  db.exec('PRAGMA foreign_keys = OFF');
  const add = key => {
    const item = repo.upsertPosting(posting({ site: 'company', externalId: key, title: `Analyst ${key}`, company: `Company ${key}`, jobUrl: `https://jobs.example-${key}.test/apply/${key}`, description: 'SQL.', datePosted: '2026-12-01' }));
    db.prepare('UPDATE postings SET status = ? WHERE id = ?').run('saved', item.id);
    return item;
  };
  return { db, repo, add };
}
function fakeApps({ decide, room = () => null, parallel = 1 }) {
  const runs = new Map();
  const listeners = new Set();
  const started = [];
  const rested = [];
  let count = 0;
  const apps = {
    start(postingId, batch) {
      const id = `c${++count}`;
      runs.set(id, { postingId, batch, state: 'working', outcome: null, reason: '', steps: 0, cost: 0 });
      started.push({ postingId, batch });
      setTimeout(() => { Object.assign(runs.get(id), { state: 'done', ...decide(count) }); for (const listener of [...listeners]) listener(id); }, 1);
      return id;
    },
    info: id => (runs.has(id) ? { ...runs.get(id) } : null),
    stop: () => {},
    parallel: () => parallel,
    busy: () => [],
    onEnded: listener => { listeners.add(listener); return () => listeners.delete(listener); },
    rest: (ids, options = {}) => rested.push({ ids: [...ids], ...options }),
    room,
  };
  return { apps, started, rested };
}
const schedule = (options = {}) => ({ id: 'batch-1', name: 'Every morning', options: { ...BATCH_DEFAULTS, scope: ['saved'], ...options } });

test('a run\'s tries are given its group, named for the schedule and the minute it began; every tab not sent and recorded sleeps, 待核实 too', async () => {
  const now = clock(local(2026, 11, 14, 9, 5));
  const place = shelf(now);
  for (const key of ['a', 'b', 'c']) place.add(key);
  const outcomes = ['submitted', 'unconfirmed', 'failed'];
  const { apps, started, rested } = fakeApps({ decide: index => ({ outcome: outcomes[index - 1], cost: 0.1, steps: 3 }) });
  const batches = createBatches({ db: place.db, repo: place.repo, applications: apps, now, log: () => {}, say: (key, params) => message('en', key, params) });
  const result = await batches.run({ schedule: schedule({ count: 3 }), runId: 42 });
  assert.equal(started.length, 3);
  for (const each of started) assert.deepEqual(each.batch.group, { id: 'run-batch-1-42', name: 'Every morning · 12-14 09:05', scheduleId: 'batch-1', runId: '42', startedAt: now().getTime() });
  assert.equal(result.group, 'run-batch-1-42');
  const restedIds = rested.flatMap(item => item.ids);
  assert.deepEqual(restedIds.sort(), ['c2', 'c3'], 'the unconfirmed one and the failed one sleep; the sent one does not (it is closed)');
  assert.deepEqual(rested.at(-1), { ids: [], endGroup: 'run-batch-1-42' }, 'the run\'s end starts its group\'s days');
});

test('a run starts with one free or reclaimable tab regardless of 同时申请, and one that runs out of room ends on "room"', async () => {
  const now = clock(local(2026, 11, 14, 9, 0));
  const place = shelf(now);
  for (const key of ['a', 'b', 'c', 'd', 'e']) place.add(key);
  let free = 9;
  let reclaimable = 0;
  // Each application opens two tabs, which stay asleep after it ends.
  const { apps, started } = fakeApps({ decide: () => ({ outcome: 'failed', cost: 0, steps: 2 }), room: () => ({ max: 50, open: 50 - free, free, reclaimable }), parallel: 3 });
  const start = apps.start;
  apps.start = (...args) => { free -= 2; return start(...args); };
  const batches = createBatches({ db: place.db, repo: place.repo, applications: apps, now, log: () => {}, notify: () => {}, say: (key, params) => message('en', key, params) });
  assert.equal(BATCH_LIMITS.roomPerTry, 1);
  assert.equal(batches.roomToStart(), null, '9 free for 3 places');
  free = 0;
  assert.deepEqual(batches.roomToStart(), { open: 50, max: 50, free: 0, needed: 1 });
  reclaimable = 1;
  assert.equal(batches.roomToStart(), null);
  reclaimable = 0;
  free = 1;
  assert.equal(batches.roomToStart(), null);
  free = 8;
  const result = await batches.run({ schedule: schedule({ count: 5 }), runId: 7 });
  assert.equal(result.ended, 'room');
  assert.equal(started.length, 4, 'each successive job starts as long as any slot is free');
  // A run that sent its count with too little room left ends on its count, not on room.
  const sent = shelf(now);
  for (const key of ['s1', 's2', 's3']) sent.add(key);
  let left = 4;
  const full = fakeApps({ decide: () => ({ outcome: 'submitted', cost: 0, steps: 2 }), room: () => ({ max: 50, open: 50 - left, free: left }) });
  const fullStart = full.apps.start;
  full.apps.start = (...args) => { left -= 1; return fullStart(...args); };
  const counted = await createBatches({ db: sent.db, repo: sent.repo, applications: full.apps, now, log: () => {}, notify: () => {}, say: (key, params) => message('en', key, params) })
    .run({ schedule: schedule({ count: 2 }), runId: 8 });
  assert.equal(counted.ended, 'count');
  assert.equal(full.started.length, 2);
  // No browser to ask: always room.
  const none = createBatches({ db: place.db, repo: place.repo, applications: { ...apps, room: () => null }, now, log: () => {} });
  assert.equal(none.roomToStart(), null);
});

// ---------- the words ----------
test('the words: the waiting notification, the run that ran out of room, the 定时 page\'s lines and the Chinese for run now', () => {
  const zh = message('zh', 'batchWaiting', { name: 'Morning', open: 49, max: 50, needed: 9, free: 1 });
  assert.equal(zh.title, '定时投递还没开始：Morning');
  assert.equal(zh.body, '没有开始：浏览器已有 49 个标签页（上限 50，睡着的也算），腾出 8 个后会自己开始。今天一直没有空位，这次就跳过。');
  const en = message('en', 'batchWaiting', { name: 'Morning', open: 49, max: 50, needed: 9, free: 1 });
  assert.match(en.body, /^It did not start: the browser has 49 tabs open \(at most 50, sleeping ones included\)\. Close 8 and it starts by itself\./);
  assert.match(message('zh', 'batchDone', { sent: 1, unconfirmed: 0, needsUser: 0, failed: 2, cost: 0, ended: 'room' }).body, /。浏览器里没有空位了（上限 50 个标签页，睡着的也算），先停下/);
  assert.equal(resultText({ state: 'waiting', open: 49, max: 50, needed: 9, free: 1 }, 'zh'), '等浏览器腾出空位：已有 49 个标签页（上限 50），关掉 8 个后会自己开始');
  assert.equal(resultText({ state: 'skipped', reason: 'no-room' }, 'en'), 'Skipped: the browser had no room all day');
  assert.match(resultText({ state: 'done', sent: 1, failed: 2, ended: 'room' }, 'zh'), /浏览器没有空位了$/);
  const serverText = source('src/dayjob/server-text.js');
  const [pattern] = serverText.match(/\[\/\^There is no room in the Dayjob browser.*?\$\/,/s) || [''];
  assert.ok(pattern, 'run now\'s refusal has Chinese');
  assert.ok(new RegExp(pattern.slice(2, -2)).test(roomWords({ open: 48, max: 50, needed: 9, free: 2 })));
});

// ---------- the desktop browser's source ----------
test('the browser: 50 tabs with sleeping ones counted, only ended schedule sleepers reclaimed for room, a sleeper holds no page, groups kept and gone after 7 days', () => {
  assert.equal(BROWSER_TABS.max, 50);
  assert.equal(BROWSER_TABS.groupDays, 7);
  assert.match(BROWSER, /\nconst MAX_TABS = 50;\n/);
  assert.match(BROWSER, /\nconst GROUP_DAYS = 7;\n/);
  // Room includes sleepers. Only a completed schedule may return an unused slot.
  assert.match(BROWSER, /const count = \(\) => tabs\.length \+ sleepers\.length;/);
  assert.match(BROWSER, /if \(count\(\) < limits\.tabs\) return true;\s+const oldest = reclaimable\(\)\[0\];\s+if \(!oldest\) return false;\s+closeTab\(oldest\.id\);/);
  assert.match(BROWSER, /parked\.has\(key\) \|\| replies\.has\(key\) \|\| runs\.get\(key\)\?\.busy/);
  assert.match(BROWSER, /tabs: MAX_TABS \};/);
  assert.doesNotMatch(BROWSER, /resting/);
  // A sleeper is a record, not a tab: the tab and its page are closed.
  const sleep = BROWSER.slice(BROWSER.indexOf('  function sleep(tab) {'), BROWSER.indexOf('  function wakeSleeper('));
  assert.match(sleep, /const record = .*\{ id: tab\.id, order: tab\.order, url, title: .*group: tab\.group \|\| null,\s+applying: tab\.applying \? \{ \.\.\.tab\.applying \} : null/s);
  // The tab is closed before its record sleeps: closeTab(id) would take a sleeper of the same id instead (found by
  // the smoke: the tabs stayed awake).
  assert.match(sleep, /forget\(tab\);\s+tab\.view\.webContents\.close\(\);\s+if \(record\) sleepers\.push\(record\);/);
  assert.doesNotMatch(sleep, /closeTab\(/);
  // Waking keeps the id, the place, the group and the job, and gives the tab back to its application.
  const wake = BROWSER.slice(BROWSER.indexOf('  function wakeSleeper('), BROWSER.indexOf('  function drowse('));
  assert.match(wake, /openTab\(item\.url, \{ activate, woken: item \}\)/);
  assert.match(wake, /tab\.applying = item\.applying \? \{ \.\.\.item\.applying \} : null;/);
  assert.match(wake, /run\.tabs\.push\(tab\)/);
  // Kept over a restart: group and job with each tab, the groups.
  assert.match(BROWSER, /\.\.\.\(item\.applying\?\.postingId \? \{ posting: item\.applying\.postingId, run: item\.applying\.run \|\| '' \} : \{\}\)/);
  assert.match(BROWSER, /const \{ conversation, applying \} = restoredOwner\(item\);/);
  // A group goes GROUP_DAYS after its run ended.
  assert.match(BROWSER, /const old = Date\.now\(\) - GROUP_DAYS \* 24 \* 3600e3;/);
  // An application a schedule sends wakes only its own sleeping tabs.
  assert.match(BROWSER, /if \(target && context\?\.batch && target\.conversation !== context\.run\?\.key\) fail\(409/);
});
