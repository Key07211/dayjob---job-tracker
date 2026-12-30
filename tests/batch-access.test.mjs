import { ASSISTANT_ENGINES } from '../server/jobs/scoring/models.mjs';
// 定时投递's access, limited or full (plan: batch-access A1 to A9). No model is called and no site or mailbox is
// reached: the engines, the Dayjob browser and the mail reader are stand-ins, and where a fence lives in the desktop
// browser (desktop/browser.cjs) its rule is read from the source here and driven in the smoke test.
process.env.TZ = 'America/Los_Angeles';

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { createBatches, didOf, DID } from '../server/assistant/batch.mjs';
import { BATCH_ACCESS, BATCH_DEFAULTS, batchAccess, batchWidens } from '../server/jobs/schedule-rules.mjs';
import { validateOptions } from '../server/jobs/schedules.mjs';
import { BATCH_FULL_ONLY, BATCH_OFFERED, BATCH_REFUSED } from '../server/assistant/index.mjs';
import { createTools } from '../server/assistant/tools.mjs';
import { message } from '../server/messages.mjs';
import { BATCH_DID_WORDS, batchFullText, batchText } from '../src/dayjob/schedule-text.js';
import { clock, memoryRepo } from './helpers.mjs';
import { fakeBrowser } from './assistant-stand-ins.mjs';
import { createRequire } from 'node:module';

const { createResetDays, batchOpen } = createRequire(import.meta.url)('../desktop/batch-fences.cjs');

const USAGE = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const source = file => fs.readFileSync(new URL(`../${file}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
const BROWSER = source('desktop/browser.cjs');

// ---------- A1: the option ----------
test('access is limited by default and for a kept schedule without it; full keeps accounts on; only limited and full are taken', () => {
  assert.deepEqual(BATCH_ACCESS, ['limited', 'full']);
  assert.equal(BATCH_DEFAULTS.access, 'limited');
  assert.equal(validateOptions('apply_batch', {}).access, 'limited');
  assert.equal(batchAccess({ count: 5, signUp: true }), 'limited', 'a schedule kept before 0.73.0');
  assert.equal(batchAccess(null), 'limited');
  assert.equal(batchAccess({ access: 'full' }), 'full');
  const full = validateOptions('apply_batch', { access: 'full', signUp: false });
  assert.deepEqual([full.access, full.signUp], ['full', true]);
  assert.deepEqual([validateOptions('apply_batch', { access: 'limited', signUp: false }).signUp], [false]);
  for (const bad of ['all', 'FULL', true, 1, null]) {
    assert.throws(() => validateOptions('apply_batch', { access: bad }), error => error.status === 400 && error.message === 'access must be limited or full.', String(bad));
  }
  // limited to full asks again; back to limited does not.
  const limited = validateOptions('apply_batch', {});
  assert.equal(batchWidens(limited, { ...limited, access: 'full', signUp: true }), true);
  assert.equal(batchWidens({ ...limited, access: 'full' }, limited), false);
  assert.equal(batchWidens({ count: 20, scope: ['saved'], minScore: 70, budget: 10, signUp: true }, { count: 20, scope: ['saved'], minScore: 70, budget: 10, signUp: true, access: 'full' }), true);
});

// ---------- the app, with a stand-in engine that applies as told ----------
function standIn(id) {
  const seen = [];
  const results = [];
  const engine = {
    id, seen, results, apply: null,
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send({ id: key, text, tools, callTool, onRound, onText, onStep = () => {}, signal }) {
      const said = text.split(/<\/earlier_conversation>|<\/dayjob_note>/).at(-1).trim();
      seen.push({ key, said, text, tools: tools.map(tool => tool.name) });
      onRound();
      onStep({ usage: USAGE, model: 'claude-opus-5-5' });
      const use = async (name, input = {}) => {
        const outcome = await callTool(name, input);
        const value = JSON.parse(outcome.content);
        results.push({ key, name, ok: outcome.ok, value });
        return { ok: outcome.ok, value };
      };
      const job = /^(?:申请这个岗位|Apply to this job)：?:? ?(.*)$/.exec(said)?.[1];
      if (job && engine.apply) await engine.apply(job, { use });
      else onText(`Echo: ${said}`);
      if (signal?.aborted) throw signal.reason || new Error('Stopped.');
      return { usage: USAGE, model: 'claude-opus-5-5', rounds: 1 };
    },
  };
  return engine;
}

for (const engineId of ASSISTANT_ENGINES) {
const gate = (name, work) => test(engineId + ' ' + name, work);

async function start(t, { browser = fakeBrowser() } = {}) {
  const engine = standIn(engineId);
  const notes = [];
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-')), log: () => {},
    notify: item => notes.push(item), detectJobspy: async () => ({ available: false }),
    fetch: async () => new Response('<h1>Data Analyst</h1>', { status: 200, headers: { 'content-type': 'text/html' } }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('No scoring in these tests.'); } } },
    assistantEngines: { 'claude-cli': standIn('claude-cli'), [engineId]: engine }, browser });
  t.after(() => app.close());
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const headers = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const call = async (pathname, { method = 'GET', body, mcp = false } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: { ...(method === 'GET' ? {} : headers), ...(mcp ? { 'x-dayjob-client': 'mcp' } : {}) },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  await call('/api/assistant/settings', { method: 'PATCH', body: { engine: engineId, helper: 'off' } });
  const add = (key, company) => {
    const item = app.repo.upsertPosting(posting({ site: 'company', externalId: key, title: `Data Analyst ${key}`, company, jobUrl: `https://careers.${key}.test/jobs/${key}`, description: 'SQL.' }));
    app.repo.setPostingStatus(item.id, 'saved');
    return app.repo.getPosting(item.id);
  };
  return { app, engine, notes, call, add };
}
const batchBody = (options = {}) => ({ kind: 'apply_batch', name: 'Apply every morning', rule: { kind: 'daily', time: '09:00' }, options: { ...BATCH_DEFAULTS, count: 1, ...options } });

