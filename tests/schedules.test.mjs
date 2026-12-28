// 定时 (jobs/schedules.mjs, jobs/schedule-rules.mjs) and the posting check (tracker.checkPostings), in the time
// zone the rules are written for: the computer's own, here Los Angeles, which changes its clocks.
process.env.TZ = 'America/Los_Angeles';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { clock, fakeHttp, fixture, memoryRepo } from './helpers.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createTracker } from '../server/jobs/tracker.mjs';
import { createSchedules } from '../server/jobs/schedules.mjs';
import { MAX_SCHEDULES, nextRun, validateRule } from '../server/jobs/schedule-rules.mjs';
import { closeCheck } from '../server/jobs/close-check.mjs';
import { createApp } from '../server/app.mjs';

const HOUR = 3600e3;
const DAY = 24 * HOUR;
const local = (...parts) => new Date(...parts);
const at = (rule, after, lastRunAt = null) => nextRun(rule, { after, lastRunAt });

test('a daily rule runs at its time each day, once, the days the clocks change too', () => {
  const daily = { kind: 'daily', time: '08:30' };
  assert.equal(at(daily, local(2026, 9, 21, 7, 0)), local(2026, 9, 21, 8, 30).toISOString(), 'later today');
  assert.equal(at(daily, local(2026, 9, 21, 9, 0)), local(2026, 9, 22, 8, 30).toISOString(), 'tomorrow, once today\'s time has gone');
  assert.equal(at(daily, local(2026, 11, 31, 23, 0)), local(2027, 0, 1, 8, 30).toISOString(), 'over the turn of the year');
  // Ran today already (a time moved later after today's run): not again today.
  assert.equal(at({ kind: 'daily', time: '20:00' }, local(2026, 9, 21, 9, 0), local(2026, 9, 21, 8, 30).toISOString()), local(2026, 9, 22, 20, 0).toISOString());

  // 8 March 2026: 02:00 becomes 03:00. A time that does not exist that day comes an hour later, once.
  const early = { kind: 'daily', time: '02:30' };
  const spring = at(early, local(2026, 2, 8, 0, 0));
  assert.equal(spring, '2026-03-08T10:30:00.000Z', '03:30 summer time');
  assert.equal(at(early, new Date(spring), spring), local(2026, 2, 9, 2, 30).toISOString());
  assert.equal(at(daily, local(2026, 2, 8, 0, 0)), '2026-03-08T15:30:00.000Z');

  // 1 November 2026: 02:00 becomes 01:00 again, so 01:30 comes twice. It runs at the first, and not at the second.
  const twice = { kind: 'daily', time: '01:30' };
  const fall = at(twice, local(2026, 10, 1, 0, 0));
  assert.equal(fall, '2026-11-01T08:30:00.000Z', 'the first 01:30 (summer time)');
  assert.equal(at(twice, new Date(Date.parse(fall) + HOUR), fall), local(2026, 10, 2, 1, 30).toISOString(), 'not at the second 01:30');
  assert.equal(at(twice, new Date(Date.parse(fall) + HOUR)), local(2026, 10, 2, 1, 30).toISOString(), 'nor without the last run to go by');
  assert.equal(at(daily, local(2026, 10, 1, 0, 0)), '2026-11-01T16:30:00.000Z', '08:30 winter time');
});

test('a weekday rule runs on its days only, across the week', () => {
  const weekdays = { kind: 'weekdays', days: [1, 3, 5], time: '09:00' };
  // Thursday 22 October 2026 -> Friday 23.
  assert.equal(at(weekdays, local(2026, 9, 22, 12, 0)), local(2026, 9, 23, 9, 0).toISOString());
  // Friday after 09:00 -> Monday 26.
  assert.equal(at(weekdays, local(2026, 9, 23, 10, 0)), local(2026, 9, 26, 9, 0).toISOString());
  // Sunday only (7).
  assert.equal(at({ kind: 'weekdays', days: [7], time: '18:00' }, local(2026, 9, 26, 10, 0)), local(2026, 10, 1, 18, 0).toISOString());
  assert.deepEqual(validateRule({ kind: 'weekdays', days: [5, 1, 1, 3], time: '09:00' }).days, [1, 3, 5], 'kept in order, once each');
});

test('an every-N-hours rule counts from its last run, and a one-time rule runs once', () => {
  const every = { kind: 'every', hours: 6 };
  const now = local(2026, 9, 21, 10, 0);
  assert.equal(at(every, now), local(2026, 9, 21, 16, 0).toISOString(), 'never run: one interval from now (saving does not run it)');
  assert.equal(at(every, now, local(2026, 9, 21, 7, 0).toISOString()), local(2026, 9, 21, 13, 0).toISOString());
  // Over the night the clocks go back, six hours are six hours.
  assert.equal(at({ kind: 'every', hours: 1 }, local(2026, 10, 1, 0, 0), '2026-11-01T08:30:00.000Z'), '2026-11-01T09:30:00.000Z');
  const once = { kind: 'once', at: '2026-10-25T14:00' };
  assert.equal(at(once, now), local(2026, 9, 25, 14, 0).toISOString());
  assert.equal(at(once, now, local(2026, 9, 25, 14, 0).toISOString()), null, 'not again once it has run');
});

