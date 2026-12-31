import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { randomUUID } from 'node:crypto';
import net from 'node:net';
import JSZip from 'jszip';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createApp } from '../server/app.mjs';
import { createDayjobServer, localBaseUrl } from '../integrations/mcp-server.mjs';
import { extractResumeText } from '../server/jobs/resume.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createChatProvider } from '../server/jobs/scoring/chat-api.mjs';
import { SCORE_SCHEMA } from '../server/jobs/scoring/prompt.mjs';
import { lowScoreBatch } from '../src/dayjob/low-score.js';
import { fakeHttp, fixture } from './helpers.mjs';

const RESUME = `Jane Doe — Data Scientist\n${'Python, SQL, PyTorch, experimentation, forecasting. '.repeat(12)}`;

function makePdf(text) {
  // One line per ~80 characters: text outside the page is not extracted.
  const lines = text.match(/.{1,80}(\s|$)/g).map(line => `(${line.trim().replace(/[()\\]/g, '\\$&')}) Tj T*`);
  const stream = `BT /F1 11 Tf 14 TL 72 740 Td ${lines.join(' ')} ET`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => { const offset = body.length; body += `${index + 1} 0 obj\n${object}\nendobj\n`; return offset; });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

async function makeDocx(text) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>');
  zip.file('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>');
  zip.file('word/document.xml', `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function start(options = {}) {
  const distDir = options.distDir || fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-'));
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir, notify: () => {}, log: () => {},
    detectJobspy: async () => ({ available: false }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }),
      score: async () => ({ score: 70, verdict: 'good', summary: 'ok', strengths: [], gaps: [], missingKeywords: [], provider: 'claude-cli' }) } },
    ...options });
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const call = async (pathname, { method = 'GET', body, headers = {} } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: { ...(method === 'GET' ? {} : { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken }), ...headers },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null), headers: response.headers };
  };
  return { app, url, boot, call, distDir };
}

function rawRequest(url, headers) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const request = http.request({ host: target.hostname, port: target.port, path: target.pathname, headers }, response => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    request.on('error', reject);
    request.end();
  });
}

test('the local server only answers this machine and its own pages', async () => {
  const { app, url, call } = await start();
  try {
    assert.equal(await rawRequest(`${url}/api/status`, { host: 'evil.example' }), 403, 'DNS rebinding is refused');
    assert.equal((await call('/api/status', { headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { retentionDays: 30 }, headers: { 'x-dayjob-token': 'wrong' } })).status, 403);
    const frontend = await fetch(`${url}/applications`);
    assert.equal(frontend.status, 503, 'no build yet');
  } finally { await app.close(); }
});

test('closing does not wait for a request that never finishes', async () => {
  const { app, url } = await start();
  const target = new URL(url);
  const socket = net.connect(Number(target.port), target.hostname);
  await new Promise(resolve => socket.once('connect', resolve));
  socket.on('error', () => {});
  socket.write(`GET /api/status HTTP/1.1\r\nHost: ${target.host}\r\n`);
  const dropped = new Promise(resolve => socket.once('close', resolve));
  await new Promise(resolve => setTimeout(resolve, 100));
  const started = Date.now();
  await app.close();
  assert.ok(Date.now() - started < 2500, `closed in ${Date.now() - started} ms`);
  await dropped;
});

test('the built interface is served with a strict policy', async () => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-'));
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><title>Dayjob</title>');
  const { app, url } = await start({ distDir });
  try {
    const page = await fetch(`${url}/saved`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /script-src 'self'/);
    assert.equal((await fetch(`${url}/missing.js`)).status, 404);
    assert.equal((await fetch(`${url}/..%2f..%2fetc%2fpasswd`)).status, 403);
  } finally { await app.close(); }
});

test('settings and searches are validated; the API key never comes back', async () => {
  const { app, call, boot } = await start();
  try {
    assert.equal(boot.settings.ai.apiKey, undefined);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { schedule: { time: '25:00' } } })).status, 400);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { provider: 'gpt' } } })).status, 400);
    const saved = await call('/api/settings', { method: 'PATCH', body: { ai: { apiKey: 'sk-secret', model: 'claude-opus-5-5' }, schedule: { time: '7:05' } } });
    assert.equal(saved.status, 200);
    assert.equal(saved.body.ai.hasApiKey, true);
    assert.equal(saved.body.schedule.time, '07:05');
    assert.ok(!JSON.stringify(saved.body).includes('sk-secret'));
    assert.ok(!JSON.stringify((await call('/api/bootstrap')).body).includes('sk-secret'));
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { apiKey: null } } })).body.ai.hasApiKey, false);
    assert.equal(boot.settings.ai.effort, '', 'new installs use each model\'s own effort');
    const chatgpt = await call('/api/settings', { method: 'PATCH', body: { ai: { provider: 'openai-api', model: 'gpt-6.1-sol', effort: 'xhigh', openaiApiKey: 'sk-openai-secret' } } });
    assert.equal(chatgpt.status, 200);
    assert.deepEqual([chatgpt.body.ai.provider, chatgpt.body.ai.model, chatgpt.body.ai.effort, chatgpt.body.ai.hasOpenaiApiKey], ['openai-api', 'gpt-6.1-sol', 'xhigh', true]);
    assert.ok(!JSON.stringify((await call('/api/bootstrap')).body).includes('sk-openai-secret'));
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { provider: 'codex-cli', codexCommand: '', effort: '' } } })).body.ai.effort, '');
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { effort: 'ultra' } } })).status, 400);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { openaiApiKey: null } } })).body.ai.hasOpenaiApiKey, false);
    assert.equal(boot.settings.desktop.closeToTray, true, 'closing the window keeps Dayjob in the tray by default');
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { desktop: { closeToTray: 'no' } } })).status, 400);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { desktop: { closeToTray: false } } })).body.desktop.closeToTray, false);

    assert.equal((await call('/api/searches', { method: 'POST', body: { keywords: 'data', sites: [] } })).status, 400);
    assert.equal((await call('/api/searches', { method: 'POST', body: { keywords: 'data', sites: ['monster'] } })).status, 400);
    const created = await call('/api/searches', { method: 'POST', body: { keywords: 'data scientist', sites: ['linkedin'], excludeKeywords: 'senior, staff' } });
    assert.equal(created.status, 201);
    assert.deepEqual(created.body.excludeKeywords, ['senior', 'staff']);
    const patched = await call(`/api/searches/${created.body.id}`, { method: 'PATCH', body: { enabled: false } });
    assert.equal(patched.body.enabled, false);
    assert.equal(patched.body.keywords, 'data scientist');
    assert.equal((await call(`/api/searches/${created.body.id}`, { method: 'DELETE' })).body.ok, true);
  } finally { await app.close(); }
});

test('no language counts as picked until one is saved; saving other settings does not pick the default', async () => {
  const { app, call, boot } = await start();
  try {
    // Nothing picked yet: the window then speaks the system's language (src/i18n.jsx) and saves it.
    assert.deepEqual([boot.languageChosen, boot.settings.language], [false, 'zh']);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { schedule: { time: '07:05' } } })).status, 200);
    assert.equal((await call('/api/bootstrap')).body.languageChosen, false);
    assert.equal(app.repo.languageChosen(), false);
    // Picked, by the first launch or with the switch, it stays through later saves.
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { language: 'en' } })).body.language, 'en');
    assert.equal((await call('/api/bootstrap')).body.languageChosen, true);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { schedule: { time: '08:00' } } })).body.language, 'en');
    const again = (await call('/api/bootstrap')).body;
    assert.deepEqual([again.languageChosen, again.settings.language], [true, 'en']);
  } finally { await app.close(); }
});

test('new keys stay masked, change of host loses authorization, and MCP cannot set credentials or URLs', async t => {
  const { app, call } = await start();
  t.after(() => app.close());
  const headers = { 'x-dayjob-client': 'mcp' };
  for (const service of ['gemini', 'compatible']) {
    const key = randomUUID();
    const body = { service, key, ...(service === 'compatible' ? { baseUrl: 'https://example.invalid/v1', model: 'example/model' } : {}) };
    const added = await call('/api/keys', { method: 'POST', body });
    assert.equal(added.status, 201);
    assert.ok(added.body.keys.at(-1).hint.includes('…'));
    for (const path of ['/api/bootstrap', '/api/usage/spend', '/api/status', '/api/assistant']) {
      const result = await call(path);
      assert.equal(result.status, 200);
      assert.ok(!JSON.stringify([added.body, result.body]).includes(key));
    }
    const path = '/api/keys/' + added.body.id;
    assert.equal((await call(path + '/reveal', { method: 'POST', headers })).status, 403);
    assert.equal((await call(path, { method: 'PATCH', headers, body })).status, 403);
    assert.equal((await call('/api/settings', { method: 'PATCH', headers, body: { ai: body } })).status, 403);
    if (service === 'compatible') {
      assert.equal((await call(path, { method: 'PATCH', body: { baseUrl: 'http://example.invalid' } })).status, 400);
      assert.equal((await call(path, { method: 'PATCH', body: { baseUrl: 'https://other.example.invalid/v1' } })).status, 200);
      assert.ok(!(await call('/api/bootstrap')).body.settings.ai.hasCompatibleApiKey);
    }
  }
});

test('compatible context size belongs to one key, resets to the default and cannot be edited by MCP', async t => {
  const { app, call } = await start();
  t.after(() => app.close());
  const add = (service, fields = {}) => call('/api/keys', { method: 'POST', body: { service, key: randomUUID(),
    ...(service === 'compatible' ? { baseUrl: 'https://example.invalid/v1', model: 'example/model' } : {}), ...fields } });
  const change = (id, body, headers = {}) => call('/api/keys/' + id, { method: 'PATCH', body, headers });
  const size = () => app.repo.getSettings().ai.compatibleContextSize;
  const first = (await add('compatible')).body.id;
  assert.equal(size(), 128000);
  assert.equal(Object.hasOwn(app.repo.getApiKey(first), 'contextSize'), false);
  const second = (await add('compatible', { contextSize: 2000000 })).body.id;
  assert.equal(size(), 128000);
  const changed = await change(first, { contextSize: 32000 });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.keys.find(item => item.id === first).contextSize, 32000);
  for (const contextSize of [31999, 2000001, 64000.5, '64000', true, {}]) {
    assert.equal((await add('compatible', { contextSize })).status, 400);
    assert.equal((await change(first, { contextSize })).status, 400);
  }
  const headers = { 'x-dayjob-client': 'mcp' };
  assert.equal((await change(first, { contextSize: 64000 }, headers)).status, 403);
  assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { compatibleContextSize: 64000 } }, headers })).status, 403);
  assert.equal(size(), 32000);
  await change(second, { active: true });
  assert.equal(size(), 2000000);
  await change(second, { contextSize: '' });
  assert.equal(size(), 128000);
  await change(first, { active: true });
  assert.equal(size(), 32000);
  await change(first, { contextSize: null });
  assert.equal(size(), 128000);
  const other = (await add('gemini')).body.id;
  assert.equal((await add('gemini', { contextSize: 64000 })).status, 400);
  assert.equal((await change(other, { contextSize: 64000 })).status, 400);
});

test('scoring uses the selected Gemini model and attributes each request to its key exactly once', async t => {
  const requests = [];
  const fetchReply = async (url, init) => {
    requests.push(JSON.parse(init.body).model);
    const reply = { parts: { skills: 80, experience: 80, level: 80, domain: 80, education: 80, logistics: 80 },
      blocker: false, adjust: 0, adjust_reason: '', strengths: [], gaps: [], missing_keywords: [], summary: 'Example' };
    return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }], usage: { prompt_tokens: 1000, completion_tokens: 10 } });
  };
  const { app, call } = await start({ providers: deps => ({
    'claude-cli': { id: 'claude-cli', status: () => ({ available: false }) },
    'gemini-api': createChatProvider({ ...deps, id: 'gemini-api', fetch: fetchReply }),
  }) });
  t.after(() => app.close());
  const account = app.repo.addApiKey({ service: 'gemini', key: randomUUID() }).entry;
  const ai = { provider: 'gemini-api', model: 'gemini-4-carbon', scoreMode: 'manual' };
  assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai } })).status, 200);
  app.repo.addResume({ name: 'Example', mime: 'text/plain', size: 7, text: 'Example' });
  const { id } = app.repo.upsertPosting(posting({ site: 'manual', externalId: 'example', title: 'Example', company: 'Example', jobUrl: 'https://example.invalid/' }));
  for (const force of [false, true]) {
    const result = await call(`/api/postings/${id}/score`, { method: 'POST', body: { force } });
    assert.equal(result.status, 200);
    assert.equal(result.body.score.summary, 'Example');
  }
  assert.deepEqual(requests, ['gemini-4-carbon', 'gemini-4-carbon']);
  const spend = app.repo.usageSpend();
  assert.equal(spend.month.calls, 2);
  assert.deepEqual([spend.keys[0].id, spend.keys[0].monthUsd], [account.id, 0.0084]);
});

test('assistant and helper settings accept API and local services and refuse unqualified foreign helper IDs', async t => {
  const { app, call } = await start();
  t.after(() => app.close());
  const save = body => call('/api/assistant/settings', { method: 'PATCH', body });
  for (const [engine, id] of [['gemini-api', 'gemini-helium'], ['gemini-cli', 'gemini-helium'], ['compatible-api', 'example/model'], ['codex-cli', 'gpt-6.1-terra'], ['openai-api', 'gpt-6.2-sol']]) {
    assert.equal((await save({ engine })).status, 200);
    assert.equal((await save({ models: { [engine]: id } })).status, 200);
    assert.equal((await save({ helper: engine + '|' + id })).status, 200);
    const current = app.assistant.settings();
    assert.deepEqual([current.engine, current.models[engine], current.helper], [engine, id, engine + '|' + id]);
    assert.equal((await save({ engine: 'claude-cli', helper: 'claude-haiku-5-5' })).status, 200);
    assert.equal((await save({ helper: id })).status, 400);
  }
  for (const engine of ['claude-cli', 'anthropic-api']) {
    assert.equal((await save({ models: { [engine]: 'example/model' } })).status, 400);
  }
  const { engine, helper } = app.assistant.settings();
  assert.deepEqual([engine, helper], ['claude-cli', 'claude-haiku-5-5']);
});

test('checking Codex sign-in leaves both choices alone and the assistant can switch independently', async t => {
  const { app, call } = await start({ providers: {
    'claude-cli': { id: 'claude-cli', status: () => ({ available: true }) },
    'codex-cli': { id: 'codex-cli', status: () => ({ available: false, signedOut: true, detail: 'Example' }) },
  } });
  t.after(() => app.close());
  const result = await call('/api/scoring/status?provider=codex-cli');
  assert.deepEqual(result.body, { available: false, signedOut: true, reason: 'signed-out', detail: 'Example' });
  assert.equal((await call('/api/scoring/status')).body.provider, 'claude-cli');
  assert.equal((await call('/api/scoring/status?provider=example')).status, 400);
  assert.equal(app.assistant.settings().engine, 'claude-cli');
  assert.equal((await call('/api/assistant/settings', { method: 'PATCH', body: { engine: 'codex-cli' } })).status, 200);
  assert.equal((await call('/api/scoring/status')).body.provider, 'claude-cli');
});

test('several API keys can be kept; one per service is in use, and a key comes back only when asked to be shown', async () => {
  let asked = null;
  const createClient = options => { asked = options.apiKey; return { beta: { messages: { create: async () => ({ stop_reason: 'end_turn', content: [{ type: 'text', text: '{"score":70,"verdict":"good","summary":"ok","strengths":[],"gaps":[],"missing_keywords":[]}' }] }) } } }; };
  const { app, call, boot, url } = await start();
  const previous = [process.env.ANTHROPIC_API_KEY, process.env.OPENAI_API_KEY];
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    assert.deepEqual(boot.settings.apiKeys, []);
    assert.equal((await call('/api/keys', { method: 'POST', body: { service: 'example', key: 'k' } })).status, 400);
    assert.equal((await call('/api/keys', { method: 'POST', body: { service: 'anthropic', key: '  ' } })).status, 400);
    assert.equal((await call('/api/keys', { method: 'POST', body: { service: 'anthropic', key: 'sk-ant with space' } })).status, 400);
    const first = await call('/api/keys', { method: 'POST', body: { service: 'anthropic', name: 'Personal', key: 'sk-ant-api03-personal-AAAA1111' } });
    assert.equal(first.status, 201);
    assert.deepEqual(first.body.keys.map(({ id, ...rest }) => rest), [{ service: 'anthropic', name: 'Personal', active: true, hint: 'sk-ant-…1111' }]);
    const second = await call('/api/keys', { method: 'POST', body: { service: 'anthropic', name: 'School', key: 'sk-ant-api03-school-BBBB2222' } });
    const other = await call('/api/keys', { method: 'POST', body: { service: 'openai', key: 'sk-proj-openai-CCCC3333' } });
    assert.deepEqual(other.body.keys.map(item => [item.service, item.name, item.active]), [['anthropic', 'Personal', true], ['anthropic', 'School', false], ['openai', '', true]]);
    const [personal, school, openai] = other.body.keys;

    // No list carries a key: not the routes' replies, the settings or the start-up data.
    const everything = JSON.stringify([first.body, second.body, other.body, (await call('/api/bootstrap')).body, (await call('/api/settings', { method: 'PATCH', body: { schedule: { time: '08:00' } } })).body]);
    for (const secret of ['AAAA1111', 'BBBB2222', 'CCCC3333']) assert.ok(!everything.includes(`-${secret}`), `${secret} stays in Dayjob`);
    assert.deepEqual((await call('/api/bootstrap')).body.settings.ai.hasApiKey, true);
    // Shown on request, with the app's token; Claude (MCP) is refused, and so is a request without the token.
    assert.deepEqual((await call(`/api/keys/${school.id}/reveal`, { method: 'POST' })).body, { key: 'sk-ant-api03-school-BBBB2222' });
    assert.equal((await call(`/api/keys/${school.id}/reveal`, { method: 'POST', headers: { 'x-dayjob-client': 'mcp' } })).status, 403);
    assert.equal((await call('/api/keys', { method: 'POST', body: { service: 'openai', key: 'sk-x' }, headers: { 'x-dayjob-client': 'mcp' } })).status, 403);
    assert.equal((await fetch(`${url}/api/keys/${school.id}/reveal`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 403);
    assert.equal((await fetch(`${url}/api/keys/${school.id}/reveal`)).status, 404, 'there is nothing to GET');
    assert.equal((await call('/api/keys/nope/reveal', { method: 'POST' })).status, 404);

    // The key in use is the one the AI is called with.
    assert.equal(app.repo.getSettings().ai.apiKey, 'sk-ant-api03-personal-AAAA1111');
    assert.equal((await call(`/api/keys/${school.id}`, { method: 'PATCH', body: { active: false } })).status, 400, 'a key gives up "in use" only to another');
    const switched = await call(`/api/keys/${school.id}`, { method: 'PATCH', body: { active: true } });
    assert.deepEqual(switched.body.keys.map(item => item.active), [false, true, true], 'the OpenAI key is untouched');
    assert.equal(app.repo.getSettings().ai.apiKey, 'sk-ant-api03-school-BBBB2222');
    const { createApiProvider } = await import('../server/jobs/scoring/anthropic-api.mjs');
    await createApiProvider({ getSettings: () => app.repo.getSettings(), createClient }).score({ resume: 'r', posting: { title: 'x' } });
    assert.equal(asked, 'sk-ant-api03-school-BBBB2222');

    // A new name or a new key for one entry; the others stay.
    const renamed = await call(`/api/keys/${personal.id}`, { method: 'PATCH', body: { name: 'Mine', key: 'sk-ant-api03-personal-DDDD4444' } });
    assert.deepEqual(renamed.body.keys.map(item => [item.name, item.hint]), [['Mine', 'sk-ant-…4444'], ['School', 'sk-ant-…2222'], ['', 'sk-proj…3333']]);
    assert.equal((await call(`/api/keys/${personal.id}`, { method: 'PATCH', body: {} })).status, 400);
    // Deleting the key in use hands the job to the service's next key.
    const removed = await call(`/api/keys/${school.id}`, { method: 'DELETE' });
    assert.deepEqual(removed.body.keys.map(item => [item.name, item.active]), [['Mine', true], ['', true]]);
    assert.equal(app.repo.getSettings().ai.apiKey, 'sk-ant-api03-personal-DDDD4444');
    assert.equal((await call(`/api/keys/${school.id}`, { method: 'DELETE' })).status, 404);
    await call(`/api/keys/${openai.id}`, { method: 'DELETE' });
    assert.deepEqual([app.repo.getSettings().ai.openaiApiKey, (await call('/api/bootstrap')).body.settings.ai.hasOpenaiApiKey], ['', false]);

    // The older single-key setting still works: it sets, or with null removes, the key in use.
    const legacy = await call('/api/settings', { method: 'PATCH', body: { ai: { openaiApiKey: 'sk-proj-openai-EEEE5555' } } });
    assert.deepEqual(legacy.body.apiKeys.map(item => [item.service, item.active]), [['anthropic', true], ['openai', true]]);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { apiKey: null } } })).body.apiKeys.length, 1);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { apiKeys: [{ id: 'x', service: 'anthropic', key: 'sk-injected', active: true }] } })).status, 400, 'settings cannot write the list');

    for (let index = app.repo.getSettings().apiKeys.length; index < 12; index += 1) assert.equal((await call('/api/keys', { method: 'POST', body: { service: 'openai', key: `sk-proj-filler-${index}` } })).status, 201);
    assert.equal((await call('/api/keys', { method: 'POST', body: { service: 'openai', key: 'sk-proj-one-too-many' } })).status, 409);
  } finally {
    if (previous[0] !== undefined) process.env.ANTHROPIC_API_KEY = previous[0];
    if (previous[1] !== undefined) process.env.OPENAI_API_KEY = previous[1];
    await app.close();
  }
});

test('saving a job scores it only when the user chose to score saved jobs', async () => {
  const scored = [];
  const { app, call } = await start({ providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }),
    score: async ({ posting }) => {
      scored.push(posting.title);
      return { score: 70, verdict: 'good', summary: 'ok', strengths: [], gaps: [], missingKeywords: [], provider: 'claude-cli' };
    } } } });
  const add = title => call('/api/postings', { method: 'POST', body: { title, company: 'Acme', jobUrl: `https://acme.example/jobs/${title.length}` } });
  const settle = () => app.scorer.score('none').catch(() => {});
  try {
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { scoreMode: 'sometimes' } } })).status, 400);
    await call('/api/resumes', { method: 'POST', body: { name: 'cv.txt', mime: 'text/plain', data: Buffer.from(RESUME).toString('base64') } });
    const first = await add('Data Analyst');
    await call(`/api/postings/${first.body.id}`, { method: 'PATCH', body: { status: 'saved' } });
    await settle();
    assert.deepEqual(scored, [], 'the default mode leaves scoring to the daily run');

    const mode = await call('/api/settings', { method: 'PATCH', body: { ai: { scoreMode: 'saved' } } });
    assert.equal(mode.body.ai.scoreMode, 'saved');
    assert.equal((await call('/api/scoring/status')).body.mode, 'saved');
    const second = await add('Data Scientist');
    const savedJob = await call(`/api/postings/${second.body.id}`, { method: 'PATCH', body: { status: 'saved' } });
    assert.ok(savedJob.body.savedScore);
    const afterSave = await call(`/api/postings/${second.body.id}?savedScore=${savedJob.body.savedScore}`);
    assert.equal(afterSave.body.score.score, 70);
    await call('/api/postings', { method: 'POST', body: { title: 'ML Engineer', company: 'Acme', jobUrl: 'https://acme.example/jobs/ml', status: 'saved' } });
    await settle();
    assert.deepEqual(scored, ['Data Scientist', 'ML Engineer'], 'saving, in the app or from the browser, scores the job');
    const again = await call(`/api/postings/${second.body.id}/score`, { method: 'POST', body: {} });
    assert.equal(again.body.score.score, 70);
    assert.equal(scored.length, 2, 'the app waiting for that score does not score it twice');

    await call('/api/settings', { method: 'PATCH', body: { ai: { scoreMode: 'manual' } } });
    const third = await add('Analytics Engineer');
    await call(`/api/postings/${third.body.id}`, { method: 'PATCH', body: { status: 'saved' } });
    await settle();
    assert.equal(scored.length, 2);
  } finally { await app.close(); }
});

