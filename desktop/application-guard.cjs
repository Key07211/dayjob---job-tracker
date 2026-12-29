// Coordinates the private desktop / backend checks. A returned model answer
// is not a click permit. The form is read again after yielding the turn.
const block = code => {
  throw Object.assign(new Error(code), { status: 409, ends: 'needs-user', why: code });
};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function createGuard({ review, profile, current, inventory }) {
  const saved = new WeakMap(),
    history = new WeakMap(),
    sending = new WeakMap();
  const pending = new WeakMap();
  function active(tab, ctx) {
    if (ctx?.signal?.aborted || ctx?.late?.aborted || ctx?.unread?.() || !current(tab, ctx)) block('REVIEW_CANCELLED');
  }
  async function read(tab, ctx = {}) {
    active(tab, ctx);
    const p = profile();
    if (!p?.epoch || p.blocked) block(p?.blocked ? 'FACT_CONFLICT' : 'PROFILE_STALE');
    const at = await inventory(tab, ctx);
    active(tab, ctx);
    const owner = String(ctx.run?.key || tab.conversation || tab.id);
    const data = {
      ...at,
      epoch: p.epoch,
      revision: p.revision,
      task: owner,
      tab: tab.id,
      postingId: ctx.run?.postingId || at.postingId || '',
      batch: !!ctx.batch,
      scheduled: !!ctx.scheduled,
      history: [...(history.get(tab) || [])],
    };
    if (data.incomplete) block('FRAME_CHANGED');
    return data;
  }
  async function unchanged(tab, ctx, before) {
    const now = await read(tab, ctx);
    if (now.epoch !== before.epoch || now.revision !== before.revision) block('PROFILE_STALE');
    if (!same(now, before)) block('FRAME_CHANGED');
    await ctx.current?.();
    active(tab, ctx);
    if (profile()?.revision !== now.revision) block('PROFILE_STALE');
  }
  async function ask(tab, ctx, request) {
    const signal = AbortSignal.any([ctx.signal, ctx.late].filter(Boolean));
    const work = review(request, signal);
    const result = await (ctx.hold ? ctx.hold.away(work) : work);
    await unchanged(tab, ctx, request.data);
    if (!result?.receipt) block('REVIEW_UNAVAILABLE');
    return result;
  }
  async function begin(tab, ctx, edits, snapshot) {
    const data = snapshot || (await read(tab, ctx));
    if (pending.has(tab)) block('REVIEW_PENDING');
    const handle = {};
    pending.set(tab, handle);
    saved.delete(tab);
    try {
      const before = await ask(tab, ctx, { op: 'before', data, edits });
      return { data, before, edits };
    } finally {
      if (pending.get(tab) === handle) pending.delete(tab);
    }
  }
  async function live(tab, ctx, start) {
    active(tab, ctx);
    if (!start || start.data.revision !== profile()?.revision) block('PROFILE_STALE');
    const valid = await review({ op: 'live', data: start.data, receipt: start.before.receipt }, ctx.signal);
    active(tab, ctx);
    if (!valid) block('FRAME_CHANGED');
  }
  async function finish(tab, ctx, start) {
    const data = await read(tab, ctx);
    const value = await ask(tab, ctx, { op: 'after', expected: start.before.receipt, data });
    const result = { data, ...value };
    saved.set(tab, result);
    return result;
  }
  async function ready(tab, ctx, op = 'send') {
    if (ctx.helper || (ctx.noSend && op !== 'advance')) block('REVIEW_NO_SEND');
    const data = await read(tab, ctx);
    let entry = saved.get(tab);
    if (!entry || entry.consumed || !same(data, entry.data) || Date.now() >= entry.until) {
      const start = await begin(tab, ctx, [], data);
      entry = await finish(tab, ctx, start);
    }
    if (!entry.ready) block('REVIEW_INCOMPLETE');
    return entry;
  }
  async function commit(tab, ctx, ticket, op) {
    if (ctx.helper || (ctx.noSend && op !== 'advance')) block('REVIEW_NO_SEND');
    if (ticket.consumed || saved.get(tab) !== ticket) block('FRAME_CHANGED');
    ticket.consumed = true;
    await unchanged(tab, ctx, ticket.data);
    const result = await review({ op, receipt: ticket.receipt, data: ticket.data }, ctx.signal);
    await unchanged(tab, ctx, ticket.data);
    if (op === 'advance' && result?.advanced) history.set(tab, [...ticket.data.history, result.advanced]);
    else if (op === 'send' && result?.intent) sending.set(tab, result.intent);
    else block('REVIEW_UNAVAILABLE');
    saved.delete(tab);
  }
  async function outcome(tab, confirmed) {
    const intent = sending.get(tab);
    sending.delete(tab);
    if (intent && confirmed) await review({ op: 'confirmed', intent }).catch(() => {});
  }
  function mapEdits(snapshot, changes) {
    return changes.map(change => {
      const { ref } = change;
      const row = snapshot.fields.find(x => x.ref === ref || x.refs?.includes(ref));
      if (!row) block('FRAME_CHANGED');
      if (row.kind === 'radio') {
        if (change.checked === false) block('FACT_MANUAL');
        const value = row.options[row.refs.indexOf(ref)];
        if (!value || (change.value != null && change.value !== value)) block('REVIEW_MISMATCH');
        return { ref: row.ref, value };
      }
      return { ref: row.ref, value: change.value ?? change.checked };
    });
  }
  async function write(tab, ctx, changes, perform) {
    if (!changes.length) return perform();
    const snapshot = await read(tab, ctx);
    const start = await begin(tab, ctx, mapEdits(snapshot, changes), snapshot);
    const result = await perform(start);
    await finish(tab, ctx, start);
    return result;
  }
  return { begin, finish, live, ready, commit, read, unchanged, write, mapEdits, outcome };
}
module.exports = { createGuard };
