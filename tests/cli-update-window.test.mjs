import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import vm from 'node:vm';
import { EventEmitter } from 'node:events';
import { registerCliUpdate, launchCliUpdate, terminalEnvironment } from '../desktop/cli-update.cjs';
import { installPlan } from '../server/cli-updates.mjs';
import { windowsLaunch } from '../desktop/claude-login.cjs';

const file = 'C:\\Users\\李 花\\Dayjob\\cli-update.cmd';
const executable = 'C:\\Users\\李 花\\.local\\bin\\claude.exe';
const update = { id: 'claude-cli', name: 'Claude Code', command: executable, args: ['update'], copy: '"' + executable + '" update', method: 'self' };

function terminal() {
  const attempts = [];
  const options = { file, platform: 'win32', minimized: true,
    environment: async () => ({ Path: 'machine;user' }),
    write(name, script) { attempts.push({ name, script }); },
    spawn(command, args, opts) {
      Object.assign(attempts.at(-1), { command, args, opts });
      const child = new EventEmitter();
      setImmediate(() => child.emit('spawn'));
      return child;
    } };
  return { attempts, options };
}

test('the shared terminal preserves both sign-in messages and the exact command', () => {
  for (const typeLogin of [false, true]) {
    const { script, args } = windowsLaunch({ command: 'claude.exe', args: typeLogin ? [] : ['auth', 'login'], file, typeLogin });
    assert.equal(script, ['@echo off', 'chcp 65001 >nul', 'title Claude Code',
      typeLogin ? 'echo Type /login and press Enter, then finish signing in in the browser.' : 'echo Finish signing in to Claude Code in the browser that opens.',
      'echo Dayjob sees the new sign-in by itself. You can close this window afterwards.',
      'echo.', typeLogin ? '"claude.exe"' : '"claude.exe" auth login', ''].join('\r\n'));
    assert.equal(args[3], `"start "Claude Code" cmd.exe /d /s /k ""${file}"""`);
  }
});

test('the visible update stays open with the same shell line as the API, including spaces and Chinese', async () => {
  const { attempts, options } = terminal();
  const virtual = { platform: 'win32', env: { USERPROFILE: 'C:\\Users\\李 花' },
    fsImpl: { realpathSync: file => file, existsSync: () => true, readFileSync: () => '' } };
  for (const [id, target, command] of [
    ['claude-cli', executable, update.copy],
    ['claude-cli', 'C:\\node_modules\\@anthropic-ai\\claude-code\\cli.js', 'npm install -g @anthropic-ai/claude-code@latest'],
    ['codex-cli', 'C:\\node_modules\\@openai\\codex\\cli.js', 'npm install -g @openai/codex@latest'],
    ['gemini-cli', 'C:\\node_modules\\@google\\gemini-cli\\index.js', 'npm install -g @google/gemini-cli@latest'],
    ['claude-cli', 'C:\\WinGet\\Links\\claude.exe', 'winget upgrade Anthropic.ClaudeCode'],
    ['antigravity-cli', 'C:\\李 花\\agy.cmd', '"C:\\李 花\\agy.cmd" update'],
  ]) {
    const plan = await installPlan(id, target, virtual);
    assert.deepEqual(await launchCliUpdate({ ...plan, name: update.name }, options), { launched: true, copy: command });
    const attempt = attempts.at(-1);
    assert.equal(attempt.name, file);
    const expected = command.includes('.cmd') || command.startsWith('npm ') ? 'call ' + command : command;
    assert.deepEqual(attempt.script.split('\r\n').slice(-3), [expected, '>"%~dp0exit-code" echo %ERRORLEVEL%', '']);
    assert.match(attempt.script, /Dayjob reads the new version by itself/);
    assert.deepEqual(attempt.args, ['/d', '/s', '/c', `"start "Update Claude Code" /min cmd.exe /d /s /k ""${file}"""`]);
    assert.equal(attempt.opts.env.Path, 'machine;user');
    assert.equal(attempt.opts.windowsHide, true);
    assert.equal(attempt.opts.windowsVerbatimArguments, true);
  }
  await launchCliUpdate(update, { ...options, minimized: false });
  assert.doesNotMatch(attempts.at(-1).args[3], /\/min/);
  assert.equal(attempts.at(-1).opts.windowsHide, false);
});

