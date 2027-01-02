import { postingSourcesStore } from './posting-sources.mjs';
import { postingBatches, deletePostings } from './posting-batches.mjs';
import { randomUUID } from 'node:crypto';
import { closeCheck } from './close-check.mjs';
import { dedupeKey, postingId } from './normalize.mjs';
import { transaction } from './db.mjs';
import { planMatches, revision } from './match-plan.mjs';
import { ambiguousResume, pickResume, rankResumes, resumeTerms } from './keywords.mjs';
import { splitCompanyId } from './scrapers/company-boards.mjs';
import { boardKey, nameKey } from './company-finder.mjs';
import { DEFAULT_APPLICANT, migrateApplicant } from './applicant.mjs';
import { costOf, KEY_SERVICE, METERED, PRICES_AS_OF } from './scoring/prices.mjs';
import { COMPATIBLE_CONTEXT } from './scoring/models.mjs';
import { DEFAULT_ADJUST_MAX, DEFAULT_BLOCKER_CAP, DEFAULT_WEIGHTS, cleanAdjust, cleanParts, formulaOf, totalScore, verdictFor } from './scoring/formula.mjs';
import { DEFAULT_SOURCES } from './source-quota.mjs';
import { webJob } from './web-jobs.mjs';

export const POSTING_STATUSES = ['new', 'saved', 'dismissed', 'applied'];
// A missing receipt creates 'unconfirmed'. It is filterable but
// cannot be assigned manually to a confirmed application.
export const APPLICATION_STAGES = ['applied', 'oa', 'interview', 'offer', 'accepted', 'rejected', 'withdrawn', 'ghosted'];
export const APPLICATION_STATUSES = ['unconfirmed', ...APPLICATION_STAGES];
export const OPEN_APPLICATION_STATUSES = ['applied', 'oa', 'interview', 'offer'];
// Set by the tracker; a status change by the user clears them.
export const AUTO_FLAGS = ['ghost-suspected', 'follow-up-due'];
export const MAX_RESUMES = 3;
// auto: after each search; saved: the jobs the user saves; manual: only on request.
export const SCORE_MODES = ['auto', 'saved', 'manual'];
// The services an API key can be for, and how many keys Dayjob keeps.
export const API_SERVICES = Object.values(KEY_SERVICE);
export const MAX_API_KEYS = 12;

const APP_DEFAULTS = {
  language: 'zh',
  schedule: { enabled: true, time: '08:30' },
  // How many results each board is asked for in a run (source-quota.mjs).
  sources: DEFAULT_SOURCES,
  // effort '' is the model's own default.
  // scoreWeights, blockerCap, scoreAdjust: the score formula (scoring/formula.mjs).
  ai: { provider: 'claude-cli', claudeCommand: '', codexCommand: '', antigravityCommand: '', model: '', apiKey: '', openaiApiKey: '', scoreMode: 'auto', language: 'zh', maxPerRun: 40, parallel: 4, lowScore: 60, effort: '',
    scoreWeights: { ...DEFAULT_WEIGHTS }, blockerCap: DEFAULT_BLOCKER_CAP, scoreAdjust: DEFAULT_ADJUST_MAX },
  tracking: { followUpDays: 7, ghostDays: 21, checkClosed: true },
  notifications: { desktop: true, minScore: 75 },
  updates: { autoCheck: true },
  // openAtLogin: Dayjob starts with the computer, in the tray (the desktop app registers itself with the system).
  desktop: { closeToTray: true, openAtLogin: false },
  applicant: DEFAULT_APPLICANT,
  // { id, service, name, key, active, allowance?, workspace? }: one key per service is the one in use.
  // workspace: the workspace ID a Claude key that works in every workspace sends with each request.
  // allowance { kind: 'balance' | 'monthly', amount, at }: what the user says the key may spend, in US dollars.
  apiKeys: [],
  retentionDays: 45,
  // 技能需求 (skills.mjs): entries the user added ({ name, aliases }), learned words merged into an entry
  // ({ from, to }), entries hidden from the page (ids), and the share under which a skill goes into the fold.
  // model: whether the model reads descriptions for this page (off: nothing here calls a model); source: what the
  // page counts by ('words' or 'model').
  skills: { added: [], merged: [], hidden: [], line: 5, model: false, source: 'words' },
};

// Callers rendering the 0.95 settings form from these defaults need an empty
// object. It has no options and is never part of stored or served settings.
export const DEFAULT_SETTINGS = { ...APP_DEFAULTS, jobspy: {} };

const json = (value, fallback) => {
  if (value === null || value === undefined) return fallback;
  try { return JSON.parse(value); } catch { return fallback; }
};
const bool = value => (value === null || value === undefined ? null : Boolean(value));
const int = value => (value === true ? 1 : value === false ? 0 : value ?? null);

// One key per service is in use: the one marked active, or else the first.
const inUse = (items, service) => items.find(item => item.service === service && item.active) ?? items.find(item => item.service === service) ?? null;
function oneInUse(items) {
  const chosen = new Map(API_SERVICES.map(service => [service, inUse(items, service)?.id]));
  return items.map(item => ({ ...item, active: chosen.get(item.service) === item.id }));
}
// The older one-key-per-service setting: a key replaces the one in use (or
// becomes the first), and '' removes the one in use.
function withKeyInUse(items, service, key) {
  const current = inUse(items, service);
  if (!key) return current ? items.filter(item => item.id !== current.id) : items;
  if (current) return items.map(item => (item.id === current.id ? { ...item, key } : item));
  return [...items, { id: randomUUID(), service, name: '', key, active: true }];
}

function merge(base, patch) {
  const out = { ...base };
  for (const [key, value] of Object.entries(patch || {})) {
    out[key] = value && typeof value === 'object' && !Array.isArray(value) && base[key] && typeof base[key] === 'object'
      ? merge(base[key], value) : value;
  }
  return out;
}

