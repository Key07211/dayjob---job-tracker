import { z } from 'zod';
import { HttpError } from '../http.mjs';
import { ADDABLE, TASK_MAX } from '../jobs/schedules.mjs';
import { BATCH_ACCESS, BATCH_LIMITS, BATCH_OPTIONS, BATCH_SCOPES, batchAccess } from '../jobs/schedule-rules.mjs';
import { CHECK_LIMIT, CHECK_SCOPES } from '../jobs/tracker.mjs';

// 助手设定时: the assistant's tools for the 定时 page (jobs/schedules.mjs). Looking needs nothing more; making,
// changing and removing a schedule always waits for the user on a card in the chat (context.ask, index.mjs), full
// takeover or not, since a schedule runs later with nobody watching; so does running one now that spends the
// allowance. What a card asks is checked first, by the same code the 定时 page goes through: a rule that is not one
// of the four (a cron string, more than once an hour, a 21st schedule) comes back as an error and nothing is saved.
// Nothing is saved but by the user's press: not by a model, not by a page or a mail it read.
//
// Each change the assistant makes can be taken back in the chat while the schedule is as it left it.

// The tools that change schedules: never in a conversation that a schedule started (index.mjs).
export const SCHEDULE_CHANGERS = ['propose_schedule', 'change_schedule', 'remove_schedule', 'run_schedule_now'];
export const SCHEDULE_TOOLS = ['list_schedules', 'get_schedule', ...SCHEDULE_CHANGERS];

const RULE_HELP = 'When it runs, in this computer\'s local time. One of: { "kind": "daily", "time": "HH:MM" }; { "kind": "weekdays", "days": [1-7, 1 = Monday], "time": "HH:MM" }; '
  + '{ "kind": "every", "hours": 1-24 }; { "kind": "once", "at": "YYYY-MM-DDTHH:MM" }. Never a cron string.';
const KIND_HELP = 'search: the daily search with the saved searches (scores what it finds, which spends the allowance unless scoring waits to be asked); '
  + 'posting_check: asks the job sites whether saved and applied jobs are still open (no model); assistant_task: a one-line task you do then, in a conversation of its own '
  + 'in the background, which spends the allowance (it cannot send applications, create accounts or change schedules); digest: a notification with the new jobs, closed '
  + 'jobs and follow-ups due (no model); apply_batch: scheduled applying, Dayjob picks jobs with no model and you apply to each in the background and send it without asking '
  + `the user (count to send, scope saved and/or new, min_score, per_company, per_application, budget in dollars, sign_up, access limited or full), which spends the allowance; each run at most ${BATCH_LIMITS.runHours} hours, `
  + `the daily limit in assistant settings applies across every apply schedule, and every few hours is not a rule it takes.`;

const KIND_WORDS = { search: ['每日抓取', 'Daily search'], status_check: ['申请状态检查', 'Status check'], posting_check: ['岗位还在吗', 'Are the jobs still open'],
  assistant_task: ['助手定时任务', 'Assistant task'], digest: ['每日摘要', 'Daily digest'], apply_batch: ['定时投递', 'Scheduled applying'] };
const nameOf = schedule => {
  const words = KIND_WORDS[schedule.kind] || [schedule.kind, schedule.kind];
  return schedule.name ? [schedule.name, schedule.name] : schedule.kind === 'assistant_task' && schedule.options?.task ? [short(schedule.options.task), short(schedule.options.task)] : words;
};
const short = (text, max = 40) => { const line = String(text || '').replace(/\s+/g, ' ').trim(); return line.length > max ? `${line.slice(0, max)}…` : line; };

