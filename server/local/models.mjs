import os from 'node:os';
import { join } from 'node:path';
import { createEmbedding, retrieve, keywords } from './embedding.mjs';
import { createOllama } from './ollama.mjs';
import { createModelFiles, modelBytes } from './model-files.mjs';

const tiers = ['low', 'ultra', 'persistent'];
const fail = message => {
  throw new Error(message);
};
const messageOf = e => (/^MODEL_[A-Z_]+$/.test(e?.message) ? e.message : 'MODEL_OFFLINE');
const initial = { selected: 'ultra', large: false, shared: false };
const notice = 'localModelConfig';

// All state transitions originate in a verified desktop action. Prefer a
// conservative fallback to any implicit install or network repair on boot.
export function createLocalModels({ db, repo, directory, files, runtime, createWorker = createEmbedding, free = os.freemem }) {
  const folder = directory && directory !== ':memory:' ? join(directory, 'local-models') : null;
  files ??= folder ? createModelFiles(join(folder, 'e5-small-v1')) : { present: () => false };
  runtime ??= createOllama({ dir: folder && join(folder, 'ollama-v1') });
  const config = () => ({ ...initial, ...repo.getMeta(notice) });
  const update = patch => repo.setMeta(notice, { ...config(), ...patch });
  let usable = false,
    largeReady = false,
    worker,
    closed = false,
    job,
    controller,
    error = '',
    paused;
  let progress,
    stage = '',
    running = Promise.resolve(),
    generation = 0,
    loads = 0,
    stressed = false,
    restored = 0,
    poll;
  const active = () => {
    const selected = config().selected;
    if (!usable || stressed || !files.present() || selected === 'low') return 'low';
    return selected === 'persistent' && largeReady && config().large && runtime.ready() ? 'persistent' : 'ultra';
  };
  const status = () => ({
    ...config(),
    active: active(),
    semantic: files.present(),
    ollama: runtime.available?.() || false,
    bytes: modelBytes,
    progress,
    stage,
    error: stressed ? 'MODEL_PRESSURE' : error,
    paused: !!paused,
    busy: !!job,
    loads,
  });
  function checkMemory() {
    if (free() < 1.5 * 1024 ** 3) {
      stressed = true;
      restored = 0;
    } else if (stressed && ++restored >= 6) stressed = false;
  }
  function available() {
    if (closed) fail('MODEL_CANCELLED');
    if (stressed || free() < 1.5 * 1024 ** 3) fail('MODEL_PRESSURE');
  }
  const vectors = () => db.prepare('DELETE FROM semantic_vectors').run();
  async function prepare({ operation, tier }, signal) {
    available();
    if (!files.verify) fail('MODEL_UNAVAILABLE');
    if (operation === 'install' && !(await files.verify())) {
      stage = 'embedding';
      await files.install({
        signal,
        progress: bytes => {
          progress = { bytes, total: modelBytes };
        },
      });
    }
    signal.throwIfAborted();
    stage = 'checking';
    if (!(await files.verify())) fail('MODEL_INTEGRITY');
    worker ??= createWorker(files.directory);
    const vector = await worker.vector('Synthetic data analysis', true, signal);
    if (!vector?.length || !vector.every(Number.isFinite)) fail('MODEL_INFERENCE');
    signal.throwIfAborted();
    usable = true;
    if (tier === 'persistent') {
      available();
      stage = 'model';
      progress = null;
      const result =
        operation === 'attach'
          ? await runtime.attach(signal)
          : operation === 'install' && !config().large
            ? await runtime.install({
                signal,
                progress: (bytes, total) => {
                  progress = { bytes, total };
                },
              })
            : await runtime.check(config().shared, signal);
      signal.throwIfAborted();
      largeReady = true;
      update({ large: true, shared: result.shared });
    }
  }
  async function command(action) {
    const { operation, tier } = action;
    if (closed || !tiers.includes(tier)) fail('MODEL_UNAVAILABLE');
    if (operation === 'cancel' || operation === 'pause') {
      if (!job && paused && operation === 'cancel') {
        paused = null;
        if (!files.present()) await files.remove?.();
        progress = null;
        return;
      }
      if (!job) fail('MODEL_CANCELLED');
      paused = operation === 'pause' ? job : null;
      controller.abort();
      await running;
      if (!paused && !files.present()) await files.remove?.();
      return;
    }
    if (job || loads) fail('MODEL_BUSY');
    if (operation === 'resume') {
      if (!paused) fail('MODEL_CANCELLED');
      return command(paused);
    }
    generation++;
    error = '';
    paused = null;
    progress = null;
    if (operation === 'select') {
      update({ selected: tier });
      if (tier === 'low') {
        await worker?.close();
        worker = null;
        usable = false;
      }
      if (tier !== 'persistent') {
        largeReady = false;
        await runtime.close();
      }
      if (tier === 'low' || !files.present() || (tier === 'persistent' && !config().large && usable)) return;
      return command({ operation: 'check', tier: tier === 'persistent' && !config().large ? 'ultra' : tier, keep: true });
    }
    if (operation === 'remove') {
      if (tier === 'low' || (tier === 'ultra' && config().large)) fail('MODEL_DEPENDENCY');
      if (tier === 'persistent') {
        if (!config().large) fail('MODEL_UNAVAILABLE');
        if (config().shared) await runtime.close();
        else await runtime.remove();
        largeReady = false;
        update({ selected: files.present() ? 'ultra' : 'low', large: false, shared: false });
      } else {
        await worker?.close();
        worker = null;
        usable = false;
        vectors();
        await files.remove();
        update({ selected: 'low' });
      }
      return;
    }
    if (!['install', 'attach', 'check'].includes(operation) || tier === 'low') fail('MODEL_UNAVAILABLE');
    if (operation === 'attach' && (tier !== 'persistent' || config().large)) fail('MODEL_DEPENDENCY');
    // Downloading the prerequisite from Persistent keeps the desired
    // tier visible while the active tier advances only after self-test.
    if (!action.keep && !(tier === 'ultra' && operation === 'install' && config().selected === 'persistent'))
      update({ selected: tier });
    job = action;
    controller = new AbortController();
    const signal = controller.signal;
    running = prepare(action, signal)
      .catch(async e => {
        if (!signal.aborted) error = messageOf(e);
        if (stage !== 'model') {
          usable = false;
          await worker?.close();
          worker = null;
        } else {
          largeReady = false;
          await runtime.close();
        }
      })
      .finally(() => {
        stage = '';
        job = null;
        controller = null;
      });
  }
  async function suggest(query, { draft = false, signal } = {}) {
    if (closed) fail('MODEL_CANCELLED');
    signal?.throwIfAborted();
    if (job || loads) fail('MODEL_BUSY');
    if (typeof query !== 'string' || !query.trim() || query.length > 1200) fail('MODEL_INPUT');
    const version = repo.facts.current().revision,
      at = generation;
    const entries = repo
      .getSettings()
      .applicant.experience.map((role, i) => ({
        source: 'work-' + i,
        text: [role.title, role.summary].filter(Boolean).join('. '),
      }))
      .filter(row => row.text);
    const current = () => (closed || generation !== at ? -1 : repo.facts.current().revision);
    const tier = free() < 1.5 * 1024 ** 3 ? 'low' : active();
    loads++;
    try {
      const hits =
        tier === 'low'
          ? keywords(query, entries)
              .slice(0, 3)
              .map(x => entries[x.index])
          : await retrieve({ db, embed: worker, revision: version, current, query, entries, signal });
      if (version !== current()) fail('PROFILE_STALE');
      const result = { sources: hits.map(x => x.source), tier };
      if (draft && hits.length && tier === 'persistent') {
        const reply = await runtime.draft(JSON.stringify({ question: query, experience: hits.map(x => x.text) }), signal);
        if (version !== current()) fail('PROFILE_STALE');
        return { ...result, draft: reply };
      }
      return result;
    } catch (e) {
      if (e.message !== 'PROFILE_STALE' && !signal?.aborted) {
        error = messageOf(e);
        if (draft && tier === 'persistent') largeReady = false;
        else usable = false;
      }
      throw e;
    } finally {
      loads--;
    }
  }
  function start() {
    if (closed || poll || !folder) return;
    if (config().selected !== 'low' && files.present())
      void command({ operation: 'check', tier: config().large ? config().selected : 'ultra', keep: true }).catch(e => {
        error = messageOf(e);
      });
    poll = setInterval(checkMemory, 5000);
    poll.unref?.();
  }
  async function close() {
    closed = true;
    clearInterval(poll);
    controller?.abort();
    await running;
    await worker?.close();
    await runtime.close();
  }
  return { status, start, command, suggest, close, drain: () => running };
}
