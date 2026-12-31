import { effortFor, modelFor, modelInfo } from './models.mjs';
import { SCORE_SCHEMA, SYSTEM_PROMPT, buildUserPrompt, normalizeScore } from './prompt.mjs';
import { formulaOf } from './formula.mjs';
import { openAiUsage } from './usage.mjs';
import { checkModelAndCredit } from './api-error.mjs';

export const ENDPOINT = 'https://api.openai.com/v1/responses';

// One Responses API request. Strict structured outputs keep the reply
// schema-valid; nothing is stored on OpenAI's side.
export function openAiRequest({ ai, system, prompt, schema }) {
  const model = modelFor('openai-api', ai.model);
  const effort = effortFor('openai-api', model, ai.effort);
  return {
    model,
    instructions: system,
    input: prompt,
    store: false,
    max_output_tokens: effort === 'xhigh' || effort === 'max' ? 32000 : 16000,
    ...(effort ? { reasoning: { effort } } : {}),
    text: { format: { type: 'json_schema', name: 'reply', schema, strict: true } },
  };
}

// The reply text, or why there is none.
export function openAiReply(data) {
  const parts = (data.output || []).filter(item => item.type === 'message').flatMap(item => item.content || []);
  if (parts.some(part => part.type === 'refusal')) throw new Error('The model declined this request.');
  if (data.status === 'incomplete') throw new Error('The AI reply was cut off.');
  const text = parts.filter(part => part.type === 'output_text').map(part => part.text).join('');
  if (!text) throw new Error('The AI reply did not contain JSON.');
  return text;
}

// Scores with the OpenAI API using the user's own key, billed by usage.
export function createOpenAiProvider({ getSettings, now, fetch = globalThis.fetch, timeoutMs = 10 * 60 * 1000 }) {
  const keyOf = ai => ai.openaiApiKey || process.env.OPENAI_API_KEY;
  return {
    id: 'openai-api',
    status() {
      const { ai } = getSettings();
      const key = keyOf(ai);
      return { available: Boolean(key), ...(!key ? { reason: 'no-key' } : {}), detail: key ? `OpenAI API · ${modelFor('openai-api', ai.model)}` : 'Add an OpenAI API key under Settings → AI → Accounts & spending.' };
    },
    // One prompt in, one JSON object (matching schema) out. use: this call's own model and effort.
    async ask({ system, prompt, schema, signal, use, kind, limit }) {
      const ai = { ...getSettings().ai, ...use };
      const apiKey = keyOf(ai);
      if (!apiKey) throw new Error('No OpenAI API key is set.');
      const request = openAiRequest({ ai, system, prompt, schema });
      if (kind === 'review') request.max_output_tokens = limit;
      const response = await fetch(ENDPOINT, {
        redirect: 'error',
        method: 'POST',
        headers: { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' },
        body: JSON.stringify(request),
        signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean)),
      }).catch(() => {
        signal?.throwIfAborted();
        throw new Error('Could not reach the OpenAI API.');
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        checkModelAndCredit(response.status, data?.error?.code ?? data?.code, 'OpenAI API', request.model);
        if (response.status === 401) throw new Error('The OpenAI API key was rejected.');
        if (response.status === 429) throw new Error('The OpenAI API is rate limiting requests; scoring will resume on the next run.');
        throw new Error(`OpenAI API error ${response.status}.`);
      }
      const text = openAiReply(data);
      let value;
      try { value = JSON.parse(text); } catch { throw new Error('The AI reply did not contain JSON.'); }
      const snapshot = typeof data.model === 'string' && modelInfo('openai-api', data.model.replace(/-\d{4}-\d{2}-\d{2}$/, ''));
      return { value, provider: 'openai-api', model: snapshot ? data.model : request.model, effort: request.reasoning?.effort || null,
        usage: openAiUsage(data.usage), turns: 1, chars: system.length + prompt.length };
    },
    async score({ resume, posting, signal, use }) {
      const { ai } = getSettings();
      const reply = await this.ask({ system: SYSTEM_PROMPT, prompt: buildUserPrompt({ now, resume, posting, language: ai.language, formula: formulaOf(ai) }), schema: SCORE_SCHEMA, signal, use });
      return { ...normalizeScore(reply.value, formulaOf(ai)), provider: reply.provider, model: reply.model, effort: reply.effort, usage: reply.usage, turns: reply.turns, chars: reply.chars };
    },
  };
}
