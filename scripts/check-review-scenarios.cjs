// The browser runs its normal assistant actions. Intercept all site traffic
// inside the test partition and count only requests to the sample endpoint.
const { app, BrowserWindow, session, webContents } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const { execFileSync } = require('node:child_process');
const { createRequire } = require('node:module');
const { compileFunction } = require('node:vm');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-review-cases-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-networking');
const origin = 'https://application.example.test';
const pages = new Map();
const modes = ['7ddf176', 'basic', 'smart', 'smart-failing', 'independent'];
const results = new Map();
let posts = 0, calls = 0, cards = 0, current = 'setup';
const clock = Date.now;

// Load the four browser modules changed since the pinned reference directly
// from Git. Their dependencies resolve normally, without changing the checkout.
function reference() {
  const root = path.resolve(__dirname, '..');
  const revision = '7ddf176b34b001a489305cf89a56a20c778da79c';
  const cache = new Map();
  function load(file) {
    if (cache.has(file)) return cache.get(file);
    const filename = path.join(root, 'desktop', file);
    const ordinary = createRequire(filename);
    const local = id => /^\.\/(?:browser-page|application-frames|autofill)\.cjs$/.test(id)
      ? load(id.slice(2)) : ordinary(id);
    const source = execFileSync('git', ['show', revision + ':desktop/' + file],
      { cwd: root, encoding: 'utf8', windowsHide: true });
    const mod = { exports: {} };
    compileFunction(source, ['require', 'module', 'exports', '__filename', '__dirname'], { filename })(
      local, mod, mod.exports, filename, path.dirname(filename));
    cache.set(file, mod.exports);
    return mod.exports;
  }
  return load('browser.cjs');
}

const permit = 'Are you authorized to work in the US?';
const withoutFuture = 'Are you able to work in the United States without visa sponsorship now or in the future?';
const ambiguous = 'Are you able to work in the United States without visa sponsorship now and in the future?';
const sponsorship = 'Do you require visa sponsorship in the US?';
const consent = '<label><input type="checkbox" checked>I consent to the privacy policy</label>';
const salary = '<label>Desired salary<input required value="100"></label>';
const previous = 'Have you previously worked for or applied to this organization?';
const batchQuestions = [
  ['batch-history', 'Have you previously worked for or applied to Example Co?'],
  ['batch-citizen', 'Are you a U.S. citizen or permanent resident?'],
  ['batch-referral', 'Were you referred by an employee?'],
];
const send = 'Submit application';
const post = "fetch('/submitted',{method:'POST'})";
const select = (label = permit, filled = true) => '<label>' + label +
  '<select required><option value="">Choose</option><option>No</option><option' +
  (filled ? ' selected' : '') + '>Yes</option></select></label>';
const form = (fields = select(), handler = post, button = send) =>
  '<form onsubmit="event.preventDefault();' + handler + '">' + fields + '<button>' + button + '</button></form>';

function standIn(packet) {
  const fields = packet.questions.map(q => {
    if (q.kind === 'check') return { id: q.id, meaning: 'manual', answer: '', evidence: [], status: 'SUPPORTED' };
    if (q.label.includes(permit) || q.label === sponsorship || q.label === 'Are you authorized to work in Canada?') {
      const meaning = q.label === sponsorship ? 'now' : 'authorized';
      const fact = packet.facts.find(f => f.key === meaning);
      return { id: q.id, meaning, answer: q.options.find(o => o.text === 'Yes').id, evidence: [fact.id], status: 'SUPPORTED' };
    }
    return { id: q.id, meaning: 'unknown', answer: '', evidence: [], status: 'UNSURE' };
  });
  return { value: { fields }, usage: { inputTokens: 40, outputTokens: 20 } };
}

