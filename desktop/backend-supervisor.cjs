// Lifetime of the one backend belonging to a desktop window. A factory must
// resolve close() only after its owner is really gone. No command queues:
// new writes during a handover fail, outstanding results belong to one owner.
const offline = () => Object.assign(new Error('Dayjob is offline. Check the result before trying again.'), { status: 503, code: 'BACKEND_OFFLINE' });
const unavailable = error => ['BACKEND_OFFLINE', 'BACKEND_FORK', 'BACKEND_TIMEOUT'].includes(error.code);

function backendSupervisor({ mode, local, utility, onState = () => {} }) {
  const lifetime = new AbortController();
  let current, transition, closing, last, origin;
  let shutdown = false, restarts = 0;
  const state = value => { if (!shutdown) onState(value); };

  async function connect(kind, port, recovery) {
    if (shutdown) throw offline();
    const owner = { kind, dead: false };
    function onExit() {
      owner.dead = true;
      if (shutdown || current !== owner) return;
      current = null;
      state('offline');
      // One recovery in a fresh utility. A second crash switches to the local
      // implementation for this launch. No retry on DB errors or port conflicts.
      const next = restarts++ === 0 ? 'utility' : 'local';
      transition = openOwner(next, portOf(origin), true).then(() => {
        if (current) state(current.kind === 'local' ? 'fallback' : 'recovered');
      }, () => state('failed'));
    }
    const create = kind === 'utility' ? utility : local;
    owner.client = await create({ onExit, recovery, signal: lifetime.signal });
    try {
      if (shutdown) throw offline();
      const url = await owner.client.listen(port);
      if (shutdown || owner.dead || (origin && url !== origin)) throw offline();
      if (new URL(url).hostname !== '127.0.0.1') throw offline();
      origin = url;
      last = owner.client.preferences();
      current = owner;
    } catch (error) {
      await owner.client.close();
      throw error;
    }
  }

  const portOf = url => Number(new URL(url).port || 80);
  async function openOwner(kind, port, recovery) {
    try { await connect(kind, port, recovery); }
    catch (error) {
      if (shutdown || kind === 'local' || !unavailable(error)) throw error;
      await connect('local', port, recovery);
      if (!recovery) state('fallback');
    }
  }

  async function invoke(fn) {
    const owner = current;
    if (!owner || shutdown) throw offline();
    const result = await fn(owner.client);
    if (current !== owner || shutdown) throw offline();
    return result;
  }
  const attachment = key => ({
    pick: input => invoke(client => client[key].pick(input)),
    file: id => invoke(client => client[key].file(id)),
  });
  function close() {
    if (closing) return closing;
    shutdown = true;
    lifetime.abort();
    const owner = current;
    current = null;
    return closing = (async () => {
      await transition?.catch(() => {});
      await owner?.client.close();
    })();
  }

  // The window captures these callbacks once. Never hand out the underlying
  // connection or a function bound to an obsolete utility.
  const facade = Object.freeze({
    get origin() { return origin; },
    mode: () => current?.kind || 'offline',
    preferences: () => current?.client.preferences() ?? last,
    profile: () => current?.client.profile() ?? {},
    fileNames: () => current?.client.fileNames() ?? [],
    fileVersion: () => current?.client.fileVersion?.() ?? current?.client.profile()?.revision ?? 0,
    manage: input => invoke(c => c.manage(input)),
    review: (input,signal) => invoke(c => c.review(input,signal)),
    letterPath: id => invoke(c => c.letterPath(id)),
    resumes: attachment('resumes'), transcripts: attachment('transcripts'),
    track: { applied: input => invoke(c => c.track.applied(input)), posting: url => invoke(c => c.track.posting(url)) },
    cliUpdatePlan: id => invoke(c => c.cliUpdatePlan(id)),
    signInPlan: () => invoke(c => c.signInPlan()),
    watchSignIn: () => invoke(c => c.watchSignIn()),
    runNow: () => invoke(c => c.runNow()),
    lastCheck: () => current?.client.lastCheck(),
    saveLastCheck: at => current?.client.saveLastCheck(at),
    lastAttempt: () => current?.client.lastAttempt(),
    saveAttempt: value => current?.client.saveAttempt(value),
    publish: key => current?.client.publish?.(key),
    close,
  });
  return {
    async open(port) {
      if (transition || shutdown) throw offline();
      transition = openOwner(mode, port, false);
      await transition;
      return facade;
    },
    close,
  };
}

module.exports = { backendSupervisor };