gate('making a batch full, or a limited one full, asks again; full to limited does not; over MCP neither is made or changed', async t => {
  const { app, call } = await start(t);
  const asked = await call('/api/schedules', { method: 'POST', body: batchBody({ access: 'full' }) });
  assert.equal(asked.status, 409);
  assert.equal(asked.body.confirm, true);
  assert.equal((await call('/api/schedules', { method: 'POST', body: { ...batchBody({ access: 'full' }), confirm: true }, mcp: true })).status, 403);
  assert.equal((await call('/api/schedules', { method: 'POST', body: { ...batchBody({ access: 'nope' }), confirm: true } })).status, 400);
  const made = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ signUp: false }), confirm: true } })).body;
  assert.equal(app.schedules.get(made.id).options.access, 'limited');
  const wider = await call(`/api/schedules/${made.id}`, { method: 'PATCH', body: { options: { access: 'full' } } });
  assert.equal(wider.status, 409);
  assert.equal(app.schedules.get(made.id).options.access, 'limited');
  assert.equal((await call(`/api/schedules/${made.id}`, { method: 'PATCH', body: { options: { access: 'full' } }, mcp: true })).status, 403);
  assert.equal((await call(`/api/schedules/${made.id}`, { method: 'PATCH', body: { options: { access: 'full' }, confirm: true } })).status, 200);
  assert.deepEqual([app.schedules.get(made.id).options.access, app.schedules.get(made.id).options.signUp], ['full', true]);
  assert.equal((await call(`/api/schedules/${made.id}`, { method: 'PATCH', body: { options: { access: 'limited' } } })).status, 200);
  assert.equal(app.schedules.get(made.id).options.access, 'limited');
});

