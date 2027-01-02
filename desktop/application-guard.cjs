// Coordinates the private desktop / backend checks. A returned model answer
// is not a click permit. The form is read again after yielding the turn.
const block = (code, field) => {
  const question = field && { label: field.label || field.name || field.ref };
  throw Object.assign(new Error(code), { status: 409, ends: 'needs-user', why: code, code, question });
};
const { forward } = require('./receipt.cjs');
const { randomUUID } = require('node:crypto');
const { explanation } = require('./review-errors.cjs');
const { category, sameReadback, readable, questionKey, sameOptions, matchQuestion, pageIdentity, changedAnswers } = require('./review-fields.cjs');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function noteFallback(ctx, reason = 'REVIEW_UNREADABLE') {
  ctx.reviewNote = reason === 'REVIEW_UNREADABLE' ? 'Basic review used because the question could not be read.'
    : reason === 'REVIEW_NATIVE_VALIDATION' ? 'Basic review used. The browser checks unseen required fields.'
    : 'Basic review used (' + reason + ').';
}

function applicationForm(page) {
  return !page.password && !page.code && (page.fields.length > 0 || page.incomplete || page.actions?.some(button => button.submits));
}

// A validation response can replace every node. Match by question, but a
// page that just kept the form after a fetch is still an unconfirmed send.
function rejectedForm(before, now) {
  if (!now || now.received || now.incomplete || now.password || now.frames?.length || !now.fields.length) return false;
  const questions = fields => fields.map(questionKey);
  const original = questions(before.fields);
  const rejected = fields => same(original, questions(fields)) &&
    (now.validation === true || fields.some(field => field.invalid));
  if (!before.actions?.[0]?.form) return rejected(now.fields);
  // A replaced form may have a new owner token. Compare one form at a
  // time so a separate search box or mailing list cannot mask a retry.
  return [...new Set(now.fields.map(f => f.owner))].some(owner =>
    rejected(now.fields.filter(f => f.owner === owner)));
}

function reviewAction(page, target) {
  const { ref, name = '' } = target;
  if (page.password || page.code || page.browse.includes(ref)) return;
  const button = page.actions.find(action => action.ref === ref);
  if (!applicationForm(page)) {
    if (target.role === 'link' && /\b(?:submit|send) (?:my |your )?application\b|提交申请/i.test(name)) return 'send';
    return;
  }
  if (target.choice || ['checkbox', 'radio', 'switch', 'option'].includes(target.role)) return 'choice';
  if (forward(name)) return 'advance';
  if (/^(?:add another\b.*|menu|(?:accept|reject|manage)(?: all)? cookies|再添加.*|菜单)\s*[›»→>]?$/i.test(name.trim())) return;
  if (/\b(?:submit|send|finish|apply(?: now| for this job)?|confirm|complete)\b|提交|发送|投递|确认|完成/i.test(name) ||
      button?.submits) return 'send';
}

