// Real WebContentsView and Dayjob's public browser actions. All HTTP(S)
// requests are intercepted inside a throwaway browser partition.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { app, BrowserWindow, session, webContents } = require('electron');
require('../desktop/smoke/quiet.cjs')(app, 'needed', { focus: true });
const { createBrowser } = require('../desktop/browser.cjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-forms-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-networking');
const site = 'https://careers.northwind.example';
const ats = 'https://job-boards.greenhouse.io';
const form =
  '<form><label>First name<input name="first_name" required></label><div id="details"></div><button>Submit application</button></form>';
const pages = new Map([
  [site + '/apply', `<h1>Join us</h1><iframe width="800" height="440" src="${ats}/embed/job_app?for=example"></iframe>`],
  [ats + '/embed/job_app?for=example', form],
  [site + '/direct', form],
]);
const approvals = [];
const profile = { firstName: 'Pat' };
let browser;
async function start() {
  await app.whenReady();
  const network = session.fromPartition('persist:dayjob-browser');
  for (const protocol of ['https', 'http'])
    network.protocol.handle(protocol, async request => {
      if (request.url === ats + '/slow-upload' && request.method === 'POST') {
        await wait(2500);
        return new Response('accepted');
      }
      const html = pages.get(request.url.split('#')[0]);
      return new Response((request.method === 'GET' && html) || '', {
        status: html && request.method === 'GET' ? 200 : 404,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    });
  const window = new BrowserWindow({ show: false, width: 1150, height: 840 });
  browser = createBrowser({
    window,
    appOrigin: 'http://127.0.0.1:4318',
    settingsFile: path.join(dir, 'browser.json'),
    resumes: {
      pick: ({ resumeId }) => ({ resume: { id: resumeId, name: 'current.txt' } }),
      file: id => ({ id, name: 'current.txt', mime: 'text/plain', data: Buffer.from('Synthetic attachment') }),
    },
    copy: () => ({}),
    onApproval: card => approvals.push(card),
    getProfile: () => profile,
  });
  browser.setBounds({ x: 0, y: 0, width: 1060, height: 740 });
  const agent = (action, input = {}) =>
    browser.agent(action, input, { by: 'assistant', run: { own: true, key: 'test', job: 'Fixture' } });
  const visit = async url => {
    await agent('open', { url });
    const main = webContents.getAllWebContents().find(c => c.getURL() === url)?.mainFrame;
    assert.ok(main, 'a page opened');
    return main;
  };
  {
    const discard = site + '/discard';
    pages.set(
      discard,
      '<p>Previously selected current.txt</p><form onsubmit="event.preventDefault();window.sent=true">' +
        '<label>First name<input name="first_name"></label><label>Resume<input type="file" accept=".txt"></label>' +
        '<button type="submit">Submit application</button><output></output></form>' +
        '<script>document.querySelector("input[type=file]").onchange=e=>setTimeout(()=>e.target.value="",60)</script>'
    );
    const page = await visit(discard);
    const uncertain = await agent('upload', { resumeId: 'current' });
    assert.equal(uncertain.attachmentStatus, 'uncertain', 'a previously shown filename is not a new receipt');
    assert.match(uncertain.check, /could not confirm/i);
    assert.equal(await page.executeJavaScript('!!window.sent'), false);
    browser.setAutoSubmit(true);
    try {
      const result = await browser.autofill({ resume: 'current', submit: true });
      assert.equal(result.resume.reason, 'unverified');
      assert.equal(result.resume.attached, false);
      assert.equal(result.resume.reused, true);
      assert.equal(result.resume.note, undefined, 'only one warning');
      assert.equal(await page.executeJavaScript('document.querySelector("input").value'), 'Pat');
      assert.equal(result.submitted, true);
      assert.equal(await page.executeJavaScript('!!window.sent'), true);
    } finally {
      browser.setAutoSubmit(false);
    }
    const widget = site + '/accepted';
    pages.set(
      widget,
      '<label>Resume<input type="file" accept=".txt"></label><output></output><script>' +
        'document.querySelector("input").onchange=e=>{const name=e.target.files[0].name;e.target.remove();setTimeout(()=>document.querySelector("output").innerText=name,60)}</script>'
    );
    await visit(widget);
    assert.equal((await agent('upload', { resumeId: 'current' })).uploaded.resume, 'current.txt');
    console.log('a cleared picker with no receipt is reported once and does not stop authorized work');
  }
  for (const discard of [false, true]) {
    const path = discard ? '/lost-receipt' : '/slow-receipt';
    const embed = ats + '/embed/job_app?for=' + path.slice(1);
    pages.set(site + path, `<iframe width="820" height="400" src="${embed}"></iframe>`);
    pages.set(embed, `<label>Resume<input type="file" accept=".txt"></label><output></output>
      <script>document.querySelector('input').onchange = async event => {
        const file = event.target.files[0];
        event.target.remove();
        const response = await fetch('/slow-upload', { method: 'POST', body: file });
        if (!response.ok) return;
        const receipt = document.querySelector('output');
        receipt.textContent = file.name;
        if (${discard}) setTimeout(() => { receipt.textContent = ''; window.discarded = true; }, 200);
      }</script>`);
    const main = await visit(site + path);
    const child = main.frames[0];
    assert.notEqual(child.processId, main.processId, 'upload runs in a separate renderer');
    const upload = agent('upload', { resumeId: 'current' });
    if (discard) {
      const result = await upload;
      assert.equal(result.attachmentStatus, 'confirmed', 'the exact file returned 200 before the filename disappeared');
      assert.equal(result.uploaded.resume, 'current.txt');
      assert.equal(await child.executeJavaScript('window.discarded'), true);
    } else {
      assert.equal((await upload).uploaded.resume, 'current.txt');
      assert.equal(await child.executeJavaScript('document.querySelector("output").textContent'), 'current.txt');
    }
    assert.equal(await child.executeJavaScript('document.querySelector("input") === null'), true);
    console.log(discard ? 'a disappearing embedded receipt keeps the successful file response' : 'slow embedded upload keeps its receipt');
  }
  {
    const trigger = site + '/choose';
    pages.set(
      trigger,
      '<button type="button">Upload resume</button><output></output><script>' +
        'document.querySelector("button").onclick=()=>{const e=document.createElement("input");e.type="file";e.accept=".txt";' +
        'e.onchange=()=>{const o=document.querySelector("output");o.textContent=e.files[0].name;setTimeout(()=>o.textContent="",150)};e.click()};</script>'
    );
    await visit(trigger);
    const uncertain = await agent('upload', { resumeId: 'current' });
    assert.equal(uncertain.attachmentStatus, 'uncertain', 'a transient filename alone cannot confirm an attachment');
    assert.match(uncertain.check, /could not confirm/i);
    console.log('file chooser receipts are checked again once the page settles');
  }
  {
    const radios = site + '/radio-groups';
    const linked = number =>
      '<div class="application-question"><div class="application-label">Available for this shift? ✱</div>' +
      '<label><input type="radio" name="cards[test][field' +
      number +
      ']" required>Yes</label>' +
      '<label><input type="radio" name="cards[test][field' +
      number +
      ']" required>No</label></div>';
    pages.set(radios, '<form>' + linked(0) + linked(1) + '</form>');
    const page = await visit(radios);
    const { compare } = await import('../server/assistant/fill-plan.mjs');
    const check = async () => compare({ fields: [] }, await agent('values')).requiredEmpty;
    const before = await check();
    assert.deepEqual(
      before.map(item => item.label),
      ['Available for this shift?', 'Available for this shift?']
    );
    assert.notEqual(before[0].ref, before[1].ref);
    await page.executeJavaScript('document.querySelectorAll("input")[1].click();true');
    assert.deepEqual(await check(), [before[1]], 'a selected No answers its own group only');
    const read = await agent('read', { formOnly: true });
    const { leanReading } = await import('../server/assistant/page-lean.mjs');
    const summary = leanReading(read);
    assert.equal(summary.elements.split('Available for this shift?').length - 1, 2);
    assert.equal(summary.elements.split('radio "No"').length - 1, 2);
    const { planPage, localBatch } = await import('../server/assistant/local-fill.mjs');
    const target = read.elements.filter(item => item.role === 'radio')[2];
    const batch = localBatch({ fields: [{ ref: target.ref, label: target.name, checked: true }] }, planPage(read), 40);
    await page.executeJavaScript('document.querySelectorAll("input")[3].click();true');
    const result = await browser.agent('answers', batch, {
      by: 'assistant',
      run: { own: true, key: 'test', job: 'Fixture' },
      helper: true,
      noSend: true,
    });
    assert.equal(result.failed, 1, 'an intervening choice of the other row must survive');
    assert.equal(await page.executeJavaScript('document.querySelectorAll("input")[3].checked'), true);
    console.log('radio questions retain an identity even when all their labels repeat');
  }
  {
    const location = site + '/location';
    pages.set(
      location,
      '<form onsubmit="event.preventDefault();window.sent=true">' +
        '<label>City<input name="city" role="combobox" aria-required="true" aria-autocomplete="list" ' +
        'oninput="this.setAttribute(\'aria-invalid\', String(!!this.value))"></label>' +
        '<button type="submit">Submit application</button></form>'
    );
    const page = await visit(location);
    profile.city = 'Toronto';
    browser.setAutoSubmit(true);
    try {
      const fill = await browser.autofill({ resume: 'none', submit: true });
      assert.equal(fill.filled.length, 0, 'text that the site rejects is not a completed city selection');
      assert.equal(fill.left[0]?.invalid, true);
      assert.equal(fill.submitted, false);
      assert.equal(await page.executeJavaScript('!!window.sent'), false);
      const checked = await agent('values');
      const field = checked.fields.find(item => item.label === 'City');
      assert.equal(field.value, 'Toronto', 'keep the attempted answer for review');
      assert.equal(field.invalid, true);
      const { compare, allMatch } = await import('../server/assistant/fill-plan.mjs');
      const plan = { fields: [{ label: field.label, ref: field.ref, value: field.value }] };
      const outcome = compare(plan, checked);
      assert.equal(allMatch(outcome), false);
      assert.match(outcome.differ[0].why, /invalid/);
      assert.ok(!allMatch(compare({ fields: [] }, checked)), 'a different plan cannot ignore an invalid field');
      const { leanReading } = await import('../server/assistant/page-lean.mjs');
      const read = leanReading(await agent('read'));
      assert.match(read.elements, /City.*invalid/);
    } finally {
      browser.setAutoSubmit(false);
      delete profile.city;
    }
    console.log('an invalid city suggestion stays visible for review and cannot be sent');
  }
  const intro = 'Role summary '.repeat(1100);
  const details = site + '/questionnaire';
  pages.set(
    details,
    '<article>' +
      intro +
      '</article><div role="alert">Check your email spelling</div>' +
      '<form><fieldset><legend>Applicant details</legend><label>First name<input></label><label>Last name<input></label>' +
      '<label>Email<input type="email"></label><p>Use your preferred contact address.</p><button>Submit application</button></fieldset></form>'
  );
  await visit(details);
  const ordinary = await agent('read');
  const focused = await agent('read', { formOnly: true });
  assert.ok(ordinary.text.includes('Role summary'));
  assert.ok(focused.formScoped && !focused.text.includes('Role summary'));
  assert.ok(focused.text.includes('Use your preferred contact address.'));
  assert.ok(focused.text.includes('Check your email spelling'));
  assert.deepEqual(focused.elements, ordinary.elements, 'changing text scope cannot remove or remap a control');
  console.log('explicit form scope preserves labels, notices and controls');
  const schools = Array.from({ length: 150 }, (_, i) => '<option>School ' + i + '</option>').join('');
  const large = site + '/enrollment';
  pages.set(
    large,
    '<form><input aria-label="Name"><input aria-label="Email"><label>School<select>' +
      schools +
      '</select></label><p>Include the campus city below.</p></form>'
  );
  await visit(large);
  const small = await agent('read', { formOnly: true });
  assert.equal(small.text.includes('School 120'), false, 'a long option list must not consume the rest of the reading');
  assert.ok(small.text.includes('Include the campus city below.'));
  assert.ok(small.elements.some(item => item.options?.includes('School 0')));
  console.log('long native menus do not bury the next question');
  const lever = site + '/list-application';
  pages.set(
    lever,
    '<form><div class="application-question"><div class="application-label multiple-select">Language skills (check all that apply)</div>' +
      '<div class="application-field"><label><input type="checkbox" name="cards[example][field0]" required>English</label>' +
      '<label><input type="checkbox" name="cards[example][field0]" required>French</label></div></div>' +
      '<div class="application-question"><div class="application-label">Name pronunciation</div>' +
      '<input name="cards[example][field1]" placeholder="Type your response"></div>' +
      '<div class="application-question"><div class="application-label">School</div>' +
      '<select name="cards[example][field2]" required><option>Click Here (to choose)</option><option>Example School</option></select></div>' +
      '<label><input type="checkbox" required>First agreement</label><label><input type="checkbox" required>Second agreement</label></form>'
  );
  await visit(lever);
  const firstValues = await agent('values');
  assert.equal(firstValues.fields[2].label, 'Name pronunciation');
  const { compare: verify } = await import('../server/assistant/fill-plan.mjs');
  const missing = verify({ fields: [] }, firstValues).requiredEmpty.map(f => f.label);
  assert.deepEqual(missing, ['Language skills (check all that apply)', 'School', 'First agreement', 'Second agreement']);
  console.log('multiple choice groups remain distinct from individual consents');
  const interactive = ats + '/embed/job_app?for=late';
  pages.set(site + '/late', `<iframe width="830" height="430" src="${interactive}"></iframe>`);
  pages.set(
    interactive,
    '<form><label>First name<input></label><label>Last name<input></label></form>' +
      '<script>const fields=[...document.querySelectorAll("input")];let bound=false;' +
      'fields[0].addEventListener("focus",()=>setTimeout(()=>{bound=true;},60),{once:true});' +
      'fields[0].addEventListener("input",()=>{if(bound)fields[0].dataset.saved="yes"});' +
      'fields[1].addEventListener("input",()=>{if(!fields[0].dataset.saved)fields[0].value=""})</script>'
  );
  await visit(site + '/late');
  const picks = (await agent('read')).elements.filter(e => e.role === 'textbox');
  await agent('answers', { answers: picks.map((e, i) => ({ ref: e.ref, value: i ? 'Example' : 'Pat' })) });
  assert.deepEqual(
    (await agent('values')).fields.map(f => f.value),
    ['Pat', 'Example'],
    'wait for the embedded form to accept input after focus'
  );
  console.log('initial focus and activation of the embedded form');
  const moving = ats + '/embed/job_app?for=manual';
  pages.set(site + '/manual', `<iframe width="830" height="440" src="${moving}"></iframe>`);
  pages.set(
    moving,
    '<form><label>First name<input onfocus="if (!this.value) this.value=String.fromCharCode(85,115,101,114)"></label></form>'
  );
  const manual = await visit(site + '/manual');
  const current = await agent('read');
  const targetRef = current.elements.find(e => e.name === 'First name').ref;
  const guardedBatch = {
    answers: [{ ref: targetRef, value: 'Pat' }],
    guard: { page: current.page, fields: { [targetRef]: { name: 'First name', role: 'textbox' } } },
  };
  await browser.agent('answers', guardedBatch, {
    by: 'assistant',
    run: { own: true, key: 'test', job: 'Fixture' },
    helper: true,
    noSend: true,
  });
  assert.equal(
    await manual.frames[0].executeJavaScript('document.querySelector("input").value'),
    'User',
    'an edit during first focus must survive'
  );
  console.log('an intervening edit survives activation');
  {
    pages.set(
      site + '/race',
      '<form><label>First name<input></label><label>Last name<input></label><input aria-label="Other"></form>'
    );
    const page = await visit(site + '/race');
    const capture = await agent('read', { formOnly: true });
    const { planPage, localBatch } = await import('../server/assistant/local-fill.mjs');
    const firstTwo = capture.elements.slice(0, 2).map(e => ({ ref: e.ref, label: e.name, value: 'Pat' }));
    const batch = localBatch({ fields: firstTwo }, planPage(capture), 40);
    let ready = 0;
    const injected = {
      by: 'assistant',
      run: { own: true, key: 'test', job: 'Fixture' },
      helper: true,
      noSend: true,
      current: async () => {
        if (++ready === 1) await page.executeJavaScript('document.querySelectorAll("input")[2].focus();true');
      },
    };
    const done = await browser.agent('answers', batch, injected);
    assert.deepEqual(
      await page.executeJavaScript('Array.from(document.querySelectorAll("input"),i=>i.value)'),
      ['', '', ''],
      'no write after the backend waits and focus changes'
    );
    assert.equal(done.failed, 1);
    assert.deepEqual(done.left, [firstTwo[1].ref]);
    await page.executeJavaScript('document.querySelector("input").remove();true');
    const stale = await browser.agent('answers', batch, injected);
    assert.equal(stale.failed, 1);
    assert.equal(stale.answered, 1);
    assert.equal(stale.left, undefined);
    assert.equal(stale.reading.elements.find(e=>e.name==='Last name').ref,firstTwo[1].ref);
    assert.deepEqual(await page.executeJavaScript('Array.from(document.querySelectorAll("input"),i=>i.value)'), ['Pat','']);
    console.log('guarded batches preserve changed focus and continue when the missing field is independent');
  }
  {
    const child = site + '/upload-child';
    pages.set(site + '/file-parent', `<iframe src="${child}" width="760" height="420"></iframe>`);
    pages.set(
      child,
      '<button type="button">Upload Resume</button><output></output><script>document.querySelector("button").onclick=()=>{const input=document.createElement("input");input.type="file";input.accept=".txt";input.onchange=()=>document.querySelector("output").innerText=input.files[0].name;input.click()};</script>'
    );
    const holder = await visit(site + '/file-parent');
    const outcome = await agent('upload', { resumeId: 'current' });
    assert.equal(outcome.uploaded.resume, 'current.txt');
    assert.equal(await holder.frames[0].executeJavaScript('document.querySelector("output").innerText'), 'current.txt');
    console.log('same-origin chooser keeps the exact requesting frame');
  }
  {
    const a = ats + '/embed/job_app?for=one',
      b = ats + '/embed/job_app?for=two';
    pages.set(site + '/roles', `<iframe src="${a}" width="820" height="470"></iframe>`);
    const cvPrompt = '<label>Cover letter<textarea></textarea></label>';
    pages.set(a, cvPrompt);
    pages.set(b, cvPrompt);
    const portal = await visit(site + '/roles');
    const read = await agent('read');
    await portal.executeJavaScript(
      `new Promise(done=>{const child=document.querySelector('iframe');child.onload=()=>done(true);child.src=${JSON.stringify(b)};})`
    );
    const letter = 'Synthetic letter text for a different role. '.repeat(6);
    const replacedLetter = await agent('letter', { text: letter, expectedPage: read.page });
    assert.equal(replacedLetter.skipped, true);
    assert.ok(replacedLetter.reading.elements.some(item => /cover letter/i.test(item.name)));
    assert.equal(await portal.frames[0].executeJavaScript('document.querySelector("textarea").value'), '');
    pages.set(site + '/decline', cvPrompt + '<script>document.querySelector("textarea").oninput=e=>e.target.value=""</script>');
    await visit(site + '/decline');
    await assert.rejects(agent('letter', { text: letter }), e => e.status === 409);
    console.log('letters cannot follow a replaced job or report rejected text as saved');
  }
  {
    const searchPage = site + '/search-moves';
    pages.set(
      searchPage,
      '<form><label>City<input id="search" placeholder="Search" data-uxi-widget-type="selectinput" enterkeyhint="search"></label><button id="finish" type="submit">Submit application</button></form>' +
        '<script>window.received=0;document.querySelector("form").onsubmit=e=>e.preventDefault();document.querySelector("#finish").onkeydown=e=>{if(e.key==="Enter")window.received++};document.querySelector("#search").oninput=()=>document.querySelector("#finish").focus();</script>'
    );
    const moves = await visit(searchPage);
    const city = (await agent('read')).elements.find(e => e.name === 'City');
    assert.ok(city);
    await assert.rejects(agent('select', { ref: city.ref, option: 'Toronto' }), e => e.status === 409 && /focus/i.test(e.message));
    assert.equal(
      await moves.executeJavaScript('window.received'),
      0,
      'never send Enter to the submit button when search loses focus'
    );
    console.log('a search which loses focus cannot send the form');
  }
  const top = await visit(site + '/apply');
  const child = top.frames.find(f => f.url.startsWith(ats));
  assert.ok(child && child.origin !== top.origin, 'real cross-origin frame');
  assert.equal(await child.executeJavaScript('!!document.querySelector("input")'), true);
  await child.executeJavaScript(
    `document.querySelector('#details').attachShadow({mode:'open'}).innerHTML = '<label>Province<select name="province"><option>Choose</option><option>Ontario</option></select></label><label>Newsletter<input type="checkbox"></label>';true`
  );
  const view = await agent('read');
  const first = view.elements.find(e => e.name === 'First name');
  assert.ok(first, 'browser/read exposes First name inside an embedded ATS');
  assert.equal(view.embeddedForms, 1);
  assert.deepEqual(view.otherSiteFrames, [], 'an already mapped form must not be reopened');
  assert.match(first.ref, /^e\d{1,7}$/);
  await agent('type', { ref: first.ref, text: 'Pat' });
  assert.equal(await child.executeJavaScript('document.querySelector("input").value'), 'Pat');
  const verified = (await agent('values')).fields.find(f => f.ref === first.ref);
  assert.equal(verified?.value, 'Pat', 'the helper can verify its work in the same frame');
  console.log('embedded form read and verified');
  await child.executeJavaScript('window.presses=0;document.onkeydown=()=>window.presses++;document.querySelector("input").focus();true');
  const refusedKey = e => e.status === 409 && /key.*embedded form/i.test(e.message);
  await assert.rejects(agent('key', { key: 'ArrowDown' }), refusedKey);
  await assert.rejects(agent('type', { ref: first.ref, text: 'Example', pressEnter: true }), refusedKey);
  assert.equal(await child.executeJavaScript('window.presses'), 0);
  assert.equal(await child.executeJavaScript('document.querySelector("input").value'), verified.value);
  assert.equal(approvals.length, 0);
  console.log('embedded keys are refused before typing or seeking approval');
  const province = view.elements.find(e => e.name === 'Province');
  assert.ok(province, 'read through the shadow root');
  await agent('select', { ref: province.ref, option: 'Ontario' });
  const checkbox = view.elements.find(e => e.name === 'Newsletter');
  assert.ok(checkbox);
  await agent('click', { ref: checkbox.ref });
  const values = await agent('values');
  assert.equal(values.fields.find(e => e.ref === province.ref)?.value, 'Ontario');
  assert.equal(values.fields.find(e => e.ref === checkbox.ref)?.checked, true);
  await agent('click', { text: 'Newsletter' });
  assert.equal((await agent('values')).fields.find(e => e.ref === checkbox.ref).checked, false);
  const submit = view.elements.find(e => e.name === 'Submit application');
  await child.executeJavaScript('window.sent=0;document.querySelector("form").onsubmit=e=>{e.preventDefault();window.sent++};true');
  await assert.rejects(
    agent('select', { ref: submit.ref, option: 'No' }),
    e => e.status === 409 && /not a dropdown/i.test(e.message)
  );
  assert.equal(await child.executeJavaScript('window.sent'), 0, 'a submit must not be clicked as a menu');
  const stopped = agent('click', { ref: submit.ref }).then(
    () => false,
    e => e.status === 409
  );
  for (let i = 0; i < 60 && !approvals.length; i++) await wait(50);
  assert.equal(approvals.length, 1, 'an embedded send still needs approval');
  browser.answer(approvals[0].id, false);
  assert.equal(await stopped, true);
  console.log('native, shadow, click, approval');
  const icims = 'https://careers-northwind.icims.com/jobs/1357/apply';
  const hidden = ats + '/embed/job_app?for=hidden';
  const other = 'https://job-boards.greenhouse.io.ad.example/embed/job_app';
  pages.set(icims, form);
  pages.set(hidden, form);
  pages.set(other, form);
  pages.set(
    site + '/two',
    `<label>Contact<input></label><iframe src="${icims}" width="750" height="340"></iframe>
    <iframe hidden src="${hidden}"></iframe><iframe src="${other}"></iframe>`
  );
  const next = await visit(site + '/two');
  const listing = await agent('read');
  assert.equal(listing.elements.filter(f => f.name === 'First name').length, 1, 'only the visible trusted job form');
  assert.ok(listing.elements.some(f => f.name === 'Contact'));
  await agent('autofill', { resume: false });
  for (const peer of next.frames) {
    const value = await peer.executeJavaScript('document.querySelector("input").value');
    assert.equal(value, peer.url === icims ? 'Pat' : '', 'autofill must ignore a hidden or unrelated frame');
  }
  console.log('iCIMS autofill stays on the visible job form');
  {
    const top = 'https://a.example.co.uk';
    const sibling = 'https://b.example.co.uk/apply';
    const trap = 'https://other.co.uk/apply?private=example#fragment';
    const unrelated = 'https://other.example.invalid/form';
    const hidden = 'https://hidden.example.co.uk/form';
    const blocked = 'https://b.example.co.uk/payment';
    const covered = 'https://covered.example.co.uk/apply';
    for (const url of [sibling, trap, unrelated, hidden, blocked, covered]) pages.set(url.split('#')[0], form);
    pages.set(top + '/frames', `<iframe src="${sibling}"></iframe><iframe src="${trap}"></iframe>
      <iframe src="${unrelated}"></iframe><iframe hidden src="${hidden}"></iframe><iframe src="${blocked}"></iframe>
      <div style="position:relative"><iframe src="${covered}"></iframe><div style="position:absolute;inset:0;background:white"></div></div>`);
    const framePage = await visit(top + '/frames');
    assert.equal((await agent('read')).embeddedForms, 1);
    await agent('autofill', { resume: false });
    assert.equal(framePage.frames.length, 6);
    for (const peer of framePage.frames) {
      assert.equal(await peer.executeJavaScript('document.querySelector("input")?.value'), peer.url === sibling ? profile.firstName : '', peer.origin);
    }
    console.log('only a visible, uncovered sibling on the same registrable domain is filled');
    pages.set(top + '/excluded', `<iframe hidden src="${unrelated}"></iframe><iframe src="${trap}"></iframe>`);
    const excluded = await visit(top + '/excluded');
    await assert.rejects(agent('autofill', { resume: false }), e =>
      e.status === 409 && /skipped/i.test(e.message) && e.message.includes('https://other.co.uk/apply')
      && !/[?#]|private|fragment|other\.example\.invalid|no form/i.test(e.message));
    for (const peer of excluded.frames) assert.equal(await peer.executeJavaScript('document.querySelector("input")?.value'), '', peer.origin);
    console.log('a skipped visible frame is identified without query or fragment');
  }
  {
    const url = site + '/unreadable';
    pages.set(url, form);
    const main = await visit(url);
    const { elements } = await agent('read');
    const submit = elements.find(e => e.name === 'Submit application');
    const input = elements.find(e => e.name === 'First name');
    await main.executeJavaScript('window.sent=false;document.querySelector("form").onsubmit=e=>{e.preventDefault();window.sent=true};' +
      'document.querySelector("input").value="Example";true');
    const contents = webContents.getAllWebContents().find(c => c.getURL() === url);
    await contents.executeJavaScriptInIsolatedWorld(1077, [{ code: 'dayjobPage.answers=()=>{throw new Error("fixture")};true' }]);
    const scheduled = { by: 'assistant', run: { own: true, key: 'test', job: 'Fixture' }, batch: { home: site } };
    // Nothing is sent, and the application goes on: the model reads the page again.
    const unreadable = e => !e.ends && !e.parked && /could not (?:be )?read/i.test(e.message);
    await assert.rejects(browser.agent('click', { ref: submit.ref }, scheduled), unreadable);
    const manual = await browser.agent('type', { ref: input.ref, text: 'Do not overwrite', pressEnter: true }, scheduled);
    assert.equal(manual.skipped, true);
    assert.equal(await main.executeJavaScript('document.querySelector("input").value'), 'Example');
    await browser.agent('read', {}, scheduled);
    await assert.rejects(browser.agent('type', { ref: input.ref, text: 'Example', pressEnter: true }, scheduled), unreadable);
    await assert.rejects(browser.agent('key', { key: 'Enter' }, scheduled), unreadable);
    assert.equal(await main.executeJavaScript('window.sent'), false);
    console.log('a scheduled form is not sent while its fields cannot be read, and the application goes on');
  }
  const { compare, allMatch, checkResult } = await import('../server/assistant/fill-plan.mjs');
  const long = 'I built reliable testing systems, and measured outcomes. '.repeat(37) + 'Distinct ending.';
  pages.set(site + '/essay', '<label>Experience<textarea required></textarea></label>');
  const essay = await visit(site + '/essay');
  const field = (await agent('read')).elements.find(e => e.name === 'Experience');
  const reply = await agent('answers', { answers: [{ ref: field.ref, value: long }] });
  assert.equal(await essay.executeJavaScript('document.querySelector("textarea").value.length'), long.length);
  const plan = { fields: [{ label: 'Experience', ref: field.ref, value: long }] };
  const result = compare(plan, await agent('values'));
  assert.equal(allMatch(result), true, 'verification must compare the whole answer past 300 characters');
  assert.equal(reply.answers[0].valueLength, long.length);
  assert.ok(reply.answers[0].value.length <= 300, 'keep the response to the model short');
  await essay.executeJavaScript('const area=document.querySelector("textarea");area.value=area.value.slice(0,-12);true');
  const changed = checkResult(compare(plan, await agent('values')));
  assert.ok(changed.differ?.length, 'real truncation is still reported');
  assert.ok(JSON.stringify(changed).length < 900, 'do not send two full essays back to the model');
  console.log('long answer read-back, actual truncation and capped receipts');
  profile.experience = [{ company: 'Example', start: '2021-08', end: '2025-10' }];
  const part = (when, unit) => `<div><div data-automation-id="dateSection${unit}-display">${unit === 'Month' ? 'MM' : 'YYYY'}</div>
    <input role="spinbutton" id="workExperience-0--${when}Date-dateSection${unit}-input" data-automation-id="dateSection${unit}-input"
     style="width:0;height:0;padding:0;border:0" aria-label="${unit}" aria-valuemin="1" aria-valuemax="${unit === 'Month' ? 12 : 9999}"></div>`;
  const calendar = when =>
    `<div data-automation-id="dateInputWrapper" role="group">${part(when, 'Month')}${part(when, 'Year')}</div>`;
  const dates = site + '/experience';
  pages.set(
    dates,
    '<h2>Work Experience</h2>' +
      calendar('start') +
      calendar('end') +
      '<div hidden>' +
      calendar('start') +
      '</div>' +
      '<script>for(const el of document.querySelectorAll("input")){let digits="";el.onfocus=()=>{digits=""};el.onkeydown=e=>{if(!/^[0-9]$/.test(e.key))return;e.preventDefault();digits+=e.key;el.previousElementSibling.textContent=digits;el.setAttribute("aria-valuenow",digits);};}</script>'
  );
  const partPage = await visit(dates);
  const parts = (await agent('read')).elements.filter(item => item.role === 'spinbutton');
  assert.equal(parts.length, 4, 'both visible zero-size month/year input pairs, but no hidden group');
  await agent('autofill', { resume: false });
  const seen = () =>
    partPage.executeJavaScript('Array.from(document.querySelectorAll("input"),e=>e.previousElementSibling.textContent)');
  assert.deepEqual(await seen(), ['08', '2021', '10', '2025', 'MM', 'YYYY']);
  await agent('type', { ref: parts[0].ref, text: '11' });
  assert.equal((await seen())[0], '11');
  await assert.rejects(agent('type', { ref: parts[0].ref, text: '19' }));
  assert.equal((await seen())[0], '11');
  console.log('segmented dates and read-back');
  Object.assign(profile, { phone: '+1 416-555-0111', country: 'Canada', address: '42 Test Street' });
  pages.set(
    site + '/phone',
    '<sfc-shell><label>Phone number country<select name="phoneCountry"><option value="">Choose</option><option>Canada</option><option>United States</option></select></label>' +
      '<input id="login_view_phone" name="phone" type="tel" placeholder="Phone Number" aria-label="Mobile Number" autocomplete="tel">' +
      '<label>Address line 1<input autocomplete="address-line1"></label><label>Address line 2<input autocomplete="street-address"></label></sfc-shell>'
  );
  const phonePage = await visit(site + '/phone');
  await agent('autofill', { resume: false });
  await agent('autofill', { resume: false });
  assert.deepEqual(await phonePage.executeJavaScript('Array.from(document.querySelectorAll("select,input"),e=>e.value)'), [
    'Canada',
    '4165550111',
    '42 Test Street',
    '',
  ]);
  console.log('ADP country and national phone; no repeated address');
  pages.set(
    site + '/degree',
    '<label>Field of Study<select><option value="">Select one</option><option>Computer Science Education</option><option>Computer Engineering</option></select></label>'
  );
  const study = await visit(site + '/degree');
  const subject = (await agent('read')).elements.find(item => item.name === 'Field of Study');
  await assert.rejects(agent('select', { ref: subject.ref, option: 'Computer Science' }));
  assert.equal(await study.executeJavaScript('document.querySelector("select").selectedIndex'), 0);
  console.log('declined approximate major');
  Object.assign(profile, { experience: [{ company: 'Example', start: '2021-08', end: '2025-10' }] });
  const badDate = site + '/readonly-date';
  pages.set(
    badDate,
    '<div data-automation-id="dateSectionMonth-display">MM</div><input aria-required="true" role="spinbutton" data-automation-id="dateSectionMonth-input" id="workExperience-0--startDate-dateSectionMonth-input" style="width:0;height:0;padding:0;border:0">'
  );
  await visit(badDate);
  const unanswered = await agent('autofill', { resume: false });
  assert.equal(unanswered.filled.length, 0, 'an ignored date is never counted as filled');
  assert.equal(unanswered.submitted, false);
  console.log('unaccepted date left for review');
  const prefix = site + '/international';
  pages.set(
    prefix,
    '<div class="PhoneInput"><div><select name="phoneCountry" aria-label="Phone number country"><option>Canada</option><option>United States</option></select></div>' +
      '<input name="phone" id="login_view_phone" type="tel" autocomplete="tel" aria-label="Mobile Number" value="+1"></div>'
  );
  const international = await visit(prefix);
  await agent('autofill', { resume: false });
  assert.equal(
    await international.executeJavaScript('document.querySelector("input").value'),
    '+14165550111',
    'default dial code alone is not a phone number'
  );
  await international.executeJavaScript('document.querySelector("input").value="+14165550118";true');
  await agent('autofill', { resume: false });
  assert.equal(await international.executeJavaScript('document.querySelector("input").value'), '+14165550118');
  console.log('country-prefix masks preserve existing numbers');
  const remote = ats + '/embed/job_app?for=wrapped';
  const same = site + '/inner';
  pages.set(site + '/wrap', `<div style="height:100px"></div><iframe width="900" height="525" src="${same}"></iframe>`);
  pages.set(same, `<div style="height:50px"></div><iframe width="780" height="360" src="${remote}"></iframe>`);
  pages.set(
    remote,
    '<form><label>Choice<input type="checkbox"></label><label>First name<input name="first_name"></label><label>Resume<input type="file" accept=".txt"></label><label>Cover letter<input type="file"></label></form>'
  );
  const wrap = await visit(site + '/wrap');
  const nested = wrap.frames[0].frames[0];
  assert.ok(nested && nested.origin !== wrap.origin);
  const response = await agent('read');
  const check = response.elements.find(e => e.name === 'Choice');
  assert.ok(check, 'an ATS inside a same-origin wrapper can be addressed');
  await agent('click', { ref: check.ref });
  assert.equal(await nested.executeJavaScript('document.querySelector("input").checked'), true);
  const text = response.elements.find(e => e.name === 'First name');
  await agent('type', { ref: text.ref, text: 'Pat' });
  await agent('upload', { resumeId: 'current' });
  assert.deepEqual(
    await nested.executeJavaScript('Array.from(document.querySelectorAll("input[type=file]"),e=>e.files[0]?.name||null)'),
    ['current.txt', null]
  );
  await wrap.executeJavaScript('document.querySelector("iframe").hidden=true;true');
  await assert.rejects(agent('type', { ref: text.ref, text: 'hidden' }), e => /hidden from view/.test(e.message));
  assert.equal(await nested.executeJavaScript('document.querySelector("[name=first_name]").value'), 'Pat');
  await wrap.executeJavaScript('document.querySelector("iframe").hidden=false;true');
  await wrap.frames[0].executeJavaScript('document.querySelector("iframe").src="about:blank";true');
  await wait(180);
  const detached = await agent('type', { ref: text.ref, text: 'stale' });
  assert.equal(detached.skipped,true);
  assert.ok(detached.reading);
  assert.equal(detached.reading.elements.some(item=>item.name==='First name'),false);
  assert.equal(await wrap.frames[0].frames[0].executeJavaScript('document.querySelector("input")'),null);
  console.log('wrapper coordinates, correct attachment, hidden/detached refs');
  const popup = ats + '/embed/job_app?for=dialog';
  pages.set(site + '/uploads', `<iframe width="850" height="540" src="${popup}"></iframe>`);
  pages.set(
    popup,
    '<h2>Resume</h2><button type="button" aria-expanded="false" aria-controls="sources">Upload resume</button>' +
      '<div id="sources" hidden></div><p id="receipt"></p><script>document.querySelector("button").onclick=function(){const sources=document.querySelector("#sources");sources.hidden=false;this.setAttribute("aria-expanded","true");' +
      'const f=document.createElement("input");f.type="file";f.accept=".txt";f.onchange=()=>{document.getElementById("receipt").innerText=f.files[0].name;sources.hidden=true;};sources.append(f);};</script>'
  );
  const frame = await visit(site + '/uploads');
  const uploaded = await agent('upload', { resumeId: 'current' });
  assert.equal(uploaded.uploaded.resume, 'current.txt');
  assert.equal(await frame.frames[0].executeJavaScript('document.getElementById("receipt").innerText'), 'current.txt');
  console.log('the file created by an embedded menu receives the attachment');
  const choice = ats + '/embed/job_app?for=picker';
  pages.set(site + '/chooser', `<iframe width="860" height="420" src="${choice}"></iframe>`);
  pages.set(
    choice,
    '<h2>Resume</h2><button type="button">Upload resume</button><output></output><script>document.querySelector("button").onclick=()=>{const f=document.createElement("input");f.type="file";f.accept=".txt";f.onchange=()=>{document.querySelector("output").textContent=f.files[0].name;};f.click()};</script>'
  );
  const selecting = await visit(site + '/chooser');
  const named = await agent('upload', { resumeId: 'current' });
  assert.equal(named.uploaded.resume, 'current.txt');
  assert.equal(await selecting.frames[0].executeJavaScript('document.querySelector("output").textContent'), 'current.txt');
  console.log('an on-demand chooser stays in the intended frame');
  const choose = 'https://careers-example.icims.com/jobs/777/apply';
  pages.set(site + '/searchable', `<iframe width="870" height="480" src="${choose}"></iframe>`);
  pages.set(
    choose,
    '<button type="button" aria-haspopup="listbox" aria-controls="options" aria-expanded="false" id="pick">Choose city</button>' +
      '<div id="options" role="listbox" hidden><input aria-label="Search cities"><div role="option">Madrid</div></div>' +
      '<script>const menu=document.querySelector("#options");const pick=document.querySelector("#pick");' +
      'pick.onclick=()=>{menu.hidden=false;pick.setAttribute("aria-expanded","true")};' +
      'menu.querySelector("input").oninput=()=>menu.lastElementChild.textContent="Toronto";' +
      'menu.lastElementChild.onclick=()=>{pick.textContent=menu.lastElementChild.textContent;menu.hidden=true;pick.setAttribute("aria-expanded","false")};</script>'
  );
  const embedded = await visit(site + '/searchable');
  const list = (await agent('read')).elements.find(f => f.name === 'Choose city');
  assert.ok(list);
  await agent('select', { ref: list.ref, option: 'Toronto' });
  assert.equal(await embedded.frames[0].executeJavaScript('document.querySelector("button").innerText'), 'Toronto');
  console.log('embedded dropdown and separate search input');
  const target = 'https://jobs.another.example/confirmation';
  pages.set(target, '<label>Confirm email<input type="email"></label><label>Full name<input name="full"></label>');
  const guarded = await visit(target);
  const snapshot = await agent('read');
  const { planPage, localBatch } = await import('../server/assistant/local-fill.mjs');
  const changes = localBatch(
    { fields: snapshot.elements.map((f, i) => ({ ref: f.ref, label: f.name, value: i ? 'Test' : 'test@example.invalid' })) },
    planPage(snapshot),
    40
  );
  await guarded.executeJavaScript('document.querySelector("[name=full]").value="User edit";true');
  const apply = () =>
    browser.agent('answers', changes, {
      by: 'assistant',
      run: { own: true, key: 'test', job: 'Fixture' },
      helper: true,
      noSend: true,
    });
  const checked = await apply();
  assert.equal(await guarded.executeJavaScript('document.querySelector("input").value'), 'test@example.invalid');
  assert.equal(
    await guarded.executeJavaScript('document.querySelector("[name=full]").value'),
    'User edit',
    'a manual change after reading the page is preserved'
  );
  assert.ok(checked.failed > 0);
  await visit(site + '/direct');
  await agent('read');
  await assert.rejects(apply(), e => e.status === 409);
  console.log('the local plan protects manual edits and refuses stale pages');
  const shroud = ats + '/embed/job_app?for=covered';
  pages.set(shroud, form);
  pages.set(
    site + '/hidden',
    `<iframe width="820" height="450" src="${shroud}"></iframe>
    <div id="film" style="position:fixed;inset:0;background:white;z-index:100"></div>`
  );
  const cover = await visit(site + '/hidden');
  await assert.rejects(agent('autofill', { resume: false }));
  assert.equal(await cover.frames[0].executeJavaScript('document.querySelector("input").value.length'), 0);
  await cover.executeJavaScript('document.querySelector("#film").remove();true');
  const available = (await agent('read')).elements.find(e => e.name === 'First name');
  assert.ok(available);
  await agent('type', { ref: available.ref, text: 'Pat' });
  assert.equal(await cover.frames[0].executeJavaScript('document.querySelector("input").value'), 'Pat');
  console.log('a completely covered frame never receives profile data');
  const busy = site + '/busy';
  pages.set(busy, '<form><label>Draft<textarea>Keep this</textarea></label></form>');
  const held = await visit(busy);
  const kept = browser.setLimits({ page: 250, load: 550, turn: 4000, long: {} });
  await held.executeJavaScript('setTimeout(()=>{const until=performance.now()+2500;while(performance.now()<until){}},20);true');
  await wait(90);
  await assert.rejects(agent('read'), e => e.status === 504 && e.silent === true);
  assert.ok(
    browser.state().tabs.some(t => t.stuck),
    'the old renderer has stopped responding'
  );
  const otherView = 'https://jobs.other.example/accessible';
  pages.set(otherView, form);
  const opened = await agent('open', { url: otherView });
  assert.equal(opened.page.url, otherView, 'an unresponsive document must not trap the next job');
  assert.ok(
    browser.state().tabs.some(t => t.url === busy),
    'the old tab and draft remain available'
  );
  browser.setLimits(kept);
  const otherRead = await agent('read');
  assert.ok(otherRead.elements.some(e => e.name === 'First name'));
  console.log('a blocked renderer does not stall the next page');
  const mail = { by: 'assistant', takeover: true, run: { key: 'test', own: true, job: 'Fixture' } };
  const codePage =
    '<form><h1>Email verification</h1><label>Email verification code<input autocomplete="one-time-code" maxlength="6"></label></form>';
  pages.set(site + '/code1', codePage);
  pages.set(site + '/code2', codePage);
  await visit(site + '/code1');
  const request = await browser.agent('codebox', {}, mail);
  assert.equal(request.status, 'field');
  const fresh = await visit(site + '/code2');
  const stale = await browser.agent('codefill', { code: '234567', requestId: request.requestId }, mail);
  assert.equal(stale.status, 'no-field', 'an approval cannot follow the tab to a different page');
  assert.equal(await fresh.executeJavaScript('document.querySelector("input").value.length'), 0);
  const authorized = await browser.agent('codebox', {}, mail);
  assert.ok(authorized.requestId);
  assert.equal((await browser.agent('codefill', { code: '234567', requestId: authorized.requestId }, mail)).status, 'filled');
  console.log('verification stays with the approved document');
}
start().then(
  () => {
    browser.dispose();
    app.exit(0);
  },
  e => {
    console.error(e.stack);
    browser?.dispose();
    app.exit(1);
  }
);
