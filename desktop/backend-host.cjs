// This module is only used by the development utility-process experiment.
// The private channel is never passed to the renderer or to an external page.
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { channel } = require('./backend-channel.cjs');

async function startBackend({ fork, desktop, config, onExit, env }) {
  const epoch = randomUUID();
  const child = fork(path.join(__dirname, 'backend-utility.cjs'), [epoch], {
    serviceName: 'Dayjob backend', ...(env ? { env } : {}),
  });
  let snapshot, stopping, dead = false, ready = false, sequence = 0;
  const release = new Map(), actions = new Map();
  const browser = desktop.browser;
  const link = channel(epoch, message => child.postMessage(message), {
    state(next) {
      if (snapshot && snapshot.version >= next.version) return;
      snapshot = next;
      if (ready) desktop.onSettings(next.preferences);
    },
    notify: item => desktop.notify(item),
    pdf: ({ text, title }) => desktop.letterPdf(text, title),
    awake({ key, on }) {
      if (on && !release.has(key)) release.set(key, desktop.keepAwake());
      if (!on) { release.get(key)?.(); release.delete(key); }
    },
    pages: key => browser.runPages(key),
    name: ({ key, value }) => browser.nameGroup(key, value),
    begin: ({ key, token }) => browser.beginReply(key, token),
    end: ({ key, token }) => browser.endReply(key, token),
    finish: ({ key, value }) => browser.endRun(key, value),
    rest: ({ keys, value }) => browser.restRuns(keys, value),
    wrote: key => actions.get(key)?.(),
    async run({ key, action, input, context, version }, signal) {
      if (stopping || version !== snapshot?.version) throw Object.assign(new Error('The desktop state changed. Read the page again.'), { status: 409 });
      let wrote = false;
      const listeners = new Set();
      actions.set(key, () => { wrote = true; for (const listener of listeners) listener(); });
      const current = async () => {
        signal.throwIfAborted();
        if (wrote || version !== snapshot.version || !await link.call('current', key, { signal, timeout: 5000 })) {
          throw Object.assign(new Error('The reply or application data changed. Read it again before sending.'), { status: 409 });
        }
        signal.throwIfAborted();
      };
      try {
        return await browser.run(action, input, {
          ...context, signal, current, unread: () => wrote,
          heed(fn) { listeners.add(fn); return () => listeners.delete(fn); },
          unanswered: () => { void link.call('unanswered', key).catch(() => {}); },
        });
      } finally {
        actions.delete(key);
        publish(context.run?.key);
      }
    },
  });
  function publish(key) {
    if (!ready || stopping || dead) return;
    const update = { sequence: ++sequence, space: browser.space(), view: browser.view() };
    if (key) Object.assign(update, { key, address: browser.runAddress(key) });
    void link.call('view', update).catch(() => {});
  }
  const exited = new Promise(resolve => child.once('exit', code => {
    dead = true;
    link.dispose();
    for (const stop of release.values()) stop();
    release.clear();
    actions.clear();
    resolve();
    if (!stopping && ready) onExit(code);
  }));
  child.on('message', link.receive);
  const call = (op, args, options) => link.call(op, args, options);
  function close() {
    if (dead) return exited;
    return stopping ??= (async () => {
      try { await call('shutdown', null, { timeout: 3800 }); }
      catch { /* a crashed or wedged instance is never reused */ }
      if (!dead) child.kill();
      await exited;
    })();
  }
  const attachment = kind => ({
    pick: input => call(kind + 'Pick', input),
    async file(id) {
      const item = await call(kind + 'File', id);
      if (!item) return null;
      if (!(item.data instanceof Uint8Array) || item.data.byteLength > 20 * 1024 * 1024) throw new Error('Invalid attachment.');
      return { ...item, data: Buffer.from(item.data) };
    },
  });
  function save(op, key, value) {
    snapshot[key] = value;
    void call(op, value).catch(() => {});
  }
  try {
    const initial = await call('boot', config);
    snapshot = initial;
    ready = true;
  } catch (error) { await close(); throw error; }

  return Object.freeze({
    preferences: () => snapshot.preferences,
    profile: () => snapshot.profile,
    fileNames: () => snapshot.names,
    letterPath: id => call('letterPath', id),
    resumes: attachment('resume'), transcripts: attachment('transcript'),
    track: { applied: input => call('applied', input), posting: url => call('posting', url) },
    signInPlan: () => call('signInPlan'),
    watchSignIn: () => call('watchSignIn'),
    runNow: () => call('runNow', null, { timeout: 3600000 }),
    lastCheck: () => snapshot.lastCheck, lastAttempt: () => snapshot.lastAttempt,
    saveLastCheck: at => save('saveLastCheck', 'lastCheck', at),
    saveAttempt: value => save('saveAttempt', 'lastAttempt', value),
    listen: port => call('listen', port),
    publish, close,
  });
}
module.exports = { startBackend };
