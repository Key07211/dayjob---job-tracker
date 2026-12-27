import { randomUUID } from 'node:crypto';
import { transaction } from './db.mjs';

// Undo is a window-session affordance, not a permanent history. TEMP tables
// and triggers die with the owning connection. No job text is copied.
export function postingBatches(db) {
  const q = sql => db.prepare(sql);
  const init = () => db.exec(`
    CREATE TEMP TABLE IF NOT EXISTS receipts(batch TEXT PRIMARY KEY, result TEXT);
    CREATE TEMP TABLE IF NOT EXISTS previous(batch TEXT, id TEXT, root TEXT, prior TEXT,
      changed INTEGER DEFAULT 0, PRIMARY KEY(id, batch));
    CREATE INDEX IF NOT EXISTS temp.previous_root ON previous(batch,root);
    CREATE TEMP TRIGGER IF NOT EXISTS status_changed AFTER UPDATE OF status,duplicate_of ON main.postings
      WHEN OLD.status IS NOT NEW.status OR OLD.duplicate_of IS NOT NEW.duplicate_of BEGIN
      UPDATE previous SET changed=1 WHERE id=OLD.id;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS job_deleted AFTER DELETE ON main.postings BEGIN
      UPDATE previous SET changed=1 WHERE id=OLD.id;
    END;
    CREATE TEMP TABLE IF NOT EXISTS selected(id TEXT PRIMARY KEY);
  `);
  const ids = () => q('SELECT id FROM selected ORDER BY rowid').all().map(row => row.id);
  function dismiss(score, visible) {
    return transaction(db, () => {
      init();
      db.exec('DELETE FROM selected');
      q(`INSERT INTO selected SELECT p.id FROM postings p JOIN scores s ON p.id=s.posting_id AND p.resume_id=s.resume_id
        WHERE p.status='new' AND p.duplicate_of IS NULL AND s.score < ?`).run(score);
      const batch = randomUUID();
      if (visible) {
        q('INSERT INTO receipts(batch) VALUES (?)').run(batch);
        db.exec(`DELETE FROM receipts WHERE rowid NOT IN (SELECT rowid FROM receipts ORDER BY rowid DESC LIMIT 8);
          DELETE FROM previous WHERE batch NOT IN (SELECT batch FROM receipts)`);
        q(`INSERT INTO previous(batch,id,root,prior) SELECT ?,id,COALESCE(duplicate_of,id),status FROM postings
          WHERE (id IN selected OR duplicate_of IN selected) AND status NOT IN ('applied','dismissed')`).run(batch);
      }
      db.exec(`UPDATE postings SET status='dismissed' WHERE (id IN selected OR duplicate_of IN selected)
        AND status NOT IN ('applied','dismissed')`);
      if (visible) q('UPDATE previous SET changed=0 WHERE batch=?').run(batch);
      const selected = ids();
      db.exec('DELETE FROM selected');
      if (!visible) return selected;
      const set = new Set(selected);
      return { batchId: batch, count: set.size, visibleDismissed: visible.filter(id => set.has(id)) };
    });
  }
  function restoreBatch(batch, visible = []) {
    return transaction(db, () => {
      init();
      const receipt = q('SELECT result FROM receipts WHERE batch=?').get(batch);
      if (!receipt) throw Object.assign(new Error('This undo has expired.'), { status: 409 });
      if (receipt.result) return JSON.parse(receipt.result);
      // Freeze eligibility before the first update fires any tracking triggers.
      db.exec('DELETE FROM selected');
      q(`INSERT INTO selected SELECT root FROM previous WHERE batch=? GROUP BY root HAVING MAX(changed)=0`).run(batch);
      const restoredCount = q('SELECT COUNT(*) AS n FROM selected').get().n;
      const total = q('SELECT COUNT(*) AS n FROM previous WHERE batch=? AND root=id').get(batch).n;
      q(`UPDATE postings AS p SET status=old.prior FROM previous AS old
        WHERE old.batch=? AND old.root IN selected AND p.id=old.id AND p.status='dismissed'`).run(batch);
      const contains = q('SELECT 1 FROM selected WHERE id=?');
      const result = { restoredCount, remaining: 0, skippedByReason: { changed: total - restoredCount },
        visibleRestored: visible.filter(id => contains.get(id)) };
      q('UPDATE receipts SET result=? WHERE batch=?').run(JSON.stringify(result), batch);
      q('DELETE FROM previous WHERE batch=?').run(batch);
      db.exec('DELETE FROM selected');
      return result;
    });
  }
  function restoreDismissed(input) {
    return transaction(db, () => {
      init();
      db.exec('DELETE FROM selected');
      // Drive the lookup from the ids. The opposite join order scans the entire JSON array for every row.
      q(`INSERT OR IGNORE INTO selected SELECT j.value FROM json_each(?) j CROSS JOIN postings p ON p.id=j.value
        WHERE p.status='dismissed'`).run(JSON.stringify(input));
      const result = ids();
      db.exec(`UPDATE postings SET status='new' WHERE (id IN selected OR duplicate_of IN selected) AND status<>'applied';
        DELETE FROM selected`);
      return result;
    });
  }
  return { dismissBelowScore: score => dismiss(score), dismissBatch: dismiss, restoreBatch, restoreDismissed };
}

// Freeze all doomed ids before choosing heirs, so a sibling purged in the
// same transaction can never be promoted.
export function deletePostings(db, selection, arg) {
  return transaction(db, () => {
    db.exec('CREATE TEMP TABLE IF NOT EXISTS doomed(id TEXT PRIMARY KEY); DELETE FROM doomed');
    db.prepare('INSERT INTO doomed ' + selection).run(arg);
    const groups = db.prepare(`SELECT p.duplicate_of AS parent, p.id, a.id AS applied
      FROM postings p LEFT JOIN applications a ON a.posting_id=p.id
      WHERE p.duplicate_of IN doomed AND p.id NOT IN doomed
      ORDER BY parent, a.id IS NULL, p.closed_at IS NOT NULL, p.first_seen_at, p.id`).all();
    const heirs = new Map();
    for (const row of groups) {
      if (!heirs.has(row.parent)) heirs.set(row.parent, row);
      else if (row.applied) heirs.set(row.parent, null);
    }
    const link = db.prepare(`UPDATE postings SET duplicate_of=CASE WHEN id=? THEN NULL ELSE ? END
      WHERE duplicate_of=? AND id NOT IN doomed`);
    for (const [parent, heir] of heirs) {
      if (heir) link.run(heir.id, heir.id, parent);
      else db.prepare('DELETE FROM doomed WHERE id=?').run(parent);
    }
    const count = db.prepare('DELETE FROM postings WHERE id IN doomed').run().changes;
    db.exec('DELETE FROM doomed');
    return count;
  });
}