export function createRepository(db, { now = () => new Date() } = {}) {
  const iso = () => now().toISOString();
  const q = sql => db.prepare(sql);

  // ---------- settings ----------
  const storedSettings = () => json(q("SELECT value FROM settings WHERE key = 'app'").get()?.value, {});
  // False until a language has been picked. A first launch then takes the system's language and saves it.
  const languageChosen = () => typeof storedSettings().language === 'string';
  function getSettings() {
    const stored = storedSettings();
    delete stored.jobspy;
    // Up to 0.2.0 scoring was an on/off switch; off now means "only when I ask".
    if (stored.ai && typeof stored.ai === 'object') {
      if (stored.ai.scoreMode === undefined && stored.ai.autoScore === false) stored.ai.scoreMode = 'manual';
      delete stored.ai.autoScore;
      // Up to 0.7.0 (saved without codexCommand) effort only reached the
      // Claude API; Claude Code keeps running at its own default.
      if (stored.ai.codexCommand === undefined && stored.ai.provider !== 'anthropic-api') stored.ai.effort = '';
    }
    if (stored.applicant) stored.applicant = migrateApplicant(stored.applicant);
    // Up to 0.22 there was one key per service, kept inside ai.
    if (!Array.isArray(stored.apiKeys)) {
      stored.apiKeys = [['anthropic', stored.ai?.apiKey], ['openai', stored.ai?.openaiApiKey]].filter(([, key]) => key)
        .map(([service, key]) => ({ id: `first-${service}`, service, name: '', key, active: true }));
    }
    const settings = merge(APP_DEFAULTS, stored);
    settings.apiKeys = oneInUse(settings.apiKeys);
    // The scoring providers read the key in use from ai, as they always have.
    settings.ai.apiKey = inUse(settings.apiKeys, 'anthropic')?.key || '';
    settings.ai.workspace = inUse(settings.apiKeys, 'anthropic')?.workspace || '';
    settings.ai.openaiApiKey = inUse(settings.apiKeys, 'openai')?.key || '';
    settings.ai.geminiApiKey = inUse(settings.apiKeys, 'gemini')?.key || '';
    const compatible = inUse(settings.apiKeys, 'compatible');
    settings.ai.compatibleApiKey = compatible?.key || '';
    settings.ai.compatibleBaseUrl = compatible?.baseUrl || '';
    settings.ai.compatibleModel = compatible?.model || '';
    settings.ai.compatibleContextSize = compatible?.contextSize ?? COMPATIBLE_CONTEXT.default;
    return settings;
  }
  // Only apiKeys stores the credentials and the endpoint paired with each key.
  function saveSettings(settings, { keepLanguage = true } = {}) {
    const { apiKey, openaiApiKey, geminiApiKey, compatibleApiKey, compatibleBaseUrl, compatibleModel, compatibleContextSize, workspace, ...ai } = settings.ai || {};
    const { language, jobspy, ...rest } = settings;
    q("INSERT INTO settings (key, value) VALUES ('app', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value")
      .run(JSON.stringify({ ...(keepLanguage ? { language } : {}), ...rest, ai }));
    return getSettings();
  }
  function updateSettings(patch) {
    const current = getSettings();
    let apiKeys = patch.apiKeys ?? current.apiKeys;
    for (const [field, service] of [['apiKey', 'anthropic'], ['openaiApiKey', 'openai']]) {
      if (patch.ai && Object.hasOwn(patch.ai, field)) apiKeys = withKeyInUse(apiKeys, service, patch.ai[field]);
    }
    // The default language is not written down before someone picks one, or saving any other setting would count as picking it.
    const saved = saveSettings(merge(current, { ...patch, apiKeys }), { keepLanguage: languageChosen() || typeof patch.language === 'string' });
    // A formula that changed works every kept score out again from its parts: no AI is asked.
    if (JSON.stringify(formulaOf(saved.ai)) !== JSON.stringify(formulaOf(current.ai))) reweighScores(formulaOf(saved.ai));
    return saved;
  }

  // ---------- API keys ----------
  const getApiKey = id => getSettings().apiKeys.find(item => item.id === id) ?? null;
  // The first key for a service is the one in use.
  function addApiKey({ service, name = '', key, workspace = '', baseUrl, model, contextSize }) {
    const items = getSettings().apiKeys;
    const entry = { id: randomUUID(), service, name, key, ...(service === 'compatible' ? { baseUrl, model } : {}), active: !items.some(item => item.service === service), ...(workspace && service === 'anthropic' ? { workspace } : {}) };
    if (service === 'compatible' && contextSize != null) entry.contextSize = contextSize;
    return { entry, settings: updateSettings({ apiKeys: [...items, entry] }) };
  }
  // active: true moves "in use" to this key; the other keys of its service give it up.
  // allowance: an amount starts the count again from now; null stops counting.
  // workspace: the ID a key that works in every workspace runs in; '' takes it off.
  function updateApiKey(id, { name, key, active, allowance, workspace, baseUrl, model, contextSize }) {
    const target = getApiKey(id);
    if (!target) return null;
    return updateSettings({ apiKeys: getSettings().apiKeys.map(item => {
      if (item.id !== id) return active && item.service === target.service ? { ...item, active: false } : item;
      const next = { ...item, ...(name === undefined ? {} : { name }), ...(key === undefined ? {} : { key }), ...(active ? { active: true } : {}) };
      if (item.service === 'compatible') {
        if (model !== undefined) next.model = model;
        if (contextSize === null) delete next.contextSize;
        else if (contextSize !== undefined) next.contextSize = contextSize;
        if (baseUrl !== undefined) {
          if (new URL(baseUrl).origin !== new URL(item.baseUrl).origin) next.key = key || '';
          next.baseUrl = baseUrl;
        }
      }
      if (workspace) next.workspace = workspace;
      else if (workspace === '') delete next.workspace;
      if (allowance === null) delete next.allowance;
      else if (allowance) next.allowance = { kind: allowance.kind, amount: allowance.amount, at: iso() };
      return next;
    }) });
  }
  // Removing the key in use hands the service's next key the job.
  function deleteApiKey(id) {
    return getApiKey(id) ? updateSettings({ apiKeys: getSettings().apiKeys.filter(item => item.id !== id) }) : null;
  }
  function getMeta(key) { return json(q('SELECT value FROM settings WHERE key = ?').get(`meta:${key}`)?.value, null); }
  function setMeta(key, value) {
    q('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(`meta:${key}`, JSON.stringify(value));
  }

  // ---------- searches ----------
  const searchRow = row => row && ({
    id: row.id, name: row.name, keywords: row.keywords, location: row.location, distance: row.distance,
    sites: json(row.sites, []), hoursOld: row.hours_old, jobType: row.job_type, isRemote: Boolean(row.is_remote),
    resultsWanted: row.results_wanted, country: row.country, titleInclude: json(row.title_include, []),
    excludeKeywords: json(row.exclude_keywords, []), enabled: Boolean(row.enabled),
    createdAt: row.created_at, updatedAt: row.updated_at, lastRunAt: row.last_run_at,
  });
  function listSearches() { return q('SELECT * FROM searches ORDER BY created_at').all().map(searchRow); }
  function getSearch(id) { return searchRow(q('SELECT * FROM searches WHERE id = ?').get(id)); }
  function saveSearch(input, id = randomUUID()) {
    const existing = q('SELECT id FROM searches WHERE id = ?').get(id);
    const values = [input.name, input.keywords, input.location || '', input.distance ?? null, JSON.stringify(input.sites),
      input.hoursOld ?? null, input.jobType || null, int(input.isRemote) || 0, input.resultsWanted ?? 25, input.country || 'usa',
      JSON.stringify(input.titleInclude || []), JSON.stringify(input.excludeKeywords || []), int(input.enabled ?? true)];
    if (existing) {
      q(`UPDATE searches SET name = ?, keywords = ?, location = ?, distance = ?, sites = ?, hours_old = ?, job_type = ?, is_remote = ?,
        results_wanted = ?, country = ?, title_include = ?, exclude_keywords = ?, enabled = ?, updated_at = ? WHERE id = ?`).run(...values, iso(), id);
    } else {
      q(`INSERT INTO searches (name, keywords, location, distance, sites, hours_old, job_type, is_remote, results_wanted, country,
        title_include, exclude_keywords, enabled, created_at, updated_at, id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values, iso(), iso(), id);
    }
    return getSearch(id);
  }
  function deleteSearch(id) {
    return transaction(db, () => {
      q('DELETE FROM posting_searches WHERE search_id = ?').run(id);
      return q('DELETE FROM searches WHERE id = ?').run(id).changes > 0;
    });
  }
  function touchSearch(id) { q('UPDATE searches SET last_run_at = ? WHERE id = ?').run(iso(), id); }

  // ---------- companies ----------
  const companyRow = row => row && ({ id: row.id, name: row.name, ats: row.ats, slug: row.slug, enabled: Boolean(row.enabled),
    createdAt: row.created_at, addedBy: row.added_by });
  function listCompanies() { return q('SELECT * FROM companies ORDER BY name COLLATE NOCASE').all().map(companyRow); }
  const checkForCompany = q('SELECT result FROM company_checks WHERE key = ?');
  function companyCheck(key) { return checkForCompany.get(key)?.result; }
  function recordCompanyCheck(key, result) {
    q('INSERT OR REPLACE INTO company_checks (key, result, checked_at) VALUES (?, ?, ?)').run(key, result, iso());
  }
  function companyLinks() {
    return q(`SELECT company, apply_url, job_url FROM postings
      WHERE first_seen_at >= ? AND status != 'dismissed' AND site NOT IN ('greenhouse','lever','ashby')
      ORDER BY first_seen_at DESC, rowid DESC`).iterate(new Date(+now() - 60 * 864e5).toISOString());
  }
  function companyNames() {
    return q(`SELECT company, company_url, apply_url, job_url, first_seen_at AS at, rowid AS seq FROM postings WHERE status = 'saved'
      UNION ALL
      SELECT a.company, p.company_url, p.apply_url, p.job_url, a.applied_at, a.rowid FROM applications a
      LEFT JOIN postings p ON p.id = a.posting_id
      ORDER BY at DESC, seq DESC`).iterate();
  }
  function addCompany({ name, ats, slug, addedBy = null }) {
    const existing = q('SELECT * FROM companies WHERE ats = ? AND slug = ? COLLATE NOCASE').get(ats, slug);
    if (existing) {
      // Followed by the user now: the undo of the automatic ones leaves it alone.
      if (!addedBy && existing.added_by) q('UPDATE companies SET added_by = NULL WHERE id = ?').run(existing.id);
      return companyRow({ ...existing, added_by: addedBy ? existing.added_by : null });
    }
    const board = boardKey({ ats, slug }), owner = nameKey(name || slug);
    return transaction(db, () => {
      const id = randomUUID();
      q('INSERT INTO companies (id, name, ats, slug, enabled, created_at, added_by) VALUES (?, ?, ?, ?, 1, ?, ?)')
        .run(id, name || slug, ats, slug, iso(), addedBy);
      if (!addedBy) {
        // A manual add can supply just a URL, with no hint of the name that was declined.
        const previous = getMeta('declinedName:' + board);
        q('DELETE FROM company_checks WHERE key IN (?, ?, ?)').run(board, owner, previous);
        if (previous) q('DELETE FROM settings WHERE key = ?').run('meta:declinedName:' + board);
      } else if (addedBy === 'name') {
        recordCompanyCheck(board, 'followed');
        recordCompanyCheck(owner, 'followed');
      }
      return companyRow(q('SELECT * FROM companies WHERE id = ?').get(id));
    });
  }
  function setCompanyEnabled(id, enabled) {
    q('UPDATE companies SET enabled = ? WHERE id = ?').run(int(enabled), id);
    return companyRow(q('SELECT * FROM companies WHERE id = ?').get(id));
  }
  function renameCompany(id, name) { q('UPDATE companies SET name = ? WHERE id = ?').run(name, id); }
  // A link has no check until its first actual request, even if the run was stopped or a host deferred it.
  function finishLinkCheck(company, status) {
    const key = boardKey(company);
    if (companyCheck(key) || !q('SELECT 1 FROM companies WHERE id = ?').get(company.id)) return;
    const missing = status === 404 || status === 410;
    transaction(db, () => {
      if (missing) q('DELETE FROM companies WHERE id = ?').run(company.id);
      recordCompanyCheck(key, missing ? 'none' : 'followed');
    });
  }
  function declineCompany(company) {
    const board = boardKey(company), owner = nameKey(company.name);
    recordCompanyCheck(board, 'declined');
    recordCompanyCheck(owner, 'declined');
    setMeta('declinedName:' + board, owner);
    q('DELETE FROM companies WHERE id = ?').run(company.id);
  }
  function deleteCompany(id) {
    const company = q('SELECT * FROM companies WHERE id = ?').get(id);
    if (!company) return false;
    transaction(db, () => declineCompany(company));
    return true;
  }
  function undoAutoCompanies() {
    return transaction(db, () => {
      const automatic = q('SELECT * FROM companies WHERE added_by IS NOT NULL').all();
      for (const company of automatic) declineCompany(company);
      return { removed: automatic.length, companies: listCompanies() };
    });
  }

  // ---------- postings ----------
  // A raw posting can also come from a search, scoring or an alternate
  // source without the application join used by listPostings/getPosting.
  const stageFor = q('SELECT status FROM applications WHERE posting_id = ?');
  const postingState = row => {
    if (row.application_status === 'unconfirmed') return 'unconfirmed';
    if (row.status !== 'applied' || row.application_id !== undefined) return row.status;
    const tracked = stageFor.get(row.id) || (row.duplicate_of && stageFor.get(row.duplicate_of));
    return tracked?.status === 'unconfirmed' ? 'unconfirmed' : row.status;
  };
  const postingRow = row => row && ({
    id: row.id, site: row.site, externalId: row.external_id, title: row.title, company: row.company, companyUrl: row.company_url,
    companyLogo: row.company_logo, location: row.location, city: row.city, state: row.state, country: row.country,
    isRemote: bool(row.is_remote), jobType: row.job_type, jobLevel: row.job_level, jobFunction: row.job_function, department: row.department,
    salary: row.salary_min !== null || row.salary_max !== null ? { min: row.salary_min, max: row.salary_max, interval: row.salary_interval,
      currency: row.salary_currency, source: row.salary_source } : null,
    jobUrl: row.job_url, applyUrl: row.apply_url, datePosted: row.date_posted, firstSeenAt: row.first_seen_at, lastSeenAt: row.last_seen_at,
    closedAt: row.closed_at, lastCheckedAt: row.last_checked_at, openConfirmedAt: row.open_confirmed_at ?? null, status: postingState(row), duplicateOf: row.duplicate_of,
    resumeId: row.resume_id ?? null, resumeOverlap: row.resume_overlap ?? null,
    ...(row.resume_manual ? { resumeManual: true } : {}),
    ...(row.source_reason ? (row.closed_at ? { closedReason: row.source_reason } : { checkReason: row.source_reason }) : {}),
    ...(row.description !== undefined ? { description: row.description, emails: json(row.emails, []) } : {}),
    ...(row.score !== undefined ? { score: row.score === null ? null : { score: row.score, verdict: row.verdict, summary: row.score_summary } } : {}),
    ...(row.application_id !== undefined ? { application: row.application_id ? { id: row.application_id, status: row.application_status, toCheckAt: row.application_to_check_at ?? null } : null } : {}),
  });

  const sourceChecks = postingSourcesStore(db, now, postingRow);
  function upsertPosting(item, searchId = null) {
    return upsertPostingWithSearches(item, searchId ? [searchId] : []);
  }
  function upsertPostingWithSearches(item, searchIds) {
    return transaction(db, () => storePosting(item, searchIds));
  }
  // The card and the obligation to read its page commit together. A later
  // sighting in another search still needs only one page.
  function storeCard(item, searchId) {
    return transaction(db, () => {
      const stored = storePosting(item, [searchId]);
      if (!holdsPosting(item.site, item.externalId)) {
        q('INSERT OR IGNORE INTO search_details (posting_id, search_id) VALUES (?, ?)').run(stored.id, searchId);
      }
      return stored;
    });
  }
  function pendingDetails() {
    return q('SELECT posting_id AS id, search_id AS searchId FROM search_details ORDER BY rowid').all();
  }
  function detailCount() { return q('SELECT count(*) AS n FROM search_details').get().n; }
  function finishDetail(id) { q('DELETE FROM search_details WHERE posting_id=?').run(id); }
  // Filling a card isn't a new sighting. Keep its last-seen time, application
  // and open/closed state, even if they changed while the page was in flight.
  function storeDetail(id, page) {
    return transaction(db, () => {
      const pay = page.salary;
      q(`UPDATE postings SET description=COALESCE(?,description), apply_url=COALESCE(?,apply_url),
        emails=COALESCE(?,emails), company_logo=COALESCE(?,company_logo), job_level=COALESCE(?,job_level),
        job_type=COALESCE(?,job_type), job_function=COALESCE(?,job_function), department=COALESCE(?,department),
        salary_min=COALESCE(?,salary_min), salary_max=COALESCE(?,salary_max), salary_interval=COALESCE(?,salary_interval),
        salary_currency=COALESCE(?,salary_currency), salary_source=COALESCE(?,salary_source),
        company_url=COALESCE(?,company_url), date_posted=COALESCE(?,date_posted) WHERE id=?`)
        .run(page.description ?? null, page.applyUrl ?? null, page.description ? JSON.stringify(page.emails || []) : null,
          page.companyLogo ?? null, page.jobLevel ?? null, page.jobType ?? null, page.jobFunction ?? null, page.industry ?? null,
          pay?.min ?? null, pay?.max ?? null, pay?.interval ?? null, pay?.currency ?? null, pay?.source ?? null,
          page.companyUrl ?? null, page.datePosted ?? null, id);
      if (page.description) {
        matchPosting(id);
        finishDetail(id);
      }
    });
  }
  function storePosting(item, searchIds) {
    const id = postingId(item);
    const at = iso();
    const existing = q('SELECT id, closed_at, status, duplicate_of, title, description, job_url, apply_url FROM postings WHERE id = ?').get(id);
    // A listing card can outlive its application. Keep confirmed closures
    // until a fresh, positive result. Older unfenced records retain the
    // existing search semantics unless there is an explicit dropped run.
    const verify = existing?.closed_at && (q('SELECT 1 FROM posting_checks WHERE posting_id=? AND closed_at=?').get(id, existing.closed_at)
      || q("SELECT 1 FROM assistant_runs WHERE posting_id=? AND dropped=1 AND outcome='gone'").get(id));
    const salary = item.salary || {};
    let isNew = false;
    let reopened = false;
    let duplicate = Boolean(existing?.duplicate_of);
    if (existing) {
      q(`UPDATE postings SET title = ?, company = COALESCE(?, company), company_url = COALESCE(?, company_url), company_logo = COALESCE(?, company_logo),
        location = COALESCE(?, location), city = COALESCE(?, city), state = COALESCE(?, state), country = COALESCE(?, country),
        is_remote = COALESCE(?, is_remote), job_type = COALESCE(?, job_type), job_level = COALESCE(?, job_level),
        job_function = COALESCE(?, job_function), department = COALESCE(?, department),
        salary_min = COALESCE(?, salary_min), salary_max = COALESCE(?, salary_max), salary_interval = COALESCE(?, salary_interval),
        salary_currency = COALESCE(?, salary_currency), salary_source = COALESCE(?, salary_source),
        description = COALESCE(?, description), emails = CASE WHEN ? IS NULL THEN emails ELSE ? END,
        job_url = ?, apply_url = COALESCE(?, apply_url), date_posted = COALESCE(date_posted, ?), last_seen_at = ?, closed_at = ?
        WHERE id = ?`).run(item.title, item.company, item.companyUrl, item.companyLogo, item.location, item.city, item.state, item.country,
        int(item.isRemote), item.jobType, item.jobLevel, item.jobFunction, item.department,
        salary.min ?? null, salary.max ?? null, salary.interval ?? null, salary.currency ?? null, salary.source ?? null,
        item.description, item.description ? 1 : null, JSON.stringify(item.emails || []),
        item.jobUrl, item.applyUrl, item.datePosted, at, verify ? existing.closed_at : null, id);
      if (item.jobUrl !== existing.job_url || (item.applyUrl ?? existing.apply_url) !== existing.apply_url) {
        q('UPDATE postings SET open_confirmed_at=NULL,last_checked_at=NULL WHERE id=?').run(id);
        if (verify) q('UPDATE posting_checks SET valid_until=0 WHERE posting_id=?').run(id);
        else q('DELETE FROM posting_checks WHERE posting_id=?').run(id);
      }
      reopened = Boolean(existing.closed_at && !verify);
    } else {
      const key = dedupeKey(item);
      const twin = q(`SELECT id FROM postings WHERE dedupe_key = ? AND duplicate_of IS NULL AND site <> ? AND closed_at IS NULL
        ORDER BY first_seen_at LIMIT 1`).get(key, item.site);
      q(`INSERT INTO postings (id, site, external_id, title, company, company_url, company_logo, location, city, state, country, is_remote,
        job_type, job_level, job_function, department, salary_min, salary_max, salary_interval, salary_currency, salary_source,
        description, emails, job_url, apply_url, date_posted, first_seen_at, last_seen_at, status, dedupe_key, duplicate_of)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`).run(
        id, item.site, item.externalId, item.title, item.company, item.companyUrl, item.companyLogo, item.location, item.city, item.state,
        item.country, int(item.isRemote), item.jobType, item.jobLevel, item.jobFunction, item.department,
        salary.min ?? null, salary.max ?? null, salary.interval ?? null, salary.currency ?? null, salary.source ?? null,
        item.description, JSON.stringify(item.emails || []), item.jobUrl, item.applyUrl, item.datePosted, at, at, key, twin?.id ?? null);
      isNew = !twin;
      duplicate = Boolean(twin);
    }
    if (searchIds.length) {
      const associate = q('INSERT OR IGNORE INTO posting_searches (posting_id, search_id, matched_at) VALUES (?, ?, ?)');
      for (const searchId of new Set(searchIds)) associate.run(id, searchId, at);
    }
    if (existing && item.site === 'linkedin' && item.description) finishDetail(id);
    if (!existing || existing.title !== item.title || (item.description ?? existing.description) !== existing.description) matchPosting(id);
    // was: the visible posting state before this sighting, or null for a new job.
    // duplicate: the same job as one from another site, so it is kept out of the lists.
    return { id, isNew, reopened, was: existing ? postingState(existing) : null, duplicate,
      ...(verify && !sourceChecks.postingCache(id) ? { recheck: true } : {}) };
  }
  // Whether Dayjob already holds this job with its description: a search then need not read its page again, nor count it
  // among the results it was asked for.
  function holdsPosting(site, externalId) {
    return Boolean(q("SELECT 1 FROM postings WHERE id = ? AND description IS NOT NULL AND description <> ''").get(postingId({ site, externalId })));
  }

  const LIST_COLUMNS = `p.id, p.site, p.external_id, p.title, p.company, p.company_url, p.company_logo, p.location, p.city, p.state, p.country,
    p.is_remote, p.job_type, p.job_level, p.job_function, p.department, p.salary_min, p.salary_max, p.salary_interval, p.salary_currency,
    p.salary_source, p.job_url, p.apply_url, p.date_posted, p.first_seen_at, p.last_seen_at, p.closed_at, p.last_checked_at, p.open_confirmed_at, p.status,
    pc.reason AS source_reason, p.duplicate_of, p.resume_id, p.resume_overlap, s.score, s.verdict, s.summary AS score_summary, a.id AS application_id, a.status AS application_status, a.to_check_at AS application_to_check_at`;
  // A posting shows the score from the resume it was matched to.
  const SCORE_JOIN = 'LEFT JOIN scores s ON s.posting_id = p.id AND s.resume_id = p.resume_id';
  // The constrained posting status only says the posting left the active feed.
  // The application owns the stage. A duplicate marked with its original
  // inherits that record unless it also has an application of its own.
  const APPLICATION_JOIN = `LEFT JOIN applications a ON a.posting_id = CASE
    WHEN p.status='applied' AND p.duplicate_of IS NOT NULL AND NOT EXISTS
      (SELECT 1 FROM applications own WHERE own.posting_id=p.id) THEN p.duplicate_of ELSE p.id END`;
  const LIST_JOINS = `${SCORE_JOIN} ${APPLICATION_JOIN}
    LEFT JOIN posting_checks pc ON pc.posting_id=p.id AND pc.closed_at IS p.closed_at`;

  // Keep the narrow selection for the first page only. No title, search
  // terms, URL, application or score is retained. Read current fields on
  // every call. A local write (including a rollback) or another connection's
  // commit invalidates all windows. Never cache rolling dates.
  const windows = new Map();
  const changed = q('SELECT total_changes() AS n');
  const external = q('PRAGMA data_version');
  const stamp = () => changed.get().n + ':' + external.get().data_version;
  let atRevision;
  const selected = q(`SELECT ${LIST_COLUMNS} FROM json_each(?) w CROSS JOIN postings p
    ON p.rowid = w.value ${LIST_JOINS} ORDER BY w.key`);

  function listPostings({ status = 'active', site, q: text, minScore, searchId, sort = 'posted', includeDuplicates = false,
    includeClosed = true, unscored = false, sinceDays, limit = 100, offset = 0 } = {}) {
    const where = [];
    const params = [];
    if (status === 'active') where.push("p.status IN ('new', 'saved')");
    else if (status === 'unconfirmed') where.push("a.status = 'unconfirmed'");
    else if (status === 'applied') where.push("p.status = 'applied' AND a.to_check_at IS NULL");
    else if (status !== 'all') { where.push('p.status = ?'); params.push(status); }
    if (site) { where.push('p.site = ?'); params.push(site); }
    if (text) { where.push('(p.title LIKE ? OR p.company LIKE ? OR p.location LIKE ?)'); params.push(`%${text}%`, `%${text}%`, `%${text}%`); }
    if (Number.isFinite(minScore)) { where.push('s.score >= ?'); params.push(minScore); }
    if (unscored) where.push('s.score IS NULL');
    if (searchId) { where.push('EXISTS (SELECT 1 FROM posting_searches ps WHERE ps.posting_id = p.id AND ps.search_id = ?)'); params.push(searchId); }
    if (!includeDuplicates) {
      // Surface a live sibling of a closed primary without changing the
      // IDs used for resumes, letters, receipts or application history.
      where.push(`(p.duplicate_of IS NULL OR p.id IN (
        SELECT (SELECT d.id FROM postings d WHERE d.duplicate_of=primary_job.id AND d.closed_at IS NULL
          AND d.status IN ('new','saved') ORDER BY d.first_seen_at,d.id LIMIT 1)
        FROM posting_checks marked JOIN postings primary_job ON primary_job.id=marked.posting_id
        WHERE marked.closed_at IS NOT NULL AND primary_job.closed_at=marked.closed_at AND primary_job.duplicate_of IS NULL
          AND primary_job.status IN ('new','saved')
      ))`);
    }
    if (!includeClosed) where.push('p.closed_at IS NULL');
    if (Number.isFinite(sinceDays)) { where.push('p.first_seen_at >= ?'); params.push(new Date(now().getTime() - sinceDays * 864e5).toISOString()); }
    const order = { score: 's.score IS NULL, s.score DESC, p.first_seen_at DESC', seen: 'p.first_seen_at DESC',
      posted: 'COALESCE(p.date_posted, p.first_seen_at) DESC, p.first_seen_at DESC', company: 'p.company COLLATE NOCASE, p.title' }[sort]
      || 'COALESCE(p.date_posted, p.first_seen_at) DESC';
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const cacheable = !db.isTransaction && !text && !site && !searchId && !Number.isFinite(sinceDays)
      && !offset && Number.isInteger(limit) && limit > 0 && limit <= 500 && (status === 'active' || status === 'saved');
    const key = cacheable && JSON.stringify([status, order, includeClosed, includeDuplicates, unscored, minScore, limit]);
    if (key) {
      const revision = stamp();
      if (atRevision !== revision) { windows.clear(); atRevision = revision; }
      const found = windows.get(key);
      if (found) {
        const items = selected.all(found.rowids).map(postingRow);
        if (stamp() === revision) return { items, total: found.total };
      }
    }
    const rows = q(`SELECT p.rowid AS rid, ${LIST_COLUMNS} FROM postings p ${LIST_JOINS} ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...params, limit, offset);
    const filterJoin = (Number.isFinite(minScore) || unscored ? SCORE_JOIN : '') +
      (status === 'unconfirmed' || status === 'applied' ? ' ' + APPLICATION_JOIN : '');
    const total = q(`SELECT COUNT(*) AS n FROM postings p ${filterJoin} ${clause}`).get(...params).n;
    if (key && stamp() === atRevision) {
      if (windows.size >= 8) windows.delete(windows.keys().next().value);
      windows.set(key, { rowids: JSON.stringify(rows.map(row => row.rid)), total });
    }
    return { items: rows.map(postingRow), total };
  }

  function getPosting(id) {
    const row = q(`SELECT p.*, pc.reason AS source_reason, s.score, s.verdict, s.summary AS score_summary, a.id AS application_id, a.status AS application_status, a.to_check_at AS application_to_check_at
      FROM postings p ${LIST_JOINS} WHERE p.id = ?`).get(id);
    if (!row) return null;
    const item = postingRow(row);
    item.score = row.resume_id ? getScore(id, row.resume_id) : null;
    item.resumeMatch = resumeMatch(row);
    // Whether a posting check can tell that it closed (close-check.mjs): 'sure', 'gone' or 'none'.
    item.closeCheck = closeCheck(item);
    item.duplicates = q('SELECT id, site, job_url FROM postings WHERE duplicate_of = ?').all(row.duplicate_of || id)
      .filter(other => other.id !== id).map(other => ({ id: other.id, site: other.site, jobUrl: other.job_url }));
    if (row.duplicate_of) {
      const canonical = q('SELECT id, site, job_url FROM postings WHERE id = ?').get(row.duplicate_of);
      if (canonical) item.duplicates.unshift({ id: canonical.id, site: canonical.site, jobUrl: canonical.job_url });
    }
    item.searches = q('SELECT s.id, s.name FROM posting_searches ps JOIN searches s ON s.id = ps.search_id WHERE ps.posting_id = ?').all(id)
      .map(entry => ({ id: entry.id, name: entry.name }));
    return item;
  }
  // The posting a web page belongs to: the same link (its query may carry
  // more than the stored one), or the job a LinkedIn search page has open.
  function findPostingByUrl(value) {
    let url;
    try { url = new URL(value); } catch { return null; }
    url.hash = '';
    // A job board's link carries the posting's id whatever shape the link has (Handshake's /jobs/N and /job-search/N
    // are one job), and so does a link Dayjob was given before.
    const key = webJob(url.href);
    const held = key && q('SELECT id, duplicate_of FROM postings WHERE id = ?').get(postingId(key));
    const visible = row => {
      const primary = getPosting(row.duplicate_of || row.id);
      return row.duplicate_of && primary?.closedReason ? getPosting(row.id) : primary;
    };
    if (held) return visible(held);
    const linkedInJob = /(^|\.)linkedin\.com$/.test(url.hostname) && (url.searchParams.get('currentJobId') || /\/jobs\/view\/(?:[^/]*-)?(\d+)/.exec(url.pathname)?.[1]);
    const wanted = linkedInJob ? new URL(`https://www.linkedin.com/jobs/view/${linkedInJob}`) : url;
    const base = `${wanted.origin}${wanted.pathname.replace(/\/+$/, '')}`;
    const rows = q(`SELECT id, duplicate_of, job_url, apply_url FROM postings WHERE job_url LIKE ? ESCAPE '\\' OR apply_url LIKE ? ESCAPE '\\' LIMIT 50`)
      .all(...Array(2).fill(`${base.replace(/[\\%_]/g, '\\$&')}%`));
    const fits = stored => {
      let link;
      try { link = new URL(stored); } catch { return false; }
      if (`${link.origin}${link.pathname.replace(/\/+$/, '')}` !== base) return false;
      return [...link.searchParams].every(([key, item]) => wanted.searchParams.get(key) === item);
    };
    const row = rows.find(item => fits(item.job_url) || (item.apply_url && fits(item.apply_url)));
    return row ? visible(row) : null;
  }
  // The open posting Dayjob already lists for the same job (company, title and place), from whatever site: what a
  // job read from a web page is held against before it is added. One that has closed is not held against it.
  function findSameJob(item) {
    const row = q('SELECT id, site, status FROM postings WHERE dedupe_key = ? AND duplicate_of IS NULL AND closed_at IS NULL ORDER BY first_seen_at LIMIT 1').get(dedupeKey(item));
    return row ? { id: row.id, site: row.site, status: postingState(row) } : null;
  }
  // Takes a posting out again (the undo of one just added). A job another site also lists steps into its place.
  function removePosting(id) {
    return deletePostings(db, 'SELECT id FROM postings WHERE id=?', id) > 0;
  }
  function postingForScoring(id) {
    const row = q('SELECT * FROM postings WHERE id = ?').get(id);
    return row ? postingRow(row) : null;
  }
  function setPostingStatus(id, status) {
    if (!q('UPDATE postings SET status = ? WHERE id = ?').run(status, id).changes) return null;
    q('UPDATE postings SET status = ? WHERE duplicate_of = ? AND status <> ?').run(status === 'applied' ? 'applied' : status, id, 'applied');
    return getPosting(id);
  }
  function duePostingPage({ scope, cutoff, reopenSince, today, after = ['', ''] }) {
    const applied = scope.includes('applied');
    const saved = scope.includes('saved');
    const open = scope.includes('open');
    const sql = `WITH candidates AS (
      SELECT p.id, p.site, p.external_id, p.job_url, p.apply_url, p.title, p.company, p.location, p.department, p.last_checked_at, p.closed_at,
        p.last_seen_at, p.status, p.duplicate_of, p.first_seen_at,
        EXISTS (SELECT 1 FROM applications a WHERE a.posting_id = p.id AND a.status IN ('applied','oa','interview','offer')) AS tracked
      FROM postings p WHERE (p.last_checked_at IS NULL OR p.last_checked_at < ?) AND p.last_seen_at < ?
        AND (COALESCE(p.last_checked_at, ''), p.id) > (?, ?)
    ) SELECT * FROM candidates WHERE
      (((? AND tracked) OR (? AND duplicate_of IS NULL AND status = 'saved'))
        AND (closed_at IS NULL OR closed_at >= ?))
      OR (closed_at IS NULL AND ((? AND tracked) OR (duplicate_of IS NULL AND status IN ('new','saved')
        AND (? OR (? AND first_seen_at >= ?)))))
      ORDER BY COALESCE(last_checked_at, ''), id LIMIT 100`;
    return q(sql).all(cutoff, cutoff, ...after, +applied, +saved, reopenSince, +open, +open, +scope.includes('new_today'), today).map(postingRow);
  }
  function stillCurrent(item) {
    const row = q('SELECT status, closed_at, last_checked_at, last_seen_at, job_url, apply_url, title, company, location, department FROM postings WHERE id=?').get(item.id);
    return row && row.status === item.status && row.closed_at === item.closedAt && row.last_checked_at === item.lastCheckedAt
      && row.last_seen_at === item.lastSeenAt && row.job_url === item.jobUrl && (row.apply_url ?? null) === (item.applyUrl ?? null)
      && row.title === item.title && row.company === (item.company ?? null) && row.location === (item.location ?? null)
      && row.department === (item.department ?? null);
  }
  function markChecked(id, open) {
    const at = iso();
    const row = q('SELECT closed_at FROM postings WHERE id = ?').get(id);
    if (!row) return { changed: false };
    if (open === false && !row.closed_at) { q('UPDATE postings SET closed_at = ?, last_checked_at = ? WHERE id = ?').run(at, at, id); return { changed: true, closed: true }; }
    // open_confirmed_at: the site itself said open (null, "unknown", says nothing).
    if (open === true && row.closed_at) { q('UPDATE postings SET closed_at = NULL, last_checked_at = ?, open_confirmed_at = ? WHERE id = ?').run(at, at, id); return { changed: true, closed: false }; }
    if (open === true) q('UPDATE postings SET last_checked_at = ?, open_confirmed_at = ? WHERE id = ?').run(at, at, id);
    else q('UPDATE postings SET last_checked_at = ? WHERE id = ?').run(at, id);
    return { changed: false };
  }
  function markUnseenCompanyJobsClosed(site, slug, seenIds, since = iso()) {
    const at = iso();
    const seen = new Set(seenIds);
    const rows = q("SELECT id, external_id FROM postings WHERE site = ? AND closed_at IS NULL").all(site);
    const closed = rows.filter(row => splitCompanyId(site, row.external_id)?.slug === slug && !seen.has(row.id)).map(row => row.id);
    return transaction(db, () => {
      const update = q(`UPDATE postings SET closed_at = ?, last_checked_at = ? WHERE id = ? AND closed_at IS NULL
        AND last_seen_at <= ? AND (last_checked_at IS NULL OR last_checked_at <= ?)
        AND NOT EXISTS (SELECT 1 FROM posting_checks WHERE posting_id=postings.id AND protected=1)
        AND NOT EXISTS (SELECT 1 FROM applications WHERE posting_id = postings.id AND created_at > ?)`);
      return closed.filter(id => update.run(at, at, id, since, since, since).changes);
    });
  }
  function purgeOldPostings(days) {
    const cutoff = new Date(now().getTime() - days * 864e5).toISOString();
    return deletePostings(db, `SELECT id FROM postings WHERE status IN ('new', 'dismissed') AND last_seen_at < ?
      AND id NOT IN (SELECT posting_id FROM applications WHERE posting_id IS NOT NULL)`, cutoff);
  }

  // ---------- runs ----------
  // A run the user stopped is kept as part done, with a note in its detail.
  // outcome: where the jobs a search found went ({ new, listed, saved, removed, applied, duplicates }); it is stored as one
  // more entry of the detail and handed out on its own. Runs from before 0.36 have none.
  const runRow = row => row && (all => (detail => ({ id: row.id, kind: row.kind, trigger: row.trigger, startedAt: row.started_at, finishedAt: row.finished_at,
    status: row.status, found: row.found, newCount: row.new_count, scored: row.scored, detail, outcome: all.find(entry => entry?.outcome)?.outcome || null,
    cancelled: detail.some(entry => entry?.cancelled === true) }))(all.filter(entry => !entry?.outcome)))(json(row.detail, []));
  const storedDetail = (detail, outcome) => JSON.stringify(outcome ? [...detail, { source: 'dayjob', outcome }] : detail);
  function startRun(kind, trigger) {
    const id = randomUUID();
    q("INSERT INTO runs (id, kind, trigger, started_at, status) VALUES (?, ?, ?, ?, 'running')").run(id, kind, trigger, iso());
    return id;
  }
  function finishRun(id, { status, found = 0, newCount = 0, scored = 0, detail = [], outcome = null }) {
    q('UPDATE runs SET finished_at = ?, status = ?, found = ?, new_count = ?, scored = ?, detail = ? WHERE id = ?')
      .run(iso(), status, found, newCount, scored, storedDetail(detail, outcome), id);
    return runRow(q('SELECT * FROM runs WHERE id = ?').get(id));
  }
  function updateRunScoring(id, { scored, status, detail }) {
    const outcome = runRow(q('SELECT * FROM runs WHERE id = ?').get(id))?.outcome;
    q('UPDATE runs SET scored = ?, status = ?, detail = ? WHERE id = ?').run(scored, status, storedDetail(detail, outcome), id);
  }
  // Newest first; with `before` (a run's startedAt), the ones that started earlier, for paging back through them.
  function listRuns(limit = 20, before = null) {
    return (before ? q('SELECT * FROM runs WHERE started_at < ? ORDER BY started_at DESC LIMIT ?').all(before, limit)
      : q('SELECT * FROM runs ORDER BY started_at DESC LIMIT ?').all(limit)).map(runRow);
  }
  function runsOn(date) {
    const first = new Date(date);
    first.setHours(0, 0, 0, 0);
    const next = new Date(first);
    next.setDate(next.getDate() + 1);
    return q("SELECT * FROM runs WHERE kind='search' AND started_at >= ? AND started_at < ? ORDER BY started_at, rowid")
      .all(first.toISOString(), next.toISOString()).map(runRow);
  }
  function abandonRunningRuns() {
    q("UPDATE runs SET status = 'failed', finished_at = ?, detail = ? WHERE status = 'running'")
      .run(iso(), JSON.stringify([{ source: 'dayjob', error: 'Dayjob closed before this run finished.' }]));
  }

  // ---------- resumes ----------
  // hasFile: the file it was read from is kept too (resumes from before 0.28 have only their text). The file's
  // bytes are read only when they are asked for (getResumeFile), never with a list.
  const RESUME_COLUMNS = 'id, name, mime, size, text, uploaded_at, file IS NOT NULL AS has_file';
  const resumeRow = (row, withText = false) => row && ({ id: row.id, name: row.name, mime: row.mime, size: row.size, uploadedAt: row.uploaded_at,
    hasFile: Boolean(row.has_file), characters: row.text.length, ...(withText ? { text: row.text } : { preview: row.text.slice(0, 600) }) });
  let resumeIndex = null;
  const resumes = () => (resumeIndex ??= q('SELECT id, name, uploaded_at, text FROM resumes').all()
    .map(row => ({ id: row.id, name: row.name, uploadedAt: row.uploaded_at, terms: resumeTerms(row.text) })));
  function matchPosting(id) {
    const row = q('SELECT title, description, resume_id, resume_manual FROM postings WHERE id = ?').get(id);
    if (!row) return;
    q('UPDATE postings SET resume_id = ?, resume_overlap = ?, resume_manual = ? WHERE id = ?').run(...pickResume(row, resumes()), id);
  }
  // 手动换简历: the user's own choice of resume for one posting, or (resumeId null) back to Dayjob's choice.
  // Returns the posting; null when there is no such posting, false when there is no such resume.
  function setPostingResume(id, resumeId) {
    const row = q('SELECT title, description FROM postings WHERE id = ?').get(id);
    if (!row) return null;
    if (resumeId === null) {
      q('UPDATE postings SET resume_manual = 0 WHERE id = ?').run(id);
      matchPosting(id);
      return getPosting(id);
    }
    const entry = rankResumes(row, resumes()).find(item => item.id === resumeId);
    if (!entry) return false;
    q('UPDATE postings SET resume_id = ?, resume_overlap = ?, resume_manual = 1 WHERE id = ?').run(entry.id, entry.overlap, id);
    return getPosting(id);
  }
  // After resumes change, every posting picks its resume again; on start only
  // postings without a valid match are looked at.
  const matchUpdate = () => q('UPDATE postings SET resume_id = ?, resume_overlap = ?, resume_manual = ? WHERE id = ?');
  function rematchInside(missingOnly = false) {
    const index = resumes();
    const update = matchUpdate();
    const page = q(`SELECT id, title, description, resume_id, resume_manual FROM postings
      WHERE id > ? ${missingOnly ? 'AND (resume_id IS NULL OR resume_id NOT IN (SELECT id FROM resumes))' : ''}
      ORDER BY id LIMIT 150`);
    let cursor = '', count = 0;
    for (;;) {
      const rows = page.all(cursor);
      if (!rows.length) return count;
      for (const row of rows) update.run(...pickResume(row, index), row.id);
      cursor = rows.at(-1).id;
      count += rows.length;
    }
  }
  function rematchPostings({ missingOnly = false } = {}) {
    return transaction(db, () => rematchInside(missingOnly));
  }
  function resumeMatch(row) {
    const index = resumes();
    if (!index.length) return null;
    return { resumeId: row.resume_id, manual: Boolean(row.resume_manual), ranking: rankResumes(row, index).map(entry => ({ id: entry.id, name: index.find(resume => resume.id === entry.id).name,
      overlap: entry.overlap, matched: entry.matched })) };
  }
  function commitResume({ add, remove, id = randomUUID(), uploadedAt = iso() }, plan) {
    try {
      return transaction(db, () => {
        const current = plan && plan.stamp === revision(db);
        if (add) {
          const { name, mime, size, text, file = null } = add;
          q('INSERT INTO resumes (id, name, mime, size, text, uploaded_at, file) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, name, mime, file ? file.length : size, text, uploadedAt, file);
        } else if (!q('DELETE FROM resumes WHERE id = ?').run(remove).changes) return false;
        resumeIndex = null;
        if (current) {
          const update = matchUpdate();
          for (const [key, ...match] of plan.result) update.run(...match, key);
        } else rematchInside();
        return add ? getResume(id) : true;
      });
    } catch (error) { resumeIndex = null; throw error; }
  }
  const addResume = add => commitResume({ add });
  const deleteResume = remove => commitResume({ remove });
  // Opt in only after measuring the corpus. A stale or failed plan never
  // replays the mutation: there is exactly one commit, with an inline fallback.
  async function changeResume({ add, remove, threaded, signal }) {
    const proposal = { add, remove, id: randomUUID(), uploadedAt: iso() };
    let plan;
    signal?.throwIfAborted();
    const useWorker = threaded ?? (process.env.DAYJOB_MATCH_WORKER === '1'
      && Boolean(q('SELECT 1 FROM postings LIMIT 1 OFFSET 99').get()));
    if (useWorker) {
      const index = resumes().filter(item => item.id !== remove);
      if (add) index.push({ id: proposal.id, uploadedAt: proposal.uploadedAt, terms: resumeTerms(add.text) });
      try { plan = await planMatches(db, index, signal); }
      catch { signal?.throwIfAborted(); }
    }
    signal?.throwIfAborted();
    if (add && countResumes() >= MAX_RESUMES) throw Object.assign(new Error('Resume limit reached.'), { status: 409 });
    return commitResume(proposal, plan);
  }
  function listResumes() { return q(`SELECT ${RESUME_COLUMNS} FROM resumes ORDER BY uploaded_at DESC, rowid DESC`).all().map(row => resumeRow(row)); }
  function getResume(id, withText = false) { return resumeRow(q(`SELECT ${RESUME_COLUMNS} FROM resumes WHERE id = ?`).get(id), withText) ?? null; }
  function getResumeFile(id) {
    const row = q('SELECT id, name, mime, file FROM resumes WHERE id = ?').get(id);
    return row?.file ? { id: row.id, name: row.name, mime: row.mime, size: row.file.length, data: Buffer.from(row.file) } : null;
  }
  // Puts a file beside a resume that has only its text (or replaces its file). The text, and so every match and
  // score, stays as it is.
  function setResumeFile(id, { name, mime, file }) {
    if (!q('UPDATE resumes SET name = ?, mime = ?, size = ?, file = ? WHERE id = ?').run(name, mime, file.length, file, id).changes) return null;
    resumeIndex = null;
    return getResume(id);
  }
  // Which resume file goes with a job: the one asked for (resumeId); else, for a page of a posting Dayjob has, the
  // best match among the resumes whose file is kept; else the same for the page's own title and text; else the
  // newest. `better` names a resume that fits more but has no file to attach.
  function pickResumeFile({ url = '', title = '', description = '', resumeId = null, forUpload = false } = {}) {
    const all = listResumes();
    const brief = resume => resume && ({ id: resume.id, name: resume.name, mime: resume.mime, size: resume.size });
    if (resumeId) {
      const chosen = all.find(resume => resume.id === resumeId);
      if (!chosen) return { resume: null, reason: 'unknown' };
      return chosen.hasFile ? { resume: brief(chosen), reason: 'chosen' } : { resume: null, reason: 'no-file', better: brief(chosen) };
    }
    const kept = all.filter(resume => resume.hasFile);
    if (!kept.length) return { resume: null, reason: all.length ? 'no-file' : 'no-resume' };
    const posting = url ? findPostingByUrl(url) : null;
    const job = posting ? { title: posting.title, description: posting.description } : { title, description };
    // A ranking is fine as a suggestion. An attachment must have one
    // unambiguous match and its own file, even when another file is newer.
    if (forUpload && posting?.resumeId) {
      const selected = all.find(row => row.id === posting.resumeId);
      if (!selected?.hasFile) return { resume: null, reason: 'no-file', better: brief(selected) };
    }
    const ranked = rankResumes(job, resumes());
    if (forUpload && !posting?.resumeManual && ambiguousResume(ranked)) {
      return { resume: null, reason: 'ambiguous' };
    }
    if (!String(job.title || '').trim() && !String(job.description || '').trim() && !posting?.resumeId) return { resume: brief(kept[0]), reason: 'newest' };
    const ranking = ranked.map(entry => all.find(resume => resume.id === entry.id)).filter(Boolean);
    // A posting keeps the match it was scored against.
    const best = (posting?.resumeId ? all.find(resume => resume.id === posting.resumeId) : null) ?? ranking[0] ?? kept[0];
    if (forUpload && !best.hasFile) return { resume: null, reason: 'no-file', better: brief(best) };
    const pick = best.hasFile ? best : ranking.find(resume => resume.hasFile) ?? kept[0];
    return { resume: brief(pick), reason: posting ? 'posting' : 'page', ...(posting ? { posting: { id: posting.id, title: posting.title, company: posting.company } } : {}),
      ...(best.id !== pick.id ? { better: brief(best) } : {}) };
  }
  function countResumes() { return q('SELECT COUNT(*) AS n FROM resumes').get().n; }
  // ---------- scores ----------
  // parts: what the AI rated part by part, with blocker and its adjustment for a special statement in the posting
  // (scoring/formula.mjs); null for a score that has none.
  const partsOf = row => {
    const kept = json(row.parts, null);
    const adjust = cleanAdjust(kept?.adjust);
    return { parts: cleanParts(kept), blocker: kept?.blocker === true, adjust, adjustReason: adjust ? String(kept?.adjustReason || '') : '' };
  };
  const scoreRow = row => row && ({ postingId: row.posting_id, resumeId: row.resume_id, score: row.score, verdict: row.verdict,
    summary: row.summary, strengths: json(row.strengths, []), gaps: json(row.gaps, []), missingKeywords: json(row.missing_keywords, []),
    ...partsOf(row), provider: row.provider, model: row.model, effort: row.effort || null, createdAt: row.created_at });
  // Told of every score saved (the scorer's, Claude's through MCP, one written by hand): 技能需求 reads a newly
  // scored posting with the model when the user turned that on.
  const scoreListeners = new Set();
  function onScore(listener) { scoreListeners.add(listener); return () => scoreListeners.delete(listener); }
  function saveScore(postingIdValue, resumeId, result) {
    const parts = cleanParts(result.parts);
    q(`INSERT INTO scores (posting_id, resume_id, score, verdict, summary, strengths, gaps, missing_keywords, parts, provider, model, effort, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (posting_id, resume_id) DO UPDATE SET score = excluded.score, verdict = excluded.verdict,
      summary = excluded.summary, strengths = excluded.strengths, gaps = excluded.gaps, missing_keywords = excluded.missing_keywords, parts = excluded.parts,
      provider = excluded.provider, model = excluded.model, effort = excluded.effort, created_at = excluded.created_at`).run(
      postingIdValue, resumeId, result.score, result.verdict, result.summary, JSON.stringify(result.strengths || []),
      JSON.stringify(result.gaps || []), JSON.stringify(result.missingKeywords || []), parts ? JSON.stringify({ ...parts, blocker: result.blocker === true, ...(cleanAdjust(result.adjust) ? { adjust: cleanAdjust(result.adjust), adjustReason: String(result.adjustReason || '').slice(0, 300) } : {}) }) : null,
      result.provider, result.model || null, result.effort || null, iso());
    for (const listener of scoreListeners) { try { listener(postingIdValue); } catch { /* a listener never fails a score */ } }
    return getScore(postingIdValue, resumeId);
  }
  // 评分公式 changed: every score that has parts gets its total and verdict from them again. -> how many changed.
  function reweighScores(formula) {
    let changed = 0;
    transaction(db, () => {
      const update = q('UPDATE scores SET score = ?, verdict = ? WHERE posting_id = ? AND resume_id = ?');
      for (const row of q('SELECT posting_id, resume_id, score, verdict, parts FROM scores WHERE parts IS NOT NULL').all()) {
        const { parts, blocker, adjust } = partsOf(row);
        const total = totalScore(parts, { ...formula, blocker, adjust });
        if (total === null || (total === row.score && verdictFor(total) === row.verdict)) continue;
        update.run(total, verdictFor(total), row.posting_id, row.resume_id);
        changed += 1;
      }
    });
    return changed;
  }
  function getScore(postingIdValue, resumeId) { return scoreRow(q('SELECT * FROM scores WHERE posting_id = ? AND resume_id = ?').get(postingIdValue, resumeId)) ?? null; }
  // described: leaves out jobs whose description is still to be read.
  function unscoredPostingIds(limit, { savedOnly = false, described = false, ids } = {}) {
    return q(`SELECT p.id FROM postings p WHERE p.status IN (${savedOnly ? "'saved'" : "'new', 'saved'"}) AND p.duplicate_of IS NULL AND p.closed_at IS NULL
      ${described ? 'AND NOT EXISTS (SELECT 1 FROM search_details d WHERE d.posting_id = p.id)' : ''}
      ${ids ? 'AND p.id IN (SELECT value FROM json_each(?))' : ''}
      AND p.resume_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM scores s WHERE s.posting_id = p.id AND s.resume_id = p.resume_id)
      ORDER BY p.first_seen_at DESC LIMIT ?`).all(...(ids ? [JSON.stringify(ids)] : []), limit === 0 ? -1 : limit).map(row => row.id);
  }

  // ---------- AI usage ----------
  const whole = value => (value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Math.max(0, Math.round(Number(value))));
  const METERED_SQL = METERED.map(id => `'${id}'`).join(', ');
  // Sums of many small costs are kept to a millionth of a dollar, so the same calls always add up the same.
  const dollars = value => Math.round((Number(value) || 0) * 1e6) / 1e6;
  // A key's allowance runs low at this share of it, and the user is told once.
  const LOW_PERCENT = 15;
  // What a key has left of the allowance its owner gave it. balance: the amount was the key's balance at `at`, and
  // every call since counts against it. monthly: the amount is for a calendar month, counted from its first day.
  function allowanceState(entry, at = now()) {
    const allowance = entry?.allowance;
    if (!allowance || !(allowance.amount > 0)) return null;
    const since = allowance.kind === 'monthly' ? new Date(at.getFullYear(), at.getMonth(), 1).toISOString() : allowance.at;
    const used = q('SELECT COALESCE(SUM(cost_usd), 0) AS used FROM ai_usage WHERE key_id = ? AND at >= ?').get(entry.id, since).used;
    const left = dollars(Math.max(0, allowance.amount - used));
    return { kind: allowance.kind, amount: allowance.amount, at: allowance.at, since, used: dollars(used), left, percent: Math.round(left / allowance.amount * 1000) / 10 };
  }
  // The cost is worked out here, once, at the prices of the day, and the call is put down to the API key in use
  // for its service. Returns what it cost and, when this call took a key's allowance under the line, an alert.
  function logUsage({ kind, postingId = null, provider, model = null, usage = null, turns = null, chars = null, durationMs = null, chargedKeyId }) {
    const service = KEY_SERVICE[provider];
    // A review can finish after a different key was selected or the original was removed.
    const keys = service ? getSettings().apiKeys : [];
    const payer = chargedKeyId !== undefined ? keys.find(item => item.id === chargedKeyId && item.service === service)
      : service ? inUse(keys, service) : null;
    const keyId = chargedKeyId === undefined ? payer?.id ?? null : chargedKeyId;
    const before = allowanceState(payer);
    const at = iso();
    const cost = costOf(model, usage, turns, at, provider);
    q(`INSERT INTO ai_usage (at, kind, posting_id, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, turns, chars, duration_ms, key_id, cost_usd)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(at, String(kind || 'ask'), postingId, String(provider || 'unknown'), model || null,
      usage ? whole(usage.inputTokens) : null, usage ? whole(usage.outputTokens) : null, usage ? whole(usage.cacheReadTokens) : null,
      usage ? whole(usage.cacheWriteTokens) : null, whole(turns), whole(chars), whole(durationMs), keyId, cost);
    const after = before ? allowanceState(payer) : null;
    const level = !after ? null : before.left > 0 && after.left <= 0 ? 'empty' : before.percent > LOW_PERCENT && after.percent <= LOW_PERCENT ? 'low' : null;
    return { cost, keyId, alert: level ? { level, id: payer.id, service: payer.service, name: payer.name, kind: after.kind, left: after.left, percent: after.percent } : null };
  }
  // One step of an assistant reply (see assistant_steps in db.mjs). The cost is what index.mjs worked out for it.
  function logStep({ at, conversationId, replyAt, step, kind = 'reply', postingId = null, provider, model = null, tools = [], usage = null, cost = null }) {
    q(`INSERT INTO assistant_steps (at, conversation_id, reply_at, step, kind, posting_id, provider, model, tools, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(at || iso(), String(conversationId), String(replyAt), whole(step), String(kind), postingId, String(provider || 'unknown'), model || null,
      tools.join(',') || null, usage ? whole(usage.inputTokens) : null, usage ? whole(usage.outputTokens) : null, usage ? whole(usage.cacheReadTokens) : null,
      usage ? whole(usage.cacheWriteTokens) : null, typeof cost === 'number' ? cost : null);
  }
  // The steps of one conversation, oldest first (every reply's when replyAt is not given).
  function listSteps(conversationId, replyAt = null) {
    return q(`SELECT at, reply_at, step, kind, posting_id, provider, model, tools, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd
      FROM assistant_steps WHERE conversation_id = ? AND (? IS NULL OR reply_at = ?) ORDER BY id`).all(String(conversationId), replyAt, replyAt)
      .map(row => ({ at: row.at, replyAt: row.reply_at, step: row.step, kind: row.kind, postingId: row.posting_id, provider: row.provider, model: row.model, tools: row.tools ? row.tools.split(',') : [],
        inputTokens: row.input_tokens, outputTokens: row.output_tokens, cacheReadTokens: row.cache_read_tokens, cacheWriteTokens: row.cache_write_tokens, cost: row.cost_usd }));
  }
  // Calls logged before costs were kept get theirs now, once.
  function priceUsage() {
    if (getMeta('usagePriced')) return 0;
    const rows = q('SELECT id, at, provider, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, turns FROM ai_usage WHERE cost_usd IS NULL AND input_tokens IS NOT NULL').all();
    let priced = 0;
    for (const row of rows) {
      const cost = costOf(row.model, { inputTokens: row.input_tokens, outputTokens: row.output_tokens, cacheReadTokens: row.cache_read_tokens, cacheWriteTokens: row.cache_write_tokens }, row.turns, row.at, row.provider);
      if (cost === null) continue;
      q('UPDATE ai_usage SET cost_usd = ? WHERE id = ?').run(cost, row.id);
      priced += 1;
    }
    setMeta('usagePriced', PRICES_AS_OF);
    return priced;
  }
  // calls: every call; measured: the ones that reported tokens. inputTokens is
  // the whole input, cachedTokens the part of it read from a cache. costUsd is
  // what the calls billed to an API key cost; planUsd what the ones made on a
  // subscription (Claude Code, Codex) would have cost at the same prices;
  // unpriced counts billed calls whose model has no known price.
  const usageTotals = row => ({ calls: row?.calls || 0, measured: row?.measured || 0, inputTokens: row?.input || 0, cachedTokens: row?.cached || 0, outputTokens: row?.output || 0,
    costUsd: row?.unpriced && !row.cost ? null : dollars(row?.cost), planUsd: dollars(row?.plan), unpriced: row?.unpriced || 0 });
  function usageSince(since) {
    const totals = where => usageTotals(q(`SELECT COUNT(*) AS calls, COUNT(input_tokens) AS measured,
      COALESCE(SUM(input_tokens + COALESCE(cache_read_tokens, 0) + COALESCE(cache_write_tokens, 0)), 0) AS input,
      COALESCE(SUM(cache_read_tokens), 0) AS cached, COALESCE(SUM(output_tokens), 0) AS output,
      COALESCE(SUM(CASE WHEN provider IN (${METERED_SQL}) THEN cost_usd END), 0) AS cost,
      COALESCE(SUM(CASE WHEN provider NOT IN (${METERED_SQL}) THEN cost_usd END), 0) AS plan,
      COUNT(CASE WHEN provider IN (${METERED_SQL}) AND cost_usd IS NULL THEN 1 END) AS unpriced
      FROM ai_usage WHERE at >= ? AND ${where}`).get(since));
    return { score: totals("kind = 'score'"), assistant: totals("kind = 'assistant'"), other: totals("kind NOT IN ('score', 'assistant')") };
  }
  // The money side of the log: what the calls billed to API keys cost today, this calendar month and over the last
  // 30 days (day by day), what each key has spent this month and has left of its allowance, and for reference what
  // this month's subscription calls would have cost. Days and months are the computer's own.
  function usageSpend(at = now()) {
    const day = new Date(at.getFullYear(), at.getMonth(), at.getDate());
    const month = new Date(at.getFullYear(), at.getMonth(), 1);
    const back = new Date(at.getFullYear(), at.getMonth(), at.getDate() - 29);
    const money = since => {
      const row = q(`SELECT COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS calls, COUNT(CASE WHEN cost_usd IS NULL THEN 1 END) AS unpriced
        FROM ai_usage WHERE provider IN (${METERED_SQL}) AND at >= ?`).get(since.toISOString());
      return { usd: row.unpriced === row.calls && row.calls ? null : dollars(row.usd), calls: row.calls, unpriced: row.unpriced };
    };
    const plan = q(`SELECT COALESCE(SUM(cost_usd), 0) AS usd, COUNT(*) AS calls FROM ai_usage WHERE provider NOT IN (${METERED_SQL}) AND at >= ?`).get(month.toISOString());
    const byKey = new Map(q(`SELECT key_id AS id, SUM(cost_usd) AS usd, COUNT(*) - COUNT(cost_usd) AS unpriced FROM ai_usage WHERE provider IN (${METERED_SQL}) AND at >= ? GROUP BY key_id`)
      .all(month.toISOString()).map(row => [row.id, row]));
    const keys = getSettings().apiKeys.map(entry => ({ id: entry.id, service: entry.service, name: entry.name, active: entry.active, monthUsd: entry.service === 'compatible' || byKey.get(entry.id)?.usd === null ? null : dollars(byKey.get(entry.id)?.usd),
      ...(byKey.get(entry.id)?.unpriced ? { unpriced: byKey.get(entry.id).unpriced } : {}),
      allowance: allowanceState(entry, at) }));
    const held = new Set(keys.map(entry => entry.id));
    const otherUsd = [...byKey].reduce((sum, [id, row]) => (held.has(id) ? sum : sum + row.usd), 0);
    const local = date => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    const days = new Map(Array.from({ length: 30 }, (_, i) => [local(new Date(back.getFullYear(), back.getMonth(), back.getDate() + i)), 0]));
    for (const row of q(`SELECT at, cost_usd FROM ai_usage WHERE provider IN (${METERED_SQL}) AND at >= ?`).all(back.toISOString())) {
      const key = local(new Date(row.at));
      if (days.has(key)) days.set(key, row.cost_usd === null || days.get(key) === null ? null : days.get(key) + row.cost_usd);
    }
    return { pricesAsOf: PRICES_AS_OF, lowPercent: LOW_PERCENT, today: money(day), month: money(month), last30: money(back), plan: { usd: dollars(plan.usd), calls: plan.calls },
      keys, otherUsd: dollars(otherUsd), daily: [...days].map(([date, usd]) => ({ date, usd: usd === null ? null : dollars(usd) })) };
  }
  // Today (local day), the last 30 days, and the newest scoring call.
  function usageSummary(now = new Date()) {
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const last = q("SELECT * FROM ai_usage WHERE kind = 'score' ORDER BY id DESC LIMIT 1").get();
    return {
      today: usageSince(today.toISOString()),
      month: usageSince(new Date(now.getTime() - 30 * 864e5).toISOString()),
      last: last ? { at: last.at, provider: last.provider, model: last.model, measured: last.input_tokens !== null,
        inputTokens: (last.input_tokens || 0) + (last.cache_read_tokens || 0) + (last.cache_write_tokens || 0), cachedTokens: last.cache_read_tokens || 0,
        outputTokens: last.output_tokens || 0, turns: last.turns, chars: last.chars, durationMs: last.duration_ms } : null,
    };
  }

  // ---------- applications ----------
  const applicationRow = row => row && ({ id: row.id, postingId: row.posting_id, company: row.company, title: row.title, jobUrl: row.job_url,
    status: row.status, appliedAt: row.to_check_at ? null : row.applied_at, statusChangedAt: row.status_changed_at, nextFollowUpAt: row.next_follow_up_at,
    resumeId: row.resume_id, contact: row.contact, notes: row.notes, flags: json(row.flags, []), createdAt: row.created_at, updatedAt: row.updated_at,
    toCheckAt: row.to_check_at || null,
    ...(row.closed_at !== undefined ? { postingClosedAt: row.closed_at, site: row.site, location: row.location, datePosted: row.date_posted } : {}),
    ...(row.score !== undefined ? { score: row.score } : {}) });
  const eventRow = row => ({ id: row.id, applicationId: row.application_id, at: row.at, type: row.type, fromStatus: row.from_status,
    toStatus: row.to_status, note: row.note, source: row.source });
  function addEvent(applicationId, { type, fromStatus = null, toStatus = null, note = '', source = 'user', at = iso() }) {
    q('INSERT INTO application_events (id, application_id, at, type, from_status, to_status, note, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(randomUUID(), applicationId, at, type, fromStatus, toStatus, note, source);
  }
  // toCheck (待核实): a schedule's application said to be sent with no confirmation seen. Its follow-up reminder
  // waits until the user confirms it (confirmApplication).
  function createApplication({ postingId: posting, company, title, jobUrl, appliedAt, note = '', resumeId = null, followUpDays, source = 'user', toCheck = false }) {
    return transaction(db, () => {
      const id = randomUUID();
      const at = iso();
      const applied = appliedAt || at;
      const status = toCheck ? 'unconfirmed' : 'applied';
      const followUp = followUpDays && !toCheck ? new Date(Date.parse(applied) + followUpDays * 864e5).toISOString() : null;
      q(`INSERT INTO applications (id, posting_id, company, title, job_url, status, applied_at, status_changed_at, next_follow_up_at, resume_id,
        notes, created_at, updated_at, to_check_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, posting || null, company, title, jobUrl || null, status, applied, applied, followUp, resumeId, note, at, at, toCheck ? at : null);
      addEvent(id, { type: 'status', toStatus: status, note, source, at: applied });
      if (posting) q("UPDATE postings SET status = 'applied' WHERE id = ? OR duplicate_of = ?").run(posting, posting);
      return getApplication(id);
    });
  }
  function getApplication(id) {
    const row = q(`SELECT a.*, p.closed_at, p.site, p.location, p.date_posted FROM applications a LEFT JOIN postings p ON p.id = a.posting_id WHERE a.id = ?`).get(id);
    if (!row) return null;
    const item = applicationRow(row);
    item.events = q('SELECT * FROM application_events WHERE application_id = ? ORDER BY at DESC, rowid DESC').all(id).map(eventRow);
    return item;
  }
  // 已核实: the application went through after all. The mark goes, and its follow-up reminder starts now.
  function confirmApplication(id, { note = '', source = 'user' } = {}) {
    return transaction(db, () => {
      const row = q('SELECT to_check_at FROM applications WHERE id = ?').get(id);
      if (!row) return null;
      if (row.to_check_at) {
        const days = getSettings().tracking.followUpDays;
        const at = iso();
        q("UPDATE applications SET status = 'applied', status_changed_at = ?, to_check_at = NULL, next_follow_up_at = ?, updated_at = ? WHERE id = ?")
          .run(at, days ? new Date(Date.parse(at) + days * 864e5).toISOString() : null, at, id);
        addEvent(id, { type: 'status', fromStatus: 'unconfirmed', toStatus: 'applied', note, source, at });
      }
      return getApplication(id);
    });
  }
  function applicationForPosting(posting) {
    const row = q('SELECT id FROM applications WHERE posting_id = ?').get(posting);
    return row ? getApplication(row.id) : null;
  }
  function listApplications({ status, open } = {}) {
    const where = [];
    const params = [];
    if (status) { where.push('a.status = ?'); params.push(status); }
    if (open) where.push(`a.status IN (${OPEN_APPLICATION_STATUSES.map(() => '?').join(', ')})`), params.push(...OPEN_APPLICATION_STATUSES);
    const rows = q(`SELECT a.*, p.closed_at, p.site, p.location, p.date_posted, s.score FROM applications a
      LEFT JOIN postings p ON p.id = a.posting_id
      LEFT JOIN scores s ON s.posting_id = a.posting_id AND s.resume_id = p.resume_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY a.status_changed_at DESC`).all(...params);
    return rows.map(applicationRow);
  }
  function updateApplication(id, fields, source = 'user') {
    return transaction(db, () => {
      const current = q('SELECT * FROM applications WHERE id = ?').get(id);
      if (!current) return null;
      const at = iso();
      if (fields.status && fields.status !== current.status) {
        const changedAt = fields.statusAt || at;
        // A new stage says it was sent: a mark 待核实 goes with it.
        q('UPDATE applications SET status = ?, status_changed_at = ?, flags = ?, to_check_at = NULL WHERE id = ?')
          .run(fields.status, changedAt, JSON.stringify(json(current.flags, []).filter(flag => !AUTO_FLAGS.includes(flag))), id);
        addEvent(id, { type: 'status', fromStatus: current.status, toStatus: fields.status, note: fields.note || '', source, at: changedAt });
        // Each new open stage gets a fresh follow-up date; closed stages need none.
        const days = getSettings().tracking.followUpDays;
        const followUp = OPEN_APPLICATION_STATUSES.includes(fields.status) && days ? new Date(Date.parse(changedAt) + days * 864e5).toISOString() : null;
        q('UPDATE applications SET next_follow_up_at = ? WHERE id = ?').run(followUp, id);
      } else if (fields.note) {
        addEvent(id, { type: 'note', note: fields.note, source });
      }
      if (fields.notes !== undefined) q('UPDATE applications SET notes = ? WHERE id = ?').run(fields.notes, id);
      if (fields.contact !== undefined) q('UPDATE applications SET contact = ? WHERE id = ?').run(fields.contact, id);
      if (fields.nextFollowUpAt !== undefined) {
        const flags = json(q('SELECT flags FROM applications WHERE id = ?').get(id).flags, []).filter(flag => flag !== 'follow-up-due');
        q('UPDATE applications SET next_follow_up_at = ?, flags = ? WHERE id = ?').run(fields.nextFollowUpAt, JSON.stringify(flags), id);
      }
      if (fields.appliedAt) q('UPDATE applications SET applied_at = ? WHERE id = ?').run(fields.appliedAt, id);
      q('UPDATE applications SET updated_at = ? WHERE id = ?').run(at, id);
      return getApplication(id);
    });
  }
  function setApplicationFlags(id, flags) { q('UPDATE applications SET flags = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(flags), iso(), id); }
  function deleteApplication(id) {
    return transaction(db, () => {
      const row = q('SELECT posting_id FROM applications WHERE id = ?').get(id);
      if (!row) return false;
      q('DELETE FROM applications WHERE id = ?').run(id);
      // A different source may have been confirmed on its own. Removing
      // this record must not make that posting an active candidate again.
      if (row.posting_id) q(`UPDATE postings SET status = 'saved' WHERE (id = ? OR duplicate_of = ?)
        AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.posting_id = postings.id OR a.posting_id = postings.duplicate_of)`)
        .run(row.posting_id, row.posting_id);
      return true;
    });
  }

  // ---------- notifications ----------
  const notificationRow = row => ({ id: row.id, kind: row.kind, title: row.title, body: row.body, refId: row.ref_id, createdAt: row.created_at, read: Boolean(row.read) });
  function addNotification({ kind, title, body, refId = null }) {
    const id = randomUUID();
    q('INSERT INTO notifications (id, kind, title, body, ref_id, created_at, read) VALUES (?, ?, ?, ?, ?, ?, 0)').run(id, kind, title, body, refId, iso());
    q('DELETE FROM notifications WHERE id NOT IN (SELECT id FROM notifications ORDER BY created_at DESC LIMIT 300)').run();
    return notificationRow(q('SELECT * FROM notifications WHERE id = ?').get(id));
  }
  function listNotifications(limit = 50) { return q('SELECT * FROM notifications ORDER BY created_at DESC LIMIT ?').all(limit).map(notificationRow); }
  function markNotificationsRead(id) {
    if (id) q('UPDATE notifications SET read = 1 WHERE id = ?').run(id);
    else q('UPDATE notifications SET read = 1').run();
  }

  function stats() {
    const count = sql => q(sql).get().n;
    const byStatus = { applied: 0, unconfirmed: 0, ...Object.fromEntries(q('SELECT status, COUNT(*) AS n FROM applications GROUP BY status').all().map(row => [row.status, row.n])) };
    // Local days: this week runs Monday to Sunday, and today starts at midnight here.
    const current = now();
    const today = new Date(current.getFullYear(), current.getMonth(), current.getDate());
    const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7));
    const week = [0, 0, 0, 0, 0, 0, 0];
    for (const row of q('SELECT applied_at FROM applications WHERE to_check_at IS NULL AND applied_at >= ?').all(monday.toISOString())) {
      const at = new Date(row.applied_at);
      const index = Math.round((new Date(at.getFullYear(), at.getMonth(), at.getDate()) - monday) / 864e5);
      if (index >= 0 && index < 7) week[index] += 1;
    }
    return {
      newPostings: count("SELECT COUNT(*) AS n FROM postings WHERE status = 'new' AND duplicate_of IS NULL"),
      savedPostings: count("SELECT COUNT(*) AS n FROM postings WHERE status = 'saved' AND duplicate_of IS NULL"),
      totalPostings: count('SELECT COUNT(*) AS n FROM postings WHERE duplicate_of IS NULL'),
      applications: byStatus,
      unreadNotifications: count('SELECT COUNT(*) AS n FROM notifications WHERE read = 0'),
      // Applications per day this week, Monday first, and today's scores in the order they landed.
      week,
      todayScores: q('SELECT score FROM (SELECT score, created_at FROM scores WHERE created_at >= ? ORDER BY created_at DESC LIMIT 24) ORDER BY created_at').all(today.toISOString()).map(row => row.score),
    };
  }

  return {
    databaseFile: q('PRAGMA database_list').get().file,
    getSettings, updateSettings, saveSettings, languageChosen, getMeta, setMeta, getApiKey, addApiKey, updateApiKey, deleteApiKey,
    reviewAllowance: service => {
      const active = inUse(getSettings().apiKeys, service);
      return { key: active?.id || null, remaining: allowanceState(active)?.left ?? Infinity };
    },
    listSearches, getSearch, saveSearch, deleteSearch, touchSearch,
    listCompanies, addCompany, setCompanyEnabled, deleteCompany, undoAutoCompanies, companyCheck, recordCompanyCheck,
    companyLinks, companyNames, renameCompany, finishLinkCheck,
    upsertPosting, upsertPostingWithSearches, holdsPosting, listPostings, getPosting, findPostingByUrl, findSameJob, removePosting, postingForScoring, setPostingStatus, ...postingBatches(db), duePostingPage, stillCurrent, markChecked, ...sourceChecks, markUnseenCompanyJobsClosed, purgeOldPostings,
    storeCard, storeDetail, pendingDetails, detailCount, finishDetail,
    startRun, finishRun, updateRunScoring, listRuns, runsOn, abandonRunningRuns,
    addResume, changeResume, listResumes, getResume, getResumeFile, setResumeFile, pickResumeFile, countResumes, deleteResume, rematchPostings, setPostingResume,
    saveScore, onScore, getScore, reweighScores, unscoredPostingIds, logUsage, logStep, listSteps, priceUsage, usageSummary, usageSpend,
    createApplication, confirmApplication, getApplication, applicationForPosting, listApplications, updateApplication, setApplicationFlags, deleteApplication, addEvent,
    addNotification, listNotifications, markNotificationsRead, stats,
  };
}
