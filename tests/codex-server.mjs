import { createInterface } from 'node:readline';

// Commands from the test driver use IPC. The engine sees only the stdio protocol.
const threads = new Map();
const turns = new Map();
const gmail = 'connector_2128aebfecb84f64a069897515042a44';
const outlook = 'connector_4aaab2856305417b993eca9a216aaf6e';
const flag = name => process.argv.includes(name);
if (flag('no-subcommand')) {
  process.stderr.write("error: unrecognized subcommand 'app-server'\n", () => process.exit(2));
}
let owner = 'first';
function catalogue(cursor) {
  const tool = (name, connector_id, readOnlyHint = true) => ({ name, _meta: { connector_id }, annotations: { readOnlyHint } });
  const tools = [
    tool('other.search_emails', 'another-connector'),
    tool('other.read_email', gmail, false),
    tool('other.read_email_thread', gmail, 'true'),
    tool('gmail.custom_search_emails', gmail),
    { ...tool('gmail.send_message', gmail), title: 'search_emails' },
    tool('gmail.search_messages', gmail),
    tool('mail_graph.search_messages', outlook),
    tool('mail_graph.messages.fetch_message', outlook),
    { name: 'missing.search_emails', _meta: { connector_id: gmail } },
    { name: 'alias.search_emails', _meta: { connectorId: gmail }, annotations: { readOnlyHint: true } },
  ];
  if (!flag('empty')) {
    if (!flag('read-only')) tools.push(tool('gmail.search_emails', gmail));
    tools.push(tool('gmail.read_email', gmail), tool('gmail.read_email_thread', gmail));
  }
  const more = flag('extra') && !cursor;
  const page = cursor ? [tool('gmail.delete_message', gmail), tool('gmail.read_email_thread', gmail)]
    : more ? tools.filter(item => item.name !== 'gmail.read_email_thread') : tools;
  return { data: [{ name: 'codex_apps', tools: Object.fromEntries(page.map((item, i) => ['key-' + i, item])) }],
    nextCursor: more ? 'other' : null };
}
const send = event => process.stdout.write(JSON.stringify(event) + '\n');
let serial = 0;
async function mcp(threadId, method, params) {
  const { url, http_headers } = threads.get(threadId).config.mcp_servers.dayjob_app;
  const response = await fetch(url, { method: 'POST',
    headers: { ...http_headers, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++serial, method, params }) });
  return { status: response.status, ...await response.json() };
}
const responses = new Map();
// The driver's channel and stdout keep no order between them: go on once the driver has the message.
const heard = new Map();
const tell = message => new Promise(resolve => { const told = ++serial; heard.set(told, resolve); process.send({ ...message, told }); });
createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, params, result, error } = JSON.parse(line);
  const ok = result => send({ id, result });
  if (!method) return responses.get(id)?.({ result, error });
  const { threadId, expectedTurnId: turnId } = params || {};
  switch (method) {
    case 'initialize': return ok({ userAgent: 'fixture' });
    case 'initialized': break;
    case 'model/list': return flag('no-models') ? send({ id, error: { code: -32000 } })
      : ok({ data: [{ model: 'astra', isDefault: true, defaultReasoningEffort: 'low' }, { model: 'luna', isDefault: false, defaultReasoningEffort: 'medium' }] });
    case 'account/read': return ok({ userId: flag('no-user-id') ? null : owner, account: { type: 'chatgpt' } });
    case 'app/installed': {
      if (flag('switch-owner') && params.forceRefresh) owner = 'second';
      const apps = [];
      if (flag('gmail') || flag('needs-auth')) apps.push({ id: gmail, runtimeName: 'Inbox', enabled: true, callable: flag('gmail') });
      if (flag('outlook')) apps.push({ id: outlook, runtimeName: 'Microsoft Outlook', enabled: true, callable: true });
      return ok({ apps });
    }
    case 'app/read':
      return ok({ apps: [{ id: gmail, installUrl: 'https://chatgpt.com/apps/fixture' },
        { id: outlook, installUrl: 'https://chatgpt.com.invalid/apps/redirect' }] });
    case 'mcpServerStatus/list':
      if (flag('no-catalogue') || (params.cursor && flag('second-page-error'))) return send({ id, error: { code: -32000 } });
      return ok(catalogue(params.cursor));
    case 'thread/start': {
      if (process.argv.includes('old')) return send({ id, error: { code: -32601 } });
      if (flag('unknown-option')) return send({ id, error: { message: 'unknown option' } });
      if (flag('no-thread')) return ok({});
      if (flag('timeout')) return;
      if (flag('exit')) return process.exit(1);
      if (flag('signed-out')) return send({ id, error: { data: { codexErrorInfo: 'unauthorized' } } });
      if (flag('limit')) return send({ id, error: { data: { codexErrorInfo: 'usageLimitExceeded' } } });
      if (flag('broken-mcp')) return send({ id, error: { message: 'MCP connection failed: outdated private-token' } });
      const key = 'thread-' + ++serial;
      threads.set(key, params);
      if (params.config.mcp_servers.dayjob_app?.url?.startsWith('http:')) {
        const response = await mcp(key, 'tools/list', {});
        await tell({ list: response, threadId: key });
        if (response.status !== 200) return send({ id, error: { message: 'MCP unavailable' } });
      }
      return ok({ thread: { id: key }, model: params.model || 'default' });
    }
    case 'turn/start': {
      const turn = { id: 'turn-' + ++serial };
      turns.set(threadId, turn.id);
      ok({ turn });
      process.send({ start: true, threadId, turnId: turn.id });
      break;
    }
    case 'turn/steer': {
      if (process.argv.includes('last')) {
        const end = { method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } };
        return process.stdout.write(JSON.stringify({ id, result: { turnId } }) + '\n' + JSON.stringify(end) + '\n');
      }
      if (process.argv.includes('late')) {
        send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, status: 'completed' } } });
        return send({ id, error: { message: 'Turn ended' } });
      }
      if (!process.argv.includes('echo')) ok({ turnId });
      if (!process.argv.includes('ack')) send({ method: 'item/completed', params: { threadId, turnId,
        item: { type: 'userMessage', id: 'item', clientId: params.clientUserMessageId, content: params.input } } });
      if (process.argv.includes('echo')) ok({});
      break;
    }
    case 'turn/interrupt':
      ok({});
      return send({ method: 'turn/completed', params: { threadId, turn: { id: params.turnId, status: 'interrupted' } } });
    case 'thread/unsubscribe': return ok({ status: 'unsubscribed' });
    default: return send({ id, error: { code: -32601 } });
  }
});

