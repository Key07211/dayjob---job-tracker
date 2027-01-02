import { randomUUID, createHash } from 'node:crypto';
import { transaction } from '../jobs/db.mjs';
import { jobKeys } from '../jobs/posting-url.mjs';
import { HttpError } from '../http.mjs';

const refuse = code => {
  throw new HttpError(409, code);
};
const digest = value => createHash('sha256').update(value).digest('hex');

// All senders share a single in-flight registry on the backend connection.
// A basic send may reuse a pending receipt. The strict path requires its card.
const dispatches = new WeakMap();

export function createLedger(db, now = () => new Date()) {
  const q = sql => db.prepare(sql);
  const stamp = () => now().toISOString();
  function incident(rule, reason) {
    if (!/^[a-z][a-zA-Z0-9_.:-]{0,100}$/.test(rule) || !/^[A-Z_]{2,40}$/.test(reason)) refuse('BAD_RULE');
    q(`INSERT INTO rule_incidents VALUES(?,?,1,0,?)
      ON CONFLICT(rule) DO UPDATE SET hits=hits+1,reason=excluded.reason,updated_at=excluded.updated_at,
      blocked=0`).run(rule, reason, stamp());
  }
  if (!dispatches.has(db)) dispatches.set(db, new Map());
  const sending = dispatches.get(db);
  // Receipt-only migration fixtures may not include the posting-link columns.
  const hasLinks = q("SELECT 1 FROM pragma_table_info('postings') WHERE name='apply_url'").get();
  const posting = hasLinks && q('SELECT job_url,apply_url,company FROM postings WHERE id=?');
  const tracked = hasLinks && q(`SELECT a.posting_id, a.to_check_at, a.company,
    COALESCE(NULLIF(a.job_url,''),NULLIF(p.apply_url,''),p.job_url) AS url
    FROM applications a LEFT JOIN postings p ON p.id=a.posting_id`);
  const stampOf = q('SELECT total_changes() AS local, data_version AS external FROM pragma_data_version');
  let revision, records;
  // Build the tracking index once per database revision, not once per candidate.
  function applications() {
    const { local, external } = stampOf.get();
    const current = local + ':' + external;
    if (revision === current) return records;
    const index = new Map();
    for (const row of tracked.iterate()) {
      const keys = jobKeys(row.url, row.company);
      if (row.posting_id) keys.push('posting:' + row.posting_id);
      for (const key of keys) {
        if (!index.has(key)) index.set(key, []);
        index.get(key).push(row);
      }
    }
    if (!db.isTransaction) { revision = current; records = index; }
    return index;
  }
  // Match both the saved destination and the actual job-specific landing page.
  function keysOf(target, legacy = false) {
    const { postingId, postingUrl, applyUrl, url } = target;
    const row = postingId && posting?.get(postingId);
    const company = row?.company || target.company;
    const address = applyUrl || row?.apply_url || postingUrl || row?.job_url || url;
    const keys = new Set(jobKeys(address, company, { legacy }));
    if (postingId) keys.add('posting:' + postingId);
    for (const link of [postingUrl, url]) {
      if (!link || link === address) continue;
      for (const key of jobKeys(link, company, { legacy, transient: true })) keys.add(key);
    }
    return keys;
  }
  const aliases = (target, legacy) => [...keysOf(target, legacy)].map(digest);
  const receipt = q(`SELECT id,state,created_at FROM submission_attempts
    JOIN submission_aliases ON intent=id WHERE alias=?`);
  function previous(target) {
    let pending;
    for (const alias of aliases(target, true)) {
      const row = receipt.get(alias);
      if (!row) continue;
      if (row.state === 'confirmed' || sending.has(row.id)) return row;
      pending = row;
    }
    return pending;
  }
  function recorded(target, otherOnly = false) {
    if (!hasLinks) return null;
    const keys = keysOf(target), index = applications();
    let pending = false;
    for (const key of keys) for (const row of index.get(key) || []) {
      if (otherOnly && target.postingId && row.posting_id === target.postingId) continue;
      if (!row.to_check_at) return 'confirmed';
      pending = true;
    }
    return pending ? 'pending' : null;
  }
  const recordedElsewhere = target => recorded(target, true) === 'confirmed';
  function state(target) {
    const match = previous(target);
    if (sending.has(match?.id)) return 'sending';
    return match?.state === 'confirmed' ? 'confirmed' : recorded(target) || match?.state || null;
  }
  function reserve(target, retry, { local = false, overlap = [] } = {}) {
    let added;
    const intent = transaction(db, () => {
      const keys = aliases(target);
      const existing = recorded(target);
      if (existing === 'confirmed') refuse('ALREADY_SENT');
      const match = previous(target);
      if (match?.state === 'confirmed') refuse('ALREADY_SENT');
      if (sending.has(match?.id) || overlap.some(other => aliases(other).some(key => keys.includes(key)))) refuse('SEND_UNKNOWN');
      // A manual Basic retry is allowed. A scheduled send must also notice
      // pending evidence recorded since it last looked at the page.
      if (target.batch && (existing === 'pending' || match?.state === 'pending')) refuse('SEND_UNKNOWN');
      if (local && match) {
        // Keep the old receipt. Only the links newly observed on this send
        // are temporary until a confirmation comes back.
        added = keys.filter(key => !receipt.get(key));
        for (const alias of added) q('INSERT INTO submission_aliases VALUES(?,?)').run(alias, match.id);
        return match.id;
      }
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
        keys[0] || id,
        'pending',
        stamp(),
        stamp(),
        target.postingId || null
      );
      for (const alias of keys) q('INSERT INTO submission_aliases VALUES(?,?)').run(alias, id);
      return id;
    });
    sending.set(intent, { local, added });
    return intent;
  }
  function unconfirmed(id, awaitingReceipt = false) {
    const send = sending.get(id);
    // A local click may just be Next or a validation error. Do not leave a
    // new unresolved receipt or erase an older one for that same job.
    if (send?.local && !awaitingReceipt) transaction(db, () => {
      if (send.added) {
        for (const alias of send.added) q('DELETE FROM submission_aliases WHERE alias=? AND intent=?').run(alias, id);
      } else {
        q('DELETE FROM submission_aliases WHERE intent=?').run(id);
        q("DELETE FROM submission_attempts WHERE id=? AND state='pending'").run(id);
      }
    });
    sending.delete(id);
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
    sending.delete(id);
  }
  return {
    incident,
    state,
    unconfirmed,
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
