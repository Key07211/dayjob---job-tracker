import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { createCliUpdates, installPlan } from '../server/cli-updates.mjs';
import { createCliEngine } from '../server/assistant/engine-cli.mjs';
import { createClaudeCliProvider } from '../server/jobs/scoring/claude-cli.mjs';
import { createReviewer } from '../server/review/provider.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { backendClient } from '../desktop/backend-client.cjs';

const claude = 'claude-cli', codex = 'codex-cli', gemini = 'gemini-cli', agy = 'antigravity-cli';
const empty = { method: 'unknown', command: '' };
const desktop = { method: 'desktop', command: '' };
const winget = { method: 'winget', command: 'winget upgrade Anthropic.ClaudeCode' };
const self = file => ({ method: 'self', command: `"${file}" update` });
const npm = pkg => ({ method: 'npm', command: `npm install -g ${pkg}@latest` });

function fixture(platform = 'win32') {
  const windows = platform === 'win32';
  const { join } = windows ? path.win32 : path.posix;
  const home = windows ? 'C:\\Users\\李 花' : '/home/李 花';
  const bin = join(home, '.local', 'bin');
  const env = { HOME: home, USERPROFILE: home, LOCALAPPDATA: join(home, 'Local'), PATH: bin };
  const versions = new Map(), shims = new Map(), links = new Map(), calls = [];
  const fsImpl = {
    existsSync: file => versions.has(file) || links.has(file) || shims.has(file),
    realpathSync: file => links.get(file) || file,
    readFileSync: file => shims.get(file) || '',
    readdirSync: () => [],
  };
  const ai = {};
  const state = { help: 'Commands:\n  update  Update Codex\n  help' };
  const options = {
    env, platform, fsImpl, fetch: null, getSettings: () => ({ ai }),
    run(cmd, args, opts, done) {
      const file = cmd.replace(/^"|"$/g, '');
      calls.push([file, ...args]);
      if (args.join() === '--help') return done(null, state.help, '');
      if (args.join() === '--version' && versions.has(file)) return done(null, versions.get(file), '');
      done(Error('unavailable'));
    },
  };
  return { bin, home, env, ai, versions, shims, links, calls, state, options, join,
    async plan(id, file) {
      const { method, copy } = await installPlan(id, file, options);
      return { method, command: copy };
    } };
}

for (const platform of ['win32', 'linux']) {
  test(platform + ' classifies native, npm, standalone and unknown installs by target', async () => {
    const { bin, home, versions, links, shims, calls, state, join, plan } = fixture(platform);
    const windows = platform === 'win32';
    const exe = name => join(bin, name + (windows ? '.exe' : ''));
    const native = exe('claude');
    assert.deepEqual(await plan(claude, native), empty);
    const folder = join(home, '.local', 'share', 'claude', 'versions');
    versions.set(folder, '');
    if (!windows) links.set(native, join(folder, '2.1.1'));
    assert.deepEqual(await plan(claude, native), self(native));
    assert.deepEqual(await plan(claude, join(home, 'other', 'claude')), empty);
    for (const [id, pkg] of [[claude, '@anthropic-ai/claude-code'], [codex, '@openai/codex'], [gemini, '@google/gemini-cli']]) {
      const file = join(bin, id.slice(0, -4) + (windows ? '.cmd' : ''));
      if (windows) shims.set(file, `@"%~dp0\\node.exe" "%dp0%\\node_modules\\${pkg}\\bin\\cli.js" %*`);
      else links.set(file, join(home, 'lib', 'node_modules', pkg, 'cli.js'));
      assert.deepEqual(await plan(id, file), npm(pkg));
      assert.deepEqual(await plan(id, path[windows ? 'win32' : 'posix'].basename(file)), npm(pkg));
    }
    assert.deepEqual(await plan(gemini, exe('other')), empty);
    assert.deepEqual(await plan(agy, exe('agy')), self(exe('agy')));
    assert.deepEqual(calls, []);
    const standalone = exe('standalone');
    assert.deepEqual(await plan(codex, standalone), self(standalone));
    state.help = 'Commands:\n  exec   Run a command\nFor updates run npm update';
    assert.deepEqual(await plan(codex, standalone), empty);
    assert.deepEqual(calls, [[standalone, '--help'], [standalone, '--help']]);
  });
}

