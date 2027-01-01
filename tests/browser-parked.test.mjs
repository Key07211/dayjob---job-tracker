import assert from 'node:assert/strict';
import test from 'node:test';
import { acceptedAnswers, pageKey, inspectFacts, waitingTabs, reclaimableTabs, LIVE_PARKED } from '../desktop/scheduled-browser.cjs';

const permit = { label: 'Are you legally authorized to work in the United States?', kind: 'radio', required: true, options: ['Yes', 'No'], answer: 'No', ref: 'e2' };
const sponsorship = { label: 'Will you now or in the future require sponsorship?', kind: 'select', options: ['Yes', 'No'], required: true, answer: '', ref: 'e3' };
const salary = { label: 'Desired salary', kind: 'text', required: true, answer: '', ref: 'e4' };

test('collect all missing questions once, without answers, and correct an incorrect preselection', () => {
  const fields = [permit, sponsorship, salary, sponsorship, { ...salary, required: false, label: 'Gender' }];
  const { missing, changes } = inspectFacts(fields, { workAuthorized: 'yes' });
  assert.deepEqual(missing.map(q => q.label), [sponsorship.label, salary.label]);
  assert.deepEqual(missing.map(q => q.kind), ['select', 'text']);
  assert.deepEqual(Object.keys(missing[0]).sort(), ['id', 'kind', 'label', 'required']);
  assert.equal(new Set(missing.map(q => q.id)).size, 2);
  assert.deepEqual(changes.map(c => [c.ref, c.expected]), [['e2','Yes']]);
  const accepted = acceptedAnswers();
  accepted.capture('a', [{ ...salary, answer:'125000' }]);
  assert.deepEqual(inspectFacts([{ ...salary, answer:'125000' }], {}, accepted.forRun('a')), { missing: [], changes: [] });
  assert.deepEqual(inspectFacts([{ ...salary, answer:'125000' }], {}).missing.map(q => q.label), [salary.label]);
});

test('unanswered optional and verification fields never get guessed or added to the missing list', () => {
  const fields = [{ ...salary, required:false }, { ...salary, label: 'I am not a robot' }, { ...salary, secret: true }];
  assert.deepEqual(inspectFacts(fields, {}), { missing: [], changes: [] });
  assert.equal(inspectFacts([{ ...sponsorship, box:true, kind:'radio', required:false, answer:'Yes' }], {}).changes[0].expected,'');
});

test('only the oldest sleepers from finished schedule runs may make room', () => {
  const groups = new Map([['done', {kind:'schedule',endedAt:10}], ['open',{kind:'schedule'}], ['other',{kind:'external',endedAt:2}]]);
  const sleepers = ['one','pending','two','manual','three','active'].map((conversation,i)=>({conversation,group:['done','done','done','other','open','done'][i],sleptAt:20-i}));
  const held = key => ['pending','active'].includes(key);
  assert.deepEqual(reclaimableTabs(sleepers,groups,held).map(item=>item.conversation), ['two','one']);
});

test('five live waiting pages, counted by tab, keep the foreground and sleep the oldest others', () => {
  assert.equal(LIVE_PARKED,5);
  const tabs = ['a','b','c','c','d','e','f','user'].map(conversation=>({conversation}));
  const parked = new Map(['a','b','c','d','e','f'].map((key,at)=>[key,{at}]));
  assert.deepEqual(waitingTabs(tabs,parked,tab=>tab===tabs[0]),[tabs[1],tabs[2]]);
  tabs[1].asleep={}; tabs[2].asleep={};
  assert.deepEqual(waitingTabs(tabs,parked,()=>false),[]);
});

test('accepted answers follow the question and exact answer, only within their application', () => {
  const accepted = acceptedAnswers();
  const profile = { workAuthorized:'yes' };
  const fields = [{...permit, answer:'No'}, {...salary, answer:'123456'}];
  accepted.capture('job', fields);
  const held = accepted.forRun('job');
  const redraw = fields.map((f,i) => ({...f,ref:'e'+(i+99)}));
  assert.deepEqual(inspectFacts(redraw,profile,held),{missing:[],changes:[]});
  assert.equal(inspectFacts([{...salary,answer:'123457'}],{},held).missing.length,1);
  assert.equal(inspectFacts(redraw,profile,accepted.forRun('other')).changes.length,1);
  accepted.clear('job');
  assert.equal(inspectFacts(redraw,profile,accepted.forRun('job')).missing.length,1);
});

test('a rotating challenge token does not create a new automatic attempt on the same step', () => {
  const first = pageKey('https://example.test/apply?step=1&token=secret');
  assert.equal(first, pageKey('https://example.test/apply?token=fresh&step=1'));
  assert.notEqual(first, pageKey('https://example.test/apply?step=2'));
  assert.doesNotMatch(first, /example|secret/);
});
