// Own the private main-side connection to one Electron utility process.
// The private channel is never passed to the renderer or to an external page.
const { randomUUID } = require('node:crypto');
const path = require('node:path');
const { channel } = require('./backend-channel.cjs');

async function startBackend({ fork, desktop, config, onExit, env, signal: lifetime }) {
  lifetime?.throwIfAborted();
  const epoch = randomUUID();
  let child;
  try {
    child = fork(path.join(__dirname, 'backend-utility.cjs'), [epoch], {
      serviceName: 'Dayjob backend', ...(env ? { env } : {}),
    });
  } catch (cause) {
    throw Object.assign(new Error('Dayjob could not start the background process.', { cause }), { code: 'BACKEND_FORK' });
  }
  let snapshot, stopping, dead = false, ready = false, sequence = 0;
  const release = new Map(), actions = new Map();
  const browser = desktop.browser;
  const link = channel(epoch, message => child.postMessage(message), {
    state(next) {
      if (snapshot && snapshot.version > next.version) return;
      snapshot = { ...snapshot, ...next };
      if (ready) desktop.onSettings(next.preferences);
    },
    notify: item => desktop.notify(item),
    pdf: ({ text, title }) => desktop.letterPdf(text, title),
    mailbox(input, signal) {
      if (!desktop.mailbox || !['code','verify','reset','updates'].includes(input?.type)) throw new Error('Invalid mailbox request.');
      return desktop.mailbox(input, { signal });
    },
    awake({ key, on }) {
      if (on && !release.has(key)) release.set(key, desktop.keepAwake());
      if (!on) { release.get(key)?.(); release.delete(key); }
    },
    park: ({ key, value }) => browser.parkRun(key, value),
    acceptAnswers: key => browser.acceptAnswers(key),
    parked: key => browser.parkStatus(key),
    recover: keys => browser.recover(keys),
    pages: key => browser.runPages(key),
    name: ({ key, value }) => browser.nameGroup(key, value),
    begin: ({ key, token }) => browser.beginReply(key, token),
    end: ({ key, token }) => browser.endReply(key, token),
    finish: ({ key, value }) => browser.endRun(key, value),
    rest: ({ keys, value }) => browser.restRuns(keys, value),
    wrote: input => actions.get(input?.key || input)?.(input?.reply, input?.cardId),
    async run({ key, action, input, context, version }, signal) {
      if (stopping) throw new Error('Dayjob is closing.');
      let wrote = false;
      const listeners = new Set();
      actions.set(key, (reply, cardId) => {
        wrote = reply !== 'approve';
        for (const listener of listeners) {
          const matches = !listener.cardId || listener.cardId === cardId;
          listener(matches ? reply : 'message');
        }
      });
      const current = async () => {
        signal.throwIfAborted();
        const valid = await link.call('current', key, { signal, timeout: 5000 });
        if (wrote || stopping || !valid) {
          throw Object.assign(new Error('The reply or application data changed. Read it again before sending.'), { status: 409 });
        }
        signal.throwIfAborted();
      };
      try {
        return await browser.run(action, input, {
          ...context, signal, current, unread: () => wrote,
          heed(fn) {
            listeners.add(fn);
            if (fn.cardId) void link.call('card', { key, id: fn.cardId }).catch(() => {});
            return () => {
              listeners.delete(fn);
              if (fn.cardId) void link.call('card', { key, id: null }).catch(() => {});
            };
          },
          unanswered: () => { void link.call('unanswered', key).catch(() => {}); },
        });
      } finally {
        actions.delete(key);
        publish(context.run?.key);
      }
    },
  });
  // Routine tab broadcasts include many unrelated changes (favicons,
  // pointer activity). Send only a change in the synchronous fields in use.
  let lastView;
  function publish(key) {
    if (!ready || stopping || dead) return;
    // Window teardown must not turn a completed action into a failure
    // (a caller might otherwise retry an already recorded submission).
    let space, view;
    try { space = browser.space(); view = browser.view(); }
    catch { return; }
    const signature = JSON.stringify([space, view]);
    if (!key && lastView === signature) return;
    lastView = signature;
    const update = { sequence: ++sequence, space, view };
    if (key) {
      update.key = key;
      update.address = '';
      try {
        const url = new URL(browser.runAddress(key));
        if (/^https?:$/.test(url.protocol) && !url.username && !url.password) update.address = (url.origin + url.pathname).slice(0, 600);
      } catch { /* no open page */ }
    }
    void link.call('view', update).catch(() => {});
  }
  const exited = new Promise(resolve => child.once('exit', code => {
    dead = true;
    link.dispose();
    for (const stop of release.values()) { try { stop(); } catch { /* already released */ } }
    release.clear();
    actions.clear();
    resolve();
    if (!stopping && ready) onExit(code);
  }));
  child.on('message', link.receive);
  child.on('error', () => {
    link.dispose();
    if (!dead) child.kill();
    // The supervisor only replaces the owner after the exit event.
  });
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
  async function fileCall(op, input) {
    const version = snapshot.version;
    const result = await call(op, input);
    if (stopping || dead || snapshot.version !== version) {
      throw Object.assign(new Error('The application files changed. Check the selection again.'), { status: 409 });
    }
    return result;
  }
  const attachment = kind => ({
    pick: input => fileCall(kind + 'Pick', input),
    async file(id) {
      const item = await fileCall(kind + 'File', id);
      if (!item) return null;
      const limit = (kind === 'resume' ? 8 : 20) * 1024 * 1024;
      if (item.id !== id || !(item.data instanceof Uint8Array) || item.data.byteLength > limit) throw new Error('Invalid attachment.');
      return { ...item, data: Buffer.from(item.data.buffer, item.data.byteOffset, item.data.byteLength) };
    },
  });
  function save(op, key, value) {
    snapshot[key] = value;
    void call(op, value).catch(() => {});
  }
  try {
    const initial = await call('boot', config, { signal: lifetime, timeout: 180000 });
    snapshot = { ...initial, ...snapshot };
    ready = true;
  } catch (error) { await close(); throw error; }

  return Object.freeze({
    preferences: () => snapshot.preferences,
    profile: () => snapshot.profile,
    fileNames: () => snapshot.names,
    fileVersion: () => snapshot.version,
    manage: input => call('manage',input,{timeout:60000}),
    review: (input,signal) => call('review',input,{timeout:42000,signal}),
    letterPath: id => call('letterPath', id),
    resumes: attachment('resume'), transcripts: attachment('transcript'),
    track: { applied: input => call('applied', input), posting: url => call('posting', url) },
    cliUpdatePlan: id => call('cliUpdatePlan', id),
    signInPlan: () => call('signInPlan'),
    watchSignIn: () => call('watchSignIn'),
    runNow: () => call('runNow', null, { timeout: 3600000 }),
    lastCheck: () => snapshot.lastCheck, lastAttempt: () => snapshot.lastAttempt,
    saveLastCheck: at => save('saveLastCheck', 'lastCheck', at),
    saveAttempt: value => save('saveAttempt', 'lastAttempt', value),
    listen: port => call('listen', port, { signal: lifetime }),
    publish, close,
  });
}
module.exports = { startBackend };