test('resumes are read from PDF, Word and text files', async () => {
  const pdf = await extractResumeText({ name: 'cv.pdf', mime: 'application/pdf', data: makePdf(RESUME.replace('—', '-').replace(/\n/g, ' ')) });
  assert.match(pdf.text, /Jane Doe/);
  const docx = await extractResumeText({ name: 'cv.docx', mime: '', data: await makeDocx(RESUME) });
  assert.match(docx.text, /PyTorch/);
  await assert.rejects(extractResumeText({ name: 'cv.png', mime: 'image/png', data: Buffer.from('x') }), error => error.status === 415);
  await assert.rejects(extractResumeText({ name: 'cv.txt', mime: 'text/plain', data: Buffer.from('too short') }), error => error.status === 422);

  const { app, call } = await start();
  try {
    const uploaded = await call('/api/resumes', { method: 'POST', body: { name: 'cv.txt', mime: 'text/plain', data: Buffer.from(RESUME).toString('base64') } });
    assert.equal(uploaded.status, 201);
    assert.equal((await call(`/api/resumes/${uploaded.body.id}`)).body.text.startsWith('Jane Doe'), true);
    assert.equal((await call('/api/resumes', { method: 'POST', body: { name: 'cv.txt', data: '%%%' } })).status, 400);
    for (const name of ['two.txt', 'three.txt']) {
      assert.equal((await call('/api/resumes', { method: 'POST', body: { name, mime: 'text/plain', data: Buffer.from(RESUME).toString('base64') } })).status, 201);
    }
    const fourth = await call('/api/resumes', { method: 'POST', body: { name: 'four.txt', mime: 'text/plain', data: Buffer.from(RESUME).toString('base64') } });
    assert.equal(fourth.status, 409, 'three resumes at most');
    assert.equal((await call(`/api/resumes/${uploaded.body.id}`, { method: 'DELETE' })).body.ok, true);
    assert.equal((await call('/api/resumes')).body.length, 2);
  } finally { await app.close(); }
});

