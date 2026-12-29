import * as Anthropic from '@anthropic-ai/sdk/core/error';
import { anthropicClient, apiDetail, clientOptions, keyInUse, keyProblem, keyProblemText } from '../jobs/scoring/anthropic-key.mjs';
import { modelFor, modelInfo } from '../jobs/scoring/models.mjs';
import { AssistantError } from './prompt.mjs';
import { createToolEngine, tooLong } from './engine-loop.mjs';

const MAX_TOKENS = 16000;
const TOO_LONG = /prompt is too long|too many tokens|context (window|length)|exceeds? the (maximum|model)/i;
// The tool the model asks for a group of tools with.
export const LOADER = 'load_tools';
// What the API says when it will not take tools that load later, or a thinking block that no longer fits.
const NO_DEFERRAL = /defer_loading|tool_reference|deferred/i;
const BAD_THINKING = /thinking|signature/i;

const eager = tool => ({ ...tool, eager_input_streaming: true });
const isThinking = block => block.type === 'thinking' || block.type === 'redacted_thinking';
function loaderTool(hidden) {
  return {
    name: LOADER,
    description: 'Some of your tools are not loaded yet, so that a conversation which does not need them stays short. They exist: a tool your instructions name and you do not see '
      + 'is in one of these groups. Load a group before you need one of its tools, and before telling the user you cannot do something it covers; then use the tools as usual. '
      + `One call loads a group for the rest of the conversation. Groups: ${[...hidden].map(([group, item]) => `${group}: ${item.about}`).join('. ')}.`,
    input_schema: { type: 'object', properties: { group: { type: 'string', enum: [...hidden.keys()] } }, required: ['group'], additionalProperties: false },
  };
}
// The tools as a conversation is given them from its first request to its last. groups: { name: { about, tools } },
// the tools that can wait until the model asks for them (it sees their group in the loader's description, not their
// definitions: the API keeps a tool marked defer_loading out of the prompt until a result names it). preload: the
// groups this conversation plainly needs from the start.
function arrange(tools, groups, preload) {
  const hidden = new Map();
  for (const [group, item] of Object.entries(groups || {})) {
    const names = item.tools.filter(name => tools.some(tool => tool.name === name));
    if (names.length && !preload.includes(group)) hidden.set(group, { about: item.about, names });
  }
  if (!hidden.size) return { list: tools.map(eager), hidden: null };
  const later = new Set([...hidden.values()].flatMap(item => item.names));
  return { list: [...tools.map(tool => (later.has(tool.name) ? { ...eager(tool), defer_loading: true } : eager(tool))), eager(loaderTool(hidden))], hidden };
}

// How much a model reads at once. Every Claude model in Dayjob's list takes a million tokens but Claude Haiku 4.5;
// a typed-in model Dayjob does not know is taken for the smaller size.
export const contextWindow = model => (modelInfo('anthropic-api', model) && !/haiku-4-5/.test(model) ? 1_000_000 : 200_000);
// The size (in tokens) at which a conversation is compacted. Claude Code's numbers for a 200,000-token window:
// the window less the room kept for a reply and a margin, which comes to 167,000. A long conversation costs its
// whole length again with every request, so the larger windows are not filled up either. A model that really
// stops at 200,000 is compacted earlier, with room for one more round of tool results and the summary request.
export const compactLine = model => Math.min(167_000, contextWindow(model) - 93_000);

// 申请账单 (bill.mjs): how many tokens a tool's results came to, from the API's free token count, with the key saved
// in Dayjob and the same client as the engine. Only asked after a reply is over, with a short timeout and no retries;
// the bill estimates whatever this does not answer.
export function createTokenCounter({ getSettings, createClient = anthropicClient, timeoutMs = 8000 }) {
  return {
    ready: () => Boolean(getSettings().ai?.apiKey),
    async count({ model, text, signal }) {
      const client = await createClient(clientOptions(keyInUse(getSettings().ai), { maxRetries: 0, timeout: timeoutMs }));
      const counted = await client.messages.countTokens({ model: modelFor('anthropic-api', model), messages: [{ role: 'user', content: String(text) }] }, { signal });
      return counted.input_tokens;
    },
  };
}