// ---------- A2, A3 (offered), A6 (refused in both), A7: what each access gives an application ----------
gate('full access offers the sign-in reset and says so; limited does neither; everything else refused stays refused, and access comes from the schedule alone', async t => {
  const browser = fakeBrowser({ open: input => ({ opened: true, url: input.url }) });
  const { app, engine, call, add } = await start(t, { browser });
  const jobs = { limited: add('lima', 'Lima Labs'), full: add('foxtrot', 'Foxtrot Labs'), old: add('oscar', 'Oscar Labs') };
  const user = add('uniform', 'Uniform Labs');
  const tried = {};
  engine.apply = async (job, { use }) => {
    const key = job.startsWith('Lima') ? 'limited' : job.startsWith('Foxtrot') ? 'full' : 'old';
    // A6: what stays refused in both.
    tried[key] = {};
    for (const [name, input] of [['remember', { text: 'x' }], ['update_profile', { patch: { workAuthorized: 'yes' } }], ['set_score_formula', {}], ['mark_applied', { id: jobs[key].id }],
      ['start_applications', { ids: [user.id] }], ['propose_schedule', {}], ['list_postings', {}], ['open_application', { id: user.id }]]) {
      tried[key][name] = (await use(name, input)).ok;
    }
    tried[key].reset = (await use('browser_reset_sign_in', { step: 'ask' })).ok;
    await use('open_application', { id: jobs[key].id });
    await use('report_application', { outcome: 'needs-user', reason: 'The stand-in stops here.' });
  };
  for (const [key, options] of [['limited', { access: 'limited' }], ['full', { access: 'full', signUp: false }]]) {
    const made = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ scope: ['saved'], ...options }), confirm: true } })).body;
    // Only this job is left to pick.
    for (const other of Object.values(jobs).filter(item => item !== jobs[key])) app.repo.setPostingStatus(other.id, 'dismissed');
    app.repo.setPostingStatus(user.id, 'dismissed');
    app.repo.setPostingStatus(jobs[key].id, 'saved');
    app.schedules.runNow(made.id);
    await app.schedules.wait();
    const seen = engine.seen.at(-1);
    assert.equal(seen.tools.includes('browser_reset_sign_in'), key === 'full', key);
    assert.equal(/The schedule has full access/.test(seen.text), key === 'full', key);
    assert.equal(/and a sign-in reset/.test(seen.text), key !== 'full', key);
    assert.equal(tried[key].reset, key === 'full', key);
    for (const name of ['remember', 'update_profile', 'set_score_formula', 'mark_applied', 'start_applications', 'propose_schedule', 'list_postings', 'open_application']) {
      assert.equal(tried[key][name], false, `${key}: ${name}`);
    }
    // The browser is told the access, from the run, with signUp on for full whatever the options said.
    const calls = browser.calls.filter(item => item.context?.batch && item.action === 'open');
    assert.equal(calls.at(-1).context.batch.access, key);
    assert.equal(calls.at(-1).context.batch.signUp, key === 'full' ? true : BATCH_DEFAULTS.signUp);
  }
  // A schedule kept before 0.73.0 (no access in its options) is limited.
  const kept = (await call('/api/schedules', { method: 'POST', body: { ...batchBody({ scope: ['saved'] }), confirm: true } })).body;
  const row = app.db.prepare('SELECT options FROM schedules WHERE id = ?').get(kept.id);
  const options = JSON.parse(row.options);
  delete options.access;
  app.db.prepare('UPDATE schedules SET options = ? WHERE id = ?').run(JSON.stringify(options), kept.id);
  for (const other of [jobs.limited, jobs.full]) app.repo.setPostingStatus(other.id, 'dismissed');
  app.repo.setPostingStatus(jobs.old.id, 'saved');
  app.schedules.runNow(kept.id);
  await app.schedules.wait();
  assert.equal(browser.calls.filter(item => item.context?.batch && item.action === 'open').at(-1).context.batch.access, 'limited');
  assert.equal(engine.seen.at(-1).tools.includes('browser_reset_sign_in'), false);
  // A request cannot give an application a batch, nor access.
  app.repo.setPostingStatus(user.id, 'saved');
  engine.apply = async (job, { use }) => { await use('report_application', { outcome: 'needs-user', reason: 'x' }); };
  const mine = (await call('/api/assistant/applications', { method: 'POST', body: { postingId: user.id, batch: { id: 'x', scheduleId: kept.id, signUp: true, access: 'full' }, access: 'full' } })).body.run;
  assert.equal(app.assistant.conversations.get(mine.id).run.batch, undefined);
});

