import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../http.mjs';
import { createPageChecks } from './page.mjs';
import { questions, narrative } from './questions.mjs';

const verdict = z
  .object({
    fields: z
      .array(
        z
          .object({
            id: z.string(),
            meaning: z.string(),
            answer: z.string(),
            evidence: z.array(z.string()).max(10),
            status: z.enum(['SUPPORTED', 'UNSURE', 'MANUAL', 'CONFLICT']),
          })
          .strict()
      )
      .max(100),
  })
  .strict();
const refuse = code => {
  throw new HttpError(409, code);
};
const digest = source => createHash('sha256').update(JSON.stringify(source)).digest('hex');
const sameSet = (a, b) => a.length === b.length && new Set(b).size === b.length && a.every(x => b.includes(x));
const lifetime = 5 * 60_000;
// Effective dates can cross midnight without an event or a new revision.
const scopeOf = p => digest(p.scopes ?? p.eligibility ?? null);
function signature(data) {
  const { fields, validation, ...page } = data;
  if (data.basic) {
    // List widgets populate their options and add controls while filling.
    // Bind the readback to the document and actor, and compare each edited
    // field separately. The final send still binds the entire readback.
    return digest([data.task, data.tab, data.document, data.url, data.revision, data.epoch, data.postingId, data.confirm]);
  }
  return digest([page, fields.map(({ value, invalid, verified, planned, files, ...rest }) => rest)]);
}

