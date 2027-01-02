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
  let phase = null;
  let flight = null;
  let stopper = null;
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
    if (!run.newCount && !strong.length) return;
    const names = strong.slice(0, 3).map(item => {
      const posting = repo.postingForScoring(item.id);
      return posting ? `${posting.company || ''} ${posting.title} (${item.score})`.trim() : null;
    }).filter(Boolean);
    notify({ kind: 'daily', ...message(repo.getSettings().language, 'daily', { newCount: run.newCount, strong: strong.length, names }), refId: run.id });
  }

  // A stopped run keeps what it found and skips what is left: the rest of the
  // search, the scoring and the application check.
  async function pipeline({ trigger, searchIds, companyIds, only, track, signal }) {
    const settings = repo.getSettings();
    phase = 'search';
    const { run, newIds } = await runner.run({ trigger, searchIds, companyIds, only, signal });
    let scoring = { scored: 0, results: [] };
    const mode = settings.ai.scoreMode;
    if (signal.aborted) return { run, scoring: { scored: 0, failed: 0, reason: null }, tracking: null, cancelled: true };
    if (mode === 'auto' || mode === 'saved') {
      phase = 'score';
      try {
        // auto: today's new postings first, then any older ones still unscored.
        // saved: only the saved jobs that are still unscored.
        const backlog = repo.unscoredPostingIds(settings.ai.maxPerRun, { savedOnly: mode === 'saved' });
        const ids = mode === 'auto' ? [...new Set([...newIds, ...backlog])] : backlog;
        // An empty list would make scoreBatch fall back to every unscored job.
        if (ids.length) scoring = await scorer.scoreBatch(ids, { limit: settings.ai.maxPerRun, signal });
        if (scoring.reason && scoring.reason !== 'no-resume') {
          run.detail.push({ source: 'AI', warning: scoring.reason });
          if (run.status === 'succeeded') run.status = 'partial';
        }
        if (scoring.cancelled) {
          run.detail.push({ source: 'dayjob', warning: 'Stopped before it finished.', cancelled: true });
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

  function start(options) {
    if (flight) return flight;
    stopper = new AbortController();
    flight = pipeline({ ...options, signal: stopper.signal }).finally(() => { flight = null; phase = null; stopper = null; });
    return flight;
  }

  // The run its schedule asks for: after a search the user started has ended, with the applications updated.
  // signal: stops it (the 定时 page's stop). -> { newCount, scored, state: 'done' | 'stopped' }
  async function daily({ signal } = {}) {
    if (flight) await flight.catch(() => {});
    if (signal?.aborted) return { state: 'stopped', newCount: 0, scored: 0 };
    const current = now();
    repo.setMeta('lastDailyRun', { day: localDay(current), startedAt: current.toISOString() });
    const run = start({ trigger: 'schedule', track: true });
    const onStop = () => { if (stopper && !stopper.signal.aborted) stopper.abort(Object.assign(new Error('The search was stopped.'), { cancelled: true })); };
    signal?.addEventListener('abort', onStop, { once: true });
    try {
      const result = await run;
      return { state: result.cancelled ? 'stopped' : 'done', newCount: result.run?.newCount || 0, scored: result.scoring?.scored || 0 };
    } finally { signal?.removeEventListener('abort', onStop); }
  }

  return {
    get phase() { return phase; },
    get running() { return Boolean(flight); },
    get stopping() { return Boolean(stopper?.signal.aborted); },
    // Stops the running search (manual or daily); false when none is running.
    cancel() {
      if (!flight || stopper.signal.aborted) return false;
      stopper.abort(Object.assign(new Error('The search was stopped.'), { cancelled: true }));
      return true;
    },
    daily,
    retry(only) {
      if (flight || tracking) return;
      only ??= runner.due?.();
      if (only) return start({ trigger: 'retry', only, track: false });
    },
    // Manual runs search and score; the daily run also updates applications.
    // searchIds, companyIds: only those searches and followed companies; such a part run leaves the applications alone.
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
