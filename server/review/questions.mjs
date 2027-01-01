import { randomUUID } from 'node:crypto';
import { HttpError } from '../http.mjs';
import { sameAnswer } from '../../desktop/review-values.cjs';
import scope from '../../desktop/review-fields.cjs';
import eligibility from '../../desktop/eligibility.cjs';

const refuse = code => {
  throw new HttpError(409, code);
};
const normalize = s =>
  String(s || '')
    .normalize('NFKC')
    .replace(/[\s*:✱]+$/u, '')
    .trim()
    .toLowerCase();
const id = () => randomUUID().slice(0, 12);
const words = {
  firstName: /^(?:first name|given name|名)$/,
  lastName: /^(?:last name|surname|family name|姓)$/,
  fullName: /^(?:full name|姓名)$/,
  preferredName: /^preferred (?:first )?name$/,
  email: /^(?:(?:confirm|re-enter) (?:your )?)?(?:e-?mail(?: address)?|邮箱|电子邮箱)$/,
  phone: /^(?:(?:mobile |cell |contact )?phone(?: number)?|mobile(?: number)?|电话|手机号码?)$/,
  address: /^(?:(?:home |street )?address(?: line ?1)?|街道地址)$/,
  city: /^(?:city|city of residence|城市)$/,
  postalCode: /^(?:zip(?: or postal)?(?: code)?|postal code|邮编)$/,
  state: /^(?:state|province|state\/province)$/,
  country: /^(?:country of residence|home country|居住国)$/,
  linkedin: /^linkedin(?: profile)?(?: url| link)?$/,
  github: /^github(?: profile)?(?: url| link)?$/,
  website: /^(?:(?:personal )?website|portfolio url)$/,
  heardFrom: /^how did you hear about this (?:job|position)\??$/,
  currentCompany: /^current (?:employer|company)$/,
  salary: /^(?:desired|expected|target|minimum|annual) (?:annual |base )?(?:salary|compensation)(?: \(usd\))?$/,
  startDate: /^(?:available start date|start date|earliest start date)$/,
  yearsExperience: /^(?:total )?years (?:of )?experience$/,
  willingToRelocate: /^(?:are you )?willing to relocate\??$/,
  school: /^(?:school|university|college)$/,
  major: /^(?:field of study|major|academic discipline)$/,
  degree: /^(?:highest )?degree$/,
  gpa: /^gpa$/,
};
const privateKey = new Set([
  'email',
  'firstName',
  'lastName',
  'fullName',
  'preferredName',
  'phone',
  'address',
  'postalCode',
  'linkedin',
  'github',
  'website',
  'city',
  'state',
]);
const personOnly =
  /i (?:agree|declare|certify|consent|acknowledge|attest)|terms (?:and|of)|signature|marketing|privacy|disability|veteran|gender|ethnic|citizenship|social security|fair credit|optional disclosure|自愿|同意|声明|承诺|签名|授权书/i;
const personalChoice = /\b(?:agree|consent|acknowledge|certify|attest|terms|marketing|privacy|voluntary|self.identification|disability|veteran|gender|sex|sexual orientation|race|racial|hispanic|latin[ox]|ethnic\w*|optional disclosure)\b|自愿|同意|性别|性取向|种族|退伍|残疾/i;
const secret =
  /password|passcode|password reset|验证码|密码|verification (?:code|link)|信用卡|card number|银行|captcha|one.time (?:password|code)|\botp\b/i;

// A required check alone says nothing about what is being certified.
const personalFact = /\b(?:work permit|visa|citizen\w*|criminal|convict\w*|felony|relatives?|family member|related to|non[ -]?compete|conflict of interest|at least \d+|years old)\b|工作许可|签证|犯罪|亲属|竞业/i;
const agreement = /\b(?:privacy|terms|user agreement|data processing|process(?:ing)?\b.*\b(?:data|information)|(?:answers?|information|details)\b.*\b(?:true|truthful|accurate|correct))\b|隐私|条款|处理.*(?:数据|信息)|(?:信息|回答|资料).*属实/i;
const bareAgreement = /^(?:(?:i )?(?:agree|accept|consent|acknowledge)|同意)[.!。]?$/i;
const signature = /\b(?:signature|initials|date signed|sign here|type (?:your )?(?:full )?name to sign)\b|签名|签署日期|签字/i;
export function requiredAgreement(field) {
  if (!field.required) return false;
  const text = [field.label, field.instruction].filter(Boolean).join(' ');
  if (eligibility.question(text) || personalFact.test(text) || /marketing|newsletter|\bsms\b|talent community|营销|订阅|短信|人才库/i.test(text)) return false;
  if (field.kind === 'text' || field.kind === 'textarea') return signature.test(text);
  return ['check', 'checkbox'].includes(field.kind) && (agreement.test(text) || bareAgreement.test(normalize(text)));
}

