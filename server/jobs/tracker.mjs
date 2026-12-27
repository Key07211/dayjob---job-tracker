import { message } from '../messages.mjs';
import { BOARD_SCRAPERS } from './scrapers/index.mjs';
import { checkCompanyJob, splitCompanyId } from './scrapers/company-boards.mjs';
import { jitter } from './scrapers/http-client.mjs';
import { closeCheck, wentToSignIn } from './close-check.mjs';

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

  async function isOpen(posting, cache, signal) {
    if (BOARD_SCRAPERS[posting.site]?.checkOpen) return BOARD_SCRAPERS[posting.site].checkOpen(posting, { http, signal });
    if (COMPANY_SITES.includes(posting.site)) return checkCompanyJob(posting, { http, cache, signal });
    // Other boards: only a definite 404/410 counts as closed, and not one that came from a sign-in page.
    const response = await http.request(posting.jobUrl, { signal, allowStatus: [404, 410] });
    if (wentToSignIn(posting.jobUrl, response.url)) return null;
    return response.status === 404 || response.status === 410 ? false : null;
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
      // A job board refuses as one; other sites go by their address.
      const asker = BOARD_SCRAPERS[posting.site] || COMPANY_SITES.includes(posting.site) ? posting.site : hostOf(posting.jobUrl) || posting.site;
      if (refused.has(asker)) continue;
      if (report.tried) {
        try { await http.sleep(jitter(CHECK_DELAY), signal); } catch (error) { if (signal?.aborted) break; throw error; }
      }
      if (signal?.aborted) break;
      report.tried += 1;
      let open = null;
      try { open = await isOpen(posting, cache, signal); }
      catch (error) {
        if (signal?.aborted) break;
        log(`[dayjob] check ${posting.id}: ${error.message}`);
        report.errors += 1;
        if (error.blocked) {
          refused.add(asker);
          report.unknown += 1;
          report.warnings.push(`${asker} limited requests; the rest are checked next time.`);
          continue;
        }
      }
      if (signal?.aborted) break;
      if (!repo.stillCurrent(posting)) continue;
      report.checked += 1;
      if (open !== true && open !== false) report.unknown += 1;
      const change = repo.markChecked(posting.id, open);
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
    async checkOne(posting, { freshDays = 3, signal } = {}) {
      if (signal?.aborted || !posting || closeCheck(posting) === 'none') return null;
      if (posting.openConfirmedAt && Date.parse(posting.openConfirmedAt) >= now().getTime() - freshDays * DAY) return null;
      let open = null;
      try { open = await isOpen(posting, new Map(), signal); } catch (error) { log(`[dayjob] check ${posting.id}: ${error.message}`); return null; }
      if (signal?.aborted || !repo.stillCurrent(posting)) return null;
      if (open === true || open === false) repo.markChecked(posting.id, open);
      return open === true || open === false ? open : null;
    },
  };
}
