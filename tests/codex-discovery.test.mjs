import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCodexCliProvider, detectCodex } from '../server/jobs/scoring/codex-cli.mjs';
import { createAgentPrompt, restrictedCodex } from '../server/assistant/engine-agent.mjs';

function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-discovery-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const env = { USERPROFILE: home, LOCALAPPDATA: home, APPDATA: path.join(home, 'roaming') };
  const bin = path.win32.join(home, 'OpenAI', 'Codex', 'bin');
  const native = file => file.replaceAll('\\', path.sep);
  const fsImpl = {
    existsSync: file => fs.existsSync(native(file)),
    readdirSync: (dir, opts) => fs.readdirSync(native(dir), opts),
  };
  const versions = new Map();
  const calls = [];
  function install(file, version) {
    fs.mkdirSync(path.dirname(native(file)), { recursive: true });
    fs.writeFileSync(native(file), '');
    versions.set(file, version);
    return file;
  }
  const copy = (dir, version) => install(path.win32.join(bin, dir, 'codex.exe'), version);
  const state = { time: 0, signedIn: true, configured: '' };
  function run(command, args, options, done) {
    const file = command.replace(/^"|"$/g, '');
    calls.push({ file, args });
    if (args[0] === '--version') {
      const version = versions.get(file);
      return done(version ? null : Error('unavailable'), version ? 'codex-cli ' + version : '', '');
    }
    if (args[0] === 'exec') return done(null, '--ignore-user-config --ephemeral --sandbox --json --output-schema', '');
    if (args[0] === 'features') return done(null, args.slice(2).filter(s => s !== '--disable').map(s => s + ' stable false').join('\r\n'), '');
    if (args[0] === 'login') return state.signedIn ? done(null, '', 'Logged in using ChatGPT') : done(Error(), '', 'Not logged in');
    done(Error('unexpected invocation'));
  }
  const options = { id: 'codex-cli', getSettings: () => ({ ai: { codexCommand: state.configured } }),
    platform: 'win32', env, run, fsImpl, clock: () => state.time };
  return { env, home, state, calls, options, install, copy, versions, remove: file => fs.unlinkSync(native(file)) };
}

test('configured path falls through in priority order, stopping before desktop discovery on any success', async t => {
  const { home, env, install, copy, options, calls, versions } = fixture(t);
  const configured = install(path.join(home, 'selected.exe'), null);
  env.CODEX_BIN = install(path.join(home, 'override.exe'), null);
  const npm = install(path.win32.join(env.APPDATA, 'npm', 'codex.cmd'), null);
  const local = install(path.win32.join(home, '.local', 'bin', 'codex.exe'), null);
  const desktop = copy('', '0.180.0');
  const order = [configured, env.CODEX_BIN, npm, local, 'codex.exe', 'codex.cmd', desktop];
  for (const [index, winner] of order.entries()) {
    calls.length = 0;
    versions.set(winner, '0.1.0');
    assert.equal((await detectCodex(configured, options)).command, winner);
    assert.deepEqual(calls.map(c => c.file), order.slice(0, index + 1));
    assert.ok(calls.every(c => c.args.join(' ') === '--version'));
    versions.delete(winner);
  }
});

test('desktop copies compete by numeric release and prerelease, ignoring broken or unversioned copies', async t => {
  const { options, copy, versions, calls } = fixture(t);
  const base = copy('', '0.130.0-alpha.5');
  copy('a', '0.130.0');
  copy('b', '0.99.9');
  copy('c', '0.180.0-alpha.5');
  const latest = copy('d', '0.180.0-alpha.5.1');
  copy('e', null);
  copy('f', 'unknown');
  copy('g/nested', '9.0.0');
  assert.equal((await detectCodex('', options)).command, latest);
  assert.equal(calls.length, 2 + 7);
  const next = copy('h', '0.180.0-alpha.10');
  assert.equal((await detectCodex('', options)).command, next);
  versions.set(base, '0.180.0');
  assert.equal((await detectCodex('', options)).command, base);
  versions.set(next, '0.181.0-alpha.1');
  assert.equal((await detectCodex('', options)).command, next);
  assert.equal((await detectCodex('', { ...options, platform: 'linux' })).available, false);
});

for (const [label, make] of [['scoring', createCodexCliProvider], ['assistant', createAgentPrompt]]) {
  test(label + ' shares a lookup, retries a miss and a signed-out login after three seconds', async t => {
    const { options, state, calls, install, home } = fixture(t);
    const provider = make(options);
    const batch = () => Promise.all(Array.from({ length: 12 }, () => provider.status()));
    const count = arg => calls.filter(call => call.args[0] === arg).length;
    assert.ok((await batch()).every(s => !s.available && !s.signedOut));
    assert.equal(count('--version'), 2);
    options.env.CODEX_BIN = install(path.join(home, 'added.exe'), '0.180.0');
    state.signedIn = false;
    state.time += 2999;
    assert.equal((await provider.status()).signedOut, undefined);
    assert.equal(count('--version'), 2);
    state.time++;
    assert.ok((await batch()).every(s => !s.available && s.signedOut));
    assert.equal(count('login'), 1);
    state.signedIn = true;
    state.time += 2999;
    assert.equal((await provider.status()).signedOut, true);
    assert.equal(count('login'), 1);
    state.time++;
    assert.ok((await batch()).every(s => s.available && !s.signedOut));
    assert.equal(count('login'), 2);
    assert.equal(count('--version'), 4);
  });

  test(label + ' immediately replaces a vanished absolute path and respects a changed setting', async t => {
    const { options, state, calls, install, home, remove, copy } = fixture(t);
    const provider = make(options);
    const first = copy('first', '0.1.0');
    assert.equal((await provider.status()).available, true);
    await provider.status();
    remove(first);
    const second = copy('second', '0.2.0');
    assert.equal((await provider.status()).available, true);
    state.configured = install(path.join(home, 'third.exe'), '0.3.0');
    assert.equal((await provider.status()).available, true);
    assert.deepEqual(calls.filter(c => c.args[0] === 'login').map(c => c.file), [first, second, state.configured]);
  });
}

test('one assistant caller can cancel without interrupting another waiting for the same probe', async t => {
  const { options, install, home, state, calls } = fixture(t);
  state.configured = install(path.join(home, 'agent.exe'), '0.180.0');
  const started = Promise.withResolvers();
  const proceed = Promise.withResolvers();
  const provider = createAgentPrompt({ ...options, run(file, args, opts, done) {
    started.resolve(opts.signal);
    proceed.promise.then(() => options.run(file, args, opts, done));
  } });
  const controller = new AbortController();
  const a = provider.status(controller.signal);
  const probe = await started.promise;
  const b = provider.status();
  controller.abort(Error('stopped'));
  await assert.rejects(a, /stopped/);
  assert.equal(probe.aborted, false);
  proceed.resolve();
  assert.equal((await b).available, true);
  assert.equal(calls.filter(c => c.args[0] === '--version').length, 1);
});

test('the restrictions require every help flag and an explicit false for every requested feature', async t => {
  const { home, install, options } = fixture(t);
  const file = install(path.join(home, 'agent.exe'), '0.180.0');
  assert.equal(await restrictedCodex(file, options.run), true);
  for (const [action, change] of [['exec', s => s.replace('--json', '')], ['features', s => s.replace('false', 'true')],
    ['features', s => s.split('\r\n').slice(1).join('\r\n')]]) {
    assert.equal(await restrictedCodex(file, (cmd, args, opts, done) =>
      options.run(cmd, args, opts, (err, out, diag) => done(err, args[0] === action ? change(out) : out, diag))), false);
  }
});
