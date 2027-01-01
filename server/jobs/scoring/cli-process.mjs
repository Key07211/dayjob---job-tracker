import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';

// Shared by the Claude Code and Codex providers: both run a signed-in CLI
// once per question from an empty temporary folder.

// .cmd shims only start through cmd.exe; arguments here are fixed flags, and
// the prompt itself always travels over stdin.
export const needsShell = command => /\.(cmd|bat)$/i.test(command);
export const usageLimitMessage = service => `${service} usage limit reached. Try again after it resets.`;

// With shell:true Node joins the command and flags verbatim. Keep a path
// containing spaces a single argument so detection does not fall through
// to an unrelated CLI on PATH. Prompts still go exclusively over stdin.
export function executable(command) {
  if (process.platform !== 'win32' || !needsShell(command)) return command;
  if (/["%\r\n!]/.test(command)) throw new Error('Unsupported characters in command path.');
  return '"' + command + '"';
}

// Through cmd.exe, killing the shell would leave the CLI running, so on
// Windows the whole process tree goes.
export function stopProcess(child, { platform = process.platform, run = execFile } = {}) {
  if (platform !== 'win32' || !child.pid) return child.kill();
  // A blocked taskkill must not hold a cancelled request open indefinitely.
  run('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 1800 }, error => {
    if (error && child.exitCode === null && !child.killed) child.kill();
  });
}

export function runOnce(command, args, run = execFile, timeout = 10000) {
  return new Promise(resolve => {
    try {
      run(executable(command), args, { timeout, windowsHide: true, shell: needsShell(command) }, (error, stdout, stderr) => {
        resolve({ ok: !error, stdout: String(stdout || ''), stderr: String(stderr || '') });
      });
    } catch { resolve({ ok: false, stdout: '', stderr: '' }); }
  });
}

// The first candidate that answers --version.
export async function detectCommand(candidates, { run = execFile, exists = fs.existsSync, isAbsolute = path.isAbsolute } = {}) {
  for (const command of candidates) {
    if (isAbsolute(command) && !exists(command)) continue;
    const result = await runOnce(command, ['--version'], run);
    if (result.ok) return { available: true, command, version: result.stdout.trim().slice(0, 120) };
  }
  return { available: false, command: null, version: null };
}

// Share discovery (including the login probe) across callers of a provider.
// One caller stopping must not cancel a probe another caller still needs.
export function createCliLookup(discover, { exists = fs.existsSync, clock = () => Date.now(), platform = process.platform } = {}) {
  const isAbsolute = platform === 'win32' ? path.win32.isAbsolute : path.posix.isAbsolute;
  let cached;
  let pending;

  function start(configured) {
    cached = null;
    const flight = { configured, controller: new AbortController(), users: 0 };
    pending = flight;
    flight.promise = discover(configured, flight.controller.signal).then(value => {
      if (pending === flight) cached = { configured, value, checked: clock() };
      return value;
    }).finally(() => { if (pending === flight) pending = null; });
    return flight;
  }

  async function get(configured, { refresh, signal } = {}) {
    signal?.throwIfAborted();
    if (!refresh && cached?.configured === configured) {
      const { value, checked } = cached;
      const ttl = value.available && !value.signedOut ? 30000 : 3000;
      if (clock() - checked < ttl && (!value.command || !isAbsolute(value.command) || exists(value.command))) return value;
    }
    const flight = pending?.configured === configured ? pending : start(configured);
    flight.users++;
    let abort;
    try {
      if (!signal) return await flight.promise;
      const stopped = new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
      });
      return await Promise.race([flight.promise, stopped]);
    } finally {
      signal?.removeEventListener('abort', abort);
      if (--flight.users === 0 && signal?.aborted) {
        if (pending === flight) pending = null;
        flight.controller.abort();
      }
    }
  }

  // A prompt can take longer than the negative cache lifetime. Start that
  // interval when the error arrives, without replacing a newer lookup.
  function markUnavailable(value, state) {
    Object.assign(value, state, { available: false });
    if (cached?.value === value) cached.checked = clock();
  }
  // A pre-update probe may still finish for its original callers. It must
  // neither populate the new cache nor absorb the next lookup.
  function reset() { cached = pending = null; }
  return { get, markUnavailable, reset, forget(value) { if (cached?.value === value) cached = null; } };
}

// files are written into the folder first, and read names the file whose
// contents come back as `output` once the process exits.
export function runInTempFolder({ spawn, stop, timeoutMs }, { command, args, input, signal, files = {}, read = null, afterExit }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-score-'));
    const cleanup = () => { try { fs.rmSync(cwd, { recursive: true, force: true }); } catch { /* still in use; the OS temp folder clears it */ } };
    const collect = () => {
      if (!read) return '';
      try { return fs.readFileSync(path.join(cwd, read), 'utf8'); } catch { return ''; }
    };
    let stdout = '';
    let stderr = '';
    let child;
    try {
      for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), text);
      child = spawn(executable(command), args, { cwd, windowsHide: true, shell: needsShell(command) });
    } catch (error) { cleanup(); reject(error); return; }
    let settled = false;
    const timer = setTimeout(() => stop(child), timeoutMs);
    const finish = (settle, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
      settle(value);
    };
    // A paused score ends now: a child process of the CLI can keep the
    // output open for a while after it is stopped.
    let exited = false;
    const abort = () => { if (!exited) stop(child); finish(reject, signal.reason); };
    signal?.addEventListener('abort', abort, { once: true });
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.on('error', error => { cleanup(); finish(reject, error); });
    child.on('close', async code => {
      exited = true;
      clearTimeout(timer);
      const output = collect();
      // The CLI may keep its own history outside cwd. Finish private-session
      // cleanup in the exact same workspace, including after a user stop.
      try { if (afterExit) await afterExit(cwd, code); }
      catch (error) { finish(reject, error); }
      finally { cleanup(); }
      finish(resolve, { code, stdout, stderr, output });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}
