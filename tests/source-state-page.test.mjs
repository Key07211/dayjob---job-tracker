import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { transformSync } from 'esbuild';

registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: transformSync(fs.readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'esm' }).code };
  },
});
const { failures, isHeld, rowName, rowText, runRows, troubleStamp, troubled } = await import('../src/dayjob/source-state.js');
const zh = (chinese, english) => chinese;
const en = (chinese, english) => english;
const soon = new Date(); soon.setHours(23, 5, 0, 0);
const at = soon.toISOString();
const entry = patch => ({ source: 'Analyst · linkedin', site: 'linkedin', searchId: 's1', searchName: 'Analyst', companyId: null, status: 'ok',
  requests: 6, raw: 20, filtered: 3, known: 14, new: 3, found: 17, reason: null, retryAt: null, warnings: [], ...patch });
const held = patch => entry({ requests: null, raw: null, filtered: null, known: null, new: null, found: null, retryAt: at, ...patch });

test('Today names the sources that are not done, what is left and when they go on', () => {
  const searches = [{ enabled: true, sites: ['linkedin', 'indeed', 'glassdoor'] }, { enabled: false, sites: ['zip_recruiter'] }];
  const states = { linkedin: { status: 'limited', retryAt: at, leftSearches: 11, leftDetails: 0 }, indeed: { status: 'ok' }, glassdoor: { status: 'unavailable' }, zip_recruiter: { status: 'error' } };
  const list = troubled(states, searches, zh);
  assert.deepEqual(list.map(item => item.id), ['linkedin', 'glassdoor']);
  assert.match(list[0].text, /^限流中 · 还剩 11 条搜索 · .*23:05 继续$/);
  assert.match(troubled(states, searches, en)[0].text, /^Rate limited · 11 searches left · goes on .*23:05$/);
  assert.match(troubled({ linkedin: { status: 'spread', retryAt: at, leftSearches: 0, leftDetails: 1 } }, searches, en)[0].text, /^In batches · 1 job without a description · goes on/);
  // Closing it holds until a source's state changes, not for each new retry time.
  const later = troubled({ ...states, linkedin: { ...states.linkedin, leftSearches: 4, retryAt: null } }, searches, zh);
  assert.equal(troubleStamp(later), troubleStamp(list));
  assert.notEqual(troubleStamp(troubled({ ...states, linkedin: { status: 'spread' } }, searches, zh)), troubleStamp(list));
  assert.deepEqual(troubled(undefined, searches, zh), []);
});

test('a site that waits for the user\'s check says so and names its page', () => {
  const searches = [{ enabled: true, sites: ['glassdoor', 'google'] }];
  const list = troubled({ glassdoor: { status: 'waiting', tabId: 7, leftSearches: 2 }, google: { status: 'unavailable', tabId: 9 } }, searches, zh);
  assert.deepEqual(list.map(item => [item.id, item.tabId]), [['glassdoor', 7], ['google', null]]);
  assert.equal(list[0].text, '等你完成验证 · 还剩 2 条搜索');
  const row = runRows([held({ site: 'glassdoor', status: 'waiting', retryAt: null, reason: 'check' })])[0];
  assert.ok(isHeld(row));
  assert.match(rowText(row, en), /Waiting for you to pass a check/);
  // The searches behind the check only wait for it; with no tab to read in, that is no rate limit.
  const behind = runRows([held({ site: 'glassdoor', engine: 'browser', status: 'waiting' }), held({ site: 'glassdoor', engine: 'browser', status: 'deferred' })])[0];
  assert.equal(behind.status, 'waiting');
  assert.match(rowText(runRows([held({ site: 'google', engine: 'browser', status: 'deferred', retryAt: null })])[0], zh), /标签页满了，下次再抓/);
});

test('a run has one row per source, its searches added up', () => {
  const rows = runRows([entry({}), entry({ searchId: 's2', new: 1, known: 16, warnings: ['slow'] }), held({ searchId: 's3', status: 'limited', reason: 'HTTP 429' }),
    held({ searchId: 's4', status: 'deferred' }), entry({ site: 'indeed', source: 'Analyst · indeed' })]);
  assert.deepEqual(rows.map(row => [rowName(row, zh), isHeld(row), row.reason]), [['LinkedIn · 2/4', true, 'HTTP 429'], ['Indeed', false, null]]);
  assert.match(rowText(rows[0], zh), /^请求 12 · 原始 40 · 筛掉 6 · 已见过 30 · 新增 4 · 限流中 · 还剩 2 条搜索 · .*23:05 继续$/);
  assert.equal(rowText(rows[1], en), '6 requests · 20 listed · 3 filtered out · 14 known · 3 new');
  assert.deepEqual(rows[0].warnings, ['slow']);
  // The ones behind the limit may come first, and a batch that is only full is no limit.
  assert.equal(runRows([held({ status: 'deferred' }), held({ status: 'limited', reason: 'HTTP 999' })])[0].reason, 'HTTP 999');
  assert.match(rowText(runRows([entry({}), held({ status: 'spread' })])[0], zh), /分批抓取 · 还剩 1 条搜索/);
});

test('followed companies share a row, and one that failed is named', () => {
  const board = patch => entry({ source: 'Example Co', site: 'lever', companyId: 'c1', searchId: null, searchName: null, requests: 1, raw: null, filtered: null, known: null, found: 2, new: 0, closed: 1, ...patch });
  const rows = runRows([board({}), board({ companyId: 'c2', source: 'Other Co', site: 'ashby', status: 'error', reason: 'HTTP 404', found: null, new: null, closed: null }), entry({ status: 'error', reason: 'Network error' })]);
  assert.equal(rowName(rows[0], zh), '公司官网 · 1/2');
  assert.equal(rowText(rows[0], zh), '找到 2 · 新增 0 · 1 个已下线');
  assert.deepEqual(rows.map(row => row.errors), [[{ name: 'Other Co', reason: 'HTTP 404' }], [{ name: 'Analyst', reason: 'Network error' }]]);
  assert.equal(failures(rows), 2);
});

test('companies followed by themselves are one line of the run', () => {
  const names = ['Example A', 'Example B', 'Example C', 'Example D', 'Example E', 'Example F'];
  const rows = runRows([entry({}), { ...entry({ site: null, source: 'companies', searchId: null }), kind: 'follow', added: 6, looked: 10, names }]);
  assert.deepEqual(rows.map(row => rowName(row, zh)), ['LinkedIn', '自动关注公司']);
  assert.equal(rowText(rows[1], zh), '新关注 6 家 · 查过 10 家 · Example A、Example B、Example C、Example D、Example E 等');
  assert.equal(rowText(runRows([{ kind: 'follow', status: 'ok', added: 1, looked: 0, names: ['Example A'] }])[0], en), '1 new · Example A');
  assert.equal(isHeld(rows[1]), false);
  assert.equal(failures(rows), 0);
});

test('a run from before 0.94 stays as it was', () => {
  const old = [{ source: 'LinkedIn · Analyst', error: 'HTTP 429', blocked: true }, { source: 'Example Co', found: 4, new: 1 }];
  assert.deepEqual(runRows(old), old.map(item => ({ entry: item })));
  assert.equal(failures(runRows(old)), 1);
  assert.deepEqual(runRows(undefined), []);
});