test('a rule is one of four kinds, never a cron string, and runs at most once an hour', () => {
  const refused = [
    ['0 9 * * *', /not a cron string/],
    [{ kind: 'cron', expression: '0 9 * * *' }, /not a kind of schedule rule/],
    [{ kind: 'every', hours: 0.5 }, /at most once an hour/],
    [{ kind: 'every', hours: 0 }, /at most once an hour/],
    [{ kind: 'every', hours: 25 }, /at most once an hour/],
    [{ kind: 'every', minutes: 30 }, /at most once an hour/],
    [{ kind: 'daily', time: '24:00' }, /HH:MM/],
    [{ kind: 'daily', time: '9:00' }, /HH:MM/],
    [{ kind: 'daily' }, /HH:MM/],
    [{ kind: 'weekdays', days: [], time: '09:00' }, /1 to 7/],
    [{ kind: 'weekdays', days: [0], time: '09:00' }, /1 to 7/],
    [{ kind: 'once', at: '2026-02-30T10:00' }, /real date/],
    [{ kind: 'once', at: '2026-10-25 14:00' }, /real date/],
    [null, /must be an object/],
    [[{ kind: 'daily', time: '09:00' }], /must be an object/],
  ];
  for (const [rule, why] of refused) {
    assert.throws(() => validateRule(rule), error => error.status === 400 && why.test(error.message) && /A rule is one of/.test(error.message), JSON.stringify(rule));
  }
  assert.deepEqual(validateRule({ kind: 'daily', time: '07:05', extra: 1 }), { kind: 'daily', time: '07:05' });
});

// A center with stand-in kinds: each run is put down, and can be held until let go.
function center({ now = clock(local(2026, 9, 21, 7, 0)), settings, meta = {} } = {}) {
  const { db, repo } = memoryRepo(now);
  if (settings) repo.updateSettings(settings);
  for (const [key, value] of Object.entries(meta)) repo.setMeta(key, value);
  const runs = [];
  const holds = new Map();
  const kind = name => ({
    async run({ schedule, trigger, signal }) {
      const entry = { kind: name, id: schedule.id, trigger, at: now().toISOString(), over: false };
      runs.push(entry);
      if (holds.has(schedule.id)) {
        const entry = holds.get(schedule.id);
        holds.delete(schedule.id);
        await new Promise((resolve, reject) => {
          entry.release = resolve;
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      entry.over = true;
      return { checked: 1 };
    },
  });
  const statusSaved = [];
  const schedules = createSchedules({ db, repo, now, log: () => {}, kinds: { search: kind('search'), posting_check: kind('posting_check'), status_check: kind('status_check') },
    mirror: { statusCheck: enabled => statusSaved.push(enabled) } });
  const tick = async () => { schedules.tick(); await schedules.wait(); };
  // The next run of that schedule waits until let go (or stopped).
  const hold = id => { const entry = {}; holds.set(id, entry); return () => { holds.delete(id); entry.release?.(); }; };
  return { db, repo, now, schedules, runs, tick, hold, statusSaved };
}
const userCheck = (schedules, rule, options = {}) => schedules.create({ kind: 'posting_check', rule, options });

test('the old settings become three schedules once, with the same switches, and stay in step with them', () => {
  for (const on of [true, false]) {
    const { repo, schedules, statusSaved } = center({ settings: { schedule: { enabled: on, time: '07:45' }, tracking: { checkClosed: on } }, meta: { statusCheck: { enabled: on, mail: true, pages: true } } });
    const list = schedules.list();
    assert.deepEqual(list.map(item => [item.builtin, item.enabled, item.rule]), [
      ['search', on, { kind: 'daily', time: '07:45' }],
      ['posting_check', on, { kind: 'daily', time: '07:45' }],
      ['status_check', on, { kind: 'daily', time: '07:45' }],
    ]);
    assert.deepEqual(list[1].options, { scope: ['applied', 'saved'], limit: 60 });
    assert.deepEqual(list[2].options, { atStart: true });
    assert.equal(Boolean(list[0].nextRunAt), on);

    // From then on the table is what counts, and the settings follow it.
    const search = schedules.builtin('search');
    schedules.update(search.id, { enabled: on, rule: { kind: 'daily', time: '10:15' } });
    assert.deepEqual(repo.getSettings().schedule, { enabled: on, time: '10:15' });
    schedules.update(schedules.builtin('posting_check').id, { enabled: !on });
    assert.equal(repo.getSettings().tracking.checkClosed, !on);
    schedules.update(schedules.builtin('status_check').id, { enabled: !on });
    assert.deepEqual(statusSaved, [!on]);
    // And the other way round: the switches where they still are move the schedule.
    schedules.adopt({ schedule: { enabled: !on, time: '11:00' }, checkClosed: on, statusCheck: on });
    assert.deepEqual([schedules.builtin('search').enabled, schedules.builtin('search').rule.time], [!on, '11:00']);
    assert.equal(schedules.builtin('posting_check').enabled, on);
    assert.equal(schedules.builtin('status_check').enabled, on);
  }
});

test('the schedules are kept: opened again, the database has the same three and nothing doubles', t => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-schedules-'));
  let second = null;
  // Close before removing: Windows will not remove a folder whose database is still open.
  t.after(async () => { try { await second?.close(); } finally { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } });
  return (async () => {
    const first = await createApp({ dataDir, startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), notify: () => {}, log: () => {}, detectJobspy: async () => ({ available: false }) });
    first.schedules.update(first.schedules.builtin('search').id, { rule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '09:10' } });
    first.repo.updateSettings({ schedule: { time: '05:00' } });
    await first.close();
    second = await createApp({ dataDir, startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), notify: () => {}, log: () => {}, detectJobspy: async () => ({ available: false }) });
    assert.equal(second.schedules.list().length, 3);
    assert.deepEqual(second.schedules.builtin('search').rule, { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '09:10' }, 'the table, not the old setting');
  })();
});

