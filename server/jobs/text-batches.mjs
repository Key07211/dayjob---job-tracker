// A single worker per cold computation. Only the word list and plain
// descriptions cross the boundary. No file, settings or database access.
import { Worker } from 'node:worker_threads';
import { once } from 'node:events';

export async function analyzeTexts(entries, missing, signal) {
  const worker = new Worker(new URL('./skill-worker.mjs', import.meta.url), { workerData: entries, env: {}, execArgv: [] });
  const failed = new AbortController();
  worker.on('error', error => failed.abort(error));
  worker.on('exit', () => failed.abort(new Error('Skill worker stopped.')));
  const stop = AbortSignal.any([failed.signal, AbortSignal.timeout(60000), ...(signal ? [signal] : [])]);
  const results = [];
  try {
    let batch = [], bytes = 0;
    async function consume() {
      stop.throwIfAborted();
      worker.postMessage(batch);
      const [readings] = await once(worker, 'message', { signal: stop });
      if (readings.length !== batch.length) throw new Error('Incomplete skill results.');
      results.push(...readings);
      batch = [];
      bytes = 0;
    }
    for (const { description } of missing) {
      const size = Buffer.byteLength(description);
      if (batch.length && (bytes + size > 512 * 1024 || batch.length >= 100)) await consume();
      batch.push(description);
      bytes += size;
    }
    if (batch.length) await consume();
    return results;
  } finally { await worker.terminate(); }
}
