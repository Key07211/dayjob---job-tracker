// Real page inputs and browser tools, with a private partition answering every request.
// Count the final POST separately from the calls that record an application.
const { app, BrowserWindow, session, webContents } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: wait } = require('node:timers/promises');
const { createBrowser } = require('../desktop/browser.cjs');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-sent-proof-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-networking');
const origin = 'https://juniper-kite.example.test';
const notice = "Receive updates from companies you've applied to.";
const complete = 'Your application is complete. Please review and click Submit to send.';
const thanks = 'Thank you for applying to Juniper Kite.';
const receipt = 'We have received your application.';
const fields = '<label>Name<input value="Sam" name="name"></label><label>Email<input type="email" value="sam@example.test"></label>'
  + '<label>Phone<input type="tel" value="5550100"></label>';
const cases = {
  'Receipt with conditional follow-up': { answer: "We've received your application and will be in touch if there's a match." },
  'Receipt with abbreviated employer': { answer: 'Your application to Example, Inc. has been submitted.' },
  'Thanks for submitting': { answer: 'Thank you for submitting your application to Example Co.' },
  'Chinese receipt with follow-up': { answer: '申请已提交，我们将尽快与您联系。' },
  'Next to an old receipt on a known job': { history: 'known' },
  'Next to an old receipt in an application run': { history: 'run' },
  'Save on a form is not a send': { history: 'save', final: 'Save' },
  'Back while awaiting thanks': { aside: 'Back', answer: thanks },
  'Submit-type Save while awaiting a receipt': { aside: 'Save', answer: receipt + '<form><button>Submit</button></form>' },
  'Next submit, notice, same URL': { review: notice },
  'No Next press': { review: notice, skip: true },
  'Next type button': { review: notice, plain: true },
  'Next submit, neutral wording': { review: 'Receive updates from companies.' },
  'Notice remains, button gone': { review: notice, plain: true, pending: notice },
  'Complete then click Submit': { review: complete },
  'Next submit, new URL': { review: notice, move: true },
  'Thanks for interest': { review: 'Thank you for your interest.' },
  'Answer held three seconds': { review: notice, plain: true, pending: notice, delay: 3000 },
  'Error response': { review: notice, plain: true, pending: notice, error: true },
  'Three steps': { review: complete, middle: true },
  'Receipt at new URL': { redirect: true },
  'Dialog over job': { dialog: true },
  'Thanks alone': { answer: thanks },
  'Voluntary survey': { answer: receipt + '<form><textarea></textarea><button>Submit</button></form>' },
  'Last button Continue': { final: 'Continue' },
  'Shadow receipt': { shadow: true },
  'Chinese receipt': { final: '提交申请', answer: '您的申请已成功提交！' },
  'Embedded application': { frame: true },
  'Weak receipt, unrelated controls': { answer: thanks + '<button>Submit feedback</button><button>Submit another</button>'
    + '<form role="search"><input type="search"><button>Submit</button></form>'
    + '<form aria-label="Newsletter"><input type="email"><button>Submit</button></form><ul><li><button>Apply</button></li></ul>' },
  'Weak receipt, busy Submit': { pending: thanks + '<button disabled aria-busy="true">Submit</button>' },
  'Weak receipt, form remains': { pending: thanks + fields },
  'Weak words before send': { review: complete, pending: complete },
  'Strong words before send': { before: receipt, pending: receipt, error: true },
  'Conditional and hidden text': { pending: 'Once your application has been submitted, we will email you.'
    + '<p hidden>Application submitted</p><label>Application sent</label><span role="checkbox">Application received</span>' },
  'Continue, weak text only': { final: 'Continue', pending: thanks },
  'Review, strong text and step left': { next: 'Review', review: 'Application submitted.', error: true },
};

