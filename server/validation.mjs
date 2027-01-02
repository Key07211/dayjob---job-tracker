import { LANGUAGES } from './messages.mjs';
import { createHash } from 'node:crypto';
import { HttpError } from './http.mjs';
import { SITE_IDS } from './jobs/scrapers/index.mjs';
import { COUNTRIES } from './jobs/scrapers/indeed.mjs';
import { API_SERVICES, APPLICATION_STATUSES, POSTING_STATUSES, SCORE_MODES } from './jobs/repository.mjs';
import { WORKSPACE_ID } from './jobs/scoring/anthropic-key.mjs';
import { posting } from './jobs/normalize.mjs';
import { GOAL_METRICS, MAX_GOALS } from './jobs/goals.mjs';
import { APPLICANT_FIELDS, EDUCATION_FIELDS, EXPERIENCE_FIELDS, LINK_FIELDS, MAX_EDUCATION, MAX_EXPERIENCE, monthOf } from './jobs/applicant.mjs';
import { compatibleBase } from './jobs/scoring/base-url.mjs';
import { COMPATIBLE_CONTEXT, EFFORTS, PROVIDER_IDS, validModelId, belongsTo } from './jobs/scoring/models.mjs';
import { ADJUST_LIMIT, SCORE_PARTS, WEIGHT_MAX } from './jobs/scoring/formula.mjs';
import { COUNT_MAX, SHARE_MAX, SOURCE_MODES, TOTAL_MAX } from './jobs/source-quota.mjs';
import { MAX_SKILL_WORDS, SKILL_LINES } from './jobs/skills.mjs';

export const JOB_TYPES = ['fulltime', 'parttime', 'internship', 'contract', 'temporary'];

const fail = message => { throw new HttpError(400, message); };
const has = (input, key) => Object.prototype.hasOwnProperty.call(input, key);

function text(value, label, { min = 0, max = 200, optional = false } = {}) {
  if (value === undefined || value === null) {
    if (optional) return '';
    fail(`${label} is required.`);
  }
  if (typeof value !== 'string') fail(`${label} must be text.`);
  const trimmed = value.trim();
  if (trimmed.length < min) fail(min === 1 ? `${label} is required.` : `${label} must be at least ${min} characters.`);
  if (trimmed.length > max) fail(`${label} must be ${max} characters or fewer.`);
  return trimmed;
}
function integer(value, label, min, max, { nullable = false } = {}) {
  if ((value === null || value === '') && nullable) return null;
  if (!Number.isInteger(value) || value < min || value > max) fail(`${label} must be a whole number from ${min} to ${max}.`);
  return value;
}
function boolean(value, label) {
  if (typeof value !== 'boolean') fail(`${label} must be true or false.`);
  return value;
}
function oneOf(value, list, label, { nullable = false } = {}) {
  if ((value === null || value === '') && nullable) return null;
  if (!list.includes(value)) fail(`${label} must be one of: ${list.join(', ')}.`);
  return value;
}
function words(value, label) {
  if (value === undefined || value === null) return [];
  const list = typeof value === 'string' ? value.split(/[,，\n]/) : value;
  if (!Array.isArray(list) || list.length > 30) fail(`${label} must be a list of up to 30 words.`);
  return [...new Set(list.map(item => text(item, label, { max: 60 })).filter(Boolean))];
}
export function isoDate(value, label, { nullable = false } = {}) {
  if (value === null && nullable) return null;
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail(`${label} must be an ISO date.`);
  return new Date(value).toISOString();
}
export function httpUrl(value, label) {
  const raw = text(value, label, { min: 1, max: 2048 });
  let url;
  try { url = new URL(raw); } catch { fail(`${label} must be a full http(s) link.`); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) fail(`${label} must be a full http(s) link.`);
  return url.href;
}

