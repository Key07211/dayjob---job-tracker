import { createHash } from 'node:crypto';
import { posting } from '../normalize.mjs';
import { boardQuery } from '../matching.mjs';

export const BROWSER_SITES = ['google', 'zip_recruiter'];

export function createBrowserSearch(browser) {
  if (!browser?.run) return null;
  const run = (site, input, { signal, resume, probe = false }) => {
    const { keywords, location, jobType, isRemote, distance, hoursOld, resultsWanted } = input;
    return browser.run('boardSearch', { site, keywords, location, jobType, isRemote, distance, hoursOld,
      resultsWanted, resume, probe }, { signal });
  };
  async function search(site, input, options) {
    const result = await run(site, input, options);
    if (result.status) return result;
    const postings = result.cards.slice(0, input.resultsWanted).map(card => {
      const id = String(card.externalId || card.jobUrl);
      const externalId = /^[\w-]{1,160}$/.test(id) ? id : createHash('sha256').update(id).digest('hex').slice(0, 32);
      return posting({ ...card, site, externalId, isRemote: /\bremote\b/i.test(card.location || '') || null });
    });
    return { postings };
  }
  search.ready = async (site, search, resume, signal) => (await run(site, { ...search, keywords: boardQuery(search.keywords) },
    { resume, probe: true, signal })).ready;
  return search;
}
