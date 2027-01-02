import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { detectCommand, executable, needsShell, runOnce, usageLimitMessage } from '../jobs/scoring/cli-process.mjs';
import { anthropicUsage } from '../jobs/scoring/usage.mjs';
import { environment, invalid, nativeTool, replyText, usesTool } from './agent-common.mjs';
import { AssistantError } from './prompt.mjs';

const loginDetail = 'Antigravity is signed out. Run agy login and check again.';
const settings = {
  agentMode: '', toolPermission: 'strict', showHeadlessSessions: false,
  permissions: { allow: [], deny: ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)'] },
};
const header = [
  '---', 'name: dayjob', 'description: Text planner without tools', 'mainAgent: true', 'subagent: false',
  'inheritMcp: false', 'excludeDefaultComponents: true', 'tools: []', '---', '# System Prompt',
].join('\n');

const active = new Set();
function rootFor(dataDir) {
  const base = dataDir && dataDir !== ':memory:' ? dataDir : os.tmpdir();
  return path.resolve(base, 'dayjob-antigravity');
}

function remove(home) {
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 4, retryDelay: 75 });
}

// Only remove homes created by this adapter. A second process may still
// be using the same data directory while the backend is starting.
export function clearAntigravityHomes(dataDir) {
  const root = rootFor(dataDir);
  if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) return;
  for (const item of fs.readdirSync(root, { withFileTypes: true })) {
    const match = /^run-(\d+)-[a-zA-Z0-9]{6}$/.exec(item.name);
    const home = path.join(root, item.name);
    if (!match || !item.isDirectory() || active.has(home)) continue;
    const pid = Number(match[1]);
    if (pid !== process.pid) {
      try { process.kill(pid, 0); continue; } catch (error) { if (error.code !== 'ESRCH') continue; }
    }
    remove(home);
  }
}

async function withHome({ dataDir, env }, work) {
  const root = rootFor(dataDir || env.DAYJOB_DATA_DIR);
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(root).isDirectory()) throw invalid();
  const home = fs.mkdtempSync(path.join(root, 'run-' + process.pid + '-'));
  active.add(home);
  try {
    const childEnv = environment(env);
    delete childEnv.CODEX_HOME;
    return await work({
      cwd: home, windowsHide: true,
      env: { ...childEnv, HOME: home, USERPROFILE: home, AGY_CLI_DISABLE_AUTO_UPDATE: '1' },
    });
  } finally {
    active.delete(home);
    try { remove(home); }
    catch { throw new AssistantError('agent-history', 'Antigravity could not remove its private session.'); }
  }
}

function installed({ fsImpl, env }, home, join) {
  function directory(folder) {
    try { return fsImpl.statSync(folder).isDirectory(); } catch { return false; }
  }
  return directory(join(home, '.gemini', 'antigravity')) ||
    (env.LOCALAPPDATA && directory(join(env.LOCALAPPDATA, 'Programs', 'antigravity')));
}

export async function findAntigravity(configured, options, signal, { versionOnly = false } = {}) {
  const { env, fsImpl, platform, run } = options;
  const windows = platform === 'win32';
  const { join, isAbsolute } = windows ? path.win32 : path.posix;
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const candidates = [configured, env.AGY_BIN, 'agy'];
  if (windows) {
    candidates.push('agy.cmd');
    if (env.LOCALAPPDATA) candidates.push(join(env.LOCALAPPDATA, 'agy', 'bin', 'agy.exe'));
  }
  candidates.push(join(home, '.local', 'bin', windows ? 'agy.exe' : 'agy'));
  // Discovery and the first login check run in clean private homes.
  function probe(cmd, argv, opts, done) {
    if (signal.aborted) return done(signal.reason);
    // Each candidate starts clean, even after a failed earlier probe.
    withHome(options, privateOptions => new Promise(resolve => {
      run(cmd, argv, { ...opts, ...privateOptions, signal }, (...reply) => resolve(reply));
    })).then(reply => done(...reply), done);
  }
  const found = await detectCommand(new Set(candidates.filter(Boolean)), {
    run: probe, exists: fsImpl.existsSync, isAbsolute,
  });
  if (versionOnly) return found;
  const { available, command } = found;
  if (!available) {
    if (installed(options, home, join)) return { available: false, reason: 'cli-missing',
      detail: 'Antigravity is installed, but its agy command was not found.' };
    return { available: false, reason: 'not-installed', detail: 'Antigravity was not found.' };
  }
  const login = await runOnce(command, ['login', '--status'], probe);
  if (!login.ok) {
    signal.throwIfAborted();
    // Only the non-agent login status command can see the original home.
    // Keep its working directory private and the same environment allowlist.
    const original = await withHome(options, privateOptions => {
      privateOptions.env.HOME = env.HOME || home;
      privateOptions.env.USERPROFILE = env.USERPROFILE || home;
      return runOnce(command, ['login', '--status'], (cmd, args, opts, done) =>
        run(cmd, args, { ...opts, ...privateOptions, signal }, done));
    });
    if (original.ok) return { available: false, command, reason: 'other',
      detail: "Dayjob could not use Antigravity's sign-in in a private session." };
    return { available: false, command, signedOut: true, reason: 'signed-out', detail: loginDetail };
  }
  return { available: true, command, detail: 'Antigravity', billing: 'subscription', authenticated: true };
}

