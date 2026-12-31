import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { clock, memoryRepo } from './helpers.mjs';
import { compatibleBase } from '../server/jobs/scoring/base-url.mjs';
import { createChatProvider, GEMINI_BASE } from '../server/jobs/scoring/chat-api.mjs';
import { createOpenAiProvider } from '../server/jobs/scoring/openai-api.mjs';
import { SCORE_SCHEMA } from '../server/jobs/scoring/prompt.mjs';
import { FAMILIES, PROVIDERS, ASSISTANT_PROVIDERS, CODEX_MODELS, GEMINI_MODELS, effortFor, CLAUDE_HELPERS, modelFor, modelInfo, scoringChoice } from '../server/jobs/scoring/models.mjs';
import { costOf, priceOf } from '../server/jobs/scoring/prices.mjs';
import { openAiUsage } from '../server/jobs/scoring/usage.mjs';
import { ENGINES, HELPER_DEFAULT, HELPER_MODELS } from '../server/assistant/index.mjs';
import { FALLBACK_MODEL } from '../server/assistant/helper.mjs';
import { readModel, estimate, SKILL_SCHEMA } from '../server/jobs/skill-model.mjs';
import { apiKeyInput, publicSettings, settingsPatch } from '../server/validation.mjs';

const key = randomUUID();
const skill = { requirements: [], degree: 'none', years: 'none', auth: [] };
const request = { system: 'Example', prompt: 'Example', schema: SKILL_SCHEMA };
const reply = (value, usage) => Response.json({ choices: [{ message: { content: JSON.stringify(value) } }], usage });
const compatible = { provider: 'compatible-api', compatibleApiKey: key, compatibleBaseUrl: 'https://example.invalid/v1', compatibleModel: 'example/model' };
const provider = (ai, fetch) => createChatProvider({ id: ai.provider, getSettings: () => ({ ai }), fetch });

test('four provider families and the recommended, top and fast choices', () => {
  assert.deepEqual(FAMILIES, ['claude', 'openai', 'gemini', 'compatible']);
  assert.deepEqual(Object.values(PROVIDERS).map(item => item.family), ['claude', 'claude', 'openai', 'openai', 'gemini', 'gemini', 'gemini', 'compatible']);
  assert.deepEqual(CODEX_MODELS.map(item => item.id), ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna', 'gpt-6.2-astra', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra']);
  for (const [id, ids] of [['openai-api', ['gpt-6.2-sol', 'gpt-6.3-astra', 'gpt-6-luna']], ['gemini-api', ['gemini-helium', 'gemini-4-carbon', 'gemini-3.5-flash-lite']]]) {
    assert.deepEqual(['recommended', 'top', 'fast'].map(tag => PROVIDERS[id].models.find(item => item.tag === tag).id), ids);
    assert.equal(modelFor(id, ''), ids[0]);
    assert.equal(readModel({ provider: id, model: '' }, 'claude-haiku-5-5'), ids[0]);
  }
  assert.equal(PROVIDERS['compatible-api'].models.length, 0);
  assert.equal(readModel(compatible), 'example/model');
  assert.equal(modelInfo('gemini-api', 'gpt-6.2-sol'), null);
  assert.throws(() => scoringChoice({}, { provider: 'openai-api', model: 'gemini-helium' }), /not a model/);
  assert.throws(() => scoringChoice({}, { provider: 'gemini-api', model: 'claude-opus-5-6' }), /not a model/);
});

test('efforts are per provider and model, including Codex and Responses', () => {
  const basic = ['low', 'medium', 'high'];
  const extra = [...basic, 'xhigh'];
  const all = [...extra, 'max'];
  for (const { id, efforts } of CODEX_MODELS) {
    assert.deepEqual(efforts, all);
    assert.deepEqual(modelInfo('openai-api', id).efforts, id === 'gpt-6.3-astra' ? all : extra);
    for (const bad of ['minimal', 'none']) assert.equal(effortFor('openai-api', id, bad), '');
  }
  const levels = { 'gemini-4-carbon': basic, 'gemini-4-neon': extra, 'gemini-helium': ['minimal', ...extra],
    'gemini-4-hydrogen': extra, 'gemini-3.8-flash': basic, 'gemini-3.5-flash-lite': [] };
  assert.deepEqual(Object.fromEntries(GEMINI_MODELS.map(item => [item.id, item.efforts])), levels);
  for (const model of Object.keys(levels)) {
    for (const effort of ['none', 'minimal', ...all]) {
      const ai = { provider: 'gemini-api', model };
      assert.equal(effortFor(ai.provider, model, effort), levels[model].includes(effort) ? effort : '');
      if (!levels[model].includes(effort)) assert.throws(() => scoringChoice(ai, { effort }));
    }
  }
});

