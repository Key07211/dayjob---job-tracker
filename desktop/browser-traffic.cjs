// Opt-in, bounded in-memory counts only. Never retain URLs or request headers.
// These events have no other subscribers. Do not touch the shell's CSP handler
// or the short-lived CDP watchers used to confirm submitted forms.
function measureTraffic(session, uploads) {
  const network = session.webRequest;
  const pending = new Map();
  const groups = Object.create(null);
  let dropped = 0;
  function finish({ id, fromCache }, outcome) {
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    const { bucket, start } = request;
    bucket.active--;
    bucket[outcome]++;
    if (fromCache) bucket.cached++;
    bucket.elapsedMs += Math.round(performance.now() - start);
  }
  network.onBeforeRequest((details, callback) => {
    try {
      uploads?.before(details);
      if (pending.size >= 4096) { dropped++; return; }
      const kind = details.resourceType || 'other';
      const bucket = groups[kind] ??= { started: 0, active: 0, peak: 0, finished: 0, failed: 0, redirected: 0, cached: 0, elapsedMs: 0 };
      finish(details, 'redirected');
      pending.set(details.id, { bucket, start: performance.now() });
      bucket.started++;
      bucket.peak = Math.max(bucket.peak, ++bucket.active);
    } finally { callback({}); }
  });
  network.onBeforeRedirect(details => finish(details, 'redirected'));
  network.onCompleted(details => { uploads?.complete(details); finish(details, 'finished'); });
  network.onErrorOccurred(details => finish(details, 'failed'));
  return {
    snapshot: () => structuredClone({ groups, dropped }),
    dispose() {
      network.onBeforeRequest(null);
      network.onBeforeRedirect(null);
      network.onCompleted(null);
      network.onErrorOccurred(null);
      pending.clear();
    },
  };
}
module.exports = { measureTraffic };
