import test from 'node:test';
import assert from 'node:assert/strict';
import { WATCH, byHand, isNewest, progress, versionLine } from '../src/dayjob/settings/cli-updates.js';

const zh = a => a;
const en = (a, b) => b;
const claude = { id: 'claude-cli', name: 'Claude Code', version: '2.1.307', method: 'self', command: 'claude update', busy: false };

test('a row shows the version until 更新 is pressed, then the new version once it answers', () => {
  assert.equal(progress(claude, undefined), '');
  assert.equal(versionLine(claude, '', zh), '版本 2.1.307');
  const run = { from: '2.1.307', launched: true, until: 1000 + WATCH };
  assert.equal(progress(claude, run, 1000), 'running');
  assert.equal(versionLine(claude, 'running', zh), '正在更新…');
  const newer = { ...claude, version: '2.1.358' };
  assert.equal(progress(newer, run, 2000), 'done');
  assert.equal(versionLine(newer, 'done', en), 'Updated to 2.1.358');
});

test('the button goes once there is nothing newer, and comes back when the update failed', () => {
  const run = { from: '2.1.307', at: 1000, launched: true, until: 1000 + WATCH };
  assert.equal(isNewest(claude, ''), false);
  assert.equal(isNewest({ ...claude, current: true }, ''), true);
  assert.equal(isNewest({ ...claude, version: '2.1.358' }, 'done'), true);
  // The terminal said there was nothing to fetch.
  const same = { ...claude, ended: { at: 5000, code: 0 } };
  assert.equal(progress(same, run, 6000), 'same');
  assert.equal(isNewest(same, 'same'), true);
  assert.equal(progress({ ...claude, current: true }, run, 2000), 'same');
  // An earlier one's end says nothing of this one.
  assert.equal(progress({ ...claude, ended: { at: 900, code: 0 } }, run, 2000), 'running');
  const failed = { ...claude, ended: { at: 5000, code: 1 } };
  assert.equal(progress(failed, run, 6000), 'failed');
  assert.equal(isNewest(failed, 'failed'), false);
  assert.equal(versionLine(failed, 'failed', zh), '版本 2.1.307，更新没有完成');
});

test('one that was the newest already goes back to its version, and is not looked at for ever', () => {
  assert.equal(progress(claude, { from: '2.1.307', launched: true, until: 1000 }, 1001), '');
});

test('a version that cannot be read for a moment is not taken for an update', () => {
  assert.equal(progress({ ...claude, version: '' }, { from: '2.1.307', launched: true, until: 1000 }, 500), 'running');
});

test('where no terminal could be opened the row shows the command', () => {
  assert.equal(progress(claude, { from: '2.1.307', launched: false, copy: 'claude update' }), 'copy');
  assert.equal(versionLine(claude, 'copy', zh), '版本 2.1.307');
});

test('a copy that Dayjob has no command for says who updates it', () => {
  assert.equal(byHand({ method: 'desktop' }, zh), '随桌面版更新');
  assert.equal(byHand({ method: 'unknown' }, en), 'Update by hand');
  assert.equal(versionLine({ version: '' }, '', en), 'Version unknown');
});

test('a later version that is out stands beside the installed one', () => {
  assert.equal(versionLine({ ...claude, newer: '2.1.358' }, '', zh), '版本 2.1.307，新版本 2.1.358');
  assert.equal(versionLine({ ...claude, newer: '2.1.358' }, '', en), 'Version 2.1.307, 2.1.358 is out');
  assert.equal(versionLine({ ...claude, newer: '' }, '', zh), '版本 2.1.307');
});