test('Windows recognizes WinGet and every Codex desktop location through links, wrappers and PATH', async () => {
  const { plan, bin, env, links, shims, join, versions, calls } = fixture();
  const claudeExe = join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Links', 'claude.exe');
  links.set(claudeExe, join(env.LOCALAPPDATA, 'Microsoft', 'WinGet', 'Packages', 'Anthropic.ClaudeCode_Microsoft.Winget.Source_8weky', 'claude.exe'));
  assert.deepEqual(await plan(claude, claudeExe), winget);
  const installed = join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin');
  for (const target of [join(installed, 'codex.exe'), join(installed, 'c9001a', 'codex.exe'),
    'C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.2.3_x64__abc\\app\\resources\\codex.exe']) {
    const alias = join(bin, 'codex.exe');
    const wrapper = join(bin, 'wrap.cmd');
    links.set(alias, target);
    shims.set(wrapper, `@"${target}" %*`);
    for (const file of [target, alias, wrapper, 'codex.exe']) assert.deepEqual(await plan(codex, file), desktop);
  }
  const bare = join(bin, 'wrapper.cmd');
  shims.set(bare, '@%LOCALAPPDATA%\\OpenAI\\Codex\\bin\\codex.exe %*');
  assert.deepEqual(await plan(codex, bare), desktop);
  shims.set(bare, '@call "%SOME_OTHER_PATH%\\codex.exe" %*');
  assert.deepEqual(await plan(codex, bare), empty);
  const other = join(installed + '-other', 'codex.exe');
  versions.set(other, '0.1.0');
  assert.deepEqual(calls, []);
  assert.deepEqual(await plan(codex, other), self(other));
});

function installation() {
  const f = fixture();
  const { bin, env, ai, join, versions, home, shims } = f;
  ai.claudeCommand = join(bin, 'claude.exe');
  ai.codexCommand = join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin', '012abc', 'codex.exe');
  ai.antigravityCommand = join(home, 'stand in', 'agy.exe');
  env.GEMINI_BIN = join(bin, 'gemini.cmd');
  env.AGY_BIN = env.CLAUDE_BIN = env.CODEX_BIN = join(bin, 'unused.exe');
  versions.set(join(home, '.local', 'share', 'claude', 'versions'), '');
  versions.set(ai.claudeCommand, '2.1.2 (Claude Code)');
  versions.set(ai.codexCommand, 'codex-cli 0.180.0-alpha.5');
  versions.set(ai.antigravityCommand, 'agy version unknown');
  versions.set(env.GEMINI_BIN, 'v0.71.2');
  shims.set(env.GEMINI_BIN, '"%~dp0\\node_modules\\@google\\gemini-cli\\dist\\index.js" %*');
  return f;
}

test('GET lists found CLIs in order and refreshes just the requested CLI without login, session closure or launch', async t => {
  const { options, ai, env, versions, calls, join, bin } = installation();
  const closed = [];
  let forgotten = 0;
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, cliDiscovery: options,
    claudeAuth: { forget() { forgotten++; }, status: () => assert.fail('login') },
    assistantEngines: { [claude]: { closeAll: () => closed.push(claude) }, [agy]: { closeAll: () => closed.push(agy) } } });
  t.after(() => app.close());
  app.repo.updateSettings({ ai });
  const url = await app.listen(0);
  const get = async query => {
    const response = await fetch(url + '/api/cli-updates' + query);
    assert.equal(response.status, 200);
    return (await response.json()).items;
  };
  const initial = await get('');
  assert.deepEqual(initial, [
    { id: claude, name: 'Claude Code', version: '2.1.2', ...self(ai.claudeCommand), busy: false, newer: '', current: false, ended: null },
    { id: codex, name: 'Codex', version: '0.180.0', ...desktop, busy: false, newer: '', current: false, ended: null },
    { id: gemini, name: 'Gemini CLI', version: '0.71.2', ...npm('@google/gemini-cli'), busy: false, newer: '', current: false, ended: null },
    { id: agy, name: 'Antigravity', version: '', ...self(ai.antigravityCommand), busy: false, newer: '', current: false, ended: null },
  ]);
  assert.deepEqual(await get('?id=constructor&refresh=1'), []);
  assert.deepEqual(await get('?id=gemini-cli'), [initial[2]]);
  assert.equal(calls.length, 4);
  assert.ok(calls.every(([file, flag]) => file !== env.AGY_BIN && flag === '--version'));
  versions.set(ai.claudeCommand, '2.1.3 (Claude Code)');
  assert.deepEqual(await get('?id=claude-cli&refresh=1'), [{ ...initial[0], version: '2.1.3' }]);
  assert.deepEqual(calls.slice(4), [[ai.claudeCommand, '--version']]);
  assert.equal(forgotten, 1);
  versions.delete(ai.antigravityCommand);
  assert.deepEqual(await get('?id=antigravity-cli&refresh=1'), []);
  assert.equal(forgotten, 1);
  assert.equal((await get('')).length, 3);
  assert.deepEqual(closed, []);
  const port = backendClient(app);
  for (const bad of [undefined, 'constructor', ['claude-cli'], 'codex-cli', 'other']) assert.equal(await port.cliUpdatePlan(bad), null);
  assert.deepEqual(closed, []);
  const newer = join(bin, 'new agy.exe');
  versions.set(newer, 'agy v1.2.3');
  app.repo.updateSettings({ ai: { antigravityCommand: newer } });
  assert.equal((await port.cliUpdatePlan(agy)).copy, self(newer).command);
  assert.deepEqual(closed, [agy]);
});

