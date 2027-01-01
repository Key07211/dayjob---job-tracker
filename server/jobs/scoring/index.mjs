import { createApiProvider } from './anthropic-api.mjs';
import { createClaudeCliProvider } from './claude-cli.mjs';
import { createCodexCliProvider } from './codex-cli.mjs';
import { createAgentCliProvider, createGeminiCliProvider } from './gemini-cli.mjs';
import { serviceStatus, unavailable } from './availability.mjs';
import { createChatProvider } from './chat-api.mjs';
import { createOpenAiProvider } from './openai-api.mjs';
import { effortFor, modelFor, scoringChoice } from './models.mjs';
import { createSignInState, isSignedOut } from '../../claude-sign-in.mjs';

// Failures that would repeat for every posting, so a batch stops at the first.
// Claude Code's sign-in that has expired is one of them (claude-sign-in.mjs).
const FATAL = /API key|(Claude Code|Codex) was not found|rate limit|usage limit|out of credit/i;
const fatal = error => Boolean(error?.signedOut) || FATAL.test(error?.message || '') || isSignedOut(error?.message);
const pausedError = () => Object.assign(new Error('AI scoring is paused. Resume it in Dayjob first.'), { status: 409, paused: true });

// signIn: the app's Claude Code 登录过期 state, which the Claude Code provider sets and clears.
export function createScorer({ repo, providers, detectCodex, scoringAgent, agentPrompts, cliUpdates, dataDir, log = console.warn, signIn = createSignInState(), now = () => new Date() }) {
  const getSettings = () => repo.getSettings();
  const during = cliUpdates?.during || ((id, work) => work());
  // providers: stand-ins, or a factory with the same dependencies as the built-in providers.
  const available = (typeof providers === 'function' ? providers({ getSettings, signIn, now }) : providers) || {
    'claude-cli': createClaudeCliProvider({ getSettings, signIn, now, cliUpdates }),
    'anthropic-api': createApiProvider({ getSettings, now }),
    'codex-cli': createCodexCliProvider({ getSettings, now, cliUpdates, detect: detectCodex }),
    'gemini-cli': createGeminiCliProvider({ ...scoringAgent, getSettings, now, cliUpdates }),
    'antigravity-cli': createAgentCliProvider({ ...scoringAgent, id: 'antigravity-cli', getSettings, now, dataDir, cliUpdates,
      agent: scoringAgent ? undefined : agentPrompts?.['antigravity-cli'] }),
    'openai-api': createOpenAiProvider({ getSettings, now }),
    'gemini-api': createChatProvider({ id: 'gemini-api', getSettings, now }),
    'compatible-api': createChatProvider({ id: 'compatible-api', getSettings, now }),
  };
  const closing = new AbortController();
  const running = new Map();
  const waiting = new Set();
  const questions = new Set();
  const pending = () => running.size + waiting.size;
  const saved = repo.getMeta('scoringPaused');
  let paused = Boolean(saved);
  let held = Array.isArray(saved?.ids) ? saved.ids : [];
  const batches = new Set();
  // Postings in the running batches, and the ones of those already done; two
  // batches asking for the same posting count it once.
  let progress = { ids: new Set(), done: new Set() };
  // The latest scores as they land, numbered, so the app can play each one once.
  let landed = [];
  let landedSeq = 0;

  const provider = (id = getSettings().ai.provider) => available[id];
  const mayRetryLogin = (channel, state, user) => channel?.id === 'claude-cli' && state.signedOut && signIn.mayTry({ user });
  const persist = () => repo.setMeta('scoringPaused', paused ? { at: now().toISOString(), ids: held } : null);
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
    return { provider: current?.id ?? getSettings().ai.provider, ...(await serviceStatus(current, refresh)), mode: getSettings().ai.scoreMode, resumes: repo.countResumes(), pending: pending(),
      paused, held: held.length, progress: batches.size ? { done: progress.done.size, total: progress.ids.size } : null, landed };
  }

  // A slot belongs to one posting. Its callers share both the answer and the
  // failure, even if the pool is full. A different resume or explicit choice must wait.
  function choiceFor(job, ai) {
    const use = scoringChoice(ai, job.choice || {});
    const { provider, model, effort } = use || ai;
    return { use, key: JSON.stringify([provider, modelFor(provider, model), effortFor(provider, model, effort)]) };
  }

  function join(job, call, ai) {
    if (job.force || !call.resumeId || call.controller.signal.aborted) return;
    try {
      if (repo.postingForScoring(job.id)?.resumeId !== call.resumeId) return;
      const { use, key } = choiceFor(job, ai);
      if (use && key !== call.key) {
        // Only an explicit choice can override the model already scoring this resume.
        job.force = true;
        return;
      }
      waiting.delete(job);
      call.jobs.add(job);
    } catch (error) {
      waiting.delete(job);
      job.reject(error);
    }
  }

  async function scoreNow(job, call, ai) {
    const { id, force, user } = job;
    const { use, key } = choiceFor(job, ai);
    const chosen = provider(use?.provider ?? ai.provider);
    const posting = repo.postingForScoring(id);
    if (!posting) throw new Error('Posting not found.');
    const resume = posting.resumeId ? repo.getResume(posting.resumeId, true) : null;
    if (!resume) throw new Error('Upload a resume before scoring.');
    if (!force) {
      const existing = repo.getScore(id, resume.id);
      if (existing) return existing;
    }
    call.resumeId = resume.id;
    call.key = key;
    const state = await serviceStatus(chosen);
    if (!state.available && (use || !mayRetryLogin(chosen, state, user))) throw unavailable(state);
    const { signal } = call.controller;
    signal.throwIfAborted();
    const startedAt = Date.now();
    call.sent = true;
    const result = await during(use?.provider ?? ai.provider, () => chosen.score({ resume: resume.text, posting, signal, user,
      ...(use ? { use: { model: use.model, effort: use.effort } } : {}) }));
    record('score', result, startedAt, id);
    signal.throwIfAborted();
    if (repo.postingForScoring(id)?.resumeId !== resume.id || !repo.getResume(resume.id)) {
      throw Object.assign(new Error('The resume changed during scoring.'), { status: 409 });
    }
    const saved = repo.saveScore(id, resume.id, result);
    landed = [...landed, { seq: ++landedSeq, id, score: saved.score, verdict: saved.verdict }].slice(-20);
    return saved;
  }

  // Fill one place per turn. An immediate provider failure can stop its batch
  // before another send, and a single request gets first pick of a free place.
  let scheduled = false;
  function schedule() {
    if (scheduled || !waiting.size || paused || closing.signal.aborted) return;
    scheduled = true;
    setImmediate(() => {
      scheduled = false;
      if (!waiting.size || paused || closing.signal.aborted) return;
      const ai = getSettings().ai;
      if (running.size >= (ai.parallel ?? 4)) return;
      let next;
      for (const job of waiting) {
        if (running.has(job.id)) continue;
        next ??= job;
        if (!job.batch) { next = job; break; }
      }
      if (!next) return;
      waiting.delete(next);
      const call = { controller: new AbortController(), jobs: new Set([next]), sent: false };
      running.set(next.id, call);
      const finish = (error, score) => {
        running.delete(next.id);
        for (const job of call.jobs) {
          if (call.sent && job.batch) job.batch.probed = true;
          if (error) job.reject(call.controller.signal.reason ?? error);
          else job.resolve(score);
        }
        schedule();
      };
      call.promise = scoreNow(next, call, ai).then(score => finish(null, score), finish);
      for (const job of waiting) if (job.id === next.id) join(job, call, ai);
      schedule();
    });
  }

  function enqueue(id, options) {
    if (closing.signal.aborted) return Promise.reject(closing.signal.reason);
    if (paused) return Promise.reject(pausedError());
    const job = { id, ...options, ...Promise.withResolvers() };
    waiting.add(job);
    const call = running.get(id);
    if (call) join(job, call, getSettings().ai);
    schedule();
    return job.promise;
  }

  function dropWaiting(batch) {
    for (const job of waiting) {
      if (job.batch !== batch) continue;
      waiting.delete(job);
      job.resolve(null);
    }
  }

  // An overlapping batch or a single score may still need the same answer.
  function cancel(batch) {
    dropWaiting(batch);
    for (const call of running.values()) {
      for (const job of call.jobs) {
        if (job.batch !== batch) continue;
        if (call.jobs.size === 1) call.controller.abort();
        else { call.jobs.delete(job); job.resolve(null); }
      }
    }
  }

  function stopAll(reason) {
    for (const job of waiting) job.reject(reason);
    waiting.clear();
    for (const call of running.values()) call.controller.abort(reason);
  }

  async function runBatch(batch, { signal, user = false }) {
    const { unfinished } = batch;
    const total = unfinished.size;
    const results = [];
    let failed = 0, lastError = '', fatalError;
    const stopped = () => closing.signal.aborted || signal?.aborted || batch.paused;
    const report = extra => ({ scored: results.length, failed, skipped: total - results.length - failed, results, ...extra });
    const interrupted = () => report(batch.paused ? { paused: true } : { cancelled: true });
    if (stopped()) return interrupted();
    const channel = provider();
    const state = await serviceStatus(channel);
    if (stopped()) return interrupted();
    if (!state.available && !mayRetryLogin(channel, state, user)) {
      return { scored: 0, failed: 0, skipped: total, reason: state.detail, serviceReason: state.reason, ...(state.signedOut ? { signedOut: true } : {}) };
    }

    const stop = () => cancel(batch);
    signal?.addEventListener('abort', stop, { once: true });
    // Keep only a small window of requests queued, even for an unlimited run.
    const ids = unfinished.values();
    async function worker(probe = false) {
      while (!stopped() && !fatalError && !(probe && batch.probed)) {
        const { value: id, done } = ids.next();
        if (done) return;
        try {
          const score = await enqueue(id, { batch, user });
          if (!score) return;
          results.push({ id, score: score.score });
        } catch (error) {
          if (stopped()) return;
          failed += 1;
          lastError = error.message;
          log(`[dayjob] scoring ${id}: ${lastError}`);
          if (!fatalError && fatal(error)) {
            fatalError = error;
            dropWaiting(batch);
          }
        }
        unfinished.delete(id);
        progress.done.add(id);
      }
    }
    try {
      // A cache hit says nothing about whether the provider is working.
      await worker(true);
      if (!stopped() && !fatalError) await Promise.all(Array.from({ length: Math.min(8, unfinished.size) }, () => worker()));
    } finally { signal?.removeEventListener('abort', stop); }
    if (stopped()) return interrupted();
    if (fatalError) return report({ reason: fatalError.message, ...(fatalError.signedOut ? { signedOut: true } : {}) });
    return report(failed ? { reason: `${failed} of ${total} could not be scored: ${lastError}` } : {});
  }

  const scoringTasks = () => [...running.values(), ...batches].map(item => item.promise);

  // Other questions use the same provider outside the scoring pool. Closing
  // also waits for their cancellation before the repository goes away.
  async function ask({ kind = 'ask', postingId = null, ...request }) {
    closing.signal.throwIfAborted();
    const current = provider();
    const state = await serviceStatus(current);
    if (!state.available && !mayRetryLogin(current, state, false)) throw unavailable(state);
    const startedAt = Date.now();
    closing.signal.throwIfAborted();
    const signal = request.signal ? AbortSignal.any([request.signal, closing.signal]) : closing.signal;
    const reply = await during(current.id, () => current.ask({ ...request, signal, kind }));
    record(kind, reply, startedAt, postingId);
    return reply;
  }

  return {
    status,
    async reviewAsk(id, request) {
      const channel = available[id];
      if (!channel?.ask || id === 'codex-cli') throw new Error('REVIEW_UNAVAILABLE');
      return during(id, () => channel.ask({ ...request, kind: 'review' }));
    },
    // Pickers can check a scoring provider without changing the selected one.
    async providerStatus(id, refresh = false) {
      const state = await serviceStatus(provider(id), refresh);
      return { available: Boolean(state.available), signedOut: Boolean(state.signedOut),
        ...(!state.available ? { reason: state.reason, detail: state.detail } : {}) };
    },
    async close() {
      closing.abort();
      stopAll(closing.signal.reason);
      await Promise.allSettled([...scoringTasks(), ...questions]);
    },
    get pending() { return pending(); },
    get paused() { return paused; },
    async ask(request) {
      const task = ask(request);
      questions.add(task);
      try { return await task; } finally { questions.delete(task); }
    },
    // A single posting asked for while paused waits with the others.
    score(postingId, options) {
      if (paused) hold([postingId]);
      return enqueue(postingId, options);
    },
    async scoreBatch(ids, options = {}) {
      if (!repo.countResumes()) return { scored: 0, failed: 0, skipped: ids?.length || 0, reason: 'no-resume' };
      const max = options.limit ?? getSettings().ai.maxPerRun;
      const targets = ids?.length ? [...new Set(ids)] : repo.unscoredPostingIds(max);
      const unfinished = new Set(max ? targets.slice(0, max) : targets);
      if (paused) {
        hold(unfinished);
        return { scored: 0, failed: 0, skipped: unfinished.size, paused: true, results: [] };
      }
      const batch = { unfinished, signal: options.signal };
      batches.add(batch);
      for (const id of unfinished) progress.ids.add(id);
      try {
        batch.promise = runBatch(batch, options);
        return await batch.promise;
      } finally {
        batches.delete(batch);
        if (!batches.size) progress = { ids: new Set(), done: new Set() };
      }
    },
    pause() {
      // Preserve the immediate response's count, but persist the whole queue
      // before aborting: provider cleanup can finish in any order.
      const before = held.length;
      if (!paused) {
        paused = true;
        const ids = [];
        for (const batch of batches) {
          if (batch.signal?.aborted) continue;
          batch.paused = true;
          for (const id of batch.unfinished) ids.push(id);
        }
        for (const [id, call] of running) if ([...call.jobs].some(job => !job.batch)) ids.push(id);
        for (const job of waiting) if (!job.batch) ids.push(job.id);
        hold(ids);
        stopAll(pausedError());
      }
      return { paused, held: before };
    },
    // Hands back the held postings once every batch that was running has
    // settled, so none of them is left behind; ones since dismissed or
    // applied to are dropped.
    async resume() {
      await Promise.allSettled(scoringTasks());
      paused = false;
      const ids = held.filter(id => ['new', 'saved'].includes(repo.postingForScoring(id)?.status));
      held = [];
      persist();
      return ids;
    },
  };
}