test('jobs, applications and company boards through the API', async () => {
  const { http } = fakeHttp([
    ['boards/acmeai/jobs?content=true', { body: JSON.parse(fixture('greenhouse.json')) }],
    ['boards/nobody/jobs', { status: 404, body: '' }],
  ]);
  const { app, call } = await start({ http });
  try {
    assert.equal((await call('/api/runs', { method: 'POST' })).status, 409, 'nothing to search yet');
    const idle = await call('/api/runs/cancel', { method: 'POST' });
    assert.deepEqual([idle.status, idle.body.stopped, idle.body.run, idle.body.scheduler.stopping], [200, false, null, false], 'nothing to stop');
    assert.equal((await call('/api/companies', { method: 'POST', body: { url: 'https://example.com/careers' } })).status, 400);
    assert.equal((await call('/api/companies', { method: 'POST', body: { url: 'https://job-boards.greenhouse.io/nobody' } })).status, 422);
    const company = await call('/api/companies', { method: 'POST', body: { url: 'https://job-boards.greenhouse.io/acmeai', name: 'Acme AI' } });
    assert.equal(company.status, 201);
    assert.equal(company.body.listed, 2);

    const job = await call('/api/postings', { method: 'POST', body: { title: 'Data Scientist', company: 'Acme', jobUrl: 'https://acme.example/jobs/1', datePosted: '2026-10-20', status: 'saved' } });
    assert.equal(job.status, 201);
    assert.equal(job.body.status, 'saved');
    assert.equal((await call('/api/postings', { method: 'POST', body: { title: 'x', company: 'y', jobUrl: 'file:///etc/passwd' } })).status, 400);
    assert.equal((await call(`/api/postings/${job.body.id}/score`, { method: 'POST' })).status, 409, 'no resume yet');
    await call('/api/resumes', { method: 'POST', body: { name: 'cv.txt', mime: 'text/plain', data: Buffer.from(RESUME).toString('base64') } });
    const scored = await call(`/api/postings/${job.body.id}/score`, { method: 'POST' });
    assert.equal(scored.body.score.score, 70);

    const applied = await call(`/api/postings/${job.body.id}/apply`, { method: 'POST', body: { appliedAt: '2026-10-20T12:00:00Z', note: 'referral' } });
    assert.equal(applied.status, 201);
    assert.equal(applied.body.appliedAt, '2026-10-20T12:00:00.000Z');
    assert.equal((await call(`/api/postings/${job.body.id}/apply`, { method: 'POST' })).status, 409);
    assert.equal((await call(`/api/postings/${job.body.id}`, { method: 'PATCH', body: { status: 'dismissed' } })).status, 409);
    assert.equal((await call(`/api/applications/${applied.body.id}`, { method: 'PATCH', body: { status: 'hired' } })).status, 400);
    const moved = await call(`/api/applications/${applied.body.id}`, { method: 'PATCH', body: { status: 'oa', note: 'HackerRank' } });
    assert.equal(moved.body.events[0].toStatus, 'oa');
    const manual = await call('/api/applications', { method: 'POST', body: { company: 'Initech', title: 'Analyst' } });
    assert.equal(manual.status, 201);
    assert.equal((await call('/api/applications?open=1')).body.length, 2);
    assert.equal((await call('/api/status')).body.stats.applications.oa, 1);
  } finally { await app.close(); }
});

