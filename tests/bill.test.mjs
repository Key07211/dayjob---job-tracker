import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { openDatabase } from '../server/jobs/db.mjs';
import { createRepository } from '../server/jobs/repository.mjs';
import { PRICES_AS_OF, costOf } from '../server/jobs/scoring/prices.mjs';
import { APPLICATION_COLUMNS, STEP_COLUMNS, TOOL_COLUMNS, buildBill, callCosts, createBills, csvField, csvText, localTime, measure, runIdOf, safeName, toolRows } from '../server/assistant/bill.mjs';
import { createTokenCounter } from '../server/assistant/engine-api.mjs';
import { billLine } from '../src/dayjob/assistant/bill.js';

// 申请账单: the token bill Dayjob writes for every application the assistant worked on.

const BOM = '\uFEFF';
const usage = (input, output, read = 0, write = 0) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: read, cacheWriteTokens: write });
const stepOf = (n, model, tokens, tools = [], extra = {}) => ({ n, at: `2026-11-30T15:00:0${n % 10}.000Z`, model, tools, ...tokens, cost: costOf(model, tokens, 1), ...extra });
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-bill-'));
// A CSV file as rows of fields (enough for what these tests write: quoted fields may hold commas, quotes and line breaks).
function parse(text) {
  assert.ok(text.startsWith(BOM), 'the file starts with a byte order mark');
  const rows = [];
  let row = [];
  let field = '';
  let quoted = false;
  const body = text.slice(1);
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (quoted) {
      if (char === '"' && body[index + 1] === '"') { field += '"'; index += 1; } else if (char === '"') quoted = false; else field += char;
    } else if (char === '"') quoted = true;
    else if (char === ',') { row.push(field); field = ''; } else if (char === '\r' && body[index + 1] === '\n') { row.push(field); rows.push(row); row = []; field = ''; index += 1; } else field += char;
  }
  assert.equal(field, '', 'every line ends in CRLF');
  return rows;
}
const records = text => { const [head, ...rows] = parse(text); return rows.map(row => Object.fromEntries(head.map((name, index) => [name, row[index]]))); };
const zh = (chinese) => chinese;
const en = (chinese, english) => english;

test('CSV fields are quoted as RFC 4180 says, every file starts with a BOM, and a formula is never a formula', () => {
  assert.equal(csvField('Acme'), 'Acme');
  assert.equal(csvField('Data, Analytics'), '"Data, Analytics"');
  assert.equal(csvField('The "best" job'), '"The ""best"" job"');
  assert.equal(csvField('two\nlines'), '"two\nlines"');
  assert.equal(csvField(null), '');
  assert.equal(csvField(12), '12');
  assert.equal(csvField('=HYPERLINK("x")'), '"\'=HYPERLINK(""x"")"');
  assert.equal(csvField('-1'), "'-1");
  const text = csvText(['a', 'b'], [{ a: '北风数据', b: 'x,y' }]);
  assert.equal(text, `${BOM}a,b\r\n北风数据,"x,y"\r\n`);
  assert.deepEqual(parse(text), [['a', 'b'], ['北风数据', 'x,y']]);
});

test('folder names are safe on Windows: no forbidden characters, no device names, no trailing dot or space, capped', () => {
  assert.equal(safeName('北风数据（上海）有限公司'), '北风数据（上海）有限公司');
  assert.equal(safeName('Acme / R&D: "Labs" <x>|?*'), 'Acme _ R&D_ _Labs_ _x_');
  assert.equal(safeName('CON'), '_CON');
  assert.equal(safeName('nul.txt'), '_nul.txt');
  assert.equal(safeName('com1'), '_com1');
  assert.equal(safeName('Northwind Inc. '), 'Northwind Inc');
  assert.equal(safeName('a\\b\tc'), 'a_b_c');
  assert.equal(safeName('a  \n b'), 'a _ b');
  assert.equal(Array.from(safeName('数'.repeat(100))).length, 40);
  assert.equal(safeName('...'), '');
  // A run's id is short, the same for the same reply, and different for another.
  assert.match(runIdOf('c1', '2026-11-30T15:00:00.000Z'), /^[0-9a-f]{10}$/);
  assert.equal(runIdOf('c1', 'a'), runIdOf('c1', 'a'));
  assert.notEqual(runIdOf('c1', 'a'), runIdOf('c1', 'b'));
  assert.notEqual(runIdOf('c1', 'a'), runIdOf('c2', 'a'));
});

