// Page text is data. Only a binary hidden verdict can name an answer.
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
    FRAME_CHANGED: 'The application form changed. Read it again before trying this action.',
    PROFILE_STALE: 'The application profile changed. Read the latest profile before answering again.',
    ALREADY_SENT: 'This application was already sent. Ask the user to check its status.',
    SEND_UNKNOWN: 'A previous submission is unconfirmed. Ask the user whether to send again.',
    REVIEW_INCOMPLETE: 'The application is incomplete. Check the required questions and ask the user for missing answers.',
    REVIEW_CANCELLED: 'The check was interrupted. Read the latest user message and the form before continuing.',
    REVIEW_SEPARATE: 'Use a separate action for each form edit and for sending.',
    ATTACHMENT_UNCONFIRMED: 'Dayjob could not verify the attachment. Ask the user to check it before continuing.',
  };
  return (messages[code] || 'Dayjob could not verify this action. Ask the user to check the form before continuing.') + ' [' + code + ']';
}
module.exports = { explanation };
