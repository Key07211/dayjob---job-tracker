import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { clock, memoryRepo } from './helpers.mjs';
import { createJobspyUpdates } from '../server/jobs/jobspy-updates.mjs';
import { prepareWheel } from '../server/jobs/jobspy-wheel.mjs';

const DAY = 86400000;
const bundled = { version: '1.5.1', python: '3.12.10', command: 'stand-in' };
async function mockWheel(version, deps = '') {
  const zip = new JSZip();
  zip.file('jobspy/__init__.py', '');
  zip.file('jobspy/__main__.py', 'import sys\nassert sys.argv[1:] == ["--version"]\nprint("' + version + '")\n');
  zip.file('python_jobspy-' + version + '.dist-info/METADATA',
    'Name: python-jobspy\nVersion: ' + version + '\nRequires-Python: >=3.10\n' + deps);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function env(t) {
  const now = clock('2027-01-01T00:00:00Z');
  const { repo, db } = memoryRepo(now);
  t.after(() => db.close());
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wheel-test-'));
  const calls = [], prepared = [], releases = {}, wheels = new Map();
  async function publish(version, age = 3, extra = {}) {
    const filename = 'python_jobspy-' + version + '-py3-none-any.whl';
    const url = 'https://files.pythonhosted.org/packages/' + filename;
    const buffer = await mockWheel(version);
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    releases[version] = [{ filename, url, digests: { sha256 }, packagetype: 'bdist_wheel',
      upload_time_iso_8601: new Date(+now() - age * DAY).toISOString(), ...extra }];
    wheels.set(url, buffer);
  }
  const options = { dataDir, repo, bundled, now, enabled: () => repo.getSettings().jobspy.runner === 'builtin',
    fetch: async (url, options) => {
      calls.push(url);
      assert.equal(options.redirect, 'error');
      if (url === 'https://pypi.org/pypi/python-jobspy/json') return Response.json({ releases });
      assert.ok(wheels.has(url));
      return new Response(wheels.get(url));
    },
    prepare: async ({ version, folder }) => {
      prepared.push(version);
      const file = fs.readFileSync(path.join(folder, 'package.whl'));
      const zip = await JSZip.loadAsync(file);
      assert.ok(zip.file('jobspy/__main__.py'));
      assert.ok(zip.file('python_jobspy-' + version + '.dist-info/METADATA'));
    },
  };
  const create = () => createJobspyUpdates(options);
  return { repo, options, create, now, publish, calls, prepared, releases };
}

test('official stable wheel only, 48 hours, daily single flight, restart, manual rollback and later releases', async t => {
  const { create, now, publish, calls, prepared, repo } = await env(t);
  const updater = create();
  await publish('1.5.2', 1);
  await publish('1.5.3rc1');
  await publish('1.5.4', 7, { yanked: true });
  await publish('1.5.5', 7, { url: 'https://other.test/pkg.whl' });
  await Promise.all([updater.check(), updater.check()]);
  assert.equal(calls.length, 1);
  assert.equal(updater.status().skipped.version, '1.5.2');
  assert.equal(updater.status().canRollback, false);
  now.advance(DAY);
  await updater.check();
  assert.deepEqual(prepared, ['1.5.2']);
  assert.equal(updater.status().previousVersion, '1.5.1');
  const restarted = create();
  assert.equal(restarted.active(), '1.5.2');
  assert.equal(restarted.rollback(), true);
  assert.equal(restarted.active(), '1.5.1');
  now.advance(DAY);
  await restarted.check();
  assert.deepEqual(prepared, ['1.5.2']);
  await publish('1.5.10');
  now.advance(DAY);
  repo.updateSettings({ jobspy: { autoUpdate: false } });
  await restarted.check();
  repo.updateSettings({ jobspy: { autoUpdate: true, runner: 'own' } });
  await restarted.check();
  assert.equal(calls.length, 4);
  repo.updateSettings({ jobspy: { runner: 'builtin' } });
  await restarted.check();
  assert.equal(restarted.active(), '1.5.10');
  assert.deepEqual(prepared, ['1.5.2', '1.5.10']);
});

test('a digest mismatch never executes, a failed dependency check is remembered across restarts', async t => {
  const { now, publish, create, prepared, releases, options } = await env(t);
  await publish('1.5.2');
  const file = releases['1.5.2'][0];
  const hash = file.digests.sha256;
  file.digests.sha256 = '0'.repeat(64);
  let updater = create();
  await updater.check();
  assert.match(updater.status().error, /SHA-256/);
  assert.equal(prepared.length, 0);
  file.digests.sha256 = hash;
  now.advance(DAY);
  options.prepare = async () => { prepared.push('blocked'); throw new Error('Missing dependency: xyz'); };
  updater = create();
  await updater.check();
  assert.match(updater.status().skipped.reason, /Missing dependency/);
  assert.equal(updater.active(), '1.5.1');
  now.advance(DAY);
  await create().check();
  assert.deepEqual(prepared, ['blocked']);
});

test('aggregate regression requires failures from all previously successful boards, excludes refusals, offline and empty results', async t => {
  const { create, publish } = await env(t);
  const updater = create();
  const observe = fn => updater.observe({ search: fn }, updater.active());
  for (const site of ['google', 'glassdoor']) await observe(async () => ({ postings: [{}] })).search(site, {}, {});
  await publish('1.5.2');
  await updater.check();
  for (const issue of ['offline', 'HTTP 403', 'empty', 'broken']) {
    const adapter = observe(async site => {
      if (site === 'google' && issue === 'empty') return { postings: [] };
      throw new Error(site === 'google' ? issue : 'broken');
    });
    await assert.rejects(adapter.search('glassdoor', {}, {}));
    adapter.finish();
    assert.equal(updater.active(), '1.5.2');
    await adapter.search('google', {}, {}).catch(() => {});
    adapter.finish();
    assert.equal(updater.active(), issue === 'broken' ? '1.5.1' : '1.5.2');
  }
});

test('startup failure retries the same search on the previous package immediately', async t => {
  const { create, publish, now } = await env(t);
  const updater = create();
  await publish('1.5.2');
  await updater.check();
  const prior = updater.dir();
  await publish('1.6.0');
  now.advance(DAY);
  await updater.check();
  assert.notEqual(updater.dir(), prior);
  const adapter = updater.observe({ search: async () => { throw Object.assign(new Error('import failed'), { startup: true }); } },
    updater.active(), () => ({ search: async site => ({ site, version: updater.active() }) }));
  assert.deepEqual(await adapter.search('glassdoor', {}, {}), { site: 'glassdoor', version: '1.5.2' });
  assert.equal(updater.dir(), prior);
});

// Also exercised by the isolated interpreter check (a fixture distribution, never the real package).
export async function checkFixtureWheel(command) {
  for (const [req, failure] of [['extra == "mcp"', false], ['', true]]) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'inspect-wheel-'));
    fs.writeFileSync(path.join(folder, 'package.whl'), await mockWheel('1.5.2',
      'Requires-Dist: dayjob-fixture-missing>=1' + (req ? '; ' + req : '') + '\n'));
    const running = prepareWheel({ command, folder, version: '1.5.2' });
    if (failure) await assert.rejects(running, /Missing dependency/);
    else await running;
  }
}
