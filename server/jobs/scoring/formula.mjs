// 评分公式. How one fit score is worked out, in a form the person can change (Settings → AI → Scoring → Score formula).
//
// The AI rates the resume against the posting part by part, each from 0 to 100. Dayjob then does the sum:
//
//   total = round( Σ weight × part ÷ Σ weight )      over the parts the posting says something about
//   total = total + adjust                           when the posting says something special (see below)
//   total = min(total, cap)                          when a hard requirement is clearly unmet
//
// A part with the weight 0, like a part the posting says nothing about, is left out, and the others share what it
// had in proportion to their own weights (that is what dividing by Σ weight does).
//
// 公式仅作参考. The formula is a reference, not a rule: where the posting itself says something the weights get
// wrong (what it cares about most, a stated preference, an unusual kind of role), the AI may move the total by a
// few points and must say which statement it rests on. How far it may move it is a setting too (ai.scoreAdjust;
// 0 keeps to the formula).
//
// The weights, the cap and that range are settings (ai.scoreWeights, ai.blockerCap, ai.scoreAdjust). A change of them works out every kept
// score again from its parts, with no new AI call. This file is plain arithmetic, shared by the service and the page.

// The parts, in the order they are shown. Each is what the posting REQUIRES of that kind against what the resume shows.
export const SCORE_PARTS = ['skills', 'experience', 'level', 'domain', 'education', 'logistics'];
export const DEFAULT_WEIGHTS = { skills: 30, experience: 25, level: 15, domain: 10, education: 10, logistics: 10 };
// With a hard requirement unmet (citizenship required, no sponsorship, a licence), the total is no more than this.
export const DEFAULT_BLOCKER_CAP = 39;
export const WEIGHT_MAX = 100;
// How many points the AI may add or take away for a special statement in the posting, and the most that can be set.
export const DEFAULT_ADJUST_MAX = 15;
export const ADJUST_LIMIT = 30;
// Where each verdict starts.
export const BANDS = [['strong', 85], ['good', 65], ['stretch', 40], ['weak', 0]];

export const verdictFor = score => BANDS.find(([, from]) => score >= from)[0];

// The weights as they are used: whole numbers from 0 to 100 for every part; anything else is the default's.
export function weightsOf(value) {
  const out = {};
  for (const part of SCORE_PARTS) {
    const weight = Number(value?.[part]);
    out[part] = Number.isInteger(weight) && weight >= 0 && weight <= WEIGHT_MAX ? weight : DEFAULT_WEIGHTS[part];
  }
  return SCORE_PARTS.some(part => out[part] > 0) ? out : { ...DEFAULT_WEIGHTS };
}
export function capOf(value) {
  const cap = Number(value);
  return Number.isInteger(cap) && cap >= 0 && cap <= 100 ? cap : DEFAULT_BLOCKER_CAP;
}
export function adjustMaxOf(value) {
  const most = Number(value);
  return value !== null && value !== '' && Number.isInteger(most) && most >= 0 && most <= ADJUST_LIMIT ? most : DEFAULT_ADJUST_MAX;
}
// The formula's settings out of the ai settings.
export const formulaOf = ai => ({ weights: weightsOf(ai?.scoreWeights), cap: capOf(ai?.blockerCap), adjustMax: adjustMaxOf(ai?.scoreAdjust) });

// The AI's adjustment as kept: whole points within the limit; 0 for none.
export function cleanAdjust(value) {
  const points = value === null || value === '' || typeof value === 'boolean' ? NaN : Number(value);
  return Number.isFinite(points) ? Math.max(-ADJUST_LIMIT, Math.min(ADJUST_LIMIT, Math.round(points))) : 0;
}
// What of it counts under the range the person allows.
export const adjustWithin = (adjust, most = DEFAULT_ADJUST_MAX) => Math.max(-most, Math.min(most, cleanAdjust(adjust)));

// The parts as kept: a whole number from 0 to 100, or null for a part the posting says nothing about (the AI
// writes -1 for it). null when nothing at all was rated.
export function cleanParts(value) {
  if (!value || typeof value !== 'object') return null;
  const out = {};
  for (const part of SCORE_PARTS) {
    const rated = value[part] === null || value[part] === '' ? NaN : Number(value[part]);
    out[part] = Number.isFinite(rated) && rated >= 0 ? Math.min(100, Math.round(rated)) : null;
  }
  return SCORE_PARTS.some(part => out[part] !== null) ? out : null;
}

// The parts that count towards a total and the weight each counts with: the rated ones that have a weight. When
// none of the rated parts has one (every weighted part is something the posting does not speak of), the rated ones
// count alike, so that there is always a total.
function counted(weights, parts) {
  const rated = SCORE_PARTS.filter(part => !parts || (parts[part] !== null && parts[part] !== undefined));
  const weighted = rated.filter(part => weights[part] > 0);
  return weighted.length ? weighted.map(part => [part, weights[part]]) : rated.map(part => [part, 1]);
}

// Each part's share of the total, in percent. parts: the ratings of one score (a part not rated has no share);
// without them, the shares the weights give on their own.
export function shares(weights, parts = null) {
  const list = counted(weights, parts);
  const sum = list.reduce((all, [, weight]) => all + weight, 0);
  const out = Object.fromEntries(SCORE_PARTS.map(part => [part, 0]));
  for (const [part, weight] of list) out[part] = (weight / sum) * 100;
  return out;
}

// A share as it is shown: 31.6 for 31.58, 30 for 30. The formula's line, the rows beside the boxes and a score's
// parts all show the same number.
export const shareShown = share => Math.round(share * 10) / 10;

// The total, or null when there are no parts (a score from before the formula, or one Claude wrote whole).
// adjust: the AI's points for a special statement in the posting, counted within adjustMax.
export function totalScore(parts, { weights = DEFAULT_WEIGHTS, cap = DEFAULT_BLOCKER_CAP, blocker = false, adjust = 0, adjustMax = DEFAULT_ADJUST_MAX } = {}) {
  if (!parts) return null;
  const list = counted(weights, parts);
  const sum = list.reduce((all, [, weight]) => all + weight, 0);
  if (!sum) return null;
  const mean = Math.round(list.reduce((all, [part, weight]) => all + weight * parts[part], 0) / sum);
  const total = Math.max(0, Math.min(100, mean + adjustWithin(adjust, adjustMax)));
  return blocker ? Math.min(total, cap) : total;
}
