import { label, recentTime } from './format.js';

// Where a job source stands, in words, for Today, the run's record and the search form. t is a (中文, English) picker.
// sourceStates comes with /api/status: { linkedin: { status, reason, retryAt, leftSearches, leftDetails, … } }.
const WORDS = {
  limited: ['限流中', 'Rate limited'],
  spread: ['分批抓取', 'In batches'],
  waiting: ['等你完成验证', 'Waiting for you to pass a check'],
  deferred: ['标签页满了，下次再抓', 'No free tab, next run'],
  unavailable: ['暂不可用', 'Not available now'],
  error: ['出错', 'Failed'],
};
const HELD = ['limited', 'deferred', 'spread', 'waiting', 'unavailable'];
export const stateWord = (status, t) => (WORDS[status] ? t(...WORDS[status]) : '');
const again = (at, t) => (at ? t(`${recentTime(at)} 继续`, `goes on ${recentTime(at)}`) : '');
const searchesLeft = (count, t) => (count ? t(`还剩 ${count} 条搜索`, `${count} ${count === 1 ? 'search' : 'searches'} left`) : '');
const detailsLeft = (count, t) => (count ? t(`${count} 个岗位缺描述`, `${count} ${count === 1 ? 'job' : 'jobs'} without a description`) : '');
const joined = parts => parts.filter(Boolean).join(' · ');

// The sources that an enabled search asks and that are not done for today.
export function troubled(states, searches, t) {
  const asked = new Set(searches.filter(search => search.enabled).flatMap(search => search.sites));
  return Object.entries(states || {}).filter(([id, state]) => asked.has(id) && WORDS[state?.status]).map(([id, state]) => ({
    id, name: label('site', id), status: state.status, tabId: state.status === 'waiting' ? state.tabId ?? null : null,
    text: joined([stateWord(state.status, t), searchesLeft(state.leftSearches, t), detailsLeft(state.leftDetails, t), again(state.retryAt, t)]),
  }));
}
// What the user has closed stays closed until something about it changes. A new retry time alone is no news.
export const troubleStamp = list => list.map(item => `${item.id}:${item.status}`).sort().join();

// A run's entries, one row per source with its searches added up; the followed companies share one row, and each one
// that failed has its own below it. Entries from before 0.94 have no status: they are left as they are ({ entry }).
export function runRows(detail = []) {
  const rows = [];
  const bySource = new Map();
  for (const entry of detail) {
    if (!entry.status) { rows.push({ entry }); continue; }
    // The companies Dayjob followed by itself in this run.
    if (entry.kind === 'follow') { rows.push({ key: 'follow', follow: entry, status: 'ok', total: 1, done: 1, warnings: [], errors: [] }); continue; }
    const board = Boolean(entry.companyId);
    const key = board ? 'companies' : entry.site || entry.source;
    let row = bySource.get(key);
    if (!row) {
      row = { key, board, name: entry.site && !board ? label('site', entry.site) : entry.source, status: 'ok', total: 0, done: 0, held: 0, retryAt: null,
        reason: null, requests: null, raw: null, filtered: null, known: null, found: null, new: null, closed: null, warnings: [], errors: [] };
      bySource.set(key, row);
      rows.push(row);
    }
    row.total += 1;
    if (entry.status === 'ok') row.done += 1;
    else if (entry.status === 'error') row.errors.push({ name: board ? entry.source : entry.searchName || row.name, reason: entry.reason || entry.error || '' });
    else {
      row.held += 1;
      // "limited" is the one that says why; the searches behind it only wait for it.
      if (row.status === 'ok' || entry.status === 'limited') Object.assign(row, { status: entry.status === 'deferred' && entry.engine !== 'browser' ? 'limited' : entry.status, reason: entry.reason || row.reason });
      row.retryAt ||= entry.retryAt || null;
    }
    for (const field of ['requests', 'raw', 'filtered', 'known', 'found', 'new', 'closed']) {
      if (Number.isFinite(entry[field])) row[field] = (row[field] || 0) + entry[field];
    }
    for (const warning of entry.warnings || []) if (!row.warnings.includes(warning)) row.warnings.push(warning);
  }
  return rows;
}
export const isHeld = row => HELD.includes(row.status);
export const failures = rows => rows.reduce((all, row) => all + (row.entry ? Number(Boolean(row.entry.error)) : row.errors.length), 0);
export const rowName = (row, t) => row.follow ? t('自动关注公司', 'Companies followed') : joined([row.board ? t('公司官网', 'Company boards') : row.name, row.total > 1 || row.board ? `${row.done}/${row.total}` : '']);
export function rowText(row, t) {
  if (row.follow) {
    const { added = 0, looked = 0, names = [] } = row.follow;
    return joined([t(`新关注 ${added} 家`, `${added} new`), looked ? t(`查过 ${looked} 家`, `${looked} looked up`) : '', names.slice(0, 5).join(t('、', ', ')) + (names.length > 5 ? t(' 等', ' and more') : '')]);
  }
  const number = (count, zh, en) => (count === null ? '' : t(`${zh} ${count}`, `${count} ${en}`));
  const counted = row.raw !== null;
  return joined([
    counted ? number(row.requests, '请求', row.requests === 1 ? 'request' : 'requests') : '',
    counted ? number(row.raw, '原始', 'listed') : number(row.found, '找到', 'found'),
    counted ? number(row.filtered, '筛掉', 'filtered out') : '',
    counted ? number(row.known, '已见过', 'known') : '',
    number(row.new, '新增', 'new'),
    row.closed ? t(`${row.closed} 个已下线`, `${row.closed} closed`) : '',
    isHeld(row) ? joined([stateWord(row.status, t), row.status === 'unavailable' ? '' : searchesLeft(row.held, t), again(row.retryAt, t)]) : '',
  ]);
}
