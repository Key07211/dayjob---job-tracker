// Only local protocol fixtures. The job opens one host, then an identity
// provider walks through several pages before returning to the application.
const assert = require('node:assert/strict');
const { app, BrowserWindow, session, webContents } = require('electron');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
require('../desktop/smoke/quiet.cjs')(app);
const folder = mkdtempSync(path.join(tmpdir(), 'scheduled-login-'));
app.setPath('userData', folder);
app.commandLine.appendSwitch('disable-background-networking');

async function test() {
  await app.whenReady();
  const network = session.fromPartition('persist:dayjob-browser');
  const pages = new Map();
  for (const scheme of ['http', 'https']) network.protocol.handle(scheme, request =>
    new Response(pages.get(request.url) || '<p>Local fixture</p>', { headers: { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' } }));
  const window = new BrowserWindow({ show: false, opacity: 0, focusable: false, skipTaskbar: true, width: 1100, height: 800 });
  const browser = require('../desktop/browser.cjs').createBrowser({
    window, appOrigin: 'http://127.0.0.1:4318', settingsFile: path.join(folder, 'settings.json'), copy: () => ({}),
  });
  browser.setBounds({ x: 0, y: 0, width: 1024, height: 700 });
  browser.setAutoTrack(false);
  try {
    const errors = [];
    for (const kind of ['signin', 'sso']) {
      const job = 'https://jobs.example.test/jobs/' + kind;
      pages.set(job, '<h1>Apply</h1>');
      await browser.agent('open', { url: job }, { by: 'assistant', run: { key: kind, own: true }, batch: { home: 'jobs.example.test' } });
      const page = webContents.getAllWebContents().find(c => c.getURL() === job);
      const visit = async (url, body) => {
        pages.set(url, body);
        await page.loadURL(url);
        assert.equal(await page.executeJavaScript('document.readyState'), 'complete');
      };
      const check = async (name, expected = false) => {
        const status = await browser.parkStatus(kind);
        assert.equal(status.tab, 'live');
        if (status.completed !== expected) errors.push(kind + ' ' + name);
      };
      await visit(kind === 'sso' ? 'https://sso.example.test/start' : 'https://jobs.example.test/login', '<h1>Sign in</h1>');
      browser.parkRun(kind, { kind, since: new Date().toISOString() });
      await check('sign-in page');
      await visit('https://jobs.example.test/password', '<input type="password">');
      await check('password');
      await visit('https://second.example.test/code', '<label>Verification code<input autocomplete="one-time-code"></label>');
      await check('second-factor host');
      await visit('https://second.example.test/complete', '<h1>Processing</h1>');
      await check('new host visited while parked');
      await visit('https://jobs.example.test/login/identify', '<input type="email">');
      await check('login path without a password');
      await visit('https://jobs.example.test/next', '<h1>Sign in to continue</h1><input type="email">');
      await check('login heading on original host');
      await visit('https://jobs.example.test/verify', '<label>Verification code<input autocomplete="one-time-code"></label>');
      await check('one-time code on original host');
      await visit('https://jobs.example.test/form', '<h1>Application</h1><button>Sign in</button><input type="text">');
      await check('application on previously visited host', true);
      browser.parkRun(kind, null);
    }
    assert.deepEqual(errors, []);
    console.log('PASS signin and sso both wait across the identity redirects until the original application returns.');
  } finally {
    browser.dispose();
    window.destroy();
  }
}
app.on('window-all-closed', () => {});
test().then(() => app.exit(0), error => { console.error(error.stack); app.exit(1); });
