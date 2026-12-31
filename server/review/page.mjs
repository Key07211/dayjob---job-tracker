import { createHash } from 'node:crypto';
import { HttpError } from '../http.mjs';
import { questions, reviewFields, canAsk } from './questions.mjs';
import scope from '../../desktop/review-fields.cjs';
import fill from '../../desktop/autofill.cjs';
import eligibility from '../../desktop/eligibility.cjs';

const hash = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const present = v => v !== undefined && v !== null && v !== '' && v !== false;
const refuse = (code, field, result) => {
  throw new HttpError(409, code, { label: field?.label, key: result?.key,
    expected: eligibility.optionValue(result?.expected, result?.key) });
};
const same = (a, b) => typeof a === 'string' && typeof b === 'string'
  ? a.replace(/\r\n?/g, '\n').trim() === b.replace(/\r\n?/g, '\n').trim() : a === b;

function hiddenVerdicts(data, profile) {
  if (data.operation !== 'send' || !data.hidden?.length || profile.reviewMode === 'basic') return;
  const visible = data.fields.map(f => eligibility.question(eligibility.eligibilityLabel(f.label))).filter(Boolean);
  for (const { label, value } of data.hidden) {
    const raw = eligibility.eligibilityLabel(label);
    if (!raw || !['yes', 'no'].includes(value)) continue;
    const subject = eligibility.question(raw);
    if (visible.some(q => q.meaning === subject.meaning &&
        (!q.country || !subject.country || q.country === subject.country))) continue;
    const answer = eligibility.answer({ label: raw }, { ...profile, jobCountry: data.country });
    if (answer !== value)
      throw new HttpError(409, answer ? 'REVIEW_MISMATCH' : 'FACT_MISSING', { label, hidden: value });
  }
}

