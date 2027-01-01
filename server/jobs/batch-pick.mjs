import { jobKeys } from './posting-url.mjs';

// 定时投递: which postings a schedule's batch applies to, chosen by Dayjob with no model.
//
// An open alternate is eligible once its primary closes. A job with only technical failures may
// retry twice, in later runs. An explicit retry releases all older tries (again_at).
// Order: saved first, then new; inside each by score, highest first (unscored last), then the newest posted.

const hostOf = address => { try { return new URL(address).hostname.toLowerCase(); } catch { return ''; } };
// The company a posting is of, as one batch counts it (perCompany).
export const companyKey = posting => String(posting.company || '').replace(/\s+/g, ' ').trim().toLowerCase() || `host:${hostOf(posting.apply_url || posting.job_url)}`;
// The site an application is made on: the host of the link it opens.
export const siteOf = posting => hostOf(posting.apply_url || posting.job_url);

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
  // Re-importing an application link must not reset its two-retry allowance.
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
    if (history.size >= 3 || [...history].some(t => (runId != null && t.run_id === runId) || !t.did?.split(',').includes('technical'))) return false;
    ids.forEach(key => picked.add(key));
    return true;
  };
  const posted = row => Date.parse(row.date_posted || row.first_seen_at) || 0;
  return rows.sort((a, b) => (a.status === b.status ? 0 : a.status === 'saved' ? -1 : 1)
    || (b.score ?? -1) - (a.score ?? -1) || posted(b) - posted(a) || String(a.id).localeCompare(String(b.id))).filter(eligible);
}
