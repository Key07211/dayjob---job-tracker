import { AssistantError } from './prompt.mjs';

const broken = () => new AssistantError('api', 'The model did not finish its reply. Try again.');
const interrupted = () => Object.assign(broken(), { retryable: true });

// SSE over fetch. A UTF-8 character, line, or event may span network chunks.
async function* events(body) {
  const decoder = new TextDecoder();
  let pending = '';
  let data = [];
  for await (const bytes of body) {
    pending += decoder.decode(bytes, { stream: true });
    const lines = pending.split(/\r?\n/);
    pending = lines.pop();
    for (const line of lines) {
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      if (!line && data.length) {
        const value = data.join('\n');
        if (value === '[DONE]') return;
        yield JSON.parse(value);
        data = [];
      }
    }
  }
  pending += decoder.decode();
  if (pending.startsWith('data:')) data.push(pending.slice(5).trimStart());
  if (data.length && data[0] !== '[DONE]') yield JSON.parse(data.join('\n'));
}

// Merge extensions in place on their original part, including empty-text
// deltas. Only streamed text and function name/argument fragments concatenate.
function merge(previous, delta) {
  const result = { ...previous };
  for (const [name, value] of Object.entries(delta)) {
    const nested = value && typeof value === 'object' && !Array.isArray(value);
    Object.defineProperty(result, name, { enumerable: true, configurable: true, writable: true,
      value: nested ? merge(Object.hasOwn(result, name) ? result[name] : {}, value) : value });
  }
  return result;
}

function chatDelta(state, delta) {
  const { content, tool_calls: calls, ...rest } = delta;
  const message = merge(state, rest);
  if (content !== undefined && (content !== null || message.content === undefined)) {
    message.content = typeof content === 'string' ? (state.content || '') + content : content;
  }
  for (const [i, fragment] of (calls || []).entries()) {
    const { index = i, function: fn, ...fields } = fragment;
    if (!Number.isSafeInteger(index) || index < 0 || index > 1000) throw broken();
    const list = message.tool_calls ||= [];
    const before = list[index] || {};
    const next = merge(before, fields);
    if (fn) {
      next.function = merge(before.function, fn);
      for (const key of ['name', 'arguments']) {
        if (typeof fn[key] === 'string') next.function[key] = (before.function?.[key] || '') + fn[key];
      }
    }
    list[index] = next;
  }
  return message;
}

async function readChat(body, write, failure) {
  let message = {};
  let finish;
  let usage;
  for await (const chunk of events(body)) {
    if (chunk.error) throw failure(chunk.error);
    usage = chunk.usage || usage;
    const choice = chunk.choices?.[0];
    if (!choice) continue; // Usage may follow finish_reason.
    if (choice.message) message = choice.message;
    if (choice.delta) {
      message = chatDelta(message, choice.delta);
      if (typeof choice.delta.content === 'string') write(choice.delta.content);
    }
    if (choice.finish_reason) finish = choice.finish_reason;
  }
  if (!finish) throw interrupted();
  if (!Object.hasOwn(message, 'role')) message.role = 'assistant';
  return { choices: [{ message, finish_reason: finish }], usage };
}

async function readResponses(body, write, failure) {
  const items = [];
  for await (const event of events(body)) {
    const index = event.output_index ?? 0;
    switch (event.type) {
      case 'response.output_item.added':
      case 'response.output_item.done':
        items[index] = event.item;
        break;
      case 'response.function_call_arguments.delta':
        if (items[index]) items[index].arguments = (items[index].arguments || '') + event.delta;
        break;
      case 'response.function_call_arguments.done':
        if (items[index]) items[index].arguments = event.arguments;
        break;
      case 'response.output_text.delta':
        write(event.delta);
        break;
      case 'response.completed':
      case 'response.incomplete':
        return { ...event.response, status: event.type.slice(9), output: event.response?.output ?? items };
      case 'response.failed':
      case 'error':
        throw failure(event.response?.error || event.error || event);
    }
  }
  throw interrupted();
}

// No tool is dispatched on provisional data. On failure rewind the pane.
// Prefer the final output over accumulated deltas (which can be partial).
export async function modelReply(response, { responses, onText, onDiscard, failure, functions }) {
  let provisional = '';
  function write(delta) {
    if (!delta || !onText) return;
    provisional += delta;
    onText(delta);
  }
  try {
    const stream = response.headers?.get('content-type')?.includes('text/event-stream');
    let data;
    try {
      data = stream ? await (responses ? readResponses : readChat)(response.body, write, failure) : await response.json();
    } catch (error) {
      // Fetch can also fail while consuming the body. A complete but
      // malformed JSON document is a protocol error, not a disconnect.
      if (error instanceof AssistantError || error instanceof SyntaxError) throw error;
      throw interrupted();
    }
    if (data.error || data.status === 'failed') throw failure(data.error);
    let output, calls, text, cut, refused;
    if (responses) {
      if (data.status && !['incomplete', 'completed'].includes(data.status)) throw broken();
      output = data.output;
      cut = data.status === 'incomplete';
      const parts = output.filter(item => item.type === 'message').flatMap(item => item.content || []);
      refused = parts.some(part => part.type === 'refusal');
      text = parts.filter(part => part.type === 'output_text').map(part => part.text).join('');
      calls = output.filter(item => item.type === 'function_call').map(item => functions.call(item.call_id, item));
    } else {
      const { message, finish_reason: finish } = data.choices[0];
      if (!['stop', 'tool_calls', 'length', 'content_filter'].includes(finish)) throw broken();
      output = [message];
      cut = finish === 'length';
      refused = message.refusal || finish === 'content_filter';
      text = message.content || '';
      calls = (message.tool_calls || []).map(item => functions.call(item.id, item.function));
    }
    if (typeof text !== 'string' || (!text && !calls.length && !cut && !refused) ||
        calls.some(call => typeof call.id !== 'string' || !call.id) || new Set(calls.map(call => call.id)).size !== calls.length) throw broken();
    const final = cut || refused ? '' : text;
    if (provisional && provisional !== final) { onDiscard(); provisional = ''; }
    if (!provisional) write(final);
    return { message: { role: 'assistant', output }, calls, text, cut, refusal: refused && 'The model declined this request.', data };
  } catch (error) {
    if (provisional) onDiscard();
    throw error instanceof AssistantError ? error : broken();
  }
}
