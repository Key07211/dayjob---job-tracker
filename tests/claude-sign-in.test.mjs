import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { EventEmitter } from 'node:events';
import { PassThrough, Writable } from 'node:stream';
import { createSignInState, isSignedOut, readAuthStatus, SIGNED_OUT_SENTENCE } from '../server/claude-sign-in.mjs';
import { createClaudeAuth, createClaudeCliProvider } from '../server/jobs/scoring/claude-cli.mjs';
import { createScorer } from '../server/jobs/scoring/index.mjs';
import { createApp } from '../server/app.mjs';
import { posting } from '../server/jobs/normalize.mjs';
import { memoryRepo } from './helpers.mjs';

const require = createRequire(import.meta.url);
const { commandText, launchSignIn, windowsLaunch } = require('../desktop/claude-login.cjs');

// The line Claude Code printed on the user's computer on 2026-12-18, for every call.
const PC_LINE = 'Failed to authenticate: OAuth session expired and could not be refreshed';
const RESULT = { score: 78, verdict: 'good', summary: 'ok', strengths: [], gaps: [], missing_keywords: [] };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

// Claude Code as a stand-in: each call answers with what reply() gives for that call.
function fakeSpawn(reply) {
  const calls = [];
  const spawn = (command, args) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.kill = () => {};
    child.stdin = new Writable({ write(_chunk, _encoding, done) { done(); } });
    child.stdin.on('finish', () => {
      const answer = reply(calls.length);
      calls.push({ command, args });
      setImmediate(() => { child.stdout.end(answer.stdout || ''); child.stderr.end(answer.stderr || ''); setImmediate(() => child.emit('close', answer.code ?? 0)); });
    });
    return child;
  };
  return { spawn, calls };
}
const signedOutReply = () => ({ code: 1, stdout: JSON.stringify({ type: 'result', is_error: true, result: PC_LINE }) });
const scoreReply = () => ({ stdout: JSON.stringify({ type: 'result', is_error: false, structured_output: RESULT }) });
const found = async () => ({ available: true, command: 'claude', version: '2.1.307 (Claude Code)' });

test('the signed-out test knows the expired sign-in and the old words, and nothing else', () => {
  for (const line of [PC_LINE, `Claude Code: ${PC_LINE}`, 'Invalid API key · Please run /login', 'Not logged in · Please run /login',
    'OAuth token has expired. Please obtain a new token or refresh your existing token.', 'API Error: 401 {"type":"error","error":{"type":"authentication_error"}}', SIGNED_OUT_SENTENCE]) {
    assert.ok(isSignedOut(line), line);
  }
  for (const line of ['API Error: 429 rate limit reached', 'Claude Code exited with 1: timeout', 'API Error: 529 Overloaded', 'Request was aborted.', '', null]) {
    assert.ok(!isSignedOut(line), String(line));
  }
});

test('auth status is read as signed in, signed out or not known', () => {
  assert.deepEqual(readAuthStatus('{"loggedIn": true, "configDirectory": "/home/u/.claude"}'), { loggedIn: true, folder: '/home/u/.claude' });
  assert.deepEqual(readAuthStatus('{"loggedIn": false}'), { loggedIn: false, folder: null });
  assert.equal(readAuthStatus('Claude configuration file not found\n{"loggedIn": true}').loggedIn, true, 'warnings before the JSON');
  assert.equal(readAuthStatus('Usage: claude [options] [command] [prompt]').loggedIn, null, 'an old Claude Code');
  assert.equal(readAuthStatus('{"loggedIn": "yes"}').loggedIn, null);
  assert.equal(readAuthStatus('{ not json').loggedIn, null);
  assert.equal(readAuthStatus('').loggedIn, null);
});