test('at most 20 schedules; a builtin one can be paused but not removed', () => {
  const { schedules } = center();
  for (let index = schedules.list().length; index < MAX_SCHEDULES; index += 1) userCheck(schedules, { kind: 'every', hours: 24 });
  assert.equal(schedules.list().length, 20);
  assert.throws(() => userCheck(schedules, { kind: 'daily', time: '09:00' }), error => error.status === 409 && /at most 20/.test(error.message), 'the 21st');
  assert.throws(() => schedules.create({ kind: 'posting_check', rule: '*/30 * * * *' }), /cron/);
  assert.throws(() => schedules.create({ kind: 'status_check', rule: { kind: 'daily', time: '09:00' } }), /kind must be one of/);
  assert.throws(() => schedules.create({ kind: 'posting_check', rule: { kind: 'daily', time: '09:00' }, options: { limit: 5 } }), /from 10 to 200/);
  assert.throws(() => schedules.create({ kind: 'posting_check', rule: { kind: 'daily', time: '09:00' }, options: { scope: ['everything'] } }), /scope/);
  const builtin = schedules.builtin('search');
  assert.throws(() => schedules.remove(builtin.id), error => error.status === 409);
  assert.equal(schedules.update(builtin.id, { enabled: false }).enabled, false);
  const extra = schedules.list().find(item => !item.builtin);
  assert.deepEqual(schedules.remove(extra.id), { ok: true });
  assert.equal(schedules.list().length, 19);
});

test('a run missed while Dayjob was closed runs once, and a one-time rule a day past is put down as missed', async () => {
  const now = clock(local(2026, 9, 21, 7, 0));
  const { schedules, runs, tick, repo } = center({ now, settings: { schedule: { enabled: false }, tracking: { checkClosed: false } } });
  const every = userCheck(schedules, { kind: 'every', hours: 2 });
  await tick();
  assert.deepEqual(runs, [], 'saved is not run: every 2 hours runs first two hours later');
  now.advance(2 * HOUR);
  await tick();
  assert.deepEqual(runs.map(run => run.trigger), ['schedule']);
  // Closed for a day and a half: one run when it is open again, not eighteen.
  now.advance(36 * HOUR);
  await tick();
  await tick();
  assert.deepEqual(runs.map(run => run.trigger), ['schedule', 'catch-up']);
  assert.equal(schedules.get(every.id).nextRunAt, new Date(now().getTime() + 2 * HOUR).toISOString());

  // A daily one whose time is later today waits for it instead of catching up yesterday's.
  const daily = userCheck(schedules, { kind: 'daily', time: '20:00' });
  // One-time rules are saved while their time is ahead; Dayjob is then closed past them.
  const soon = userCheck(schedules, { kind: 'once', at: '2026-10-24T08:00' });
  const gone = userCheck(schedules, { kind: 'once', at: '2026-10-23T08:00' });
  now.set(local(2026, 9, 24, 9, 0));
  await tick();
  assert.equal(runs.filter(run => run.id === daily.id).length, 0);
  assert.equal(schedules.get(daily.id).nextRunAt, local(2026, 9, 24, 20, 0).toISOString());
  assert.equal(runs.filter(run => run.id === soon.id).length, 1, 'an hour late: runs');
  assert.equal(runs.filter(run => run.id === gone.id).length, 0, 'a day and an hour late: does not');
  assert.equal(schedules.get(gone.id).lastResult.state, 'missed');
  assert.equal(schedules.get(gone.id).nextRunAt, null);
  assert.equal(schedules.get(soon.id).nextRunAt, null, 'a one-time rule that ran does not come back');
  void repo;
});

test('saving a schedule does not run it: an every-N-hours rule first runs one interval later', async () => {
  // A search scores what it finds with the model: it runs because of its rule or "Run now", never because it was saved.
  const now = clock(local(2026, 9, 21, 10, 0));
  const { schedules, runs, tick } = center({ now, settings: { schedule: { enabled: false }, tracking: { checkClosed: false } } });
  const search = schedules.create({ kind: 'search', rule: { kind: 'every', hours: 6 } });
  const check = userCheck(schedules, { kind: 'every', hours: 1 });
  await tick();
  assert.deepEqual(runs, []);
  assert.equal(schedules.get(search.id).nextRunAt, local(2026, 9, 21, 16, 0).toISOString());
  assert.equal(schedules.get(check.id).nextRunAt, local(2026, 9, 21, 11, 0).toISOString());
  // Changed to every N hours later on, before it ever ran: the same.
  const daily = userCheck(schedules, { kind: 'daily', time: '22:00' });
  schedules.update(daily.id, { rule: { kind: 'every', hours: 3 } });
  await tick();
  assert.deepEqual(runs, []);
  assert.equal(schedules.get(daily.id).nextRunAt, local(2026, 9, 21, 13, 0).toISOString());
});