test('GET pairs each terminal result with a version read after it ended, even when it ended during --version', async t => {
  const { options, ai, versions, calls } = installation();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-update-'));
  function finish(id, code, at) {
    const file = path.join(dataDir, 'cli-updates', id, 'exit-code');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, String(code) + '\r\n');
    fs.utimesSync(file, new Date(at), new Date(at));
  }
  const { readFileSync } = options.fsImpl;
  options.fsImpl.statSync = fs.statSync;
  options.fsImpl.readFileSync = (file, ...args) => path.basename(file) === 'exit-code'
    ? fs.readFileSync(file, ...args) : readFileSync(file);
  const { run } = options;
  let duringProbe;
  options.run = (cmd, args, opts, done) => run(cmd, args, opts, (...result) => {
    if (duringProbe) {
      const finishNow = duringProbe;
      duringProbe = null;
      finishNow();
    }
    done(...result);
  });
  const app = await createApp({ dataDir, startScheduler: false, cliDiscovery: options });
  t.after(async () => {
    await app.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
  app.repo.updateSettings({ ai });
  const origin = await app.listen(0);
  async function get(query = '') {
    const response = await fetch(origin + '/api/cli-updates' + query);
    assert.equal(response.status, 200);
    return (await response.json()).items;
  }
  const first = await get();
  assert.deepEqual(first.map(item => item.ended), [null, null, null, null]);
  const at = 1798761600000;
  finish(gemini, -23, at);
  finish(agy, 'bad', at);
  const ended = { at: at + 5000, code: 0 };
  const count = calls.length;
  duringProbe = () => {
    versions.set(ai.claudeCommand, '2.1.5 (Claude Code)');
    finish(claude, ended.code, ended.at);
  };
  const updated = { ...first[0], version: '2.1.5', ended };
  assert.deepEqual(await get('?id=claude-cli&refresh=1'), [updated]);
  assert.deepEqual(calls.slice(count), Array(2).fill([ai.claudeCommand, '--version']));
  const all = await get();
  assert.deepEqual(all, [updated, first[1], { ...first[2], ended: { at, code: -23 } }, first[3]]);
  assert.equal(calls.length, count + 3);
  assert.deepEqual(await get(), all);
  assert.equal(calls.length, count + 3, 'a previous exit does not defeat the cache');
  finish(claude, 0, at + 10000);
  assert.deepEqual(await get('?id=claude-cli&refresh=1'), [{ ...updated, ended: { at: at + 10000, code: 0 } }]);
  assert.equal(calls.length, count + 4, 'one fresh read suffices when already finished');
  for (const invalid of ['', '12more', '1.5', '123456789012345', '1\n2']) {
    finish(claude, invalid, at + 15000);
    assert.equal((await get('?id=claude-cli&refresh=1'))[0].ended, null);
  }
});

test('Settings returns before the registry answers and a local refresh reuses the tag without changing the plan', async t => {
  const { options, ai, versions } = installation();
  const gate = Promise.withResolvers();
  const requests = [];
  options.fetch = (url, init) => { requests.push({ url, init }); return gate.promise; };
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, cliDiscovery: options });
  t.after(() => app.close());
  app.repo.updateSettings({ ai });
  const origin = await app.listen(0);
  const read = async () => {
    const response = await fetch(origin + '/api/cli-updates?id=claude-cli&refresh=1');
    assert.equal(response.status, 200);
    return (await response.json()).items[0];
  };
  const before = await app.cliUpdates.plan(claude);
  assert.equal(requests.length, 0, 'startup and planning never contact npm');
  const first = await read();
  assert.equal(first.newer, '');
  assert.equal(first.current, false);
  assert.deepEqual(await read(), first);
  assert.equal(requests.length, 1);
  const [{ url, init }] = requests;
  assert.equal(url, 'https://registry.npmjs.org/-/package/@anthropic-ai%2Fclaude-code/dist-tags');
  assert.ok(init.signal instanceof AbortSignal);
  assert.deepEqual({ ...init, signal: undefined }, {
    method: 'GET', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: undefined,
    headers: { 'User-Agent': 'node', Accept: 'application/json' },
  });
  gate.resolve(Response.json({ latest: '2.1.10', next: '3.0.0' }));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await read(), { ...first, newer: '2.1.10' });
  assert.deepEqual(await app.cliUpdates.plan(claude), before);
  versions.set(ai.claudeCommand, '2.1.10 (Claude Code)');
  assert.deepEqual(await read(), { ...first, version: '2.1.10', current: true });
  versions.set(ai.claudeCommand, '2.2.0 (Claude Code)');
  assert.deepEqual(await read(), { ...first, version: '2.2.0', current: true });
  versions.set(ai.claudeCommand, 'unknown');
  assert.deepEqual(await read(), { ...first, version: '', current: false });
  assert.equal(requests.length, 1);
});

