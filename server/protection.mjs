import { randomUUID } from 'node:crypto';
import { readPolicy, parsePolicy, assistantChannel } from './review/settings.mjs';
import { createChannels } from './review/channels.mjs';
import { HttpError } from './http.mjs';
import { settingsPatch } from './validation.mjs';
import { createLocalModels } from './local/models.mjs';
import { createFacts } from './profile/facts.mjs';
import { createReviewer } from './review/provider.mjs';
import { createLedger } from './review/ledger.mjs';
import { createReviewPolicy } from './review/policy.mjs';
import { BATCH_LIMITS, TASK_LIMITS } from './jobs/schedule-rules.mjs';

const fail = code => {
  throw new HttpError(409, code);
};

// This port stays on the private Electron connection. No confirmation,
// model installation or review decision is an HTTP / assistant tool.
export function createProtection({ db, repo, now, publish, signal, options }) {
  const epoch = randomUUID(),
    nonces = new Map();
  let last = null,
    policy;
  const saved = repo.getMeta('applicationReview');
  if (saved && (Object.hasOwn(saved, 'review') || saved.mode === 'independent'))
    repo.setMeta('applicationReview', readPolicy(saved));
  const settings = () => readPolicy(repo.getMeta('applicationReview'));
  const reviewEnabled = () => settings().mode === 'smart';
  const channels = createChannels(repo, options, signal);
  const ledger = createLedger(db, now);
  const reviewer = createReviewer({
    db,
    repo,
    settings,
    now,
    signal,
    channels,
    transport: options.reviewTransport,
    during: options.cliUpdates?.during,
    timeout: options.reviewTimeout,
    meter: (task, step) => repo.facts?.meter?.(task, step),
  });
  const facts = createFacts({
    db,
    repo,
    now,
    timeZone: options.timeZone,
    reviewEnabled,
    publish: revision => {
      policy?.invalidate({ profileOnly: true });
      reviewer.cancel();
      return publish?.(revision);
    },
    propose: (text, at) => (settings().organize ? reviewer.ask('organize', { note: text }, { task: 'organize-' + at }) : null),
  });
  const local = createLocalModels({ db, repo, directory: options.dataDir });
  repo.facts.suggest = local.suggest;
  repo.facts.e5Ready = local.e5Ready;
  const profile = () => ({ ...facts.applicationProfile(), reviewEnabled: reviewEnabled(), reviewMode: settings().mode,
    acceptTerms: repo.getMeta('assistant')?.acceptTerms !== false, epoch });
  const remaining = data => {
    const used = repo.facts?.spent?.(data.task);
    const limit = data.batch ? (used?.perApplication ?? BATCH_LIMITS.cost) : data.scheduled ? TASK_LIMITS.cost : Infinity;
    if (Number.isFinite(limit) && (used == null || used.unknown)) return 0;
    return limit - (used?.other || 0);
  };
  policy = createReviewPolicy({
    db,
    reviewer,
    ledger,
    profile,
    remaining,
    channel: () => channels.select(),
    onResult: item => {
      last = item;
    },
  });
  function summary() {
    const { revision, pending, acknowledged } = facts.view();
    return { revision, pending: pending.length + facts.current().unverified.length, acknowledged };
  }
  // The existing status view renders these lines next to the latest check.
  // Past refusals are informational and never become approval warnings.
  function statusWithIncidents(incidents) {
    if (!incidents.length) return last;
    const lines = last?.issues?.length ? last.issues : last
      ? [{ label: last.label, code: last.code === 'PASS' ? 'REVIEW_PASS' : last.code }] : [];
    return { ...last, issues: [...lines, ...incidents.map(({ rule, hits }) =>
      ({ label: rule + ' × ' + hits, code: 'REVIEW_INCIDENT' }))] };
  }
  function view() {
    const nonce = randomUUID();
    const snapshot = facts.view();
    const issues = ledger.status();
    nonces.set(nonce, {
      revision: snapshot.revision,
      expires: Date.now() + 5 * 60_000,
      intents: new Set(issues.pending.map(x => x.id)),
    });
    if (nonces.size > 64) nonces.delete(nonces.keys().next().value);
    const { ai } = repo.getSettings();
    return {
      nonce,
      profile: snapshot,
      local: local.status(),
      review: settings(),
      assistant: assistantChannel(repo),
      compatibleModel: ai.compatibleModel || '',
      keys: { anthropic: !!ai.apiKey, openai: !!ai.openaiApiKey },
      issues,
      last: statusWithIncidents(issues.incidents),
      usage: reviewer.spend(),
    };
  }
  async function manage(input) {
    if (input?.type === 'channels') return channels.list();
    if (input?.type === 'view') return view();
    if (input?.type === 'status') return local.status();
    const challenge = nonces.get(input?.nonce);
    nonces.delete(input?.nonce);
    if (
      !challenge ||
      challenge.revision !== input.baseRevision ||
      challenge.revision !== facts.revision() ||
      challenge.expires <= Date.now()
    )
      throw new HttpError(409, 'Application details changed. Review the latest version.');
    if (input.type === 'decision') facts.confirm(input);
    else if (input.type === 'save-profile') {
      const patch = settingsPatch({ applicant: input.applicant });
      facts.saveSettings(patch, input, true);
    } else if (input.type === 'confirm-profile') facts.acknowledgeFields(input);
    else if (input.type === 'mode') facts.setMode(input.mode, input);
    else if (input.type === 'organize') await facts.organize(true);
    else if (input.type === 'models') await local.command({ operation: input.operation, tier: input.tier });
    else if (input.type === 'preview') {
      const sample = await local.suggest(input.query, { draft: input.draft === true, signal });
      return { ...view(), sample };
    } else if (input.type === 'policy') {
      // Changing review mode alone must leave the organizer and its budgets intact.
      const next = parsePolicy(input.settings, settings());
      if (!next) fail('REVIEW_INVALID');
      repo.setMeta('applicationReview', next);
      last = null;
      facts.changed('policy');
    } else if (input.type === 'reconcile') {
      if (!challenge.intents.has(input.intent)) fail('SEND_UNKNOWN');
      ledger.reconcile(input.intent, input.decision);
      facts.changed('reconcile');
    } else throw new HttpError(400, 'Unsupported application setting.');
    await facts.flush();
    return view();
  }
  async function review(input, stop) {
    if (input.op === 'reserve') return { intent: ledger.reserve(input.data, undefined, {local: true, overlap: input.overlap}) };
    if (input.op === 'unconfirmed') return ledger.unconfirmed(input.intent, input.awaitingReceipt === true);
    if (input.op === 'confirmed') return ledger.confirmed(input.intent);
    if (input.op === 'validation' || input.op === 'not-dispatched') return ledger.reconcile(input.intent, 'not-sent');
    if (!reviewEnabled() && (!input.data || !['before', 'after'].includes(input.op))) return { disabled: true };
    if (input.op === 'live' && !input.data) {
      if (profile().revision !== input.revision || input.epoch !== epoch) fail('PROFILE_STALE');
      return true;
    }
    const data = { ...input.data, basic: !reviewEnabled() };
    input = { ...input, data };
    const posting = data.postingId && repo.getPosting(data.postingId);
    if (posting) {
      // Manual tracker entries also start at "applied". Only an observed
      // submission or the ledger's atomic reservation establishes a send.
      const application = repo.applicationForPosting(posting.id);
      data.recorded = !!(application && !application.toCheckAt && application.events?.some(event =>
        event.source === 'auto' && event.type === 'status' && event.toStatus === 'applied' && !event.fromStatus));
      data.postingUrl = posting.jobUrl;
      data.applyUrl = posting.applyUrl;
      const region = String(posting.country || '')
        .trim()
        .toLowerCase();
      const country = {
        'united states': 'US',
        'united states of america': 'US',
        usa: 'US',
        canada: 'CA',
        'united kingdom': 'GB',
        uk: 'GB',
        australia: 'AU',
        germany: 'DE',
        france: 'FR',
        india: 'IN',
        china: 'CN',
        singapore: 'SG',
      }[region];
      if (region) data.country = country || (/^[a-z]{2}$/.test(region) ? region.toUpperCase() : 'unverified');
    }
    if (input.op === 'live') return policy.live(input.receipt, data, stop);
    try {
      const result = await policy.run(input, stop);
      if (data.recorded && data.operation === 'send' && !data.basic) fail('ALREADY_SENT');
      return result;
    } catch (error) {
      const code = /^([A-Z_]+)$/.test(error.message) ? error.message : 'REVIEW_UNAVAILABLE';
      last = { code, phase: input.op, label: error.extra?.label };
      throw Object.assign(new HttpError(409, code), { code, question: error.extra });
    }
  }
  return {
    facts,
    profile,
    summary,
    manage,
    review,
    start: local.start,
    async close() {
      facts.close();
      reviewer.close();
      policy.invalidate();
      await local.close();
    },
  };
}