function createGuard({ review, profile, current, inventory, confirm = () => false }) {
  const enabled = (p = profile(), page) => !!review && (p?.reviewMode === 'basic'
    ? !!page?.fields.length : p?.reviewEnabled === true);
  const available = () => !!review && (enabled() || profile()?.reviewMode === 'basic');
  function deferred(start, ref) {
    const field = start?.data.fields.find(f => f.ref === ref || f.refs?.includes(ref));
    if (field && start.refused?.has(field.ref)) return { code: 'FIELD_EDITED', label: field.label, ref: field.ref };
    return field && start.before.issues?.find(issue => issue.defer && issue.ref === field.ref);
  }
  const saved = new WeakMap(),
    sending = new WeakMap();
  const pending = new WeakMap();
  function active(tab, ctx) {
    if (ctx?.signal?.aborted || ctx?.late?.aborted || ctx?.unread?.() || !current(tab, ctx)) block('REVIEW_CANCELLED');
  }
  async function read(tab, ctx = {}, replacing, target, operation) {
    const p = profile();
    if (!available()) return;
    active(tab, ctx);
    if (!p?.epoch || (p.blocked && !p.reviewMode)) block(p?.blocked ? 'FACT_CONFLICT' : 'PROFILE_STALE');
    const at = await inventory(tab, ctx, replacing, operation === 'send' ? target?.ref : undefined);
    if (!enabled(p, at)) return;
    active(tab, ctx);
    const owner = String(ctx.run?.key || tab.conversation || tab.id);
    const data = {
      fields: at.fields || [],
      document: at.document,
      url: at.url,
      validation: at.validation,
      validationLabel: at.validationLabel,
      received: at.evidence?.proof ?? at.received,
      actions: target ? (at.actions || []).filter(button => button.ref === target.ref) : [],
      epoch: p.epoch,
      revision: p.revision,
      task: owner,
      tab: tab.id,
      pagePosting: at.postingId || '',
      postingId: ctx.run?.postingId || at.postingId || '',
      batch: !!ctx.batch,
      scheduled: !!ctx.scheduled,
      confirm: !ctx.batch && !ctx.scheduled && !ctx.unattended && !ctx.takeover && confirm(ctx),
    };
    if (operation === 'send') {
      if (at.hidden?.length) data.hidden = at.hidden;
      if (at.nativeValidation) data.nativeValidation = true;
    }
    if (at.unreadable) return { ...data, actions: target ? [target] : [], unreadable: true };
    if (target?.implicit) {
      const input = at.fields.find(field => field.ref === target.ref);
      if (input) data.fields = at.fields.filter(field => field.owner === input.owner);
      data.actions = [target];
      return data;
    }
    if (target) {
      if (!data.actions.length) {
        const matches = (at.actions || []).filter(a => a.label === (target.name ?? target.label) && a.form === target.form);
        if (matches.length === 1) data.actions = matches;
      }
      const [button] = data.actions;
      if (!button || button.disabled || button.label !== (target.name ?? target.label)) block('REVIEW_TARGET_CHANGED', target);
      if (button.form) data.fields = data.fields.filter(field => field.owner === button.owner);
    }
    return data;
  }
  function forWrite(data, edits) {
    const refs = new Set(edits.map(x => x.ref));
    const fields = data.fields.filter(f => refs.has(f.ref));
    return { ...data, fields };
  }
  async function reread(tab, ctx, before) {
    const now = await read(tab, ctx, undefined, before.actions?.[0], before.operation);
    if (!now) block('REVIEW_CANCELLED');
    if (now.epoch !== before.epoch || now.revision !== before.revision) block('PROFILE_STALE');
    if (before.operation) now.operation = before.operation;
    if (before.recheck) now.recheck = before.recheck;
    if (!same(pageIdentity(now), pageIdentity(before))) block('FRAME_CHANGED');
    return now;
  }
  function counterpart(now, field) {
    return matchQuestion(now.fields, field.ref, questionKey(field), questionKey,
      candidate => field.options?.length && same(field.options, candidate.options));
  }
  async function unchanged(tab, ctx, before, edits = [], phase = 'before', refused) {
    const now = await reread(tab, ctx, before);
    if (now.unreadable) {
      await ctx.current?.();
      active(tab, ctx);
      if (profile()?.revision !== now.revision) block('PROFILE_STALE');
      noteFallback(ctx);
      return false;
    }
    if (before.operation) {
      const [label] = changedAnswers(before, now);
      if (label !== undefined) block('REVIEW_ANSWERS_CHANGED', { label });
      if (now.validation && !before.validation) block('REVIEW_INCOMPLETE', now.fields.find(f => f.invalid));
    } else {
      for (const { ref } of edits) {
        const field = before.fields.find(f => f.ref === ref);
        const live = counterpart(now, field);
        if (phase === 'after') {
          if (!live || !sameReadback(field, field.value, live.value) || !same(live.files, field.files))
            block('REVIEW_NOT_KEPT', field);
        } else if (!live || live.value !== field.value || live.disabled !== field.disabled ||
            !same(live.files, field.files) || !sameOptions(live.options, field.options)) {
          if (!refused) block('FIELD_EDITED', field);
          refused.add(ref);
        }
      }
    }
    await ctx.current?.();
    active(tab, ctx);
    if (profile()?.revision !== now.revision) block('PROFILE_STALE');
    return true;
  }
  async function ask(tab, ctx, request, refused) {
    const signal = AbortSignal.any([ctx.signal, ctx.late].filter(Boolean));
    const work = review(request, signal).catch(error => {
      if ((ctx.batch || ctx.scheduled || ctx.unattended) && /^FACT_(MISSING|SCOPE)$/.test(error.message))
        Object.assign(error, { ends: 'needs-user', why: error.question ? explanation(error.message, error.question) : error.message });
      throw error;
    });
    const result = await (ctx.hold ? ctx.hold.away(work) : work);
    const checked = await unchanged(tab, ctx, request.data, request.edits, request.op, refused);
    if (!checked && !request.data.operation) return { local: true, unreadable: true };
    if (!result?.local && !result?.receipt) block('REVIEW_UNAVAILABLE');
    if (result.local && result.failure) noteFallback(ctx, result.failure);
    return result;
  }
  async function begin(tab, ctx, edits, snapshot, refused) {
    const page = snapshot || (await read(tab, ctx));
    if (!page) return;
    const readableEdits = edits.filter(edit => {
      const field = page.fields.find(f => f.ref === edit.ref);
      return field && (!enabled() || readable(field));
    });
    if (readableEdits.length !== edits.length) {
      noteFallback(ctx);
      saved.delete(tab);
      if (!readableEdits.length) return { data: page, edits: [], before: { local: true, unreadable: true } };
      edits = readableEdits;
    }
    const data = enabled() ? page : forWrite(page, edits);
    if (pending.has(tab)) block('REVIEW_PENDING');
    const handle = {};
    pending.set(tab, handle);
    saved.delete(tab);
    try {
      const before = await ask(tab, ctx, { op: 'before', data, edits }, refused);
      return { data: before.local ? forWrite(data, edits) : data, before, edits, refused };
    } finally {
      if (pending.get(tab) === handle) pending.delete(tab);
    }
  }
  async function live(tab, ctx, start) {
    if (!start && !enabled()) return;
    active(tab, ctx);
    if (!start || start.data.revision !== profile()?.revision) block('PROFILE_STALE');
    if (start.before.local) return;
    const valid = await review({ op: 'live', data: start.data, receipt: start.before.receipt }, ctx.signal);
    active(tab, ctx);
    if (!valid) block('REVIEW_EXPIRED');
  }
  async function finish(tab, ctx, start, selected = [], unanswered = new Set()) {
    if (!start && !enabled()) return;
    if (start.before.unreadable) {
      await reread(tab, ctx, start.data);
      return start.before;
    }
    const data = await reread(tab, ctx, start.data);
    if (data.unreadable) {
      noteFallback(ctx);
      return { local: true };
    }
    if (data.operation) {
      const [label] = changedAnswers(start.data, data);
      if (label !== undefined) block('REVIEW_ANSWERS_CHANGED', { label });
    }
    const edits = start.edits.filter(edit => !start.before.deferred?.includes(edit.ref));
    // Rebind only the edited answers. All other questions belong to the
    // next review, even if a parser or a dependent control changed them.
    const refs = new Map();
    const skipped = [];
    for (const edit of edits) {
      // The local action already reported a refused item. It made no
      // successful write to verify and must not invalidate its siblings.
      if (start.refused?.has(edit.ref)) {
        skipped.push(edit.ref);
        continue;
      }
      const field = start.data.fields.find(f => f.ref === edit.ref);
      const kept = counterpart(data, field);
      // A failed autofill pick is only a plan. If the page nevertheless
      // kept something, it still has to agree with the reviewed answer.
      if (unanswered.has(edit.ref) && !String(kept?.value ?? '').trim()) {
        skipped.push(edit.ref);
        continue;
      }
      if (!kept) block('REVIEW_NOT_KEPT', field);
      refs.set(edit.ref, kept.ref);
    }
    if (!data.operation) {
      const edited = new Set(refs.values());
      data.fields = data.fields.filter(field => edited.has(field.ref));
    }
    const rebind = edit => ({ ...edit, ref: refs.get(edit.ref) || edit.ref });
    const value = await ask(tab, ctx, { op: 'after', expected: start.before.receipt, local: start.before.local,
      edits: edits.filter(edit => refs.has(edit.ref)).map(rebind), skipped, data, selected: selected.map(rebind) });
    const result = { data, ...value };
    if (!value.local) saved.set(tab, result);
    return result;
  }
  async function ready(tab, ctx, op = 'send', target, recheck) {
    if (!enabled()) return;
    const data = await read(tab, ctx, undefined, target, op);
    if (!data) return;
    data.operation = op;
    if (recheck) data.recheck = recheck;
    if (ctx.helper || (ctx.noSend && op !== 'advance')) block('REVIEW_NO_SEND');
    let entry = saved.get(tab);
    if (!entry || entry.consumed || data.validation !== entry.data.validation || !same(pageIdentity(data), pageIdentity(entry.data)) || recheck ||
        changedAnswers(data, entry.data).length) {
      try {
        const start = await begin(tab, ctx, [], data);
        if (start.before.local) return;
        entry = await finish(tab, ctx, start);
        if (entry.local) return;
      } catch (error) {
        if (error.code === 'REVIEW_ANSWERS_CHANGED' && !recheck)
          return ready(tab, ctx, op, target, randomUUID());
        throw error;
      }
    }
    if (!entry.ready || data.validation) {
      const missing = data.fields.find(f => f.invalid || (f.required && !f.value));
      block('REVIEW_INCOMPLETE', missing || { label: data.validationLabel });
    }
    if (entry.earlier && (ctx.batch || ctx.scheduled || ctx.unattended))
      throw Object.assign(new Error('SEND_UNKNOWN'), { code: 'SEND_UNKNOWN', ends: 'needs-user', status: 409,
        why: 'Previous submission #' + entry.earlier.id.slice(0, 8) + ' is unconfirmed. Ask the user whether to send again. [SEND_UNKNOWN]' });
    return entry;
  }
  async function refresh(tab, ctx, ticket) {
    const before = ticket.data;
    let now;
    try { now = await reread(tab, ctx, before); }
    catch (error) {
      if (!['PROFILE_STALE', 'FRAME_CHANGED'].includes(error.code)) throw error;
      // Bind a new local ticket to the current controls. The backend reuses
      // unchanged question verdicts even when the document was replaced.
      const next = await ready(tab, ctx, before.operation, before.actions[0], randomUUID());
      const changed = next?.data ? changedAnswers(before, next.data) : [];
      return { ticket: next, ...(changed.length ? { changed } : {}) };
    }
    if (now.unreadable) { noteFallback(ctx); return { ticket }; }
    const changed = changedAnswers(before, now);
    if (changed.length) {
      const next = await ready(tab, ctx, before.operation, now.actions[0], randomUUID());
      return { ticket: next, changed };
    }
    if (now.validation) block('REVIEW_INCOMPLETE', now.fields.find(f => f.invalid));
    // Renew the one-use dispatch ticket locally after waiting for consent.
    const renewed = await ask(tab, ctx, { op: 'renew', receipt: ticket.receipt, data: now });
    const again = !!renewed.earlier && ticket.earlier?.id !== renewed.earlier.id;
    Object.assign(ticket, renewed, { data: now });
    return { ticket, again };
  }
  // Basic review and local fallback have no reviewer ticket. Still reserve
  // the actual send, after approval, on the same local ledger.
  async function reserve(tab, ctx, data) {
    if (ctx.helper || ctx.noSend) block('REVIEW_NO_SEND');
    const ticket = { local: true, data: { ...data, operation: 'send' } };
    const { intent } = await review({ op: 'reserve', data, overlap: ctx.overlap }, ctx.signal);
    if (!intent) block('REVIEW_UNAVAILABLE');
    sending.set(ticket, intent);
    ctx.dispatchTicket = ticket;
    return ticket;
  }
  async function commit(tab, ctx, ticket, op) {
    if (!ticket && !enabled()) return;
    if (ctx.helper || (ctx.noSend && op !== 'advance')) block('REVIEW_NO_SEND');
    if (ticket.consumed || saved.get(tab) !== ticket) block('REVIEW_EXPIRED');
    ticket.consumed = true;
    await unchanged(tab, ctx, ticket.data);
    const result = await review({ op, receipt: ticket.receipt, data: ticket.data, retry: ticket.retry }, ctx.signal);
    if (op === 'send' && result?.intent) {
      sending.set(ticket, result.intent);
      ctx.dispatchTicket = ticket;
    }
    else if (op !== 'advance' || !result?.advanced) block('REVIEW_UNAVAILABLE');
    try {
      await unchanged(tab, ctx, ticket.data);
    } catch (error) {
      // The caller cannot dispatch until commit returns.
      await outcome(ticket, { notDispatched: true });
      throw error;
    }
    saved.delete(tab);
  }
  async function outcome(ticket, { confirmed, validation, notDispatched, awaitingReceipt }) {
    const intent = sending.get(ticket);
    sending.delete(ticket);
    if (!intent) return;
    const op = confirmed ? 'confirmed' : ticket.local ? 'unconfirmed' : validation ? 'validation' : notDispatched ? 'not-dispatched' : 'unconfirmed';
    const outstanding = awaitingReceipt && ticket.data.batch && !confirmed && !validation && !notDispatched;
    await review({ op, intent, ...(outstanding ? { awaitingReceipt: true } : {}) }).catch(() => {});
  }
  function mapEdits(snapshot, changes) {
    return changes.map(change => {
      const { ref } = change;
      const row = snapshot.fields.find(x => x.ref === ref || x.refs?.includes(ref));
      if (!row) return change;
      if (row.kind === 'radio') {
        if (change.checked === false) block('FACT_MANUAL', row);
        const value = row.options[row.refs.indexOf(ref)];
        if (!value || (change.value != null && change.value !== value)) block('REVIEW_MISMATCH', row);
        return { ref: row.ref, value };
      }
      if (row.optionState && typeof change.value === 'string') {
        // Resolve native option values and partial labels before a click can
        // put a contradictory answer on the page. Use the chooser's order.
        const wanted = change.value.trim().toLowerCase();
        const labels = row.options.map(s => s.toLowerCase());
        let index = labels.findIndex((s, i) => s === wanted || row.optionState[i][2].toLowerCase() === wanted);
        if (index < 0 && wanted) index = labels.findIndex(s => s.includes(wanted));
        if (index >= 0) return { ref: row.ref, value: row.options[index] };
      }
      return { ref: row.ref, value: change.value ?? change.checked };
    });
  }
  async function write(tab, ctx, changes, perform, refused) {
    if (!changes.length) return perform();
    const snapshot = await read(tab, ctx);
    if (!snapshot) return perform();
    const start = await begin(tab, ctx, mapEdits(snapshot, changes), snapshot, refused);
    // A failed consultation leaves an ordinary batch write to the original
    // browser action, including its own handling of append and Enter.
    const localBatch = ctx.batch && start.before.local && !start.data.fields.some(field => category(field) === 'sponsorship');
    const result = await perform(start, localBatch);
    if (refused && result?.answers) {
      const done = new Set(result.answers.filter(entry => !entry.error).map(entry => entry.ref));
      for (const edit of start.edits) {
        const field = start.data.fields.find(f => f.ref === edit.ref);
        if (!done.has(edit.ref) && !field?.refs?.some(ref => done.has(ref))) refused.add(edit.ref);
      }
    }
    const checked = localBatch ? start.before : await finish(tab, ctx, start, start.selected);
    if (result && typeof result === 'object') {
      if (checked.issues?.length) result.reviewIssues = checked.issues;
      if (ctx.reviewNote) result.reviewNote = ctx.reviewNote;
    }
    return result;
  }
  return { enabled, available, deferred, begin, finish, live, ready, refresh, reserve, commit, read, unchanged, write, mapEdits, outcome };
}
module.exports = { createGuard, applicationForm, reviewAction, rejectedForm, noteFallback };
