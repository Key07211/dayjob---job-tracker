// Ownership only. Each producer retains its existing queue and cancellation
// policy. Include follow-up work (e.g. an application creating a bill) in drain.
export function taskRegistry() {
  const pending = new Map();
  function follow(kind, work) {
    const promise = Promise.resolve(work);
    pending.set(promise, kind);
    const settled = () => pending.delete(promise);
    promise.then(settled, settled);
    return promise;
  }
  async function drain() {
    while (pending.size) await Promise.allSettled([...pending.keys()]);
  }
  function counts() {
    const result = {};
    for (const kind of pending.values()) result[kind] = (result[kind] || 0) + 1;
    return result;
  }
  return { follow, drain, counts };
}
