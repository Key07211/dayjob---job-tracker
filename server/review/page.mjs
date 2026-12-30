import { createHash } from 'node:crypto';
import { HttpError } from '../http.mjs';
import { questions } from './questions.mjs';
import scope from '../../desktop/review-fields.cjs';
import fill from '../../desktop/autofill.cjs';
import eligibility from '../../desktop/eligibility.cjs';

const hash = input => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const present = v => v !== undefined && v !== null && v !== '' && v !== false;
const refuse = code => { throw new HttpError(409, code); };
const same = (a, b) => typeof a === 'string' && typeof b === 'string'
  ? a.replace(/\r\n?/g, '\n').trim() === b.replace(/\r\n?/g, '\n').trim() : a === b;

// Only the sanitized important questions cross the service boundary.
// Stable cache keys do not contain generated evidence or question IDs.
export function createPageChecks({ reviewer, channel, remaining, verdict, ledger }) {
  const cache = new Map();
  async function consult(data, profile, important, phase, signal) {
    const key = hash([phase, channel(), data.tab, data.document, data.url, data.postingId, data.country,
      profile.epoch, profile.revision, profile.scopes, important.map(({ field: f }) =>
        [f.label, f.options, f.kind, f.required, f.section, f.instruction])]);
    const prior = cache.get(key);
    if (prior) return prior;
    async function ask() {
      const { all, facts } = questions({ ...data, fields: important.map(item => item.field) }, profile);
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
        if (item.personal && row.meaning === 'manual' && !row.answer && !row.evidence.length) return '';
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
  async function check({ data, profile, targets, after, pre, signal }) {
    const { reviewMode: mode } = profile;
    const issues = new Map(pre?.issues?.map(i => [i.ref, i]));
    const important = [];
    const rules = new Set();
    const person = { ...profile, jobCountry: data.country };
    for (const field of data.fields) {
      const { ref, value, required } = field;
      const targeted = targets.has(ref);
      const proposed = targeted && !after ? targets.get(ref) : value;
      const type = scope.category(field);
      if (after && targeted && !same(value, targets.get(ref))) refuse('REVIEW_NOT_KEPT');
      if (field.kind === 'file') {
        if (mode !== 'basic' && present(proposed) && !(field.verified || field.planned)) refuse('ATTACHMENT_UNCONFIRMED');
        continue;
      }
      if (!type) continue;
      const result = fill.factVerdict(field, proposed, person);
      // A preference to decline disclosure is not evidence about identity.
      // Keep the scheduled gate and the exact write/readback check local.
      if (type === 'voluntary') {
        if ((data.batch || data.scheduled) && present(proposed) && !result?.ok) refuse('FACT_MISSING');
        continue;
      }
      const uncertain = !result || result.missing;
      const binary = ['sponsorship', 'willingToRelocate'].includes(type);
      const readable = !binary || !!eligibility.optionValue(proposed, result?.key);
      if (type !== 'local' && present(proposed) && !uncertain && !result.ok && readable) {
        if (mode !== 'basic') ledger.incident(type, 'REVIEW_MISMATCH');
        refuse('REVIEW_MISMATCH');
      }
      if (type === 'local') continue;
      if (mode !== 'basic' && !uncertain && type !== 'unknown') rules.add(type);
      const certain = !uncertain && (!present(proposed) || (readable && result.ok));
      if (!certain && required && (data.batch || data.scheduled) && type !== 'legal') refuse('FACT_MISSING');
      important.push({ field, certain });
      if (!certain && !issues.has(ref) && (required || targeted || present(proposed))) {
        issues.set(ref, { ref, label: field.label, code: 'FACT_MISSING', required: !!required, defer: mode !== 'basic' || type === 'sponsorship' });
      }
    }
    let failure = pre?.failure;
    if (mode !== 'basic' && important.length && !failure && (!after || mode === 'independent')) {
      const review = await consult(data, profile, important, after ? 'after' : 'before', signal);
      failure = review.failure;
      const codes = review.codes || important.map(item => item.certain ? '' : failure);
      for (const [index, code] of codes.entries()) {
        const { field } = important[index];
        if (!code) {
          if (scope.category(field) === 'legal' && !pre?.issues?.some(issue => issue.ref === field.ref)) issues.delete(field.ref);
          continue;
        }
        issues.set(field.ref, { ref: field.ref, label: field.label, code, required: !!field.required || present(field.value), defer: true });
      }
    }
    const pending = [...issues.values()];
    return { rules: [...rules], issues: pending, ready: !data.validation, failure,
      warnings: pending.map(i => i.label), deferred: pending.filter(i => i.defer).map(i => i.ref) };
  }
  return { check, clear: () => cache.clear() };
}
