import { setTimeout as sleep } from 'node:timers/promises';
import { sameOpening } from '../jobs/posting-sources.mjs';
import { siteChecks, siteKey, COOLDOWN_MS } from '../jobs/site-checks.mjs';
import { blockedPage, goneSign } from './gone.mjs';
import { untilStopped } from './stop.mjs';

const RECHECK_MS = 1500;
const reasons = {
  stale: 'The posting changed during the check. Review it before applying.',
  tracked: 'This job is already tracked as applied. Check it before applying again.',
  outage: 'The site returned repeated not-found pages. Check the site before applying.',
  alternate: 'Another saved listing may match. Check its identity before applying.',
};

const target = posting => posting.applyUrl || posting.jobUrl;
const delay = (ms, signal) => sleep(ms, undefined, { signal });

// Never follow a redirect into a different posting on the strength of its
// HTTP status. The browser omits status on a normally loaded document.
function classify(url, result) {
  const { page, facts, note } = result || {};
  if (!page?.url || page.loading || page.stuck || note) return 'unknown';
  let landed;
  try { landed = new URL(page.url); } catch { return 'unknown'; }
  const requested = new URL(url);
  if (landed.href !== requested.href) return 'unknown';
  const status = Number(result.status || 0);
  const fact = { ...facts, url: page.url, status, requested: url, title: [page.title, facts?.title].filter(Boolean).join('\n') };
  if (blockedPage(fact)) return 'unknown';
  const sign = goneSign(fact);
  if (status === 404 || status === 410) {
    if (facts?.applyOpen) return 'live';
    return facts?.applyOpen === false && sign?.kind === 'status' ? 'missing' : 'unknown';
  }
  if (status && (status < 200 || status >= 300)) return 'unknown';
  return sign ? 'words' : 'live';
}

// A saved source can have been repurposed since the last search. Require
// both parts of the visible identity before handing an alternate to the model.
function matchesListing(item, result) {
  const clean = text => String(text || '').normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
  const title = clean(item.title), company = clean(item.company);
  if (!title || !result.facts) return false;
  const parts = [result.page.title, result.facts.title, result.facts.headline]
    .flatMap(value => String(value || '').split(/\n|\s+(?:at|[·|–—-])\s+/i)).map(clean);
  return parts.includes(title) && (!company || parts.includes(company));
}

function confirmsReopening(item, result) {
  if (!result.facts?.applyOpen || !item.title || item.status === 'dismissed') return false;
  const title = item.title.trim().toLowerCase();
  return [result.page.title, result.facts.title, result.facts.headline]
    .some(value => String(value || '').toLowerCase().split(/\n|\s+[·|–—-]\s+/).some(line => line.trim() === title));
}

