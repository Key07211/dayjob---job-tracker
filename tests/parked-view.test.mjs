import test from 'node:test';
import assert from 'node:assert/strict';
import { isParked, missingLabels, parkedText } from '../src/dayjob/assistant/parked.js';
import { batchCounts, batchText } from '../src/dayjob/schedule-text.js';

const zh = text => text, en = (text, english) => english;

test('every step an application can wait for has words, and an unknown one still says something', () => {
  const said = ['human', 'sso', 'assessment', 'payment', 'missing', 'signup', 'reset', 'signin', 'mail', 'terms'].map(kind => parkedText({ kind }, zh));
  assert.equal(new Set(said).size, said.length);
  assert.ok(said.every(Boolean));
  assert.equal(parkedText({ kind: 'later' }, en), 'Take a step on the page');
  assert.equal(parkedText(null, zh), '在网页上处理一步');
});

test('the questions are listed once each, without empty ones', () => {
  assert.deepEqual(missingLabels({ missing: [{ label: ' Start date ' }, { label: 'Start date' }, { label: '' }, {}, { label: 'Salary' }] }), ['Start date', 'Salary']);
  assert.deepEqual(missingLabels(null), []);
});

test('only the parked state counts as waiting', () => {
  assert.equal(isParked({ state: 'parked' }), true);
  assert.equal(isParked({ state: 'done', outcome: 'needs-user' }), false);
  assert.equal(isParked(null), false);
});

test('a run says how many wait, apart from those that failed', () => {
  assert.equal(batchCounts({ sent: 6, unconfirmed: 1, parked: 2, failed: 1, cost: 4.2 }, 'zh'), '投出 6 · 待核实 1 · 等待处理 2 · 没成 1 · $4.20');
  assert.equal(batchCounts({ sent: 6, needsUser: 1, parked: 2, cost: 1 }, 'en'), 'Sent 6 · to check 0 · needs you 1 · waiting for you 2 · did not go through 0 · $1.00');
});

test('a schedule kept before the limit per application had a setting shows the usual one', () => {
  const options = { count: 5, scope: ['saved'], minScore: 70, perCompany: 2, budget: 10, signUp: true };
  assert.match(batchText(options, 'zh'), /预算 \$10（每个岗位 \$2）/);
  assert.match(batchText({ ...options, perApplication: 0.5 }, 'en'), /budget \$10 \(\$0\.5 each\)/);
});

test('one the user has continued says it waits for a place', () => {
  assert.equal(parkedText({ kind: 'human', ready: true }, zh), '已准备好，等今天的名额');
});
