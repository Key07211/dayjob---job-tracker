import { randomUUID } from 'node:crypto';
import { HttpError } from '../http.mjs';
import { transaction } from './db.mjs';
import { BATCH_ACCESS, BATCH_DEFAULTS, BATCH_LIMITS, BATCH_OPTIONS, BATCH_RULE_KINDS, BATCH_SCOPES, MAX_SCHEDULES, TASK_LIMITS, nextRun, validateRule } from './schedule-rules.mjs';
import { localDay } from './scheduler.mjs';
import { CHECK_LIMIT, CHECK_SCOPES } from './tracker.mjs';

// 定时: every job Dayjob runs by itself, one row each in the schedules table, run one at a time.
//
// Kinds (what a schedule does), given by the app as { run({ schedule, trigger, signal }) -> result, skip?(), room?(), waiting?() }:
//   search         the search run: search, score, update the applications (scheduler.daily)
//   status_check   the assistant's 申请状态检查 (it spends the user's allowance)
//   posting_check  whether postings are still open (tracker.checkPostings; no model)
//   assistant_task one line for the assistant to do, as a conversation of its own in the background (it spends the
//                  user's allowance; index.mjs has its rules: it asks first, never sends, and stops at its limits)
//   digest         a notification with what is new: postings found, postings closed, follow-ups due (no model)
//   apply_batch    定时投递: applications to postings Dayjob picks with no model, each one sent without asking (the
//                  schedule is the user's consent); index.mjs and batch.mjs have its fences and limits
// The first three schedules come from the settings Dayjob had before (builtin: 'search', 'status_check',
// 'posting_check'): they are read once, and from then on the table is what counts. The settings they came from
// are kept in step with them, so the old switches still say the same (mirror()).
//
// When a schedule runs (schedule-rules.mjs has the rules), in this computer's local time:
// - next_run_at is worked out from the rule and the last run the rule asked for (last_due_at). "Run now" runs it
//   once more without moving that.
// - A run missed while Dayjob was closed runs once when it is open again ('catch-up'), never more than once. A
//   daily or weekday rule whose next time is later today waits for that instead. A one-time rule more than 24
//   hours past is put down as missed and does not run.
// - A schedule never runs beside itself, and two that are due together run one after the other: one queue.
// - A kind may hand back a run that goes on ({ detached: promise }, the batch): the queue goes on, the run's row
//   stays 'running' until the promise ends it, and meanwhile the schedule counts as running (it is not put on the
//   queue again, a time it falls due is put down as skipped, and stop() stops it).
// - 标签页分组 (T7): a kind that needs room to start (the batch: tabs in the Dayjob browser) says so with
//   room(schedule) -> null (there is room) or { open, max, needed, free }. Due with no room, it is not started: its
//   row says it is waiting (last_result state 'waiting', reason 'no-room'), the kind is told once (waiting(): one
//   notification), and it is looked at again each minute, starting by itself once there is room. Still no room when
//   the local day it was due on is over: skipped, reason 'no-room', and the rule's next time counts. Other schedules
//   go on meanwhile. "Run now" with no room is refused (roomWords).
// - options.atStart (the status check): runs once a day a little after Dayjob starts, whatever the hour, as it
//   did before it had a schedule; a Dayjob left open runs the next day's at the rule's time.
export const KINDS = ['search', 'status_check', 'posting_check', 'assistant_task', 'digest', 'apply_batch'];
// The kinds a person (or the assistant, on a card they answer) can add; the status check is the one that came with Dayjob.
export const ADDABLE = ['search', 'posting_check', 'assistant_task', 'digest', 'apply_batch'];
// How often a schedule of a kind may run in one day, whoever starts it (the assistant's task: 4).
export const RUNS_A_DAY = { assistant_task: TASK_LIMITS.perDay, apply_batch: BATCH_LIMITS.perDay };
// What an assistant task says it is to do: one line.
export const TASK_MAX = 300;
const KEEP_RUNS = 50;
const LATE = 5 * 60e3;
const ONCE_EXPIRES = 24 * 3600e3;

const json = (text, fallback) => { try { return text ? JSON.parse(text) : fallback; } catch { return fallback; } };
// 标签页分组: why a run that needs room did not start, in the API's words (server-text.js says them in Chinese).
export const roomWords = short => `There is no room in the Dayjob browser: it has ${short.open} tabs open, sleeping ones included (at most ${short.max}). Close ${Math.max(1, short.needed - short.free)} and run it again.`;

