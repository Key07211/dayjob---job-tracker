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
import { changes, modelPatch, scorePatch, searchForm, searchPatch, useSettingsDraft } from '../src/dayjob/settings-draft.js';
import { matchOptions } from '../src/dayjob/low-score.js';
import { guideScreen, screenFor } from '../src/dayjob/settings-screens.js';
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
globalThis.window = { dayjobDesktop: { vault: {}, browser: {}, updates: {}, mailboxSettings: async () => ({source:'claude'}) } };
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
const { SettingsMenu, SettingsView } = await import('../src/dayjob/SettingsView.jsx');
const { ResumeView } = await import('../src/dayjob/ResumeView.jsx');
const { formulaForm, formulaFrom } = await import('../src/dayjob/ScoreFormula.jsx');
await assistant.refresh();

function render(View, ai = {}, focus = null, apiKeys = []) {
  const settings = { ...DEFAULT_SETTINGS, apiKeys, ai: { ...DEFAULT_SETTINGS.ai, ...ai } };
  const scoring = { provider: settings.ai.provider, available: false, signedOut: true, detail: 'Test' };
  const boot = { settings, scoring, sites: [], searches: [], resumes: [], transcripts: [] };
  const props = { boot, focus, focusAt: 2, update: { status: 'idle', version: 'test' } };
  return parse(renderToStaticMarkup(createElement(I18nProvider, null, createElement(View, props))));
}

test('only compatible accounts show context size and small contexts warn about application forms', () => {
  const row = (service, contextSize) => render(SettingsView, {}, 'api-keys', [{ service, contextSize, id: 'example', hint: '…' }]).querySelector('.key-row');
  const input = account => account.querySelector('[name=contextSize]');
  assert.equal(input(row('gemini', 32000)), null);
  const blank = input(row('compatible'));
  assert.deepEqual(['type', 'min', 'max', 'step', 'placeholder'].map(key => blank.getAttribute(key)), ['number', '32000', '2000000', '1', '128000']);
  assert.equal(blank.hasAttribute('required'), false);
  const small = row('compatible', 63999);
  assert.equal(input(small).getAttribute('value'), '63999');
  assert.match(small.text, /Context size/);
  assert.match(small.text, /Filling in applications.*64,000/);
  assert.doesNotMatch(row('compatible', 64000).text, /Filling in applications/);
});

test('the four groups lead to all fourteen screens, with the settings guide in actual page order', () => {
  const page = render(SettingsView);
  const groups = page.querySelectorAll('.settings-menu section');
  const ids = [['models', 'scoring', 'accounts', 'mcp'], ['daily', 'tracking', 'notify'], ['assistant', 'vault', 'browser'], ['look', 'performance', 'sound', 'background']];
  assert.deepEqual(groups.map(group => group.querySelector('h2').id), ['group-ai', 'group-search', 'group-applying', 'group-app']);
  assert.deepEqual(groups.map(group => group.querySelector('h2').text), ['AI', 'Search & alerts', 'Assistant & applications', 'App']);
  assert.deepEqual(groups.map(group => group.querySelectorAll('button').map(button => button.getAttribute('aria-controls'))), ids.map(row => row.map(id => 'screen-' + id)));
  assert.deepEqual(page.querySelectorAll('.settings-screen').map(node => node.getAttribute('data-screen')), ids.flat());
  for (const row of page.querySelectorAll('.settings-menu button')) {
    const screen = page.querySelector('#' + row.getAttribute('aria-controls'));
    assert.equal(screen.querySelector('h2').text, row.text);
    assert.equal(screen.childNodes[0].tagName, 'H2', 'the page title comes before its rows');
    assert.ok(row.querySelector('.set-tile svg'));
  }
  assert.equal(page.querySelector('.settings-menu [aria-current=page]').getAttribute('aria-controls'), 'screen-models');
  assert.equal(page.querySelectorAll('.settings-screen:not([hidden])').length, 1);
  const order = [['models', 'scoring', 'keys', 'accounts', 'spend', 'mcp'], ['daily', 'sources', 'jobspy', 'tracking', 'notify'],
    ['assistant', 'memory', 'vault', 'browser'], ['look', 'performance', 'sound', 'close', 'updates']];
  assert.deepEqual(ids.map(row => row.flatMap(id => [...new Set(page.querySelector('#screen-' + id).querySelectorAll('[data-guide]').map(node => node.getAttribute('data-guide')))])), order);
  for (const step of settingsSteps()) {
    assert.equal(page.querySelector(step.target[0]).closest('.settings-screen').getAttribute('data-screen'), guideScreen(step.id));
  }
  assert.deepEqual(settingsSteps().map(step => step.id), order.flat());
  // A group is on one page only. The question mark is kept for the groups whose names do not explain themselves.
  const asked = ['keys', 'accounts', 'spend', 'jobspy', 'memory', 'close', 'updates'];
  for (const id of order.flat()) {
    const parts = page.querySelectorAll(`[data-guide="${id}"]`);
    assert.equal(new Set(parts.map(node => node.closest('.settings-screen'))).size, 1, `one page for ${id}`);
    const helps = new Set(parts.flatMap(node => node.querySelectorAll('.guide-help')));
    if (id === 'memory') for (const help of page.querySelectorAll('.set-fold .guide-help')) helps.add(help);
    assert.equal(helps.size, asked.includes(id) ? 1 : 0, id);
  }
  assert.equal(page.querySelectorAll('.guide-help').length, asked.length);
});

