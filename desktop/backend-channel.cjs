// Private, ordered MessagePort between the main process and one utility.
// There is no renderer channel, dynamic target lookup or retry path.
const offline = () => Object.assign(new Error('Dayjob backend disconnected.'), { status: 503, code: 'BACKEND_OFFLINE' });
const timeoutError = () => Object.assign(new Error('Dayjob operation timed out.'), { status: 504, code: 'BACKEND_TIMEOUT' });
const MAX_MS = 65 * 60 * 1000;

function channel(epoch, send, handlers) {
  const outbound = new Map(), inbound = new Map();
  let closed = false, issued = 0, accepted = 0;
  function post(kind, id, fields) {
    if (closed) throw offline();
    send({ version: 1, epoch, kind, id, ...fields });
  }
  function call(op, args, { timeout = 30000, signal, settleOnStop = false } = {}) {
    return new Promise((resolve, reject) => {
      if (closed) throw offline();
      signal?.throwIfAborted();
      const id = ++issued;
      const ms = Math.min(MAX_MS, timeout);
      const finish = (error, value) => {
        if (!outbound.delete(id)) return;
        clearTimeout(timer);
        signal?.removeEventListener('abort', abort);
        if (error) reject(error); else resolve(value);
      };
      const cancel = error => {
        if (!outbound.has(id)) return;
        try { post('cancel', id); } catch { /* already gone */ }
        finish(error);
      };
      // A browser stop must reach the page immediately. Once dispatched,
      // a submit may still have a receipt to deliver to the original caller.
      const abort = () => {
        if (!settleOnStop) return cancel(signal.reason);
        try { post('stop', id); } catch { finish(offline()); }
      };
      const timer = setTimeout(() => cancel(timeoutError()), ms);
      outbound.set(id, finish);
      signal?.addEventListener('abort', abort, { once: true });
      try { post('request', id, { op, args, deadline: Date.now() + ms }); }
      catch (error) { finish(error); }
    });
  }

  function receive(message) {
    if (closed || message?.version !== 1 || message.epoch !== epoch) return;
    const { kind, id, op, args, deadline } = message;
    if (!Number.isSafeInteger(id) || id < 1) return;
    if (kind === 'result') {
      const error = message.error;
      outbound.get(id)?.(error ? Object.assign(new Error(error.message), error) : null, message.value);
      return;
    }
    if (kind === 'cancel' || kind === 'stop') {
      const operation = inbound.get(id);
      if (operation) {
        if (kind === 'cancel') operation.clear();
        operation.controller.abort();
      }
      return;
    }
    // Requests are ordered on one port, results are independent. Reject
    // duplicates even after their operation has already left the map.
    if (kind !== 'request' || id <= accepted) return;
    accepted = id;
    const controller = new AbortController();
    const { signal } = controller;
    const ms = Number.isFinite(deadline) ? Math.min(MAX_MS, deadline - Date.now()) : 0;
    const timer = setTimeout(() => { clear(); controller.abort(); }, Math.max(1, ms));
    inbound.set(id, { controller, clear });
    function clear() { clearTimeout(timer); inbound.delete(id); }
    void (async () => {
      try {
        if (!(ms > 0)) throw timeoutError();
        if (typeof op !== 'string' || !Object.hasOwn(handlers, op)) throw new Error('Unsupported backend operation.');
        const value = await handlers[op](args, signal);
        if (inbound.has(id)) post('result', id, { value });
      } catch (error) {
        if (!closed && inbound.has(id)) {
          const { message, status, code, silent, choices, ends, always, why, question, parked } = error || {};
          try { post('result', id, { error: { message: message || 'Operation failed.', status, code, silent, choices, ends, always, why, question, parked } }); }
          catch { dispose(); }
        }
      } finally { clear(); }
    })();
  }
  function dispose() {
    closed = true;
    for (const finish of outbound.values()) finish(offline());
    for (const { controller, clear } of inbound.values()) { clear(); controller.abort(); }
  }
  return { call, receive, dispose, size: () => inbound.size + outbound.size };
}

module.exports = { channel };
