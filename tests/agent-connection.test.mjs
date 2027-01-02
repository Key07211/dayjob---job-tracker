import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import os from 'node:os';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { agentTargets, createAgentConnection, registerAgentIpc, probeDayjob } from '../desktop/claude-connection.cjs';

const names = { claude: 'Claude', codex: 'Codex', gemini: 'Gemini CLI', antigravity: 'Antigravity' };
const serviceUrl = 'http://127.0.0.1:4318';
const desired = {
  command: 'C:\\New Folder\\app.exe',
  args: ['C:\\New Folder\\integrations\\mcp-server.mjs'],
  env: { ELECTRON_RUN_AS_NODE: '1', DAYJOB_URL: serviceUrl },
};
const old = { command: '/prior/app', args: ['/prior/integrations/mcp-server.mjs'], env: { DAYJOB_URL: serviceUrl } };

function fixture(t, agent = 'codex') {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-connect-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const processEnv = { USERPROFILE: home, HOME: home, APPDATA: path.join(home, 'roaming') };
  const probes = [];
  const options = { ...desired, processEnv, probe: async request => {
    probes.push(request);
    return { serviceUrl, toolCount: 7 };
  } };
  const create = overrides => createAgentConnection({ agent, ...options, ...overrides });
  const file = agentTargets(agent, processEnv)[0].configPath;
  const backup = file + '.dayjob-backup';
  const read = (target = file) => fs.readFileSync(target, 'utf8');
  function set(content) {
    if (agent === 'antigravity') fs.mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
  }
  return { home, file, set, read, backup, probes, create, options, processEnv };
}

test('home overrides use the settings directory for one client and the parent of .gemini for the other', async t => {
  const { home, processEnv, create } = fixture(t);
  const override = path.join(home, 'alternate');
  processEnv.CODEX_HOME = override;
  processEnv.GEMINI_CLI_HOME = override;
  fs.mkdirSync(override);
  const codex = create();
  const gemini = create({ agent: 'gemini' });
  assert.equal((await codex.check()).state, 'missing');
  assert.equal((await gemini.check()).state, 'unavailable');
  fs.mkdirSync(path.join(override, '.gemini'));
  assert.equal((await gemini.check()).state, 'unavailable');
  fs.writeFileSync(path.join(override, '.gemini', 'settings.json'), '{}');
  for (const [connection, id, configPath] of [
    [codex, 'codex', path.join(override, 'config.toml')],
    [gemini, 'gemini', path.join(override, '.gemini', 'settings.json')],
  ]) {
    assert.equal((await connection.check()).state, 'missing');
    assert.equal(fs.existsSync(configPath), id === 'gemini');
    const ready = await connection.ensure();
    assert.deepEqual(ready.clients, [{ id, label: names[id], configPath, registered: true, state: 'ready' }]);
    assert.equal(fs.existsSync(configPath), true);
  }
  assert.deepEqual(fs.readdirSync(home), ['alternate']);
});

