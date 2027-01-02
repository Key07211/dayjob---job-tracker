import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { ASSISTANT_NAMES } from './jobs/scoring/models.mjs';
import { createCliLookup, runOnce } from './jobs/scoring/cli-process.mjs';
import { detectClaude } from './jobs/scoring/claude-cli.mjs';
import { detectCodex } from './jobs/scoring/codex-cli.mjs';
import { detectGemini } from './assistant/engine-agent.mjs';
import { findAntigravity } from './assistant/antigravity.mjs';
import { environment } from './assistant/agent-common.mjs';
import { createCliReleases } from './cli-releases.mjs';

const ids = ['claude-cli', 'codex-cli', 'gemini-cli', 'antigravity-cli'];
const packages = {
  'claude-cli': '@anthropic-ai/claude-code',
  'codex-cli': '@openai/codex',
  'gemini-cli': '@google/gemini-cli',
};

// Only resolve the name that already answered --version. In particular, a
// PATH hit must not be mistaken for a different install in a default folder.
export function location(command, paths, env, io) {
  if (paths.isAbsolute(command)) return paths.normalize(command);
  if (paths.basename(command) !== command) return paths.resolve(command);
  const windows = paths === path.win32;
  const extensions = windows && !paths.extname(command) ? (env.PATHEXT || '.COM;.EXE;.BAT;.CMD').toLowerCase().split(';') : [''];
  for (const folder of (env.PATH || env.Path || '').split(paths.delimiter)) {
    if (!folder) continue;
    for (const extension of extensions) {
      const file = paths.join(folder.replace(/^"|"$/g, ''), command + extension);
      if (io.existsSync(file)) return file;
    }
  }
  return '';
}

// Inspect a shim as data, never by evaluating batch text. npm uses both
// %~dp0 and %dp0% and can run node.exe before the actual package entry.
function targetOf(file, paths, io, env) {
  let target = file;
  for (let depth = 0; target && depth < 5; depth++) {
    try { target = io.realpathSync(target); } catch { /* An execution alias may not expose a real path. */ }
    if (!/\.(cmd|bat)$/i.test(target)) break;
    let script;
    try { script = io.readFileSync(target, 'utf8'); } catch { break; }
    const folder = paths.dirname(target);
    const pathsInScript = /"([^"\r\n]+\.(?:c?js|mjs|exe|cmd|bat))"|(?:^|\s)@?([^\s"]+\.(?:c?js|mjs|exe|cmd|bat))(?=\s|$)/ig;
    const files = [...script.matchAll(pathsInScript)].map(([, quoted, bare]) =>
      (quoted || bare).replace(/^%(?:~dp0|dp0%)[\\/]?/i, () => folder + paths.sep)
        .replace(/^%(LOCALAPPDATA|APPDATA|USERPROFILE)%/i, (text, key) => env[key.toUpperCase()] || text));
    const entry = files.find(name => /[\\/]node_modules[\\/]/i.test(name))
      || files.find(name => paths.isAbsolute(name) && !/[\\/]node\.exe$/i.test(name));
    if (!entry) break;
    target = paths.resolve(folder, entry);
  }
  return target;
}

