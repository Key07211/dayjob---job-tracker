// Packaged-application integration. No real site, CLI request, model, email,
// or user profile. The parent can kill only the utility this smoke launched.
const assert = require('node:assert/strict');
const http = require('node:http');
const { once } = require('node:events');

async function checkBackend({ backend, origin, window, browser, until, crash }) {
  const ui = code => window.webContents.executeJavaScript(code);
  const info = () => ui('window.dayjobDesktop.getInfo()');
  const boot = async () => (await fetch(origin + '/api/bootstrap')).json();
  const first = await boot();
  const post = async (route, data, method = 'POST', token = first.csrfToken) => {
    const res = await fetch(origin + '/api/' + route, { method, headers: {
      'Content-Type': 'application/json', 'X-Dayjob-Token': token,
    }, body: JSON.stringify(data) });
    return { status: res.status, value: await res.json() };
  };
  assert.equal((await info()).backend, 'utility');
  const settings = { ai: { parallel: 3, scoreMode: 'manual' }, applicant: { firstName: 'Sample' } };
  assert.equal((await post('settings', settings, 'PATCH')).status, 200);
  assert.equal(backend.profile().firstName, 'Sample');
  const data = Buffer.from('Sample applicant. SQL and software testing. '.repeat(8));
  const resume = await post('resumes', { name: 'sample.txt', mime: 'text/plain', data: data.toString('base64') });
  assert.equal(resume.status, 201);
  assert.deepEqual((await backend.resumes.file(resume.value.id)).data, data);
  let sent = 0;
  const site = http.createServer((req, res) => {
    if (req.url.startsWith('/sent')) sent++;
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<title>Offline form</title><form action="/sent"><input value="draft"><button type="submit">Submit application</button></form>');
  });
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  try {
    const url = 'http://127.0.0.1:' + site.address().port + '/apply';
    const open = await post('browser/open', { url });
    assert.equal(open.status, 200);
    const active = browser.state().activeId;
    const page = (await post('browser/read', {})).value;
    const button = page.elements.find(item => item.name === 'Submit application');
    assert.ok(button, 'the test form loaded');
    const work = post('browser/click', { ref: button.ref }).catch(() => null);
    assert.ok(await until(() => browser.state().approval, 8000), 'approval visible');
    const oldApproval = browser.state().approval.id;
    const before = await ui('performance.timeOrigin');
    // A lost owner must cancel the old question, preserve the page and let
    // React get a fresh token without a page reload or replaying the click.
    crash();
    await work;
    assert.ok(await until(() => ui("document.querySelector('.backend-notice')?.textContent.includes('Reconnected')"), 20000), 'renderer reconnected');
    assert.equal((await info()).backend, 'utility');
    assert.equal(await ui('performance.timeOrigin'), before);
    assert.equal(browser.state().activeId, active);
    assert.equal(browser.state().approval, null);
    browser.answer(oldApproval, true);
    const second = await boot();
    assert.notEqual(first.csrfToken, second.csrfToken);
    assert.equal(second.settings.ai.parallel, 3);
    assert.equal(second.resumes[0]?.id, resume.value.id);
    assert.equal((await post('settings', { language: 'zh' }, 'PATCH')).status, 403);
    await ui("document.querySelector('.language-toggle').click(); true");
    assert.ok(await until(async () => (await boot()).settings.language === 'zh', 8000), 'renderer saved with new token');
    crash();
    assert.ok(await until(() => ui("document.querySelector('.backend-notice')?.textContent.includes('同进程')"), 20000), 'bounded fallback');
    assert.equal((await info()).backend, 'local');
    assert.equal((await boot()).settings.ai.parallel, 3);
    assert.equal((await post('settings', { language: 'en' }, 'PATCH', second.csrfToken)).status, 403);
    assert.equal(sent, 0);
    return { ok: true, utility: true, attachments: true, retainedPage: true, staleTokenRefused: true,
      approvalCancelled: true, settingsPreserved: true, fallback: true };
  } finally { site.close(); site.closeAllConnections(); }
}

module.exports = { checkBackend };