test('the day of the upgrade: a run the old Dayjob still owed today is made up once, and one made today is not made again', async () => {
  // The last search and posting check were yesterday 08:30; the new version starts today at 14:00.
  const yesterday = local(2026, 9, 20, 8, 30).toISOString();
  const owed = center({ now: clock(local(2026, 9, 21, 14, 0)), settings: { schedule: { enabled: true, time: '08:30' }, tracking: { checkClosed: true } },
    meta: { lastDailyRun: { day: '2026-10-20', startedAt: yesterday }, lastTracking: { at: yesterday } } });
  await owed.tick();
  await owed.tick();
  assert.deepEqual(owed.runs.map(run => `${run.kind}:${run.trigger}`), ['search:catch-up', 'posting_check:catch-up'], 'as the old scheduler did at its next start, once');
  assert.equal(owed.schedules.builtin('search').nextRunAt, local(2026, 9, 22, 8, 30).toISOString());
  assert.equal(owed.schedules.builtin('posting_check').nextRunAt, local(2026, 9, 22, 8, 30).toISOString());

  const today = local(2026, 9, 21, 8, 30).toISOString();
  const done = center({ now: clock(local(2026, 9, 21, 14, 0)), settings: { schedule: { enabled: true, time: '08:30' }, tracking: { checkClosed: true } },
    meta: { lastDailyRun: { day: '2026-10-21', startedAt: today }, lastTracking: { at: today } } });
  await done.tick();
  assert.deepEqual(done.runs, []);
  assert.equal(done.schedules.builtin('search').nextRunAt, local(2026, 9, 22, 8, 30).toISOString());

  // A new installation (nothing run yet) counts from now: today's time when it is still ahead.
  const fresh = center({ now: clock(local(2026, 9, 21, 7, 0)), settings: { schedule: { enabled: true, time: '08:30' } } });
  await fresh.tick();
  assert.deepEqual(fresh.runs, []);
  assert.equal(fresh.schedules.builtin('search').nextRunAt, local(2026, 9, 21, 8, 30).toISOString());
});

test('a search schedule says it uses the allowance unless scoring waits to be asked; a posting check never does', () => {
  const { schedules, repo } = center({ meta: { statusCheck: { enabled: true } } });
  const uses = () => Object.fromEntries(schedules.list().map(item => [item.builtin, item.usesAllowance]));
  assert.deepEqual(uses(), { search: true, posting_check: false, status_check: true });
  repo.updateSettings({ ai: { scoreMode: 'manual' } });
  assert.deepEqual(uses(), { search: false, posting_check: false, status_check: true });
  repo.updateSettings({ ai: { scoreMode: 'saved' } });
  assert.equal(schedules.create({ kind: 'search', rule: { kind: 'every', hours: 4 } }).usesAllowance, true, 'one you add too');
});

test('a one-time rule whose time has passed is refused when it is saved or changed to', () => {
  const now = clock(local(2026, 9, 21, 10, 0));
  const { schedules } = center({ now });
  const passed = error => error.status === 400 && /already passed/.test(error.message);
  assert.throws(() => userCheck(schedules, { kind: 'once', at: '2026-10-21T09:59' }), passed);
  assert.throws(() => userCheck(schedules, { kind: 'once', at: '2026-10-21T10:00' }), passed, 'now is not ahead');
  const later = userCheck(schedules, { kind: 'once', at: '2026-10-21T18:00' });
  assert.throws(() => schedules.update(later.id, { rule: { kind: 'once', at: '2026-10-20T18:00' } }), passed);
  // Its time passing while it waits is not a reason to refuse a change of something else.
  now.set(local(2026, 9, 21, 19, 0));
  assert.equal(schedules.update(later.id, { name: 'renamed' }).name, 'renamed');
});

test('a schedule never runs beside itself; those due together run one after another; run now, stop, pause and resume', async () => {
  const now = clock(local(2026, 9, 21, 8, 0));
  const { schedules, runs, hold } = center({ now, settings: { schedule: { enabled: false }, tracking: { checkClosed: false } } });
  const one = userCheck(schedules, { kind: 'daily', time: '09:00' });
  const two = userCheck(schedules, { kind: 'daily', time: '09:00' });
  const letGo = hold(one.id);
  now.set(local(2026, 9, 21, 9, 0));
  schedules.tick();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.deepEqual(runs.map(run => run.id), [one.id], 'the second waits for the first');
  assert.equal(schedules.get(one.id).running, true);
  assert.equal(schedules.get(two.id).queued, true);
  // Run now while it runs: no second one beside it.
  schedules.runNow(one.id);
  schedules.tick();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(runs.filter(run => run.id === one.id).length, 1);
  letGo();
  await schedules.wait();
  assert.deepEqual(runs.map(run => run.id), [one.id, two.id]);
  assert.ok(runs.every(run => run.over));

  // Run now: once more, without moving the next run.
  const next = schedules.get(one.id).nextRunAt;
  schedules.runNow(one.id);
  await schedules.wait();
  assert.equal(runs.at(-1).trigger, 'manual');
  assert.equal(schedules.get(one.id).nextRunAt, next);
  assert.equal(schedules.get(one.id).lastResult.trigger, 'manual');

  // Stop: the run ends as stopped; a queued one comes off the queue.
  const release = hold(two.id);
  schedules.runNow(two.id);
  schedules.runNow(one.id);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(schedules.stop(one.id), true, 'off the queue');
  assert.equal(schedules.stop(two.id), true, 'stopped');
  await schedules.wait();
  void release;
  assert.equal(schedules.get(two.id).lastResult.state, 'stopped');
  assert.equal(runs.at(-1).id, two.id, 'the one taken off the queue did not run');
  assert.equal(schedules.get(two.id).runs[0].state, 'stopped');

  // Pause: nothing runs. Resume: from now on, without catching up what was missed while paused.
  assert.equal(schedules.update(one.id, { enabled: false }).nextRunAt, null);
  const ones = () => runs.filter(run => run.id === one.id).length;
  const count = ones();
  now.set(local(2026, 9, 23, 10, 0));
  schedules.tick();
  await schedules.wait();
  assert.equal(ones(), count);
  assert.equal(schedules.update(one.id, { enabled: true }).nextRunAt, local(2026, 9, 24, 9, 0).toISOString());
  schedules.tick();
  await schedules.wait();
  assert.equal(ones(), count);
});

