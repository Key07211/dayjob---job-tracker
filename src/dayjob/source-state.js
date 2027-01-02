import { label, recentTime } from './format.js';

// Where a job source stands, in words, for Today, the run's record and the search form. t is a (中文, English) picker.
// sourceStates comes with /api/status: { linkedin: { status, retryAt, pendingSearchIds, tabId, … } }.
const WORDS = {
  limited: ['限流中', 'Rate limited'],
  deferred: ['稍后补抓', 'Runs later'],
  waiting: ['等你处理', 'Waiting for you'],
  unavailable: ['暂不可用', 'Not available now'],
  error: ['出错', 'Failed'],
};
export const stateWord = (status, t) => (WORDS[status] ? t(...WORDS[status]) : '');
const again = (at, t) => (at ? t(`${recentTime(at)} 补抓`, `again ${recentTime(at)}`) : '');

// The sources that an enabled search asks and that bring nothing just now.
export function troubled(states, searches, t) {
  const asked = new Set(searches.filter(search => search.enabled).flatMap(search => search.sites));
  return Object.entries(states || {}).filter(([id, state]) => asked.has(id) && WORDS[state?.status]).map(([id, state]) => ({
    id, name: label('site', id), status: state.status, tabId: state.status === 'waiting' ? state.tabId || null : null,
    text: [stateWord(state.status, t), state.status === 'waiting' ? '' : again(state.retryAt, t)].filter(Boolean).join(' · '),
  }));
}
// What the user has closed stays closed until something about it changes. A new retry time alone is no news.
export const troubleStamp = list => list.map(item => `${item.id}:${item.status}`).sort().join();

// A run's entries as rows. A site that limits Dayjob leaves one row, with the searches it held back counted in it.
// Entries from before 0.94 have no status: they are left as they are.
export function runRows(detail = []) {
  const held = new Map();
  const rows = [];
  for (const entry of detail) {
    if (entry.status !== 'deferred' && entry.status !== 'limited') { rows.push({ entry, held: 0 }); continue; }
    const row = held.get(entry.site);
    if (!row) { const next = { entry, held: entry.status === 'deferred' ? 1 : 0 }; held.set(entry.site, next); rows.push(next); continue; }
    if (entry.status === 'deferred') row.held += 1;
    else if (row.entry.status === 'deferred') row.entry = entry;
    else rows.push({ entry, held: 0 });
  }
  return rows;
}
export const isFailed = entry => (entry.status ? entry.status === 'error' : Boolean(entry.error));
export const isHeld = entry => ['limited', 'deferred', 'waiting', 'unavailable'].includes(entry.status);
export const rowName = (entry, held) => {
  const name = entry.companyId || !entry.site ? entry.source : label('site', entry.site);
  return entry.searchName && !held ? `${name} · ${entry.searchName}` : name;
};
export function rowText(entry, held, t) {
  const found = entry.found === null || entry.found === undefined ? ''
    : `${t(`${entry.found} 个`, `${entry.found} found`)}${entry.new ? t(`，${entry.new} 个新`, `, ${entry.new} new`) : ''}${entry.closed ? t(`，${entry.closed} 个已下线`, `, ${entry.closed} closed`) : ''}`;
  return [entry.status === 'ok' || (isHeld(entry) && !entry.found) ? '' : found, stateWord(entry.status, t),
    held ? t(`${held} 个搜索没跑`, `${held} ${held === 1 ? 'search' : 'searches'} held back`) : '', isHeld(entry) ? again(entry.retryAt, t) : '', entry.status === 'ok' ? found : ''].filter(Boolean).join(' · ');
}