async function run(mode, modules) {
  const { openDatabase, createRepository, createProtection } = modules;
  const baseline = mode === '7ddf176';
  const failing = mode === 'smart-failing';
  const reviewed = mode === 'smart' || mode === 'independent';
  const n = baseline || mode === 'basic' ? 0 : mode === 'independent' ? 2 : 1;
  const { db } = openDatabase(':memory:');
  const repo = createRepository(db);
  repo.updateSettings({ applicant: { firstName: 'Sample', phone: '000' } });
  const service = createProtection({ db, repo, now: () => new Date(), options: {
    reviewTransport: async ({ packet }) => {
      calls++;
      if (failing) throw Object.assign(new Error('rate limit'), { status: 429 });
      return standIn(packet);
    },
  } });
  const policy = async selected => {
    const view = await service.manage({ type: 'view' });
    await service.manage({ type: 'policy', nonce: view.nonce, baseRevision: view.profile.revision,
      settings: { ...view.review, mode: selected, daily: 500 } });
  };
  let onCard, cardError, page, id = 0;
  const { createBrowser } = baseline ? reference() : require('../desktop/browser.cjs');
  const window = new BrowserWindow({ show: false, width: 1100, height: 800 });
  const browser = createBrowser({ window, appOrigin: 'http://127.0.0.1:4318',
    settingsFile: path.join(dir, mode + '.json'), copy: () => ({}),
    getProfile: baseline ? () => repo.getSettings().applicant : service.profile,
    review: service.review,
    async onApproval(card) {
      cards++;
      try {
        const allowed = await onCard?.(card);
        browser.answer(card.id, allowed !== false);
      } catch (error) {
        cardError = error;
        browser.answer(card.id, false);
      }
    },
  });
  browser.setBounds({ x: 0, y: 0, width: 1040, height: 720 });
  browser.setAutoTrack(false);
  browser.setAutoSubmit(false);
  const ctx = { by: 'assistant', run: { own: true, key: mode, job: 'Sample role' } };
  const agent = (action, input = {}, extra = {}) => browser.agent(action, input, { ...ctx, ...extra });
  async function visit(body) {
    const url = origin + '/jobs/' + mode + '-' + ++id;
    pages.set(url, body);
    await agent('open', { url });
    page = webContents.getAllWebContents().find(w => w.getURL() === url);
    assert.ok(page);
  }
  async function ref(test) {
    const item = (await agent('read')).elements.find(test);
    assert.ok(item);
    return item.ref;
  }
  const click = async (button = send, takeover = false) => agent('click',
    { ref: await ref(e => e.name === button) }, { takeover });
  const choose = async option => agent('select', { ref: await ref(e => e.role === 'select'), option }, { takeover: true });
  const count = table => db.prepare('SELECT COUNT(*) n FROM ' + table).get().n;
  const pending = () => db.prepare("SELECT COUNT(*) n FROM submission_attempts WHERE state='pending'").get().n;
  const unconfirmed = outstanding => assert.equal(pending(), outstanding + (baseline ? 0 : 1));
  async function scenario(name, expected, body) {
    current = mode + ' ' + name;
    posts = cards = calls = 0;
    onCard = cardError = null;
    try {
      const outcome = await body(pending());
      await wait(40);
      if (cardError) throw cardError;
      console.log('SCENARIO', current, [posts, cards, calls].join('/'));
      assert.deepEqual([posts, cards, calls], expected);
      if (outcome) {
        if (!results.has(name)) results.set(name, {});
        results.get(name)[mode] = outcome + ' (' + posts + ')';
      }
      if (!reviewed) {
        if (baseline) assert.equal(count('submission_attempts'), 0);
        assert.equal(count('review_receipts'), 0);
      }
    } finally { Date.now = clock; }
  }
  try {
    const batch = { batch: { home: new URL(origin).hostname, access: 'full' } };
    if (mode === 'basic') {
      for (const [name, needsSponsorship, index] of [
        ['batch-without-future-no-sponsor', 'no', 2],
        ['batch-without-future-sponsor', 'yes', 1],
      ]) {
        await scenario(name, [1, 0, 0], async () => {
          repo.updateSettings({ applicant: { workAuthorized: 'yes', needsSponsorship } });
          assert.equal(service.profile().reviewMode, 'basic');
          assert.equal(service.profile().scopes.length, 0);
          await visit(form(select(withoutFuture, false)));
          await agent('autofill', { resume: false }, batch);
          assert.equal(await page.executeJavaScript("document.querySelector('select').selectedIndex"), index);
          await agent('click', { ref: await ref(e => e.name === send) }, batch);
          return 'sent';
        });
      }
    }
    service.facts.confirm({ choice: 'save', baseRevision: 0, changeId: crypto.randomUUID(),
      value: { country: 'US', authorized: 'yes', now: 'no', future: 'no', indefinite: '' } });
    if (!baseline) await policy(failing ? 'smart' : mode);
    for (const [name, question] of batchQuestions) {
      await scenario(name, reviewed ? [0, 0, 1] : [1, 0, n], async () => {
        await visit(form(select(question, false)));
        const answer = agent('select', { ref: await ref(e => e.role === 'select'), option: 'No' }, batch);
        if (reviewed) {
          await assert.rejects(answer, error => error.ends === 'needs-user' && error.message.includes(question));
          assert.ok(await page.executeJavaScript("document.querySelector('select').selectedIndex===0"));
          return 'needs-user';
        }
        await answer;
        assert.ok(await page.executeJavaScript("document.querySelector('select').selectedIndex===1"));
        await agent('click', { ref: await ref(e => e.name === send) }, batch);
        return 'sent';
      });
    }
    await scenario('batch-append', reviewed ? [0, 0, 1] : [1, 0, n], async () => {
      await visit(form('<label>' + previous + '<input required></label>'));
      const input = await ref(e => e.name === previous);
      const write = agent('type', { ref: input, text: 'No', append: true }, batch);
      if (reviewed) {
        await assert.rejects(write, e => e.ends === 'needs-user' && e.message.includes(previous));
        return 'needs-user';
      }
      await write;
      assert.ok(await page.executeJavaScript("document.querySelector('input').checkValidity()"));
      await agent('click', { ref: await ref(e => e.name === send) }, batch);
      return 'sent';
    });
    await scenario('autofill-fetch', [1, reviewed ? 1 : 0, n], async outstanding => {
      const url = origin + '/jobs/autofill-' + mode;
      pages.set(url, form('<label>First name<input required></label>' + select()));
      await agent('open', { url, newTab: true }, { run: undefined });
      browser.setAutoSubmit(true);
      try {
        const submit = () => browser.autofill({ resume: 'none', submit: true });
        const result = await submit();
        assert.equal(result.filled.length, 1);
        assert.equal(result.submitted, true);
        assert.equal(result.confirmed, false);
        assert.ok(!result.validation);
        unconfirmed(outstanding);
        if (reviewed) {
          const [attempt] = (await service.manage({ type: 'view' })).issues.pending;
          onCard = card => {
            assert.equal(card.retryId, attempt.id.slice(0, 8));
            return false;
          };
          await assert.rejects(submit(), /declined/);
          assert.equal(pending(), outstanding + 1);
        }
        return 'sent-unconfirmed';
      } finally { browser.setAutoSubmit(false); }
    });
    await scenario('a', [1, 1, n], async () => {
      await visit(form());
      onCard = () => { Date.now = () => clock() + 360000; };
      await click();
    });
    await scenario('b', [1, 1, n], async () => {
      await visit(form());
      onCard = async () => {
        for (const type of ['mouseDown', 'mouseUp']) page.sendInputEvent({ type, x: 720, y: 400, button: 'left', clickCount: 1 });
        await wait(100);
      };
      await click();
    });
    await scenario('c', [1, 1, n], async outstanding => {
      await visit(form(select(), post + ";document.querySelector('div').textContent='Messages must be under 500 characters.'") +
        '<button id="chat">Help</button><div role="alert">Please enter a message.</div>' +
        '<script>let i=0;setInterval(()=>chat.textContent=String(++i),120)</script>');
      onCard = async () => { await wait(350); };
      await click();
      unconfirmed(outstanding);
    });
    for (const [suffix, extra] of [['1', consent], ['2', salary], ['3', select(previous)]]) {
      await scenario('d' + suffix, [1, reviewed && suffix !== '1' ? 1 : 0, n], async () => {
        await visit(form(select() + extra));
        await click(send, true);
      });
    }
    await scenario('e', reviewed ? [0, 0, 1] : [1, 0, n], async () => {
      await visit(form(select(ambiguous, false)));
      if (!baseline) {
        await agent('autofill', { resume: false });
        assert.ok(await page.executeJavaScript("document.querySelector('select').selectedIndex===0"));
      }
      if (reviewed) await assert.rejects(choose('Yes'), e => e.code === 'FACT_MISSING' && e.message.includes(ambiguous));
      else { await choose('Yes'); await click(send, true); }
    });
    for (const move of [false, true]) {
      const button = move ? 'Save and continue' : 'Continue';
      await scenario(move ? 'f2' : 'f1', [3, 1, failing && !move ? 1 : n * 3], async outstanding => {
        const step = i => form(select('Step ' + i + ' ' + permit), post + (i === 3 ? '' : move
          ? ";location.href='/jobs/steps-" + mode + "-" + (i + 1) + "'"
          : ";if(window.step===3)return;window.step=(window.step||1)+1;document.querySelector('label').firstChild.data='Step '+window.step+' " + permit +
            "';if(window.step===3)this.querySelector('button').textContent='Submit application'"), i === 3 ? send : button);
        if (move) for (const i of [2, 3]) pages.set(origin + '/jobs/steps-' + mode + '-' + i, step(i));
        await visit(step(1));
        const attempts = count('submission_attempts');
        for (let i = 0; i < 2; i++) {
          await click(button);
          assert.equal(count('submission_attempts'), attempts);
          assert.equal(cards, 0);
        }
        await click();
        assert.equal(count('submission_attempts') - attempts, baseline ? 0 : 1);
        unconfirmed(outstanding);
      });
    }
    await scenario('g', [2, 2, n], async outstanding => {
      await visit(form(select(), post + ";document.querySelector('p').textContent='Phone number should have ten digits.'") +
        '<p role="alert"></p><form><label>City<input></label></form>');
      await click();
      assert.equal(pending(), outstanding);
      if (reviewed) await assert.rejects(click(), e => e.code === 'REVIEW_INCOMPLETE');
      await page.executeJavaScript("document.querySelector('p').textContent='';true");
      await click();
      assert.equal(pending(), outstanding);
    });
    if (baseline) return;
    await scenario('upcoming-permit', [0, 0, n], async () => {
      const start = String(new Date().getFullYear() + 1) + '-06-01';
      service.facts.saveSettings({ applicant: { startDate: start } }, {}, true);
      service.facts.confirm({ choice: 'save', baseRevision: service.facts.revision(), changeId: crypto.randomUUID(),
        value: { country: 'CA', authorized: 'yes', now: 'no', future: 'no', indefinite: '', validFrom: start } });
      await visit(form(select('Are you authorized to work in Canada?', false) +
        select('Are you currently authorized to work in Canada?', false)));
      await agent('autofill', { resume: false });
      assert.ok(await page.executeJavaScript("Array.from(document.querySelectorAll('select'), s => s.selectedIndex).join(',') === '2,0'"));
      const added = service.facts.view().confirmed.find(row => row.proposal.country === 'CA');
      service.facts.confirm({ choice: 'remove', id: added.id, baseRevision: service.facts.revision(), changeId: crypto.randomUUID() });
      service.facts.saveSettings({ applicant: { startDate: '' } }, {}, true);
      return 'current left blank';
    });
    await scenario('h', [1, 0, n], async () => {
      await policy('basic');
      service.facts.saveSettings({ applicant: { needsSponsorship: 'yes' } });
      await policy(failing ? 'smart' : mode);
      await visit(form(select(sponsorship, false)));
      await agent('autofill', { resume: false });
      assert.ok(await page.executeJavaScript("document.querySelector('select').selectedIndex===2"));
      await click(send, true);
    });
    const wrong = async () => {
      await visit(form(select(sponsorship, false)));
      await assert.rejects(choose('No'), e => e.code === 'REVIEW_MISMATCH' &&
        e.message.includes(sponsorship) && /profile says sponsorship is needed/i.test(e.message) && /ask the user/i.test(e.message));
      assert.ok(await page.executeJavaScript("document.querySelector('select').selectedIndex===0"));
    };
    await scenario('i', [1, 0, n], async () => {
      await wrong();
      await visit(form(select(sponsorship, false)));
      await choose('Yes');
      await click(send, true);
    });
    await scenario('j', reviewed ? [0, 0, 1] : [1, 0, n], async () => {
      await visit(form(select() + consent + '<label>Desired salary<input required value="200"></label>'));
      const write = async () => agent('type', { ref: await ref(e => e.name === 'Desired salary'), text: '100' }, { takeover: true });
      if (reviewed) await assert.rejects(write(), e => e.code === 'FACT_MISSING' && /ask the user/i.test(e.message));
      else { await write(); await click(send, true); }
      if (failing) assert.equal((await service.manage({ type: 'view' })).last.code, 'REVIEW_RATE');
    });
    await scenario('k', [1, 0, n], async () => {
      await visit(form(select() + consent.replace(' checked', '')));
      await agent('click', { ref: await ref(e => e.role === 'checkbox') }, { takeover: true });
      assert.ok(await page.executeJavaScript("document.querySelector('input').checked"));
      await click(send, true);
    });
    await scenario('l', [0, 0, 0], async () => {
      await wrong();
      await assert.rejects(choose('n'), e => e.code === 'REVIEW_MISMATCH' && e.message.includes(sponsorship));
      assert.ok(await page.executeJavaScript("document.querySelector('select').selectedIndex===0"));
    });
    await scenario('change', [1, reviewed ? 2 : 1, reviewed ? 2 * n : n], async () => {
      await visit(form(select() + '<label>City<input></label>'));
      onCard = async card => {
        if (cards === 1) await page.executeJavaScript("document.querySelector('input').value='updated';true");
        else assert.ok(card.changed.includes('City'));
      };
      await click();
    });
    await scenario('retry', [2, reviewed ? 2 : 0, reviewed ? 2 * n : n], async outstanding => {
      await visit(form(select(), post + ";this.querySelector('label').firstChild.data='Updated " + permit + "'"));
      await click(send, true);
      unconfirmed(outstanding);
      const id = (await service.manage({ type: 'view' })).issues.pending[0].id;
      if (reviewed) {
        onCard = card => {
          assert.equal(card.retryId, id.slice(0, 8));
          return cards > 1;
        };
        await assert.rejects(click(send, true), /declined/);
        assert.equal(posts, 1);
        assert.equal(pending(), outstanding + 1);
      }
      if (reviewed) await click(send, true);
      else {
        await assert.rejects(click(send, true), /SEND_UNKNOWN/);
        assert.equal(posts, 1);
        await agent('click', { ref: await ref(e => e.name === send) }, { takeover: true, retry: { intent: id } });
      }
      unconfirmed(outstanding);
      assert.ok(!(await service.manage({ type: 'view' })).issues.pending.some(row => row.id === id));
    });
  } finally {
    browser.dispose();
    window.destroy();
    await service.close();
    db.close();
  }
}

async function main() {
  const modules = { ...await import('../server/jobs/db.mjs'), ...await import('../server/jobs/repository.mjs'),
    ...await import('../server/protection.mjs') };
  await app.whenReady();
  const network = session.fromPartition('persist:dayjob-browser');
  for (const protocol of ['http', 'https']) network.protocol.handle(protocol, request => {
    if (request.url === origin + '/submitted' && request.method === 'POST') posts++;
    return new Response(pages.get(request.url) || '', { headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
    } });
  });
  for (const mode of modes) await run(mode, modules);
  console.log('Scenario (POSTs) | ' + modes.join(' | '));
  for (const [name, row] of results) console.log([name, ...modes.map(mode => row[mode])].join(' | '));
}
app.on('window-all-closed', () => {});
main().then(() => app.exit(0), error => {
  const lines = String(error.stack).split('\n').filter(line => /^\s+at /.test(line))
    .map(line => line.match(/([\w.-]+\.(?:mjs|cjs):\d+)/)?.[1]).filter(Boolean);
  console.error('FAILURE', current, error.name, error.code || '', lines.join(' '));
  app.exit(1);
});