test('a schedule keeps its last 50 runs', async () => {
  const { schedules } = center({ settings: { schedule: { enabled: false }, tracking: { checkClosed: false } } });
  const one = userCheck(schedules, { kind: 'daily', time: '09:00' });
  for (let index = 0; index < 55; index += 1) { schedules.runNow(one.id); await schedules.wait(); }
  assert.equal(schedules.get(one.id).runs.length, 50);
});

// ---------- the posting check ----------
const li = (id, extra = {}) => posting({ site: 'linkedin', externalId: id, title: `Job ${id}`, company: `Co ${id}`, jobUrl: `https://www.linkedin.com/jobs/view/${id}`, ...extra });
const board = (site, id, url) => posting({ site, externalId: id, title: `Job ${id}`, company: `Co ${id}`, jobUrl: url });

test('the posting check asks the oldest checked first, up to its limit, keeping the pause between requests', async () => {
  const now = clock('2026-10-10T16:00:00Z');
  const { repo } = memoryRepo(now);
  for (let index = 1; index <= 14; index += 1) {
    repo.upsertPosting(li(String(100 + index)));
    repo.setPostingStatus(`li-${100 + index}`, 'saved');
  }
  now.advance(DAY);
  // Two of them were checked before: the one longest ago comes after the ones never checked.
  repo.markChecked('li-101', true);
  now.advance(HOUR * 2);
  repo.markChecked('li-102', true);
  now.advance(HOUR * 2);
  const { http, calls, sleeps } = fakeHttp([['/jobs/view/', { body: fixture('linkedin-job.html') }]]);
  const report = await createTracker({ repo, http, now, log: () => {} }).checkPostings({ scope: ['saved'], limit: 13 });
  assert.equal(report.tried, 13);
  assert.equal(calls.length, 13);
  const asked = calls.map(call => call.url.match(/view\/(\d+)/)[1]);
  assert.equal(asked.at(-1), '101', 'after the ones never checked, the one checked longest ago');
  assert.ok(!asked.includes('102'), 'the most lately checked is left for next time');
  assert.equal(sleeps.length, 12, 'a pause between requests');
  assert.ok(sleeps.every(ms => ms >= 1500 && ms <= 3500));
  assert.equal(report.unknown, 0);
  assert.ok(repo.getPosting('li-103').openConfirmedAt, 'the site said open: confirmed');
});

test('each scope looks at its own postings', async () => {
  const now = clock(local(2026, 9, 10, 9, 0));
  const { repo } = memoryRepo(now);
  repo.upsertPosting(li('1')); // applied
  repo.createApplication({ postingId: 'li-1', company: 'Co 1', title: 'Job 1' });
  repo.upsertPosting(li('2')); // saved
  repo.setPostingStatus('li-2', 'saved');
  repo.upsertPosting(li('3')); // new, from before today
  repo.upsertPosting(li('4')); // dismissed
  repo.setPostingStatus('li-4', 'dismissed');
  now.set(local(2026, 9, 12, 9, 0));
  repo.upsertPosting(li('5')); // new today
  now.advance(2 * HOUR);
  const asked = async scope => {
    const { http, calls } = fakeHttp([['/jobs/view/', { body: fixture('linkedin-job.html') }]]);
    // Asked again each time: a posting asked a moment ago is not asked again within the hour.
    now.advance(2 * HOUR);
    await createTracker({ repo, http, now, log: () => {} }).checkPostings({ scope });
    return calls.map(call => call.url.match(/view\/(\d+)/)[1]).sort();
  };
  assert.deepEqual(await asked(['applied']), ['1']);
  assert.deepEqual(await asked(['saved']), ['2']);
  assert.deepEqual(await asked(['new_today']), ['5']);
  assert.deepEqual(await asked(['open']), ['1', '2', '3', '5'], 'every one not closed, dismissed ones aside');
  assert.deepEqual(await asked(['applied', 'saved']), ['1', '2']);
});