// What the model reads of a schedule.
const brief = schedule => ({ id: schedule.id, kind: schedule.kind, name: schedule.name || null, rule: schedule.rule,
  ...(schedule.kind === 'assistant_task' ? { task: schedule.options.task } : {}), ...(schedule.kind === 'posting_check' ? { scope: schedule.options.scope, limit: schedule.options.limit } : {}),
  ...(schedule.kind === 'apply_batch' ? { count: schedule.options.count, scope: schedule.options.scope, minScore: schedule.options.minScore, perCompany: schedule.options.perCompany,
    perApplication: schedule.options.perApplication, budget: schedule.options.budget, signUp: schedule.options.signUp, access: batchAccess(schedule.options) } : {}),
  ...(schedule.options?.atStart ? { atStart: true } : {}),
  enabled: schedule.enabled, nextRunAt: schedule.nextRunAt, lastResult: schedule.lastResult, builtin: schedule.builtin, createdBy: schedule.createdBy,
  usesAllowance: schedule.usesAllowance, running: schedule.running });
// The options of a kind, from the tool's flat input.
const optionsOf = (kind, input, current = {}) => {
  if (kind === 'assistant_task') return { task: input.task ?? current.task };
  if (kind === 'posting_check') return { ...(input.scope !== undefined ? { scope: input.scope } : {}), ...(input.limit !== undefined ? { limit: input.limit } : {}) };
  if (kind === 'apply_batch') {
    const given = { count: input.count, scope: input.scope, minScore: input.min_score, perCompany: input.per_company, perApplication: input.per_application, budget: input.budget, signUp: input.sign_up, access: input.access };
    return { ...current, ...Object.fromEntries(Object.entries(given).filter(([, value]) => value !== undefined)) };
  }
  return {};
};
// What the card shows of a schedule: what it does, when, and whether it spends the allowance.
const shown = schedule => ({ kind: schedule.kind, name: schedule.name || '', rule: schedule.rule, options: schedule.options || {}, enabled: schedule.enabled !== false,
  usesAllowance: Boolean(schedule.usesAllowance), builtin: schedule.builtin || null });

// How long a card waits for the user's answer.
export const ASK_MINUTES = 10;
// The card's answer, as the model reads it when it was not "save".
const NOT_SAVED = {
  cancel: 'The user pressed Cancel on the card, so nothing was saved. Ask what they would like instead, if anything.',
  wrote: 'Not saved yet: the user wrote to you while the card waited. Read their message; ask again only if it still fits.',
  stopped: 'The user stopped the reply, so nothing was saved.',
};
async function confirmed(context, card, target) {
  if (typeof context?.ask !== 'function') throw new HttpError(409, 'Schedules can be changed only in a conversation in the Dayjob window, where the user answers a card.');
  const answer = await context.ask(card, target);
  if (answer === 'save') return;
  if (answer === null) throw new HttpError(408, `The user did not answer the card within ${ASK_MINUTES} minutes, so nothing was saved. Ask them in the chat before trying again.`);
  throw new HttpError(409, NOT_SAVED[answer] || NOT_SAVED.cancel);
}

