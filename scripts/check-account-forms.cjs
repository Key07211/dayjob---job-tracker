// All forms are fixtures, intercepted before any network access. Do not
// enter an account name or request a reset from an external service.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { app, BrowserWindow, session } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const { loginScript } = require('../desktop/login.cjs');
const { PAGE_SOURCE } = require('../desktop/browser-page.cjs');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-account-test-')));
app
  .whenReady()
  .then(async () => {
    let html = '';
    const ses = session.fromPartition('test-identity');
    ses.protocol.handle(
      'https',
      () => new Response(html, { headers: { 'content-type': 'text/html;charset=utf-8', 'cache-control': 'no-store' } })
    );
    const w = new BrowserWindow({
      show: false,
      webPreferences: { partition: 'test-identity', contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    const open = async (url, body) => {
      html = body;
      await w.webContents.loadURL(url);
    };
    const run = code => w.webContents.executeJavaScriptInIsolatedWorld(1077, [{ code }]);
    const login = (method, args) => run(loginScript(method, args));
    const signIn =
      '<h2>Sign in</h2><form><input id="email" placeholder="Email" autocomplete="off"><input type="password" placeholder="Password" autocomplete="new-password"><a>Forgot password?</a><button>Sign in</button></form><a>Create account</a>';
    await open('https://lifeattiktok.com/login', signIn);
    assert.equal((await login('probe')).form, 'login', 'the sign-in page is not a create-account form');
    assert.equal((await login('signup')).creates, false);
    for (const path of ['forgot-password', 'reset-password', 'create-account']) {
      await open('https://lifeattiktok.com/' + path, signIn.replace('Sign in</h2>', 'Reset password</h2>'));
      assert.notEqual((await login('probe')).form, 'login', 'do not offer saved passwords on renewal forms');
    }
    console.log('Login distinguished from signup and recovery');
    // The public page draws its Sign in button beside the form.
    const outside = '<div>' + signIn.replace('<button>Sign in</button></form>', '</form><button>Sign in</button>') + '</div>';
    await open('https://lifeattiktok.com/login', '<title>Sign in</title>' + outside);
    assert.equal((await login('probe')).form, 'login', 'Sign in sits outside the form');
    await open('https://lifeattiktok.com/login', outside.replace('</div>', '<button>Sign in</button></div>'));
    assert.notEqual((await login('probe')).form, 'login', 'ambiguous external action');
    await open('https://unrelated.example/login', signIn);
    assert.notEqual((await login('probe')).form, 'login', 'keep new-password protection outside the verified origin');
    const resetUrl = 'https://www.ibm.com/account/reg/us-en/reset-password';
    const reset =
      '<h1>Reset your password</h1><form><label for="ibmid">IBMid</label><input id="ibmid" type="text"><button>Continue</button></form>';
    await open(resetUrl, reset);
    assert.equal((await login('recover')).box, true, 'IBMid is the username on the reset form');
    assert.equal((await login('probe')).step, null, 'reset must never auto-send a username');
    await open('https://anonymous.example/reset-password', reset);
    assert.equal((await login('recover')).box, false, 'no general account match for a brand-like id');
    console.log('IBMid reset identification');
    await open(
      resetUrl,
      '<h1>Reset your password</h1><form><p>Enter the 14-digit code from your email.</p><input id="verificationCode" maxlength="14"></form>'
    );
    const challenge = await login('code');
    assert.equal(challenge.box, true, 'recognize the reset field and keep it private');
    assert.equal(challenge.length, 14);
    assert.equal((await login('codeHold', { length: 6, digits: true })).ok, false, 'no short reset code');
    assert.equal((await login('codeHold', { length: 14, digits: true })).ok, true);
    const values = await run(PAGE_SOURCE + '.values({})');
    assert.equal(values.fields[0].kind, 'secret');
    console.log('Long verification field is private');
    const marker = '7329';
    await open(
      'https://private.example/check',
      '<div><div data-automation-id="dateSectionYear-display" style="height:22px"></div><input role="spinbutton" type="password" value="' +
        marker +
        '" data-automation-id="dateSectionYear-input"></div>'
    );
    const snapshot = await run(PAGE_SOURCE + '.snapshot({})');
    assert.equal(JSON.stringify(snapshot).includes(marker), false, 'a secret field cannot expose a number by claiming date markup');
    console.log('secret values are not calendar parts');
    w.destroy();
    app.exit(0);
  })
  .catch(error => {
    console.error(error.stack);
    app.exit(1);
  });
