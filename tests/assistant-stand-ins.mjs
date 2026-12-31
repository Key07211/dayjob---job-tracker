import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createApiEngine } from '../server/assistant/engine-api.mjs';

// Stand-ins for the assistant tests of 停止 and 追加消息. No model is called: the Claude API engine runs against a
// stand-in client, Claude Code is a stand-in engine that calls its tools the way MCP does, and the Dayjob browser is
// a stand-in too.

export const PAGE = { url: 'https://jobs.example.com/apply/42', title: 'Apply · Data Analyst' };
export const QUICK = 1000;
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
// Resolves when the signal is aborted, never otherwise.
export const aborted = signal => new Promise(resolve => { if (signal?.aborted) resolve(); else signal?.addEventListener('abort', () => resolve(), { once: true }); });
export const forever = () => new Promise(() => {});

// A stand-in for the SDK client. respond(body, { signal, text, index }) gives the message a request answers with (its
// content; stop_reason follows from it); text(piece) streams words first. Like the SDK, a request ends with an error
// as soon as its signal is aborted.
export function fakeClaude(respond) {
  const requests = [];
  const createClient = () => ({ messages: { stream(body, { signal } = {}) {
    requests.push(structuredClone(body));
    const listeners = [];
    const index = requests.length;
    let streamed = false;
    const write = piece => { streamed = true; listeners.forEach(listener => listener(piece)); };
    // Text the answer did not stream itself is streamed when it comes, as the API does.
    const answered = (async () => {
      await delay(0);
      const message = await respond(body, { signal, index, text: write });
      if (!streamed && !signal?.aborted) for (const block of message.content) if (block.type === 'text') write(block.text);
      return message;
    })();
    const stopped = aborted(signal).then(() => { throw Object.assign(new Error('Request was aborted.'), { name: 'APIUserAbortError' }); });
    return {
      on(event, listener) { if (event === 'text') listeners.push(listener); return this; },
      async finalMessage() {
        const message = await Promise.race([answered, stopped]);
        return { id: `msg_${index}`, model: 'claude-opus-5-5', usage: { input_tokens: 10, output_tokens: 5 },
          stop_reason: message.content.some(block => block.type === 'tool_use') ? 'tool_use' : 'end_turn', ...message };
      },
    };
  } } });
  return { requests, createClient };
}
export const say = text => ({ content: [{ type: 'text', text }] });
export const use = (id, name, input = {}) => ({ content: [{ type: 'tool_use', id, name, input }] });
// Every tool_use in a request's messages has its tool_result in the message after it.
export function wellFormed(body) {
  body.messages.forEach((message, index) => {
    if (message.role !== 'assistant' || !Array.isArray(message.content)) return;
    const asked = message.content.filter(block => block.type === 'tool_use').map(block => block.id);
    if (!asked.length) return;
    const next = body.messages[index + 1];
    const answered = Array.isArray(next?.content) ? next.content.filter(block => block.type === 'tool_result').map(block => block.tool_use_id) : [];
    assert.deepEqual(answered.sort(), asked.sort(), `every tool_use of message ${index} has its tool_result`);
  });
}

// A stand-in for the Dayjob browser: answers[action](input, context) or a plain value; `calls` keeps each action with
// whether the reply had been stopped when it was asked.
export function fakeBrowser(answers = {}) {
  const calls = [];
  return { calls,
    async run(action, input, context) {
      calls.push({ action, input, at: Date.now(), stopped: Boolean(context?.signal?.aborted), context });
      const answer = answers[action];
      const value = typeof answer === 'function' ? await answer(input, context) : answer;
      return { ...(value || {}), page: { ...PAGE } };
    },
    endRun() {}, view: () => null };
}

