import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { prepareWheel } from './jobspy-wheel.mjs';

const DAY = 86400000;
const numeric = /^\d+\.\d+\.\d+$/;
const compare = (a, b) => a.localeCompare(b, 'en', { numeric: true });
const manifest = 'https://pypi.org/pypi/python-jobspy/json';

function wheelFor(version, files) {
  return files.find(file => !file.yanked && file.packagetype === 'bdist_wheel' &&
    file.filename === 'python_jobspy-' + version + '-py3-none-any.whl' &&
    /^[a-f0-9]{64}$/.test(file.digests?.sha256) && file.url.startsWith('https://files.pythonhosted.org/') &&
    file.url.endsWith('/' + file.filename));
}

// SQLite selects the active package only after extraction and a local CLI probe.
// In-flight searches finish with the version they started with.
export function createJobspyUpdates({ repo, dataDir, bundled, now, enabled, signal, fetch = globalThis.fetch, prepare = prepareWheel }) {
  const state = { bad: [], working: [], ...repo.getMeta('jobspyUpdates') };
  const save = patch => {
    Object.assign(state, patch);
    repo.setMeta('jobspyUpdates', state);
  };
  const active = () => state.current?.version || bundled?.version;
  const dir = () => state.current && path.join(dataDir, 'jobspy', state.current.folder, 'package');
  const previous = () => state.current && (state.previous?.version || bundled.version);
  let checking;
  if (bundled && state.current && (state.base !== bundled.version || state.python !== bundled.python)) {
    save({ current: null, previous: null, lastCheckedAt: null, skipped: null, bad: [], trial: null });
  }
  function status() {
    return { bundledVersion: bundled?.version ?? null, previousVersion: enabled() ? previous() || null : null,
      canRollback: Boolean(enabled() && state.current), lastCheckedAt: state.lastCheckedAt ?? null,
      skipped: state.skipped ?? null, error: state.error ?? null };
  }
  function reject(version, reason) {
    save({ bad: [...new Set([...state.bad, version])], skipped: { version, reason } });
  }
  function rollback(reason = 'Previous version selected.') {
    if (!enabled() || !state.current) return false;
    const version = active();
    save({ current: state.previous || null, previous: null, trial: null, bad: [...new Set([...state.bad, version])],
      skipped: { version, reason }, error: null });
    return true;
  }

  async function get(url) {
    const timeout = AbortSignal.timeout(30000);
    const response = await fetch(url, { redirect: 'error', signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    if (!response.ok) throw new Error('PyPI HTTP ' + response.status);
    return response;
  }
  const allowed = () => enabled() && repo.getSettings().jobspy.autoUpdate && !signal?.aborted;
  async function update() {
    const started = active();
    save({ lastCheckedAt: now().toISOString(), error: null });
    const { releases } = await (await get(manifest)).json();
    let picked;
    for (const version of Object.keys(releases).filter(v => numeric.test(v) && compare(v, started) > 0 && !state.bad.includes(v)).sort(compare).reverse()) {
      const file = wheelFor(version, releases[version]);
      if (!file) continue;
      if (!(+now() - Date.parse(file.upload_time_iso_8601) >= 2 * DAY)) {
        save({ skipped: { version, reason: 'Waiting 48 hours after publication.' } });
        continue;
      }
      picked = { version, file };
      break;
    }
    if (!picked || !allowed()) return;
    const { version, file } = picked;
    const response = await get(file.url);
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length > 16 * 1024 * 1024 || createHash('sha256').update(bytes).digest('hex') !== file.digests.sha256) {
      throw new Error('Wheel size or SHA-256 mismatch.');
    }
    const root = path.join(dataDir, 'jobspy');
    await fs.mkdir(root, { recursive: true });
    const folder = await fs.mkdtemp(path.join(root, version + '-'));
    await fs.writeFile(path.join(folder, 'package.whl'), bytes, { flag: 'wx' });
    if (!allowed()) return;
    try { await prepare({ folder, version, command: bundled.command, signal }); }
    catch (error) {
      if (!signal?.aborted) reject(version, error.message);
      return;
    }
    if (!allowed() || active() !== started) return;
    save({ base: bundled.version, python: bundled.python, previous: state.current ?? null,
      current: { version, folder: path.basename(folder) }, trial: state.working, skipped: null });
  }

  function check() {
    if (checking || !allowed() || dataDir === ':memory:' || +now() - Date.parse(state.lastCheckedAt) < DAY) return checking;
    checking = update().catch(error => {
      if (!signal?.aborted) save({ error: error.message });
    }).finally(() => { checking = null; });
    return checking;
  }

  // Compare actual searches only. A normal empty result, an interrupted run or a
  // site refusing service is not evidence of a broken package.
  function observe(bridge, version, fallback) {
    const answers = new Map();
    let replacement;
    return {
      async search(site, input, options) {
        if (replacement) return replacement.search(site, input, options);
        try {
          const result = await bridge.search(site, input, options);
          answers.set(site, false);
          if (result.postings.length && !state.working.includes(site)) save({ working: [...state.working, site] });
          if (version === active() && result.postings.length && state.trial) save({ trial: null });
          return result;
        } catch (error) {
          if (options.signal?.aborted) throw error;
          if (error.startup && version === active() && rollback('The new version could not start.')) {
            replacement = fallback();
            return replacement.search(site, input, options);
          }
          const failure = !error.blocked && !error.transient && !/network|offline|timeout|fetch failed|ENOTFOUND|ECONN|\b(403|429|999)\b/i.test(error.message);
          answers.set(site, failure && answers.get(site) !== false);
          throw error;
        }
      },
      finish() {
        if (version === active() && state.trial?.length && state.trial.every(site => answers.get(site) === true)) {
          rollback('Every previously working source failed.');
        }
      },
    };
  }
  return { active, dir, check, status, rollback, observe, wait: () => checking };
}
