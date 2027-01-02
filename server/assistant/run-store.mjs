// 助手的状态: the applications of the assistant's list, kept in the database (assistant_runs) so that they outlive a
// restart. A row holds how the application stands and what it used, never a word of its conversation: that is kept
// only while the user keeps the conversation (store.mjs). Written at every change (index.mjs saveRun); taking an
// application off the list deletes its row.
//
// last_url: the address the application's tab was last on, without its query and fragment (a link from a mail or a
// reset may carry a secret there), for the application to be taken up again after a restart.
export const tokensOf = used => (used.inputTokens || 0) + (used.cacheReadTokens || 0) + (used.cacheWriteTokens || 0) + (used.outputTokens || 0);
export function bareAddress(address) {
  try {
    const url = new URL(String(address || ''));
    if (!/^https?:$/.test(url.protocol) || url.username || url.password) return '';
    return `${url.origin}${url.pathname}`.slice(0, 600);
  } catch { return ''; }
}

export function createRunStore(db) {
  const q = sql => db.prepare(sql);
  function save(id, run) {
    q(`INSERT INTO assistant_runs (id, posting_id, job, state, outcome, reason, stopped_at, created_at, started_at, ended_at, schedule_id, batch_id, last_url, steps, tokens, cost, dropped, resumed, batch_context, parked)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET posting_id = excluded.posting_id, job = excluded.job, state = excluded.state, outcome = excluded.outcome, reason = excluded.reason,
        stopped_at = excluded.stopped_at, started_at = excluded.started_at, ended_at = excluded.ended_at, schedule_id = excluded.schedule_id, batch_id = excluded.batch_id,
        last_url = excluded.last_url, steps = excluded.steps, tokens = excluded.tokens, cost = excluded.cost, dropped = excluded.dropped, resumed = excluded.resumed,
        batch_context = excluded.batch_context, parked = excluded.parked`)
      .run(id, run.postingId, run.job || '', run.state, run.outcome || null, run.reason || '', run.stoppedAt || null, run.at, run.startedAt || null, run.endedAt || null,
        run.batch?.scheduleId || run.scheduleId || null, run.batch?.id || null, bareAddress(run.lastUrl) || null, run.used?.steps || 0, tokensOf(run.used || {}),
        typeof run.used?.cost === 'number' ? run.used.cost : null, run.dropped ? 1 : 0, run.resumed || 0,
        run.batch && run.state !== 'done' ? JSON.stringify({ batch: run.batch, group: run.group, priced: run.used.priced }) : null,
        run.parked ? JSON.stringify(run.parked) : null);
  }
  const remove = id => q('DELETE FROM assistant_runs WHERE id = ?').run(id);
  // Keep waiting scheduled jobs intact. In-flight work cannot be replayed blindly.
  function interrupt(reason, at) {
    q("UPDATE assistant_runs SET state = 'done', outcome = 'interrupted', batch_context = NULL, reason = ?, ended_at = COALESCE(ended_at, ?) WHERE state = 'working' OR (state = 'queued' AND batch_context IS NULL)").run(reason, at);
  }
  // Legacy versions could replace a closure with the result of a later reply.
  // Derive the display from Dayjob's own evidence. Never rewrite old messages,
  // costs, outcomes or user dismissals, and never infer an HTTP status.
  const laterReply = q(`SELECT count(*) FROM assistant_steps
    WHERE conversation_id=? AND julianday(reply_at) BETWEEN julianday(?) AND julianday(?)
    HAVING min(julianday(reply_at)) <= julianday(?) AND max(julianday(reply_at)) > julianday(?)`);
  function restore(row) {
    if (!row.closed_at || !row.uncontested || row.state !== 'done' || row.resumed) return row;
    const zh = row.reason.startsWith('助手认为岗位已不在，Dayjob 没能确认：');
    const knownFailure = row.outcome === 'failed' && (zh || row.reason.startsWith('The assistant thinks the job is gone; Dayjob could not confirm it:'));
    const stoppedLater = row.outcome === 'stopped' &&
      laterReply.get(row.id, row.started_at, row.ended_at, row.closed_at, row.closed_at);
    if (knownFailure || stoppedLater) {
      row.outcome = 'gone';
      row.reason = zh ? 'Dayjob 已在这次申请中关闭了岗位。' : 'Dayjob closed this posting during the application.';
    }
    return row;
  }

  // The rows as runs (index.mjs conversation.run), oldest first.
  // Keep every pending application and at most `limit` completed entries.
  function list(limit) {
    q("DELETE FROM assistant_runs WHERE state='done' AND id NOT IN (SELECT id FROM assistant_runs WHERE state='done' ORDER BY COALESCE(ended_at,created_at) DESC, rowid DESC LIMIT ?)").run(limit);
    // Undo only belongs to the closure caused by this attempt. A later
    // closure or a manual reopen invalidates the old button on restart.
    return q(`SELECT r.*, p.closed_at, p.status AS posting_status,
                p.closed_at IS NOT NULL AND p.duplicate_of IS NULL AND p.status IN ('new', 'saved', 'dismissed')
                AND NOT EXISTS (SELECT 1 FROM assistant_runs other WHERE other.posting_id = r.posting_id AND other.id <> r.id)
                AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.posting_id = p.id)
                AND NOT EXISTS (SELECT 1 FROM postings d LEFT JOIN applications a ON a.posting_id = d.id
                    WHERE d.duplicate_of = p.id AND (a.id IS NOT NULL OR d.status = 'applied')) AS uncontested
              FROM assistant_runs r LEFT JOIN postings p ON p.id = r.posting_id
                AND r.dropped = 1 AND julianday(p.closed_at) BETWEEN julianday(r.started_at) AND julianday(r.ended_at)
              ORDER BY r.created_at, r.rowid`).all().map(restore).map(row => {
      const context = row.batch_context ? JSON.parse(row.batch_context) : {};
      return {
        id: row.id,
        run: { ...(context.batch ? { batch: context.batch, group: context.group } : {}),
          ...(row.parked ? { parked: JSON.parse(row.parked) } : {}),
          postingId: row.posting_id, job: row.job, state: row.state, outcome: row.outcome, reason: row.reason, stoppedAt: row.stopped_at, at: row.created_at,
          startedAt: row.started_at, endedAt: row.ended_at, parent: null, text: '', scheduleId: row.schedule_id || null, lastUrl: row.last_url || '', dropped: Boolean(row.closed_at && row.posting_status !== 'dismissed' && row.outcome === 'gone'),
          ...(row.closed_at ? { closedAt: row.closed_at } : {}),
          resumed: row.resumed || 0, restored: true,
          used: { priced: context.priced ?? row.cost, steps: row.steps, inputTokens: row.tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cost: row.cost } },
      };
    });
  }
  return { save, remove, interrupt, list };
}
