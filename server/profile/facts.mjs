import { randomUUID } from 'node:crypto';
import { transaction } from '../jobs/db.mjs';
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

export function createFacts({ db, repo, now = () => new Date(), publish = () => {}, propose,
  reviewEnabled = () => ['smart', 'independent'].includes(repo.getMeta('applicationReview')?.mode) }) {
  let stopped = false,
    notifying = Promise.resolve(),
    acknowledged = -1;
  let processing = false;
  const q = sql => db.prepare(sql);
  const revision = () => q('SELECT COALESCE(MAX(revision),0) AS n FROM profile_changes').get().n;
  const rows = () =>
    q('SELECT * FROM profile_facts ORDER BY revision DESC')
      .all()
      .map(row => ({ ...row, proposal: JSON.parse(row.payload) }));
  const notes = () => repo.getMeta('assistantMemory') || [];
  const mode = () => repo.getMeta('profileSyncMode') || 'immediate';
  const current = () => {
    const entries = rows();
    const day = date(now).slice(0, 10);
    const selected = entries.filter(x => activeAnswer(x) && applicable(x.proposal, day));
    // Keep proposals for a later opt-in without changing the working
    // profile or restricting any of the ordinary save paths.
    const reviewing = reviewEnabled();
    const unverified = reviewing ? repo.getMeta('pendingProfileFields') || [] : [];
    return {
      revision: revision(),
      unverified,
      blocked: reviewing && (entries.some(x => pending(x) && x.status !== 'updated') || unverified.length > 0),
      eligibility: selected[0]?.proposal || null,
      scopes: selected.map(x => x.proposal),
    };
  };
  function view() {
    const entries = rows(),
      raw = notes(),
      state = current();
    const project = row => {
      const original = raw.find(n => 'memory:' + n.id === row.source);
      const prior = entries.find(x => x.status === 'confirmed' && x.scope === row.scope);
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
        expired: !applicable(row.proposal, date(now).slice(0, 10)),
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
  const put = (source, proposal, status, rev) => {
    q('DELETE FROM profile_facts WHERE source=?').run(source);
    q('INSERT INTO profile_facts(id,source,scope,status,payload,updated_at,revision) VALUES(?,?,?,?,?,?,?)').run(
      randomUUID(),
      source,
      proposal.country,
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
  }
  function flatAnswers(status) {
    const facts = !status.blocked && status.scopes.length === 1 ? status.eligibility : null;
    return {
      workAuthorized: ['yes', 'no'].includes(facts?.authorized) ? facts.authorized : '',
      needsSponsorship: facts && facts.future === facts.now && ['yes', 'no'].includes(facts.now) ? facts.now : '',
    };
  }
  const projection = () => repo.updateSettings({ applicant: flatAnswers(current()) });
  // A compatibility projection saved yesterday can already have expired.
  // Compute what the assistant may rely on from the live snapshot.
  function forAssistant() {
    if (!reviewEnabled()) return { profile: repo.getSettings().applicant };
    const status = current();
    const profile = { ...repo.getSettings().applicant, ...flatAnswers(status) };
    for (const key of status.unverified) delete profile[key];
    return {
      profile,
      profileRevision: status.revision,
      eligibility: status.blocked ? [] : status.scopes,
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
    const changed = active.filter(({ proposal: x }) =>
      (permit && x.authorized !== after.workAuthorized) ||
      (sponsor && (x.now !== after.needsSponsorship || x.future !== after.needsSponsorship)));
    for (const row of changed) {
      // Retire corroborating notes too, so deleting a note cannot restore the old answer.
      q(`UPDATE profile_facts SET status='superseded', source='superseded:' || id
         WHERE scope=? AND status IN ('confirmed','support','updated')`).run(row.scope);
    }
    // An ordinary edit can correct a single existing scope. Keep its dates
    // and show the correction for confirmation, without extending it to
    // another country or converting a legacy flat profile to a scoped one.
    const prior = active.length === 1 && changed[0]?.proposal;
    const next = { ...(prior || blankFacts()) };
    if (permit || !prior) next.authorized = after.workAuthorized || '';
    if (sponsor) next.now = next.future = after.needsSponsorship || '';
    if (permit || sponsor) next.indefinite = '';
    put('applicant', next, prior ? 'updated' : 'pending', rev);
  }
  function saveSettings(patch, event = {}, trusted = false) {
    if (!patch.applicant) return repo.updateSettings(patch);
    const before = repo.getSettings();
    const entries = Object.keys(patch.applicant).filter(k => !equal(patch.applicant[k], before.applicant[k]));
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
      if (entries.some(k => legal.includes(k))) replaceLegalAnswers(entries, after, rev);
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
        invalidated ||= Boolean(q("SELECT 1 FROM profile_facts WHERE source=? AND status='confirmed'").get(source));
        forgetSource(source);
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
        if (reviewEnabled()) projection();
        return;
      }
      if (choice === 'accept' && row.status === 'confirmed') return conflict();
      const original = notes().find(x => 'memory:' + x.id === row?.source);
      if (original && !qualification(original.text)) conflict();
      const parsed = eligibilitySchema.safeParse(value ?? row?.proposal);
      if (!parsed.success || !parsed.data.country) throw new HttpError(400, 'Confirm the applicable country and time period.');
      const x = parsed.data;
      if (x.indefinite === 'yes' && (x.authorized === 'no' || x.future === 'yes' || x.now === 'yes')) conflict();
      const existing = rows().find(entry => activeAnswer(entry) && entry.scope === x.country);
      if (existing && existing.source !== row?.source && !equal(existing.proposal, x) && action.replace !== existing.id)
        conflict();
      if (existing && equal(existing.proposal, x) && row?.source.startsWith('memory:') && existing.source !== row.source) {
        put(row.source, x, 'support', rev);
        projection();
        return;
      }
      if (existing) q("DELETE FROM profile_facts WHERE scope=? AND status IN ('confirmed','support','updated')").run(x.country);
      const source = choice === 'accept' && row.source.startsWith('memory:') ? row.source : 'profile:' + x.country;
      if (row) q('DELETE FROM profile_facts WHERE id=?').run(row.id);
      put(source, x, 'confirmed', rev);
      projection();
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