export function searchInput(input, current = null) {
  const value = { ...(current || {}), ...input };
  const sites = Array.isArray(value.sites) ? [...new Set(value.sites)] : fail('Sites must be a list.');
  if (!sites.length || sites.some(site => !SITE_IDS.includes(site))) fail(`Choose at least one site from: ${SITE_IDS.join(', ')}.`);
  return {
    name: text(value.name || value.keywords, 'Name', { min: 1, max: 80 }),
    keywords: text(value.keywords, 'Keywords', { min: 1, max: 200 }),
    location: text(value.location, 'Location', { max: 120, optional: true }),
    distance: integer(value.distance ?? null, 'Distance', 0, 200, { nullable: true }),
    sites,
    hoursOld: integer(value.hoursOld ?? null, 'Posted within (hours)', 1, 24 * 60, { nullable: true }),
    jobType: oneOf(value.jobType ?? null, JOB_TYPES, 'Job type', { nullable: true }),
    isRemote: boolean(value.isRemote ?? false, 'Remote'),
    resultsWanted: integer(value.resultsWanted ?? 25, 'Results per site', 1, 200),
    country: oneOf(value.country ?? 'usa', Object.keys(COUNTRIES), 'Country'),
    titleInclude: words(value.titleInclude, 'Title must include'),
    excludeKeywords: words(value.excludeKeywords, 'Exclude words'),
    enabled: boolean(value.enabled ?? true, 'Enabled'),
  };
}

const LINK_LABELS = { github: 'GitHub link', website: 'Website link' };
// A profile link may be typed without https://.
function profileLink(value, label) {
  const link = text(value, label, { max: 300, optional: true });
  if (!link) return '';
  if (/^[a-z][\w+.-]*:/i.test(link) && !/^https?:\/\//i.test(link)) fail(`${label} must be a web link.`);
  return httpUrl(/^https?:\/\//i.test(link) ? link : `https://${link}`, label);
}
// Schools or jobs in the profile; entries left empty are dropped.
function profileEntries(value, fields, max, label) {
  if (!Array.isArray(value)) fail(`${label} must be a list.`);
  if (value.length > max) fail(`${label} can have up to ${max} entries.`);
  return value.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) fail(`${label} entries must be objects.`);
    const out = Object.fromEntries(Object.entries(fields).map(([key, rule]) => {
      if (rule === 'boolean') return [key, entry[key] === undefined ? false : boolean(entry[key], `${label}: ${key}`)];
      if (rule === 'month') {
        const date = monthOf(entry[key] ?? '');
        if (date === null) fail(`${label} dates must look like 2024-08 or 2024.`);
        return [key, date];
      }
      return [key, text(entry[key], `${label}: ${key}`, { max: rule, optional: true })];
    }));
    if (out.current) out.end = '';
    return out;
  }).filter(entry => Object.entries(fields).some(([key, rule]) => typeof rule === 'number' && entry[key]));
}

