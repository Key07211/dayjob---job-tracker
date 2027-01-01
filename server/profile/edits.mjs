import { isDeepStrictEqual } from 'node:util';
import { HttpError } from '../http.mjs';
import { LINK_FIELDS, mergeProfile, profileSpelling, RESUME_FIELDS } from '../jobs/applicant.mjs';
import { settingsPatch } from '../validation.mjs';

export const CHANGED = 'This was changed again afterwards, so it cannot be put back automatically.';

const folded = text => text.normalize('NFKC').toLowerCase().replace(/[‘’]/g, "'").replace(/[‐‑–—]/g, '-');
const literal = char => char.replace(/[$.*+?^{}()|[\]\\]/g, '\\$&');

// Tolerate spaces introduced by text extraction, but require whole words
// (except in unspaced scripts), whole addresses and consecutive phone digits.
function appearsIn(texts, key, value) {
  const spelling = profileSpelling(key, folded(value));
  if (!spelling) return false;
  let pattern;
  if (key === 'phone') {
    const digits = spelling.replace(/\D/g, '');
    if (!digits || /[^\d+.()-]/.test(spelling)) return false;
    pattern = '(?<!\\d)' + [...digits].join('[\\s.()+-]*') + '(?!\\d)';
  } else {
    const words = [...spelling].map(literal).join('\\s*');
    const link = LINK_FIELDS.includes(key) || key === 'linkedin';
    const edge = link || key === 'email' ? '[\\p{L}\\p{N}_@%+-]' : '[\\p{Script=Latin}\\p{N}_]';
    const prefix = link ? '(?:https?://)?(?:www\\.)?' : '';
    const left = link || key === 'email' ? '(?<!\\.)' : '';
    const right = link || key === 'email' || key === 'gpa' ? '(?!\\.[\\p{L}\\p{N}])' : '';
    pattern = left + '(?<!' + edge + ')' + prefix + words + '(?!' + edge + ')' + right;
  }
  const match = new RegExp(pattern, 'u');
  return texts.some(text => match.test(text));
}

function checkResume(repo, input) {
  const forbidden = Object.keys(input).filter(key => !RESUME_FIELDS.includes(key) && !['education', 'experience'].includes(key));
  if (forbidden.length) throw new HttpError(400, 'Only the user can supply these fields: ' + forbidden.join(', ') + '.');
  const texts = repo.listResumes().map(({ id }) => folded(repo.getResume(id, true).text));
  if (!texts.length) throw new HttpError(409, 'Upload a resume first.');
  const missing = [];
  function check(item, keys, prefix = '') {
    for (const key of keys) {
      if (item[key]?.trim() && !appearsIn(texts, key, item[key])) missing.push(prefix + key);
    }
  }
  check(input, ['firstName', 'lastName', 'preferredName', 'email', 'phone', 'linkedin', ...LINK_FIELDS]);
  input.education?.forEach((entry, i) => check(entry, ['school', 'gpa'], 'education[' + (i + 1) + '].'));
  input.experience?.forEach((entry, i) => check(entry, ['company', 'title'], 'experience[' + (i + 1) + '].'));
  if (missing.length) throw new HttpError(400, 'These fields were not found in the saved resumes: ' + missing.join(', ') + '.');
}

function checkEntries(stored, input, overwrite) {
  for (const [list, name] of [['education', 'school'], ['experience', 'company']]) {
    for (const { n, was, remove, ...fields } of input[list] || []) {
      if (n === undefined ? (was !== undefined || remove) : was === undefined) {
        throw new HttpError(400, 'Give both n and was to change or remove a school or job.');
      }
      if (n !== undefined && stored[list][n - 1]?.[name] !== was) {
        throw new HttpError(409, 'The school or company at that number has changed. Read get_profile again.');
      }
      if (remove && !overwrite) throw new HttpError(400, 'A resume fill cannot remove a school or job without permission to replace it.');
      if (!remove && !Object.keys(fields).length) throw new HttpError(400, 'Give at least one field to save.');
    }
  }
}

// Read the latest profile after extraction. A single patch gives the review
// service one revision and leaves unrelated answers and confirmations alone.
export function saveProfile(repo, input, { from = 'resume', replace = false } = {}) {
  const stored = repo.getSettings().applicant;
  checkEntries(stored, input, from === 'user' || replace);
  if (from === 'resume') checkResume(repo, input);
  const change = mergeProfile(stored, input, { from, replace });
  const patch = settingsPatch({ applicant: change.after });
  for (const key of Object.keys(change.after)) {
    const value = patch.applicant[key];
    if (Array.isArray(value) && value.length !== change.after[key].length) {
      throw new HttpError(400, 'A school or job needs at least one text field. Use remove to delete it.');
    }
    if (isDeepStrictEqual(stored[key], value)) {
      delete change.before[key];
      delete patch.applicant[key];
      if (Array.isArray(value)) change[key] = { added: [], completed: [] };
      else change.filled = change.filled.filter(field => field !== key);
    }
  }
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
