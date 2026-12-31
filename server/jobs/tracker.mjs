import { parseHtml } from './normalize.mjs';
import { COOLDOWN_MS, siteChecks, siteKey } from './site-checks.mjs';
import { message } from '../messages.mjs';
import { BOARD_SCRAPERS } from './scrapers/index.mjs';
import { checkCompanyJob, splitCompanyId } from './scrapers/company-boards.mjs';
import { jitter } from './scrapers/http-client.mjs';
import { blockedPage } from '../assistant/gone.mjs';
import { closeCheck } from './close-check.mjs';

const COMPANY_SITES = ['greenhouse', 'lever', 'ashby'];
const RECHECK_HOURS = 20;
const MAX_CHECKS = 30;
const CHECK_DELAY = [1.5, 3.5];
const DAY = 864e5;
const hostOf = url => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } };
// What a posting check may be asked to look at (the 定时 page's "范围"), and how many postings one check asks about.
export const CHECK_SCOPES = ['applied', 'saved', 'new_today', 'open'];
export const CHECK_LIMIT = { least: 10, most: 200, usual: 60 };
// A posting a check found closed is still asked about for this long, so that one put up again is noticed.
const REOPEN_DAYS = 14;

// Keeps applied jobs current without the user re-entering anything: checks
// whether each posting is still open, schedules follow-ups and flags
// applications that have gone quiet. It never changes a status by itself.
export function createTracker({ repo, http, now = () => new Date(), notify = () => {}, log = console.warn }) {
  const settings = () => repo.getSettings().tracking;
  const text = (key, params) => message(repo.getSettings().language, key, params);

  const sites = siteChecks(repo, now);

  // Each adapter still interprets its own site. Intercept the transport
  // outcome separately: a missing page requires independent confirmation,
  // whereas a complete company directory is already a second authority.
  async function inspect(posting, cache, signal) {
    let status = 0, uncertain = false, live = false;
    const client = { ...http, request: async (url, options) => {
      const response = await http.request(url, options);
      const landed = response.url || url;
      const missing = response.status === 404 || response.status === 410;
      const content = typeof response.body === 'string' ? response.body.slice(0, 160000) : '';
      const facts = {
        url: landed, status: response.status,
        title: /<title\b[^>]*>([^<]*)/i.exec(content)?.[1] || '',
        headline: missing ? content : '',
        gate: /type\s*=\s*["']?password\b/i.test(content),
      };
      if (blockedPage(facts) || ((missing || posting.closedAt) && landed !== url)) uncertain = true;
      if (posting.closedAt && response.status === 200 && ['greenhouse', 'lever'].includes(posting.site)) {
        try {
          const data = typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
          if (!data?.id || String(data.id) !== splitCompanyId(posting.site, posting.externalId)?.id) uncertain = true;
        } catch { uncertain = true; }
      }
      if ((missing || posting.closedAt) && /\bapply\b|申请|投递/i.test(content)) {
        const doc = parseHtml(content);
        const usable = doc.querySelectorAll('button,a[href],input[type=submit]').some(node =>
          !node.hasAttribute('disabled') && node.getAttribute('aria-disabled') !== 'true' && !node.hasAttribute('hidden') &&
          /^(?:apply(?: now| for this (?:job|role|position))?|立即申请|申请职位|立即投递)$/i.test((node.text || node.getAttribute('value') || '').trim()));
        if (usable && missing) uncertain = true;
        const heading = doc.querySelector('h1') || doc.querySelector('title');
        const title = posting.title?.trim().toLowerCase();
        if (usable && response.status === 200 && landed === url && title && heading &&
            heading.text.toLowerCase().split(/\n|\s+[·|–—-]\s+/).some(line => line.trim() === title)) live = true;
      }
      if (missing) status = response.status;
      return response;
    } };
    let open;
    if (BOARD_SCRAPERS[posting.site]?.checkOpen) {
      open = await BOARD_SCRAPERS[posting.site].checkOpen(posting, { http: client, signal });
    } else if (COMPANY_SITES.includes(posting.site)) {
      open = await checkCompanyJob(posting, { http: client, cache, signal });
    } else {
      await client.request(posting.jobUrl, { signal, allowStatus: [404, 410] });
      open = status ? false : live ? true : null;
    }
    if (uncertain) return { open: null };
    return { open, status };
  }

  async function check(posting, cache, signal, { retry = true } = {}) {
    const key = siteKey(posting.jobUrl);
    if (sites.blocked(key)) return { open: null, outage: true };
    let result = await inspect(posting, cache, signal);
    if (retry && result.status && !signal?.aborted && repo.stillCurrent(posting)) {
      await http.sleep?.(1500, signal);
      if (signal?.aborted || !repo.stillCurrent(posting) || sites.blocked(key)) return { open: null };
      result = await inspect(posting, cache, signal);
    }
    if (signal?.aborted || !repo.stillCurrent(posting)) return { open: null };
    if (result.open === true) sites.healthy(key);
    return result;
  }

  function remember(posting, verdict, report) {
    const { id } = posting;
    // Independent historical tracking records that an advertised job has
    // closed without altering the application. Application checks never do.
    if (report && repo.applicationForPosting(id)) return repo.markChecked(id, verdict.open);
    // A board check says nothing about a separate application page or another
    // saved source. The browser preflight can verify those before closing.
    if (verdict.open === false && ((posting.applyUrl && posting.applyUrl !== posting.jobUrl) || repo.postingSources(id).length)) {
      verdict.open = null;
    }
    const { open, status } = verdict;
    if (open === true) {
      const result = repo.markChecked(id, true);
      repo.cachePosting(id, 'open');
      return result;
    }
    if (open === false && !posting.closedAt) {
      const observation = status && sites.missing(siteKey(posting.jobUrl), posting.duplicateOf || id);
      if (!observation?.reviewIds) {
        const changed = repo.closePosting(id, { status, expected: posting });
        if (observation?.history && changed.closed) {
          observation.history.push({ id, closedAt: changed.closedAt, expected: { lastSeenAt: posting.lastSeenAt } });
        }
        return changed;
      }
      if (report) {
        report.closed = report.closed.filter(key => !observation.reviewIds.includes(key));
        report.warnings.push(hostOf(posting.jobUrl) + ' returned repeated missing pages. Review these postings.');
      }
      verdict.outage = true;
    }
    if (report) repo.markChecked(id, null);
    repo.cachePosting(id, open === false && posting.closedAt ? 'closed' : 'unknown',
      verdict.outage ? { reason: 'site-unavailable', retryAfterMs: COOLDOWN_MS } : {});
    return { changed: false };
  }

  const startOfToday = () => { const day = now(); day.setHours(0, 0, 0, 0); return day.getTime(); };
  // The postings a check looks at, the ones not checked for longest first.
  //   scope         which postings (CHECK_SCOPES): the open applications' postings, saved ones, ones first found
  //                 today, or every one not closed (dismissed ones aside)
  //   recheckHours  one checked, or listed by a search, this recently is not asked again
  //   reopenDays    applied and saved postings found closed within so many days are asked about again
  function* dueForCheck({ scope = ['applied', 'saved'], recheckHours = RECHECK_HOURS, reopenDays = 0 } = {}) {
    const at = now().getTime();
    const followed = new Set(repo.listCompanies().filter(c => c.enabled).map(c => c.ats + ':' + c.slug));
    const filter = { scope, cutoff: new Date(at - recheckHours * 3600e3).toISOString(),
      reopenSince: reopenDays ? new Date(at - reopenDays * DAY).toISOString() : null,
      today: new Date(startOfToday()).toISOString() };
    let after;
    for (;;) {
      const page = repo.duePostingPage({ ...filter, after });
      for (const item of page) {
        if (COMPANY_SITES.includes(item.site) && followed.has(item.site + ':' + splitCompanyId(item.site, item.externalId)?.slug)) continue;
        yield item;
      }
      if (page.length < 100) return;
      const last = page.at(-1);
      after = [last.lastCheckedAt || '', last.id];
    }
  }

  // Asks the sites whether postings are still open. Only a site's own answer changes a posting: a timeout, a
  // network error, a refusal (403, 429), a server error (5xx), a sign-in page or a page that says neither leaves
  // it as it was ("unknown"). A site that refuses one check is left until the next run; the other sites carry on.
  // Postings behind a sign-in ('none' in close-check.mjs) are not asked about at all. No model is involved.
  //   -> { tried, checked (got through), unknown, cannot (behind a sign-in), closed: [id], reopened: [id], errors, warnings }
  async function checkPostings({ scope, limit = MAX_CHECKS, recheckHours, reopenDays, signal } = {}) {
    const report = { tried: 0, checked: 0, unknown: 0, cannot: 0, closed: [], reopened: [], errors: 0, warnings: [] };
    const cache = new Map();
    const refused = new Set();
    for (const posting of dueForCheck({ scope, recheckHours, reopenDays })) {
      if (report.tried >= limit || signal?.aborted) break;
      if (closeCheck(posting) === 'none') { report.cannot += 1; continue; }
      // Explicit tracking has its own recheck interval. Respect a site's
      // cooldown and cached closures without suppressing a requested refresh.
      if (posting.status !== 'applied' && ['closed', 'unknown'].includes(repo.postingCache(posting.id))) continue;
      // A job board refuses as one; other sites go by their address.
      const asker = BOARD_SCRAPERS[posting.site] || COMPANY_SITES.includes(posting.site) ? posting.site : hostOf(posting.jobUrl) || posting.site;
      if (refused.has(asker)) continue;
      if (report.tried) {
        try { await http.sleep(jitter(CHECK_DELAY), signal); } catch (error) { if (signal?.aborted) break; throw error; }
      }
      if (signal?.aborted) break;
      report.tried += 1;
      let verdict = { open: null };
      try { verdict = await check(posting, cache, signal); }
      catch (error) {
        if (signal?.aborted) break;
        log(`[dayjob] check ${posting.id}: ${error.message}`);
        report.errors += 1;
        if (error.blocked) {
          refused.add(asker);
          if (error.status === 429) repo.cachePosting(posting.id, 'unknown', { expected: posting, retryAfterMs: error.retryAfterMs, reason: 'site-unavailable' });
          report.unknown += 1;
          report.warnings.push(`${asker} limited requests; the rest are checked next time.`);
          continue;
        }
      }
      if (signal?.aborted) break;
      if (!repo.stillCurrent(posting)) continue;
      report.checked += 1;
      const change = remember(posting, verdict, report);
      if (verdict.open == null || verdict.outage) report.unknown += 1;
      if (!change.changed) continue;
      const application = repo.applicationForPosting(posting.id);
      if (change.closed) {
        report.closed.push(posting.id);
        if (application) {
          repo.addEvent(application.id, { type: 'posting-closed', note: text('noteClosed'), source: 'auto' });
          notify({ kind: 'posting-closed', ...text('postingClosed', posting), refId: application.id });
        }
      } else {
        report.reopened.push(posting.id);
        if (application) repo.addEvent(application.id, { type: 'posting-reopened', note: text('noteReopened'), source: 'auto' });
      }
    }
    return report;
  }

  function followUps(report) {
    const { ghostDays } = settings();
    const at = now().getTime();
    for (const application of repo.listApplications({ open: true })) {
      const flags = new Set(application.flags);
      let changed = false;
      if (application.nextFollowUpAt && Date.parse(application.nextFollowUpAt) <= at && !flags.has('follow-up-due')) {
        flags.add('follow-up-due');
        changed = true;
        report.followUps.push(application.id);
        repo.addEvent(application.id, { type: 'follow-up-due', note: text('noteFollowUp'), source: 'auto' });
        notify({ kind: 'follow-up', ...text('followUp', { ...application, days: Math.round((at - Date.parse(application.statusChangedAt)) / DAY) }), refId: application.id });
      }
      const quietDays = (at - Date.parse(application.statusChangedAt)) / DAY;
      if (application.status === 'applied' && ghostDays && quietDays >= ghostDays && !flags.has('ghost-suspected')) {
        flags.add('ghost-suspected');
        changed = true;
        report.ghosted.push(application.id);
        repo.addEvent(application.id, { type: 'ghost-suspected', note: text('noteGhost', { days: Math.floor(quietDays) }), source: 'auto' });
        notify({ kind: 'ghost', ...text('ghost', { ...application, days: Math.floor(quietDays) }), refId: application.id });
      }
      if (changed) repo.setApplicationFlags(application.id, [...flags]);
    }
  }

  return {
    // Follow-ups and quiet applications, and (postings: true, with "check whether postings closed" on) the
    // applied and saved postings, at most 30, none checked within 20 hours. The daily search's run leaves the
    // postings to the posting check of the 定时 page (postings: false).
    // A stopped run (signal) checks no more postings after the one in hand.
    async run({ signal, postings = true } = {}) {
      const report = { checked: 0, errors: 0, closed: [], followUps: [], ghosted: [], warnings: [] };
      followUps(report);
      if (postings && settings().checkClosed) {
        const found = await checkPostings({ signal });
        Object.assign(report, { checked: found.checked, errors: found.errors, closed: found.closed, warnings: found.warnings });
      }
      if (!signal?.aborted) repo.setMeta('lastTracking', { ...report, at: now().toISOString() });
      return report;
    },
    // The posting check of the 定时 page (kind posting_check). scope: CHECK_SCOPES; limit: CHECK_LIMIT. A posting
    // checked or listed within the last hour is left out, and applied and saved ones found closed lately are asked
    // about again.
    checkPostings: ({ scope = ['applied', 'saved'], limit = CHECK_LIMIT.usual, signal } = {}) => checkPostings({ scope, limit, recheckHours: 1, reopenDays: REOPEN_DAYS, signal }),
    // 定时投递: whether one posting is still open, asked of its site with no model where the site can say (close-check.mjs:
    // a sure site, or a page that is gone with a 404 or 410; never one behind a sign-in) and the posting was not
    // found open within freshDays. A closed one is put down as the posting check does. -> true (open), false
    // (closed), null (not asked, or the site said nothing).
    async checkOne(posting, { freshDays = 3, signal, preflight = false } = {}) {
      if (signal?.aborted || !posting || !repo.stillCurrent(posting)) return null;
      const cached = repo.postingCache(posting.id);
      // With a dedicated browser preflight, never hide a login gate, miss
      // an alternate URL, or fetch a second, unauthenticated copy first.
      if (preflight) return cached === 'closed' && !repo.hasApplicationForSource(posting.id) ? false : null;
      if (closeCheck(posting) === 'none' || repo.hasApplicationForSource(posting.id)) return null;
      if (freshDays > 0 && cached) return cached === 'closed' ? false : null;
      if (posting.openConfirmedAt && Date.parse(posting.openConfirmedAt) >= now().getTime() - freshDays * DAY) return null;
      let verdict;
      try { verdict = await check(posting, new Map(), signal); }
      catch (error) {
        if (!signal?.aborted) repo.cachePosting(posting.id, 'unknown', { expected: posting, retryAfterMs: error.retryAfterMs,
          reason: error.status === 429 ? 'site-unavailable' : null });
        return null;
      }
      if (signal?.aborted || !repo.stillCurrent(posting)) return null;
      const change = remember(posting, verdict);
      if (verdict.open === false) return change.closed || posting.closedAt ? false : null;
      return verdict.open;
    },

    // Only revalidate previously closed sources actually rediscovered by
    // this search. A network error, login wall, or generic 200 is not proof.
    async recheckSource(id, signal) {
      const posting = repo.getPosting(id);
      if (!posting?.closedAt || signal?.aborted || repo.postingCache(id) || closeCheck(posting) === 'none') return;
      let verdict = { open: null };
      try { verdict = await check(posting, new Map(), signal, { retry: false }); }
      catch (error) {
        if (!signal?.aborted) repo.cachePosting(id, 'unknown', { expected: posting, retryAfterMs: error.retryAfterMs });
        return;
      }
      if (signal?.aborted || !repo.stillCurrent(posting)) return;
      remember(posting, verdict);
    },
  };
}
