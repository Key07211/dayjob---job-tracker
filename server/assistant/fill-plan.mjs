import { z } from 'zod';

// 跑腿: the main model plans and decides, a cheaper helper model fills in, and Dayjob's code checks. This file holds
// what needs no model and no browser, so that it can be tested on its own:
// - the shape of a fill plan: what the main model hands the helper (helper.mjs), and the helper's whole memory;
// - the comparison of a plan with what the form holds afterwards (Dayjob reads the form itself, see the read-back
//   "values" in desktop/browser.cjs);
// - the ranking of a long list's options against a wanted value, which only ever proposes: Dayjob itself chooses
//   an option on an exact match after tidying, or by the rules the browser has (desktop/page-pick.cjs), never the
//   closest one by itself.

// ---------- tidying ----------
// What two answers come down to before they are compared: no case, no accents, no punctuation (an apostrophe goes
// without a trace: "Bachelor's" is "bachelors"), single spaces. Chinese, Japanese and Korean text is kept as it is.
export function tidy(text) {
  return String(text ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/['’‘`´]/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}
const compact = text => tidy(text).replace(/ /g, '');
const WIDE = /[⺀-鿿가-힯豈-﫿]/;
// A word as it is compared: a plural or possessive s is no difference ("bachelors" and "bachelor").
const stem = word => (word.length > 3 && word.endsWith('s') && !word.endsWith('ss') ? word.slice(0, -1) : word);
const SMALL = new Set(['of', 'the', 'and', 'a', 'an', 'in', 'for', 'to', 'de', 'la', 'et']);
const wordsOf = text => tidy(text).split(' ').filter(Boolean);
// The first letters of a name's words, the small words left out: "Bachelor of Science" is "bs".
const initials = text => wordsOf(text).filter(word => !SMALL.has(word)).map(word => word[0]).join('');

// Names that mean the same: what a form lists and what people write. Each group's first entry is its name.
const SAME = [
  ['united states', 'us', 'usa', 'united states of america', 'america', 'u s a'],
  ['united kingdom', 'uk', 'great britain', 'britain', 'gb'],
  ['united arab emirates', 'uae'],
  ['korea republic of', 'south korea', 'republic of korea', 'korea south'],
  ['korea democratic peoples republic of', 'north korea', 'korea north'],
  ['china', 'prc', 'peoples republic of china', 'mainland china', 'china mainland', '中国', '中国大陆'],
  ['doctorate', 'phd', 'ph d', 'doctor of philosophy', 'doctoral degree', '博士'],
  ['high school', 'high school diploma', 'secondary school', 'ged', '高中'],
  ['not applicable', 'n a', 'na', 'none of the above', 'does not apply'],
  ['i do not wish to answer', 'prefer not to say', 'prefer not to answer', 'decline to answer', 'decline to self identify', 'i dont wish to answer', 'i choose not to disclose',
    'choose not to disclose', 'i prefer not to answer', 'i decline to self identify', 'decline to state'],
];
const group = new Map(SAME.flatMap(names => names.map(name => [name, names[0]])));
const canonical = text => group.get(tidy(text)) || null;

// ---------- the closest options ----------
// How close an option reads to the wanted value, 0 when not at all. Tiers, best first: the same after tidying; the
// same name in other words (SAME); the wanted value is the option's initials ("B.S."); the option starts with it
// ("United States" for "United"), the less it adds the better; the wanted value starts with the option ("Yes" for
// "Yes, I am authorized"); then how many words (or, in Chinese, pairs of characters) they share.
export function closeness(option, wanted) {
  const have = tidy(option);
  const want = tidy(wanted);
  if (!have || !want) return 0;
  if (have === want) return 1000;
  if (compact(option) === compact(wanted)) return 990;
  const same = canonical(wanted);
  if (same && same === canonical(option)) return 950;
  const short = want.replace(/ /g, '');
  if (short.length >= 2 && !WIDE.test(short) && initials(option) === short) return 900;
  if (have.startsWith(`${want} `) || (WIDE.test(want) && have.startsWith(want))) return 800 - Math.min(150, have.length - want.length);
  if (want.startsWith(`${have} `) || (WIDE.test(have) && want.startsWith(have))) return 600 + Math.min(100, have.length);
  // Shared words, as a share of the wanted value's words (and a little of the option's).
  const mine = new Set(wordsOf(wanted).map(stem));
  const theirs = new Set(wordsOf(option).map(stem));
  let shared = 0;
  for (const word of mine) if (theirs.has(word)) shared += 1;
  // A word of the wanted value that begins an option's word counts for less ("bachelor" in "bachelors").
  let begun = 0;
  for (const word of mine) if (!theirs.has(word) && word.length >= 3 && [...theirs].some(other => other.startsWith(word) || word.startsWith(other))) begun += 1;
  let score = mine.size ? (400 * (shared + begun / 2)) / mine.size - (theirs.size ? (60 * (theirs.size - shared)) / theirs.size : 0) : 0;
  if (WIDE.test(want) && WIDE.test(have)) {
    const pairs = text => { const chars = [...text.replace(/ /g, '')]; return new Set(chars.length < 2 ? chars : chars.slice(1).map((char, index) => chars[index] + char)); };
    const a = pairs(want);
    const b = pairs(have);
    let common = 0;
    for (const pair of a) if (b.has(pair)) common += 1;
    score = Math.max(score, (400 * common) / Math.max(a.size, b.size));
  }
  // The wanted words inside the option, not at its start ("States" in "United States").
  if (score <= 0 && want.length >= 3 && ` ${have} `.includes(` ${want} `)) score = 300;
  return Math.max(0, Math.round(score));
}

// The options nearest the wanted value, best first (ties keep the list's order), at most `limit`, none that do not
// come near it at all. -> [{ option, score }]
export function rankOptions(options, wanted, { limit = 5 } = {}) {
  return (options || []).map((option, index) => ({ option: String(option ?? ''), index, score: closeness(option, wanted) }))
    .filter(item => item.score > 0).sort((a, b) => b.score - a.score || a.index - b.index).slice(0, limit).map(({ option, score }) => ({ option, score }));
}
export const closest = (options, wanted, limit = 5) => rankOptions(options, wanted, { limit }).map(item => item.option);
// The option that is the wanted value after tidying, or null: the only one Dayjob would choose by itself.
export function exactOption(options, wanted) {
  const want = tidy(wanted);
  if (!want) return null;
  return (options || []).find(option => tidy(option) === want) ?? null;
}

// ---------- the plan ----------
export const PLAN_FIELDS_MAX = 60;
const ref = z.string().regex(/^e\d{1,7}$/);
// A plan for the page on show. fields: what each field gets, by its label as the form shows it and, when the
// reading gave one, its ref: value for a text box or a dropdown (the option as it is listed), checked for a checkbox
// or radio button (on the ref of the option itself). resume / transcript: the files that go in, through the upload
// tools (the files never pass through a model). next: the button that goes on to the form's next page, never one
// that sends.
export const planShape = {
  fields: z.array(z.strictObject({
    label: z.string().min(1).max(200).describe('The field\'s label as the form shows it (for a radio button or checkbox: the option\'s own words).'),
    ref: ref.optional().describe('Its ref from your latest browser_read, when it has one.'),
    value: z.string().max(5000).optional().describe('The text to type, or the option to choose exactly as the list reads.'),
    checked: z.boolean().optional().describe('For a checkbox or radio button: true ticks it, false clears a checkbox.'),
  })).max(PLAN_FIELDS_MAX).optional(),
  resume: z.boolean().optional().describe('true: attach the resume (the one matched to the posting).'),
  resumeId: z.string().min(1).max(200).optional().describe('Attach this resume instead (an id from list_resumes).'),
  transcript: z.boolean().optional().describe('true: attach a transcript to the field that asks for one.'),
  transcriptIds: z.array(z.string().min(1).max(200)).min(1).max(4).optional(),
  next: z.strictObject({ ref: ref.optional(), text: z.string().min(1).max(200).optional() }).optional()
    .describe('The button that goes on to the next page of the form (by ref, or by its words), clicked by Dayjob once everything matches. Never the button that sends.'),
};
// What a plan must hold besides its shape. Returns the problem in a sentence, or null.
export function planProblem(plan) {
  const fields = plan.fields || [];
  const files = plan.resume || plan.resumeId || plan.transcript || plan.transcriptIds;
  if (!fields.length && !files) return 'The plan has nothing to fill in: give fields, or the files that go in.';
  for (const [index, field] of fields.entries()) {
    if (field.value === undefined && field.checked === undefined) return `Field ${index + 1} (“${field.label}”) has neither a value nor checked.`;
  }
  if (plan.next && !plan.next.ref && !plan.next.text) return 'next needs the button\'s ref or its words (text).';
  return null;
}
const wantsResume = plan => Boolean(plan.resume || plan.resumeId);
const wantsTranscript = plan => Boolean(plan.transcript || plan.transcriptIds?.length);

// ---------- loose text ----------
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
// A date in any of the shapes forms take, as the (month, day) pairs it can mean and its year: "2027-01-05" means
// one pair, "01/05/2027" two (the 1st of May or the 5th of January) unless one number is over 12. null: no date.
function dateOf(text) {
  const words = tidy(text).split(' ').filter(Boolean);
  if (words.length !== 3) return null;
  let year = null;
  let named = null;
  const numbers = [];
  for (const [index, word] of words.entries()) {
    if (/^\d{4}$/.test(word) && year === null) { year = Number(word); if (index === 0) named = named ?? 'iso'; continue; }
    if (/^\d{1,2}$/.test(word)) { numbers.push(Number(word)); continue; }
    const month = MONTHS.findIndex(name => word.startsWith(name));
    if (month < 0 || (named !== null && named !== 'iso')) return null;
    named = month + 1;
  }
  if (year === null) return null;
  if (typeof named === 'number') return numbers.length === 1 ? { year, pairs: [`${named}-${numbers[0]}`] } : null;
  if (numbers.length !== 2) return null;
  const [a, b] = numbers;
  if (named === 'iso') return { year, pairs: [`${a}-${b}`] };
  return { year, pairs: a > 12 ? [`${b}-${a}`] : b > 12 ? [`${a}-${b}`] : [`${a}-${b}`, `${b}-${a}`] };
}
const digitsOf = text => String(text ?? '').replace(/\D/g, '');
const phoneLike = text => /^[\d\s()+.\-/x]+$/i.test(String(text ?? '').trim()) && digitsOf(text).length >= 7;
const addressOf = text => String(text ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/+$/, '');
// Whether a text box holds what was planned, where sites reformat what is typed: case and spaces, "80,000" and
// "80000", a phone number's brackets, dashes and country code, a date's shape, a link with or without https://www.
export function sameText(planned, actual) {
  if (tidy(planned) === tidy(actual) || compact(planned) === compact(actual)) return true;
  if (!String(actual ?? '').trim()) return false;
  const one = dateOf(planned);
  const two = dateOf(actual);
  if (one && two) {
    if (one.year !== two.year) return false;
    // Both written in the shape that reads two ways (01/05 and 05/01): the same only when the same way round.
    if (one.pairs.length === 2 && two.pairs.length === 2) return one.pairs[0] === two.pairs[0];
    return one.pairs.some(pair => two.pairs.includes(pair));
  }
  if (phoneLike(planned) && phoneLike(actual)) {
    const [a, b] = [digitsOf(planned), digitsOf(actual)].sort((x, y) => x.length - y.length);
    return a === b || (b.endsWith(a) && b.length - a.length <= 3);
  }
  return /[./]/.test(String(planned)) && addressOf(planned) === addressOf(actual);
}
export const sameChoice = (planned, actual) => Boolean(tidy(planned)) && tidy(planned) === tidy(actual);
const YES = /^(yes|true|on|checked|是|勾选|y)$/i;

// ---------- the comparison ----------
// values: what Dayjob read back from the page ({ fields: [{ ref, label, kind, value?, checked?, required?, group?,
// files? }], shown: { name: true | false } }), kind being text | choice | check | radio | file | secret.
// uploads: { resume: [file names], transcript: [file names] }, the files that went in (or would), to be seen on the
// page. Returns { total, matched, differ: [{ label, ref?, planned, actual, why }], requiredEmpty: [{ label, ref }],
// uploads: [{ what, names, why }] }.
export function compare(plan, values, { uploads = {} } = {}) {
  const fields = values?.fields || [];
  const byRef = new Map(fields.map(field => [field.ref, field]));
  const used = new Set();
  const differ = [];
  let matched = 0;
  const label = text => tidy(text).replace(/ (required|optional)$/, '');
  const findField = item => {
    const there = item.ref ? byRef.get(item.ref) : null;
    // The ref of the plan, unless the page now has it on another field than the one the label names.
    if (there && (label(there.label) === label(item.label) || !fields.some(field => label(field.label) === label(item.label)))) return there;
    const want = label(item.label);
    return fields.find(field => !used.has(field.ref) && label(field.label) === want && field.kind !== 'radio')
      || fields.find(field => !used.has(field.ref) && label(field.label) === want) || null;
  };
  for (const item of plan.fields || []) {
    const field = findField(item);
    // A question answered by one of its radio buttons (or checkboxes): the label names the question, value the option.
    const options = !field && item.value !== undefined ? fields.filter(one => (one.kind === 'radio' || one.kind === 'check') && one.group && label(one.group) === label(item.label)) : [];
    if (!field && options.length) {
      options.forEach(one => used.add(one.ref));
      const ticked = options.filter(one => one.checked).map(one => one.label);
      if (ticked.length === 1 && sameChoice(item.value, ticked[0])) matched += 1;
      else differ.push({ label: item.label, planned: item.value, actual: ticked.join(', ') || null, why: ticked.length ? 'another option is chosen' : 'nothing is chosen' });
      continue;
    }
    if (!field) { differ.push({ label: item.label, ...(item.ref ? { ref: item.ref } : {}), planned: item.value ?? (item.checked ? 'checked' : 'not checked'), actual: null, why: 'not on the page' }); continue; }
    used.add(field.ref);
    const at = { label: item.label, ref: field.ref };
    if (field.kind === 'secret') { differ.push({ ...at, planned: '(not shown)', actual: null, why: 'a password, card or code field, which only the user fills in' }); continue; }
    if (field.kind === 'check' || field.kind === 'radio') {
      const want = item.checked ?? (item.value === undefined ? true : YES.test(String(item.value).trim()) || sameChoice(item.value, field.label));
      if (Boolean(field.checked) === want) matched += 1;
      else differ.push({ ...at, planned: want ? 'checked' : 'not checked', actual: field.checked ? 'checked' : 'not checked', why: 'not as planned' });
      continue;
    }
    if (field.kind === 'file') { differ.push({ ...at, planned: item.value ?? null, actual: null, why: 'a file field: files go in with resume or transcript' }); continue; }
    const actual = field.value ?? '';
    const planned = item.value ?? '';
    const fits = field.kind === 'choice' ? (planned ? sameChoice(planned, actual) : !actual) : planned ? sameText(planned, actual) : !String(actual).trim();
    if (field.invalid) differ.push({ ...at, planned, actual: actual || null, why: 'the site marked the answer invalid' });
    else if (fits && !field.overflow) matched += 1;
    else differ.push({ ...at, planned, actual: actual || null, why: !String(actual).trim() ? 'empty' : field.kind === 'choice' ? 'another option is chosen' : 'holds something else' });
  }
  // A required field the plan says nothing of, still empty.
  const covered = new Set([...used]);
  const radioGroups = new Map();
  const selected = new Set();
  for (const field of fields) {
    if (field.radioGroup && field.checked) selected.add(field.radioGroup.id);
    if (field.kind === 'radio' && field.group) radioGroups.set(field.group, [...(radioGroups.get(field.group) || []), field]);
  }
  const requiredEmpty = [];
  const pendingGroups = new Set();
  for (const field of fields) {
    if (covered.has(field.ref) || field.kind === 'file') continue;
    if (field.invalid) {
      requiredEmpty.push({ label: field.label || field.ref, ref: field.ref, invalid: true });
      continue;
    }
    if (!field.required) continue;
    // A required radio applies to its named group, even if several
    // questions have the same wording or all their choices are Yes/No.
    if (field.kind === 'radio' && field.radioGroup) {
      const { id, label } = field.radioGroup;
      if (!selected.has(id) && !pendingGroups.has(id)) {
        pendingGroups.add(id);
        requiredEmpty.push({ ref: field.ref, label });
      }
      continue;
    }
    // Keep the page's live required flags. Report one outstanding
    // multi-select question once, never merge separate consent boxes.
    if (field.kind === 'check' && field.multiple) {
      const { id, label } = field.multiple;
      if (!field.checked && !pendingGroups.has(id)) {
        pendingGroups.add(id);
        requiredEmpty.push({ ref: field.ref, label });
      }
      continue;
    }
    if (field.kind === 'radio' && field.group) {
      const all = radioGroups.get(field.group) || [];
      if (all.some(one => covered.has(one.ref) || one.checked)) continue;
      if (requiredEmpty.some(item => item.label === field.group)) continue;
      requiredEmpty.push({ label: field.group, ref: field.ref });
      continue;
    }
    const empty = field.kind === 'check' ? !field.checked : field.kind === 'secret' ? !field.filled : !String(field.value ?? '').trim();
    if (empty) requiredEmpty.push({ label: field.label || field.group || field.ref, ref: field.ref });
  }
  // The files: the page must show the name of the one that went in.
  const files = [];
  const seen = names => names?.some(name => values?.shown?.[name] === true);
  for (const [what, wanted] of [['resume', wantsResume(plan)], ['transcript', wantsTranscript(plan)]]) {
    if (!wanted) continue;
    const names = uploads[what] || [];
    if (!names.length) files.push({ what, names: [], why: 'no file went in' });
    else if (!seen(names)) files.push({ what, names, why: 'the page does not show the file\'s name' });
  }
  const wanted = [wantsResume(plan), wantsTranscript(plan)].filter(Boolean).length;
  const total = (plan.fields || []).length + wanted;
  return { total, matched: matched + wanted - files.length, differ, requiredEmpty, uploads: files };
}

// The check as the main model reads it: one line when all is as planned, else only what is not.
export function checkResult(outcome) {
  const clean = !outcome.differ.length && !outcome.requiredEmpty.length && !outcome.uploads.length;
  if (clean) return { check: outcome.total === 1 ? 'the 1 planned item matches' : `all ${outcome.total} match` };
  // The plan and the page stay local. A mismatch should not make the
  // assistant pay for (or rewrite) a pair of multi-paragraph essays.
  const preview = text => typeof text !== 'string' || text.length <= 280 ? text
    : `${text.slice(0, 160)}… [${text.length} characters] …${text.slice(-70)}`;
  return { check: `${outcome.matched} of ${outcome.total} match`,
    ...(outcome.differ.length ? { differ: outcome.differ.map(item => ({ label: item.label, ...(item.ref ? { ref: item.ref } : {}), planned: preview(item.planned), actual: preview(item.actual), why: item.why })) } : {}),
    ...(outcome.requiredEmpty.length ? { requiredEmpty: outcome.requiredEmpty } : {}),
    ...(outcome.uploads.length ? { uploads: outcome.uploads } : {}) };
}
export const allMatch = outcome => !outcome.differ.length && !outcome.requiredEmpty.length && !outcome.uploads.length;
