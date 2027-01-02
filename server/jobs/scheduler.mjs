import { message } from '../messages.mjs';
const pad = value => String(value).padStart(2, '0');
export const localDay = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;

// The computer's local wall-clock time of today's run.
export function scheduledAt(time, date) {
  const [hours, minutes] = /^\d{1,2}:\d{2}$/.test(time || '') ? time.split(':').map(Number) : [8, 30];
  const at = new Date(date);
  at.setHours(hours, minutes, 0, 0);
  return at;
}

// The search run: search, score what is new, then update every tracked application. When it runs by itself is
// up to its schedule on the 定时 page (schedules.mjs, which calls daily()); whether postings are still open is
// the posting check's job there, not this run's.
export function createScheduler({ repo, runner, scorer, tracker, notify, now = () => new Date(), log = console.warn }) {
  let closing = false;
  let phase = null;
  let flight = null;
  let probing = null;
  let stopper = null;
  let manual = false;
  let tracking = null, sequence = 0;
  function track() {
    if (tracking) return tracking.promise;
    const controller = new AbortController();
    const previous = flight;
    const task = { id: ++sequence, controller, queued: Boolean(previous) };
    tracking = task;
    task.promise = Promise.resolve().then(async () => {
      const { signal } = controller;
      if (previous && !signal.aborted) {
        let cancel;
        try {
          await Promise.race([previous.catch(() => {}), new Promise(resolve => {
            cancel = resolve;
            signal.addEventListener('abort', cancel, { once: true });
          })]);
        } finally { signal.removeEventListener('abort', cancel); }
      }
      task.queued = false;
      return signal.aborted ? { cancelled: true } : tracker.run({ signal });
    }).finally(() => { tracking = null; });
    return task.promise;
  }

  function summarize(run, scoring, minScore) {
    const strong = (scoring.results || []).filter(item => item.score >= minScore).sort((a, b) => b.score - a.score);
    if (!strong.length && (!run.newCount || ['retry', 'spread'].includes(run.trigger))) return;
    const names = strong.slice(0, 3).map(item => {
      const posting = repo.postingForScoring(item.id);
      return posting ? `${posting.company || ''} ${posting.title} (${item.score})`.trim() : null;
    }).filter(Boolean);
    notify({ kind: 'daily', ...message(repo.getSettings().language, 'daily', { newCount: run.newCount, strong: strong.length, names }), refId: run.id });
  }

  function warning(site, reason, cancelled = false) {
    return { site, source: site, searchId: null, searchName: null, companyId: null, status: cancelled ? 'deferred' : 'error',
      at: now().toISOString(), requests: 0, raw: 0, filtered: 0, known: 0, new: 0, found: 0, hours: null,
      retryAt: null, reason, warnings: [reason], warning: reason, ...(cancelled ? { cancelled } : {}) };
  }

  // A stopped run keeps what it found and skips what is left: the rest of the
  // search, the scoring and the application check.
  async function pipeline({ trigger, searchIds, companyIds, only, track, signal }) {
    const settings = repo.getSettings();
    phase = 'search';
    const daily = trigger === 'schedule';
    const continuation = trigger === 'retry' || trigger === 'spread';
    const started = now();
    if (daily) repo.setMeta('lastDailyRun', { day: localDay(started), startedAt: started.toISOString() });
    const { run, newIds, foundIds } = await runner.run({ trigger, searchIds, companyIds, only, signal, deferReport: true });
    let scoring = { scored: 0, results: [] };
    const mode = settings.ai.scoreMode;
    if (signal.aborted) return { run, scoring: { scored: 0, failed: 0, reason: null }, tracking: null, cancelled: true };
    if (mode === 'auto' || mode === 'saved') {
      phase = 'score';
      try {
        const cap = settings.ai.maxPerRun;
        const date = run.startedAt ? new Date(run.startedAt) : started;
        const spent = cap && trigger !== 'manual' ? repo.runsOn(date)
          .reduce((sum, row) => sum + (row.trigger === 'manual' ? 0 : row.scored), 0) : 0;
        const limit = cap ? Math.max(0, cap - spent) : 0;
        if (!cap || limit) {
          const selection = { savedOnly: mode === 'saved', described: true };
          const priority = repo.unscoredPostingIds(limit, { ...selection, ids: continuation ? foundIds ?? newIds : newIds });
          const backlog = continuation ? [] : repo.unscoredPostingIds(limit, selection);
          const ids = [...new Set([...priority, ...backlog])];
          // An empty list would ask the scorer to load the entire backlog.
          if (ids.length) scoring = await scorer.scoreBatch(limit ? ids.slice(0, limit) : ids, { limit, signal });
        }
        if (scoring.reason && scoring.reason !== 'no-resume') {
          run.detail.push(warning('AI', scoring.reason));
          if (run.status === 'succeeded') run.status = 'partial';
        }
        if (scoring.cancelled) {
          run.detail.push(warning('dayjob', 'Stopped before it finished.', true));
          if (run.status === 'succeeded') run.status = 'partial';
        }
        repo.updateRunScoring(run.id, { scored: scoring.scored, status: run.status, detail: run.detail });
      } catch (error) { log(`[dayjob] scoring: ${error.message}`); }
    }
    if (signal.aborted) return { run: { ...run, scored: scoring.scored }, scoring: { scored: scoring.scored, failed: scoring.failed || 0, reason: null }, tracking: null, cancelled: true };
    let tracking = null;
    if (track) {
      phase = 'track';
      try { tracking = await tracker.run({ signal, postings: false }); } catch (error) { log(`[dayjob] tracking: ${error.message}`); }
      repo.purgeOldPostings(settings.retentionDays);
    }
    summarize(run, scoring, settings.notifications.minScore);
    return { run: { ...run, scored: scoring.scored }, scoring: { scored: scoring.scored, failed: scoring.failed || 0, reason: scoring.reason || null }, tracking };
  }

  // Append explicit requests to the same flight. A tick only observes the
  // queue when it is empty, so a continuation cannot jump a manual run.
  function start(options) {
    async function work() {
      if (closing || options.signal?.aborted) return { cancelled: true };
      const controller = stopper = new AbortController();
      manual = options.trigger === 'manual';
      const relay = () => controller.abort(options.signal.reason);
      options.signal?.addEventListener('abort', relay, { once: true });
      try {
        const result = await pipeline({ ...options, signal: controller.signal });
        if (controller.signal.aborted && options.trigger !== 'manual' && !closing && !controller.signal.reason?.closing) runner.sources?.drop();
        runner.report?.write(result.run);
        return result;
      } finally {
        options.signal?.removeEventListener('abort', relay);
        stopper = null;
        phase = null;
      }
    }
    const next = flight ? flight.then(work, work) : work();
    const current = next.finally(() => { if (flight === current) flight = null; });
    flight = current;
    return current;
  }

  async function daily({ signal, trigger } = {}) {
    const result = await start({ trigger: trigger === 'manual' ? 'manual' : 'schedule', track: true, signal });
    return { state: result.cancelled ? 'stopped' : 'done', newCount: result.run?.newCount || 0, scored: result.scoring?.scored || 0 };
  }

  return {
    get phase() { return phase; },
    get running() { return Boolean(flight); },
    get stopping() { return Boolean(stopper?.signal.aborted); },
    // Stops the running search (manual or daily); false when none is running.
    cancel() {
      if (!stopper || stopper.signal.aborted) return false;
      stopper.abort(Object.assign(new Error('The search was stopped.'), { cancelled: true }));
      return true;
    },
    daily,
    retry() {
      if (flight || closing || probing) return;
      const due = runner.due?.();
      if (due) return start(due);
      const controller = new AbortController();
      const check = runner.checkPages?.(controller.signal);
      if (check) {
        probing = controller;
        return check.then(ready => {
          if (ready && !flight && !closing && !controller.signal.aborted) return start(ready);
        }).finally(() => { probing = null; });
      }
    },
    // The last search schedule was switched off. A run the user started goes on.
    pause() {
      runner.sources?.drop();
      if (stopper && !manual && !stopper.signal.aborted) stopper.abort(Object.assign(new Error('The search was stopped.'), { cancelled: true }));
    },
    close() {
      closing = true;
      probing?.abort();
      stopper?.abort(Object.assign(new Error('Dayjob is closing.'), { closing: true }));
    },
    // searchIds, companyIds: only those searches and followed companies; such a part run leaves the applications alone,
    // as a continuation does.
    runNow: ({ searchIds, companyIds, track = !searchIds?.length && !companyIds?.length } = {}) => start({ trigger: 'manual', searchIds, companyIds, track }),
    track,
    get tracking() {
      return { running: Boolean(tracking), queued: Boolean(tracking?.queued), id: tracking?.id ?? null,
        stopping: Boolean(tracking?.controller.signal.aborted) };
    },
    cancelTracking() {
      if (!tracking || tracking.controller.signal.aborted) return false;
      tracking.controller.abort();
      return true;
    },
    waitSearch: () => flight?.catch(() => {}) ?? Promise.resolve(),
    wait: () => Promise.allSettled([flight, tracking?.promise]),
  };
}
