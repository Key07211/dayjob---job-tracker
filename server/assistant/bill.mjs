import { createHash } from 'node:crypto';
import { ASSISTANT_NAMES as ENGINE_NAMES } from '../jobs/scoring/models.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { PRICES_AS_OF, priceOf } from '../jobs/scoring/prices.mjs';
import { estimateTokens } from './prompt.mjs';

// 申请账单: what each application the assistant worked on cost in tokens, as CSV files Dayjob writes itself. No model
// takes part. The unit is the same as the feedback file's: one reply that worked on an application (a second reply on
// the same application, after the user answered a question, is a bill of its own with only its own steps, so the
// rows add up).
//
// <data>/usage/applications.csv                     one row per application run (APPLICATION_COLUMNS), append-only
// <data>/usage/runs/<day>_<company>_<run id>/steps.csv   one row per request to the model (STEP_COLUMNS)
// <data>/usage/runs/<day>_<company>_<run id>/tools.csv   one row per tool (TOOL_COLUMNS)
//
// The files are UTF-8 with a byte order mark (so Excel on Windows reads Chinese names right), lines end in CRLF,
// fields are quoted as RFC 4180 says. Times are local ("2026-11-30 07:38:26"), money is US dollars with 4 decimals
// and empty when the model has no price. They hold names (of the job, the site, the tools, the models) and numbers,
// never what a tool read or typed.
export const USAGE_FOLDER = 'usage';
export const APPLICATIONS_FILE = 'applications.csv';
export const RUNS_FOLDER = 'runs';
export const APPLICATION_COLUMNS = ['run_id', 'started_at', 'finished_at', 'company', 'job_title', 'site', 'outcome', 'engine', 'models', 'steps', 'input_tokens', 'cache_read_tokens',
  'cache_write_tokens', 'output_tokens', 'cost_usd', 'top_tool_1', 'top_tool_1_usd', 'top_tool_2', 'top_tool_2_usd', 'top_tool_3', 'top_tool_3_usd', 'prices_as_of'];
export const STEP_COLUMNS = ['step', 'at', 'model', 'tools', 'input_tokens', 'cache_read_tokens', 'cache_write_tokens', 'output_tokens', 'cost_usd', 'cumulative_usd'];
// basis: how result_tokens was got: counted (the API's free token count), estimated (from the result's length), or
// empty (an application from before Dayjob kept the size of results).
export const TOOL_COLUMNS = ['tool', 'calls', 'result_tokens', 'est_cost_usd', 'share', 'basis'];
const BOM = '﻿';
const EOL = '\r\n';
// Counting tool results with the API: at most this many requests for one run (one per tool, the largest first),
// all of them together given this long; at most this much text of one tool is held for it (the rest is shared by length).
export const COUNT = { requests: 6, timeoutMs: 8000, holdChars: 200000 };

// How an application ended, in the words of the language the app was in (from the outcome feedback.mjs gets).
export const OUTCOME_WORDS = {
  submitted: ['已投递', 'Sent'], unconfirmed: ['待核实', 'Unconfirmed'], 'needs-user': ['需要你处理', 'Needs you'], stopped: ['被停止', 'Stopped'],
  error: ['出错', 'Error'], failed: ['出错', 'Error'], skipped: ['已跳过', 'Skipped'], unclear: ['未说明', 'Unclear'],
  limit: ['到了上限', 'Limit'], window: ['窗口没显示', 'Window not shown'], interrupted: ['被关闭打断', 'Interrupted'], gone: ['工作已不在', 'Job gone'],
};

// ---------- CSV ----------
// One field. Text that Excel would take for a formula (= + - @ at its start) gets a ' in front, so a job title
// from a web page is shown and never run.
export function csvField(value) {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}
export const csvLine = values => `${values.map(csvField).join(',')}${EOL}`;
// A whole file: the mark, the header, the rows (each an object keyed by column).
export const csvText = (columns, rows) => `${BOM}${csvLine(columns)}${rows.map(row => csvLine(columns.map(column => row[column]))).join('')}`;

