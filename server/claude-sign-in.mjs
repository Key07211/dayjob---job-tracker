// Claude Code 登录过期: one test for "Claude Code is signed out", shared by scoring, the assistant and every other
// call that goes through the user's Claude Code, and one state for the whole app. The state is set by any call that
// fails that way, and cleared by any call that answers, or by a check that runs no model (claude auth status) and
// shows a new sign-in. The window shows it (a popup with a button that opens a terminal on `claude auth login`), and
// a notification says it once per spell.

// What Claude Code says when it cannot use its sign-in. The second half is the line seen on 2026-12-18:
// "Failed to authenticate: OAuth session expired and could not be refreshed".
export const SIGNED_OUT_WORDS = /not logged in|not signed in|signed out|\/login|Failed to authenticate|OAuth session expired|OAuth token has expired|could not be refreshed|authentication_error/i;
export const isSignedOut = text => SIGNED_OUT_WORDS.test(String(text ?? ''));

// The one sentence every place that meets it ends with (src/dayjob/server-text.js has the Chinese).
export const SIGNED_OUT_SENTENCE = 'Claude Code is signed out: its sign-in has expired. Sign in again to score and use the assistant.';
export const signedOutError = () => Object.assign(new Error(SIGNED_OUT_SENTENCE), { signedOut: true });

