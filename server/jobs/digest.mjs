import { OPEN_APPLICATION_STATUSES } from './repository.mjs';

// 每日摘要 (the digest schedule): what is new since the last one, in three numbers, with no model. After since (where
// the last digest's count ended; a first one looks back a day) up to and including now, so that two digests never
// count the same posting.
//   newCount   postings first found since then (a duplicate of another is not counted)
//   closed     postings found closed since then
//   followUps  open applications whose follow-up is due now
export function digestCounts(db, { since, now = new Date() }) {
  const count = (sql, ...params) => db.prepare(sql).get(...params).n;
  const open = OPEN_APPLICATION_STATUSES.map(() => '?').join(', ');
  return {
    newCount: count('SELECT COUNT(*) AS n FROM postings WHERE duplicate_of IS NULL AND first_seen_at > ? AND first_seen_at <= ?', since, now.toISOString()),
    closed: count('SELECT COUNT(*) AS n FROM postings WHERE duplicate_of IS NULL AND closed_at IS NOT NULL AND closed_at > ? AND closed_at <= ?', since, now.toISOString()),
    followUps: count(`SELECT COUNT(*) AS n FROM applications WHERE status IN (${open}) AND next_follow_up_at IS NOT NULL AND next_follow_up_at <= ?`, ...OPEN_APPLICATION_STATUSES, now.toISOString()),
  };
}
