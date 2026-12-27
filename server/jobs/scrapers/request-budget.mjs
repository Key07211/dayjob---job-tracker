// A request owns both slots or neither. Never park an attempt holding a
// global slot while it waits for another request to the same origin.
export function requestBudget({ now = Date.now, enabled = true } = {}) {
  const waiting = [], busy = new Set(), until = new Map();
  let peak = 0, attempts = 0;
  function reserve(origin) {
    busy.add(origin);
    attempts++;
    peak = Math.max(peak, busy.size);
    return () => { busy.delete(origin); pump(); };
  }
  function pump() {
    while (busy.size < 3) {
      const index = waiting.findIndex(item => !busy.has(item.origin));
      if (index < 0) return;
      const [item] = waiting.splice(index, 1);
      item.signal?.removeEventListener('abort', item.abort);
      const remaining = (until.get(item.origin) || 0) - now();
      if (remaining > 0) {
        item.reject(Object.assign(new Error('HTTP 429 (site cooling down)'), { status: 429, blocked: true }));
        continue;
      }
      item.resolve(reserve(item.origin));
    }
  }
  function acquire(origin, signal) {
    signal?.throwIfAborted();
    if (!enabled) return () => {};
    if (busy.size < 3 && !busy.has(origin) && !(until.get(origin) > now())) return reserve(origin);
    if (waiting.length >= 64) throw Object.assign(new Error('Public request queue is full. Try again later.'), { status: 503 });
    return new Promise((resolve, reject) => {
      const item = { origin, signal, resolve, reject, abort() {
        const index = waiting.indexOf(item);
        if (index >= 0) waiting.splice(index, 1);
        reject(signal.reason);
      } };
      signal?.addEventListener('abort', item.abort, { once: true });
      waiting.push(item);
      pump();
    });
  }
  function cool(origin, ms) {
    for (const [key, time] of until) if (time <= now()) until.delete(key);
    until.set(origin, now() + ms);
  }
  return { acquire, cool, stats: () => ({ attempts, peak, active: busy.size, queued: waiting.length }) };
}

// Two logical workers. Prefer a different board while another is in flight.
export async function checkInOrder(items, key, check) {
  const pending = items.map((item, index) => ({ item, index, source: key(item) }));
  const active = new Set(), output = [];
  async function work() {
    for (;;) {
      const at = pending.findIndex(entry => !active.has(entry.source));
      if (at < 0) return;
      const [{ item, index, source }] = pending.splice(at, 1);
      active.add(source);
      try { output[index] = await check(item); } finally { active.delete(source); }
    }
  }
  await Promise.all([work(), work()]);
  return output;
}
