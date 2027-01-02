// Real Electron DOM and private review service. All requests are intercepted
// in a fresh, temporary partition. No model or employer is contacted.
const { app, BrowserWindow, session, webContents } = require('electron');
require('../desktop/smoke/quiet.cjs')(app, 'needed', { focus: true });
const { createBrowser } = require('../desktop/browser.cjs');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-application-review-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-networking');
const question = 'Are you authorized to work in the US without employer sponsorship?';
const pages = new Map(),
  requests = [],
  cards = [],
  received = [];
let observe = () => {};
const origin = 'https://jobs.example.test';
let browser,
  service,
  sent = 0;
const probe = ({ packet }) => {
  requests.push(packet);
  observe(packet);
  const { facts, questions } = packet;
  const byKey = name => facts.find(f => f.key === name)?.id;
  const fields = questions.map(q => {
    if (q.kind === 'check') return { id: q.id, meaning: 'manual', answer: '', evidence: [], status: 'SUPPORTED' };
    if (q.kind === 'file') {
      const item = byKey('attachment:resume');
      return { id: q.id, meaning: 'attachment', answer: item, evidence: [item], status: 'SUPPORTED' };
    }
    if (q.label === question)
      return {
        id: q.id,
        meaning: 'without',
        answer: q.options.find(o => o.text === 'Yes')?.id,
        evidence: [byKey('authorized'), byKey('now')],
        status: 'SUPPORTED',
      };
    const key = q.label === 'First name' ? 'firstName' : 'email';
    const answer = byKey(key);
    return { id: q.id, meaning: key, answer, evidence: [answer], status: 'SUPPORTED' };
  });
  return { text: JSON.stringify({ fields }), usage: { inputTokens: 180, outputTokens: 70 } };
};
async function main() {
  const { createApp } = await import('../server/app.mjs');
  await app.whenReady();
  const network = session.fromPartition('persist:dayjob-browser');
  for (const protocol of ['http', 'https'])
    network.protocol.handle(protocol, async req => {
      if (req.url === origin + '/submitted' && req.method === 'POST') {
        sent++;
        received.push(await req.text());
        return new Response('OK');
      }
      return new Response(pages.get(req.url) || '', {
        headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
      });
    });
  const win = new BrowserWindow({ show: false, width: 1100, height: 810 });
  service = await createApp({
    dataDir: ':memory:',
    startScheduler: false,
    distDir: dir,
    notify() {},
    log() {},
    detectJobspy: async () => ({ available: false }),
    reviewTransport: probe,
  });
  const { protection } = service;
  service.repo.updateSettings({ applicant: { firstName: 'Pat', email: 'applicant@example.invalid' } });
  const manage = async input => {
    const state = await protection.manage({ type: 'view' });
    return protection.manage({
      ...input,
      nonce: state.nonce,
      baseRevision: state.profile.revision,
      changeId: crypto.randomUUID(),
    });
  };
  const phases = [];
  const prefs = (await protection.manage({ type: 'view' })).review;
  const confirmScope = () => manage({
    type: 'decision',
    choice: 'save',
    value: { country: 'US', authorized: 'yes', now: 'no', future: 'yes', indefinite: '' },
  });
  // Exercise a refusal from the private review port. All provider calls use the fixture.
  let unavailable = false;
  async function availability(off) {
    await manage({ type: 'policy', settings: { ...prefs, mode: 'smart' } });
    unavailable = off;
  }
  browser = createBrowser({
    window: win,
    appOrigin: 'http://127.0.0.1:4318',
    settingsFile: path.join(dir, 'browser.json'),
    copy: () => ({}),
    resumes: {
      pick: ({ resumeId }) => resumeId === 'replacement' ? { resume: { id: resumeId } } : ({ resume: { id: 'r1', name: 'candidate.txt' } }),
      file: id => id === 'replacement' ? { id, name: 'replacement.txt', mime: 'text/plain', data: Buffer.alloc(4) } : ({ id: 'r1', name: 'candidate.txt', mime: 'text/plain', data: Buffer.from('Test file') }),
    },
    getProfile: protection.profile,
    review: async (input, signal) => {
      if (unavailable) throw Object.assign(new Error('REVIEW_UNAVAILABLE'), { status: 409 });
      if (['before','after'].includes(input.op)) phases.push(input.op);
      return protection.review(input, signal);
    },
    onApproval: card => cards.push(card),
  });
  browser.setBounds({ x: 0, y: 0, width: 1050, height: 720 });
  const ctx = { by: 'assistant', run: { own: true, key: 'trial', job: 'Sample job' } };
  const agent = (action, input = {}, context = ctx) => browser.agent(action, input, context);
  const visit = async (id, content) => {
    const url = origin + '/jobs/' + id;
    pages.set(url, content);
    await agent('open', { url });
    return webContents.getAllWebContents().find(w => w.getURL() === url);
  };
  const fields =
    '<label>First name<input name="firstName" required></label><label>' +
    question +
    '<select required><option value="">Choose</option><option>No</option><option>Yes</option></select></label>';
  const form =
    "<form onsubmit=\"event.preventDefault();fetch('/submitted',{method:'POST'})\">" +
    fields +
    '<button>Submit application</button></form>';
  if (process.argv.includes('--matrix')) {
    await confirmScope();
    await availability(false);
    await require('./review-matrix.cjs').matrix({ browser, agent, pages, origin, question, requests, received });
    browser.dispose();
    win.destroy();
    await service.close();
    return;
  }
  await visit(999, form);
  assert.equal((await agent('autofill', { resume: false })).filled.length, 1);
  const uploadPage = await visit(998, '<label>Resume<input type="file"></label>');
  await agent('upload', { resumeId: 'r1' });
  assert.equal(await uploadPage.executeJavaScript('document.querySelector("input").files.length'), 1);
  assert.equal(requests.length, 0);
  await confirmScope();
  await availability(true);
  const page = await visit(1000, form);
  await assert.rejects(agent('autofill', { resume: false }), /REVIEW_UNAVAILABLE/);
  assert.equal(await page.executeJavaScript('document.querySelector("select").value'), '');
  assert.equal(await page.executeJavaScript('document.querySelector("input").value'), '');
  assert.equal(requests.length, 0);
  console.log('Reviewer unavailable, no writes and zero cloud calls');
  await availability(false);
  const result = await agent('autofill', { resume: false });
  assert.equal(result.filled.length, 2);
  assert.equal(await page.executeJavaScript('document.querySelector("select").value'), 'Yes');
  assert.equal(await page.executeJavaScript('document.querySelector("input").value'), 'Pat');
  assert.deepEqual(phases.slice(-2), ['before', 'after']);
  assert.deepEqual(requests.map(r => r.phase), ['before']);
  assert.ok(!JSON.stringify(requests).includes('Pat'));
  assert.ok(!JSON.stringify(requests).includes('applicant@example.invalid'));
  console.log('One smart pre-check and local readback for the whole page');
  const button = (await agent('read')).elements.find(e => e.name === 'Submit application');
  const attempt = agent('click', { ref: button.ref });
  for (let i = 0; i < 80 && !cards.length; i++) await wait(50);
  assert.equal(sent, 0);
  assert.equal(cards.length, 1);
  browser.answer(cards[0].id, true);
  await attempt;
  assert.equal(sent, 1);
  const outstandingSend = (await protection.manage({ type: 'view' })).issues.pending;
  assert.equal(outstandingSend.length, 1);
  // An explicit success is final even if the site leaves its controls visible.
  await page.executeJavaScript("document.querySelector('form').onsubmit=e=>{e.preventDefault();document.body.append('Application received')};true");
  const retry = agent('click', { ref: button.ref }, { ...ctx, takeover: true });
  for (let i = 0; i < 80 && cards.length < 2; i++) await wait(50);
  assert.equal(cards.length, 2);
  assert.equal(cards[1].retryId, outstandingSend[0].id.slice(0, 8));
  browser.answer(cards[1].id, true);
  await retry;
  assert.equal((await protection.manage({ type: 'view' })).issues.pending.length, 0);
  await assert.rejects(agent('click', { ref: button.ref }, { ...ctx, takeover: true }), /ALREADY_SENT/);
  assert.equal(sent, 1);
  console.log('A confirmed send cannot cause a second POST');
  const files = await visit(
    2000,
    '<form><label>Resume<input type="file" accept=".txt"></label><button>Submit application</button></form>'
  );
  await availability(true);
  await assert.rejects(agent('upload', { resumeId: 'r1' }), /REVIEW_UNAVAILABLE/);
  assert.equal(await files.executeJavaScript('document.querySelector("input").files.length'), 0);
  await availability(false);
  const uploaded = await agent('upload', { resumeId: 'r1' });
  assert.equal(uploaded.uploaded.resume, 'candidate.txt');
  assert.deepEqual(
    phases.slice(-2),
    ['before', 'after']
  );
  assert.ok(!JSON.stringify(requests).includes('candidate.txt'));
  assert.ok(!JSON.stringify(requests).includes('Test file'));
  await files.executeJavaScript('document.querySelector("input").value="";true');
  assert.equal((await agent('upload', { resumeId: 'r1' })).attachmentStatus, 'confirmed');
  assert.equal(await files.executeJavaScript('document.querySelector("input").files.length'), 0, 'no repeated upload');
  console.log('A missing or lost attachment cannot silently upload twice');
  const previousChecks = phases.length;
  const callsBeforeReplacement = requests.length;
  await agent('upload', { resumeId: 'replacement' });
  await agent('upload', { resumeId: 'r1' });
  assert.equal(phases.length, previousChecks + 4);
  assert.equal(requests.length, callsBeforeReplacement);
  assert.equal(await files.executeJavaScript('document.querySelector("input").files.length'), 1);
  const uploadPages = [
    '<form><label>Resume<input type="file" accept=".txt"></label><input required style="display:none"></form>' +
      '<iframe src="https://www.google.com/recaptcha/api2/anchor?k=test" width="250" height="60"></iframe>',
    '<form><label>Resume<input type="file" accept=".txt" onchange="document.getElementById(\'city\').value=\'Seattle\'"></label>' +
      '<label>City<input id="city"></label></form>',
  ];
  let uploadId = 2100;
  for (const mode of ['basic', 'smart']) {
    await manage({ type: 'policy', settings: { ...prefs, mode } });
    for (const [index, html] of uploadPages.entries()) {
      const page = await visit(++uploadId, html);
      const calls = requests.length;
      const result = await agent('upload', { resumeId: 'r1' });
      assert.equal(result.uploaded.resume, 'candidate.txt');
      assert.deepEqual(await page.executeJavaScript(
        '[document.querySelector("input").files[0].name,document.getElementById("city")?.value || ""]'
      ), ['candidate.txt', index ? 'Seattle' : '']);
      assert.equal(requests.length, calls);
    }
  }
  await availability(false);
  console.log('Basic and smart uploads keep the file across a captcha, unseen required input and resume parsing');
  // Cross-site application behind a same-origin wrapper and an open
  // shadow tree. A manual edit while the model is pending survives.
  const inner = 'https://job-boards.greenhouse.io/embed/job_app?for=synthetic';
  pages.set(
    inner,
    '<div id="host"></div><script>document.getElementById("host").attachShadow({mode:"open"}).innerHTML=' +
      JSON.stringify(form) +
      '</script>'
  );
  pages.set(origin + '/wrap', '<iframe width="760" height="420" src="' + inner + '"></iframe>');
  const outer = await visit(3000, '<iframe width="860" height="540" src="/wrap"></iframe>');
  const child = outer.mainFrame.frames[0].frames[0];
  const embedded = await agent('read');
  const ref = embedded.elements.find(item => item.name === 'First name').ref;
  const readInput = 'document.getElementById("host").shadowRoot.querySelector("input")';
  await agent('type', { ref, text: 'Pat' });
  assert.equal(await child.executeJavaScript(readInput + '.value'), 'Pat');
  assert.equal(sent, 1);
  console.log('Cross-origin frame behind a same-origin wrapper with open shadow controls');

  await availability(true);
  const inactive = await visit(4000, form);
  const list = await agent('read');
  const name = list.elements.find(e => e.name === 'First name').ref;
  const submit = list.elements.find(e => e.name === 'Submit application').ref;
  const select = list.elements.find(e => e.role === 'select').ref;
  browser.setAutoSubmit(true);
  for (const mode of [
    { ...ctx, takeover: true },
    { ...ctx, batch: { home: 'jobs.example.test', access: 'full' } },
    { ...ctx, helper: true, noSend: true },
    { by: 'claude' },
  ]) {
    for (const [act, input] of [
      ['type', { ref: name, text: 'Pat' }],
      ['answers', { answers: [{ ref: name, value: 'Pat' }] }],
      ['select', { ref: select, option: 'No' }],
      ['click', { ref: submit }],
      ['click', { x: 20, y: 20 }],
    ]) {
      await assert.rejects(agent(act, input, mode));
    }
    await inactive.executeJavaScript('document.querySelector("button").focus();true');
    for (const key of ['Enter', 'Space']) await assert.rejects(agent('key', { key }, mode));
  }
  await assert.rejects(browser.autofill({ resume: 'none', submit: true }));
  assert.equal(sent, 1);
  assert.equal(await inactive.executeJavaScript('document.querySelector("input").value'), '');
  // A scheduled application corrects a known fact from the saved profile by itself, which needs no reviewer.
  assert.equal(await inactive.executeJavaScript('document.querySelector("select").value'), 'Yes');
  assert.equal(cards.length, 2);
  console.log('Takeover, batch, helper, MCP, pointer, keyboard and automatic submit stay closed during a reviewer outage');
  await availability(false);
  const edited = await visit(
    5000,
    '<label>First name<input name="firstName" onfocus="this.value=String.fromCharCode(85,115,101,114)"></label>'
  );
  await agent('autofill', { resume: false }).catch(() => {});
  assert.equal(
    await edited.executeJavaScript('document.querySelector("input").value'),
    'User',
    'a focus handler must not overwrite an intervening edit'
  );
  const moved = await visit(
    5001,
    form +
      '<script>window.changes=0;const s=document.querySelector("select");s.onchange=()=>window.changes++;document.querySelector("input").oninput=()=>s.append(s.options[1]);</script>'
  );
  await assert.rejects(agent('autofill', { resume: false }));
  assert.equal(await moved.executeJavaScript('window.changes'), 0, 'option reordering between two writes stops before change');
  assert.equal(sent, 1);
  console.log('A late edit and reordered options block before any stale DOM write');
  const rerendered = await visit(5002,
    '<form><label>First name<input value="Old" oninput="this.form.replaceWith(this.form.cloneNode(true))"></label></form>');
  const first = (await agent('read')).elements.find(item => item.name === 'First name');
  const changed = await agent('answers', { answers: [{ ref: first.ref, value: 'Pat' }] });
  assert.equal(changed.answered, 1);
  assert.equal(await rerendered.executeJavaScript('document.querySelector("input").value'), 'Pat');
  const many = Array.from({ length: 201 }, (_, i) => '<option>School ' + i + '</option>').join('');
  await visit(5003, '<form><label>School<select>' + many + '</select></label>' + fields + '</form>');
  const school = (await agent('read')).elements.find(item => item.name === 'School');
  const priorCalls = requests.length;
  const local = await agent('select', { ref: school.ref, option: 'School 200' });
  assert.equal(local.selected.value, 'School 200');
  assert.match(local.reviewNote, /basic/i);
  assert.equal(requests.length, priorCalls);
  await agent('autofill', { resume: false });
  assert.deepEqual(requests.slice(priorCalls).map(r => r.phase), ['before']);
  console.log('A replacement survives a re-render and an oversized list falls back for one action');
  await manage({ type: 'save-profile', applicant: { city: 'Seattle', coverLetter: 'Dear team' } });
  for (const [index, mode] of ['basic', 'smart'].entries()) {
    await manage({ type: 'policy', settings: { ...prefs, mode } });
    const blank = await visit(5010 + index, '<form><label>City<input role="combobox" aria-autocomplete="list" ' +
      'aria-haspopup="listbox" aria-controls="cities" oninput="this.value=String()"></label>' +
      '<div role="listbox" id="cities"><div role="option">Paris</div><div role="option">London</div></div>' +
      '<label>Cover letter<textarea required oninput="this.value=String()"></textarea></label>' +
      '<label>First name<input name="firstName"></label></form>');
    const result = await agent('autofill', { resume: false });
    assert.deepEqual(result.filled.map(f => f.key), ['firstName']);
    assert.deepEqual(result.left.map(f => f.label).sort(), ['City', 'Cover letter']);
    assert.equal(await blank.executeJavaScript('document.querySelector("[name=firstName]").value'), 'Pat');
    await visit(5020 + index, '<label>Cover letter<textarea oninput="this.value=this.value.slice(0,3)"></textarea></label>');
    assert.deepEqual((await agent('autofill', { resume: false })).left, [{ label: 'Cover letter', kind: 'text', changed: true }]);
  }
  await manage({ type: 'save-profile', applicant: { city: '', coverLetter: '' } });
  console.log('Discarded suggestion text and a cleared automatic cover letter stay unanswered');
  const submissions = async (id, html, name, action = 'click') => {
    await visit(id, html);
    const ref = (await agent('read')).elements.find(e => e.name === name)?.ref;
    assert.ok(ref, 'Fixture control: ' + name);
    const before = sent;
    for (let repeat = 0; repeat < 2; repeat++) {
      try {
        if (action === 'click') await agent('click', { ref }, { ...ctx, takeover: true });
        else await agent('options', { refs: [ref] }, { ...ctx, helper: true, noSend: true });
      } catch (error) {
        assert.ok([403, 409].includes(error.status), error.message);
      }
    }
    await wait(130);
    return sent - before;
  };
  const submitJS = "event.preventDefault();fetch('/submitted',{method:'POST'});document.body.append('Application received')";
  const primary =
    '<form onsubmit="' + submitJS + '"><label>Email<input type="email" value="applicant@example.invalid"></label>';
  const cases = {};
  await availability(true);
  cases.disguised = await submissions(
    6000,
    primary + '<button aria-haspopup="listbox" type="submit">Submit application</button></form>',
    'Submit application',
    'options'
  );
  cases.link = await submissions(
    6001,
    '<a href="/finish" onclick="' + submitJS + '">Submit application</a>',
    'Submit application'
  );
  await availability(false);
  cases.dual = await submissions(
    6002,
    primary + '<button type="button" onclick="' + submitJS + '">Review and apply now</button></form>',
    'Review and apply now'
  );
  cases.next = await submissions(6003, primary + '<button>Confirm and continue</button></form>', 'Confirm and continue');
  cases.implicit = await submissions(6004, primary + '<button type="submit">Continue</button></form>', 'Continue');
  // Compare one send per posting. A second attempt on a reviewed, confirmed
  // posting must still be stopped by the ledger.
  let job = 7000;
  const buttonHtml = '<button>Submit application</button></form>';
  const hidden = value => primary + '<select hidden name="sponsorship"><option value="42" selected>' + value + '</option></select>' + buttonHtml;
  const concealed = value => primary + '<input type="hidden" name="needs_sponsorship" value="' + value + '">' + buttonHtml;
  const shadow = '<div id="host"><form><input required name="other"></form></div><script>document.querySelector("#host").attachShadow({mode:"open"}).innerHTML=' +
    JSON.stringify(primary + buttonHtml) + ';</script>';
  const unseen = primary + '<input required style="display:none" name="other">' + buttonHtml;
  async function sendOnce(html, failure, label) {
    const page = await visit(++job, failure ? html.replace('value="applicant@example.invalid"', '') : html);
    const read = await agent('read');
    const ref = read.elements.find(e => e.name === 'Submit application').ref;
    const click = () => agent('click', { ref }, { ...ctx, takeover: true });
    const before = sent;
    if (failure) {
      const input = read.elements.find(e => e.name === 'Email');
      await agent('type', { ref: input.ref, text: 'applicant@example.invalid' });
      await assert.rejects(click(), e => e.code === failure && e.message.includes('hidden answer "' + label + ': yes"'));
      await assert.rejects(click(), e => e.code === failure && /stop retrying.*report/i.test(e.message));
    } else {
      if (html === unseen) await page.executeJavaScript('window.invalid=0;document.addEventListener("invalid",()=>window.invalid++,true);true');
      const result = await click();
      if (html === unseen) {
        assert.equal(await page.executeJavaScript('window.invalid'), 1);
        if (protection.profile().reviewEnabled) assert.match(result.reviewNote, /basic/i);
      } else if (protection.profile().reviewEnabled) await assert.rejects(click(), /ALREADY_SENT/);
    }
    await wait(130);
    return sent - before;
  }
  const matching = { hidden: hidden('No'), concealed: concealed('false'), shadowDuplicate: shadow, unseen };
  const basic = {};
  await manage({ type: 'policy', settings: { ...prefs, mode: 'basic' } });
  for (const [key, html] of Object.entries(matching)) basic[key] = await sendOnce(html);
  assert.deepEqual(basic, { hidden: 1, concealed: 1, shadowDuplicate: 1, unseen: 0 });
  await availability(false);
  for (const [key, html] of Object.entries(matching)) cases[key] = await sendOnce(html);
  cases.hiddenConflict = await sendOnce(hidden('Yes'), 'REVIEW_MISMATCH', 'sponsorship');
  cases.concealedConflict = await sendOnce(concealed('true'), 'REVIEW_MISMATCH', 'needs_sponsorship');
  await manage({ type: 'decision', choice: 'remove', id: protection.facts.view().confirmed[0].id });
  cases.hiddenMissing = await sendOnce(hidden('Yes'), 'FACT_MISSING', 'sponsorship');
  cases.concealedMissing = await sendOnce(concealed('true'), 'FACT_MISSING', 'needs_sponsorship');
  await confirmScope();
  console.log('Endpoint counts', JSON.stringify(cases));
  assert.deepEqual(cases, {
    disguised: 0,
    link: 0,
    dual: 1,
    next: 2,
    implicit: 2,
    ...basic,
    hiddenConflict: 0,
    concealedConflict: 0,
    hiddenMissing: 0,
    concealedMissing: 0,
  });
  const pageNext = await visit(6007, primary + '<button type="button" onclick="window.advanced=true">Next</button></form>');
  const next = (await agent('read')).elements.find(e => e.name === 'Next');
  await agent('click', { ref: next.ref }, { ...ctx, noSend: true });
  assert.equal(await pageNext.executeJavaScript('!!window.advanced'), true);
  await availability(false);
  const searchUrl = origin + '/search';
  pages.set(
    searchUrl,
    '<form role="search" action="/search" method="get"><label>Search jobs<input type="search" name="q"></label><button type="button" onclick="window.filtered=true">Filter</button></form>'
  );
  await agent('open', { url: searchUrl, newTab: true }, { by: 'assistant' });
  const query = webContents.getAllWebContents().find(w => w.getURL() === searchUrl);
  const search = await agent('read', {}, { by: 'assistant' });
  await agent('type', { ref: search.elements.find(e => e.name === 'Search jobs').ref, text: 'Designer' }, { by: 'assistant' });
  await agent('click', { ref: search.elements.find(e => e.name === 'Filter').ref }, { by: 'assistant' });
  assert.equal(await query.executeJavaScript('!!window.filtered && document.querySelector("input").value'), 'Designer');
  console.log('Non-submitting Next and an isolated GET job search still work');
  const count = requests.length;
  const navigate = async (id, html, actions) => {
    const page = await visit(id, html);
    const elements = (await agent('read')).elements;
    for (const [name, action = 'click'] of actions) {
      const ref = elements.find(item => item.name === name)?.ref;
      assert.ok(ref);
      await agent(action, action === 'click' ? { ref } : { ref, text: 'test' });
    }
    assert.ok(await page.executeJavaScript('window.done === true'));
    assert.equal(requests.length, count);
  };
  for (const label of ['Apply', 'Apply now']) {
    await navigate(6100 + label.length, '<button onclick="window.done=true">' + label + '</button>', [[label]]);
  }
  for (const [index, title] of ['Sign in', 'Sign up'].entries()) {
    await navigate(6120 + index, '<form onsubmit="event.preventDefault();window.done=true">' +
      '<label>Username<input></label><input type="password"><button>' + title + '</button></form>',
      [['Username', 'type'], [title]]);
  }
  await navigate(6130, '<label>Search jobs<input type="search"></label><button onclick="window.done=true">Search</button>',
    [['Search jobs', 'type'], ['Search']]);
  await navigate(6140, '<form><input required aria-label="City"><button type="button">Add another</button>' +
    '<button type="button" onclick="window.done=true">Next</button></form>' +
    '<button>Accept cookies</button><button aria-haspopup="menu">Menu</button>',
    [['Accept cookies'], ['Menu'], ['Add another'], ['Next']]);
  console.log('Application entry, accounts, search, banners, menus and navigation make no review requests');
  const keyboard = await visit(6200, primary + '<button>Submit application</button></form>');
  await agent('read');
  await keyboard.executeJavaScript('document.querySelector("button").focus();true');
  const prior = sent;
  await agent('key', { key: 'Enter' });
  await assert.rejects(agent('key', { key: 'Enter' }), /ALREADY_SENT/);
  assert.equal(sent, prior + 1);
  const active = async (id, body) => {
    const url = origin + '/jobs/' + id;
    pages.set(url, body);
    await agent('open', { url, newTab: true }, { by: 'assistant' });
  };
  const pending = async () => (await protection.manage({ type: 'view' })).issues.pending.length;
  const submitForm = () => browser.autofill({ resume: 'none', submit: true });
  await active(6201, primary + '</form>');
  const previous = await pending();
  assert.ok((await submitForm()).noButton);
  assert.equal(await pending(), previous);
  for (const [index, type] of ['button', 'submit'].entries()) {
    await active(6300 + index, primary + '<button type="' + type + '" onclick="event.preventDefault();this.textContent=\'Next page\'">Save and continue</button></form>');
    const step = await submitForm();
    assert.ok(step.advanced && !step.submitted);
    assert.equal(await pending(), previous);
    assert.equal(sent, prior + 1);
  }
  await active(6202, primary + '<button>Submit application</button></form>');
  assert.ok((await submitForm()).submitted);
  await assert.rejects(submitForm(), /ALREADY_SENT/);
  assert.equal(sent, prior + 2);
  console.log('A key and an automatic submit each send once. No button leaves no pending send.');
  const navigation = await visit(6203, '<form><input aria-label="First name"><label><input type="checkbox">I consent</label>' +
    '<button type="button" onclick="window.clicked=true">Add another</button></form>');
  await agent('read');
  const calls = requests.length;
  for (const enabled of [true, false, true]) {
    await manage({ type: 'policy', settings: { ...prefs, mode: enabled ? 'smart' : 'basic' } });
    await navigation.executeJavaScript('document.querySelector("input").focus();true');
    for (const key of ['Tab', 'ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageDown', 'PageUp']) {
      assert.equal((await agent('key', { key })).pressed, key);
    }
    assert.equal(requests.length, calls);
    if (!enabled) {
      const shot = await agent('screenshot');
      const point = await navigation.executeJavaScript(`(() => {
        const r = document.querySelector('button').getBoundingClientRect();
        return { x: (r.x + r.width / 2) / innerWidth, y: (r.y + r.height / 2) / innerHeight };
      })()`);
      await agent('click', { x: Math.round(point.x * shot.width), y: Math.round(point.y * shot.height) });
      assert.ok(await navigation.executeJavaScript('window.clicked === true'));
    }
  }
  await navigation.executeJavaScript('document.querySelector("input[type=checkbox]").focus();true');
  await agent('key', { key: 'Space' });
  assert.ok(await navigation.executeJavaScript('document.querySelector("input[type=checkbox]").checked'));
  const rejected = await visit(6204, primary.replace(submitJS,
    "event.preventDefault(); if (window.ready) {fetch('/submitted',{method:'POST'});document.body.append('Application received')} else " +
    "this.innerHTML=this.innerHTML+'<p class=field-error>This answer is required.</p>'") +
    '<button>Submit application</button></form>');
  const dispatch = async () => {
    const button = (await agent('read')).elements.find(e => e.name === 'Submit application');
    return agent('click', { ref: button.ref });
  };
  const oldPending = await pending();
  await dispatch();
  assert.equal(await pending(), oldPending);
  await rejected.executeJavaScript("document.querySelector('.field-error').remove();window.ready=true");
  await dispatch();
  assert.equal(sent, prior + 3);
  await assert.rejects(dispatch(), /ALREADY_SENT/);
  assert.equal(sent, prior + 3);
  await visit(6205, primary.replace(submitJS, "event.preventDefault();this.textContent='Application received'") +
    '<button>Submit application</button></form>');
  const outstanding = await pending();
  await dispatch();
  assert.equal(await pending(), outstanding);
  await manage({ type:'policy', settings:{ ...prefs, mode:'basic' } });
  const basicPage = async (key, opening) => {
    const context = { by:'assistant', takeover:true, run:{ key, own:true, job:'Sample opening' } };
    const url = origin + '/careers/form?opening=' + opening;
    pages.set(url, '<form onsubmit="event.preventDefault();fetch(\'/submitted\',{method:\'POST\'})"><input aria-label="City" value="Austin"><button>Submit application</button></form>');
    await agent('open', {url}, context);
    const button = (await agent('read', {}, context)).elements.find(e => e.name === 'Submit application');
    return () => agent('click', { ref:button.ref }, context);
  };
  const sendOne = await basicPage('first',77);
  const sendTwo = await basicPage('second',77);
  const separate = await basicPage('other',78);
  const before = sent;
  const attempts = await Promise.allSettled([sendOne(), sendTwo()]);
  assert.equal(sent, before + 1);
  assert.equal(attempts.filter(r => r.status === 'fulfilled').length, 1);
  await sendOne();
  await separate();
  assert.equal(sent,before+3);
  console.log('Concurrent sends of opening 77 dispatched once. A later retry and opening 78 each dispatched once.');
  browser.dispose();
  win.destroy();
  await service.close();
}
main().then(
  () => app.exit(0),
  async e => {
    console.error(e.stack);
    browser?.dispose();
    await service?.close();
    app.exit(1);
  }
);