test('all GPT-6 rates apply to the whole request at the long boundary and only reported writes count', () => {
  const rates = { 'gpt-6.3-astra': [8, 0.4, 40], 'gpt-6.2-astra': [8, 0.4, 40], 'gpt-6.2-sol': [2, 0.1, 10],
    'gpt-6.1-sol': [2, 0.1, 10], 'gpt-6.1-terra': [1, 0.05, 5], 'gpt-6-astra': [10, 1, 50], 'gpt-6-luna': [0.1, 0.01, 0.5] };
  for (const [model, [input, read, output]] of Object.entries(rates)) {
    for (const n of [272000, 272001]) {
      const raw = { input_tokens: n, output_tokens: 20, input_tokens_details: { cached_tokens: 200, cache_write_30m_tokens: 10, cache_write_12h_tokens: 5 } };
      const usage = openAiUsage(raw);
      assert.deepEqual(usage, { inputTokens: n - 215, outputTokens: 20, cacheReadTokens: 200, cacheWriteTokens: 15, cacheWrite12hTokens: 5 });
      const expected = ((input * (n - 215 + 10 * 1.25 + 5 * 2.5) + read * 200) * (n > 272000 ? 2 : 1) + output * 20 * (n > 272000 ? 1.5 : 1)) / 1e6;
      assert.ok(Math.abs(costOf(model, usage) - expected) < 1e-10);
    }
    assert.equal(costOf(model, openAiUsage({ input_tokens: 100 })), input * 100 / 1e6);
  }
});

test('Helium follows Gemini 4 cache-write pricing from January 12, while Gemini 3 Flash models remain exempt', () => {
  const usage = { cacheWriteTokens: 1_000_000 };
  assert.equal(costOf('gemini-helium', usage, 1, '2027-01-11'), 0);
  assert.equal(costOf('gemini-helium', usage, 1, '2027-01-12'), 1.875);
  for (const model of ['gemini-3.8-flash', 'gemini-3.5-flash-lite']) {
    assert.equal(costOf(model, usage, 1, '2027-01-12'), 0);
  }
});

test('Gemini paid rates follow the call date, including the January changes', () => {
  for (const [model, input, read, output] of [['gemini-4-carbon', 4, 0.2, 20], ['gemini-4-neon', 3, 0.15, 15], ['gemini-4-hydrogen', 1.5, 0.075, 7.5],
    ['gemini-helium', 1.5, 0.075, 7.5], ['gemini-3.5-flash-lite', 0.3, 0.03, 2.5], ['gemini-3.8-flash', 0.75, 0.075, 3.75]]) {
    assert.deepEqual(priceOf(model, '2026-12-31'), { input, read, output, write: 0 });
    if (model.startsWith('gemini-4-')) {
      assert.equal(priceOf(model, '2027-01-11').write, 0);
      assert.equal(costOf(model, { cacheWriteTokens: 1000 }, 1, '2027-01-12'), input * 1.25 / 1000);
    }
  }
  assert.deepEqual(priceOf('gemini-3.8-flash', '2027-01-01'), { input: 1.5, read: 0.15, output: 7.5, write: 0 });
  const now = clock('2026-12-31T12:00:00Z');
  const { repo, db } = memoryRepo(now);
  const { entry } = repo.addApiKey({ service: 'gemini', key });
  const call = { kind: 'skills', provider: 'gemini-api', model: 'gemini-3.8-flash', usage: { inputTokens: 100000 } };
  assert.equal(repo.logUsage(call).cost, 0.075);
  now.set('2027-01-01T12:00:00Z');
  assert.equal(repo.logUsage(call).cost, 0.15);
  assert.deepEqual(db.prepare('SELECT key_id, cost_usd FROM ai_usage ORDER BY id').all().map(r => [r.key_id, r.cost_usd]), [[entry.id, 0.075], [entry.id, 0.15]]);
  assert.equal(repo.usageSpend().keys[0].monthUsd, 0.15);
  db.close();
});