for (const [agent, name] of Object.entries(names)) {
  test(agent + ' reports missing clients, checks without writing and probes only registered bridges', async t => {
    const { create, home, file, probes, read, backup } = fixture(t, agent);
    const connection = create();
    assert.equal(connection.getStatus().checkedAt, null);
    const absent = await connection.ensure();
    assert.equal(absent.state, 'unavailable');
    assert.equal(absent.message, agent === 'claude' ? 'Neither Claude Code nor Claude Desktop was found.' : name + ' was not found.');
    assert.deepEqual(fs.readdirSync(home), []);
    fs.mkdirSync(agent === 'antigravity' ? path.join(home, '.gemini', agent) : path.join(home, '.' + agent), { recursive: true });
    if (agent === 'gemini') fs.writeFileSync(file, '{}');
    const missing = await connection.check();
    assert.equal(missing.state, 'missing');
    assert.equal(missing.message, 'Dayjob has not been registered in ' + name + '.');
    if (agent === 'gemini') assert.equal(read(), '{}');
    else assert.equal(fs.existsSync(file), false);
    assert.equal(probes.length, 0);
    const state = await connection.ensure();
    assert.equal(state.state, 'ready');
    assert.equal(state.registered, true);
    assert.equal(state.serviceUrl, serviceUrl);
    assert.equal(state.toolCount, 7);
    assert.ok(Number.isFinite(Date.parse(state.checkedAt)));
    assert.equal(state.clients[0].configPath, file);
    assert.equal(state.clients[0].registered, true);
    assert.deepEqual(connection.getStatus(), state);
    assert.equal(probes.length, 1);
    for (const key of Object.keys(desired)) assert.deepEqual(probes[0][key], desired[key]);
    const saved = read();
    if (agent === 'codex') {
      assert.ok(saved.startsWith('[mcp_servers.dayjob]\n'));
      assert.ok(saved.includes('command = ' + JSON.stringify(desired.command)));
      assert.ok(saved.includes('args = ' + JSON.stringify(desired.args)));
      assert.ok(saved.includes('env = { ELECTRON_RUN_AS_NODE = "1", DAYJOB_URL = "' + serviceUrl + '" }'));
    } else {
      assert.deepEqual(JSON.parse(saved).mcpServers.dayjob, agent === 'claude' ? { type: 'stdio', ...desired } : desired);
    }
    assert.equal((await connection.ensure()).state, 'ready');
    assert.equal((await connection.check()).state, 'ready');
    assert.equal(read(), saved);
    if (agent === 'gemini') assert.equal(read(backup), '{}');
    else assert.equal(fs.existsSync(backup), false);
    const failed = await create({ probe: async () => { throw Error(); } }).check();
    assert.equal(failed.state, 'error');
    assert.equal(failed.registered, true);
    assert.equal(failed.message, 'Registered in ' + name + ', but the Dayjob MCP health check failed. Keep Dayjob running and retry.');
    const error = await create({ targets: () => { throw Error(); } }).check();
    assert.equal(error.message, 'Unable to check the ' + name + ' connection.');
  });

  test(agent + ' leaves conflicts and unreadable files untouched and does not probe them', async t => {
    const { create, set, file, read, backup, probes } = fixture(t, agent);
    const connection = create();
    const conflicts = agent === 'codex' ? [
      'mcp_servers.dayjob.command = "other"',
      '[ "mcp_servers" . \'dayjob\' ]\ncommand = "elsewhere"',
      'mcp_servers = { dayjob = { command = "other" } }',
      '[mcp_servers.dayjob.env]\nFLAG = "1"\n',
      '[mcp_servers]\n"day\\u006aob" = { url = "http://localhost" }',
    ] : [
      '{"mcpServers":{"dayjob":null}}',
      JSON.stringify({ mcpServers: { dayjob: { ...old, env: { DAYJOB_URL: 'http://localhost:6000' } } } }),
      JSON.stringify({ mcpServers: { dayjob: { command: 'other' } } }),
    ];
    const invalid = agent === 'codex' ? [
      '[mcp_servers.dayjob\ncommand = "broken"', 'mcp_servers = true',
      '[mcp_servers.dayjob]\ncommand = "a"\n"command" = "b"',
      'mcp_servers = { dayjob = { } }\n[mcp_servers.dayjob]',
      '[mcp_servers.dayjob]\n[mcp_servers."dayjob"]',
      'mcp_servers.dayjob = { command = "x", args = [ }',
      'mcp_servers = { other = { x = 1 }, }',
      '[[unclosed]', 'broken = "unterminated', 'v = 01', 'v = "\\q"',
      'v = """unterminated\n[mcp_servers.dayjob]\n', 'v = 1 trailing',
      'mcp_servers.dayjob.env = {}\nmcp_servers.dayjob.env.A = "x"',
    ] : [
      '// comment\n{}', '{ /* explanation */ "mcpServers": {} }', '{"mcpServers": {},}', 'null', '[]',
      '{"mcpServers":false}', '{"mcpServers":{},"mcpServers":{}}', '{"mcpServers":{"dayjob":{},"dayjob":{}}}',
    ];
    for (const [inputs, expected] of [[conflicts, 'conflict'], [invalid, 'error']]) {
      for (const original of inputs) {
        set(original);
        for (const result of [await connection.check(), await connection.ensure(), await connection.disconnect(agent === 'claude' ? 'code' : agent)]) {
          assert.equal(result.state, expected);
          assert.equal(result.clients[0].state, expected);
          assert.equal(result.registered, expected === 'conflict');
          if (expected === 'error') assert.equal(result.clients[0].message, 'unreadable');
          assert.equal(result.message, expected === 'conflict'
            ? 'A different Dayjob connection already exists in ' + name + '. It was not changed.'
            : 'Unable to update the ' + name + ' configuration. Existing settings were not changed.');
        }
        assert.equal(read(), original);
        assert.equal(fs.existsSync(backup), false);
      }
    }
    const bytes = Buffer.from([0xff, 0xfe]);
    set(bytes);
    assert.equal((await connection.ensure()).clients[0].message, 'unreadable');
    assert.deepEqual(fs.readFileSync(file), bytes);
    assert.equal(fs.existsSync(backup), false);
    assert.equal(probes.length, 0);
  });

  test(agent + ' refuses a change before backup or during staging, preserving the other writer', async t => {
    const { create, set, file, backup, read, probes } = fixture(t, agent);
    for (const changedOn of [2, 3]) {
      const original = agent === 'codex' ? '# unchanged\n' : '{}';
      const concurrent = agent === 'codex' ? '# changed\n' : '{"changed":true}';
      set(original);
      let reads = 0;
      const connection = create({ fsImpl: { ...fs, readFileSync(name, ...args) {
        if (name === file && ++reads === changedOn) set(concurrent);
        return fs.readFileSync(name, ...args);
      } } });
      const result = await connection.ensure();
      assert.equal(result.state, 'error');
      assert.equal(result.clients[0].message, 'write-failed');
      assert.equal(read(), concurrent);
      if (changedOn === 2) assert.equal(fs.existsSync(backup), false);
      else assert.equal(read(backup), original);
      assert.ok(!fs.readdirSync(path.dirname(file)).some(s => s.endsWith('.dayjob-tmp')));
      assert.equal(probes.length, 0);
    }
  });
}