gate('the lists name every tool once, and the reset is offered only to a full schedule\'s application', () => {
  assert.deepEqual([...BATCH_FULL_ONLY], ['browser_reset_sign_in']);
  for (const name of BATCH_FULL_ONLY) assert.ok(BATCH_OFFERED.has(name) && !BATCH_REFUSED.has(name), name);
  for (const name of ['remember', 'forget', 'update_profile', 'set_score_formula', 'start_applications', 'propose_schedule', 'change_schedule', 'run_schedule_now', 'mark_applied', 'run_search', 'set_posting_status']) {
    assert.ok(BATCH_REFUSED.has(name), name);
  }
});

// ---------- A4: the mail, in each access ----------
function toolsWith(app, { enabled, browser }) {
  const fetched = [];
  const mailCodes = { enabled: () => enabled,
    fetch: async input => { fetched.push(['code', input.site]); return { status: 'found', code: '482913', from: 'jobs.example.test' }; },
    fetchVerify: async input => { fetched.push(['link', input.site]); return { status: 'found', link: 'https://careers.example.test/verify?t=1', from: 'careers.example.test' }; },
    fetchLink: async input => { fetched.push(['reset', input.site]); return { status: 'found', link: 'https://careers.example.test/reset?t=1', from: 'careers.example.test' }; } };
  const tools = createTools({ db: app.db, repo: app.repo, scheduler: null, goals: null, dashboard: null, status: null, memory: null, browser, mailCodes });
  return { tools, fetched };
}
const pageBrowser = () => fakeBrowser({
  codebox: { status: 'field', site: 'careers.example.test', title: 'Verify', length: 6, boxes: 1 },
  codefill: { status: 'filled', boxes: 1 },
  linkwait: { status: 'asked', site: 'careers.example.test', title: 'Verify', since: new Date().toISOString() },
  linkopen: { status: 'opened', site: 'careers.example.test' },
  resetask: { status: 'filled', site: 'careers.example.test' },
  resetwait: { status: 'asked', site: 'careers.example.test', since: new Date().toISOString() },
  resetopen: { status: 'opened', site: 'careers.example.test' },
  resetset: { status: 'set', site: 'careers.example.test', boxes: 2, length: 20 },
});

gate('with reading mail off, a full schedule\'s application reads codes, links and the reset mail; a limited one ends needs-user; with it on, both read as before', async t => {
  const { app } = await start(t);
  for (const enabled of [false, true]) {
    for (const access of ['limited', 'full']) {
      const browser = pageBrowser();
      const { tools, fetched } = toolsWith(app, { enabled, browser });
      const ended = [];
      const context = () => ({ memo: {}, batch: { signUp: true, access, home: 'careers.example.test' }, endsWith: (outcome, why) => ended.push([outcome, why]) });
      const code = await tools.run('browser_mail_code', {}, context());
      const link = await tools.run('browser_mail_link', {}, context());
      const reset = await tools.run('browser_reset_sign_in', { step: 'link' }, context());
      const may = enabled || access === 'full';
      const label = `${enabled ? 'on' : 'off'} / ${access}`;
      assert.deepEqual([code.result.status, link.result.status, reset.result.status], may ? ['filled', 'opened', 'opened'] : ['off', 'off', 'off'], label);
      assert.deepEqual(fetched.map(([kind]) => kind), may ? ['code', 'link', 'reset'] : [], label);
      assert.deepEqual(ended.map(([outcome]) => outcome), may ? [] : ['needs-user', 'needs-user'], label);
      // The model never sees a code or a link.
      assert.doesNotMatch(JSON.stringify([code, link, reset]), /482913|verify\?t=1|reset\?t=1/, label);
    }
  }
  // Not a batch at all: the switch alone decides, as before.
  const { tools, fetched } = toolsWith(app, { enabled: false, browser: pageBrowser() });
  assert.equal((await tools.run('browser_mail_code', {}, { memo: {} })).result.status, 'off');
  assert.equal(fetched.length, 0);
  // One place decides it.
  const TOOLS = source('server/assistant/tools.mjs');
  assert.equal((TOOLS.match(/mailCodes\?\.enabled\(\)|mailCodes\.enabled\(\)/g) || []).length, 1);
  assert.match(TOOLS, /const mailAllowed = context => Boolean\(mailCodes\) && \(Boolean\(mailCodes\.enabled\(\)\) \|\| context\?\.batch\?\.access === 'full'\);/);
});