test('a compatible service never inherits a list price and still records tokens and key attribution', () => {
  const { repo, db } = memoryRepo();
  const { entry } = repo.addApiKey({ service: 'compatible', key, model: 'gpt-6.2-sol', baseUrl: compatible.compatibleBaseUrl });
  const choice = { model: entry.model, provider: 'compatible-api' };
  assert.equal(estimate([100], choice).usd, null);
  assert.equal(repo.logUsage({ kind: 'score', ...choice, usage: { inputTokens: 30, outputTokens: 10 } }).cost, null);
  const row = db.prepare('SELECT key_id, cost_usd, input_tokens, output_tokens FROM ai_usage').get();
  assert.deepEqual([row.key_id, row.cost_usd, row.input_tokens, row.output_tokens], [entry.id, null, 30, 10]);
  const spend = repo.usageSpend();
  assert.deepEqual(spend.today, { usd: null, calls: 1, unpriced: 1 });
  assert.equal(spend.keys[0].monthUsd, null);
  assert.equal(spend.daily.at(-1).usd, null);
  db.close();
});

test('only compatible IDs may have slashes, including partial patches and MCP choices', () => {
  const model = 'example/model:1';
  for (const provider of Object.keys(PROVIDERS)) {
    const check = () => settingsPatch({ ai: { model } }, { provider });
    const choice = () => scoringChoice({}, { provider, model });
    if (provider === 'compatible-api') {
      assert.equal(check().ai.model, model);
      assert.equal(choice().model, model);
    } else {
      assert.throws(check);
      assert.throws(choice);
    }
  }
});

test('base URLs are validated on write and at send, and changing origin invalidates the saved key', async () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) assert.equal(compatibleBase('http://' + host + ':11434/v1'), 'http://' + host + ':11434/v1/');
  for (const baseUrl of ['http://example.invalid', 'https://example@example.invalid/v1', 'http://localhost.example.invalid', 'file:///example', 'https://example.invalid/?a=b', 'https://example.invalid/#x']) {
    assert.equal(compatibleBase(baseUrl), null);
    assert.throws(() => apiKeyInput({ service: 'compatible', baseUrl, key, model: 'example/model' }));
    let called = false;
    await assert.rejects(provider({ ...compatible, compatibleBaseUrl: baseUrl }, () => { called = true; }).ask(request), /base URL/);
    assert.equal(called, false);
  }
  const { repo, db } = memoryRepo();
  const { entry } = repo.addApiKey(apiKeyInput({ service: 'compatible', key, model: 'example/model', baseUrl: compatible.compatibleBaseUrl }));
  repo.updateApiKey(entry.id, { baseUrl: 'https://example.invalid/other/' });
  assert.ok(publicSettings(repo.getSettings()).ai.hasCompatibleApiKey);
  repo.updateApiKey(entry.id, { baseUrl: 'https://other.example.invalid/v1/' });
  assert.equal(publicSettings(repo.getSettings()).ai.hasCompatibleApiKey, false);
  assert.ok(!repo.getApiKey(entry.id).key);
  db.close();
});

