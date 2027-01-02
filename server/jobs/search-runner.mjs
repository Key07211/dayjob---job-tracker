import { BOARD_SCRAPERS, JOBSPY_SITES, SITE_IDS } from './scrapers/index.mjs';
import { fetchCompanyBoard } from './scrapers/company-boards.mjs';
import { boardQuery, companyJobMatches, passesFilters } from './matching.mjs';
import { postingId } from './normalize.mjs';
import { createTracker } from './tracker.mjs';
import { createSourceState } from './source-state.mjs';
import { jitter } from './scrapers/http-client.mjs';
import { sourcePlan } from './source-quota.mjs';

const COMPANY_DELAY_MS = 800;

// A board answers with its best matches first, and those are much the same from one day to the next. So the jobs
// Dayjob already holds, and those the search's own filters turn away, do not count toward the number a search asks
// for: the search reads on past them, this far at most, until it has that many jobs it did not have.
export const lookPast = wanted => Math.min(200, Math.max(50, wanted * 3));

// Where the jobs a run found went, each job once however many searches found it.
const OUTCOME = { new: 'listed', saved: 'saved', dismissed: 'removed', applied: 'applied' };
const emptyTotals = () => ({ seen: new Set(), outcome: { new: 0, listed: 0, saved: 0, removed: 0, applied: 0, duplicates: 0 } });
function tally(totals, stored) {
  if (totals.seen.has(stored.id)) return;
  totals.seen.add(stored.id);
  totals.outcome[stored.isNew ? 'new' : stored.duplicate ? 'duplicates' : OUTCOME[stored.was] || 'listed'] += 1;
}

// The shared HTTP client, for one run: its requests and its waits end as soon as the run is stopped.
function stoppable(http, signal) {
  if (!signal) return http;
  return {
    request: (url, options = {}) => http.request(url, { ...options, signal }),
    sleep: ms => new Promise((resolve, reject) => {
      if (signal.aborted) { reject(signal.reason); return; }
      const stop = () => reject(signal.reason);
      signal.addEventListener('abort', stop, { once: true });
      http.sleep(ms, signal).then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
    }),
  };
}

