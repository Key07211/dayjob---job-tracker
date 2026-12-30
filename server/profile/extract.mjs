import { z } from 'zod';

const answer = z.enum(['yes', 'no', '', 'declined', 'notApplicable']);
const day = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/)
  .refine(date => {
    const at = Date.parse(date);
    return Number.isFinite(at) && new Date(at).toISOString().slice(0, 10) === date;
  });
export const eligibilitySchema = z
  .object({
    country: z.string().regex(/^(?:[A-Z]{2})?$/),
    authorized: answer,
    now: answer,
    future: answer,
    indefinite: answer,
    validFrom: day.optional(),
    validThrough: day.optional(),
  })
  .strict()
  .refine(x => !x.validFrom || !x.validThrough || x.validThrough >= x.validFrom);
export const blankFacts = () => ({ country: '', authorized: '', now: '', future: '', indefinite: '' });
export const qualification = text =>
  /sponsor|visa|permit|work auth|authori[sz]ation|eligible|authori[sz]ed to work|right to work|legally work|no longer.*work|cannot work|can['’]t work|担保|工签|签证|许可|合法工作|不能.{0,16}工作|无权.{0,14}工作|不能.{0,16}就业|工作资格|到期|过期/i.test(
    text
  );
export const topic = text =>
  qualification(text) ||
  /sponsor|visa|work permit|work auth|eligib|authorized to work|right to work|salary|compensation|signed|citizen|担保|工签|签证|工作许可|合法工作|薪资|薪酬|国籍/i.test(
    text
  );
export const sensitive = text =>
  /@|https?:|password|passwd|passcode|one.time|verification code|验证码|密码|身份证|social security|(?:\d[- ]*){7}/i.test(text);
const scopes = [
  ['US', /\b(?:usa?|united states)\b|美国/i],
  ['CA', /\bcanada\b|加拿大/i],
  ['GB', /\b(?:uk|united kingdom)\b|英国/i],
  ['AU', /\baustralia\b|澳大利亚|澳洲/i],
  ['DE', /\bgermany\b|德国/i],
  ['CN', /\bchina\b|中国/i],
  ['IN', /\bindia\b|印度/i],
];

// Local drafts are never authoritative, even when a sentence seems obvious.
export function suggest(text) {
  const value = blankFacts();
  const countries = scopes.filter(([, rx]) => rx.test(text));
  if (countries.length === 1) value.country = countries[0][0];
  if (countries.length > 1) return value;
  const seen = new Map();
  const take = (key, result) => {
    if (seen.has(key) && seen.get(key) !== result) result = '';
    seen.set(key, result);
    value[key] = result;
  };
  for (const clause of text
    .toLowerCase()
    .replace(/u\.s\./g, 'us')
    .split(/[，。；,;.!\n]|但|\bbut\b/)) {
    const uncertain = /不确定|不清楚|可能|也许|不知道|maybe|might|not sure|unknown|uncertain|unless|\bif\b/.test(clause);
    const future = /未来|以后|将来|future|later/.test(clause);
    const current = /目前|现在|当前|today|now|currently/.test(clause);
    const no = /(?:无|不|没)(?:需|要|用|能|有|具备)|\b(?:not|no|never|without)\b|n['’]t/.test(clause);
    const positive = /有工作许可|可以合法工作|获准工作|authorized to work|have (?:a )?work permit/.test(clause);
    if (positive || /工作许可|work permit/.test(clause)) {
      take(
        'authorized',
        uncertain || future
          ? ''
          : /无工作许可|没(?:有)?工作许可|not authorized|no work permit/.test(clause)
            ? 'no'
            : positive
              ? 'yes'
              : ''
      );
    }
    if (/担保|sponsor|工签支持/.test(clause)) {
      const outcome = uncertain ? '' : no ? 'no' : /需要|require|need/.test(clause) ? 'yes' : '';
      if (current || (positive && /without/.test(clause))) take('now', outcome);
      if (future) take('future', outcome);
    }
  }
  return value;
}
export function describeFacts(facts) {
  const word = value =>
    ({ yes: 'yes', no: 'no', declined: 'not disclosed', notApplicable: 'not applicable' })[value] || 'unconfirmed';
  return [
    facts.country || 'Country unconfirmed',
    'work authorization ' + word(facts.authorized),
    'sponsorship now ' + word(facts.now),
    'future sponsorship ' + word(facts.future),
    'indefinite authorization ' + word(facts.indefinite),
    facts.validFrom,
    facts.validThrough,
  ]
    .filter(Boolean)
    .join(' · ');
}
