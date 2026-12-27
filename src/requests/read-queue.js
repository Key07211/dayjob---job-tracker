// Only same-session, in-flight JSON reads share work. An invalidated read
// follows its replacement so a late success OR failure cannot roll back UI.
export function readQueue() {
  const flights = new Map(), waiting = [];
  let active = 0, background = 0, requests = 0, subscribers = 0;
  function forget(item) {
    if (flights.get(item.key) === item) flights.delete(item.key);
  }
  function settle(item, method, value) {
    forget(item);
    for (const listener of item.listeners) listener[method](value);
  }
  async function run(item) {
    active++;
    if (item.background) background++;
    requests++;
    try {
      const value = await item.fetchOnce(item.controller.signal);
      settle(item, 'resolve', value);
    } catch (error) { settle(item, 'reject', error); }
    finally {
      active--;
      if (item.background) background--;
      pump();
    }
  }
  function pump() {
    while (active < 4 && waiting.length) {
      const next = waiting.findIndex(row => !row.background || !background);
      if (next < 0) return;
      const [item] = waiting.splice(next, 1);
      item.started = true;
      void run(item);
    }
  }
  function subscribe(item, signal, resolve, reject) {
    function finish(fn, value) {
      if (!item.listeners.delete(listener)) return;
      signal?.removeEventListener('abort', cancel);
      fn(value);
    }
    const listener = {
      resolve: value => finish(resolve, value), reject: error => finish(reject, error),
      move: next => { finish(() => subscribe(next, signal, resolve, reject)); },
    };
    function cancel() {
      listener.reject(signal.reason);
      if (item.listeners.size) return;
      forget(item);
      if (!item.started) waiting.splice(waiting.indexOf(item), 1);
      item.controller.abort();
    }
    item.listeners.add(listener);
    signal?.addEventListener('abort', cancel, { once: true });
  }
  function make(key, fetchOnce, low) {
    const item = { key, fetchOnce, background: low, controller: new AbortController(), listeners: new Set() };
    waiting.push(item);
    flights.set(key, item);
    return item;
  }
  function read(key, fetchOnce, { signal, low = false } = {}) {
    if (signal?.aborted) return Promise.reject(signal.reason);
    subscribers++;
    const item = flights.get(key) || make(key, fetchOnce, low);
    if (!low && !item.started) item.background = false;
    const promise = new Promise((resolve, reject) => subscribe(item, signal, resolve, reject));
    pump();
    return promise;
  }
  function invalidate(matches = () => true) {
    for (const item of [...flights.values()]) {
      if (!item.started || !matches(item.key)) continue;
      const next = make(item.key, item.fetchOnce, item.background);
      for (const listener of item.listeners) listener.move(next);
      item.controller.abort();
    }
    pump();
  }
  function dispose() {
    waiting.length = 0;
    for (const item of flights.values()) {
      settle(item, 'reject', new DOMException('Session ended', 'AbortError'));
      item.controller.abort();
    }
  }
  return { read, invalidate, dispose, stats: () => ({ active, requests, subscribers, queued: waiting.length }) };
}

export function pollAfter(work, interval) {
  let stopped = false;
  let timer = setTimeout(tick, interval);
  async function tick() {
    try { await work(() => !stopped); } catch { /* next cycle retries */ }
    if (!stopped) timer = setTimeout(tick, interval);
  }
  return () => { stopped = true; clearTimeout(timer); };
}
