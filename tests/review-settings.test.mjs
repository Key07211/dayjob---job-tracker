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
function render(View, review = false) {
  window.snapshot = {
    review: { review, organize: false, model: '', organizer: '', daily: 1, limit: 1 },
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
  const status = render(ReviewStatus).text;
  assert.ok(/off by default/i.test(settings));
  assert.ok(!/paused|review required|all tiers|enable and configure|API charges apply|add the matching|unresolved charges/i.test(settings + status));
  assert.ok(/paused rule/i.test(render(ReviewStatus, true).text));
});

test('the desktop profile shows both f8daefb questions and no extra review section while off', () => {
  const off = render(ResumeView);
  assert.ok(off.text.includes('Authorized to work') && off.text.includes('Need visa sponsorship'));
  assert.ok(!off.querySelector('[data-profile-sync]'));
  const on = render(ResumeView, true);
  assert.ok(on.querySelector('[data-profile-sync]'));
  assert.ok(!on.text.includes('Need visa sponsorship'));
});
