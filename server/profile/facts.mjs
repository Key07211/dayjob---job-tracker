import { randomUUID } from 'node:crypto';
import { transaction } from '../jobs/db.mjs';
import { readPolicy } from '../review/settings.mjs';
import { HttpError } from '../http.mjs';
import { qualification, blankFacts, describeFacts, eligibilitySchema, suggest, topic, sensitive } from './extract.mjs';

const conflict = () => {
  throw new HttpError(409, 'Application details changed. Review the latest version.');
};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const legal = ['workAuthorized', 'needsSponsorship'];
const critical = ['salary', 'startDate', 'yearsExperience', 'willingToRelocate', 'experience', 'education', 'coverLetter'];
const pending = row => !['confirmed', 'support', 'superseded'].includes(row.status);
const activeAnswer = row => row.status === 'confirmed' || row.status === 'updated';
const safeId = id => typeof id === 'string' && /^[a-z0-9_-]{5,96}$/i.test(id);
const applicable = (x, day) => (!x.validFrom || x.validFrom <= day) && (!x.validThrough || x.validThrough >= day);
const date = now => now().toISOString();
const upcoming = (x, day) => Boolean(x.validFrom && x.validFrom > day);
const months = 'january february march april may june july august september october november december'.split(' ');

// Free text is not a date unless the entire value identifies one calendar
// day or a single month. Never guess the order of two small slash components.
export function applicationDay(input) {
  const value = String(input || '').trim();
  function day(year, month, number = 1) {
    const iso = [year, String(month).padStart(2, '0'), String(number).padStart(2, '0')].join('-');
    const time = Date.parse(iso);
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === iso ? iso : '';
  }
  let match = /^(\d{4})-(\d{2})(?:-(\d{2}))?$/.exec(value);
  if (match) return day(match[1], match[2], match[3]);
  match = /^(\d{4})年(\d{1,2})月$/.exec(value);
  if (match) return day(match[1], match[2]);
  match = /^([a-z]+) (?:(\d{1,2}), )?(\d{4})$/i.exec(value);
  if (match) return day(match[3], months.indexOf(match[1].toLowerCase()) + 1, match[2]);
  match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(value);
  if (!match) return '';
  const [, a, b, year] = match;
  if (+a > 12) return day(year, b, a);
  if (+b > 12) return day(year, a, b);
  return '';
}