test('monthly goals are validated and saved per month', async () => {
  const { app, call } = await start();
  try {
    assert.equal((await call('/api/goals?month=2026-13')).status, 400);
    const bad = [
      { month: '2026-10', goals: [{ metric: 'applications', target: 10 }, { metric: 'applications', target: 5 }] },
      { month: '2026-10', goals: [{ metric: 'custom', name: '', target: 5 }] },
      { month: '2026-10', goals: [{ metric: 'offers', target: 1 }] },
      { month: '2026-10', goals: [{ metric: 'applications', target: 0 }] },
      { month: 'October', goals: [] },
      { month: '2026-10', goals: Array.from({ length: 9 }, (_, index) => ({ metric: 'custom', name: `g${index}`, target: 1 })) },
    ];
    for (const body of bad) assert.equal((await call('/api/goals', { method: 'PUT', body })).status, 400, JSON.stringify(body));
    const saved = await call('/api/goals', { method: 'PUT', body: { month: '2027-02', goals: [{ metric: 'applications', target: 28 }, { metric: 'custom', name: 'LeetCode', target: 20 }] } });
    assert.equal(saved.status, 200);
    assert.deepEqual(saved.body.goals[0].weeks.map(week => week.target), [7, 7, 7, 7]);
    assert.equal((await call('/api/goals?month=2027-02')).body.goals.length, 2);
    assert.equal((await call('/api/goals/nope/log', { method: 'POST', body: {} })).status, 404);
    assert.equal((await call(`/api/goals/${saved.body.goals[0].id}/log`, { method: 'POST', body: {} })).status, 409, 'applications are counted, not logged');
    assert.equal((await call(`/api/goals/${saved.body.goals[1].id}/log`, { method: 'POST', body: { amount: 0 } })).status, 400);
    const logged = await call(`/api/goals/${saved.body.goals[1].id}/log`, { method: 'POST', body: { amount: 2 } });
    assert.equal(logged.body.goals[1].done, 2, 'a log for a later month lands in that month');
    const home = await call('/api/dashboard');
    assert.equal(home.status, 200);
    assert.equal(home.body.weeks.length, 12);
    assert.deepEqual([(await call('/api/dashboard?weeks=99')).body.weeks.length, (await call('/api/dashboard?weeks=1')).body.weeks.length, (await call('/api/dashboard?weeks=x')).body.weeks.length], [26, 4, 12]);
  } finally { await app.close(); }
});

