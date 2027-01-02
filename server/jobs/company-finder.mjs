import { parseHtml } from './normalize.mjs';
import { checkInOrder } from './scrapers/request-budget.mjs';
// Finds the job board a company keeps on Greenhouse, Lever or Ashby, which Dayjob can then follow every day:
// from a link to the board or to one of its jobs, from the careers page on the company's own website (the page
// names the board it uses), or from the company's name.
import { BOARDS, parseBoardSnapshot, parseCompanyBoard } from './scrapers/company-boards.mjs';
import { companyJobMatches, titleMatches } from './matching.mjs';

const ATS = Object.keys(BOARDS);
const HEADERS = { accept: 'application/json', 'user-agent': 'Dayjob/0.1 (personal job tracker)' };
const PAGE_HEADERS = { accept: 'text/html,application/xhtml+xml', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Dayjob/0.1 (personal job tracker)' };
const PAGE_CAP = 1500000;
const SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
// Words of a board's address that are not a company.
const NOT_A_SLUG = new Set(['embed', 'v0', 'v1', 'api', 'js', 'jobs', 'job_board', 'postings', 'posting-api', 'job-board', 'boards', 'careers', 'static', 'assets', 'www']);
const SUFFIXES = new Set(['inc', 'incorporated', 'llc', 'ltd', 'limited', 'corp', 'corporation', 'co', 'company', 'gmbh', 'plc', 'ag', 'sa', 'bv', 'pbc', 'lp', 'llp', 'holdings']);
const BOARD_HOSTS = /^(?:(?:job-)?boards(?:-api)?(?:\.eu)?\.greenhouse\.io|(?:jobs|api)(?:\.eu)?\.lever\.co|(?:jobs|api)\.ashbyhq\.com)$/i;
export const BOARD_LINKS = { greenhouse: slug => `https://job-boards.greenhouse.io/${slug}`, lever: slug => `https://jobs.lever.co/${slug}`, ashby: slug => `https://jobs.ashbyhq.com/${slug}` };

// Keep all letters for ownership checks, even when there is no Latin slug to guess.
export function companyName(name) {
  const words = String(name || '').normalize('NFKC').toLowerCase().replace(/['’`.]/g, '')
    .split(/[^\p{L}\p{N}\p{M}]+/u).filter(Boolean);
  while (words.length > 1 && SUFFIXES.has(words.at(-1))) words.pop();
  return words.join('');
}

export const boardKey = ({ ats, slug }) => 'board:' + ats + '/' + slug.toLowerCase();
export const nameKey = name => 'name:' + companyName(name);

export function linkedBoard(link) {
  const board = parseCompanyBoard(link);
  return board?.slug && SLUG.test(board.slug) && !NOT_A_SLUG.has(board.slug.toLowerCase()) ? board : null;
}

// The ids a board for that company usually has.
export function slugCandidates(name) {
  const words = String(name || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/['’`.]/g, '').replace(/&/g, ' and ')
    .split(/[^a-z0-9]+/).filter(Boolean);
  while (words.length > 1 && SUFFIXES.has(words.at(-1))) words.pop();
  if (!words.length) return [];
  const list = [words.join(''), words.join('-')];
  if (words.includes('and')) list.push(words.filter(word => word !== 'and').join(''));
  if (words.length > 1 && words[0].length >= 3) list.push(words[0]);
  return [...new Set(list)].filter(slug => SLUG.test(slug)).slice(0, 4);
}

// A page on the open web: https or http, a named host, and nothing on this computer or the local network.
export function publicPage(link) {
  let url;
  try { url = new URL(/^[a-z][\w+.-]*:\/\//i.test(link) ? link : `https://${link}`); } catch { return null; }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (!host.includes('.') || host.endsWith('.') || /^[\d.]+$/.test(host) || host.includes(':') || /(^|\.)(localhost|local|internal|lan|home|test|invalid)$/.test(host)) return null;
  return url;
}

// The boards a web page links to or embeds.
export function boardLinks(html) {
  const text = String(html || '').slice(0, PAGE_CAP).replace(/\\\//g, '/').replace(/&amp;/g, '&').replace(/\\u0026/g, '&');
  const found = new Map();
  for (const match of text.matchAll(/(?:https?:)?\/\/([a-z0-9.-]*(?:greenhouse\.io|lever\.co|ashbyhq\.com))(\/[^\s"'<>\\)]*)?/gi)) {
    // The hosts that carry boards; the vendors' own sites (www.greenhouse.io, lever.co) are not one.
    if (!BOARD_HOSTS.test(match[1])) continue;
    const board = linkedBoard('https://' + match[1] + (match[2] || ''));
    if (!board) continue;
    const key = boardKey(board);
    found.set(key, { ...board, count: (found.get(key)?.count || 0) + 1 });
  }
  // The board the page names most often first.
  return [...found.values()].sort((a, b) => b.count - a.count).map(({ ats, slug }) => ({ ats, slug })).slice(0, 4);
}

const jobCard = item => ({ title: item.title, location: item.location || [item.city, item.state].filter(Boolean).join(', ') || null,
  ...(item.isRemote ? { remote: true } : {}), url: item.jobUrl, posted: item.datePosted ? String(item.datePosted).slice(0, 10) : null });

export async function pageBoards(page, http) {
  const response = await http.request(page.href, { headers: PAGE_HEADERS, expect: 'text', allowStatus: [404, 410] });
  if (response.status === 404 || response.status === 410) return [];
  return boardLinks(response.body);
}

function titleName(html) {
  const title = parseHtml(String(html).slice(0, PAGE_CAP)).querySelector('title')?.text || '';
  return title.replace(/\s+/g, ' ').trim()
    .replace(/\s*[-–—|]\s*(?:Lever|Ashby)$/i, '')
    .replace(/^(?:jobs|careers|open positions|job openings) (?:at|with) /i, '')
    .replace(/\s+(?:[-–—|]\s*)?(?:jobs|careers|open positions|job openings)$/i, '').trim();
}

// A page linking to a board identifies it. A guessed slug needs a name supplied by the board itself.
export async function readBoard({ ats, slug }, name, { http, linked = false }) {
  const response = await http.request(BOARDS[ats].url(slug), { headers: HEADERS, expect: 'text', allowStatus: [400, 404, 410] });
  if ([400, 404, 410].includes(response.status)) return null;
  const body = typeof response.body === 'string' ? JSON.parse(response.body) : response.body;
  let own, titleError;
  const jobs = parseBoardSnapshot({ ats, slug, name: name || slug }, body, owner => { own = owner; });
  if (ats !== 'greenhouse' && !linked) {
    try {
      const page = await http.request(BOARD_LINKS[ats](slug), { headers: PAGE_HEADERS, expect: 'text', allowStatus: [404, 410] });
      if (page.status == null || page.status === 200) own = titleName(page.body);
    } catch (error) {
      // The finder can still show the jobs. A scheduled lookup can try the title again another day.
      titleError = error;
    }
  }
  const owner = companyName(own);
  const confirmed = linked || Boolean(owner && owner === companyName(name));
  return { ats, slug, name: own || (linked && name) || slug, confirmed, jobs, titleError };
}

// input: { company?, url?, keywords?, limit? }; at least one of company and url.
// -> { boards: [{ ats, slug, name, confirmed, link, open, matchingSearches, matchingKeywords?, jobs, followed }], looked: [...], note? }
// searches: the enabled saved searches (a followed board's jobs are kept when they match one of them).
export async function findCompanyBoards(input, { http, searches = [], companies = [], log = () => {} }) {
  const limit = input.limit || 8;
  const looked = [];
  const notes = [];
  let targets = [];
  let name = String(input.company || '').trim();
  if (input.url) {
    const direct = linkedBoard(input.url);
    if (direct) targets = [[direct]];
    else {
      const page = publicPage(input.url);
      if (!page) notes.push('That link is not a web page Dayjob can read.');
      else {
        try {
          const links = await pageBoards(page, http);
          looked.push(`${page.host}: ${links.length ? links.map(link => `${link.ats}/${link.slug}`).join(', ') : 'no board link in the page'}`);
          targets = links.map(link => [link]);
        } catch (error) {
          looked.push(`${page.host}: ${error.message}`);
        }
        // The site's own name is the next guess: careers.acme.com -> acme.
        if (!name) name = page.hostname.replace(/^(www|careers|jobs|boards|work|join)\./, '').split('.')[0];
      }
    }
  }
  // By name: each kind of board, trying the usual ids in turn until one exists.
  const linked = targets.length > 0;
  if (!targets.length && name) targets = ATS.map(ats => slugCandidates(name).map(slug => ({ ats, slug })));
  const boards = (await checkInOrder(targets, list => list[0]?.ats, async candidates => {
    for (const candidate of candidates) {
      try {
        const board = await readBoard(candidate, name, { http, linked });
        looked.push(`${candidate.ats}/${candidate.slug}: ${board ? `${board.jobs.length} open` : 'no such board'}`);
        if (board) return board;
      } catch (error) {
        looked.push(`${candidate.ats}/${candidate.slug}: ${error.message}`);
        log(`[dayjob] board ${candidate.ats}/${candidate.slug}: ${error.message}`);
        if (error.blocked) break;
      }
    }
    return null;
  })).filter(Boolean);
  const seen = new Set();
  const out = [];
  for (const board of boards) {
    const key = boardKey(board);
    if (seen.has(key)) continue;
    seen.add(key);
    const matching = board.jobs.filter(job => searches.some(search => companyJobMatches(job, search)));
    const wanted = input.keywords ? board.jobs.filter(job => titleMatches(job.title, input.keywords)) : null;
    const followed = companies.find(company => company.ats === board.ats && company.slug.toLowerCase() === board.slug.toLowerCase());
    out.push({ ats: board.ats, slug: board.slug, name: board.name, confirmed: board.confirmed, link: BOARD_LINKS[board.ats](board.slug), open: board.jobs.length,
      matchingSearches: matching.length, ...(wanted ? { matchingKeywords: wanted.length } : {}),
      jobs: (wanted || (matching.length ? matching : board.jobs)).slice(0, limit).map(jobCard),
      followed: Boolean(followed), ...(followed ? { companyId: followed.id, enabled: followed.enabled } : {}) });
  }
  // A board with jobs before an empty one: an unused board under the same name is common.
  out.sort((a, b) => b.open - a.open);
  if (!out.length) {
    notes.push(`No Greenhouse, Lever or Ashby board was found${name ? ` for ${name}` : ''}. The company may keep its jobs in another system (Workday, SmartRecruiters, iCIMS, its own site), `
      + 'which Dayjob cannot follow; a saved search with the company\'s name in its keywords finds its jobs on LinkedIn and Indeed instead. '
      + 'A link to the company\'s careers page, or to one of its job postings, may still lead to a board.');
  }
  return { boards: out, looked, ...(notes.length ? { note: notes.join(' ') } : {}) };
}