export function createFacts({ db, repo, now = () => new Date(), timeZone, publish = () => {}, propose,
  reviewEnabled = () => readPolicy(repo.getMeta('applicationReview')).mode === 'smart' }) {
  let stopped = false,
    notifying = Promise.resolve(),
    acknowledged = -1;
  let processing = false;
  const q = sql => db.prepare(sql);
  const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const today = () => calendar.format(now());
  const revision = () => q('SELECT COALESCE(MAX(revision),0) AS n FROM profile_changes').get().n;
  const rows = () =>
    q('SELECT * FROM profile_facts ORDER BY revision DESC')
      .all()
      .map(row => ({ ...row, proposal: JSON.parse(row.payload) }));
  const notes = () => repo.getMeta('assistantMemory') || [];
  const mode = () => repo.getMeta('profileSyncMode') || 'immediate';
  const current = (entries = rows(), day = today()) => {
    const confirmed = entries.filter(activeAnswer).map(x => x.proposal);
    const selected = confirmed.filter(x => applicable(x, day));
    const later = confirmed.filter(x => upcoming(x, day));
    const start = later.length && applicationDay(repo.getSettings().applicant.startDate);
    // Keep proposals for a later opt-in without changing the working
    // profile or restricting any of the ordinary save paths.
    const reviewing = reviewEnabled();
    const unverified = reviewing ? repo.getMeta('pendingProfileFields') || [] : [];
    return {
      revision: revision(),
      unverified,
      blocked: reviewing && (entries.some(x => pending(x) && x.status !== 'updated') || unverified.length > 0),
      eligibility: selected[0] || null,
      scopes: selected,
      dated: confirmed.some(x => x.validFrom || x.validThrough),
      upcomingScopes: later.map(x => ({ ...x, upcoming: true, appliesToStartDate: !!start && applicable(x, start) })),
    };
  };
  function view() {
    const entries = rows(),
      raw = notes(),
      day = today(),
      state = current(entries, day);
    const project = row => {
      const original = raw.find(n => 'memory:' + n.id === row.source);
      const prior = entries.find(x => x.status === 'confirmed' && x.proposal.country === row.proposal.country
        && upcoming(x.proposal, day) === upcoming(row.proposal, day));
      const fields = ['authorized', 'now', 'future', 'indefinite'];
      return {
        id: row.id,
        source: row.source,
        status: row.status,
        proposal: row.proposal,
        sources: entries.filter(x => x.scope === row.scope && x.status === 'support').length + 1,
        text: original?.text,
        noteOnly: Boolean(original && !qualification(original.text)),
        english: describeFacts(row.proposal),
        revision: row.revision,
        conflict: Boolean(
          prior &&
            prior !== row &&
            fields.some(k => prior.proposal[k] && row.proposal[k] && prior.proposal[k] !== row.proposal[k])
        ),
        expired: Boolean(row.proposal.validThrough && row.proposal.validThrough < day),
        upcoming: upcoming(row.proposal, day),
      };
    };
    return {
      ...state,
      mode: mode(),
      acknowledged: state.revision === acknowledged,
      pending: entries.filter(pending).map(project),
      confirmed: entries.filter(x => x.status === 'confirmed').map(project),
    };
  }
  const put = (source, proposal, status, rev, scope = proposal.country) => {
    q('DELETE FROM profile_facts WHERE source=?').run(source);
    q('INSERT INTO profile_facts(id,source,scope,status,payload,updated_at,revision) VALUES(?,?,?,?,?,?,?)').run(
      randomUUID(),
      source,
      scope,
      status,
      JSON.stringify(proposal),
      date(now),
      rev
    );
  };
  function forgetSource(source) {
    const current = rows().find(x => x.source === source);
    if (!current) return;
    q('DELETE FROM profile_facts WHERE source=?').run(source);
    if (current.status !== 'confirmed') return;
    const other = rows().find(x => x.scope === current.scope && x.status === 'support' && equal(x.proposal, current.proposal));
    if (other) q("UPDATE profile_facts SET status='confirmed' WHERE id=?").run(other.id);
    return current.proposal;
  }
  function flatAnswers(status) {
    const shared = key => {
      const answer = status.eligibility?.[key];
      return !status.blocked && ['yes', 'no'].includes(answer) && status.scopes.every(x => x[key] === answer) ? answer : '';
    };
    return {
      workAuthorized: shared('authorized'),
      needsSponsorship: shared('now') === shared('future') ? shared('now') : '',
    };
  }
  // A partial edit only takes ownership of the fields that were typed.
  // Older databases have no provenance, so only an expired confirmation
  // is evidence that an old flat answer might have come from a permit.
  function projectedKeys() {
    const saved = repo.getMeta('projectedLegalAnswers');
    if (saved !== null) return saved;
    const day = today();
    return rows().some(x => x.status === 'confirmed' && x.proposal.validThrough && x.proposal.validThrough < day) ? legal : [];
  }
  function projection() {
    const state = current();
    repo.updateSettings({ applicant: flatAnswers(state) });
    repo.setMeta('projectedLegalAnswers', state.scopes.some(x => x.validFrom || x.validThrough) ? legal : []);
  }
  function liveApplicant(state, assistant = false) {
    const applicant = { ...repo.getSettings().applicant };
    const answers = flatAnswers(state);
    if (reviewEnabled()) return assistant || state.dated ? { ...applicant, ...answers } : applicant;
    for (const key of projectedKeys()) applicant[key] = answers[key];
    // A future window can start without a profile save. Its confirmed
    // answers take precedence, but unanswered fields retain typed values.
    if (state.dated) for (const key of legal) if (answers[key]) applicant[key] = answers[key];
    return applicant;
  }
  function applicationProfile() {
    const state = current();
    const upcoming = state.blocked ? [] : state.upcomingScopes.filter(x => x.appliesToStartDate);
    return { ...liveApplicant(state),
      eligibility: state.blocked ? null : state.eligibility, revision: state.revision, blocked: state.blocked,
      scopes: [...state.scopes, ...upcoming] };
  }
  // A compatibility projection saved yesterday can already have expired.
  // Compute what the assistant may rely on from the live snapshot.
  function forAssistant({ forEdit = false } = {}) {
    const status = current();
    const profile = liveApplicant(status, true);
    if (!reviewEnabled() && !status.dated) return { profile };
    const unconfirmed = {};
    for (const key of status.unverified) {
      if (forEdit) unconfirmed[key] = profile[key];
      delete profile[key];
    }
    return {
      profile,
      ...(Object.keys(unconfirmed).length ? { unconfirmed } : {}),
      profileRevision: status.revision,
      eligibility: status.blocked ? [] : [...status.scopes, ...status.upcomingScopes],
      ...(!status.blocked && status.upcomingScopes.length ? {
        eligibilityNote: 'Upcoming eligibility has not started yet. Use it only when appliesToStartDate is true, never for present-day questions or to override a current fact or typed answer.',
      } : {}),
      confirmationRequired: status.blocked,
    };
  }
  function broadcast() {
    const sent = revision();
    try {
      notifying = Promise.resolve(publish(sent))
        .then(ok => {
          if (!stopped && ok !== false && revision() === sent) acknowledged = sent;
        })
        .catch(() => {});
    } catch {
      notifying = Promise.resolve();
    }
  }
  function change(origin, { changeId = randomUUID(), baseRevision } = {}, write) {
    if (stopped || !safeId(changeId)) throw new HttpError(400, 'Invalid profile change.');
    const receipt = q('SELECT revision,origin FROM profile_changes WHERE event_id=?').get(changeId);
    if (receipt) {
      if (receipt.origin !== origin) conflict();
      return receipt.revision;
    }
    if (baseRevision !== undefined && baseRevision !== revision()) conflict();
    const rev = transaction(db, () => {
      const result = q('INSERT INTO profile_changes(event_id,origin,created_at) VALUES(?,?,?)').run(
        changeId,
        origin,
        date(now)
      );
      const next = Number(result.lastInsertRowid);
      write(next);
      q('DELETE FROM review_receipts').run();
      q('DELETE FROM semantic_vectors').run();
      return next;
    });
    broadcast();
    return rev;
  }
  function replaceLegalAnswers(entries, after, rev) {
    const permit = entries.includes('workAuthorized');
    const sponsor = entries.includes('needsSponsorship');
    const active = rows().filter(activeAnswer);
    const day = today();
    function corrected(prior) {
      const next = { ...prior, indefinite: '' };
      if (permit) next.authorized = after.workAuthorized || '';
      if (sponsor) next.now = next.future = after.needsSponsorship || '';
      return next;
    }
    for (const { proposal, scope } of active) {
      if (!applicable(proposal, day)) continue;
      const next = corrected(proposal);
      if (next.authorized === proposal.authorized && next.now === proposal.now && next.future === proposal.future) continue;
      // Retire corroborating notes too, so deleting a note cannot restore the old answer.
      q(`UPDATE profile_facts SET status='superseded', source='superseded:' || id
         WHERE scope=? AND status IN ('confirmed','support','updated')`).run(scope);
      // Keep the existing country and date boundaries on each correction.
      put('applicant:' + scope, next, 'updated', rev, scope);
    }
    // A flat legacy profile alone cannot establish a country.
    if (!active.length) put('applicant', corrected({ ...blankFacts(), authorized: after.workAuthorized || '' }), 'pending', rev);
  }
  function saveSettings(patch, event = {}, trusted = false) {
    if (!patch.applicant) return repo.updateSettings(patch);
    const before = repo.getSettings();
    const keys = Object.keys(patch.applicant);
    const projected = keys.some(k => legal.includes(k)) ? projectedKeys() : [];
    // A direct legal answer can repeat yesterday's projection. A full
    // profile save can also echo those values during an unrelated edit.
    const direct = keys.every(k => legal.includes(k));
    const entries = keys.filter(k => !equal(patch.applicant[k], before.applicant[k])
      || (direct && projected.includes(k) && patch.applicant[k]));
    if (!entries.length) {
      const { applicant, ...other } = patch;
      return Object.keys(other).length ? repo.updateSettings(other) : before;
    }
    change('applicant', event, rev => {
      const after = repo.updateSettings(patch).applicant;
      const waiting = new Set(repo.getMeta('pendingProfileFields') || []);
      for (const key of entries.filter(k => critical.includes(k))) {
        if (trusted || !after[key]?.length) waiting.delete(key);
        else waiting.add(key);
      }
      repo.setMeta('pendingProfileFields', [...waiting]);
      if (entries.some(k => legal.includes(k))) {
        repo.setMeta('projectedLegalAnswers', projected.filter(k => !entries.includes(k)));
        replaceLegalAnswers(entries, after, rev);
      }
    });
    return repo.getSettings();
  }
  function memory(items, event) {
    const old = notes();
    if (equal(old, items)) return;
    change('memory', event, rev => {
      repo.setMeta('assistantMemory', items);
      let invalidated = false;
      for (const prev of old) {
        if (items.some(next => next.id === prev.id && next.text === prev.text)) continue;
        const source = 'memory:' + prev.id;
        const removed = forgetSource(source);
        if (removed && applicable(removed, today())) invalidated = true;
      }
      for (const item of items) {
        if (old.some(x => x.id === item.id && x.text === item.text) || !topic(item.text)) continue;
        const waiting = mode() === 'manual' ? 'manual' : mode() === 'batch' ? 'deferred' : 'pending';
        put('memory:' + item.id, waiting === 'manual' ? blankFacts() : suggest(item.text), waiting, rev);
      }
      if (invalidated && reviewEnabled()) projection();
    });
    if (mode() === 'immediate') void organize();
  }
  // Explicitly started jobs only. A crash never replays a paid extraction.
  async function organize(requested = false) {
    if (processing || stopped || !propose) return;
    processing = true;
    try {
      const touched = new Set();
      while (!stopped) {
        const item = view().pending.find(
          x =>
            x.text &&
            !x.noteOnly &&
            !sensitive(x.text) &&
            !touched.has(x.id) &&
            ((x.status === 'pending' && mode() === 'immediate') ||
              (requested && ['manual', 'deferred', 'pending'].includes(x.status)))
        );
        if (!item) break;
        touched.add(item.id);
        const at = revision();
        const work = propose(item.text, at);
        if (!work) break;
        q("UPDATE profile_facts SET status='organizing' WHERE id=?").run(item.id);
        const answer = await Promise.resolve(work).catch(() => null);
        if (stopped) break;
        const parsed = eligibilitySchema.safeParse(answer);
        if (revision() === at && parsed.success) {
          change('proposal', {}, rev => put(item.source, parsed.data, 'pending-confirmation', rev));
        } else q("UPDATE profile_facts SET status='check' WHERE id=? AND status='organizing'").run(item.id);
      }
    } finally {
      processing = false;
    }
  }
  function confirm(action) {
    const { baseRevision, changeId, id, choice, value } = action;
    if (!Number.isSafeInteger(baseRevision) || !safeId(changeId) || !['save', 'accept', 'reject', 'remove'].includes(choice))
      conflict();
    return change('decision', { baseRevision, changeId }, rev => {
      const row = rows().find(x => x.id === id && x.status !== 'superseded');
      if (choice !== 'save' && !row) return conflict();
      if (choice === 'reject' || choice === 'remove') {
        if ((choice === 'remove') !== (row.status === 'confirmed')) return conflict();
        q('DELETE FROM profile_facts WHERE id=?').run(id);
        if (reviewEnabled() && applicable(row.proposal, today())) projection();
        return;
      }
      if (choice === 'accept' && row.status === 'confirmed') return conflict();
      const original = notes().find(x => 'memory:' + x.id === row?.source);
      if (original && !qualification(original.text)) conflict();
      const parsed = eligibilitySchema.safeParse(value ?? row?.proposal);
      if (!parsed.success || !parsed.data.country) throw new HttpError(400, 'Confirm the applicable country and time period.');
      const x = parsed.data;
      if (x.indefinite === 'yes' && (x.authorized === 'no' || x.future === 'yes' || x.now === 'yes')) conflict();
      // Separate today's confirmation from the next period, including when
      // an older client passes the current country's id as a replacement.
      const day = today();
      const country = rows().filter(entry => activeAnswer(entry) && entry.proposal.country === x.country);
      const existing = country.find(entry => upcoming(entry.proposal, day) === upcoming(x, day));
      if (existing && existing.source !== row?.source && !equal(existing.proposal, x) && action.replace !== existing.id)
        conflict();
      if (existing && equal(existing.proposal, x) && row?.source.startsWith('memory:') && existing.source !== row.source) {
        put(row.source, x, 'support', rev, existing.scope);
        if (applicable(x, day)) projection();
        return;
      }
      if (existing) q("DELETE FROM profile_facts WHERE scope=? AND status IN ('confirmed','support','updated')").run(existing.scope);
      const scope = existing?.scope || (country.some(entry => entry.scope === x.country) ? x.country + ':' + rev : x.country);
      const source = choice === 'accept' && row.source.startsWith('memory:') ? row.source : 'profile:' + scope;
      if (row) q('DELETE FROM profile_facts WHERE id=?').run(row.id);
      put(source, x, 'confirmed', rev, scope);
      if (applicable(x, day)) projection();
    });
  }
  // Keep old profile values visible for migration. Their scope needs a
  // user decision first, with no upload of pre-existing notes.
  if (revision() === 0) {
    const profile = repo.getSettings().applicant;
    if (profile.workAuthorized || profile.needsSponsorship || notes().some(x => topic(x.text))) {
      change('migration', {}, rev => {
        if (profile.workAuthorized || profile.needsSponsorship)
          put('applicant', { ...blankFacts(), authorized: profile.workAuthorized || '' }, 'pending', rev);
        for (const entry of notes().filter(x => topic(x.text))) put('memory:' + entry.id, blankFacts(), 'manual', rev);
      });
    }
  }
  q("UPDATE profile_facts SET status='check' WHERE status='organizing'").run();
  acknowledged = revision();
  repo.facts = { memory, current, forAssistant, reviewEnabled };
  return {
    view,
    applicationProfile,
    current,
    confirm,
    saveSettings,
    memory,
    organize,
    revision,
    flush: () => notifying,
    acknowledgeFields(event) {
      return change('profile-confirm', event, () => repo.setMeta('pendingProfileFields', []));
    },
    changed: origin => change(origin, {}, () => {}),
    setMode(value, event) {
      if (!['immediate', 'batch', 'manual'].includes(value)) throw new HttpError(400, 'Unknown profile sync mode.');
      return change('mode', event, () => repo.setMeta('profileSyncMode', value));
    },
    close() {
      stopped = true;
    },
  };
}