test('the skills page reads the postings of a resume, read only', async () => {
  const { app, call } = await start();
  try {
    const empty = await call('/api/skills');
    assert.equal(empty.status, 200);
    assert.deepEqual([empty.body.groups[0].id, empty.body.groups[0].size, empty.body.line], ['all', 0, 5]);
    const resume = (await call('/api/resumes', { method: 'POST', body: { name: 'cv.txt', mime: 'text/plain', data: Buffer.from(RESUME).toString('base64') } })).body;
    const text = `${'We turn data into decisions for the whole company and work with product. '.repeat(3)} You will use SQL, Python and Tableau.`;
    await call('/api/postings', { method: 'POST', body: { title: 'Data Scientist', company: 'Acme', jobUrl: 'https://acme.example/jobs/ds', description: text } });
    const report = await call(`/api/skills?resume=${resume.id}&state=all&days=30&minScore=0`);
    assert.equal(report.body.groups[0].id, resume.id);
    assert.equal(report.body.groups[0].skills.find(item => item.id === 'sql').share, 100);
    assert.equal((await call('/api/skills')).body.groups[0].id, resume.id, 'opens on the resume with the most postings');
    assert.equal((await call(`/api/skills?resume=${resume.id},all`)).body.groups.length, 2);
    const listed = await call(`/api/skills/sql/postings?resume=${resume.id}`);
    assert.deepEqual(listed.body.postings.map(item => item.title), ['Data Scientist']);
    assert.equal((await call('/api/skills/%E0%A4%A/postings')).status, 400);
    assert.deepEqual((await call('/api/skills/top')).body.skills.slice(0, 1).map(item => item.share), [100]);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { skills: { line: 4 } } })).status, 400);
    assert.equal((await call('/api/settings', { method: 'PATCH', body: { skills: { hidden: ['sql'], line: 10 } } })).status, 200);
    const after = (await call('/api/skills')).body;
    assert.equal(after.line, 10);
    assert.equal(after.groups[0].skills.find(item => item.id === 'sql'), undefined);
  } finally { await app.close(); }
});

