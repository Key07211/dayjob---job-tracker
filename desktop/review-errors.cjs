// Page text is data. Only a binary hidden verdict can name an answer.
const { createHash } = require('node:crypto');
const { answers, questionKey } = require('./review-fields.cjs');

function explanation(code, { label, key, expected, hidden } = {}) {
  if (hidden === 'yes' || hidden === 'no') {
    const reason = code === 'FACT_MISSING' ? 'the profile has no confirmed answer' : 'it differs from the profile';
    return `The page would send a hidden answer "${String(label).replace(/\s+/g, ' ').slice(0, 180)}: ${hidden}" and ${reason}. Ask the user to check the form. [${code}]`;
  }
  const question = label ? '“' + String(label).replace(/\s+/g, ' ').slice(0, 180) + '”' : 'this question';
  const yes = /^(yes|是)$/i.test(expected);
  const binary = /^(yes|no|是|否)$/i.test(expected);
  const fact = binary && {
    workAuthorized: yes ? 'the profile says work is authorized' : 'the profile says work is not authorized',
    needsSponsorship: yes ? 'the profile says sponsorship is needed' : 'the profile says sponsorship is unnecessary',
    authorizedWithoutSponsorship: yes ? 'the profile permits work without sponsorship' : 'the profile does not establish permission to work without sponsorship',
    willingToRelocate: yes ? 'the profile permits relocation' : 'the profile rules out relocation',
  }[key];
  const messages = {
    REVIEW_MISMATCH: `For ${question}, ${fact || 'the proposed answer conflicts with the profile or its review'}. Check the profile and ask the user to update it if it is out of date.`,
    FACT_MISSING: `The profile has no confirmed answer for ${question}. Ask the user or update the profile before trying again.`,
    FACT_MANUAL: `The profile cannot answer ${question} automatically. Ask the user to answer it.`,
    FIELD_EDITED: `The value or choices for ${question} changed before the write. Read the question again and preserve the user's edit.`,
    REVIEW_NOT_KEPT: `The form did not keep the answer to ${question}. Read it again and ask the user to verify the answer against the profile.`,
    REVIEW_TARGET_CHANGED: `The control for ${question} moved, disappeared or became disabled. Read the current controls before continuing.`,
    REVIEW_ANSWERS_CHANGED: `The answer to ${question} changed after review. Check the current answer before sending.`,
    REVIEW_EXPIRED: 'This review expired or was already used. Read the current form and check its submission status.',
    REVIEW_NO_SEND: 'This task can only fill in the form. Leave submission to the user.',
    REVIEW_PENDING: 'A review is still running for this form. Wait for its result.',
    REVIEW_UNAVAILABLE: 'The local review service did not respond. Ask the user to check Dayjob.',
    REVIEW_INVALID: `The review of ${question} returned an invalid result. Ask the user to check the form.`,
    FACT_SCOPE: `The profile does not confirm the country for ${question}. Ask the user to confirm it.`,
    FACT_CONFLICT: `The profile contains conflicting information for ${question}. Ask the user to resolve it.`,
    TARGET_UNKNOWN: 'Dayjob cannot identify the job for this submission. Ask the user to check the posting.',
    FRAME_CHANGED: 'The application page, document or posting changed. Read the current page before continuing.',
    PROFILE_STALE: 'The application profile changed. Read the latest profile before answering again.',
    ALREADY_SENT: 'This application was already sent. Ask the user to check its status.',
    SEND_UNKNOWN: 'A previous submission is unconfirmed. Ask the user whether to send again.',
    REVIEW_INCOMPLETE: `The form reports a missing or invalid answer for ${question}. Ask the user to check it before sending.`,
    REVIEW_CANCELLED: 'The check was interrupted. Read the latest user message and the form before continuing.',
    REVIEW_SEPARATE: `Use a separate action for ${question}. Replace its answer in one edit and send separately.`,
    ATTACHMENT_UNCONFIRMED: `Dayjob could not verify the attachment for ${question}. Ask the user to check it before continuing.`,
  };
  return (messages[code] || 'Dayjob could not verify this action. Ask the user to check the form before continuing.') + ' [' + code + ']';
}
// Keep one digest per tab, never a copy of the tool arguments or answers.
// A read between attempts should not clear the warning.
function rememberFailures() {
  const last = new WeakMap();
  return function explain(error, tab, action, input, data) {
    if (/^(?:REVIEW_\w+|FACT_\w+|FRAME_CHANGED|PROFILE_STALE|ALREADY_SENT|SEND_UNKNOWN|FIELD_EDITED|ATTACHMENT_UNCONFIRMED|TARGET_UNKNOWN)$/.test(error.message)) {
      error.code = error.message;
      const field = data?.fields.find(f => f.ref === input?.ref || f.refs?.includes(input?.ref));
      error.message = explanation(error.code, error.question || field || { label: input?.ref });
    }
    if (!error.code || !tab) return;
    const page = data && [data.document, data.url, data.revision, data.validation,
      data.fields.filter(f => !f.readOnly).map(questionKey).sort(), answers(data)];
    const key = createHash('sha256').update(JSON.stringify([tab.documents, page, action, input, error.code])).digest('hex');
    if (last.get(tab) === key)
      error.message += ' Stop retrying this call and report the repeated error to the user.';
    last.set(tab, key);
    if (error.ends && error.code !== 'SEND_UNKNOWN') error.why = error.message;
  };
}
module.exports = { explanation, rememberFailures };
