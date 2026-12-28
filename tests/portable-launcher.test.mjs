import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { quotedLauncher } from '../scripts/package-win.cjs';

test('portable executable is one quoted path and the original argument list stays outside it', () => {
  const require = createRequire(import.meta.url);
  const cli = require.resolve('electron-builder/cli.js');
  const nsis = createRequire(cli)('app-builder-lib/out/targets/nsis/nsisUtil');
  const file = path.join(nsis.nsisTemplatesDir, 'portable.nsi');
  const original = fs.readFileSync(file,'utf8');
  const source = quotedLauncher(original);
  const line = source.split(/\r?\n/).find(s => s.trim().startsWith('ExecWait'));
  assert.equal(line.trim(), 'ExecWait \'"$INSTDIR\\${APP_EXECUTABLE_FILENAME}" $R0\' $0');
  assert.equal(quotedLauncher(source), source);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
});
