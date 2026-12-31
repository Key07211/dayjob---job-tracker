import { BATCH_LIMITS, batchAccess } from '../jobs/schedule-rules.mjs';
import { batchCandidates, companyKey, siteOf } from '../jobs/batch-pick.mjs';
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
// - It ends when `count` were sent (submitted and unconfirmed both count), when the tries reach count + half, when
//   nothing is left to pick, when the run's hours or budget are used up, or when it is stopped. Applications at work
//   then finish under their own limits (60 steps, 25 minutes, 2 dollars); a stop stops them.
// - A site that ended twice in a run as "needs you" gets no more tries in that run (its postings stay pickable).
// - All apply schedules together send at most BATCH_LIMITS.sentPerDay in a local day.
// - Each try is a row in batch_tries; the user is told once, when the run ends.
//
// applications (index.mjs): start(postingId, batch) -> conversation id; info(id) -> { state, outcome, reason, steps,
// cost, did } or null (gone, or taken over by the user with 恢复); stop(id); parallel(); busy() -> posting ids under way; onEnded(listener) -> unsubscribe;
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
  const sentToday = () => q(`SELECT COUNT(*) AS n FROM batch_tries WHERE ended_at >= ? AND outcome IN ('submitted', 'unconfirmed')`).get(startOfDay()).n;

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
    const cap = options.count + Math.ceil(options.count / 2);
    const tally = { sent: 0, unconfirmed: 0, needsUser: 0, failed: 0, closed: 0, tried: 0, cost: 0, resets: 0 };
    const mine = new Map();   // conversation id -> { tryId, postingId, site }
    const perCompany = new Map();
    const siteNeeds = new Map();
    const pausedSites = new Set();
    const seen = new Set();
    let why = '';
    let wake = null;
    const nudge = () => { const fn = wake; wake = null; fn?.(); };
    // Put down the moment it ends, before the list could let it go (index.mjs dismisses old ones to make room).
    const unsubscribe = applications.onEnded(id => { if (mine.has(id)) { settle(); nudge(); } });
    const onAbort = () => nudge();
    signal?.addEventListener('abort', onAbort, { once: true });
    active = { scheduleId: schedule.id, mine, tally };
    // Windows is asked not to suspend Dayjob while the run goes on, and let go of that however it ends.
    let letGo = () => {};
    try { letGo = keepAwake() || (() => {}); } catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); }
    const unfinished = () => [...mine.keys()].filter(id => { const info = applications.info(id); return info && info.state !== 'done'; });
    const sentSoFar = () => tally.sent + tally.unconfirmed;
    // 标签页分组 (T2): the run's group of tabs in the Dayjob browser, named for the schedule and when the run began.
    const began = now();
    const two = value => String(value).padStart(2, '0');
    const group = { id: `run-${schedule.id}-${runId ?? began.getTime()}`, name: `${String(schedule.name || '').slice(0, 80)} · ${two(began.getMonth() + 1)}-${two(began.getDate())} ${two(began.getHours())}:${two(began.getMinutes())}`,
      scheduleId: String(schedule.id), runId: String(runId ?? ''), startedAt: began.getTime() };
    const roomLeft = () => { try { const room = applications.room?.(); return room ? room.free : Infinity; } catch { return Infinity; } };

    // The tries that ended since last looked at: their rows, the counts, and the sites paused.
    function settle() {
      for (const [id, item] of mine) {
        if (item.settled) continue;
        const info = applications.info(id);
        if (info && info.state !== 'done') continue;
        item.settled = true;
        // The local preflight owns a conversation for explanation/undo, but
        // a closed link consumes neither the AI attempt nor company quota.
        const localClosure = applications.preflight && info?.outcome === 'gone' && !info.steps;
        const outcome = localClosure ? 'closed' : info?.outcome || 'stopped';
        if (localClosure) {
          tally.tried--;
          perCompany.set(item.company, (perCompany.get(item.company) || 1) - 1);
        }
        // 标签页分组: its tabs, unless it was sent and recorded (those are closed), sleep in the run's group at once,
        // 待核实 too: the next ones need the room, and the user finds them there.
        if (outcome !== 'submitted') { item.rested = true; try { applications.rest([id]); } catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); } }
        const cost = typeof info?.cost === 'number' ? info.cost : null;
        const did = DID.filter(word => (info?.did || []).includes(word));
        q('UPDATE batch_tries SET outcome = ?, reason = ?, steps = ?, cost = ?, ended_at = ?, did = ? WHERE id = ?')
          .run(outcome, cleanReason(info?.reason), info?.steps || 0, cost, iso(), did.join(','), item.tryId);
        if (cost == null && info?.steps) tally.unpriced = true;
        tally.cost += info?.priced ?? cost ?? 0;
        // 页面不应答: tries in a row that ended on a browser that did not answer.
        tally.silentRow = SENT.includes(outcome) || !info?.silent ? 0 : (tally.silentRow || 0) + 1;
        if (did.includes('reset')) tally.resets += 1;
        if (outcome === 'submitted') tally.sent += 1;
        else if (outcome === 'unconfirmed') { tally.unconfirmed += 1; toCheck(item.postingId); }
        // 工作已不在: the job was found gone on the way (its posting is closed now), as one found closed before it started.
        else if (outcome === 'gone' || outcome === 'closed') tally.closed += 1;
        // A window that could not be drawn is no fault of the site's: no pause for it.
        else if (outcome === 'window') tally.needsUser += 1;
        else if (outcome === 'needs-user') {
          tally.needsUser += 1;
          const count = (siteNeeds.get(item.site) || 0) + 1;
          siteNeeds.set(item.site, count);
          if (item.site && count >= limits.sitePause) pausedSites.add(item.site);
        } else tally.failed += 1;
      }
    }
    // Why no more applications may start, or ''.
    function stopReason() {
      if (signal?.aborted) return 'stopped';
      if ((tally.silentRow || 0) >= limits.silentTries) return 'browser';
      if (sentSoFar() >= options.count) return 'count';
      if (tally.tried >= cap) return 'tries';
      // What the ones still at work have spent so far counts too.
      const spending = unfinished().reduce((sum, id) => sum + (applications.info(id)?.priced ?? applications.info(id)?.cost ?? 0), 0);
      if (tally.cost + spending >= options.budget) return 'budget';
      if (now().getTime() >= deadline) return 'hours';
      if (sentToday() >= limits.sentPerDay) return 'day';
      // 标签页分组: no room in the Dayjob browser for one more application's tabs (after the ends that hold anyway).
      if (roomLeft() < limits.roomPerTry) return 'room';
      return '';
    }
    // The next posting to start, or null when none is left. A closed one found on the way is put down.
    async function next() {
      const busy = new Set(applications.busy());
      for (const posting of batchCandidates(db, { scope: options.scope, minScore: options.minScore, busy })) {
        if (seen.has(posting.id)) continue;
        const company = companyKey(posting);
        if ((perCompany.get(company) || 0) >= options.perCompany) continue;
        const site = siteOf(posting);
        if (pausedSites.has(site)) continue;
        seen.add(posting.id);
        const full = repo.getPosting(posting.id);
        const open = await checkOne(full, { signal, preflight: Boolean(applications.preflight) });
        if (signal?.aborted) return null;
        if (open === false) {
          tally.closed += 1;
          const at = iso();
          q(`INSERT INTO batch_tries (schedule_id, run_id, posting_id, site, outcome, reason, steps, started_at, ended_at) VALUES (?, ?, ?, ?, 'closed', ?, 0, ?, ?)`)
            .run(schedule.id, runId, posting.id, site, 'The site says the job is closed.', at, at);
          continue;
        }
        return { posting, company, site };
      }
      return null;
    }

    try {
      for (;;) {
        settle();
        why = stopReason();
        // Feed the list while there is room for one more of its own, and one more could still be needed.
        let fed = false;
        while (!why && unfinished().length < applications.parallel() && sentSoFar() + unfinished().length < options.count
          && sentToday() + unfinished().length < limits.sentPerDay && tally.tried < cap) {
          const pick = await next();
          if (signal?.aborted) { why = 'stopped'; break; }
          if (!pick) { why = unfinished().length ? '' : 'none'; break; }
          let id;
          // access: from the schedule's options alone (a kept one without it is limited); full includes creating accounts.
          const access = batchAccess(options);
          try { id = applications.start(pick.posting.id, { id: `${schedule.id}:${runId}`, scheduleId: schedule.id, signUp: options.signUp === true || access === 'full', access, group }); }
          catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); continue; }
          const tryId = q('INSERT INTO batch_tries (schedule_id, run_id, posting_id, conversation_id, site, started_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(schedule.id, runId, pick.posting.id, id, pick.site, iso()).lastInsertRowid;
          mine.set(id, { tryId, postingId: pick.posting.id, site: pick.site, company: pick.company });
          perCompany.set(pick.company, (perCompany.get(pick.company) || 0) + 1);
          tally.tried += 1;
          fed = true;
          why = stopReason();
        }
        if (!unfinished().length && (why || !fed)) {
          if (!why) why = 'none';
          break;
        }
        if (signal?.aborted) for (const id of unfinished()) applications.stop(id);
        // Wait for one of its own to end, the stop, or the run's hours.
        await new Promise(resolve => {
          wake = resolve;
          const timer = setTimeout(resolve, Math.max(1000, Math.min(60e3, deadline - now().getTime())));
          timer.unref?.();
        });
      }
      settle();
    } finally {
      unsubscribe();
      signal?.removeEventListener('abort', onAbort);
      active = null;
      try { letGo(); } catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); }
    }
    // The tabs of the ones not sent and recorded stay for the user, asleep in the run's group (those that ended in the
    // run already are); the group's days start (it goes by itself after them). One the user took over (info: null)
    // is theirs, and its tabs stay awake.
    const left = [...mine.keys()].filter(id => { const info = applications.info(id); return info && !mine.get(id).rested && info.outcome !== 'submitted'; });
    try { applications.rest(left, { endGroup: group.id }); } catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); }
    const cost = tally.unpriced ? null : Math.round(tally.cost * 100) / 100;
    const result = { state: signal?.aborted ? 'stopped' : 'done', ended: why || 'none', group: group.id, sent: tally.sent, unconfirmed: tally.unconfirmed, needsUser: tally.needsUser,
      failed: tally.failed, closed: tally.closed, tried: tally.tried, resets: tally.resets, cost, ...(runId !== null ? { runId } : {}) };
    // One notification for the whole run, with its numbers.
    if (!signal?.aborted && (tally.tried || tally.closed)) {
      try { notify({ kind: 'scheduled-applying', ...say('batchDone', { ...result, name: schedule.name }), refId: schedule.id }); }
      catch (error) { log(`[dayjob] scheduled applying: ${error.message}`); }
    }
    return result;
  }

  // 标签页分组 (T7): null when a run may start (room for roomPerTry tabs for each of 同时申请's places, or no Dayjob
  // browser to ask), else { open, max, free, needed }.
  function roomToStart() {
    let room = null;
    try { room = applications.room?.() || null; } catch { room = null; }
    if (!room) return null;
    const needed = limits.roomPerTry * Math.max(1, Number(applications.parallel()) || 1);
    return room.free >= needed ? null : { open: room.open, max: room.max, free: room.free, needed };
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
    const rows = q(`SELECT t.*, p.title, p.company, a.id AS application_id, a.to_check_at FROM batch_tries t LEFT JOIN postings p ON p.id = t.posting_id
      LEFT JOIN applications a ON a.posting_id = t.posting_id
      WHERE t.schedule_id = ? ${runId !== null ? 'AND t.run_id = ?' : ''} ORDER BY t.id DESC LIMIT ?`).all(...[scheduleId, ...(runId !== null ? [runId] : []), limit]);
    return rows.map(row => ({ id: row.id, runId: row.run_id, postingId: row.posting_id, conversationId: row.conversation_id, job: [row.company, row.title].filter(Boolean).join(' · '),
      // status (run-status.mjs): one found closed before it started is gone too.
      status: row.outcome === 'closed' ? 'gone' : row.outcome ? runStatus({ state: 'done', outcome: row.outcome }) : 'working',
      site: row.site, outcome: row.outcome, reason: row.reason, steps: row.steps, cost: row.cost, startedAt: row.started_at, endedAt: row.ended_at, again: Boolean(row.again_at),
      did: String(row.did || '').split(',').filter(word => DID.includes(word)),
      // The application its posting has now, if any (toCheck: 待核实).
      application: row.application_id ? { id: row.application_id, toCheck: Boolean(row.to_check_at) } : null }));
  }
  // The user lets a batch try that posting again (the button on a run's list).
  function again(tryId) {
    const row = q('SELECT posting_id FROM batch_tries WHERE id = ?').get(tryId);
    if (!row) return false;
    againPosting(row.posting_id);
    return true;
  }
  // The same by posting (没投出 on an application 待核实).
  function againPosting(postingId) {
    q('UPDATE batch_tries SET again_at = ? WHERE posting_id = ? AND again_at IS NULL').run(iso(), postingId);
  }
  // A try that never ended (Dayjob was closed during it) is put down as stopped.
  q("UPDATE batch_tries SET outcome = 'stopped', ended_at = started_at WHERE outcome IS NULL").run();

  // A site incident may arrive after a zero-step row was settled. Correct
  // that specific receipt without charging a second attempt or retrying it.
  function reviewClosure(id, reason) {
    const item = active?.mine.get(id);
    if (!item?.settled) return;
    const updated = q("UPDATE batch_tries SET outcome='needs-user', reason=? WHERE id=? AND outcome='closed' AND steps=0")
      .run(cleanReason(reason), item.tryId);
    if (updated.changes) {
      active.tally.closed--;
      active.tally.needsUser++;
    }
  }
  return { run, tries, again, againPosting, sentToday, reviewClosure, roomToStart, get active() { return active ? { scheduleId: active.scheduleId, applications: [...active.mine.keys()] } : null; } };
}