test('only eligible installations check dist-tags, comparing the numeric part of a prerelease', async () => {
  const { options, ai, versions, bin, join, links } = installation();
  const requests = [];
  options.fetch = async url => {
    requests.push(decodeURIComponent(url));
    return Response.json({ latest: '0.181.0' });
  };
  versions.set(ai.antigravityCommand, 'agy 1.0.0');
  versions.set(ai.claudeCommand, 'unknown');
  const updates = createCliUpdates(options);
  const first = await updates.list();
  assert.deepEqual(first.items.map(item => [item.id, item.newer]), [[claude, ''], [codex, ''], [gemini, ''], [agy, '']]);
  assert.deepEqual(requests, ['https://registry.npmjs.org/-/package/@google/gemini-cli/dist-tags']);
  ai.claudeCommand = join(bin, 'other.exe');
  versions.set(ai.claudeCommand, '0.1.0');
  const installed = ai.codexCommand;
  ai.codexCommand = join(bin, 'codex.exe');
  versions.set(ai.codexCommand, 'codex-cli 0.180.0-alpha.5.1');
  const items = (await updates.list(null, true)).items;
  assert.equal(items[0].method, 'unknown');
  assert.equal(items[0].newer, '');
  assert.equal(items[1].version, '0.180.0');
  assert.equal(items[2].newer, '0.181.0');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal((await updates.list(codex)).items[0].newer, '0.181.0');
  versions.set(ai.codexCommand, 'codex-cli 0.181.0-alpha.5.1');
  assert.equal((await updates.list(codex, true)).items[0].newer, '');
  links.set(ai.codexCommand, installed);
  versions.set(ai.codexCommand, 'codex-cli 0.100.0');
  assert.equal((await updates.list(codex, true)).items[0].newer, '');
  assert.deepEqual(requests.slice(1), ['https://registry.npmjs.org/-/package/@openai/codex/dist-tags']);
});

test('disabling fetch in the smoke config never falls back to the real registry', async t => {
  const { options } = installation();
  const fallback = t.mock.method(globalThis, 'fetch', async () => Response.json({ latest: '99.0.0' }));
  const updates = createCliUpdates(options);
  await updates.list();
  assert.ok((await updates.list(null, true)).items.every(item => !item.newer));
  assert.equal(fallback.mock.callCount(), 0);
});

test('a changed target under the same path is reclassified on refresh and on the press', async () => {
  const { ai, options, links, versions, calls, env, join, bin } = installation();
  ai.codexCommand = join(bin, 'selected.exe');
  links.set(ai.codexCommand, join(bin, 'node_modules', '@openai', 'codex', 'bin', 'cli.js'));
  versions.set(ai.codexCommand, 'codex-cli 0.1.0');
  const updates = createCliUpdates({ ...options, closeIdle: () => assert.fail('desktop install') });
  const first = await updates.list(codex);
  assert.equal(first.items[0].method, 'npm');
  links.set(ai.codexCommand, join(env.LOCALAPPDATA, 'OpenAI', 'Codex', 'bin', 'codex.exe'));
  versions.set(ai.codexCommand, 'codex-cli 0.2.0');
  assert.equal(await updates.plan(codex), null);
  versions.set(ai.codexCommand, 'codex-cli 0.3.0');
  const { items } = await updates.list(codex, true);
  assert.deepEqual(items, [{ ...first.items[0], ...desktop, version: '0.3.0' }]);
  assert.deepEqual(calls, Array(3).fill([ai.codexCommand, '--version']));
});