test('a redirect with a bearer credential never reaches its target', async t => {
  let reached = false;
  let sent = false;
  const server = http.createServer((req, res) => {
    if (req.url === '/v1/chat/completions') {
      sent = req.headers.authorization === 'Bearer ' + key;
      res.writeHead(307, { location: '/other' });
    } else reached = true;
    res.end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  await assert.rejects(provider({ ...compatible, compatibleBaseUrl: 'http://127.0.0.1:' + server.address().port + '/v1' }, fetch).ask(request), /Could not reach/);
  assert.ok(sent);
  assert.equal(reached, false);
});

test('Gemini bearer auth, default omission, per-model thinking, schema and usage', async () => {
  const calls = [];
  const service = provider({ provider: 'gemini-api', geminiApiKey: key }, async (url, init) => {
    assert.ok(url === GEMINI_BASE + 'chat/completions' && init.headers.authorization === 'Bearer ' + key);
    calls.push(JSON.parse(init.body));
    return reply(skill, { prompt_tokens: 123, prompt_tokens_details: { cached_tokens: 10, cache_write_tokens: 5 }, completion_tokens: 8 });
  });
  const result = await service.ask(request);
  assert.deepEqual(result.usage, { inputTokens: 108, cacheReadTokens: 10, cacheWriteTokens: 5, outputTokens: 8 });
  await service.ask({ ...request, use: { model: 'gemini-helium', effort: 'minimal' } });
  await service.ask({ ...request, use: { model: 'gemini-4-carbon', effort: 'xhigh' } });
  assert.equal(calls[0].model, 'gemini-helium');
  assert.equal(calls[0].response_format.type, 'json_schema');
  assert.deepEqual(calls.map(item => item.reasoning_effort), [undefined, 'minimal', undefined]);
});

test('both Chat Completions routes score locally validated answers with the requested ID', async () => {
  const value = { parts: { skills: 80, experience: 80, level: 80, domain: 80, education: 80, logistics: 80 },
    blocker: false, adjust: 0, adjust_reason: '', strengths: [], gaps: [], missing_keywords: [], summary: 'Example' };
  for (const ai of [compatible, { provider: 'gemini-api', geminiApiKey: key }]) {
    const client = provider(ai, async () => reply(value, { prompt_tokens: 10, completion_tokens: 5 }));
    const score = await client.score({ resume: 'Example', posting: { title: 'Example' } });
    assert.equal(score.score, 80);
    assert.equal(score.model, ai.compatibleModel || 'gemini-helium');
    assert.equal(score.usage.outputTokens, 5);
  }
});

test('the Gemini environment fallback is available without exposing credentials and API errors stay generic', async t => {
  const before = process.env.GEMINI_API_KEY;
  t.after(() => { if (before === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = before; });
  process.env.GEMINI_API_KEY = key;
  const { db, repo } = memoryRepo();
  const safe = publicSettings(repo.getSettings());
  assert.ok(safe.ai.geminiKeyFromEnv && !JSON.stringify(safe).includes(key));
  db.close();
  for (const status of [401, 429, 500]) {
    let sent = false;
    const service = provider({ provider: 'gemini-api' }, async (url, init) => {
      sent = init.headers.authorization === 'Bearer ' + key;
      return Response.json({ error: { message: key } }, { status });
    });
    assert.ok(service.status().available);
    await assert.rejects(service.ask(request), error => !error.message.includes(key) && /rejected|rate limiting|500/.test(error.message));
    assert.ok(sent);
  }
});

test('API errors use the requested ID, a fixed service name and only recognized status or code values', async () => {
  for (const [service, model, make] of [
    ['OpenAI API', 'gpt-6.2-sol', fetch => createOpenAiProvider({ getSettings: () => ({ ai: { openaiApiKey: key } }), fetch })],
    ['Gemini API', 'gemini-helium', fetch => provider({ provider: 'gemini-api', geminiApiKey: key }, fetch)],
    ['Other models', 'example/model', fetch => provider(compatible, fetch)],
  ]) {
    const missing = `The model ${model} was not found at ${service}.`;
    const credit = `You are out of credit for ${service}. Add credit or switch keys.`;
    for (const [status, code, expected] of [
      [404, null, missing], [400, 'model_not_found', missing],
      [402, null, credit], [429, 'insufficient_quota', credit],
      [400, 'unrecognized', `${service} error 400.`],
    ]) {
      const client = make(async () => Response.json({ error: { code, message: 'Example: model_not_found insufficient_quota', model: 'wrong-model' } }, { status }));
      await assert.rejects(client.ask(request), { message: expected });
    }
  }
});

test('the new scoring errors have Chinese translations, including the service and requested ID', async () => {
  const source = readFileSync(new URL('../src/dayjob/server-text.js', import.meta.url), 'utf8')
    .replace(/^import .*$/m, "const currentLanguage = () => 'zh';");
  const { serverText } = await import('data:text/javascript,' + encodeURIComponent(source));
  for (const message of [
    'This model is not available on your ChatGPT plan. Choose another model in Settings → AI → Models.',
    'Codex usage limit reached. Try again after it resets.',
    'The Codex CLI is too old for this model. Update Codex and try again.',
    'Codex exited with 2.',
  ]) assert.match(serverText(message), /[\u4e00-\u9fff]/);
  for (const service of ['OpenAI API', 'Gemini API', 'Other models']) {
    const name = service === 'Other models' ? '其他模型' : service;
    const missing = serverText(`The model example/model was not found at ${service}.`);
    assert.ok(missing.includes(name) && missing.includes('example/model') && missing.includes('找不到'));
    const credit = serverText(`You are out of credit for ${service}. Add credit or switch keys.`);
    assert.ok(credit.includes(name) && credit.includes('余额'));
  }
});

test('schema refusal retries once, caches only that base and rejects malformed replies locally', async () => {
  const calls = [];
  const service = provider(compatible, async (url, init) => {
    calls.push(JSON.parse(init.body));
    if (calls.length === 1) return Response.json({ error: { message: 'unsupported json_schema' } }, { status: 400 });
    return reply(calls.length === 2 ? skill : { ...skill, requirements: [{ name: 'Example', kind: 'bad' }] });
  });
  assert.deepEqual((await service.ask(request)).value, skill);
  await assert.rejects(service.ask(request), /schema/);
  assert.deepEqual(calls.map(call => Boolean(call.response_format)), [true, false, false]);
  assert.ok(calls[1].messages[1].content.includes(JSON.stringify(SKILL_SCHEMA)));
  let attempts = 0;
  const other = provider({ ...compatible, compatibleBaseUrl: 'https://other.example.invalid' }, async (url, init) => {
    attempts++;
    assert.ok(JSON.parse(init.body).response_format);
    return Response.json({ error: { message: key } }, { status: 400 });
  });
  await assert.rejects(other.ask(request), error => error.message.includes('400') && !error.message.includes(key));
  assert.equal(attempts, 1);
  await assert.rejects(provider(compatible, async () => { throw new Error(key); }).ask(request), error => !error.message.includes(key));
});

test('prompt-only replies drop extra fields recursively and round numbers only for integer fields', async () => {
  const score = { parts: { skills: 80.5, experience: 80.4, level: 80, domain: 80, education: 80, logistics: 80, extra: true },
    blocker: false, adjust: 0, adjust_reason: '', strengths: [], gaps: [], missing_keywords: [], summary: 'Example', extra: 1 };
  const answers = [score, { ...skill, requirements: [{ name: 'Example', kind: 'must', extra: true }] },
    { ...score, parts: { ...score.parts, skills: '80.5' } }, { ...score, parts: { ...score.parts, level: undefined } },
    { ...skill, requirements: [{ kind: 'must' }] }, { ...skill, requirements: 'Example' }];
  const client = provider({ ...compatible, compatibleBaseUrl: 'https://example.invalid/clean/' }, async (url, init) => {
    if (JSON.parse(init.body).response_format) return Response.json({ error: { param: 'response_format' } }, { status: 400 });
    return reply(answers.shift());
  });
  const askScore = () => client.ask({ ...request, schema: SCORE_SCHEMA });
  const { value } = await askScore();
  assert.deepEqual(value.parts, { skills: 81, experience: 80, level: 80, domain: 80, education: 80, logistics: 80 });
  assert.equal(Object.hasOwn(value, 'extra'), false);
  assert.deepEqual((await client.ask(request)).value, { ...skill, requirements: [{ name: 'Example', kind: 'must' }] });
  await assert.rejects(askScore(), /schema/);
  await assert.rejects(askScore(), /schema/);
  await assert.rejects(client.ask(request), /schema/);
  await assert.rejects(client.ask(request), /schema/);
  const strict = provider({ ...compatible, compatibleBaseUrl: 'https://example.invalid/strict/' }, async () => reply(score));
  await assert.rejects(strict.ask({ ...request, schema: SCORE_SCHEMA }), /schema/);
});

test('422 schema refusals retry once and the next call to that base goes straight to the prompt', async () => {
  for (const field of ['response_format', 'json_schema']) {
    const ai = { ...compatible, compatibleBaseUrl: 'https://example.invalid/' + field };
    const strict = [];
    const fetch = async (url, init) => {
      const body = JSON.parse(init.body);
      strict.push(Boolean(body.response_format));
      if (strict.length <= 2) return Response.json({ error: { message: 'Unsupported ' + field } }, { status: 422 });
      assert.ok(body.messages[1].content.includes(JSON.stringify(SKILL_SCHEMA)));
      return reply(skill);
    };
    await assert.rejects(provider(ai, fetch).ask(request), /422/);
    assert.deepEqual((await provider(ai, fetch).ask(request)).value, skill);
    assert.deepEqual(strict, [true, false, false]);
  }
  const structured = provider({ ...compatible, compatibleBaseUrl: 'https://example.invalid/structured/' }, async (url, init) => {
    if (JSON.parse(init.body).response_format) return Response.json({ detail: [{ loc: ['body', 'response_format'] }] }, { status: 422 });
    return reply(skill);
  });
  assert.deepEqual((await structured.ask(request)).value, skill);
  let attempts = 0;
  const other = provider({ ...compatible, compatibleBaseUrl: 'https://example.invalid/unrelated' }, async () => {
    attempts++;
    return Response.json({ error: { message: 'Example' } }, { status: 422 });
  });
  await assert.rejects(other.ask(request), /422/);
  assert.equal(attempts, 1);
});

test('old stored choices survive opening and saving unrelated settings', () => {
  for (const [provider, model] of [['openai-api', 'gpt-6.1-sol'], ['codex-cli', 'gpt-6-sol'], ['anthropic-api', 'claude-opus-5-5']]) {
    const { repo, db } = memoryRepo();
    db.prepare("INSERT INTO settings (key, value) VALUES ('app', ?)").run(JSON.stringify({ ai: { provider, model } }));
    const read = repo.updateSettings({ language: 'en' }).ai;
    assert.ok(read.provider === provider && read.model === model);
    db.close();
  }
});

test('assistant sign-ins are independent of scoring and Claude skills keep the Claude helper choices', () => {
  assert.deepEqual(ENGINES, ['claude-cli', 'anthropic-api', 'codex-cli', 'openai-api', 'gemini-cli', 'antigravity-cli', 'gemini-api', 'compatible-api']);
  assert.deepEqual(Object.keys(PROVIDERS), ENGINES);
  assert.equal(PROVIDERS['gemini-cli'].defaultModel, '');
  assert.deepEqual(PROVIDERS['gemini-cli'].models.map(m => m.id), PROVIDERS['gemini-api'].models.map(m => m.id));
  const local = { provider: 'gemini-cli', model: PROVIDERS['gemini-cli'].models[0].id };
  assert.deepEqual(settingsPatch({ ai: local }).ai, local);
  assert.equal(readModel(local, HELPER_DEFAULT), local.model);
  assert.deepEqual(HELPER_MODELS, ['off', 'claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5']);
  assert.deepEqual(CLAUDE_HELPERS, HELPER_MODELS.slice(1));
  assert.equal(HELPER_DEFAULT, 'claude-haiku-5-5');
  assert.equal(FALLBACK_MODEL, 'claude-sonnet-5-6');
  for (const provider of ENGINES.filter(id => ASSISTANT_PROVIDERS[id].family === 'claude')) {
    for (const helper of HELPER_MODELS) assert.equal(readModel({ provider }, helper), helper === 'off' ? HELPER_DEFAULT : helper);
  }
  assert.equal(readModel({ provider: 'gemini-api', model: 'gemini-4-carbon' }, FALLBACK_MODEL), 'gemini-4-carbon');
  assert.equal(readModel(compatible, HELPER_DEFAULT), 'example/model');
});
