import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile, spawn as nodeSpawn } from 'node:child_process';
import { createCliLookup, detectCommand, runInTempFolder, runOnce, stopProcess, usageLimitMessage } from './cli-process.mjs';
import { effortFor } from './models.mjs';
import { SCORE_SCHEMA, SYSTEM_PROMPT, buildUserPrompt, normalizeScore, parseJsonText, withSchema } from './prompt.mjs';
import { formulaOf } from './formula.mjs';

const TIMEOUT_MS = 6 * 60 * 1000;
const MODEL_ID = /^[\w.:[\]-]+$/;

// Explicit paths, normal installs and PATH all take priority over the desktop app.
export function codexCandidates(configured, env = process.env, platform = process.platform) {
  const list = [configured, env.CODEX_BIN].filter(Boolean);
  const home = env.USERPROFILE || env.HOME || os.homedir();
  if (platform === 'win32') {
    if (env.APPDATA) list.push(path.win32.join(env.APPDATA, 'npm', 'codex.cmd'));
    list.push(path.win32.join(home, '.local', 'bin', 'codex.exe'), 'codex.exe', 'codex.cmd');
  } else {
    list.push(path.posix.join(home, '.local', 'bin', 'codex'), '/usr/local/bin/codex', '/opt/homebrew/bin/codex', 'codex');
  }
  return [...new Set(list)];
}

function versionParts(text) {
  const match = /^(?:codex(?:-cli)?\s+)?v?(\d+)\.(\d+)\.(\d+)(?:-([\w-]+(?:\.[\w-]+)*))?(?:\+[\w.-]+)?$/i.exec(text);
  if (!match) return null;
  const [, major, minor, patch, pre] = match;
  // Compare the release numbers first. A final release wins a tie with a prerelease.
  return [Number(major), Number(minor), Number(patch), pre ? 0 : 1,
    ...(pre ? pre.split('.').map(part => /^\d+$/.test(part) ? Number(part) : part) : [])];
}

function newer(left, right) {
  for (let i = 0; i < Math.min(left.length, right.length); i++) {
    if (left[i] === right[i]) continue;
    if (typeof left[i] !== typeof right[i]) return typeof left[i] === 'string';
    return left[i] > right[i];
  }
  return left.length > right.length;
}

export async function detectCodex(configured, {
  run = execFile, fsImpl = fs, exists = fsImpl.existsSync, env = process.env, platform = process.platform,
} = {}) {
  const windows = platform === 'win32';
  const probe = { run, exists, isAbsolute: windows ? path.win32.isAbsolute : path.posix.isAbsolute };
  let found = await detectCommand(codexCandidates(configured, env, platform), probe);
  if (found.available || !windows || !env.LOCALAPPDATA) return found;

  const bin = path.win32.join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  const folders = [bin];
  try {
    for (const item of fsImpl.readdirSync(bin, { withFileTypes: true })) {
      if (item.isDirectory()) folders.push(path.win32.join(bin, item.name));
    }
  } catch { /* The top-level executable may still be accessible. */ }
  let best;
  for (const folder of folders) {
    const copy = await detectCommand([path.win32.join(folder, 'codex.exe')], probe);
    const parts = copy.available && versionParts(copy.version);
    if (parts && (!best || newer(parts, best))) {
      best = parts;
      found = copy;
    }
  }
  return found;
}

// The schema and the reply are files in the working folder, named relative
// to it, so no argument carries a path with spaces through cmd.exe. Without
// the user's config, Codex starts none of their MCP servers for a score.
export function codexArgs({ model, effort = '', basic = false }) {
  const args = ['exec', '--skip-git-repo-check', '--sandbox', 'read-only'];
  if (!basic) args.push('--ephemeral', '--ignore-user-config', '--color', 'never', '--output-schema', 'schema.json');
  args.push('--output-last-message', 'reply.txt');
  if (model && MODEL_ID.test(model)) args.push('--model', model);
  if (effort) args.push('-c', `model_reasoning_effort=${effort}`);
  args.push('-');
  return args;
}

const SIGNED_OUT_REPLY = /not logged in|codex login|please log ?in|401 unauthorized/i;
const SIGNED_OUT = 'Codex is not signed in. Run codex in a terminal and choose Sign in with ChatGPT, then check again.';
const NOT_FOUND = 'Codex was not found. Install it and sign in with ChatGPT, or set its path under Settings → AI → Accounts & spending.';
const NO_TOOLS = 'Answer from the text below alone. Do not run commands, read files or browse; reply with the JSON object only.';

