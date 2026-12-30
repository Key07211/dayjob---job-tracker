import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { transformSync } from 'esbuild';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { parse } from 'node-html-parser';
import { DEFAULT_SETTINGS } from '../server/jobs/repository.mjs';

// Server rendering runs no effects. Supply the desktop snapshot at the
// control hook so these tests exercise the loaded screens, including stale
// results from a previous opt-in.
globalThis.window = { dayjobDesktop: { applicationSettings: () => {} } };
globalThis.localStorage = { getItem: () => 'en' };
registerHooks({
  load(url, context, next) {
    if (url.endsWith('/application/control.js')) {
      const source = `export { reasonText } from '../server-text.js';
        export const desktopReview = () => window.dayjobDesktop.applicationSettings;
        export const useControl = () => ({ data: window.snapshot });`;
      return { format: 'module', source, shortCircuit: true };
    }
    if (!url.endsWith('.jsx')) return next(url, context);
    const source = transformSync(readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'esm' }).code;
    return { format: 'module', source, shortCircuit: true };
  },
});
const { I18nProvider } = await import('../src/i18n.jsx');
const { TierDeck } = await import('../src/dayjob/application/Tiers.jsx');
const { ReviewSettings, ReviewStatus } = await import('../src/dayjob/application/ReviewSettings.jsx');
const { ResumeView } = await import('../src/dayjob/ResumeView.jsx');
const { combination } = await import('../src/dayjob/application/review-mode.js');
const { ASSISTANT_ENGINES } = await import('../server/jobs/scoring/models.mjs');
test('summary distinguishes all assistant channels, confirmed plans, unknown CLI sign-ins and separate API accounts', () => {
  for (const service of ASSISTANT_ENGINES) {
    const assistant = { service, model: '' };
    const rows = (mode, billing) => combination((zh, en) => en, 'ultra', { ...assistant, mode },
      assistant, { [service]: { billing } }).map(pair => pair[1]);
    const basic = rows('basic', 'unknown');
    assert.equal(basic[0], 'Ultra');
    assert.equal(basic[3], 'Not used');
    assert.equal(basic[5], 'None');
    const smart = rows('smart', 'unknown');
    assert.equal(smart[4], 'Not needed');
    if (service.endsWith('-api')) {
      assert.match(smart[3], /assistant’s API/);
      assert.match(smart[5], /charged to the assistant/);
    } else {
      assert.match(smart[5], /Depends/);
      assert.equal(rows('smart', 'subscription')[5], 'Not needed');
      assert.match(rows('smart', 'api')[5], /CLI/);
    }
    const other = combination((zh, en) => zh, 'low', { service: 'openai-api', mode: 'independent', model: '' }, assistant);
    if (service !== 'openai-api') assert.match(other[4][1], /需要/);
    assert.match(other[5][1], /计入/);
  }
});
function render(View, review = false) {
  window.snapshot = {
    review: { mode: review ? 'independent' : 'basic', service: 'claude-cli', organize: false, model: '', organizer: '', daily: 1, limit: 1 },
    profile: { pending: [], confirmed: [], unverified: [], mode: 'manual' },
    keys: {},
    usage: { spent: 0, held: 0, unknown: 1, phases: [] },
    issues: { pending: [], blocked: [{ rule: 'city', reason: 'RULE_QUARANTINED', hits: 3 }] },
    last: { code: 'REVIEW_UNAVAILABLE' },
  };
  const boot = { settings: DEFAULT_SETTINGS, scoring: {}, resumes: [], transcripts: [] };
  return parse(renderToStaticMarkup(createElement(I18nProvider, null, createElement(View, { boot, focus: 'applicant' }))));
}

test('the local tier screen describes optional review and never requires a paid check', () => {
  const text = render(TierDeck).querySelector('.dj-tier-note').text;
  assert.ok(/optional/i.test(text) && /off by default/i.test(text) && /never submits/i.test(text));
  assert.ok(!/required|applies to every tier|API charges/i.test(text));
});

test('review-off settings hide stale failures, pauses, payment prompts and mandatory review wording', () => {
  const settings = render(ReviewSettings).text;
  assert.equal(render(ReviewSettings).querySelectorAll('[name=review-mode]').length, 3);
  assert.equal(render(ReviewSettings).querySelectorAll('input[type=number]').length, 0);
  assert.equal(render(ReviewSettings, true).querySelectorAll('input[type=number]').length, 2);
  const status = render(ReviewStatus).text;
  assert.ok(/off by default/i.test(settings));
  assert.ok(!/paused|review required|all tiers|enable and configure|API charges apply|add the matching|unresolved charges/i.test(settings + status));
  assert.ok(/rule to check/i.test(render(ReviewStatus, true).text));
});

test('the desktop profile shows both f8daefb questions and no extra review section while off', () => {
  const off = render(ResumeView);
  assert.ok(off.text.includes('Authorized to work') && off.text.includes('Need visa sponsorship'));
  assert.ok(!off.querySelector('[data-profile-sync]'));
  const on = render(ResumeView, true);
  assert.ok(on.querySelector('[data-profile-sync]'));
  assert.ok(!on.text.includes('Need visa sponsorship'));
});
