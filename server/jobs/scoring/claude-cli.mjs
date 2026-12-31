import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn as nodeSpawn } from 'node:child_process';
import { detectCommand, needsShell, runInTempFolder, runOnce, stopProcess } from './cli-process.mjs';
import { createSignInState, isSignedOut, readAuthStatus, signedOutError, SIGNED_OUT_SENTENCE } from '../../claude-sign-in.mjs';
import { effortFor } from './models.mjs';
import { SCORE_SCHEMA, SYSTEM_PROMPT, buildUserPrompt, normalizeScore, parseJsonText, withSchema } from './prompt.mjs';
import { formulaOf } from './formula.mjs';
import { claudeCodeUsage } from './usage.mjs';

export { stopProcess };

const TIMEOUT_MS = 4 * 60 * 1000;

// Claude Code installs to ~/.local/bin (native installer) or the npm global
// folder. A desktop app does not always inherit the shell PATH, so look there too.
export function claudeCandidates(configured, env = process.env, platform = process.platform) {
  const list = [configured, env.CLAUDE_BIN].filter(Boolean);
  const home = env.USERPROFILE || env.HOME || os.homedir();
  if (platform === 'win32') {
    list.push(path.win32.join(home, '.local', 'bin', 'claude.exe'));
    if (env.APPDATA) list.push(path.win32.join(env.APPDATA, 'npm', 'claude.cmd'));
    list.push('claude.exe', 'claude.cmd');
  } else {
    list.push(path.posix.join(home, '.local', 'bin', 'claude'), '/usr/local/bin/claude', '/opt/homebrew/bin/claude', 'claude');
  }
  return [...new Set(list)];
}

export function detectClaude(configured, { run = execFile, exists = fs.existsSync, env = process.env, platform = process.platform } = {}) {
  return detectCommand(claudeCandidates(configured, env, platform), { run, exists,
    isAbsolute: platform === 'win32' ? path.win32.isAbsolute : path.posix.isAbsolute });
}

// Through cmd.exe (a .cmd shim) arguments are not quoted for us, so long text
// such as the system prompt goes over stdin and only plain flags stay here.
// --strict-mcp-config with no --mcp-config starts none of the user's MCP
// servers: a score needs no tools, and without it every call would start them
// all (Dayjob's own among them) and carry their tool lists.
export function cliArgs({ model, effort = '', shell = false, basic = false, strictMcp = true, system = SYSTEM_PROMPT, schema = SCORE_SCHEMA }) {
  const args = ['-p', '--output-format', 'json'];
  if (!basic) {
    args.push('--tools', shell ? '""' : '', '--no-session-persistence');
    if (strictMcp) args.push('--strict-mcp-config');
    if (!shell) args.push('--system-prompt', system, '--json-schema', JSON.stringify(schema));
    if (effort) args.push('--effort', effort);
  }
  if (model && /^[\w.:\[\]-]+$/.test(model)) args.push('--model', model);
  return args;
}

// Reads the --output-format json envelope. structured_output is present when
// the CLI supports --json-schema; otherwise the reply text holds the JSON.
// usage is what the call cost in tokens, when the envelope says.
export function parseCliOutput(stdout) {
  const text = String(stdout || '').trim();
  let envelope;
  try { envelope = JSON.parse(text); } catch { return { value: parseJsonText(text), model: null, usage: null, turns: null }; }
  if (Array.isArray(envelope)) envelope = envelope.findLast(item => item?.type === 'result') || {};
  if (envelope.is_error) throw new Error(`Claude Code: ${String(envelope.result || envelope.subtype || 'error').slice(0, 300)}`);
  const model = Object.keys(envelope.modelUsage || {})[0] || null;
  const spent = { model, usage: claudeCodeUsage(envelope), turns: Number.isInteger(envelope.num_turns) ? envelope.num_turns : null };
  if (envelope.structured_output && typeof envelope.structured_output === 'object') return { value: envelope.structured_output, ...spent };
  return { value: parseJsonText(envelope.result), ...spent };
}