test('what a tool cost: new input for the step that reads it, then a cache read for every later step of that model until a compaction', () => {
  // claude-opus-5-5: input $4, cache read $0.20 a million.
  const opus = 'claude-opus-5-5';
  const steps = [stepOf(1, opus, usage(1000, 50, 0, 2000), ['browser_read']), stepOf(2, opus, usage(10000, 50, 3000, 0), ['browser_fill']), stepOf(3, opus, usage(2000, 50, 13000, 0)),
    stepOf(4, opus, usage(100, 50, 15000, 0))];
  const [read, fill, late] = callCosts(steps, [{ name: 'browser_read', stepNo: 1, tokens: 10000 }, { name: 'browser_fill', stepNo: 2, tokens: 2000 }, { name: 'browser_read', stepNo: 4, tokens: 500 }]);
  // Read by step 2 as new input, carried by steps 3 and 4.
  assert.ok(Math.abs(read - (10000 * 4 + 10000 * 0.2 * 2) / 1e6) < 1e-12);
  // Read by step 3, carried by step 4.
  assert.ok(Math.abs(fill - (2000 * 4 + 2000 * 0.2) / 1e6) < 1e-12);
  // Nothing read it: the reply ended.
  assert.equal(late, null);
  // The estimate never asks more than the steps paid for their input: the tools' share is part of it.
  const inputSide = steps.reduce((sum, step) => sum + (step.inputTokens * 4 + step.cacheReadTokens * 0.2 + step.cacheWriteTokens * 5) / 1e6, 0);
  assert.ok(read + fill <= inputSide, `${read + fill} <= ${inputSide}`);
  // A compaction ends the carrying: the compacting step reads it once more, the steps after it work from the summary.
  const squeezed = [steps[0], steps[1], { ...steps[2], kind: 'compact' }, steps[3]];
  assert.ok(Math.abs(callCosts(squeezed, [{ name: 'browser_read', stepNo: 1, tokens: 10000 }])[0] - (10000 * 4 + 10000 * 0.2) / 1e6) < 1e-12);
  // A step of another kind (a second model's own work) neither reads it first nor carries it.
  const helped = [steps[0], stepOf(2, 'claude-haiku-4-5', usage(500, 20), [], { kind: 'helper' }), stepOf(3, opus, usage(10000, 50, 3000)), stepOf(4, opus, usage(100, 50, 13000))];
  assert.ok(Math.abs(callCosts(helped, [{ name: 'browser_read', stepNo: 1, tokens: 10000 }])[0] - (10000 * 4 + 10000 * 0.2) / 1e6) < 1e-12);
  // A step that wrote to the cache read the fresh result at the price of a cache write.
  const cached = [steps[0], stepOf(2, opus, usage(200, 50, 3000, 10000)), stepOf(3, opus, usage(100, 50, 13200))];
  assert.ok(Math.abs(callCosts(cached, [{ name: 'browser_read', stepNo: 1, tokens: 10000 }])[0] - (10000 * 5 + 10000 * 0.2) / 1e6) < 1e-12);
  // A model without a price has no estimate.
  assert.deepEqual(callCosts([stepOf(1, 'made-up-model', usage(1, 1)), stepOf(2, 'made-up-model', usage(1, 1))], [{ name: 'x', stepNo: 1, tokens: 10 }]), [null]);

  const rows = toolRows(steps, [{ name: 'browser_read', stepNo: 1, tokens: 10000, basis: 'counted' }, { name: 'browser_fill', stepNo: 2, tokens: 2000, basis: 'estimated' },
    { name: 'browser_read', stepNo: 4, tokens: 500, basis: 'counted' }]);
  assert.deepEqual(rows.map(row => [row.tool, row.calls, row.tokens, row.basis]), [['browser_read', 2, 10500, 'counted'], ['browser_fill', 1, 2000, 'estimated']]);
  assert.ok(Math.abs(rows[0].share + rows[1].share - 1) < 1e-12 && rows[0].share > rows[1].share);
});