// `claude auth status --json`: { loggedIn, configDirectory, ... }. -> { loggedIn: true | false | null, folder }.
// null is "not known" (an old Claude Code, a crash, rubbish), never "signed out".
export function readAuthStatus(stdout) {
  const text = String(stdout ?? '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end < start) return { loggedIn: null, folder: null };
  try {
    const value = JSON.parse(text.slice(start, end + 1));
    if (typeof value?.loggedIn !== 'boolean') return { loggedIn: null, folder: null };
    return { loggedIn: value.loggedIn, folder: typeof value.configDirectory === 'string' ? value.configDirectory : null };
  } catch { return { loggedIn: null, folder: null }; }
}

const FRESH = 5 * 60 * 1000;
const POLL = 4000;
const WATCH = 5 * 60 * 1000;
const RETRY = 30 * 60 * 1000;

// check(): -> { loggedIn: true | false | null, mark, source } with no model; mark changes when the sign-in does (the
// status text and the time its credentials were written), source is the Claude Code that was asked. Claude Code can
// say loggedIn while the sign-in it holds has expired, so after a call that failed, a check only clears the state once
// the mark of the same Claude Code has changed (another Claude Code, chosen in Settings, starts a new comparison), or
// once it said loggedIn false in the spell and now says true (the user's computer on 12-18 said false while out).
// When the check cannot show it (an old Claude Code, a mark that never changes), a real call is let through: the
// user's own press at once, a background run once the last failed call is 30 minutes old (mayTry).
// notify({ by }): once, when a spell starts. onSignedIn({ by }): when it ends.
export function createSignInState({ check = async () => ({ loggedIn: null, mark: '' }), notify = () => {}, onSignedIn = () => {}, now = () => Date.now(), log = () => {},
  freshMs = FRESH, pollMs = POLL, watchMs = WATCH, retryMs = RETRY } = {}) {
  let out = null; // { since, by, userTriedAt, byCall, saidFalse: the Claude Code whose check said loggedIn false }
  let failedAt = 0; // the last call that failed signed out
  let baseline = null; // { source, mark }: the check's answer when the spell started
  let last = null; // { at, loggedIn, mark, source }
  let checking = null;
  let watch = null; // { startedAt, timer }
  let phase = 'idle'; // 'waiting' (after the press), 'timeout' (5 minutes and still out), 'signed-in' (just now)
  let signedInAt = null;

  function signedOut({ by = 'score', user = false } = {}) {
    const call = by !== 'check';
    if (call) failedAt = now();
    if (!out) {
      out = { since: now(), by, userTriedAt: user ? now() : null, byCall: call, saidFalse: null };
      baseline = last && last.loggedIn === true && now() - last.at < 60 * 1000 ? { source: last.source, mark: last.mark } : null;
      signedInAt = null;
      if (phase === 'signed-in') phase = 'idle';
      if (call && baseline === null) void checkNow({ refresh: true, baselineOnly: true });
      try { notify({ by }); } catch (error) { log(`[dayjob] sign-in notice: ${error.message}`); }
      return true;
    }
    if (call) out.byCall = true;
    if (user) out.userTriedAt = now();
    return false;
  }
  function signedIn(by) {
    if (!out) return false;
    out = null;
    baseline = null;
    signedInAt = now();
    if (watch) { clearTimeout(watch.timer); watch = null; phase = 'signed-in'; }
    try { onSignedIn({ by }); } catch (error) { log(`[dayjob] after sign-in: ${error.message}`); }
    return true;
  }
  function apply({ loggedIn, mark, source }, baselineOnly) {
    if (loggedIn === false) {
      if (!baselineOnly) signedOut({ by: 'check' });
      if (out) out.saidFalse = source;
      return;
    }
    if (loggedIn !== true || !out) return;
    // From "not logged in" to "logged in", by the same Claude Code: a new sign-in, whatever the mark.
    if (!out.byCall || out.saidFalse === source) { if (!baselineOnly) signedIn('check'); return; }
    if (baseline === null || baseline.source !== source) { baseline = { source, mark }; return; }
    if (!baselineOnly && mark !== baseline.mark) signedIn('check');
  }
  function checkNow({ refresh = false, baselineOnly = false } = {}) {
    if (!refresh && last && now() - last.at < freshMs) return Promise.resolve(last.loggedIn);
    if (checking) return checking;
    checking = (async () => {
      let result;
      try { result = await check(); } catch (error) { log(`[dayjob] claude auth status: ${error.message}`); result = null; }
      const loggedIn = typeof result?.loggedIn === 'boolean' ? result.loggedIn : null;
      last = { at: now(), loggedIn, mark: String(result?.mark ?? ''), source: String(result?.source ?? '') };
      apply(last, baselineOnly);
      return loggedIn;
    })().finally(() => { checking = null; });
    return checking;
  }
  // After the press on 去终端登录: asks every few seconds, for up to five minutes, whether the sign-in is back.
  function startWatch() {
    if (watch) clearTimeout(watch.timer);
    if (!out) { phase = 'signed-in'; watch = null; return view(); }
    phase = 'waiting';
    const started = now();
    const tick = async () => {
      await checkNow({ refresh: true });
      if (!watch || watch.startedAt !== started) return;
      if (!out) return;
      if (now() - started >= watchMs) { watch = null; phase = 'timeout'; return; }
      watch.timer = setTimeout(tick, pollMs);
      watch.timer.unref?.();
    };
    watch = { startedAt: started, timer: setTimeout(tick, pollMs) };
    watch.timer.unref?.();
    return view();
  }
  function view() {
    return { signedOut: Boolean(out), since: out ? new Date(out.since).toISOString() : null, by: out?.by ?? null,
      userTriedAt: out?.userTriedAt ? new Date(out.userTriedAt).toISOString() : null, phase,
      waitingSince: watch ? new Date(watch.startedAt).toISOString() : null, signedInAt: signedInAt ? new Date(signedInAt).toISOString() : null };
  }
  return {
    get signedOut() { return Boolean(out); },
    // A call through Claude Code failed signed out. by: 'score' | 'assistant' | 'status' | 'ask'; user: the user's own try.
    // -> whether this started the spell.
    failed: signedOut,
    // A call through Claude Code answered.
    answered: () => signedIn('answer'),
    // The user tried while it is signed out (a press that was refused before any call): the popup comes back.
    tried() { if (out) out.userTriedAt = now(); },
    // Whether a call may go to Claude Code while it is out: never while its own check says loggedIn false; the user's
    // own press at once; anything else once the last failed call is retryMs old. A call that answers ends the spell,
    // one that fails stops its batch again (the same spell: no new notice).
    mayTry({ user = false } = {}) {
      if (!out) return true;
      if (last?.loggedIn === false) return false;
      return user || now() - failedAt >= retryMs;
    },
    // Whether Claude Code is signed in, by its own words (no model). refresh: ask now, not from the last answer.
    // Without refresh, an old answer starts a new check and the old one is given back at once.
    check({ refresh = false } = {}) {
      if (refresh) return checkNow({ refresh: true });
      const stale = !last || now() - last.at >= freshMs;
      if (stale && !checking) void checkNow({ refresh: true });
      return Promise.resolve(last?.loggedIn ?? null);
    },
    watch: startWatch,
    stopWatch() { if (watch) { clearTimeout(watch.timer); watch = null; } if (phase === 'waiting') phase = 'idle'; },
    view,
  };
}
