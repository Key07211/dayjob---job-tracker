import { Worker } from 'node:worker_threads';
import { E5 } from './model-files.mjs';

export function createEmbedding(dir, { idleMs = 60000, timeout = 45000 } = {}) {
  let worker,
    idle,
    generation = 0;
  let tail = Promise.resolve();
  async function release() {
    clearTimeout(idle);
    const old = worker;
    worker = null;
    await old?.terminate();
  }
  async function one(text, query, signal) {
    signal?.throwIfAborted();
    clearTimeout(idle);
    if (!worker)
      worker = new Worker(new URL('./embedding-worker.mjs', import.meta.url), {
        workerData: { dir },
        execArgv: [],
        env: { SystemRoot: process.env.SystemRoot || '' },
      });
    const w = worker;
    try {
      return await new Promise((resolve, reject) => {
        const fail = () => done(null);
        const timer = setTimeout(fail, timeout);
        function done(result) {
          clearTimeout(timer);
          w.off('message', done);
          w.off('error', fail);
          w.off('exit', fail);
          signal?.removeEventListener('abort', fail);
          if (result instanceof Float32Array && result.length === 384 && result.every(Number.isFinite)) resolve(result);
          else reject(new Error('MODEL_INFERENCE'));
        }
        w.once('message', done);
        w.once('error', fail);
        w.once('exit', fail);
        signal?.addEventListener('abort', fail, { once: true });
        w.postMessage({ text, query });
      });
    } catch (error) {
      await release();
      throw error;
    } finally {
      if (worker === w) idle = setTimeout(() => void release(), idleMs).unref();
    }
  }
  function vector(text, query = false, signal) {
    const ticket = generation;
    const work = tail.then(() => {
      if (ticket !== generation || !text || text.length > 12000) throw new Error('MODEL_CANCELLED');
      return one(text, query, signal);
    });
    tail = work.catch(() => {});
    return work;
  }
  async function close() {
    generation++;
    await release();
    await tail;
  }
  return { vector, close };
}

export const similarity = (a, b) => a.reduce((sum, num, i) => sum + num * b[i], 0);
// Isolated common characters (and, 的, 和) were dominating cross-language
// rankings. Require a whole word or a Chinese bigram for a lexical vote.
const common = new Set(['a', 'an', 'and', 'as', 'at', 'by', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with', 'from']);
function terms(text) {
  const parts =
    String(text)
      .toLowerCase()
      .match(/[a-z0-9]+|[\u3400-\u9fff]+/gu) || [];
  const unique = new Set();
  for (const word of parts) {
    if (/^[a-z0-9]/.test(word)) {
      if (!common.has(word)) unique.add(word);
    } else for (let i = 1; i < word.length; i++) unique.add(word.slice(i - 1, i + 1));
  }
  return unique;
}
export function keywords(query, entries) {
  const target = terms(query);
  return entries
    .map((entry, i) => {
      const f = terms(entry.text);
      const overlap = [...f].filter(t => target.has(t)).length;
      return { index: i, score: overlap / Math.sqrt(Math.max(1, f.size * target.size)) };
    })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5);
}
export async function retrieve({ db, embed, revision, current, query, entries, signal }) {
  const lexical = keywords(query, entries);
  if (!embed || !entries.length) return lexical.slice(0, 3).map(m => entries[m.index]);
  const question = await embed.vector(query, true, signal);
  const scored = [];
  for (const [index, entry] of entries.entries()) {
    signal?.throwIfAborted();
    if (current() !== revision) throw new Error('PROFILE_STALE');
    const row = db
      .prepare('SELECT vector FROM semantic_vectors WHERE source=? AND model=? AND revision=?')
      .get(entry.source, E5, revision);
    let data;
    if (row?.vector?.length === 384 * 4) data = new Float32Array(Uint8Array.from(row.vector).buffer);
    else {
      data = await embed.vector(entry.text, false, signal);
      if (current() !== revision) throw new Error('PROFILE_STALE');
      db.prepare('INSERT OR REPLACE INTO semantic_vectors(source,revision,model,vector) VALUES(?,?,?,?)').run(
        entry.source,
        revision,
        E5,
        new Uint8Array(data.buffer)
      );
    }
    scored.push({ index, score: similarity(question, data) });
  }
  const top = scored.sort((a, b) => b.score - a.score).slice(0, 5);
  const ranks = new Map();
  for (const rows of [top, lexical])
    rows.forEach(({ index }, rank) => ranks.set(index, (ranks.get(index) || 0) + 1 / (4 + rank)));
  return [...ranks]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([i]) => entries[i]);
}
