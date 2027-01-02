// One SQLite owner. Only the main process has the other end of this
// channel. No API keys, vault contents or HTTP token go into a snapshot.
const { randomUUID } = require('node:crypto');
const { channel } = require('./backend-channel.cjs');
const { backendClient } = require('./backend-client.cjs');

const parent = process.parentPort;
const epoch = process.argv[2];
let client, started = false, closing = false, version = 0;
let latest = { sequence: 0, view: null, space: { max: 0, free: 0, open: 0 } };
const tokens = new WeakMap(), pending = new Map(), addresses = new Map();

function snapshot() {
  return { version, preferences: client.preferences(), profile: client.profile(),
    names: client.fileNames(), lastCheck: client.lastCheck(), lastAttempt: client.lastAttempt() };
}
const push = (op, value) => { if (!closing) void link.call(op, value).catch(() => {}); };
let previous;
function changed(files = false) {
  if (!client || closing) return;
  const preferences = client.preferences();
  const profile = client.profile();
  const different = JSON.stringify(profile) !== JSON.stringify(previous.profile);
  if (!files && !different && JSON.stringify(preferences) === JSON.stringify(previous.preferences)) return;
  if (different || files) version++;
  const next = { version, preferences, ...(different ? { profile } : {}), ...(files ? { names: client.fileNames() } : {}) };
  previous = { ...previous, ...next };
  // The renderer can ask to fill a form as soon as a save returns. Let
  // the main process install this revision first. A disconnected window
  // must not make an already committed file look like a failed upload.
  return link.call('state', next).then(() => true, () => false);
}

const browser = {
  preflight: true,
  async run(action, input, options = {}) {
    const { signal, heed, unread, unanswered, ...context } = options;
    signal?.throwIfAborted();
    if (closing) throw new Error('Dayjob is closing.');
    const key = randomUUID();
    const revision = version;
    const listener = reply => push('wrote', { key, reply, cardId: listener.cardId });
    pending.set(key, { signal, unread, unanswered, listener });
    const off = heed?.(listener);
    try {
      return await link.call('run', { key, action, input, context, version: revision }, { signal, settleOnStop: true, timeout: 65 * 60 * 1000 });
    } finally { off?.(); pending.delete(key); }
  },
  beginReply(key, signal) {
    const token = randomUUID();
    tokens.set(signal, token);
    push('begin', { key, token });
  },
  endReply(key, signal) { push('end', { key, token: tokens.get(signal) }); tokens.delete(signal); },
  endRun(key, value) { addresses.delete(key); push('finish', { key, value }); },
  nameGroup: (key, value) => push('name', { key, value }),
  restRuns: (keys, value) => push('rest', { keys, value }),
  parkRun: (key, value) => push('park', { key, value }),
  acceptAnswers: key => link.call('acceptAnswers', key, { timeout: 5000 }),
  parkStatus: key => link.call('parked', key, { timeout: 5000 }),
  recover: keys => link.call('recover', keys, { timeout: 15000 }),
  runPages: key => link.call('pages', key),
  runAddress: key => addresses.get(key) || '',
  view: () => latest.view,
  space: () => latest.space,
};

// Only send the selected bytes, never a pooled backing buffer. Bound
// the payload on the sending side as well as at the destination.
async function fileFor(kind, id, maxMiB) {
  const item = await client[kind].file(id);
  if (!item) return null;
  if (item.id !== id || !Buffer.isBuffer(item.data) || item.data.length > maxMiB * 1024 * 1024) {
    throw new Error('Invalid attachment.');
  }
  if (item.data.buffer.byteLength !== item.data.byteLength) return { ...item, data: Uint8Array.from(item.data) };
  return item;
}

const link = channel(epoch, message => parent.postMessage(message), {
  async boot({ dataDir, distDir, jobspyDir, startScheduler, recovery, cliDiscovery, portPatience }) {
    if (started || closing) throw new Error('Backend already started.');
    started = true;
    const { createApp } = await import('../server/app.mjs');
    const service = await createApp({
      dataDir, distDir, jobspyDir, startScheduler, recovery, cliDiscovery, portPatience, allowedOrigins: [], browser,
      mailbox: (input, { signal } = {}) => link.call('mailbox', input, { signal, timeout: 25000 }),
      notify: ({ kind, title, body }) => push('notify', { kind, title, body }),
      onSettings: () => changed(), onFiles: () => changed(true), onProfile: () => changed(),
      letterPdf: async (text, title) => Buffer.from(await link.call('pdf', { text, title })),
      keepAwake() {
        const key = randomUUID();
        push('awake', { key, on: true });
        return () => push('awake', { key, on: false });
      },
    });
    client = backendClient(service);
    if (closing) { await client.close(); throw new Error('Closing.'); }
    previous = snapshot();
    return previous;
  },
  manage: input => client.manage(input),
  review: (input,signal) => client.review(input,signal),
  listen: port => client.listen(port),
  async shutdown() { closing = true; await client?.close(); },
  resumePick: input => client.resumes.pick(input),
  resumeFile: id => fileFor('resumes', id, 8),
  transcriptPick: input => client.transcripts.pick(input),
  transcriptFile: id => fileFor('transcripts', id, 20),
  letterPath: id => client.letterPath(id),
  posting: url => client.track.posting(url),
  applied: input => client.track.applied(input),
  saveLastCheck: at => client.saveLastCheck(at),
  saveAttempt: value => client.saveAttempt(value),
  cliUpdatePlan: id => client.cliUpdatePlan(id),
  signInPlan: () => client.signInPlan(),
  watchSignIn: () => { client.watchSignIn(); },
  async runNow() { await client.runNow(); },
  card({ key, id }) {
    const action = pending.get(key);
    if (action) action.listener.cardId = id;
  },
  current(key) {
    const action = pending.get(key);
    return Boolean(action && !closing && !action.signal?.aborted && !action.unread?.());
  },
  unanswered: key => pending.get(key)?.unanswered?.(),
  view(update) {
    if (update.sequence <= latest.sequence) return;
    latest = { sequence: update.sequence, space: update.space, view: update.view };
    if (update.key) {
      if (addresses.size >= 100 && !addresses.has(update.key)) addresses.delete(addresses.keys().next().value);
      addresses.set(update.key, update.address);
    }
  },
});
parent.on('message', ({ data }) => link.receive(data));