test('only a site\'s own answer closes a posting: unknown never counts as closed', async () => {
  const now = clock('2026-10-10T16:00:00Z');
  const { repo } = memoryRepo(now);
  const generic = (id, url) => posting({ site: 'manual', externalId: id, title: `Job ${id}`, company: `Co ${id}`, jobUrl: url });
  const items = [
    generic('gone404', 'https://careers.example.org/jobs/404'),
    generic('gone410', 'https://careers.example.org/jobs/410'),
    generic('timeout', 'https://careers.example.org/jobs/timeout'),
    generic('network', 'https://careers.example.org/jobs/network'),
    generic('refused', 'https://refusing.example.net/jobs/403'),
    generic('limited', 'https://limiting.example.net/jobs/429'),
    generic('broken', 'https://careers.example.org/jobs/503'),
    generic('signin', 'https://careers.example.org/jobs/signin'),
    generic('fine', 'https://careers.example.org/jobs/200'),
    li('900'),
    li('901'),
    board('handshake', '77', 'https://app.joinhandshake.com/stu/jobs/77'),
    generic('workday', 'https://acme.wd5.myworkdayjobs.com/careers/job/9'),
  ];
  const ids = items.map(item => repo.upsertPosting(item).id);
  items.forEach((item, index) => repo.createApplication({ postingId: ids[index], company: item.company, title: item.title, followUpDays: 0 }));
  now.advance(DAY);
  const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
  const { http, calls } = fakeHttp([
    ['/jobs/404', { status: 404 }],
    ['/jobs/410', { status: 410 }],
    ['/jobs/timeout', timeout],
    ['/jobs/network', new TypeError('fetch failed')],
    ['/jobs/403', { status: 403 }],
    ['/jobs/429', { status: 429 }],
    ['/jobs/503', { status: 503 }],
    // Sent on to a sign-in page that says "not found": that is the sign-in page's answer, not the job's.
    ['/jobs/signin', { status: 404, url: 'https://careers.example.org/account/login?next=/jobs/signin' }],
    ['/jobs/200', { body: '<html>Data Analyst</html>' }],
    ['/jobs/view/900', { body: fixture('linkedin-closed.html') }],
    ['/jobs/view/901', { status: 200, body: '<html>Sign in</html>', url: 'https://www.linkedin.com/authwall?trk=job' }],
  ]);
  const notes = [];
  const report = await createTracker({ repo, http, now, notify: note => notes.push(note), log: () => {} }).checkPostings({ scope: ['applied'], limit: 60 });
  const closed = ids.map(id => repo.getPosting(id)).filter(item => item.closedAt).map(item => item.externalId).sort();
  assert.deepEqual(closed, ['900', 'gone404', 'gone410'].sort());
  assert.deepEqual(report.closed.length, 3);
  assert.equal(report.cannot, 2, 'Handshake and Workday are not asked');
  assert.ok(!calls.some(call => /joinhandshake|myworkdayjobs/.test(call.url)));
  // timeout, network, 403, 429, 503, the sign-in page, the plain page that says neither, LinkedIn's sign-in wall.
  assert.equal(report.unknown, 8);
  assert.equal(report.tried, 11);
  assert.equal(notes.filter(note => note.kind === 'posting-closed').length, 3, 'the closed notice, as before');
  assert.equal(repo.getPosting(ids[8]).openConfirmedAt, null, 'a page that says neither confirms nothing');
  assert.equal(repo.getPosting(ids[8]).closedAt, null);
  assert.deepEqual([closeCheck(items[9]), closeCheck(items[0]), closeCheck(items[11]), closeCheck(items[12])], ['sure', 'gone', 'none', 'none']);
});

test('a closed posting that is up again is noticed, and the run\'s summary counts what it found', async () => {
  const now = clock('2026-10-10T16:00:00Z');
  const { repo } = memoryRepo(now);
  for (const id of ['20', '21', '22']) repo.upsertPosting(li(id));
  const application = repo.createApplication({ postingId: 'li-20', company: 'Co 20', title: 'Job 20', followUpDays: 0 });
  repo.setPostingStatus('li-21', 'saved');
  repo.setPostingStatus('li-22', 'saved');
  now.advance(DAY);
  repo.markChecked('li-20', false);
  let open = true;
  const { http } = fakeHttp([
    ['/jobs/view/20', () => ({ body: fixture(open ? 'linkedin-job.html' : 'linkedin-closed.html') })],
    ['/jobs/view/21', { body: fixture('linkedin-closed.html') }],
    ['/jobs/view/22', { status: 500 }],
  ]);
  now.advance(DAY);
  const tracker = createTracker({ repo, http, now, log: () => {} });
  const report = await tracker.checkPostings();
  assert.deepEqual([report.tried, report.closed, report.reopened, report.unknown], [3, ['li-21'], ['li-20'], 1]);
  assert.equal(repo.getPosting('li-20').closedAt, null);
  assert.ok(repo.getPosting('li-20').openConfirmedAt);
  assert.equal(repo.getApplication(application.id).events[0].type, 'posting-reopened');
  // Closed for longer than two weeks: no longer asked.
  open = false;
  now.advance(2 * HOUR);
  await tracker.checkPostings();
  assert.ok(repo.getPosting('li-20').closedAt);
  now.advance(15 * DAY);
  const { http: quiet, calls } = fakeHttp([]);
  await createTracker({ repo, http: quiet, now, log: () => {} }).checkPostings({ scope: ['applied'] });
  assert.equal(calls.length, 0);
});