test('TOML additions keep every original byte including the BOM, CRLF, comments, arrays and table-like strings', async t => {
  const { set, read, backup, create } = fixture(t);
  const original = '\uFEFF' + [
    '# [mcp_servers.dayjob]', 'title = """', '[mcp_servers.dayjob]', 'command = "other"', '"""',
    '[mcp_servers.other]', 'args = ["# ]", # more', '  { "a.b" = 0.5, b = [true, 2] }, ]',
    "[projects.'C:\\Folder']", "mode = 'read'", '[[inputs]]', 'value = 1_000', '[[inputs]]',
    "value = 'keep # me'", '[end]', 'active = false # end',
  ].join('\r\n');
  set(original);
  const connection = create();
  assert.equal((await connection.check()).state, 'missing');
  assert.equal(read(), original);
  assert.equal((await connection.ensure()).state, 'ready');
  assert.equal(read(backup), original);
  assert.ok(read().startsWith(original + '\r\n[mcp_servers.dayjob]\r\n'));
  assert.doesNotMatch(read(), /(?<!\r)\n/);
  assert.equal((await create().check()).state, 'ready');
});

test('TOML adds a sibling inside a closed inline server table', async t => {
  const { set, read, backup, create } = fixture(t);
  const prefix = '"mcp_servers" = { "other.key" = { args = ["#", "}"] }';
  const suffix = ' } # unchanged\n[another]\nvalue = "kept"\n';
  set(prefix + suffix);
  const result = await create().ensure();
  assert.equal(result.state, 'ready');
  assert.equal(read(backup), prefix + suffix);
  assert.ok(read().startsWith(prefix + ', dayjob = { '));
  assert.ok(read().endsWith(suffix));
  assert.equal((await create().check()).state, 'ready');
});

test('TOML repoints the old bridge in place, including quoted keys, inline and dotted forms and separate env', async t => {
  const { create, set, read, backup, probes } = fixture(t);
  const command = "command = '/prior/app'";
  const args = "args = ['/prior/integrations/mcp-server.mjs']";
  const url = 'DAYJOB_URL = "' + serviceUrl + '"';
  const flag = 'ELECTRON_RUN_AS_NODE = "1"';
  const base = command + ', ' + args;
  const cases = [
    ['mcp_servers.dayjob = { ' + base + ', env = { ' + url + ' } }', url, url + ', ' + flag],
    ['mcp_servers = { other = {}, dayjob = { ' + base + ', env.' + url + ' } }', url, url + ', env.' + flag],
    ['[mcp_servers]\n"dayjob".' + command + '\ndayjob.' + args + '\ndayjob.env.' + url, url, url + '\ndayjob.env.' + flag],
    ["'mcp_servers'.'dayjob'." + command + '\nmcp_servers.dayjob.' + args + '\nmcp_servers.dayjob.env.' + url,
      url, url + '\nmcp_servers.dayjob.env.' + flag],
    ['\uFEFF# above\r\n["mcp_servers".\'dayjob\']\r\n' + command + ' # program\r\n' +
      "args = [\r\n  '/prior/integrations/mcp-server.mjs', # keep\r\n]\r\n" +
      'enabled = true\r\n[mcp_servers."dayjob".env]\r\n' + url + ' # local\r\nEXTRA = "left"\r\n[next]\r\nx = 1',
      'EXTRA = "left"', 'EXTRA = "left"\r\n' + flag],
    ['[mcp_servers."day\\u006aob"]\n' + command + '\n' + args + '\nenv = { ' + url + ", 'ELECTRON_RUN_AS_NODE' = '0' }",
      "'0'", '"1"'],
  ];
  for (const [original, before, after] of cases) {
    set(original);
    const connection = create();
    assert.equal((await connection.check()).state, 'conflict');
    assert.equal(read(), original);
    assert.equal((await connection.ensure()).state, 'ready');
    const expected = original.replace("'/prior/app'", JSON.stringify(desired.command))
      .replace("'/prior/integrations/mcp-server.mjs'", JSON.stringify(desired.args[0])).replace(before, after);
    assert.equal(read(), expected);
    assert.equal(read(backup), original);
    assert.equal((await create().ensure()).state, 'ready');
    assert.equal(read(backup), original);
  }
  assert.equal(probes.length, cases.length * 2);
});

