// No external I/O. Runs the real desktop-to-utility profile protocol
// against a throwaway data directory, including a utility restart.
const { app, utilityProcess } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const { startBackend } = require('../desktop/backend-host.cjs');
const path = require('node:path'),
  fs = require('node:fs'),
  os = require('node:os'),
  assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-private-'));
const config = { dataDir: path.join(root, 'sample'), distDir: root, startScheduler: false };
const env = {
  TMP: root,
  TEMP: root,
  USERPROFILE: root,
  LOCALAPPDATA: root,
  APPDATA: root,
  SystemRoot: process.env.SystemRoot,
  PATH: process.env.SystemRoot + '\\System32',
};
app.setPath('userData', root);
let client;
const create = async () =>
  startBackend({
    desktop: { onSettings() {}, notify() {}, keepAwake: () => () => {}, browser: {} },
    config,
    env,
    onExit() {},
    fork: (...args) => utilityProcess.fork(...args),
  });
async function check() {
  await app.whenReady();
  client = await create();
  const origin = await client.listen(0);
  const call = async (name, body, method = 'POST') => {
    const { csrfToken } = await (await fetch(origin + '/api/bootstrap')).json();
    const response = await fetch(origin + '/api/' + name, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': csrfToken },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, name + ' returned ' + response.status);
    return response.json();
  };
  const manage = async (type, obj = {}) => {
    const { nonce, profile } = await client.manage({ type: 'view' });
    return client.manage({ type, nonce, baseRevision: profile.revision, changeId: crypto.randomUUID(), ...obj });
  };
  const { review } = await client.manage({ type: 'view' });
  await manage('policy', { settings: { ...review, mode: 'independent' } });
  await call(
    'settings',
    {
      applicant: {
        firstName: 'Sample',
        experience: [
          { company: 'Test A', title: 'Data engineer', summary: 'SQL analysis, forecasts and dashboard reports.' },
          { company: 'Test B', title: 'Customer support', summary: 'Customer care, returns and support requests.' },
          { company: 'Test C', title: 'Warehouse staff', summary: 'Pack boxes for delivery.' },
        ],
      },
    },
    'PATCH'
  );
  const change = await client.manage({ type: 'view' });
  assert.deepEqual(change.profile.unverified, ['experience']);
  assert.ok(client.profile().blocked);
  await manage('confirm-profile');
  assert.equal(client.profile().blocked, false);
  const note = await call('assistant/memory', { text: '我目前在美国有工作许可，现在不需要公司担保，以后还不确定' });
  const start = await client.manage({ type: 'view' });
  assert.equal(start.profile.pending.length, 1);
  assert.equal(client.profile().blocked, true);
  const confirmed = await manage('decision', { choice: 'accept', id: start.profile.pending[0].id });
  assert.equal(confirmed.profile.acknowledged, true);
  assert.equal(client.profile().eligibility.now, 'no');
  assert.equal(client.profile().eligibility.authorized, 'yes');
  assert.equal(client.profile().eligibility.future, '');
  assert.equal(client.profile().needsSponsorship, '');
  console.log('Memory, pending change, confirmation and desktop acknowledgement');
  const old = client.profile();
  await client.close();
  client = await create();
  await client.listen(Number(new URL(origin).port));
  assert.equal(client.profile().revision, old.revision);
  assert.notEqual(client.profile().epoch, old.epoch);
  await assert.rejects(client.review({ op: 'live', epoch: old.epoch, revision: old.revision }), /PROFILE_STALE/);
  await call('assistant/memory/' + note.memory[0].id, {}, 'DELETE');
  assert.equal(client.profile().eligibility, null);
  assert.ok(client.profile().revision > old.revision);
  console.log('Restart, invalidation and deletion');
  const supplied = process.argv.find(x => x.startsWith('--fixtures='))?.slice(11);
  if (supplied) {
    const target = path.join(config.dataDir, 'local-models', 'e5-small-v1');
    fs.mkdirSync(target, { recursive: true });
    for (const name of ['tokenizer.json', 'model.onnx']) fs.copyFileSync(path.join(supplied, name), path.join(target, name));
    await manage('models', { tier: 'ultra', operation: 'check' });
    for (let i = 0; i < 250 && (await client.manage({ type: 'status' })).busy; i++) await wait(100);
    const state = await client.manage({ type: 'status' });
    assert.equal(state.active, 'ultra', state.error);
    const found = await manage('preview', { query: '数据库与数据分析' });
    assert.ok(found.sample.sources.includes('work-0'));
    console.log('Utility E5 real vectors', found.sample.sources);
    await manage('models', { operation: 'remove', tier: 'ultra' });
    assert.equal((await client.manage({ type: 'status' })).active, 'low');
    assert.ok(!fs.existsSync(path.join(target, 'model.onnx')));
    assert.ok(!fs.existsSync(path.join(target, 'tokenizer.json')));
    assert.equal(client.profile().experience.length, 3);
    console.log('Uninstalled; synthetic profile preserved');
  }
  await client.close();
}
check().then(
  () => app.exit(0),
  async error => {
    console.error(error.stack);
    await client?.close();
    app.exit(1);
  }
);