// Claude Code 登录过期: asked of Claude Code itself, with no model. `auth --help` says once per Claude Code whether it
// has `auth status` and `auth login` (an old one has neither, and is never asked a command it would take for a prompt).
// status() -> { loggedIn: true | false | null, mark }; loginPlan() -> { command, args, typeLogin } or null.
// What `auth --help` said is read again after 30 minutes (Claude Code updates itself) and on 重新检测 (forget).
export function authBilling(stdout) {
  try {
    const status = JSON.parse(stdout);
    if (status.loggedIn !== true) return 'unknown';
    if (/api.?key/i.test(status.authMethod) || (status.apiKeySource && status.apiKeySource !== 'none')) return 'api';
    if (status.authMethod === 'claude.ai' && /^(pro|max|team|enterprise)$/i.test(status.subscriptionType)) return 'subscription';
  } catch { /* An older CLI may only report login state. */ }
  return 'unknown';
}

export function createClaudeAuth({ getSettings, detect = detectClaude, run = execFile, stat = fs.statSync, env = process.env, now = () => Date.now() } = {}) {
  let cached = null;
  let revision = 0;
  async function found() {
    const started = revision;
    const configured = getSettings().ai.claudeCommand || '';
    if (!cached || cached.configured !== configured || now() - cached.at > 30 * 60 * 1000) {
      const result = await detect(configured);
      let commands = { status: false, login: false };
      if (result.available) {
        const help = await runOnce(result.command, ['auth', '--help'], run, 10000);
        const said = `${help.stdout}\n${help.stderr}`;
        if (help.ok && /Manage authentication|auth \[options\]/i.test(said)) commands = { status: /^\s*status\b/m.test(said), login: /^\s*login\b/m.test(said) };
      }
      const entry = { configured, result, commands, at: now() };
      if (revision === started) cached = entry;
      return entry;
    }
    return cached;
  }
  return {
    async status() {
      const { result, commands } = await found();
      if (!result.available || !commands.status) return { loggedIn: null, mark: '' };
      const answer = await runOnce(result.command, ['auth', 'status', '--json'], run, 10000);
      const read = readAuthStatus(answer.stdout);
      if (read.loggedIn === null) return { loggedIn: null, mark: '' };
      const folder = read.folder || path.join(env.USERPROFILE || env.HOME || os.homedir(), '.claude');
      let written = '';
      try { written = String(stat(path.join(folder, '.credentials.json')).mtimeMs); } catch { /* kept elsewhere, such as the macOS keychain */ }
      const billing = authBilling(answer.stdout);
      return { ...(billing === 'unknown' ? {} : { billing }), loggedIn: read.loggedIn, mark: `${answer.stdout.trim()}\n${written}`, source: result.command };
    },
    async loginPlan() {
      const { result, commands } = await found();
      if (!result.available) return null;
      return { command: result.command, args: commands.login ? ['auth', 'login'] : [], typeLogin: !commands.login };
    },
    forget() { revision++; cached = null; },
  };
}

// Keep a pending result in its own entry so a refresh during detection
// cannot put an old binary back into the assistant or scorer cache.
export function claudeLookup(getSettings, detect, cliUpdates) {
  let cached;
  cliUpdates?.onRefresh('claude-cli', () => { cached = null; });
  return async (refresh = false) => {
    const configured = getSettings().ai.claudeCommand || '';
    if (!cached || refresh || cached.configured !== configured) {
      const entry = { configured, result: detect(configured) };
      cached = entry;
      try {
        entry.result = await entry.result;
        return entry.result;
      } catch (error) {
        if (cached === entry) cached = null;
        throw error;
      }
    }
    return cached.result;
  };
}