test('跑腿: a call the helper made is read by the helper\'s own steps at the helper\'s prices, never by the main model', () => {
  const opus = 'claude-opus-5-5';
  const haiku = 'claude-haiku-5-5';
  const sonnet = 'claude-sonnet-5-5';
  // 1 main (asks browser_fill_plan) · 2-4 a Haiku run · 5-6 a Sonnet run after it broke off · 7-8 main again.
  const steps = [stepOf(1, opus, usage(2000, 100, 0, 8000), ['browser_fill_plan']),
    stepOf(2, haiku, usage(3000, 40, 0, 0), ['browser_answers'], { kind: 'helper', run: 'aaaa' }), stepOf(3, haiku, usage(500, 40, 0, 4000), ['browser_read'], { kind: 'helper', run: 'aaaa' }),
    stepOf(4, haiku, usage(100, 20, 9000), [], { kind: 'helper', run: 'aaaa' }),
    stepOf(5, sonnet, usage(3000, 40, 0, 0), ['browser_answers'], { kind: 'helper', run: 'bbbb' }), stepOf(6, sonnet, usage(100, 20, 4000), [], { kind: 'helper', run: 'bbbb' }),
    stepOf(7, opus, usage(500, 50, 8000, 600)), stepOf(8, opus, usage(100, 50, 8600))];
  const [answers, read, again, plan] = callCosts(steps, [{ name: 'browser_answers', stepNo: 2, tokens: 1000 }, { name: 'browser_read', stepNo: 3, tokens: 6000 },
    { name: 'browser_answers', stepNo: 5, tokens: 1000 }, { name: 'browser_fill_plan', stepNo: 1, tokens: 300 }]);
  // Step 3 read the answers as new input (it wrote to the cache: at the cache-write price), step 4 from the cache; Haiku's prices.
  assert.ok(Math.abs(answers - (1000 * 0.125 + 1000 * 0.01) / 1e6) < 1e-15, String(answers));
  // The reading is read by step 4 only: the Sonnet run after it is another conversation, and the main model never sees it.
  assert.ok(Math.abs(read - 6000 * 0.1 / 1e6) < 1e-15, String(read));
  // The Sonnet run's call is read by its own next step, at Sonnet's price.
  assert.ok(Math.abs(again - 1000 * 2 / 1e6) < 1e-15, String(again));
  // The plan's result is the main model's: read by step 7 (a cache write), carried by step 8.
  assert.ok(Math.abs(plan - (300 * 5 + 300 * 0.2) / 1e6) < 1e-15, String(plan));
  // A helper's last call, with no helper step after it, has no reader.
  assert.deepEqual(callCosts(steps, [{ name: 'browser_read', stepNo: 4, tokens: 100 }]), [null]);
  // Steps from before runs were named: the helper steps that follow on one another with the same model.
  const unnamed = steps.map(({ run, ...step }) => step);
  assert.ok(Math.abs(callCosts(unnamed, [{ name: 'browser_read', stepNo: 3, tokens: 6000 }])[0] - read) < 1e-15);
  // The bill lists both models of the helper beside the main one, and every step with its model.
  const bill = buildBill({ runId: 'abc1234567', startedAt: new Date(2026, 10, 30, 7, 38, 26), finishedAt: new Date(2026, 10, 30, 7, 41, 2), company: 'Northwind', title: 'Analyst',
    site: 'jobs.example.com', outcome: 'needs-user', engine: 'anthropic-api', steps, english: true,
    calls: [{ name: 'browser_fill_plan', stepNo: 1, tokens: 300, basis: 'estimated' }, { name: 'browser_answers', stepNo: 2, tokens: 1000, basis: 'estimated' }] });
  assert.equal(bill.application.models, `${opus};${haiku};${sonnet}`);
  assert.deepEqual(bill.steps.map(row => row.model), [opus, haiku, haiku, haiku, sonnet, sonnet, opus, opus]);
  assert.equal(bill.steps[1].tools, 'browser_answers');
});

