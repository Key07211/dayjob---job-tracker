import { createInterface } from 'node:readline';

// Commands from the test driver use IPC. The engine sees only the stdio protocol.
const threads = new Map();
const turns = new Map();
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
createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, params, result, error } = JSON.parse(line);
  const ok = result => send({ id, result });
  if (!method) return responses.get(id)?.({ result, error });
  const { threadId, expectedTurnId: turnId } = params || {};
  switch (method) {
    case 'initialize': return ok({ userAgent: 'fixture' });
    case 'initialized': break;
    case 'thread/start': {
      if (process.argv.includes('old')) return send({ id, error: { code: -32601 } });
      const key = 'thread-' + ++serial;
      threads.set(key, params);
      if (params.config.mcp_servers.dayjob_app?.url?.startsWith('http:')) {
        const response = await mcp(key, 'tools/list', {});
        process.send({ list: response, threadId: key });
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

process.on('message', async ({ threadId, actions }) => {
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
      process.send({ tool: action.tool, threadId, response });
      item('mcpToolCall', { ...call, status: response.result?.isError ? 'failed' : 'completed', result: response.result });
    } else if (action.request) {
      const id = ++serial;
      const answer = new Promise(resolve => responses.set(id, resolve));
      send({ id, method: action.request, params: { threadId, turnId } });
      process.send({ answer: await answer });
    } else if (action.usage) {
      emit('thread/tokenUsage/updated', { tokenUsage: { last: action.usage, total: { totalTokens: 99999, inputTokens: 99999 } } });
    } else if (action.fail) {
      return emit('turn/completed', { turn: { id: turnId, status: 'failed', error: { codexErrorInfo: action.fail, message: 'private-error' } } });
    } else emit(action.method, action.params);
  }
  emit('turn/completed', { turn: { id: turnId, status: 'completed' } });
});
