import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { randomBytes } from 'node:crypto';
import { execFile, spawn as nodeSpawn } from 'node:child_process';
import { location as cliLocation } from '../cli-updates.mjs';
import { createCliLookup, executable, needsShell, runOnce, stopProcess, usageLimitMessage } from '../jobs/scoring/cli-process.mjs';
import { openAiUsage } from '../jobs/scoring/usage.mjs';
import { environment } from './agent-common.mjs';
import { CODEX_MAILBOXES } from './check.mjs';
import { findCodex } from './engine-agent.mjs';
import { MCP_SERVER_NAME } from './mcp-http.mjs';
import { AssistantError } from './prompt.mjs';

const service = 'codex-cli';
export const CODEX_PROBE = 'codex-probe';
const version = JSON.parse(fs.readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version;
const compactAt = 90000;
const update = 'Update Codex CLI to use the assistant.';
const failure = (code, message, reason = code) => Object.assign(new AssistantError(code, message), { service, reason });
const exited = () => failure('cli-exit', 'Codex stopped unexpectedly. Your progress was kept.');
const quiet = () => failure('quiet', 'Codex stopped responding.');
const old = () => failure('old-cli', update, 'update');
const unsupported = /\b(?:unknown|unrecognized|unexpected) (?:feature|option|argument)\b|\b(?:unknown|unrecognized|no such) (?:sub)?command\W+app-server\b/i;

// Only the category crosses the protocol boundary. Errors can quote inputs and headers.
function problem(error, method) {
  const info = error?.codexErrorInfo ?? error?.data?.codexErrorInfo;
  const status = typeof info === 'object' && info && Object.values(info)[0]?.httpStatusCode;
  const message = error?.message || '';
  if (info === 'unauthorized' || status === 401 || /not (logged|signed) in|sign in to|401 unauthorized|authentication expired/i.test(message))
    return failure('signed-out', 'Sign in to Codex with ChatGPT before using the assistant.');
  if (/LimitExceeded$|^sessionBudgetExceeded$/.test(info) || status === 429 || /usage limit|rate limit/i.test(message))
    return failure('rate-limit', usageLimitMessage('Codex'));
  if (info === 'contextWindowExceeded' || /context window|context length|input too long/i.test(message))
    return failure('context-full', 'This conversation grew too long for Codex. Send the message again to continue from a summary.');
  if (error?.code === -32601 || unsupported.test(message)) return old();
  if (method !== 'initialize' && method !== 'thread/start' && /update codex|outdated|too old/i.test(message)) return old();
  // The kind of error is one of a fixed set of names: it says what happened without repeating a word of it.
  const kind = typeof info === 'string' ? info : info && Object.keys(info)[0];
  const named = /^[a-z]{1,40}$/i.test(kind || '') ? ` (${kind}${Number.isInteger(status) ? ` ${status}` : ''})` : '';
  return failure('agent-cli', `Codex could not complete the request${named}. Check its installation and sign-in.`);
}

function refuse(method) {
  switch (method) {
    case 'item/commandExecution/requestApproval':
    case 'item/fileChange/requestApproval': return { decision: 'decline' };
    case 'item/permissions/requestApproval': return { permissions: {}, scope: 'turn' };
    case 'item/tool/requestUserInput': return { answers: {} };
    case 'mcpServer/elicitation/request': return { action: 'decline', content: null, _meta: null };
    default: return null;
  }
}

// One pipe for all threads. Request ids belong to this process, turn events to one thread.
function connect(child, notify, disconnect, timeoutMs) {
  let next = 0;
  let closed = false;
  const requests = new Map();
  const write = value => child.stdin.write(JSON.stringify(value) + '\n');
  function request(method, params) {
    if (closed) return Promise.reject(exited());
    const id = ++next;
    const { promise, resolve, reject } = Promise.withResolvers();
    const timer = setTimeout(() => { requests.delete(id); reject(quiet()); }, timeoutMs);
    requests.set(id, { resolve, reject, timer, method });
    write({ id, method, params });
    return promise;
  }
  const done = Promise.withResolvers();
  function end() {
    if (closed) return;
    closed = true;
    const error = startup && unsupported.test(startup) ? old() : exited();
    for (const call of requests.values()) { clearTimeout(call.timer); call.reject(error); }
    requests.clear();
    disconnect(error);
  }
  // A CLI without the subcommand reports it on stderr before it can speak the protocol.
  let startup = '';
  child.stderr.on('data', chunk => { if (startup !== null) startup = (startup + chunk).slice(-2048); });
  child.stdin.on('error', end);
  child.on('error', end);
  child.on('close', () => { end(); done.resolve(); });
  function receive(line) {
    if (closed) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    const { id, method, params, result, error } = event;
    if (id == null) return notify(method, params);
    if (method) {
      const refusal = refuse(method);
      return write(refusal ? { id, result: refusal } : { id, error: { code: -32601, message: 'Request declined.' } });
    }
    const call = requests.get(id);
    if (!call) return;
    requests.delete(id);
    clearTimeout(call.timer);
    if (error) call.reject(problem(error, call.method));
    else call.resolve(result);
  }
  // Let a response (especially a steer acknowledgement) settle before the next
  // notification, even when both lines came in the same stdout chunk.
  async function listen() {
    for await (const line of createInterface({ input: child.stdout })) receive(line);
  }
  listen().catch(end);
  const ready = request('initialize', { clientInfo: { name: 'dayjob', title: 'Dayjob', version },
    capabilities: { experimentalApi: true, requestAttestation: false } }).then(() => {
    startup = null;
    write({ method: 'initialized' });
  });
  return { request, ready, end, closed: done.promise };
}

function threadConfig(names, url, token, mail) {
  const servers = Object.fromEntries(names.map(name => [name, { enabled: false }]));
  if (!mail) servers[MCP_SERVER_NAME] = { url, http_headers: { Authorization: `Bearer ${token}` },
    default_tools_approval_mode: 'approve', required: true, tool_timeout_sec: 4000 };
  const apps = mail && { _default: { enabled: false }, [mail.id]: {
    enabled: true, default_tools_enabled: false, destructive_enabled: false, default_tools_approval_mode: 'approve',
    tools: Object.fromEntries(mail.tools.map(name => [name, { enabled: true }])),
  } };
  const namespaces = mail
    ? [...new Set(mail.tools.map(name => `mcp__codex_apps__${name.split('.')[0]}`))]
    : [`mcp__${MCP_SERVER_NAME}`];
  return {
    model_provider: 'openai', web_search: 'disabled', developer_instructions: '', notify: [], project_doc_max_bytes: 0,
    model_auto_compact_token_limit: compactAt, agents: { enabled: false }, include_environment_context: false,
    include_permissions_instructions: false, skills: { include_instructions: false }, mcp_servers: servers,
    ...(mail ? { apps } : {}),
    features: { shell_tool: false, view_image: false, hooks: false, plugins: false, apps: Boolean(mail), browser_use: false,
      computer_use: false, image_generation: false, multi_agent: false, shell_snapshot: false, goals: false,
      code_mode: { direct_only_tool_namespaces: namespaces } },
  };
}

// The catalogue contains every app's tools, even for a restricted thread.
// An explicit tool entry overrides destructive_enabled, so qualify each raw name before enabling it.
async function mailCatalogue(server, mailbox) {
  const searches = [], reads = [];
  let cursor;
  do {
    const page = await server.request('mcpServerStatus/list', { serverName: 'codex_apps', detail: 'toolsAndAuthOnly', cursor });
    for (const entry of page.data) {
      if (entry.name !== 'codex_apps') continue;
      for (const tool of Object.values(entry.tools)) {
        if (tool._meta?.connector_id !== mailbox.id || tool.annotations?.readOnlyHint !== true) continue;
        const part = tool.name.split('.').at(-1);
        if (part === mailbox.search) searches.push(tool.name);
        else if (mailbox.reads.includes(part)) reads.push(tool.name);
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  const tools = [...searches, ...reads];
  return tools.length ? { id: mailbox.id, account: mailbox.account, tools, searches, reads } : null;
}

const input = text => [{ type: 'text', text, text_elements: [] }];
function hear(turn, id) {
  if (turn.writes.delete(id)) turn.onHeard?.(id);
}
function deliver(session) {
  const turn = session?.turn;
  if (!turn?.id || !turn.inbox) return;
  for (const { id, text } of turn.inbox.take()) {
    turn.writes.set(id, text);
    session.server.request('turn/steer', { threadId: session.threadId, expectedTurnId: turn.id, clientUserMessageId: id, input: input(text) })
      .then(reply => { if (session.turn === turn && reply.turnId === turn.id) hear(turn, id); },
        () => {}); // A turn that ended first leaves the message in the parent's inbox.
  }
}

function step(session, turn, last) {
  if (!last) return;
  session.tokens = last.totalTokens;
  // After a compaction Codex only says how long the conversation is now: that was no request.
  if (!last.inputTokens && !last.outputTokens) return;
  const usage = openAiUsage({ input_tokens: last.inputTokens, output_tokens: last.outputTokens,
    input_tokens_details: { cached_tokens: last.cachedInputTokens, cache_write_tokens: last.cacheWriteInputTokens } });
  if (!usage) return;
  turn.rounds++;
  for (const [key, count] of Object.entries(usage)) turn.usage[key] = (turn.usage[key] || 0) + count;
  turn.onStep?.({ kind: 'reply', model: session.model, usage });
}

function handle(session, method, params, log) {
  const turn = session?.turn;
  const turnId = params?.turnId || params?.turn?.id;
  if (!turn || (turn.id && turnId && turnId !== turn.id)) return;
  turn.watch();
  if (method === 'error' && !params.willRetry) return turn.reject(problem(params.error));
  if (method === 'turn/completed') {
    if (params.turn.status !== 'completed') return turn.reject(problem(params.turn.error));
    return turn.resolve({ model: session.model, rounds: turn.rounds, usage: turn.rounds ? turn.usage : null,
      context: session.tokens ? { tokens: session.tokens, limit: compactAt } : null });
  }
  if (method === 'thread/tokenUsage/updated') return step(session, turn, params.tokenUsage?.last);
  if (method === 'item/agentMessage/delta') {
    turn.streamed.add(params.itemId);
    return turn.onText?.(params.delta);
  }
  if (method !== 'item/started' && method !== 'item/completed') return;
  const item = params.item;
  const done = method === 'item/completed';
  switch (item.type) {
    case 'agentMessage':
      if (done && !turn.streamed.has(item.id) && item.text) turn.onText?.(item.text);
      break;
    case 'reasoning':
      if (!done) turn.onThinking?.();
      break;
    case 'userMessage': {
      if (!done) break;
      const text = item.content?.map(part => part.text).join('\n');
      hear(turn, item.clientId || [...turn.writes].find(([, words]) => words === text)?.[0]);
      break;
    }
    case 'mcpToolCall':
      if (session.mail) {
        if (item.server !== 'codex_apps' || !session.mail.tools.includes(item.tool)) {
          return turn.interrupt(failure('mail-failed', 'The mailbox reader requested an unexpected tool.'), turnId);
        }
        if (done) turn.onOutside?.(item.tool, item.status === 'completed' && !item.error);
      }
      // Dayjob tools already ran in the HTTP handler.
      if (done) turn.onRound?.();
      break;
    case 'contextCompaction':
      if (done) turn.onCompact?.({ trigger: 'auto', summary: '', before: turn.before ?? null, after: null });
      else { turn.before = session.tokens; turn.onCompacting?.('auto'); }
      break;
    default: log(`[dayjob] Codex item: ${item.type}`);
  }
}

export function createCodexEngine({ getSettings, mcpUrl, cliUpdates, run = execFile, spawn = nodeSpawn, stop = stopProcess,
  env = process.env, fsImpl = fs, platform = process.platform, clock = Date.now, tmpdir = os.tmpdir,
  idleMs = 600000, quietMs = 240000, timeoutMs = 30000, log = console.warn }) {
  const sessions = new Map();
  const threads = new Map();
  const catalogues = new Map();
  let current, checked, idle;
  let active = 0;

  function start({ command, key }) {
    const cwd = fs.mkdtempSync(path.join(tmpdir(), 'dayjob-codex-'));
    const options = { cwd, env: environment(env), windowsHide: true, shell: needsShell(command) };
    let child;
    try { child = spawn(executable(command), ['app-server'], options); }
    catch { fs.rmdirSync(cwd); throw exited(); }
    const server = connect(child, (method, params) => {
      const session = threads.get(params?.threadId);
      try { handle(session, method, params, log); }
      catch (error) { session?.turn?.reject(error); }
    }, error => {
      if (current === server) current = null;
      for (const [id, session] of sessions) if (session.server === server) {
        sessions.delete(id);
        threads.delete(session.threadId);
        session.turn?.reject(error);
      }
    }, timeoutMs);
    server.closed.then(() => { try { fs.rmdirSync(cwd); } catch { /* already gone or still in use */ } });
    let cached;
    function names() {
      if (!cached || clock() - cached.at >= 30000) {
        const list = () => runOnce(command, ['mcp', 'list', '--json'], (cmd, args, opts, cb) => run(cmd, args, { ...opts, ...options }, cb));
        // Without the list they could not be switched off, and the user's other tools would reach the conversation.
        const result = list().then(first => (first.ok ? first : list())).then(({ ok, stdout, stderr }) => {
          try { if (ok) return JSON.parse(stdout).map(item => item.name).filter(Boolean); } catch { /* said below */ }
          throw unsupported.test(stderr || '') ? old()
            : failure('agent-cli', 'Codex could not read its own settings. Run "codex mcp list" in a terminal to see why.');
        });
        cached = { at: clock(), result };
        result.catch(() => { if (cached?.result === result) cached = null; });
      }
      return cached.result;
    }
    let catalogue;
    // The user's Codex may be set to a high effort or the fast tier for their own work. Here the model's own default
    // counts, and without a chosen model Codex's default one. No list: Codex decides.
    async function pick(wanted) {
      const list = await (catalogue ||= server.request('model/list', { includeHidden: true }).then(reply => reply.data, () => { catalogue = null; return []; }));
      const found = list?.find(item => (wanted ? item.model === wanted : item.isDefault));
      return { model: wanted || found?.model, effort: found?.defaultReasoningEffort };
    }
    return Object.assign(server, { child, cwd, key, names, pick });
  }

  function shutdown(server = current) {
    if (!server) return;
    clearTimeout(idle);
    server.end();
    server.child.stdin.end();
    stop(server.child);
    return server.closed;
  }
  async function using(found, work) {
    clearTimeout(idle);
    if (!active && current && current.key !== found.key) shutdown();
    active++;
    try {
      const server = current ||= start(found);
      await server.ready;
      return await work(server);
    } catch (error) {
      // A process that no longer answers is not kept for the next message, unless another conversation still uses it.
      if (error.code === 'quiet' && active === 1) shutdown();
      throw error;
    } finally {
      if (!--active && current) {
        idle = setTimeout(shutdown, idleMs);
        idle.unref();
      }
    }
  }
  function close(id) {
    const session = sessions.get(id);
    if (!session) return;
    sessions.delete(id);
    threads.delete(session.threadId);
    session.turn?.interrupt();
    if (session.threadId) session.server.request('thread/unsubscribe', { threadId: session.threadId }).catch(() => {});
  }
  async function open(server, { id, system, model, signal, mail }) {
    const token = mail ? null : randomBytes(24).toString('hex');
    const [names, use] = await Promise.all([server.names(), server.pick(model)]);
    const config = { ...threadConfig(names, mail ? null : mcpUrl(), token, mail), ...(use.effort ? { model_reasoning_effort: use.effort } : {}) };
    signal?.throwIfAborted();
    // MCP initializes during thread/start, before the thread id is known.
    const session = { server, token, holds: 0, mail };
    sessions.set(id, session);
    try {
      const result = await server.request('thread/start', { ...(use.model ? { model: use.model } : {}), serviceTier: null, cwd: server.cwd,
        approvalPolicy: 'never', sandbox: 'read-only', ephemeral: true, baseInstructions: system, config });
      if (!result?.thread?.id) throw old();
      session.threadId = result.thread.id;
      session.model = result.model || use.model || null;
      threads.set(session.threadId, session);
      return session;
    } catch (error) { close(id); throw error; }
  }

  async function probe(found) {
    try {
      await using(found, async server => {
        await open(server, { id: CODEX_PROBE, system: '' });
        close(CODEX_PROBE);
      });
      return true;
    } catch (error) {
      if (!active) shutdown();
      if (error.code === 'old-cli') return false;
      // A rejected lookup is retried. Only a definitive answer belongs to this binary.
      if (checked?.key === found.key) checked = null;
      throw error;
    }
  }
  const lookup = createCliLookup(async (configured, signal) => {
    const found = await findCodex(configured, { env, fsImpl, platform,
      run: (cmd, args, opts, cb) => run(cmd, args, { ...opts, env: environment(env), signal }, cb) });
    if (!found.available) return found;
    const file = cliLocation(found.command, platform === 'win32' ? path.win32 : path.posix, env, fsImpl) || found.command;
    let stamp;
    try { stamp = fsImpl.statSync(file, { throwIfNoEntry: false })?.mtimeMs; } catch { /* some aliases hide the target */ }
    found.key = JSON.stringify([file, found.version, stamp]);
    if (checked?.key !== found.key) checked = { key: found.key, result: during(() => probe(found)) };
    if (!await checked.result) return { available: false, command: found.command, reason: 'update', update: true, detail: update };
    return found;
  }, { exists: fsImpl.existsSync, platform, clock });
  cliUpdates?.onRefresh(service, () => { checked = null; catalogues.clear(); lookup.reset(); });
  // The updater already tracks send(). A capability or mailbox check also uses the executable.
  const during = work => cliUpdates?.during ? cliUpdates.during(service, work) : work();
  async function info(refresh, signal) {
    try { return await lookup.get(getSettings().ai.codexCommand || '', { refresh, signal }); }
    catch (error) {
      signal?.throwIfAborted();
      const reason = ['signed-out', 'rate-limit'].includes(error.code) ? error.code : 'unavailable';
      return { available: false, service, reason, ...(reason === 'signed-out' ? { signedOut: true } : {}),
        detail: error instanceof AssistantError ? error.message : 'Codex is temporarily unavailable.' };
    }
  }

  async function readerTools(server, mailbox) {
    const owner = await server.request('account/read', { refreshToken: false }).catch(() => null);
    // If the CLI omitted the user id, read the tools without sharing them across accounts.
    if (!owner?.userId) return mailCatalogue(server, mailbox).catch(() => null);
    const key = JSON.stringify([server.key, owner.userId, owner.account?.workspaceName, mailbox.id]);
    if (!catalogues.has(key)) {
      // Share the lookup across simultaneous applications. A failed lookup can be retried.
      const pending = mailCatalogue(server, mailbox).catch(() => null);
      catalogues.set(key, pending);
      pending.then(mail => { if (!mail && catalogues.get(key) === pending) catalogues.delete(key); });
    }
    return catalogues.get(key);
  }

  function ask(session, options) {
    const { server, threadId } = session;
    const { signal, text } = options;
    const pending = Promise.withResolvers();
    const interrupt = turnId => server.request('turn/interrupt', { threadId, turnId }).catch(() => {});
    function interruptTurn(error, turnId = turn.id) {
      if (turnId) interrupt(turnId);
      turn.reject(error || failure('agent-cli', 'Codex was stopped.'));
    }
    const abort = () => interruptTurn(signal.reason);
    const finish = settle => value => {
      if (session.turn !== turn) return;
      session.turn = null;
      clearTimeout(turn.timer);
      signal?.removeEventListener('abort', abort);
      settle(value);
    };
    const turn = session.turn = { ...options, id: null, streamed: new Set(), writes: new Map(), rounds: 0, usage: {},
      resolve: finish(pending.resolve), reject: finish(pending.reject), interrupt: interruptTurn,
      watch() {
        clearTimeout(turn.timer);
        if (!session.holds) turn.timer = setTimeout(() => interruptTurn(quiet()), quietMs);
      } };
    signal?.addEventListener('abort', abort, { once: true });
    turn.watch();
    turn.onRound?.();
    turn.onThinking?.();
    server.request('turn/start', { threadId, input: input(text) }).then(reply => {
      turn.id = reply.turn.id;
      if (signal?.aborted) interrupt(turn.id);
      else if (session.turn === turn) deliver(session);
    }).catch(turn.reject);
    return pending.promise;
  }

  return {
    id: service,
    // Codex reports what a request used once the tools it asked for have run.
    stepAfterTools: true,
    async status(refresh = false) {
      const { command, key, version, ...state } = await info(refresh);
      return state;
    },
    async apps({ includeLinks = false, fresh = false, signal } = {}) {
      const found = await info(fresh, signal);
      if (!found.available) return null;
      return during(() => using(found, async server => {
        const { apps } = await server.request('app/installed', { forceRefresh: fresh });
        const installed = new Map(apps.map(app => [app.id, app]));
        const mailbox = CODEX_MAILBOXES.find(box => installed.get(box.id)?.callable);
        const metadata = includeLinks && await server.request('app/read', { appIds: CODEX_MAILBOXES.map(box => box.id) }).catch(() => null);
        const links = metadata?.apps;
        if (!mailbox) {
          const present = CODEX_MAILBOXES.some(box => installed.has(box.id));
          return { state: present ? 'needs-auth' : 'missing', links };
        }
        const mail = await readerTools(server, mailbox);
        return { state: mail ? 'connected' : 'failed', mail, links };
      }));
    },
    live: id => sessions.has(id),
    conversationFor(token) {
      for (const [id, session] of sessions) if (session.token && session.token === token) return id;
      return null;
    },
    nudge: id => deliver(sessions.get(id)),
    hold(id, on) {
      const session = sessions.get(id);
      if (!session) return;
      // Counted even when the turn has ended meanwhile, so that the next one is watched again.
      session.holds = Math.max(0, session.holds + (on ? 1 : -1));
      session.turn?.watch();
    },
    close,
    async closeIdle() {
      if (active || !current) return;
      let timer;
      try {
        await Promise.race([shutdown(), new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error('Codex did not close. Try again.')), 5000);
        })]);
      } finally { clearTimeout(timer); }
    },
    closeAll() { shutdown(); },
    async send(options) {
      const { id, signal } = options;
      const found = await info(false, signal);
      if (!found.available) throw found.update ? old() : failure(found.signedOut ? 'signed-out' : 'no-cli', found.detail, found.reason);
      try {
        return await using(found, async server => {
          const session = sessions.get(id) || await open(server, options);
          signal?.throwIfAborted();
          return ask(session, options);
        });
      } catch (error) {
        close(id);
        if (error.code === 'signed-out') lookup.markUnavailable(found, { reason: error.reason, signedOut: true, detail: error.message });
        if (error.code === 'old-cli') lookup.markUnavailable(found, { reason: 'update', update: true, detail: update });
        throw error;
      }
    },
  };
}