test('a run with two models adds each step up at its own model\'s prices and lists both', () => {
  const opus = 'claude-opus-5-5';
  const haiku = 'claude-haiku-4-5';
  const steps = [stepOf(1, opus, usage(1000, 100, 0, 5000), ['open_application']), stepOf(2, haiku, usage(800, 40), [], { kind: 'helper' }), stepOf(3, opus, usage(4000, 200, 5000), ['browser_read']),
    stepOf(4, opus, usage(100, 300, 9000))];
  const bill = buildBill({ runId: 'abc1234567', startedAt: new Date(2026, 10, 30, 7, 38, 26), finishedAt: new Date(2026, 10, 30, 7, 41, 2), company: 'Acme, Inc.', title: 'Data "Lead"\nAnalyst',
    site: 'jobs.example.com', outcome: 'needs-user', engine: 'anthropic-api', steps, english: false,
    calls: [{ name: 'open_application', stepNo: 1, tokens: 3000, basis: 'estimated' }, { name: 'browser_read', stepNo: 3, tokens: 6000, basis: 'estimated' }] });
  const row = bill.application;
  assert.deepEqual(Object.keys(row).sort(), [...APPLICATION_COLUMNS].sort());
  assert.equal(row.models, `${opus};${haiku}`);
  assert.equal(row.steps, 4);
  assert.equal(row.input_tokens, 5900);
  assert.equal(row.cache_read_tokens, 14000);
  assert.equal(row.cache_write_tokens, 5000);
  assert.equal(row.output_tokens, 640);
  const expected = steps.reduce((sum, step) => sum + step.cost, 0);
  assert.equal(row.cost_usd, expected.toFixed(4));
  assert.ok(Math.abs(expected - (costOf(opus, usage(5100, 600, 14000, 5000)) + costOf(haiku, usage(800, 40)))) < 1e-12);
  assert.equal(row.started_at, '2026-11-30 07:38:26');
  assert.equal(row.finished_at, '2026-11-30 07:41:02');
  assert.equal(row.outcome, '需要你处理');
  assert.equal(row.engine, 'Claude API');
  assert.equal(row.prices_as_of, PRICES_AS_OF);
  assert.equal(row.job_title, 'Data "Lead" Analyst');
  // browser_read: 6000 new input tokens for step 4 = $0.024; open_application: 3000 for step 3 (step 2 is the other
  // model's) and once more from the cache in step 4 = $0.0126.
  assert.equal(row.top_tool_1, 'browser_read');
  assert.equal(row.top_tool_1_usd, '0.0240');
  assert.equal(row.top_tool_2, 'open_application');
  assert.equal(row.top_tool_2_usd, '0.0126');
  assert.equal(row.top_tool_3, '');
  assert.equal(row.top_tool_3_usd, '');
  // The steps add up, and the last cumulative is the total.
  assert.deepEqual(bill.steps.map(item => item.model), [opus, haiku, opus, opus]);
  assert.equal(bill.steps.at(-1).cumulative_usd, row.cost_usd);
  assert.equal(bill.steps[0].tools, 'open_application');
  assert.equal(bill.folder, '2026-11-30_Acme, Inc_abc1234567');
  assert.deepEqual(bill.summary.top.map(item => item.tool), ['browser_read', 'open_application']);
  assert.equal(buildBill({ runId: 'x', startedAt: new Date(), steps, outcome: 'failed', english: true }).application.outcome, 'Error');
  // A model without a price: the money is empty.
  const unknown = buildBill({ runId: 'y', startedAt: new Date(), steps: [stepOf(1, 'made-up-model', usage(10, 10))], outcome: 'unclear', english: true });
  assert.equal(unknown.application.cost_usd, '');
  assert.equal(unknown.application.outcome, 'Unclear');
  assert.equal(unknown.steps[0].cost_usd, '');
});

test('applications.csv is only appended to, has one header, and a file with other columns is left for a new one beside it', () => {
  const dir = tmp();
  const bills = createBills({ dir, log: () => {} });
  const at = new Date(2026, 10, 30, 9, 0, 0);
  const one = { runId: 'r1', startedAt: at, finishedAt: at, company: '北风数据', title: 'Analyst', site: 'a.example', outcome: 'submitted', engine: 'claude-cli', steps: [stepOf(1, 'claude-opus-5-5', usage(10, 10))], calls: [] };
  const summary = bills.settle(one);
  assert.equal(summary.company, '北风数据');
  const file = path.join(dir, 'applications.csv');
  const first = fs.readFileSync(file);
  bills.settle({ ...one, runId: 'r2', company: 'Northwind' });
  const both = fs.readFileSync(file);
  assert.ok(both.subarray(0, first.length).equals(first), 'what was there stays as it was');
  const text = both.toString('utf8');
  assert.equal(text.split(BOM).length, 2);
  assert.equal((text.match(/run_id,started_at/g) || []).length, 1);
  assert.deepEqual(records(text).map(row => [row.run_id, row.company, row.outcome, row.engine]), [['r1', '北风数据', '已投递', 'Claude Code'], ['r2', 'Northwind', '已投递', 'Claude Code']]);
  // Each run has its folder with both files.
  const runs = fs.readdirSync(path.join(dir, 'runs')).sort();
  assert.deepEqual(runs, ['2026-11-30_Northwind_r2', '2026-11-30_北风数据_r1']);
  assert.deepEqual(parse(fs.readFileSync(path.join(dir, 'runs', runs[1], 'steps.csv'), 'utf8'))[0], STEP_COLUMNS);
  assert.deepEqual(parse(fs.readFileSync(path.join(dir, 'runs', runs[1], 'tools.csv'), 'utf8'))[0], TOOL_COLUMNS);

  // Columns from another version: that file is not touched, the rows go to a new file beside it.
  const other = tmp();
  fs.writeFileSync(path.join(other, 'applications.csv'), `${BOM}run_id,company\r\nold,Acme\r\n`);
  const later = createBills({ dir: other, log: () => {} });
  later.settle(one);
  later.settle({ ...one, runId: 'r2' });
  assert.equal(fs.readFileSync(path.join(other, 'applications.csv'), 'utf8'), `${BOM}run_id,company\r\nold,Acme\r\n`);
  assert.deepEqual(records(fs.readFileSync(path.join(other, 'applications-2.csv'), 'utf8')).map(row => row.run_id), ['r1', 'r2']);
  // Nothing is written for a database in memory.
  assert.equal(createBills({ dir: null }).settle(one), null);
});

