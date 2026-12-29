import { checkModelAndCredit } from '../jobs/scoring/api-error.mjs';
import { compatibleBase } from '../jobs/scoring/base-url.mjs';
import { chatError, errorDetail, GEMINI_BASE } from '../jobs/scoring/chat-api.mjs';
import { ENDPOINT } from '../jobs/scoring/openai-api.mjs';
import { modelFor, modelInfo, validModelId } from '../jobs/scoring/models.mjs';
import { openAiUsage } from '../jobs/scoring/usage.mjs';
import { AssistantError, estimateTokens, SMALL_SYSTEM_PROMPT, SYSTEM_PROMPT } from './prompt.mjs';
import { createToolEngine, tooLong } from './engine-loop.mjs';
import { functionTools } from './function-tools.mjs';
import { modelReply } from './model-stream.mjs';

const LABELS = { 'openai-api': 'OpenAI API', 'gemini-api': 'Gemini API', 'compatible-api': 'Other models' };
const LARGE_GEMINI = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.5-flash-lite'];
const small = { window: 32000, input: 28000, output: 4000, compact: 18000, images: false };

export function limits(id, model) {
  const known = modelInfo(id, model);
  if (id === 'openai-api' && /^gpt-6[.-]/.test(model)) {
    return { window: 1050000, input: 922000, output: 128000, compact: 167000, images: true };
  }
  if (id === 'gemini-api' && known) {
    const input = LARGE_GEMINI.includes(known.id) ? 1048576 : 1000000;
    return { window: input, input, output: 65536, compact: 167000, images: true };
  }
  // An arbitrary compatible host can alias any model ID.
  return { ...small, images: id === 'openai-api' && Boolean(known) };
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
      let output = content;
      if (Array.isArray(content)) {
        const [{ text }, { source }] = content;
        const url = `data:${source.media_type};base64,${source.data}`;
        if (!images) output = text + '\nThe picture is unavailable for this model. Use the page reading instead.';
        else if (responses) output = [{ type: 'input_text', text }, { type: 'input_image', image_url: url, detail: 'auto' }];
        else {
          // Chat tool results are text. Put pictures in a user message after
          // ALL parallel results, without splitting signed function calls.
          output = text;
          follow.push({ role: 'user', content: [{ type: 'text', text: `Picture for ${id}` }, { type: 'image_url', image_url: { url } }] });
        }
      }
      results.push(responses ? { type: 'function_call_output', call_id: id, output }
        : { role: 'tool', tool_call_id: id, content: output });
    }
    return [...results, ...follow];
  });
}

function apiFailure(status, detail, label, model) {
  const code = detail?.code;
  if (status === 413 || /context[_ ](?:length|window)|too many tokens|prompt (?:is )?too long|exceeds? (?:the )?(?:maximum|model)|input token count/i
    .test([code, detail?.message, typeof detail === 'string' ? detail : ''].join(' '))) return tooLong();
  try { checkModelAndCredit(status, code, label, model); }
  catch (error) { return new AssistantError('api', error.message); }
  if (code === 'rate_limit_exceeded') status = 429;
  const key = status === 401 || status === 403;
  const message = key && label === 'OpenAI API' ? 'The OpenAI API key was rejected.' : chatError(status, label);
  return new AssistantError(key ? 'bad-key' : status === 429 ? 'rate-limit' : 'api', message);
}

export function createHttpEngine({ id, getSettings, fetch = globalThis.fetch, timeoutMs = 600000,
  compactAt = model => limits(id, model).compact, clock, maxRounds }) {
  const responses = id === 'openai-api';
  const gemini = id === 'gemini-api';
  const label = LABELS[id];
  if (!label) throw new Error('Unknown model service.');
  function config(wanted) {
    const { ai } = getSettings();
    const key = responses ? ai.openaiApiKey || process.env.OPENAI_API_KEY : gemini ? ai.geminiApiKey || process.env.GEMINI_API_KEY : ai.compatibleApiKey;
    const base = responses ? ENDPOINT : gemini ? GEMINI_BASE : compatibleBase(ai.compatibleBaseUrl);
    const model = modelFor(id, wanted) || ai.compatibleModel;
    const problem = !base ? 'Set a valid base URL under Settings → AI → Accounts & spending.'
      : !key ? responses ? 'Add an OpenAI API key under Settings → AI → Accounts & spending.' : `Add a key for ${label} under Settings → AI → Accounts & spending.`
        : !validModelId(id, model) ? 'Set a valid model ID under Settings → AI → Accounts & spending.' : '';
    return { model, key, url: responses ? base : base + 'chat/completions', problem };
  }
  const offline = () => new AssistantError('offline', `Could not reach ${responses ? 'the ' : ''}${label}.`);
  return createToolEngine({
    id, compactAt, clock, maxRounds,
    handoverLimit: model => limits(id, model).window === small.window ? 8000 : undefined,
    status(model) {
      const { problem } = config(model);
      return { available: !problem, detail: problem || label };
    },
    prepare({ system, model: wanted, tools, signal }) {
      const { model, key, url, problem } = config(wanted);
      if (problem) throw new AssistantError('no-key', problem);
      const { output, images, window } = limits(id, model);
      const short = window === small.window;
      if (short && system === SYSTEM_PROMPT) system = SMALL_SYSTEM_PROMPT;
      // Keep all tools and every parameter, even for the smallest models.
      const offered = short ? tools.map(tool => ({ ...tool,
        description: tool.description.length > 160 ? tool.description.slice(0, 157).replace(/\s+\S*$/, '') + '…' : tool.description })) : tools;
      return {
        model, failure: offline,
        start: () => ({ tools: offered, refused: new Set(), stream: true }),
        // Changing a prefix invalidates encrypted reasoning. In that case
        // leave all readings in place until the next summary.
        canPrune: session => !responses || !session.messages.some(message => message.output?.some(item => item.type === 'reasoning')),
        async request(session, messages, onText, onDiscard) {
          const input = history(messages, responses, images);
          const abort = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean));
          for (;;) {
            const functions = functionTools(session.tools, responses, session.refused);
            const body = responses ? {
              model, instructions: system, input, store: false, include: ['reasoning.encrypted_content'],
              tools: functions.declarations, max_output_tokens: Math.min(16000, output), stream: true,
            } : {
              model, messages: [{ role: 'system', content: system }, ...input],
              ...(functions.declarations.length ? { tools: functions.declarations, tool_choice: 'auto' } : {}),
              ...(short ? { max_tokens: output } : {}),
              stream: session.stream, ...(session.stream ? { stream_options: { include_usage: true } } : {}),
            };
            const response = await fetch(url, {
              method: 'POST', redirect: 'error', signal: abort,
              headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
            });
            if (!response.ok) {
              const detail = await errorDetail(response);
              const failure = apiFailure(response.status, detail, label, model);
              if (!responses && [400, 422].includes(response.status) && failure.code === 'api') {
                const fields = JSON.stringify(detail);
                const before = session.refused.size;
                if (gemini) for (const keyword of ['additionalProperties', '$schema', 'format']) {
                  if (fields.includes(keyword)) session.refused.add(keyword);
                }
                if (before !== session.refused.size) continue;
                if (session.stream && /stream/i.test(fields)) { session.stream = false; continue; }
              }
              throw failure;
            }
            const reply = await modelReply(response, { responses, onText, onDiscard, functions,
              failure: error => apiFailure(500, error, label, model) });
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
