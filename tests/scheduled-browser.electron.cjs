// Targeted local Electron test. All requests resolve inside the test partition.
const { app, BrowserWindow, session, webContents } = require('electron');
const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
require('../desktop/smoke/quiet.cjs')(app);
const directory = mkdtempSync(path.join(tmpdir(), 'scheduled-browser-'));
app.setPath('userData', directory);
app.commandLine.appendSwitch('disable-background-networking');

async function test() {
  await app.whenReady();
  const pages = new Map();
  const network = session.fromPartition('persist:dayjob-browser');
  let sends = 0;
  for (const scheme of ['http','https']) network.protocol.handle(scheme, request => {
    if (request.method === 'POST') sends++;
    return new Response(pages.get(request.url) || '', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  });
  const window = new BrowserWindow({ show:false, opacity:0, focusable:false, skipTaskbar:true, width:1100, height:800 });
  const profile = { firstName: 'Sam', workAuthorized:'yes' };
  const review = [];
  const browser = require('../desktop/browser.cjs').createBrowser({
    window, appOrigin:'http://127.0.0.1:4318', settingsFile:path.join(directory,'test.json'), copy:()=>({}), getProfile:()=>profile,
    sendingMs: 300,
    review: async request => {
      review.push(request);
      return request.op === 'reserve' ? { intent: 'pending' } : { local:true };
    }
  });
  browser.setBounds({x:0,y:0,width:1024,height:700});
  browser.setAutoTrack(false);
  const open = async (key, body) => {
    const url = 'https://example.test/jobs/' + key;
    pages.set(url, '<h1>Apply</h1><form onsubmit="event.preventDefault();fetch(\'/posted\',{method:\'POST\'})">' +
      body + '<button>Submit application</button></form>');
    const action = (name, input={}) => browser.agent(name, input,
      { by:'assistant', run:{ key, own:true, job:'Example'}, batch:{ home:'example.test' } });
    await action('open', { url });
    const page = webContents.getAllWebContents().find(c=>c.getURL()===url);
    const read = async () => (await action('read')).elements;
    const click = async pattern => action('click', { ref: (await read()).find(e=>pattern.test(e.name)).ref });
    return { page, action, read, click };
  };
  try {
    const a = await open('questions', `
      <label>Are you legally authorized to work in the United States?<select required id="permit"><option>No</option><option>Yes</option></select></label>
      <label>Will you now or in the future require sponsorship?<select id="sponsor" required><option value="">Select</option><option>Yes</option><option>No</option></select></label>
      <label>Desired salary<input required id="salary"></label>
      <label>First name<input required id="first"></label>
      <iframe src="https://example.test2/recaptcha/badge" style="display:none"></iframe>`);
    const labels = await a.read();
    const answer = (label, value) => ({ref:labels.find(x=>label.test(x.name)).ref, value});
    const filled = await a.action('answers', { answers:[answer(/salary/i,'999'),answer(/First name/,'Sam')] });
    assert.equal(filled.answered, 1);
    assert.deepEqual(await a.page.executeJavaScript('[salary.value, first.value]'), ['', 'Sam']);
    await assert.rejects(a.click(/Submit application/), error => {
      assert.equal(error.parked?.kind,'missing');
      assert.deepEqual(error.parked.missing.map(q=>q.kind), ['select','text']);
      assert.ok(!JSON.stringify(error.parked).includes('999'));
      browser.parkRun('questions', {...error.parked,since:new Date().toISOString()});
      return true;
    });
    assert.equal(sends, 0);
    assert.equal(await a.page.executeJavaScript('permit.value'), 'Yes');
    profile.eligibility = {country:'US', authorized:'yes', now:'no', future:'no'};
    profile.salary = '100000';
    browser.parkRun('questions',null);
    await a.click(/Submit application/);
    assert.deepEqual(await a.page.executeJavaScript('[first.value, permit.value, sponsor.value, salary.value]'), ['Sam','Yes','No','100000']);
    assert.equal(sends,1);
    console.log('PASS grouped missing fields, retained edits, correction and hidden badge');
    Object.assign(profile, { reviewMode:'basic', reviewEnabled:false, epoch:1, revision:1 });
    const b = await open('human', `<button type="button" id="challenge" onclick="window.pressed=true">I'm not a robot</button>`);
    await assert.rejects(b.click(/robot/), e=>e.parked?.kind==='human');
    browser.parkRun('human',{kind:'human',since:new Date().toISOString()});
    assert.deepEqual(await browser.parkStatus('human'), {tab:'live', completed:false, userAction:false});
    assert.equal(await b.page.executeJavaScript('!!window.pressed'),false);
    await b.page.executeJavaScript('challenge.remove()');
    assert.deepEqual(await browser.parkStatus('human'), {tab:'live', completed:true, userAction:false});
    browser.parkRun('human',null);
    console.log('PASS human check untouched and automatic disappearance observed');
    const c = await open('frame', '<iframe src="https://example.test2/recaptcha/challenge" width="320" height="250"></iframe>');
    browser.parkRun('frame',{kind:'human',since:new Date().toISOString()});
    assert.equal((await browser.parkStatus('frame')).completed,false);
    const tab = browser.state().tabs.find(item=>item.conversation==='frame');
    browser.command('switch',tab.id);
    c.page.emit('before-mouse-event', {}, {type:'mouseDown'});
    await c.page.executeJavaScript("document.querySelector('iframe').remove()");
    assert.deepEqual(await browser.parkStatus('frame'),{tab:'live',completed:true,userAction:true});
    assert.equal(sends,1);
    assert.equal(review.filter(r=>r.op==='reserve').length, 0);
    assert.equal(await browser.recover(['frame']),true);
    console.log('PASS user interaction distinguished from auto-completion, recovery did not replay send');
    const pending = await open('pending','<label>City<input value="San Jose"></label>');
    await pending.page.executeJavaScript(`document.forms[0].onsubmit = event => {
      event.preventDefault();
      document.querySelector('button').disabled = true;
      const check = document.createElement('textarea');
      check.name = 'g-recaptcha-response';
      document.body.append(check);
      fetch('/posted',{method:'POST'});
    }; true`);
    await assert.rejects(pending.click(/Submit application/),e=>e.parked?.kind==='human');
    assert.equal(sends,2);
    assert.equal(review.filter(r=>r.op==='reserve').length, 1);
    assert.deepEqual(review.filter(r=>r.op==='unconfirmed'),[{op:'unconfirmed',intent:'pending',awaitingReceipt:true}]);
    browser.parkRun('pending',{kind:'human',since:new Date().toISOString()});
    await pending.page.executeJavaScript("document.querySelector('textarea').value='done'");
    assert.equal((await browser.parkStatus('pending')).completed,true);
    assert.equal(sends,2);
    console.log('PASS an outstanding receipt after a real send is kept, no second POST on local observation');
    delete profile.salary;
    const d = await open('manual','<label>Desired salary<input required id="pay"></label>');
    await assert.rejects(d.click(/Submit application/),e=>e.parked?.kind==='missing');
    browser.parkRun('manual',{kind:'missing', since:new Date().toISOString()});
    await d.page.executeJavaScript("document.querySelector('#pay').focus()");
    await d.page.insertText('120000');
    assert.equal((await browser.parkStatus('manual')).completed,false);
    browser.parkRun('manual',null);
    await d.click(/Submit application/);
    assert.equal(await d.page.executeJavaScript("document.querySelector('#pay').value"),'120000');
    assert.equal(sends,3);
    console.log('PASS user-provided field survives continuation without saving it in the profile');
  } finally {
    browser.dispose();
    window.destroy();
  }
}
app.on('window-all-closed',()=>{});
test().then(()=>app.exit(0), e=>{console.error(e.stack);app.exit(1);});
