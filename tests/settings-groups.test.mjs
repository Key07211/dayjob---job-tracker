import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { registerHooks } from 'node:module';
import { transformSync } from 'esbuild';
import { createElement, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse } from 'node-html-parser';
import { DEFAULT_SETTINGS } from '../server/jobs/repository.mjs';
import { settingsPatch } from '../server/validation.mjs';
import { memoryRepo } from './helpers.mjs';
import { changes, modelPatch, scorePatch, useSettingsDraft } from '../src/dayjob/settings-draft.js';
import { settingsSteps } from '../src/dayjob/guide/steps.js';

// Render the actual settings tree, including the desktop-only controls, without
// a browser. No effects run. The one assistant read has an in-memory answer.
registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context);
    const source = transformSync(fs.readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'esm' }).code;
    return { format: 'module', source, shortCircuit: true };
  },
});
globalThis.window = { dayjobDesktop: { vault: {}, browser: {}, updates: {} } };
Object.defineProperty(globalThis, 'localStorage', { value: { getItem: key => key === 'dayjob-language' ? 'en' : null } });
globalThis.fetch = async (url, { method }) => {
  assert.equal(url, '/api/assistant');
  assert.equal(method, 'GET');
  return { ok: true, json: async () => ({
    settings: { engine: 'claude-cli', models: { 'claude-cli': '', 'anthropic-api': '' }, helper: 'off', parallel: 3, apply: 'confirm' },
    models: [], defaultModels: {}, engines: { 'claude-cli': { available: true, detail: 'Test' } },
    browser: true, memory: [], runs: [],
  }) };
};
const { I18nProvider } = await import('../src/i18n.jsx');
const { assistant } = await import('../src/dayjob/assistant/store.js');
const { SettingsView } = await import('../src/dayjob/SettingsView.jsx');
const { ResumeView } = await import('../src/dayjob/ResumeView.jsx');
const { formulaForm, formulaFrom } = await import('../src/dayjob/ScoreFormula.jsx');
await assistant.refresh();

function render(View, ai = {}, focus = null) {
  const settings = { ...DEFAULT_SETTINGS, ai: { ...DEFAULT_SETTINGS.ai, ...ai } };
  const scoring = { provider: settings.ai.provider, available: false, signedOut: true, detail: 'Test' };
  const boot = { settings, scoring, sites: [], searches: [], resumes: [], transcripts: [] };
  const props = { boot, focus, focusAt: 2, update: { status: 'idle', version: 'test' } };
  return parse(renderToStaticMarkup(createElement(I18nProvider, null, createElement(View, props))));
}

test('the four jumps lead to the four headings, with the settings guide in actual page order', () => {
  const page = render(SettingsView);
  const jumps = page.querySelectorAll('.settings-jumps button');
  const groups = page.querySelectorAll('.settings-group');
  assert.deepEqual(jumps.map(button => button.getAttribute('aria-controls')), ['ai', 'search', 'applying', 'app']);
  assert.deepEqual(groups.map(group => group.id), jumps.map(button => button.getAttribute('aria-controls')));
  assert.deepEqual(groups.map(group => group.querySelector('.group-heading').text), jumps.map(button => button.text));
  const order = [['models', 'scoring', 'keys', 'accounts', 'spend', 'mcp'], ['daily', 'sources', 'jobspy', 'tracking', 'notify'],
    ['assistant', 'memory', 'vault', 'browser'], ['look', 'sound', 'close', 'updates']];
  assert.deepEqual(groups.map(group => [...new Set(group.querySelectorAll('[data-guide]').map(node => node.getAttribute('data-guide')))]), order);
  assert.deepEqual(settingsSteps().map(step => step.id), order.flat());
  for (const id of order.flat()) {
    const hosts = page.querySelectorAll(`[data-guide="${id}"]`).map(node => node.closest('.card-section'));
    assert.ok(hosts[0] && new Set(hosts).size === 1, `one card for ${id}`);
    assert.equal(hosts[0].querySelectorAll(`[data-guide="${id}"] .guide-help`).length +
      (hosts[0].getAttribute('data-guide') === id ? hosts[0].querySelectorAll('.guide-help').length : 0),
      id === 'sources' ? 0 : 1, id);
  }
});

