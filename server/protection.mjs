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
  if (saved && Object.hasOwn(saved, 'review')) repo.setMeta('applicationReview', readPolicy(saved));
  const settings = () => readPolicy(repo.getMeta('applicationReview'));
  const reviewEnabled = () => settings().mode !== 'basic';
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
    timeout: options.reviewTimeout,
    meter: (task, step) => repo.facts?.meter?.(task, step),
  });
  const facts = createFacts({
    db,
    repo,
    now,
    reviewEnabled,
    publish: revision => {
      policy?.invalidate();
      reviewer.cancel();
      return publish?.(revision);
    },
    propose: (text, at) => (settings().organize ? reviewer.ask('organize', { note: text }, { task: 'organize-' + at }) : null),
  });
  const local = createLocalModels({ db, repo, directory: options.dataDir });
  repo.facts.suggest = local.suggest;
  const profile = () => {
    const { revision, eligibility, blocked, scopes } = facts.current();
    return { ...repo.getSettings().applicant, reviewEnabled: reviewEnabled(), reviewMode: settings().mode,
      eligibility: blocked ? null : eligibility, revision, epoch, blocked, scopes };
  };
  const remaining = data => {
    const used = repo.facts?.spent?.(data.task);
    const limit = data.batch ? BATCH_LIMITS.cost : data.scheduled ? TASK_LIMITS.cost : Infinity;
    if (Number.isFinite(limit) && (used == null || used.unknown)) return 0;
    return limit - (used?.other || 0);
  };
  policy = createReviewPolicy({
    db,
    reviewer,
    ledger,
    profile,
    remaining,
    channel: () => channels.select(settings()),
    onResult: item => {
      last = item;
    },
  });
  function summary() {
    const { revision, pending, acknowledged } = facts.view();
    return { revision, pending: pending.length + facts.current().unverified.length, acknowledged };
  }
  function view() {
    const nonce = randomUUID();
    const snapshot = facts.view();
    const issues = ledger.status();
    nonces.set(nonce, {
      revision: snapshot.revision,
      expires: Date.now() + 5 * 60_000,
      intents: new Set(issues.pending.map(x => x.id)),
      rules: new Set(issues.blocked.map(x => x.rule)),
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
      last,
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
      if (reviewEnabled() && ('workAuthorized' in patch.applicant || 'needsSponsorship' in patch.applicant)) fail('FACT_MISSING');
      facts.saveSettings(patch, input, true);
    } else if (input.type === 'confirm-profile') facts.acknowledgeFields(input);
    else if (input.type === 'mode') facts.setMode(input.mode, input);
    else if (input.type === 'organize') await facts.organize(true);
    else if (input.type === 'models') await local.command({ operation: input.operation, tier: input.tier });
    else if (input.type === 'preview') {
      const sample = await local.suggest(input.query, { draft: input.draft === true, signal });
      return { ...view(), sample };
    } else if (input.type === 'policy') {
      const next = parsePolicy(input.settings);
      if (!next) fail('REVIEW_INVALID');
      repo.setMeta('applicationReview', next);
      last = null;
      facts.changed('policy');
    } else if (input.type === 'clear') {
      if (!challenge.rules.has(input.rule)) fail('RULE_QUARANTINED');
      ledger.clear(input.rule);
      facts.changed('rule');
    } else if (input.type === 'reconcile') {
      if (!challenge.intents.has(input.intent)) fail('SEND_UNKNOWN');
      ledger.reconcile(input.intent, input.decision);
      facts.changed('reconcile');
    } else throw new HttpError(400, 'Unsupported application setting.');
    await facts.flush();
    return view();
  }
  async function review(input, stop) {
    if (input.op === 'confirmed') return ledger.confirmed(input.intent);
    if (input.op === 'validation' || input.op === 'not-dispatched') return ledger.reconcile(input.intent, 'not-sent');
    if (!reviewEnabled() && !input.data) return { disabled: true };
    if (input.op === 'live' && !input.data) {
      if (profile().revision !== input.revision || input.epoch !== epoch) fail('PROFILE_STALE');
      ledger.check(input.rules || []);
      return true;
    }
    const data = { ...input.data, basic: !reviewEnabled() };
    input = { ...input, data };
    const posting = data.postingId && repo.getPosting(data.postingId);
    if (posting) {
      // Manual tracker entries also start at "applied". Only an observed
      // submission or the ledger's atomic reservation establishes a send.
      const application = repo.applicationForPosting(posting.id);
      if (application && !application.toCheckAt && application.events?.some(event =>
        event.source === 'auto' && event.type === 'status' && event.toStatus === 'applied' && !event.fromStatus))
        fail('ALREADY_SENT');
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
      return await policy.run(input, stop);
    } catch (error) {
      const code = /^([A-Z_]+)$/.test(error.message) ? error.message : 'REVIEW_UNAVAILABLE';
      if (last?.code !== code) last = { code, phase: input.op };
      fail(code);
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
