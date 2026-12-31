// The desktop and service use the same boundary. Never forward the page
// inventory itself, even when a control has no useful label.
const eligibility = require('./eligibility.cjs');
const { answerKey, sameAnswer } = require('./review-values.cjs');
const { keyFor } = require('./autofill.cjs');
const voluntary = /\b(?:voluntary|self.identification|disability|veteran|gender|sex|sexual orientation|race|racial|hispanic|latin[ox]|ethnic\w*|optional disclosure|pronouns?)\b|自愿|性别|性取向|种族|退伍|残疾/i;
const legal = /\b(?:agree|consent|acknowledge|certify|attest|terms|declar\w*|signature|privacy|legal statement|background check|non.compete|conflict of interest)\b|同意|声明|承诺|签名|授权书/i;
const unknown = /\b(?:visa|citizen\w*|residency|immigration|work permit|work rights|clearance|noncompete|notice period|compensation|salary|wages?|pay range|available to start|referr\w*|previously (?:worked|applied)|eligible|eligibility)\b|签证|工作许可|担保|薪资|国籍|入职|推荐人/i;
function category(field) {
  const label = field.label || '';
  if (['file', 'secret', 'password'].includes(field.kind) || /password|passcode|one.time|verification code|验证码|密码/i.test(label)) return '';
  if (voluntary.test(label) || voluntary.test(field.section || '')) return 'voluntary';
  if (legal.test(label)) return 'legal';
  if (eligibility.question(label)) return 'sponsorship';
  const key = keyFor(field);
  if (key?.startsWith('eeo')) return 'voluntary';
  if (['salary', 'startDate', 'willingToRelocate'].includes(key)) return key;
  if (unknown.test(label)) return 'unknown';
  if (['yearsExperience', 'degree', 'graduation', 'gpa'].includes(key)) return 'local';
  return '';
}
function reviewed(type) {
  return !!type && type !== 'local' && type !== 'voluntary';
}

// A site may rewrite ordinary text. Use this only after the write: the
// value in a pending write's proof must still match the original exactly.
function sameReadback(field, approved, kept, type = category(field)) {
  if (approved === kept) return true;
  if (typeof approved !== 'string' || typeof kept !== 'string' || !kept.trim() || !approved.trim()) return false;
  if (!reviewed(type)) return true;
  if (type === 'sponsorship' || type === 'willingToRelocate') {
    const subject = eligibility.question(field.label);
    const answer = eligibility.optionValue(approved, subject?.key, subject?.country);
    return !!answer && eligibility.optionValue(kept, subject?.key, subject?.country) === answer;
  }
  return sameAnswer(approved, kept);
}

// A send still has to notice a new answer, including a real change to an
// ordinary field. Ignore display formatting without ignoring the value.
function sendValue(field) {
  const value = field.value;
  if (typeof value !== 'string') return value;
  const type = category(field);
  if (type === 'sponsorship' || type === 'willingToRelocate') return value.trim();
  if (reviewed(type)) return answerKey(value);
  const key = keyFor(field);
  if (key === 'phone') return value.replace(/[ ().-]/g, '');
  if (['website', 'linkedin', 'github'].includes(key)) return value.trim().replace(/^https?:\/\//i, '');
  return value.trim().replace(/\s+/g, ' ');
}

// Packet limits apply to a single question. The desktop keeps the full
// inventory for local checks and for identifying a selected option.
function readable(field) {
  return !!field?.ref && !field.overflow && !field.readOnly && !field.disabled &&
    // Autofill describes the same controls as select/combo and checkbox.
    ['choice', 'select', 'combo', 'check', 'checkbox', 'radio', 'text', 'textarea', 'file'].includes(field.kind) &&
    typeof field.label === 'string' && !!field.label.trim() && field.label.length <= 900 &&
    (!field.options || (Array.isArray(field.options) && field.options.length <= 180 &&
      field.options.every(option => typeof option === 'string' && option.length <= 500))) &&
    String(field.value ?? '').length <= 5000;
}
// Keep this comparison identical in the isolated renderer and the guard.
function questionKey(field) {
  const label = String(field.label || '').replace(/\s+/g, ' ').trim();
  const title = label.replace(/\s*[([]?\d+\s*\/\s*\d+\s*(?:characters?)?[)\]]?$/i, '').trim();
  return JSON.stringify([title || label, field.kind]);
}
// Before a write, known rows must still be in order. A closed menu may
// expose no rows at all, even when it already holds an answer.
function sameOptions(a, b) {
  return !a?.length || !b?.length || (a.length === b.length && a.every((row, i) => row === b[i]));
}
function matchesProof(current, proof) {
  return !!current && !current.disabled && !current.readOnly &&
    questionKey(current) === questionKey(proof) && current.value === proof.value &&
    sameOptions(current.options, proof.options);
}
// After a re-render only an exact row match can break a tie between
// questions with the same label and kind. Missing rows are no evidence.
function matchQuestion(fields, ref, key, identify = questionKey, sameRows) {
  const original = fields.find(f => f.ref === ref);
  if (original) return identify(original) === key ? original : undefined;
  const matches = fields.filter(f => identify(f) === key);
  if (matches.length === 1) return matches[0];
  if (matches.length > 1 && sameRows) {
    const exact = matches.filter(sameRows);
    if (exact.length === 1) return exact[0];
  }
}

function pageIdentity(data) {
  const { tab, task, document, url, postingId, pagePosting, operation, batch, scheduled, confirm, country, epoch, revision } = data;
  const actions = data.actions?.map(a => [a.label || a.name, a.form, a.submits, a.implicit]);
  return [tab, task, document, url, postingId, pagePosting, operation, batch, scheduled, confirm, country, epoch, revision, actions];
}

// An optional blank is not an answer. A required blank and an invalid
// answer matter, as do the file receipts and the local hidden verdicts.
function answerRows(data) {
  const rows = [];
  function add(field) {
    const key = [questionKey(field), sendValue(field), !!field.required, !!field.invalid,
      field.proof, field.files, field.verified];
    rows.push({ key: JSON.stringify(key), label: field.label || field.ref });
  }
  for (const field of data.fields) {
    if (field.readOnly || field.disabled) continue;
    if (field.required || field.invalid || ![null, undefined, '', false].includes(field.value)) add(field);
  }
  for (const field of data.hidden || []) add({ ...field, kind: 'hidden' });
  if (data.nativeValidation) add({ label: 'Required field', kind: 'validation' });
  return rows;
}

const answers = data => answerRows(data).map(row => row.key).sort();

function changedAnswers(before, now) {
  const counts = new Map();
  const previous = answerRows(before), current = answerRows(now);
  for (const { key } of previous) counts.set(key, (counts.get(key) || 0) + 1);
  for (const { key } of current) counts.set(key, (counts.get(key) || 0) - 1);
  return [...new Set([...previous, ...current].filter(row => counts.get(row.key)).map(row => row.label))];
}

module.exports = { category, reviewed, sameReadback, readable, questionKey, sameOptions, matchesProof, matchQuestion, pageIdentity, answers, changedAnswers };
