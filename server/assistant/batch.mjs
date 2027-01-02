import { BATCH_LIMITS, batchAccess } from '../jobs/schedule-rules.mjs';
import { batchCandidates, companyKey, failureSite, siteOf } from '../jobs/batch-pick.mjs';
import { scrub } from './feedback.mjs';
import { runStatus } from './run-status.mjs';

// 定时投递 (apply_batch): a schedule's run that applies to postings Dayjob picks with no model (batch-pick.mjs),
// each one an ordinary application of the list (index.mjs startApplication: its own conversation and tab, the
// queue, the feedback file, the token bill), sent without asking: the schedule is the user's consent, which Dayjob
// gives those applications alone (run.batch), never a request, a tool's input or the model.
//
// How a run goes:
// - Only one batch at a time; a second one that falls due waits for the first (B10).
// - It feeds the list as places come free: never more of its own unfinished there than 同时申请, so an application
//   the user starts meanwhile goes next (index.mjs pump runs it before the batch feeds its next).
// - Before a posting whose site can say whether it is still open (and that was not found open in the last three
//   days) is started, its site is asked, with no model; a closed one is put down and costs no step.
// - At most three counted attempts per target. Technical failures and
//   expired jobs release their attempt. Parked jobs release their lane.
// - A parked job can resume with its original conversation and try, even
//   after the batch ends. It is never selected as a fresh application.
//
// applications (index.mjs): start(postingId, batch) -> conversation id; info(id) -> { state, outcome, reason, steps,
// cost, did } or null (gone, or taken over by the user with 恢复); stop(id); parallel(); busy() -> posting ids under way; onEnded(listener) for pauses and terminal results;
// rest(ids, { endGroup }) (the tabs of the ones that were not sent and recorded are put to sleep in the run's group;
// endGroup: the run is over); room() -> { max, open, free } of the Dayjob browser, or null when there is none.
// checkOne(posting) -> true | false | null (tracker.mjs). notify({ kind, title, body, refId }). say(key, params).
// keepAwake() -> a function that lets go (Electron's powerSaveBlocker in the desktop app).
export const SENT = ['submitted', 'unconfirmed'];
// What a try did beyond filling in, as its row keeps it (the column did): a closed set of words, each read by Dayjob
// from a tool's own result, never from the model's words. account: an account was made; reset: a sign-in was reset
// (the new password was set); code: a mailed code was put in; link: a mailed link was followed; opened: an address
// was opened on a site the application had not been on (full access only).
export const DID = ['account', 'reset', 'code', 'link', 'opened'];
// tool name, its result (tools.mjs) -> the word it earns, or ''.
export function didOf(name, result) {
  const status = result?.status;
  if (name === 'browser_sign_up') return status === 'set' || status === 'google' ? 'account' : '';
  if (name === 'browser_reset_sign_in') return status === 'set' ? 'reset' : '';
  if (name === 'browser_mail_code') return status === 'filled' ? 'code' : '';
  if (name === 'browser_mail_link') return status === 'opened' ? 'link' : '';
  if (name === 'browser_open') return result?.newSite === true ? 'opened' : '';
  return '';
}
// A try's reason as its row keeps it: no address, no long number (scrub), no file name, and nothing after a word for a
// password or a code. The row never holds what was typed into a field.
const SECRET_AFTER = /\b(password|passcode|passwd|pwd|pin|code|otp)\b(\s*(is|was|:|=|：)\s*|\s+)\S+/gi;
const FILE_NAME = /[^\s"'“”‘’()\[\]/\\]+\.(pdf|docx?|rtf|odt|txt|pages|png|jpe?g|heic)\b/gi;
export const cleanReason = text => scrub(String(text || '').replace(SECRET_AFTER, '$1 [removed]').replace(/(密码|验证码)\s*[:：是为]?\s*\S+/g, '$1 [removed]')
  .replace(FILE_NAME, '[file]'), 200);

export function createBatches({ db, repo, applications, checkOne = async () => null, keepAwake = () => () => {}, notify = () => {}, say = () => ({}), now = () => new Date(), log = console.warn, limits = BATCH_LIMITS }) {
  const q = sql => db.prepare(sql);
  const iso = () => now().toISOString();
  let line = Promise.resolve();
  let active = null;

  const startOfDay = () => { const day = new Date(now()); day.setHours(0, 0, 0, 0); return day.toISOString(); };
  // Sent today by every apply schedule together (local day).
  const sentToday = () => q("SELECT COUNT(*) AS n FROM batch_tries WHERE ended_at >= ? AND outcome IN ('submitted','unconfirmed')").get(startOfDay()).n;
  const dailyLimit = () => applications.sentPerDay?.() ?? limits.sentPerDay;
  // A working or queued send reserves one daily slot until its outcome is
  // recorded. A parked one holds none, even while waiting for the next day.
  const pending = () => q('SELECT COUNT(*) AS n FROM batch_tries WHERE outcome IS NULL AND parked IS NULL').get().n;
  const hasDailyRoom = () => sentToday() + pending() < dailyLimit();
  const rest = (ids, options) => {
    try { applications.rest(ids, options); } catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); }
  };

  // A pause and its continuation always update the original row. A real
  // submission (including a fresh unconfirmed one) is counted just once.
  function record(id, item, info) {
    const parked = info?.state === 'parked' ? info.parked : null;
    const closed = applications.preflight && !info?.steps && info?.outcome === 'gone';
    const outcome = parked ? null : closed ? 'closed' : info?.outcome || 'stopped';
    const technical = (info?.technical || info?.silent) && ['failed','error','unclear'].includes(outcome);
    const free = technical || ['closed','gone','skipped','window'].includes(outcome);
    const cost = typeof info?.cost === 'number' ? info.cost : null;
    const did = DID.filter(word => info?.did?.includes(word));
    if (technical) did.push('technical');
    q('UPDATE batch_tries SET parked=?, ready=0, outcome=?, reason=?, steps=?, cost=?, ended_at=?, did=? WHERE id=?')
      .run(parked ? JSON.stringify(parked) : null, outcome, cleanReason(info?.reason), info?.steps || 0, cost,
        parked ? null : iso(), did.join(','), item.tryId);
    if (!parked && outcome !== 'submitted') rest([id]);
    if (outcome === 'unconfirmed') toCheck(item.postingId);
    return { outcome, parked, free, cost, did };
  }

  const detached = new Map();
  // Unlike the batch, this listener outlives an individual schedule run. A
  // resumed application may finish or be stopped hours after its batch closed.
  applications.onEnded(id => {
    if (active?.mine.has(id)) active.settle();
    else {
      const detachedTry = detached.get(id);
      const info = applications.info(id);
      if (detachedTry || info?.state === 'done') {
        const row = detachedTry || q('SELECT * FROM batch_tries WHERE conversation_id=? AND outcome IS NULL').get(id);
        if (row && (!info || ['done', 'parked'].includes(info.state))) {
          detached.delete(id);
          const end = record(id, { tryId: row.id, postingId: row.posting_id }, info);
          updateHistory(row, end);
        }
      }
    }
    active?.nudge();
    drainParked();
  });

  // Keep the matching historic summary current, never replacing the latest
  // result of an unrelated batch. Per-application billing is cumulative.
  function updateHistory(row, end) {
    if (row.run_id == null) return;
    const stored = q('SELECT result FROM schedule_runs WHERE id=? AND schedule_id=?').get(row.run_id, row.schedule_id);
    if (!stored?.result) return;
    const result = JSON.parse(stored.result);
    if (result.cost != null) result.cost = end.cost == null ? null : Math.round((result.cost + end.cost - (row.cost || 0)) * 100) / 100;
    if (end.outcome) {
      if (row.parked) result.parked = Math.max(0, (result.parked || 0) - 1);
      if (end.free && row.parked) result.tried = Math.max(0, (result.tried || 0) - 1);
      const key = outcomeCount(end.outcome);
      if (key) result[key] = (result[key] || 0) + 1;
    }
    q('UPDATE schedule_runs SET result=? WHERE id=?').run(JSON.stringify(result), row.run_id);
    const recent = q('SELECT last_result FROM schedules WHERE id=?').get(row.schedule_id);
    const last = JSON.parse(recent?.last_result || 'null');
    if (last?.runId === row.run_id) q('UPDATE schedules SET last_result=? WHERE id=?').run(JSON.stringify({ ...last, ...result }), row.schedule_id);
  }
  function outcomeCount(outcome) {
    switch (outcome) {
      case 'submitted': return 'sent';
      case 'unconfirmed': return 'unconfirmed';
      case 'closed': case 'gone': return 'closed';
      case 'window': case 'needs-user': return 'needsUser';
      case 'skipped': return null;
      default: return 'failed';
    }
  }

  // A page that cleared by itself can still finish an otherwise empty batch
  // within its remaining target and hours. A full batch leaves it ready for
  // the next run of this rule. User action has only the global daily limit
  // and the job's own saved allowance, never the old count or company cap.
  function spareCapacity(row) {
    const past = q(`SELECT r.result, r.started_at, s.options FROM schedule_runs r JOIN schedules s ON s.id=r.schedule_id
      WHERE r.id=? AND s.id=? AND s.enabled=1`).get(row.run_id, row.schedule_id);
    if (!past?.result || +now() >= Date.parse(past.started_at) + limits.runHours * 3600e3) return false;
    const { ended, sent, unconfirmed, cost } = JSON.parse(past.result);
    const { count, budget } = JSON.parse(past.options);
    const working = [...detached.values()].filter(item => item.run_id === row.run_id);
    return ended === 'none' && sent + unconfirmed + working.length < count && cost < budget;
  }

  // ready: 0 waiting for input, 1 page cleared, 2 user completed the step.
  // Database selection and claiming are synchronous through applications.resume.
  function continueParked(id, { userAction }) {
    const changed = q(`UPDATE batch_tries SET ready=MAX(ready,?) WHERE conversation_id=? AND parked IS NOT NULL AND outcome IS NULL`)
      .run(userAction ? 2 : 1, id);
    if (!changed.changes) return false;
    drainParked();
    return applications.info(id)?.state !== 'parked';
  }
  let draining = false;
  function drainParked() {
    if (draining || !applications.resume) return;
    draining = true;
    try {
      const waiting = q(`SELECT * FROM batch_tries WHERE ready>0 AND parked IS NOT NULL AND outcome IS NULL ORDER BY ready DESC, id`).all();
      for (const row of waiting) {
        if (!hasDailyRoom()) break;
        const id = row.conversation_id;
        const info = applications.info(id);
        if (info?.state !== 'parked') continue;
        const own = active?.mine.has(id);
        const user = row.ready === 2;
        const join = !user && active?.scheduleId === row.schedule_id;
        const posting = repo.getPosting(row.posting_id);
        const target = { company: posting?.company, id: row.posting_id, job_url: posting?.jobUrl, apply_url: posting?.applyUrl };
        if (!user && !(join ? active.admits(id, target) : spareCapacity(row))) continue;
        // resume can decline a dispatch already in progress, or finish the
        // attempt synchronously (e.g. a receipt arrived while it waited).
        if (!applications.resume(id) || applications.info(id)?.state === 'done') continue;
        q('UPDATE batch_tries SET parked=NULL, ready=0 WHERE id=? AND outcome IS NULL').run(row.id);
        if (own || join) active.rejoin(row, target, info);
        else detached.set(id, row);
        active?.nudge();
      }
    } finally { draining = false; }
  }
  // A run of a schedule. -> its result, for the schedule's row: counts and the cost.
  function run({ schedule, runId = null, signal = null }) {
    const go = line.then(() => runOne({ schedule, runId, signal }));
    line = go.catch(() => {});
    return go;
  }

  async function runOne({ schedule, runId, signal }) {
    const options = schedule.options;
    const started = now().getTime();
    const deadline = started + limits.runHours * 3600e3;
    const cap = options.count * 3;
    const tally = { sent: 0, unconfirmed: 0, parked: 0, needsUser: 0, failed: 0, closed: 0, tried: 0, cost: 0, resets: 0 };
    const mine = new Map();
    const perCompany = new Map();
    const obstacles = new Map();
    const broken = new Set();
    const seen = new Set();
    let silent = [], recovery = null, browserFailed = false;
    let wake = null, why = '';
    const nudge = () => { const fn = wake; wake = null; fn?.(); };
    signal?.addEventListener('abort', nudge, { once: true });
    active = { scheduleId: schedule.id, mine, nudge, settle, admits, rejoin };
    let letGo = () => {};
    try { letGo = keepAwake() || (() => {}); } catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); }
    const unfinished = () => [...mine.keys()].filter(id => !mine.get(id).settled);
    const sentSoFar = () => tally.sent + tally.unconfirmed;
    const began = now();
    const two = value => String(value).padStart(2, '0');
    const group = { id: `run-${schedule.id}-${runId ?? began.getTime()}`, name: `${String(schedule.name || '').slice(0, 80)} · ${two(began.getMonth() + 1)}-${two(began.getDate())} ${two(began.getHours())}:${two(began.getMinutes())}`,
      scheduleId: String(schedule.id), runId: String(runId ?? ''), startedAt: began.getTime() };
    const taken = company => perCompany.get(company) || 0;

    function admits(id, posting) {
      if (schedule.enabled === false || stopReason(true) || sentSoFar() + unfinished().length >= options.count) return false;
      return mine.has(id) || taken(companyKey(posting)) < options.perCompany;
    }
    function rejoin(row, posting, info) {
      const id = row.conversation_id;
      const item = mine.get(id);
      if (item) {
        if (item.parked) tally.parked--;
        item.parked = false;
        item.settled = false;
      } else {
        // This attempt now belongs to the new run's target. Remove just the
        // old waiting count, without crediting either the send or cost twice.
        if (row.run_id != null) {
          q(`UPDATE schedule_runs SET result=json_set(result,'$.parked',
              MAX(0,COALESCE(json_extract(result,'$.parked'),0)-1))
            WHERE id=? AND schedule_id=? AND result IS NOT NULL`).run(row.run_id, row.schedule_id);
        }
        // This is the same attempt, charged for its additional work only.
        const company = companyKey(posting);
        mine.set(id, { tryId: row.id, company, postingId: row.posting_id, site: failureSite(posting),
          carried: true, spent: info.priced ?? row.cost ?? 0 });
        perCompany.set(company, taken(company) + 1);
      }
    }

    function settle() {
      for (const [id, item] of mine) {
        if (item.settled && !item.parked) continue;
        const info = applications.info(id);
        // Shutdown clears in-memory conversations before the scheduler
        // drains. Do not overwrite a saved waiting job with "stopped".
        if (!info && signal?.aborted && (item.parked || q(`SELECT 1 FROM assistant_runs
            WHERE id=? AND state IN ('queued','parked') AND batch_context IS NOT NULL`).get(id))) {
          item.settled = true;
          continue;
        }
        if (info && !['parked', 'done'].includes(info.state)) continue;
        if (item.parked && info?.state === 'parked') continue;
        if (item.parked) tally.parked--;
        item.settled = true;
        const { outcome, parked, free, cost, did } = record(id, item, info);
        item.parked = !!parked;
        if (free) {
          if (!item.carried) tally.tried--;
          perCompany.set(item.company, taken(item.company) - 1);
        }
        if (cost == null && info?.steps) tally.unpriced = true;
        const spent = info?.priced ?? cost ?? 0;
        tally.cost += Math.max(0, spent - (item.spent || 0));
        item.spent = spent;
        if (did.includes('reset') && !item.reset) { tally.resets++; item.reset = true; }
        if (parked) tally.parked++;
        else {
          const key = outcomeCount(outcome);
          if (key) tally[key]++;
        }
        const kind = parked?.kind || (outcome === 'needs-user' ? cleanReason(info.reason) : '');
        const previous = obstacles.get(item.company);
        if (!kind) obstacles.delete(item.company);
        else obstacles.set(item.company, { kind, count: previous?.kind === kind ? previous.count + 1 : 1 });
        if (SENT.includes(outcome) || !info?.silent) silent = [];
        else {
          silent.push(id);
          if (silent.length >= limits.silentTries) {
            recovery = silent;
            if (item.site) broken.add(item.site);
            silent = [];
          }
        }
      }
    }

    async function recover() {
      const ids = recovery;
      recovery = null;
      try { browserFailed = !await applications.recover?.(ids); }
      catch (error) { browserFailed = true; log(`[dayjob] browser recovery: ${error.message}`); }
    }

    function stopReason(resuming = false) {
      if (signal?.aborted) return 'stopped';
      if (browserFailed) return 'browser';
      if (sentSoFar() >= options.count) return 'count';
      if (!resuming && tally.tried >= cap) return 'tries';
      const spending = unfinished().reduce((sum, id) => {
        const info = applications.info(id);
        return sum + Math.max(0, (info?.priced ?? info?.cost ?? 0) - (mine.get(id).spent || 0));
      }, 0);
      if (tally.cost + spending >= options.budget) return 'budget';
      if (now().getTime() >= deadline) return 'hours';
      if (sentToday() >= dailyLimit()) return 'day';
      if (!resuming && roomToStart()) return 'room';
      return '';
    }

    async function next() {
      const busy = new Set(applications.busy());
      for (const posting of batchCandidates(db, { scope: options.scope, minScore: options.minScore, busy, runId })) {
        if (seen.has(posting.id)) continue;
        const company = companyKey(posting);
        if (taken(company) >= options.perCompany || obstacles.get(company)?.count >= limits.sitePause) continue;
        if (broken.has(failureSite(posting))) continue;
        if (repo.applicationStateForSource(posting.id)) continue;
        const full = repo.getPosting(posting.id);
        const open = await checkOne(full, { signal, preflight: Boolean(applications.preflight) });
        if (signal?.aborted || recovery || stopReason()) return null;
        if (repo.applicationStateForSource(posting.id)) continue;
        if (open === false) {
          tally.closed++;
          const at = iso();
          q(`INSERT INTO batch_tries (schedule_id, run_id, posting_id, site, outcome, reason, steps, started_at, ended_at) VALUES (?, ?, ?, ?, 'closed', ?, 0, ?, ?)`)
            .run(schedule.id, runId, posting.id, siteOf(posting), 'The site says the job is closed.', at, at);
          continue;
        }
        return { posting, company };
      }
      return null;
    }

    const canFeed = () => unfinished().length < applications.parallel() && sentSoFar() + unfinished().length < options.count && hasDailyRoom();
    try {
      for (;;) {
        settle();
        if (recovery && !signal?.aborted) await recover();
        drainParked();
        why = stopReason();
        // A remote browser's next capacity snapshot can lag its open.
        // Count launches against the initial free slots until the next wake.
        const room = browserRoom();
        let slots = room ? room.free + (room.reclaimable || 0) : Infinity;
        while (!why && slots > 0 && !recovery && canFeed()) {
          const pick = await next();
          // While checkOne was waiting, an already parked job may have
          // reclaimed a free slot. Recheck before launching anything else.
          why = stopReason();
          if (why || recovery || !canFeed()) break;
          if (!pick) { why = 'none'; break; }
          const { posting, company } = pick;
          seen.add(posting.id);
          let id;
          const access = batchAccess(options);
          try {
            id = applications.start(posting.id, { id: `${schedule.id}:${runId}`, scheduleId: schedule.id, signUp: options.signUp === true || access === 'full',
              access, group, perApplication: options.perApplication ?? limits.cost });
          } catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); continue; }
          const tryId = q('INSERT INTO batch_tries (schedule_id, run_id, posting_id, conversation_id, site, started_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(schedule.id, runId, posting.id, id, siteOf(posting), iso()).lastInsertRowid;
          mine.set(id, { tryId, postingId: posting.id, site: failureSite(posting), company });
          slots--;
          applications.bind?.(id, tryId, runId);
          perCompany.set(company, taken(company) + 1);
          tally.tried++;
          settle();
          why = stopReason();
        }
        if (recovery && !signal?.aborted) continue;
        // A prior rule's user-resumed job can temporarily hold the last
        // daily slot. Wait for the outcome before declaring the day full.
        if (!unfinished().length && (why || hasDailyRoom())) break;
        if (signal?.aborted) {
          for (const id of unfinished()) applications.stop(id);
          if (!unfinished().length) break;
        }
        await new Promise(resolve => {
          const timer = setTimeout(resolve, Math.max(1000, Math.min(60e3, deadline - now().getTime())));
          timer.unref?.();
          wake = () => { clearTimeout(timer); resolve(); };
        });
      }
      settle();
    } finally {
      signal?.removeEventListener('abort', nudge);
      active = null;
      try { letGo(); } catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); }
    }
    rest([], { endGroup: group.id });
    const cost = tally.unpriced ? null : Math.round(tally.cost * 100) / 100;
    const result = { state: signal?.aborted ? 'stopped' : 'done', ended: why || 'none', group: group.id, sent: tally.sent, unconfirmed: tally.unconfirmed, needsUser: tally.needsUser,
      parked: tally.parked, failed: tally.failed, closed: tally.closed, tried: tally.tried, resets: tally.resets, cost, ...(runId !== null ? { runId } : {}) };
    // A waiting application already has its own one-time notification.
    // Do not announce a human check before the silent grace period ends.
    if (!signal?.aborted && (tally.tried > tally.parked || tally.closed || tally.failed || sentSoFar())) {
      try { notify({ kind: 'scheduled-applying', ...say('batchDone', { ...result, name: schedule.name, sentPerDay: dailyLimit() }), refId: schedule.id }); }
      catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); }
    }
    return result;
  }

  function browserRoom() {
    try { return applications.room?.(); } catch { return null; }
  }
  function roomToStart() {
    const room = browserRoom();
    if (!room || room.free > 0 || room.reclaimable > 0) return null;
    return { open: room.open, max: room.max, free: room.free, needed: 1 };
  }
  // 待核实: the assistant said it sent the application and no confirmation was seen. It goes into the applications
  // list all the same, marked to be checked (已核实 takes the mark away, 没投出 removes it and lets a batch try the
  // posting again); its follow-up reminder waits for 已核实.
  function toCheck(postingId) {
    try {
      const posting = repo.getPosting(postingId);
      if (!posting || repo.applicationForPosting(posting.id)) return;
      const chinese = repo.getSettings().language === 'zh';
      repo.createApplication({ postingId: posting.id, company: posting.company || 'Unknown company', title: posting.title, jobUrl: posting.applyUrl || posting.jobUrl,
        note: chinese ? '待核实：定时投递的助手说已经投出，但 Dayjob 没看到网站的确认。请到网站上看一下，再选“已核实”或“没投出”。'
          : 'To check: the assistant of a scheduled applying said it sent this, but Dayjob saw no confirmation from the site. Look on the site, then choose Confirmed or Not sent.',
        resumeId: posting.resumeId, followUpDays: repo.getSettings().tracking.followUpDays, source: 'auto', toCheck: true });
    } catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); }
  }
  // The tries of a schedule's runs, newest first, with the posting each was for (the 定时 page's list).
  function tries(scheduleId, { runId = null, limit = 200 } = {}) {
    const rows = q(`SELECT t.*, p.title, p.company, a.id AS application_id, a.status AS application_status, a.to_check_at FROM batch_tries t LEFT JOIN postings p ON p.id = t.posting_id
      LEFT JOIN applications a ON a.posting_id = t.posting_id AND (t.outcome IS NOT 'unconfirmed' OR t.again_at IS NULL)
      WHERE t.schedule_id = ? ${runId !== null ? 'AND t.run_id = ?' : ''} ORDER BY t.id DESC LIMIT ?`).all(...[scheduleId, ...(runId !== null ? [runId] : []), limit]);
    return rows.map(row => {
      const current = !row.outcome && row.conversation_id ? applications.info(row.conversation_id) : null;
      const parked = row.parked ? current?.parked ?? JSON.parse(row.parked) : null;
      const state = parked ? 'parked' : row.outcome ? 'done' : current?.state || 'working';
      return { id: row.id, runId: row.run_id, postingId: row.posting_id, conversationId: row.conversation_id, job: [row.company, row.title].filter(Boolean).join(' · '),
        state, parked: parked && row.ready === 2 ? { ...parked, ready: true } : parked,
        status: row.outcome === 'closed' ? 'gone' : parked ? 'parked' : runStatus({ state, outcome: row.outcome }, { applicationStatus: row.application_status, again: !!row.again_at }),
        site: row.site, outcome: row.outcome, reason: parked && current ? current.reason : row.reason, steps: current?.steps ?? row.steps, cost: current ? current.cost : row.cost,
        startedAt: row.started_at, endedAt: row.ended_at, again: Boolean(row.again_at),
        did: String(row.did || '').split(',').filter(word => DID.includes(word)),
        application: row.application_id ? { id: row.application_id, status: row.application_status, toCheck: Boolean(row.to_check_at) } : null };
    });
  }
  // The user lets a batch try that posting again (the button on a run's list).
  function again(tryId) {
    const row = q('SELECT posting_id FROM batch_tries WHERE id = ? AND outcome IS NOT NULL').get(tryId);
    if (!row) return false;
    againPosting(row.posting_id);
    return true;
  }
  // The same by posting (没投出 on an application 待核实).
  function againPosting(postingId) {
    q('UPDATE batch_tries SET again_at = ? WHERE posting_id = ? AND again_at IS NULL AND outcome IS NOT NULL').run(iso(), postingId);
  }
  // A restored queued application retains its schedule authority. A
  // parked one retains its bookmark, even across an unclean shutdown.
  q(`UPDATE batch_tries SET parked=NULL, ready=0 WHERE outcome IS NULL AND parked IS NOT NULL
      AND EXISTS (SELECT 1 FROM assistant_runs WHERE id=conversation_id AND state='queued' AND batch_context IS NOT NULL)`).run();
  q(`UPDATE batch_tries SET parked=(SELECT parked FROM assistant_runs WHERE id=conversation_id)
      WHERE outcome IS NULL AND parked IS NULL AND EXISTS
      (SELECT 1 FROM assistant_runs WHERE id=conversation_id AND state='parked' AND parked IS NOT NULL)`).run();
  q(`UPDATE batch_tries SET outcome='stopped', ended_at=started_at
      WHERE outcome IS NULL AND parked IS NULL AND NOT EXISTS
      (SELECT 1 FROM assistant_runs WHERE id=conversation_id AND state='queued' AND batch_context IS NOT NULL)`).run();

  return { run, tries, continueParked, drainParked, again, againPosting, sentToday, roomToStart, get active() { return active ? { scheduleId: active.scheduleId, applications: [...active.mine.keys()] } : null; } };
}