test('all model choices, scoring rules and paths have one home each, and nothing waits for a Save button', () => {
  const page = render(SettingsView, { model: 'example-custom', maxPerRun: 0, parallel: 7 });
  const resume = render(ResumeView, { model: 'example-custom', maxPerRun: 0 });
  function only(card, selector, count = 1) {
    assert.equal(page.querySelectorAll(selector).length, count, selector);
    assert.equal(page.querySelector(card).querySelectorAll(selector).length, count, card + ' ' + selector);
    assert.equal(resume.querySelectorAll(selector).length, 0, 'absent from Resume & profile: ' + selector);
  }
  only('#models', '.model-row', 3);
  only('#models', '.model-row [role=combobox]', 6);
  for (const name of ['Provider', 'Scoring model', 'Reasoning effort', 'Assistant engine', 'Assistant model', 'Helper model']) {
    only('#models', `[role=combobox][aria-label="${name}"]`);
  }
  only('#models', '[name=modelId]');
  only('#scoring', '[name=maxPerRun]');
  only('#scoring', '.score-limit [type=checkbox]');
  only('#scoring', '[name=parallel]');
  only('#scoring', '[name=lowScore]');
  only('#scoring', '[name=scoreMode]', 3);
  only('#scoring', '.scoring-settings [role=combobox]');
  only('#scoring', '.score-formula');
  only('#scoring', '.formula-row input', 6);
  only('#scoring', '.formula-cap input', 2);
  only('#scoring', '[data-skills-model=switch]');
  only('#scoring', '[data-skills-model=picker][aria-label="Skills model"]');
  only('#scoring', '[data-fx=sparkle]');
  only('#accounts', '[name=claudeCommand]');
  only('#accounts', '[name=codexCommand]');
  only('#accounts', '[data-claude-sign-in]');
  for (const id of ['models', 'scoring', 'daily', 'tracking', 'notify', 'look', 'sound', 'performance']) {
    assert.equal(page.querySelector('#screen-' + id).querySelectorAll('button[type=submit]').length, 0, id);
  }
  assert.equal(page.querySelectorAll('.settings-tools [role=status]').length, 1, 'one place says Saved');
  assert.equal(page.querySelector('[name=parallel]').getAttribute('value'), '7');
  assert.ok(page.querySelector('.score-limit [type=checkbox]').hasAttribute('checked'));
  assert.match(resume.querySelector('.resume-scoring').text, /example-custom.*No limit per run.*Settings → AI/);
  assert.match(render(ResumeView, { provider: 'openai-api', maxPerRun: 19 }).querySelector('.resume-scoring').text, /GPT-6\.2 Sol.*19 per run/);
});