export function settingsPatch(input, current = {}) {
  const patch = {};
  const section = (key, build) => {
    if (!has(input, key)) return;
    if (!input[key] || typeof input[key] !== 'object' || Array.isArray(input[key])) fail(`${key} must be an object.`);
    patch[key] = build(input[key]);
  };
  const pick = (source, rules) => Object.fromEntries(Object.entries(rules).filter(([key]) => has(source, key)).map(([key, rule]) => [key, rule(source[key])]));
  section('schedule', value => pick(value, {
    enabled: item => boolean(item, 'Daily search'),
    time: item => (/^([01]?\d|2[0-3]):[0-5]\d$/.test(item || '') ? item.padStart(5, '0') : fail('Time must look like 08:30.')),
  }));
  // A whole number for each job board named; boards left out keep theirs.
  const perSite = (value, label, max) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail(`${label} must be an object of site: number.`);
    const unknown = Object.keys(value).find(site => !SITE_IDS.includes(site));
    if (unknown) fail(`${label}: unknown site ${unknown}. Sites are: ${SITE_IDS.join(', ')}.`);
    return Object.fromEntries(Object.entries(value).map(([site, number]) => [site, integer(number, `${label} (${site})`, 0, max)]));
  };
  section('sources', value => pick(value, {
    mode: item => oneOf(item, SOURCE_MODES, 'Results per source'),
    total: item => integer(item, 'Results per run', 1, TOTAL_MAX),
    counts: item => perSite(item, 'Results per source', COUNT_MAX),
    shares: item => perSite(item, 'Share per source', SHARE_MAX),
  }));
  section('ai', value => pick(value, {
    provider: item => oneOf(item, PROVIDER_IDS, 'AI provider'),
    claudeCommand: item => text(item, 'Claude Code path', { max: 1024, optional: true }),
    codexCommand: item => text(item, 'Codex path', { max: 1024, optional: true }),
    antigravityCommand: item => text(item, 'Antigravity path', { max: 1024, optional: true }),
    model: item => {
      const model = text(item, 'Model', { max: 100, optional: true });
      const provider = value.provider || current.provider || 'claude-cli';
      if (model && (!validModelId(provider, model) || !belongsTo(provider, model))) fail('Model must be a model id such as claude-opus-5-6.');
      return model;
    },
    apiKey: item => (item === null ? '' : text(item, 'API key', { max: 400 })),
    openaiApiKey: item => (item === null ? '' : text(item, 'OpenAI API key', { max: 400 })),
    scoreMode: item => oneOf(item, SCORE_MODES, 'Scoring mode'),
    language: item => oneOf(item, ['zh', 'en'], 'Language'),
    maxPerRun: item => integer(item, 'Scores per run', 0, 1000),
    lowScore: item => integer(item, 'Low-score line', 1, 100),
    parallel: item => integer(item, 'Scores at the same time', 1, 8),
    effort: item => (item === '' ? '' : oneOf(item, EFFORTS, 'Effort')),
    // 评分公式: a weight for every part, at least one of them above zero, and the most a score with a hard
    // requirement unmet can be.
    scoreWeights: item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) fail('Score weights must be an object with a weight for each part.');
      const weights = Object.fromEntries(SCORE_PARTS.map(part => [part, integer(item[part], `Weight for ${part}`, 0, WEIGHT_MAX)]));
      if (!SCORE_PARTS.some(part => weights[part] > 0)) fail('Give at least one part of the score a weight above zero.');
      return weights;
    },
    blockerCap: item => integer(item, 'Score cap with a hard requirement unmet', 0, 100),
    // How many points the AI may move a total for a special statement in the posting; 0 keeps to the formula.
    scoreAdjust: item => integer(item, 'Points the AI may adjust a score by', 0, ADJUST_LIMIT),
  }));
  section('updates', value => pick(value, {
    autoCheck: item => boolean(item, 'Daily update check'),
  }));
  section('desktop', value => pick(value, {
    closeToTray: item => boolean(item, 'Keep running after closing the window'),
    openAtLogin: item => boolean(item, 'Start with the computer'),
  }));
  section('tracking', value => pick(value, {
    followUpDays: item => integer(item, 'Follow-up days', 0, 90),
    ghostDays: item => integer(item, 'No-reply days', 0, 180),
    checkClosed: item => boolean(item, 'Check closed postings'),
  }));
  section('notifications', value => pick(value, {
    desktop: item => boolean(item, 'Desktop notifications'),
    minScore: item => integer(item, 'High-match score', 0, 100),
  }));
  section('jobspy', value => pick(value, {
    autoUpdate: item => boolean(item, 'Automatic JobSpy updates'),
    runner: item => oneOf(item, ['builtin', 'own'], 'JobSpy'),
    pythonCommand: item => text(item, 'Python command', { max: 1024, optional: true }),
  }));
  section('applicant', value => pick(value, {
    ...Object.fromEntries(Object.entries(APPLICANT_FIELDS).map(([key, rule]) => [key, item => {
      if (!Array.isArray(rule)) return LINK_FIELDS.includes(key) ? profileLink(item, LINK_LABELS[key]) : text(item, key, { max: rule, optional: true });
      if (!rule.includes(item ?? '')) fail(`${key} must be yes, no or empty.`);
      return item ?? '';
    }])),
    email: item => {
      const email = text(item, 'email', { max: 200, optional: true });
      if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail('Email must look like name@example.com.');
      return email;
    },
    education: item => profileEntries(item, EDUCATION_FIELDS, MAX_EDUCATION, 'Education'),
    experience: item => profileEntries(item, EXPERIENCE_FIELDS, MAX_EXPERIENCE, 'Work experience'),
    declineEeo: item => boolean(item, 'Decline voluntary self-identification'),
  }));
  // 技能需求: the word list as the user keeps it. Each list is replaced whole.
  const skillRef = (item, label) => {
    const id = text(item, label, { min: 1, max: 120 });
    if (/[\u0000-\u001f]/.test(id)) fail(`${label} is not a skill of the list.`);
    return id;
  };
  section('skills', value => pick(value, {
    added: item => {
      if (!Array.isArray(item) || item.length > MAX_SKILL_WORDS) fail(`Added skills must be a list of at most ${MAX_SKILL_WORDS}.`);
      const names = new Set();
      return item.map(entry => {
        const name = text(entry?.name, 'Skill name', { min: 1, max: 40 });
        if (names.has(name.toLowerCase())) fail(`${name} is in the list twice.`);
        names.add(name.toLowerCase());
        const aliases = entry?.aliases === undefined ? [] : entry.aliases;
        if (!Array.isArray(aliases) || aliases.length > 10) fail('A skill has at most 10 other spellings.');
        return { name, aliases: [...new Set(aliases.map(alias => text(alias, 'Other spelling', { min: 1, max: 40 })))] };
      });
    },
    merged: item => {
      if (!Array.isArray(item) || item.length > MAX_SKILL_WORDS) fail(`Merged skills must be a list of at most ${MAX_SKILL_WORDS}.`);
      return item.map(entry => {
        const pair = { from: skillRef(entry?.from, 'Merged skill'), to: skillRef(entry?.to, 'Skill to merge into') };
        if (pair.from === pair.to) fail('A skill cannot be merged into itself.');
        return pair;
      });
    },
    hidden: item => {
      if (!Array.isArray(item) || item.length > MAX_SKILL_WORDS) fail(`Hidden skills must be a list of at most ${MAX_SKILL_WORDS}.`);
      return [...new Set(item.map(entry => skillRef(entry, 'Hidden skill')))];
    },
    line: item => (SKILL_LINES.includes(item) ? item : fail(`The line for rare skills is one of ${SKILL_LINES.join(', ')} percent.`)),
    model: item => boolean(item, 'Reading with the model'),
    source: item => oneOf(item, ['words', 'model'], 'Skills source'),
  }));
  if (has(input, 'language')) patch.language = oneOf(input.language, LANGUAGES, 'Language');
  if (has(input, 'retentionDays')) patch.retentionDays = integer(input.retentionDays, 'Keep postings (days)', 7, 365);
  if (!Object.keys(patch).length) fail('Provide at least one setting.');
  return patch;
}

