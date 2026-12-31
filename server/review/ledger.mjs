import { randomUUID, createHash } from 'node:crypto';
import { transaction } from '../jobs/db.mjs';
import { HttpError } from '../http.mjs';

const refuse = code => {
  throw new HttpError(409, code);
};
const digest = value => createHash('sha256').update(value).digest('hex');

// Stable IDs bind aliases. Never use a company/title similarity or the
// current task ID as an application identity.
function aliases({ postingId, url, postingUrl, applyUrl }, linksOnly = false) {
  const keys = new Set();
  if (String(postingId ?? '').trim()) keys.add('posting:' + String(postingId).trim());
  let fallback;
  for (const address of [postingUrl, applyUrl, url]) {
    if (!address) continue;
    let link;
    try {
      link = new URL(address);
    } catch {
      continue;
    }
    if (!/^https?:$/.test(link.protocol)) continue;
    const query = [...link.searchParams].filter(([key]) =>
      /^(?:gh_jid|job_?id|job|reqid|jobreqid|requisitionid|career_job_req_id|jk|requisition|positionid)$/i.test(key)
    );
    if (link.pathname === '/embed/job_app' && link.hostname.endsWith('.greenhouse.io')) {
      for (const k of ['for', 'token']) if (link.searchParams.has(k)) query.push([k, link.searchParams.get(k)]);
    }
    const path = link.pathname.replace(/\/+$/, '');
    const parts = path.replace(/\/(?:apply|application|submit|review|step[-_]?\d+)$/i, '');
    // A tab may have only a named path. Ignore fragments and transient
    // query parameters. A shared /apply endpoint cannot link two postings.
    if (address === url && path) fallback = 'path:' + link.origin + (parts || path);
    if (
      !query.length &&
      !/\/(?:jobs?|positions?|view|posting|requisition|careers?|roles?)\/[^/]+/i.test(parts) &&
      !/\/(?:\d{4,}|[a-f0-9-]{20,})\b/i.test(parts)
    )
      continue;
    keys.add('link:' + link.origin + parts + '?' + new URLSearchParams(query.sort()));
  }
  if (linksOnly) return [...keys];
  if (!keys.size && fallback) keys.add(fallback);
  if (!keys.size) refuse('TARGET_UNKNOWN');
  return [...keys].map(digest);
}

export function createLedger(db, now = () => new Date()) {
  const q = sql => db.prepare(sql);
  const stamp = () => now().toISOString();
  function incident(rule, reason) {
    if (!/^[a-z][a-zA-Z0-9_.:-]{0,100}$/.test(rule) || !/^[A-Z_]{2,40}$/.test(reason)) refuse('BAD_RULE');
    q(`INSERT INTO rule_incidents VALUES(?,?,1,0,?)
      ON CONFLICT(rule) DO UPDATE SET hits=hits+1,reason=excluded.reason,updated_at=excluded.updated_at,
      blocked=0`).run(rule, reason, stamp());
  }
  function previous(target) {
    for (const alias of aliases(target)) {
      const row = q(`SELECT id, state, created_at FROM submission_attempts
          JOIN submission_aliases ON intent=id WHERE alias=?`).get(alias);
      if (row) return row;
    }
  }
  // A manually tracked application has no submission alias. A second import
  // of that exact destination can also belong to a different duplicate group.
  // Narrow to the same path in SQL, then compare the normal stable job keys
  // (including any requisition in the query). Shared /apply pages have no key.
  // A receipt-only migration snapshot may not include the job-link columns.
  const hasLinks = q("SELECT 1 FROM pragma_table_info('postings') WHERE name='apply_url'").get();
  const destination = hasLinks && q("SELECT COALESCE(NULLIF(apply_url,''),job_url) AS url FROM postings WHERE id=?");
  const recorded = hasLinks && q(`SELECT COALESCE(NULLIF(p.apply_url,''),p.job_url) AS url
    FROM applications a JOIN postings p ON p.id=a.posting_id
    WHERE a.posting_id<>? AND instr(COALESCE(NULLIF(p.apply_url,''),p.job_url),?)=1`);
  function recordedElsewhere({ postingId, applyUrl, postingUrl, url }) {
    const address = applyUrl || (postingId && destination?.get(postingId)?.url) || postingUrl || url;
    if (!address) return false;
    if (!hasLinks || typeof address !== 'string') refuse('TARGET_UNKNOWN');
    const path = address.split(/[?#]/, 1)[0].replace(/\/+$/, '');
    const key = link => aliases({ applyUrl: link }, true)[0];
    const identity = key(address);
    if (!identity) return false;
    return recorded.all(postingId || '', path).some(row => key(row.url) === identity);
  }
  function reserve(target, retry) {
    const keys = aliases(target);
    return transaction(db, () => {
      if (recordedElsewhere(target)) refuse('ALREADY_SENT');
      const match = previous(target);
      if (match?.state === 'confirmed') refuse('ALREADY_SENT');
      if (match?.id !== retry) refuse('SEND_UNKNOWN');
      if (match) {
        if (target.batch || target.scheduled) refuse('SEND_UNKNOWN');
        q("UPDATE submission_attempts SET state='cleared', updated_at=? WHERE id=?").run(stamp(), retry);
        q('DELETE FROM submission_aliases WHERE intent=?').run(retry);
        if (previous(target)) refuse('SEND_UNKNOWN');
      }
      const id = randomUUID();
      q('INSERT INTO submission_attempts(id,target,state,created_at,updated_at,posting_id) VALUES(?,?,?,?,?,?)').run(
        id,
        keys[0],
        'pending',
        stamp(),
        stamp(),
        target.postingId || null
      );
      for (const alias of keys) q('INSERT INTO submission_aliases VALUES(?,?)').run(alias, id);
      return id;
    });
  }
  function reconcile(id, decision) {
    if (!['sent', 'not-sent'].includes(decision)) refuse('SEND_UNKNOWN');
    transaction(db, () => {
      const state = decision === 'sent' ? 'confirmed' : 'cleared';
      const updated = q("UPDATE submission_attempts SET state=?,updated_at=? WHERE id=? AND state='pending'").run(
        state,
        stamp(),
        id
      );
      if (updated.changes !== 1) refuse('SEND_UNKNOWN');
      if (state === 'cleared') q('DELETE FROM submission_aliases WHERE intent=?').run(id);
    });
  }
  return {
    incident,
    recordedElsewhere,
    previous,
    reserve,
    reconcile,
    confirmed: id => reconcile(id, 'sent'),
    status: () => ({
      pending: q(
        `SELECT s.id, s.created_at, substr(p.title,1,140) AS title, substr(p.company,1,100) AS company
          FROM submission_attempts s LEFT JOIN postings p ON p.id=s.posting_id
          WHERE s.state='pending' ORDER BY s.created_at DESC LIMIT 100`
      ).all(),
      blocked: [],
      incidents: q('SELECT rule,hits,reason FROM rule_incidents ORDER BY updated_at DESC').all(),
    }),
  };
}
