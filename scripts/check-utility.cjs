// Real desktop port and utility process; synthetic profile and loopback form only.
const { app, utilityProcess, BrowserWindow } = require('electron');
const { startBackend } = require('../desktop/backend-host.cjs');
const { createBrowser } = require('../desktop/browser.cjs');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');
const path = require('node:path');
const fs = require('node:fs');
const http = require('node:http');
const assert = require('node:assert/strict');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dayjob-split-'));
app.setPath('userData', dir);
const env = { TEMP: dir, TMP: dir, USERPROFILE: dir, HOME: dir, APPDATA: dir, LOCALAPPDATA: dir,
  SystemRoot: process.env.SystemRoot, PATH: process.platform === 'win32' ? process.env.SystemRoot + '\\System32' : dir };
const config = { dataDir: path.join(dir, 'db'), distDir: dir, startScheduler: false };
let browser, backend, child, exits = 0, sent = 0;
const site = http.createServer((req, res) => {
  if (req.url.startsWith('/sent')) sent++;
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end(req.url.startsWith('/sent') ? 'Application received' : '<form action="/sent"><label>Resume<input type="file" name="resume"></label><button type="submit">Submit application</button></form>');
});
const desktop = {
  notify() {}, keepAwake: () => () => {}, onSettings() {},
  browser: {
    space: () => browser.space(), view: () => browser.view(), runAddress: key => browser.runAddress(key),
    run: (...args) => browser.agent(...args),
  },
};
const launch = () => startBackend({ desktop, config, env, onExit: () => { exits++; },
  fork: (...args) => (child = utilityProcess.fork(...args)) });
async function waitFor(test) {
  for (let i = 0; i < 200; i++) { if (test()) return; await delay(50); }
  throw new Error('Test condition timed out');
}
app.whenReady().then(async () => {
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  const form = 'http://127.0.0.1:' + site.address().port + '/apply';
  const window = new BrowserWindow({ show: false });
  backend = await launch();
  const origin = await backend.listen(0);
  const boot = async () => (await (await fetch(origin + '/api/bootstrap')).json()).csrfToken;
  let token = await boot();
  assert.ok(token);
  const call = async (route, body, method = 'POST', status = 200) => {
    const result = await fetch(origin + '/api/' + route, { method, headers: { 'X-Dayjob-Token': token,
      'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await result.json();
    assert.equal(result.status, status, route + ' ' + result.status + ' ' + (data.error || ''));
    return data;
  };
  const approvals = [];
  browser = createBrowser({ window, appOrigin: origin, settingsFile: path.join(dir, 'browser.json'),
    copy: () => ({}), onApproval: card => approvals.push(card), getProfile: backend.profile,
    resumes: backend.resumes, transcripts: backend.transcripts, onView: backend.publish });
  backend.publish();
  await call('settings', { language: 'en', applicant: { firstName: 'Synthetic' } }, 'PATCH');
  assert.equal(backend.preferences().language, 'en');
  assert.equal(backend.profile().firstName, 'Synthetic');
  const fake = Buffer.from('Synthetic analyst with Python and SQL skills. '.repeat(6));
  const cv = await call('resumes', { name: 'sample.txt', mime: 'text/plain', data: fake.toString('base64') }, 'POST', 201);
  assert.ok(backend.fileNames().includes('sample.txt'));
  assert.deepEqual((await backend.resumes.file(cv.id)).data, fake);
  await call('browser/open', { url: form });
  await call('browser/upload', { resumeId: cv.id });
  const read = await call('browser/read', {});
  const button = read.elements.find(item => item.name === 'Submit application');
  assert.ok(button);
  const declined = call('browser/click', { ref: button.ref }, 'POST', 409);
  await waitFor(() => approvals.length === 1);
  browser.answer(approvals[0].id, false);
  await declined;
  assert.equal(sent, 0);
  const stale = call('browser/click', { ref: button.ref }, 'POST', 409);
  await waitFor(() => approvals.length === 2);
  await call('settings', { applicant: { firstName: 'Changed' } }, 'PATCH');
  browser.answer(approvals[1].id, true);
  await stale;
  assert.equal(sent, 0);
  const accepted = call('browser/click', { ref: button.ref });
  await waitFor(() => approvals.length === 3);
  browser.answer(approvals[2].id, true);
  await accepted;
  await waitFor(() => sent === 1);
  await call('browser/open', { url: form + '?second' });
  const second = (await call('browser/read', {})).elements.find(item => item.name === 'Submit application');
  const interrupted = call('browser/click', { ref: second.ref }).then(() => false, () => true);
  await waitFor(() => approvals.length === 4);
  child.kill();
  await waitFor(() => exits === 1 && !browser.state().approval);
  assert.equal(await interrupted, true);
  browser.answer(approvals[3].id, true);
  browser.dispose();
  await assert.rejects(backend.resumes.file(cv.id), /disconnected/);
  backend = await launch();
  assert.equal(await backend.listen(Number(new URL(origin).port)), origin);
  const next = await boot();
  assert.ok(next && token !== next);
  await call('settings', { language: 'zh' }, 'PATCH', 403);
  assert.equal(backend.preferences().language, 'en');
  assert.equal(sent, 1);
  await Promise.all([backend.close(), backend.close()]);
  assert.equal(exits, 1);
  console.log(JSON.stringify({ approvals: approvals.length, submissions: sent, restarted: true, staleTokenRefused: true }));
  app.exit(0);
}).catch(async error => {
  console.error(error.stack);
  await backend?.close().catch(() => {});
  app.exit(1);
});
