import { fromJSONSchema } from 'zod';
import { checkModelAndCredit } from './api-error.mjs';
import { compatibleBase } from './base-url.mjs';
import { effortFor, modelFor, validModelId } from './models.mjs';
import { SCORE_SCHEMA, SYSTEM_PROMPT, buildUserPrompt, normalizeScore, parseJsonText, withSchema } from './prompt.mjs';
import { formulaOf } from './formula.mjs';
import { openAiUsage } from './usage.mjs';

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai/';
const promptOnly = new Set();

export async function errorDetail(response) {
  const text = response.text ? await response.text().catch(() => '') : '';
  try {
    const body = response.text ? JSON.parse(text) : await response.json();
    return body?.error ?? body;
  } catch { return text; }
}

export function chatError(status, label) {
  if (status === 401 || status === 403) return `The API key for ${label} was rejected.`;
  if (status === 429) return `${label} is rate limiting requests. Try again later.`;
  return `${label} error ${status}.`;
}

// Only use the field names to decide whether to retry. Never surface the error text.
function refusesSchema(detail) {
  const namesSchema = value => typeof value === 'string' && /json_schema|response_format/i.test(value);
  if ([detail, detail?.param, detail?.message, detail?.code, detail?.detail].some(namesSchema)) return true;
  return Array.isArray(detail?.detail) && detail.detail.some(issue =>
    namesSchema(issue?.msg) || (Array.isArray(issue?.loc) && issue.loc.some(namesSchema)));
}

// A prompt cannot enforce exact keys or integer formatting. Keep only
// declared properties and leave missing fields and type errors for Zod.
function cleanPromptReply(value, schema) {
  if (schema?.type === 'integer' && Number.isFinite(value)) return Math.round(value);
  if (schema?.type === 'array' && Array.isArray(value)) return value.map(item => cleanPromptReply(item, schema.items));
  if (schema?.type === 'object' && schema.properties && value && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(schema.properties)
      .filter(([name]) => Object.hasOwn(value, name))
      .map(([name, field]) => [name, cleanPromptReply(value[name], field)]));
  }
  return value;
}

// Never propagate response bodies, fetch errors (which may include headers)
// or JSON parser diagnostics (which may quote the prompt).
export function createChatProvider({ id, getSettings, now, fetch = globalThis.fetch, timeoutMs = 600000 }) {
  const gemini = id === 'gemini-api';
  const label = gemini ? 'Gemini API' : 'Other models';
  const keyOf = ai => gemini ? ai.geminiApiKey || process.env.GEMINI_API_KEY : ai.compatibleApiKey;
  const baseOf = ai => gemini ? GEMINI_BASE : compatibleBase(ai.compatibleBaseUrl);
  const selected = (ai, model) => modelFor(id, model) || ai.compatibleModel;
  return {
    id,
    status() {
      const { ai } = getSettings();
      const available = Boolean(keyOf(ai) && baseOf(ai));
      return { available, ...(!available ? { reason: keyOf(ai) ? 'other' : 'no-key' } : {}), detail: available ? label : `Add a key for ${label} under Settings → AI → Accounts & spending.` };
    },
    async ask({ system, prompt, schema, signal, use, kind, limit }) {
      const { ai } = getSettings();
      const key = keyOf(ai);
      const base = baseOf(ai);
      const model = selected(ai, use ? use.model : ai.provider === id ? ai.model : '');
      if (!base) throw new Error('Set a valid base URL under Settings → AI → Accounts & spending.');
      if (!key) throw new Error(`No API key is set for ${label}.`);
      if (!validModelId(id, model)) throw new Error('Set a valid model ID under Settings → AI → Accounts & spending.');
      const effort = effortFor(id, model, use ? use.effort : ai.effort);
      const abort = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)].filter(Boolean));
      let strict = !promptOnly.has(base);
      for (;;) {
        const content = strict ? prompt : withSchema(prompt, schema);
        const body = { model, ...(kind === 'review' ? { max_tokens: limit } : {}), messages: [{ role: 'system', content: system }, { role: 'user', content }],
          ...(effort ? { reasoning_effort: effort } : {}),
          ...(strict ? { response_format: { type: 'json_schema', json_schema: { name: 'reply', strict: true, schema } } } : {}) };
        let response;
        try {
          response = await fetch(base + 'chat/completions', {
            method: 'POST', redirect: 'error', signal: abort,
            headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: JSON.stringify(body),
          });
        } catch {
          abort.throwIfAborted();
          throw new Error(`Could not reach ${label}.`);
        }
        if (!response.ok) {
          const detail = await errorDetail(response);
          checkModelAndCredit(response.status, detail?.code, label, model);
          if (kind !== 'review' && strict && (response.status === 400 || response.status === 422) && refusesSchema(detail)) {
            strict = false;
            promptOnly.add(base);
            continue;
          }
          throw new Error(chatError(response.status, label));
        }
        const data = await response.json().catch(() => null);
        const choice = data?.choices?.[0];
        if (choice?.finish_reason === 'length') throw new Error('The AI reply was cut off.');
        if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') throw new Error('The model declined this request.');
        let value;
        try {
          const raw = parseJsonText(choice?.message?.content);
          value = fromJSONSchema(schema).parse(strict ? raw : cleanPromptReply(raw, schema));
        } catch { throw new Error('The AI reply did not match the requested JSON schema.'); }
        return { value, provider: id, model, effort: effort || null, usage: openAiUsage(data.usage), turns: 1, chars: system.length + content.length };
      }
    },
    async score({ resume, posting, signal, use }) {
      const { ai } = getSettings();
      const formula = formulaOf(ai);
      const { value, ...details } = await this.ask({ system: SYSTEM_PROMPT, prompt: buildUserPrompt({ now, resume, posting, language: ai.language, formula }), schema: SCORE_SCHEMA, signal, use });
      return { ...normalizeScore(value, formula), ...details };
    },
  };
}