test('a skill whose name holds a slash lists its postings like any other', async () => {
  const { app, call } = await start();
  try {
    const resume = (await call('/api/resumes', { method: 'POST', body: { name: 'cv.txt', mime: 'text/plain', data: Buffer.from(RESUME).toString('base64') } })).body;
    const text = `${'We turn data into decisions for the whole company and work with product. '.repeat(3)} You will run A/B testing, keep CI/CD green and write PL/SQL and C++.`;
    await call('/api/postings', { method: 'POST', body: { title: 'Data Scientist', company: 'Acme', jobUrl: 'https://acme.example/jobs/ds', description: text } });
    const listed = (await call(`/api/skills?resume=${resume.id}`)).body.groups[0].skills.map(item => item.id);
    // The page asks with the id encoded, slash included: /api/skills/a%2Fb-testing/postings.
    for (const id of ['a/b-testing', 'ci/cd', 'pl/sql', 'c++']) {
      assert.ok(listed.includes(id), `${id} is counted`);
      const answer = await call(`/api/skills/${encodeURIComponent(id)}/postings?resume=${resume.id}`);
      assert.equal(answer.status, 200, `${id} answers`);
      assert.deepEqual(answer.body.postings.map(item => item.title), ['Data Scientist'], `${id} lists the posting`);
    }
    assert.deepEqual((await call('/api/skills/no-such/skill/postings')).body.postings, [], 'a skill nobody asks for lists nothing');
  } finally { await app.close(); }
});

test('the MCP bridge exposes Dayjob to Claude', async () => {
  assert.throws(() => localBaseUrl('https://example.com'), /local HTTP origin/);
  const { app, url } = await start();
  const server = createDayjobServer({ baseUrl: `${url}/` });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  try {
    const { tools } = await client.listTools();
    assert.equal(tools.length, 39);
    const analysis = tools.find(tool => tool.name === 'dayjob_save_analysis').inputSchema.properties;
    assert.equal(analysis.blocker.description, SCORE_SCHEMA.properties.blocker.description);
    assert.ok(analysis.parts.properties.education.description.includes(SCORE_SCHEMA.properties.parts.properties.education.description));
    assert.ok(tools.find(tool => tool.name === 'dayjob_list_postings').annotations.readOnlyHint);
    assert.ok(tools.find(tool => tool.name === 'dayjob_find_company_board').annotations.readOnlyHint);
    const goals = await call('dayjob_set_goal', { metric: 'custom', name: 'Coffee chats', target: 8 });
    assert.deepEqual(goals.goals.map(goal => [goal.name, goal.target]), [['Coffee chats', 8]]);
    assert.match((await call('dayjob_set_goal', { metric: 'custom', target: 8 })).error, /Goal name is required/);
    const logged = await call('dayjob_log_goal_progress', { id: goals.goals[0].id });
    assert.equal(logged.goals[0].done, 1);
    assert.equal((await call('dayjob_get_goals')).goals[0].thisWeek.done, 1);
    const added = await call('dayjob_add_posting', { title: 'ML Engineer', company: 'Nimbus', jobUrl: 'https://nimbus.example/jobs/7', description: 'PyTorch, Python, SQL and forecasting models.' });
    assert.match((await call('dayjob_save_analysis', { id: added.id, score: 82, verdict: 'good', summary: 's', strengths: [], gaps: [] })).error, /resume/i);
    await call('dayjob_get_resume').then(result => assert.match(result.error, /No resume/));
    await app.repo.addResume({ name: 'cv', mime: 'text/plain', size: 1, text: RESUME });
    await app.repo.addResume({ name: 'swe', mime: 'text/plain', size: 1, text: 'Software engineer. Java, Kubernetes, distributed systems.' });
    assert.match((await call('dayjob_get_resume')).error, /2 resumes/);
    assert.equal((await call('dayjob_get_resume', { postingId: added.id })).name, 'cv', 'the PyTorch job matches the ML resume');
    assert.equal((await call('dayjob_list_resumes')).length, 2);
    const analysed = await call('dayjob_save_analysis', { id: added.id, score: 82, verdict: 'good', summary: 'Strong ML match', strengths: ['PyTorch'], gaps: ['Visa'] });
    assert.equal(analysed.score.provider, 'claude-mcp');
    const listed = await call('dayjob_list_postings', { minScore: 80 });
    assert.equal(listed.postings[0].score, 82);
    assert.equal(listed.postings[0].description, undefined, 'lists stay compact');
    // A fixed applied date keeps the timeline order independent of today's date.
    const application = await call('dayjob_mark_applied', { id: added.id, appliedAt: '2026-10-20T12:00:00Z' });
    const updated = await call('dayjob_update_application', { id: application.id, status: 'interview', note: 'Invite from recruiter@nimbus.example', statusAt: '2026-10-22T09:00:00-07:00' });
    assert.equal(updated.events[0].source, 'mcp');
    assert.equal(updated.events[0].at, '2026-10-22T16:00:00.000Z');
    assert.match((await call('dayjob_update_application', { id: application.id })).error, /at least one/);
    const status = await call('dayjob_status');
    assert.equal(status.stats.applications.interview, 1);
    const home = await call('dayjob_get_dashboard', { weeks: 6 });
    assert.equal(home.weeks.length, 6);
    assert.deepEqual([home.funnel.applied, home.funnel.interview, home.sources[0].site], [1, 1, 'manual']);
  } finally {
    await client.close();
    await app.close();
  }
});