test('counting: the results of a tool are counted together and shared by length; a counter that fails or hangs leaves them estimated', async () => {
  const calls = [{ id: 'a', name: 'browser_read', chars: 3000, tokens: 900 }, { id: 'b', name: 'browser_read', chars: 1000, tokens: 300 }, { id: 'c', name: 'get_profile', chars: 100, tokens: 30 }];
  const held = new Map([['a', 'x'.repeat(3000)], ['b', 'y'.repeat(1000)], ['c', 'z'.repeat(100)]]);
  const asked = [];
  const counter = { ready: () => true, async count({ text }) { asked.push(text.length); return text.length / 2; } };
  const counted = await measure(calls, { held, counter, model: 'claude-opus-5-5', requests: 1 });
  // One request, for the largest tool; the other stays estimated.
  assert.deepEqual(asked, [4001]);
  assert.deepEqual(counted.map(call => [call.id, call.tokens, call.basis]), [['a', 1500, 'counted'], ['b', 500, 'counted'], ['c', 30, 'estimated']]);
  const failing = await measure(calls, { held, counter: { count: async () => { throw new Error('offline'); } } });
  assert.deepEqual(failing.map(call => call.basis), ['estimated', 'estimated', 'estimated']);
  const started = Date.now();
  let aborted = false;
  const hanging = await measure(calls, { held, timeoutMs: 50, counter: { count: ({ signal }) => new Promise(() => { signal.addEventListener('abort', () => { aborted = true; }); }) } });
  assert.ok(Date.now() - started < 2000);
  assert.ok(aborted, 'the request is called off');
  assert.deepEqual(hanging.map(call => [call.tokens, call.basis]), [[900, 'estimated'], [300, 'estimated'], [30, 'estimated']]);

  // The real counter asks the SDK's countTokens with the key saved in Dayjob, and is ready only with such a key.
  const made = [];
  const real = createTokenCounter({ getSettings: () => ({ ai: { apiKey: 'stand-in-key', workspace: '' } }),
    createClient: options => { made.push(options); return { messages: { countTokens: async (params, request) => { made.push(params, request); return { input_tokens: 42 }; } } }; } });
  assert.equal(real.ready(), true);
  assert.equal(await real.count({ model: 'claude-opus-5-5', text: 'hello', signal: null }), 42);
  assert.equal(made[0].apiKey, 'stand-in-key');
  assert.equal(made[0].maxRetries, 0);
  assert.deepEqual(made[1].messages, [{ role: 'user', content: 'hello' }]);
  assert.equal(createTokenCounter({ getSettings: () => ({ ai: { apiKey: '' } }) }).ready(), false);
});

test('the chat line says the company, the steps, the total and the three dearest tools, in both languages', () => {
  const bill = { company: 'Acme', job: 'Analyst', steps: 38, cost: 0.83124, engine: 'anthropic-api', top: [{ tool: 'browser_read', cost: 0.31 }, { tool: 'browser_fill', cost: 0.12 }, { tool: 'browser_options', cost: 0.08 }] };
  assert.equal(billLine(bill, zh), '这次申请：Acme · 38 步 · $0.8312 · 最费的工具：browser_read $0.3100、browser_fill $0.1200、browser_options $0.0800');
  assert.equal(billLine(bill, en), 'This application: Acme · 38 steps · $0.8312 · dearest tools: browser_read $0.3100, browser_fill $0.1200, browser_options $0.0800');
  // On Claude Code the dollars are what it would have cost.
  assert.equal(billLine({ ...bill, engine: 'claude-cli', steps: 1, top: [{ tool: 'browser_read', cost: 0.31 }] }, en), 'This application: Acme · 1 step · ≈ $0.8312 · dearest tools: browser_read ≈ $0.3100');
  assert.equal(billLine({ ...bill, company: '', cost: null, top: [] }, zh), '这次申请：Analyst · 38 步 · 费用未知');
  assert.equal(billLine(null, zh), '');
});

