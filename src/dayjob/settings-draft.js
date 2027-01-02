import { createContext, useContext, useId, useLayoutEffect, useState } from 'react';
import { PROVIDERS, effortFor, belongsTo } from '../../server/jobs/scoring/models.mjs';
import { COUNT_MAX, SHARE_MAX, TOTAL_MAX, countOf, shareOf, totalOf } from '../../server/jobs/source-quota.mjs';

// Several independent forms (and several key rows) can share a screen.
// Only flags reach the menu, never draft text.
export const DraftScreen = createContext(null);
export function useDirty(dirty) {
  const report = useContext(DraftScreen);
  const id = useId();
  useLayoutEffect(() => {
    if (!dirty || !report) return;
    report(id, true);
    return () => report(id, false);
  }, [report, id, dirty]);
}

// A draft holds just the edited fields. A new bootstrap (including a change by
// the assistant) supplies everything else, down to individual formula weights.
const group = value => value && typeof value === 'object' && !Array.isArray(value);

// HTML number inputs emit strings. Typing the stored number back removes
// the edit, including inside source quotas and formula weights.
export function changes(stored, form) {
  const patch = {};
  for (const [key, value] of Object.entries(form)) {
    if (group(value)) {
      const child = changes(stored[key] || {}, value);
      if (Object.keys(child).length) patch[key] = child;
    } else if (stored[key] !== value && !(typeof stored[key] === 'number' && String(stored[key]) === value)) {
      patch[key] = value;
    }
  }
  return patch;
}

export function withEdits(stored, edits) {
  const form = { ...stored };
  for (const [key, value] of Object.entries(edits)) {
    form[key] = group(value) ? withEdits(stored[key], value) : value;
  }
  return form;
}

// quiet: the form saves by itself (settings/autosave.js) and says when something waits.
export function useSettingsDraft(stored, { quiet = false } = {}) {
  const [edits, setEdits] = useState({});
  const form = withEdits(stored, edits);
  const edit = values => setEdits(current => {
    const patch = typeof values === 'function' ? values(withEdits(stored, current)) : values;
    return changes(stored, { ...current, ...patch });
  });
  const set = (key, value) => edit({ [key]: value });
  // A save can finish after the next keystroke. Only retire the edits it sent.
  const saved = () => setEdits(current => changes(edits, current));
  const dirty = Object.keys(changes(stored, edits)).length > 0;
  useDirty(dirty && !quiet);
  return { form, edit, set, saved, dirty };
}

// A provider switch across families must discard the incompatible model.
// The command paths and the scoring rules never belong to this patch.
export function modelPatch(ai, key, value) {
  if (key === 'effort') return { effort: value };
  const provider = key === 'provider' ? value : ai.provider;
  const sameFamily = PROVIDERS[provider].family === PROVIDERS[ai.provider].family;
  const model = key === 'model' ? value.trim() : sameFamily && belongsTo(provider, ai.model) ? ai.model : '';
  const effort = effortFor(provider, model, ai.effort);
  return changes(ai, { provider, model, effort });
}

export function scorePatch(stored, form, formula) {
  const { language, scoreMode, parallel, maxPerRun, readSkills } = form;
  const ai = changes(stored, { language, scoreMode, parallel: Number(parallel), maxPerRun: Number(maxPerRun), ...formula });
  if (form.lowScore !== undefined && Number(form.lowScore) !== stored.lowScore) ai.lowScore = Number(form.lowScore);
  // The API validates the six weights together, so send the entire current
  // set only when a weight was edited. The cap and adjustment are independent.
  if (ai.scoreWeights) ai.scoreWeights = formula.scoreWeights;
  const skills = changes({ model: stored.readSkills, line: stored.line, source: stored.source },
    { model: readSkills, line: form.line, source: form.source });
  return { ...(Object.keys(ai).length ? { ai } : {}), ...(Object.keys(skills).length ? { skills } : {}) };
}

const wholeNumber = (value, max) => Math.min(max, Math.max(0, Math.round(Number(value)) || 0));
// What the form holds for the boards' numbers, as the whole numbers that are saved.
export const sourceNumbers = (value, siteIds) => ({ mode: value.mode, total: Math.max(1, wholeNumber(value.total, TOTAL_MAX)),
  counts: Object.fromEntries(siteIds.map(site => [site, wholeNumber(value.counts[site], COUNT_MAX)])),
  shares: Object.fromEntries(siteIds.map(site => [site, wholeNumber(value.shares[site], SHARE_MAX)])) });

export function searchForm(screen, { settings, sites }) {
  if (screen === 'tracking') {
    const { followUpDays, ghostDays, checkClosed } = settings.tracking;
    return { followUpDays, ghostDays, checkClosed };
  }
  if (screen === 'notify') {
    const { desktop, minScore } = settings.notifications;
    return { desktop, minScore };
  }
  return {
    scheduleEnabled: settings.schedule.enabled, time: settings.schedule.time, retentionDays: settings.retentionDays,
    pythonCommand: settings.jobspy.pythonCommand, runner: settings.jobspy.runner, jobspyAuto: settings.jobspy.autoUpdate !== false,
    sources: { mode: settings.sources.mode, total: totalOf(settings.sources),
      counts: Object.fromEntries(sites.map(site => [site.id, countOf(settings.sources, site.id)])),
      shares: Object.fromEntries(sites.map(site => [site.id, shareOf(settings.sources, site.id)])) },
  };
}

// Whitelist the fields of one Save button, including when a caller has a
// larger draft. Compare numbers after converting input strings.
export function searchPatch(screen, stored, form, sites) {
  function fields(value) {
    if (screen === 'tracking') return { tracking: { followUpDays: Number(value.followUpDays), ghostDays: Number(value.ghostDays), checkClosed: value.checkClosed } };
    if (screen === 'notify') return { notifications: { desktop: value.desktop, minScore: Number(value.minScore) } };
    if (screen !== 'daily') throw new Error('Unknown search screen');
    return {
      schedule: { enabled: value.scheduleEnabled, time: value.time },
      sources: sourceNumbers(value.sources, sites.map(site => site.id)),
      jobspy: { runner: value.runner, pythonCommand: value.pythonCommand, autoUpdate: value.jobspyAuto },
      retentionDays: Number(value.retentionDays),
    };
  }
  return changes(fields(stored), fields(form));
}
