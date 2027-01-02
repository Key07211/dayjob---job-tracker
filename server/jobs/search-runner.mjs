import { DESKTOP_ONLY } from './scrapers/browser-search.mjs';
import { BOARD_SCRAPERS, BROWSER_SITES, SITE_IDS } from './scrapers/index.mjs';
import { fetchCompanyBoard } from './scrapers/company-boards.mjs';
import { COMPANY_DELAY_MS, followLinks, followNames, noteBoardRefusal } from './company-follow.mjs';
import { boardQuery, companyJobMatches, passesFilters } from './matching.mjs';
import { postingId } from './normalize.mjs';
import { createTracker } from './tracker.mjs';
import { sourcePlan } from './source-quota.mjs';
import { createSourceState, refusal } from './source-state.mjs';
import { createSearchReport } from './search-report.mjs';
import { readLinkedInPage } from './scrapers/linkedin.mjs';
import { jitter } from './scrapers/http-client.mjs';

// A board answers with its best matches first, and those are much the same from one day to the next. So the jobs
// Dayjob already holds, and those the search's own filters turn away, do not count toward the number a search asks
// for: the search reads on past them, this far at most, until it has that many jobs it did not have.
export const lookPast = wanted => Math.min(200, Math.max(50, wanted * 3));

// Where the jobs a run found went, each job once however many searches found it.
const OUTCOME = { new: 'listed', saved: 'saved', dismissed: 'removed', applied: 'applied', unconfirmed: 'unconfirmed' };
const emptyTotals = () => ({ seen: new Set(), outcome: { new: 0, listed: 0, saved: 0, removed: 0, applied: 0, unconfirmed: 0, duplicates: 0 } });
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

const LI = 'linkedin';

function entryFor({ site, search, company, asked }, now) {
  const name = search?.name || company?.name;
  return {
    ...(BROWSER_SITES.includes(site) ? { engine: 'browser' } : {}),
    source: name ? name + ' · ' + site : site, site, searchId: search?.id ?? null, searchName: search?.name ?? null,
    companyId: company?.id ?? null, ...(asked ? { asked } : {}), status: 'ok', at: now().toISOString(),
    requests: 0, raw: 0, filtered: 0, known: 0, new: 0, found: 0, hours: null, retryAt: null, reason: null, warnings: [],
  };
}

// The transport counts physical attempts, including retries. Simple injected
// clients that do not implement onRequest still count once per call.
function counted(http, entry) {
  return { ...http, request(url, options) {
    let attempts = 0;
    entry.requests++;
    return http.request(url, { ...options, retry429: false, onRequest() { if (attempts++) entry.requests++; } });
  } };
}

