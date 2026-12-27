import { createApiProvider } from './anthropic-api.mjs';
import { createClaudeCliProvider } from './claude-cli.mjs';
import { createCodexCliProvider } from './codex-cli.mjs';
import { createOpenAiProvider } from './openai-api.mjs';
import { scoringChoice } from './models.mjs';
import { createSignInState, isSignedOut } from '../../claude-sign-in.mjs';

// Picks the provider from settings and scores postings one at a time, so a
// daily run never floods the AI. Failures are counted, not thrown, in batches.
// Failures that would repeat for every posting, so a batch stops at the first.
// Claude Code's sign-in that has expired is one of them (claude-sign-in.mjs).
const FATAL = /API key|(Claude Code|Codex) was not found|rate limit/i;
const fatal = error => Boolean(error?.signedOut) || FATAL.test(error?.message || '') || isSignedOut(error?.message);
const pausedError = () => Object.assign(new Error('AI scoring is paused. Resume it in Dayjob first.'), { status: 409, paused: true });

// signIn: the app's Claude Code 登录过期 state, which the Claude Code provider sets and clears.
export function createScorer({ repo, providers, log = console.warn, signIn = createSignInState() }) {
  const getSettings = () => repo.getSettings();
  // providers: the stand-ins of a test, or a function of ({ getSettings, signIn }) that makes them.
  const available = (typeof providers === 'function' ? providers({ getSettings, signIn }) : providers) || {
    'claude-cli': createClaudeCliProvider({ getSettings, signIn }),
    'anthropic-api': createApiProvider({ getSettings }),
    'codex-cli': createCodexCliProvider({ getSettings }),
    'openai-api': createOpenAiProvider({ getSettings }),
  };
  const closing = new AbortController();
  let queue = Promise.resolve();
  let pending = 0;
  // Pausing stops the posting being scored and holds it, with the rest of
  // every batch, until the user resumes. It survives a restart.
  const saved = repo.getMeta('scoringPaused');
  let paused = Boolean(saved);
  let held = Array.isArray(saved?.ids) ? saved.ids : [];
  let inFlight = null;
  const batches = new Set();
  // Postings in the running batches, and the ones of those already done; two
  // batches asking for the same posting count it once.
  let progress = { ids: new Set(), done: new Set() };
  // The latest scores as they land, numbered, so the app can play each one once.
  let landed = [];
  let landedSeq = 0;

  const provider = () => available[getSettings().ai.provider] || available['claude-cli'];
  const persist = () => repo.setMeta('scoringPaused', paused ? { at: new Date().toISOString(), ids: held } : null);
  function hold(ids) {
    held = [...new Set([...held, ...ids])];
    persist();
  }
  // Every call that answered is logged with what it used, so the cost of
  // scoring can be seen. A log that fails never fails the call.
  function record(kind, reply, startedAt, postingId = null) {
    try {
      repo.logUsage({ kind, postingId, provider: reply.provider, model: reply.model, usage: reply.usage, turns: reply.turns, chars: reply.chars, durationMs: Date.now() - startedAt });
    } catch (error) { log(`[dayjob] usage log: ${error.message}`); }
  }

  async function status(refresh = false) {
    const current = provider();
    return { provider: current.id, ...(await current.status(refresh)), mode: getSettings().ai.scoreMode, resumes: repo.countResumes(), pending,
      paused, held: held.length, progress: batches.size ? { done: progress.done.size, total: progress.ids.size } : null, landed };
  }

  // Each posting is scored against the resume it was matched to by keywords. choice: this one score's own
  // provider, model or effort ({ provider, model, effort }, any of them), which leaves Settings as they are.
  async function scoreNow(postingId, { force = false, choice, user = false } = {}) {
    if (paused) throw pausedError();
    const use = scoringChoice(getSettings().ai, choice || {});
    const chosen = use ? available[use.provider] : provider();
    const posting = repo.postingForScoring(postingId);
    if (!posting) throw new Error('Posting not found.');
    const resume = posting.resumeId ? repo.getResume(posting.resumeId, true) : null;
    if (!resume) throw new Error('Upload a resume before scoring.');
    if (!force) {
      const existing = repo.getScore(postingId, resume.id);
      if (existing) return existing;
    }
    if (use) {
      // Another provider than the one in Settings may not be set up on this computer.
      const state = await chosen.status();
      if (!state.available) throw Object.assign(new Error(state.detail), { status: 409 });
    }
    closing.signal.throwIfAborted();
    const controller = new AbortController();
    inFlight = controller;
    const startedAt = Date.now();
    let result;
    try { result = await chosen.score({ resume: resume.text, posting, signal: controller.signal, user, ...(use ? { use: { model: use.model, effort: use.effort } } : {}) }); }
    catch (error) { throw controller.signal.aborted ? pausedError() : error; }
    finally { if (inFlight === controller) inFlight = null; }
    record('score', result, startedAt, postingId);
    if (repo.postingForScoring(postingId)?.resumeId !== resume.id || !repo.getResume(resume.id)) {
      throw Object.assign(new Error('The resume changed during scoring.'), { status: 409 });
    }
    const saved = repo.saveScore(postingId, resume.id, result);
    landedSeq += 1;
    landed = [...landed, { seq: landedSeq, id: postingId, score: saved.score, verdict: saved.verdict }].slice(-20);
    return saved;
  }

  // Serialized: a manual "score" click waits behind a running batch.
  function enqueue(work) {
    pending += 1;
    const next = queue.then(() => { closing.signal.throwIfAborted(); return work(); }).finally(() => { pending -= 1; });
    queue = next.catch(() => {});
    return next;
  }

  // A batch for a run that is stopped (signal) ends now: the posting it is
  // scoring stops, and the rest wait for a later run.
  // user: the user's own press, which may try Claude Code once while its sign-in is out (claude-sign-in.mjs mayTry).
  async function runBatch(ids, { limit, signal, user = false } = {}) {
    if (!repo.countResumes()) return { scored: 0, failed: 0, skipped: ids?.length || 0, reason: 'no-resume' };
    const max = limit ?? getSettings().ai.maxPerRun;
    const targets = (ids?.length ? ids : repo.unscoredPostingIds(max)).slice(0, max);
    if (paused) {
      hold(targets);
      return { scored: 0, failed: 0, skipped: targets.length, paused: true, results: [] };
    }
    const state = await status();
    if (!state.available && !(state.signedOut && signIn.mayTry({ user }))) {
      return { scored: 0, failed: 0, skipped: targets.length, reason: state.detail, ...(state.signedOut ? { signedOut: true } : {}) };
    }
    let scored = 0;
    let failed = 0;
    let lastError = '';
    const results = [];
    for (const id of targets) progress.ids.add(id);
    let ours = false;
    const stop = () => { if (ours) inFlight?.abort(); };
    signal?.addEventListener('abort', stop, { once: true });
    const stopped = () => ({ scored, failed, skipped: targets.length - scored - failed, cancelled: true, results });
    for (const [index, id] of targets.entries()) {
      if (closing.signal.aborted || signal?.aborted) return stopped();
      try {
        const score = await enqueue(async () => {
          signal?.throwIfAborted();
          ours = true;
          try { return await scoreNow(id); } finally { ours = false; }
        });
        scored += 1;
        results.push({ id, score: score.score });
      } catch (error) {
        if (closing.signal.aborted || signal?.aborted) return stopped();
        if (error.paused) {
          hold(targets.slice(index));
          return { scored, failed, skipped: targets.length - scored - failed, paused: true, results };
        }
        failed += 1;
        log(`[dayjob] scoring ${id}: ${error.message}`);
        // A bad key, a missing CLI or a sign-in that has expired fails every posting the same way.
        if (fatal(error)) return { scored, failed, skipped: targets.length - scored - failed, reason: error.message, results, ...(error.signedOut ? { signedOut: true } : {}) };
        lastError = error.message;
      }
      progress.done.add(id);
    }
    return { scored, failed, skipped: 0, results, ...(failed ? { reason: `${failed} of ${targets.length} could not be scored: ${lastError}` } : {}) };
  }

  return {
    status,
    async close() {
      closing.abort();
      inFlight?.abort();
      await Promise.allSettled([queue, ...batches]);
    },
    get pending() { return pending; },
    get paused() { return paused; },
    // Any other single question for the same provider, outside the scoring
    // queue. kind names it in the usage log.
    async ask({ kind = 'ask', postingId = null, ...request }) {
      const current = provider();
      const state = await current.status();
      if (!state.available && !(state.signedOut && signIn.mayTry())) throw Object.assign(new Error(state.detail), state.signedOut ? { signedOut: true } : {});
      const startedAt = Date.now();
      closing.signal.throwIfAborted();
      const signal = request.signal ? AbortSignal.any([request.signal, closing.signal]) : closing.signal;
      const reply = await current.ask({ ...request, signal, kind });
      record(kind, reply, startedAt, postingId);
      return reply;
    },
    // A single posting asked for while paused waits with the others.
    score: (postingId, options) => enqueue(() => scoreNow(postingId, options)).catch(error => {
      if (error.paused) hold([postingId]);
      throw error;
    }),
    scoreBatch(ids, options) {
      const batch = runBatch(ids, options).finally(() => {
        batches.delete(batch);
        if (!batches.size) progress = { ids: new Set(), done: new Set() };
      });
      batches.add(batch);
      return batch;
    },
    pause() {
      if (!paused) {
        paused = true;
        persist();
      }
      inFlight?.abort();
      return { paused, held: held.length };
    },
    // Hands back the held postings once every batch that was running has
    // settled, so none of them is left behind; ones since dismissed or
    // applied to are dropped.
    async resume() {
      paused = false;
      await Promise.allSettled([...batches]);
      const ids = held.filter(id => ['new', 'saved'].includes(repo.postingForScoring(id)?.status));
      held = [];
      persist();
      return ids;
    },
  };
}
