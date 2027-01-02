import { HttpError } from '../http.mjs';

// 定时: when a schedule runs. Four kinds of rule only, checked and worked out here (never a cron string), in the
// local time of this computer:
//   { kind: 'daily',    time: 'HH:MM' }
//   { kind: 'weekdays', days: [1..7], time: 'HH:MM' }   1 = Monday
//   { kind: 'every',    hours: 1..24 }
//   { kind: 'once',     at: 'YYYY-MM-DDTHH:MM' }
export const RULE_KINDS = ['daily', 'weekdays', 'every', 'once'];
export const MAX_SCHEDULES = 20;
// 定时任务: what one run of an assistant task may use (steps, minutes, dollars) and how many runs a day it may have,
// whoever starts them. Here, with no Node in it, so that the 定时 page and the card can say them.
export const TASK_LIMITS = { steps: 30, minutes: 60, cost: 1, perDay: 4 };
// 定时投递 (apply_batch): what one application of a batch may use (steps of the main model, minutes, dollars, as
// every step of it counts, the helper's too); what one run may take (hours; its dollars are the schedule's budget);
// how many applications all such schedules together may send in one local day; how many runs one may have a day.
// The cost counts only where a step has a price (a model Dayjob knows the price of); the tries and the hours bound
// a run that has none. Here, with no Node in it, so that the 定时 page and the card can say them.
// When several applications encounter stalled pages, test the browser before ending the run.
// One available or reclaimable tab is enough to start the first application.
export const SENT_PER_DAY = { min: 1, max: 200, default: 30 };
export const BATCH_LIMITS = { steps: 300, stagnantSteps: 25, minutes: 25, cost: 2, runHours: 4, sentPerDay: SENT_PER_DAY.default, perDay: 2, sitePause: 2, silentTries: 3, roomPerTry: 1 };
// The Dayjob browser's most tabs, and how many days a 定时投递 run's group of tabs stays after the run (desktop/browser.cjs
// keeps its own copy; tests/tab-groups.test.mjs holds them equal).
export const BROWSER_TABS = { max: 50, groupDays: 7 };
// 定时投递: the options of a batch, each with its range and default.
//   count       applications to send in one run
//   scope       which postings it may pick: the saved ones (whatever their score) and the new ones (at minScore or above)
//   minScore    the least score a new posting needs for its resume (an unscored one is never picked)
//   perCompany  at most this many of one company in one run
//   budget      dollars one run may spend
//   signUp      whether it may create an account on a site (with a password Dayjob makes and keeps in the vault)
//   access      limited (the default) or full: full also resets a sign-in a site refuses, reads mailed codes and links
//               whatever Settings says, creates accounts (signUp is then true) and opens any address. A schedule kept
//               without it is limited.
export const BATCH_SCOPES = ['saved', 'new'];
export const BATCH_ACCESS = ['limited', 'full'];
// The access of a batch's options as kept: anything but full is limited.
export const batchAccess = options => (options?.access === 'full' ? 'full' : 'limited');
export const BATCH_OPTIONS = {
  count: { least: 1, most: 30, usual: 20 },
  minScore: { least: 0, most: 100, usual: 70 },
  perCompany: { least: 1, most: 5, usual: 2 },
  perApplication: { least: 0.5, most: 20, usual: 2 },
  budget: { least: 1, most: 50, usual: 10 },
};
export const BATCH_DEFAULTS = { count: 20, scope: ['saved', 'new'], minScore: 70, perCompany: 2, budget: 10, perApplication: 2, signUp: true, access: 'limited' };
// The rules a batch may have: it runs at a time of day, on chosen days or once, never every few hours.
export const BATCH_RULE_KINDS = ['daily', 'weekdays', 'once'];
// Whether a batch's change lets it do more than before, so that the user is asked once more: more applications,
// a larger budget, a lower score line, a wider scope, accounts allowed, full access. A narrowing change is saved as it is.
// before, after: the options as kept (after validation); before null: a new one.
export function batchWidens(before, after) {
  if (!before) return true;
  const scope = new Set(before.scope || []);
  return after.perApplication > (before.perApplication ?? BATCH_DEFAULTS.perApplication) || after.count > before.count || after.budget > before.budget || after.minScore < before.minScore
    || (after.scope || []).some(item => !scope.has(item)) || (after.signUp === true && before.signUp !== true)
    || (batchAccess(after) === 'full' && batchAccess(before) !== 'full');
}
const HOUR = 3600e3;
const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
const LOCAL_AT = /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d)$/;
const FORMS = "A rule is one of: { kind: 'daily', time: 'HH:MM' }, { kind: 'weekdays', days: [1-7, 1 = Monday], time: 'HH:MM' }, { kind: 'every', hours: 1-24 }, { kind: 'once', at: 'YYYY-MM-DDTHH:MM' } (local time).";

