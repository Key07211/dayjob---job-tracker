import { setTimeout as pause } from 'node:timers/promises';
import { checkModelAndCredit } from '../jobs/scoring/api-error.mjs';
import { compatibleBase } from '../jobs/scoring/base-url.mjs';
import { chatError, errorDetail, GEMINI_BASE } from '../jobs/scoring/chat-api.mjs';
import { ENDPOINT } from '../jobs/scoring/openai-api.mjs';
import { COMPATIBLE_CONTEXT, modelFor, modelInfo, validModelId } from '../jobs/scoring/models.mjs';
import { openAiUsage } from '../jobs/scoring/usage.mjs';
import { AssistantError, estimateTokens, SMALL_SYSTEM_PROMPT, SYSTEM_PROMPT } from './prompt.mjs';
import { createToolEngine, tooLong } from './engine-loop.mjs';
import { functionTools } from './function-tools.mjs';
import { modelReply } from './model-stream.mjs';
import { toolSupport } from './tool-support.mjs';

const LABELS = { 'openai-api': 'OpenAI API', 'gemini-api': 'Gemini API', 'compatible-api': 'Other models' };
const LARGE_GEMINI = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const small = { window: 32000, input: 28000, output: 4000, compact: 18000, images: false };

// Reserve one ordinary page reading (text and element descriptions) and
// one reply. On small windows keep at least 10k for the conversation.
const PAGE_TOKENS = 10_000;
export function limits(id, model, contextSize = COMPATIBLE_CONTEXT.default, promptTokens = 0) {
  if (id === 'compatible-api') {
    const window = contextSize || COMPATIBLE_CONTEXT.default;
    const output = window < COMPATIBLE_CONTEXT.full ? 4000 : 16000;
    const input = window - output;
    const compact = Math.min(167_000, Math.max(input - PAGE_TOKENS, promptTokens + 10_000));
    return { window, input, output, compact, images: false };
  }
  const known = modelInfo(id, model);
  if (id === 'openai-api' && /^gpt-6[.-]/.test(model)) {
    return { window: 1050000, input: 922000, output: 128000, compact: 167000, images: true };
  }
  if (id === 'gemini-api' && known) {
    const input = LARGE_GEMINI.includes(known.id) ? 1048576 : 1000000;
    return { window: input, input, output: 65536, compact: 167000, images: true };
  }
  // Typed-in IDs outside the catalog keep a conservative limit.
  return { ...small, images: id === 'openai-api' && Boolean(known) };
}