// The API key never leaves the server; the interface only learns whether one is set.
// A new key needs its service and the key; a change takes a name, a new key
// or active: true (which key is in use; it is given up by choosing another).
// workspace: only a Claude key that works in every workspace has one; '' takes it off.
export function apiKeyInput(input, { partial = false } = {}) {
  const out = {};
  if (!partial) out.service = oneOf(input.service, API_SERVICES, 'Service');
  if (has(input, 'name') || !partial) out.name = text(input.name, 'Name', { max: 60, optional: true });
  if (has(input, 'key') || !partial) {
    out.key = text(input.key, 'API key', { min: 1, max: 400 });
    if (/\s/.test(out.key)) fail('An API key has no spaces in it.');
  }
  if (out.service === 'compatible' || (partial && has(input, 'baseUrl'))) {
    out.baseUrl = compatibleBase(text(input.baseUrl, 'Base URL', { max: 1024 }));
    if (!out.baseUrl) fail('Use an HTTPS base URL without credentials, query or fragment. HTTP is allowed only on loopback.');
  }
  if (out.service === 'compatible' || (partial && has(input, 'model'))) {
    out.model = text(input.model, 'Model', { max: 100 });
    if (!validModelId('compatible-api', out.model)) fail('Enter a valid model ID.');
  }
  if (has(input, 'contextSize')) {
    if (!partial && out.service !== 'compatible') fail('Only Other models accepts a context size.');
    out.contextSize = integer(input.contextSize, 'Context size', COMPATIBLE_CONTEXT.min, COMPATIBLE_CONTEXT.max, { nullable: true });
  }
  if (has(input, 'workspace') && (partial || out.service === 'anthropic')) {
    out.workspace = text(input.workspace, 'Workspace ID', { max: 90, optional: true });
    if (out.workspace && !WORKSPACE_ID.test(out.workspace)) fail('A workspace ID starts with wrkspc_. Copy it from the ID column of the Workspaces page in the Claude Console.');
  }
  if (partial && has(input, 'active')) {
    if (input.active !== true) fail('Choose another key to use instead.');
    out.active = true;
  }
  // What the key may spend, in US dollars: its balance from now on, or a budget for each month. null stops counting.
  if (partial && has(input, 'allowance')) {
    if (input.allowance === null) out.allowance = null;
    else {
      const amount = Number(input.allowance?.amount);
      if (typeof input.allowance !== 'object' || !Number.isFinite(amount) || amount <= 0 || amount > 1000000) fail('Enter the allowance as an amount in US dollars, more than 0.');
      out.allowance = { kind: oneOf(input.allowance.kind ?? 'balance', ['balance', 'monthly'], 'Allowance'), amount: Math.round(amount * 100) / 100 };
    }
  }
  if (!Object.keys(out).length) fail('Provide a name, a key, a workspace, active or an allowance.');
  return out;
}