function profileValue(key, profile) {
  if (key === 'fullName') return profile.firstName && profile.lastName ? profile.firstName + ' ' + profile.lastName : '';
  if (key === 'currentCompany') {
    const current = (profile.experience || []).filter(x => x.current);
    return current.length === 1 ? current[0].company : '';
  }
  if (['degree', 'school', 'major', 'gpa'].includes(key))
    return profile.education?.length === 1 ? profile.education[0][key] : '';
  return profile[key];
}
const unsafe = text => text.length > 900 || secret.test(text) ||
  /https?:\/\/|[\w.+-]+@[\w.-]+|(?:\d[ -]*){7,}/i.test(text);
function sanitize(value, profile) {
  const s = String(value || '').replace(/\s+/g, ' ').trim();
  if (unsafe(s)) refuse('REVIEW_PRIVATE');
  return redact(s, profile);
}

// Skip an unsafe question before forming a packet, so it cannot prevent
// a different, readable question from getting its own verdict.
export function canAsk(field) {
  return scope.readable(field) && ![field.label, field.section, ...(field.options || []),
    field.instruction?.length <= 600 && field.instruction].some(value => value && unsafe(value));
}
function redact(s, profile) {
  for (const key of privateKey) {
    const personal = String(profile[key] || '').trim();
    if (personal.length < 3) continue;
    s = s.replace(new RegExp(personal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '[private]');
  }
  return s;
}
// Only narrative answers are sent as prose. Contact fields and ordinary
// factual answers still use opaque IDs and a local comparison.
export function narrative(value, profile) {
  const text = String(value ?? '');
  if (text.length > 5000 || secret.test(text)) refuse('REVIEW_PRIVATE');
  return redact(text.replace(/https?:\/\/\S+|[\w.+-]+@[\w.-]+|(?:\d[ -]*){7,}/gi, '[private]'), profile);
}
const openQuestion = /^(?:please )?(?:why\b|describe\b|tell us\b|explain\b|how (?:would|did|do) you\b|what (?:interests|motivates|attracts|excites|makes|draws|are your goals)\b|cover letter|additional (?:information|comments)|为什么|请描述|请介绍|求职信)/i;
const hasValue = field => !['', null, undefined, false].includes(field.value);
const yesNo = s => /^(?:yes|no|是|否)$/i.test(s);
function sameValue(value, target, key) {
  if (typeof target !== 'string' || !target.trim()) return false;
  if (key === 'salary' || key === 'startDate') return sameAnswer(value, target);
  if (key === 'phone') return String(value).replace(/\D/g, '') === target.replace(/\D/g, '');
  if (['github', 'website', 'linkedin'].includes(key)) return String(value).replace(/\/$/, '') === target.replace(/\/$/, '');
  return String(value).trim() === target.trim();
}

export function reviewFields(fields, targets = new Set(), large = fields.length > 100) {
  const available = fields.filter(scope.readable);
  if (!large) return available;
  const edited = available.filter(f => targets.has(f.ref));
  const needed = available.filter(f => !targets.has(f.ref) && (f.required || hasValue(f)));
  return [...edited, ...needed].slice(0, 100);
}

export function questions(data, profile, targets) {
  const evidence = new Map(),
    all = [],
    refs = new Set();
  function fact(key, value, scope = '', window) {
    if (!value) return;
    const identity = scope + ':' + key;
    if (!evidence.has(identity))
      evidence.set(identity, {
        id: id(),
        key,
        ...(scope ? { scope } : {}),
        ...(window?.upcoming ? { upcoming: true, validFrom: window.validFrom, validThrough: window.validThrough } : {}),
        ...(privateKey.has(key) ? { available: true } : { value }),
      });
    return evidence.get(identity);
  }
  for (const f of reviewFields(data.fields, targets)) {
    if (refs.has(f.ref)) refuse('REVIEW_PRIVATE');
    refs.add(f.ref);
    const raw = f.label || '';
    const q = {
      id: id(),
      label: sanitize(raw, profile),
      kind: f.kind,
      required: !!f.required,
      ...(f.section ? { section: sanitize(f.section, profile) } : {}),
      ...(f.instruction && f.instruction.length <= 600 ? { instruction: sanitize(f.instruction, profile) } : {}),
    };
    q.options = (f.options || []).map(option => ({ id: id(), text: sanitize(option, profile) }));
    const info = { f, q, meaning: 'unknown', proof: [], rule: 'unknown', matches: () => false, actual: hasValue(f) };
    const subject = eligibility.question(raw);
    if (requiredAgreement(f)) {
      if (profile.acceptTerms !== false) info.personal = true;
      else info.meaning = 'manual';
    } else if (personalChoice.test(raw) && !subject && !personalFact.test(raw)) {
      // The existing browser consent and scheduled self-identification
      // checks own these choices. Never ask a reviewer to choose for someone.
      info.personal = true;
    } else if (personOnly.test(raw) || f.kind === 'check') {
      info.meaning = 'manual';
    } else if (subject) {
      info.rule = 'sponsorship';
      const region = subject.country || data.country || '';
      if (!region) info.missingScope = true;
      // Match autofill's scope selection. Without a named country only
      // a single applicable confirmation can supply the answer.
      const scope = !profile.blocked && eligibility.scopeFor(raw, profile, region, subject);
      if (scope && data.country && data.country !== scope.country) refuse('FACT_CONFLICT');
      const answer = eligibility.resolve(subject, scope, region, profile.reviewMode);
      info.known = !!answer;
      info.meaning = subject.meaning;
      if (scope) {
        const keys = {
          without: ['authorized', 'now'],
          withoutFuture: ['authorized', 'now', 'future'],
          either: ['now', 'future'],
          indefinite: ['authorized', 'indefinite', 'now', 'future'],
        }[subject.meaning] || [subject.meaning];
        for (const key of keys)
          if (['yes', 'no'].includes(scope[key])) info.proof.push(fact(key, scope[key], scope.country, scope).id);
      }
      // The site may not render its rows until the first click. These
      // options exist only in the packet and never prescribe a DOM row.
      if (answer && !q.options.length && ['choice', 'combo', 'select', 'text', 'textarea'].includes(f.kind))
        q.options = ['Yes', 'No'].map(text => ({ id: id(), text }));
      const rows = f.options?.length ? f.options : q.options.map(option => option.text);
      const index = eligibility.optionIndex(subject.key, answer, rows, scope?.country);
      if (index >= 0) {
        info.answer = q.options[index].id;
        info.matches = v => eligibility.optionValue(v, subject.key, scope?.country) === answer;
      }
    } else if (f.kind === 'file') {
      info.meaning = 'attachment';
      info.rule = 'attachment';
      if (f.verified || f.planned) {
        const item = fact('attachment:' + f.fileKind, f.fileKind);
        info.proof = [item.id];
        info.answer = item.id;
        info.matches = v => v === true;
      }
    } else {
      const name = normalize(raw);
      const key = Object.keys(words).find(k => words[k].test(name));
      const narrativeBox = f.multiline || f.kind === 'textarea' || f.type === 'textarea';
      if (!key && !q.options.length && (narrativeBox || (f.kind === 'text' && openQuestion.test(name)))
          && !/salary|\bpay\b|notice period|compensation|start date|relocat|how many years|referr|how did you hear|薪资|入职|年限/i.test(name)) {
        info.meaning = 'open';
        for (const key of ['yearsExperience', 'salary', 'startDate', 'willingToRelocate', 'degree', 'major']) {
          const value = profileValue(key, profile);
          if (value) fact(key, sanitize(value, profile));
        }
        for (const scope of profile.scopes || [profile.eligibility].filter(Boolean)) {
          if (scope.upcoming) continue;
          for (const key of ['authorized', 'now', 'future', 'indefinite']) fact(key, scope[key], scope.country);
        }
      } else if (key) {
        info.rule = key;
        info.meaning = key;
        const value = profileValue(key, profile);
        if (typeof value === 'string' && value.trim()) {
          info.known = true;
          const item = fact(key, privateKey.has(key) ? value : sanitize(value, profile));
          info.proof = [item.id];
          if (q.options.length) {
            const choices = q.options.filter(o =>
              yesNo(value) ? o.text.toLowerCase() === value.toLowerCase() : sameValue(o.text, value, key)
            );
            if (choices.length === 1) {
              info.answer = choices[0].id;
              info.matches = v => sameValue(v, choices[0].text, key);
            }
          } else {
            info.answer = item.id;
            info.matches = v => sameValue(v, value, key);
          }
        }
      }
    }
    all.push(info);
  }
  return { all, facts: [...evidence.values()] };
}