// Scores through the user's signed-in Claude Code, so no API key is needed.
// Tools are off and the working folder is an empty temp folder. signIn: the app's 登录过期 state (claude-sign-in.mjs).
export function createClaudeCliProvider({ getSettings, now, cliUpdates, spawn = nodeSpawn, detect = detectClaude, timeoutMs = TIMEOUT_MS, stop = stopProcess, signIn = createSignInState() }) {
  const info = claudeLookup(getSettings, detect, cliUpdates);
  const execute = (command, args, input, signal) => runInTempFolder({ spawn, stop, timeoutMs }, { command, args, input, signal });
  return {
    id: 'claude-cli',
    async status(refresh = false) {
      const found = await info(refresh);
      if (found.available) {
        await signIn.check({ refresh });
        if (signIn.signedOut) return { available: false, reason: 'signed-out', detail: SIGNED_OUT_SENTENCE, signedOut: true };
      }
      const { model } = getSettings().ai;
      return { available: found.available, ...(!found.available ? { reason: 'not-installed' } : {}), detail: found.available ? `Claude Code ${found.version}${model ? ` · ${model}` : ''}` : 'Claude Code was not found. Install it and sign in, or set its path under Settings → AI → Accounts & spending.' };
    },
    // One prompt in, one JSON object (matching schema) out. use: this call's own model and effort.
    async ask({ system, prompt, schema, signal, use, kind = 'ask', user = false }) {
      const found = await info();
      if (!found.available) throw new Error('Claude Code was not found. Install it and sign in, or set its path under Settings → AI → Accounts & spending.');
      const ai = { ...getSettings().ai, ...use };
      const shell = needsShell(found.command);
      // Where no flag carries the system prompt and the schema, both go in the text.
      const allInText = `${system}\n\n${withSchema(prompt, schema)}`;
      let effort = effortFor('claude-cli', ai.model, ai.effort);
      let input = shell ? allInText : prompt;
      let result = await execute(found.command, cliArgs({ model: ai.model, effort, shell, system, schema }), input, signal);
      // A computer whose MCP servers are set by an organization refuses --strict-mcp-config; score without it.
      if (kind !== 'review' && result.code !== 0 && /strict-mcp-config/i.test(result.stderr) && !/unknown option|unexpected argument/i.test(result.stderr)) {
        result = await execute(found.command, cliArgs({ model: ai.model, effort, shell, strictMcp: false, system, schema }), input, signal);
      }
      // Older Claude Code releases lack --json-schema, --tools or --effort; retry with the basics.
      if (kind !== 'review' && result.code !== 0 && /unknown option|unexpected argument/i.test(result.stderr)) {
        input = allInText;
        effort = '';
        result = await execute(found.command, cliArgs({ model: ai.model, shell, basic: true }), input, signal);
      }
      if (result.code !== 0 && !result.stdout.trim()) {
        if (isSignedOut(result.stderr)) { signIn.failed({ by: kind, user }); throw signedOutError(); }
        throw new Error(`Claude Code exited with ${result.code}: ${result.stderr.trim().split('\n').pop() || 'no output'}`.slice(0, 400));
      }
      let parsed;
      try { parsed = parseCliOutput(result.stdout); } catch (error) {
        if (isSignedOut(error.message)) { signIn.failed({ by: kind, user }); throw signedOutError(); }
        throw error;
      }
      signIn.answered();
      return { value: parsed.value, provider: 'claude-cli', model: parsed.model || ai.model || null, effort: effort || null, usage: parsed.usage, turns: parsed.turns,
        chars: input === prompt ? system.length + prompt.length : input.length };
    },
    async score({ resume, posting, signal, use, user = false }) {
      const { ai } = getSettings();
      const reply = await this.ask({ system: SYSTEM_PROMPT, prompt: buildUserPrompt({ now, resume, posting, language: ai.language, formula: formulaOf(ai) }), schema: SCORE_SCHEMA, signal, use, kind: 'score', user });
      return { ...normalizeScore(reply.value, formulaOf(ai)), provider: reply.provider, model: reply.model, effort: reply.effort, usage: reply.usage, turns: reply.turns, chars: reply.chars };
    },
  };
}