test('TOML disconnect removes only bridge statements, including separated subtables, arrays and dotted or inline keys', async t => {
  const { create, set, read, backup } = fixture(t);
  const command = "command = '/prior/app'";
  const args = "args = ['/prior/integrations/mcp-server.mjs']";
  const url = 'DAYJOB_URL = "' + serviceUrl + '"';
  const inline = '{ ' + command + ', ' + args + ', env.' + url + ' }';
  const start = '\uFEFF# [mcp_servers.dayjob]\r\nx = """\r\n[mcp_servers.dayjob]\r\n"""\r\n';
  const other = '[mcp_servers.dayjob2]\r\nkeep = 1_000 # untouched\r\n\r\n# keep this too\r\n';
  const end = '[mcp_servers."dayjob.env"]\r\nvalue = true';
  const section = '  ["mcp_servers".\'dayjob\'] # old\r\n  ' + command + "\r\nargs = [\r\n '/prior/integrations/mcp-server.mjs',\r\n]\r\n";
  const env = '[mcp_servers."day\\u006aob".env]\r\n' + url + '\r\n[[mcp_servers.dayjob.more]]\r\nv = 3\r\n';
  for (const [original, expected] of [
    [start + section + other + env + end, start + other + end],
    [start + env + other + section + end, start + other + end],
    ['mcp_servers.dayjob = ' + inline, ''],
    ['[mcp_servers]\ndayjob.' + command + '\nkeep = { a = 4 }\n"dayjob".' + args + '\ndayjob.env.' + url,
      '[mcp_servers]\nkeep = { a = 4 }\n'],
    ['mcp_servers.dayjob.' + command + '\nabc = 3\nmcp_servers.dayjob.' + args + '\nmcp_servers.dayjob.env.' + url, 'abc = 3\n'],
    ['mcp_servers = { a = {}, dayjob = ' + inline + ', b = {} } # end', 'mcp_servers = { a = {}, b = {} } # end'],
    ['mcp_servers = { dayjob.' + command + ', b = {}, dayjob.' + args + ', dayjob.env.' + url + ' }', 'mcp_servers = { b = {} }'],
  ]) {
    set(original);
    const result = await create().disconnect('codex');
    assert.equal(result.state, 'missing', original);
    assert.equal(read(backup), original);
    assert.equal(read(), expected);
  }
});

test('Gemini JSON keeps unrelated bytes and backs up before adding or repointing without a type', async t => {
  const { create, set, read, backup } = fixture(t, 'gemini');
  const other = '"other" : { "n" : 9876543210987654321, "s": "// not a comment" }';
  const prefix = '\uFEFF{\r\n  "mcpServers" : { ' + other;
  const suffix = ' },\r\n  "extra": [ true, null ]\r\n}';
  for (const type of [undefined, 'first', 'last']) {
    const previous = { ...old, env: { ...old.env, EXTRA: 'kept' }, enabled: true };
    const entry = type === 'first' ? { type: 'stdio', ...previous } : { ...previous, type: 'stdio' };
    const original = prefix + (type ? ', "dayjob": ' + JSON.stringify(entry) : '') + suffix;
    set(original);
    const connection = create();
    assert.equal((await connection.check()).state, type ? 'conflict' : 'missing');
    assert.equal(read(), original);
    const result = await connection.ensure();
    assert.equal(result.state, 'ready');
    assert.equal(read(backup), original);
    assert.ok(read().startsWith(prefix));
    assert.ok(read().endsWith(suffix));
    const current = JSON.parse(read().slice(1)).mcpServers.dayjob;
    assert.deepEqual(current, type ? { ...desired, env: { EXTRA: 'kept', ...desired.env }, enabled: true } : desired);
    assert.equal((await create().check()).state, 'ready');
  }
});