export async function installPlan(id, command, { platform = process.platform, env = process.env, fsImpl = fs, run = execFile } = {}) {
  const windows = platform === 'win32';
  const paths = windows ? path.win32 : path.posix;
  const file = location(command, paths, env, fsImpl);
  const target = targetOf(file, paths, fsImpl, env);
  const key = name => windows ? name.replaceAll('\\', '/').toLowerCase() : name;
  const real = key(target);
  const original = key(file);
  const unknown = { method: 'unknown', copy: '' };
  if (!file) return unknown;
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const local = env.LOCALAPPDATA || paths.join(home, 'AppData', 'Local');
  if (windows && id === 'codex-cli') {
    const bin = key(paths.join(local, 'OpenAI', 'Codex', 'bin')) + '/';
    if ([original, real].some(name => name.startsWith(bin) || /\/windowsapps\/openai\.codex_[^/]+\//.test(name)
      || name.endsWith('/windowsapps/codex.exe'))) return { method: 'desktop', copy: '' };
  }
  const pkg = packages[id];
  if (pkg && real.includes(`/node_modules/${pkg}/`)) {
    return action('npm', 'npm', ['install', '-g', `${pkg}@latest`]);
  }
  // Keep the actual executable and arguments private. The API only needs
  // the readable line, and the desktop never has to parse it back.
  function action(method, command, args) {
    const quoted = windows ? command : command.replace(/["\\$`]/g, '\\$&');
    const first = method === 'self' ? `"${quoted}"` : command;
    return { method, command, args, copy: [first, ...args].join(' ') };
  }
  const self = action('self', file, ['update']);
  if (id === 'antigravity-cli') return self;
  if (id === 'claude-cli') {
    if (windows && (/\/winget\/packages\/anthropic\.claudecode(?:_[^/]*)?\//.test(real)
      || real.endsWith('/winget/links/claude.exe'))) return action('winget', 'winget', ['upgrade', 'Anthropic.ClaudeCode']);
    const bin = key(paths.join(home, '.local', 'bin', windows ? 'claude.exe' : 'claude'));
    const versions = paths.join(home, '.local', 'share', 'claude', 'versions');
    if ((real === bin || real.startsWith(key(versions) + '/')) && fsImpl.existsSync(versions)) return self;
  }
  if (id === 'codex-cli') {
    // An opaque wrapper could be forwarding to the desktop app.
    if (windows && /\.(cmd|bat)$/i.test(target)) return unknown;
    // "update" alone can be taken as a prompt on older releases.
    const help = await runOnce(file, ['--help'], run);
    if (help.ok && /^\s*update(?:\s|$)/m.test(help.stdout + '\n' + help.stderr)) return self;
  }
  return unknown;
}

export function createCliUpdates({ getSettings, dataDir, closeIdle, platform = process.platform, env = process.env,
  fsImpl = fs, run = execFile, clock, codex = detectCodex, fetch, signal } = {}) {
  const release = createCliReleases({ fetch, clock, signal });
  const active = new Map();
  const resets = new Map(ids.map(id => [id, new Set()]));
  const busy = id => Boolean(active.get(id));
  function onRefresh(id, reset) { resets.get(id).add(reset); }
  async function during(id, work) {
    if (!ids.includes(id)) return work();
    active.set(id, (active.get(id) || 0) + 1);
    try { return await work(); }
    finally { active.set(id, active.get(id) - 1); }
  }

  const probe = (cmd, args, opts, cb) => run(cmd, args, { ...opts, env: environment(env) }, cb);
  const options = { env, platform, fsImpl, run: probe, exists: fsImpl.existsSync };
  const detect = {
    'claude-cli': configured => detectClaude(configured, options),
    'codex-cli': configured => codex(configured, options),
    'gemini-cli': configured => detectGemini(configured, options),
    'antigravity-cli': (configured, signal) =>
      findAntigravity(configured, { ...options, run, dataDir }, signal, { versionOnly: true }),
  };
  // The batch writes one decimal exit code beside itself as soon as the command
  // returns. Its modification time is independent of when the user closes cmd.
  function lastExit(id) {
    if (!dataDir || dataDir === ':memory:') return null;
    const file = path.join(dataDir, 'cli-updates', id, 'exit-code');
    try {
      const stat = fsImpl.statSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || !stat.size || stat.size > 13) return null;
      const text = fsImpl.readFileSync(file, 'utf8');
      if (!/^-?\d{1,10}(?:\r?\n)?$/.test(text)) return null;
      return { at: Math.trunc(stat.mtimeMs), code: Number(text) };
    } catch { return null; }
  }
  function lookupFor(id) {
    return createCliLookup(async (configured, signal) => {
      const ended = lastExit(id);
      const found = await detect[id](configured, signal);
      if (!found.available) return { ...found, ended };
      const plan = await installPlan(id, found.command, options);
      const version = found.version?.match(/\bv?(\d+(?:\.\d+)+)\b/i)?.[1] || '';
      return { ...found, ended, plan: { id, name: ASSISTANT_NAMES[id], version, ...plan } };
    }, { platform, exists: fsImpl.existsSync, clock });
  }
  const lookups = new Map(ids.map(id => [id, lookupFor(id)]));

  async function read(id, refresh) {
    const lookup = lookups.get(id);
    if (refresh) {
      lookup.reset();
      for (const reset of resets.get(id)) reset();
    }
    const ai = getSettings().ai;
    const configured = id === 'gemini-cli' ? env.GEMINI_BIN : ai[id.replace('-cli', 'Command')];
    return lookup.get(configured || '');
  }
  async function item(id, refresh) {
    let found = await read(id, refresh);
    const ended = lastExit(id);
    // A cached or in-flight probe can predate the exit. Never let that version
    // stop the row's polling when a focus event or refresh sees a new result.
    if (ended && (ended.at !== found.ended?.at || ended.code !== found.ended?.code)) {
      found = await read(id, true);
    }
    if (!found.plan) return null;
    const { name, version, method, copy } = found.plan;
    return { id, name, version, method, command: copy, busy: busy(id), ...release(packages[id], version, method), ended: found.ended };
  }
  function requireIdle(id) {
    if (busy(id)) throw new Error(`${ASSISTANT_NAMES[id]} is working now. Update it when it is done.`);
  }
  return {
    during, onRefresh,
    async list(id, refresh = false) {
      const selected = id == null ? ids : ids.filter(key => key === id);
      const items = await Promise.all(selected.map(key => item(key, refresh)));
      return { items: items.filter(Boolean) };
    },
    // Private desktop action. Listing or refreshing can never close a
    // conversation or start an updater.
    async plan(id) {
      if (!ids.includes(id)) return null;
      requireIdle(id);
      // Re-check the target and its capabilities in case the install changed since Settings opened.
      const { plan: item } = await read(id, true);
      requireIdle(id);
      if (!item?.command) return null;
      await closeIdle(id);
      requireIdle(id);
      return item;
    },
  };
}
