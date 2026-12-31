// A follow-up has its own reply and usage even after a restart or undo.
// Explicit resume puts a run back into the queue before it starts.
export const completedRun = run => run?.state === 'done' && Boolean(run.outcome);

const reasons = {
  gone: 'The posting is unavailable.',
  window: 'The browser window could not be shown.',
  interrupted: 'The reply was interrupted.',
  limit: 'A run limit was reached.',
  'needs-user': 'The next step requires the user.',
};
const limits = { steps: 'step', minutes: 'time', cost: 'cost' };

export function automaticEnd(forced) {
  // Finished scheduled tasks remain attached to their chat.
  if (forced?.state && forced.state !== 'running') return null;
  const outcome = forced?.outcome === 'needs-you' ? 'needs-user' : forced?.outcome;
  if (!Object.hasOwn(reasons, outcome)) return null;
  const limit = outcome === 'limit' && Object.hasOwn(limits, forced.limit) ? limits[forced.limit] : '';
  return { outcome, reason: forced.reason || (limit ? `The ${limit} limit was reached.` : reasons[outcome]) };
}

// Keep arbitrary page content, URLs and error text out of system notes.
export function endNote(end) {
  if (!end || !Object.hasOwn(reasons, end.outcome)) return '';
  let why = reasons[end.outcome];
  if (end.outcome === 'gone') {
    const status = /\b(404|410)\b/.exec(end.reason)?.[1];
    if (status) why = `The posting link returned HTTP ${status}.`;
  } else if (end.outcome === 'needs-user') {
    if (/^The site returned repeated not-found pages\./.test(end.reason)) why = 'The site returned repeated not-found pages. Review the site.';
    else if (/^Another saved listing may match\./.test(end.reason)) why = 'The other saved listing needs identity verification.';
    else if (/^The posting changed during the check\./.test(end.reason)) why = 'The posting changed during the check.';
    else if (/^This job is already tracked as applied\./.test(end.reason)) why = 'This job is already tracked as applied.';
    else if (/^The site mailed a (code|link)\b/.test(end.reason)) why = 'A verification email requires attention.';
  } else if (end.outcome === 'limit') {
    const kind = /\b(steps?|minutes?|time|cost)\b/i.exec(end.reason)?.[1].toLowerCase();
    if (kind) why = `The ${kind.startsWith('step') ? 'step' : kind === 'cost' ? 'cost' : 'time'} limit was reached.`;
  }
  return `Dayjob ended the attempt automatically. ${why}`;
}
