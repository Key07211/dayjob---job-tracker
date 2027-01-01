import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSISTANT_ENGINES, PROVIDER_IDS, belongsTo, helperChoice } from '../server/jobs/scoring/models.mjs';
import { STRATEGIES, strategyChanges, strategyFor, strategyNow, strategyOf, strategyPatches } from '../src/dayjob/settings/strategy.js';

const ai = { provider: 'claude-cli', model: 'claude-haiku-5-5', effort: 'max' };
const desktop = (local, mode = 'basic') => ({ local: { selected: 'low', active: 'low', semantic: false, large: false, ...local }, review: { mode, limit: 1 } });
const settings = { engine: 'codex-cli', models: { 'codex-cli': 'gpt-6.2-sol' }, helper: 'codex-cli|gpt-6-luna' };

test('a strategy keeps the services in use and picks only among their own models', () => {
  for (const engine of ASSISTANT_ENGINES) for (const scorer of PROVIDER_IDS) for (const semantic of [true, false]) {
    const services = { engine, scorer, semantic };
    for (const id of STRATEGIES) {
      const target = strategyFor(id, services);
      if (target.assistant !== undefined) assert.ok(belongsTo(engine, target.assistant), `${engine} ${target.assistant}`);
      if (target.scoring !== undefined) assert.ok(belongsTo(scorer, target.scoring));
      if (target.helper !== 'off') assert.equal(helperChoice(target.helper, engine)?.engine, engine);
      assert.equal(target.tier === 'ultra', semantic && id !== 'cheapest', 'nothing is downloaded for a strategy');
      assert.notEqual(target.tier, 'persistent');
      // Set as the strategy says, it is the one shown as chosen, for every pair of services.
      const now = { ...target, assistant: target.assistant ?? 'own', scoring: target.scoring ?? 'own' };
      assert.equal(strategyOf(now, services), id);
    }
  }
});

test('what is set now is named, and any part of it may differ', () => {
  const services = { engine: 'codex-cli', scorer: 'claude-cli', semantic: true };
  const now = strategyNow({ ai, settings, desktop: desktop({ selected: 'ultra', active: 'ultra', semantic: true }) });
  assert.equal(strategyOf(now, services), 'balanced');
  for (const part of [{ tier: 'persistent' }, { mode: 'smart' }, { assistant: 'gpt-6.1-sol' }, { helper: 'off' }, { scoring: 'claude-opus-4-8' }]) assert.equal(strategyOf({ ...now, ...part }, services), '');
  // The app's first state: the experience search is chosen but not there yet.
  assert.equal(strategyNow({ ai, settings, desktop: desktop({ selected: 'ultra' }) }).tier, 'low');
  // While it is being checked the choice stands.
  assert.equal(strategyNow({ ai, settings, desktop: desktop({ selected: 'ultra', semantic: true }) }).tier, 'ultra');
  // The old form of the helper is the same helper.
  const claude = { engine: 'claude-cli', models: {}, helper: 'claude-haiku-5-5' };
  assert.equal(strategyNow({ ai, settings: claude }).helper, 'claude-cli|claude-haiku-5-5');
  // In a plain browser there is no tier and no review, and the rest still decides.
  const plain = strategyNow({ ai, settings });
  assert.equal(strategyOf(plain, { ...services, semantic: false }), 'balanced');
  // A service's own default is its recommended model where Dayjob knows it.
  assert.deepEqual(strategyChanges({ scoring: 'claude-opus-5-6' }, { scoring: '' }, { engine: 'codex-cli', scorer: 'anthropic-api' }), {});
  assert.deepEqual(strategyChanges({ scoring: 'claude-opus-5-6' }, { scoring: '' }, { engine: 'codex-cli', scorer: 'claude-cli' }), { scoring: 'claude-opus-5-6' });
});

test('only what differs is saved, where its own row saves it', () => {
  const services = { engine: 'codex-cli', scorer: 'claude-cli', semantic: true };
  const now = strategyNow({ ai, settings, desktop: desktop({ selected: 'ultra', active: 'ultra', semantic: true }) });
  const change = strategyChanges(strategyFor('accurate', services), now, services);
  assert.deepEqual(change, { mode: 'smart', assistant: 'gpt-6.3-astra', helper: 'off', scoring: 'claude-opus-5-6' });
  assert.deepEqual(strategyPatches(change, { ai, engine: 'codex-cli', policy: { mode: 'basic', daily: 9 } }), {
    scoring: { provider: 'claude-cli', model: 'claude-opus-5-6', effort: 'max' },
    assistant: { models: { 'codex-cli': 'gpt-6.3-astra' }, helper: 'off' },
    desktop: [{ type: 'policy', settings: { mode: 'smart', daily: 9 } }],
  });
  assert.deepEqual(strategyPatches({ tier: 'low' }, { ai, engine: 'codex-cli' }), { scoring: null, assistant: null, desktop: [{ type: 'models', operation: 'select', tier: 'low' }] });
});