// Enough of a key to tell two apart, never the key.
const keyHint = key => (key.length >= 16 ? `${key.slice(0, 7)}…${key.slice(-4)}` : '…');
export const publicApiKey = ({ key, ...entry }) => ({ ...entry, hint: keyHint(String(key || '')) });

// What the interface and MCP see: no key ever comes back in settings.
export function publicSettings(settings) {
  const { apiKey, openaiApiKey, geminiApiKey, compatibleApiKey, compatibleBaseUrl, workspace, ...ai } = settings.ai;
  return { ...settings, apiKeys: (settings.apiKeys || []).map(publicApiKey),
    ai: { ...ai, hasApiKey: Boolean(apiKey), apiKeyFromEnv: !apiKey && Boolean(process.env.ANTHROPIC_API_KEY),
      hasGeminiApiKey: Boolean(geminiApiKey), geminiKeyFromEnv: !geminiApiKey && Boolean(process.env.GEMINI_API_KEY),
      hasCompatibleApiKey: Boolean(compatibleApiKey && compatibleBaseUrl),
      hasOpenaiApiKey: Boolean(openaiApiKey), openaiKeyFromEnv: !openaiApiKey && Boolean(process.env.OPENAI_API_KEY) } };
}

// What to look a company's job board up by: its name, a link, or both; keywords pick the jobs shown.
export function companySearch(input) {
  const company = text(input.company, 'Company', { max: 120, optional: true });
  const url = text(input.url, 'Link', { max: 2048, optional: true });
  if (!company && !url) fail('Give the company\'s name, or a link to its careers page, its job board or one of its jobs.');
  return { company, url, keywords: text(input.keywords, 'Keywords', { max: 200, optional: true }),
    limit: has(input, 'limit') ? integer(input.limit, 'Limit', 1, 25) : 8 };
}

