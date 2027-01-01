// Local HTTP fixtures and a fake engine exercise the real Dayjob browser and assistant.
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { app, BrowserWindow, session } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const { createBrowser } = require('../desktop/browser.cjs');
const { join } = require('node:path');
const root = require('node:fs').mkdtempSync(join(require('node:os').tmpdir(), 'dj-preflight-'));
app.setPath('userData', root);
app.commandLine.appendSwitch('disable-background-networking');

const live = '<h1>Analyst at Sample Company</h1><button>Apply now</button>';
const cases = {
  dead: { codes: [404, 404], gone: true }, removed: { codes: [410, 410], gone: true },
  normal: { codes: [200] }, retry: { codes: [404, 200] },
  withdrawn: { codes: [200], gone: true, html: '<h1>Analyst</h1><p role="alert">This position has been withdrawn.</p>' },
  closed: { codes: [200], gone: true, html: '<h1>该岗位已停止招聘</h1>' },
  busy: { codes: [503,503], html: '<h1>This job is closed</h1>', expect: /HTTP 503/ },
  mixed: { codes: [404,502], expect: /HTTP 502/ },
  denied: { codes: [403], html: '<h1>This job is closed</h1>' },
  verify: { codes: [200], html: '<h1>This job is closed</h1><input autocomplete="one-time-code" aria-label="Verification code">' },
  live: { codes: [404], html: live }, limited: { codes: [429] },
  gate: { codes: [404], html: '<h1>Sign in</h1><input type="password">' },
  secrets: { codes: [200], query: '?jobId=19&code=JOB-775&otp=719284#password=FixturePassword42',
    html: '<input aria-label="Account" value="visible-fixture"><input type="password" value="FixturePassword42">' +
      '<input autocomplete="one-time-code" aria-label="Verification code" value="719284">' },
  'R-3141': { codes: [404, 404], location: 'Austin, TX', alternate: 'Data Analyst ? Example', expect: /Data Analyst/ },
  'R-6155': { codes: [404, 404], location: 'Boston, MA', alternate: 'Accountant ? Other', expect: /Accountant/ },
};
async function main() {
  await app.whenReady();
  const { createApp } = await import('../server/app.mjs');
  const { posting } = await import('../server/jobs/normalize.mjs');
  const net = session.fromPartition('persist:dayjob-browser');
  let externalRequests = 0, trial;
  for (const scheme of ['https', 'http']) net.protocol.handle(scheme, req => {
    const { pathname, hostname } = new URL(req.url);
    if (!hostname.endsWith('.example') || req.method !== 'GET') throw Error('Unexpected request');
    if (!trial || ![trial.route, trial.altRoute].includes(pathname)) return new Response('');
    trial.requests.push(pathname);
    const alt = pathname === trial.altRoute && trial.alternate;
    const status = alt ? 200 : (trial.codes[trial.requests.length - 1] ?? 200);
    const html = alt ? `<h1>${alt}</h1><p>${trial.location}</p><button>Apply now</button>`
      : trial.html || (status === 200 ? live : '<h1>Not Found</h1>');
    return new Response(`<html><title>${alt || 'Sample'}</title><body>${html}</body></html>`,
      { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
  });
  const window = new BrowserWindow({ show: false, opacity: 0, skipTaskbar: true, focusable: false, width: 1024, height: 760 });
  const browser = createBrowser({ window, appOrigin: 'http://127.0.0.1:4318', settingsFile: join(root, 'browser.json'), copy: () => ({}) });
  browser.setBounds({ x: 0, y: 0, width: 980, height: 700 });
  const engine = { id: 'claude-cli', status: async () => ({ available: true }), live: () => false, close() {}, closeAll() {},
    async send({ text, onText, onStep, callTool }) {
      trial.prompts.push(text);
      await callTool('open_application', { id: trial.postingId });
      if (trial.codes.at(-1) >= 500) {
        trial.reload = (await callTool('browser_navigate', {action:'reload'})).ok;
      }
      if (trial.query) trial.normal = (await callTool('browser_read', {})).content;
      onStep({ model: 'fake', usage: { inputTokens: 10, outputTokens: 1 } });
      onText('Fixture complete.');
      return { model: 'fake', rounds: 1 };
    } };
  const service = await createApp({ dataDir: ':memory:', distDir: root, startScheduler: false, notify() {},
    fetch: async () => { externalRequests++; throw Error('Unexpected server-side network request'); },
    detectJobspy: async () => ({ available: false }), assistantEngines: { 'claude-cli': engine }, providers: { 'claude-cli': engine },
    browser: { ...browser, preflight: true, async run(action, input, ctx) {
      assert.ok(['open', 'read', 'navigate'].includes(action));
      const result = await browser.agent(action, input, ctx);
      trial.actions.push([action, result.page?.id]);
      return result;
    } } });
  try {
    const origin = await service.listen(0);
    const { csrfToken } = await (await fetch(origin + '/api/bootstrap')).json();
    const headers = { 'Content-Type': 'application/json', 'X-Dayjob-Token': csrfToken };
    async function call(name, body) {
      const response = await fetch(origin + '/api/assistant/' + name, { method: body ? 'POST' : 'GET', headers, body: JSON.stringify(body) });
      assert.ok(response.ok, name + ' HTTP ' + response.status);
      return response.json();
    }
    for (const [key, fixture] of Object.entries(cases)) {
      const { codes, query = '', gone, alternate, location, expect } = fixture;
      const route = alternate ? '/jobs/' + key : '/' + key, altRoute = '/positions/' + key;
      const add = (site, jobUrl) => service.repo.upsertPosting(posting({ site, externalId: key, jobUrl, location,
        title: alternate ? 'Data Analyst' : 'Analyst ' + key, company: alternate ? 'Example' : 'Sample Company' })).id;
      const postingId = add('manual', 'https://' + (alternate ? 'jobs' : key) + '.example' + route + query);
      trial = { ...fixture, postingId, route, altRoute, requests: [], prompts: [], actions: [] };
      const other = alternate && add('indeed', 'https://careers.example' + altRoute);
      const { run: { id } } = await call('applications', { postingId });
      const current = () => call('conversations/' + id);
      let record = await current();
      for (let i = 0; record.run.state !== 'done' && i < 240; i++) record = await wait(50).then(current);
      const { run, turns } = record, { actions, prompts, requests, normal } = trial;
      console.log(key, run.outcome, 'model', prompts.length, 'requests', requests.length, actions);
      assert.deepEqual(requests, alternate ? [route, route, altRoute] : codes.map(() => route));
      assert.deepEqual([run.state, prompts.length, !!service.repo.getPosting(postingId).closedAt], ['done', gone ? 0 : 1, !!gone]);
      const expected = requests.map(() => 'open').concat(gone || codes.at(-1) >= 500 ? [] : query ? ['read', 'read'] : ['read']);
      assert.ok(actions[0][1]);
      assert.deepEqual(actions, expected.map(action => [action, actions[0][1]]));
      if (codes.at(-1) >= 500) assert.equal(trial.reload, false);
      if (gone) {
        assert.deepEqual([run.outcome, run.steps, run.tokens, run.cost ?? 0], ['gone', 0, 0, 0]);
        assert.deepEqual([turns.at(-1).endReason.outcome, turns.at(-1).stopped], ['gone', false]);
        assert.equal((await browser.runPages(id)).length, 0);
        await call('runs/' + id + '/reopen', {});
        assert.equal(service.repo.getPosting(postingId).closedAt, null);
      }
      if (expect || key === 'normal' || key === 'retry') assert.match(prompts[0], expect || /Analyst at Sample Company/);
      const sibling = other && service.repo.getPosting(other);
      if (alternate) assert.deepEqual([sibling.duplicateOf, sibling.closedAt], [postingId, null]);
      if (key === 'secrets') {
        for (const text of [prompts[0], normal]) assert.match(text, /visible-fixture/);
        for (const text of [prompts[0], normal]) assert.match(text, /jobId=19&code=JOB-775/);
        assert.doesNotMatch(JSON.stringify([prompts, normal, turns]), /FixturePassword42|719284/);
        assert.equal(turns.at(-1).error, null);
      }
    }
    assert.equal(externalRequests, 0);
  } finally {
    await service.close();
    browser.dispose();
    window.destroy();
  }
}
main().then(() => app.exit(0), e => { console.error(e.stack); app.exit(1); });
