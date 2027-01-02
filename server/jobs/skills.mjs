import { analyzeTexts } from './text-batches.mjs';
import { SKILL_GROUPS, SKILL_WORDS } from './skill-words.mjs';
import { PROMPT_VERSION } from './skill-model.mjs';

// 技能需求: which skills and requirements the job descriptions of a resume's postings share, and what share of them
// asks for each. Read only, on this computer: the descriptions are matched against a word list (skill-words.mjs),
// with no model and no network. See K1 to K7 of the plan.

// ---------- matching (K1) ----------
// A name stands as a word of its own: no Latin letter or digit (or + # _) right before it, none right after it (a
// full stop after it is fine, a dot that goes on into a word is not). Chinese spellings need no such edge.
const EDGE_BEFORE = '(?<![\\p{Script=Latin}\\p{N}_+#\\u0001])';
const EDGE_AFTER = '(?![\\p{Script=Latin}\\p{N}_+#\\u0001]|\\.[\\p{Script=Latin}\\p{N}])';
const CJK = /[一-鿿]/;
const escape = text => text.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&').replace(/\s+/g, '\\s+');
// "A/B testing" may be written "A / B testing"; spaces in a name match any run of spaces.
const pattern = alias => escape(alias).replace(/\\\//g, '\\s*\\/\\s*');

// The words around a short name (R, C, Go) that make it a language: another language beside it in a list, or a
// word after it that says so. Never the start of a name (an initial), a bullet letter, R&D, C-suite or "Go to".
const SHORT_AFTER = /^\s*(programming|language|languages|studio|shiny|markdown|scripts?|packages?|libraries|developer)\b/i;
const NOT_SHORT_AFTER = /^(\s*[&'’:)]|-|\s+(to|ahead|live|and get|for it|with)\b)/i;
// A short name alone after "in", "with", "using", "of" (使用, 熟悉, 掌握) is a language when the sentence ends there, or
// a comma or a bracket follows: "Statistical computing in R.", "experience with R, Python". A full stop before what
// looks like a surname ("with R. Smith") ends nothing.
const SHORT_LEAD_IN = /(?:\b(?:in|with|using|of)\s+|(?:使用|熟悉|掌握|会用)\s*)$/i;
const SHORT_ENDS = /^(?:\s*(?:$|[,;:!?)\]，。；：、）】(（])|\.(?:\s*$|\s*\n|\s+(?![A-Z][a-z]+(?:[ \t]*$|[ \t]*[,.;:]|[ \t]+[A-Z]|['’]s\b))))/;

// A name only as written (Excel, Spark, Swift) that starts a sentence, a line or a bullet is an ordinary word when
// the next word is one of these, or "and" / "or" before a word that is no name of the list: "Excel in a fast-paced
// environment", "Spark new ideas". "Excel, SQL and Tableau", "Excel (pivot tables)", "- Excel", "Excel and SQL",
// "Excel skills" and "Spark or Flink" still count.
const ORDINARY_NEXT = /^(in|at|as|on|under|through|within|beyond|your|our|the|a|an|new)$/i;
const SENTENCE_START = /(?:^|[.!?。！？]\s+|\n[ \t]*(?:(?:[-*•·]|\d{1,2}[.)])[ \t]*)?)$/;
// Languages that are also common words: at such a start, only beside another name of the list or before a word
// that says it is a language ("Swift resolution of issues" is not).
const WORDLIKE_LANGUAGES = new Set(['swift', 'rust', 'ruby', 'dart', 'julia', 'scala']);
const WORDLIKE_AFTER = /^[ \t]+(experience|development|developers?|engineers?|engineering|skills?|proficiency|knowledge|expertise)\b/i;
// After "in", "with", "using" (not "of"), a short name before "and" / "or" is a language too: "Experience with R and a
// passion for data", "Proficiency in R or a similar language" ("R and D" is not).
const SHORT_JOIN_LEAD_IN = /(?:\b(?:in|with|using)\s+|(?:使用|熟悉|掌握|会用)\s*)$/i;
const SHORT_JOINED = /^[ \t]+(?:and|or)[ \t]+(?!D\b)/i;

function buildMatcher(entries) {
  const byKey = new Map();
  const groups = { loose: [], exact: [], cjk: [] };
  for (const entry of entries) {
    for (const alias of entry.aliases) {
      const short = entry.short && alias.length <= 2;
      const asWritten = entry.exactAliases?.includes(alias) || (entry.exact && !entry.looseAliases?.includes(alias));
      const kind = CJK.test(alias) ? 'cjk' : asWritten || short ? 'exact' : 'loose';
      const key = kind === 'loose' ? alias.toLowerCase().replace(/\s+/g, ' ') : alias.replace(/\s+/g, ' ');
      if (byKey.has(`${kind}:${key}`)) continue;
      byKey.set(`${kind}:${key}`, { id: entry.id, short, capital: kind === 'exact' && !short });
      groups[kind].push(alias);
    }
  }
  const longestFirst = list => [...list].sort((a, b) => b.length - a.length).map(pattern).join('|');
  const make = (kind, flags) => (groups[kind].length ? new RegExp(kind === 'cjk' ? `(?:${longestFirst(groups[kind])})` : `${EDGE_BEFORE}(?:${longestFirst(groups[kind])})${EDGE_AFTER}`, flags) : null);
  const languages = new Set(entries.filter(entry => entry.group === 'languages').map(entry => entry.id));
  return { byKey, languages, loose: make('loose', 'giu'), exact: make('exact', 'gu'), cjk: make('cjk', 'gu') };
}

// Every place a name of the list stands in the text: [{ id, at }]. Longer names first: a name inside a longer one
// counts for the longer one only (SQL in NoSQL, Java in JavaScript), so each match is blanked before the next pass.
function findAll(text, matcher) {
  let rest = String(text || '');
  const found = [];
  for (const kind of ['cjk', 'loose', 'exact']) {
    const regex = matcher[kind];
    if (!regex || (kind === 'cjk' && !CJK.test(rest))) continue;
    const hits = [];
    for (const match of rest.matchAll(regex)) {
      const key = kind === 'loose' ? match[0].toLowerCase().replace(/\s+/g, ' ') : match[0].replace(/\s+/g, ' ');
      const known = matcher.byKey.get(`${kind}:${key}`) || matcher.byKey.get(`${kind}:${key.replace(/\s*\/\s*/g, '/')}`);
      if (!known) continue;
      hits.push({ id: known.id, at: match.index, length: match[0].length, short: known.short, capital: known.capital });
    }
    // Build at most one masked string per pass. Rebuilding it for every
    // hit is quadratic on long descriptions, and the last pass needs no mask.
    if (hits.length && kind !== 'exact') {
      let from = 0;
      const parts = [];
      for (const hit of hits) {
        parts.push(rest.slice(from, hit.at), '\u0001'.repeat(hit.length));
        from = hit.at + hit.length;
      }
      parts.push(rest.slice(from));
      rest = parts.join('');
    }
    found.push(...hits);
  }
  // Short names stand only as a language: before a word that says so, or beside another name of the list with
  // nothing but a comma, a slash, "and", "or", a bracket or a new bullet between them.
  const SEPARATOR = /^(?:[\s,/()&]|\band\b|\bor\b|\n\s*[-*•·]\s*)*$/i;
  const beside = hit => found.some(other => {
    if (other === hit) return false;
    const gap = other.at < hit.at ? text.slice(other.at + other.length, hit.at) : text.slice(hit.at + hit.length, other.at);
    return gap.length > 0 && gap.length <= 12 && /[,/&\n]|\band\b|\bor\b/i.test(gap) && SEPARATOR.test(gap);
  });
  return found.filter(hit => {
    const after = text.slice(hit.at + hit.length, hit.at + hit.length + 40);
    if (hit.capital) {
      const before = text.slice(Math.max(0, hit.at - 8), hit.at);
      const atStart = hit.at <= 8 ? /^\s*(?:(?:[-*•·]|\d{1,2}[.)])\s*)?$/.test(before) || SENTENCE_START.test(before) : SENTENCE_START.test(before);
      if (!atStart) return true;
      const next = /^[ \t]+(\p{L}+)/u.exec(after);
      if (next && ORDINARY_NEXT.test(next[1])) return false;
      const joined = /^([ \t]+(?:and|or)[ \t]+)/i.exec(after);
      if (joined && !found.some(other => other.at === hit.at + hit.length + joined[1].length)) return false;
      if (WORDLIKE_LANGUAGES.has(hit.id)) return beside(hit) || SHORT_AFTER.test(after) || WORDLIKE_AFTER.test(after);
      return true;
    }
    if (!hit.short) return true;
    if (NOT_SHORT_AFTER.test(after)) return false;
    if (SHORT_AFTER.test(after)) return true;
    const lead = text.slice(Math.max(0, hit.at - 8), hit.at);
    if (SHORT_LEAD_IN.test(lead) && SHORT_ENDS.test(after)) return true;
    if (SHORT_JOIN_LEAD_IN.test(lead) && SHORT_JOINED.test(after)) return true;
    return beside(hit);
  });
}

// ---------- must and nice to have (K4) ----------
// A line that says preferred, nice to have, bonus, a plus: what stands under it (as a heading) or in it counts as
// preferred. A heading that says required, minimum, basic, responsibilities ends that.
const PREFERRED = /\b(preferred|nice[\s-]to[\s-]haves?|bonus|a plus|plus if|desired|desirable|ideally|good to have|great to have|optional)\b|加分|优先/i;
const REQUIRED_HEAD = /\b(required|requirements|minimum|basic qualifications|must[\s-]haves?|what you('ll| will) need|what we('re| are) looking for|responsibilities|what you('ll| will) do|qualifications|about you|who you are)\b|任职要求|岗位要求|职责|要求/i;
function lineKinds(text) {
  // Pieces of the text in order, each { length, kind }: every line, and within a line that is no heading, each
  // sentence (so "Airflow is a plus. Strong SQL." keeps SQL asked).
  const kinds = [];
  let under = 'asked';
  for (const line of String(text || '').split('\n')) {
    const words = line.replace(/[#*_`>:-]/g, ' ').trim();
    const heading = words.length > 0 && words.length <= 80 && (/^#{1,6}\s|^\*\*.*\*\*\s*:?$|:\s*$/.test(line.trim()) || !/[.,;，。；、]/.test(words));
    if (heading) {
      if (PREFERRED.test(line) && !/\brequired\b/i.test(words)) under = 'preferred';
      else if (REQUIRED_HEAD.test(words)) under = 'asked';
      kinds.push({ length: line.length + 1, kind: under });
      continue;
    }
    // Pieces that cover the line exactly, each ending after its full stop (and the spaces after it); with Chinese
    // text, at a comma too ("熟悉SQL，有Spark经验优先" keeps SQL asked).
    const pieces = (CJK.test(line) ? line.match(/[^.;!?。；，]*(?:[.;!?。；，]+\s*|$)/g) : line.match(/[^.;!?。；]*(?:[.;!?。；]+\s*|$)/g))?.filter(Boolean) || [''];
    pieces.forEach((piece, index) => kinds.push({ length: piece.length + (index === pieces.length - 1 ? 1 : 0), kind: PREFERRED.test(piece) ? 'preferred' : under }));
  }
  return kinds;
}

// ---------- requirements that are not skills (K2) ----------
const DEGREES = [
  ['bachelor', /\b(bachelor'?s?|bachelors|B\.?S\.?c?|B\.A\.|BA\/BS|BS\/BA|undergraduate degree|four[\s-]year degree|4[\s-]year degree)(?![\p{L}\p{N}])|本科|学士/iu],
  // "Master" alone is no degree ("Scrum Master", "Master data management", "a master plan", "Master Black Belt"):
  // only Master's, Masters, Master of <Capital>, master degree, Master in <field>, and the short forms.
  ['master', /\b(?:[Mm]aster|MASTER)['’]?[Ss]\b|\b(?:[Mm]aster|MASTER)\s+of\s+(?:the\s+)?[A-Z]|\b(?:[Mm]aster|MASTER)\s+in\s+(?!(?:a|an|the|our|your|this|that|their|its|order|charge)\b)\p{L}|\b(?:[Mm]aster|MASTER)(?:['’]?s)?\s+[Dd]egree|\b(?:M\.S\.?c?|MSc|MBA|M\.A\.)(?![\p{L}\p{N}])|\b(?:[Gg]raduate|[Aa]dvanced)\s+[Dd]egree|(?<![\p{L}])MS(?!\s*(Excel|Office|Word|SQL|Teams|Access|Azure|Project|PowerPoint|Outlook|Dynamics))(?![\p{L}\p{N}])|硕士|研究生/u],
  ['phd', /\b(Ph\.?\s?D\.?s?|doctorate|doctoral degree|doctoral)(?![\p{L}\p{N}])|博士/iu],
];
const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, twelve: 12, fifteen: 15 };
const YEARS = /(?:\b(?:at least|minimum(?: of)?|min\.?|over|more than)\s+)?\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|twelve|fifteen)\s*(?:\+|plus)?\s*(?:(?:-|–|to)\s*(?:\d{1,2})\s*\+?\s*)?(?:\(\d{1,2}\)\s*)?(?:years?|yrs?)(?:'|’)?\s*(?:of\s+)?(?:[\p{L}/&,-]+\s+){0,6}?(?:experience|exp\b|work(?:ing)? in|working with)/giu;
const YEARS_ZH = /(\d{1,2})\s*(?:年以上|\+?\s*年).{0,12}?经验/gu;
export const YEAR_BANDS = ['0-1', '2-3', '4-5', '6+'];
const band = years => (years <= 1 ? '0-1' : years <= 3 ? '2-3' : years <= 5 ? '4-5' : '6+');
const AUTH = [
  ['no-sponsorship', /\b(unable to (?:provide |offer )?sponsor|(?:will|does|do|can|is|are)\s+not\s+(?:be\s+able\s+to\s+)?(?:provide\s+|offer\s+)?sponsor|cannot (?:provide |offer )?sponsor|no (?:visa )?sponsorship|not (?:eligible|available) for (?:visa )?sponsorship|sponsorship (?:is )?not (?:available|provided|offered)|without (?:the need for |requiring |current or future )?(?:visa )?sponsorship|not (?:require|need) (?:visa )?sponsorship|now or in the future require sponsorship)/i],
  ['citizen', /\b(U\.?S\.? citizen(?:ship)?|US citizen(?:ship)?|citizenship (?:is )?required|must be a (?:U\.?S\.? )?citizen|permanent resident|green card|lawful permanent)/i],
  ['clearance', /\b(security clearance|secret clearance|top secret|TS\/SCI|clearance (?:is )?required|public trust|active clearance|DoD clearance)/i],
];

export function requirementsOf(text) {
  const plain = String(text || '');
  const degrees = DEGREES.filter(([, regex]) => regex.test(plain)).map(([id]) => id);
  let fewest = null;
  for (const match of plain.matchAll(YEARS)) {
    const value = NUMBER_WORDS[match[1].toLowerCase()] ?? Number(match[1]);
    if (Number.isFinite(value) && value <= 30 && (fewest === null || value < fewest)) fewest = value;
  }
  for (const match of plain.matchAll(YEARS_ZH)) {
    const value = Number(match[1]);
    if (value <= 30 && (fewest === null || value < fewest)) fewest = value;
  }
  return {
    // The lowest degree named is the one asked for.
    degree: degrees[0] || 'none',
    years: fewest === null ? 'none' : band(fewest),
    auth: AUTH.filter(([, regex]) => regex.test(plain)).map(([id]) => id),
  };
}

// ---------- the list as the user has it (K3) ----------
// A word the scores missed often, once spelled the same way: lower case, single spaces, no punctuation at the ends,
// no plural s.
export const normalWord = word => {
  const plain = String(word || '').toLowerCase().replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}+#.]+|[^\p{L}\p{N}+#]+$/gu, '').trim();
  return plain.length > 4 && plain.endsWith('s') && !plain.endsWith('ss') && !/[+#]$/.test(plain) ? plain.slice(0, -1) : plain;
};
export const LEARNED_MIN = 5;
export const addedId = name => `added:${normalWord(name)}`;
const NOT_LEARNED = /\b(years?|yrs|degree|bachelor|master|phd|ph\.d|citizen|sponsorship|clearance|experience)\b|\d/i;

// The entries: the built-in list, the user's own (added), words learned from what the scores found missing, minus
// the learned ones merged into an entry (their spellings join it). words: { added: [{ name, aliases }], merged:
// [{ from, to }], hidden: [id] }; missing: every score's missing_keywords, one array per score.
export function wordList({ added = [], merged = [] } = {}, missing = []) {
  const entries = SKILL_WORDS.map(entry => ({ ...entry, aliases: [...entry.aliases] }));
  for (const item of added) {
    const name = String(item?.name || '').trim();
    if (!name) continue;
    const id = addedId(name);
    if (entries.some(entry => entry.id === id)) continue;
    entries.push({ id, name, group: 'other', aliases: [...new Set([name, ...(item.aliases || []).map(alias => String(alias).trim()).filter(Boolean)])], exact: false, short: false, added: true });
  }
  const known = new Set(entries.flatMap(entry => entry.aliases.map(normalWord)));
  const counts = new Map();
  for (const words of missing) {
    for (const key of new Set((Array.isArray(words) ? words : []).map(normalWord).filter(Boolean))) {
      const spelled = counts.get(key) || { n: 0, spellings: new Map() };
      spelled.n += 1;
      counts.set(key, spelled);
    }
    for (const word of Array.isArray(words) ? words : []) {
      const spelled = counts.get(normalWord(word));
      if (spelled) spelled.spellings.set(String(word).trim(), (spelled.spellings.get(String(word).trim()) || 0) + 1);
    }
  }
  for (const [key, { n, spellings }] of counts) {
    if (n < LEARNED_MIN || known.has(key) || key.length < 2 || key.length > 40 || NOT_LEARNED.test(key)) continue;
    const name = [...spellings].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
    entries.push({ id: `learned:${key}`, name, group: 'other', aliases: [...new Set([name, key, ...spellings.keys()])], exact: false, short: false, learned: n });
  }
  for (const { from, to } of merged) {
    const source = entries.find(entry => entry.id === from);
    const target = entries.find(entry => entry.id === to);
    if (!source || !target || source === target) continue;
    target.aliases = [...new Set([...target.aliases, ...source.aliases])];
    entries.splice(entries.indexOf(source), 1);
  }
  return entries;
}

// What one description asks for: { skills: Map(id -> 'asked' | 'preferred'), degree, years, auth }. A skill that
// stands anywhere outside a "preferred" part is asked.
export function extract(text, matcher) {
  const plain = String(text || '');
  const kinds = lineKinds(plain);
  const starts = [];
  let offset = 0;
  for (const line of kinds) { starts.push(offset); offset += line.length; }
  const kindAt = at => {
    let low = 0;
    let high = starts.length - 1;
    while (low < high) { const middle = (low + high + 1) >> 1; if (starts[middle] <= at) low = middle; else high = middle - 1; }
    return kinds[low]?.kind || 'asked';
  };
  const skills = new Map();
  for (const hit of findAll(plain, matcher)) {
    const kind = kindAt(hit.at);
    if (skills.get(hit.id) !== 'asked') skills.set(hit.id, kind);
  }
  return { skills, ...requirementsOf(plain) };
}

export function matcherFor(entries) { return buildMatcher(entries); }

// ---------- the report (K5 to K7) ----------
export const MIN_DESCRIPTION = 200;
export const SKILL_STATES = ['all', 'new', 'saved', 'dismissed', 'applied', 'unconfirmed', 'closed'];
export const SKILL_DAYS = [0, 30, 90];
export const SKILL_SCORES = [0, 65, 85];
export const SKILL_LINES = [3, 5, 10];
// The most entries the user can add, merge or hide (each list).
export const MAX_SKILL_WORDS = 300;
// From this many postings read by the model, names it alone gave that one posting names are summed, not listed.
export const MODEL_SINGLES_FROM = 20;
const DAY = 864e5;
const hashOf = text => {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 16777619);
  return `${text.length}:${(hash >>> 0).toString(36)}`;
};
const percent = (part, whole) => (whole ? Math.round((part / whole) * 100) : 0);

export function createSkills({ db, settings = () => ({}), now = () => new Date(),
  threaded = process.env.DAYJOB_SKILLS_WORKER === '1', cooperative = false }) {
  const q = sql => db.prepare(sql);
  // Each posting's reading, by the word list it was read with and its description (in memory: worked out again
  // after a restart, which takes about a second).
  const readings = new Map();
  const capacity = 12000;
  function remember(id, record) {
    if (!readings.has(id) && readings.size >= capacity) readings.delete(readings.keys().next().value);
    readings.set(id, record);
  }
  const changes = q('SELECT total_changes() AS n');
  const version = q('PRAGMA data_version');
  const revision = () => changes.get().n + ':' + version.get().data_version;
  let missingStamp;
  let built = { key: '', entries: [], matcher: null };

  function words() {
    const saved = settings().skills || {};
    const stamp = revision();
    const key = JSON.stringify([saved.added || [], saved.merged || []]);
    if (stamp !== missingStamp || built.key !== key) {
      // Fold the SQL cursor directly into the dictionary. Do not keep a
      // second in-memory copy of every score's missing keywords.
      function* missing() {
        for (const row of q('SELECT missing_keywords FROM scores').iterate()) {
          try { yield JSON.parse(row.missing_keywords); } catch { /* ignore a malformed historical score */ }
        }
      }
      const entries = wordList(saved, missing());
      missingStamp = stamp;
      // The version a reading was made with: the entries and their spellings (not the hidden ones, which only
      // leave the page).
      const aliasIndex = new Map();
      for (const entry of entries) for (const alias of entry.aliases) if (!aliasIndex.has(normalWord(alias))) aliasIndex.set(normalWord(alias), entry.id);
      built = { key, entries, aliasIndex, matcher: buildMatcher(entries), version: hashOf(JSON.stringify(entries.map(entry => [entry.id, entry.aliases]))) };
    }
    return { ...built, hidden: new Set(saved.hidden || []), saved };
  }
  function readingOf(id, text, list, hash = hashOf(text)) {
    const kept = readings.get(id);
    if (kept && kept.version === list.version && kept.hash === hash) return kept.reading;
    const reading = extract(text, list.matcher);
    remember(id, { version: list.version, hash, reading });
    return reading;
  }

  // ---------- read by the model (K11, skill-model.mjs) ----------
  // The readings kept at the current prompt version, mapped onto the word list: a name that is a spelling of an
  // entry, or in which K1's matching finds entries, counts for those; any other is an entry of its own (group
  // "other", id model:<normalised name>), which the user can merge into an entry or hide like a learned word.
  function modelReadings(list) {
    const merges = new Map((list.saved.merged || []).map(item => [item.from, item.to]));
    const names = new Map();
    const mapped = new Map();
    for (const row of q('SELECT posting_id, reading FROM posting_skills WHERE prompt_version = ?').all(PROMPT_VERSION)) {
      let reading;
      try { reading = JSON.parse(row.reading); } catch { continue; }
      const skills = new Map();
      for (const { name, kind } of Array.isArray(reading?.requirements) ? reading.requirements : []) {
        const key = normalWord(name);
        if (!key) continue;
        let ids = list.aliasIndex.has(key) ? [list.aliasIndex.get(key)] : [...new Set(findAll(name, list.matcher).map(hit => hit.id))];
        if (!ids.length) {
          ids = [`model:${key}`];
          if (!names.has(ids[0])) names.set(ids[0], String(name).trim());
        }
        for (const found of ids) {
          const id = merges.get(found) || found;
          if (skills.get(id) !== 'asked') skills.set(id, kind === 'must' ? 'asked' : 'preferred');
        }
      }
      mapped.set(row.posting_id, { skills, degree: reading.degree || 'none', years: reading.years || 'none', auth: Array.isArray(reading.auth) ? reading.auth : [] });
    }
    return { mapped, names };
  }
  const sourceOf = (wanted, list) => (['words', 'model'].includes(wanted) ? wanted : list.saved.source === 'model' ? 'model' : 'words');

  // The postings of a group: resume (an id, or 'all'), state, days, minScore. Each posting once (duplicates
  // folded), each description once.
  const waiting = 'EXISTS (SELECT 1 FROM applications a WHERE a.posting_id = p.id AND a.to_check_at IS NOT NULL)';
  function selection({ resume = 'all', state = 'all', days = 0, minScore = 0 }) {
    const where = ['p.duplicate_of IS NULL'];
    const params = [];
    if (resume !== 'all') { where.push('p.resume_id = ?'); params.push(resume); }
    if (state === 'closed') where.push('p.closed_at IS NOT NULL');
    else if (state === 'unconfirmed') where.push(waiting);
    else if (state === 'applied') where.push(`p.status = 'applied' AND NOT ${waiting}`);
    else if (state !== 'all') { where.push('p.status = ?'); params.push(state); }
    if (days) { where.push('p.first_seen_at >= ?'); params.push(new Date(now().getTime() - days * DAY).toISOString()); }
    if (minScore) { where.push('s.score >= ?'); params.push(minScore); }
    return { sql: `SELECT p.rowid AS rid, s.score
      FROM postings p LEFT JOIN scores s ON s.posting_id = p.id AND s.resume_id = p.resume_id
      WHERE ${where.join(' AND ')} ORDER BY p.first_seen_at DESC, p.rowid`, params };
  }

  function visitPostings(filters, visit) {
    // Sort only row ids, never the whole descriptions. The query is
    // consumed synchronously so no statement is left open across an await.
    const { sql, params } = selection(filters);
    const rows = q(`WITH ordered AS MATERIALIZED (${sql})
      SELECT p.id, p.title, p.company, CASE WHEN p.status='applied' AND ${waiting} THEN 'unconfirmed' ELSE p.status END AS status, p.closed_at, p.description, ordered.score
      FROM ordered CROSS JOIN postings p ON p.rowid = ordered.rid`).iterate(...params);
    const seen = new Set();
    let short = 0;
    for (const row of rows) {
      const text = String(row.description || '');
      if (text.trim().length < MIN_DESCRIPTION) { short += 1; continue; }
      const hash = hashOf(text);
      if (seen.has(hash)) continue;
      seen.add(hash);
      visit(row, hash);
    }
    return { total: seen.size, short };
  }

  // Inside an isolated backend the renderer can remain responsive while a
  // report still delays every *other* HTTP operation. Read only a list of
  // rowids up front. Drop each description before yielding to pending I/O.
  // A prepared group is valid only at the same DB and dictionary revision.
  let ready = null;
  const groupKey = filters => JSON.stringify([filters.resume, filters.state, filters.days, filters.minScore]);
  async function prepareGroups(resumes, options, list, stamp, signal) {
    const groups = new Map();
    const get = q('SELECT id, description FROM postings WHERE rowid=?');
    let computed = 0;
    for (const resume of groupsFor(resumes).asked) {
      const filters = { resume, ...options };
      const cached = ready?.stamp === stamp && ready.version === list.version && ready.groups.get(groupKey(filters));
      if (cached) { groups.set(groupKey(filters), cached); continue; }
      const { sql, params } = selection(filters);
      const selected = q(sql).all(...params);
      if (selected.length < 100) continue;
      const seen = new Set();
      const entries = [];
      let short = 0;
      let until = performance.now() + 5;
      for (let i = 0; i < selected.length; i++) {
        if (i && (i % 100 === 0 || performance.now() >= until)) {
          await new Promise(resolve => setImmediate(resolve));
          signal?.throwIfAborted();
          until = performance.now() + 5;
        }
        const row = get.get(selected[i].rid);
        if (!row) continue;
        const text = row.description || '';
        if (text.trim().length < MIN_DESCRIPTION) { short++; continue; }
        const hash = hashOf(text);
        if (seen.has(hash)) continue;
        seen.add(hash);
        const kept = readings.get(row.id);
        if (kept?.version !== list.version || kept.hash !== hash) computed++;
        const reading = readingOf(row.id, text, list, hash);
        if (selected.length <= capacity && !filters.days) entries.push(reading);
      }
      if (selected.length <= capacity && !filters.days) groups.set(groupKey(filters), { entries, short });
    }
    signal?.throwIfAborted();
    ready = stamp === revision() ? { stamp, version: list.version, groups } : null;
    return computed;
  }

  function group(filters, list, model = null) {
    const tally = new Map();
    const degree = new Map();
    const years = new Map();
    const auth = new Map();
    const add = (map, key) => map.set(key, (map.get(key) || 0) + 1);
    let size = 0;
    const countReading = reading => {
      if (!reading) return;
      size++;
      for (const [id, kind] of reading.skills) {
        const item = tally.get(id) || { count: 0, preferred: 0 };
        item.count += 1;
        if (kind === 'preferred') item.preferred += 1;
        tally.set(id, item);
      }
      add(degree, reading.degree);
      add(years, reading.years);
      if (!reading.auth.length) add(auth, 'none');
      for (const id of reading.auth) add(auth, id);
    };
    const prepared = !model && ready?.stamp === revision() && ready.version === list.version
      ? ready.groups.get(groupKey(filters)) : null;
    const { total, short } = prepared || visitPostings(filters, (row, hash) => {
      countReading(model ? model.mapped.get(row.id) : readingOf(row.id, row.description, list, hash));
    });
    if (prepared) for (const reading of prepared.entries) countReading(reading);
    const resumeText = filters.resume && filters.resume !== 'all' ? q('SELECT text FROM resumes WHERE id = ?').get(filters.resume)?.text : null;
    const named = resumeText ? new Set(readingOf(`resume:${filters.resume}`, resumeText, list).skills.keys()) : null;
    // A name only the model gave is in the resume when the resume has it as a word of its own.
    const plainResume = resumeText ? ` ${String(resumeText).toLowerCase().replace(/[^\p{L}\p{N}+#]+/gu, ' ')} ` : '';
    const inResume = named && { has: id => (id.startsWith('model:') ? plainResume.includes(` ${id.slice(6).replace(/[^\p{L}\p{N}+#]+/gu, ' ')} `) : named.has(id)) };
    const entryOf = new Map(list.entries.map(entry => [entry.id, entry]));
    for (const [id, name] of model?.names || []) entryOf.set(id, { id, name, group: 'other', fromModel: true });
    const everySkill = [...tally].filter(([id]) => entryOf.has(id) && !list.hidden.has(id)).map(([id, item]) => ({
      id, name: entryOf.get(id).name, group: entryOf.get(id).group, count: item.count, share: percent(item.count, size),
      preferredOnly: item.preferred, ...(inResume ? { inResume: inResume.has(id) } : {}),
      ...(entryOf.get(id).learned ? { learned: true } : {}), ...(entryOf.get(id).added ? { added: true } : {}), ...(entryOf.get(id).fromModel ? { fromModel: true } : {}),
    })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    // A reading can bring 40 names: from 20 read postings on, a name only the model gave and only one posting names
    // is summed in one line, not listed.
    const single = skill => model && size >= MODEL_SINGLES_FROM && skill.fromModel && skill.count < 2;
    const skills = everySkill.filter(skill => !single(skill));
    const singles = everySkill.length - skills.length;
    const blocks = (map, order) => order.filter(id => map.has(id)).map(id => ({ id, count: map.get(id), share: percent(map.get(id), size) }));
    return {
      size, leftOut: short, skills, ...(model ? { modelRead: { read: size, total }, modelSingles: singles } : {}),
      requirements: {
        degree: blocks(degree, ['bachelor', 'master', 'phd', 'none']),
        years: blocks(years, [...YEAR_BANDS, 'none']),
        auth: blocks(auth, ['no-sponsorship', 'citizen', 'clearance', 'none']),
      },
    };
  }

  const clean = (filters = {}) => ({
    state: SKILL_STATES.includes(filters.state) ? filters.state : 'all',
    days: SKILL_DAYS.includes(Number(filters.days)) ? Number(filters.days) : 0,
    minScore: SKILL_SCORES.includes(Number(filters.minScore)) ? Number(filters.minScore) : 0,
  });

  function groupsFor(resumes) {
    // Each resume with how many postings it is matched to; the page opens on the one with the most (Dayjob has
    // no resume marked as the one in use: each posting is matched to the resume that fits it best).
    const known = q(`SELECT r.id, r.name, COALESCE(counts.n, 0) AS postings
      FROM resumes r LEFT JOIN (SELECT resume_id, COUNT(*) AS n FROM postings
        WHERE duplicate_of IS NULL AND resume_id IS NOT NULL GROUP BY resume_id) counts ON counts.resume_id = r.id
      ORDER BY r.uploaded_at DESC, r.rowid DESC`).all();
    const first = [...known].sort((a, b) => b.postings - a.postings)[0];
    const asked = [...new Set(resumes.length ? resumes : [first?.postings ? first.id : 'all'])].slice(0, 2)
      .map(id => (id === 'all' || known.some(item => item.id === id) ? id : null)).filter(Boolean);
    return { known, asked: asked.length ? asked : ['all'] };
  }

  // Build the same cache that synchronous reads use. Each final read checks
  // the text hash and dictionary again, even if a write raced the worker.
  let tail = Promise.resolve();
  let warm = null;
  function prepare({ resumes = [], source, ...filters } = {}, signal) {
    if (!threaded && !cooperative) return Promise.resolve(0);
    const next = tail.then(async () => {
      signal?.throwIfAborted();
      const stamp = revision();
      const key = JSON.stringify([stamp, resumes, source, filters]);
      if (key === warm) return 0;
      const list = words();
      if (sourceOf(source, list) === 'model') return 0;
      if (!threaded) {
        const count = await prepareGroups(resumes, clean(filters), list, stamp, signal);
        if (!filters.days && ready) warm = key;
        return count;
      }
      const missing = [];
      for (const resume of groupsFor(resumes).asked) {
        visitPostings({ resume, ...clean(filters) }, (row, hash) => {
          const kept = readings.get(row.id);
          if (kept?.version !== list.version || kept.hash !== hash) missing.push({ id: row.id, description: row.description, hash });
        });
      }
      if (missing.length < 100) return 0;
      const result = await analyzeTexts(list.entries, missing, signal);
      signal?.throwIfAborted();
      if (revision() !== stamp) return 0;
      for (const [i, row] of missing.entries()) {
        remember(row.id, { version: list.version, hash: row.hash, reading: result[i] });
      }
      if (!filters.days) warm = key;
      return missing.length;
    });
    tail = next.catch(() => {});
    return next;
  }

  // GET /api/skills. resumes: up to two ids or 'all' (the page's compare asks for two).
  function report({ resumes = [], source: wanted, ...filters } = {}) {
    const list = words();
    const source = sourceOf(wanted, list);
    const model = source === 'model' ? modelReadings(list) : null;
    const { known, asked } = groupsFor(resumes);
    const options = clean(filters);
    const saved = list.saved;
    return {
      filters: options,
      resumes: known.map(item => ({ id: item.id, name: item.name, postings: item.postings })),
      groups: (asked.length ? asked : ['all']).map(id => ({ id, name: id === 'all' ? null : known.find(item => item.id === id)?.name || null, ...group({ resume: id, ...options }, list, model) })),
      groupsOrder: SKILL_GROUPS,
      source, modelOn: list.saved.model === true,
      line: SKILL_LINES.includes(Number(saved.line)) ? Number(saved.line) : 5,
      words: {
        added: (saved.added || []).map(item => ({ id: addedId(item.name), name: item.name, aliases: item.aliases || [] })),
        merged: saved.merged || [],
        hidden: [...list.hidden].map(id => ({ id, name: list.entries.find(entry => entry.id === id)?.name || model?.names.get(id) || id.replace(/^model:/, '') })),
        ...modelWords(model, list),
        learned: list.entries.filter(entry => entry.learned).map(entry => ({ id: entry.id, name: entry.name })),
        entries: list.entries.filter(entry => !entry.learned).map(entry => ({ id: entry.id, name: entry.name, group: entry.group })),
      },
    };
  }

  // Names only the model gave, for the word list: with 20 read postings or more, those named by one posting only are
  // summed (fromModelSingles), not listed.
  function modelWords(model, list) {
    if (!model) return { fromModel: [], fromModelSingles: 0 };
    const postingsOfName = new Map();
    for (const reading of model.mapped.values()) for (const id of reading.skills.keys()) if (id.startsWith('model:')) postingsOfName.set(id, (postingsOfName.get(id) || 0) + 1);
    const names = [...model.names].filter(([id]) => !list.hidden.has(id));
    const many = model.mapped.size >= MODEL_SINGLES_FROM;
    const listed = names.filter(([id]) => !many || (postingsOfName.get(id) || 0) >= 2);
    return { fromModel: listed.map(([id, name]) => ({ id, name })), fromModelSingles: names.length - listed.length };
  }

  // GET /api/skills/:id/postings: the postings of the group that name one skill.
  function postings(id, { resume = 'all', source: wanted, ...filters } = {}) {
    const list = words();
    const model = sourceOf(wanted, list) === 'model' ? modelReadings(list) : null;
    const matched = [];
    visitPostings({ resume, ...clean(filters) }, (row, hash) => {
      const reading = model ? model.mapped.get(row.id) : readingOf(row.id, row.description, list, hash);
      if (reading?.skills.has(id)) matched.push({ id: row.id, title: row.title, company: row.company, status: row.status,
        closed: Boolean(row.closed_at), score: row.score ?? null, preferred: reading.skills.get(id) === 'preferred' });
    });
    return matched.sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
  }

  // The postings of a group the model has not read at the current prompt version: [{ id, length }].
  function unread({ resume = 'all', ...filters } = {}) {
    const read = new Set(q('SELECT posting_id FROM posting_skills WHERE prompt_version = ?').all(PROMPT_VERSION).map(row => row.posting_id));
    const pending = [];
    visitPostings({ resume, ...clean(filters) }, row => {
      if (!read.has(row.id)) pending.push({ id: row.id, length: row.description.length });
    });
    return pending;
  }

  // The home card: the five most asked skills of the postings of the resume the page opens on.
  // It counts by the word list unless the model is the source and has read at least half of that resume's postings.
  function top({ count = 5 } = {}) {
    let first = null;
    if (words().saved.source === 'model') {
      const byModel = report({ source: 'model' }).groups[0];
      if (byModel.modelRead.total && byModel.modelRead.read * 2 >= byModel.modelRead.total) first = byModel;
    }
    first ||= report({ source: 'words' }).groups[0];
    return { resume: first.id, name: first.name, size: first.size, skills: first.skills.slice(0, count).map(({ id, name, share, count: n }) => ({ id, name, share, count: n })),
      ...(first.modelRead ? { modelRead: first.modelRead } : {}) };
  }

  return { prepare, report, postings, top, unread, forget: () => { readings.clear(); warm = ready = null; } };
}
