import assert from 'node:assert/strict';
import test from 'node:test';
import { start, cliLike, fakeBrowser } from './assistant-stand-ins.mjs';
import { AssistantError } from '../server/assistant/prompt.mjs';

const failure = () => new AssistantError('tool-parse', "The model's tool call could not be parsed (retry also failed): RAW_FIXTURE");
const ok = { usage: { inputTokens: 12, outputTokens: 2 }, model:'fixture', rounds:1 };
for (const stage of ['before','after','quiet-submit','enter','opened','normal-read','twice']) test('one parse recovery: '+stage, async t => {
  const cli = cliLike(), attempts = [], closed = [];
  const browser = fakeBrowser({click:{clicked:{name:'Submit application'},allowed:'user',...(stage==='after'?{sending:{still:true}}:{})},key:{pressed:'Enter',allowed:'user'},type:{typed:{ref:'e2'}},read:{text:'checking-current-page'}});
  cli.close = id => closed.push(id);
  cli.send = async options => {
    attempts.push(options);
    options.onRound();
    if (attempts.length === 1) {
      if (stage === 'after' || stage === 'quiet-submit') await options.callTool('browser_click',{ref:'e1'});
      // An opening press, with a form filled in after it, is no send to verify.
      if (stage === 'opened') { await options.callTool('browser_click',{ref:'e1'}); await options.callTool('browser_type',{ref:'e2',text:'Boston'}); }
      if (stage === 'enter') await options.callTool('browser_press_key',{key:'Enter'});
      if (stage === 'normal-read') await options.callTool('browser_read',{});
    }
    if (attempts.length === 1 || stage === 'twice') throw failure();
    if (!['before','twice'].includes(stage)) await options.callTool('browser_click',{ref:'e1'});
    options.onText('Recovered.');
    return ok;
  };
  const { app, open } = await start({engine:'claude-cli',cli,browser});
  t.after(()=>app.close());
  const {events} = await open('Complete the test task').ended;
  const turn = events.at(-1).conversation.turns.at(-1);
  assert.equal(attempts.length,2);
  assert.equal(closed[0],attempts[0].id);
  assert.equal(attempts[0].id,attempts[1].id);
  assert.equal(attempts[0].system,attempts[1].system);
  assert.deepEqual(attempts[0].tools,attempts[1].tools);
  assert.equal(attempts[0].signal,attempts[1].signal);
  assert.doesNotMatch(JSON.stringify(events),/RAW_FIXTURE/);
  if (!['before','twice'].includes(stage)) {
    assert.match(attempts[1].text,/checking-current-page/);
    assert.deepEqual(browser.calls.map(c=>c.action),stage==='normal-read'?['read','read','click']: stage==='opened'?['click','type','read','click']: [stage==='enter'?'key':'click','read']);
  } else assert.equal(attempts[1].text,attempts[0].text);
  if (stage === 'twice') assert.equal(turn.errorCode,'tool-parse');
  else assert.equal(turn.text,'Recovered.');
});

test('a parser failure while an earlier send is settling waits for the actual tool result', async t => {
  const cli = cliLike();
  let sent = 0, reads = 0, attempts = 0;
  const browser = fakeBrowser({
    click: async () => {
      sent++;
      await new Promise(resolve=>setTimeout(resolve,20));
      return {clicked:{name:'Submit application'},allowed:'user'};
    },
    read: () => { reads++; return { text:'No receipt yet.' }; },
  });
  cli.send = async options => {
    attempts++;
    if (attempts === 1) {
      void options.callTool('browser_click',{ref:'e1'});
      throw failure();
    }
    await options.callTool('browser_click',{ref:'e1'});
    return ok;
  };
  const {app,open} = await start({engine:'claude-cli',cli,browser});
  t.after(()=>app.close());
  await open('Finish the current application').ended;
  assert.deepEqual([attempts,sent,reads],[2,1,1]);
});
