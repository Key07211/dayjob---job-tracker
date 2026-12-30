import test from 'node:test';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createModelFiles } from '../server/local/model-files.mjs';

test('a download never installs partial or unverified files; removing only owned assets preserves neighbors', async t => {
  const path = mkdtempSync(join(tmpdir(), 'dayjob-model-'));
  t.after(() => rmSync(path, { recursive: true, force: true }));
  const text = 'sample data',
    file = {
      name: 'model.onnx',
      source: 'onnx/model_quantized.onnx',
      size: text.length,
      sha: createHash('sha256').update(text).digest('hex'),
    };
  let gate,
    mode = 'bad';
  const files = createModelFiles(path, {
    assets: [file],
    request: async (url, options) => {
      if (mode === 'redirect')
        return new Response(null, { status: 302, headers: { location: 'https://outside.example/model.onnx' } });
      if (mode === 'timeout')
        return new Promise((_, reject) => {
          gate = () => reject(Error('offline'));
        });
      return new Response(mode === 'good' ? text : 'wrong bytes');
    },
  });
  assert.ok(!files.present());
  await assert.rejects(files.install({}), /MODEL_INTEGRITY/);
  assert.ok(!files.present());
  mode = 'redirect';
  await assert.rejects(files.install({}), /MODEL_ORIGIN/);
  mode = 'good';
  await files.install({});
  assert.ok(files.present());
  writeFileSync(join(path, 'shared.dat'), 'unrelated');
  await files.remove();
  assert.ok(!files.present());
  assert.ok(existsSync(join(path, 'shared.dat')));
});

import { createLocalModels } from '../server/local/models.mjs';
import { createOllama, MODEL, DIGEST } from '../server/local/ollama.mjs';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';

test('medium is selected before download; only a healthy runtime moves the needle, shared assets survive downgrade', async t => {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  let installed = false,
    healthy = false,
    generating = false;
  const files = {
    present: () => installed,
    verify: async () => installed,
    install: async ({ progress }) => {
      progress(12);
      installed = true;
    },
    remove: async () => {
      installed = false;
    },
  };
  const runtime = {
    attach: async () => ({ shared: true }),
    ready: async () => true,
    close: async () => {},
    remove: async () => assert.fail('shared model must stay installed'),
    draft: async () => {
      generating = true;
      return 'Synthetic suggestion';
    },
  };
  const fakeVector = () => ({
    vector: async () => {
      if (!healthy) throw Error('MODEL_INFERENCE');
      return new Float32Array([1]);
    },
    close: async () => {},
  });
  const local = createLocalModels({ db, repo, files, runtime, createWorker: fakeVector, free: () => 8 * 1024 ** 3 });
  t.after(async () => {
    await local.close();
    db.close();
  });
  assert.equal(local.status().selected, 'ultra');
  assert.equal(local.status().active, 'low');
  assert.equal(installed, false);
  await local.command({ operation: 'install', tier: 'ultra' });
  await local.drain();
  assert.equal(local.status().semantic, true);
  assert.equal(local.status().active, 'low');
  healthy = true;
  await local.command({ operation: 'check', tier: 'ultra' });
  await local.drain();
  assert.equal(local.status().active, 'ultra');
  await local.command({ operation: 'attach', tier: 'persistent' });
  await local.drain();
  assert.equal(local.status().active, 'persistent');
  assert.equal(local.status().shared, true);
  await local.command({ operation: 'remove', tier: 'persistent' });
  assert.equal(local.status().active, 'ultra');
  await local.command({ operation: 'remove', tier: 'ultra' });
  assert.equal(local.status().selected, 'low');
  assert.equal(installed, false);
  assert.equal(generating, false);
});
test('local chat rejects redirects and remote or replaced models and never receives a scoring credential', async () => {
  const paths = [];
  let digest = DIGEST,
    redirect = false;
  const service = createOllama({
    dir: 'unused',
    request: async (url, options) => {
      assert.ok(String(url).startsWith('http://127.0.0.1:11434/api/'));
      assert.equal(options.redirect, 'error');
      assert.ok(!options.headers?.Authorization);
      const path = new URL(url).pathname;
      paths.push(path);
      if (redirect) return new Response(null, { status: 302, headers: { location: 'https://outside.example' } });
      if (path === '/api/tags') return Response.json({ models: [{ name: MODEL, digest }] });
      if (path === '/api/show') return Response.json({ capabilities: ['completion'] });
      return Response.json({ done: true, model: MODEL, message: { content: '{"draft":"Test"}' } });
    },
  });
  assert.ok((await service.attach()).shared);
  digest = 'changed';
  await assert.rejects(service.draft('test'), /MODEL_VERSION/);
  redirect = true;
  await assert.rejects(service.attach(), /MODEL_/);
  await service.close();
  assert.ok(!paths.includes('/api/delete'));
});

test('a paused download can be cancelled and does not activate an untested tier', async t => {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  let remove = 0;
  const files = {
    present: () => false,
    verify: async () => false,
    remove: async () => {
      remove++;
    },
    install: async ({ signal }) =>
      new Promise((ok, fail) => signal.addEventListener('abort', () => fail(signal.reason), { once: true })),
  };
  const runtime = { close: async () => {}, ready: () => false };
  const local = createLocalModels({ db, repo, files, runtime, free: () => 8 * 1024 ** 3 });
  t.after(async () => {
    await local.close();
    db.close();
  });
  await local.command({ operation: 'install', tier: 'ultra' });
  await local.command({ operation: 'pause', tier: 'ultra' });
  assert.ok(local.status().paused);
  assert.equal(local.status().active, 'low');
  await local.command({ operation: 'cancel', tier: 'ultra' });
  assert.equal(local.status().paused, false);
  assert.equal(remove, 1);
  assert.equal(local.status().active, 'low');
});

test('insufficient memory falls back without downloading or sending history anywhere', async t => {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  repo.facts = { current: () => ({ revision: 1 }) };
  repo.updateSettings({ applicant: { experience: [{ title: 'Data analyst', summary: 'Test profile' }] } });
  const files = { present: () => false, verify: async () => false, install: async () => assert.fail('should not download') };
  const runtime = { close: async () => {} };
  const local = createLocalModels({ db, repo, files, runtime, free: () => 512 * 1024 ** 2 });
  t.after(async () => {
    await local.close();
    db.close();
  });
  await local.command({ operation: 'install', tier: 'ultra' });
  await local.drain();
  assert.equal(local.status().active, 'low');
  assert.equal(local.status().error, 'MODEL_PRESSURE');
  assert.equal((await local.suggest('data analyst')).tier, 'low');
});

test('shutdown cancels an exclusive uninstall before disposing of its database', async t => {
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  repo.setMeta('localModelConfig', { selected: 'persistent', large: true, shared: false });
  const gate = Promise.withResolvers();
  let given;
  const runtime = {
    remove: signal => {
      given = signal;
      return gate.promise;
    },
    close: async () => {},
    ready: () => false,
  };
  const local = createLocalModels({ db, repo, files: { present: () => false }, runtime });
  t.after(() => db.close());
  const removing = local.command({ operation: 'remove', tier: 'persistent' }).catch(() => {});
  await new Promise(resolve => setImmediate(resolve));
  const closing = local.close();
  assert.equal(given?.aborted, true);
  gate.resolve();
  await Promise.all([closing, removing]);
});
