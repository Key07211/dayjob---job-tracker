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
    q(`INSERT INTO assistant_runs (id, posting_id, job, state, outcome, reason, stopped_at, created_at, started_at, ended_at, schedule_id, batch_id, last_url, steps, tokens, cost, dropped, resumed)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (id) DO UPDATE SET posting_id = excluded.posting_id, job = excluded.job, state = excluded.state, outcome = excluded.outcome, reason = excluded.reason,
        stopped_at = excluded.stopped_at, started_at = excluded.started_at, ended_at = excluded.ended_at, schedule_id = excluded.schedule_id, batch_id = excluded.batch_id,
        last_url = excluded.last_url, steps = excluded.steps, tokens = excluded.tokens, cost = excluded.cost, dropped = excluded.dropped, resumed = excluded.resumed`)
      .run(id, run.postingId, run.job || '', run.state, run.outcome || null, run.reason || '', run.stoppedAt || null, run.at, run.startedAt || null, run.endedAt || null,
        run.batch?.scheduleId || run.scheduleId || null, run.batch?.id || null, bareAddress(run.lastUrl) || null, run.used?.steps || 0, tokensOf(run.used || {}),
        typeof run.used?.cost === 'number' ? run.used.cost : null, run.dropped ? 1 : 0, run.resumed || 0);
  }
  const remove = id => q('DELETE FROM assistant_runs WHERE id = ?').run(id);
  // Dayjob was closed while these waited or were at work: they are unfinished now, and say so.
  function interrupt(reason, at) {
    q("UPDATE assistant_runs SET state = 'done', outcome = 'interrupted', reason = ?, ended_at = COALESCE(ended_at, ?) WHERE state IN ('queued', 'working')").run(reason, at);
  }
  // The rows as runs (index.mjs conversation.run), oldest first.
  // At most `limit`, the newest: older ones than those are deleted.
  function list(limit) {
    q('DELETE FROM assistant_runs WHERE id NOT IN (SELECT id FROM assistant_runs ORDER BY created_at DESC, rowid DESC LIMIT ?)').run(limit);
    return q('SELECT * FROM assistant_runs ORDER BY created_at, rowid').all().map(row => ({
      id: row.id,
      run: { postingId: row.posting_id, job: row.job, state: row.state, outcome: row.outcome, reason: row.reason, stoppedAt: row.stopped_at, at: row.created_at,
        startedAt: row.started_at, endedAt: row.ended_at, parent: null, text: '', scheduleId: row.schedule_id || null, lastUrl: row.last_url || '', dropped: Boolean(row.dropped),
        resumed: row.resumed || 0, restored: true,
        used: { steps: row.steps, inputTokens: row.tokens, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, cost: row.cost } },
    }));
  }
  return { save, remove, interrupt, list };
}