test('a targeted refresh evicts scorer and assistant discovery even if a previous probe is still answering', async () => {
  const { options } = installation();
  const cliUpdates = createCliUpdates(options);
  const slow = Promise.withResolvers();
  let count = 0;
  const detect = () => ++count <= 2 ? slow.promise : Promise.resolve({ available: true, version: '3.0.0', command: 'new' });
  const deps = { getSettings: options.getSettings, detect, cliUpdates };
  const engine = createCliEngine(deps);
  const provider = createClaudeCliProvider(deps);
  const read = () => Promise.all([engine.status(), provider.status()]);
  const first = read();
  await cliUpdates.list(claude, true);
  slow.resolve({ available: true, version: '1.0.0', command: 'old' });
  await first;
  for (const state of await read()) assert.match(state.detail, /3\.0\.0/);
  await cliUpdates.list(codex, true);
  await read();
  assert.equal(count, 4);
});

test('overlapping scores and reviews block only their own CLI until the last call settles', async t => {
  const { options, ai } = installation();
  const score = Promise.withResolvers(), started = Promise.withResolvers();
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, cliDiscovery: options, providers: {
    [claude]: { id: claude, status: async () => ({ available: true }), score() { started.resolve(); return score.promise; } },
  } });
  t.after(() => app.close());
  app.repo.updateSettings({ ai });
  app.repo.addResume({ name: 'cv', mime: 'text/plain', size: 5, text: 'Sales' });
  const job = app.repo.upsertPosting(posting({ site: 'manual', externalId: 'abc', title: 'Sales', company: 'Firm', jobUrl: 'https://example.test' }));
  const scoring = app.scorer.score(job.id);
  await started.promise;
  const { cliUpdates } = app;
  const blocked = async () => {
    assert.equal((await cliUpdates.list(claude)).items[0].busy, true);
    await assert.rejects(cliUpdates.plan(claude), { message: 'Claude Code is working now. Update it when it is done.' });
    assert.equal((await cliUpdates.list(agy)).items[0].busy, false);
  };
  await blocked();
  const reviewing = Promise.withResolvers(), asked = Promise.withResolvers();
  const reviewer = createReviewer({ db: app.db, repo: app.repo, during: cliUpdates.during, settings: () => ({ mode: 'smart' }),
    channels: { select: () => ({ service: claude, model: 'stand-in' }), status: () => ({ available: true }),
      ask() { asked.resolve(); return reviewing.promise; } } });
  const review = reviewer.ask('before', {}, { task: 'test' });
  await asked.promise;
  score.resolve({ provider: claude, score: 77, verdict: 'good', summary: 'ok' });
  await scoring;
  await blocked();
  reviewing.resolve({ value: {} });
  await review;
  reviewer.close();
  assert.equal((await cliUpdates.list(claude)).items[0].busy, false);
});

test('assistant reply holds the selected CLI and the press waits for its idle session to close', async t => {
  const { options, ai } = installation();
  const reply = Promise.withResolvers(), started = Promise.withResolvers(), closed = Promise.withResolvers();
  const closing = Promise.withResolvers();
  const engine = { id: claude, status: () => ({ available: true }), live: () => false, close() {},
    async send({ onText }) { started.resolve(); await reply.promise; onText('OK'); return { rounds: 1 }; },
    closeIdle() { closing.resolve(); return closed.promise; } };
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, cliDiscovery: options, assistantEngines: { [claude]: engine },
    detectJobspy: async () => ({ available: false }), providers: { [claude]: engine } });
  t.after(() => app.close());
  app.repo.updateSettings({ ai });
  const url = await app.listen(0);
  const { csrfToken } = await (await fetch(url + '/api/bootstrap')).json();
  const chat = fetch(url + '/api/assistant/chat', { method: 'POST', body: JSON.stringify({ text: 'hello' }),
    headers: { 'content-type': 'application/json', 'x-dayjob-token': csrfToken } }).then(response => response.text());
  await started.promise;
  const port = backendClient(app);
  await assert.rejects(port.cliUpdatePlan(claude), /Claude Code is working now/);
  reply.resolve();
  await chat;
  let returned = false;
  const result = port.cliUpdatePlan(claude).then(plan => { returned = true; return plan; });
  await closing.promise;
  assert.equal(returned, false);
  closed.resolve();
  assert.equal((await result).copy, self(ai.claudeCommand).command);
});