// Runs every enabled search on its boards, then every followed company board,
// and stores what it finds. One run at a time; a second request joins it.
// Stopping a run (its signal) keeps what was already found.
export function createSearchRunner({ repo, http: sharedHttp, bridge, browserSearch, now = () => new Date(),
  sources = createSourceState({ repo, now }), log = console.warn }) {
  const tracker = createTracker({ repo, http: sharedHttp, now, log, sources });
  const guarded = sources.guard(sharedHttp);
  let active = null;
  // Sources searched so far in the running search: each search on each site, then each company board.
  let progress = null;

  const entryFor = (site, { search, company, asked, engine }) => ({
    source: (search || company).name + ' · ' + site, site, searchId: search?.id ?? null, searchName: search?.name ?? null,
    companyId: company?.id ?? null, engine, status: 'ok', asked: asked ?? null, found: null, new: null,
    reason: null, retryAt: null, warnings: [],
  });

  async function searchOne({ search, site, asked }, detail, totals, newIds, work) {
    const { http, signal, stopped, trigger } = work;
    const browser = browserSearch && ['google', 'zip_recruiter'].includes(site);
    const engine = browser ? 'browser' : BOARD_SCRAPERS[site] ? 'native' : 'jobspy';
    const entry = entryFor(site, { search, asked, engine });
    const current = sources.state(site);
    if (stopped.has(site) || current.status === 'limited') {
      sources.defer(site, search.id);
      detail.push({ ...entry, status: 'deferred', reason: current.reason, retryAt: current.retryAt });
      return;
    }
    const input = { keywords: boardQuery(search.keywords), location: search.location, distance: search.distance,
      hoursOld: site === 'linkedin' ? sources.hoursOld(search) : search.hoursOld, jobType: search.jobType,
      isRemote: search.isRemote, country: search.country, resultsWanted: asked, known: id => repo.holdsPosting(site, id),
      rejects: item => !passesFilters(item, search), lookPast: lookPast(asked) };
    const options = { signal, log: message => log('[dayjob] ' + message) };
    try {
      let result;
      if (browser) {
        const resume = sources.waitingFor(site) === search.id ? current.tabId : null;
        result = await browserSearch(site, input, { signal, resume, trigger });
      } else if (BOARD_SCRAPERS[site]) {
        if (site === 'linkedin' && work.nextLinkedIn > +now()) await http.sleep(work.nextLinkedIn - +now());
        result = await BOARD_SCRAPERS[site].search(input, { http, ...options });
      } else if (JOBSPY_SITES.includes(site)) {
        work.bridge ??= bridge();
        result = await work.bridge.search(site, input, options);
      } else throw new Error('Unknown site ' + site);
      entry.warnings = result.warnings || [];
      if (result.postings?.length || (!result.status && !result.limited)) {
        entry.found = entry.new = 0;
        for (const item of result.postings) {
          if (!passesFilters(item, search)) continue;
          const stored = repo.upsertPosting(item, search.id);
          tally(totals, stored);
          if (stored.recheck && totals.rechecks.size < 8) totals.rechecks.add(stored.id);
          entry.found++;
          if (stored.isNew) { entry.new++; newIds.add(stored.id); }
        }
      }
      if (result.limited) throw result.limited;
      if (result.status) {
        entry.status = result.status;
        entry.reason = result.reason;
        if (entry.status === 'waiting') stopped.add(site);
      }
      sources.complete(site, search, entry.status, entry.reason, result.tabId);
    } catch (error) {
      if (signal?.aborted) return;
      entry.reason = error.message;
      if ((site === 'linkedin' && (sources.state(site).status === 'limited' || [429, 999, 403].includes(error.status)))
        || (site === 'glassdoor' && error.status === 403)) {
        if (site === 'glassdoor') sources.limit(site, error);
        stopped.add(site);
        sources.defer(site, search.id);
        Object.assign(entry, { status: 'limited', retryAt: sources.state(site).retryAt, blocked: true });
      } else {
        Object.assign(entry, { status: 'error', error: error.message, blocked: Boolean(error.blocked) });
        sources.complete(site, search, entry.status, entry.reason);
      }
    }
    if (site === 'linkedin') work.nextLinkedIn = +now() + jitter([20, 40]);
    detail.push(entry);
    repo.touchSearch(search.id);
  }

  async function companies(list, searches, detail, totals, newIds, { http, signal }) {
    for (const [index, company] of list.entries()) {
      if (signal?.aborted) return;
      if (index) { try { await http.sleep(COMPANY_DELAY_MS); } catch { return; } }
      const entry = entryFor(company.ats, { company, engine: 'native' });
      try {
        const since = now().toISOString();
        const jobs = await fetchCompanyBoard(company, { http, signal, log: message => log(`[dayjob] ${message}`) });
        let kept = 0;
        let fresh = 0;
        const seenIds = [];
        for (const item of jobs) {
          seenIds.push(postingId(item));
          const matches = searches.filter(search => companyJobMatches(item, search, now()));
          if (!matches.length) continue;
          // The first search to store it says whether the job is new; the others only add their name to it.
          const stored = repo.upsertPostingWithSearches(item, matches.map(search => search.id));
          tally(totals, stored);
          if (stored.recheck && totals.rechecks.size < 8) totals.rechecks.add(stored.id);
          kept += 1;
          if (stored.isNew) { fresh += 1; newIds.add(stored.id); }
        }
        const closed = repo.markUnseenCompanyJobsClosed(company.ats, company.slug, seenIds, since);
        detail.push({ ...entry, found: kept, new: fresh, listed: jobs.length, closed: closed.length });
        sources.complete(company.ats, null, 'ok');
      } catch (error) {
        if (signal?.aborted) return;
        detail.push({ ...entry, status: 'error', reason: error.message, error: error.message });
        sources.complete(company.ats, null, 'error', error.message);
      }
      if (progress) progress.done += 1;
    }
  }

  // searchIds, companyIds: only these searches and these followed companies; with neither, everything that is switched on.
  async function execute({ trigger, searchIds, companyIds, only, signal }) {
    const http = stoppable(guarded, signal);
    const runId = repo.startRun('search', trigger);
    const detail = [];
    const totals = emptyTotals();
    const newIds = new Set();
    totals.rechecks = new Set();
    const enabled = repo.listSearches().filter(search => search.enabled);
    // Each board's number is divided among every enabled search, so a search run on its own asks for what it asks for in the daily run.
    const plan = sourcePlan(repo.getSettings().sources, enabled, SITE_IDS);
    const some = Boolean(searchIds?.length || companyIds?.length);
    const searches = some ? enabled.filter(search => searchIds?.includes(search.id)) : enabled;
    const boards = only ? [] : repo.listCompanies().filter(company => company.enabled && (!some || companyIds?.includes(company.id)));
    const tasks = searches.flatMap(search => search.sites.map(site => ({ site, search, asked: plan.forSearch(search.id)[site] })))
      .filter(({ site, search, asked }) => asked && (!only || only[site]?.includes(search.id)));
    // A missed search gets the next chance, even when the first request is refused again.
    for (const site of new Set(tasks.map(task => task.site))) {
      sources.begin(site, trigger);
      const pending = sources.state(site).pendingSearchIds;
      const waiting = sources.waitingFor(site);
      for (const task of tasks.filter(item => item.site === site)) {
        const pos = pending.indexOf(task.search.id);
        task.priority = task.search.id === waiting ? -1 : pos < 0 ? Infinity : pos;
      }
    }
    tasks.sort((a, b) => a.priority - b.priority);
    const work = { http, signal, trigger, stopped: new Set() };
    progress = { done: 0, total: tasks.length + boards.length };
    try {
      for (const task of tasks) {
        if (signal?.aborted) break;
        await searchOne(task, detail, totals, newIds, work);
        progress.done++;
      }
      if (!signal?.aborted) work.bridge?.finish?.();
      // A company's jobs are kept when they match any enabled search, whichever searches this run asked the boards for.
      await companies(boards, enabled, detail, totals, newIds, { http, signal });
      for (const id of totals.rechecks) {
        if (signal?.aborted) break;
        if (!work.stopped.has(repo.getPosting(id)?.site)) await tracker.recheckSource(id, signal);
      }
    } catch (error) {
      if (!signal?.aborted) detail.push({ source: 'dayjob', error: error.message });
    }
    const failures = detail.filter(entry => entry.error || (entry.status && entry.status !== 'ok')).length;
    let status = !detail.length ? 'succeeded' : failures === detail.length ? 'failed' : failures ? 'partial' : 'succeeded';
    if (status === 'failed' && detail.some(entry => entry.found || ['waiting', 'limited', 'deferred'].includes(entry.status))) status = 'partial';
    if (!enabled.length) detail.push({ source: 'dayjob', warning: 'No enabled searches yet.' });
    // A stopped run counts as part done, and says so.
    if (signal?.aborted) {
      detail.push({ source: 'dayjob', warning: 'Stopped before it finished.', cancelled: true });
      if (status === 'succeeded') status = 'partial';
    }
    // found: the different jobs this run came across; a job two searches found counts once.
    const run = repo.finishRun(runId, { status, found: totals.seen.size, newCount: totals.outcome.new, detail, outcome: totals.outcome });
    return { run, newIds: [...newIds] };
  }

  return {
    due: sources.due,
    get active() { return Boolean(active); },
    get progress() { return active && progress ? { ...progress } : null; },
    run(options = {}) {
      if (!active) active = execute({ trigger: options.trigger || 'manual', only: options.only, searchIds: options.searchIds, companyIds: options.companyIds, signal: options.signal }).finally(() => { active = null; progress = null; });
      return active;
    },
  };
}