// schedules(): the schedules center, or null where there is none (then there are no such tools).
export function scheduleTools({ schedules }) {
  const center = () => {
    const found = schedules?.();
    if (!found) throw new HttpError(409, 'Schedules are not available here.');
    return found;
  };
  const one = id => {
    const schedule = center().get(id);
    if (!schedule) throw new HttpError(404, 'Schedule not found.');
    return schedule;
  };
  const rule = z.unknown().describe(RULE_HELP);
  const task = z.string().min(1).max(TASK_MAX).describe('assistant_task only: what to do, in one line, as the user said it (for example "Look for new data analyst jobs at the companies I follow and tell me the best three").');
  const scope = z.array(z.enum([...new Set([...CHECK_SCOPES, ...BATCH_SCOPES])])).min(1).describe('posting_check: which postings (applied, saved, new_today, open). apply_batch: saved and/or new.');
  const range = (key, words) => z.number().int().min(BATCH_OPTIONS[key].least).max(BATCH_OPTIONS[key].most).describe(`apply_batch only: ${words} (${BATCH_OPTIONS[key].least} to ${BATCH_OPTIONS[key].most}, usually ${BATCH_OPTIONS[key].usual}).`);
  const batchShape = { count: range('count', 'how many applications to send in a run'), min_score: range('minScore', 'the lowest score a new job may have; saved jobs go whatever their score'),
    per_application: z.number().min(BATCH_OPTIONS.perApplication.least).max(BATCH_OPTIONS.perApplication.most).describe('apply_batch only: dollar limit per application, including all resumes'),
    per_company: range('perCompany', 'how many jobs of one company in a run'), budget: range('budget', 'the most a run may spend, in whole dollars'),
    sign_up: z.boolean().describe('apply_batch only: whether it may create an account on a site that asks for one (usually true).'),
    access: z.enum(BATCH_ACCESS).describe('apply_batch only: limited (the default) or full. Full also resets the password of an account a site refuses, reads mailed codes and links '
      + 'even when reading mail is off in Settings, creates accounts and opens any address; facts the profile does not answer, human checks, single sign-on, assessments and '
      + 'payments wait for the user. Only when the user asks for it in their own words.') };
  const limit = z.number().int().min(CHECK_LIMIT.least).max(CHECK_LIMIT.most).describe('posting_check only: how many postings at most per run.');
  const name = z.string().max(80).describe('A short name for the 定时 page; leave it out to use the kind\'s own.');
  return [
    {
      name: 'list_schedules', tier: 'read', view: 'schedules',
      description: 'List everything Dayjob runs by itself (the 定时 page): each schedule\'s id, kind, rule, whether it is on, its next run and how its last run went, and whether it spends the user\'s allowance.',
      shape: {},
      label: (input, result) => [`查看定时（${result.schedules.length} 个）`, `Looked at the schedules (${result.schedules.length})`],
      run() {
        const list = center().list();
        return { result: { schedules: list.map(brief), max: 20 } };
      },
    },
    {
      name: 'get_schedule', tier: 'read', view: 'schedules',
      description: 'One schedule in full, with its last few runs (when, how they ended, what they found).',
      shape: { id: z.string().min(1).max(80) },
      label: (input, result) => [`查看定时：${nameOf(result)[0]}`, `Looked at a schedule: ${nameOf(result)[1]}`],
      run(input) {
        const schedule = one(input.id);
        return { result: { ...brief(schedule), options: schedule.options, runs: schedule.runs.slice(0, 5) } };
      },
    },
    {
      name: 'propose_schedule', tier: 'undoable', view: 'schedules',
      description: 'Make a new schedule. Dayjob shows the user a card with what it does, when, and whether it spends their allowance, and saves it only when they press Save; '
        + 'this waits for their answer. Use it only when the user asked for something to happen by itself; do not choose how often for them: if they did not say when, ask first. '
        + `Kinds: ${KIND_HELP}`,
      shape: { kind: z.enum(ADDABLE), rule, name: name.optional(), task: task.optional(), scope: scope.optional(), limit: limit.optional(),
        ...Object.fromEntries(Object.entries(batchShape).map(([key, value]) => [key, value.optional()])) },
      label: (input, result) => [`新建定时：${nameOf(result)[0]}`, `Made a schedule: ${nameOf(result)[1]}`],
      async run(input, context) {
        const plan = center().check({ kind: input.kind, name: input.name, rule: input.rule, options: optionsOf(input.kind, input) });
        await confirmed(context, { action: 'create', after: shown(plan) });
        const made = center().create({ kind: plan.kind, name: plan.name, rule: plan.rule, options: plan.options, createdBy: 'assistant' });
        const at = center().raw(made.id).updated_at;
        return { result: brief(made), changed: true, ui: { schedules: true }, undo() { center().unmake(made.id, at); } };
      },
    },
    {
      name: 'change_schedule', tier: 'undoable', view: 'schedules',
      description: 'Change a schedule: its rule, name, task (assistant_task), scope and limit (posting_check), count, scope, min_score, per_company, per_application, budget, sign_up and access (apply_batch), or pause it (enabled false) and resume it (enabled true). '
        + 'The user sees it before and after on a card and it is saved only when they press Save; this waits for their answer. Give only what changes.',
      shape: { id: z.string().min(1).max(80), rule: rule.optional(), name: name.optional(), task: task.optional(), scope: scope.optional(), limit: limit.optional(), enabled: z.boolean().optional(),
        ...Object.fromEntries(Object.entries(batchShape).map(([key, value]) => [key, value.optional()])) },
      label: (input, result) => [`修改定时：${nameOf(result)[0]}`, `Changed a schedule: ${nameOf(result)[1]}`],
      async run(input, context) {
        const before = one(input.id);
        const patch = {};
        if (input.rule !== undefined) patch.rule = input.rule;
        if (input.name !== undefined) patch.name = input.name;
        if (input.enabled !== undefined) patch.enabled = input.enabled;
        const options = optionsOf(before.kind, input, before.options);
        const batchGiven = ['count', 'scope', 'min_score', 'per_company', 'per_application', 'budget', 'sign_up', 'access'].some(key => input[key] !== undefined);
        if (before.kind === 'assistant_task' ? input.task !== undefined : before.kind === 'apply_batch' ? batchGiven : Object.keys(options).length) patch.options = options;
        if (!Object.keys(patch).length) throw new HttpError(400, 'Say what to change: rule, name, task, scope, limit, enabled, or for apply_batch count, min_score, per_company, per_application, budget, sign_up and access.');
        const after = center().update(before.id, patch, { dry: true });
        await confirmed(context, { action: 'change', before: shown(before), after: shown({ ...after, usesAllowance: before.usesAllowance }) }, before.id);
        // Changed on the 定时 page while the card was up: what the card showed is not what would be saved.
        const kept = center().raw(before.id);
        if (!kept) throw new HttpError(404, 'Schedule not found.');
        if (kept.updated_at !== before.updatedAt) throw new HttpError(409, 'The schedule was changed while the card waited, so nothing was saved. Look at it again first.');
        const saved = center().update(before.id, patch, { by: 'assistant' });
        const at = center().raw(before.id).updated_at;
        return { result: brief(saved), changed: true, ui: { schedules: true }, undo() { center().restore(kept, at); } };
      },
    },
    {
      name: 'remove_schedule', tier: 'undoable', view: 'schedules',
      description: 'Take a schedule off the 定时 page. The ones that came with Dayjob can only be paused (change_schedule with enabled false). The user is asked on a card first; this waits for their answer.',
      shape: { id: z.string().min(1).max(80) },
      label: (input, result) => [`移除定时：${nameOf(result)[0]}`, `Removed a schedule: ${nameOf(result)[1]}`],
      async run(input, context) {
        const before = one(input.id);
        center().remove(before.id, { dry: true });
        await confirmed(context, { action: 'remove', before: shown(before) }, before.id);
        const kept = center().raw(before.id);
        if (!kept) throw new HttpError(404, 'Schedule not found.');
        center().remove(before.id);
        return { result: brief(before), changed: true, ui: { schedules: true }, undo() { center().restore(kept); } };
      },
    },
    {
      name: 'run_schedule_now', tier: 'read', view: 'schedules',
      description: 'Run a schedule once now, as its Run now button does (after the one running, if another is). One that spends the allowance or sends applications asks the user on a card first; this waits for their answer.',
      shape: { id: z.string().min(1).max(80) },
      label: (input, result) => [`立即运行定时：${nameOf(result)[0]}`, `Ran a schedule now: ${nameOf(result)[1]}`],
      async run(input, context) {
        const schedule = one(input.id);
        if (schedule.usesAllowance || schedule.kind === 'apply_batch') await confirmed(context, { action: 'run', before: shown(schedule) }, schedule.id);
        const queued = center().runNow(schedule.id);
        return { result: { ...brief(queued), note: 'It runs in the background; get_schedule tells how it went once it is over.' }, ui: { schedules: true } };
      },
    },
  ];
}