// A kind's options as Dayjob keeps them, or a 400.
export function validateOptions(kind, input = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, 'The schedule options must be an object.');
  if (kind === 'posting_check') {
    const scope = input.scope === undefined ? ['applied', 'saved'] : input.scope;
    if (!Array.isArray(scope) || !scope.length || scope.some(item => !CHECK_SCOPES.includes(item))) {
      throw new HttpError(400, `The scope must be a list of: ${CHECK_SCOPES.join(', ')}.`);
    }
    const limit = input.limit === undefined ? CHECK_LIMIT.usual : input.limit;
    if (!Number.isInteger(limit) || limit < CHECK_LIMIT.least || limit > CHECK_LIMIT.most) {
      throw new HttpError(400, `The limit must be a whole number from ${CHECK_LIMIT.least} to ${CHECK_LIMIT.most}.`);
    }
    return { scope: CHECK_SCOPES.filter(item => scope.includes(item)), limit };
  }
  if (kind === 'status_check') return input.atStart === true ? { atStart: true } : {};
  if (kind === 'apply_batch') {
    const given = { ...BATCH_DEFAULTS, ...input };
    const out = {};
    for (const [key, range] of Object.entries(BATCH_OPTIONS)) {
      const value = given[key];
      if (key === 'perApplication') {
        if (!Number.isFinite(value) || value < range.least || value > range.most)
          throw new HttpError(400, `perApplication must be a number from ${range.least} to ${range.most}.`);
      } else if (!Number.isInteger(value) || value < range.least || value > range.most) throw new HttpError(400, `${key} must be a whole number from ${range.least} to ${range.most}.`);
      out[key] = value;
    }
    if (!Array.isArray(given.scope) || !given.scope.length || given.scope.some(item => !BATCH_SCOPES.includes(item))) throw new HttpError(400, `The scope must be a list of: ${BATCH_SCOPES.join(', ')}.`);
    if (typeof given.signUp !== 'boolean') throw new HttpError(400, 'signUp must be true or false.');
    if (!BATCH_ACCESS.includes(given.access)) throw new HttpError(400, 'access must be limited or full.');
    // Full access includes creating accounts.
    return { count: out.count, scope: BATCH_SCOPES.filter(item => given.scope.includes(item)), minScore: out.minScore, perCompany: out.perCompany, budget: out.budget, perApplication: out.perApplication,
      signUp: given.access === 'full' ? true : given.signUp, access: given.access };
  }
  if (kind === 'assistant_task') {
    const task = typeof input.task === 'string' ? input.task.replace(/\s+/g, ' ').trim() : '';
    if (!task) throw new HttpError(400, 'Say in the task what the assistant is to do.');
    if (task.length > TASK_MAX) throw new HttpError(400, `The task can be up to ${TASK_MAX} characters: one line.`);
    return { task };
  }
  return {};
}

// 定时投递: a batch runs at a time of day, on chosen days or once; never every few hours.
function ruleFits(kind, rule) {
  if (kind === 'apply_batch' && !BATCH_RULE_KINDS.includes(rule.kind)) throw new HttpError(400, 'Scheduled applying runs daily, on chosen weekdays or once, never every few hours.');
  return rule;
}

