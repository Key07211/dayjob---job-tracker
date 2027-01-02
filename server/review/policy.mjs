import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { HttpError } from '../http.mjs';
import { createPageChecks } from './page.mjs';
import { sameAnswer } from '../../desktop/review-values.cjs';
import fields from '../../desktop/review-fields.cjs';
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
// A receipt is scoped to one live operation, never to a wall-clock deadline.
const liveUntil = Number.MAX_SAFE_INTEGER;
// Effective dates and the terms switch can change without a new profile revision.
const scopeOf = p => digest([p.scopes ?? p.eligibility, p.acceptTerms !== false]);
const signature = data => digest(fields.pageIdentity(data));
const actual = data => digest([signature(data), data.validation, fields.answers(data)]);
const question = field => digest(fields.questionKey(field));
const rowHint = field => field.options?.length ? digest(field.options) : undefined;

// Only an opaque ID leaves this service. Raw values and short-lived
// comparison digests are never stored in the receipt table.
export function createReviewPolicy({
  db,
  reviewer,
  ledger,
  profile,
  channel = () => ({}),
  remaining = () => undefined,
  now = () => Date.now(),
  onResult = () => {},
}) {
  const active = new Map();
  const checks = createPageChecks({ reviewer, channel, remaining, verdict, ledger });
  const q = sql => db.prepare(sql);
  // Receipt ids are service-local. A restart cannot restore an active operation.
  q('DELETE FROM review_receipts').run();
  function consume(id) {
    active.delete(id);
    q('DELETE FROM review_receipts WHERE id = ?').run(id);
  }
  function current(data, signal) {
    const p = profile();
    if (signal?.aborted) refuse('REVIEW_CANCELLED');
    if (p.epoch !== data.epoch || p.revision !== data.revision) refuse('PROFILE_STALE');
    if (p.blocked && !p.reviewMode) refuse('FACT_CONFLICT');
    return p;
  }
  function prior(id, phase, data, scope) {
    const r = active.get(id);
    if (!r || r.phase !== phase || !q('SELECT 1 FROM review_receipts WHERE id=?').get(id))
      refuse('REVIEW_EXPIRED');
    if (r.shape !== signature(data)) refuse('FRAME_CHANGED');
    if (scope !== r.scope) refuse('PROFILE_STALE');
    return r;
  }
  function mismatch(item, step) {
    if (item.rule !== 'unknown') ledger.incident(item.rule, 'REVIEW_MISMATCH');
    onResult({ code: 'REVIEW_MISMATCH', phase: step, label: item.q.label, meaning: item.meaning });
    refuse('REVIEW_MISMATCH');
  }
  async function run(request, signal) {
    const { op, data, edits = [], receipt, expected } = request;
    const p = current(data, signal);
    const scope = scopeOf(p);
    if (op === 'renew') {
      const old = active.get(receipt);
      if (!old?.renewable) refuse('REVIEW_EXPIRED');
      if (old.scope !== scope) refuse('PROFILE_STALE');
      if (old.shape !== signature(data)) refuse('FRAME_CHANGED');
      if (old.actual !== actual(data)) refuse('REVIEW_ANSWERS_CHANGED');
      consume(receipt);
      return issue({ data, op: 'after', edits: [], scope, ready: old.ready, issues: old.issues,
        warnings: old.warnings, deferred: old.issues.map(x => x.ref) });
    }
    if (op === 'send' || op === 'advance') {
      const r = prior(receipt, 'after', data, scope);
      if (!r.ready) refuse('REVIEW_INCOMPLETE');
      if (r.actual !== actual(data)) refuse('REVIEW_ANSWERS_CHANGED');
      if (data.operation && op !== data.operation) refuse('REVIEW_INVALID');
      consume(receipt);
      if (op === 'advance') return { advanced: receipt };
      if (request.retry && request.retry !== r.earlier?.id) refuse('SEND_UNKNOWN');
      return { intent: ledger.reserve(data, request.retry) };
    }
    if (!['before', 'after'].includes(op)) refuse('REVIEW_INVALID');
    const after = op === 'after';
    const pre = after && !data.basic && !request.local && prior(expected, 'before', data, scope);
    // Consume before any asynchronous work. An uncertain readback must
    // start from a fresh check, even when two replies arrive together.
    if (pre) consume(expected);
    const targets = new Map();
    for (const edit of pre ? pre.edits : edits) {
      // The receipt records the original plan. The desktop omits unfilled
      // autofill controls from both the edited fields and their readback.
      if (pre && !data.operation && request.skipped?.includes(edit.ref) && !data.fields.some(f => f.ref === edit.ref))
        continue;
      const field = pre ? fields.matchQuestion(data.fields, edit.ref, edit.question, question,
        candidate => edit.rowHint && edit.rowHint === rowHint(candidate))
        : data.fields.find(f => f.ref === edit.ref);
      if (!field && pre) throw new HttpError(409, 'REVIEW_NOT_KEPT', { label: edit.label });
      if (!field) return { local: true, failure: 'REVIEW_UNREADABLE', issues: [], deferred: [], warnings: [] };
      if (targets.has(field.ref)) refuse('REVIEW_INVALID');
      targets.set(field.ref, edit.value);
    }
    if (p.reviewMode) {
      // A searchable list may display a full option for a short search
      // term. Compare the kept row with the exact row the desktop clicked.
      if (after) for (const { ref, selected } of request.selected || []) {
        if (targets.has(ref) && typeof selected === 'string' && data.fields.some(f => f.ref === ref && f.kind === 'choice'))
          targets.set(ref, selected);
      }
      const checked = await checks.check({ data, profile: p, targets, after, pre, signal, local: after && request.local });
      if (scopeOf(current(data, signal)) !== scope) refuse('PROFILE_STALE');
      if (checked.local) {
        // Losing the reviewer cannot erase a previous attempt.
        if (!data.basic && data.operation === 'send' && (data.postingId || data.url)) {
          const earlier = ledger.previous(data);
          if (earlier) refuse(earlier.state === 'confirmed' ? 'ALREADY_SENT' : 'SEND_UNKNOWN');
        }
        onResult({ phase: op, code: checked.failure || 'PASS' });
        return checked;
      }
      return issue({ data, op, edits, scope, ...checked });
    }
    // Older callers without a mode also get just one blind consultation.
    // Reuse its warnings and check the actual values here on readback.
    const { all: inventory, facts } = questions(data, p, targets);
    const all = inventory.filter(item => !item.personal);
    const confirm = data.confirm === true && !data.batch && !data.scheduled;
    if (!confirm && all.some(x => x.missingScope && (x.actual || targets.has(x.f.ref)))) refuse('FACT_SCOPE');
    if (after) {
      if (!pre) return { local: true, issues: [], deferred: [], warnings: [] };
      if (data.operation && pre.actual !== actual(data)) refuse('REVIEW_ANSWERS_CHANGED');
      for (const item of all) {
        const { f, actual } = item;
        if (!targets.has(f.ref)) continue;
        if (!actual) refuse('REVIEW_NOT_KEPT');
        if (item.answer && fields.reviewed(fields.category(f)) && !item.matches(f.value)) mismatch(item, op);
        const approved = targets.get(f.ref);
        const kept = item.meaning === 'open' ? sameAnswer(approved, f.value) : fields.sameReadback(f, approved, f.value);
        if (!kept) refuse('REVIEW_NOT_KEPT');
        if (f.invalid) refuse('REVIEW_INCOMPLETE');
      }
      const ready = !data.validation && all.every(item => !item.f.required || item.actual);
      return issue({ data, op, edits, scope, ready, warnings: pre.warnings });
    }
    const packet = {
      country: data.country || '',
      facts,
      questions: all.map(({ f, q, meaning }) => meaning === 'open'
        ? { ...q, draft: narrative(targets.get(f.ref) ?? f.value, p) } : q),
    };
    const response = all.length
      ? await reviewer.ask('before', packet, { task: data.task, signal, remaining: remaining(data) })
      : { fields: [] };
    if (scopeOf(current(data, signal)) !== scope) refuse('PROFILE_STALE');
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
      const correcting = targeted && data.validation && f.invalid;
      if (targeted && actual && !correcting) refuse('FIELD_EDITED');
      const flag = confirm && (actual || targeted || f.required) && !item.known &&
        (!proof.length || !answer) && !['open', 'manual', 'attachment'].includes(meaning);
      if (flag || (meaning === 'open' && (actual || targeted))) {
        if (meaning === 'open' && (result.answer || result.status === 'MANUAL')) refuse('REVIEW_INVALID');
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
      if (targeted && !item.matches(targets.get(f.ref))) mismatch(item, op);
      if (actual && !correcting && (!item.matches(f.value) || f.invalid)) mismatch(item, op);
    }
    return issue({ data, op, edits, scope, ready, warnings, main: all.find(x => x.rule === 'sponsorship') || inventory[0] });
  }
  function issue({ data, op, edits, scope, ready, warnings, issues = [], deferred = [], main, failure }) {
    const after = op === 'after';
    const id = randomUUID(),
      until = liveUntil;
    const attempt = after && data.operation === 'send' && ledger.previous(data);
    const earlier = attempt?.state === 'pending' ? attempt : undefined;
    const record = {
      earlier,
      renewable: Boolean(after && data.operation),
      phase: op,
      ready,
      until,
      scope,
      shape: signature(data),
      actual: actual(data),
      issues, warnings, failure,
      edits: after ? [] : edits.filter(edit => !deferred.includes(edit.ref)).map(edit => {
        const field = data.fields.find(f => f.ref === edit.ref);
        return { ...edit, question: question(field), rowHint: rowHint(field), label: field.label };
      }),
    };
    // Superseded tickets are not reusable. Bound abandoned operations as before.
    if (active.size >= 200) {
      const stale = [...active].find(([, item]) => !item.renewable);
      if (stale) consume(stale[0]);
    }
    active.set(id, record);
    q('INSERT INTO review_receipts VALUES(?,?,?,?,?)').run(id, data.revision, op, 'PASS', until);
    const issue = issues[0];
    onResult({
      phase: op, code: issue?.code || failure || 'PASS',
      label: issue?.label || main?.q.label, meaning: main?.meaning,
      issues: issues.map(({ label, code }) => ({ label, code })),
      fields: data.fields.length,
    });
    return { receipt: id, ready, until, earlier, deferred, issues, ...(warnings.length ? { warnings } : {}) };
  }
  function live(id, data, signal) {
    prior(id, 'before', data, scopeOf(current(data, signal)));
    return true;
  }
  return {
    run,
    live,
    invalidate({ profileOnly = false } = {}) {
      checks.clear(profileOnly);
      active.clear();
      q('DELETE FROM review_receipts').run();
    },
  };
}