// stderr can quote the input. Recognize common failures without forwarding it.
function exitMessage({ code, stderr }) {
  if (/\b(?:hit|reached|exceeded|exhausted)\b.*usage limit|usage[ _-]limit.*(?:reached|exceeded|exhausted)/i.test(stderr)) {
    return usageLimitMessage('Codex');
  }
  if (/(?:not available|unavailable|not supported|unsupported).*(?:plan|ChatGPT account)|plan.*(?:does not|doesn't) (?:include|support)/i.test(stderr)) {
    return 'This model is not available on your ChatGPT plan. Choose another model in Settings → AI → Models.';
  }
  if (/\b(?:Codex|CLI)\b.*(?:too old|outdated|out of date)|(?:update|upgrade) (?:the |your )?(?:Codex|CLI)\b/i.test(stderr)
    || /(?:requires?|needs?) .*\b(?:Codex|CLI)\b|not supported .*version of (?:the )?Codex/i.test(stderr)) {
    return 'The Codex CLI is too old for this model. Update Codex and try again.';
  }
  return `Codex exited with ${code}.`;
}

// Asks through the user's signed-in Codex CLI (a ChatGPT plan), so no API key
// is needed. The sandbox is read-only and the folder is empty.
export function createCodexCliProvider({
  getSettings, now, spawn = nodeSpawn, detect = detectCodex, run = execFile, timeoutMs = TIMEOUT_MS, stop = stopProcess,
  fsImpl = fs, env = process.env, platform = process.platform, clock, cliUpdates,
}) {
  const lookup = createCliLookup(async configured => {
    const result = await detect(configured, { run, fsImpl, env, platform });
    if (!result.available) return result;
    // Older releases without login status are left to the first score to find out.
    const login = await runOnce(result.command, ['login', 'status'], run);
    return { ...result, signedOut: !login.ok && SIGNED_OUT_REPLY.test(login.stdout + login.stderr) };
  }, { exists: fsImpl.existsSync, clock, platform });
  cliUpdates?.onRefresh('codex-cli', lookup.reset);
  const info = refresh => lookup.get(getSettings().ai.codexCommand || '', { refresh });
  const execute = (command, args, { input, schema, signal }) => runInTempFolder({ spawn, stop, timeoutMs },
    { command, args, input, signal, files: { 'schema.json': JSON.stringify(schema) }, read: 'reply.txt' });
  return {
    id: 'codex-cli',
    async status(refresh = false) {
      const found = await info(refresh);
      if (found.signedOut) return { available: false, reason: 'signed-out', detail: SIGNED_OUT, signedOut: true };
      const { model } = getSettings().ai;
      return { available: found.available, ...(!found.available ? { reason: 'not-installed' } : {}), detail: found.available ? `Codex ${found.version.replace(/^codex(-cli)?\s*/i, '')}${model ? ` · ${model}` : ''}` : NOT_FOUND };
    },
    // One prompt in, one JSON object (matching schema) out. use: this call's own model and effort.
    async ask({ system, prompt, schema, signal, use }) {
      const found = await info();
      if (!found.available) throw new Error(NOT_FOUND);
      const ai = { ...getSettings().ai, ...use };
      const effort = effortFor('codex-cli', ai.model, ai.effort);
      // --output-schema carries the schema; without that flag it goes in the text.
      let input = `${system}\n\n${NO_TOOLS}\n\n${prompt}`;
      let result = await execute(found.command, codexArgs({ model: ai.model, effort }), { input, schema, signal });
      // Older Codex releases lack some of these flags; retry with the basics.
      if (result.code !== 0 && /unexpected argument|unknown option|unrecognized/i.test(result.stderr)) {
        input = `${system}\n\n${NO_TOOLS}\n\n${withSchema(prompt, schema)}`;
        result = await execute(found.command, codexArgs({ model: ai.model, effort, basic: true }), { input, schema, signal });
      }
      const reply = result.output.trim() || (result.code === 0 ? result.stdout.trim() : '');
      if (!reply) {
        if (SIGNED_OUT_REPLY.test(result.stderr)) { found.signedOut = true; throw new Error(SIGNED_OUT); }
        throw new Error(exitMessage(result));
      }
      found.signedOut = false;
      // Codex does not report what a call used.
      let value;
      try { value = parseJsonText(reply); } catch { throw new Error('The AI reply did not contain JSON.'); }
      return { value, provider: 'codex-cli', model: ai.model || null, effort: effort || null, usage: null, turns: null, chars: input.length };
    },
    async score({ resume, posting, signal, use }) {
      const { ai } = getSettings();
      const reply = await this.ask({ system: SYSTEM_PROMPT, prompt: buildUserPrompt({ now, resume, posting, language: ai.language, formula: formulaOf(ai) }), schema: SCORE_SCHEMA, signal, use });
      return { ...normalizeScore(reply.value, formulaOf(ai)), provider: reply.provider, model: reply.model, effort: reply.effort, usage: reply.usage, turns: reply.turns, chars: reply.chars };
    },
  };
}
