// The desktop owns OAuth. The renderer receives only a connection state.
// Backend requests are limited to a site's approved code or link, or events
// for open applications. No operation exposes a token or a general inbox.
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
const { authorize, renew, configuration, failure } = require('./authorize.cjs');

function createMailbox({ safeStorage, file, open, request = fetch, now = Date.now, timeoutMs }) {
  let pending = null;
  let refresh = null;
  let generation = new AbortController();
  let connection = randomUUID();
  let closed = false;
  const protectedStorage = () => {
    try {
      return (
        safeStorage.isEncryptionAvailable() &&
        (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend?.() !== 'basic_text')
      );
    } catch {
      return false;
    }
  };
  function load() {
    try {
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data.mode === 'off' || data.mode === 'claude') return { source: data.mode };
      if (!protectedStorage()) throw failure('storage');
      const account = JSON.parse(safeStorage.decryptString(Buffer.from(data.protected, 'base64')));
      return { ...configuration(account), refresh: account.refresh };
    } catch (error) {
      return error.code === 'ENOENT' ? { source: 'claude' } : { source: 'off', error: 'storage' };
    }
  }

  let account = load();
  function persist(next) {
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      const data = { mode: next.source };
      if (!['off', 'claude'].includes(next.source)) {
        if (!protectedStorage()) throw failure('storage');
        const keep = { ...configuration(next), refresh: next.refresh };
        data.protected = safeStorage.encryptString(JSON.stringify(keep)).toString('base64');
      }
      fs.writeFileSync(temporary, JSON.stringify(data), { mode: 0o600, flag: 'wx' });
      fs.renameSync(temporary, file);
      account = next;
    } catch {
      try {
        fs.unlinkSync(temporary);
      } catch {
        /* not created */
      }
      throw failure('storage');
    }
  }

  const state = (error = account.error) => ({
    source: account.source,
    connected: Boolean(account.refresh && !account.error),
    canConnect: protectedStorage(),
    pending: Boolean(pending),
    ...(error ? { error } : {}),
  });
  function replace(next) {
    persist(next);
    generation.abort();
    generation = new AbortController();
    connection = randomUUID();
    refresh = null;
  }
  async function control(input) {
    if (closed) return state('closed');
    try {
      switch (input?.action) {
        case 'state':
          return state();
        case 'disconnect':
        case 'legacy':
          pending?.abort();
          replace({ source: input.action === 'legacy' ? 'claude' : 'off' });
          return state();
        case 'cancel':
          pending?.abort();
          return state();
        case 'connect': {
          if (pending) return state('busy');
          if (!protectedStorage()) return state('storage');
          const attempt = new AbortController();
          pending = attempt;
          try {
            const next = await authorize(configuration(input), { open, request, now, signal: attempt.signal, timeoutMs });
            if (closed || attempt.signal.aborted) throw failure('cancelled');
            replace(next);
          } finally {
            pending = null;
          }
          return state();
        }
        default:
          return state('invalid');
      }
    } catch (error) {
      return state(error.mailError || 'service');
    }
  }

  function refreshed(lifetime) {
    lifetime.throwIfAborted();
    if (!refresh) {
      const task = renew(account, { request, now, signal: lifetime })
        .then(next => {
          lifetime.throwIfAborted();
          persist(next);
          return next;
        })
        .finally(() => {
          if (refresh === task) refresh = null;
        });
      refresh = task;
    }
    return refresh;
  }

  async function read(input, { signal } = {}) {
    signal?.throwIfAborted();
    if (closed || generation.signal.aborted) throw failure('closed');
    const source = account.source;
    if (input?.connection && input.connection !== connection) return { source, status: 'unavailable' };
    if (source === 'claude' || source === 'off') return { source, status: account.error ? 'unavailable' : source };
    const lifetime = generation.signal;
    try {
      const stop = AbortSignal.any([lifetime, signal, AbortSignal.timeout(20000)].filter(Boolean));
      if (account.error) return { source, status: 'needs-auth' };
      const current = account;
      const needsRefresh = !current.access || current.expires <= now() + 60000;
      const session = needsRefresh ? await refreshed(lifetime) : current;
      const { readMailbox } = require('./read.cjs');
      const readOnce = entry => readMailbox(input, entry, { request, signal: stop, now });
      let result;
      try {
        result = await readOnce(session);
      } catch (error) {
        if (error.mailError !== 'login' || needsRefresh) throw error;
        stop.throwIfAborted();
        result = await readOnce(account === current ? await refreshed(lifetime) : account);
      }
      stop.throwIfAborted();
      return { source, ...result, ...(result.status === 'not-found' ? { connection } : {}) };
    } catch (error) {
      signal?.throwIfAborted();
      if (!lifetime.aborted && ['login', 'permission'].includes(error.mailError)) {
        account.error = 'login';
        return { source, status: 'needs-auth' };
      }
      return { source, status: 'unavailable' };
    }
  }
  return {
    control,
    read,
    close() {
      closed = true;
      pending?.abort();
      generation.abort();
    },
  };
}

module.exports = { createMailbox };