for (const location of ['profile', 'programs']) {
  test('an Antigravity ' + location + ' install alone uses the user profile and preserves an empty or missing file', async t => {
    const { home, create, processEnv, file } = fixture(t, 'gemini');
    processEnv.LOCALAPPDATA = path.join(home, 'local');
    processEnv.GEMINI_CLI_HOME = path.join(home, 'separate');
    const profile = path.join(home, '.gemini');
    const config = path.join(profile, 'config', 'mcp_config.json');
    fs.mkdirSync(path.dirname(config), { recursive: true });
    const connection = create({ agent: 'antigravity' });
    if (location === 'profile') fs.writeFileSync(config, '');
    assert.equal((await connection.ensure()).state, 'unavailable');
    fs.mkdirSync(location === 'profile' ? path.join(profile, 'antigravity') :
      path.join(processEnv.LOCALAPPDATA, 'Programs', 'antigravity'), { recursive: true });
    assert.equal((await connection.check()).state, 'missing');
    assert.equal(fs.existsSync(config), location === 'profile');
    const result = await connection.ensure();
    assert.equal(result.state, 'ready');
    assert.equal((await create().check()).state, 'unavailable');
    assert.deepEqual(result.clients, [{ id: 'antigravity', label: 'Antigravity', configPath: config, registered: true, state: 'ready' }]);
    assert.deepEqual(JSON.parse(fs.readFileSync(config)).mcpServers.dayjob, desired);
    if (location === 'profile') assert.equal(fs.statSync(config + '.dayjob-backup').size, 0);
    else assert.equal(fs.existsSync(config + '.dayjob-backup'), false);
    assert.equal(fs.existsSync(file), false);
    assert.equal(fs.existsSync(processEnv.GEMINI_CLI_HOME), false);
  });
}

test('Gemini CLI and Antigravity connect independently when both are installed', async t => {
  const { home, set, read, create, probes } = fixture(t, 'gemini');
  const config = path.join(home, '.gemini', 'config', 'mcp_config.json');
  fs.mkdirSync(path.dirname(config), { recursive: true });
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity'));
  const conflict = '{"mcpServers":{"dayjob":{"command":"other"}}}';
  const comment = '// comment\n{}';
  const connection = create();
  const desktop = create({ agent: 'antigravity' });
  set('{}');
  fs.writeFileSync(config, comment);
  const error = await desktop.check();
  assert.equal(error.state, 'error');
  assert.equal(error.clients[0].message, 'unreadable');
  assert.equal((await connection.check()).state, 'missing');
  set(conflict);
  assert.equal((await connection.ensure()).state, 'conflict');
  assert.equal(fs.readFileSync(config, 'utf8'), comment);
  assert.equal(fs.existsSync(config + '.dayjob-backup'), false);
  const original = '{"keep" : 1, "mcpServers":{"dayjob":' + JSON.stringify(old) + '}}';
  fs.writeFileSync(config, original);
  assert.equal((await desktop.ensure()).state, 'ready');
  assert.equal(connection.getStatus().state, 'conflict');
  assert.equal(read(), conflict);
  assert.equal(fs.readFileSync(config + '.dayjob-backup', 'utf8'), original);
  assert.ok(fs.readFileSync(config, 'utf8').startsWith('{"keep" : 1, '));
  assert.deepEqual(JSON.parse(fs.readFileSync(config)).mcpServers.dayjob, desired);
  set('{}');
  assert.equal((await connection.ensure()).state, 'ready');
  assert.equal(probes.length, 2);
  fs.writeFileSync(config, conflict);
  assert.equal((await connection.ensure()).state, 'ready');
  assert.equal((await desktop.ensure()).state, 'conflict');
  assert.equal(fs.readFileSync(config, 'utf8'), conflict);
  set('{}');
  fs.writeFileSync(config, '{}');
  assert.equal((await desktop.ensure()).state, 'ready');
  assert.equal(read(), '{}');
  fs.writeFileSync(config, '{}');
  assert.equal((await connection.ensure()).state, 'ready');
  assert.equal(fs.readFileSync(config, 'utf8'), '{}');
});