export function createSearchRunner({ repo, http: sharedHttp, browserSearch, now = () => new Date(),
  sources = createSourceState({ repo, now }), log = console.warn }) {
  const tracker = createTracker({ repo, http: sharedHttp, now, log, sources });
  const report = createSearchReport({ repo, sources, log });
  let active = null;
  let progress = null;

  // No run record for a tick that only looked. A solved page starts a normal
  // continuation, including scoring, with just the remaining work on that site.
  async function checkPages(signal) {
    for (const site of BROWSER_SITES) {
      if (signal.aborted) return;
      const check = sources.waiting(site);
      if (!check) continue;
      const { pending, tabId, pages } = check;
      try {
        if (check.obsolete) {
          sources.clearWait(site);
          await browserSearch.discard(site, tabId);
          continue;
        }
        const result = await browserSearch.probe(site, tabId, signal);
        if (signal.aborted) return;
        if (result.gone) sources.clearWait(site);
        if (result.ready) {
          pending[0] = { ...pending[0], resume: tabId, pages };
          return { trigger: 'retry', only: { [site]: pending } };
        }
      } catch { /* the page may still be loading */ }
    }
  }

  async function description(item, http = sources.guard(sharedHttp, 'explicit')) {
    if (item.site !== LI) return item;
    const page = await readLinkedInPage(item.externalId, http);
    repo.storeDetail(item.id, page);
    if (page.description) sources.detailDone();
    return repo.getPosting(item.id);
  }

  async function execute({ trigger = 'manual', searchIds, companyIds, only, signal, deferReport }) {
    const http = stoppable(sources.guard(sharedHttp, 'run'), signal);
    const runId = repo.startRun('search', trigger);
    const totals = emptyTotals();
    const newIds = new Set(), filled = new Set(), rechecks = new Set(), stopped = new Set();
    const enabled = repo.listSearches().filter(search => search.enabled);
    const plan = sourcePlan(repo.getSettings().sources, enabled, SITE_IDS);
    const some = Boolean(searchIds?.length || companyIds?.length);
    const searches = some ? enabled.filter(search => searchIds?.includes(search.id)) : enabled;
    const full = !some && !only && !signal?.aborted && (trigger === 'manual' || trigger === 'schedule');
    const added = full ? followLinks(repo, log) : new Set();
    const byName = full && trigger === 'schedule';
    const follow = { ...entryFor({ site: 'companies' }, now), site: null, kind: 'follow', looked: 0 };
    const boards = only ? [] : repo.listCompanies().filter(company => company.enabled && (!some || companyIds?.includes(company.id)));
    const tasks = searches.flatMap(search => search.sites.flatMap(site => {
      const saved = only?.[site]?.find(item => item.id === search.id);
      if (only && !saved) return [];
      const asked = saved?.asked ?? plan.forSearch(search.id)[site];
      return asked ? [{ site, search, asked, cursor: saved?.cursor, wide: saved?.wide, resume: saved?.resume, pagesLeft: saved?.pages }] : [];
    }));
    // A manual request can target a search whose share rounded down to zero.
    if (trigger === 'manual' && !tasks.length && !boards.length && searches[0]?.sites.length) {
      tasks.push({ site: searches[0].sites[0], search: searches[0], asked: 1 });
    }
    // The interrupted search owns the page even if a later run added earlier searches.
    if (only) tasks.sort((a, b) => Boolean(b.resume) - Boolean(a.resume));
    const linked = tasks.filter(task => task.site === LI);
    const others = tasks.filter(task => task.site !== LI);
    const useLinked = trigger === 'schedule' || linked.length > 0 || Boolean(only?.[LI]);
    if (useLinked) sources.plan(LI, linked, trigger);
    for (const site of new Set(others.map(task => task.site))) {
      sources.plan(site, others.filter(task => task.site === site), trigger);
    }
    const companies = boards.map(company => ({ company, site: company.ats }));
    const ordered = [...linked, ...others, ...companies];
    progress = { done: 0, total: ordered.length };
    const listed = new Set();
    const queued = new Set(useLinked ? repo.pendingDetails().map(item => item.id) : []);
    const options = { signal, log: message => log('[dayjob] ' + message) };

    function record(entry, stored) {
      tally(totals, stored);
      if (stored.recheck && rechecks.size < 8) rechecks.add(stored.id);
      entry.found++;
      if (stored.isNew) { entry.new++; newIds.add(stored.id); }
      else entry.known++;
    }

    function fail(task, error, remaining) {
      const { site, entry } = task;
      entry.reason = error.message;
      entry.blocked = Boolean(error.blocked);
      if (refusal(site, error.status)) {
        if (site !== LI) sources.limit(site, error, trigger, remaining.filter(other => other.site === site));
        stopped.add(site);
        Object.assign(entry, { status: 'limited', at: now().toISOString(), retryAt: sources.state(site).retryAt, blocked: true });
      } else {
        Object.assign(entry, { status: 'error', error: error.message });
        sources.complete(site, task, entry, trigger);
      }
    }

    let browserDeferred = null;
    async function searchBoard(task, remaining, input, store) {
      const { site, entry } = task;
      const pages = task.pagesLeft || [];
      let resume = task.resume;
      const prior = sources.waiting(site);
      if (prior?.obsolete) {
        sources.clearWait(site);
        await browserSearch.discard(site, prior.tabId);
      }
      if (resume) sources.clearWait(site);
      function held(result) {
        entry.warnings.push(...(result.warnings || []));
        if (!result.status) return false;
        entry.status = result.status;
        entry.reason = result.reason || null;
        if (result.status === 'waiting') {
          entry.tabId = result.tabId;
          sources.waitFor(site, result.tabId, remaining.filter(other => other.site === site), pages);
          stopped.add(site);
        } else {
          if (result.status === 'deferred') browserDeferred = result;
          sources.complete(site, task, entry, trigger);
        }
        return true;
      }
      if (!browserSearch) return held({ status: 'unavailable', reason: DESKTOP_ONLY });
      if (browserDeferred) return held(browserDeferred);
      if (!pages.length) {
        const result = await browserSearch(site, input, { signal, resume });
        if (prior && !resume && result.tabId !== prior.tabId) sources.clearWait(site);
        if (!resume && (!prior || prior.obsolete) && result.status !== 'deferred') entry.requests++;
        resume = undefined;
        if (held(result)) return true;
        for (const item of result.postings) {
          entry.raw++;
          const stored = store(item);
          if (stored?.isNew) pages.push(stored.id);
        }
      }
      entry.listDone = true;
      while (pages.length) {
        signal?.throwIfAborted();
        const id = pages[0];
        try {
          const item = repo.postingForScoring(id);
          if (item) {
            const result = await browserSearch.detail(item, { signal, resume });
            if (!resume) entry.requests++;
            if (result.status === 'waiting' || result.status === 'deferred') return held(result);
            if (result.detail) {
              repo.storeDetail(id, result.detail);
              if (result.detail.description) filled.add(id);
            } else entry.warnings.push(result.reason || 'Could not read a job page.');
          }
        } catch (error) {
          if (signal?.aborted) throw error;
          entry.warnings.push('Could not read a job page.');
        }
        resume = undefined;
        pages.shift();
      }
      return false;
    }

    async function searchOne(task, remaining) {
      const { search, site, asked } = task;
      const entry = task.entry = entryFor(task, now);
      const store = item => {
        try {
          if (!passesFilters(item, search)) { entry.filtered++; return; }
          // A list snippet must not replace a full description on a later sighting.
          if (BROWSER_SITES.includes(site) && item.description && repo.holdsPosting(site, item.externalId)) {
            item = { ...item, description: null };
          }
          const stored = site === LI ? repo.storeCard(item, search.id) : repo.upsertPosting(item, search.id);
          if (site === LI) listed.add(stored.id);
          record(entry, stored);
          return stored;
        } catch { entry.warnings.push('Skipped an unreadable posting.'); }
      };
      entry.hours = sources.hoursOld(search, site, task.wide);
      const input = { keywords: boardQuery(search.keywords), location: search.location, distance: search.distance,
        hoursOld: entry.hours, jobType: search.jobType, isRemote: search.isRemote, country: search.country, resultsWanted: asked,
        known: id => {
          const key = postingId({ site, externalId: id });
          return (site === LI && (listed.has(key) || queued.has(key))) || repo.holdsPosting(site, id);
        },
        rejects: item => !passesFilters(item, search), lookPast: lookPast(asked) };
      try {
        let result;
        if (BOARD_SCRAPERS[site]) {
          result = await BOARD_SCRAPERS[site].search({ ...input, fetchDescription: false,
            cursor: task.cursor, onPage: cursor => sources.page(task, cursor), onPosting: store,
            onRaw: () => entry.raw++, onFiltered: () => entry.filtered++ }, { http: counted(http, entry), ...options });
        } else if (BROWSER_SITES.includes(site)) {
          if (await searchBoard(task, remaining, input, store)) {
            repo.touchSearch(search.id);
            return;
          }
          result = {};
        } else throw new Error('Unknown site ' + site);
        entry.warnings.push(...(result.warnings || []));
        if (result.limited) throw result.limited;
        entry.listDone = true;
        sources.complete(site, task, entry);
      } catch (error) {
        if (signal?.aborted) {
          if (!entry.found) delete task.entry;
          else entry.status = 'deferred';
          return;
        }
        fail(task, error, remaining);
      }
      repo.touchSearch(search.id);
    }

    async function companyBoard(task) {
      const { company, site } = task;
      const entry = task.entry = entryFor(task, now);
      try {
        const jobs = await fetchCompanyBoard(company, { http: counted(http, entry), ...options, onName(name) {
          if (company.addedBy && name && name !== company.name) {
            repo.renameCompany(company.id, name);
            entry.source = name + ' · ' + site;
          }
        } });
        if (company.addedBy === 'link') repo.finishLinkCheck(company, 200);
        const seenIds = [];
        entry.listed = entry.raw = jobs.length;
        for (const item of jobs) {
          try {
            seenIds.push(postingId(item));
            const matches = enabled.filter(search => companyJobMatches(item, search));
            if (!matches.length) { entry.filtered++; continue; }
            record(entry, repo.upsertPostingWithSearches(item, matches.map(search => search.id)));
          } catch { entry.warnings.push('Skipped an unreadable posting.'); }
        }
        entry.closed = jobs.incomplete ? 0 : repo.markUnseenCompanyJobsClosed(site, company.slug, seenIds, entry.at).length;
        if (jobs.incomplete) entry.warnings.push('Skipped an unreadable posting.');
        sources.complete(site, task, entry);
      } catch (error) {
        if (signal?.aborted) delete task.entry;
        else {
          if (company.addedBy === 'link') repo.finishLinkCheck(company, error.status);
          noteBoardRefusal(repo, now, error);
          fail(task, error, []);
        }
      }
    }
    const deferred = new Map();
    function defer(task, spread = false) {
      if (!deferred.has(task.site)) deferred.set(task.site, sources.state(task.site));
      const row = deferred.get(task.site);
      task.entry = { ...entryFor(task, now), status: spread ? 'spread' : 'deferred', found: null,
        reason: spread ? null : row.reason, retryAt: row.retryAt };
    }

    async function otherSites() {
      const lastBoard = others.findLast(task => BROWSER_SITES.includes(task.site));
      for (const [index, task] of others.entries()) {
        if (signal?.aborted) return;
        if (stopped.has(task.site)) defer(task);
        else await searchOne(task, others.slice(index));
        if (task === lastBoard || (lastBoard && signal?.aborted)) {
          try { await browserSearch?.finish?.(); } catch { /* desktop closed */ }
        }
        progress.done++;
      }
      for (const [index, task] of companies.entries()) {
        if (signal?.aborted) return;
        if (stopped.has(task.site)) defer(task);
        else {
          if (index) await http.sleep(COMPANY_DELAY_MS);
          await companyBoard(task);
        }
        progress.done++;
      }
      if (byName && !signal?.aborted) {
        await followNames({ repo, now, signal, http: counted(http, follow), afterBoard: companies.length > 0, entry: follow, added });
      }
    }

    function detailEntry(searchId) {
      const task = ordered.find(task => task.site === LI && task.search?.id === searchId && task.entry?.status === 'ok');
      if (task) return task.entry;
      let pages = ordered.find(task => task.pages);
      if (!pages) {
        pages = { site: LI, pages: true, entry: entryFor({ site: LI }, now) };
        ordered.push(pages);
      }
      return pages.entry;
    }

    async function linkedIn() {
      if (sources.postponed) {
        const spread = sources.state(LI).status !== 'limited';
        for (const task of linked) { defer(task, spread); progress.done++; }
        return;
      }
      let first = true;
      const canStart = () => !sources.refusal && (trigger === 'manual' || !sources.full());
      while (linked.length && !signal?.aborted) {
        const task = linked[0];
        if (!first && canStart()) await http.sleep(jitter([20, 40]));
        if (canStart()) {
          first = false;
          await searchOne(task, linked);
        } else defer(task, !sources.refusal);
        linked.shift();
        progress.done++;
      }
      let read = 0, missed = 0;
      for (const { id, searchId } of repo.pendingDetails()) {
        if (signal?.aborted || sources.refusal || sources.full()) break;
        if (trigger === 'manual' && !listed.has(id)) continue;
        if (read++) await http.sleep(jitter([1, 2.5]));
        if (sources.refusal || sources.full()) break;
        const item = repo.postingForScoring(id);
        if (!item || item.description || item.status === 'dismissed' || item.closedAt) { repo.finishDetail(id); continue; }
        const entry = detailEntry(searchId);
        try {
          const result = await description(item, counted(http, entry));
          if (result?.description) filled.add(id);
          // The page was read and has none: there is nothing to come back for.
          else repo.finishDetail(id);
          missed = 0;
        } catch (error) {
          if (signal?.aborted) break;
          if (sources.refusal) {
            fail({ site: LI, entry }, error);
            break;
          }
          // The site answered without the job. Opening it in the list asks again.
          if (error.status) { repo.finishDetail(id); continue; }
          if (!missed) entry.warnings.push('Could not read a job page.');
          // Three in a row is the connection, not the pages: the rest wait for the next batch.
          if (++missed === 3) break;
        }
      }
    }

    // Give the first list a head start. The other lane runs throughout
    // network waits, the spacing between searches and the detail pass.
    const lanes = [];
    if (useLinked) lanes.push(linkedIn());
    if (others.length || companies.length || byName) lanes.push(linked.length ? new Promise(resolve => setImmediate(resolve)).then(otherSites) : otherSites());
    for (const result of await Promise.allSettled(lanes)) {
      if (result.status === 'rejected' && !signal?.aborted) {
        ordered.push({ entry: { ...entryFor({ site: 'dayjob' }, now), status: 'error', error: result.reason.message, reason: result.reason.message } });
      }
    }
    for (const id of rechecks) {
      if (signal?.aborted) break;
      if (!stopped.has(repo.postingForScoring(id)?.site)) await tracker.recheckSource(id, signal);
    }
    if (useLinked) {
      const extra = sources.used - ordered.reduce((sum, task) => sum + (task.site === LI ? task.entry?.requests || 0 : 0), 0);
      if (extra > 0) {
        const entry = detailEntry();
        entry.requests += extra;
        if (sources.refusal && !stopped.has(LI)) fail({ site: LI, entry }, sources.refusal);
      }
      sources.finish({ stopped: signal?.aborted });
      const current = sources.state(LI);
      for (const { entry } of ordered) {
        if (entry?.status === 'spread') entry.retryAt = current.retryAt;
      }
      if (current.status === 'spread' && !ordered.some(task => task.entry?.status === 'spread')) {
        const last = ordered.findLast(task => task.site === LI && task.entry?.status === 'ok')?.entry;
        if (last) Object.assign(last, { status: 'spread', retryAt: current.retryAt });
      }
    }
    const detail = ordered.flatMap(task => task.entry || []);
    if (added.size || follow.looked) {
      const kept = repo.listCompanies().filter(company => added.has(company.id));
      if (kept.length || follow.looked) detail.push({ ...follow, added: kept.length, names: kept.slice(0, 20).map(company => company.name) });
    }
    const failures = detail.filter(entry => entry.status !== 'ok');
    let status = !failures.length ? 'succeeded' : detail.every(entry => entry.status === 'error' && !entry.found) ? 'failed' : 'partial';
    if (!enabled.length && !detail.length) detail.push({ ...entryFor({ site: 'dayjob' }, now), warning: 'No enabled searches yet.' });
    if (signal?.aborted) {
      if (trigger !== 'manual' && !signal.reason?.closing) sources.drop();
      detail.push({ ...entryFor({ site: 'dayjob' }, now), status: 'deferred', warning: 'Stopped before it finished.', cancelled: true });
      status = 'partial';
    }
    const run = repo.finishRun(runId, { status, found: totals.seen.size, newCount: totals.outcome.new, detail, outcome: totals.outcome });
    if (!deferReport) report.write(run);
    return { run, newIds: [...newIds], foundIds: [...new Set([...totals.seen, ...filled])] };
  }

  return {
    sources, report, due: sources.due, description,
    checkPages: signal => BROWSER_SITES.some(site => sources.waiting(site)) ? checkPages(signal) : null,
    get active() { return Boolean(active); },
    get progress() { return active && progress ? { ...progress } : null; },
    run(options = {}) {
      if (active) return active.catch(() => {}).then(() => this.run(options));
      active = execute(options).finally(() => { active = null; progress = null; });
      return active;
    },
  };
}
