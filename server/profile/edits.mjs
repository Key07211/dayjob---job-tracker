import { isDeepStrictEqual } from 'node:util';
import { HttpError } from '../http.mjs';
import { mergeProfile } from '../jobs/applicant.mjs';
import { settingsPatch } from '../validation.mjs';

export const CHANGED = 'This was changed again afterwards, so it cannot be put back automatically.';

// Read the latest profile after extraction. A single patch gives the review
// service one revision and leaves unrelated answers and confirmations alone.
export function saveProfile(repo, input, options) {
  const stored = repo.getSettings().applicant;
  const change = mergeProfile(stored, input, options);
  const patch = settingsPatch({ applicant: change.after });
  change.after = patch.applicant;
  const settings = Object.keys(change.after).length ? repo.updateSettings(patch) : null;
  return { change, settings };
}

export function undoProfile(repo, { before, after }) {
  const object = value => value && typeof value === 'object' && !Array.isArray(value);
  const keys = object(before) ? Object.keys(before) : [];
  const patch = settingsPatch({ applicant: before });
  if (!keys.length || !object(after) || Object.keys(after).length !== keys.length
    || keys.some(key => !Object.hasOwn(after, key) || !Object.hasOwn(patch.applicant, key))) {
    throw new HttpError(400, 'Give the same application profile fields before and after the change.');
  }
  const stored = repo.getSettings().applicant;
  if (keys.some(key => !isDeepStrictEqual(stored[key], after[key]))) throw new HttpError(409, CHANGED);
  return repo.updateSettings(patch);
}