// Only the sanitized important questions cross the service boundary.
// Stable cache keys do not contain generated evidence or question IDs.
export function createPageChecks({ reviewer, channel, remaining, verdict, ledger }) {
  const cache = new Map(), failures = new Map();
  const pageKey = (data, profile) => hash([data.tab, data.document, data.url, data.postingId, profile.epoch, profile.revision]);
  async function consult(data, profile, important, phase, signal) {
    const key = hash([phase, data.recheck, channel(), data.tab, data.document, data.url, data.postingId, data.country,
      profile.epoch, profile.revision, profile.scopes, important.map(f =>
        [f.label, f.options, f.kind, f.required, f.section, f.instruction, phase === 'after' ? f.value : undefined])]);
    const prior = cache.get(key);
    if (prior) return prior;
    async function ask() {
      const { all, facts } = questions({ ...data, fields: important }, profile);
      const packet = { country: data.country || '', facts, questions: all.map(({ q, f, matches, actual }) => {
        if (phase === 'before') return q;
        const index = f.options?.indexOf(f.value) ?? -1;
        return { ...q, actual: { present: actual, invalid: !!f.invalid,
          ...(q.options.length ? (index < 0 ? {} : { option: q.options[index].id }) : { matches: actual && matches(f.value) }) } };
      }) };
      const response = await reviewer.ask(phase, packet, { task: data.task, remaining: remaining(data), signal });
      const result = verdict.safeParse(response);
      if (!result.success || result.data.fields.length !== all.length ||
          !all.every(item => result.data.fields.some(row => row.id === item.q.id))) refuse('REVIEW_INVALID');
      return all.map(item => {
        const row = result.data.fields.find(r => r.id === item.q.id);
        if (row.status === 'CONFLICT') return 'REVIEW_MISMATCH';
        if (row.status !== 'SUPPORTED') return 'FACT_MISSING';
        if (!item.answer && !row.evidence.length &&
            (!row.answer || item.q.options.some(option => option.id === row.answer))) return '';
        if (item.answer && (row.answer !== item.answer || row.meaning !== item.meaning ||
            row.evidence.length !== item.proof.length || !item.proof.every(id => row.evidence.includes(id))))
          return 'REVIEW_MISMATCH';
        return item.answer ? '' : 'FACT_MISSING';
      });
    }
    const work = ask().then(codes => ({ codes })).catch(error => {
      if (signal?.aborted) refuse('REVIEW_CANCELLED');
      return { failure: /^REVIEW_[A-Z_]+$/.test(error.message) ? error.message : 'REVIEW_UNAVAILABLE' };
    });
    cache.set(key, work);
    if (cache.size > 200) cache.delete(cache.keys().next().value);
    try { return await work; } catch (error) { cache.delete(key); throw error; }
  }
  async function check({ data, profile, targets, after, pre, signal, local }) {
    const { reviewMode: mode } = profile;
    hiddenVerdicts(data, profile);
    const page = pageKey(data, profile);
    const unattended = data.batch || data.scheduled;
    const basic = { ...profile, jobCountry: data.country, reviewEnabled: false, reviewMode: 'basic', blocked: false };
    const candidates = [];
    let notKept;
    for (const field of data.fields) {
      const { ref, value, required } = field;
      const targeted = targets.has(ref);
      const type = scope.category(field);
      // In a batch the browser already runs factGate on writes and factCheck
      // before sending. Only work authorization and sponsorship need an
      // additional local check. Still consult a working reviewer as usual.
      const browserOnly = data.batch && type !== 'sponsorship';
      if (after && targeted && !same(value, targets.get(ref))) {
        if (!browserOnly) refuse('REVIEW_NOT_KEPT', field);
        notKept ??= field;
      }
      if (field.readOnly || field.disabled) continue;
      if (type && type !== 'local' && type !== 'voluntary' && canAsk(field)) candidates.push(field);
      if (!type || browserOnly) continue;
      const proposed = targeted && !after ? targets.get(ref) : value;
      // A reviewed future exemption needs confirmed scoped evidence even on local fallback.
      const scoped = mode !== 'basic' && type === 'sponsorship' && eligibility.question(field.label)?.meaning === 'withoutFuture';
      const result = fill.factVerdict(field, proposed, scoped ? { ...profile, jobCountry: data.country } : basic);
      if (targeted && type === 'sponsorship' && result?.missing && present(proposed) &&
          profile.scopes?.some(x => x.upcoming)) refuse('FACT_MISSING', field);
      const binary = ['sponsorship', 'willingToRelocate'].includes(type);
      const readable = !binary || !!eligibility.optionValue(proposed, result?.key);
      if (targeted && type !== 'local' && type !== 'voluntary' && present(proposed) && readable && result && !result.missing && !result.ok) {
        if (mode !== 'basic') ledger.incident(type, 'REVIEW_MISMATCH');
        refuse('REVIEW_MISMATCH', field, result);
      }
      if (unattended && (targeted || !targets.size) && type !== 'legal' && (required || targeted || present(proposed)) &&
          (!result || result.missing || (present(proposed) && !result.ok))) refuse('FACT_MISSING', field);
    }

    const important = reviewFields(candidates, targets, data.fields.length > 100);
    const unreadable = targets.size > 100 || (targets.size
      ? data.fields.some(f => targets.has(f.ref) && !canAsk(f))
      : !data.fields.some(canAsk));
    let failure = data.nativeValidation ? 'REVIEW_NATIVE_VALIDATION'
      : unreadable ? 'REVIEW_UNREADABLE' : pre?.failure || failures.get(page);
    let codes;
    if (!local && mode !== 'basic' && !failure && important.length && (!after || mode === 'independent')) {
      const review = await consult(data, profile, important, after ? 'after' : 'before', signal);
      codes = review.codes;
      failure = review.failure;
      if (failure) {
        failures.set(page, failure);
        if (failures.size > 200) failures.delete(failures.keys().next().value);
      }
    }
    // A failed consultation contributes no verdict, including at readback.
    if (mode === 'basic' || local || failure) return { local: true, failure, ready: true, issues: [], deferred: [], warnings: [] };
    if (notKept) refuse('REVIEW_NOT_KEPT', notKept);
    for (const field of data.fields) {
      if (after && targets.size && !targets.has(field.ref)) continue;
      if (field.kind === 'file' && present(field.value) && !(field.verified || field.planned))
        refuse('ATTACHMENT_UNCONFIRMED', field);
    }
    // Smart carries the blind verdict through readback. Independent replaces
    // it with a verdict about the answers actually kept by the page.
    const issues = codes ? [] : pre?.issues || [];
    for (const [index, code] of (codes || []).entries()) {
      const field = important[index];
      if (!code) continue;
      if (data.batch && targets.has(field.ref) && code === 'FACT_MISSING') refuse(code, field);
      issues.push({ ref: field.ref, label: field.label, code, required: !!field.required || present(field.value), defer: true });
    }
    return { issues, ready: !data.validation, warnings: issues.map(i => i.label), deferred: issues.map(i => i.ref) };
  }
  return { check, clear() { cache.clear(); failures.clear(); } };
}
