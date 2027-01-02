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

// The browser controls the whole workflow. Only the reviewer transport and
// HTTP responses are fixtures. A dynamic question added AFTER user confirmation
// must still be checked against the saved profile in either review mode.
async function answeredForm(mode, pages, count) {
  const { openDatabase } = await import('../server/jobs/db.mjs');
  const { createRepository } = await import('../server/jobs/repository.mjs');
  const { createProtection } = await import('../server/protection.mjs');
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  repo.updateSettings({applicant:{country:'United States', salary:'100000'}});
  const reviews = [];
  // Capture booleans only, never the contents of a user-confirmed field.
  let afterContinue = false, exposedToBackend = false;
  const service = createProtection({db, repo, now: () => new Date(), options: {
    reviewTransport: async ({packet}) => {
      reviews.push(packet);
      const fact = packet.facts.find(f => f.key === 'authorized');
      const fields = packet.questions.map(q => {
        const yes = q.options.find(o => o.text === 'Yes');
        if (fact && yes && q.label.includes('United States')) {
          return {id:q.id, meaning:'authorized', answer:yes.id, evidence:[fact.id], status:'SUPPORTED'};
        }
        return {id:q.id, meaning:'unknown', answer:'', evidence:[], status:'UNSURE'};
      });
      return {value:{fields}, usage:{inputTokens:1, outputTokens:1}};
    },
  }});
  service.facts.confirm({choice:'save',baseRevision:0,changeId:crypto.randomUUID(),
    value:{country:'US',authorized:'yes',now:'no',future:'no',indefinite:''}});
  const view = await service.manage({type:'view'});
  await service.manage({type:'policy',nonce:view.nonce,baseRevision:view.profile.revision,settings:{...view.review,mode}});
  assert.equal(service.profile().reviewMode,mode);
  const win = new BrowserWindow({show:false,opacity:0,focusable:false,skipTaskbar:true,width:1100,height:800});
  const browser = require('../desktop/browser.cjs').createBrowser({
    window:win, appOrigin:'http://127.0.0.1:4318', settingsFile:path.join(directory, mode+'.json'),
    copy:()=>({}), getProfile:service.profile, sendingMs:300,
    review(request, signal) {
      if (afterContinue && /130000|2027-06-08|Doctorate/.test(JSON.stringify(request))) exposedToBackend = true;
      return service.review(request, signal);
    },
  });
  browser.setBounds({x:0,y:0,width:1024,height:700});
  browser.setAutoTrack(false);
  const key = 'user-'+mode;
  const url = 'https://example.test/jobs/'+key;
  const context = {by:'assistant', run:{key,own:true,job:'Example'},batch:{home:'example.test'}};
  const agent = (action,input={}) => browser.agent(action,input,context);
  const submit = async () => agent('click',{ref:(await agent('read')).elements.find(e=>e.name==='Submit application').ref});
  const before = count();
  // The dropdown clears its input and keeps the visible selection in a sibling.
  const html = `<h1>Apply</h1><form onsubmit="event.preventDefault();fetch('/posted',{method:'POST'})">
    <label>Desired salary<input id="salary" required></label>
    <fieldset><legend>Are you willing to relocate?*</legend>
      <label><input type="radio" name="relocate" required value="Y" id="relocate">Yes</label>
      <label><input type="radio" name="relocate" value="N">No</label></fieldset>
    <label>Are you authorized to work in Canada?<select id="canada" required>
      <option value="">Choose</option><option>No</option><option>Yes</option></select></label>
    <div class="field"><label id="degree-label" for="degree">Highest degree*</label>
      <div><span id="chosen"></span><input id="degree" role="combobox" aria-autocomplete="list" aria-required="true"
        aria-haspopup="listbox" aria-expanded="false" aria-labelledby="degree-label" autocomplete="off"></div>
      <ul id="degrees" role="listbox" hidden><li role="option" id="choice">Doctorate</li></ul></div>
    <div aria-label="Will you now or in the future require sponsorship?" aria-required="true">
      <button type="button" aria-pressed="false" id="sponsor">Yes</button>
      <button type="button" aria-pressed="false" id="noSponsor">No</button></div>
    <label>When can you start?<input type="date" id="startDate" required></label>
    <div id="more"></div><button>Submit application</button>
    </form><script>
      window.fill = () => {
        salary.value='130000';relocate.click();canada.value='Yes';
        degree.click();choice.click();sponsor.click();startDate.value='2027-06-08';
      };
      degree.onclick=()=>{degrees.hidden=false;degree.setAttribute('aria-expanded','true');degree.setAttribute('aria-controls','degrees')};
      choice.onclick=()=>{chosen.textContent=choice.textContent;degree.value='';degrees.hidden=true;degree.setAttribute('aria-expanded','false');degree.removeAttribute('aria-controls')};
      sponsor.onclick=()=>{sponsor.setAttribute('aria-pressed','true');noSponsor.setAttribute('aria-pressed','false')};
      noSponsor.onclick=()=>{sponsor.setAttribute('aria-pressed','false');noSponsor.setAttribute('aria-pressed','true')};
    </script>`;
  pages.set(url,html);
  try {
    await agent('open',{url});
    let page = webContents.getAllWebContents().find(c=>c.getURL()===url);
    await assert.rejects(submit(), error => {
      assert.equal(error.parked?.kind, 'missing', error.message);
      assert.deepEqual(error.parked.missing.map(question => question.kind), ['radio','select','select','date']);
      browser.parkRun(key, {...error.parked,since:new Date().toISOString()});
      return true;
    });
    assert.equal(count(),before);
    assert.ok(await page.executeJavaScript("salary.value==='100000' && noSponsor.getAttribute('aria-pressed')==='true'"));
    await page.executeJavaScript('fill(); true');
    afterContinue = true;
    await browser.acceptAnswers(key);
    browser.parkRun(key,null);
    // All nodes are replaced. The saved page still holds exactly the answers
    // the user chose, including a salary and sponsorship different from profile.
    pages.set(url,html.replace('</script>', 'fill();</script>'));
    if (mode === 'basic') {
      await new Promise(resolve => {
        page.once('did-finish-load', resolve);
        page.reload();
      });
    } else {
      const tab = browser.state().tabs.find(item => item.conversation === key);
      browser.command('new');
      browser.restRuns([key]);
      assert.equal((await browser.parkStatus(key)).tab, 'sleeping');
      browser.command('switch',tab.id);
      await agent('read');
      const restored = webContents.getAllWebContents().find(c => c.getURL()===url && c !== page);
      assert.ok(restored, 'waking the tab loaded a replacement document');
      page = restored;
    }
    await page.executeJavaScript(`more.innerHTML='<label>Are you authorized to work in the United States?<select id="permit" required><option value="">Choose</option><option>Yes</option><option>No</option></select></label>';true`);
    const fields = (await agent('read')).elements;
    const pay = fields.find(e => e.name.includes('Desired salary'));
    assert.ok(pay);
    // Clearing the field invalidates consent. Replaying the old value via
    // an assistant write must now pass the ordinary profile check.
    await page.executeJavaScript("salary.value=''; true");
    // The first write goes by an old reading: what the user did since is kept.
    assert.equal((await agent('type',{ref:pay.ref,text:'130000'})).skipped, true);
    await agent('read');
    await assert.rejects(agent('type',{ref:pay.ref,text:'130000'}), e => e.status===409 && !e.parked);
    assert.equal(await page.executeJavaScript('salary.value'), '');
    await page.executeJavaScript("salary.value='130000'; true");
    await agent('read');
    await assert.rejects(agent('type',{ref:pay.ref,text:'170000'}),e=>e.status===409 && !e.parked);
    assert.equal(await page.executeJavaScript('salary.value'),'130000');
    const permit = fields.find(e => e.name.includes('United States'));
    assert.ok(permit);
    await assert.rejects(agent('select',{ref:permit.ref, option:'No'}),e=>e.status===409 && !e.parked);
    await agent('select',{ref:permit.ref,option:'Yes'});
    await submit();
    assert.equal(count(),before+1);
    assert.deepEqual(await page.executeJavaScript(`[salary.value,relocate.checked,canada.value,chosen.textContent,
      sponsor.getAttribute('aria-pressed'),startDate.value,permit.value]`),
      ['130000',true,'Yes','Doctorate','true','2027-06-08','Yes']);
    assert.equal(reviews.length>0,mode==='smart');
    assert.equal(exposedToBackend, false);
    assert.equal(/130000|2027-06-08|Doctorate/.test(JSON.stringify(reviews)), false);
    if (mode === 'smart') {
      const labels = reviews.flatMap(packet => packet.questions.map(q => q.label));
      assert.ok(labels.some(label => label.includes('United States')));
      assert.ok(!labels.some(label => /Canada|sponsorship|travel|salary|start|relocate|degree/i.test(label)));
    }
    console.log('PASS',mode,'user answers survive reload, controls and profile mismatches; model edits checked; one POST');
  } finally {
    browser.dispose();
    win.destroy();
    await service.close();
    db.close();
  }
}

