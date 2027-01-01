import { setTimeout as sleep } from 'node:timers/promises';
import { postingUrlKey } from '../jobs/posting-url.mjs';
import { sameOpening } from '../jobs/posting-sources.mjs';
import { siteChecks, siteKey } from '../jobs/site-checks.mjs';
import { blockedPage, goneSign, samePostingUrl } from './gone.mjs';
import { untilStopped } from './stop.mjs';

const target = item => item?.applyUrl || item?.jobUrl;
const address = item => postingUrlKey(target(item)) || target(item);
const delay = (ms, signal) => sleep(ms, undefined, { signal });

function classify(requested, { page, facts, note, status = 0 }) {
  const fact = { ...page, ...facts, title: [page.title, facts?.title].join('\n'), url: page.url, requested, status };
  if (page.loading || page.stuck || note || blockedPage(fact)) return 'unknown';
  if (status === 404 || status === 410) {
    if (fact.applyOpen) return 'live';
    return fact.applyOpen === false && goneSign(fact) ? 'missing' : 'unknown';
  }
  if (status && (status < 200 || status >= 300)) return 'unknown';
  return goneSign(fact) ? 'words' : 'live';
}

export function createPreflight({ repo, now = () => new Date(), wait = delay }) {
  const sites = siteChecks(repo, now);
  return async function preflight({ posting, open, signal, canSwitch = () => true }) {
    const id = posting.id;
    let page;
    const unknown = (reason = 'The application page did not open. Retry or try another entry.') =>
      ({ outcome: 'unknown', reason, uncertain: true, sourceId: id, technical: true });

    // Reads and saves can race navigation. Only a replacement link needs a new look.
    refresh: for (let pass = 0; pass < 2; pass++) {
      signal?.throwIfAborted();
      const current = repo.getPosting(id);
      if (!target(current)) return unknown();
      const sources = [current], failures = new Map();
      for (const item of sources) {
        const candidates = [item];
        if (item.applyUrl && item.jobUrl && item.jobUrl !== item.applyUrl) {
          const board = { ...item, applyUrl: null };
          if (sameOpening(current, board)) candidates.push(board);
        }
        for (const candidate of candidates) {
          const url = target(candidate);
          if (!url || failures.has(address(candidate))) continue;
          if (candidate !== current && !await canSwitch(candidate)) continue;
          if (failures.size >= 3) return { ...unknown('More saved entries are available. Try another one.'), technical: false };
          const key = siteKey(url);
          for (let i = 0; i < 2; i++) {
            if (i) await wait(1500, signal);
            signal?.throwIfAborted();
            if (i && target(repo.getPosting(id)) !== target(current)) continue refresh;
            try { page = await untilStopped(Promise.resolve(open(url, page ? { replace: true } : undefined)), signal); }
            catch { signal?.throwIfAborted(); return unknown(); }
            signal?.throwIfAborted();
            const latest = repo.getPosting(id);
            if (target(latest) !== target(current)) continue refresh;
            if (!page?.page?.url) return unknown();
            const state = classify(url, page);
            if (state === 'missing') continue;
            const live = state === 'live';
            if (live) sites.healthy(key);
            const switched = candidate !== current;
            const verified = live && samePostingUrl(url, page.page.url);
            const reopened = !switched && verified && latest.closedAt && page.facts?.applyOpen && repo.markChecked(id, true).changed;
            const expected = item === current ? latest : item;
            repo.cachePosting(item.id, verified ? 'open' : 'unknown', { expected: reopened ? undefined : expected });
            return { outcome: 'open', page, switched, sourceId: item.id, reopened: !!reopened, uncertain: state === 'unknown',
              reason: state === 'unknown' ? 'Check the current page before continuing.' : '' };
          }
          sites.missing(key, current.duplicateOf || id);
          failures.set(address(candidate), { key, status: page.status });
        }
        if (item === current) sources.push(...repo.postingSources(id).filter(other => other.safeToSwitch));
      }

      // Count each job once. During a streak only suppress the automatic close.
      const { status } = failures.get(address(current));
      if ([...failures.values()].some(f => sites.blocked(f.key))) {
        return { outcome: 'gone', page, status, closed: false, dropped: false,
          reason: 'Repeated missing pages on this site. The listing was kept for retry.' };
      }
      const latest = repo.getPosting(id);
      if (target(latest) !== target(current)) continue;
      const entries = sources.filter(item => failures.has(address(item))).map(item => ({
        id: item.id, status: failures.get(address(item)).status, expected: item === current ? latest : item,
      }));
      if (latest.closedAt) repo.cachePosting(id, 'closed', { expected: latest });
      const change = latest.closedAt ? null : repo.closePostings(entries);
      return { outcome: 'gone', page, status, closed: !!(latest.closedAt || change?.closed),
        dropped: !!change?.changed, closedAt: change?.closedAt, reason: `The job's page answered ${status}.` };
    }
    return unknown('The posting link changed. Read the latest listing and continue.');
  };
}
