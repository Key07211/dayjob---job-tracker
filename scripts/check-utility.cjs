// Real desktop port and utility process; synthetic profile and loopback form only.
const { app, utilityProcess, BrowserWindow } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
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
app.on('window-all-closed', () => {});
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
// Exercise the real 0.81 scoring pool across HTTP, with a standalone
// executable that reads synthetic input locally. Its first probe succeeds,
// then three children wait at a gate until the parent verifies the limit.
async function checkPool(origin, call) {
  const shim = path.join(dir, process.platform === 'win32' ? 'fixture.cmd' : 'fixture');
  const program = path.join(dir, 'score.cjs');
  fs.writeFileSync(shim, process.platform === 'win32'
    ? `@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${process.execPath}" "${program}" %*\r\n`
    : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec "${process.execPath}" "${program}" "$@"\n`, { mode: 0o755 });
  fs.writeFileSync(program, `
    const fs = require('node:fs'), path = require('node:path');
    const file = n => path.join(__dirname, n);
    if (process.argv[2] === '--version') { console.log('dayjob-local-fixture'); process.exit(0); }
    if (process.argv[2] !== '-p') process.exit(1);
    process.stdin.resume();
    process.stdin.on('end', () => {
      const first = !fs.existsSync(file('probed'));
      if (first) fs.writeFileSync(file('probed'), '1');
      fs.writeFileSync(file('started-' + process.pid), '1');
      const deadline = Date.now() + 20000;
      function finish() {
        if (Date.now() > deadline) process.exit(2);
        if (!first && !fs.existsSync(file('release'))) return setTimeout(finish, 20);
        fs.writeFileSync(file('ended-' + process.pid), '1');
        console.log(JSON.stringify({ type: 'result', is_error: false, structured_output:
          { score: 81, verdict: 'good', summary: 'Fixture', strengths: ['SQL'], gaps: [], missing_keywords: [] } }));
      }
      finish();
    });
  `);
  await call('settings', { ai: { provider: 'claude-cli', claudeCommand: shim, parallel: 3, scoreMode: 'manual' } }, 'PATCH');
  const check = await (await fetch(origin + '/api/scoring/status?refresh=1')).json();
  assert.ok(check.available && check.detail.includes('dayjob-local-fixture'), 'only score with the local test double');
  const ids = [];
  for (let i = 0; i < 7; i++) {
    const row = await call('postings', { title: 'Analyst ' + i, jobUrl: 'https://example.invalid/jobs/' + i,
      company: 'Example', description: 'SQL skills required.' }, 'POST', 201);
    ids.push(row.id);
  }
  const marks = prefix => fs.readdirSync(dir).filter(name => name.startsWith(prefix + '-')).length;
  const release = () => fs.writeFileSync(path.join(dir, 'release'), '1');
  try {
    await call('scores', { postingIds: ids }, 'POST', 202);
    await waitFor(() => marks('started') >= 4);
    await delay(150);
    assert.equal(marks('started'), 4);
    assert.equal(marks('ended'), 1);
    // A status/control read must still be usable during concurrent scoring.
    assert.ok((await (await fetch(origin + '/api/status')).json()).scheduler.scoringBatch);
  } finally { release(); }
  await waitFor(() => marks('ended') === ids.length);
  for (let i = 0; i < 100; i++) {
    if (!(await (await fetch(origin + '/api/status')).json()).scheduler.scoringBatch) break;
    await delay(30);
  }
  const {items} = await (await fetch(origin + '/api/postings')).json();
  assert.equal(items.filter(item => item.score?.score === 81).length, ids.length);
  assert.equal(marks('started'), ids.length);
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
    copy: () => ({}), onApproval: card => approvals.push(card), getProfile: backend.profile, fileVersion: backend.fileVersion,
    resumes: backend.resumes, transcripts: backend.transcripts, onView: backend.publish });
  backend.publish();
  await call('settings', { language: 'en', applicant: { firstName: 'Synthetic' } }, 'PATCH');
  assert.equal(backend.preferences().language, 'en');
  assert.equal(backend.profile().firstName, 'Synthetic');
  const fake = Buffer.from('Synthetic analyst with Python and SQL skills. '.repeat(6));
  const cv = await call('resumes', { name: 'sample.txt', mime: 'text/plain', data: fake.toString('base64') }, 'POST', 201);
  assert.ok(backend.fileNames().includes('sample.txt'));
  assert.deepEqual((await backend.resumes.file(cv.id)).data, fake);
  await checkPool(origin, call);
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
  const result = JSON.stringify({ syntheticScores: 7, parallel: 3, approvals: approvals.length, submissions: sent, restarted: true, staleTokenRefused: true });
  fs.writeFileSync(path.join(dir, 'checks.json'), result);
  console.log(result);
  app.exit(0);
}).catch(async error => {
  console.error(error.stack);
  await backend?.close().catch(() => {});
  app.exit(1);
});
