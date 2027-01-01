import { createHash, randomUUID } from 'node:crypto';
import { createLedger } from '../review/ledger.mjs';
import { transaction } from './db.mjs';
import { jobKeys } from './posting-url.mjs';

const HOUR = 3600e3;
const TTL = { open: 6 * HOUR, closed: 24 * HOUR, unknown: HOUR / 4 };
const signature = row => createHash('sha256').update(JSON.stringify([row.job_url, row.apply_url])).digest('hex');
const unchanged = (row, expected) => !expected || (
  expected.id === row.id && expected.jobUrl === row.job_url && (expected.applyUrl ?? null) === row.apply_url &&
  expected.title === row.title && expected.company === row.company && expected.location === row.location &&
  expected.department === row.department && expected.status === row.status && expected.closedAt === row.closed_at &&
  expected.lastSeenAt === row.last_seen_at && expected.lastCheckedAt === row.last_checked_at
);

export function sameOpening(one, other) {
  const keys = jobKeys(one.applyUrl || one.jobUrl, one.company);
  return jobKeys(other.applyUrl || other.jobUrl, other.company).some(key => keys.includes(key));
}

// Keep a source's cache and the reason for a closure separate from its
// posting. Old versions can still open the file. Never keep raw landing URLs.
export function postingSourcesStore(db, now, postingRow) {
  db.exec(`CREATE TABLE IF NOT EXISTS posting_checks (
    posting_id TEXT PRIMARY KEY REFERENCES postings(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL, state TEXT NOT NULL, valid_until INTEGER NOT NULL,
    reason TEXT, closed_at TEXT, prior_status TEXT, closure_id TEXT, protected INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS closure_groups ON posting_checks(closure_id) WHERE closure_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS source_closures ON posting_checks(closed_at) WHERE closed_at IS NOT NULL;`);
  const query = sql => db.prepare(sql);
  const ledger = createLedger(db, now);
  const columns = 'id,site,external_id,status,duplicate_of,title,company,location,city,state,country,department,job_url,apply_url,closed_at,last_seen_at,last_checked_at';
  const rowFor = query(`SELECT ${columns} FROM postings WHERE id=?`);
  const checks = query('SELECT * FROM posting_checks WHERE posting_id=?');
  const record = query(`INSERT INTO posting_checks(posting_id,fingerprint,state,valid_until,reason,closed_at,prior_status,protected,closure_id)
    VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(posting_id) DO UPDATE SET fingerprint=excluded.fingerprint,state=excluded.state,
    valid_until=excluded.valid_until,reason=excluded.reason,closed_at=excluded.closed_at,prior_status=excluded.prior_status,protected=excluded.protected,closure_id=excluded.closure_id`);
  const others = query(`SELECT ${columns} FROM postings WHERE (id=? OR duplicate_of=?) AND id<>?
    ORDER BY first_seen_at,id`);
  function group(row) {
    const id = row.duplicate_of || row.id;
    return others.all(id, id, row.id);
  }
  const applicationStateForSource = id => ledger.state({ postingId: id });
  const hasApplicationForSource = id => ['confirmed', 'sending'].includes(applicationStateForSource(id));
  // Reading a pending receipt never releases it. Only reserve() may
  // replace this exact attempt, atomically with the authorized retry.
  function pendingIntent(id) {
    const target = { postingId: id };
    if (ledger.state(target) === 'pending') return ledger.previous(target)?.id;
  }
  function postingSources(id) {
    const row = rowFor.get(id);
    if (!row || hasApplicationForSource(id)) return [];
    const original = postingRow(row);
    return group(row)
      .filter(other => !other.closed_at && other.status !== 'dismissed' && !hasApplicationForSource(other.id))
      .map(other => {
        const item = postingRow(other);
        return { ...item, safeToSwitch: sameOpening(original, item) };
      });
  }
  function postingCache(id) {
    const check = checks.get(id);
    if (!check || check.valid_until <= now().getTime()) return null;
    const row = rowFor.get(id);
    if (!row || check.closed_at !== row.closed_at || check.fingerprint !== signature(row)) return null;
    return check.state;
  }
  function cachePosting(id, state, { expected, retryAfterMs, reason } = {}) {
    const row = rowFor.get(id);
    if (!row || !unchanged(row, expected) || !Object.hasOwn(TTL, state) || (state === 'closed' && !row.closed_at)) return false;
    if (row.closed_at && state === 'open') return false;
    const check = checks.get(id);
    // Preserve the closure's original URL and status when a later fetch edits the posting.
    if (row.closed_at && check?.closure_id && (check.fingerprint !== signature(row) || check.prior_status !== row.status)) return false;
    if (check?.reason === 'site-unavailable' && state === 'unknown' && check.valid_until > now().getTime()) return false;
    const delay = state === 'unknown' && Number.isFinite(retryAfterMs) ? Math.min(24 * HOUR, Math.max(TTL.unknown, retryAfterMs)) : TTL[state];
    const note = row.closed_at ? check?.reason : state === 'unknown' && reason === 'site-unavailable' ? reason : null;
    record.run(id, signature(row), state, now().getTime() + delay, note || null, row.closed_at, row.status,
      check?.protected || 0, row.closed_at ? check?.closure_id || null : null);
    return true;
  }

  function closePostings(entries) {
    if (!entries.length) return { changed: false };
    return transaction(db, () => {
      const checked = [];
      for (const { id, status, reason, expected } of entries) {
        const row = rowFor.get(id);
        if (!row || row.closed_at || row.status === 'dismissed' || !unchanged(row, expected)) return { changed: false };
        if (checked.length && !sameOpening(postingRow(checked[0].row), postingRow(row))) return { changed: false };
        if (applicationStateForSource(id)) return { changed: false, protected: true };
        const code = status === 404 || status === 410 ? 'http-' + status : reason === 'withdrawn' ? reason : 'site-check';
        if (checks.get(id)?.protected && !code.startsWith('http-')) return { changed: false, protected: true };
        checked.push({ row, code });
      }
      const at = now();
      // A stale undo must not match a newer closure in the same millisecond.
      const closedAt = new Date(Math.max(+at, ...checked.map(({ row }) => (Date.parse(row.last_checked_at) || 0) + 1))).toISOString();
      const groupId = randomUUID();
      const close = query('UPDATE postings SET closed_at=?,last_checked_at=?,open_confirmed_at=NULL WHERE id=?');
      for (const { row, code } of checked) {
        close.run(closedAt, closedAt, row.id);
        record.run(row.id, signature(row), 'closed', at.getTime() + TTL.closed, code, closedAt, row.status, 0, groupId);
      }
      return { changed: true, closed: true, closedAt, ids: checked.map(item => item.row.id) };
    });
  }
  const closePosting = (id, info = {}) => closePostings([{ ...info, id }]);
  function reopenPosting(id, { closedAt } = {}) {
    return transaction(db, () => {
      const row = rowFor.get(id);
      if (!row?.closed_at || (closedAt && closedAt !== row.closed_at)) return false;
      // A single user action reopens exactly the listings closed together,
      // including after a restart. Timestamps alone do not identify a group.
      const receipt = checks.get(id);
      const groupId = receipt?.closed_at === row.closed_at && receipt.closure_id;
      const entries = groupId
        ? query('SELECT posting_id,prior_status,fingerprint FROM posting_checks WHERE closure_id=?').all(receipt.closure_id)
        : [{ posting_id: id, prior_status: row.status }];
      const rows = [];
      for (const entry of entries) {
        const item = rowFor.get(entry.posting_id);
        if (item?.closed_at !== row.closed_at || item.status !== entry.prior_status ||
            (groupId && signature(item) !== entry.fingerprint) || hasApplicationForSource(item.id)) continue;
        rows.push(item);
      }
      if (!rows.length) return false;
      const reopen = query('UPDATE postings SET closed_at=NULL,open_confirmed_at=NULL WHERE id=?');
      for (const item of rows) {
        reopen.run(item.id);
        record.run(item.id, signature(item), 'unknown', 0, null, null, item.status, 1, null);
      }
      return true;
    });
  }
  return { postingSources, postingCache, cachePosting, closePosting, closePostings, reopenPosting, hasApplicationForSource, applicationStateForSource, pendingIntent };
}
