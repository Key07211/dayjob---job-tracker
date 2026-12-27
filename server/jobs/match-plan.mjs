import { Worker } from 'node:worker_threads';
import { once } from 'node:events';

export function revision(db) {
  return db.prepare('SELECT total_changes() AS n').get().n + ':' + db.prepare('PRAGMA data_version').get().data_version;
}

// Stage only ids and scores. The caller rechecks the database revision under
// BEGIN IMMEDIATE before applying the plan, or rematches against current rows.
export async function planMatches(db, index, signal) {
  signal?.throwIfAborted();
  const stamp = revision(db);
  const worker = new Worker(new URL('./match-worker.mjs', import.meta.url), {
    workerData: index.map(({ id, uploadedAt, terms }) => ({ id, uploadedAt, terms })),
    env: {}, execArgv: [],
  });
  const failure = new AbortController();
  worker.on('error', error => failure.abort(error));
  worker.on('exit', () => failure.abort(new Error('Matching worker stopped.')));
  const stop = AbortSignal.any([failure.signal, AbortSignal.timeout(60000), ...(signal ? [signal] : [])]);
  const result = [];
  const page = db.prepare(`SELECT id, title, description, resume_id, resume_manual FROM postings
    WHERE id > ? ORDER BY id LIMIT 150`);
  let after = '';
  try {
    for (;;) {
      stop.throwIfAborted();
      const rows = page.all(after);
      if (!rows.length) break;
      let bytes = 0;
      let count = 0;
      for (const row of rows) {
        bytes += Buffer.byteLength(row.description || '') + Buffer.byteLength(row.title);
        if (count && bytes > 1024 * 1024) break;
        count++;
      }
      const batch = rows.slice(0, count);
      worker.postMessage(batch);
      const [matches] = await once(worker, 'message', { signal: stop });
      if (matches.length !== count) throw new Error('Incomplete resume matching result.');
      result.push(...matches);
      after = batch.at(-1).id;
    }
    return { stamp, result };
  } finally { await worker.terminate(); }
}