test('Antigravity registration refuses a concurrently created file', async t => {
  const { home, create } = fixture(t, 'antigravity');
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity'), { recursive: true });
  const config = path.join(home, '.gemini', 'config', 'mcp_config.json');
  let reads = 0;
  const connection = create({ fsImpl: { ...fs, readFileSync(name, ...args) {
    if (name === config && ++reads === 2) fs.writeFileSync(config, '{}');
    return fs.readFileSync(name, ...args);
  } } });
  const state = await connection.ensure();
  assert.equal(state.state, 'error');
  assert.equal(state.clients[0].message, 'write-failed');
  assert.equal(fs.readFileSync(config, 'utf8'), '{}');
});

test('a targeted connection writes only its client and reports that client even when its sibling is ready', async t => {
  const { create, set, read, backup, processEnv } = fixture(t, 'claude');
  const desktop = agentTargets('claude', processEnv)[1].configPath;
  fs.mkdirSync(path.dirname(desktop), { recursive: true });
  set('{}');
  let healthy = true;
  const connection = create({ probe: async () => {
    if (!healthy) throw Error();
    return { serviceUrl, toolCount: 7 };
  } });
  const first = await connection.ensure('desktop');
  assert.equal(first.state, 'ready');
  assert.deepEqual(first.clients.map(c => c.state), ['missing', 'ready']);
  assert.equal(read(), '{}');
  assert.equal(fs.existsSync(backup), false);
  const saved = read(desktop);
  for (const [text, state] of [['{', 'error'], ['{"mcpServers":{"dayjob":{}}}', 'conflict']]) {
    set(text);
    const result = await connection.ensure('code');
    assert.equal(result.state, state);
    assert.equal(result.registered, state === 'conflict');
    assert.equal(result.toolCount, 0);
    assert.deepEqual(result.clients.map(c => c.state), [state, 'ready']);
    assert.equal(read(), text);
    assert.equal(read(desktop), saved);
  }
  set('{}');
  healthy = false;
  const failed = await connection.ensure('code');
  assert.equal(failed.state, 'error');
  assert.equal(failed.clients[0].registered, true);
  assert.deepEqual(failed.clients.map(c => c.state), ['error', 'ready']);
  assert.equal(read(desktop), saved);
  assert.equal(fs.existsSync(desktop + '.dayjob-backup'), false);
});

test('disconnect removes just the recognised JSON member, preserves all other bytes and is idempotent', async t => {
  const { create, set, read, backup, probes } = fixture(t, 'gemini');
  const prefix = '\uFEFF{\r\n  "mcpServers" : { ';
  const suffix = ' },\r\n  "other" : [1e+03, 9876543210987654321]\r\n}';
  const first = '"a": {"dayjob": "keep"}';
  const last = '"dayjob2" : {"x": "}, {"}';
  const member = '"day\\u006aob" : ' + JSON.stringify(old);
  for (const [inside, remaining] of [
    [member, ''], [member + ', ' + last, last], [first + ', ' + member, first],
    [first + ', ' + member + ',\r\n    ' + last, first + ',\r\n    ' + last],
    [first + ', "dayjob": ' + JSON.stringify(desired), first],
  ]) {
    const original = prefix + inside + suffix;
    set(original);
    const connection = create();
    for (let press = 0; press < 2; press++) {
      const result = await connection.disconnect('gemini');
      assert.equal(result.state, 'missing');
      assert.equal(result.registered, false);
      assert.equal(result.clients[0].state, 'missing');
      assert.equal(read(), prefix + remaining + suffix);
      assert.equal(read(backup), original);
    }
  }
  assert.equal(probes.length, 0);
});

test('disconnect checks for other writers both before backup and before replacement', async t => {
  const { create, set, read, file, backup } = fixture(t, 'claude');
  const original = JSON.stringify({ mcpServers: { dayjob: desired } });
  const concurrent = JSON.stringify({ mcpServers: { dayjob: desired }, added: true });
  for (const changedOn of [2, 3]) {
    set(original);
    let reads = 0;
    const connection = create({ fsImpl: { ...fs, readFileSync(name, ...args) {
      if (name === file && ++reads === changedOn) set(concurrent);
      return fs.readFileSync(name, ...args);
    } } });
    const result = await connection.disconnect('code');
    assert.equal(result.state, 'error');
    assert.equal(result.clients[0].message, 'write-failed');
    assert.equal(result.clients[0].registered, true);
    assert.equal(read(), concurrent);
    if (changedOn === 2) assert.equal(fs.existsSync(backup), false);
    else assert.equal(read(backup), original);
    assert.ok(!fs.readdirSync(path.dirname(file)).some(s => s.endsWith('.dayjob-tmp')));
  }
});

