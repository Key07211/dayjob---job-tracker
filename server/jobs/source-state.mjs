import { localDay } from './scheduler.mjs';
import { SITE_IDS } from './scrapers/index.mjs';
import { ScrapeError } from './scrapers/http-client.mjs';

const HOUR = 3600000;
const LI = 'linkedin';
const queued = [LI, 'glassdoor'];
const iso = ms => new Date(ms).toISOString();
const key = site => 'source:' + site;
const criteria = search => JSON.stringify([search.keywords, search.location, search.distance, search.hoursOld,
  search.jobType, search.isRemote, search.country, search.titleInclude, search.excludeKeywords]);
const successKey = (site, id) => site + 'Success:' + id;
const clear = { status: 'ok', reason: null, retryAt: null, first: null, final: false, kind: null, retryAfter: null };
const descriptor = ({ search, asked, wide, cursor }) => ({
  id: search.id, criteria: criteria(search), asked, wide, cursor,
});
const matches = (search, site, item) => search?.enabled && search.sites.includes(site) && criteria(search) === item.criteria;
export const refusal = (site, status) => status === 429 || (site === LI && [403, 999].includes(status))
  || (site === 'glassdoor' && status === 403);

// One instance per app. The clock selects work, but never consumes it.
// In particular an expired retryAt is still due if the process exits mid-run.
export function createSourceState({ repo, now = () => new Date() }) {
  const read = site => ({ ...clear, pending: [], lastSuccessAt: null, size: 80, ...repo.getMeta(key(site)) });
  const save = (site, row) => repo.setMeta(key(site), row);
  const details = site => site === LI ? repo.detailCount() : 0;
  const left = (site, row) => row.pending.length + details(site);
  // A tab belongs to this desktop session. A saved numeric id could point to
  // a different page after restart, so only ordinary source history goes to disk.
  const checks = new Map();
  function waitFor(site, tabId, tasks, pages) {
    // A check supersedes an outstanding HTTP retry from an older install.
    if (queued.includes(site)) save(site, { ...read(site), ...clear, pending: [] });
    const prior = checks.get(site);
    const pending = new Map(prior?.pending.map(item => [item.id, item]));
    for (const task of tasks) pending.set(task.search.id, descriptor(task));
    checks.set(site, { tabId, pending: [...pending.values()], pages: prior?.pages || pages });
  }
  function waiting(site) {
    const check = checks.get(site);
    if (!check) return null;
    const pending = check.pending.filter(item => matches(repo.getSearch(item.id), site, item));
    return { ...check, pending, obsolete: check.pending[0].id !== pending[0]?.id };
  }

  let batch = null;
  let tail = Promise.resolve();

  function clean(site) {
    const row = read(site);
    const pending = row.pending.filter(item => matches(repo.getSearch(item.id), site, item));
    if (pending.length !== row.pending.length) {
      row.pending = pending;
      if (!left(site, row)) Object.assign(row, clear);
      save(site, row);
    }
    return row;
  }

  function state(site) {
    const { status, reason, retryAt, pending, lastSuccessAt } = clean(site);
    const check = waiting(site);
    if (check && !check.obsolete) return { status: 'waiting', tabId: check.tabId, reason: null, retryAt: null,
      leftSearches: check.pending.length - Number(Boolean(check.pages?.length)), leftDetails: check.pages?.length || 0, lastSuccessAt };
    return { status, reason, retryAt, leftSearches: pending.length, leftDetails: details(site), lastSuccessAt };
  }

  function history(site, search) {
    const last = repo.getMeta(successKey(site, search.id));
    return last?.criteria === criteria(search) ? last : null;
  }

  function hoursOld(search, site = LI, wide = 0) {
    if (![LI, 'indeed'].includes(site)) return search.hoursOld;
    const last = history(site, search);
    if (!last) return search.hoursOld;
    return Math.min(720, Math.max(wide, 24 + Math.max(0, Math.ceil((+now() - Date.parse(last.at)) / HOUR))));
  }

  // Choose by the date of the last successful look, never by elapsed calendar
  // slots. A 30-day look can satisfy both selections in the same search.
  function plan(site, tasks, trigger) {
    const row = clean(site);
    const missed = new Map(row.pending.map((item, i) => [item.id, i]));
    for (const task of tasks) {
      task.last = history(site, task.search);
      task.priority = missed.get(task.search.id) ?? Infinity;
    }
    if (trigger === 'schedule' && [LI, 'indeed'].includes(site)) {
      const eligible = [...tasks].reverse().filter(task => task.last);
      const oldest = field => (a, b) => (a.last[field] || '').localeCompare(b.last[field] || '');
      const month = oldest('month'), week = oldest('week');
      eligible.sort((a, b) => month(a, b) || week(a, b));
      const monthly = eligible.splice(0, Math.ceil(tasks.length / 30));
      for (const task of monthly) task.wide = 720;
      const weekly = Math.ceil(tasks.length / 7) - monthly.length;
      for (const task of eligible.sort(week).slice(0, weekly)) task.wide = 168;
    }
    if (site === LI && trigger !== 'manual') {
      tasks.sort((a, b) => a.priority - b.priority || Boolean(a.wide) - Boolean(b.wide)
        || (b.last?.fresh || 0) - (a.last?.fresh || 0));
    }
    // A second search schedule on the same day joins what LinkedIn still has
    // to do instead of asking before its time. Other sites run again.
    const postponed = site === LI && trigger === 'schedule' && left(site, row) > 0 && Date.parse(row.retryAt) > +now();
    if (trigger === 'schedule' && site === LI) {
      // Stage the day's list before its first request, replacing yesterday's
      // unfinished list. Details are independent and survive this replacement.
      row.pending = tasks.map(descriptor);
      if (!left(site, row) || (row.status !== 'limited' && !postponed)) Object.assign(row, clear);
      if (!postponed && left(site, row)) Object.assign(row, { kind: 'spread', retryAt: iso(+now()) });
      save(site, row);
    }
    if (site === LI) batch = { trigger, tasks, used: 0, size: row.size, refused: null, postponed, clean: true };
  }

  function page(task, cursor) {
    task.cursor = cursor;
    const row = read(LI);
    const item = row.pending.find(item => item.id === task.search.id);
    if (item) {
      item.cursor = cursor;
      save(LI, row);
    }
  }

  function complete(site, task, entry, trigger) {
    const row = read(site);
    const { search } = task;
    const at = iso(+now());
    if (entry.status === 'ok') {
      row.lastSuccessAt = at;
      if (search) {
        const last = { ...history(site, search), at, criteria: criteria(search), fresh: entry.new };
        if (entry.hours >= 168) last.week = at;
        if (entry.hours >= 720) last.month = at;
        repo.setMeta(successKey(site, search.id), last);
      }
    }
    if (site === LI && entry.status !== 'ok' && batch) batch.clean = false;
    if (search) {
      const pending = row.pending.find(item => item.id === search.id);
      if (pending && entry.status === 'error' && ['limited', 'spread'].includes(row.status)) {
        if (trigger === 'manual') return;
        // A failed continuation hasn't stored a result. Keep its place for the
        // daily merge without inventing a retry for an ordinary error.
        pending.missed = true;
      } else row.pending = row.pending.filter(item => item.id !== search.id);
    }
    if (row.pending.length && row.pending.every(item => item.missed) && !details(site)) row.retryAt = null;
    if (!left(site, row) || !queued.includes(site)) {
      Object.assign(row, clear);
      if (entry.status === 'error' || entry.status === 'unavailable') Object.assign(row, { status: 'unavailable', reason: entry.reason });
      if (entry.status === 'deferred') Object.assign(row, { status: 'deferred', reason: entry.reason });
    }
    save(site, row);
  }

  function limit(site, error, trigger, remaining = []) {
    const row = read(site);
    const wasLimited = row.status === 'limited';
    row.status = 'limited';
    row.reason = 'HTTP ' + error.status;
    if (site === LI) {
      if (batch) batch.refused = error;
      row.size = Math.max(20, Math.floor(row.size / 2));
    }
    if (site === LI || (site === 'glassdoor' && error.status === 403)) {
      // Include the refused search and all those behind it in this one write.
      const pending = new Map(row.pending.map(item => [item.id, item]));
      for (const task of remaining) pending.set(task.search.id, descriptor(task));
      row.pending = [...pending.values()];
      if (!(trigger === 'manual' && wasLimited)) {
        const again = trigger === 'retry' && row.first != null;
        const first = again ? row.first : +now();
        const target = first + (again ? 6 : 3) * HOUR;
        const after = +now() + (error.retryAfterMs || 0);
        const exhausted = again && (row.final || +now() >= target);
        row.first = first;
        row.final = again || site === 'glassdoor' || after > target;
        row.retryAfter = !exhausted && after > target ? iso(after) : null;
        row.kind = 'retry';
        row.retryAt = exhausted || !left(site, row) ? null : iso(Math.max(target, after));
      }
    } else {
      row.pending = [];
      row.retryAt = null;
    }
    save(site, row);
  }

  function detailDone() {
    const row = read(LI);
    if (!left(LI, row)) Object.assign(row, clear);
    row.lastSuccessAt = iso(+now());
    save(LI, row);
  }

  function finish({ stopped = false } = {}) {
    const current = batch;
    batch = null;
    if (!current || current.refused || current.postponed || stopped) return;
    const row = read(LI);
    if (current.clean && current.used >= current.size) row.size = Math.min(80, current.size + 10);
    if (!left(LI, row)) {
      if (row.status !== 'unavailable') Object.assign(row, clear);
    } else if (current.trigger === 'manual' && ['limited', 'spread'].includes(row.status)) {
      return save(LI, row);
    } else if (row.pending.every(item => item.missed) && !details(LI)) {
      row.retryAt = null;
      if (row.status !== 'limited') row.status = 'unavailable';
    } else {
      // LinkedIn answered this whole batch, so an earlier refusal is over.
      Object.assign(row, clear, { status: 'spread', kind: 'spread', retryAt: iso(+now() + 3 * HOUR) });
    }
    save(LI, row);
  }

  function drop() {
    for (const site of queued) save(site, { ...read(site), ...clear, pending: [] });
  }

  // Re-read after the previous request has settled. Checks share the same
  // queue and counter, but only an explicit request or a run may try a limit.
  async function request(http, url, options, role) {
    options.signal?.throwIfAborted();
    const current = read(LI);
    if (role === 'check' && (current.status === 'limited' || batch?.refused || full())) {
      throw Object.assign(new ScrapeError('Check deferred.', { blocked: true }), { skipped: true });
    }
    if (role === 'run' && batch?.refused) throw batch.refused;
    const day = localDay(now());
    const counter = repo.getMeta('linkedinRequests');
    repo.setMeta('linkedinRequests', { day, count: (counter?.day === day ? counter.count : 0) + 1 });
    if (batch) batch.used++;
    try { return await http.request(url, { ...options, autoRetry: false }); }
    catch (error) {
      if (refusal(LI, error.status)) {
        error.blocked = true;
        if (!batch?.refused) limit(LI, error, role === 'explicit' ? 'manual' : batch?.trigger, batch?.tasks);
      }
      throw error;
    }
  }

  function guard(http, role = 'check') {
    return { ...http, request(url, options = {}) {
      if (!/(^|\.)linkedin\.com$/i.test(new URL(url).hostname)) return http.request(url, options);
      const next = tail.then(() => request(http, url, options, role));
      tail = next.catch(() => {});
      return next;
    } };
  }

  function due() {
    const only = {};
    let trigger;
    for (const site of queued) {
      const row = clean(site);
      if (!(Date.parse(row.retryAt) <= +now()) || !left(site, row)) continue;
      const ready = row.pending.filter(item => !item.missed);
      if (!ready.length && !details(site)) continue;
      only[site] = ready;
      if (!trigger || row.kind === 'retry') trigger = row.kind;
    }
    return trigger ? { only, trigger } : null;
  }

  function full() { return batch && batch.used >= batch.size; }
  return { state, guard, hoursOld, waitFor, waiting, clearWait: site => checks.delete(site), complete, detailDone, limit, due, plan, page, finish, full, drop,
    get refusal() { return batch?.refused; },
    get postponed() { return batch?.postponed; },
    get used() { return batch?.used || 0; },
    all: () => Object.fromEntries([...SITE_IDS, 'greenhouse', 'ashby', 'lever'].map(site => [site, state(site)])) };
}
