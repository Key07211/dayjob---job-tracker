// The desktop and service use the same boundary. Never forward the page
// inventory itself, even when a control has no useful label.
const eligibility = require('./eligibility.cjs');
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
// Packet limits apply to a single question. The desktop keeps the full
// inventory for local checks and for identifying a selected option.
function readable(field) {
  return !!field?.ref && !field.overflow && !field.readOnly && !field.disabled &&
    ['choice', 'check', 'radio', 'text', 'textarea', 'file'].includes(field.kind) &&
    typeof field.label === 'string' && !!field.label.trim() && field.label.length <= 900 &&
    (!field.options || (Array.isArray(field.options) && field.options.length <= 180 &&
      field.options.every(option => typeof option === 'string' && option.length <= 500))) &&
    String(field.value ?? '').length <= 5000;
}
// Keep this comparison identical in the isolated renderer and the guard.
function questionKey(field) {
  const label = String(field.label || '').replace(/\s+/g, ' ').trim();
  const title = ['text', 'textarea'].includes(field.kind)
    ? label.replace(/\s*[([]?\d+\s*\/\s*\d+\s*(?:characters?)?[)\]]?$/i, '').trim() : label;
  return JSON.stringify([title || label, field.kind, field.options || []]);
}
function matchesProof(current, proof) {
  return !!current && !current.disabled && !current.readOnly &&
    questionKey(current) === questionKey(proof) && current.value === proof.value;
}
module.exports = { category, readable, questionKey, matchesProof };
