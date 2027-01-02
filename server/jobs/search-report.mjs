import fs from 'node:fs';
import path from 'node:path';
import { localDay } from './scheduler.mjs';
import { SITES } from './scrapers/index.mjs';
import { BOARDS } from './scrapers/company-boards.mjs';

const pattern = /^\d{4}-\d\d-\d\d\.md$/;
const labels = new Map([...SITES.map(site => [site.id, site.label]),
  ...Object.entries(BOARDS).map(([site, board]) => [site, board.label]), ['dayjob', 'Dayjob'], ['AI', 'AI']]);
const time = value => value ? new Date(value).toTimeString().slice(0, 5) : '—';
const sum = (rows, field) => rows.reduce((n, row) => n + (row[field] || 0), 0);

// Only fixed labels, times, counts and refusal codes go into the file.
// A source's diagnostics can include account details or a traceback.
export function renderSearchReport({ day, runs, states, language }) {
  const say = (zh, en) => language === 'en' ? en : zh;
  const kinds = { schedule: say('定时搜索', 'Daily'), manual: say('手动搜索', 'Manual'),
    retry: say('重试', 'Retry'), spread: say('分批搜索', 'Spread') };
  const when = value => (localDay(new Date(value)) === day ? '' : localDay(new Date(value)) + ' ') + time(value);
  const rows = Object.values(states);
  const searches = sum(rows, 'leftSearches'), details = sum(rows, 'leftDetails');
  const next = rows.map(row => row.retryAt).filter(Boolean).sort()[0];
  const sites = new Map(), boards = new Set(), read = new Set(), problems = [];
  const follows = [];
  const unfinished = new Set();
  for (const run of runs) {
    for (const entry of run.detail) {
      if (entry.kind === 'follow') { follows.push(entry); continue; }
      // Rows written before per-source details still contribute their totals.
      const site = entry.site || entry.source?.split(' · ').at(-1);
      const label = labels.get(site) || 'Dayjob';
      const at = time(entry.at || run.startedAt);
      const board = entry.companyId || (BOARDS[site] && entry.source);
      const ok = entry.status === 'ok' || !entry.status && !entry.error;
      if (board) {
        boards.add(board);
        if (ok) read.add(board);
      } else if (labels.has(site) && !['dayjob', 'AI'].includes(site)) {
        if (!sites.has(site)) sites.set(site, { all: new Set(), done: new Set(), entries: [] });
        const item = sites.get(site);
        item.entries.push(entry);
        const id = entry.searchId || (!entry.site && entry.source);
        if (id) {
          item.all.add(id);
          if (ok || entry.listDone) item.done.add(id);
        }
      }
      const key = site + '/' + (entry.searchId || board || '');
      if (ok || entry.listDone) unfinished.delete(key);
      else if (entry.status !== 'spread') unfinished.add(key);
      const code = /\b(403|429|999)\b/.exec(entry.reason || '')?.[1];
      let problem;
      if (entry.status === 'limited') problem = say('拒绝了请求', 'refused the request') + (code ? ' (HTTP ' + code + ')' : '');
      else if (entry.status === 'waiting') problem = say('等待你在浏览器中完成验证', 'waiting for you to complete a browser check');
      else if (entry.status === 'unavailable') problem = say('暂时无法读取岗位', 'job listings unavailable');
      else if (entry.cancelled) problem = say('已停止', 'stopped');
      else if (board && !ok) problem = say('未能打开公司招聘页', 'company board did not open');
      else if (entry.error || entry.status === 'error' || entry.warning || entry.warnings?.length) problem = say('读取时出错', 'error while reading results');
      if (problem) {
        if (entry.retryAt) problem += say('，推迟到 ', ', postponed until ') + when(entry.retryAt);
        else if (entry.status === 'limited') problem += say('，下次定时搜索再试', ', postponed until the next daily search');
        problems.push(`- ${at} · ${label} · ${problem}`);
      }
    }
  }
  const partly = searches || details || unfinished.size || runs.at(-1)?.cancelled;
  const status = partly ? say('部分完成', 'Partly finished') : say('已完成', 'Finished');
  const resume = next ? say('继续时间 ', 'Continues at ') + when(next) : rows.some(row => row.status === 'waiting') ? say('验证完成后继续', 'Continues after the check') : partly ? say('下次定时搜索继续', 'Continues at the next daily search') : '';
  const fresh = sum(runs, 'newCount'), scored = sum(runs, 'scored');
  const lines = [
    '# ' + say('搜索日报', 'Search report') + ' · ' + day, '',
    [status, say(`剩余 ${searches} 个搜索、${details} 份描述`, `${searches} searches and ${details} descriptions left`), resume].filter(Boolean).join(' · '), '',
    say(`新增岗位 ${fresh} · 已评分 ${scored} · 等待描述 ${details}`, `New jobs ${fresh} · Scored ${scored} · Waiting for a description ${details}`), '',
    say('| 来源 | 搜索完成/总数 | 请求 | 原始 | 已过滤 | 已知 | 新增 |', '| Source | Searches done/total | Requests | Raw | Filtered | Known | New |'),
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const [site, item] of sites) {
    const counts = ['requests', 'raw', 'filtered', 'known', 'new'].map(field => sum(item.entries, field));
    lines.push(`| ${labels.get(site)} | ${item.done.size}/${item.all.size} | ${counts.join(' | ')} |`);
  }
  lines.push('', say('公司招聘页已读 ', 'Company boards read ') + read.size + '/' + boards.size);
  if (follows.length) {
    const added = sum(follows, 'added'), looked = sum(follows, 'looked'), requests = sum(follows, 'requests');
    lines.push('', say(`自动关注公司 ${added} · 按名称查找 ${looked} · 请求 ${requests}`,
      `Companies followed automatically ${added} · Looked up by name ${looked} · Requests ${requests}`));
  }
  lines.push('', '## ' + say('问题', 'Problems'), '', ...(problems.length ? problems : [say('没有问题', 'No problems')]),
    '', '## ' + say('运行记录', 'Runs'), '');
  for (const run of runs) {
    lines.push(`- ${time(run.startedAt)}–${time(run.finishedAt)} · ${kinds[run.trigger] || kinds.schedule} · ${say('新增 ' + run.newCount, run.newCount + ' new')}`);
  }
  return lines.join('\n') + '\n';
}

export function createSearchReport({ repo, sources, log = console.warn }) {
  const directory = repo.databaseFile && path.join(path.dirname(repo.databaseFile), 'search-reports');
  const files = () => fs.readdirSync(directory, { withFileTypes: true })
    .filter(item => item.isFile() && pattern.test(item.name)).map(item => item.name);
  function latest() {
    if (!directory || !fs.existsSync(directory)) return null;
    try {
      const name = files().sort().at(-1);
      return name ? { day: name.slice(0, 10) } : null;
    } catch { return null; }
  }
  function write(run) {
    if (!directory || !run?.startedAt) return;
    const start = new Date(run.startedAt), day = localDay(start);
    const file = path.join(directory, day + '.md');
    try {
      const text = renderSearchReport({ day, runs: repo.runsOn(start), states: sources.all(), language: repo.getSettings().language });
      fs.mkdirSync(directory, { recursive: true });
      fs.writeFileSync(file + '.tmp', text);
      fs.renameSync(file + '.tmp', file);
      start.setDate(start.getDate() - 30);
      const cutoff = localDay(start);
      for (const name of files()) if (name.slice(0, 10) < cutoff) fs.unlinkSync(path.join(directory, name));
    } catch (error) { log('[dayjob] search report: ' + error.message); }
  }
  return { latest, write };
}