const pages = new Map();
let active;
function fixture(url, c) {
  const step = c.next || 'Next', final = c.final || 'Submit application';
  const button = (label, plain = false) => `<button id="press" type="${plain ? 'button' : 'submit'}">${label}</button>`;
  const pending = c.aside === 'Save' ? `<form>${fields}${button('Save')}</form>`
    : c.aside ? button(c.aside, true) : c.pending || 'Sending…';
  const review = `<form>${c.review || ''}${button(final)}</form>`;
  const form = `<form>${c.before || ''}${c.dialog ? '' : fields}${c.review ? button(step, c.plain) : button(final)}</form>`;
  const body = c.history && c.history !== 'save' ? button('Next', true)
    : c.dialog ? `<h1>Juniper Kite analyst</h1><dialog open>${form}</dialog>` : form;
  const html = (initial, stage) => `<!doctype html><meta charset="UTF-8"><title>Juniper Kite</title>
    <main id="box" data-stage="${stage}">${initial}</main>
    <script>
    const c = ${JSON.stringify(c)}, box = document.querySelector('main');
    function show(stage, html) { box.innerHTML = html; box.dataset.stage = stage; }
    function review() { if (c.move) location.href = '/review'; else show('review', ${JSON.stringify(review)}); }
    async function press() {
      if (c.history) return show('history', '<h1>Juniper Kite analyst</h1><p>Application submitted 3 months ago</p>');
      if (c.aside && box.dataset.stage === 'pending') return show('aside', 'Waiting…');
      if (box.dataset.stage === 'start' && c.middle) return show('middle', '<form>Check details<button id="press">Save and continue</button></form>');
      if (box.dataset.stage === 'middle' || (box.dataset.stage === 'start' && c.review)) return review();
      show('pending', ${JSON.stringify(pending)});
      const response = await fetch('/send', { method: 'POST' });
      if (!response.ok) return show('error', '<p role="alert">Unable to send.</p>');
      if (c.redirect) { location.href = '/receipt'; return; }
      const text = c.answer || ${JSON.stringify(receipt)};
      if (c.shadow) { show('answer', '<div></div>'); box.firstChild.attachShadow({ mode: 'open' }).innerHTML = text; }
      else show('answer', c.dialog ? '<h1>Juniper Kite analyst</h1><dialog open>' + text + '</dialog>' : text);
    }
    document.addEventListener('click', e => {
      if (e.target.id !== 'press') return;
      if (!e.isTrusted) { e.preventDefault(); throw Error('untrusted input'); }
      if (e.target.type === 'button') press();
    });
    document.addEventListener('submit', e => { e.preventDefault(); press(); });
    </script>`;
  pages.set(url, c.frame ? '<iframe src="/embed" width="900" height="450"></iframe>' : html(body, 'start'));
  pages.set(origin + '/embed', html(body, 'start'));
  pages.set(origin + '/review', html(review, 'review'));
  pages.set(origin + '/receipt', html(receipt, 'answer'));
}

// Keep the real watcher and its before/after logic. Shorten just the background poll
// so that even a brief review or pending state gets several observations.
function watching(options) {
  const interval = global.setInterval;
  global.setInterval = (fn, ms, ...args) => interval(fn, ms === 2500 ? 100 : ms, ...args);
  try { return createBrowser(options); } finally { global.setInterval = interval; }
}