async function test() {
  await app.whenReady();
  const pages = new Map();
  const network = session.fromPartition('persist:dayjob-browser');
  let sends = 0;
  for (const scheme of ['http','https']) network.protocol.handle(scheme, request => {
    if (request.method === 'POST') sends++;
    return new Response(pages.get(request.url) || '', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  });
  for (const mode of ['basic','smart']) await answeredForm(mode,pages,()=>sends);
  sends=0;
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
    const waiting = await browser.parkStatus('human');
    assert.equal(typeof waiting.pageKey,'string');
    assert.ok(waiting.pageKey && !waiting.pageKey.includes('example.test'));
    assert.deepEqual(waiting, {tab:'live', completed:false, userAction:false, pageKey:waiting.pageKey});
    assert.equal(await b.page.executeJavaScript('!!window.pressed'),false);
    await b.page.executeJavaScript('challenge.remove()');
    assert.deepEqual(await browser.parkStatus('human'), {tab:'live', completed:true, userAction:false, pageKey:waiting.pageKey});
    browser.parkRun('human',null);
    console.log('PASS human check untouched and automatic disappearance observed');
    const c = await open('frame', '<iframe src="https://example.test2/recaptcha/challenge" width="320" height="250"></iframe>');
    browser.parkRun('frame',{kind:'human',since:new Date().toISOString()});
    const frame = await browser.parkStatus('frame');
    assert.equal(frame.completed,false);
    assert.notEqual(frame.pageKey,waiting.pageKey);
    const tab = browser.state().tabs.find(item=>item.conversation==='frame');
    browser.command('switch',tab.id);
    c.page.emit('before-mouse-event', {}, {type:'mouseDown'});
    await c.page.executeJavaScript("document.querySelector('iframe').remove()");
    assert.deepEqual(await browser.parkStatus('frame'),{tab:'live',completed:true,userAction:true,pageKey:frame.pageKey});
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
    await browser.acceptAnswers('manual');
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
