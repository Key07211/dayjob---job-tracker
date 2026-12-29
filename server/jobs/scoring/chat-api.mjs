import { fromJSONSchema } from 'zod';
import { compatibleBase } from './base-url.mjs';
import { effortFor, modelFor, validModelId } from './models.mjs';
import { SCORE_SCHEMA, SYSTEM_PROMPT, buildUserPrompt, normalizeScore, parseJsonText, withSchema } from './prompt.mjs';
import { formulaOf } from './formula.mjs';
import { openAiUsage } from './usage.mjs';

export const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai/';
const promptOnly = new Set();

async function refusesSchema(response) {
  const text = response.text ? await response.text().catch(() => '') : '';
  let detail;
  try {
    const body = response.text ? JSON.parse(text) : await response.json();
    detail = body.error ?? body;
  } catch { detail = text; }
  const reason = typeof detail === 'string' ? detail : [detail?.param, detail?.message, detail?.code].join(' ');
  return /json_schema|response_format/i.test(reason);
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
      return { available, detail: available ? label : `Add a key for ${label} under Settings → AI → Accounts & spending.` };
    },
    async ask({ system, prompt, schema, signal, use, image }) {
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
        const user = image ? [{ type: 'text', text: content }, { type: 'image_url', image_url: { url: `data:${image.mimeType};base64,${image.data}` } }] : content;
        const body = { model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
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
          if (strict && response.status === 400 && await refusesSchema(response)) {
            strict = false;
            promptOnly.add(base);
            continue;
          }
          if (response.status === 401 || response.status === 403) throw new Error(`The API key for ${label} was rejected.`);
          if (response.status === 429) throw new Error(`${label} is rate limiting requests. Try again later.`);
          throw new Error(`${label} error ${response.status}.`);
        }
        const data = await response.json().catch(() => null);
        const choice = data?.choices?.[0];
        if (choice?.finish_reason === 'length') throw new Error('The AI reply was cut off.');
        if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') throw new Error('The model declined this request.');
        let value;
        try { value = fromJSONSchema(schema).parse(parseJsonText(choice?.message?.content)); }
        catch { throw new Error('The AI reply did not match the requested JSON schema.'); }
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