test('a posting check from the 定时 page calls no model, and puts its summary on the schedule', async t => {
  const requests = [];
  const engine = id => ({ id, status: async () => ({ available: true, detail: 'test' }), live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async servers() { requests.push('servers'); return []; }, async send() { requests.push('send'); throw new Error('No model in this test.'); } });
  const scoring = [];
  const { http, calls } = fakeHttp([
    ['/jobs/view/31', { body: fixture('linkedin-job.html') }],
    ['/jobs/view/32', { body: fixture('linkedin-closed.html') }],
    ['/jobs/view/33', { status: 429 }],
  ]);
  const now = clock('2026-10-21T16:00:00Z');
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), notify: () => {}, log: () => {}, http, now,
    detectJobspy: async () => ({ available: false }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { scoring.push(true); throw new Error('No scoring here.'); } } },
    assistantEngines: { 'claude-cli': engine('claude-cli'), 'anthropic-api': engine('anthropic-api') } });
  t.after(() => app.close());
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const call = async (pathname, { method = 'GET', body } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: method === 'GET' ? {} : { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken }, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  for (const id of ['31', '32', '33']) {
    app.repo.upsertPosting(li(id));
    app.repo.setPostingStatus(`li-${id}`, 'saved');
  }
  // Listed by a search two hours ago: due for a check.
  now.advance(2 * 3600e3);
  const made = await call('/api/schedules', { method: 'POST', body: { kind: 'posting_check', name: 'Saved jobs', rule: { kind: 'weekdays', days: [1, 2, 3, 4, 5], time: '09:00' }, options: { scope: ['saved'], limit: 10 } } });
  assert.equal(made.status, 201);
  assert.equal(made.body.createdBy, 'user');
  assert.equal((await call('/api/schedules', { method: 'POST', body: { kind: 'posting_check', rule: { kind: 'every', hours: 0.25 } } })).status, 400);
  assert.equal((await call(`/api/schedules/${made.body.id}/run`, { method: 'POST' })).status, 202);
  await app.schedules.wait();
  const done = (await call(`/api/schedules/${made.body.id}`)).body;
  assert.deepEqual([done.lastResult.state, done.lastResult.checked, done.lastResult.closed, done.lastResult.unknown], ['done', 3, 1, 1]);
  assert.equal(done.runs.length, 1);
  assert.equal(new Set(calls.map(call => call.url)).size, 3, 'each posting asked (the refused one twice, the client\'s one retry)');
  assert.deepEqual(requests, [], 'no model was asked anything');
  assert.deepEqual(scoring, []);
  assert.ok((await call('/api/postings/li-31')).body.openConfirmedAt);
  assert.equal((await call('/api/postings/li-31')).body.closeCheck, 'sure');
  // The old switch still works, and moves the schedule that came from it.
  await call('/api/settings', { method: 'PATCH', body: { tracking: { checkClosed: false } } });
  assert.equal((await call('/api/schedules')).body.schedules.find(item => item.builtin === 'posting_check').enabled, false);
  assert.equal((await call(`/api/schedules/${app.schedules.builtin('search').id}`, { method: 'DELETE' })).status, 409);
  assert.equal((await call('/api/schedules/nothing-here')).status, 404);
  assert.deepEqual((await call(`/api/schedules/${made.body.id}`, { method: 'DELETE' })).body.schedules.length, 3);
});

test('the new English errors have Chinese for the window', async () => {
  // server-text.js reads the language from the window's i18n module; here it is Chinese.
  const source = fs.readFileSync(new URL('../src/dayjob/server-text.js', import.meta.url), 'utf8').replace(/^import .*$/m, "const currentLanguage = () => 'zh';");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-text-')), 'server-text.mjs');
  fs.writeFileSync(file, source);
  const { serverText } = await import(`file://${file}`);
  const { schedules } = center();
  const errors = [];
  const catchIt = work => { try { work(); } catch (error) { errors.push(error.message); } };
  for (const rule of ['0 9 * * *', null, { kind: 'cron' }, { kind: 'daily', time: '25:00' }, { kind: 'weekdays', days: [], time: '09:00' }, { kind: 'every', hours: 0 }, { kind: 'once', at: 'soon' }]) {
    catchIt(() => validateRule(rule));
  }
  catchIt(() => schedules.create({ kind: 'status_check', rule: { kind: 'daily', time: '09:00' } }));
  catchIt(() => schedules.create({ kind: 'posting_check', rule: { kind: 'daily', time: '09:00' }, options: [] }));
  catchIt(() => schedules.create({ kind: 'posting_check', rule: { kind: 'daily', time: '09:00' }, options: { scope: [] } }));
  catchIt(() => schedules.create({ kind: 'posting_check', rule: { kind: 'daily', time: '09:00' }, options: { limit: 500 } }));
  catchIt(() => schedules.create({ kind: 'posting_check', rule: { kind: 'daily', time: '09:00' }, enabled: 'yes' }));
  catchIt(() => schedules.create({ kind: 'posting_check', rule: { kind: 'daily', time: '09:00' }, name: 7 }));
  catchIt(() => schedules.remove(schedules.builtin('search').id));
  catchIt(() => schedules.update('nothing', {}));
  catchIt(() => userCheck(schedules, { kind: 'once', at: '2026-10-20T08:00' }));
  for (let index = schedules.list().length; index < MAX_SCHEDULES; index += 1) userCheck(schedules, { kind: 'every', hours: 24 });
  catchIt(() => userCheck(schedules, { kind: 'every', hours: 24 }));
  // 助手设定时: the assistant's task and the undo of what the assistant did.
  const { schedules: more } = center();
  catchIt(() => more.create({ kind: 'assistant_task', rule: { kind: 'daily', time: '09:00' } }));
  catchIt(() => more.create({ kind: 'assistant_task', rule: { kind: 'daily', time: '09:00' }, options: { task: 'x'.repeat(301) } }));
  const task = more.create({ kind: 'assistant_task', rule: { kind: 'daily', time: '09:00' }, options: { task: 'Tell me the news' } });
  catchIt(() => more.unmake(task.id, 'an older time'));
  assert.equal(errors.length, 20);
  errors.push('This schedule has run 4 times today, the most it may in a day.');
  for (const message of [...errors, 'Schedule not found.']) {
    const shown = serverText(message);
    assert.notEqual(shown, message, message);
    assert.match(shown, /[一-鿿]/, message);
  }
});