// Claude Code, as far as stopping goes: its process makes the tool calls over MCP (they are not part of the reply's
// own promise), and a stop ends the process and the reply at once. "tool:<name> <json>" makes such a call and then
// waits for the stop; "wait" just waits; anything else is answered. It takes no message midway (no inbox): what
// the user writes meanwhile is sent to it after the reply. The helper that reads mail (mailSystem) waits for the stop.
export function cliLike({ servers = [], mailSystem = null } = {}) {
  const engine = {
    id: 'claude-cli', calls: [], texts: [],
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async servers() { return servers; },
    async send({ text, system, callTool, onRound, onThinking, onText, signal }) {
      if (mailSystem && system === mailSystem) { await aborted(signal); throw signal.reason || new Error('Stopped.'); }
      engine.texts.push(text);
      const said = text.split(/<\/earlier_conversation>|<\/dayjob_note>/).at(-1).trim();
      onRound();
      onThinking();
      const wanted = /^tool:(\w+)\s*(\{.*\})?$/s.exec(said);
      if (wanted) {
        onText('Working.');
        const started = Date.now();
        const call = callTool(wanted[1], JSON.parse(wanted[2] || '{}'));
        engine.calls.push({ call, started, settled: call.then(outcome => ({ outcome, at: Date.now() })) });
      }
      if (wanted || said === 'wait') {
        await aborted(signal);
        throw signal.reason || new Error('Stopped.');
      }
      onText(`Echo: ${said}`);
      return { usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, model: 'claude-opus-5-5', rounds: 1 };
    },
  };
  return engine;
}

export async function start({ respond = () => say('Hello.'), browser = fakeBrowser(), engine = 'anthropic-api', cli = cliLike(), claudeAuth, dataDir = ':memory:', settings = {}, extraEngines = {}, log = () => {} } = {}) {
  const claude = fakeClaude(respond);
  const app = await createApp({ dataDir, startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), notify: () => {}, log,
    detectJobspy: async () => ({ available: false }), claudeAuth,
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('No scoring in these tests.'); } } },
    assistantEngines: { 'claude-cli': cli, 'anthropic-api': createApiEngine({ getSettings: () => ({ ai: { apiKey: 'example' } }), createClient: claude.createClient }), ...extraEngines },
    ...(browser ? { browser } : {}) });
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const headers = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const call = async (pathname, { method = 'GET', body } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: method === 'GET' ? {} : headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  if (settings !== null) await call('/api/assistant/settings', { method: 'PATCH', body: { engine, helper: 'off', ...settings } });
  // A stream that is read as it comes: events fill in while it runs; ended resolves with them when it is over.
  const listen = (pathname, body) => {
    const events = [];
    let status = 0;
    const ended = (async () => {
      const response = await fetch(`${url}${pathname}`, { method: 'POST', headers, body: JSON.stringify(body ?? {}) });
      status = response.status;
      if (!response.ok) return { status, events, body: await response.json().catch(() => null) };
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of response.body) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline;
        while ((newline = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, newline).trim();
          buffer = buffer.slice(newline + 1);
          if (line) events.push({ ...JSON.parse(line), heardAt: Date.now() });
        }
      }
      return { status, events };
    })();
    return { events, ended, status: () => status };
  };
  const open = (text, conversationId) => listen('/api/assistant/chat', { text, conversationId });
  const until = async (check, what = 'it', ms = 3000) => {
    const end = Date.now() + ms;
    while (!(await check())) {
      if (Date.now() > end) assert.fail(`${what} did not happen`);
      await delay(10);
    }
  };
  const idOf = async chat => { await until(() => chat.events.some(event => event.type === 'start'), 'the reply starting'); return chat.events.find(event => event.type === 'start').conversation.id; };
  const stop = id => call(`/api/assistant/conversations/${id}/stop`, { method: 'POST' });
  // 追加消息: a message written while the assistant works.
  const tell = (id, text) => call(`/api/assistant/conversations/${id}/say`, { method: 'POST', body: { text } });
  const add = key => app.repo.upsertPosting(posting({ site: 'linkedin', externalId: key, title: `Data Analyst ${key}`, company: `Company ${key}`,
    jobUrl: `https://www.linkedin.com/jobs/view/${key}`, description: 'Analyse product data with SQL and Python.' }));
  return { app, url, call, listen, open, until, idOf, stop, tell, add, claude, browser, cli };
}
// How long after `from` the reply's end was heard.
export const endedIn = (events, from) => events.find(event => event.type === 'end').heardAt - from;