process.on('message', async ({ threadId, actions, told }) => {
  if (told) return heard.get(told)?.();
  const turnId = turns.get(threadId);
  const emit = (method, params) => send({ method, params: { threadId, turnId, ...params } });
  const item = (type, fields = {}, phase = 'completed') => emit('item/' + phase, { item: { type, id: 'item-' + serial, ...fields } });
  for (const action of actions) {
    ++serial;
    if (action === 'exit') return process.exit(7);
    if (action === 'wait') return;
    if (typeof action === 'string') item('agentMessage', { text: action });
    else if (action.tool) {
      const call = { tool: action.tool, server: 'dayjob_app' };
      item('mcpToolCall', call, 'started');
      const response = await mcp(threadId, 'tools/call', { name: action.tool, arguments: action.input || {} });
      await tell({ tool: action.tool, threadId, response });
      item('mcpToolCall', { ...call, status: response.result?.isError ? 'failed' : 'completed', result: response.result });
    } else if (action.request) {
      const id = ++serial;
      const answer = new Promise(resolve => responses.set(id, resolve));
      send({ id, method: action.request, params: { threadId, turnId } });
      await tell({ answer: await answer });
    } else if (action.usage) {
      emit('thread/tokenUsage/updated', { tokenUsage: { last: action.usage, total: { totalTokens: 99999, inputTokens: 99999 } } });
    } else if (action.fail) {
      return emit('turn/completed', { turn: { id: turnId, status: 'failed', error: { codexErrorInfo: action.fail, message: 'private-error' } } });
    } else emit(action.method, action.params);
  }
  emit('turn/completed', { turn: { id: turnId, status: 'completed' } });
});