test('the desktop exposes mailbox authorization separately from the code switch and model settings', () => {
  const ui = render(SettingsView, {}, 'assistant');
  const link = ui.querySelector('#screen-assistant [data-mailbox]');
  assert.ok(link);
  assert.ok(link.querySelector('[role=combobox][aria-label="Mailbox connection"]'));
  assert.ok(ui.querySelector('#screen-assistant .mail-codes input[type=checkbox]'));
  assert.equal(ui.querySelector('#screen-models [data-mailbox]'), null);
  assert.doesNotMatch(ui.querySelector('#models').text, /Codex sign-in cannot run|require the Gmail connector/);
  assert.match(ui.querySelector('#models').text, /Gemini CLI/);
});

test('existing settings links have unique destinations and the memory link opens its folded editor', () => {
  for (const [id, owner] of Object.entries({ 'api-keys': 'accounts', 'api-spend': 'accounts', assistant: 'assistant', 'assistant-memory': 'assistant', vault: 'vault' })) {
    const page = render(SettingsView, {}, id);
    const targets = page.querySelectorAll('#' + id);
    assert.equal(targets.length, 1, id);
    assert.equal(targets[0].closest('.settings-screen').getAttribute('data-screen'), owner, id);
    assert.equal(page.querySelectorAll('.memory-add').length, id === 'assistant-memory' ? 1 : 0, id);
  }
  const source = fs.readFileSync('src/dayjob/SettingsView.jsx', 'utf8');
  assert.match(source, /selection.focusAt !== focusAt/);
  assert.match(source, /part.scrollIntoView[\s\S]*?followHeading[\s\S]*?\[selection, waiting\]/);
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

test('every group, screen and deep link opens exactly one screen and selects its own menu row', () => {
  const links = {
    models: ['ai'], scoring: [], accounts: ['api-keys', 'ai-status', 'api-spend'], mcp: [],
    daily: ['search', 'source-quota', 'jobspy'], tracking: [], notify: [],
    assistant: ['applying', 'assistant-memory'], vault: [], browser: ['form-records'],
    look: ['app'], performance: [], sound: [], background: ['close', 'updates'],
  };
  for (const [id, aliases] of Object.entries(links)) {
    for (const link of [id, ...aliases]) {
      assert.equal(screenFor(link), id);
      const page = render(SettingsView, {}, link);
      assert.deepEqual(page.querySelectorAll('.settings-screen:not([hidden])').map(node => node.id), ['screen-' + id], link);
      assert.deepEqual(page.querySelectorAll('.settings-menu [aria-current=page]').map(node => node.getAttribute('aria-controls')), ['screen-' + id], link);
    }
  }
  assert.equal(screenFor('unknown'), undefined);
});

test('each search screen sends only its fields, even when handed all three drafts', () => {
  const boot = { settings: DEFAULT_SETTINGS, sites: [{ id: 'example' }] };
  const stored = Object.assign({}, ...['daily', 'tracking', 'notify'].map(id => searchForm(id, boot)));
  const form = { ...stored, time: '12:45', retentionDays: '63', pythonCommand: 'example', followUpDays: '24', minScore: '86',
    sources: { ...stored.sources, mode: 'count' } };
  assert.deepEqual(searchPatch('daily', stored, form, boot.sites), {
    schedule: { time: '12:45' }, retentionDays: 63, jobspy: { pythonCommand: 'example' }, sources: { mode: 'count' },
  });
  assert.deepEqual(searchPatch('tracking', stored, form), { tracking: { followUpDays: 24 } });
  assert.deepEqual(searchPatch('notify', stored, form), { notifications: { minScore: 86 } });
  assert.deepEqual(searchPatch('notify', stored, { ...stored, minScore: String(stored.minScore) }), {});
});

test('independent drafts and their accessible dots survive a screen change and retire separately', () => {
  const boot = { settings: DEFAULT_SETTINGS, sites: [] };
  function Drafts() {
    const [step, advance] = useState(0);
    const daily = useSettingsDraft(searchForm('daily', boot));
    const notify = useSettingsDraft(searchForm('notify', boot));
    const dirty = { daily: daily.dirty, notify: notify.dirty };
    if (!step) {
      daily.set('retentionDays', '62');
      notify.set('minScore', '81');
    } else if (step === 1) {
      assert.deepEqual(dirty, { daily: true, notify: true });
      notify.saved();
    } else {
      assert.equal(daily.form.retentionDays, '62');
      assert.deepEqual(dirty, { daily: true, notify: false });
      return createElement(SettingsMenu, { current: 'notify', dirty });
    }
    advance(step + 1);
    return null;
  }
  const menu = parse(renderToStaticMarkup(createElement(I18nProvider, null, createElement(Drafts))));
  assert.equal(menu.querySelectorAll('.settings-menu .settings-dot').length, 1);
  assert.equal(menu.querySelector('[aria-controls=screen-daily] .settings-dot').text, 'Unsaved changes');
  assert.equal(menu.querySelector('[aria-controls=screen-notify] .settings-dot'), null);
});

test('reverting a nested numeric field removes the dot and follows the next external value', () => {
  function Draft() {
    const [step, advance] = useState(0);
    const draft = useSettingsDraft({ counts: { example: step === 3 ? 12 : 7 } });
    assert.equal(draft.dirty, step === 1);
    if (step === 3) {
      assert.equal(draft.form.counts.example, 12);
      return null;
    }
    if (step < 2) draft.set('counts', { example: step === 0 ? '16' : '7' });
    advance(step + 1);
    return null;
  }
  renderToStaticMarkup(createElement(Draft));
});

test('the shared skills controls write only changed preferences and leave the dictionary intact', t => {
  const { db, repo } = memoryRepo();
  t.after(() => db.close());
  const page = render(SettingsView, {}, 'scoring');
  for (const key of ['line', 'source']) assert.equal(page.querySelectorAll('#scoring [data-pick=' + key + ']').length, 1);
  const settings = repo.getSettings();
  const stored = { ...settings.ai, ...formulaForm(settings.ai), readSkills: settings.skills.model, line: settings.skills.line, source: settings.skills.source };
  const patch = scorePatch(stored, { ...stored, line: 10, source: 'model' }, formulaFrom(stored));
  assert.deepEqual(patch, { skills: { line: 10, source: 'model' } });
  const before = repo.updateSettings({ skills: { hidden: ['example'] } }).skills;
  assert.deepEqual(repo.updateSettings(settingsPatch(patch)).skills, { ...before, ...patch.skills });
});

test('Scoring saves the low-score line alone as a whole number', () => {
  const page = render(SettingsView, { lowScore: 68 }, 'scoring');
  const input = page.querySelector('#scoring [name=lowScore]');
  assert.deepEqual(['type', 'min', 'max', 'step', 'value'].map(key => input.getAttribute(key)), ['number', '1', '100', '1', '68']);
  assert.ok(input.hasAttribute('required'));
  assert.match(input.closest('label').text, /Low-score line/);
  const ai = DEFAULT_SETTINGS.ai;
  const patch = scorePatch(ai, { ...ai, lowScore: '68' }, formulaFrom(ai));
  assert.deepEqual(settingsPatch(patch), { ai: { lowScore: 68 } });
  assert.deepEqual(scorePatch(ai, { ...ai, lowScore: '60' }, formulaFrom(ai)), {});
});

test('Today offers one named low-score filter even if the line coincides with a preset', () => {
  for (const language of [0, 1]) {
    const t = (...pair) => pair[language];
    const named = t('≥ 低分线', '≥ low-score line');
    const presets = ['', '65', '75', '85'];
    assert.deepEqual(matchOptions(null, t).map(option => option.value), presets);
    for (const score of [1, 60, 65, 72, 75, 85, 100]) {
      const options = matchOptions(score, t);
      assert.deepEqual(options.map(option => option.value), [...new Set([...presets, String(score)])].sort((a, b) => a - b));
      const matches = options.filter(option => option.label.startsWith(named));
      assert.equal(matches.length, 1);
      assert.equal(matches[0].value, String(score));
      assert.ok(matches[0].label.includes(String(score)));
    }
  }
});

test('three tiers start with Ultra selected while the actual runtime stays on rules until installed', () => {
  const view=render(SettingsView,{},'performance');
  const controls=view.querySelectorAll('#screen-performance [data-tier]');
  assert.deepEqual(controls.map(button=>button.getAttribute('data-tier')),['low','ultra','persistent']);
  assert.equal(view.querySelector('#screen-performance [aria-checked=true]').getAttribute('data-tier'),'ultra');
  assert.equal(view.querySelector('#screen-performance [data-running]').getAttribute('data-running'),'low');
});

test('the selected groove, running arm and download indicator reflect three independent states', async () => {
  const { TierDeck } = await import('../src/dayjob/application/Tiers.jsx');
  const deck = patch => {
    const state = { selected: 'persistent', active: 'low', semantic: false, large: false, bytes: 135390915,
      progress: { bytes: 67695458, total: 135390915 }, ...patch };
    return parse(renderToStaticMarkup(createElement(I18nProvider, null, createElement(TierDeck, { state }))));
  };
  const request = deck({ progress: null });
  assert.equal(request.querySelector('[aria-checked=true]').getAttribute('data-tier'), 'persistent');
  assert.equal(request.querySelector('[data-vm=arm]').getAttribute('transform'), 'rotate(97)');
  assert.equal(request.querySelector('.dj-vm-arc'), null);

  const downloading = deck({ busy: true, stage: 'embedding' });
  const paused = deck({ paused: true, stage: '' });
  for (const view of [downloading, paused]) {
    const progress = view.querySelector('.dj-vm-arc');
    assert.equal(progress.getAttribute('r'), '65', 'the E5 download stays on the middle groove');
    assert.equal(progress.getAttribute('stroke-dasharray'), '50 100');
    assert.equal(view.querySelector('[data-vm=arm]').getAttribute('transform'), 'rotate(97)');
  }
  const high = deck({ paused: true, semantic: true, active: 'ultra', progress: { bytes: 750, total: 2500 } });
  assert.equal(high.querySelector('.dj-vm-arc').getAttribute('r'), '40');
  assert.equal(high.querySelector('[data-vm=arm]').getAttribute('transform'), 'rotate(107.3)');
  assert.equal(deck({ active: 'persistent', semantic: true, large: true, progress: null })
    .querySelector('[data-vm=arm]').getAttribute('transform'), 'rotate(118.3)');
});

test('a saved tier is not a click, and each explicit case has a fixed instrument badge', async () => {
  const { TierDeck } = await import('../src/dayjob/application/Tiers.jsx');
  const deck = (selected, demoTier = '', active = true) => {
    const state = { selected, active: 'low', semantic: false, large: false };
    return parse(renderToStaticMarkup(createElement(I18nProvider, null,
      createElement(TierDeck, { state, demoTier, active }))));
  };
  for (const [tier, instrument] of [['low', 'acoustic'], ['ultra', 'electric'], ['persistent', 'drums']]) {
    const idle = deck(tier);
    assert.ok(idle.querySelector('[data-case=low][data-engaged=false]'));
    assert.equal(idle.querySelector('[data-case-pulse]'), null);
    assert.ok(idle.querySelector('.dj-vm [data-instrument=acoustic]'));
    assert.equal(idle.querySelector('[aria-checked=true]').getAttribute('data-tier'), tier);

    const click = { id: 'demo-1', tier, previous: 'low' };
    const clicked = deck(tier, click);
    assert.ok(clicked.querySelector('[data-case=' + tier + '][data-engaged=true]'));
    assert.equal(clicked.querySelectorAll('[data-case-pulse]').length, 1);
    // The turntable shows the one chosen; the three tiles always show their own.
    assert.equal(clicked.querySelectorAll('.dj-vm [data-instrument]').length, 1);
    assert.ok(clicked.querySelector('.dj-vm [data-instrument=' + instrument + ']'));
    assert.ok(clicked.querySelector('[data-tier=' + tier + '] [data-instrument=' + instrument + ']'));
    assert.ok(clicked.querySelector('[data-case-front] [data-vm=disc]'));
    assert.equal(clicked.querySelector('[data-vm=arm]').getAttribute('transform'), 'rotate(97)');
    const downgraded = deck(tier === 'low' ? 'ultra' : 'low', click);
    assert.ok(downgraded.querySelector('[data-case=low][data-engaged=false]'));
    assert.equal(downgraded.querySelector('[data-case-pulse]'), null);
    const inactive = deck(tier, click, false);
    assert.ok(inactive.querySelector('[data-engaged=false]'));
    assert.equal(inactive.querySelector('[data-case-pulse]'), null);
  }
});
