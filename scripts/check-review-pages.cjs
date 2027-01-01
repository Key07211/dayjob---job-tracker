// Real application pages carry a captcha badge, a cookie notice, a chat box, hidden inputs, fields that change as they
// are filled. The assistant fills in and sends such a page with 智能审核 on exactly as it does with 基础审核.
// All traffic is answered inside the test partition; the reviewer is a stand-in.
const { app, BrowserWindow, session, webContents } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-review-pages-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-networking');
const origin = 'https://careers.example.test';
const pages = new Map();
let posts = 0, wrong = 0, current = 'setup';

const choice = (label, extra = '') => `<label>${label}<select required ${extra}><option value="">Choose</option>`
  + '<option>No</option><option>Yes</option></select></label>';
const form = (inside = '', after = '', first = '') => '<h1>Apply</h1>'
  + '<form onsubmit="event.preventDefault();fetch(\'/submitted\',{method:\'POST\'})">'
  + `<label>First name<input id="first" required value="${first}"></label>${choice('Are you authorized to work in the US?', 'id="permit"')}`
  + `${inside}<button>Submit application</button></form><button type="button">Show details</button>${after}`;
const frame = (src, width, height, style = '') => `<iframe src="${src}" width="${width}" height="${height}" style="${style}"></iframe>`;
const many = (count, make) => Array.from({ length: count }, (_, i) => make(i)).join('');

// A list drawn by the page: its rows exist only while it is open, and typing narrows them.
const list = label => `<div class="field"><label id="box-label" for="box">${label}</label><div id="control"><span id="chosen"></span>`
  + '<input id="box" role="combobox" aria-autocomplete="list" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="box-label" autocomplete="off"></div></div>';
const listScript = rows => `<script>{
  const rows = ${JSON.stringify(rows)}, shut = () => { document.getElementById('rows')?.remove(); box.value = ''; box.setAttribute('aria-expanded', 'false'); box.removeAttribute('aria-controls'); };
  const open = () => { document.getElementById('rows')?.remove(); const ul = document.createElement('ul'); ul.id = 'rows'; ul.setAttribute('role', 'listbox');
    for (const row of rows.filter(row => row.toLowerCase().includes(box.value.toLowerCase()))) { const li = document.createElement('li'); li.setAttribute('role', 'option'); li.textContent = row;
      li.onmousedown = event => event.preventDefault(); li.onclick = () => { chosen.textContent = row; window.picked = row; shut(); }; ul.append(li); }
    control.after(ul); box.setAttribute('aria-expanded', 'true'); box.setAttribute('aria-controls', 'rows'); };
  box.onmousedown = open; box.oninput = open; box.onblur = shut;
  box.onkeydown = event => { if (event.key === 'Escape') shut(); else if (event.key === 'ArrowDown') open(); };
}</script>`;

