// Deciding how to continue is local to Dayjob. Only the question metadata
// below crosses the desktop boundary when a scheduled application waits.
const { createHash } = require('node:crypto');
const { factVerdict, SEND_FACT_KEYS } = require('./autofill.cjs');
const { humanWords } = require('./stop-signs.cjs');
const LIVE_PARKED = 5;

const factLabel = (field, ref = '') => String(field.label || field.name || field.placeholder || ref)
  .replace(/\s+/g, ' ').replace(/\s*\*\s*$/, '').trim().slice(0, 120);

function question(field) {
  const label = factLabel(field);
  const type = field.box ? 'checkbox' : field.type === 'textarea' ? 'textarea'
    : field.kind === 'combo' ? 'select' : ['date','number'].includes(field.type) ? field.type : field.kind;
  const kind = ['text','textarea','radio','checkbox','select','date','number'].includes(type) ? type : 'other';
  const id = createHash('sha256').update(JSON.stringify([label,field.section,field.name,kind])).digest('hex').slice(0, 16);
  return { id, label, kind, required: true };
}

const digest = value => createHash('sha256').update(value).digest('hex');

// Keep only opaque question/answer associations in the desktop process.
// A later render gets different refs. A different answer never inherits consent.
function acceptedAnswers() {
  const runs = new Map();
  function capture(key, fields) {
    const answers = runs.get(key) || new Map();
    for (const field of fields) {
      if (field.secret || humanWords(factLabel(field))) continue;
      const id = question(field).id;
      const value = String(field.answer ?? '').trim();
      if (value) answers.set(id, digest(value));
      else answers.delete(id);
    }
    if (answers.size) runs.set(key, answers);
    else runs.delete(key);
  }
  function forRun(key) {
    const answers = runs.get(key);
    if (!answers) return;
    return (field, answer = field.answer) => {
      const value = String(answer ?? '').trim();
      return !!value && answers.get(question(field).id) === digest(value);
    };
  }
  return { capture, forRun, clear: key => runs.delete(key) };
}

// Changing a challenge token is not a new application page.
function pageKey(address) {
  try {
    const url = new URL(address);
    const route = url.hash.startsWith('#/') ? url.hash.split('?')[0] : '';
    return digest(JSON.stringify([url.origin, url.pathname, route, url.searchParams.get('step'), url.searchParams.get('page')]));
  } catch { return ''; }
}

function inspectFacts(fields, profile, accepted) {
  const missing = new Map(), changes = [];
  for (const field of fields) {
    const label = factLabel(field);
    if (!label || field.secret || humanWords(label) || accepted?.(field)) continue;
    const answer = String(field.answer || '').trim();
    const verdict = factVerdict(field, answer, profile, { kept: true });
    if (!verdict || verdict.ok) continue;
    if (field.box && !['workAuthorized','needsSponsorship','authorizedWithoutSponsorship','willingToRelocate'].includes(verdict.key)) continue;
    if (verdict.missing) {
      if (field.required) {
        const q = question(field);
        missing.set(q.id, q);
      } else if (answer && SEND_FACT_KEYS.includes(verdict.key)) changes.push({ ...field, expected: '' });
    } else if (SEND_FACT_KEYS.includes(verdict.key) && (answer || field.required)) {
      changes.push({ ...field, expected: verdict.expected });
    }
  }
  return { missing: [...missing.values()], changes };
}

function waitingTabs(tabs, parked, keep) {
  const live = tabs.filter(tab => !tab.asleep && parked.has(tab.conversation));
  return live.filter(tab => !keep(tab))
    .sort((a, b) => parked.get(a.conversation).at - parked.get(b.conversation).at)
    .slice(0, Math.max(0, live.length - LIVE_PARKED));
}

function reclaimableTabs(sleepers, groups, held) {
  return sleepers.filter(tab => {
    const group = groups.get(tab.group);
    return group?.kind === 'schedule' && group.endedAt && !held(tab.conversation);
  }).sort((a, b) => a.sleptAt - b.sleptAt);
}

module.exports = { acceptedAnswers, pageKey, factLabel, inspectFacts, question, waitingTabs, reclaimableTabs, LIVE_PARKED };