test('a crashed search runs once on restart and keeps its next normal time', async t => {
  const now = clock(local(2026, 9, 21, 8, 0));
  const { db, repo } = memoryRepo(now);
  t.after(() => db.close());
  const ids = [];
  const setup = () => createSchedules({ db, repo, now, kinds: { search: { run: async ({ runId }) => { ids.push(runId); return {}; } } } });
  const row = setup().builtin('search');
  now.set(local(2026,9,21,8,31));
  db.prepare(`INSERT INTO schedule_runs (schedule_id, trigger, started_at) VALUES (?, 'schedule', ?)`).run(row.id, now().toISOString());
  const after = setup();
  assert.equal(after.get(row.id).runs[0].state, 'stopped');
  assert.equal(after.get(row.id).runs[0].result.interrupted, true);
  after.tick();
  await after.wait();
  after.tick();
  await after.wait();
  assert.equal(ids.length, 1);
  assert.equal(after.get(row.id).nextRunAt, local(2026,9,22,8,30).toISOString());
  now.set(local(2026,9,22,8,31));
  after.tick();
  await after.wait();
  assert.equal(ids.length, 2);
});

test('quitting during a search leaves it due for one run on restart', async t => {
  const { schedules, hold, now, db, repo } = center();
  t.after(() => db.close());
  const { id, nextRunAt } = schedules.builtin('search');
  hold(id);
  now.set(nextRunAt);
  schedules.tick();
  assert.equal(schedules.running, id);
  schedules.close();
  await schedules.waitForIdle();

  const after = createSchedules({ db, repo, now, kinds: { search: { run: async () => ({}) } } });
  assert.equal(after.get(id).nextRunAt, nextRunAt);
  after.tick();
  await after.wait();
  after.tick();
  await after.wait();
  assert.deepEqual(after.get(id).runs.map(run => run.state), ['done', 'stopped']);
});

test('a second interruption consumes only that due time, even with a manual run in between', async t => {
  const now = clock(local(2026, 9, 21, 8, 0));
  const { db, repo } = memoryRepo(now);
  t.after(() => db.close());
  const starts = [];
  const setup = () => createSchedules({ db, repo, now, kinds: { search: { run: ({ trigger }) => starts.push(trigger) } } });
  const first = setup();
  const { id, nextRunAt } = first.builtin('search');
  now.set(nextRunAt);
  first.tick();
  first.close();
  await first.wait();

  const second = setup();
  second.runNow(id);
  await second.wait();
  now.advance(10 * 60000);
  second.tick();
  second.close();
  await second.wait();
  assert.deepEqual(starts, ['schedule', 'manual', 'catch-up']);

  const third = setup();
  third.tick();
  await third.wait();
  assert.equal(starts.length, 3);
  assert.equal(third.get(id).nextRunAt, local(2026, 9, 22, 8, 30).toISOString());
  now.set(third.get(id).nextRunAt);
  third.tick();
  third.close();
  await third.wait();
  const fourth = setup();
  fourth.tick();
  await fourth.wait();
  assert.deepEqual(starts.slice(3), ['schedule', 'schedule'], 'the next due time has its own retry');
});

for (const manual of [false, true]) {
  test(manual ? 'an interrupted manual batch leaves the scheduled run due' : 'an interrupted scheduled batch waits until its next normal time', async t => {
    const now = clock(local(2026, 9, 21, 8, 0));
    const { db, repo } = memoryRepo(now);
    t.after(() => db.close());
    const starts = [];
    const setup = () => createSchedules({ db, repo, now, kinds: { apply_batch: { run({ trigger }) { starts.push(trigger); } } } });
    const first = setup();
    const { id, nextRunAt } = first.create({ kind: 'apply_batch', rule: { kind: 'daily', time: '08:30' } });
    now.set(nextRunAt);
    if (manual) first.runNow(id);
    else first.tick();
    first.close();
    await first.wait();

    const after = setup();
    const tomorrow = local(2026, 9, 22, 8, 30).toISOString();
    assert.equal(after.get(id).nextRunAt, manual ? nextRunAt : tomorrow);
    after.tick();
    await after.wait();
    assert.deepEqual(starts, manual ? ['manual', 'schedule'] : ['schedule']);
    assert.equal(after.get(id).nextRunAt, tomorrow);
    now.set(tomorrow);
    after.tick();
    await after.wait();
    assert.equal(starts.length, manual ? 3 : 2);
  });
}

test('a check due at startup before the daily time can retry only once', async t => {
  const now = clock(local(2026, 9, 21, 7, 0));
  const { db, repo } = memoryRepo(now);
  t.after(() => db.close());
  repo.setMeta('statusCheck', { enabled: true });
  const starts = [];
  for (let i = 0; i < 3; i++) {
    const schedules = createSchedules({ db, repo, now, kinds: { status_check: {
      doneToday: () => false, run({ trigger }) { starts.push(trigger); },
    } } });
    if (i === 1) schedules.start({ recovery: true });
    schedules.markStarted();
    schedules.tick();
    schedules.close();
    await schedules.wait();
    assert.equal(starts.length, Math.min(i + 1, 2));
  }
  assert.deepEqual(starts, ['start', 'start']);
});

test('a status check stopped by quit is still due even when its own daily log says it ran', async t => {
  const { db, repo, schedules, now, hold } = center({ meta: { statusCheck: { enabled: true } } });
  t.after(() => db.close());
  const { id } = schedules.builtin('status_check');
  hold(id);
  schedules.markStarted();
  schedules.tick();
  assert.equal(schedules.running, id);
  schedules.close();
  await schedules.waitForIdle();
  repo.setMeta('lastStatusCheck', { day: '2026-10-21', at: now().toISOString(), state: 'stopped' });

  const after = createSchedules({ db, repo, now, kinds: { status_check: {
    doneToday: () => repo.getMeta('lastStatusCheck').day === '2026-10-21', run: async () => ({}),
  } } });
  after.markStarted();
  after.tick();
  await after.wait();
  assert.deepEqual(after.get(id).runs.map(run => run.state), ['done', 'stopped']);
});
