import { taskRegistry } from './jobs/task-registry.mjs';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { EncodedJson, HttpError, readJson, respond } from './http.mjs';
import { createNotifier, nativeNotification } from './notify.mjs';
import { openDatabase } from './jobs/db.mjs';
import { APPLICATION_STATUSES, createRepository, MAX_API_KEYS, MAX_RESUMES } from './jobs/repository.mjs';
import { createHttp } from './jobs/scrapers/http-client.mjs';
import { SITES } from './jobs/scrapers/index.mjs';
import { COUNTRIES } from './jobs/scrapers/indeed.mjs';
import { createJobspyUpdates } from './jobs/jobspy-updates.mjs';
import { createSourceState } from './jobs/source-state.mjs';
import { createBrowserSearch, BROWSER_SITES } from './jobs/scrapers/browser-search.mjs';
import { builtInJobspy, createJobspyBridge, detectJobspy } from './jobs/scrapers/jobspy-bridge.mjs';
import { fetchCompanyBoard, parseCompanyBoard } from './jobs/scrapers/company-boards.mjs';
import { findCompanyBoards } from './jobs/company-finder.mjs';
import { companyJobMatches } from './jobs/matching.mjs';
import { createSearchRunner } from './jobs/search-runner.mjs';
import { createScorer } from './jobs/scoring/index.mjs';
import { createAgentPrompt } from './assistant/engine-agent.mjs';
import { clearAntigravityHomes } from './assistant/antigravity.mjs';
import { createClaudeAuth } from './jobs/scoring/claude-cli.mjs';
import { createCliUpdates } from './cli-updates.mjs';
import { createSignInState } from './claude-sign-in.mjs';
import { claudeReader, scoringChoice, belongsTo, validModelId, PROVIDERS } from './jobs/scoring/models.mjs';
import { createTracker } from './jobs/tracker.mjs';
import { createScheduler, localDay } from './jobs/scheduler.mjs';
import { createSchedules } from './jobs/schedules.mjs';
import { digestCounts } from './jobs/digest.mjs';
import { MAX_SCHEDULES, batchWidens } from './jobs/schedule-rules.mjs';
import { recommend } from './jobs/recommend.mjs';
import { createGoals } from './jobs/goals.mjs';
import { createDashboard, DASHBOARD_WEEKS } from './jobs/dashboard.mjs';
import { skillSnapshots } from './jobs/skill-snapshots.mjs';
import { createSkills } from './jobs/skills.mjs';
import { createSkillReader, estimate as skillsEstimate } from './jobs/skill-model.mjs';
import { contactFromResume, extractProfile } from './jobs/applicant.mjs';
import { saveProfile, undoProfile } from './profile/edits.mjs';
import { extractResumeText, MAX_RESUME_BYTES, resumeFileType, sameResume } from './jobs/resume.mjs';
import { COVER_LETTER_FOLDER, createCoverLetters, MAX_SAMPLES, SAMPLE_MAX } from './jobs/cover-letters.mjs';
import { createTranscripts, MAX_TRANSCRIPT_BYTES, MAX_TRANSCRIPTS, TRANSCRIPT_FOLDER } from './jobs/transcripts.mjs';
import { message } from './messages.mjs';
import { createProtection } from './protection.mjs';
import { listenLoopback } from './loopback.mjs';
import { createAssistant } from './assistant/index.mjs';
import { normalizeScore } from './jobs/scoring/prompt.mjs';
import { formulaOf } from './jobs/scoring/formula.mjs';
import { checkKey } from './jobs/scoring/anthropic-key.mjs';
import { apiKeyInput, applicationPatch, applyInput, BROWSER_ACTIONS, browserInput, goalInput, goalLogInput, goalsInput, manualApplication, manualPosting, monthParam,
  companySearch, postingStatus, publicApiKey, publicSettings, recommendInput, recommendView, scoringInput, searchInput, settingsPatch } from './validation.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png',
  '.ico': 'image/x-icon', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2' };
const CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'";
// How long the 定时 queue waits for a status check before going on without it (see kinds.status_check).
const STATUS_CHECK_HOLD_MS = 30 * 60 * 1000;
// How long the 定时 queue waits for a run of scheduled applying before it goes on (the run goes on by itself).
const BATCH_HOLD_MS = 5 * 60 * 1000;

export const DEFAULT_PORT = 4318;

const visibleIds = input => Array.isArray(input.visibleIds) ? input.visibleIds.slice(0, 200).filter(id => typeof id === 'string') : [];
const flag = value => value === '1' || value === 'true';
const number = value => (value === null || value === '' ? undefined : Number.isFinite(Number(value)) ? Number(value) : undefined);

async function waitUntil(work, ms, fallback) {
  let timer;
  try { return await Promise.race([work, new Promise(resolve => { timer = setTimeout(resolve, ms, fallback); })]); }
  finally { clearTimeout(timer); }
}

