// Node child for the subscription CLI tests. No network or real CLI involved.
const fs = require('node:fs');
const path = require('node:path');
const [mode, ...args] = process.argv.slice(2);
const home = process.env.HOME;
const login = args.join(' ') === 'login --status';
if (!home || home !== process.env.USERPROFILE || (!login && home !== process.cwd()) ||
    process.env.AGY_CLI_DISABLE_AUTO_UPDATE !== '1' ||
    Object.keys(process.env).some(key => /^(GEMINI_API_KEY$|GOOGLE_)/i.test(key))) process.exit(2);
if (args[0] === '--version') {
  process.stdout.write('stand-in 1.6.6\n');
  process.exit(0);
}
if (login) process.exit(mode === 'signed-out' ? 1 : 0);
if (args[0] !== '--agent' || args[1] !== 'dayjob' ||
    !fs.existsSync('.agents/agents/dayjob/agent.md') || !fs.existsSync(args[args.indexOf('--settings') + 1])) process.exit(1);

const history = path.join(home, '.gemini', 'antigravity-cli', 'conversations');
fs.mkdirSync(history, { recursive: true });
fs.writeFileSync(path.join(history, 'record'), 'temporary');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => { input += chunk; });
process.stdin.on('end', () => {
  const send = record => process.stdout.write(JSON.stringify(record) + '\r\n');
  if (mode === 'hang') return setInterval(() => {}, 10000);
  if (['auth', 'auth-no-newline', 'early-error', 'early-success'].includes(mode)) {
    const result = { conversation_id: '', status: 'ERROR', response: '', error: 'authentication failed or timed out', num_turns: 0 };
    if (mode === 'early-error') result.error = 'quota exceeded';
    if (mode === 'early-success') Object.assign(result, { status: 'SUCCESS', response: '{}', num_turns: 1 });
    process.stderr.write("Error: authentication required. Run 'antigravity login' ...\n");
    process.stdout.write(JSON.stringify({ event: 'result', result }) + (mode === 'auth-no-newline' ? '' : '\n'));
    process.exitCode = 1;
    return;
  }
  const init = { event: 'init', init: { agent: mode === 'wrong' ? 'other' : 'dayjob', tools: ['manage_task'] } };
  if (mode !== 'no-init') send(init);
  if (mode === 'duplicate-init') send(init);
  if (['quota', 'rate', 'other-error'].includes(mode)) {
    const message = { quota: 'quota exhausted', rate: 'rate_limit_exceeded', 'other-error': 'unavailable' }[mode];
    send({ event: 'result', result: { status: 'ERROR', error: message + ' private-marker', num_turns: 0 } });
    process.exitCode = 1;
    return;
  }
  const step = step_type => send({ event: 'step_update', step_update: { step_type, state: 'DONE', text_delta: 'unused' } });
  step('user_input');
  if (mode === 'tool') step('tool');
  if (mode === 'unknown-plan') step('unknown');
  if (mode === 'garbage') process.stdout.write('garbage\n');
  step('agent_response');
  if (mode === 'missing') return;
  const answer = { text: 'Ready', name: '', arguments: '{}' };
  const payload = {
    plan: answer,
    'unknown-plan': answer,
    helper: { ...answer, text: 'DONE' },
    action: { text: '', name: 'check', arguments: '{}' },
    score: { score: 80, summary: 'ok' },
    skills: { requirements: [{ name: 'SQL', kind: 'must' }] },
    review: { fields: [] },
  }[mode] || { length: input.length };
  const result = { event: 'result', result: {
    status: mode === 'error' ? 'ERROR' : 'SUCCESS', response: JSON.stringify(payload),
    num_turns: mode === 'twice' ? 2 : 1,
    usage: { input_tokens: 11, output_tokens: 7, thinking_tokens: 3, cache_read_tokens: 5, total_tokens: 26 },
  } };
  if (mode === 'fragmented') {
    result.result.response = JSON.stringify({ value: '完成' });
    const bytes = Buffer.from(JSON.stringify(result));
    const cut = bytes.indexOf('完成') + 1;
    process.stdout.write(bytes.subarray(0, cut));
    return setTimeout(() => process.stdout.write(bytes.subarray(cut)), 30);
  }
  send(result);
  if (mode === 'duplicate') send(result);
  if (mode === 'trailing') step('agent_response');
  // Unsafe records must terminate a live child, even if it has already
  // written a plausible response. Do not rely on its exit or timeout.
  if (['wrong', 'no-init', 'duplicate-init', 'tool', 'garbage', 'twice', 'error', 'duplicate', 'trailing', 'late'].includes(mode))
    setInterval(() => {}, 10000);
});