function resultText(block, text) {
  if (!block.is_error || /^\s*\{\s*"error"\s*:/.test(text)) return text;
  return JSON.stringify({ error: text });
}

// The only assistant content replayed is the original wire output. User
// blocks contain results first and any inbox messages after the last result.
function history(messages, responses, images) {
  return messages.flatMap(message => {
    if (message.role === 'assistant') return message.output;
    if (typeof message.content === 'string') return [message];
    const results = [], follow = [];
    for (const block of message.content) {
      if (block.type === 'text') { follow.push({ role: 'user', content: block.text }); continue; }
      const { tool_use_id: id, content } = block;
      let output;
      if (Array.isArray(content)) {
        const [{ text: words }, { source }] = content;
        const text = resultText(block, words);
        const url = `data:${source.media_type};base64,${source.data}`;
        if (!images) output = text + '\nThe picture is unavailable for this model. Use the page reading instead.';
        else if (responses) output = [{ type: 'input_text', text }, { type: 'input_image', image_url: url, detail: 'auto' }];
        else {
          // Chat tool results are text. Put pictures in a user message after
          // ALL parallel results, without splitting signed function calls.
          output = text;
          follow.push({ role: 'user', content: [{ type: 'text', text: `Picture for ${id}` }, { type: 'image_url', image_url: { url } }] });
        }
      } else output = resultText(block, content);
      results.push(responses ? { type: 'function_call_output', call_id: id, output }
        : { role: 'tool', tool_call_id: id, content: output });
    }
    return [...results, ...follow];
  });
}

function apiFailure(status, detail, label, model) {
  const reason = typeof detail === 'string' ? detail : detail?.message;
  const code = [detail?.code, detail?.type, reason].some(value => typeof value === 'string' && /\binsufficient_quota\b/i.test(value))
    ? 'insufficient_quota' : detail?.code || detail?.type;
  try { checkModelAndCredit(status, code, label, model); }
  catch (error) { return new AssistantError('api', error.message); }
  if (status === 413 || /context[_ ](?:length|window)|too many tokens|too long|exceeds? (?:the )?(?:maximum|model)|input token count/i
    .test([code, reason].join(' '))) return tooLong();
  const retryable = status === 429 || (status >= 500 && status < 600);
  if (code === 'rate_limit_exceeded') status = 429;
  const key = status === 401 || status === 403;
  const message = key && label === 'OpenAI API' ? 'The OpenAI API key was rejected.' : chatError(status || 500, label);
  const error = new AssistantError(key ? 'bad-key' : status === 429 ? 'rate-limit' : 'api', message);
  if (retryable) error.retryable = true;
  if (status === 400 || status === 422) error.mendable = true;
  return error;
}

// A declaration/streaming rejection can be corrected once per option.
// Only inspect field names here; the service's text stays out of errors.
function mend(session, id, status, detail, shown, declarations) {
  const fields = JSON.stringify(detail);
  if (id === 'openai-api') {
    if (status !== 400 || shown || !session.strict || !declarations.some(tool => tool.strict)
      || !/tool|schema|strict|parameters|function/i.test(fields)) return false;
    session.strict = false;
    return true;
  }
  if (id === 'gemini-api') {
    const before = session.refused.size;
    for (const keyword of ['additionalProperties', '$schema', 'format']) {
      if (fields.includes(keyword)) session.refused.add(keyword);
    }
    if (before !== session.refused.size) return true;
  }
  if (!session.stream || !/stream/i.test(fields)) return false;
  session.stream = false;
  return true;
}

function retryDelay(response, retries, now) {
  const header = response?.headers?.get?.('retry-after')?.trim();
  if (header) {
    const ms = /^\d+(?:\.\d+)?$/.test(header) ? Number(header) * 1000 : Date.parse(header) - now;
    if (!Number.isNaN(ms)) return Math.max(0, ms);
  }
  return 250 * 2 ** retries;
}

export function createHttpEngine({ id, getSettings, fetch = globalThis.fetch, timeoutMs = 600000,
  compactAt, clock = Date.now, maxRounds, sleep = (ms, signal) => pause(ms, undefined, { signal }) }) {
  const responses = id === 'openai-api';
  const gemini = id === 'gemini-api';
  const label = LABELS[id];
  const support = toolSupport(clock);
  if (!label) throw new Error('Unknown model service.');
  function config(wanted) {
    const { ai } = getSettings();
    const key = responses ? ai.openaiApiKey || process.env.OPENAI_API_KEY : gemini ? ai.geminiApiKey || process.env.GEMINI_API_KEY : ai.compatibleApiKey;
    const base = responses ? ENDPOINT : gemini ? GEMINI_BASE : compatibleBase(ai.compatibleBaseUrl);
    const model = modelFor(id, wanted) || ai.compatibleModel;
    const problem = !base ? 'Set a valid base URL under Settings → AI → Accounts & spending.'
      : !key ? responses ? 'Add an OpenAI API key under Settings → AI → Accounts & spending.' : `Add a key for ${label} under Settings → AI → Accounts & spending.`
        : !validModelId(id, model) ? 'Set a valid model ID under Settings → AI → Accounts & spending.' : '';
    return { model, key, contextSize: ai.compatibleContextSize, url: responses ? base : base + 'chat/completions', problem };
  }
  const offline = () => new AssistantError('offline', `Could not reach ${responses ? 'the ' : ''}${label}.`);
  return createToolEngine({
    id, compactAt, clock, maxRounds,
    handoverLimit: model => limits(id, model, config(model).contextSize).window < COMPATIBLE_CONTEXT.full ? 8000 : undefined,
    status(model) {
      const chosen = config(model);
      if (chosen.problem) return { available: false, reason: chosen.key ? 'other' : 'no-key', detail: chosen.problem };
      return support.status(chosen.model, chosen.url) || { available: true, detail: label };
    },
    prepare({ system, model: wanted, tools, signal }) {
      const { model, key, url, problem, contextSize } = config(wanted);
      if (problem) throw new AssistantError('no-key', problem);
      if (support.status(model, url)) throw support.error();
      const { output, images, window } = limits(id, model, contextSize);
      const short = window < COMPATIBLE_CONTEXT.full;
      if (short && system === SYSTEM_PROMPT) system = SMALL_SYSTEM_PROMPT;
      // Keep all tools and every parameter, even for the smallest models.
      const offered = short ? tools.map(tool => ({ ...tool,
        description: tool.description.length > 160 ? tool.description.slice(0, 157).replace(/\s+\S*$/, '') + '…' : tool.description })) : tools;
      const promptTokens = id === 'compatible-api'
        ? estimateTokens(system) + estimateTokens(JSON.stringify(functionTools(offered, false).declarations)) : 0;
      let shown = false;
      return {
        model, failure: offline, compact: limits(id, model, contextSize, promptTokens).compact,
        start: () => ({ refused: new Set(), stream: true, strict: true }),
        // Changing a prefix invalidates encrypted reasoning. In that case
        // leave all readings in place until the next summary.
        canPrune: session => !responses || !session.messages.some(message => message.output?.some(item => item.type === 'reasoning')),
        async request(session, messages, onText, onDiscard) {
          const input = history(messages, responses, images);
          const abort = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean));
          // Retry only this pending request. The shared loop receives usage
          // and dispatches tools exactly once, after a terminal event.
          let retries = 0;
          const declare = () => functionTools(offered, responses, session.refused, session.strict);
          let functions = declare();
          const write = onText && (delta => { shown = true; onText(delta); });
          for (;;) {
            abort.throwIfAborted();
            const body = responses ? {
              model, instructions: system, input, store: false, include: ['reasoning.encrypted_content'],
              tools: functions.declarations, max_output_tokens: Math.min(16000, output), stream: true,
            } : {
              model, messages: [{ role: 'system', content: system }, ...input],
              ...(functions.declarations.length ? { tools: functions.declarations, tool_choice: 'auto' } : {}),
              ...(id === 'compatible-api' || short ? { max_tokens: output } : {}),
              stream: session.stream, ...(session.stream ? { stream_options: { include_usage: true } } : {}),
            };
            let response, reply;
            try {
              response = await fetch(url, {
                method: 'POST', redirect: 'error', signal: abort,
                headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
              });
              if (!response.ok) {
                const detail = await errorDetail(response);
                if (functions.declarations.length && [400, 422].includes(response.status)) {
                  const rejected = support.rejected(model, url, detail);
                  if (rejected) throw rejected;
                }
                const failure = apiFailure(response.status, detail, label, model);
                if (failure.mendable && mend(session, id, response.status, detail, shown, functions.declarations)) {
                  functions = declare();
                  continue;
                }
                throw failure;
              }
              reply = await modelReply(response, { responses, onText: write, onDiscard, functions,
                failure: error => {
                  const status = Number(error?.status);
                  const fallback = error?.code === 'rate_limit_exceeded' ? 429 : null;
                  return apiFailure(Number.isInteger(status) && status >= 400 && status < 600 ? status : fallback, error, label, model);
                } });
            } catch (error) {
              abort.throwIfAborted();
              // Fetch rejection can contain credentials. Only an error made
              // here may cross the engine boundary.
              const failure = response ? error : Object.assign(offline(), { retryable: true });
              if (!failure.retryable || retries >= 2) throw failure;
              const delay = retryDelay(response, retries++, clock());
              if (delay > 60_000) throw failure;
              await sleep(delay, abort);
              continue;
            }
            const usage = openAiUsage(reply.data.usage);
            const returned = reply.data.model;
            const snapshot = responses && typeof returned === 'string' && returned.replace(/-\d{4}-\d{2}-\d{2}$/, '') === model;
            return { ...reply, model: snapshot ? returned : model, usage,
              estimate: usage ? undefined : estimateTokens(JSON.stringify(body)) + estimateTokens(reply.text) };
          }
        },
      };
    },
  });
}