export function createApiEngine({ getSettings, createClient = anthropicClient, maxRounds = 80, compactAt = compactLine, clock = Date.now }) {
  const key = () => keyInUse(getSettings().ai);
  // Set once the API has refused tools that load later: from then on every conversation gets all of them at once.
  let plainTools = false;

  // Without its thinking blocks from `from` on, a conversation is valid again after a change to what came before them.
  function unthink(session, from = 0) {
    session.messages.forEach((message, index) => {
      if (index < from || message.role !== 'assistant' || !Array.isArray(message.content) || !message.content.some(isThinking)) return;
      const rest = message.content.filter(block => !isThinking(block));
      message.content = rest.length ? rest : [{ type: 'text', text: '(no text)' }];
    });
  }
  // Every tool at once, after the API refused tools that load later. The loader stays in the list when the model
  // has used it, and what it answered becomes plain words.
  function loadAll(session, tools) {
    plainTools = true;
    const used = session.messages.some(message => message.role === 'assistant' && Array.isArray(message.content) && message.content.some(block => block.type === 'tool_use' && block.name === LOADER));
    session.tools = [...tools.map(eager), ...(used ? [eager(loaderTool(session.hidden))] : [])];
    session.hidden = null;
    for (const message of session.messages) {
      if (message.role !== 'user' || !Array.isArray(message.content)) continue;
      message.content = message.content.map(block => (block.type === 'tool_result' && Array.isArray(block.content) && block.content.some(item => item.type === 'tool_reference')
        ? { ...block, content: 'These tools are loaded.' } : block));
    }
    unthink(session);
  }

  return createToolEngine({
    maxRounds, compactAt, clock,
    id: 'anthropic-api',
    async status() {
      return key().apiKey ? { available: true, detail: 'Claude API' } : { available: false, detail: 'Add an Anthropic API key under Settings → AI → Accounts & spending.' };
    },
    async prepare({ system, model: wanted, tools, groups = null, preload = [], signal }) {
      const using = key();
      if (!using.apiKey) throw new AssistantError('no-key', 'Add an Anthropic API key under Settings → AI → Accounts & spending.');
      const model = modelFor('anthropic-api', wanted);
      // Every current Claude model thinks adaptively; the oldest ones in the list take no thinking setting at all.
      const adaptive = modelInfo('anthropic-api', model)?.efforts.length !== 0;
      const client = await createClient(clientOptions(using, { maxRetries: 2, timeout: 10 * 60 * 1000 }));
      let mended = false;
      return {
        model, afterCut: unthink,
        start() {
          const { list, hidden } = arrange(tools, !plainTools && modelInfo('anthropic-api', model) ? groups : null, preload);
          return { tools: list, hidden };
        },
        local(session, call, results) {
          if (call.name !== LOADER) return null;
          const group = session.hidden?.get(call.input?.group);
          // Loaded already means the conversation as it stands names the group's tools (a summary, or a message
          // that was taken back, takes that with it, and then the group is given again).
          const named = block => block.type === 'tool_result' && Array.isArray(block.content) && block.content.some(item => item.type === 'tool_reference' && item.tool_name === group.names[0]);
          const fresh = group && !results.some(named) && !session.messages.some(message => message.role === 'user' && Array.isArray(message.content) && message.content.some(named));
          return fresh ? { type: 'tool_result', tool_use_id: call.id, content: group.names.map(name => ({ type: 'tool_reference', tool_name: name })) }
            : { type: 'tool_result', tool_use_id: call.id, content: group || !session.hidden ? 'These tools are loaded.' : `There is no such group. Groups: ${[...session.hidden.keys()].join(', ')}.`,
              ...(group || !session.hidden ? {} : { is_error: true }) };
        },
        async request(session, messages, onText, onDiscard) {
          for (let tries = 0; ; tries++) {
            signal?.throwIfAborted();
            const stream = client.messages.stream({
              model,
              max_tokens: MAX_TOKENS,
              cache_control: { type: 'ephemeral' },
              system,
              tools: session.tools,
              ...(adaptive ? { thinking: { type: 'adaptive' } } : {}),
              messages,
            }, { signal });
            if (onText) stream.on('text', onText);
            let message;
            try { message = await stream.finalMessage(); } catch (error) {
              if (signal?.aborted) throw error;
              if (!onText && !(error instanceof Anthropic.APIError)) return null;
              if (error instanceof Anthropic.APIError) {
                const said = apiDetail(error);
                if (!onText || mended || error.status !== 400 || TOO_LONG.test(said)) throw error;
                if (session.hidden && NO_DEFERRAL.test(said)) loadAll(session, tools);
                else if (BAD_THINKING.test(said) && session.messages.some(item => item.role === 'assistant' && item.content.some(isThinking))) unthink(session);
                else throw error;
                mended = true;
                tries--;
              } else if (tries >= 2) throw error;
              onDiscard();
              continue;
            }
            const { content, stop_reason: stop, usage } = message;
            return { model: message.model, message: { role: 'assistant', content }, calls: content.filter(block => block.type === 'tool_use'),
              text: content.filter(block => block.type === 'text').map(block => block.text).join('\n'),
              pause: stop === 'pause_turn', cut: stop === 'max_tokens', keepPartial: true, refusal: stop === 'refusal' && 'Claude declined this request.',
              usage: { inputTokens: usage?.input_tokens || 0, outputTokens: usage?.output_tokens || 0,
                cacheReadTokens: usage?.cache_read_input_tokens || 0, cacheWriteTokens: usage?.cache_creation_input_tokens || 0 } };
          }
        },
        failure(error) {
          if (error instanceof Anthropic.APIError && error.status === 400 && TOO_LONG.test(apiDetail(error))) return tooLong();
          if (keyProblem(error)) return new AssistantError(keyProblem(error), keyProblemText(keyProblem(error)));
          if (error instanceof Anthropic.RateLimitError) return new AssistantError('rate-limit', 'The Claude API is rate limiting requests. Try again in a moment.');
          if (error instanceof Anthropic.APIConnectionError) return new AssistantError('offline', 'Could not reach the Claude API. Check the network connection.');
          // Whitelist useful diagnostics without echoing service responses.
          if (error instanceof Anthropic.APIError && error.status === 400 && apiDetail(error) === 'messages: too long') return new AssistantError('api', 'Claude API error 400: messages: too long');
          if (error instanceof Anthropic.APIError && /credit balance/i.test(apiDetail(error))) return new AssistantError('api', 'The Claude API credit balance is too low.');
          if (error instanceof Anthropic.APIError && /defer_loading/i.test(apiDetail(error))) return new AssistantError('api', 'The Claude API refused defer_loading.');
          if (error instanceof SyntaxError) return new SyntaxError('Invalid tool input.');
          if (error instanceof Anthropic.APIError) return new AssistantError('api', `Claude API error ${error.status}.`);
          return error;
        },
      };
    },
  });
}