test('the update batch records the actual exit code of a local shim and npm without opening a window', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob 更新 '));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, 'cli-updates', update.id);
  const script = path.join(cwd, 'cli-update.cmd');
  const { attempts, options } = terminal();
  for (const [command, code] of [[path.join(dir, 'stand-in.cmd'), 17], ['npm', 0], ['npm', 23]]) {
    fs.writeFileSync(command === 'npm' ? path.join(dir, 'npm.cmd') : command, '@exit /b ' + code + '\r\n');
    attempts.push({});
    const result = await launchCliUpdate({ ...update, command }, { file: script, platform: 'win32', minimized: true,
      spawn: options.spawn, environment: options.environment });
    assert.equal(result.launched, true);
    assert.equal(attempts.at(-1).opts.windowsHide, true);
    const batch = fs.readFileSync(script, 'utf8');
    assert.match(batch, /call .+ update\r\n>"%~dp0exit-code" echo %ERRORLEVEL%\r\n$/);
    if (process.platform === 'win32') {
      // Execute only the generated batch in the hidden test process. No start, real npm or network.
      const run = spawnSync(process.env.ComSpec, ['/d', '/c', 'cli-update.cmd'], {
        cwd, windowsHide: true, encoding: 'utf8', timeout: 5000,
        env: { SystemRoot: process.env.SystemRoot, Path: dir + ';' + path.join(process.env.SystemRoot, 'System32'), PATHEXT: '.COM;.EXE;.BAT;.CMD' },
      });
      assert.ifError(run.error);
      assert.equal(fs.readFileSync(path.join(cwd, 'exit-code'), 'utf8'), code + '\r\n', run.stderr);
    }
  }
});

test('unsafe executable or data paths never write or start a terminal, and failures return the command', async () => {
  const { attempts, options } = terminal();
  for (const bad of '&^%!"\r\n') {
    const command = update.command.replace('李', bad);
    const copy = update.copy.replace('李', bad);
    assert.deepEqual(await launchCliUpdate({ ...update, command, copy }, options), { launched: false, refused: true, copy });
    assert.equal((await launchCliUpdate(update, { ...options, file: file.replace('李', bad) })).refused, true);
  }
  assert.deepEqual(await launchCliUpdate(update, { ...options, platform: 'linux' }), { launched: false, copy: update.copy });
  assert.deepEqual(await launchCliUpdate(update, { ...options, write() { throw Error('denied'); } }),
    { launched: false, failed: true, copy: update.copy });
  assert.equal(attempts.length, 0);
});

test('registry PATH overrides stale Path in machine then user order without inserting registry text in the script', async () => {
  const env = { SystemRoot: 'C:\\Windows', Path: 'stale', PATH: 'old', other: 'preserved' };
  const result = await terminalEnvironment(env, (shell, args, opts, done) => {
    assert.equal(opts.windowsHide, true);
    assert.match(shell, /powershell\.exe$/);
    assert.match(args.at(-1), /'Machine'[\s\S]*'User'/);
    done(null, 'C:\\Node & tools\r\nD:\\李 花\\npm\r\n');
  });
  assert.deepEqual(result, { SystemRoot: 'C:\\Windows', Path: 'C:\\Node & tools;D:\\李 花\\npm', other: 'preserved' });
  assert.equal(env.Path, 'stale');
});

test('only a verified press supplies an id to the backend, and smoke records without launching', async () => {
  const sender = {}, processEnv = {}, calls = [], launches = [], recorded = [];
  const handlers = new Map();
  const options = { ipcMain: { handle: (name, handler) => handlers.set(name, handler) }, processEnv,
    verifiedSender(event) { if (event !== sender) throw Error('untrusted'); },
    dataDir: 'stand-in', plan: id => { calls.push(id); return id === update.id ? update : null; },
    launch(plan, opts) { launches.push([plan, opts]); return { launched: true, copy: plan.copy }; } };
  registerCliUpdate(options);
  let bridge;
  vm.runInNewContext(fs.readFileSync(new URL('../desktop/preload.cjs', import.meta.url), 'utf8'), {
    process: { platform: 'win32' },
    require: () => ({
      contextBridge: { exposeInMainWorld(key, api) { bridge = api; } },
      ipcRenderer: { invoke: (name, ...args) => {
        assert.equal(args.length, 1);
        return handlers.get(name)(sender, ...args);
      } },
    }),
  });
  assert.deepEqual(calls, []);
  assert.deepEqual(launches, []);
  await assert.rejects(handlers.get('dayjob:update-cli')({}, update.id), /untrusted/);
  processEnv.PORTABLE_EXECUTABLE_DIR = 'portable';
  await assert.rejects(bridge.updateCli(update.id), /Install Dayjob/);
  delete processEnv.PORTABLE_EXECUTABLE_DIR;
  assert.deepEqual(calls, []);
  for (const id of ['other', '__proto__', { id: update.id, command: 'bad' }, null]) {
    assert.deepEqual(await bridge.updateCli(id), { launched: false, refused: true, copy: '' });
  }
  assert.deepEqual(launches, []);
  assert.deepEqual(await bridge.updateCli(update.id, 'untrusted'), { launched: true, copy: update.copy });
  assert.deepEqual(launches, [[update, { file: path.join('stand-in', 'cli-updates', update.id, 'cli-update.cmd') }]]);
  registerCliUpdate({ ...options, record: plan => recorded.push(plan) });
  await bridge.updateCli(update.id);
  assert.deepEqual(recorded, [update]);
  assert.equal(launches.length, 1);
});
