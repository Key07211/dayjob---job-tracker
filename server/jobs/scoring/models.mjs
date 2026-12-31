// The models offered under Settings → AI → Models for each provider, and the reasoning
// efforts each one accepts. The settings screen reads this file too.
const UP_TO_MAX = ['low', 'medium', 'high', 'xhigh', 'max'];
export const EFFORTS = ['minimal', ...UP_TO_MAX, 'none'];
const agentEfforts = ['none', ...UP_TO_MAX];
const NO_XHIGH = ['low', 'medium', 'high', 'max'];
const UP_TO_XHIGH = ['low', 'medium', 'high', 'xhigh'];
const UP_TO_HIGH = ['low', 'medium', 'high'];

// fallback: the Claude API may retry a declined request on another model.
// tag: recommended | top | fast | older, shown next to the name.
export const CLAUDE_MODELS = [
  { id: 'claude-opus-5-6', name: 'Claude Opus 5.6', efforts: UP_TO_MAX, fallback: true, tag: 'recommended' },
  { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', efforts: UP_TO_MAX, fallback: true, tag: 'top' },
  { id: 'claude-sonnet-5-6', name: 'Claude Sonnet 5.6', efforts: UP_TO_MAX, fallback: true },
  { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', efforts: UP_TO_MAX, tag: 'fast' },
  { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: UP_TO_MAX, fallback: true, tag: 'older' },
  { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', efforts: UP_TO_MAX, fallback: true, tag: 'older' },
  { id: 'claude-fable-5-1', name: 'Claude Fable 5.1', efforts: UP_TO_MAX, fallback: true, tag: 'older' },
  { id: 'claude-fable-5', name: 'Claude Fable 5', efforts: UP_TO_MAX, fallback: true, tag: 'older' },
  { id: 'claude-opus-5', name: 'Claude Opus 5', efforts: UP_TO_MAX, fallback: true, tag: 'older' },
  { id: 'claude-sonnet-5', name: 'Claude Sonnet 5', efforts: UP_TO_MAX, tag: 'older' },
  { id: 'claude-opus-4-8', name: 'Claude Opus 4.8', efforts: UP_TO_MAX, tag: 'older' },
  { id: 'claude-opus-4-7', name: 'Claude Opus 4.7', efforts: UP_TO_MAX, tag: 'older' },
  { id: 'claude-opus-4-6', name: 'Claude Opus 4.6', efforts: NO_XHIGH, tag: 'older' },
  { id: 'claude-sonnet-4-6', name: 'Claude Sonnet 4.6', efforts: NO_XHIGH, tag: 'older' },
  { id: 'claude-haiku-4-5', name: 'Claude Haiku 4.5', efforts: [], tag: 'older' },
];

// What Codex offers with a ChatGPT sign-in; Free and Go plans get GPT-6 Luna only.
export const CODEX_MODELS = [
  { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', efforts: UP_TO_MAX, tag: 'recommended' },
  { id: 'gpt-6.3-astra', name: 'GPT-6.3 Astra', efforts: UP_TO_MAX, tag: 'top' },
  { id: 'gpt-6-luna', name: 'GPT-6 Luna', efforts: UP_TO_MAX, tag: 'fast' },
  { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', efforts: UP_TO_MAX, tag: 'older' },
  { id: 'gpt-6-astra', name: 'GPT-6 Astra', efforts: UP_TO_MAX, tag: 'older' },
  { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', efforts: UP_TO_MAX, tag: 'older' },
  { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', efforts: UP_TO_MAX, tag: 'older' },
];

// The OpenAI integration uses Responses, which supports max on 6.3 Astra.
export const OPENAI_MODELS = [
  ...CODEX_MODELS.map(item => item.id === 'gpt-6.3-astra' ? item : { ...item, efforts: UP_TO_XHIGH }),
  { id: 'gpt-6-sol', name: 'GPT-6 Sol', efforts: UP_TO_XHIGH, tag: 'older' },
  { id: 'gpt-5.6-sol', name: 'GPT-5.6 Sol', efforts: UP_TO_XHIGH, tag: 'older' },
  { id: 'gpt-5.6-terra', name: 'GPT-5.6 Terra', efforts: UP_TO_XHIGH, tag: 'older' },
  { id: 'gpt-5.6-luna', name: 'GPT-5.6 Luna', efforts: UP_TO_XHIGH, tag: 'older' },
  { id: 'gpt-5.5', name: 'GPT-5.5', efforts: UP_TO_XHIGH, tag: 'older' },
  { id: 'gpt-5-mini', name: 'GPT-5 mini', efforts: UP_TO_HIGH, tag: 'older' },
];

export const GEMINI_MODELS = [
  { id: 'gemini-helium', name: 'Gemini Helium', efforts: ['minimal', ...UP_TO_XHIGH], defaultEffort: 'high', tag: 'recommended' },
  { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', antigravityOrder: 3, efforts: UP_TO_HIGH, defaultEffort: 'medium', tag: 'top' },
  { id: 'gemini-3.5-flash-lite', name: 'Gemini 3.5 Flash-Lite', efforts: [], tag: 'fast' },
  { id: 'gemini-4-neon', name: 'Gemini 4 Neon', antigravityOrder: 1, efforts: UP_TO_XHIGH, defaultEffort: 'high' },
  { id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', antigravityOrder: 2, efforts: UP_TO_XHIGH, defaultEffort: 'high' },
  { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', antigravityOrder: 4, efforts: UP_TO_HIGH, defaultEffort: 'medium' },
];

export const ANTIGRAVITY_MODELS = GEMINI_MODELS.filter(item => item.antigravityOrder)
  .sort((a, b) => a.antigravityOrder - b.antigravityOrder)
  .map(({ id, name, tag }) => ({ id, name, ...(tag ? { tag } : {}), efforts: agentEfforts }));

// defaultModel '' leaves the choice to the CLI's own setting.
export const PROVIDERS = {
  'claude-cli': { family: 'claude', models: CLAUDE_MODELS, defaultModel: '' },
  'anthropic-api': { family: 'claude', models: CLAUDE_MODELS, defaultModel: 'claude-opus-5-6' },
  'codex-cli': { family: 'openai', models: CODEX_MODELS, defaultModel: '' },
  'openai-api': { family: 'openai', models: OPENAI_MODELS, defaultModel: 'gpt-6.2-sol' },
  'gemini-cli': { family: 'gemini', models: GEMINI_MODELS.map(({ defaultEffort, ...model }) => ({ ...model, efforts: [] })), defaultModel: '' },
  'antigravity-cli': { family: 'gemini', models: ANTIGRAVITY_MODELS, defaultModel: '' },
  'gemini-api': { family: 'gemini', models: GEMINI_MODELS, defaultModel: 'gemini-helium' },
  'compatible-api': { family: 'compatible', models: [], defaultModel: '' },
};
export const PROVIDER_IDS = Object.keys(PROVIDERS);
export const FAMILIES = [...new Set(PROVIDER_IDS.map(id => PROVIDERS[id].family))];
export const CLAUDE_HELPERS = ['claude-haiku-5-5', 'claude-sonnet-5-6', 'claude-sonnet-5-5'];
export const COMPATIBLE_CONTEXT = { min: 32_000, max: 2_000_000, default: 128_000, full: 64_000 };

export const ASSISTANT_PROVIDERS = PROVIDERS;
export const ASSISTANT_ENGINES = PROVIDER_IDS;
export const PLANNER_IDS = ['codex-cli', 'gemini-cli', 'antigravity-cli'];
export const ASSISTANT_NAMES = { 'claude-cli': 'Claude Code', 'anthropic-api': 'Claude API', 'codex-cli': 'Codex', 'openai-api': 'OpenAI API', 'gemini-cli': 'Gemini CLI', 'antigravity-cli': 'Antigravity', 'gemini-api': 'Gemini API', 'compatible-api': 'Other models' };

// Before 0.85 a bare helper ID followed the conversation's Claude service.
// A new selection pins the service, even for Claude. The empty compatible
// model follows the active account's configured model.
export function helperChoice(value, conversation) {
  if (CLAUDE_HELPERS.includes(value)) return { engine: conversation === 'anthropic-api' ? conversation : 'claude-cli', model: value };
  if (typeof value !== 'string') return null;
  const [engine, model, extra] = value.split('|');
  if (!ASSISTANT_ENGINES.includes(engine) || model === undefined || extra !== undefined) return null;
  const valid = engine === 'compatible-api' || engine === 'antigravity-cli' ? !model || validModelId(engine, model)
    : ASSISTANT_PROVIDERS[engine].family === 'claude' ? CLAUDE_HELPERS.includes(model)
      : ASSISTANT_PROVIDERS[engine].models.some(item => item.id === model);
  return valid ? { engine, model } : null;
}

export function claudeReader(settings) {
  const choice = helperChoice(settings?.helper, settings?.engine);
  return choice && ASSISTANT_PROVIDERS[choice.engine].family === 'claude' ? choice.model : settings?.claudeHelper || CLAUDE_HELPERS[0];
}

export const modelFor = (provider, model) => model || ASSISTANT_PROVIDERS[provider]?.defaultModel || '';

// The catalog entry, or null for a typed-in id or the CLI's default model.
export function modelInfo(provider, model) {
  const id = modelFor(provider, model);
  return ASSISTANT_PROVIDERS[provider]?.models?.find(item => item.id === id) || null;
}

export function effortsFor(provider, model) {
  if (provider === 'antigravity-cli') return agentEfforts;
  return modelInfo(provider, model)?.efforts ?? (['compatible-api', 'gemini-api', 'gemini-cli'].includes(provider) ? [] : UP_TO_MAX);
}

export function validModelId(provider, model) {
  if (provider === 'antigravity-cli') return ANTIGRAVITY_MODELS.some(item => item.id === model);
  const pattern = provider === 'compatible-api' ? /^[\w.:[\]-]+(?:\/[\w.:[\]-]+)*$/ : /^[\w.:[\]-]+$/;
  return typeof model === 'string' && model.length <= 100 && pattern.test(model) && !(provider === 'gemini-cli' && model.startsWith('-'));
}

export function belongsTo(provider, model) {
  if (provider === 'antigravity-cli') return !model || validModelId(provider, model);
  return provider === 'compatible-api' || Boolean(modelInfo(provider, model)) ||
    !PROVIDER_IDS.some(id => modelInfo(id, model));
}

// One score asked for with its own provider, model or effort (the MCP tool can), without touching Settings: what
// that call uses. Anything left out is as in Settings, except that another provider than the one in Settings starts
// from its own default model, since the model in Settings belongs to the other. -> null when nothing was asked
// for, { provider, model, effort } otherwise. Throws (with what would do) on a value that cannot be used.
export function scoringChoice(ai, { provider, model, effort } = {}) {
  const asked = value => value !== undefined && value !== null && value !== '';
  if (![provider, model, effort].some(asked)) return null;
  const refuse = message => { throw Object.assign(new Error(message), { status: 400 }); };
  if (asked(provider) && !PROVIDER_IDS.includes(provider)) refuse(`provider must be one of: ${PROVIDER_IDS.join(', ')}.`);
  const chosen = asked(provider) ? provider : PROVIDER_IDS.includes(ai.provider) ? ai.provider : 'claude-cli';
  if (asked(model) && !validModelId(chosen, model)) refuse('model must be a model id such as claude-opus-5-6.');
  const { family, models } = PROVIDERS[chosen];
  // A model of the other family can only fail; one that is in no list (a newer one) is let through.
  if (asked(model) && !belongsTo(chosen, model)) refuse(`${model} is not a model of ${chosen} (${family} models: ${models.map(item => item.id).join(', ')}).`);
  const useModel = asked(model) ? model : chosen === ai.provider ? ai.model || '' : chosen === 'compatible-api' ? ai.compatibleModel || '' : '';
  if (asked(effort) && !EFFORTS.includes(effort)) refuse(`effort must be one of: ${EFFORTS.join(', ')}.`);
  const levels = effortsFor(chosen, useModel);
  if (asked(effort) && !levels.includes(effort)) {
    const id = modelFor(chosen, useModel) || chosen;
    refuse(levels.length ? `${id} takes these efforts: ${levels.join(', ')}.` : `${id} takes no effort setting; leave effort out.`);
  }
  return { provider: chosen, model: useModel, effort: asked(effort) ? effort : effortFor(chosen, useModel, ai.effort || '') };
}

// The effort to send: '' means the model's own default. A level the model
// does not accept falls back to the default instead of failing every score.
export function effortFor(provider, model, effort) {
  if (!effort) return '';
  return effortsFor(provider, model).includes(effort) ? effort : '';
}
