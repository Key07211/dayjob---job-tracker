import test from 'node:test';
import assert from 'node:assert/strict';
import { backendClient } from '../desktop/backend-client.cjs';

test('desktop port exposes minimal preferences, explicit attachment promises and a single shutdown', async () => {
  let closes = 0;
  const port = backendClient({
    repo: { getSettings: () => ({ language: 'zh', desktop: { openAtLogin: true, closeToTray: false }, updates: { autoCheck: true }, apiKeys: ['test'] }),
      languageChosen: () => false, getResumeFile: id => ({ id }), listResumes: () => [{ name: 'test.pdf' }] },
    transcripts: { list: () => [], pick: () => ({ transcripts: [] }) },
    close() { closes++; }
  });
  assert.deepEqual(port.preferences(), { language: null, desktop: { openAtLogin: true, closeToTray: false }, autoCheck: true });
  assert.deepEqual(port.fileNames(), ['test.pdf']);
  assert.equal(port.repo, undefined);
  assert.deepEqual(await port.resumes.file('sample'), { id: 'sample' });
  assert.deepEqual(await port.transcripts.pick({}), { transcripts: [] });
  assert.equal(port.close(), port.close());
  await port.close();
  assert.equal(closes, 1);
});

test('a Windows shim in a spaced directory is detected before PATH fallback', { skip: process.platform !== 'win32' }, async t => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const os = await import('node:os');
  const { detectCommand } = await import('../server/jobs/scoring/cli-process.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'test shim '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cmd = path.join(dir, 'synthetic.cmd');
  fs.writeFileSync(cmd, '@echo off\r\necho synthetic-1\r\n');
  assert.deepEqual(await detectCommand([cmd]), { available: true, command: cmd, version: 'synthetic-1' });
});
