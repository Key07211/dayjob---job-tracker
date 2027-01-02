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
const { isFailed, isHeld, rowName, rowText, runRows, troubleStamp, troubled } = await import('../src/dayjob/source-state.js');
const { versionNote } = await import('../src/dayjob/settings/JobSpyVersion.jsx');
const zh = (chinese, english) => chinese;
const en = (chinese, english) => english;
const soon = new Date(); soon.setHours(23, 5, 0, 0);
const at = soon.toISOString();
const entry = patch => ({ source: 'linkedin', site: 'linkedin', searchId: 's1', searchName: 'Analyst', companyId: null, status: 'ok', found: 12, new: 3, reason: null, retryAt: null, warnings: [], ...patch });

test('Today names only the sources an enabled search asks that bring nothing just now', () => {
  const searches = [{ enabled: true, sites: ['linkedin', 'indeed', 'google'] }, { enabled: false, sites: ['zip_recruiter'] }];
  const states = { linkedin: { status: 'limited', retryAt: at, tabId: null }, indeed: { status: 'ok' }, google: { status: 'waiting', retryAt: null, tabId: 7 }, zip_recruiter: { status: 'unavailable' } };
  const list = troubled(states, searches, zh);
  assert.deepEqual(list.map(item => [item.id, item.text, item.tabId]), [['linkedin', list[0].text, null], ['google', '等你处理', 7]]);
  assert.match(list[0].text, /^限流中 · .*23:05 补抓$/);
  assert.match(troubled(states, searches, en)[0].text, /^Rate limited · again .*23:05$/);
  // Closing it holds until a source's state changes, not for each new retry time.
  const later = troubled({ ...states, linkedin: { ...states.linkedin, retryAt: new Date(Date.now() + 864e5).toISOString() } }, searches, zh);
  assert.equal(troubleStamp(later), troubleStamp(list));
  assert.notEqual(troubleStamp(troubled({ ...states, google: { status: 'ok' } }, searches, zh)), troubleStamp(list));
  assert.deepEqual(troubled(undefined, searches, zh), []);
});

test('a site that limits Dayjob is one row with the searches it held back, not an error each', () => {
  const held = ['s2', 's3'].map(searchId => entry({ searchId, status: 'deferred', found: null, new: null, retryAt: at }));
  const rows = runRows([entry({ status: 'limited', found: null, new: null, retryAt: at }), ...held, entry({ source: 'indeed', site: 'indeed' })]);
  assert.deepEqual(rows.map(row => [row.entry.site, row.entry.status, row.held]), [['linkedin', 'limited', 2], ['indeed', 'ok', 0]]);
  assert.deepEqual(rows.map(row => [isFailed(row.entry), isHeld(row.entry)]), [[false, true], [false, false]]);
  assert.match(rowText(rows[0].entry, 2, zh), /^限流中 · 2 个搜索没跑 · .*23:05 补抓$/);
  assert.equal(rowName(rows[0].entry, 2), 'LinkedIn');
  assert.equal(rowName(rows[1].entry, 0), 'Indeed · Analyst');
  assert.equal(rowText(rows[1].entry, 0, zh), '12 个，3 个新');
  assert.match(rowText(entry({ status: 'limited', found: 20, new: 2 }), 0, en), /^20 found, 2 new · Rate limited$/);
  // The held ones first, or alone: still one row.
  assert.deepEqual(runRows([held[0], entry({ status: 'limited' }), held[1]]).map(row => [row.entry.status, row.held]), [['limited', 2]]);
  assert.deepEqual(runRows(held).map(row => row.held), [2]);
});

test('a run from before 0.94 stays as it was', () => {
  const old = [{ source: 'LinkedIn · Analyst', error: 'HTTP 429', blocked: true }, { source: 'Example Co', found: 4, new: 1 }];
  assert.deepEqual(runRows(old), old.map(item => ({ entry: item, held: 0 })));
  assert.deepEqual(old.map(isFailed), [true, false]);
  assert.deepEqual(runRows(undefined), []);
});

test('the JobSpy version says when it was checked and what was passed over', () => {
  assert.equal(versionNote({ version: '1.5.1', lastCheckedAt: null, skipped: null, error: null }, zh), '');
  assert.match(versionNote({ lastCheckedAt: at, skipped: { version: '1.5.2', reason: 'self-check failed' } }, en), /^Checked .*23:05 · 1\.5\.2 not used: self-check failed$/);
});
