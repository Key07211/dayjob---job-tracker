import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BATCH_DEFAULTS, batchWidens } from '../server/jobs/schedule-rules.mjs';
import { validateOptions } from '../server/jobs/schedules.mjs';

test('scheduled application prices accept fractional dollars and remain separate from the run budget', () => {
  const parse = changes => validateOptions('apply_batch', changes);
  assert.equal(parse({}).perApplication, 2);
  for (const price of [0.5, 2, 3.75, 20]) {
    const saved = parse({ perApplication: price });
    assert.equal(saved.perApplication, price);
    assert.equal(saved.budget, BATCH_DEFAULTS.budget);
    assert.equal(batchWidens(BATCH_DEFAULTS, saved), price > 2);
  }
  for (const price of [0.49, 20.01, NaN, Infinity, '2', false, null]) {
    assert.throws(() => parse({ perApplication: price }), /perApplication/);
  }
  assert.throws(() => parse({ count: 1.5 }), /whole number/);
});
import { BATCH_LIMITS } from '../server/jobs/schedule-rules.mjs';
import { markProgress, parkedInfo, stepLimit, workingClock } from '../server/assistant/scheduled-work.mjs';
import { createRunStore } from '../server/assistant/run-store.mjs';
import { openDatabase } from '../server/jobs/db.mjs';

test('one missing list per page, with stable private keys and no credentials or answers', () => {
  const inputs = [
    { label: ' Salary *', kind: 'number', value: '12345' },
    { label: 'Salary', kind: 'number' }, { label: 'Enter OTP 816425' },
    { label: 'Password' }, { label: 'Verify you are human' },
    { label: 'Travel?', kind: 'radio' }, { label: 'Optional', required: false },
  ];
  const make = () => parkedInfo({kind:'missing', missing: inputs}, 'start');
  assert.deepEqual(make().missing.map(x => x.label), ['Salary', 'Travel?']);
  assert.deepEqual(make(), make());
  assert.doesNotMatch(JSON.stringify(make()), /12345|816425/);
  assert.equal(parkedInfo({kind:'FRAME_CHANGED'}, 'now'), null);
});

test('only actual work uses the time budget, even across several waits', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let ended = 0;
  const batch = {};
  const stop = workingClock(batch, () => ended++);
  t.mock.timers.tick(60000);
  stop();
  t.mock.timers.tick(60 * 60000);
  assert.equal(ended, 0);
  const finish = workingClock(batch, () => ended++);
  t.mock.timers.tick(24 * 60000 - 1);
  assert.equal(ended, 0);
  t.mock.timers.tick(1);
  assert.equal(ended, 1);
  finish();
  assert.equal(batch.activeMs, 25 * 60000);
});

test('new steps and corrected validation reset stagnation, repeated reads and loops do not', () => {
  const b = {};
  const read = (path, invalid = false) => markProgress(b, 'browser_read', {}, { page:{url:'https://example.test/'+path}, elements:[{ref:'x', invalid}] });
  for (let i=0; i<90; i++) {
    read('part/' + i, true);
    assert.equal(stepLimit(b), null);
  }
  for (let i=0; i<23; i++) { read('part/' + i%2, true); assert.equal(stepLimit(b), null); }
  read('part/0',false);
  assert.equal(stepLimit(b), null);
  for (let i=0; i<24; i++) { read('part/1'); assert.equal(stepLimit(b), null); }
  assert.equal(stepLimit(b), 'stagnant');
  assert.equal(stepLimit({mainSteps:299, stagnant:0}), 'steps');
  assert.equal(BATCH_LIMITS.steps,300);
});

test('history trimming protects active and parked applications even when older than 40 completions', t => {
  const {db} = openDatabase(':memory:');
  t.after(() => db.close());
  const store = createRunStore(db);
  const row = { postingId:'one',at:'2026-01-01',state:'parked',batch:{id:'1:5',scheduleId:'1',access:'limited'},used:{steps:4,cost:1.23,priced:1.23} };
  store.save('held', {...row, parked: parkedInfo({kind:'sso'}, 'at')});
  store.save('waiting', {...row,state:'queued'});
  store.save('current', {...row,state:'working'});
  for(let i=0;i<50;i++) store.save('done'+i, {...row,state:'done',endedAt:'2026-02-01'});
  const all = store.list(40);
  assert.equal(all.length,43);
  assert.deepEqual(all.slice(0,3).map(x=>x.id),['held','waiting','current']);
  assert.equal(all[0].run.parked.kind,'sso');
  assert.equal(all[0].run.batch.access,'limited');
  assert.equal(all[0].run.used.priced,1.23);
});

test('a fresh pending receipt prevents automated repetition, while a manual basic retry remains available', async t => {
  const { createLedger } = await import('../server/review/ledger.mjs');
  const { db } = openDatabase(':memory:');
  t.after(() => db.close());
  const ledger = createLedger(db);
  const data = {postingId:'posting',url:'https://example.test/careers/form?opening=77',batch:true};
  const attempt = ledger.reserve(data, undefined, {local:true});
  ledger.unconfirmed(attempt, true);
  assert.throws(() => ledger.reserve(data, undefined, {local:true}), /SEND_UNKNOWN/);
  const manual = ledger.reserve({...data,batch:false},undefined,{local:true});
  ledger.confirmed(manual);
  assert.throws(() => ledger.reserve(data, undefined, {local:true}), /ALREADY_SENT/);
});

test('only the scheduled request overrides the common 80-round loop', async () => {
  const { createToolEngine } = await import('../server/assistant/engine-loop.mjs');
  let count = 0;
  const engine = createToolEngine({ id: 'test', prepare: async () => ({
    model: 'fixture', start: () => ({}),
    request: async () => ({ message: {role:'assistant',content:'step'}, estimate:1,
      calls: ++count > 82 ? [] : [{id:String(count),name:'read',input:{}}] })
  }) });
  const ask = {id:'ordinary',text:'go',callTool:async()=>({ok:true,content:'ok'})};
  await assert.rejects(engine.send(ask), e=>e.code==='too-many-steps');
  assert.equal(count,80);
  count=0;
  assert.equal((await engine.send({...ask,id:'scheduled',roundLimit:BATCH_LIMITS.steps})).rounds,83);
});
