// 定时投递: which postings a schedule's batch applies to, chosen by Dayjob with no model.
//
// A posting can be picked when all of these hold: its status is in the batch's scope (saved, new); it is no
// duplicate of another; it is not closed; it has a link to open; no application is tracked for it; no application
// run for it is under way (busy); and no batch has tried it before, however that try ended, unless the user let a
// batch try it again (batch_tries.again_at). A new posting needs a score of at least minScore for its resume; an
// unscored one is never picked; a saved one is picked whatever its score (the user chose it).
// Order: saved first, then new; inside each by score, highest first (unscored last), then the newest posted.

const hostOf = address => { try { return new URL(address).hostname.toLowerCase(); } catch { return ''; } };
// The company a posting is of, as one batch counts it (perCompany).
export const companyKey = posting => String(posting.company || '').replace(/\s+/g, ' ').trim().toLowerCase() || `host:${hostOf(posting.apply_url || posting.job_url)}`;
// The site an application is made on: the host of the link it opens.
export const siteOf = posting => hostOf(posting.apply_url || posting.job_url);

export function batchCandidates(db, { scope = ['saved', 'new'], minScore = 70, busy = new Set() } = {}) {
  const statuses = scope.filter(item => item === 'saved' || item === 'new');
  if (!statuses.length) return [];
  const rows = db.prepare(`
    SELECT p.id, p.title, p.company, p.site, p.job_url, p.apply_url, p.status, p.date_posted, p.first_seen_at, p.open_confirmed_at, s.score
    FROM postings p
    LEFT JOIN scores s ON s.posting_id = p.id AND s.resume_id = p.resume_id
    WHERE p.status IN (${statuses.map(() => '?').join(', ')})
      AND p.duplicate_of IS NULL
      AND p.closed_at IS NULL
      AND (COALESCE(p.apply_url, '') <> '' OR COALESCE(p.job_url, '') <> '')
      AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.posting_id = p.id)
      AND NOT EXISTS (SELECT 1 FROM batch_tries t WHERE t.posting_id = p.id AND t.again_at IS NULL)
      AND (p.status = 'saved' OR (s.score IS NOT NULL AND s.score >= ?))
  `).all(...statuses, minScore);
  const posted = row => Date.parse(row.date_posted || row.first_seen_at) || 0;
  return rows.filter(row => !busy.has(row.id)).sort((a, b) => (a.status === b.status ? 0 : a.status === 'saved' ? -1 : 1)
    || (b.score ?? -1) - (a.score ?? -1) || posted(b) - posted(a) || String(a.id).localeCompare(String(b.id)));
}