test('the MCP scoring tool takes a provider, model and effort for one score, and Settings stay as they are', async () => {
  const asked = [];
  const standIn = id => ({ id, status: async () => ({ available: id !== 'codex-cli', detail: id === 'codex-cli' ? 'Codex was not found.' : 'test' }),
    score: async ({ use }) => {
      asked.push([id, use]);
      return { score: 70, verdict: 'good', summary: 'ok', strengths: [], gaps: [], missingKeywords: [], provider: id, model: use?.model || null, effort: use?.effort || null };
    } });
  const { app, url, call: api } = await start({ providers: { 'claude-cli': standIn('claude-cli'), 'anthropic-api': standIn('anthropic-api'), 'codex-cli': standIn('codex-cli'),
    'gemini-cli': standIn('gemini-cli'), 'antigravity-cli': standIn('antigravity-cli'),
    'gemini-api': standIn('gemini-api'), 'compatible-api': standIn('compatible-api') } });
  const server = createDayjobServer({ baseUrl: `${url}/` });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  await server.connect(serverSide);
  const client = new Client({ name: 'test', version: '1.0.0' });
  await client.connect(clientSide);
  const call = async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    return result.isError ? { error: result.content[0].text } : JSON.parse(result.content[0].text);
  };
  try {
    const tool = (await client.listTools()).tools.find(item => item.name === 'dayjob_score_posting');
    assert.deepEqual(Object.keys(tool.inputSchema.properties), ['id', 'force', 'provider', 'model', 'effort']);
    assert.deepEqual(tool.inputSchema.required, ['id'], 'only the posting has to be named');
    assert.deepEqual(tool.inputSchema.properties.provider.enum, ['claude-cli', 'anthropic-api', 'codex-cli', 'openai-api', 'gemini-cli', 'antigravity-cli', 'gemini-api', 'compatible-api']);
    assert.match(tool.inputSchema.properties.provider.description, /gemini-cli/);
    assert.deepEqual(tool.inputSchema.properties.effort.enum, ['minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'none']);
    assert.match(tool.inputSchema.properties.model.description, /claude-opus-5-6, claude-fable-5-2.*gpt-6\.1-sol/s, 'the models Dayjob lists are named');
    assert.match(tool.inputSchema.properties.effort.description, /claude-haiku-4-5 takes none/);
    assert.match(tool.description, /settings stay as they are/i);

    app.repo.addResume({ name: 'cv', mime: 'text/plain', size: 1, text: RESUME });
    const added = await call('dayjob_add_posting', { title: 'ML Engineer', company: 'Nimbus', jobUrl: 'https://nimbus.example/jobs/9', description: 'PyTorch, Python, SQL and forecasting models.' });
    const usual = await call('dayjob_score_posting', { id: added.id });
    assert.deepEqual(asked.pop(), ['claude-cli', undefined], 'with only an id, Settings decide');
    const local = await call('dayjob_score_posting', { id: added.id, force: true, provider: 'gemini-cli' });
    assert.equal(local.score.provider, 'gemini-cli');
    assert.deepEqual(asked.pop(), ['gemini-cli', { model: '', effort: '' }]);
    const subscription = await call('dayjob_score_posting', { id: added.id, force: true, provider: 'antigravity-cli', effort: 'none' });
    assert.equal(subscription.score.provider, 'antigravity-cli');
    assert.deepEqual(asked.pop(), ['antigravity-cli', { model: '', effort: 'none' }]);
    assert.deepEqual([usual.score.provider, usual.score.model, usual.score.effort], ['claude-cli', null, null]);

    const chosen = await call('dayjob_score_posting', { id: added.id, force: true, model: 'claude-fable-5-2', effort: 'xhigh' });
    assert.deepEqual(asked.pop(), ['claude-cli', { model: 'claude-fable-5-2', effort: 'xhigh' }]);
    assert.deepEqual([chosen.score.provider, chosen.score.model, chosen.score.effort], ['claude-cli', 'claude-fable-5-2', 'xhigh'], 'the score says what made it');
    const viaApi = await call('dayjob_score_posting', { id: added.id, force: true, provider: 'anthropic-api', effort: 'low' });
    assert.deepEqual(asked.pop(), ['anthropic-api', { model: '', effort: 'low' }]);
    assert.equal(viaApi.score.provider, 'anthropic-api');
    for (const [provider, model, effort] of [['gemini-api', 'gemini-helium', 'minimal'], ['compatible-api', 'example/model', undefined]]) {
      const reply = await call('dayjob_score_posting', { id: added.id, force: true, provider, model, effort });
      assert.equal(reply.score.provider, provider);
      assert.deepEqual(asked.pop(), [provider, { model, effort: effort || '' }]);
    }
    assert.ok((await call('dayjob_score_posting', { id: added.id, force: true, provider: 'claude-cli', model: 'example/model' })).error);
    assert.ok((await call('dayjob_score_posting', { id: added.id, force: true, provider: 'gemini-api', model: 'gemini-4-carbon', effort: 'xhigh' })).error);

    assert.match((await call('dayjob_score_posting', { id: added.id, force: true, provider: 'codex-cli' })).error, /Codex was not found/);
    assert.match((await call('dayjob_score_posting', { id: added.id, force: true, model: 'claude-opus-4-6', effort: 'xhigh' })).error, /takes these efforts: low, medium, high, max/);
    assert.match((await call('dayjob_score_posting', { id: added.id, force: true, model: 'gpt-6-sol' })).error, /not a model of claude-cli/);
    assert.ok((await call('dayjob_score_posting', { id: added.id, effort: 'extreme' })).error, 'an effort that does not exist never leaves the bridge');
    // The app's own door refuses the same things.
    const refused = await api(`/api/postings/${added.id}/score`, { method: 'POST', body: { force: true, effort: 'extreme' } });
    assert.deepEqual([refused.status, /effort must be one of/.test(refused.body.error)], [400, true]);
    assert.equal(asked.length, 0, 'nothing refused reached a model');

    const { ai } = app.repo.getSettings();
    assert.deepEqual([ai.provider, ai.model, ai.effort], ['claude-cli', '', ''], 'Settings are as they were');
  } finally {
    await client.close();
    await app.close();
  }
});

test('an old settings row reads the low-score default without a migration and the server enforces the range', async t => {
  const { app, call } = await start();
  t.after(() => app.close());
  app.db.prepare("INSERT OR REPLACE INTO settings(key, value) VALUES('app', ?)").run(JSON.stringify({ ai: { parallel: 3 } }));
  const read = async () => (await call('/api/bootstrap')).body.settings;
  const save = lowScore => call('/api/settings', { method: 'PATCH', body: { ai: { lowScore } } });
  const old = await read();
  assert.equal(old.ai.lowScore, 60);
  assert.equal(old.ai.parallel, 3);
  assert.equal(app.db.prepare("SELECT json_type(value, '$.ai.lowScore') AS type FROM settings WHERE key='app'").get().type, null);
  for (const line of [1, 100]) {
    assert.equal((await save(line)).status, 200);
    assert.equal((await read()).ai.lowScore, line);
  }
  for (const invalid of [0, 101, 60.5, '60', null]) assert.equal((await save(invalid)).status, 400);
  const after = await read();
  assert.equal(after.ai.lowScore, 100);
  assert.equal(after.notifications.minScore, 75);
  assert.equal(after.ai.parallel, 3);
});

test('Today counts new matches below the saved line, dismisses across pages and undoes that batch', async t => {
  const { app, call } = await start();
  t.after(() => app.close());
  const { repo } = app;
  const resume = repo.addResume({ name: 'Example.txt', mime: 'text/plain', size: 3, text: 'SQL' });
  function add(key, score) {
    const { id } = repo.upsertPosting(posting({ site: 'manual', externalId: key, title: 'Example ' + key, company: 'Example', jobUrl: 'https://example.invalid/' + key }));
    if (score != null) repo.saveScore(id, resume.id, { score, verdict: 'weak', summary: 'Example', strengths: [], gaps: [], missingKeywords: [], provider: 'manual' });
    return id;
  }
  const below = add('below', 71), otherPage = add('other', 61), equal = add('equal', 72), above = add('above', 73);
  const saved = add('saved', 30), unscored = add('unscored');
  repo.setPostingStatus(saved, 'saved');
  const items = (await call('/api/postings')).body.items.filter(item => item.id !== otherPage);
  assert.equal(lowScoreBatch(items, repo.getSettings().ai.lowScore).ids.length, 0);

  assert.equal((await call('/api/settings', { method: 'PATCH', body: { ai: { lowScore: 72 } } })).status, 200);
  const line = (await call('/api/bootstrap')).body.settings.ai.lowScore;
  const button = lowScoreBatch(items, line);
  assert.deepEqual(button.ids, [below]);
  assert.equal(button.body.below, line);
  const matches = (await call('/api/postings?minScore=' + line)).body.items;
  assert.deepEqual(matches.map(item => item.id).sort(), [equal, above].sort());
  const moved = await call('/api/postings/dismiss-low', { method: 'POST', body: button.body });
  assert.equal(moved.status, 200);
  assert.equal(moved.body.count, 2);
  assert.deepEqual(moved.body.visibleDismissed, [below]);
  const statuses = () => [below, otherPage, equal, above, saved, unscored].map(id => repo.getPosting(id).status);
  assert.deepEqual(statuses(), ['dismissed', 'dismissed', 'new', 'new', 'saved', 'new']);

  const undo = await call('/api/postings/restore', { method: 'POST', body: { batchId: moved.body.batchId, visibleIds: button.ids } });
  assert.equal(undo.body.restoredCount, 2);
  assert.deepEqual(undo.body.visibleRestored, [below]);
  assert.deepEqual(statuses(), ['new', 'new', 'new', 'new', 'saved', 'new']);
});

test('removing low matches moves only new jobs under the line, and can be undone; scoring pauses and resumes', async () => {
  const { app, call } = await start();
  try {
    const resume = app.repo.addResume({ name: 'r.txt', mime: 'text/plain', size: 10, text: RESUME });
    const scores = { a: 45, b: 59, c: 60, d: 30 };
    for (const [key, score] of Object.entries(scores)) {
      app.repo.upsertPosting(posting({ site: 'linkedin', externalId: key, title: `Job ${key}`, company: `Company ${key}`, jobUrl: `https://www.linkedin.com/jobs/view/${key}` }));
      app.repo.saveScore(`li-${key}`, resume.id, { score, verdict: 'weak', summary: 's', strengths: [], gaps: [], missingKeywords: [], provider: 'claude-cli' });
    }
    app.repo.setPostingStatus('li-d', 'saved');
    assert.equal((await call('/api/postings/dismiss-low', { method: 'POST', body: { below: 'sixty' } })).status, 400);
    const removed = await call('/api/postings/dismiss-low', { method: 'POST', body: { below: 60 } });
    assert.deepEqual(removed.body.dismissed.sort(), ['li-a', 'li-b']);
    assert.equal(app.repo.getPosting('li-c').status, 'new', '60 itself stays');
    assert.equal(app.repo.getPosting('li-d').status, 'saved', 'saved jobs stay');
    const restored = await call('/api/postings/restore', { method: 'POST', body: { ids: [...removed.body.dismissed, 'li-d'] } });
    assert.deepEqual(restored.body.restored.sort(), ['li-a', 'li-b']);
    assert.equal(app.repo.getPosting('li-a').status, 'new');

    assert.equal((await call('/api/scoring/pause', { method: 'POST' })).body.paused, true);
    const queued = await call('/api/scores', { method: 'POST', body: { postingIds: ['li-c'] } });
    assert.equal(queued.body.paused, true);
    assert.equal((await call('/api/status')).body.scoring.paused, true);
    assert.equal((await call('/api/scoring/resume', { method: 'POST' })).body.resumed, 1);
    assert.equal((await call('/api/status')).body.scoring.paused, false);
  } finally {
    await app.close();
  }
});

test('the scores API accepts 1000 ids, honors zero and rejects invalid limits and overly long lists', async () => {
  const { app, call } = await start();
  try {
    app.repo.addResume({ name: 'r.txt', mime: 'text/plain', size: 10, text: RESUME });
    const ids = Array.from({ length: 1000 }, (_, i) => `job-${i}`);
    const score = body => call('/api/scores', { method: 'POST', body });
    for (const limit of [-1, 1001, 0.5, null, '1']) assert.equal((await score({ limit })).status, 400);
    for (const postingIds of [[], [''], [...ids, 'extra']]) assert.equal((await score({ postingIds })).status, 400);
    // Pausing exposes the exact list accepted without sending any of it.
    app.scorer.pause();
    assert.equal((await score({ postingIds: ids, limit: 1 })).status, 202);
    assert.deepEqual(app.repo.getMeta('scoringPaused').ids, ids.slice(0, 1));
    assert.equal((await score({ postingIds: ids, limit: 1000 })).status, 202);
    assert.deepEqual(app.repo.getMeta('scoringPaused').ids, ids);
    const more = ids.map(id => `more-${id}`);
    assert.equal((await score({ postingIds: more, limit: 0 })).status, 202);
    assert.deepEqual(app.repo.getMeta('scoringPaused').ids, [...ids, ...more]);
  } finally { await app.close(); }
});

test('GET /api/scoring/usage reports what scoring has used', async () => {
  const { app, call } = await start({ providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }),
    score: async () => ({ score: 70, verdict: 'good', summary: 'ok', strengths: [], gaps: [], missingKeywords: [], provider: 'claude-cli', model: 'claude-opus-5-5',
      usage: { inputTokens: 10, outputTokens: 20, cacheReadTokens: 30, cacheWriteTokens: 40 }, turns: 2, chars: 900 }) } } });
  try {
    const empty = (await call('/api/scoring/usage')).body;
    assert.deepEqual([empty.today.score.calls, empty.month.other.calls, empty.last], [0, 0, null]);
    await call('/api/resumes', { method: 'POST', body: { name: 'cv.txt', mime: 'text/plain', data: Buffer.from(RESUME).toString('base64') } });
    const added = await call('/api/postings', { method: 'POST', body: { title: 'Data Analyst', company: 'Acme', jobUrl: 'https://acme.example/jobs/1' } });
    assert.equal((await call(`/api/postings/${added.body.id}/score`, { method: 'POST', body: {} })).status, 200);
    const usage = (await call('/api/scoring/usage')).body;
    // Claude Code runs on a subscription: its call is priced for reference (10 in, 30 read, 40 written, 20 out at Opus 5.5 prices) and is no money spent.
    assert.deepEqual(usage.today.score, { calls: 1, measured: 1, inputTokens: 80, cachedTokens: 30, outputTokens: 20, costUsd: 0, planUsd: 0.000646, unpriced: 0 });
    assert.deepEqual([usage.last.model, usage.last.inputTokens, usage.last.turns, usage.last.chars], ['claude-opus-5-5', 80, 2, 900]);
    // A score that is already there is reused, so it is not a second call.
    await call(`/api/postings/${added.body.id}/score`, { method: 'POST', body: {} });
    assert.equal((await call('/api/scoring/usage')).body.today.score.calls, 1);
  } finally { await app.close(); }
});
