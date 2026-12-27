// One application instance and one SQLite owner per utility. The HTTP token
// and the full settings object stay in this process.
const { randomUUID } = require('node:crypto');
const { channel } = require('./backend-channel.cjs');
const { backendClient } = require('./backend-client.cjs');

const parent = process.parentPort;
const epoch = process.argv[2];
let client, started = false, closing = false, version = 0;
let latest = { sequence: 0, view: null, space: { max: 0, free: 0, open: 0 } };
const tokens = new WeakMap(), pending = new Map(), addresses = new Map();

function snapshot() {
  return { version: ++version, preferences: client.preferences(), profile: client.profile(),
    names: client.fileNames(), lastCheck: client.lastCheck(), lastAttempt: client.lastAttempt() };
}
const push = (op, value) => { if (!closing) void link.call(op, value).catch(() => {}); };
const changed = () => { if (client && !closing) push('state', snapshot()); };

const browser = {
  async run(action, input, options = {}) {
    const { signal, heed, unread, unanswered, ...context } = options;
    signal?.throwIfAborted();
    const key = randomUUID();
    const revision = version;
    pending.set(key, { signal, unread, unanswered, revision });
    const off = heed?.(() => push('wrote', key));
    try {
      return await link.call('run', { key, action, input, context, version: revision }, { signal, timeout: 65 * 60 * 1000 });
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
  runPages: key => link.call('pages', key),
  runAddress: key => addresses.get(key) || '',
  view: () => latest.view,
  space: () => latest.space,
};

const link = channel(epoch, message => parent.postMessage(message), {
  async boot({ dataDir, distDir, jobspyDir, startScheduler }) {
    if (started || closing) throw new Error('Backend already started.');
    started = true;
    const { createApp } = await import('../server/app.mjs');
    const service = await createApp({
      dataDir, distDir, jobspyDir, startScheduler, allowedOrigins: [], browser,
      notify: ({ kind, title, body }) => push('notify', { kind, title, body }),
      onSettings: changed, onFiles: changed,
      letterPdf: async (text, title) => Buffer.from(await link.call('pdf', { text, title })),
      keepAwake() {
        const key = randomUUID();
        push('awake', { key, on: true });
        return () => push('awake', { key, on: false });
      },
    });
    client = backendClient(service);
    if (closing) { await client.close(); throw new Error('Closing.'); }
    return snapshot();
  },
  listen: port => client.listen(port),
  async shutdown() { closing = true; await client?.close(); },
  resumePick: input => client.resumes.pick(input),
  resumeFile: id => client.resumes.file(id),
  transcriptPick: input => client.transcripts.pick(input),
  transcriptFile: id => client.transcripts.file(id),
  letterPath: id => client.letterPath(id),
  posting: url => client.track.posting(url),
  applied: input => client.track.applied(input),
  saveLastCheck: at => client.saveLastCheck(at),
  saveAttempt: value => client.saveAttempt(value),
  signInPlan: () => client.signInPlan(),
  watchSignIn: () => { client.watchSignIn(); },
  async runNow() { await client.runNow(); },
  current(key) {
    const action = pending.get(key);
    return Boolean(action && !closing && version === action.revision && !action.signal?.aborted && !action.unread?.());
  },
  unanswered: key => pending.get(key)?.unanswered?.(),
  view(update) {
    if (update.sequence <= latest.sequence) return;
    latest = update;
    if (update.key) addresses.set(update.key, update.address);
  },
});
parent.on('message', ({ data }) => link.receive(data));