export async function createApp(options = {}) {
  const now = options.now || (() => new Date());
  const dataDir = options.dataDir || process.env.DAYJOB_DATA_DIR || path.join(root, 'data');
  clearAntigravityHomes(dataDir);
  const { db, filename } = openDatabase(dataDir);
  const store = createRepository(db, { now });
  const shutdown = new AbortController();
  const cliUpdates = createCliUpdates({ codex: options.detectCodex, ...options.cliDiscovery, dataDir, getSettings: () => store.getSettings(),
    closeIdle: id => assistant.closeIdle(id), signal: shutdown.signal });
  // All entry points share discovery and sign-in only. Each prompt gets
  // a new process, home and working directory.
  const agentPrompts = { 'antigravity-cli': createAgentPrompt({ ...options.antigravityAgent, cliUpdates,
    id: 'antigravity-cli', getSettings: () => store.getSettings(), dataDir }) };
  const protection = createProtection({ db, repo: store, now, publish: options.onProfile, signal: shutdown.signal,
    options: { ...options, dataDir, agentPrompts, cliUpdates, reviewAsk: (id, input) => scorer.reviewAsk(id, input), reviewAuth: () => claudeAuth.status() } });
  const repo = { ...store, updateSettings: protection.facts.saveSettings };
  const rematches = new Set();
  function changeResume(change) {
    const work = repo.changeResume({ ...change, signal: shutdown.signal }).finally(() => rematches.delete(work));
    rematches.add(work);
    return work;
  }
  const goals = createGoals({ db, repo, now });
  // 求职信: beside the database; options.letterPdf lays a letter out as a PDF (the desktop app does).
  const letters = createCoverLetters({ db, repo, now, log: options.log || console.warn, makePdf: options.letterPdf || null,
    dir: dataDir === ':memory:' ? null : path.join(dataDir, COVER_LETTER_FOLDER) });
  // 成绩单: PDF files in a folder beside the database.
  const transcripts = createTranscripts({ db, now, dir: dataDir === ':memory:' ? null : path.join(dataDir, TRANSCRIPT_FOLDER) });
  const dashboard = createDashboard({ db, now });
  // 技能需求: read only, from the word list, nothing leaves the computer.
  const reports = skillSnapshots(db);
  const skills = createSkills({ db, settings: () => repo.getSettings(), now, cooperative: true });
  repo.abandonRunningRuns();
  // Databases from before multiple resumes have postings with no matched resume.
  if (repo.countResumes()) repo.rematchPostings({ missingOnly: true });
  const distDir = path.resolve(options.distDir || path.join(root, 'dist'));
  const csrfToken = randomBytes(32).toString('hex');
  const log = options.log || console.warn;
  const httpClient = options.http || createHttp({ fetch: options.fetch, shutdown: shutdown.signal, now: () => +now() });
  const notify = createNotifier({ repo, desktop: options.notify || nativeNotification });
  repo.priceUsage();
  // Every AI call goes through repo.logUsage. When one takes an API key's allowance under the line, or uses the
  // last of it, the user is told, once for each.
  const logUsage = repo.logUsage;
  repo.logUsage = entry => {
    const logged = logUsage(entry);
    if (logged.alert) {
      try { notify({ kind: 'spend', ...message(repo.getSettings().language, logged.alert.level === 'empty' ? 'allowanceEmpty' : 'allowanceLow', logged.alert), refId: logged.alert.id }); }
      catch (error) { log(`[dayjob] allowance notice: ${error.message}`); }
    }
    return logged;
  };

  // JobSpy: the one inside the app (the desktop app says where it is) unless there is none or the user chose their own Python.
  let jobspy = null;
  const jobspyBuiltIn = builtInJobspy(options.jobspyDir ?? process.env.DAYJOB_JOBSPY_DIR);
  const usesBuiltIn = () => Boolean(jobspyBuiltIn) && repo.getSettings().jobspy.runner !== 'own';
  const jobspyCommand = () => (usesBuiltIn() ? jobspyBuiltIn.command : repo.getSettings().jobspy.pythonCommand || (process.platform === 'win32' ? 'python' : 'python3'));
  const updates = createJobspyUpdates({ repo, dataDir, bundled: jobspyBuiltIn, now, enabled: usesBuiltIn,
    signal: shutdown.signal, fetch: options.fetch, prepare: options.prepareWheel });
  async function jobspyStatus(refresh = false) {
    const command = jobspyCommand();
    const builtIn = usesBuiltIn();
    const dir = builtIn && updates.dir();
    if (jobspy && !refresh && jobspy.command === command && jobspy.builtIn === builtIn && jobspy.dir === dir) return jobspy.result;
    const result = builtIn && !refresh ? { command, builtIn, available: true, version: updates.active() }
      : Promise.resolve((options.detectJobspy || detectJobspy)(command, undefined, dir, shutdown.signal)).then(info => ({ ...info, command, builtIn }));
    const probe = { command, builtIn, dir, result };
    jobspy = probe;
    try {
      const checked = await result;
      if (dir && updates.dir() === dir && (!checked.available || checked.version !== updates.active()) && !shutdown.signal.aborted) {
        updates.rollback('The new version could not start.');
        return jobspyStatus(true);
      }
      return checked;
    } catch (error) { if (jobspy === probe) jobspy = null; throw error; }
  }
  async function publicJobspy() {
    const info = await jobspyStatus();
    const status = updates.status();
    return { ...status, using: info.builtIn ? 'builtin' : 'own', version: info.version || null,
      available: info.available, error: info.reason || status.error };
  }
  function bridge() {
    const builtIn = usesBuiltIn();
    const dir = builtIn && updates.dir();
    const adapter = (options.createBridge || createJobspyBridge)({ command: jobspyCommand(), builtIn, ...(dir ? { dir } : {}) });
    return builtIn ? updates.observe(adapter, updates.active(), bridge) : adapter;
  }
  const sources = createSourceState({ repo, now, nextDaily: () => schedules?.builtin('search')?.nextRunAt });
  const browserSearch = createBrowserSearch(options.browser);
  const runner = createSearchRunner({ repo, http: httpClient, bridge, browserSearch, sources, now, log });
  // Claude Code 登录过期: one state for the app. Any call through Claude Code that fails signed out sets it (one
  // notification for the spell), any that answers clears it, and so does `claude auth status` once it shows a new
  // sign-in (claude-sign-in.mjs). Postings left unscored are scored then, in the automatic modes.
  const claudeAuth = options.claudeAuth || createClaudeAuth({ getSettings: () => repo.getSettings() });
  cliUpdates.onRefresh('claude-cli', () => claudeAuth.forget?.());
  const signIn = createSignInState({ check: () => claudeAuth.status(), log,
    notify: () => notify({ kind: 'claude-signed-out', ...message(repo.getSettings().language, 'claudeSignedOut', {}) }),
    onSignedIn: () => {
      if (shutdown.signal.aborted) return;
      const { scoreMode, maxPerRun } = repo.getSettings().ai;
      if (scoreMode !== 'auto' && scoreMode !== 'saved') return;
      const ids = repo.unscoredPostingIds(maxPerRun, { savedOnly: scoreMode === 'saved' });
      if (!ids.length || !repo.countResumes()) return;
      if (scoringBatch) void scoringBatch.finally(() => { void startScoring(ids, ids.length); });
      else void startScoring(ids, ids.length);
    } });
  const scorer = options.scorer || createScorer({ repo, providers: options.providers, detectCodex: options.detectCodex,
    scoringAgent: options.scoringAgent, agentPrompts, cliUpdates, dataDir, log, signIn, now });
  // 技能需求, read by the model: only while the user has it on (settings skills.model), through the scoring provider
  // (the smoke's stand-in answers instead: options.skillsAsk). Each newly scored posting is read once.
  const skillReader = createSkillReader({ db, repo, scorer, ask: options.skillsAsk || (request => scorer.ask(request)), now, log,
    helper: () => claudeReader(repo.getMeta('assistant')) });
  repo.onScore(postingId => { skillReader.afterScore(postingId); });
  const tracker = createTracker({ repo, http: httpClient, sources, now, notify, log });
  const scheduler = createScheduler({ repo, runner, scorer, tracker, notify, now, log });
  // 定时 (jobs/schedules.mjs): made once the assistant is, since the status check is one of its jobs.
  let schedules = null;
  const configuredOrigins = options.allowedOrigins || (process.env.DAYJOB_ALLOWED_ORIGINS || 'http://localhost:5174,http://127.0.0.1:5174').split(',').filter(Boolean);
  let scoringBatch = null;
  let recommending = null;
  let readingProfile = null;

  async function sites(refresh = false) {
    const bridgeState = await jobspyStatus(refresh);
    // builtIn: Dayjob carries a JobSpy; using: the one in use is that one.
    return SITES.map(site => browserSearch && BROWSER_SITES.includes(site.id)
      ? { ...site, engine: 'browser', available: true, ...sources.state(site.id) }
      : ({ ...site, ...sources.state(site.id), available: site.engine === 'native' || bridgeState.available,
      ...(site.engine === 'jobspy' ? { builtIn: Boolean(jobspyBuiltIn), using: bridgeState.builtIn ? 'builtin' : 'own',
        detail: bridgeState.available ? `JobSpy ${bridgeState.version || ''}`.trim()
          : bridgeState.builtIn ? 'The JobSpy inside Dayjob did not start.' : 'Needs Python with: pip install python-jobspy',
        // What the Python that was asked answered, and that Python: "C:\\Python312\\python.exe: No module named jobspy".
        ...(!bridgeState.available && bridgeState.reason ? { reason: bridgeState.reason, command: bridgeState.command } : {}) } : {}) }));
  }
  function schedulerState() {
    return { tracking: scheduler.tracking, busy: scheduler.running || scheduler.tracking.running, running: scheduler.running, stopping: scheduler.stopping, phase: scheduler.phase, nextRunAt: schedules?.builtin('search')?.nextRunAt ?? null, lastDailyRun: repo.getMeta('lastDailyRun'),
      lastTracking: repo.getMeta('lastTracking'), scoringBatch: Boolean(scoringBatch), scoringPending: scorer.pending, searchProgress: runner.progress };
  }
  async function status() {
    return { sourceStates: sources.all(), jobspyStatus: await publicJobspy(), version: VERSION, serverTime: now().toISOString(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      stats: repo.stats(), scheduler: schedulerState(), scoring: await scorer.status(), claude: signIn.view(), runs: repo.listRuns(5) };
  }
  // 技能需求, read by the model, for one group (resume, state, days, minScore): on, the model, the unread count, the
  // estimate for them and for one posting of average length, and the run. ids stay on the server.
  function skillsModel(params) {
    const filters = { resume: params.get('resume') || 'all', state: params.get('state') || 'all', days: number(params.get('days')) || 0, minScore: number(params.get('minScore')) || 0 };
    const unread = skills.unread(filters);
    const choice = skillReader.choice();
    const lengths = unread.map(item => item.length);
    const average = lengths.length ? Math.round(lengths.reduce((sum, value) => sum + value, 0) / lengths.length) : 3000;
    const result = { on: skillReader.on(), provider: choice.provider, model: choice.model, unread: unread.length, estimate: skillsEstimate(lengths, choice, now()),
      perPosting: skillsEstimate([average], choice, now()), run: skillReader.status(), paused: scorer.paused };
    return Object.defineProperty(result, 'ids', { value: unread.map(item => item.id), enumerable: false });
  }
  // user: the user's own press (a call may go through while Claude Code's sign-in is out: claude-sign-in.mjs).
  function startScoring(ids, limit, { user = false } = {}) {
    if (shutdown.signal.aborted) return Promise.resolve();
    if (!scoringBatch) {
      scoringBatch = scorer.scoreBatch(ids, { limit, user }).then(result => {
        const language = repo.getSettings().language;
        if (result.paused && !result.scored) return result;
        if (result.scored) notify({ kind: 'scored', ...message(language, 'scored', result) });
        // A sign-in that has expired has a notification of its own, once for the spell.
        else if (result.reason && result.reason !== 'no-resume' && !result.signedOut) notify({ kind: 'error', ...message(language, 'scoringFailed', result) });
        return result;
      }).catch(error => log(`[dayjob] scoring: ${error.message}`)).finally(() => { scoringBatch = null; });
    }
    return scoringBatch;
  }
  // In the "saved jobs" scoring mode, saving a job is the request to score it.
  // A detail pane may wait on the save it just made. Its follow-up
  // request is read-only, even when the provider failed or scoring paused.
  const savedScores = new Map();
  function scoreIfSaved(postingId, posting = null) {
    if (repo.getSettings().ai.scoreMode !== 'saved') return;
    posting ??= repo.getPosting(postingId);
    if (posting?.status !== 'saved' || !posting.resumeId || posting.score) return;
    const ticket = randomBytes(12).toString('hex');
    const result = scorer.score(postingId).then(() => null, error => {
      log(`[dayjob] scoring ${postingId}: ${error.message}`);
      return { status: error.status || 502, message: error.message };
    });
    savedScores.set(ticket, { postingId, result });
    if (savedScores.size > 200) savedScores.delete(savedScores.keys().next().value);
    return ticket;
  }
  // Jobs the assistant read from a web page are scored the way a fetch's new jobs are: by themselves in the
  // automatic mode, after a batch that is already running. -> whether scoring was started.
  function scoreAdded(ids) {
    if (!ids.length || repo.getSettings().ai.scoreMode !== 'auto') return false;
    const begin = () => { void startScoring(ids, ids.length); };
    if (scoringBatch) void scoringBatch.finally(begin);
    else begin();
    return true;
  }
  // A company's own board, checked and put on the daily list. -> the company, how many jobs its board lists now
  // (listed), how many of those the enabled searches keep (matching), and whether it was on the list already.
  async function followCompany(input) {
    const board = input.url ? parseCompanyBoard(input.url) : input.ats && input.slug ? { ats: input.ats, slug: input.slug } : null;
    if (!board?.slug || !['greenhouse', 'lever', 'ashby'].includes(board.ats)) {
      throw new HttpError(400, 'Paste a Greenhouse, Lever or Ashby careers link, for example https://jobs.lever.co/company.');
    }
    let listed = null;
    let matching = null;
    try {
      const jobs = await fetchCompanyBoard({ ...board, name: input.name || board.slug }, { http: httpClient });
      const searches = repo.listSearches().filter(search => search.enabled);
      listed = jobs.length;
      matching = jobs.filter(job => searches.some(search => companyJobMatches(job, search))).length;
    } catch (error) {
      if (error.status === 404) throw new HttpError(422, `No ${board.ats} job board named "${board.slug}" was found.`);
      log(`[dayjob] company check ${board.ats}/${board.slug}: ${error.message}`);
    }
    const already = repo.listCompanies().some(company => company.ats === board.ats && company.slug === board.slug);
    const name = typeof input.name === 'string' && input.name.trim() ? input.name.trim().slice(0, 120) : board.slug;
    return { ...repo.addCompany({ name, ...board }), listed, matching, already };
  }
  // The board a company keeps on Greenhouse, Lever or Ashby, looked for by its name or from a link (company-finder.mjs).
  const findCompany = input => findCompanyBoards(input, { http: httpClient, log,
    searches: repo.listSearches().filter(search => search.enabled), companies: repo.listCompanies() });
  function need(value, label) {
    if (!value) throw new HttpError(404, `${label} not found.`);
    return value;
  }
  // Every write carries the token /api/bootstrap handed to this window.
  function requireToken(request) {
    const supplied = Buffer.from(request.headers['x-dayjob-token'] || '');
    const expected = Buffer.from(csrfToken);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) throw new HttpError(403, 'Missing or invalid Dayjob token. Reload the app and try again.');
  }

  function validateRequest(request, response) {
    const port = request.socket.localPort;
    const validHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`]);
    if (!validHosts.has(request.headers.host)) throw new HttpError(403, 'Requests must use this local Dayjob server.');
    const allowedOrigins = new Set([...configuredOrigins, ...[...validHosts].map(host => `http://${host}`)]);
    const origin = request.headers.origin;
    if (origin && !allowedOrigins.has(origin)) throw new HttpError(403, 'This request origin is not allowed.');
    if (request.headers['sec-fetch-site'] === 'cross-site' && (!origin || !allowedOrigins.has(origin))) throw new HttpError(403, 'Cross-site requests are not allowed.');
    if (origin && allowedOrigins.has(origin)) {
      response.setHeader('Access-Control-Allow-Origin', origin);
      response.setHeader('Vary', 'Origin');
    }
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Referrer-Policy', 'no-referrer');
    response.setHeader('X-Frame-Options', 'DENY');
  }

  function serveStatic(request, response, pathname) {
    if (request.method !== 'GET' && request.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
    const relative = pathname.replace(/^[/\\]+/, '');
    let file = path.resolve(distDir, relative);
    if (file !== distDir && !file.startsWith(distDir + path.sep)) throw new HttpError(403, 'Invalid file path.');
    let stat;
    try { stat = fs.statSync(file); } catch { /* SPA routes use index.html. */ }
    if (!stat?.isFile()) {
      if (path.extname(relative)) throw new HttpError(404, 'File not found.');
      file = path.join(distDir, 'index.html');
      try { stat = fs.statSync(file); } catch { throw new HttpError(503, 'The frontend is not built yet. Run npm run build, or use npm run dev.'); }
    }
    const html = path.extname(file) === '.html';
    response.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream', 'Content-Length': stat.size,
      'Cache-Control': html ? 'no-cache' : 'public, max-age=3600', ...(html ? { 'Content-Security-Policy': CSP } : {}) });
    if (request.method === 'HEAD') return response.end();
    const stream = fs.createReadStream(file);
    stream.on('error', () => response.destroy());
    return stream.pipe(response);
  }

  async function get(pathname, url, signal = shutdown.signal) {
    const params = url.searchParams;
    if (pathname === '/api/bootstrap') {
      return { sourceStates: sources.all(), jobspyStatus: await publicJobspy(), csrfToken, profileRevision:protection.facts.revision(), version: VERSION, dataFile: filename, serverTime: now().toISOString(), settings: publicSettings(repo.getSettings()), languageChosen: repo.languageChosen(),
        stats: repo.stats(), searches: repo.listSearches(), companies: repo.listCompanies(), sites: await sites(), resumes: repo.listResumes(),
        transcripts: transcripts.list().map(item => ({ id: item.id, name: item.name, note: item.note, isDefault: item.isDefault })),
        scoring: await scorer.status(), claude: signIn.view(), scheduler: schedulerState(), runs: repo.listRuns(10), applicationStatuses: APPLICATION_STATUSES,
        countries: Object.keys(COUNTRIES) };
    }
    if (pathname === '/api/profile/sync') return protection.summary();
    if (pathname === '/api/status') return status();
    if (pathname === '/api/cli-updates') return cliUpdates.list(params.get('id'), params.get('refresh') === '1');
    if (pathname === '/api/claude') return signIn.view();
    if (pathname === '/api/jobspy') return publicJobspy();
    if (pathname === '/api/sites') return sites(flag(params.get('refresh')));
    if (pathname === '/api/scoring/status') {
      const refresh = flag(params.get('refresh'));
      const provider = params.get('provider');
      if (!provider) return scorer.status(refresh);
      if (!Object.hasOwn(PROVIDERS, provider)) throw new HttpError(400, 'Unknown scoring provider.');
      return scorer.providerStatus(provider, refresh);
    }
    if (pathname === '/api/scoring/usage') return repo.usageSummary(now());
    if (pathname === '/api/usage/spend') return repo.usageSpend(now());
    if (pathname === '/api/postings') {
      return repo.listPostings({ status: params.get('status') || 'active', site: params.get('site') || undefined, q: params.get('q') || undefined,
        minScore: number(params.get('minScore')), searchId: params.get('searchId') || undefined, sort: params.get('sort') || 'posted',
        includeDuplicates: flag(params.get('includeDuplicates')), includeClosed: params.get('includeClosed') !== '0' && params.get('includeClosed') !== 'false',
        unscored: flag(params.get('unscored')), sinceDays: number(params.get('sinceDays')),
        limit: Math.min(number(params.get('limit')) || 100, 500), offset: Math.max(number(params.get('offset')) || 0, 0) });
    }
    if (pathname === '/api/postings/lookup') {
      const found = repo.findPostingByUrl(params.get('url') || '');
      if (!found) return { posting: null };
      const application = repo.applicationForPosting(found.id);
      return { posting: { id: found.id, title: found.title, company: found.company, site: found.site, status: found.status, score: found.score?.score ?? null,
        application: application && { id: application.id, status: application.status, appliedAt: application.appliedAt } } };
    }
    // Contact details read from the resumes, to start the application profile.
    if (pathname === '/api/applicant/from-resume') {
      const found = {};
      for (const resume of repo.listResumes()) {
        for (const [key, item] of Object.entries(contactFromResume(repo.getResume(resume.id, true)?.text))) found[key] ??= item;
      }
      return found;
    }
    let match = pathname.match(/^\/api\/postings\/([^/]+)$/);
    if (match) {
      const ticket = params.get('savedScore');
      const pending = ticket && savedScores.get(ticket);
      if (pending?.postingId === match[1]) {
        const failure = await pending.result;
        if (failure) throw new HttpError(failure.status, failure.message);
      }
      return { ...need(repo.getPosting(match[1]), 'Posting'), coverLetter: letters.forPosting(match[1]) };
    }
    if (pathname === '/api/cover-letters') return { folder: letters.folder, samples: letters.samples(), maxSamples: MAX_SAMPLES, letters: letters.list() };
    match = pathname.match(/^\/api\/cover-letters\/([^/]+)$/);
    if (match) return need(letters.get(match[1]), 'Cover letter');
    if (pathname === '/api/transcripts') return { folder: transcripts.folder, max: MAX_TRANSCRIPTS, maxBytes: MAX_TRANSCRIPT_BYTES, transcripts: transcripts.list() };
    if (pathname === '/api/searches') return repo.listSearches();
    if (pathname === '/api/schedules') return scheduleList();
    match = pathname.match(/^\/api\/schedules\/([^/]+)$/);
    if (match) return need(schedules.get(match[1]), 'Schedule');
    // 定时投递: the applications of a schedule's runs (one run: ?run=), newest first.
    match = pathname.match(/^\/api\/schedules\/([^/]+)\/tries$/);
    if (match) {
      need(schedules.get(match[1]), 'Schedule');
      const run = number(params.get('run'));
      return { tries: assistant.batches.tries(match[1], { runId: Number.isInteger(run) ? run : null }) };
    }
    if (pathname === '/api/companies') return repo.listCompanies();
    if (pathname === '/api/resumes') return repo.listResumes();
    match = pathname.match(/^\/api\/resumes\/([^/]+)$/);
    if (match) return need(repo.getResume(match[1], true), 'Resume');
    if (pathname === '/api/recommendations') return { result: repo.getMeta('recommendations'), running: Boolean(recommending) };
    if (pathname === '/api/goals') return goals.report(monthParam(params.get('month')));
    if (pathname === '/api/dashboard') {
      const weeks = number(params.get('weeks')) || DASHBOARD_WEEKS.default;
      return dashboard.report({ weeks: Math.min(DASHBOARD_WEEKS.max, Math.max(DASHBOARD_WEEKS.min, Math.round(weeks))) });
    }
    // 技能需求: ?resume= one id, 'all', or two ids split by a comma (compare); state, days, minScore.
    // 技能需求, read by the model: whether it is on, what reading the group's unread postings would take, the run.
    if (pathname === '/api/skills/model/progress') return { run: skillReader.status(), paused: scorer.paused };
    if (pathname === '/api/skills/model') return skillsModel(params);
    // A skill's id is its name, and a name can hold a slash (A/B testing, CI/CD, PL/SQL). The path arrives here
    // already decoded, so the id is everything between /api/skills/ and /postings, slashes included.
    const skillPostings = pathname.match(/^\/api\/skills\/(.+)\/postings$/);
    if (pathname === '/api/skills' || pathname === '/api/skills/top' || skillPostings) {
      const filters = { state: params.get('state') || 'all', days: number(params.get('days')) || 0, minScore: number(params.get('minScore')) || 0,
        source: params.get('source') || undefined };
      const resumes = (params.get('resume') || '').split(',').map(item => item.trim()).filter(Boolean).slice(0, 2);
      const top = pathname === '/api/skills/top';
      const kind = top ? 'top' : 'report';
      const query = top ? {} : { resumes, ...filters };
      const cache = !skillPostings && !flag(params.get('refresh'));
      const hit = cache && reports.read(kind, query);
      if (hit) return new EncodedJson(hit);
      try {
        await skills.prepare(query, signal);
      } catch {
        if (!signal.aborted) log('[dayjob] skill worker unavailable, reading locally.');
      }
      if (signal.aborted) throw new HttpError(503, 'The skill report was cancelled.');
      if (!skillPostings) {
        const encode = () => Buffer.from(JSON.stringify(top ? skills.top({ count: 5 }) : skills.report(query)));
        return new EncodedJson(cache ? reports.read(kind, query, encode) : encode());
      }
      return { postings: skills.postings(skillPostings[1], { resume: resumes[0] || 'all', ...filters }) };
    }
    if (pathname === '/api/runs') return repo.listRuns(Math.min(number(params.get('limit')) || 20, 100), params.get('before') || null);
    match = pathname.match(/^\/api\/runs\/([^/]+)$/);
    if (match) return need(repo.listRuns(100).find(run => run.id === match[1]), 'Run');
    if (pathname === '/api/applications') {
      const wanted = params.get('status');
      return repo.listApplications({ status: wanted && APPLICATION_STATUSES.includes(wanted) ? wanted : undefined, open: flag(params.get('open')) });
    }
    match = pathname.match(/^\/api\/applications\/([^/]+)$/);
    if (match) return need(repo.getApplication(match[1]), 'Application');
    if (pathname === '/api/notifications') return repo.listNotifications(Math.min(number(params.get('limit')) || 50, 300));
    throw new HttpError(404, 'API endpoint not found.');
  }

  async function mutate(request, pathname, method, source) {
    const input = await readJson(request, /^\/api\/(resumes(\/[^/]+\/file)?|cover-letters\/samples)$/.test(pathname) ? Math.ceil(MAX_RESUME_BYTES * 1.4) + 4096
      : pathname === '/api/transcripts' ? Math.ceil(MAX_TRANSCRIPT_BYTES * 1.4) + 4096 : undefined);
    if (shutdown.signal.aborted) throw new HttpError(503, 'Dayjob is closing.');
    if (pathname === '/api/jobspy/rollback' && method === 'POST') {
      if (!updates.rollback()) throw new HttpError(409, 'There is no previous built-in version.');
      return publicJobspy();
    }
    if (pathname === '/api/settings' && method === 'PATCH') {
      if (source === 'mcp' && input.ai) throw new HttpError(403, 'AI accounts are managed in Dayjob settings only.');
      const current = repo.getSettings().ai;
      const { changeId, baseRevision, ...fields } = input;
      const patch = settingsPatch(fields, current);
      if (patch.ai?.provider && patch.ai.provider !== current.provider && patch.ai.model === undefined &&
        (PROVIDERS[patch.ai.provider].family !== PROVIDERS[current.provider]?.family || !validModelId(patch.ai.provider, current.model) || !belongsTo(patch.ai.provider, current.model))) patch.ai.model = '';
      let settings = repo.updateSettings(patch, { changeId, baseRevision });
      // The daily search's switch and time, and "check whether postings closed", are their schedules' now.
      if (input.schedule || input.tracking?.checkClosed !== undefined) { schedules?.adopt({ schedule: settings.schedule, checkClosed: settings.tracking.checkClosed }); settings = repo.getSettings(); }
      await options.onSettings?.(settings);
      return publicSettings(settings);
    }
    // API keys: several per service, one of them in use. A key is sent back
    // only by reveal, for the person looking at Settings; the lists never
    // carry it, and none of this is open to Claude through MCP.
    const keyList = settings => { options.onSettings?.(settings); return { keys: settings.apiKeys.map(publicApiKey) }; };
    if (pathname.startsWith('/api/keys') && source === 'mcp') throw new HttpError(403, 'API keys are managed in Dayjob\'s Settings only.');
    if (pathname === '/api/keys' && method === 'POST') {
      const entry = apiKeyInput(input);
      if (repo.getSettings().apiKeys.length >= MAX_API_KEYS) throw new HttpError(409, `Dayjob keeps up to ${MAX_API_KEYS} API keys. Remove one first.`);
      const added = repo.addApiKey(entry);
      return [201, { ...keyList(added.settings), id: added.entry.id }];
    }
    let match = pathname.match(/^\/api\/keys\/([^/]+)(\/reveal|\/check)?$/);
    if (match) {
      const entry = need(repo.getApiKey(match[1]), 'API key');
      if (match[2] === '/reveal' && method === 'POST') return { key: entry.key };
      // Whether the key can be used as it is. A Claude key that works in every workspace
      // is given its workspace here when there is only one to give it.
      if (match[2] === '/check' && method === 'POST') {
        if (entry.service !== 'anthropic') throw new HttpError(400, 'Only a Claude API key can be checked.');
        const ask = options.checkKey || checkKey;
        let result = await ask({ apiKey: entry.key, workspace: entry.workspace || '' });
        let settings = repo.getSettings();
        if (result.state === 'needs-workspace' && result.workspaces?.length === 1) {
          const [only] = result.workspaces;
          const again = await ask({ apiKey: entry.key, workspace: only.id });
          if (again.state === 'ok') {
            settings = repo.updateApiKey(entry.id, { workspace: only.id });
            result = { state: 'ok', filled: only };
          }
        }
        return { ...keyList(settings), check: result };
      }
      if (!match[2] && method === 'PATCH') {
        const patch = apiKeyInput(input, { partial: true });
        if (patch.contextSize !== undefined && entry.service !== 'compatible') throw new HttpError(400, 'Only Other models accepts a context size.');
        if ((patch.baseUrl || patch.model) && entry.service !== 'compatible') throw new HttpError(400, 'Only Other models accepts a base URL and model ID.');
        if (patch.workspace && entry.service !== 'anthropic') throw new HttpError(400, 'Only a Claude API key has a workspace.');
        return keyList(repo.updateApiKey(entry.id, patch));
      }
      if (!match[2] && method === 'DELETE') return keyList(repo.deleteApiKey(entry.id));
    }
    // 技能需求: read a group's unread postings with the model. count is the number the page showed (with its cost):
    // when it is no longer the number unread, nothing is sent and the page shows the new one.
    if (pathname === '/api/skills/model/run' && method === 'POST') {
      const params = new URLSearchParams(Object.entries({ resume: input.resume || 'all', state: input.state || 'all', days: input.days || 0, minScore: input.minScore || 0 }).map(([key, value]) => [key, String(value)]));
      const current = skillsModel(params);
      if (!Number.isInteger(input.count) || input.count !== current.unread) throw new HttpError(409, 'The number of postings to read has changed. Look at it again before starting.');
      if (!current.unread) throw new HttpError(409, 'Every posting of this group has been read.');
      try { skillReader.start(current.ids, { resume: input.resume || 'all' }); } catch (error) { throw new HttpError(error.status || 400, error.message); }
      return [202, skillsModel(params)];
    }
    if (pathname === '/api/skills/model/stop' && method === 'POST') { skillReader.stop(); await waitUntil(skillReader.settled(), 3000); return { run: skillReader.status() }; }
    if (pathname === '/api/searches' && method === 'POST') return [201, repo.saveSearch(searchInput(input))];
    match = pathname.match(/^\/api\/searches\/([^/]+)$/);
    if (match) {
      const current = need(repo.getSearch(match[1]), 'Search');
      if (method === 'PATCH') return repo.saveSearch(searchInput(input, current), current.id);
      if (method === 'DELETE') return { ok: repo.deleteSearch(current.id) };
    }
    // 定时: add, change (pause and resume are enabled: false and true), remove, run now, stop.
    // 定时投递 (apply_batch): over MCP it can only be read and stopped (B16). Made, or changed so that it may do more
    // (more applications, a larger budget, a lower score line, a wider scope, accounts allowed, resumed), it is saved
    // only with the user's second yes in the page (confirm: true) (B14).
    const BATCH_MCP = 'Scheduled applying sends applications in the user\'s name: it is set up in Dayjob\'s window only.';
    const BATCH_CONFIRM = 'Scheduled applying sends applications without asking: confirm it once more in Dayjob before it is saved.';
    // 定时投递: let a batch try a posting again (the button on a run's list).
    match = pathname.match(/^\/api\/schedules\/tries\/(\d+)\/again$/);
    if (match && method === 'POST') {
      if (source === 'mcp') throw new HttpError(403, BATCH_MCP);
      if (!assistant.batches.again(Number(match[1]))) throw new HttpError(404, 'That try was not found.');
      return { ok: true };
    }
    if (pathname === '/api/schedules' && method === 'POST') {
      const { confirm, ...wanted } = input;
      if (wanted.kind === 'apply_batch' && source === 'mcp') throw new HttpError(403, BATCH_MCP);
      if (wanted.kind === 'apply_batch' && confirm !== true) throw new HttpError(409, BATCH_CONFIRM, { confirm: true });
      return [201, schedules.create({ ...wanted, createdBy: 'user' })];
    }
    match = pathname.match(/^\/api\/schedules\/([^/]+)(?:\/(run|stop))?$/);
    if (match) {
      const current = need(schedules.get(match[1]), 'Schedule');
      if (current.kind === 'apply_batch' && source === 'mcp' && match[2] !== 'stop') throw new HttpError(403, BATCH_MCP);
      if (current.kind === 'apply_batch' && !match[2] && method === 'PATCH') {
        const { confirm, ...patch } = input;
        const after = schedules.update(match[1], patch, { dry: true });
        if ((batchWidens(current.options, after.options) || (after.enabled && !current.enabled)) && confirm !== true) throw new HttpError(409, BATCH_CONFIRM, { confirm: true });
        schedules.update(match[1], patch);
        return scheduleList();
      }
      if (match[2] === 'run' && method === 'POST') { schedules.runNow(match[1]); return [202, scheduleList()]; }
      if (match[2] === 'stop' && method === 'POST') { schedules.stop(match[1]); await waitUntil(schedules.wait(), 3000); return scheduleList(); }
      if (!match[2] && method === 'PATCH') { schedules.update(match[1], input); return scheduleList(); }
      if (!match[2] && method === 'DELETE') { schedules.remove(match[1]); return scheduleList(); }
    }
    if (pathname === '/api/companies/find' && method === 'POST') return findCompany(companySearch(input));
    if (pathname === '/api/companies' && method === 'POST') return [201, await followCompany(input)];
    match = pathname.match(/^\/api\/companies\/([^/]+)$/);
    if (match) {
      need(repo.listCompanies().find(company => company.id === match[1]), 'Company');
      if (method === 'PATCH') {
        if (typeof input.enabled !== 'boolean') throw new HttpError(400, 'Enabled must be true or false.');
        return repo.setCompanyEnabled(match[1], input.enabled);
      }
      if (method === 'DELETE') return { ok: repo.deleteCompany(match[1]) };
    }
    if (pathname === '/api/runs' && method === 'POST') {
      const ids = value => (Array.isArray(value) ? value.filter(id => typeof id === 'string').slice(0, 50) : undefined);
      const searchIds = ids(input.searchIds);
      const companyIds = ids(input.companyIds);
      if (!repo.listSearches().some(search => search.enabled) && !repo.listCompanies().some(company => company.enabled)) {
        throw new HttpError(409, 'Add a search or follow a company first.');
      }
      const already = scheduler.running;
      scheduler.runNow({ searchIds, companyIds }).catch(error => log(`[dayjob] run: ${error.message}`));
      return [202, { started: !already, scheduler: schedulerState() }];
    }
    // Stops the running search and waits a little for it to wind down, so the
    // answer can say what it kept.
    if (pathname === '/api/runs/cancel' && method === 'POST') {
      const stopping = scheduler.cancel();
      if (stopping) await waitUntil(scheduler.waitSearch(), 8000);
      const [run] = repo.listRuns(1);
      return { stopped: stopping, run: stopping && run?.status !== 'running' ? run : null, scheduler: schedulerState() };
    }
    if (pathname === '/api/track' && method === 'POST') {
      const started = !scheduler.tracking.running;
      scheduler.track().catch(error => log(`[dayjob] tracking: ${error.message}`));
      return [202, { started, tracking: scheduler.tracking }];
    }
    if (pathname === '/api/track/cancel' && method === 'POST') return { stopped: scheduler.cancelTracking(), tracking: scheduler.tracking };
    if (pathname === '/api/scoring/pause' && method === 'POST') return scorer.pause();
    // 重新检测 in the Claude Code sign-in popup: asks Claude Code itself (claude auth status), with no model.
    // When Claude Code's own check says nothing new (an old Claude Code, a sign-in it keeps saying is there), the
    // postings left go to one real call, as the user's own press: it answers (over) or fails (still out).
    if (pathname === '/api/claude/check' && method === 'POST') {
      claudeAuth.forget?.();
      const loggedIn = await signIn.check({ refresh: true });
      if (signIn.signedOut && loggedIn !== false && (repo.getSettings().ai.provider || 'claude-cli') === 'claude-cli' && !scoringBatch) {
        const { maxPerRun, scoreMode } = repo.getSettings().ai;
        const ids = repo.countResumes() && (scoreMode === 'auto' || scoreMode === 'saved') ? repo.unscoredPostingIds(maxPerRun, { savedOnly: scoreMode === 'saved' }) : [];
        if (ids.length) await startScoring(ids.slice(0, 1), 1, { user: true });
      }
      return signIn.view();
    }
    if (pathname === '/api/scoring/resume' && method === 'POST') {
      const ids = await scorer.resume();
      if (scoringBatch) await scoringBatch;
      if (ids.length) void startScoring(ids, ids.length);
      return { resumed: ids.length };
    }
    if (pathname === '/api/postings/dismiss-low' && method === 'POST') {
      const below = Number.isInteger(input.below) && input.below >= 1 && input.below <= 100 ? input.below : null;
      if (below === null) throw new HttpError(400, 'below must be a whole number from 1 to 100.');
      if (input.receipt === true) return repo.dismissBatch(below, visibleIds(input));
      return { dismissed: repo.dismissBelowScore(below) };
    }
    if (pathname === '/api/postings/restore' && method === 'POST') {
      if (input.batchId !== undefined) {
        if (typeof input.batchId !== 'string' || !input.batchId) throw new HttpError(400, 'Invalid undo receipt.');
        return repo.restoreBatch(input.batchId, visibleIds(input));
      }
      const ids = Array.isArray(input.ids) ? input.ids.filter(id => typeof id === 'string') : [];
      return { restored: repo.restoreDismissed(ids) };
    }
    if (pathname === '/api/scores' && method === 'POST') {
      if (!repo.countResumes()) throw new HttpError(409, 'Upload a resume first.');
      const { ids, limit } = scoringInput(input);
      const already = Boolean(scoringBatch);
      // The user's own press while signed out: one call goes through unless Claude Code itself says it is signed out
      // (then none, and the popup comes back); if that call fails the popup comes back too.
      if (signIn.signedOut && (repo.getSettings().ai.provider || 'claude-cli') === 'claude-cli') signIn.tried();
      void startScoring(ids, limit, { user: true });
      return [202, { started: !already, paused: scorer.paused }];
    }
    if (pathname === '/api/postings' && method === 'POST') {
      const item = manualPosting(input);
      const stored = repo.upsertPosting(item);
      if (input.status === 'saved') {
        repo.setPostingStatus(stored.id, 'saved');
        scoreIfSaved(stored.id);
      }
      return [201, repo.getPosting(stored.id)];
    }
    match = pathname.match(/^\/api\/postings\/([^/]+)(\/score|\/apply|\/resume)?$/);
    if (match) {
      const posting = need(repo.getPosting(match[1]), 'Posting');
      // 手动换简历: the resume this job is scored against and applied with, chosen by hand ({ resumeId }), or
      // Dayjob's own choice again ({ resumeId: null }). Scoring it is a request of its own (/score).
      if (match[2] === '/resume' && method === 'POST') {
        if (input.resumeId !== null && (typeof input.resumeId !== 'string' || !input.resumeId || input.resumeId.length > 100)) throw new HttpError(400, 'resumeId must be a resume id, or null for the automatic choice.');
        return need(repo.setPostingResume(posting.id, input.resumeId) || null, 'Resume');
      }
      if (!match[2] && method === 'PATCH') {
        if (posting.status === 'applied') throw new HttpError(409, 'This job is already tracked as an application.');
        const updated = repo.setPostingStatus(posting.id, postingStatus(input));
        const savedScore = scoreIfSaved(posting.id, updated);
        return savedScore ? { ...updated, savedScore } : updated;
      }
      if (match[2] === '/score' && method === 'POST') {
        if (input.result !== undefined) {
          // Claude (through MCP) did the analysis itself; store it like any other score.
          if (!posting.resumeId) throw new HttpError(409, 'Upload a resume first.');
          let result;
          try { result = normalizeScore({ ...input.result, missing_keywords: input.result?.missingKeywords ?? input.result?.missing_keywords }, formulaOf(repo.getSettings().ai)); }
          catch (error) { throw new HttpError(400, error.message); }
          repo.saveScore(posting.id, posting.resumeId, { ...result, provider: source === 'mcp' ? 'claude-mcp' : 'manual', model: null });
          return repo.getPosting(posting.id);
        }
        if (!posting.resumeId) throw new HttpError(409, 'Upload a resume before scoring.');
        // provider, model, effort: this one score's own choice (the MCP tool offers it); Settings stay as they are.
        const choice = { provider: input.provider, model: input.model, effort: input.effort };
        // Said at once, not after the scores that are waiting their turn.
        try { scoringChoice(repo.getSettings().ai, choice); } catch (error) { throw new HttpError(400, error.message); }
        try { await scorer.score(posting.id, { force: input.force === true, choice, user: true }); }
        catch (error) { throw new HttpError(error.status || 502, error.message, error.reason ? { reason: error.reason } : undefined); }
        return repo.getPosting(posting.id);
      }
      if (match[2] === '/apply' && method === 'POST') {
        if (repo.applicationForPosting(posting.id)) throw new HttpError(409, 'This job is already tracked.');
        const { appliedAt, note } = applyInput(input);
        const application = repo.createApplication({ postingId: posting.id, company: posting.company || 'Unknown company', title: posting.title,
          jobUrl: posting.applyUrl || posting.jobUrl, appliedAt, note, resumeId: posting.resumeId,
          followUpDays: repo.getSettings().tracking.followUpDays, source });
        return [201, application];
      }
    }
    if (pathname === '/api/applications' && method === 'POST') {
      const fields = manualApplication(input);
      return [201, repo.createApplication({ ...fields, followUpDays: repo.getSettings().tracking.followUpDays, source })];
    }
    // 待核实: an application a schedule said it sent, with no confirmation seen. confirm: it went through (the mark
    // goes, the follow-up reminder starts). not-sent: it did not (the application goes, and a batch may try its
    // posting again). Neither over MCP: the user looked on the site, and not-sent lets a schedule send once more.
    match = pathname.match(/^\/api\/applications\/([^/]+)\/(confirm|not-sent)$/);
    if (match && method === 'POST') {
      const application = need(repo.getApplication(match[1]), 'Application');
      const chinese = repo.getSettings().language === 'zh';
      // Both are the user's word on what they saw on the site: neither is taken over MCP.
      if (source === 'mcp') throw new HttpError(403, BATCH_MCP);
      if (match[2] === 'confirm') return repo.confirmApplication(application.id, { note: chinese ? '已核实：你确认这份申请已经投出。' : 'Confirmed: you checked that it was sent.', source });
      if (!application.toCheckAt) throw new HttpError(409, 'Only an application that is still to be checked can be marked as not sent.');
      repo.deleteApplication(application.id);
      if (application.postingId) assistant.batches.againPosting(application.postingId);
      return { ok: true };
    }
    match = pathname.match(/^\/api\/applications\/([^/]+)$/);
    if (match) {
      need(repo.getApplication(match[1]), 'Application');
      if (method === 'PATCH') return repo.updateApplication(match[1], applicationPatch(input), source);
      if (method === 'DELETE') return { ok: repo.deleteApplication(match[1]) };
    }
    if (pathname === '/api/resumes' && method === 'POST') {
      if (repo.countResumes() >= MAX_RESUMES) throw new HttpError(409, `You can keep up to ${MAX_RESUMES} resumes. Delete one before adding another.`);
      if (typeof input.data !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(input.data)) throw new HttpError(400, 'Send the resume file as base64 data.');
      const data = Buffer.from(input.data, 'base64');
      const parsed = await extractResumeText({ name: typeof input.name === 'string' ? input.name.slice(0, 200) : '', mime: typeof input.mime === 'string' ? input.mime : '', data });
      return [201, await changeResume({ add: { ...parsed, file: data } })];
    }
    // The file for a resume that has only its text (saved before files were kept), or a newer file for it. The
    // text stays, so matches and scores stay; a file that reads as a different resume is refused unless forced.
    match = pathname.match(/^\/api\/resumes\/([^/]+)\/file$/);
    if (match && method === 'POST') {
      const resume = need(repo.getResume(match[1], true), 'Resume');
      if (typeof input.data !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(input.data)) throw new HttpError(400, 'Send the resume file as base64 data.');
      const data = Buffer.from(input.data, 'base64');
      const parsed = await extractResumeText({ name: typeof input.name === 'string' ? input.name.slice(0, 200) : '', mime: typeof input.mime === 'string' ? input.mime : '', data });
      if (input.force !== true && !sameResume(parsed.text, resume.text)) {
        throw new HttpError(409, 'This file reads as a different resume from the saved text. Add it as a new resume, or confirm to keep it with this one.');
      }
      return repo.setResumeFile(resume.id, { name: parsed.name, mime: parsed.mime, file: data });
    }
    match = pathname.match(/^\/api\/resumes\/([^/]+)$/);
    if (match && method === 'DELETE') return { ok: need(await changeResume({ remove: match[1] }), 'Resume') };
    // 求职信样本: letters of the user's own that the assistant writes from, each as a file (read like a resume) or
    // as text typed in. Only their text is kept.
    if (pathname === '/api/cover-letters/samples' && method === 'POST') {
      if (typeof input.text === 'string') return letters.addSample({ name: typeof input.name === 'string' ? input.name : '', text: input.text.slice(0, SAMPLE_MAX) });
      if (typeof input.data !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(input.data)) throw new HttpError(400, 'Send the sample file as base64 data.');
      const parsed = await extractResumeText({ name: typeof input.name === 'string' ? input.name.slice(0, 200) : '', mime: typeof input.mime === 'string' ? input.mime : '', data: Buffer.from(input.data, 'base64') },
        { what: 'cover letter sample', min: 80 });
      return letters.addSample({ name: parsed.name, text: parsed.text });
    }
    match = pathname.match(/^\/api\/cover-letters\/samples\/([^/]+)$/);
    if (match && method === 'DELETE') return { ok: need(letters.removeSample(match[1]), 'Cover letter sample') };
    match = pathname.match(/^\/api\/cover-letters\/([^/]+)$/);
    if (match && method === 'DELETE') return { ok: need(letters.remove(match[1]), 'Cover letter') };
    // 成绩单: a PDF goes into the transcript folder as it is; nothing reads its text. note says what it is (a
    // school, a degree); isDefault marks the one a form gets when it does not say which it wants.
    if (pathname === '/api/transcripts' && method === 'POST') {
      if (typeof input.data !== 'string' || !/^[A-Za-z0-9+/=\s]+$/.test(input.data)) throw new HttpError(400, 'Send the transcript file as base64 data.');
      return [201, transcripts.add({ name: typeof input.name === 'string' ? input.name.slice(0, 200) : '', note: typeof input.note === 'string' ? input.note : '', data: Buffer.from(input.data, 'base64') })];
    }
    match = pathname.match(/^\/api\/transcripts\/([^/]+)$/);
    if (match && method === 'PATCH') {
      if (Object.hasOwn(input, 'note') && typeof input.note !== 'string') throw new HttpError(400, 'note must be text.');
      if (Object.hasOwn(input, 'isDefault') && typeof input.isDefault !== 'boolean') throw new HttpError(400, 'isDefault must be true or false.');
      return need(transcripts.update(match[1], { ...(Object.hasOwn(input, 'note') ? { note: input.note } : {}), ...(Object.hasOwn(input, 'isDefault') ? { isDefault: input.isDefault } : {}) }), 'Transcript');
    }
    if (match && method === 'DELETE') return { ok: need(transcripts.remove(match[1]), 'Transcript') };
    if (pathname === '/api/recommendations' && method === 'POST') {
      const { preference } = recommendInput(input);
      if (!repo.countResumes()) throw new HttpError(409, 'Upload a resume first.');
      if (recommending) throw new HttpError(409, 'The AI is already suggesting searches; wait for it to finish.');
      recommending = recommend({ repo, scorer, http: httpClient, preference, now, log });
      try {
        const result = await recommending;
        repo.setMeta('recommendations', result);
        return { result, running: false };
      } catch (error) {
        throw new HttpError(error.status || 502, error.message);
      } finally { recommending = null; }
    }
    if (pathname === '/api/applicant/fill' && method === 'POST') {
      if (readingProfile) throw new HttpError(409, 'The AI is already reading the resume; wait for it to finish.');
      const resumes = repo.listResumes().map(resume => repo.getResume(resume.id, true));
      if (!resumes.length) throw new HttpError(409, 'Upload a resume first.');
      readingProfile = extractProfile({ resumes, scorer, log });
      try {
        const { profile, ai, reason = '' } = await readingProfile;
        const { change, settings } = saveProfile(repo, profile, { skipUnverified: true });
        if (settings) await options.onSettings?.(settings);
        return { ai, reason, ...change };
      } finally { readingProfile = null; }
    }
    if (pathname === '/api/applicant/undo' && method === 'POST') {
      const settings = undoProfile(repo, input);
      await options.onSettings?.(settings);
      return { undone: true };
    }
    // Closing the suggestions keeps them, so they can be shown again; the
    // next suggestions start open.
    if (pathname === '/api/recommendations' && method === 'PATCH') {
      const { hidden } = recommendView(input);
      const result = need(repo.getMeta('recommendations'), 'Suggestion');
      repo.setMeta('recommendations', { ...result, hidden });
      return { result: { ...result, hidden }, running: Boolean(recommending) };
    }
    if (pathname === '/api/goals' && method === 'PUT') {
      const { month, goals: items } = goalsInput(input);
      return goals.save(month, items);
    }
    if (pathname === '/api/goals/goal' && method === 'POST') {
      const { month, goal } = goalInput(input);
      try { return goals.set(month, goal); } catch (error) { throw new HttpError(409, error.message); }
    }
    match = pathname.match(/^\/api\/goals\/([^/]+)\/log$/);
    if (match && method === 'POST') {
      const { amount } = goalLogInput(input);
      need(goals.find(match[1]), 'Goal');
      try { return goals.log(match[1], amount); } catch (error) { throw new HttpError(409, error.message); }
    }
    match = pathname.match(/^\/api\/browser\/([a-z]+)$/);
    if (match && method === 'POST' && BROWSER_ACTIONS.includes(match[1])) {
      // options.browser is the desktop app's browser; plain `npm start` has none.
      if (!options.browser) throw new HttpError(503, 'The Dayjob browser is part of the Dayjob desktop app. Ask the user to open Dayjob from the Start menu.');
      const action = browserInput(match[1], input);
      const session = request.headers['x-dayjob-session'];
      const conversation = typeof session === 'string' && /^[A-Za-z0-9-]{8,64}$/.test(session) ? `mcp-${session}` : '';
      try {
        if (!conversation) return await options.browser.run(match[1], action);
        return await options.browser.run(match[1], action, { group: { id: conversation, kind: 'external' }, conversation });
      }
      catch (error) { throw new HttpError(error.status || 500, error.status ? error.message : `The Dayjob browser failed: ${error.message}`); }
    }
    if (pathname === '/api/notifications/read' && method === 'POST') {
      repo.markNotificationsRead(typeof input.id === 'string' ? input.id : null);
      return { ok: true };
    }
    throw new HttpError(404, 'API endpoint not found.');
  }

  // schedules: 助手设定时, the assistant's tools for the 定时 page (the center is made just below).
  const assistant = createAssistant({ schedules: () => schedules, checkOne: (posting, options) => tracker.checkOne(posting, options), keepAwake: options.keepAwake, db, repo, scheduler, goals, dashboard, status, scoreIfSaved, scoreAdded, now, log, engines: options.assistantEngines, signIn, cliUpdates,
    agentPrompts, companies: { find: findCompany, follow: followCompany }, letters, transcripts,
    browser: options.browser || null, mailbox: options.mailbox, notify,
    onSettings: settings => { schedules?.adopt({ schedule: settings.schedule, checkClosed: settings.tracking.checkClosed }); options.onSettings?.(settings); },
    onCheckSettings: saved => schedules?.adopt({ statusCheck: saved.enabled }),
    // 问题反馈文件: beside the database; a database in memory has no folder, and keeps its entries in memory too.
    feedbackDir: dataDir === ':memory:' ? null : path.join(dataDir, 'feedback'),
    // 申请账单: the token bills beside it, the same way. tokenCounter / countTimeoutMs: stand-ins for tests.
    usageDir: dataDir === ':memory:' ? null : path.join(dataDir, 'usage'), tokenCounter: options.tokenCounter, countTimeoutMs: options.countTimeoutMs,
    baseUrl: () => `http://127.0.0.1:${server.address().port}` });

  let resuming;
  async function resumeBoards() {
    if (!browserSearch) return;
    for (const site of BROWSER_SITES) {
      const state = sources.state(site);
      if (state.status !== 'waiting' || !state.tabId) continue;
      const search = repo.getSearch(sources.waitingFor(site));
      if (!search?.enabled || !search.sites.includes(site)) continue;
      if (await browserSearch.ready(site, search, state.tabId, shutdown.signal)) {
        if (!shutdown.signal.aborted && sources.state(site).tabId === state.tabId) await scheduler.retry({ [site]: state.pendingSearchIds });
      }
    }
  }
  schedules = createSchedules({ db, repo, now, log,
    onTick({ idle }) {
      if (shutdown.signal.aborted) return;
      updates.check();
      if (!idle || scheduler.running || resuming) return;
      const work = scheduler.retry() || resumeBoards();
      resuming = work.catch(error => log('[dayjob] retry: ' + error.message)).finally(() => { resuming = null; });
    },
    kinds: {
      search: { run: ({ signal }) => scheduler.daily({ signal }) },
      // No model: the sites are asked, and only their own answer changes a posting.
      posting_check: {
        async run({ schedule, signal }) {
          const found = await tracker.checkPostings({ scope: schedule.options.scope, limit: schedule.options.limit, signal });
          return { checked: found.tried, closed: found.closed.length, reopened: found.reopened.length, unknown: found.unknown, cannot: found.cannot,
            ...(found.warnings.length ? { warnings: found.warnings.slice(0, 3) } : {}) };
        },
      },
      // The assistant's check, once a day whoever started it: it runs in the background until it ends. Nothing else
      // bounds how long that is (Claude Code's quiet watch only ends one that says nothing for 4 minutes, and it
      // stands still while a tool of Dayjob's runs), so the queue waits for it at most statusCheckHoldMs: after that
      // the run is put down as still going and the queue goes on; the check itself goes on and its card can stop it.
      status_check: {
        doneToday: () => assistant.checks.last()?.day === localDay(now()),
        async run({ trigger, signal }) {
          const begun = assistant.startCheck({ trigger: trigger === 'manual' ? 'manual' : 'start' });
          const stopIt = () => assistant.stopCheck();
          signal.addEventListener('abort', stopIt, { once: true });
          const until = Date.now() + (options.statusCheckHoldMs ?? STATUS_CHECK_HOLD_MS);
          try {
            while (assistant.checkView().running && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 100));
          } finally { signal.removeEventListener('abort', stopIt); }
          if (assistant.checkView().running && !signal.aborted) return { state: 'done', stillRunning: true };
          const last = assistant.checks.last();
          if (begun.started === false) return { state: 'done', changes: 0, nothing: true };
          return { state: ['failed', 'stopped'].includes(last?.state) ? last.state : 'done', changes: last?.changes?.length || 0, ...(last?.error ? { error: String(last.error).slice(0, 300) } : {}) };
        },
      },
      // 定时任务: a line for the assistant to do, in a conversation of its own; it ends by itself at its limits
      // (index.mjs), so the queue waits for it.
      assistant_task: { run: ({ schedule, trigger, signal }) => assistant.startTask({ schedule, trigger, signal }) },
      // 定时投递: applications Dayjob picks and sends (assistant/batch.mjs). The queue waits for the run at most
      // batchHoldMs; after that the run goes on by itself and its row is written when it ends (schedules.mjs).
      apply_batch: {
        // 标签页分组 (T7): no start without room in the Dayjob browser; the user is told once that it waits.
        room: () => assistant.batches.roomToStart(),
        waiting: (schedule, short) => notify({ kind: 'scheduled-applying', ...message(repo.getSettings().language, 'batchWaiting', { name: schedule.name, ...short }), refId: schedule.id }),
        run({ schedule, signal, runId }) {
          const going = assistant.batches.run({ schedule, runId, signal });
          const hold = options.batchHoldMs ?? BATCH_HOLD_MS;
          return waitUntil(going, hold, { detached: going, going: true });
        },
      },
      // 每日摘要: three numbers in a notification, with no model.
      digest: {
        run({ schedule }) {
          const at = now();
          // From where the last digest's count ended (kept in its result), so nothing is counted twice.
          const since = schedule.lastResult?.until || schedule.lastRunAt || new Date(at.getTime() - 24 * 3600e3).toISOString();
          const counts = digestCounts(db, { since, now: at });
          notify({ kind: 'digest', ...message(repo.getSettings().language, 'digest', counts) });
          return { state: 'done', ...counts, until: at.toISOString() };
        },
      },
    },
    mirror: { statusCheck: enabled => assistant.checks.save({ enabled }) } });
  // What the 定时 page shows: the schedules, and what may be added.
  const scheduleList = () => ({ schedules: schedules.list(), max: MAX_SCHEDULES, running: schedules.running });

  // 自动收录: an application the Dayjob browser saw go through (something was sent from an application form and the
  // page then said so). urls: the pages that tab went through, newest first; draft: what a job page there said
  // about the job. The posting is the one Dayjob has for one of those pages, else a new one made from the draft.
  // A tab passes other jobs on its way, so the job must be named (its company or its title) in words: what the
  // application form and the page after it said. named: the user typed the job, which settles it.
  //   recorded  tracked from now on (created: the posting is new too)
  //   already   this job was tracked before
  //   unsure    there is a job (guess), but neither page named it
  //   unknown   no posting, and no job page that says which job it was
  // postingId: the send was made by an application's own run (the assistant's, a schedule's or the user's): it is
  // recorded for that posting and nothing else. No posting is looked up by address or made, it is never unsure or
  // unknown (unless that posting is gone), and already only for that same posting; one marked 待核实 is confirmed,
  // since the browser has now seen the page say so.
  function trackApplied({ urls = [], draft = null, by = 'user', words, page = '', named = false, postingId = null } = {}) {
    const flat = value => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
    const said = flat(words);
    const says = value => { const wanted = flat(value); return wanted.length >= 3 && said.includes(wanted); };
    // Without the pages' words (a caller that knows the job) there is nothing to check against.
    const about = item => words === undefined || says(item.company) || says(item.title);
    const brief = application => ({ id: application.id, company: application.company, title: application.title, appliedAt: application.appliedAt });
    const already = (application, posting) => ({ status: 'already', confirmed: !application.toCheckAt, application: brief(application), posting: { id: posting.id } });
    if (postingId) {
      const own = repo.getPosting(String(postingId));
      if (!own) return { status: 'unknown' };
      const existing = repo.applicationForPosting(own.id);
      if (existing) {
        if (!existing.toCheckAt) return already(existing, own);
        const confirmed = repo.confirmApplication(existing.id, { note: repo.getSettings().language === 'zh' ? '已核实：Dayjob 浏览器看到网页显示申请已收到。' : 'Confirmed: the page in the Dayjob browser said the application was received.', source: 'auto' });
        return { status: 'recorded', confirmed: !confirmed.toCheckAt, created: false, application: brief(confirmed), posting: { id: own.id } };
      }
      return record(own, false);
    }
    let posting = null;
    for (const url of urls.slice(0, 12)) {
      posting = repo.findPostingByUrl(String(url));
      if (posting) break;
    }
    let jobUrl = draft?.url;
    if (posting && named && !(flat(posting.title) === flat(draft?.title) && flat(posting.company) === flat(draft?.company))) {
      // The user named another job than the one whose page the tab went through: it gets a posting of its own,
      // under the address of the application form.
      jobUrl = [page, ...urls].find(url => url && !repo.findPostingByUrl(String(url)));
      posting = null;
    } else if (posting && !named && !about(posting)) return { status: 'unsure', guess: { title: posting.title, company: posting.company || '' } };
    let created = false;
    if (posting) {
      const existing = repo.applicationForPosting(posting.id);
      if (existing) return already(existing, posting);
    } else {
      if (!draft?.structured || !draft.title || !draft.company || !jobUrl) return { status: 'unknown' };
      if (!named && !about(draft)) return { status: 'unsure', guess: { title: String(draft.title).slice(0, 240), company: String(draft.company).slice(0, 160) } };
      let item;
      try {
        const jobType = [].concat(draft.employmentType || []).map(type => ({ FULL_TIME: 'fulltime', PART_TIME: 'parttime', CONTRACTOR: 'contract', CONTRACT: 'contract', INTERN: 'internship', INTERNSHIP: 'internship', TEMPORARY: 'temporary' })[String(type).toUpperCase()]).find(Boolean);
        const own = jobUrl === draft.url;
        item = manualPosting({ title: String(draft.title).slice(0, 240), company: String(draft.company).slice(0, 160), location: own ? String(draft.location || '').slice(0, 160) || undefined : undefined,
          jobUrl, description: own ? String(draft.description || '').slice(0, 100000) || undefined : undefined, datePosted: own ? /^\d{4}-\d\d-\d\d/.exec(draft.datePosted || '')?.[0] || undefined : undefined,
          jobType: own ? jobType || undefined : undefined, ...(own && draft.remote ? { isRemote: true } : {}) });
      } catch { return { status: 'unknown' }; }
      posting = repo.getPosting(repo.upsertPosting(item).id);
      const existing = repo.applicationForPosting(posting.id);
      if (existing) return already(existing, posting);
      created = true;
    }
    return record(posting, created);
    // The application for a posting, as 自动收录 records it.
    function record(item, created) {
      const chinese = repo.getSettings().language === 'zh';
      const who = by === 'assistant' ? (chinese ? '助手' : 'the assistant') : by === 'claude' ? 'Claude' : (chinese ? '你' : 'you');
      const note = chinese ? `自动收录：${who}在 Dayjob 浏览器里提交后，网页显示申请已收到。` : `Recorded automatically: after ${who} sent it in the Dayjob browser, the page said the application was received.`;
      const application = repo.createApplication({ postingId: item.id, company: item.company || 'Unknown company', title: item.title, jobUrl: item.applyUrl || item.jobUrl,
        note, resumeId: item.resumeId, followUpDays: repo.getSettings().tracking.followUpDays, source: 'auto' });
      return { status: 'recorded', confirmed: !application.toCheckAt, created, application: brief(application), posting: { id: item.id } };
    }
  }

  // The posting Dayjob holds for a page of the Dayjob browser, when that page is the job's own (its link, or the
  // id a job board's link carries). 自动收录 asks it for a page that says an application went through.
  function postingAt(url) {
    const posting = repo.findPostingByUrl(String(url || ''));
    return posting ? { id: posting.id, title: posting.title, company: posting.company || '' } : null;
  }

  const requests = taskRegistry();
  const server = http.createServer((request, response) => {
    if (shutdown.signal.aborted) { response.writeHead(503).end(); return; }
    requests.follow('http', handle(request, response));
  });
  async function handle(request, response) {
    try {
      validateRequest(request, response);
      const url = new URL(request.url, `http://${request.headers.host}`);
      const pathname = decodeURIComponent(url.pathname);
      const method = request.method;
      if (method === 'OPTIONS') {
        response.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type, X-Dayjob-Token, X-Dayjob-Client' });
        return response.end();
      }
      if (!pathname.startsWith('/api/')) return serveStatic(request, response, pathname);
      // The in-app assistant answers for itself: its replies are streamed, and Claude Code reaches its tools here.
      if (pathname.startsWith('/api/assistant')) return await assistant.http({ request, response, pathname, method, authorize: () => requireToken(request) });
      // A resume's own file, to look at or save. Always a download, under the type Dayjob read it as (never the
      // type the upload claimed), so it cannot open as a page of Dayjob.
      const resumeFile = method === 'GET' && pathname.match(/^\/api\/resumes\/([^/]+)\/file$/);
      if (resumeFile) {
        const file = need(repo.getResumeFile(resumeFile[1]), 'Resume file');
        response.writeHead(200, { 'Content-Type': resumeFileType(file.name, file.mime)?.mime || 'application/octet-stream', 'Content-Length': file.data.length,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        return response.end(file.data);
      }
      // A cover letter's file, the same way.
      const letterFile = method === 'GET' && pathname.match(/^\/api\/cover-letters\/([^/]+)\/file$/);
      if (letterFile) {
        const where = need(letters.filePath(letterFile[1]), 'Cover letter file');
        const data = fs.readFileSync(where);
        response.writeHead(200, { 'Content-Type': where.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'text/plain; charset=utf-8', 'Content-Length': data.length,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(where))}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        return response.end(data);
      }
      // A transcript's file, the same way.
      const transcriptFile = method === 'GET' && pathname.match(/^\/api\/transcripts\/([^/]+)\/file$/);
      if (transcriptFile) {
        const file = need(transcripts.file(transcriptFile[1]), 'Transcript file');
        response.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': file.data.length,
          'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
        return response.end(file.data);
      }
      if (method === 'GET' && pathname.startsWith('/api/skills')) {
        const reader = new AbortController();
        const stop = () => reader.abort();
        response.once('close', stop);
        try {
          const value = await get(pathname, url, AbortSignal.any([reader.signal, shutdown.signal]));
          if (!response.destroyed) respond(response, 200, value);
          return;
        } finally { response.removeListener('close', stop); }
      }
      if (method === 'GET') return respond(response, 200, await get(pathname, url));
      if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new HttpError(405, 'Method not allowed.');
      requireToken(request);
      const result = await mutate(request, pathname, method, request.headers['x-dayjob-client'] === 'mcp' ? 'mcp' : 'user');
      if (/^\/api\/(resumes|transcripts)(\/|$)/.test(pathname)) {
        protection.facts.changed('attachments');
        await options.onFiles?.();
      }
      const [code, value] = Array.isArray(result) ? result : [200, result];
      return respond(response, code, value);
    } catch (error) {
      if (response.headersSent) { response.destroy(); return; }
      if (!(error instanceof HttpError) && !(error instanceof URIError)) console.error('[Dayjob]', error);
      respond(response, error instanceof URIError ? 400 : error.status || 500,
        { error: error instanceof URIError ? 'Malformed URL.' : error.status ? error.message : 'An unexpected server error occurred.', ...(error.status && error.extra ? error.extra : {}) });
    }
  }
  server.requestTimeout = 5 * 60 * 1000;
  server.headersTimeout = 15000;
  let listening = false, closing;
  async function close() {
    shutdown.abort();
    const localModels = protection.close();
    signIn.stopWatch();
    schedules.close();
    const reading = skillReader.close();
    const scoring = scorer.close?.();
    // A search still going is stopped, as "click again to stop" does: what it found stays, and the Python that
    // JobSpy runs in ends now instead of minutes later (it would keep an update from replacing Dayjob's files).
    scheduler.cancel();
    scheduler.cancelTracking();
    const conversations = assistant.close();
    // A request still running (a fetch or a scoring call can take minutes) or stuck halfway would hold the close
    // forever, since Node stops its request timeouts once the server closes. After a second every connection is dropped.
    if (listening) {
      await new Promise(resolve => {
        const drop = setTimeout(() => server.closeAllConnections(), 1000);
        server.close(() => { clearTimeout(drop); resolve(); });
        server.closeIdleConnections();
      });
    }
    listening = false;
    // Do not close SQLite underneath a late callback. The desktop owns
    // the overall deadline, including an unresponsive external process.
    await Promise.allSettled([requests.drain(), conversations, updates.wait(), resuming, scheduler.wait(), schedules.waitForIdle(), reading, scoring, scoringBatch,
      recommending, readingProfile, ...rematches]);
    await localModels;
    db.close();
  }
  return {
    server, db, repo, protection, scheduler, schedules, scorer, assistant, cliUpdates, filename, trackApplied, postingAt, letters, transcripts, skillReader,
    // Which JobSpy is in use and whether it starts: { command, builtIn, available, version }. refresh starts it to see.
    jobspy: (refresh = false) => jobspyStatus(refresh),
    // Claude Code 登录过期, for the desktop app's 去终端登录: what to run (plan), then waiting for the sign-in (watch).
    claudeSignIn: { plan: () => claudeAuth.loginPlan(), watch: () => signIn.watch(), view: () => signIn.view(), state: signIn },
    async listen(port = Number(process.env.DAYJOB_PORT || DEFAULT_PORT)) {
      await listenLoopback(server, port);
      listening = true;
      if (options.browser) protection.start();
      // 定时: the schedules that are due run from now on; the status check owed today a little after the start.
      if (options.startScheduler !== false) schedules.start({ ...options.scheduleTimes, recovery: options.recovery });
      return `http://127.0.0.1:${server.address().port}`;
    },
    close() { return closing ??= close(); },
  };
}

export async function start(options) {
  const app = await createApp(options);
  const url = await app.listen(options?.port);
  return { ...app, url };
}