test('Claude Code is asked auth status only when it has it, and the mark follows its credentials', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-auth-'));
  try {
    const runs = [];
    let help = 'Usage: claude auth [options] [command]\n\nManage authentication\n\nCommands:\n  login [options]   Sign in\n  status [options]  Show authentication status\n';
    const run = (command, args, _options, done) => {
      runs.push(args.join(' '));
      if (args[1] === '--help') done(null, help, '');
      else done(null, JSON.stringify({ loggedIn: true, configDirectory: dir }), '');
    };
    const auth = createClaudeAuth({ getSettings: () => ({ ai: { claudeCommand: '' } }), detect: found, run });
    fs.writeFileSync(path.join(dir, '.credentials.json'), '{}');
    const first = await auth.status();
    assert.equal(first.loggedIn, true);
    assert.deepEqual(await auth.loginPlan(), { command: 'claude', args: ['auth', 'login'], typeLogin: false });
    assert.equal((await auth.status()).mark, first.mark, 'nothing changed');
    fs.utimesSync(path.join(dir, '.credentials.json'), new Date(), new Date(Date.now() + 60000));
    assert.notEqual((await auth.status()).mark, first.mark, 'a new sign-in writes the credentials');
    assert.equal(runs.filter(item => item === 'auth --help').length, 1, 'help is read once');
    // An old Claude Code: top-level help, no auth commands; it is never asked auth status.
    help = 'Usage: claude [options] [command] [prompt]\n\nClaude Code - starts an interactive session by default\n';
    const old = createClaudeAuth({ getSettings: () => ({ ai: { claudeCommand: '' } }), detect: found, run });
    runs.length = 0;
    assert.deepEqual(await old.status(), { loggedIn: null, mark: '' });
    assert.deepEqual(await old.loginPlan(), { command: 'claude', args: [], typeLogin: true });
    assert.deepEqual(runs, ['auth --help']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the state: one notice per spell, cleared by an answer or a new sign-in, not by a status that never changed', async () => {
  let answer = { loggedIn: true, mark: 'm1' };
  const notices = [];
  const signedIn = [];
  const state = createSignInState({ check: async () => answer, notify: event => notices.push(event), onSignedIn: event => signedIn.push(event) });
  assert.equal(await state.check({ refresh: true }), true);
  assert.equal(state.failed({ by: 'score' }), true);
  assert.equal(state.failed({ by: 'skills' }), false, 'the same spell');
  assert.equal(notices.length, 1);
  assert.equal(state.view().signedOut, true);
  assert.equal(state.view().by, 'score');
  assert.equal(state.view().userTriedAt, null, 'a background run');
  state.failed({ by: 'score', user: true });
  assert.ok(state.view().userTriedAt);
  // Claude Code says loggedIn with the sign-in that has expired: that alone does not end it.
  await state.check({ refresh: true });
  assert.equal(state.signedOut, true);
  answer = { loggedIn: true, mark: 'm2' };
  await state.check({ refresh: true });
  assert.equal(state.signedOut, false, 'a new sign-in');
  assert.deepEqual(signedIn, [{ by: 'check' }]);
  // auth status itself says signed out: a spell of its own, ended by the next signed in.
  answer = { loggedIn: false, mark: 'x' };
  await state.check({ refresh: true });
  assert.equal(state.view().by, 'check');
  assert.equal(notices.length, 2);
  answer = { loggedIn: null, mark: '' };
  await state.check({ refresh: true });
  assert.equal(state.signedOut, true, 'not known is not signed in');
  answer = { loggedIn: true, mark: 'x' };
  await state.check({ refresh: true });
  assert.equal(state.signedOut, false);
  // Another Claude Code chosen in Settings while it is out: its own first answer is no new sign-in.
  answer = { loggedIn: true, mark: 'a', source: 'first' };
  await state.check({ refresh: true });
  state.failed({ by: 'score' });
  answer = { loggedIn: true, mark: 'b', source: 'second' };
  await state.check({ refresh: true });
  assert.equal(state.signedOut, true, 'another Claude Code');
  answer = { loggedIn: true, mark: 'c', source: 'second' };
  await state.check({ refresh: true });
  assert.equal(state.signedOut, false, 'a new sign-in of that one');
  // Any answer from Claude Code ends a spell.
  state.failed({ by: 'assistant' });
  state.answered();
  assert.equal(state.signedOut, false);
  assert.equal(notices.length, 4);
  assert.equal(signedIn.at(-1).by, 'answer');
});

test('the PC on 12-18: calls fail, auth status says not logged in, then logged in: over, whatever the mark', async () => {
  let answer = { loggedIn: true, mark: 'm', source: 'claude' };
  const signedIn = [];
  const state = createSignInState({ check: async () => answer, onSignedIn: event => signedIn.push(event) });
  await state.check({ refresh: true });
  state.failed({ by: 'score' });
  answer = { loggedIn: false, mark: 'm', source: 'claude' };
  await state.check({ refresh: true });
  assert.equal(state.signedOut, true);
  assert.equal(state.mayTry({ user: true }), false, 'no call while Claude Code says it is signed out');
  answer = { loggedIn: true, mark: 'm', source: 'claude' };
  await state.check({ refresh: true });
  assert.equal(state.signedOut, false, 'false to true is a new sign-in');
  assert.deepEqual(signedIn, [{ by: 'check' }]);
  // The call fails first and the check lands after it, saying false: the same.
  state.failed({ by: 'score' });
  answer = { loggedIn: false, mark: 'm', source: 'claude' };
  await state.check({ refresh: true });
  answer = { loggedIn: true, mark: 'm', source: 'claude' };
  state.watch();
  await state.check({ refresh: true });
  assert.equal(state.signedOut, false);
  assert.equal(state.view().phase, 'signed-in');
});

test('when the check cannot show it, a call goes through: the user\'s press at once, a background run after 30 minutes', () => {
  let time = 1000;
  const state = createSignInState({ now: () => time });
  state.failed({ by: 'score' });
  assert.equal(state.mayTry(), false, 'not at once in the background');
  assert.equal(state.mayTry({ user: true }), true, 'the user\'s own press');
  time += 29 * 60 * 1000;
  assert.equal(state.mayTry(), false);
  time += 60 * 1000;
  assert.equal(state.mayTry(), true, '30 minutes after the last failed call');
  state.failed({ by: 'score' });
  assert.equal(state.mayTry(), false, 'a failed try waits again');
});

test('after the press the state waits for the sign-in, and says when five minutes pass without one', async () => {
  let answer = { loggedIn: true, mark: 'old' };
  const state = createSignInState({ check: async () => answer, pollMs: 5, watchMs: 40 });
  state.failed({ by: 'score' });
  await wait(10);
  state.watch();
  assert.equal(state.view().phase, 'waiting');
  await wait(15);
  assert.equal(state.signedOut, true);
  answer = { loggedIn: true, mark: 'new' };
  await wait(30);
  assert.equal(state.signedOut, false);
  assert.equal(state.view().phase, 'signed-in');
  answer = { loggedIn: true, mark: 'new' };
  state.failed({ by: 'score' });
  await wait(10);
  state.watch();
  await wait(80);
  assert.equal(state.view().phase, 'timeout');
  assert.equal(state.signedOut, true);
});

test('a batch of 38 against a signed-out Claude Code tries one, and ends with the sentence', async () => {
  const { repo } = memoryRepo();
  const ids = [];
  for (let index = 1; index <= 38; index += 1) ids.push(repo.upsertPosting(posting({ site: 'linkedin', externalId: String(index), title: `Job ${index}`, company: 'Acme', jobUrl: `https://www.linkedin.com/jobs/view/${index}` })).id);
  repo.addResume({ name: 'r', mime: 'text/plain', size: 1, text: 'resume' });
  const { spawn, calls } = fakeSpawn(signedOutReply);
  const notices = [];
  const signIn = createSignInState({ notify: event => notices.push(event) });
  const scorer = createScorer({ repo, log: () => {}, signIn, providers: ({ getSettings }) => ({ 'claude-cli': createClaudeCliProvider({ getSettings, spawn, detect: found, signIn }) }) });
  const result = await scorer.scoreBatch(ids, { limit: 38 });
  assert.equal(calls.length, 1);
  assert.equal(result.failed, 1);
  assert.equal(result.skipped, 37);
  assert.equal(result.reason, SIGNED_OUT_SENTENCE);
  assert.equal(result.signedOut, true);
  assert.equal(notices.length, 1);
  const status = await scorer.status();
  assert.equal(status.available, false);
  assert.equal(status.signedOut, true);
  // The next batch is not started at all, and asking (skills, letters, the helper) says the same sentence.
  assert.equal((await scorer.scoreBatch(ids, { limit: 38 })).signedOut, true);
  await assert.rejects(scorer.ask({ kind: 'skills', system: 's', prompt: 'p', schema: {} }), error => error.signedOut && error.message === SIGNED_OUT_SENTENCE);
  assert.equal(calls.length, 1);
});

test('a mark that never changes: the user\'s press and a run 30 minutes later each make one call, and an answer ends it', async () => {
  const { repo } = memoryRepo();
  const ids = [];
  for (let index = 1; index <= 5; index += 1) ids.push(repo.upsertPosting(posting({ site: 'linkedin', externalId: String(index), title: `Job ${index}`, company: 'Acme', jobUrl: `https://www.linkedin.com/jobs/view/${index}` })).id);
  repo.addResume({ name: 'r', mime: 'text/plain', size: 1, text: 'resume' });
  let out = true;
  let time = Date.parse('2026-12-18T05:00:00Z');
  const { spawn, calls } = fakeSpawn(() => (out ? signedOutReply() : scoreReply()));
  const notices = [];
  // An old Claude Code: its check never knows (null).
  const signIn = createSignInState({ now: () => time, notify: event => notices.push(event), check: async () => ({ loggedIn: null, mark: '' }) });
  const scorer = createScorer({ repo, log: () => {}, signIn, providers: ({ getSettings }) => ({ 'claude-cli': createClaudeCliProvider({ getSettings, spawn, detect: found, signIn }) }) });
  await scorer.scoreBatch(ids, { limit: 5 });
  assert.equal(calls.length, 1);
  assert.equal((await scorer.scoreBatch(ids, { limit: 5 })).signedOut, true);
  assert.equal(calls.length, 1, 'a background run right after: no call');
  assert.equal((await scorer.scoreBatch(ids, { limit: 5, user: true })).signedOut, true);
  assert.equal(calls.length, 2, 'the user\'s press: one call, which fails');
  assert.equal(notices.length, 1, 'still the same spell');
  time += 31 * 60 * 1000;
  out = false;
  const back = await scorer.scoreBatch(ids, { limit: 5 });
  assert.equal(back.scored, 5, 'half an hour later the run goes through, the first call answers and the rest follow');
  assert.equal(signIn.signedOut, false);
});

test('the app: status says signed out, one notification, and the left postings are scored after the sign-in', async () => {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob-dist-'));
  let out = true;
  let auth = { loggedIn: true, mark: 'before' };
  const { spawn, calls } = fakeSpawn(() => (out ? signedOutReply() : scoreReply()));
  const notices = [];
  const app = await createApp({ dataDir: ':memory:', startScheduler: false, distDir, log: () => {}, notify: item => notices.push(item),
    detectJobspy: async () => ({ available: false }),
    claudeAuth: { status: async () => auth, loginPlan: async () => ({ command: 'claude', args: ['auth', 'login'], typeLogin: false }) },
    providers: ({ getSettings, signIn }) => ({ 'claude-cli': createClaudeCliProvider({ getSettings, spawn, detect: found, signIn }) }) });
  const url = await app.listen(0);
  try {
    const { repo } = app;
    repo.addResume({ name: 'r', mime: 'text/plain', size: 1, text: 'resume' });
    for (let index = 1; index <= 4; index += 1) repo.upsertPosting(posting({ site: 'linkedin', externalId: String(index), title: `Job ${index}`, company: 'Acme', jobUrl: `https://www.linkedin.com/jobs/view/${index}` }));
    await app.scorer.status(true);
    const result = await app.scorer.scoreBatch();
    assert.equal(result.signedOut, true);
    assert.equal(calls.length, 1);
    assert.equal(app.claudeSignIn.view().signedOut, true);
    assert.equal(notices.filter(item => item.kind === 'claude-signed-out').length, 1);
    assert.equal(notices.filter(item => item.kind === 'error').length, 0, 'no second notice for the same spell');
    assert.match(notices[0].title, /Claude Code/);
    // The press: the plan is Dayjob's own; then the sign-in comes back and the four postings are scored.
    assert.deepEqual(await app.claudeSignIn.plan(), { command: 'claude', args: ['auth', 'login'], typeLogin: false });
    out = false;
    auth = { loggedIn: true, mark: 'after' };
    await app.claudeSignIn.state.check({ refresh: true });
    assert.equal(app.claudeSignIn.view().signedOut, false);
    for (let index = 0; index < 50 && repo.unscoredPostingIds(10).length; index += 1) await wait(20);
    assert.equal(repo.unscoredPostingIds(10).length, 0, 'the postings left are scored');
    // 重新检测 when the check knows nothing new: one posting goes to a real call as the user's press.
    out = true;
    repo.upsertPosting(posting({ site: 'linkedin', externalId: '9', title: 'Job 9', company: 'Acme', jobUrl: 'https://www.linkedin.com/jobs/view/9' }));
    await app.scorer.scoreBatch();
    assert.equal(app.claudeSignIn.view().signedOut, true);
    const before = calls.length;
    out = false;
    const { csrfToken } = await (await fetch(`${url}/api/bootstrap`)).json();
    const checked = await (await fetch(`${url}/api/claude/check`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-dayjob-token': csrfToken }, body: '{}' })).json();
    assert.equal(calls.length, before + 1);
    assert.equal(checked.signedOut, false);
  } finally {
    await app.close();
    fs.rmSync(distDir, { recursive: true, force: true });
  }
});

test('the terminal is built from the found path: spaces, a .cmd shim, unsafe characters, no auth login', async () => {
  const file = 'C:\\Users\\Some One\\AppData\\Roaming\\Dayjob\\claude-sign-in.cmd';
  const exe = windowsLaunch({ command: 'C:\\Users\\Some One\\.local\\bin\\claude.exe', args: ['auth', 'login'], file });
  assert.match(exe.script, /^"C:\\Users\\Some One\\\.local\\bin\\claude\.exe" auth login\r$/m);
  assert.deepEqual(exe.args.slice(0, 3), ['/d', '/s', '/c']);
  assert.equal(exe.args[3], `"start "Claude Code" cmd.exe /d /s /k ""${file}"""`);
  const minimized = windowsLaunch({ command: 'claude.exe', file, minimized: true });
  assert.equal(minimized.args[3], exe.args[3].replace(' cmd.exe', ' /min cmd.exe'));
  const shim = windowsLaunch({ command: 'C:\\Users\\Some One\\AppData\\Roaming\\npm\\claude.cmd', args: ['auth', 'login'], file, stay: false });
  assert.match(shim.script, /^call "C:\\Users\\Some One\\AppData\\Roaming\\npm\\claude\.cmd" auth login\r$/m);
  assert.match(shim.args[3], / \/c ""/, 'the test window closes again');
  assert.doesNotMatch(shim.args[3], /\/min\b/);
  for (const bad of ['C:\\R&D\\claude.exe', 'C:\\100%\\claude.exe', 'C:\\a^b\\claude.exe', 'C:\\wow!\\claude.exe', 'C:\\"x"\\claude.exe']) {
    assert.deepEqual(windowsLaunch({ command: bad, args: ['auth', 'login'], file }), { refused: true }, bad);
  }
  assert.deepEqual(windowsLaunch({ command: 'claude.exe', args: [], file: 'C:\\R&D\\x.cmd' }), { refused: true }, 'the batch file\'s own folder');
  const typed = windowsLaunch({ command: 'claude.exe', args: [], typeLogin: true, file });
  assert.match(typed.script, /Type \/login/);
  assert.match(typed.script, /^"claude\.exe"\r$/m);
  // A refused path, and any other system: nothing is started, the command is there to copy.
  let spawned = 0;
  const refused = await launchSignIn({ command: 'C:\\R&D\\claude.exe', args: ['auth', 'login'] }, { platform: 'win32', file, spawn: () => { spawned += 1; }, write: () => {} });
  assert.deepEqual(refused, { launched: false, refused: true, copy: 'C:\\R&D\\claude.exe auth login' });
  assert.deepEqual(await launchSignIn({ command: '/home/u/.local/bin/claude', args: ['auth', 'login'] }, { platform: 'linux', spawn: () => { spawned += 1; } }), { launched: false, copy: '/home/u/.local/bin/claude auth login' });
  assert.equal(spawned, 0);
  assert.equal(commandText({ command: 'C:\\Users\\Some One\\claude.exe', args: ['auth', 'login'] }, 'win32'), '"C:\\Users\\Some One\\claude.exe" auth login');
  let given = null;
  const written = {};
  const child = () => { const made = new EventEmitter(); made.unref = () => {}; return made; };
  const launched = await launchSignIn({ command: 'C:\\Users\\Some One\\claude.exe', args: ['auth', 'login'] }, { platform: 'win32', file,
    write: (name, text) => { written[name] = text; }, spawn: (command, args, options) => { given = { command, args, options }; const made = child(); setImmediate(() => made.emit('spawn')); return made; } });
  assert.equal(launched.launched, true);
  assert.deepEqual(given.args, exe.args);
  assert.match(written[file], /^@echo off\r\nchcp 65001 >nul\r\n/, 'a UTF-8 file read as UTF-8');
  // cmd.exe that could not start: not launched, the command to copy.
  const broken = await launchSignIn({ command: 'C:\\Users\\Some One\\claude.exe', args: ['auth', 'login'] }, { platform: 'win32', file, write: () => {},
    spawn: () => { const made = child(); setImmediate(() => made.emit('error', new Error('ENOENT'))); return made; } });
  assert.deepEqual(broken, { launched: false, failed: true, copy: '"C:\\Users\\Some One\\claude.exe" auth login' });
  assert.ok(written[file].includes('auth login'));
  assert.equal(given.options.windowsVerbatimArguments, true);
  assert.equal(given.options.detached, true);
});

// The real launcher on Windows: a stand-in claude.cmd in a folder with a space writes the arguments it got.
test('on Windows the terminal really runs claude auth login', { skip: process.platform !== 'win32' }, async () => {
  // A folder with a space and a Chinese name, as a user name can be.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dayjob 登录 '));
  try {
    const claude = path.join(dir, 'claude.cmd');
    const said = path.join(dir, 'said.txt');
    fs.writeFileSync(claude, '@echo off\r\necho %*> "%~dp0said.txt"\r\n');
    const result = await launchSignIn({ command: claude, args: ['auth', 'login'] }, { platform: 'win32', file: path.join(dir, 'claude-sign-in.cmd'), stay: false, minimized: true });
    assert.equal(result.launched, true);
    for (let index = 0; index < 150 && !fs.existsSync(said); index += 1) await wait(200);
    assert.equal(fs.readFileSync(said, 'utf8').trim(), 'auth login');
  } finally {
    await wait(1000);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
