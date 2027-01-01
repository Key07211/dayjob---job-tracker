import { createHash } from 'node:crypto';
import { HttpError } from '../http.mjs';
import { questions, reviewFields, canAsk, requiredAgreement } from './questions.mjs';
import scope from '../../desktop/review-fields.cjs';
import fill from '../../desktop/autofill.cjs';
import eligibility from '../../desktop/eligibility.cjs';

const hash = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const present = v => v !== undefined && v !== null && v !== '' && v !== false;
const refuse = (code, field, result) => {
  throw new HttpError(409, code, { label: field?.label, key: result?.key,
    expected: eligibility.optionValue(result?.expected, result?.key) });
};

function hiddenVerdicts(data, profile) {
  if (data.operation !== 'send' || !data.hidden?.length || profile.reviewMode !== 'smart') return;
  for (const { label, value } of data.hidden) {
    const raw = eligibility.eligibilityLabel(label);
    if (!raw || !['yes', 'no'].includes(value)) continue;
    if (eligibility.represented(label, data.fields)) continue;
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
  async function consult(data, profile, important, signal) {
    // Menus can open, close or filter between the edit and the send.
    // Keep rows in the first packet, but reuse its verdict for the same question.
    const key = hash([data.recheck, channel(), data.tab, data.document, data.url, data.postingId, data.country,
      profile.epoch, profile.revision, profile.scopes, important.map(f =>
        [scope.questionKey(f), f.required, f.section, f.instruction])]);
    const prior = cache.get(key);
    if (prior) return prior;
    async function ask() {
      const { all, facts } = questions({ ...data, fields: important }, profile);
      // An unconfirmed fact cannot be supplied by a reviewer. Questions
      // with ambiguous wording and real choices still need interpretation.
      const missing = item => item.rule === 'sponsorship' && !item.known &&
        (item.meaning !== 'uncertain' || !item.q.options.length);
      const pending = all.filter(item => !missing(item));
      if (!pending.length) return all.map(() => 'FACT_MISSING');
      const evidence = new Set(pending.flatMap(item => item.proof));
      const packet = { country: data.country || '', facts: facts.filter(f => evidence.has(f.id)),
        questions: pending.map(item => item.q) };
      const response = await reviewer.ask('before', packet, { task: data.task, remaining: remaining(data), signal });
      const result = verdict.safeParse(response);
      if (!result.success || result.data.fields.length !== pending.length ||
          !pending.every(item => result.data.fields.some(row => row.id === item.q.id))) refuse('REVIEW_INVALID');
      // Cache only the verdict in question order. Option IDs are packet-local.
      return all.map(item => {
        if (missing(item)) return 'FACT_MISSING';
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
    const smart = profile.reviewMode === 'smart';
    const before = smart && !after && !local;
    hiddenVerdicts(data, profile);
    const page = pageKey(data, profile);
    const unattended = data.batch || data.scheduled;
    const basic = { ...profile, jobCountry: data.country, reviewEnabled: false, reviewMode: 'basic', blocked: false };
    const candidates = [];
    let notKept;
    let unreadableRow = false;
    for (const field of data.fields) {
      const { ref, value, required } = field;
      const targeted = targets.has(ref);
      const type = scope.category(field);
      // In a batch the browser already runs factGate on writes and factCheck
      // before sending. Only work authorization and sponsorship need an
      // additional local check. Still consult a working reviewer as usual.
      const browserOnly = data.batch && type !== 'sponsorship';
      if (after && targeted && !scope.sameReadback(field, targets.get(ref), value, type)) {
        if (!browserOnly) refuse('REVIEW_NOT_KEPT', field);
        notKept ??= field;
      }
      if (field.readOnly || field.disabled) continue;
      // The setting settles required agreements locally. Readback above still applies.
      if (before && scope.reviewed(type) && canAsk(field)) {
        if (profile.acceptTerms === false || !requiredAgreement(field)) candidates.push(field);
      }
      if (!type || browserOnly || (after && !scope.reviewed(type))) continue;
      const kept = after || !targeted;
      const proposed = kept ? value : targets.get(ref);
      // A reviewed future exemption needs confirmed scoped evidence even on local fallback.
      const scoped = smart && type === 'sponsorship' && eligibility.question(field.label)?.meaning === 'withoutFuture';
      const facts = scoped ? { ...profile, jobCountry: data.country } : basic;
      const result = fill.factVerdict(field, proposed, facts, { kept });
      const binary = ['sponsorship', 'willingToRelocate'].includes(type);
      const country = type === 'sponsorship' && eligibility.answerCountry(field, facts);
      const readable = !binary || !!eligibility.optionValue(proposed, result?.key, country);
      if (type === 'sponsorship' && present(proposed)) {
        if (smart && (targeted || data.operation) && !readable) unreadableRow = true;
        if (targeted && readable && result?.missing && profile.scopes?.some(x => x.upcoming))
          refuse('FACT_MISSING', field);
      }
      if (targeted && scope.reviewed(type) && present(proposed) && readable && result && !result.missing && !result.ok) {
        if (smart) ledger.incident(type, 'REVIEW_MISMATCH');
        refuse('REVIEW_MISMATCH', field, result);
      }
      if (unattended && (targeted || !targets.size) && type !== 'legal' && (required || targeted || present(proposed)) &&
          (!result || result.missing || (present(proposed) && !result.ok))) refuse('FACT_MISSING', field);
    }

    const important = reviewFields(candidates, targets, data.fields.length > 100);
    const unreadable = before && (targets.size
      ? targets.size > 100 || data.fields.some(f => targets.has(f.ref) && !canAsk(f))
      : !data.fields.some(canAsk));
    let failure = data.nativeValidation ? 'REVIEW_NATIVE_VALIDATION'
      : unreadable || unreadableRow ? 'REVIEW_UNREADABLE' : pre?.failure || failures.get(page);
    let codes;
    if (!failure && important.length) {
      const review = await consult(data, profile, important, signal);
      codes = review.codes;
      failure = review.failure;
      if (failure) {
        failures.set(page, failure);
        if (failures.size > 200) failures.delete(failures.keys().next().value);
      }
    }
    // A failed consultation contributes no verdict, including at readback.
    if (!smart || local || failure) return { local: true, failure, ready: true, issues: [], deferred: [], warnings: [] };
    if (notKept) refuse('REVIEW_NOT_KEPT', notKept);
    for (const field of data.fields) {
      if (after && targets.size && !targets.has(field.ref)) continue;
      if (field.kind === 'file' && present(field.value) && !(field.verified || field.planned))
        refuse('ATTACHMENT_UNCONFIRMED', field);
    }
    // Readback is local. Carry the blind verdict through to the receipt.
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
