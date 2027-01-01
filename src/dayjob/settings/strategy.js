import { ASSISTANT_PROVIDERS as PROVIDERS, CLAUDE_HELPERS, effortFor, helperChoice, modelFor } from '../../../server/jobs/scoring/models.mjs';

// 投递策略: everything that decides what an application costs and how closely it is checked, as one choice.
// A strategy stays with the services in use and only picks among their models, by tag.
export const STRATEGIES = ['cheapest', 'balanced', 'accurate'];
const tagged = (id, tag) => PROVIDERS[id].models.find(item => item.tag === tag)?.id;
// The model a service starts with as the helper: its quick one.
export const helperFor = id => (PROVIDERS[id].family === 'claude' ? CLAUDE_HELPERS[0] : tagged(id, 'fast') || '');

// semantic: whether the experience search is on this computer. A strategy never downloads it.
// A part left undefined stays as it is: a service without a model of that kind.
export function strategyFor(id, { engine, scorer, semantic }) {
  const search = semantic ? 'ultra' : 'low';
  return {
    cheapest: { tier: 'low', mode: 'basic', assistant: tagged(engine, 'fast'), helper: 'off', scoring: tagged(scorer, 'fast') },
    balanced: { tier: search, mode: 'basic', assistant: tagged(engine, 'recommended'), helper: `${engine}|${helperFor(engine)}`, scoring: tagged(scorer, 'fast') },
    accurate: { tier: search, mode: 'smart', assistant: tagged(engine, 'top'), helper: 'off', scoring: tagged(scorer, 'recommended') },
  }[id];
}

// What is set now, in the same form. Without the desktop app there is no tier and no review.
export function strategyNow({ ai, settings, desktop }) {
  const { engine, models } = settings;
  const helper = helperChoice(settings.helper, engine);
  const local = desktop?.local;
  const installed = local && (local.selected === 'low' || (local.selected === 'ultra' ? local.semantic : local.large));
  return {
    tier: local ? (installed ? local.selected : local.active) : undefined,
    mode: desktop?.review.mode,
    assistant: models[engine] || '',
    helper: helper ? `${helper.engine}|${helper.model}` : 'off',
    scoring: ai.model || '',
  };
}

// The parts a strategy would change.
export function strategyChanges(target, now, { engine, scorer }) {
  const same = { assistant: value => modelFor(engine, value), scoring: value => modelFor(scorer, value) };
  return Object.fromEntries(Object.entries(target).filter(([part, value]) => {
    if (value === undefined || now[part] === undefined) return false;
    const plain = same[part] || (item => item);
    return plain(value) !== plain(now[part]);
  }));
}
export function strategyOf(now, services) {
  return STRATEGIES.find(id => !Object.keys(strategyChanges(strategyFor(id, services), now, services)).length) || '';
}

// The same changes as the settings take them: scoring, the assistant, then what the desktop keeps.
export function strategyPatches(change, { ai, engine, policy }) {
  const has = part => change[part] !== undefined;
  return {
    scoring: has('scoring') ? { provider: ai.provider, model: change.scoring, effort: effortFor(ai.provider, change.scoring, ai.effort) } : null,
    assistant: has('assistant') || has('helper')
      ? { ...(has('assistant') ? { models: { [engine]: change.assistant } } : {}), ...(has('helper') ? { helper: change.helper } : {}) } : null,
    desktop: [
      ...(has('mode') ? [{ type: 'policy', settings: { ...policy, mode: change.mode } }] : []),
      ...(has('tier') ? [{ type: 'models', operation: 'select', tier: change.tier }] : []),
    ],
  };
}
