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

// Read the latest profile after extraction. A single patch gives the review
// service one revision and leaves unrelated answers and confirmations alone.
export function saveProfile(repo, input, { from = 'resume', replace = false } = {}) {
  if (from === 'resume') checkResume(repo, input);
  const stored = repo.getSettings().applicant;
  const change = mergeProfile(stored, input, { from, replace });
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
