// 助手的状态: how an application the assistant works on stands, one status for each, from one place. The list in the
// window, list_application_runs, the 定时投递 rows and the feedback file all take it from here.
//
//   working     工作中      waiting its turn or at work (the small print says which, and when a card waits for the user)
//   parked      等待处理    waiting locally, with no model or application slot held
//   unconfirmed 待核实     possible delivery waiting for a receipt or a user decision
//   unfinished  未完成      it ended without being sent and can be taken up again (恢复): the user stopped it, it needs the
//                           user, it broke off, it reached a
//                           limit, the window could not be drawn, or Dayjob was closed during it
//   gone        工作已不在  the job is closed, filled or removed, and Dayjob saw that itself (gone.mjs)
//   failed      申请失败    the site or the form would not let it through, or it was not this job after all
//   sent        已投递      it was sent, and Dayjob tracks it
//
export const RUN_STATUSES = ['working', 'parked', 'unconfirmed', 'unfinished', 'gone', 'failed', 'sent'];
export const STATUS_WORDS = { unconfirmed: ['待核实', 'Unconfirmed'], parked: ['等待处理', 'Waiting for you'], working: ['工作中', 'Working'], unfinished: ['未完成', 'Unfinished'], gone: ['工作已不在', 'Job gone'], failed: ['申请失败', 'Failed'], sent: ['已投递', 'Sent'] };
// Every way an application can end (outcome), by the status it gives.
export const OUTCOME_STATUS = {
  submitted: 'sent',
  stopped: 'unfinished', 'needs-user': 'unfinished', unconfirmed: 'unconfirmed', error: 'unfinished', unclear: 'unfinished', limit: 'unfinished',
  window: 'unfinished', interrupted: 'unfinished',
  gone: 'gone',
  failed: 'failed', skipped: 'failed',
};
export const OUTCOMES = Object.keys(OUTCOME_STATUS);

// run: { state: queued | working | done, outcome }. An outcome Dayjob does not know is unfinished: whatever it was,
// the application was not sent.
export function runStatus(run, { applicationStatus, again } = {}) {
  if (!run) return null;
  if (run.state === 'parked') return 'parked';
  if (run.state === 'queued' || run.state === 'working') return 'working';
  if (run.outcome === 'unconfirmed') {
    if (again) return 'unfinished';
    if (applicationStatus && applicationStatus !== 'unconfirmed') return 'sent';
  }
  return OUTCOME_STATUS[run.outcome] || 'unfinished';
}
export const statusWords = (status, english = false) => (STATUS_WORDS[status] || STATUS_WORDS.unfinished)[english ? 1 : 0];
