// 页面不应答 (page-answers): the Dayjob browser's turn. Every action of Claude, the assistant or an application
// takes the turn, one at a time, so that two never press or type in the same moment. An action may give the
// turn back while it waits for the user (or between two pages it reads) and take it again after.
//
// The turn has a limit of the action's own time: what it has used while it held the turn, not counting the time
// it gave back. Past it the action is late: race() answers 'late' at once (the caller is told and the turn goes on
// to the next one), the action's signal (late) is aborted, so that what it still tries to do to a page is refused
// (browser.cjs halt), and it can no longer take the turn again (away throws).
//
// Plain Node, no Electron: tests/page-answers.test.mjs runs it with short limits.

class LateError extends Error {
  constructor(message) { super(message); this.status = 504; this.silent = true; }
}

function createTurns({ now = () => Date.now() } = {}) {
  let turn = Promise.resolve();
  // Takes the turn; resolves to what gives it back (once; a second call does nothing).
  function take() {
    let release;
    const held = turn;
    turn = new Promise(resolve => { release = resolve; });
    let given = false;
    return held.then(() => () => { if (!given) { given = true; release(); } });
  }
  // A turn for one action, taken. allowed: its limit in ms. onAway(true / false): it gives the turn back / takes it
  // again (browser.cjs counts what works). lateMessage: the words of the error once it is late.
  async function hold({ allowed, onAway = () => {}, lateMessage = 'the action took too long, so the rest of it was not done.' }) {
    const late = new AbortController();
    const release = await take();
    // Its own time starts once it has the turn: the wait for the turn is not its own.
    const clock = { used: 0, since: now(), away: false };
    const spent = () => clock.used + (clock.away ? 0 : now() - clock.since);
    const held = {
      late: late.signal,
      release,
      spent,
      async away(wait) {
        if (late.signal.aborted) throw new LateError(lateMessage);
        clock.used += now() - clock.since;
        clock.away = true;
        onAway(true);
        this.release();
        try { return await wait; } finally {
          const release = await take();
          if (late.signal.aborted) { release(); throw new LateError(lateMessage); } // eslint-disable-line no-unsafe-finally
          this.release = release;
          clock.away = false;
          clock.since = now();
          onAway(false);
        }
      },
      // The action's own work (start: () => promise) against its limit: its value, or 'late' (and late is aborted).
      // What the action did before (a wait for the page to be drawn, a look at it) counts: an action already past
      // its limit is not started at all.
      async race(start) {
        if (!clock.away && spent() >= allowed) { late.abort(); return 'late'; }
        const work = Promise.resolve().then(start);
        let timer = null;
        const overdue = new Promise(resolve => {
          const check = () => {
            if (!clock.away && spent() >= allowed) resolve('late');
            else timer = setTimeout(check, Math.min(1000, Math.max(20, allowed - spent())));
          };
          timer = setTimeout(check, Math.max(20, allowed - spent()));
        });
        work.catch(() => {});
        try {
          const result = await Promise.race([work, overdue]);
          if (result === 'late') late.abort();
          return result;
        } finally { clearTimeout(timer); }
      },
    };
    return held;
  }
  return { take, hold };
}

module.exports = { createTurns, LateError };
