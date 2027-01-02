import { jobKeys } from './posting-url.mjs';

// 定时投递: which postings a schedule's batch applies to, chosen by Dayjob with no model.
//
// An alternate is eligible once its primary closes. Only a first technical failure
// permits one later automatic retry. An explicit retry releases older tries (again_at).
// Order: saved first, then new; inside each by score, highest first (unscored last), then the newest posted.

// Shared boards have tenants on a path (or in a query). An unknown tenant
// cannot pause every employer on that host. Use the posting itself as fallback.
function address(posting) {
  try { return new URL(posting.apply_url || posting.job_url); } catch { return null; }
}
export const siteOf = posting => address(posting)?.hostname.toLowerCase() || '';
function employerSite(posting) {
  const url = address(posting);
  const host = url?.hostname.toLowerCase() || '';
  if (!host) return 'posting:' + posting.id;
  const board = url.searchParams.get('for') || url.searchParams.get('company') || url.searchParams.get('tenant');
  if (board) return 'board:' + host + '/' + board.toLowerCase();
  const first = url.pathname.split('/')[1];
  if (first && !/^(?:jobs?|embed|apply|careers?|view|jobdetail|en(?:-us)?|\d+)$/i.test(first)
      && /(?:greenhouse\.io|lever\.co|ashbyhq\.com|smartrecruiters\.com|jobvite\.com|workable\.com)$/.test(host)) return 'board:' + host + '/' + first.toLowerCase();
  return posting.id ? 'posting:' + posting.id : 'host:' + host;
}
export function companyKey(posting) {
  const company = String(posting.company || '').replace(/\s+/g, ' ').trim().toLowerCase();
  return company && company !== 'unknown company' ? company : employerSite(posting);
}
export const failureSite = posting => siteOf(posting) + '/' + companyKey(posting);

export function batchCandidates(db, { scope = ['saved', 'new'], minScore = 70, busy = new Set(), runId = null } = {}) {
  const statuses = scope.filter(item => item === 'saved' || item === 'new');
  if (!statuses.length) return [];
  const rows = db.prepare(`
    SELECT p.id, p.title, p.company, p.site, p.job_url, p.apply_url, p.status, p.date_posted, p.first_seen_at, p.open_confirmed_at, s.score
    FROM postings p
    LEFT JOIN scores s ON s.posting_id = p.id AND s.resume_id = p.resume_id
    WHERE p.status IN (${statuses.map(() => '?').join(', ')})
      AND (p.duplicate_of IS NULL OR EXISTS (
        SELECT 1 FROM postings original WHERE original.id = p.duplicate_of AND original.closed_at IS NOT NULL
          AND original.status IN ('saved', 'new')
      ))
      AND p.closed_at IS NULL
      AND (COALESCE(p.apply_url, '') <> '' OR COALESCE(p.job_url, '') <> '')
      AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.posting_id = p.id)
      AND (p.status = 'saved' OR (s.score IS NOT NULL AND s.score >= ?))
  `).all(...statuses, minScore);
  // Re-importing the same job must not grant another retry.
  const keys = p => [p.id, ...jobKeys(p.apply_url || p.job_url, p.company)];
  const tries = new Map();
  for (const row of db.prepare(`SELECT p.id, p.company, p.job_url, p.apply_url, t.run_id, t.did
    FROM batch_tries t JOIN postings p ON t.posting_id=p.id WHERE t.again_at IS NULL`).iterate()) {
    for (const key of keys(row)) {
      if (!tries.has(key)) tries.set(key, []);
      tries.get(key).push(row);
    }
  }
  const picked = new Set();
  const eligible = row => {
    const ids = keys(row);
    if (busy.has(row.id) || ids.some(key => picked.has(key))) return false;
    const history = new Set(ids.flatMap(key => tries.get(key) || []));
    if (history.size >= 2 || [...history].some(t => (runId != null && t.run_id === runId) || !t.did?.split(',').includes('technical'))) return false;
    ids.forEach(key => picked.add(key));
    return true;
  };
  const posted = row => Date.parse(row.date_posted || row.first_seen_at) || 0;
  return rows.sort((a, b) => (a.status === b.status ? 0 : a.status === 'saved' ? -1 : 1)
    || (b.score ?? -1) - (a.score ?? -1) || posted(b) - posted(a) || String(a.id).localeCompare(String(b.id))).filter(eligible);
}