const bad = text => new HttpError(400, `${text} ${FORMS}`);

// The rule as Dayjob keeps it, or a 400 that says what a rule may be.
export function validateRule(rule) {
  if (typeof rule === 'string') throw bad('A schedule rule is not a cron string.');
  if (!rule || typeof rule !== 'object' || Array.isArray(rule)) throw bad('The schedule rule must be an object.');
  if (!RULE_KINDS.includes(rule.kind)) throw bad(`"${String(rule.kind).slice(0, 20)}" is not a kind of schedule rule.`);
  const time = () => {
    if (typeof rule.time !== 'string' || !TIME.test(rule.time)) throw bad('The time must be HH:MM, from 00:00 to 23:59.');
    return rule.time;
  };
  if (rule.kind === 'daily') return { kind: 'daily', time: time() };
  if (rule.kind === 'weekdays') {
    const days = Array.isArray(rule.days) ? [...new Set(rule.days)] : [];
    if (!days.length || days.some(day => !Number.isInteger(day) || day < 1 || day > 7)) throw bad('The days must be a list of 1 to 7 (1 = Monday).');
    return { kind: 'weekdays', days: days.sort((a, b) => a - b), time: time() };
  }
  if (rule.kind === 'every') {
    // Once an hour at most: a shorter interval is refused, not rounded up.
    if (!Number.isInteger(rule.hours) || rule.hours < 1 || rule.hours > 24) throw bad('A schedule runs at most once an hour: hours must be a whole number from 1 to 24.');
    return { kind: 'every', hours: rule.hours };
  }
  const parts = typeof rule.at === 'string' ? LOCAL_AT.exec(rule.at) : null;
  const at = parts && localDate(parts);
  if (!at || at.getMonth() !== Number(parts[2]) - 1 || at.getDate() !== Number(parts[3])) throw bad('The time to run once must be YYYY-MM-DDTHH:MM, a real date.');
  return { kind: 'once', at: rule.at };
}

const localDate = parts => new Date(Number(parts[1]), Number(parts[2]) - 1, Number(parts[3]), Number(parts[4]), Number(parts[5]), 0, 0);
const sameDay = (one, two) => one.getFullYear() === two.getFullYear() && one.getMonth() === two.getMonth() && one.getDate() === two.getDate();
// Monday 1 ... Sunday 7.
const weekday = date => date.getDay() || 7;
// That local day at that wall-clock time. On the day clocks go forward a time that does not exist comes out an
// hour later; on the day they go back the first of the two is taken.
function on(day, time) {
  const [hours, minutes] = time.split(':').map(Number);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hours, minutes, 0, 0);
}
const nextDay = day => new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1, 12);

// When the schedule runs next, after `after` (a Date), given when it last ran (ISO string or null): an ISO string,
// or null when it never runs again (a "once" that has run). A daily or weekday rule runs at most once a local day,
// so a day the clocks change, or a time moved later after today's run, does not run it twice.
export function nextRun(rule, { after, lastRunAt = null } = {}) {
  const last = lastRunAt ? new Date(lastRunAt) : null;
  if (rule.kind === 'once') return last ? null : localDate(LOCAL_AT.exec(rule.at)).toISOString();
  if (rule.kind === 'every') {
    // Never run: one interval after now, so that saving (or resuming) a schedule does not run it; "Run now" does.
    if (!last) return new Date(new Date(after).getTime() + rule.hours * HOUR).toISOString();
    return new Date(last.getTime() + rule.hours * HOUR).toISOString();
  }
  const days = rule.kind === 'daily' ? [1, 2, 3, 4, 5, 6, 7] : rule.days;
  let day = new Date(after);
  for (let step = 0; step < 15; step += 1, day = nextDay(day)) {
    if (!days.includes(weekday(day))) continue;
    const at = on(day, rule.time);
    if (at <= after || (last && sameDay(at, last))) continue;
    return at.toISOString();
  }
  return null;
}

// The shortest gap between two runs, in hours (for the once-an-hour rule).
export const shortestGap = rule => (rule.kind === 'every' ? rule.hours : rule.kind === 'once' ? Infinity : 24);