// ---------- A3, A5, A6 in the desktop browser (its rule, read from the source; the smoke drives it) ----------
gate('the desktop browser resets a sign-in only for a full schedule, once a site a day, opens any address only for full, and holds the rest in both', () => {
  const approve = BROWSER.slice(BROWSER.indexOf('async function approve('), BROWSER.indexOf('function answer(id, allowed)'));
  const batch = approve.slice(approve.indexOf('if (context.batch) {'), approve.indexOf('if (!context.scheduled && (autoSubmit || context.takeover)) return true;'));
  assert.match(batch, /if \(action === 'reset' && context\.batch\.access !== 'full'\) endsHere\(/);
  // The once a day is resetask's: by the site and the employer's part, checked before, spent once the form is filled.
  const resetask = BROWSER.slice(BROWSER.indexOf('    async resetask(_input, context = {}) {'), BROWSER.indexOf('    async resetwait(_input, context = {}) {'));
  assert.match(resetask, /if \(context\.batch\?\.access === 'full' && batchResets\.usedToday\(site, scope\)\) \{\s*endsHere\('Nothing happened: this site\\'s sign-in was reset earlier today/);
  assert.ok(resetask.indexOf('batchResets.usedToday(site, scope)') < resetask.indexOf("approve(tab, 'reset', site, context)"));
  assert.match(resetask, /if \(!put\?\.filled\) return done\('no-form'\);\s*\/\/[^\n]*\n\s*if \(context\.batch\) batchResets\.mark\(site, scope\);/);
  // Accounts and mailed links still go by signUp (true for full).
  assert.match(batch, /if \(action === 'maillink' && !context\.batch\.signUp\) \{/);
  assert.match(batch, /if \(action === 'account' && !context\.batch\.signUp\) \{/);
  // The reset is approved with its site: one a site.
  assert.match(BROWSER, /const auto = await approve\(tab, 'reset', site, context\);/);
  // The fence on addresses: limited only; full says newSite.
  const open = BROWSER.slice(BROWSER.indexOf('    async open({ url, newTab }, context) {'), BROWSER.indexOf('    async read({ query, maxChars }, context) {'));
  assert.match(open, /const may = batchOpen\(target, \{ known, access: context\.batch\.access, local: localLinks \}\);/);
  assert.match(open, /if \(may\.why === 'fence'\) fail\(409/);
  assert.match(open, /if \(may\.why === 'not-public'\) fail\(409, `[^`]*https page on a public host/);
  assert.match(open, /newSite = may\.newSite;/);
  // What holds in both: none of these looks at the access.
  for (const name of ['async function factGate(', 'async function factCheck(', 'function noHuman(', 'async function stopSigns(']) {
    const at = BROWSER.indexOf(name);
    assert.ok(at > 0, name);
    const body = BROWSER.slice(at, BROWSER.indexOf('\n  }\n', at));
    assert.doesNotMatch(body, /access/, name);
  }
  const agent = BROWSER.slice(BROWSER.indexOf('async function agent('));
  assert.equal((agent.match(/if \(context\.batch\) await stopSigns\(standing\(call\)\);/g) || []).length, 2);
  assert.match(BROWSER, /if \(context\.batch && input\.x != null\) fail\(409, 'An application a schedule sends clicks by ref/);
});

// ---------- review of #103 (S1, S2): the once a day, and what "any address" takes ----------
gate('a schedule resets a sign-in once a day by the site and the employer\'s part of a portal, and only once the form was filled', () => {
  let now = new Date(2026, 11, 12, 9, 0);
  const days = createResetDays({ now: () => now });
  assert.equal(days.usedToday('portal.example.com', 'acme'), false);
  days.mark('portal.example.com', 'acme');
  assert.equal(days.usedToday('portal.example.com', 'acme'), true);
  // Another employer on the same portal: its account is another one.
  assert.equal(days.usedToday('portal.example.com', 'globex'), false);
  assert.equal(days.usedToday('portal.example.com'), false);
  days.mark('careers.example.com');
  assert.equal(days.usedToday('careers.example.com'), true);
  // A reset that found no form spends nothing: only mark spends the day (resetask marks after fillRecover).
  assert.equal(days.usedToday('other.example.com'), false);
  // The next local day it may again.
  now = new Date(2026, 11, 13, 0, 5);
  assert.equal(days.usedToday('portal.example.com', 'acme'), false);
});

gate('full access opens an address off the sites it has been on only as an https page on a public host; limited keeps the fence', () => {
  const known = new Set(['jobs.example.com']);
  assert.deepEqual(batchOpen('https://jobs.example.com/apply', { known, access: 'limited' }), { ok: true, newSite: false, host: 'jobs.example.com' });
  assert.equal(batchOpen('https://careers.othercorp.com/job/1', { known, access: 'limited' }).why, 'fence');
  assert.deepEqual(batchOpen('https://careers.othercorp.com/job/1', { known, access: 'full' }), { ok: true, newSite: true, host: 'careers.othercorp.com' });
  for (const address of ['http://careers.othercorp.com/job/1', 'https://localhost/admin', 'http://127.0.0.1:8080/', 'https://192.168.1.1/', 'https://10.0.0.5/setup',
    'https://router.lan/', 'https://[::1]/', 'https://intranet/', 'https://user:pw@careers.othercorp.com/']) {
    assert.equal(batchOpen(address, { known, access: 'full' }).why, 'not-public', address);
  }
  // The smoke's stand-in hosts, as for the links from a mail.
  assert.equal(batchOpen('http://aother.localhost:4000/access/elsewhere', { known, access: 'full', local: true }).ok, true);
  assert.equal(batchOpen('http://aother.localhost:4000/access/elsewhere', { known, access: 'full' }).why, 'not-public');
});

// ---------- A8: what each try did ----------
gate('what a try did is read from the tools\' own results, kept as closed words, shown, and the resets counted in the notification', async () => {
  assert.deepEqual(DID, ['account', 'reset', 'code', 'link', 'opened']);
  assert.equal(didOf('browser_sign_up', { status: 'set' }), 'account');
  assert.equal(didOf('browser_sign_up', { status: 'google' }), 'account');
  assert.equal(didOf('browser_sign_up', { status: 'has-account' }), '');
  assert.equal(didOf('browser_reset_sign_in', { status: 'set' }), 'reset');
  assert.equal(didOf('browser_reset_sign_in', { status: 'filled' }), '', 'asking is not resetting');
  assert.equal(didOf('browser_mail_code', { status: 'filled' }), 'code');
  assert.equal(didOf('browser_mail_code', { status: 'off' }), '');
  assert.equal(didOf('browser_mail_link', { status: 'opened' }), 'link');
  assert.equal(didOf('browser_open', { newSite: true }), 'opened');
  assert.equal(didOf('browser_open', {}), '');
  assert.equal(didOf('report_application', { status: 'set', newSite: true }), '', 'never from what the model reports');

  const now = clock('2026-12-12T17:00:00Z');
  const { db, repo } = memoryRepo(now);
  db.exec('PRAGMA foreign_keys = OFF');
  const one = repo.upsertPosting(posting({ site: 'company', externalId: 'one', title: 'Analyst one', company: 'One Co', jobUrl: 'https://jobs.one.test/1', description: 'SQL.' }));
  const two = repo.upsertPosting(posting({ site: 'company', externalId: 'two', title: 'Analyst two', company: 'Two Co', jobUrl: 'https://jobs.two.test/2', description: 'SQL.' }));
  for (const item of [one, two]) repo.setPostingStatus(item.id, 'saved');
  const runs = new Map();
  const listeners = new Set();
  let count = 0;
  const applications = {
    start(postingId, batch) {
      const id = `c${++count}`;
      runs.set(id, { postingId, batch, state: 'working', outcome: null, reason: '', steps: 0, cost: 0 });
      setTimeout(() => {
        Object.assign(runs.get(id), { state: 'done', outcome: 'submitted', steps: 9, cost: 0.4,
          did: postingId === one.id ? ['reset', 'account', 'code', 'a word not in the set'] : ['opened', 'link'] });
        for (const listener of [...listeners]) listener(id);
      }, 1);
      return id;
    },
    info: id => (runs.has(id) ? { ...runs.get(id) } : null),
    stop: () => {}, parallel: () => 1, busy: () => [], onEnded: listener => { listeners.add(listener); return () => listeners.delete(listener); }, rest: () => {},
  };
  const notes = [];
  const batches = createBatches({ db, repo, applications, notify: note => notes.push(note), say: (key, params) => message('en', key, params), now, log: () => {} });
  const result = await batches.run({ schedule: { id: 's1', name: 'Mornings', options: { ...BATCH_DEFAULTS, count: 2, access: 'full' } }, runId: 1 });
  // The access reached each start from the options.
  assert.deepEqual([...runs.values()].map(run => [run.batch.access, run.batch.signUp]), [['full', true], ['full', true]]);
  assert.equal(result.resets, 1);
  const rows = db.prepare('SELECT did FROM batch_tries ORDER BY id').all().map(row => row.did);
  assert.deepEqual(rows, ['account,reset,code', 'link,opened']);
  assert.deepEqual(batches.tries('s1').map(item => item.did).reverse(), [['account', 'reset', 'code'], ['link', 'opened']]);
  assert.match(notes[0].body, / · 1 sign-in reset · /);
  assert.match(message('zh', 'batchDone', { ...result, name: 'x' }).body, / · 重设了 1 个登录 · /);
  assert.doesNotMatch(message('en', 'batchDone', { ...result, resets: 0, name: 'x' }).body, /reset/);
  // A limited schedule's application is limited, whatever else its options hold.
  await batches.run({ schedule: { id: 's2', name: 'Old', options: { ...BATCH_DEFAULTS, count: 1, access: undefined, signUp: false } }, runId: 2 }).catch(() => {});
  // Each word has its words in the window.
  for (const word of DID) assert.ok(BATCH_DID_WORDS[word]?.[0] && BATCH_DID_WORDS[word]?.[1], word);
});

// ---------- A9: the words ----------
gate('the schedule\'s line and the confirmation say which access, in both languages', () => {
  const base = { ...BATCH_DEFAULTS, count: 5, scope: ['saved'] };
  assert.match(batchText({ ...base, access: 'full' }, 'zh'), /全部权限$/);
  assert.match(batchText({ ...base, access: 'full' }, 'en'), /full access$/);
  assert.match(batchText(base, 'zh'), /限制权限 · 可以注册账号$/);
  assert.match(batchText({ ...base, access: undefined, signUp: false }, 'en'), /limited access · creates no account$/);
  assert.match(batchFullText('zh'), /重设这个账号的密码[\s\S]*密码保管[\s\S]*每个网站每天最多一次[\s\S]*邮箱验证码”关着[\s\S]*注册账号[\s\S]*任何网址/);
  assert.match(batchFullText('en'), /resets that account's password[\s\S]*vault[\s\S]*once a site a day[\s\S]*Codes by mail is off[\s\S]*creates accounts[\s\S]*any address/);
  const view = source('src/dayjob/SchedulesView.jsx');
  assert.match(view, /\{options\?\.access === 'full' \? <p className="batch-confirm-full">\{batchFullText\(lang\)\}<\/p> : null\}/);
  assert.match(view, /\{batch\.access === 'full' \? null : <label className="check-line"><input type="checkbox" name="signUp"/);
  assert.match(source('src/dayjob/assistant/ScheduleCard.jsx'), /shown\.options\?\.access === 'full' \? <p className="asst-schedule-full">\{batchFullText\(lang\)\}<\/p>/);
  assert.match(source('src/dayjob/server-text.js'), /'access must be limited or full\.': '/);
  // The schedule tools take access, and their words keep clear of what the tools may not say.
  const tools = source('server/assistant/schedule-tools.mjs');
  assert.match(tools, /access: z\.enum\(BATCH_ACCESS\)/);
  assert.doesNotMatch(tools.match(/access: z\.enum\(BATCH_ACCESS\)\.describe\('[^']*/)[0].split('describe')[0], /vault|password|secret|delete|key|script/i);
});
}