test('a missing file needs neither a write nor a backup when unplugging', async t => {
  const { create, home, file, backup } = fixture(t);
  fs.mkdirSync(path.join(home, '.codex'));
  assert.equal((await create().disconnect('codex')).state, 'missing');
  assert.equal(fs.existsSync(file), false);
  assert.equal(fs.existsSync(backup), false);
});

test('a connect queued during a read-only check still repoints an old bridge just once', async t => {
  const { create, set, backup, read, probes } = fixture(t, 'gemini');
  const original = JSON.stringify({ mcpServers: { dayjob: old } });
  set(original);
  const connection = create();
  const [check, first, second] = await Promise.all([connection.check(), connection.ensure(), connection.ensure()]);
  assert.equal(check.state, 'conflict');
  assert.equal(first.state, 'ready');
  assert.deepEqual(second, first);
  assert.equal(probes.length, 1);
  assert.equal(read(backup), original);
  assert.deepEqual(JSON.parse(read()).mcpServers.dayjob, desired);
});

test('a failed backup prevents replacement, including for an empty file', async t => {
  const { create, set, file, backup, read, probes } = fixture(t);
  set('');
  const blocked = create({ fsImpl: { ...fs, renameSync(source, target) {
    if (target === backup) throw Error('backup denied');
    fs.renameSync(source, target);
  } } });
  assert.equal((await blocked.ensure()).clients[0].message, 'write-failed');
  assert.equal(read(), '');
  assert.deepEqual(fs.readdirSync(path.dirname(file)), [path.basename(file)]);
  assert.equal(probes.length, 0);
  assert.equal((await create().ensure()).state, 'ready');
  assert.equal(read(backup), '');
});

