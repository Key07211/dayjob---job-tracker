import { createAgentPrompt } from '../../assistant/engine-agent.mjs';
import { formulaOf } from './formula.mjs';
import { effortFor } from './models.mjs';
import { SCORE_SCHEMA, SYSTEM_PROMPT, buildUserPrompt, normalizeScore } from './prompt.mjs';

// The agent owns discovery, the deny-all policy, session cleanup and usage
// parsing. Scoring and skills send one structured question through that path.
export function createAgentCliProvider({ id, getSettings, now, agent: shared, ...options }) {
  const agent = shared || createAgentPrompt({ ...options, getSettings, id });
  async function ask({ system, prompt, schema, signal, use }) {
    const { ai } = getSettings();
    const model = use ? use.model : ai.provider === id ? ai.model : '';
    const effort = effortFor(id, model, use ? use.effort : ai.effort);
    const reply = await agent.ask({ system, prompt, schema, signal, use: { model, effort } });
    return { ...reply, model: reply.model || null, effort: effort || null, chars: system.length + prompt.length };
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

export const createGeminiCliProvider = options => createAgentCliProvider({ ...options, id: 'gemini-cli' });
