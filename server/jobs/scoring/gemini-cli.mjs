import { createAgentPrompt } from '../../assistant/engine-agent.mjs';
import { formulaOf } from './formula.mjs';
import { SCORE_SCHEMA, SYSTEM_PROMPT, buildUserPrompt, normalizeScore } from './prompt.mjs';

// The agent owns discovery, the deny-all policy, session cleanup and usage
// parsing. Scoring and skills send one structured question through that path.
export function createGeminiCliProvider({ getSettings, now, ...options }) {
  const id = 'gemini-cli';
  const agent = createAgentPrompt({ ...options, getSettings, id });
  async function ask({ system, prompt, schema, signal, use }) {
    const { ai } = getSettings();
    const model = use ? use.model : ai.provider === id ? ai.model : '';
    const reply = await agent.ask({ system, prompt, schema, signal, use: { model } });
    return { ...reply, model: reply.model || null, effort: null, chars: system.length + prompt.length };
  }
  return {
    id, ask,
    status: refresh => agent.status(undefined, refresh),
    async score({ resume, posting, signal, use }) {
      const { ai } = getSettings();
      const formula = formulaOf(ai);
      const prompt = buildUserPrompt({ now, resume, posting, language: ai.language, formula });
      const { value, ...details } = await ask({ system: SYSTEM_PROMPT, prompt, schema: SCORE_SCHEMA, signal, use });
      return { ...normalizeScore(value, formula), ...details };
    },
  };
}
