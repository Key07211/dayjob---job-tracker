import { boardKey, companyName, linkedBoard, nameKey, pageBoards, publicPage, readBoard, slugCandidates } from './company-finder.mjs';
import { localDay } from './scheduler.mjs';
import { BOARDS } from './scrapers/company-boards.mjs';
import { ScrapeError } from './scrapers/http-client.mjs';

export const COMPANY_DELAY_MS = 800;

function* newLinks(repo) {
  const known = new Set(repo.listCompanies().map(boardKey));
  for (const row of repo.companyLinks()) {
    for (const link of [row.apply_url, row.job_url]) {
      if (!link) continue;
      const board = linkedBoard(link);
      if (!board) continue;
      const key = boardKey(board);
      const name = row.company || board.slug;
      if (known.has(key) || repo.companyCheck(key) || repo.companyCheck(nameKey(name)) === 'declined') continue;
      known.add(key);
      yield { ...board, name, addedBy: 'link' };
    }
  }
}

export function canStartSearch(repo, { searchIds, companyIds }) {
  return repo.listSearches().some(search => search.enabled) || repo.listCompanies().some(company => company.enabled)
    || (!searchIds?.length && !companyIds?.length && newLinks(repo).some(Boolean));
}

export function followLinks(repo, log) {
  const added = new Set();
  for (const board of newLinks(repo)) {
    try { added.add(repo.addCompany(board).id); }
    catch { log('[dayjob] Skipped an unreadable company link.'); }
  }
  return added;
}

const JOB_SITE = /(^|\.)(linkedin|indeed|glassdoor|ziprecruiter|google|joinhandshake|handshake|greenhouse|lever|ashbyhq|myworkdayjobs|smartrecruiters|icims|workable)\./i;

function candidates(repo, companies, known) {
  const following = new Set(companies.map(company => nameKey(company.name)));
  const names = new Map();
  for (const { company, company_url, apply_url, job_url } of repo.companyNames()) {
    if (!companyName(company)) continue;
    const key = nameKey(company);
    if (following.has(key) || repo.companyCheck(key)) continue;
    // A board can have a different display name from the saved posting that led to it.
    const links = [apply_url, job_url].filter(Boolean).map(linkedBoard).filter(Boolean);
    if (links.some(board => known.has(boardKey(board)) || repo.companyCheck(boardKey(board)) === 'declined')) {
      following.add(key);
      names.delete(key);
      continue;
    }
    // Keep the newest name, but an older posting might be the one with the company's own website.
    if (!names.has(key)) names.set(key, { name: company });
    const item = names.get(key);
    if (!item.page && company_url) {
      const page = publicPage(company_url);
      if (page && !JOB_SITE.test(page.hostname)) item.page = page;
    }
  }
  return names;
}

function today(repo, now) {
  const day = localDay(now());
  const counter = repo.getMeta('companyLookups');
  return counter?.day === day ? counter : { day, count: 0, tried: [] };
}

export function noteBoardRefusal(repo, now, error) {
  if (!error.blocked && ![403, 429, 999].includes(error.status)) return false;
  repo.setMeta('companyLookups', { ...today(repo, now), stopped: true });
  return true;
}

// The company page is evidence on its own. Only guesses need the board's listing and name.
async function lookup({ name, page }, { http, repo, now, signal, known }) {
  const available = board => !known.has(boardKey(board)) && !repo.companyCheck(boardKey(board));
  if (page) {
    // Many company websites refuse programs for good: the name is tried then, so that they do not use up every day's lookups.
    const links = await pageBoards(page, http).catch(() => { signal?.throwIfAborted(); return []; });
    if (links.length) return links.find(available);
  }
  const slugs = slugCandidates(name);
  let failure;
  for (const ats of Object.keys(BOARDS)) {
    for (const slug of slugs) {
      if (!available({ ats, slug })) continue;
      try {
        const board = await readBoard({ ats, slug }, name, { http });
        if (board?.titleError) throw board.titleError;
        if (board?.confirmed) return board;
      } catch (error) {
        signal?.throwIfAborted();
        if (noteBoardRefusal(repo, now, error)) throw error;
        failure = error;
      }
    }
  }
  if (failure) throw failure;
}

export async function followNames({ repo, now, signal, http, afterBoard, entry, added }) {
  let pause = afterBoard;
  const spaced = {
    async request(url, options) {
      if (pause) await http.sleep(COMPANY_DELAY_MS);
      pause = true;
      const response = await http.request(url, { ...options, autoRetry: false });
      if (response.status >= 400 && !options.allowStatus?.includes(response.status)) {
        throw new ScrapeError('HTTP ' + response.status, { status: response.status });
      }
      return response;
    },
  };
  const companies = repo.listCompanies();
  const known = new Set(companies.map(boardKey));
  for (const [key, item] of candidates(repo, companies, known)) {
    const counter = today(repo, now);
    if (signal?.aborted || counter.stopped || counter.count >= 10) break;
    if (counter.tried.includes(key)) continue;
    counter.count++;
    counter.tried.push(key);
    repo.setMeta('companyLookups', counter);
    entry.looked++;
    try {
      const board = await lookup(item, { http: spaced, repo, now, signal, known });
      if (signal?.aborted) break;
      // A manual unfollow during a request takes precedence over its result.
      if (repo.companyCheck(key)) continue;
      if (!board) repo.recordCompanyCheck(key, 'none');
      else if (!repo.companyCheck(boardKey(board))) {
        const company = repo.addCompany({ ats: board.ats, slug: board.slug, name: item.name, addedBy: 'name' });
        known.add(boardKey(board));
        if (company.addedBy === 'name') added.add(company.id);
      }
    } catch {
      // No permanent result for an interrupted or failed lookup. The daily counter still includes the attempt.
    }
  }
}
