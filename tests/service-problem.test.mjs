import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';

registerHooks({ load(url, context, next) {
  if (!url.endsWith('.jsx')) return next(url, context);
  return { format: 'module', shortCircuit: true, source: transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'esm' }).code };
} });
const { serviceProblem } = await import('../src/dayjob/service-problem.js');

const zh = a => a;
const en = (a, b) => b;

test('a service that works, or is still being looked at, has no problem to show', () => {
  for (const state of [null, undefined, { available: true }, { available: false, unchecked: true }]) assert.equal(serviceProblem('codex-cli', state, zh), '');
});

test('each reason names the service and says what to do', () => {
  const say = (id, reason, t = zh) => serviceProblem(id, { available: false, reason, detail: 'raw detail' }, t);
  assert.match(say('codex-cli', 'not-installed'), /没有找到 Codex。.*ChatGPT/);
  assert.match(say('gemini-cli', 'signed-out'), /Gemini CLI 还没有登录/);
  assert.match(say('gemini-cli', 'update', en), /This version of Gemini CLI is too old\. Update it under Settings/);
  assert.match(say('compatible-api', 'no-tool-calls'), /其他模型 的这个模型不能调用 Dayjob 的功能/);
  for (const reason of ['not-installed', 'signed-out', 'update', 'unsafe-tools', 'managed', 'no-tool-calls']) {
    for (const t of [zh, en]) assert.doesNotMatch(say('gemini-cli', reason, t), /raw detail|undefined/);
  }
});

test('an unknown reason falls back to what the server said', () => {
  assert.equal(serviceProblem('codex-cli', { available: false, reason: 'other', detail: 'raw detail' }, en), 'raw detail');
  assert.equal(serviceProblem('codex-cli', { available: false }, en), 'Codex is not available now.');
});