test('IPC checks only on startup, validates both plug actions and preserves their order across clients', async t => {
  const { options, home, probes, processEnv } = fixture(t);
  for (const id of ['claude', 'codex', 'gemini']) fs.mkdirSync(path.join(home, '.' + id));
  fs.mkdirSync(path.join(home, '.gemini', 'antigravity'));
  fs.writeFileSync(path.join(home, '.gemini', 'settings.json'), '{}');
  fs.mkdirSync(path.join(processEnv.APPDATA, 'Claude'), { recursive: true });
  const handlers = new Map();
  const sender = {};
  const startup = registerAgentIpc({
    ...options,
    ipcMain: { handle: (name, handler) => handlers.set(name, handler) },
    verifiedSender(event) { if (event !== sender) throw Error('untrusted'); },
    portableMessage: name => 'portable ' + name,
  });
  assert.equal(handlers.size, 4);
  assert.ok(handlers.has('dayjob:disconnect-agent'));
  for (const handler of handlers.values()) {
    for (const invalid of [undefined, null, false, 'other', '', 'Codex', 'constructor', '__proto__', {}, ['claude']]) {
      assert.throws(() => handler(sender, invalid), /Unsupported agent/);
    }
    assert.throws(() => handler({}, 'codex'), /untrusted/);
  }
  let bridge;
  vm.runInNewContext(fs.readFileSync(new URL('../desktop/preload.cjs', import.meta.url), 'utf8'), {
    process: { platform: process.platform },
    require(module) {
      assert.equal(module, 'electron');
      return {
        contextBridge: { exposeInMainWorld(key, api) { bridge = api; } },
        ipcRenderer: { invoke: (channel, ...args) => handlers.get(channel)(sender, ...args) },
      };
    },
  });
  await startup();
  assert.ok(bridge.getClaudeStatus().checkedAt);
  for (const id of ['codex', 'gemini', 'antigravity']) assert.equal(bridge.getAgentStatus(id).checkedAt, null);
  processEnv.PORTABLE_EXECUTABLE_DIR = home;
  for (const [id, name] of Object.entries(names)) {
    assert.equal((await bridge.checkAgent(id)).state, 'missing');
    assert.throws(() => bridge.connectAgent(id), { message: 'portable ' + name });
    for (const c of bridge.getAgentStatus(id).clients) {
      assert.throws(() => bridge.connectAgent(id, c.id), { message: 'portable ' + name });
      assert.throws(() => bridge.disconnectAgent(id, c.id), { message: 'portable ' + name });
      if (c.id === 'gemini') assert.equal(fs.readFileSync(c.configPath, 'utf8'), '{}');
      else assert.equal(fs.existsSync(c.configPath), false);
    }
  }
  delete processEnv.PORTABLE_EXECUTABLE_DIR;
  assert.equal(probes.length, 0);
  for (const id of [null, '', 'claude', 'codex', 'constructor', ['code'], {}]) {
    assert.throws(() => bridge.connectAgent('claude', id), /Unsupported client/);
    assert.throws(() => bridge.disconnectAgent('claude', id), /Unsupported client/);
  }
  assert.throws(() => bridge.disconnectAgent('claude'), /Unsupported client/);
  assert.throws(() => bridge.disconnectAgent('gemini', 'code'), /Unsupported client/);
  const targeted = await bridge.connectAgent('claude', 'code');
  assert.deepEqual(targeted.clients.map(c => c.state), ['ready', 'missing']);
  assert.equal(fs.existsSync(targeted.clients[1].configPath), false);
  assert.equal((await bridge.connectClaude()).state, 'ready');
  assert.equal((await bridge.checkClaude()).state, 'ready');
  const clients = bridge.getClaudeStatus().clients;
  assert.equal(clients.length, 2);
  for (const client of clients) {
    const entry = JSON.parse(fs.readFileSync(client.configPath, 'utf8')).mcpServers.dayjob;
    assert.deepEqual(entry, client.id === 'code' ? { type: 'stdio', ...desired } : desired);
  }
  const [code, desktop] = clients.map(c => c.configPath);
  const saved = fs.readFileSync(desktop);
  const disconnected = await bridge.disconnectAgent('claude', 'code');
  assert.deepEqual(disconnected.clients.map(c => c.state), ['missing', 'ready']);
  assert.equal(disconnected.state, 'ready');
  assert.deepEqual(fs.readFileSync(desktop), saved);
  assert.equal(fs.existsSync(desktop + '.dayjob-backup'), false);
  assert.deepEqual(JSON.parse(fs.readFileSync(code)).mcpServers, {});
  const [on, off, other] = await Promise.all([
    bridge.connectAgent('claude', 'code'), bridge.disconnectAgent('claude', 'code'), bridge.disconnectAgent('claude', 'desktop'),
  ]);
  assert.deepEqual([on, off, other].map(result => result.clients.map(c => c.state)),
    [['ready', 'ready'], ['missing', 'ready'], ['missing', 'missing']]);
  assert.deepEqual(fs.readFileSync(desktop + '.dayjob-backup'), saved);
  const conflict = '{"mcpServers":{"dayjob":{"command":"other"}}}';
  fs.writeFileSync(desktop, conflict);
  await bridge.connectAgent('claude', 'code');
  const refused = await bridge.disconnectAgent('claude', 'desktop');
  assert.equal(refused.state, 'conflict');
  assert.match(refused.message, /not changed/);
  assert.deepEqual(refused.clients.map(c => c.state), ['ready', 'conflict']);
  assert.equal(fs.readFileSync(desktop, 'utf8'), conflict);
  await bridge.disconnectAgent('claude', 'code');
  for (const check of [startup, bridge.checkClaude]) {
    assert.equal((await check()).clients[0].state, 'missing');
    assert.deepEqual(JSON.parse(fs.readFileSync(code)).mcpServers, {});
  }
  for (const id of ['codex', 'gemini', 'antigravity']) {
    assert.equal(bridge.getAgentStatus(id).state, 'missing');
    assert.equal((await bridge.connectAgent(id)).state, 'ready');
    assert.equal(bridge.getAgentStatus(id).clients[0].id, id);
    assert.equal((await bridge.disconnectAgent(id, id)).state, 'missing');
    assert.equal((await bridge.checkAgent(id)).registered, false);
  }
});

test('health goes through the stdio bridge to a local stand-in service', async t => {
  const { create, file } = fixture(t);
  fs.mkdirSync(path.dirname(file));
  const requests = [];
  const service = http.createServer((req, res) => {
    requests.push([req.method, req.url, req.headers['x-dayjob-client']]);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end('{}');
  });
  await new Promise(resolve => service.listen(0, '127.0.0.1', resolve));
  t.after(() => service.close());
  const connection = create({
    command: process.execPath,
    args: [fileURLToPath(new URL('../integrations/mcp-server.mjs', import.meta.url))],
    env: { DAYJOB_URL: 'http://127.0.0.1:' + service.address().port },
    probe: probeDayjob,
  });
  const result = await connection.ensure();
  assert.equal(result.state, 'ready');
  assert.ok(result.toolCount > 0);
  assert.deepEqual(requests, [['GET', '/api/status', 'mcp']]);
});