test('all model choices, scoring rules and paths have one home each, with a single scoring submit', () => {
  const page = render(SettingsView, { model: 'example-custom', maxPerRun: 0, parallel: 7 });
  const resume = render(ResumeView, { model: 'example-custom', maxPerRun: 0 });
  function only(card, selector, count = 1) {
    assert.equal(page.querySelectorAll(selector).length, count, selector);
    assert.equal(page.querySelector(card).querySelectorAll(selector).length, count, card + ' ' + selector);
    assert.equal(resume.querySelectorAll(selector).length, 0, 'absent from Resume & profile: ' + selector);
  }
  only('#models', '.model-row', 3);
  only('#models', '.model-saved', 3);
  only('#models', '.model-row [role=combobox]', 6);
  for (const name of ['Provider', 'Scoring model', 'Reasoning effort', 'Assistant engine', 'Assistant model', 'Helper model']) {
    only('#models', `[role=combobox][aria-label="${name}"]`);
  }
  only('#models', '[name=modelId]');
  only('#scoring', '[name=maxPerRun]');
  only('#scoring', '.score-limit [type=checkbox]');
  only('#scoring', '[name=parallel]');
  only('#scoring', '[name=scoreMode]', 3);
  only('#scoring', '.scoring-settings [role=combobox]');
  only('#scoring', '.score-formula');
  only('#scoring', '.formula-row input', 6);
  only('#scoring', '.formula-cap input', 2);
  only('#scoring', '[data-skills-model=switch]');
  only('#scoring', '[data-fx=sparkle]');
  only('#accounts', '[name=claudeCommand]');
  only('#accounts', '[name=codexCommand]');
  only('#accounts', '[data-claude-sign-in]');
  assert.equal(page.querySelector('#scoring').querySelectorAll('button[type=submit]').length, 1);
  assert.equal(page.querySelector('#models').querySelectorAll('button[type=submit]').length, 0);
  assert.equal(page.querySelector('[name=parallel]').getAttribute('value'), '7');
  assert.ok(page.querySelector('.score-limit [type=checkbox]').hasAttribute('checked'));
  assert.match(resume.querySelector('.resume-scoring').text, /example-custom.*No limit per run.*Settings → AI/);
  assert.match(render(ResumeView, { provider: 'openai-api', maxPerRun: 19 }).querySelector('.resume-scoring').text, /GPT-6.1 Sol.*19 per run/);
});

test('existing settings links have unique destinations and the memory link opens its folded editor', () => {
  for (const [id, owner] of Object.entries({ 'api-keys': 'accounts', 'api-spend': 'accounts', assistant: 'assistant', 'assistant-memory': 'assistant', vault: 'vault' })) {
    const page = render(SettingsView, {}, id);
    const targets = page.querySelectorAll('#' + id);
    assert.equal(targets.length, 1, id);
    assert.equal(targets[0].closest('.card-section').id, owner, id);
    assert.equal(page.querySelectorAll('.memory-add').length, id === 'assistant-memory' ? 1 : 0, id);
  }
  assert.match(fs.readFileSync('src/dayjob/SettingsView.jsx', 'utf8'), /getElementById\(focus\)\?\.scrollIntoView[\s\S]*?\[focus, focusAt, ready\]/);
});