const pad = value => String(value).padStart(2, '0');
export const localDay = date => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
export const localTime = date => `${localDay(date)} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
const timeOf = value => { const date = value instanceof Date ? value : new Date(value); return Number.isNaN(date.getTime()) ? '' : localTime(date); };
export const usd = value => (typeof value === 'number' && Number.isFinite(value) ? value.toFixed(4) : '');
// A tool's or a model's name as the files show it: a name, or nothing.
const nameOf = value => (/^[\w.:/\[\]-]{1,100}$/.test(String(value || '')) ? String(value) : '');
const plain = (value, max) => { const line = String(value ?? '').replace(/\s+/g, ' ').trim(); return line.length > max ? line.slice(0, max) : line; };

// A part of a folder name Windows takes: none of \ / : * ? " < > | or control characters, no dot or space at the end,
// not a device name (CON, NUL, COM1, … also with an extension), at most `max` characters.
export function safeName(text, max = 40) {
  let name = Array.from(String(text ?? '').replace(/[\\/:*?"<>|\u0000-\u001f\u007f]+/g, '_').replace(/\s+/g, ' ').trim()).slice(0, max).join('');
  name = name.replace(/[. ]+$/g, '').replace(/^[. ]+/g, '');
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i.test(name)) name = `_${name}`;
  return name;
}
// Short, the same every time for the same reply, and different for every reply: from the conversation and the reply's time.
export const runIdOf = (conversationId, replyAt) => createHash('sha256').update(`${conversationId}\n${replyAt}`).digest('hex').slice(0, 10);
export const runFolderName = ({ startedAt, company, runId }) => `${localDay(startedAt instanceof Date ? startedAt : new Date(startedAt))}_${safeName(company) || 'job'}_${runId}`;

// ---------- what each tool cost (an estimate) ----------
const mainStep = step => !step.kind || step.kind === 'reply' || step.kind === 'compact';
// The prices a step paid: a model with long-prompt prices pays those when the step's whole prompt is over the line.
function pricesAt(step) {
  const price = priceOf(step.model, step.at, step.provider);
  if (!price) return null;
  const prompt = (step.inputTokens || 0) + (step.cacheReadTokens || 0) + (step.cacheWriteTokens || 0);
  return price.long && prompt > price.long.over ? price.long : price;
}
// The API bills steps, not tools: a tool costs through its result. The rule, for one call asked for by step s:
// - the next step of the reply (the first after s that is a request of the reply itself, not a step of another kind)
//   reads the result as new input: tokens × that step's price of new input, or of input written to the cache when
//   that step wrote to the cache (which is how an engine that caches the conversation sends a fresh result);
// - every later step of that same model reads it again from the cache: tokens × that step's cache-read price, until
//   the conversation is compacted (the compacting step reads it once more; the steps after it work from the summary).
// Within one reply nothing else takes a result out: the lean-context rule (engine-loop.mjs prune) cuts old page readings
// only when a new message comes after the cache ran out, never in the middle of a reply.
// 跑腿 (helper.mjs): a call the helper model asked for (its step is of kind 'helper') is read by that helper's own next
// step and carried by its later steps of the same run (step.run; without one, the helper steps that follow on one
// another with the same model), at the helper model's prices, and never by the main model, which reads only the
// result of browser_fill_plan itself.
// calls: [{ name, stepNo, tokens }]. Returns each call's estimate in dollars (null when the reading step's model has
// no price, or no step read it), in the same order.
export function callCosts(steps, calls) {
  const all = [...(steps || [])].sort((a, b) => a.n - b.n);
  const ordered = all.filter(mainStep);
  return calls.map(call => {
    const tokens = Number(call.tokens) || 0;
    const asker = all.find(step => step.n === (Number(call.stepNo) || 0));
    if (asker?.kind === 'helper') return helperCost(all, asker, tokens);
    const at = ordered.findIndex(step => step.n > (Number(call.stepNo) || 0));
    if (at < 0) return null;
    const reader = ordered[at];
    const first = pricesAt(reader);
    if (!first) return null;
    let cost = tokens * ((reader.cacheWriteTokens || 0) > 0 && first.write ? first.write : first.input);
    if (reader.kind !== 'compact') {
      for (const later of ordered.slice(at + 1)) {
        if (later.model !== reader.model) continue;
        const price = pricesAt(later);
        if (price) cost += tokens * price.read;
        if (later.kind === 'compact') break;
      }
    }
    return cost / 1e6;
  });
}
// A helper's call: the steps of the same helper run after the one that asked, the first reading it as new input and
// the others from the cache.
function helperCost(all, asker, tokens) {
  const mine = [];
  for (const step of all.slice(all.indexOf(asker) + 1)) {
    if (step.kind !== 'helper' || (asker.run ? step.run !== asker.run : step.model !== asker.model)) break;
    mine.push(step);
  }
  const [reader, ...later] = mine;
  const first = reader ? pricesAt(reader) : null;
  if (!first) return null;
  let cost = tokens * ((reader.cacheWriteTokens || 0) > 0 && first.write ? first.write : first.input);
  for (const step of later) {
    const price = pricesAt(step);
    if (price) cost += tokens * price.read;
  }
  return cost / 1e6;
}
// The tools of a run, dearest first: calls, result tokens, the estimate, its share of all tools' estimates, basis.
// calls: [{ name, stepNo, tokens, basis }]; tokens null for an application from before sizes were kept.
export function toolRows(steps, calls) {
  const costs = callCosts(steps, calls.map(call => ({ ...call, tokens: call.tokens || 0 })));
  const byName = new Map();
  calls.forEach((call, index) => {
    const name = nameOf(call.name) || 'other';
    const row = byName.get(name) || { tool: name, calls: 0, tokens: null, cost: null, bases: new Set() };
    row.calls += 1;
    if (typeof call.tokens === 'number') row.tokens = (row.tokens || 0) + call.tokens;
    if (typeof call.tokens === 'number' && typeof costs[index] === 'number') row.cost = (row.cost || 0) + costs[index];
    if (call.basis) row.bases.add(call.basis);
    byName.set(name, row);
  });
  const all = [...byName.values()];
  const total = all.reduce((sum, row) => sum + (row.cost || 0), 0);
  return all.map(row => ({ tool: row.tool, calls: row.calls, tokens: row.tokens, cost: row.cost, share: typeof row.cost === 'number' && total > 0 ? row.cost / total : null,
    basis: row.bases.has('estimated') ? 'estimated' : row.bases.has('counted') ? 'counted' : '' }))
    .sort((a, b) => (b.cost ?? -1) - (a.cost ?? -1) || (b.tokens ?? -1) - (a.tokens ?? -1) || a.tool.localeCompare(b.tool));
}

// ---------- a bill ----------
// input: { runId, startedAt, finishedAt, company, title, site, outcome, engine, steps: [{ n, at, kind?, model, tools,
// inputTokens, cacheReadTokens, cacheWriteTokens, outputTokens, cost }], calls: [{ name, stepNo, tokens, basis }], english }.
// Returns the three files' rows and the summary the chat shows.
export function buildBill(input) {
  const steps = [...(input.steps || [])].sort((a, b) => a.n - b.n);
  const sum = key => steps.reduce((total, step) => total + (Number(step[key]) || 0), 0);
  const priced = steps.filter(step => typeof step.cost === 'number');
  const cost = priced.length && priced.length === steps.length ? priced.reduce((total, step) => total + step.cost, 0) : null;
  const models = [...new Set(steps.map(step => nameOf(step.model)).filter(Boolean))];
  const engines = [...new Set([input.engine, ...steps.map(step => step.provider)].filter(Boolean))];
  const tools = toolRows(steps, input.calls || []);
  const top = tools.filter(row => typeof row.cost === 'number' && row.cost > 0).slice(0, 3);
  const outcome = OUTCOME_WORDS[input.outcome] ? OUTCOME_WORDS[input.outcome][input.english ? 1 : 0] : '';
  const company = plain(input.company, 160);
  const application = {
    run_id: input.runId, started_at: timeOf(input.startedAt), finished_at: timeOf(input.finishedAt), company, job_title: plain(input.title, 240), site: plain(input.site, 120),
    outcome, engine: engines.map(id => ENGINE_NAMES[id] || nameOf(id)).join(';'), models: models.join(';'), steps: steps.length,
    input_tokens: sum('inputTokens'), cache_read_tokens: sum('cacheReadTokens'), cache_write_tokens: sum('cacheWriteTokens'), output_tokens: sum('outputTokens'), cost_usd: usd(cost),
    prices_as_of: PRICES_AS_OF,
  };
  for (let index = 0; index < 3; index += 1) {
    application[`top_tool_${index + 1}`] = top[index]?.tool || '';
    application[`top_tool_${index + 1}_usd`] = usd(top[index]?.cost);
  }
  let running = 0;
  const stepRows = steps.map(step => {
    running = running == null || step.cost == null ? null : running + step.cost;
    return { step: step.n, at: timeOf(step.at), model: nameOf(step.model), tools: (step.tools || []).map(nameOf).filter(Boolean).join(';'),
      input_tokens: Number(step.inputTokens) || 0, cache_read_tokens: Number(step.cacheReadTokens) || 0, cache_write_tokens: Number(step.cacheWriteTokens) || 0,
      output_tokens: Number(step.outputTokens) || 0, cost_usd: usd(step.cost), cumulative_usd: usd(running) };
  });
  const toolLines = tools.map(row => ({ tool: row.tool, calls: row.calls, result_tokens: row.tokens ?? '', est_cost_usd: usd(row.cost), share: usd(row.share), basis: row.basis }));
  const folder = runFolderName({ startedAt: input.startedAt, company, runId: input.runId });
  const summary = { runId: input.runId, company, job: application.job_title, steps: steps.length, cost, engine: input.engine || null, folder,
    ...(!input.engine?.endsWith('-cli') && engines.some(id => id.endsWith('-cli')) ? { estimated: true } : {}),
    top: top.map(row => ({ tool: row.tool, cost: row.cost })) };
  return { application, steps: stepRows, tools: toolLines, folder, summary };
}

// ---------- result sizes ----------
// What a tool result came to: counted with the API (one request per tool name, that tool's results together, the
// total then shared among its calls by length), or estimated from the length. Never throws and never waits longer
// than timeoutMs; whatever was not counted in time is estimated.
// calls: [{ id, name, chars, tokens (the estimate) }]; held: Map id -> the result's text (only while counting).
const counters = new WeakMap();
async function countedRequest(counter, options) {
  let gate = counters.get(counter);
  if (!gate) { gate = { active: 0, waiting: [] }; counters.set(counter, gate); }
  const { signal } = options;
  if (gate.active >= 2) {
    await new Promise((resolve, reject) => {
      const ready = () => { signal.removeEventListener('abort', stop); resolve(); };
      const stop = () => { gate.waiting.splice(gate.waiting.indexOf(ready), 1); reject(signal.reason); };
      gate.waiting.push(ready);
      signal.addEventListener('abort', stop, { once: true });
    });
  } else gate.active++;
  try { signal.throwIfAborted(); return await counter.count(options); }
  finally {
    if (gate.waiting.length) gate.waiting.shift()();
    else gate.active--;
  }
}

export async function measure(calls, { signal, held = new Map(), counter = null, model = '', requests = COUNT.requests, timeoutMs = COUNT.timeoutMs, log = () => {} } = {}) {
  const sized = calls.map(call => ({ ...call, basis: 'estimated' }));
  if (!counter || !held.size || signal?.aborted) return sized;
  const groups = new Map();
  for (const call of sized) {
    const text = held.get(call.id);
    const group = groups.get(call.name) || { name: call.name, texts: [], heldChars: 0, chars: 0, calls: [] };
    group.calls.push(call);
    group.chars += Number(call.chars) || 0;
    if (typeof text === 'string') { group.texts.push(text); group.heldChars += text.length; }
    groups.set(call.name, group);
  }
  const chosen = [...groups.values()].filter(group => group.heldChars > 0).sort((a, b) => b.chars - a.chars).slice(0, requests);
  const controller = new AbortController();
  let timer;
  let stop;
  const deadline = new Promise(resolve => {
    stop = () => { controller.abort(); resolve('late'); };
    timer = setTimeout(stop, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
  });
  const counted = new Map();
  const asks = chosen.map(async group => {
    try {
      const tokens = await countedRequest(counter, { model, text: group.texts.join('\n'), signal: controller.signal });
      if (Number.isFinite(tokens) && tokens > 0 && !controller.signal.aborted) counted.set(group.name, tokens);
    } catch (error) { log(`[dayjob] assistant: could not count the results of ${group.name}: ${error.message}`); }
  });
  try { await Promise.race([Promise.all(asks), deadline]); }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
    controller.abort();
  }
  for (const group of chosen) {
    const tokens = counted.get(group.name);
    if (!tokens) continue;
    // The text held may be only part of what the tool returned: what was counted stands for its length.
    const perChar = tokens / group.heldChars;
    for (const call of group.calls) Object.assign(call, { tokens: Math.round((Number(call.chars) || 0) * perChar), basis: 'counted' });
  }
  return sized;
}
// Keeps tool results for counting, at most holdChars of each tool. Returns { hold(id, name, text), held }.
export function holder(holdChars = COUNT.holdChars) {
  const held = new Map();
  const used = new Map();
  return { held, hold(id, name, text) {
    const have = used.get(name) || 0;
    if (typeof text !== 'string' || have >= holdChars) return;
    const piece = text.slice(0, holdChars - have);
    held.set(id, piece);
    used.set(name, have + piece.length);
  } };
}
// The size of a result as the tool record keeps it: its length, and the tokens that length is estimated at.
export const sizeOf = text => ({ resultChars: String(text || '').length, resultTokens: estimateTokens(text) });

// ---------- the files ----------
// dir: <data>/usage, or null to write nothing (a database in memory). english: () => whether the app is in English.
export function createBills({ dir = null, english = () => false, now = () => new Date(), log = console.warn, timeoutMs = COUNT.timeoutMs, requests = COUNT.requests } = {}) {
  const header = csvLine(APPLICATION_COLUMNS);
  // applications.csv, or, when its header is not today's, the first applications-N.csv that has today's or is new.
  function ledger() {
    for (let index = 1; index < 1000; index += 1) {
      const file = path.join(dir, index === 1 ? APPLICATIONS_FILE : `applications-${index}.csv`);
      let head = null;
      try {
        const fd = fs.openSync(file, 'r');
        try {
          const buffer = Buffer.alloc(header.length * 4 + 8);
          const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
          head = buffer.subarray(0, read).toString('utf8').replace(/^﻿/, '');
        } finally { fs.closeSync(fd); }
      } catch { return { file, fresh: true }; }
      if (!head) return { file, fresh: true };
      if (head.startsWith(header)) return { file, fresh: false };
    }
    throw new Error('Too many application lists with other columns.');
  }
  // Writes one bill: the run's folder with its two files, then the row (with the header only when the file is new).
  function write(bill) {
    if (!dir) return false;
    const folder = path.join(dir, RUNS_FOLDER, bill.folder);
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(folder, 'steps.csv'), csvText(STEP_COLUMNS, bill.steps), 'utf8');
    fs.writeFileSync(path.join(folder, 'tools.csv'), csvText(TOOL_COLUMNS, bill.tools), 'utf8');
    const { file, fresh } = ledger();
    fs.appendFileSync(file, `${fresh ? `${BOM}${header}` : ''}${csvLine(APPLICATION_COLUMNS.map(column => bill.application[column]))}`, 'utf8');
    return true;
  }

  // A run that is over. input: as buildBill takes it, but calls carry { id, name, stepNo, chars, tokens } (the
  // estimate); counting: { counter, model, held } when the results are to be counted with the API. Returns the
  // summary for the chat at once when there is nothing to count, else a promise of it, which never rejects.
  function settle(input, counting = null) {
    const finish = calls => {
      const bill = buildBill({ ...input, calls, english: english() });
      try { write(bill); } catch (error) { log(`[dayjob] assistant: could not write the token bill: ${error.message}`); return null; }
      return dir ? bill.summary : null;
    };
    const estimated = () => (input.calls || []).map(call => ({ ...call, basis: 'estimated' }));
    if (!counting?.counter || !counting.held?.size) return finish(estimated());
    return measure(input.calls || [], { ...counting, timeoutMs, requests, log }).catch(() => estimated()).then(finish);
  }

  // 以前的申请: once, the applications already in the step log get rows and their steps.csv, as far as the log tells:
  // grouped by conversation and reply, only replies with a job; company, title and site from the posting if it is still
  // there; use the confirmed or unconfirmed state when a record exists, else no outcome; tools with their calls only.
  // Run ids already in the list are left alone. Returns how many rows were added, or null when it ran before.
  function backfill({ db, repo }) {
    if (!dir || repo.getMeta('usageBackfill')) return null;
    const known = new Set();
    try {
      for (const name of fs.readdirSync(dir).filter(item => /^applications(-\d+)?\.csv$/.test(item))) {
        for (const line of fs.readFileSync(path.join(dir, name), 'utf8').split(/\r?\n/).slice(1)) if (line) known.add(line.split(',')[0]);
      }
    } catch { /* nothing written yet */ }
    const rows = db.prepare(`SELECT id, at, conversation_id, reply_at, step, kind, posting_id, provider, model, tools, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, cost_usd
      FROM assistant_steps s WHERE EXISTS (SELECT 1 FROM assistant_steps p WHERE p.conversation_id = s.conversation_id AND p.reply_at = s.reply_at AND p.posting_id IS NOT NULL)
      ORDER BY conversation_id, reply_at, step, id`);
    let added = 0;
    let group = null;
    const flush = () => {
      if (!group) return;
      const runId = runIdOf(group.conversationId, group.replyAt);
      if (known.has(runId)) return;
      const posting = repo.getPosting(group.postingId);
      let site = '';
      try { site = new URL(posting?.applyUrl || posting?.jobUrl || '').host; } catch { /* no link */ }
      const tracked = repo.applicationForPosting(group.postingId);
      const outcome = !tracked ? null : tracked.toCheckAt ? 'unconfirmed' : 'submitted';
      const calls = group.steps.flatMap(step => step.tools.map(name => ({ name, stepNo: step.n, tokens: null, basis: '' })));
      const bill = buildBill({ runId, startedAt: group.replyAt, finishedAt: group.steps.at(-1).at, company: posting?.company || '', title: posting?.title || '', site,
        outcome, engine: group.provider, steps: group.steps, calls, english: english() });
      write(bill);
      known.add(runId);
      added += 1;
    };
    for (const row of rows.iterate()) {
      if (!group || group.conversationId !== row.conversation_id || group.replyAt !== row.reply_at) {
        flush();
        group = { conversationId: row.conversation_id, replyAt: row.reply_at, postingId: null, provider: row.provider, steps: [] };
      }
      if (row.posting_id) group.postingId = row.posting_id;
      group.steps.push({ n: row.step, provider: row.provider, at: row.at, ...(row.kind && row.kind !== 'reply' ? { kind: row.kind } : {}), model: row.model, tools: row.tools ? row.tools.split(',') : [],
        inputTokens: row.input_tokens || 0, outputTokens: row.output_tokens || 0, cacheReadTokens: row.cache_read_tokens || 0, cacheWriteTokens: row.cache_write_tokens || 0,
        cost: typeof row.cost_usd === 'number' ? row.cost_usd : null });
    }
    flush();
    repo.setMeta('usageBackfill', { at: now().toISOString(), rows: added });
    return added;
  }

  return { folder: dir, write, settle, backfill };
}