// name: [page, one more answer given on it, the row its list holds in the end]
const cases = {
  'plain': [form()],
  'captcha badge': [form('', frame('https://www.google.com/recaptcha/api2/anchor?k=x', 256, 60))],
  'captcha badge, not visible': [form('', frame('https://www.google.com/recaptcha/api2/anchor?k=x', 256, 60, 'visibility:hidden'))],
  'cookie notice': [form('', frame('https://consent.vendor.test/', 600, 200))],
  'chat box': [form('', frame('https://chat.vendor.test/', 300, 80))],
  'video': [form('', frame('https://www.youtube.com/embed/x', 560, 315))],
  'tiny frame': [form('', frame('https://ads.vendor.test/', 1, 1))],
  'hidden required list behind a styled one': [form('<select required style="display:none"><option value="1">x</option></select>')],
  'hidden text with a value': [form('<input style="display:none" name="tz" value="America">')],
  'hidden consent input': [form('<input type="hidden" name="gdpr_consent" value="1">')],
  'long help text': [form(`<label>Notes<input aria-describedby="help"></label><p id="help">${'word '.repeat(140)}</p>`)],
  'more than 100 fields': [form(many(101, i => `<label>Entry ${i}<input></label>`))],
  'list of 200 schools': [form(`<label>School<select>${many(200, i => `<option>School ${i}</option>`)}</select></label>`)],
  'an answer brings a new question': [
    form(choice('Do you have a driver license?', 'onchange="more.innerHTML=\'<label>License note<input></label>\'"') + '<div id="more"></div>'),
    ['select', 'Do you have a driver license?', 'Yes'],
  ],
  'letters are counted': [
    form('<label>Notes<textarea oninput="count.textContent=this.value.length"></textarea></label><span id="count">0</span>'),
    ['type', 'Notes', 'Hello there'],
  ],
  'a label counts the letters': [
    form('<label>Nickname<input id="nick" oninput="this.parentNode.firstChild.data=\'Nickname (\'+this.value.length+\'/50)\'"></label>'),
    ['type', /^Nickname/, 'Sam'],
  ],
  'a field changes by itself': [form('<label>Saved at<input id="saved" readonly></label>', '<script>let n=0;setInterval(()=>saved.value=String(++n),150)</script>')],
  'a list with rows only while it is open': [form(list('How did you hear about us?'), listScript(['Friend', 'Job board', 'Other'])),
    ['select', 'How did you hear about us?', 'Job board'], 'Job board'],
  'the same list, filled in from the profile': [form(list('Country'), listScript(['Canada', 'United Kingdom', 'United States'])), null, 'United States'],
  'a list with rows only while it is open asks for the work permit': [
    form(list('Will you now or in the future require sponsorship?'), listScript(['Yes', 'No'])), null, 'No'],
  'the assistant answers that list': [form(list('Are you legally authorized to work in the United States?'), listScript(['Yes, I am authorized', 'No, I am not authorized'])),
    ['select', 'Are you legally authorized to work in the United States?', 'Yes, I am authorized'], 'Yes, I am authorized'],
  'a list without a row for the answer': [form(list('Will you now or in the future require sponsorship?'), listScript(['Ask me later', 'I will explain']))],
  'the phone number is formatted': [
    form('<label>Phone number<input type="tel" id="tel" oninput="const d=this.value.replace(/\\D/g,\'\');this.value=d.length>6?\'(\'+d.slice(0,3)+\') \'+d.slice(3,6)+\'-\'+d.slice(6):d"></label>'),
    ['type', 'Phone number', '4155550123'], null, "tel.value==='(415) 555-0123'"],
  'the salary is formatted': [
    form('<label>Desired salary<input id="pay" onchange="this.value=\'$\'+Number(this.value.replace(/\\D/g,\'\')).toLocaleString(\'en-US\')"></label>'),
    ['type', 'Desired salary', '100000'], null, "pay.value==='$100,000'"],
  'a box completes the city': [
    form('<label>City<input id="town" role="combobox" aria-autocomplete="list" onchange="if(this.value)this.value=\'San Jose, CA, USA\'"></label>'),
    null, null, "town.value==='San Jose, CA, USA'"],
  'a letter box keeps 20 characters': [form('<label>Cover letter<textarea id="letter" maxlength="20" oninput="this.value=this.value.slice(0,20)"></textarea></label>')],
  'a start date list without the exact day': [
    form('<label>When can you start?<select id="start"><option value="">Choose</option><option>Immediately</option><option>Summer 2027</option><option>Fall 2027</option></select></label>'),
    ['select', 'When can you start?', 'Summer 2027'], null, "start.value==='Summer 2027'"],
  'a salary list of ranges': [
    form('<label>Desired salary<select id="band"><option value="">Choose</option><option>$60,000 - $90,000</option><option>$90,000 - $120,000</option></select></label>'),
    ['select', 'Desired salary', '$90,000 - $120,000'], null, "band.value==='$90,000 - $120,000'"],
  'a wrong value is there already': [form('', '', 'Wrong')],
};

function reviewer({ packet }) {
  return { value: { fields: packet.questions.map(q => {
    const pay = q.label.includes('salary') && packet.facts.find(item => item.key === 'salary');
    // No row says exactly what the profile says: the reviewer finds nothing against the row chosen.
    if (q.options.length && /salary|start/.test(q.label)) return { id: q.id, meaning: 'unknown', answer: '', evidence: [], status: 'SUPPORTED' };
    if (pay) return { id: q.id, meaning: 'salary', answer: pay.id, evidence: [pay.id], status: 'SUPPORTED' };
    const keys = q.label.includes('authorized') ? ['authorized'] : q.label.includes('sponsorship') ? ['now', 'future'] : [];
    const facts = packet.facts.filter(item => keys.includes(item.key));
    const answer = q.options.length ? q.options.find(o => o.text === (keys.length === 1 ? 'Yes' : 'No'))?.id : facts[0]?.id;
    return facts.length && facts.length === keys.length
      ? { id: q.id, meaning: keys.length === 1 ? 'authorized' : 'either', answer, evidence: facts.map(item => item.id), status: 'SUPPORTED' }
      : { id: q.id, meaning: 'unknown', answer: '', evidence: [], status: 'UNSURE' };
  }) }, usage: { inputTokens: 1, outputTokens: 1 } };
}

