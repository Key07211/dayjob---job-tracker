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

function inspectFacts(fields, profile) {
  const missing = new Map(), changes = [];
  for (const field of fields) {
    const label = factLabel(field);
    if (!label || field.secret || humanWords(label)) continue;
    const answer = String(field.answer || '').trim();
    const verdict = factVerdict(field, answer, profile, { kept: true });
    if (!verdict || verdict.ok) continue;
    if (field.box && !['workAuthorized','needsSponsorship','authorizedWithoutSponsorship','willingToRelocate'].includes(verdict.key)) continue;
    if (verdict.missing) {
      if (answer && field.byUser) continue;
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

module.exports = { factLabel, inspectFacts, question, waitingTabs, reclaimableTabs, LIVE_PARKED };