export function createPreflight({ repo, now = () => new Date(), wait = delay }) {
  const sites = siteChecks(repo, now);
  return async function preflight({ posting, open, signal, own = false, again = false, canSwitch = () => true }) {
    signal?.throwIfAborted();
    let page = null;
    const id = posting.id;
    const answer = (outcome, reason, extra = {}) => ({
      outcome, page, reason, sourceId: id, switched: false, status: page?.status || 0, closed: false, dropped: false, ...extra,
    });
    const stop = (reason, extra) => answer('needs-user', reason, extra);
    // A regular conversation owns no queued run. 'again' may revisit a
    // confirmed original, never a pending submission or a different source.
    const exceptId = own ? id : null;
    const prior = !own && again && repo.applicationForPosting(id);
    const revisit = Boolean(prior && !prior.toCheckAt);
    const tracked = item => repo.hasApplicationForSource(item.id, { exceptId, again: revisit && item.id === id });
    const check = item => {
      signal?.throwIfAborted();
      if (!repo.stillCurrent(posting) || (item !== posting && !repo.stillCurrent(item))) return reasons.stale;
      if (tracked(posting) || (item !== posting && tracked(item))) return reasons.tracked;
    };
    const hold = (item, reviewIds) => {
      // Only the check which tripped the guard starts a cooldown. Retrying
      // a held item must not move its deadline forever.
      if (reviewIds) repo.cachePosting(item.id, 'unknown', { expected: item, reason: 'site-unavailable', retryAfterMs: COOLDOWN_MS });
      return stop(reasons.outage, { reviewIds: reviewIds || [] });
    };

    if (!revisit && posting.closedAt && repo.postingCache(id) === 'closed') {
      const stale = check(posting);
      return stale ? stop(stale) : answer('gone', 'Dayjob has this job as closed.', { closed: true });
    }
    const failures = new Map();
    const entries = [];
    let review = false;

    // The first valid page is the one the assistant will use. Revisit an
    // apparent 404/410 in that same tab once before considering a switch.
    async function attempt(item, url) {
      const primary = !page;
      const key = siteKey(url);
      if (item.checkReason === 'site-unavailable' && repo.postingCache(item.id) === 'unknown') return hold(item);
      let state;
      for (let i = 0; i < 2; i++) {
        const previous = page?.page?.id;
        if (i) await wait(RECHECK_MS, signal);
        const stale = check(item);
        if (stale) return stop(stale);
        if (sites.blocked(key)) return hold(item);
        const opened = open(url, page ? { replace: true } : undefined);
        page = await untilStopped(Promise.resolve(opened), signal, null);
        const changed = check(item);
        if (changed) return stop(changed);
        state = previous && page?.page?.id !== previous ? 'unknown' : classify(url, page);
        if (state !== 'missing') break;
        if (revisit) return stop(reasons.tracked);
      }
      if (item.closedAt && !revisit && state !== 'missing') {
        if (!primary || state !== 'live' || !confirmsReopening(item, page)) return stop(reasons.stale);
        if (!repo.markChecked(item.id, true).changed) return stop(reasons.stale);
        sites.healthy(key);
        repo.cachePosting(item.id, 'open');
        return answer('open', '', { reopened: true });
      }
      if (state === 'live') {
        if (!primary && !matchesListing(posting, page)) return stop(reasons.alternate);
        sites.healthy(key);
        repo.cachePosting(item.id, 'open', { expected: item });
        return answer('open', primary ? '' : 'Using a verified alternate listing.', { uncertain: false, switched: !primary, sourceId: item.id });
      }
      if (state === 'words' || state === 'unknown') {
        repo.cachePosting(item.id, 'unknown', { expected: item });
        return primary ? answer('open', '', { uncertain: state === 'unknown' }) : stop(reasons.alternate);
      }
      if (tracked(posting)) return stop(reasons.tracked);
      const { reviewIds, history } = sites.missing(key, posting.duplicateOf || id);
      if (reviewIds) return hold(item, reviewIds);
      failures.set(url, { key, history, status: Number(page.status) });
      return null;
    }

    const url = target(posting);
    const result = await attempt(posting, url);
    if (result) return result;

    // Only the repository can attest that another listing represents this
    // opening. A title/location match by itself must never initiate a switch.
    const others = repo.postingSources(id);
    for (const item of [posting, ...others]) {
      if (item !== posting && !item.safeToSwitch) { review = true; continue; }
      const candidates = [item];
      if (item.applyUrl && item.jobUrl && item.jobUrl !== item.applyUrl) {
        const board = { ...item, applyUrl: null };
        if (sameOpening(posting, board)) candidates.push(board);
        else review = true;
      }
      for (const candidate of candidates) {
        const address = target(candidate);
        if (failures.has(address)) continue;
        // Limit noisy job-board graphs. Unchecked sources need a person.
        if (failures.size >= 3 || !await canSwitch(candidate)) { review = true; continue; }
        const alternate = await attempt(item, address);
        if (alternate) return alternate;
      }
      const failed = failures.get(target(item));
      if (failed) entries.push({ id: item.id, status: failed.status, expected: item });
    }
    signal?.throwIfAborted();
    if (review) return stop(reasons.alternate);
    if ([...failures.values()].some(failure => sites.blocked(failure.key))) return hold(posting);
    // Another source may have been saved while an alternate page loaded.
    const checked = new Set(entries.map(entry => entry.id));
    if (repo.postingSources(id).some(item => !checked.has(item.id))) return stop(reasons.alternate);
    const status = entries[0].status;
    if (posting.closedAt) {
      if (!repo.cachePosting(id, 'closed', { expected: posting })) return stop(reasons.stale);
      return answer('gone', `The job's page answered ${status}.`, { status, closed: true });
    }
    const closed = repo.closePostings(entries, { exceptId });
    if (!closed?.closed) return stop(closed?.protected ? reasons.tracked : reasons.stale);
    for (const entry of entries) {
      const { history } = failures.get(target(entry.expected));
      history.push({ id: entry.id, closedAt: closed.closedAt, expected: { lastSeenAt: entry.expected.lastSeenAt } });
    }
    return answer('gone', `The job's page answered ${status}.`, {
      status, closed: true, dropped: closed.changed, closedAt: closed.closedAt, closedIds: closed.ids,
    });
  };
}
