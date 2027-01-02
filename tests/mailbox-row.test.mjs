import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

registerHooks({ load(url, context, next) {
  if (!url.endsWith('.jsx')) return next(url, context);
  return { format: 'module', shortCircuit: true, source: transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'esm' }).code };
} });
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null }, configurable: true });
const opened = [];
let answer = {};
const asked = [];
globalThis.window = { open: (...args) => opened.push(args) };
globalThis.fetch = async url => { asked.push(url); return { ok: true, json: async () => answer }; };
const { canConnect, connectMail, mailService, mailState, readMail } = await import('../src/dayjob/assistant/agent-mail.js');
const { errorWords } = await import('../src/dayjob/assistant/AssistantPane.jsx');

const zh = a => a;
const en = (a, b) => b;
const connect = [{ id: 'gmail', url: 'https://chatgpt.com/apps/gmail/x' }, { id: 'outlook', url: 'https://chatgpt.com/apps/outlook/x' }];

test('the mailbox row names the assistant in use and how its mail connection stands', () => {
  assert.equal(mailService({ engine: 'codex-cli', service: 'codex-cli' }), 'Codex');
  assert.equal(mailService({ engine: 'anthropic-api', service: 'claude-cli' }), 'Claude Code', 'the one that reads, not the one that talks');
  assert.equal(mailService({ engine: 'antigravity-cli', service: null }), 'Antigravity');
  assert.deepEqual(mailState({ state: 'connected', account: 'outlook' }, en), { on: true, text: 'Outlook connected' });
  for (const state of ['missing', 'needs-auth', 'unsupported', 'unavailable', 'failed']) assert.equal(mailState({ state }, zh).off, true, state);
  assert.equal(mailState(null, zh).off, undefined, 'still looking is not a fault');
});

test('only a connection that is missing or expired offers the connect page', () => {
  for (const state of ['missing', 'needs-auth']) assert.equal(canConnect({ state, connect }), true, state);
  for (const state of ['connected', 'unsupported', 'unavailable', 'failed']) assert.equal(canConnect({ state, connect }), false, state);
  assert.equal(canConnect({ state: 'missing', connect: [] }), false);
});

test('one click opens the page of the agent in use, and nothing when it has none', async () => {
  answer = { engine: 'codex-cli', service: 'codex-cli', state: 'missing', connect };
  assert.equal(await connectMail(), true);
  assert.deepEqual(opened.pop(), [connect[0].url, '_blank', 'noreferrer']);
  answer = { engine: 'gemini-cli', service: null, state: 'unsupported', connect: [] };
  assert.equal(await connectMail(), false);
  assert.equal(opened.length, 0);
  await readMail(true);
  assert.equal(asked.pop(), '/api/assistant/mail?fresh=1');
});

test('an error of the service names that service', () => {
  for (const code of ['no-cli', 'old-cli', 'signed-out', 'quiet', 'mcp-failed']) {
    assert.match(errorWords(code, 'codex-cli', en), /Codex/, code);
    assert.doesNotMatch(errorWords(code, 'codex-cli', en), /Claude/, code);
    assert.match(errorWords(code, 'claude-cli', zh), /Claude Code/, code);
  }
  assert.match(errorWords('signed-out', 'codex-cli', zh), /codex login/);
  assert.match(errorWords('quiet', null, en), /Claude Code/, 'a reply kept from before the service was recorded');
  assert.match(errorWords('cut-off', 'codex-cli', en), /cut off/);
  assert.equal(errorWords('unheard-of', 'codex-cli', en), '');
  assert.match(errorWords('cli-exit', 'codex-cli', en), /Codex closed unexpectedly/);
  assert.equal(errorWords('cli-exit', 'claude-cli', en), '', 'Claude Code says itself why it stopped');
});
