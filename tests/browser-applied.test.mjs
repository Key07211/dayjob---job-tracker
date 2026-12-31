import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';

test('a confirmed application is saved once after a 503, even if the page has changed', async t => {
  const service = await createApp({ dataDir: ':memory:', startScheduler: false, detectJobspy: async () => ({ available: false }) });
  t.after(() => service.close());
  const url = 'https://example.invalid/apply';
  const job = service.repo.upsertPosting(posting({ site: 'manual', externalId: '1', title: 'Analyst', jobUrl: url }));
  let page = { url, form: true, words: 'Apply for Analyst' };
  const contents = Object.assign(new EventEmitter(), {
    getURL: () => page.url, getTitle: () => '', isLoading: () => false, isLoadingMainFrame: () => false,
    isDestroyed: () => false, getZoomFactor: () => 1, setWindowOpenHandler() {}, loadURL: async () => {},
    mainFrame: { framesInSubtree: [] }, navigationHistory: { canGoBack: () => false, canGoForward: () => false },
    executeJavaScriptInIsolatedWorld: async (_, [{ code }]) => code.endsWith('.watch()') ? page : null,
  });
  const window = Object.assign(new EventEmitter(), {
    getContentSize: () => [1600, 900], isDestroyed: () => false, contentView: { addChildView() {} }, webContents: { send() {} },
  });
  const require = createRequire(import.meta.url);
  const electron = require.resolve('electron');
  require.cache[electron] = { loaded: true, exports: {
    app: new EventEmitter(),
    session: { fromPartition: () => ({ cookies: new EventEmitter(), getUserAgent: () => '', setUserAgent() {},
      setPermissionRequestHandler() {}, setPermissionCheckHandler() {} }) },
    WebContentsView: class { webContents = contents; setBackgroundColor() {} setBounds() {} setVisible() {} },
  } };
  t.after(() => { delete require.cache[electron]; });
  const { createBrowser } = require('../desktop/browser.cjs');
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
  const attempts = [];
  const browser = createBrowser({ window, appOrigin: 'http://127.0.0.1:4318', track: {
    async applied(input) {
      attempts.push(input);
      if (attempts.length === 1) throw Object.assign(new Error('offline'), { status: 503 });
      return service.trackApplied(input);
    },
  } });
  t.after(() => browser.dispose());
  const poll = async () => {
    t.mock.timers.tick(2500);
    await new Promise(resolve => setImmediate(resolve));
  };
  browser.show(url);
  await poll();
  page = { url, proof: 'strong', sentAt: Date.now() - 100, words: 'Application received' };
  await poll();
  assert.equal(attempts.length, 1);
  assert.equal(service.repo.listApplications().length, 0);

  browser.backendAvailable(false);
  page = { url: 'https://example.invalid/other' };
  await poll();
  assert.equal(attempts.length, 1);
  browser.backendAvailable(true);
  await poll();
  await poll();
  assert.equal(attempts.length, 2);
  assert.deepEqual(attempts[1], attempts[0]);
  assert.deepEqual(service.repo.listApplications().map(item => item.postingId), [job.id]);
  assert.equal(browser.state().applied.state, 'recorded');
});
