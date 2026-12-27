import { useState } from 'react';
import { PROVIDERS, effortFor } from '../../server/jobs/scoring/models.mjs';

// A draft holds just the edited fields. A new bootstrap (including a change by
// the assistant) supplies everything else, down to individual formula weights.
const group = value => value && typeof value === 'object' && !Array.isArray(value);

export function changes(stored, form) {
  const patch = {};
  for (const [key, value] of Object.entries(form)) {
    if (group(value)) {
      const child = changes(stored[key] || {}, value);
      if (Object.keys(child).length) patch[key] = child;
    } else if (stored[key] !== value) patch[key] = value;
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

export function useSettingsDraft(stored) {
  const [edits, setEdits] = useState({});
  const form = withEdits(stored, edits);
  const edit = values => setEdits(current => {
    const patch = typeof values === 'function' ? values(withEdits(stored, current)) : values;
    return changes(stored, { ...current, ...patch });
  });
  const set = (key, value) => edit({ [key]: value });
  // A save can finish after the next keystroke. Only retire the edits it sent.
  const saved = () => setEdits(current => changes(edits, current));
  return { form, edit, set, saved };
}

// A provider switch across families must discard the incompatible model.
// The command paths and the scoring rules never belong to this patch.
export function modelPatch(ai, key, value) {
  if (key === 'effort') return { effort: value };
  const provider = key === 'provider' ? value : ai.provider;
  const sameFamily = PROVIDERS[provider].family === PROVIDERS[ai.provider].family;
  const model = key === 'model' ? value.trim() : sameFamily ? ai.model : '';
  const effort = effortFor(provider, model, ai.effort);
  return changes(ai, { provider, model, effort });
}

export function scorePatch(stored, form, formula) {
  const { language, scoreMode, parallel, maxPerRun, readSkills } = form;
  const ai = changes(stored, { language, scoreMode, parallel: Number(parallel), maxPerRun: Number(maxPerRun), ...formula });
  // The API validates the six weights together, so send the entire current
  // set only when a weight was edited. The cap and adjustment are independent.
  if (ai.scoreWeights) ai.scoreWeights = formula.scoreWeights;
  return { ...(Object.keys(ai).length ? { ai } : {}), ...(readSkills !== stored.readSkills ? { skills: { model: readSkills } } : {}) };
}