async function run(mode, modules) {
  const { db } = modules.openDatabase(':memory:');
  const repo = modules.createRepository(db);
  repo.updateSettings({ applicant: { firstName: 'Sample', phone: '4155550100', country: 'United States', city: 'San Jose', state: 'California', salary: '100000', startDate: '2027-05-18',
    coverLetter: 'Dear team, I would like to join.' } });
  const service = modules.createProtection({ db, repo, now: () => new Date(), options: { reviewTransport: async request => reviewer(request) } });
  service.facts.confirm({ choice: 'save', baseRevision: 0, changeId: crypto.randomUUID(),
    value: { country: 'US', authorized: 'yes', now: 'no', future: 'no', indefinite: '' } });
  const view = await service.manage({ type: 'view' });
  await service.manage({ type: 'policy', nonce: view.nonce, baseRevision: view.profile.revision, settings: { ...view.review, mode, daily: 500 } });
  const window = new BrowserWindow({ show: false, width: 1100, height: 800 });
  const browser = require('../desktop/browser.cjs').createBrowser({ window, appOrigin: 'http://127.0.0.1:4318',
    settingsFile: path.join(dir, `${mode}.json`), copy: () => ({}), getProfile: service.profile, review: service.review,
    onApproval: card => browser.answer(card.id, true) });
  browser.setBounds({ x: 0, y: 0, width: 1040, height: 720 });
  browser.setAutoTrack(false);
  browser.setAutoSubmit(false);
  const agent = (action, input = {}) => browser.agent(action, input, { by: 'assistant', takeover: true, run: { own: true, key: mode, job: 'Sample role' } });
  const ref = async wanted => {
    const found = (await agent('read')).elements.find(item => wanted instanceof RegExp ? wanted.test(item.name) : item.name === wanted);
    assert.ok(found, `no element ${wanted}`);
    return found.ref;
  };
  let id = 0;
  for (const [name, [body, more, picked, check]] of Object.entries(cases)) {
    current = `${mode}: ${name}`;
    posts = 0;
    const url = `${origin}/jobs/${mode}-${++id}`;
    pages.set(url, body);
    await agent('open', { url });
    const page = webContents.getAllWebContents().find(item => item.getURL() === url);
    const failed = [];
    const step = async (label, work) => { try { await work(); } catch (error) { failed.push(`${label}: ${error.code || error.message.slice(0, 80)}`); } };
    await step('autofill', () => agent('autofill', { resume: false }));
    if (more) await step('answer', async () => agent(more[0], { ref: await ref(more[1]), ...(more[0] === 'select' ? { option: more[2] } : { text: more[2] }) }));
    await step('replace', async () => agent('type', { ref: await ref('First name'), text: 'Samuel' }));
    const kept = await page.executeJavaScript("[first.value, permit.selectedOptions[0].text].join()");
    if (picked && await page.executeJavaScript('window.picked') !== picked) failed.push('list');
    if (check && !await page.executeJavaScript(check)) failed.push('value ' + await page.executeJavaScript(check.split('=')[0]));
    await step('send', async () => agent('click', { ref: await ref('Submit application') }));
    // The first page of a cold start can take longer to send; then a moment more, in case it is sent twice.
    for (let i = 0; i < 100 && !posts; i++) await new Promise(resolve => setTimeout(resolve, 20));
    await new Promise(resolve => setTimeout(resolve, 40));
    const result = { kept, posts, failed };
    const good = JSON.stringify(result) === JSON.stringify({ kept: 'Samuel,Yes', posts: 1, failed: [] });
    if (!good) wrong++;
    console.log(good ? 'ok  ' : 'FAIL', mode, '|', name, good ? '' : JSON.stringify(result));
  }
  browser.dispose();
  window.destroy();
  await service.close();
  db.close();
}

async function main() {
  const modules = { ...await import('../server/jobs/db.mjs'), ...await import('../server/jobs/repository.mjs'), ...await import('../server/protection.mjs') };
  await app.whenReady();
  const network = session.fromPartition('persist:dayjob-browser');
  for (const protocol of ['http', 'https']) network.protocol.handle(protocol, request => {
    if (request.url === `${origin}/submitted` && request.method === 'POST') posts++;
    return new Response(request.method === 'POST' ? '' : pages.get(request.url) || '<p>Another site</p>', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  });
  for (const mode of ['basic', 'smart']) await run(mode, modules);
  assert.equal(wrong, 0, `${wrong} pages were not filled in and sent`);
}
app.on('window-all-closed', () => {});
main().then(() => app.exit(0), error => { console.error('FAILURE', current, error.message); app.exit(1); });