export function recommendInput(input) {
  return { preference: text(input.preference, 'Preferences', { max: 500, optional: true }) };
}

export function recommendView(input) {
  return { hidden: boolean(input.hidden, 'Hidden') };
}

export function scoringInput(input) {
  const limit = has(input, 'limit') ? integer(input.limit, 'Scores per run', 0, 1000) : undefined;
  if (!has(input, 'postingIds')) return { limit };
  if (!Array.isArray(input.postingIds) || !input.postingIds.length || input.postingIds.length > 1000) {
    fail('Choose between 1 and 1000 postings.');
  }
  return { ids: input.postingIds.map(id => text(id, 'Posting id', { min: 1 })), limit };
}

export function postingStatus(input) {
  return oneOf(input.status, POSTING_STATUSES.filter(status => status !== 'applied'), 'Status');
}

export function applicationPatch(input) {
  const patch = {};
  if (has(input, 'status')) patch.status = oneOf(input.status, APPLICATION_STATUSES, 'Status');
  if (has(input, 'note')) patch.note = text(input.note, 'Note', { max: 2000, optional: true });
  if (has(input, 'notes')) patch.notes = text(input.notes, 'Notes', { max: 20000, optional: true });
  if (has(input, 'contact')) patch.contact = text(input.contact, 'Contact', { max: 500, optional: true });
  if (has(input, 'nextFollowUpAt')) patch.nextFollowUpAt = isoDate(input.nextFollowUpAt, 'Follow-up date', { nullable: true });
  if (has(input, 'appliedAt')) patch.appliedAt = isoDate(input.appliedAt, 'Applied date');
  if (has(input, 'statusAt')) patch.statusAt = isoDate(input.statusAt, 'Status date');
  if (!Object.keys(patch).length) fail('Provide at least one field to update.');
  return patch;
}

export function applyInput(input) {
  return {
    appliedAt: has(input, 'appliedAt') && input.appliedAt !== null ? isoDate(input.appliedAt, 'Applied date') : null,
    note: text(input.note, 'Note', { max: 2000, optional: true }),
  };
}

export function manualApplication(input) {
  return {
    company: text(input.company, 'Company', { min: 1, max: 160 }),
    title: text(input.title, 'Title', { min: 1, max: 240 }),
    jobUrl: input.jobUrl ? httpUrl(input.jobUrl, 'Job link') : null,
    ...applyInput(input),
  };
}

