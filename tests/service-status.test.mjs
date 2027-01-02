import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { memoryRepo } from './helpers.mjs';
import { start } from './assistant-stand-ins.mjs';
import { createAgentEngine } from '../server/assistant/engine-agent.mjs';
import { createCodexEngine } from '../server/assistant/engine-codex.mjs';
import { createCliEngine } from '../server/assistant/engine-cli.mjs';
import { createHttpEngine } from '../server/assistant/engine-http.mjs';
import { createScorer } from '../server/jobs/scoring/index.mjs';
import { createGeminiCliProvider } from '../server/jobs/scoring/gemini-cli.mjs';
import { createChatProvider } from '../server/jobs/scoring/chat-api.mjs';
import { PROVIDER_IDS } from '../server/jobs/scoring/models.mjs';
import { posting } from '../server/jobs/normalize.mjs';

const reasons = ['not-installed', 'cli-missing', 'signed-out', 'update', 'managed', 'no-key', 'unsafe-tools', 'no-tool-calls', 'other'];
const missing = (_cmd, _args, _opts, done) => done(Error('unavailable'), '', '');
const getSettings = () => ({ ai: {} });
function folder(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-services-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { USERPROFILE: home, ProgramData: home, APPDATA: home, LOCALAPPDATA: home, GEMINI_CLI_HOME: home };
}

test('assistant status and chat refusal agree on every unavailable reason without trying another engine', async t => {
  let state;
  let sent = 0;
  const id = 'gemini-cli';
  const standIn = { id, status() { if (!state) throw Error('probe'); return state; },
    live: () => false, close() {}, closeAll() {}, send() { sent++; } };
  const { app, call, cli } = await start({ engine: id, extraEngines: { [id]: standIn } });
  t.after(() => app.close());
  const job = app.repo.upsertPosting(posting({ site: 'manual', externalId: 'choice', title: 'Role', jobUrl: 'https://example.invalid/jobs' }));
  for (const reason of reasons) {
    state = { available: false, reason, detail: 'Unavailable' };
    const view = (await call('/api/assistant')).body;
    assert.equal(view.settings.engine, id);
    assert.deepEqual(view.engines[id], state);
    for (const service of Object.values(view.engines)) if (!service.available) assert.ok(reasons.includes(service.reason));
    const result = await call('/api/assistant/chat', { method: 'POST', body: { text: 'Example' } });
    assert.equal(result.status, 409);
    assert.deepEqual(result.body, { error: state.detail, reason });
    const apply = await call('/api/assistant/applications', { method: 'POST', body: { postingId: job.id } });
    assert.deepEqual(apply, result);
  }
  state = { available: true, supportsToolCalls: false };
  assert.equal((await call('/api/assistant')).body.engines[id].reason, 'no-tool-calls');
  state = null;
  assert.equal((await call('/api/assistant')).body.engines[id].reason, 'other');
  assert.equal(sent, 0);
  assert.equal(cli.calls.length, 0);
});

test('scoring keeps the requested provider even when its adapter is absent or unavailable', async t => {
  const { db, repo } = memoryRepo();
  let sends = 0;
  const fallback = { id: 'claude-cli', status: () => ({ available: true }), ask() { sends++; }, score() { sends++; } };
  const providers = { 'claude-cli': fallback };
  const scorer = createScorer({ repo, providers, log() {} });
  t.after(async () => { await scorer.close(); db.close(); });
  const id = 'gemini-cli';
  repo.updateSettings({ ai: { provider: id } });
  repo.addResume({ name: 'cv', mime: 'text/plain', size: 3, text: 'SQL' });
  const job = repo.upsertPosting(posting({ site: 'manual', externalId: 'status', title: 'Role', jobUrl: 'https://example.invalid' }));
  assert.equal((await scorer.status()).provider, id);
  assert.equal((await scorer.status()).reason, 'other');
  await assert.rejects(scorer.ask({}), error => error.reason === 'other');
  await assert.rejects(scorer.score(job.id), error => error.reason === 'other');
  for (const reason of reasons) {
    providers[id] = { ...fallback, id, status: () => ({ available: false, detail: 'Unavailable', reason }) };
    assert.equal((await scorer.providerStatus(id)).reason, reason);
    assert.equal((await scorer.status()).reason, reason);
    await assert.rejects(scorer.score(job.id, { choice: { provider: id } }), error => error.reason === reason);
    await assert.rejects(scorer.ask({}), error => error.reason === reason);
  }
  assert.equal(sends, 0);
});

test('local services distinguish missing, managed, old and signed-out installations', async t => {
  const env = folder(t);
  const options = { env, platform: 'win32', getSettings, run: missing };
  assert.equal((await createAgentEngine({ ...options, id: 'gemini-cli' }).status()).reason, 'not-installed');
  assert.equal((await createCodexEngine(options).status()).reason, 'not-installed');
  const detect = async () => ({ available: true, command: 'stand-in' });
  const signedOut = createCliEngine({ getSettings, detect, signIn: { signedOut: true, check: async () => false } });
  assert.equal((await signedOut.status()).reason, 'signed-out');
  const absent = createCliEngine({ getSettings, detect: async () => ({ available: false }) });
  assert.equal((await absent.status()).reason, 'not-installed');
  const older = { ...options, run(cmd, args, opts, done) { done(null, 'old', ''); } };
  assert.equal((await createGeminiCliProvider(older).status()).reason, 'update');
  env.GEMINI_CLI_SYSTEM_SETTINGS_PATH = path.join(env.USERPROFILE, 'managed.json');
  assert.equal((await createGeminiCliProvider(options).status()).reason, 'managed');
  assert.equal((await createAgentEngine({ ...options, id: 'gemini-cli' }).status()).reason, 'managed');
});

test('an unconfigured account gives a machine-readable reason without an API call', () => {
  const options = { id: 'compatible-api', getSettings };
  assert.equal(createHttpEngine(options).status().reason, 'no-key');
  assert.equal(createChatProvider(options).status().reason, 'no-key');
  assert.ok(!PROVIDER_IDS.includes('antigravity'));
});