async function run(browser, who, url, c) {
  fixture(url, c);
  const context = { by: 'assistant', takeover: true };
  if (c.history === 'run') context.run = { key: 'kite-run', postingId: 'kite' };
  const agent = (action, input = {}) => browser.agent(action, input, context);
  await agent('open', { url, newTab: true });
  const page = webContents.getAllWebContents().find(w => w.getURL() === url);
  const read = code => (c.frame ? page.mainFrame.frames[0] : page).executeJavaScript(code);
  async function observe(stage, expectedPosts, expectedCalls = 0) {
    const until = Date.now() + 6000;
    while (await read("document.querySelector('main')?.dataset.stage").catch(() => '') !== stage) {
      assert.ok(Date.now() < until, `did not reach ${stage}`);
      await wait(30);
    }
    await wait(320);
    active.counts[stage] = active.calls.length;
    if (active.posts !== expectedPosts || active.calls.length !== expectedCalls) active.failed.push(stage);
  }
  async function press(name) {
    if (who === 'assistant') {
      const element = (await agent('read')).elements.find(item => item.name === name);
      assert.ok(element, 'missing ' + name);
      return agent('click', { ref: element.ref });
    }
    const point = await read(`(() => {
      const r = document.getElementById('press').getBoundingClientRect(), f = window.frameElement;
      const a = f?.getBoundingClientRect();
      return { x: Math.round(r.x + r.width/2 + (f ? a.x + f.clientLeft : 0)), y: Math.round(r.y + r.height/2 + (f ? a.y + f.clientTop : 0)) };
    })()`);
    const zoom = page.getZoomFactor();
    const x = Math.round(point.x * zoom), y = Math.round(point.y * zoom);
    page.sendInputEvent({ type: 'mouseMove', x, y });
    for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
  }
  await observe('start', 0);
  if (c.history) {
    await press(c.final || 'Next');
    await observe('history', 0);
    return;
  }
  if (c.review) {
    if (c.skip) await read('review()');
    else await press(c.next || 'Next');
    if (c.middle) {
      await observe('middle', 0);
      await press('Save and continue');
    }
    await observe('review', 0);
  }
  const result = press(c.final || 'Submit application');
  if (c.pending || c.aside) await Promise.all([result, observe('pending', 1)]);
  else await result;
  if (c.aside) {
    await press(c.aside);
    await observe('aside', 1);
    active.answer.resolve();
  }
  await observe(c.error ? 'error' : 'answer', 1, c.error ? 0 : 1);
  await wait(220);
  assert.equal(active.posts, 1, 'duplicate or missing send');
  assert.equal(active.calls.length, c.error ? 0 : 1, 'wrong final count');
}

async function main() {
  await app.whenReady();
  const network = session.fromPartition('persist:dayjob-browser');
  for (const protocol of ['http', 'https']) network.protocol.handle(protocol, async req => {
    if (req.url === origin + '/send' && req.method === 'POST') {
      active.posts++;
      const { pending, delay, error } = active.c;
      if (active.c.aside) await active.answer.promise;
      if (pending) {
        await wait(delay || 1200);
        active.counts.pending = active.calls.length;
        if (active.calls.length && !active.failed.includes('pending')) active.failed.push('pending');
      }
      return new Response('', { status: error ? 422 : 200 });
    }
    return new Response(pages.get(req.url) || '', { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } });
  });
  const window = new BrowserWindow({ show: false, width: 1100, height: 800 });
  const browser = watching({ window, appOrigin: 'http://127.0.0.1:4318', settingsFile: path.join(dir, 'browser.json'),
    // Let the assistant finish its first turn while the fixture holds the
    // response. Release it only once the second press has been observed.
    sendingMs: 4000, copy: () => ({}), onApproval: card => browser.answer(card.id, true),
    track: {
      posting: () => active.c.dialog || active.c.history === 'known' ? { id: 'kite' } : null,
      applied(input) {
        active.calls.push(input.by);
        return { status: 'recorded', application: { id: 'one', company: 'Juniper Kite', title: 'Analyst' } };
      },
    },
  });
  browser.setBounds({ x: 0, y: 0, width: 1040, height: 720 });
  browser.setAutoTrack(true);
  let failed = 0, total = 0;
  for (const [name, c] of Object.entries(cases)) for (const who of ['hand', 'assistant']) {
    active = { c, answer: Promise.withResolvers(), posts: 0, calls: [], counts: {}, failed: [] };
    try { await run(browser, who, origin + '/jobs/' + ++total, c); }
    catch (error) { active.failed.push(error.message); }
    finally { active.answer.resolve(); }
    if (active.failed.length) failed++;
    console.log(active.failed.length ? 'FAIL' : 'ok  ', who, '|', name, '|', JSON.stringify(active.counts), 'posts', active.posts, active.failed.join(', '));
    browser.command('closeAll');
  }
  browser.dispose();
  window.destroy();
  console.log(total, 'checks,', failed, 'failed');
  assert.equal(failed, 0);
}
app.on('window-all-closed', () => {});
main().then(() => app.exit(0), error => { console.error(error.stack); app.exit(1); });