// A job the user found elsewhere (or Claude found for them); stored like any other.
export function manualPosting(input) {
  const jobUrl = httpUrl(input.jobUrl, 'Job link');
  try {
    return posting({
      site: 'manual', externalId: createHash('sha256').update(jobUrl).digest('hex').slice(0, 24),
      title: text(input.title, 'Title', { min: 1, max: 240 }), company: text(input.company, 'Company', { min: 1, max: 160 }),
      location: text(input.location, 'Location', { max: 160, optional: true }),
      isRemote: has(input, 'isRemote') ? boolean(input.isRemote, 'Remote') : null,
      jobType: input.jobType ? oneOf(input.jobType, JOB_TYPES, 'Job type') : null,
      description: text(input.description, 'Description', { max: 100000, optional: true }),
      jobUrl, datePosted: !input.datePosted ? null : /^\d{4}-\d\d-\d\d$/.test(input.datePosted) ? input.datePosted : isoDate(input.datePosted, 'Posted date'),
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    fail(error.message);
  }
}

export function monthParam(value, { optional = true } = {}) {
  if ((value === undefined || value === null || value === '') && optional) return null;
  if (typeof value !== 'string' || !/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) fail('Month must look like 2026-10.');
  return value;
}
function goalItem(item, { allowZero = false } = {}) {
  if (!item || typeof item !== 'object') fail('Each goal needs a metric and a target.');
  const metric = oneOf(item.metric, GOAL_METRICS, 'Goal');
  return {
    ...(typeof item.id === 'string' && item.id ? { id: item.id } : {}),
    metric,
    name: metric === 'custom' ? text(item.name, 'Goal name', { min: 1, max: 60 }) : '',
    target: integer(item.target, 'Monthly target', allowZero ? 0 : 1, 1000),
  };
}
// The whole set of a month's goals, as the goal editor saves it.
export function goalsInput(input) {
  if (!Array.isArray(input.goals) || input.goals.length > MAX_GOALS) fail(`Goals must be a list of up to ${MAX_GOALS}.`);
  const goals = input.goals.map(item => goalItem(item));
  const keys = goals.map(goal => (goal.metric === 'custom' ? `custom:${goal.name.toLowerCase()}` : goal.metric));
  if (new Set(keys).size !== keys.length) fail('Each goal can appear only once in a month.');
  return { month: monthParam(input.month, { optional: false }), goals };
}
export function goalInput(input) {
  return { month: monthParam(input.month), goal: goalItem(input, { allowZero: true }) };
}
export function goalLogInput(input) {
  const amount = input.amount ?? 1;
  if (!Number.isInteger(amount) || amount === 0 || Math.abs(amount) > 100) fail('Amount must be a whole number from -100 to 100, not 0.');
  return { amount };
}

// What Claude asks the Dayjob browser to do (desktop/browser.cjs carries it out).
export const BROWSER_ACTIONS = ['open', 'read', 'screenshot', 'click', 'hover', 'type', 'select', 'options', 'answers', 'key', 'scroll', 'navigate', 'autofill', 'upload', 'transcript', 'tabs', 'handshake'];
// How many dropdowns one call reads the options of, and how many fields one call answers.
export const BROWSER_OPTIONS_MAX = 30;
export const BROWSER_ANSWERS_MAX = 40;
export const BROWSER_KEYS = ['Enter', 'Escape', 'Tab', 'Backspace', 'Delete', 'Space', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'PageDown', 'PageUp', 'Home', 'End'];

export function browserInput(action, input) {
  const flag = key => (has(input, key) && input[key] !== null ? boolean(input[key], key) : false);
  const ref = () => {
    if (typeof input.ref !== 'string' || !/^e\d{1,7}$/.test(input.ref)) fail('ref must be an element ref from dayjob_browser_read, such as e12.');
    return input.ref;
  };
  // What the mouse goes for, said one way: an element's ref, the words on it, or a point of the last screenshot.
  const aim = () => {
    const given = key => has(input, key) && input[key] !== null && input[key] !== undefined;
    const point = given('x') || given('y');
    if ([given('ref'), given('text'), point].filter(Boolean).length !== 1) fail('Say what to aim at in one way: ref (from dayjob_browser_read), text (the words on it), or x and y (a point in the last screenshot).');
    if (given('ref')) return { ref: ref() };
    if (given('text')) return { text: text(input.text, 'text', { min: 1, max: 200 }) };
    return { x: integer(input.x, 'x', 0, 10000), y: integer(input.y, 'y', 0, 10000) };
  };
  switch (action) {
    case 'open': return { url: httpUrl(input.url, 'url'), newTab: flag('newTab') };
    case 'read': return { query: text(input.query, 'query', { max: 200, optional: true }),
      maxChars: has(input, 'maxChars') && input.maxChars !== null ? integer(input.maxChars, 'maxChars', 500, 60000) : 15000 };
    case 'screenshot': return {};
    case 'click': return aim();
    case 'hover': return aim();
    case 'type':
      if (typeof input.text !== 'string' || input.text.length > 10000) fail('text must be text of up to 10000 characters.');
      return { ref: ref(), text: input.text, append: flag('append'), pressEnter: flag('pressEnter') };
    case 'select': return { ref: ref(), option: text(input.option, 'option', { min: 1, max: 200 }) };
    // refs: the dropdowns to read the options of; none: every one on the page whose options no reading tells.
    case 'options': {
      if (input.refs == null) return {};
      if (!Array.isArray(input.refs) || !input.refs.length || input.refs.length > BROWSER_OPTIONS_MAX || input.refs.some(item => typeof item !== 'string' || !/^e\d{1,7}$/.test(item))) {
        fail(`refs must be a list of one to ${BROWSER_OPTIONS_MAX} element refs, such as e12.`);
      }
      return { refs: input.refs };
    }
    // Several fields answered in one call: value (the text to type, or the option to choose) or checked, by ref.
    case 'answers': {
      if (!Array.isArray(input.answers) || !input.answers.length || input.answers.length > BROWSER_ANSWERS_MAX) fail(`answers must be a list of one to ${BROWSER_ANSWERS_MAX} answers.`);
      return { answers: input.answers.map(item => {
        if (!item || typeof item !== 'object' || typeof item.ref !== 'string' || !/^e\d{1,7}$/.test(item.ref)) fail('Each answer needs the ref of its field, such as e12.');
        const given = key => has(item, key) && item[key] !== null && item[key] !== undefined;
        if (given('value') && (typeof item.value !== 'string' || item.value.length > 10000)) fail('value must be text of up to 10000 characters.');
        if (!given('value') && !given('checked')) fail('Each answer needs a value (the text to type, or the option to choose) or checked (true or false).');
        return { ref: item.ref, ...(given('value') ? { value: item.value } : {}), ...(given('checked') ? { checked: boolean(item.checked, 'checked') } : {}) };
      }) };
    }
    case 'key': return { key: oneOf(input.key, BROWSER_KEYS, 'key') };
    case 'scroll': return { direction: input.direction == null ? 'down' : oneOf(input.direction, ['up', 'down'], 'direction'), ref: input.ref == null ? null : ref() };
    case 'navigate': return { action: oneOf(input.action, ['back', 'forward', 'reload'], 'action') };
    // resumeId: a resume to attach in place of the one that fits the job; resume: false leaves the resume field alone.
    case 'autofill': return { resumeId: input.resumeId == null ? null : text(input.resumeId, 'resumeId', { min: 1, max: 80 }), resume: has(input, 'resume') && input.resume !== null ? boolean(input.resume, 'resume') : true };
    case 'upload': return { resumeId: input.resumeId == null ? null : text(input.resumeId, 'resumeId', { min: 1, max: 80 }) };
    // transcriptIds: the transcripts to attach in place of the one Dayjob would pick (several only into a field that takes several).
    case 'transcript': {
      if (input.transcriptIds == null) return { transcriptIds: null };
      if (!Array.isArray(input.transcriptIds) || !input.transcriptIds.length || input.transcriptIds.length > 4) fail('transcriptIds must be a list of one to four transcript ids.');
      return { transcriptIds: input.transcriptIds.map(id => text(id, 'transcriptIds', { min: 1, max: 80 })) };
    }
    // What Dayjob reads from a Handshake job page: the one at url, or the one that is open. It keeps nothing.
    case 'handshake': return { url: input.url == null || input.url === '' ? null : httpUrl(input.url, 'url') };
    case 'tabs': {
      const chosen = input.action == null ? 'list' : oneOf(input.action, ['list', 'switch', 'close'], 'action');
      if (chosen !== 'list' && (typeof input.tabId !== 'string' || !/^tab-\d{1,6}$/.test(input.tabId))) fail('tabId is required; list the tabs to get it.');
      return { action: chosen, tabId: chosen === 'list' ? null : input.tabId };
    }
    default: return fail('Unknown browser action.');
  }
}