// Start both edits from the same old bootstrap and run the real validation
// on each request, regardless of which write finishes first.
for (const first of ['models', 'scoring']) {
  test(`saving ${first} first cannot roll back another card`, t => {
    const { db, repo } = memoryRepo();
    t.after(() => db.close());
    const original = repo.updateSettings({ ai: { model: 'claude-opus-5-6', effort: 'max', maxPerRun: 27, parallel: 2, claudeCommand: 'old' } }).ai;
    const stored = { ...original, readSkills: false };
    const form = { ...stored, maxPerRun: 0, parallel: '6', scoreMode: 'saved', language: 'en', readSkills: true, blockerCap: '51' };
    const models = { ai: modelPatch(original, 'model', '  custom-test  ') };
    const scoring = scorePatch(stored, form, formulaFrom(form));
    assert.deepEqual(scoring, { ai: { maxPerRun: 0, parallel: 6, scoreMode: 'saved', language: 'en', blockerCap: 51 }, skills: { model: true } });
    assert.deepEqual(models, { ai: { model: 'custom-test' } });
    const writes = first === 'models' ? [models, scoring] : [scoring, models];
    repo.updateSettings({ ai: { claudeCommand: 'new', effort: 'low', scoreAdjust: 9 } });
    for (const patch of writes) repo.updateSettings(settingsPatch(patch));
    const server = repo.getSettings();
    assert.deepEqual(server.ai, { ...original, ...scoring.ai, model: 'custom-test', claudeCommand: 'new', effort: 'low', scoreAdjust: 9 });
    assert.equal(server.skills.model, true);
  });
}

test('provider and model switches only reset incompatible choices', () => {
  const ai = { ...DEFAULT_SETTINGS.ai, model: 'claude-opus-5-6', effort: 'high', maxPerRun: 0 };
  assert.deepEqual(modelPatch(ai, 'provider', 'anthropic-api'), { provider: 'anthropic-api' });
  assert.deepEqual(modelPatch(ai, 'provider', 'codex-cli'), { provider: 'codex-cli', model: '' });
  assert.deepEqual(modelPatch(ai, 'model', 'claude-haiku-4-5'), { model: 'claude-haiku-4-5', effort: '' });
  assert.deepEqual(modelPatch(ai, 'effort', 'low'), { effort: 'low' });
  assert.deepEqual(modelPatch(ai, 'model', ''), { model: '' });
  assert.deepEqual(scorePatch(ai, ai, formulaFrom(ai)), {});
});

test('a live draft keeps typed fields, follows external changes and keeps an edit made while saving', () => {
  const original = { ...formulaForm(DEFAULT_SETTINGS.ai), maxPerRun: 0, parallel: 4, language: 'zh', scoreMode: 'auto', readSkills: false };
  const external = { ...original, scoreWeights: { ...original.scoreWeights, experience: 43 }, parallel: 7, scoreAdjust: 9, readSkills: true };
  function Draft() {
    const [step, advance] = useState(0);
    const draft = useSettingsDraft(step ? external : original);
    if (!step) {
      draft.set('maxPerRun', '17');
      draft.set('scoreWeights', { ...original.scoreWeights, skills: '48' });
      advance(1);
    } else if (step === 1) {
      assert.deepEqual(draft.form, { ...external, maxPerRun: '17', scoreWeights: { ...external.scoreWeights, skills: '48' } });
      assert.deepEqual(scorePatch(external, draft.form, formulaFrom(draft.form)), { ai: { maxPerRun: 17, scoreWeights: { ...external.scoreWeights, skills: 48 } } });
      draft.set('maxPerRun', '172');
      draft.saved();
      advance(2);
    } else assert.deepEqual(changes(external, draft.form), { maxPerRun: '172' });
    return null;
  }
  renderToStaticMarkup(createElement(Draft));
});

test('neither language points back to the old resume page for scoring or models', () => {
  const old = /简历与\s*AI|简历与打分|Resume\s*&(?:amp;)?\s*(?:AI|scoring)\b|简历与资料(?:”里?的?|\s*→\s*)(?:模型|评分公式|打分|用量|AI 打分)|Resume & profile\s*→\s*(?:Models?|Scoring|Usage|AI scoring)|Settings → Assistant → Helper model|设置 → 助手 → 跑腿模型/i;
  function check(file) {
    if (fs.statSync(file).isDirectory()) {
      for (const item of fs.readdirSync(file)) if (item !== 'out') check(path.join(file, item));
    } else if (/\.(?:[cm]?jsx?|css|html|md|ya?ml)$/.test(file)) {
      const hit = old.exec(fs.readFileSync(file, 'utf8'));
      assert.equal(hit?.[0], undefined, file);
    }
  }
  for (const file of ['src', 'server', 'integrations', 'desktop', 'sim', 'docs', 'README.md', 'README.en.md', '.github/workflows']) check(file);
});
