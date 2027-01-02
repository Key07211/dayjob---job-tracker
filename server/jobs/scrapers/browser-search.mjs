import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { extractEmails, guessSalary, htmlToText, isoDay, posting } from '../normalize.mjs';

export const DESKTOP_ONLY = 'Requires the Dayjob desktop app.';

function salary({ baseSalary, pay }, description) {
  const value = baseSalary?.value;
  const amount = n => n != null && Number.isFinite(Number(n)) ? Number(n) : null;
  const min = amount(value?.minValue ?? value?.value ?? value);
  const max = amount(value?.maxValue);
  if (min === null && max === null) return guessSalary(pay) || guessSalary(description);
  const unit = String(value?.unitText || '').toLowerCase();
  const interval = { hour: 'hourly', day: 'daily', week: 'weekly', month: 'monthly', year: 'yearly' }[unit] || unit || null;
  return { min, max, interval, currency: baseSalary.currency || 'USD', source: 'board' };
}

function fields(card) {
  const description = htmlToText(card.description);
  return { description, emails: extractEmails(description), salary: salary(card, description),
    companyUrl: card.companyUrl, applyUrl: card.applyUrl, datePosted: isoDay(card.datePosted),
    jobType: Array.isArray(card.jobType) ? card.jobType.join(', ') : card.jobType };
}

export function createBrowserSearch(browser, dataDir) {
  if (!browser?.run) return null;
  const run = (input, signal) => browser.run('boardSearch', input, { signal });
  async function read(input, signal) {
    const { html, ...result } = await run(input, signal);
    if (result.status === 'unavailable' && html && dataDir && dataDir !== ':memory:') {
      const directory = path.join(dataDir, 'search-pages');
      try {
        await mkdir(directory, { recursive: true });
        await writeFile(path.join(directory, input.site + '.html'), html);
      } catch { result.warnings = ['Could not save the unreadable search page.']; }
    }
    return result;
  }
  async function search(site, input, { signal, resume } = {}) {
    const { keywords, location, jobType, isRemote, distance, hoursOld, resultsWanted } = input;
    const result = await read({ site, keywords, location, jobType, isRemote, distance, hoursOld, resultsWanted, resume }, signal);
    if (result.status) return result;
    const postings = [], warnings = [];
    for (const card of result.cards) {
      try {
        const id = String(card.externalId || card.jobUrl).replace(/^(?:gd|go|zr)-/, '');
        const externalId = /^[\w-]+$/.test(id) ? id : createHash('sha256').update(id).digest('hex').slice(0, 32);
        postings.push(posting({ ...card, ...fields(card), site, externalId, isRemote: card.isRemote ?? (/\bremote\b/i.test(card.location || '') || null) }));
      } catch { warnings.push('Skipped an unreadable posting.'); }
    }
    return { postings, warnings };
  }
  search.detail = async ({ site, jobUrl, externalId }, { signal, resume }) => {
    const result = await read({ site, detail: { jobUrl, externalId }, resume }, signal);
    return result.status ? result : { detail: fields(result.detail) };
  };
  search.probe = (site, resume, signal) => run({ site, probe: true, resume }, signal);
  search.discard = (site, resume) => run({ site, discard: true, resume });
  search.finish = () => run({ finish: true });
  return search;
}
