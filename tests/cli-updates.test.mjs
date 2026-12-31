import test from 'node:test';
import assert from 'node:assert/strict';
import { WATCH, byHand, progress, versionLine } from '../src/dayjob/settings/cli-updates.js';

const zh = a => a;
const en = (a, b) => b;
const claude = { id: 'claude-cli', name: 'Claude Code', version: '2.1.307', method: 'self', command: 'claude update', busy: false };

test('a row shows the version until 更新 is pressed, then the new version once it answers', () => {
  assert.equal(progress(claude, undefined), '');
  assert.equal(versionLine(claude, '', zh), '版本 2.1.307');
  const run = { from: '2.1.307', launched: true, until: 1000 + WATCH };
  assert.equal(progress(claude, run, 1000), 'running');
  assert.equal(versionLine(claude, 'running', zh), '终端已打开');
  const newer = { ...claude, version: '2.1.358' };
  assert.equal(progress(newer, run, 2000), 'done');
  assert.equal(versionLine(newer, 'done', en), 'Updated to 2.1.358');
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
