import { setTimeout as sleep } from 'node:timers/promises';
import { postingUrlKey } from '../jobs/posting-url.mjs';
import { sameOpening } from '../jobs/posting-sources.mjs';
import { blockedPage, goneSign, samePostingUrl } from './gone.mjs';
import { untilStopped } from './stop.mjs';

const target = item => item?.applyUrl || item?.jobUrl;
const address = item => postingUrlKey(target(item)) || target(item);
const delay = (ms, signal) => sleep(ms, undefined, { signal });
const changed = 'The posting link changed during navigation.';
const network = 'The network connection failed.';

function classify(requested, { page, facts, note, status = 0 }) {
  const fact = { ...page, ...facts, title: [page.title, facts?.title].join('\n'), url: page.url, requested, status };
  if (facts?.human || facts?.gate || [401, 403, 429].includes(status)) return { uncertain: true };
  if (page.loading || page.stuck || note || status === 408) return { temporary: 'The application page timed out.' };
  if (status >= 500) return { temporary: `The job site returned HTTP ${status}.` };
  if (blockedPage(fact)) return { uncertain: true };
  const sign = goneSign(fact);
  if (sign && facts?.applyOpen === false) return sign;
  return { uncertain: status >= 400 && !facts?.applyOpen };
}

export function createPreflight({ repo, wait = delay }) {
  return async function preflight({ posting, open, signal, scheduled = false, canSwitch = () => true }) {
    const id = posting.id;
    let page;
    const urls = [];
    const unknown = (reason, technical = true) => ({
      outcome: 'unknown', uncertain: true, sourceId: id, urls, technical,
      reason: reason + ' Do not reopen the same address in this turn. Use another entry if available.',
    });

    // A new URL uses the same retry budget as a transient navigation failure.
    refresh: for (let pass = 0; pass < 2; pass++) {
      signal?.throwIfAborted();
      const current = repo.getPosting(id);
      if (!target(current)) return unknown('The saved listing no longer has a link.', false);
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
          if (failures.size >= 3) return unknown('More saved entries are available.', false);
          urls.push(url);
          let firstMissing = false;
          for (let attempt = pass; attempt < 2; attempt++) {
            if (attempt > pass) await wait(1500, signal);
            signal?.throwIfAborted();
            if (target(repo.getPosting(id)) !== target(current)) {
              if (scheduled || pass) return unknown(changed);
              continue refresh;
            }
            try {
              page = await untilStopped(Promise.resolve(open(url, page ? { replace: true } : undefined)), signal);
            } catch (error) {
              signal?.throwIfAborted();
              if ([401, 403, 429].includes(error.status)) return unknown(`The job site returned HTTP ${error.status}.`, false);
              if (error.ends || scheduled || attempt) {
                if (error.status === 409) return unknown(changed);
                return unknown(error.status === 408 || /timed.?out|timeout/i.test(error.message) ? 'The application page timed out.' : network);
              }
              continue;
            }
            signal?.throwIfAborted();
            const latest = repo.getPosting(id);
            if (target(latest) !== target(current)) {
              if (scheduled || attempt) return unknown(changed);
              continue refresh;
            }
            const result = page?.page?.url ? classify(url, page) : { temporary: network };
            if (result.temporary) {
              if (!scheduled && !attempt) continue;
              // A slow document can finish before the initial read. Inspect
              // that tab once without reloading or scheduling a needless retry.
              if (page?.page?.loading || page?.note) {
                return { ...unknown(result.temporary), outcome: 'open', page, retried: true };
              }
              return unknown(result.temporary);
            }
            if (result.kind === 'status' && !attempt) { firstMissing = true; continue; }
            if (result.kind === 'words' || (firstMissing && result.kind === 'status')) {
              failures.set(address(candidate), { status: page.status, reason: result.kind === 'words' ? 'withdrawn' : null, why: result.why });
              break;
            }
            if (result.kind === 'status') return unknown('Only one check returned a missing page.');
            const switched = candidate !== current;
            const verified = !result.uncertain && samePostingUrl(url, page.page.url);
            const reopened = !switched && verified && latest.closedAt && page.facts?.applyOpen && repo.markChecked(id, true).changed;
            repo.cachePosting(item.id, verified ? 'open' : 'unknown', { expected: reopened ? undefined : item === current ? latest : item });
            return { outcome: 'open', page, switched, sourceId: item.id, reopened: !!reopened, uncertain: result.uncertain, retried: attempt > 0 };
          }
        }
        if (item === current) sources.push(...repo.postingSources(id).filter(other => other.safeToSwitch));
      }

      const latest = repo.getPosting(id);
      if (target(latest) !== target(current)) continue;
      const entries = sources.filter(item => failures.has(address(item))).map(item => ({
        id: item.id, ...failures.get(address(item)), expected: item === current ? latest : item,
      }));
      if (latest.closedAt) repo.cachePosting(id, 'closed', { expected: latest });
      const change = latest.closedAt ? null : repo.closePostings(entries);
      return { outcome: 'gone', page, status: entries[0].status, closed: !!(latest.closedAt || change?.closed),
        dropped: !!change?.changed, closedAt: change?.closedAt, reason: entries[0].why };
    }
    return unknown(changed);
  };
}
