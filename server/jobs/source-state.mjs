import { localDay, scheduledAt } from './scheduler.mjs';
import { SITE_IDS } from './scrapers/index.mjs';
import { ScrapeError } from './scrapers/http-client.mjs';

export const LINKEDIN_DAILY_LIMIT = 150;
const HOUR = 3600000;
const delays = { linkedin: [3, 6], glassdoor: [3] };
const iso = ms => new Date(ms).toISOString();
const initial = () => ({ status: 'ok', reason: null, limitedUntil: null, retryAt: null, failureCount: 0,
  pendingSearchIds: [], lastSuccessAt: null, tabId: null });
const key = site => 'source:' + site;
const criteria = search => JSON.stringify([search.keywords, search.location, search.distance, search.hoursOld,
  search.jobType, search.isRemote, search.country, search.titleInclude, search.excludeKeywords]);

// One policy per app. The queue includes checks running concurrently with a search.
// Read the deadline *after* the previous request finishes, before sending anything.
export function createSourceState({ repo, now = () => new Date(), nextDaily }) {
  const read = site => ({ ...initial(), ...repo.getMeta(key(site)) });
  const save = (site, value) => repo.setMeta(key(site), value);
  let tail = Promise.resolve();

  function state(site) {
    const row = read(site);
    const view = Object.fromEntries(Object.keys(initial()).map(name => [name, row[name]]));
    if (view.status === 'limited' && Date.parse(view.limitedUntil) <= +now()) {
      Object.assign(view, { status: 'ok', reason: null, limitedUntil: null });
    }
    return view;
  }

  function limit(site, error, midnight = null) {
    const row = read(site);
    if (state(site).status === 'limited') return;
    const delay = delays[site][row.attempt || 0];
    let deadline = +now() + (delay || 0) * HOUR;
    if (!delay) {
      const daily = scheduledAt(repo.getSettings().schedule.time, now());
      if (daily <= now()) daily.setDate(daily.getDate() + 1);
      deadline = Date.parse(nextDaily?.()) || +daily;
    }
    const until = midnight || iso(Math.max(deadline, +now() + (error.retryAfterMs || 0)));
    save(site, { ...row, status: 'limited', reason: error.message, failureCount: row.failureCount + 1,
      limitedUntil: until, retryAt: delay && !midnight ? until : null });
  }

  async function request(http, url, options) {
    options.signal?.throwIfAborted();
    const site = 'linkedin';
    const current = state(site);
    if (current.status === 'limited') throw new ScrapeError(current.reason, { blocked: true });
    const date = now();
    const day = localDay(date);
    const budget = repo.getMeta('linkedinRequests');
    const count = budget?.day === day ? budget.count : 0;
    if (count >= LINKEDIN_DAILY_LIMIT) {
      const error = new ScrapeError('LinkedIn daily request limit reached.', { blocked: true });
      limit(site, error, iso(new Date(date).setHours(24, 0, 0, 0)));
      throw error;
    }
    repo.setMeta('linkedinRequests', { day, count: count + 1 });
    try { return await http.request(url, { ...options, autoRetry: false }); }
    catch (error) {
      if ([403, 429, 999].includes(error.status)) {
        error.blocked = true;
        limit(site, error);
      }
      throw error;
    }
  }

  function guard(http) {
    return { ...http, request(url, options = {}) {
      if (!/(^|\.)linkedin\.com$/i.test(new URL(url).hostname)) return http.request(url, options);
      const next = tail.then(() => request(http, url, options));
      tail = next.catch(() => {});
      return next;
    } };
  }

  function defer(site, id) {
    const row = read(site);
    if (!row.pendingSearchIds.includes(id)) row.pendingSearchIds.push(id);
    save(site, row);
  }

  function complete(site, search, status, reason = null, tabId = null) {
    const row = read(site);
    if (status === 'waiting') {
      defer(site, search.id);
      save(site, { ...read(site), status, reason, tabId, retryAt: null, waitingFor: search.id });
      return;
    }
    const pendingSearchIds = row.pendingSearchIds.filter(id => id !== search?.id);
    const ok = status === 'ok';
    const lastSuccessAt = ok ? now().toISOString() : row.lastSuccessAt;
    save(site, { ...initial(), status: ok ? 'ok' : 'unavailable', reason, pendingSearchIds, lastSuccessAt,
      failureCount: ok ? 0 : row.failureCount + 1, attempt: pendingSearchIds.length ? row.attempt : 0,
      retryAt: pendingSearchIds.length ? row.retryAt : null });
    if (site === 'linkedin' && ok && search) repo.setMeta('linkedinSuccess:' + search.id, { at: lastSuccessAt, criteria: criteria(search) });
  }

  function hoursOld(search) {
    const last = repo.getMeta('linkedinSuccess:' + search.id);
    if (!last || last.criteria !== criteria(search)) return search.hoursOld;
    return Math.min(search.hoursOld ?? Infinity, 24 + Math.max(0, Math.ceil((+now() - Date.parse(last.at)) / HOUR)));
  }

  function due() {
    const selected = {};
    for (const site of SITE_IDS) {
      const row = read(site);
      if (!(Date.parse(row.retryAt) <= +now())) continue;
      const ids = row.pendingSearchIds.filter(id => {
        const search = repo.getSearch(id);
        return search?.enabled && search.sites.includes(site);
      });
      save(site, { ...row, pendingSearchIds: ids, retryAt: null, attempt: (row.attempt || 0) + 1 });
      if (ids.length) selected[site] = ids;
    }
    return Object.keys(selected).length ? selected : null;
  }

  function begin(site, trigger) {
    const row = read(site);
    if (trigger !== 'retry' && state(site).status !== 'limited') save(site, { ...row, attempt: 0 });
  }

  return { state, guard, hoursOld, defer, complete, limit, due, begin,
    waitingFor: site => read(site).waitingFor,
    all: () => Object.fromEntries([...SITE_IDS, 'greenhouse', 'ashby', 'lever'].map(site => [site, state(site)])) };
}