export function createSchedules({ db, repo, onTick, kinds = {}, mirror = {}, now = () => new Date(), log = console.warn }) {
  const q = sql => db.prepare(sql);
  const iso = () => now().toISOString();
  const queue = [];
  let current = null;
  // Runs a kind handed back to go on by themselves (the batch): schedule id -> { runId, controller }.
  const going = new Map();
  const detachedRuns = new Set();
  let draining = null;
  let timers = [];
  // Set a while after Dayjob starts: from then on the atStart schedules owed today run.
  let started = false;
  let closed = false;
  const startHandled = new Set();

  const view = row => row && ({
    id: row.id, kind: row.kind, name: row.name, rule: json(row.rule, null),
    options: row.kind === 'apply_batch' ? { perApplication: BATCH_DEFAULTS.perApplication, ...json(row.options, {}) } : json(row.options, {}), enabled: Boolean(row.enabled),
    createdBy: row.created_by, changedBy: row.changed_by || null, builtin: row.builtin || null, lastRunAt: row.last_run_at, lastResult: json(row.last_result, null),
    nextRunAt: row.enabled ? row.next_run_at : null, createdAt: row.created_at, updatedAt: row.updated_at,
    running: current?.id === row.id || going.has(row.id), queued: queue.some(item => item.id === row.id),
    usesAllowance: usesAllowance(row.kind),
  });
  // The status check and a task are the assistant; a search scores what it finds with the AI unless scoring waits to be asked.
  const usesAllowance = kind => kind === 'status_check' || kind === 'assistant_task' || kind === 'apply_batch' || (kind === 'search' && scoresBySelf());
  const scoresBySelf = () => { try { return repo.getSettings().ai?.scoreMode !== 'manual'; } catch { return true; } };
  const rowOf = id => q('SELECT * FROM schedules WHERE id = ?').get(id);
  const rows = () => q("SELECT * FROM schedules ORDER BY builtin IS NULL, CASE builtin WHEN 'search' THEN 0 WHEN 'posting_check' THEN 1 ELSE 2 END, created_at, rowid").all();
  const nextFor = (rule, lastDueAt) => nextRun(rule, { after: now(), lastRunAt: lastDueAt || null });

  // ---------- the three that came from the old settings ----------
  function seed() {
    const settings = repo.getSettings();
    const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(settings.schedule?.time || '') ? settings.schedule.time : '08:30';
    const rule = { kind: 'daily', time };
    const lastSearch = repo.getMeta('lastDailyRun')?.startedAt || null;
    const lastCheck = repo.getMeta('lastStatusCheck');
    const lastTracking = repo.getMeta('lastTracking')?.at || null;
    const statusOn = repo.getMeta('statusCheck')?.enabled === true;
    const seeds = [
      { builtin: 'search', enabled: settings.schedule?.enabled !== false, options: {}, last: lastSearch },
      { builtin: 'posting_check', enabled: settings.tracking?.checkClosed !== false, options: validateOptions('posting_check', {}), last: lastTracking },
      { builtin: 'status_check', enabled: statusOn, options: { atStart: true }, last: lastCheck?.at || null },
    ];
    // The next run counts from the last one the old setting made, so a run the old Dayjob still owed (yesterday's
    // done, today's time passed while it was closed) is made up by the ordinary catch-up on the day of the upgrade.
    // The status check runs once a day after the start as before; a new installation counts from now.
    const seedNext = item => (item.last && !item.options.atStart
      ? nextRun(rule, { after: new Date(item.last), lastRunAt: item.last })
      : nextFor(rule, item.last));
    const at = iso();
    for (const item of seeds) {
      if (q('SELECT 1 FROM schedules WHERE builtin = ?').get(item.builtin)) continue;
      q(`INSERT INTO schedules (id, kind, name, rule, options, enabled, created_by, builtin, last_run_at, last_due_at, next_run_at, created_at, updated_at)
        VALUES (?, ?, '', ?, ?, ?, 'user', ?, ?, ?, ?, ?, ?)`).run(randomUUID(), item.builtin, JSON.stringify(rule), JSON.stringify(item.options), item.enabled ? 1 : 0,
        item.builtin, item.last, item.last, seedNext(item), at, at);
    }
  }
  seed();
  // Keep the due time for a retry, except for batches that may already have sent applications.
  const unfinished = q("SELECT * FROM schedule_runs WHERE state='running' ORDER BY id").all();
  if (unfinished.length) transaction(db, () => {
    for (const run of unfinished) {
      const row = rowOf(run.schedule_id);
      if (!row) continue;
      const result = { ...json(run.result, {}), interrupted: true };
      delete result.going;
      const started = run.started_at;
      // A startup check is owed for the local day, even before the rule's time.
      const atStart = json(row.options, {}).atStart;
      const scheduled = run.trigger !== 'manual' && row.next_run_at && (atStart || row.next_run_at <= started);
      if (scheduled) result.due = atStart ? localDay(new Date(started)) : row.next_run_at;
      const last = { ...result, state: 'stopped', trigger: run.trigger, at: started, finishedAt: started };
      q("UPDATE schedule_runs SET state='stopped', finished_at=?, result=? WHERE id=?")
        .run(started, JSON.stringify(result), run.id);
      if (row.last_run_at && row.last_run_at > started) continue;
      q('UPDATE schedules SET last_run_at=?, last_result=? WHERE id=?').run(started, JSON.stringify(last), row.id);
      if (!scheduled) continue;
      if (row.kind !== 'apply_batch') {
        // A retry can be a catch-up, and a manual run must neither use nor reset it.
        const previous = q(`SELECT result FROM schedule_runs WHERE schedule_id=? AND id<? AND trigger!='manual'
          ORDER BY id DESC LIMIT 1`).get(row.id, run.id);
        const prior = json(previous?.result, null);
        if (!prior?.interrupted || prior.due !== result.due) continue;
      }
      const rule = json(row.rule, null);
      const next = row.enabled && rule ? nextRun(rule, { after: new Date(started), lastRunAt: started }) : null;
      q('UPDATE schedules SET last_due_at=?, next_run_at=? WHERE id=?').run(started, next, row.id);
    }
  });

  // What a search still has to do is dropped once no search schedule is on.
  function searchesOff(row) {
    if (row?.kind === 'search' && !q("SELECT 1 FROM schedules WHERE kind = 'search' AND enabled = 1").get()) kinds.search?.pause?.();
  }

  // The old settings follow the builtin schedules: the search's switch and time, "check whether postings closed",
  // and the status check's switch.
  function mirrorOut(row) {
    searchesOff(row);
    if (!row?.builtin) return;
    const rule = json(row.rule, {});
    try {
      if (row.builtin === 'search') repo.updateSettings({ schedule: { enabled: Boolean(row.enabled), ...(rule.time ? { time: rule.time } : {}) } });
      if (row.builtin === 'posting_check') repo.updateSettings({ tracking: { checkClosed: Boolean(row.enabled) } });
      if (row.builtin === 'status_check') mirror.statusCheck?.(Boolean(row.enabled));
    } catch (error) { log(`[dayjob] schedules: ${error.message}`); }
  }

  // ---------- reading and changing ----------
  function list() { return rows().map(view); }
  function get(id) {
    const row = rowOf(id);
    if (!row) return null;
    const runs = q('SELECT * FROM schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT ?').all(id, KEEP_RUNS)
      .map(run => ({ id: run.id, trigger: run.trigger, startedAt: run.started_at, finishedAt: run.finished_at, state: run.state, result: json(run.result, null) }));
    return { ...view(row), runs };
  }
  const found = id => {
    const row = rowOf(id);
    if (!row) throw new HttpError(404, 'Schedule not found.');
    return row;
  };
  const cleanName = name => {
    if (name === undefined || name === null) return '';
    if (typeof name !== 'string') throw new HttpError(400, 'The name must be text.');
    return name.trim().slice(0, 80);
  };

  // A one-time rule is set for a time still to come; one that came due while Dayjob was closed is caught up in tick().
  const ahead = clean => {
    if (clean.kind === 'once' && Date.parse(nextRun(clean, {})) <= now().getTime()) throw new HttpError(400, 'The time to run once has already passed.');
    return clean;
  };

  // What create() would save, or the 400 or 409 it would give: the assistant's card shows this before anything is saved.
  function check({ kind, name, rule, options, enabled = true } = {}) {
    if (!ADDABLE.includes(kind)) throw new HttpError(400, `kind must be one of ${ADDABLE.join(', ')}.`);
    const clean = ahead(ruleFits(kind, validateRule(rule)));
    const opts = validateOptions(kind, options ?? {});
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false.');
    if (q('SELECT COUNT(*) AS n FROM schedules').get().n >= MAX_SCHEDULES) throw new HttpError(409, `There can be at most ${MAX_SCHEDULES} schedules. Remove one first.`);
    return { kind, name: cleanName(name), rule: clean, options: opts, enabled, usesAllowance: usesAllowance(kind) };
  }

  function create({ kind, name, rule, options, enabled = true, createdBy = 'user' } = {}) {
    if (!ADDABLE.includes(kind)) throw new HttpError(400, `kind must be one of ${ADDABLE.join(', ')}.`);
    if (!['user', 'assistant'].includes(createdBy)) throw new HttpError(400, 'createdBy must be user or assistant.');
    const clean = ahead(ruleFits(kind, validateRule(rule)));
    const opts = validateOptions(kind, options ?? {});
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false.');
    const id = randomUUID();
    const at = iso();
    transaction(db, () => {
      if (q('SELECT COUNT(*) AS n FROM schedules').get().n >= MAX_SCHEDULES) throw new HttpError(409, `There can be at most ${MAX_SCHEDULES} schedules. Remove one first.`);
      q(`INSERT INTO schedules (id, kind, name, rule, options, enabled, created_by, next_run_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, kind, cleanName(name), JSON.stringify(clean), JSON.stringify(opts), enabled ? 1 : 0, createdBy, nextFor(clean, null), at, at);
    });
    return view(rowOf(id));
  }

  // patch: { name, rule, options, enabled }. Pausing (enabled: false) takes a queued run off the queue; one that
  // is running goes on (stop() stops it), except scheduled applying's: a run that sends in the user's name stops
  // when they pause it. Resuming counts from now: what was missed while paused is not caught up.
  // by: who changes it ('user' or 'assistant'), for the 定时 page.
  function update(id, patch = {}, { by = 'user', dry = false } = {}) {
    const row = found(id);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new HttpError(400, 'The request body must be an object.');
    const rule = patch.rule === undefined ? json(row.rule, null) : ruleFits(row.kind, validateRule(patch.rule));
    if (patch.rule !== undefined && JSON.stringify(rule) !== row.rule) ahead(rule);
    let options = json(row.options, {});
    if (patch.options !== undefined) options = validateOptions(row.kind, { ...options, ...patch.options });
    // A status check given a time of its own no longer runs when Dayjob starts.
    if (row.builtin === 'status_check' && patch.rule !== undefined && patch.options?.atStart === undefined) options = {};
    if (patch.enabled !== undefined && typeof patch.enabled !== 'boolean') throw new HttpError(400, 'enabled must be true or false.');
    const enabled = patch.enabled === undefined ? Boolean(row.enabled) : patch.enabled;
    const name = patch.name === undefined ? row.name : cleanName(patch.name);
    const resumed = enabled && !row.enabled;
    const ruleChanged = patch.rule !== undefined && JSON.stringify(rule) !== row.rule;
    let next = row.next_run_at;
    if (!enabled) next = null;
    else if (resumed && rule.kind === 'every') next = nextFor(rule, null);
    else if (resumed || ruleChanged || !next) next = nextFor(rule, row.last_due_at);
    // What it would come to (the assistant's card shows it before anything is saved).
    if (dry) return { ...view(row), name, rule, options, enabled, nextRunAt: enabled ? next : null };
    q('UPDATE schedules SET name = ?, rule = ?, options = ?, enabled = ?, next_run_at = ?, changed_by = ?, updated_at = ? WHERE id = ?')
      .run(name, JSON.stringify(rule), JSON.stringify(options), enabled ? 1 : 0, next, by, iso(), id);
    if (!enabled && row.kind === 'apply_batch') stop(id);
    else if (!enabled) drop(id);
    const saved = rowOf(id);
    mirrorOut(saved);
    return view(saved);
  }

  function remove(id, { dry = false } = {}) {
    const row = found(id);
    if (row.builtin) throw new HttpError(409, 'This schedule came with Dayjob: it can be paused, not removed.');
    if (dry) return view(row);
    stop(id);
    q('DELETE FROM schedules WHERE id = ?').run(id);
    searchesOff(row);
    return { ok: true };
  }

  // ---------- taking back what the assistant did (its undo in the chat) ----------
  // A change is taken back only while the schedule is as the assistant left it: once someone has changed it since
  // (updated_at moved on), or removed it, it cannot be.
  const CHANGED = 'This schedule was changed after that, so this can no longer be undone.';
  // The row as it is in the table, to put back later. null when there is none.
  const raw = id => { const row = rowOf(id); return row ? { ...row } : null; };
  // Takes back a schedule the assistant made, while it is as it was made (`at`: its updated_at then).
  function unmake(id, at) {
    const row = rowOf(id);
    if (!row || row.updated_at !== at) throw new HttpError(409, CHANGED);
    stop(id);
    q('DELETE FROM schedules WHERE id = ?').run(id);
    searchesOff(row);
  }
  // Puts a schedule back as `before` had it: one the assistant changed (still as it left it: `at`), or one it removed
  // (not there again since).
  function restore(before, at = null) {
    const row = rowOf(before.id);
    if (at === null ? row : !row || row.updated_at !== at) throw new HttpError(409, CHANGED);
    // It is as it was in every way, its updated_at too: a change the assistant made before this one can then be
    // taken back in turn.
    const stamp = before.updated_at;
    const rule = json(before.rule, null);
    // The next run is worked out again: the one it had may have passed meanwhile.
    const next = before.enabled ? nextFor(rule, row?.last_due_at ?? before.last_due_at) : null;
    if (row) {
      q('UPDATE schedules SET name = ?, rule = ?, options = ?, enabled = ?, next_run_at = ?, changed_by = ?, updated_at = ? WHERE id = ?')
        .run(before.name, before.rule, before.options, before.enabled, next, before.changed_by ?? null, stamp, before.id);
      if (!before.enabled) drop(before.id);
    } else {
      if (q('SELECT COUNT(*) AS n FROM schedules').get().n >= MAX_SCHEDULES) throw new HttpError(409, `There can be at most ${MAX_SCHEDULES} schedules. Remove one first.`);
      q(`INSERT INTO schedules (id, kind, name, rule, options, enabled, created_by, changed_by, builtin, last_run_at, last_result, last_due_at, next_run_at, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(before.id, before.kind, before.name, before.rule, before.options, before.enabled, before.created_by,
        before.changed_by ?? null, before.builtin ?? null, before.last_run_at ?? null, before.last_result ?? null, before.last_due_at ?? null, next, before.created_at, stamp);
    }
    const saved = rowOf(before.id);
    mirrorOut(saved);
    return view(saved);
  }

  // The old switches, changed where they still are (Settings, the status check's card): the builtin schedule
  // follows. schedule: { enabled, time } from settings; checkClosed; statusCheck: the status check's switch.
  function adopt({ schedule, checkClosed, statusCheck } = {}) {
    const set = (builtin, change) => {
      const row = q('SELECT * FROM schedules WHERE builtin = ?').get(builtin);
      if (!row) return;
      const rule = json(row.rule, {});
      const patch = {};
      if (change.enabled !== undefined && change.enabled !== Boolean(row.enabled)) patch.enabled = change.enabled;
      if (change.time && rule.time && change.time !== rule.time) patch.rule = { ...rule, time: change.time };
      if (Object.keys(patch).length) update(row.id, patch);
    };
    if (schedule) set('search', { enabled: typeof schedule.enabled === 'boolean' ? schedule.enabled : undefined, time: schedule.time });
    if (typeof checkClosed === 'boolean') set('posting_check', { enabled: checkClosed });
    if (typeof statusCheck === 'boolean') set('status_check', { enabled: statusCheck });
  }

  // ---------- running ----------
  // How many times it has run today (local day), whoever started it; a run put down as missed or skipped is not one.
  function runsToday(id) {
    const midnight = new Date(now());
    midnight.setHours(0, 0, 0, 0);
    return q("SELECT COUNT(*) AS n FROM schedule_runs WHERE schedule_id = ? AND started_at >= ? AND state NOT IN ('missed', 'skipped')").get(id, midnight.toISOString()).n;
  }
  const overDay = row => RUNS_A_DAY[row.kind] !== undefined && runsToday(row.id) >= RUNS_A_DAY[row.kind];
  function enqueue(id, trigger) {
    const manualSearch = trigger === 'manual' && rowOf(id)?.kind === 'search';
    if (queue.some(item => item.id === id) || (!manualSearch && (current?.id === id || going.has(id)))) return false;
    queue.push({ id, trigger });
    if (!draining) draining = drain().finally(() => { draining = null; });
    return true;
  }
  function drop(id) {
    for (let index = queue.length - 1; index >= 0; index--) if (queue[index].id === id) queue.splice(index, 1);
  }

  async function drain() {
    while (queue.length) {
      const { id, trigger } = queue.shift();
      const row = rowOf(id);
      if (closed) return;
      if (!row || (!row.enabled && trigger !== 'manual')) continue;
      await runOne(row, trigger);
    }
  }

  async function runOne(row, trigger) {
    const controller = new AbortController();
    current = { id: row.id, controller };
    const startedAt = iso();
    const runId = q("INSERT INTO schedule_runs (schedule_id, trigger, started_at) VALUES (?, ?, ?)").run(row.id, trigger, startedAt).lastInsertRowid;
    const schedule = view(row);
    let state = 'done';
    let result = null;
    try {
      const kind = kinds[row.kind];
      if (!kind) throw new Error(`Nothing runs schedules of kind ${row.kind}.`);
      result = await kind.run({ schedule, trigger, signal: controller.signal, runId: Number(runId) });
      if (result?.detached) {
        // It goes on by itself: the queue goes on, and the row is written when it ends.
        const { detached, ...sofar } = result;
        going.set(row.id, { runId, controller });
        current = null;
        q("UPDATE schedule_runs SET result = ? WHERE id = ?").run(JSON.stringify(sofar), runId);
        q('UPDATE schedules SET last_run_at = ? WHERE id = ?').run(startedAt, row.id);
        const work = Promise.resolve(detached).then(final => final, error => ({ state: controller.signal.aborted ? 'stopped' : 'failed', error: String(error?.message || error).slice(0, 300) }))
          .then(final => {
            going.delete(row.id);
            if (closed) return;
            const end = final && typeof final === 'object' ? final : {};
            const endState = controller.signal.aborted ? 'stopped' : end.state || 'done';
            const { state: _s, ...summary } = end;
            const finishedAt = iso();
            const last = { state: endState, trigger, at: startedAt, finishedAt, ...summary };
            try { transaction(db, () => record(row, { runId, trigger, startedAt, finishedAt, state: endState, summary, last })); } catch (error) { log(`[dayjob] schedule ${row.kind}: ${error.message}`); }
          }).finally(() => detachedRuns.delete(work));
        detachedRuns.add(work);
        return null;
      }
      if (result?.state) ({ state } = result);
      if (controller.signal.aborted) state = 'stopped';
    } catch (error) {
      state = controller.signal.aborted ? 'stopped' : 'failed';
      result = { error: String(error?.message || error).slice(0, 300) };
      if (state === 'failed') log(`[dayjob] schedule ${row.kind}: ${error?.stack || error?.message}`);
    } finally {
      current = null;
    }
    if (closed) return null;
    const finishedAt = iso();
    const { state: _ignored, ...summary } = result || {};
    const last = { state, trigger, at: startedAt, finishedAt, ...summary };
    try {
      transaction(db, () => record(row, { runId, trigger, startedAt, finishedAt, state, summary, last }));
    } catch (error) { log(`[dayjob] schedule ${row.kind}: ${error.message}`); }
    return last;
  }

  function record(row, { runId, trigger, startedAt, finishedAt, state, summary, last }) {
    q('UPDATE schedule_runs SET finished_at = ?, state = ?, result = ? WHERE id = ?').run(finishedAt, state, JSON.stringify(summary), runId);
    q(`DELETE FROM schedule_runs WHERE schedule_id = ? AND id NOT IN (SELECT id FROM schedule_runs WHERE schedule_id = ? ORDER BY id DESC LIMIT ${KEEP_RUNS})`).run(row.id, row.id);
    const fresh = rowOf(row.id);
    if (!fresh) return;
    if (trigger === 'manual') {
      q('UPDATE schedules SET last_run_at = ?, last_result = ? WHERE id = ?').run(startedAt, JSON.stringify(last), row.id);
      return;
    }
    const rule = json(fresh.rule, null);
    // The next one the rule asks for after this one began: one that came round while this ran runs straight after.
    const next = fresh.enabled ? nextRun(rule, { after: new Date(startedAt), lastRunAt: startedAt }) : null;
    q('UPDATE schedules SET last_run_at = ?, last_result = ?, last_due_at = ?, next_run_at = ? WHERE id = ?').run(startedAt, JSON.stringify(last), startedAt, next, row.id);
  }

  // Puts down a run that is not made: a one-time rule more than a day past, or one a kind says is done already.
  // lastRunAt: what the rule counts from (by default now, as if it had run: not again today); a run skipped for want
  // of room counts from the time it was due, so that the next day's time is the next.
  function pass(row, state, extra = {}, { lastRunAt = null } = {}) {
    const at = iso();
    const rule = json(row.rule, null);
    const last = { state, trigger: 'schedule', at, finishedAt: at, ...extra };
    q('INSERT INTO schedule_runs (schedule_id, trigger, started_at, finished_at, state, result) VALUES (?, ?, ?, ?, ?, ?)').run(row.id, 'schedule', at, at, state, JSON.stringify(extra));
    const next = state === 'missed' ? null : nextRun(rule, { after: now(), lastRunAt: lastRunAt || at });
    q('UPDATE schedules SET last_result = ?, last_due_at = ?, next_run_at = ? WHERE id = ?').run(JSON.stringify(last), at, next, row.id);
  }

  // Puts every schedule that is due on the queue. Runs every minute, and a little after Dayjob starts.
  function tick() {
    const at = now();
    const time = at.getTime();
    for (const row of rows()) {
      if (!row.enabled || current?.id === row.id || queue.some(item => item.id === row.id)) continue;
      // One still going by itself: a time it falls due meanwhile is put down as skipped (it never runs beside itself).
      if (going.has(row.id)) {
        if (row.next_run_at && Date.parse(row.next_run_at) <= at.getTime()) pass(row, 'skipped', { reason: 'still-running' });
        continue;
      }
      const rule = json(row.rule, null);
      const options = json(row.options, {});
      const kind = kinds[row.kind];
      if (!rule || !kind) continue;
      const doneToday = () => {
        if (row.last_due_at && localDay(new Date(row.last_due_at)) === localDay(at)) return true;
        if (!kind.doneToday?.()) return false;
        // On quit the status checker can log a stop while its schedule is still running.
        return !json(row.last_result, null)?.interrupted || repo.getMeta('lastStatusCheck')?.state !== 'stopped';
      };
      if (options.atStart && !startHandled.has(row.id)) {
        // Not before the start is over; then the one owed today, once. After that the rule's time counts.
        if (!started) continue;
        startHandled.add(row.id);
        if (!doneToday()) { enqueue(row.id, 'start'); continue; }
      }
      if (!row.next_run_at) continue;
      const due = Date.parse(row.next_run_at);
      if (due > time) continue;
      const late = time - due;
      // 标签页分组: it waited for room all through the day it was due on.
      const waited = json(row.last_result, null);
      if (waited?.state === 'waiting' && waited.due === row.next_run_at && localDay(new Date(due)) !== localDay(at)) {
        pass(row, 'skipped', { reason: 'no-room', open: waited.open, max: waited.max, needed: waited.needed, free: waited.free }, { lastRunAt: row.next_run_at });
        continue;
      }
      if (rule.kind === 'once' && late > ONCE_EXPIRES) { pass(row, 'missed'); continue; }
      if ((rule.kind === 'daily' || rule.kind === 'weekdays') && late > LATE && localDay(new Date(due)) !== localDay(at)) {
        const upcoming = nextRun(rule, { after: at, lastRunAt: row.last_due_at });
        if (upcoming && localDay(new Date(upcoming)) === localDay(at)) {
          q('UPDATE schedules SET next_run_at = ? WHERE id = ?').run(upcoming, row.id);
          continue;
        }
      }
      // The status check counts one run a day, whoever started it.
      if (kind.doneToday && doneToday()) { pass(row, 'skipped', { reason: 'already-today' }); continue; }
      // An assistant task runs at most RUNS_A_DAY times a day.
      if (overDay(row)) { pass(row, 'skipped', { reason: 'day-limit' }); continue; }
      // 标签页分组: no room to start: it waits (said once), and goes once there is.
      const short = roomShort(row);
      if (short) {
        if (!(waited?.state === 'waiting' && waited.due === row.next_run_at)) {
          const last = { state: 'waiting', reason: 'no-room', trigger: 'schedule', at: at.toISOString(), due: row.next_run_at, open: short.open, max: short.max, needed: short.needed, free: short.free };
          q('UPDATE schedules SET last_result = ? WHERE id = ?').run(JSON.stringify(last), row.id);
          try { kind.waiting?.(view(row), short); } catch (error) { log(`[dayjob] schedule ${row.kind}: ${error.message}`); }
        }
        continue;
      }
      enqueue(row.id, late > LATE ? 'catch-up' : 'schedule');
    }
    // Search continuations run outside the schedules queue. A scheduled
    // application and a search continuation can start on the same tick.
    if (!queue.some(item => rowOf(item.id)?.kind === 'search')) onTick?.();
  }

  // A kind's word that there is no room for it to start, or null.
  function roomShort(row) {
    const kind = kinds[row.kind];
    try { return kind?.room ? kind.room(view(row)) || null : null; } catch (error) { log(`[dayjob] schedule ${row.kind}: ${error.message}`); return null; }
  }
  // "Run now": once more, now (after the one running, if another is). -> the schedule
  function runNow(id) {
    const row = found(id);
    if (going.has(id)) throw new HttpError(409, 'This schedule is running now.');
    if (overDay(row)) throw new HttpError(409, `This schedule has run ${RUNS_A_DAY[row.kind]} times today, the most it may in a day.`);
    const short = roomShort(row);
    if (short) throw new HttpError(409, roomWords(short));
    enqueue(id, 'manual');
    return view(rowOf(id));
  }
  // Stops it if it is running, and takes it off the queue. -> whether there was anything to stop
  function stop(id) {
    const queued = queue.some(item => item.id === id);
    drop(id);
    if (current?.id === id) {
      current.controller.abort(Object.assign(new Error('The schedule was stopped.'), { cancelled: true }));
      return true;
    }
    if (going.has(id)) {
      going.get(id).controller.abort(Object.assign(new Error('The schedule was stopped.'), { cancelled: true }));
      return true;
    }
    return queued;
  }

  // firstMs: the first look after Dayjob starts; startMs: when the atStart schedules owed today run; everyMs: how
  // often it looks after that.
  function start({ firstMs = 3000, startMs = 90000, everyMs = 60000, recovery = false } = {}) {
    if (recovery) for (const row of rows()) {
      if (!json(row.options, {}).atStart) continue;
      const last = json(row.last_result, null);
      if (!last?.interrupted || last.due !== localDay(now())) startHandled.add(row.id);
    }
    stopTimers();
    const later = (fn, ms) => { const timer = setTimeout(fn, ms); timer.unref?.(); timers.push(timer); };
    later(() => safeTick(), firstMs);
    later(() => { started = true; safeTick(); }, startMs);
    const every = setInterval(() => safeTick(), everyMs);
    every.unref?.();
    timers.push(every);
  }
  function safeTick() { try { tick(); } catch (error) { log(`[dayjob] schedules: ${error.stack || error.message}`); } }
  function stopTimers() {
    for (const timer of timers) { clearTimeout(timer); clearInterval(timer); }
    timers = [];
  }
  function close() {
    closed = true;
    stopTimers();
    queue.length = 0;
    if (current) current.controller.abort(Object.assign(new Error('Dayjob is closing.'), { cancelled: true, closing: true }));
    for (const item of going.values()) item.controller.abort(Object.assign(new Error('Dayjob is closing.'), { cancelled: true }));
  }

  return {
    list, get, check, create, update, remove, adopt, runNow, stop, tick, start, close, raw, unmake, restore, usesAllowance, runsToday,
    builtin: name => view(q('SELECT * FROM schedules WHERE builtin = ?').get(name)),
    // Lets the start's atStart runs happen now (tests).
    markStarted() { started = true; },
    wait: () => draining || Promise.resolve(),
    async waitForIdle() { await draining; await Promise.allSettled(detachedRuns); },
    get running() { return current ? current.id : null; },
    // The runs going on by themselves (the batch), by schedule id.
    going: id => going.has(id),
  };
}