// ---------- in the app ----------
const PAGE = { url: 'https://jobs.example.com/apply/42', title: 'Apply · Data Analyst' };
const SECRET = 'Pa55-Stand-In-Secret!';
const ADDRESS = 'someone.private@example.com';
function staged(id) {
  const engine = {
    id, plan: () => [],
    status: async () => ({ available: true, detail: 'test' }),
    live: () => false, close() {}, closeAll() {}, conversationFor: () => null,
    async send({ callTool, onStep = () => {}, onText, onRound }) {
      onRound();
      for (const act of engine.plan()) {
        if (act.step) onStep({ kind: act.kind || 'reply', model: act.model || 'claude-opus-5-5', usage: act.step });
        if (act.call) await callTool(act.call[0], act.call[1] || {});
        if (act.say) onText(act.say);
      }
      return { usage: usage(10, 5), model: 'claude-opus-5-5', rounds: 1 };
    },
  };
  return engine;
}
async function start({ dataDir = tmp(), counter, language, countTimeoutMs = 150 } = {}) {
  const engines = { 'claude-cli': staged('claude-cli'), 'anthropic-api': staged('anthropic-api') };
  // A page whose reading holds an address and something like a password: neither may reach the bill.
  const browser = { calls: [], async run(action) { this.calls.push(action); return { page: { ...PAGE }, text: `Signed in as ${ADDRESS} with ${SECRET}` }; }, endRun() {} };
  const app = await createApp({ dataDir, startScheduler: false, distDir: tmp(), notify: () => {}, log: () => {}, detectJobspy: async () => ({ available: false }),
    providers: { 'claude-cli': { id: 'claude-cli', status: async () => ({ available: true, detail: 'test' }), score: async () => { throw new Error('No scoring in these tests.'); } } },
    assistantEngines: engines, browser, ...(counter !== undefined ? { tokenCounter: counter } : {}), countTimeoutMs });
  if (language) app.repo.updateSettings({ language });
  const url = await app.listen(0);
  const boot = await (await fetch(`${url}/api/bootstrap`)).json();
  const headers = { 'content-type': 'application/json', 'x-dayjob-token': boot.csrfToken };
  const call = async (pathname, { method = 'GET', body } = {}) => {
    const response = await fetch(`${url}${pathname}`, { method, headers: method === 'GET' ? {} : headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  const until = async (check, what = 'it', tries = 300) => {
    for (let attempt = 0; attempt < tries; attempt += 1) {
      if (await check()) return;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`${what} did not happen`);
  };
  const add = (key, company = `Company ${key}`) => app.repo.upsertPosting(posting({ site: 'linkedin', externalId: key, title: `Data Analyst ${key}`, company, jobUrl: `https://www.linkedin.com/jobs/view/${key}`,
    description: 'Analyse product data with SQL and Python.' }));
  return { app, dataDir, engines, call, until, add };
}
// Everything under the usage folder, as one text.
const allText = dir => fs.readdirSync(dir, { recursive: true }).map(name => path.join(dir, name)).filter(file => fs.statSync(file).isFile()).map(file => fs.readFileSync(file, 'utf8')).join('\n');

test('an application ends with its bill written (Claude Code: estimated, at once) and one line on the reply; nothing but names and numbers on disk', async t => {
  const { app, dataDir, engines, call, until, add } = await start();
  t.after(() => app.close());
  const job = add('one', '北风数据');
  engines['claude-cli'].plan = () => [{ step: usage(200, 30, 0, 5000) }, { call: ['open_application', { id: job.id }] }, { step: usage(100, 40, 5000) }, { call: ['browser_read', {}] },
    { step: usage(50, 20, 9000) }, { call: ['report_application', { outcome: 'needs-user', reason: `It asks for ${ADDRESS}` }] }, { step: usage(10, 50, 9500) }, { say: 'Your turn.' }];
  const started = await call('/api/assistant/applications', { method: 'POST', body: { postingId: job.id } });
  await until(async () => (await call('/api/assistant/runs')).body.runs[0]?.state === 'done', 'the application ending');
  const reply = (await call(`/api/assistant/conversations/${started.body.run.id}`)).body.turns.at(-1);
  assert.equal(reply.billing, false);
  assert.equal(reply.bill.company, '北风数据');
  assert.equal(reply.bill.steps, 4);
  assert.equal(reply.bill.engine, 'claude-cli');
  assert.equal(reply.bill.top[0].tool, 'open_application');
  assert.match(billLine(reply.bill, zh), /^这次申请：北风数据 · 4 步 · ≈ \$\d+\.\d{4} · 最费的工具：open_application ≈ \$/);

  const usageDir = path.join(dataDir, 'usage');
  const [row] = records(fs.readFileSync(path.join(usageDir, 'applications.csv'), 'utf8'));
  assert.equal(row.run_id, reply.bill.runId);
  assert.equal(row.company, '北风数据');
  assert.equal(row.job_title, 'Data Analyst one');
  assert.equal(row.site, 'www.linkedin.com');
  assert.equal(row.outcome, '需要你处理');
  assert.equal(row.engine, 'Claude Code');
  assert.equal(row.models, 'claude-opus-5-5');
  assert.equal(row.steps, '4');
  assert.match(row.started_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
  const [folder] = fs.readdirSync(path.join(usageDir, 'runs'));
  assert.match(folder, new RegExp(`^\\d{4}-\\d\\d-\\d\\d_北风数据_${row.run_id}$`));
  const steps = records(fs.readFileSync(path.join(usageDir, 'runs', folder, 'steps.csv'), 'utf8'));
  assert.deepEqual(steps.map(item => [item.step, item.tools]), [['1', 'open_application'], ['2', 'browser_read'], ['3', 'report_application'], ['4', '']]);
  assert.equal(steps.at(-1).cumulative_usd, row.cost_usd);
  const tools = records(fs.readFileSync(path.join(usageDir, 'runs', folder, 'tools.csv'), 'utf8'));
  assert.deepEqual(tools.map(item => item.basis), ['estimated', 'estimated', 'estimated']);
  assert.ok(tools.every(item => Number(item.result_tokens) > 0));
  // Nothing the page held reaches the files.
  const everything = allText(usageDir);
  assert.ok(!everything.includes(SECRET) && !everything.includes(ADDRESS) && !everything.includes('Signed in'));
  // The tool records keep the size of the result, not its text, beyond what they kept before.
  const kept = app.assistant.conversations.get(started.body.run.id).turns.at(-1).tools.find(tool => tool.name === 'browser_read');
  assert.ok(kept.resultChars > 0 && kept.resultTokens > 0);
  // Settings knows the folder.
  assert.equal((await call('/api/assistant')).body.usage.folder, usageDir);

  // A later message that only talks about it is no new bill; one that works on it again is a row of its own.
  engines['claude-cli'].plan = () => [{ step: usage(10, 5) }, { say: 'It needs you.' }];
  await call('/api/assistant/chat', { method: 'POST', body: { text: 'what now?', conversationId: started.body.run.id } });
  assert.equal(records(fs.readFileSync(path.join(usageDir, 'applications.csv'), 'utf8')).length, 1);
  engines['claude-cli'].plan = () => [{ step: usage(10, 5) }, { call: ['browser_read', {}] }, { step: usage(10, 5, 100) }, { say: 'Done.' }];
  await call('/api/assistant/chat', { method: 'POST', body: { text: 'go on', conversationId: started.body.run.id } });
  assert.equal(records(fs.readFileSync(path.join(usageDir, 'applications.csv'), 'utf8')).length, 1);
  assert.equal((await call(`/api/assistant/runs/${started.body.run.id}/resume`, {method:'POST'})).status, 200);
  await until(async () => (await call('/api/assistant/runs')).body.runs[0]?.state === 'done', 'explicit resume ending');
  const rows = records(fs.readFileSync(path.join(usageDir, 'applications.csv'), 'utf8'));
  assert.equal(rows.length, 2);
  assert.notEqual(rows[1].run_id, rows[0].run_id);
  assert.equal(rows[1].steps, '2');
});

test('on the Claude API the results are counted after the reply; a counter that hangs or throws never holds the reply up, and the bill is then estimated', async t => {
  for (const [name, counter, basis] of [
    ['hangs', { ready: () => true, count: () => new Promise(() => {}) }, 'estimated'],
    ['throws', { ready: () => true, count: async () => { throw new Error('offline'); } }, 'estimated'],
    ['counts', { ready: () => true, count: async ({ text }) => Math.ceil(text.length / 4) }, 'counted'],
  ]) {
    const { app, dataDir, engines, call, until, add } = await start({ counter, language: 'en', countTimeoutMs: 1500 });
    t.after(() => app.close());
    await call('/api/assistant/settings', { method: 'PATCH', body: { engine: 'anthropic-api' } });
    const job = add(name, 'Northwind');
    engines['anthropic-api'].plan = () => [{ step: usage(200, 30, 0, 5000) }, { call: ['open_application', { id: job.id }] }, { step: usage(100, 40, 5000) }, { say: 'Sent?' }];
    const begun = Date.now();
    const started = await call('/api/assistant/applications', { method: 'POST', body: { postingId: job.id } });
    await until(async () => (await call('/api/assistant/runs')).body.runs[0]?.state === 'done', 'the application ending');
    const over = (await call(`/api/assistant/conversations/${started.body.run.id}`)).body.turns.at(-1);
    if (name === 'hangs') {
      // The reply is over well before counting gives up, and says its bill is coming.
      assert.ok(Date.now() - begun < 1500, `${name}: the reply did not wait`);
      assert.equal(over.billing, true);
      assert.equal(over.bill, null);
    }
    const file = path.join(dataDir, 'usage', 'applications.csv');
    await until(() => fs.existsSync(file), `${name}: the bill`, 200);
    const [row] = records(fs.readFileSync(file, 'utf8'));
    assert.equal(row.outcome, 'Unclear');
    assert.equal(row.engine, 'Claude API');
    const [folder] = fs.readdirSync(path.join(dataDir, 'usage', 'runs'));
    const tools = records(fs.readFileSync(path.join(dataDir, 'usage', 'runs', folder, 'tools.csv'), 'utf8'));
    assert.deepEqual(tools.map(item => [item.tool, item.calls, item.basis]), [['open_application', '1', basis]], name);
    await until(async () => (await call(`/api/assistant/conversations/${started.body.run.id}`)).body.turns.at(-1).bill?.company === 'Northwind', `${name}: the line on the reply`);
    assert.ok(!allText(path.join(dataDir, 'usage')).includes(SECRET));
  }
});

test('the applications from before there were bills are added once, and only once', async t => {
  const dataDir = tmp();
  const { db } = openDatabase(dataDir);
  const repo = createRepository(db);
  const kept = repo.upsertPosting(posting({ site: 'linkedin', externalId: 'k', title: 'Analyst', company: 'Acme', jobUrl: 'https://www.linkedin.com/jobs/view/k', description: 'x' }));
  repo.createApplication({ postingId: kept.id, company: 'Acme', title: 'Analyst', appliedAt: '2026-11-20T10:05:00.000Z', followUpDays: 7 });
  // Two replies on applications (one for a posting that is gone), and one plain conversation.
  const log = (conversationId, replyAt, step, postingId, tools = [], model = 'claude-opus-5-5') => repo.logStep({ at: `${replyAt.slice(0, 17)}0${step}.000Z`, conversationId, replyAt, step, postingId, provider: 'claude-cli', model,
    tools, usage: usage(100 * step, 10), cost: costOf(model, usage(100 * step, 10)) });
  log('c1', '2026-11-20T10:00:00.000Z', 1, null, ['open_application']);
  log('c1', '2026-11-20T10:00:00.000Z', 2, kept.id, ['browser_read', 'browser_read']);
  log('c1', '2026-11-20T10:00:00.000Z', 3, kept.id);
  log('c2', '2026-11-21T10:00:00.000Z', 1, 'gone', ['browser_click']);
  log('c3', '2026-11-22T10:00:00.000Z', 1, null, ['list_postings']);
  for (let index = 0; index < 3000; index += 1) log('c4', '2026-11-23T10:00:00.000Z', index + 1, null);
  db.close();

  const first = await createApp({ dataDir, startScheduler: false, distDir: tmp(), notify: () => {}, log: () => {}, detectJobspy: async () => ({ available: false }), assistantEngines: { 'claude-cli': staged('claude-cli'), 'anthropic-api': staged('anthropic-api') } });
  const rows = records(fs.readFileSync(path.join(dataDir, 'usage', 'applications.csv'), 'utf8'));
  assert.deepEqual(rows.map(row => [row.run_id, row.company, row.steps]), [[runIdOf('c1', '2026-11-20T10:00:00.000Z'), 'Acme', '3'], [runIdOf('c2', '2026-11-21T10:00:00.000Z'), '', '1']]);
  assert.equal(rows[0].site, 'www.linkedin.com');
  assert.equal(rows[0].cost_usd, (costOf('claude-opus-5-5', usage(600, 30))).toFixed(4));
  assert.equal(rows[0].outcome, '已投递');
  assert.equal(rows[1].outcome, '');
  assert.equal(rows[0].top_tool_1, '');
  const folder = fs.readdirSync(path.join(dataDir, 'usage', 'runs')).find(name => name.includes('_Acme_'));
  const tools = records(fs.readFileSync(path.join(dataDir, 'usage', 'runs', folder, 'tools.csv'), 'utf8'));
  assert.deepEqual(tools.map(row => [row.tool, row.calls, row.result_tokens, row.est_cost_usd, row.basis]), [['browser_read', '2', '', '', ''], ['open_application', '1', '', '', '']]);
  assert.equal(first.repo.getMeta('usageBackfill').rows, 2);
  await first.close();
  const before = fs.readFileSync(path.join(dataDir, 'usage', 'applications.csv'), 'utf8');
  const second = await createApp({ dataDir, startScheduler: false, distDir: tmp(), notify: () => {}, log: () => {}, detectJobspy: async () => ({ available: false }), assistantEngines: { 'claude-cli': staged('claude-cli'), 'anthropic-api': staged('anthropic-api') } });
  t.after(() => second.close());
  assert.equal(fs.readFileSync(path.join(dataDir, 'usage', 'applications.csv'), 'utf8'), before);
  assert.equal(fs.readdirSync(path.join(dataDir, 'usage', 'runs')).length, 2);
});

test('times in the files are local', () => {
  assert.equal(localTime(new Date(2026, 0, 2, 3, 4, 5)), '2026-01-02 03:04:05');
});