// Only an opaque ID leaves this service. Raw values and short-lived
// comparison digests are never stored in the receipt table.
export function createReviewPolicy({
  db,
  reviewer,
  ledger,
  profile,
  channel = () => ({}),
  remaining = () => undefined,
  now = Date.now,
  onResult = () => {},
}) {
  const active = new Map();
  const checks = createPageChecks({ reviewer, channel, remaining, verdict, ledger });
  const q = sql => db.prepare(sql);
  const clean = () => {
    for (const [key, r] of active) if (r.until <= now()) active.delete(key);
    while (active.size > 200) active.delete(active.keys().next().value);
    q('DELETE FROM review_receipts WHERE expires<=?').run(now());
  };
  function current(data, signal) {
    const p = profile();
    if (signal?.aborted) refuse('REVIEW_CANCELLED');
    if (p.epoch !== data.epoch || p.revision !== data.revision) refuse('PROFILE_STALE');
    if (p.blocked && !p.reviewMode) refuse('FACT_CONFLICT');
    return p;
  }
  function prior(id, phase, data, scope) {
    const r = active.get(id);
    if (
      !r ||
      r.phase !== phase ||
      r.shape !== signature(data) ||
      r.until <= now() ||
      !q('SELECT 1 FROM review_receipts WHERE id=?').get(id)
    )
      refuse('FRAME_CHANGED');
    if (scope !== r.scope) refuse('PROFILE_STALE');
    ledger.check(r.rules);
    return r;
  }
  function mismatch(item, step) {
    if (item.rule !== 'unknown') ledger.incident(item.rule, 'REVIEW_MISMATCH');
    onResult({ code: 'REVIEW_MISMATCH', phase: step, label: item.q.label, meaning: item.meaning });
    refuse('REVIEW_MISMATCH');
  }
  async function run(request, signal) {
    clean();
    const { op, data, edits = [], receipt, expected } = request;
    const p = current(data, signal);
    const scope = scopeOf(p);
    if (op === 'send' || op === 'advance') {
      const r = prior(receipt, 'after', data, scope);
      if (!r.ready || r.actual !== digest(data)) refuse('FRAME_CHANGED');
      for (const key of data.history || []) {
        const old = active.get(key);
        if (!old?.advanced || old.actor !== digest([data.task, data.tab, data.postingId, data.revision, data.epoch]))
          refuse('FRAME_CHANGED');
        if (scope !== old.scope) refuse('PROFILE_STALE');
        ledger.check(old.rules);
      }
      if (op === 'advance') {
        if (r.advanced) refuse('FRAME_CHANGED');
        r.advanced = true;
        return { advanced: receipt };
      }
      active.delete(receipt);
      return { intent: ledger.reserve(data, r.rules) };
    }
    if (!['before', 'after'].includes(op)) refuse('REVIEW_INVALID');
    const after = op === 'after';
    const pre = after && prior(expected, 'before', data, scope);
    // Consume before any asynchronous work. An uncertain readback must
    // start from a fresh check, even when two replies arrive together.
    if (after) active.delete(expected);
    const targets = new Map((after ? pre.edits : edits).map(x => [x.ref, x.value]));
    if ((!after && targets.size !== edits.length) || [...targets.keys()].some(ref => !data.fields.some(x => x.ref === ref)))
      refuse('FRAME_CHANGED');
    if (p.reviewMode) {
      // A searchable list may display a full option for a short search
      // term. Compare the kept row with the exact row the desktop clicked.
      if (after) for (const { ref, selected } of request.selected || []) {
        if (targets.has(ref) && typeof selected === 'string' && data.fields.some(f => f.ref === ref && f.kind === 'choice'))
          targets.set(ref, selected);
      }
      const checked = await checks.check({ data, profile: p, targets, after, pre, signal });
      if (scopeOf(current(data, signal)) !== scope) refuse('PROFILE_STALE');
      ledger.check(checked.rules);
      return issue({ data, op, edits, scope, ...checked });
    }
    const { all: fields, facts } = questions(data, p);
    const all = fields.filter(item => !item.personal);
    const rules = all.map(x => x.rule);
    ledger.check(rules);
    const confirm = data.confirm === true && !data.batch && !data.scheduled;
    if (!confirm && all.some(x => x.missingScope && (x.actual || targets.has(x.f.ref)))) refuse('FACT_SCOPE');
    const packet = {
      country: data.country || '',
      facts,
      questions: all.map(({ f, q, matches, actual, meaning }) => {
        if (meaning === 'open') {
          const draft = after ? f.value : targets.get(f.ref) ?? f.value;
          return { ...q, draft: narrative(draft, p) };
        }
        if (!after) return q;
        const index = f.options?.indexOf(f.value) ?? -1;
        return {
          ...q,
          actual: {
            present: actual,
            ...(!q.options.length ? { matches: actual && matches(f.value) } : {}),
            invalid: !!f.invalid,
            ...(index >= 0 ? { option: q.options[index].id } : {}),
          },
        };
      }),
    };
    const response = all.length
      ? await reviewer.ask(op, packet, { task: data.task, signal, remaining: remaining(data) })
      : { fields: [] };
    if (scopeOf(current(data, signal)) !== scope) refuse('PROFILE_STALE');
    ledger.check(rules);
    const parsed = verdict.safeParse(response);
    if (
      !parsed.success ||
      !sameSet(
        all.map(x => x.q.id),
        parsed.data.fields.map(x => x.id)
      )
    )
      refuse('REVIEW_INVALID');
    let ready = !data.validation;
    const warnings = [];
    for (const item of all) {
      const { f, actual, proof, meaning, answer } = item;
      const result = parsed.data.fields.find(r => r.id === item.q.id);
      const targeted = targets.has(f.ref);
      if (
        result.evidence.some(id => !facts.some(fact => fact.id === id)) ||
        new Set(result.evidence).size !== result.evidence.length
      )
        refuse('REVIEW_INVALID');
      if (
        result.status === 'SUPPORTED' && meaning !== 'open' &&
        (!result.answer ||
          !(item.q.options.length ? item.q.options.some(x => x.id === result.answer) : facts.some(x => x.id === result.answer)))
      )
        refuse('REVIEW_INVALID');
      if (result.status === 'CONFLICT') mismatch(item, op);
      const correcting = !after && targeted && data.validation && f.invalid;
      if (!after && targeted && actual && !correcting) refuse('FIELD_EDITED');
      const flag = confirm && (actual || targeted || f.required) && !item.known &&
        (!proof.length || !answer) && !['open', 'manual', 'attachment'].includes(meaning);
      if (flag || (meaning === 'open' && (actual || targeted))) {
        if (meaning === 'open' && (result.answer || result.status === 'MANUAL')) refuse('REVIEW_INVALID');
        if (after && targeted && (!actual || f.value !== targets.get(f.ref))) refuse('REVIEW_NOT_KEPT');
        if (f.invalid && !correcting) refuse('REVIEW_INCOMPLETE');
        if (flag) warnings.push(item.q.label);
        continue;
      }
      if (!actual && !targeted) {
        if (f.required) ready = false;
        continue;
      }
      if (meaning === 'manual' || result.status === 'MANUAL') refuse('FACT_MANUAL');
      if (!answer || !proof.length || result.status === 'UNSURE') refuse('FACT_MISSING');
      if (result.meaning !== meaning || result.answer !== answer || !sameSet(proof, result.evidence)) mismatch(item, op);
      if (!after && targeted && !item.matches(targets.get(f.ref))) mismatch(item, op);
      if (after && targeted && !actual) refuse('REVIEW_NOT_KEPT');
      if (actual && !correcting && (!item.matches(f.value) || f.invalid)) mismatch(item, op);
    }
    return issue({ data, op, edits, scope, rules, ready, warnings, main: all.find(x => x.rule === 'sponsorship') || fields[0] });
  }
  function issue({ data, op, edits, scope, rules, ready, warnings, issues = [], deferred = [], main, failure }) {
    const after = op === 'after';
    const id = randomUUID(),
      until = now() + lifetime;
    const record = {
      phase: op,
      ready,
      until,
      rules,
      scope,
      shape: signature(data),
      actual: digest(data),
      actor: digest([data.task, data.tab, data.postingId, data.revision, data.epoch]),
      issues, failure,
      edits: after ? [] : edits.filter(edit => !deferred.includes(edit.ref)),
    };
    active.set(id, record);
    q('INSERT INTO review_receipts VALUES(?,?,?,?,?)').run(id, data.revision, op, 'PASS', until);
    const issue = issues[0];
    onResult({
      phase: op, code: issue?.code || failure || 'PASS',
      label: issue?.label || main?.q.label, meaning: main?.meaning,
      issues: issues.map(({ label, code }) => ({ label, code })),
      fields: data.fields.length,
    });
    return { receipt: id, ready, until, deferred, issues, ...(warnings.length ? { warnings } : {}) };
  }
  function live(id, data, signal) {
    const r = prior(id, 'before', data, scopeOf(current(data, signal)));
    if (!r || r.actor !== digest([data.task, data.tab, data.postingId, data.revision, data.epoch])) refuse('FRAME_CHANGED');
    return true;
  }
  return {
    run,
    live,
    invalidate() {
      checks.clear();
      active.clear();
      q('DELETE FROM review_receipts').run();
    },
  };
}
