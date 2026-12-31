import { createHash } from 'node:crypto';
import { createLedger } from '../review/ledger.mjs';
import { transaction } from './db.mjs';
import { dedupeKey } from './normalize.mjs';
import { wentToSignIn } from './close-check.mjs';

const HOUR = 3600e3;
const TTL = { open: 6 * HOUR, closed: 24 * HOUR, unknown: HOUR / 4 };
const sameText = (a, b) => !a || !b || a.trim().toLowerCase() === b.trim().toLowerCase();
const signature = row => createHash('sha256').update(JSON.stringify([row.job_url, row.apply_url])).digest('hex');
// Keep the original receipt independent of the mutable URL cache. Refreshing
// a cache entry must not let an old undo reopen a different job or subset.
function closureId(rows, closedAt) {
  const members = rows.map(row => [row.id, row.status, signature(row)]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
  return createHash('sha256').update(JSON.stringify([closedAt, members])).digest('hex');
}

const unchanged = (row, expected) => !expected || (
  expected.id === row.id && expected.jobUrl === row.job_url && (expected.applyUrl ?? null) === row.apply_url &&
  expected.title === row.title && expected.company === row.company && expected.location === row.location &&
  expected.department === row.department && expected.status === row.status && expected.closedAt === row.closed_at &&
  expected.lastSeenAt === row.last_seen_at && expected.lastCheckedAt === row.last_checked_at
);

// Cross-board listing IDs belong to different namespaces. Only a requisition
// explicitly identified by an employer, or the same job-specific destination,
// can make an otherwise similar listing safe to use automatically.
const numeric = id => id.replace(/^R(?:EQ)?-?(?=\d)/i, '').toLowerCase();

function target(address) {
  let url;
  try { url = new URL(address); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || wentToSignIn('', address)) return null;
  const ids = new Set(), local = new Set();
  for (const [name, value] of [...url.searchParams]) {
    if (/^(?:utm_\w+|fbclid|gclid)$/i.test(name)) url.searchParams.delete(name);
    if (/^(?:req_?id|requisition(?:_?(?:id|number))?|jobreqid|career_job_req_id)$/i.test(name)) ids.add(value);
    if (/^(?:job_?id|gh_jid|jk|positionid)$/i.test(name) && value) local.add(value);
  }
  for (const match of url.pathname.matchAll(/(?:^|[_/])(R(?:EQ)?-?\d{4,})(?=\/|$)/gi)) ids.add(match[1]);
  for (const match of url.pathname.matchAll(/\/(?:jobs?|posting|positions?|roles?)\/(\d+)(?=\/|$)/gi)) local.add(match[1]);
  const reference = [...ids][0] || '';
  if (reference && !/^(?=.{3,60}$)(?=.*\d)[\w.-]+$/.test(reference)) return null;
  url.searchParams.sort();
  const path = url.pathname.replace(/\/+$/, '');
  const unique = local.size || reference || /\/(?:jobs?|posting|positions?|roles?|requisition)\/(?!apply|search|list|view)[^/]+/i.test(path)
    || /\/(?:\d{4,}|[a-f0-9-]{20,})\b/i.test(path);
  // A local board ID can disqualify an ambiguous destination. It cannot
  // authenticate a cross-board match on its own.
  return { url: unique ? url.href : '', reference: reference.toLowerCase(), ids, local };
}

// The search key deliberately folds suffixes such as "Technology".
// Carrying an application to another site requires a narrower match.
const employer = name => name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ')
  .trim().replace(/\b(?:inc|llc|ltd|corp|corporation|co|company)$/, '').trim();

export function sameOpening(one, other) {
  return matches(one, other, false);
}

function matches(one, other, guardOnly) {
  if (!one?.company || !other?.company || !one.title || !other.title) return false;
  if (!employer(one.company) || employer(one.company) !== employer(other.company) || dedupeKey(one) !== dedupeKey(other) || !sameText(one.department, other.department)
      || !sameText(one.state, other.state) || !sameText(one.country, other.country)) return false;
  const a = target(one.applyUrl || one.jobUrl), b = target(other.applyUrl || other.jobUrl);
  if (!a || !b) return false;
  const evidence = (job, destination) => {
    const landing = job.applyUrl ? target(job.jobUrl) : destination;
    const ids = new Set([...destination.ids, ...(landing?.ids || [])].map(id => id.toLowerCase()).filter(Boolean));
    if (/^R(?:EQ)?-?\d{4,}$/i.test(job.externalId)) ids.add(job.externalId.toLowerCase());
    const conflict = !landing || ids.size > 1 || new Set([...destination.local, ...ids].map(numeric)).size > 1;
    return { ids, conflict };
  };
  const left = evidence(one, a), right = evidence(other, b);
  const identical = Boolean(a.url && a.url === b.url);
  // A related board or external ID may warn against a second submission or
  // veto a mismatch, but it must never authorize a different destination.
  const shared = [...left.ids].some(id => right.ids.has(id));
  if (guardOnly) return identical || shared;
  if (left.conflict || right.conflict || (left.ids.size && right.ids.size && !shared)) return false;
  return identical || Boolean(a.reference && a.reference === b.reference);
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
  const tracked = query('SELECT to_check_at FROM applications WHERE posting_id=?');
  const working = query("SELECT 1 FROM assistant_runs WHERE posting_id=? AND state IN ('queued','working')");
  function protectedSource(row, exceptId, again = false) {
    const application = tracked.get(row.id);
    // Only an explicit, same-posting revisit can look past its own confirmed
    // receipt. Other sources and all writes still use the ordinary guard.
    const review = again === true && application && !application.to_check_at;
    if (!review && (row.status === 'applied' || application)) return true;
    if (row.id !== exceptId && working.get(row.id)) return true;
    const receipt = ledger.previous({ postingId: row.id, postingUrl: row.job_url, applyUrl: row.apply_url });
    return Boolean(receipt && !(review && receipt.state === 'confirmed'));
  }
  function hasApplicationForSource(id, { exceptId = id, again = false } = {}) {
    const row = rowFor.get(id);
    if (!row || protectedSource(row, exceptId, again)) return true;
    if (ledger.recordedElsewhere({ postingId: id, applyUrl: row.apply_url || row.job_url })) return true;
    const item = postingRow(row);
    return group(row).some(other => matches(item, postingRow(other), true) && protectedSource(other, exceptId));
  }
  function postingSources(id) {
    const row = rowFor.get(id);
    if (!row || protectedSource(row, id)) return [];
    const original = postingRow(row);
    return group(row)
      .filter(other => !other.closed_at && other.status !== 'dismissed' && !protectedSource(other, id))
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
    if (check?.reason === 'site-unavailable' && state === 'unknown' && check.valid_until > now().getTime()) return false;
    const delay = state === 'unknown' && Number.isFinite(retryAfterMs) ? Math.min(24 * HOUR, Math.max(TTL.unknown, retryAfterMs)) : TTL[state];
    const note = row.closed_at ? check?.reason : state === 'unknown' && reason === 'site-unavailable' ? reason : null;
    record.run(id, signature(row), state, now().getTime() + delay, note || null, row.closed_at, row.status,
      check?.protected || 0, row.closed_at ? check?.closure_id || null : null);
    return true;
  }

  function closePostings(entries, { exceptId = entries[0]?.id } = {}) {
    if (!entries.length) return { changed: false };
    return transaction(db, () => {
      const checked = [];
      for (const { id, status, reason, expected } of entries) {
        const row = rowFor.get(id);
        if (!row || row.closed_at || row.status === 'dismissed' || !unchanged(row, expected)) return { changed: false };
        if (checked.length && !sameOpening(postingRow(checked[0].row), postingRow(row))) return { changed: false };
        if (hasApplicationForSource(id, { exceptId })) return { changed: false, protected: true };
        const code = status === 404 || status === 410 ? 'http-' + status : reason === 'withdrawn' ? reason : 'site-check';
        if (checks.get(id)?.protected && !code.startsWith('http-')) return { changed: false, protected: true };
        checked.push({ row, code });
      }
      const at = now();
      // A stale undo must not match a newer closure in the same millisecond.
      const closedAt = new Date(Math.max(+at, ...checked.map(({ row }) => (Date.parse(row.last_checked_at) || 0) + 1))).toISOString();
      const groupId = closureId(checked.map(item => item.row), closedAt);
      const close = query('UPDATE postings SET closed_at=?,last_checked_at=?,open_confirmed_at=NULL WHERE id=?');
      for (const { row, code } of checked) {
        close.run(closedAt, closedAt, row.id);
        record.run(row.id, signature(row), 'closed', at.getTime() + TTL.closed, code, closedAt, row.status, 0, groupId);
      }
      return { changed: true, closed: true, closedAt, ids: checked.map(item => item.row.id) };
    });
  }
  const closePosting = (id, info = {}) => closePostings([{ ...info, id }], info);
  function holdPosting(id, { expected, closedAt } = {}) {
    return transaction(db, () => {
      const row = rowFor.get(id), check = checks.get(id);
      if (!row?.closed_at || row.closed_at !== closedAt || check?.closed_at !== closedAt || row.last_checked_at !== closedAt || !check.reason?.startsWith('http-') ||
          check.prior_status !== row.status || signature(row) !== check.fingerprint || hasApplicationForSource(id) ||
          (expected && expected.lastSeenAt !== row.last_seen_at)) return { changed: false };
      query('UPDATE postings SET closed_at=NULL WHERE id=?').run(id);
      cachePosting(id, 'unknown', { reason: 'site-unavailable' });
      return { changed: true };
    });
  }
  function reopenPosting(id, { closedAt } = {}) {
    return transaction(db, () => {
      const row = rowFor.get(id);
      if (!row?.closed_at || (closedAt && closedAt !== row.closed_at)) return false;
      // A single user action reopens exactly the listings closed together,
      // including after a restart. Timestamps alone do not identify a group.
      const receipt = checks.get(id);
      const groupId = receipt?.closed_at === row.closed_at && receipt.closure_id;
      const entries = groupId
        ? query('SELECT posting_id,prior_status FROM posting_checks WHERE closure_id=?').all(receipt.closure_id)
        : [{ posting_id: id, prior_status: row.status }];
      const rows = [];
      for (const entry of entries) {
        const item = rowFor.get(entry.posting_id);
        if (item?.closed_at !== row.closed_at || item.status !== entry.prior_status ||
            hasApplicationForSource(item.id, { exceptId: null })) return false;
        rows.push(item);
      }
      if (groupId && groupId !== closureId(rows, row.closed_at)) return false;
      const reopen = query('UPDATE postings SET closed_at=NULL,open_confirmed_at=NULL WHERE id=?');
      for (const item of rows) {
        reopen.run(item.id);
        record.run(item.id, signature(item), 'unknown', 0, null, null, item.status, 1, null);
      }
      return true;
    });
  }
  return { postingSources, postingCache, cachePosting, closePosting, closePostings, holdPosting, reopenPosting, hasApplicationForSource };
}
