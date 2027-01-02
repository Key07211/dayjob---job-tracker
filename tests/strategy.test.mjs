import test from 'node:test';
import assert from 'node:assert/strict';
import { ASSISTANT_ENGINES, PROVIDER_IDS, belongsTo, helperChoice } from '../server/jobs/scoring/models.mjs';
import { STRATEGIES, keepMix, ownMix, strategyChanges, strategyFor, strategyNow, strategyOf, strategyPatches } from '../src/dayjob/settings/strategy.js';

const ai = { provider: 'claude-cli', model: 'claude-haiku-5-5', effort: 'max' };
const desktop = (local, mode = 'basic') => ({ local: { selected: 'low', active: 'low', semantic: false, large: false, ...local }, review: { mode, limit: 1 } });
const settings = { engine: 'codex-cli', models: { 'codex-cli': 'gpt-6.2-sol' }, helper: 'codex-cli|gpt-6-luna' };

test('a strategy keeps the services in use and picks only among their own models', () => {
  for (const engine of ASSISTANT_ENGINES) for (const scorer of PROVIDER_IDS) {
    const services = { engine, scorer };
    for (const id of STRATEGIES) {
      const target = strategyFor(id, services);
      if (target.assistant !== undefined) assert.ok(belongsTo(engine, target.assistant), `${engine} ${target.assistant}`);
      if (target.scoring !== undefined) assert.ok(belongsTo(scorer, target.scoring));
      if (target.helper !== 'off') assert.equal(helperChoice(target.helper, engine)?.engine, engine);
      assert.deepEqual(Object.keys(target).sort(), ['assistant', 'helper', 'scoring'], 'the tier and the review stay as they are');
      // Set as the strategy says, it is the one shown as chosen, for every pair of services.
      const now = { ...target, assistant: target.assistant ?? 'own', scoring: target.scoring ?? 'own' };
      assert.equal(strategyOf(now, services, id), id);
    }
  }
});

test('what is set now is named, and any part of it may differ', () => {
  const services = { engine: 'codex-cli', scorer: 'claude-cli' };
  const now = strategyNow({ ai, settings, desktop: desktop({ selected: 'ultra', active: 'ultra', semantic: true }) });
  assert.equal(strategyOf(now, services), 'balanced');
  for (const part of [{ assistant: 'gpt-6.1-sol' }, { helper: 'off' }, { scoring: 'claude-opus-4-8' }]) assert.equal(strategyOf({ ...now, ...part }, services), 'custom');
  // The tier and the review are the user's own: no strategy depends on them.
  for (const part of [{ tier: 'persistent' }, { tier: 'low' }, { mode: 'smart' }]) assert.equal(strategyOf({ ...now, ...part }, services), 'balanced');
  // The app's first state: the experience search is chosen but not there yet.
  assert.equal(strategyNow({ ai, settings, desktop: desktop({ selected: 'ultra' }) }).tier, 'low');
  // While it is being checked the choice stands.
  assert.equal(strategyNow({ ai, settings, desktop: desktop({ selected: 'ultra', semantic: true }) }).tier, 'ultra');
  // The old form of the helper is the same helper.
  const claude = { engine: 'claude-cli', models: {}, helper: 'claude-haiku-5-5' };
  assert.equal(strategyNow({ ai, settings: claude }).helper, 'claude-cli|claude-haiku-5-5');
  // In a plain browser there is no tier and no review, and the rest still decides.
  const plain = strategyNow({ ai, settings });
  assert.equal(strategyOf(plain, services), 'balanced');
  // A service's own default is its recommended model where Dayjob knows it.
  assert.deepEqual(strategyChanges({ scoring: 'claude-opus-5-6' }, { scoring: '' }, { engine: 'codex-cli', scorer: 'anthropic-api' }), {});
  assert.deepEqual(strategyChanges({ scoring: 'claude-opus-5-6' }, { scoring: '' }, { engine: 'codex-cli', scorer: 'claude-cli' }), { scoring: 'claude-opus-5-6' });
});

test('only what differs is saved, where its own row saves it', () => {
  const services = { engine: 'codex-cli', scorer: 'claude-cli' };
  const now = strategyNow({ ai, settings, desktop: desktop({ selected: 'ultra', active: 'ultra', semantic: true }) });
  const change = strategyChanges(strategyFor('accurate', services), now, services);
  assert.deepEqual(change, { assistant: 'gpt-6.3-astra', helper: 'off', scoring: 'claude-opus-5-6' });
  assert.deepEqual(strategyPatches(change, { ai, engine: 'codex-cli', policy: { mode: 'basic', daily: 9 } }), {
    scoring: { provider: 'claude-cli', model: 'claude-opus-5-6', effort: 'max' },
    assistant: { models: { 'codex-cli': 'gpt-6.3-astra' }, helper: 'off' },
    desktop: [],
  });
  assert.deepEqual(strategyPatches({ mode: 'smart' }, { ai, engine: 'codex-cli', policy: { mode: 'basic', daily: 9 } }).desktop, [{ type: 'policy', settings: { mode: 'smart', daily: 9 } }]);
  assert.deepEqual(strategyPatches({ tier: 'low' }, { ai, engine: 'codex-cli' }), { scoring: null, assistant: null, desktop: [{ type: 'models', operation: 'select', tier: 'low' }] });
});

test('the last mix of one\'s own is kept for the two services it belongs to', () => {
  const box = new Map();
  const storage = { getItem: key => box.get(key) ?? null, setItem: (key, value) => box.set(key, value) };
  const services = { engine: 'codex-cli', scorer: 'claude-cli' };
  assert.equal(ownMix(services, storage), null);
  const mix = { assistant: 'gpt-6-luna', helper: 'off', scoring: 'claude-haiku-5-5' };
  keepMix({ ...mix, tier: 'ultra', mode: 'smart' }, services, storage);
  assert.deepEqual(ownMix(services, storage), mix);
  assert.equal(ownMix({ ...services, engine: 'claude-cli' }, storage), null);
  storage.setItem('dayjob-own-models:codex-cli|claude-cli', '{"assistant":1}');
  assert.equal(ownMix(services, storage), null);
  assert.equal(ownMix(services, undefined), null);
  keepMix(mix, services, undefined);
});