// Only the zero-turn authentication failure can arrive before init.
// Diagnostics can quote the prompt, so only fixed messages leave here.
function resultError(result, initialized) {
  const message = typeof result.error === 'string' ? result.error : result.error?.message || '';
  const auth = /^authentication failed or timed out\.?$/i.test(message);
  if (!initialized && !(auth && result.num_turns === 0 && !result.conversation_id && result.response === '')) return invalid();
  if (auth || /authentication required|not (?:logged|signed) in/i.test(message))
    return Object.assign(new AssistantError('agent-cli', loginDetail), { reason: 'signed-out' });
  if (/quota|(?:rate|usage)[ _-]*limit|too many requests|resource[ _-]exhausted|\b429\b/i.test(message))
    return new AssistantError('rate-limit', usageLimitMessage('Antigravity'));
  return new AssistantError('agent-cli', 'Antigravity could not complete the request. Try again.');
}

// Validate complete records as they arrive. Never dispatch from a delta,
// or accept a terminal record until EOF has ruled out a second result.
function streamReader() {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let pending = '';
  let initialized = false;
  let result;
  function line(raw) {
    if (result || !raw.trim()) throw invalid();
    const record = JSON.parse(raw);
    if (record?.event === 'result' && record.result?.status === 'ERROR') throw resultError(record.result, initialized);
    if (!initialized) {
      if (record?.event !== 'init' || record.init?.agent !== 'dayjob') throw invalid();
      initialized = true;
      return;
    }
    if (record?.event === 'step_update') {
      const type = record.step_update?.step_type;
      if (usesTool(type)) throw nativeTool(type);
      return;
    }
    if (record?.event !== 'result') throw invalid();
    result = record.result;
    if (result?.status !== 'SUCCESS' || typeof result.response !== 'string' || !result.response.trim()) throw invalid();
    if (result.num_turns !== 1) throw nativeTool('turns');
  }
  return {
    write(chunk) {
      pending += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const row of lines) line(row);
    },
    finish() {
      pending += decoder.decode();
      if (pending) line(pending);
      if (!result) throw invalid();
      const counts = result.usage;
      // Input is already exclusive of cache reads. Thinking is output.
      const usage = counts ? anthropicUsage({ input_tokens: counts.input_tokens, cache_read_input_tokens: counts.cache_read_tokens,
        output_tokens: Number(counts.output_tokens || 0) + Number(counts.thinking_tokens || 0) }) : null;
      return { text: replyText(result.response), usage };
    },
  };
}

function execute({ spawn, stop, timeoutMs }, options, { command, input, signal, model, effort }) {
  const args = ['--agent', 'dayjob', '--no-server', '--disable-slash-commands', '--settings', 'settings.json',
    '--output-format', 'stream-json'];
  if (model) args.push('--model', model);
  if (effort) args.push('--effort', effort);
  signal?.throwIfAborted();
  const child = spawn(executable(command), args, { ...options, shell: needsShell(command) });
  const reader = streamReader();
  return new Promise((resolve, reject) => {
    let failure, deadline;
    // A reply that took this long is not asked for again.
    const timer = setTimeout(() => refuse(Object.assign(invalid(), { final: true })), timeoutMs);
    const abort = () => refuse(signal.reason);
    function refuse(error) {
      if (failure) return;
      failure = error;
      // Wait for exit before deleting the home, with a bound for a stuck
      // process tree. Never let a late successful result win this race.
      deadline = setTimeout(() => { child.kill(); finish(); }, 2500);
      stop(child);
    }
    function finish(code) {
      clearTimeout(deadline);
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      if (failure) return reject(failure);
      try {
        // The last line may be unterminated even on an error exit.
        const reply = reader.finish();
        if (code !== 0) throw invalid();
        resolve(reply);
      }
      catch (error) { reject(error instanceof AssistantError ? error : invalid()); }
    }
    signal?.addEventListener('abort', abort, { once: true });
    child.once('error', () => finish());
    child.once('close', finish);
    child.stderr.resume?.();
    child.stdout.on('error', () => refuse(invalid()));
    child.stderr.on('error', () => refuse(invalid()));
    child.stdout.on('data', chunk => {
      if (failure) return;
      try { reader.write(chunk); }
      catch (error) { refuse(error instanceof AssistantError ? error : invalid()); }
    });
    child.stdin.on('error', () => refuse(invalid()));
    child.stdin.end(input);
  });
}

export function requestAntigravity(options, request) {
  return withHome(options, childOptions => {
    const directory = path.join(childOptions.cwd, '.agents', 'agents', 'dayjob');
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const write = (file, data) => fs.writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
    write(path.join(directory, 'agent.md'), header + '\n' + request.instructions + '\n');
    write(path.join(childOptions.cwd, 'settings.json'), JSON.stringify(settings));
    return execute(options, childOptions, request);
  });
}
