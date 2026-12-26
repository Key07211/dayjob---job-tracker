import test from 'node:test';
import assert from 'node:assert/strict';
import groups from '../desktop/tab-groups.cjs';

test('legacy schedules keep their name and owner but no permission', () => {
  assert.equal(groups.cleanGroup({}, 1), null);
  const old = groups.cleanGroup({ id: 'g', scheduleId: 'a', name: 'Morning' }, 100, true);
  assert.equal(old.kind, 'schedule');
  assert.equal(old.name, 'Morning');
  assert.equal(old.endedAt, 100);
  assert.deepEqual(groups.restoredOwner({ run: 'a', posting: 'p', batch: true }), { conversation: 'a', applying: { postingId: 'p', run: 'a', batch: false } });
  assert.equal(groups.restoredOwner({}).conversation, '');
  assert.equal(groups.restoredOwner({ conversation: '', run: 'borrower', posting: 'p' }).conversation, '');
});

test('browser.json omits private titles and empty groups', () => {
  for (const kind of ['conversation', 'task']) {
    const group = groups.cleanGroup({ id: 'a', name: 'private title', kind }, 10);
    const map = new Map([['a', group]]);
    assert.deepEqual(groups.savedGroups(map, []), []);
    assert.ok(!JSON.stringify(groups.savedGroups(map, [{ group: 'a' }])).includes('private title'));
    group.keepName = true;
    assert.equal(groups.savedGroups(map, [{ group: 'a' }])[0].name, 'private title');
  }
});

test('only reuse the same conversation or a free blank', () => {
  const tab = { conversation: 'c', group: 'g' };
  assert.ok(groups.reuse(tab, 'c', false));
  assert.ok(!groups.reuse(tab, 'c', true));
  assert.ok(!groups.reuse(tab, 'd', false, 'about:blank'));
  assert.ok(groups.reuse({}, 'c', false, 'about:blank'));
  assert.ok(!groups.reuse({}, 'c', false, 'https://example.test'));
});

test('late confirmation and cancellation obey every close guard', () => {
  const tab = { conversation: 'a', sent: { at: 1 } };
  for (const key of ['waiting', 'working', 'quitting']) assert.equal(groups.closing(tab, { [key]: true }), '');
  assert.equal(groups.closing({ ...tab, conversation: '' }, {}), '');
  assert.equal(groups.closing(tab, { active: true }), 'later');
  assert.equal(groups.closing(tab, {}), 'close');
  groups.cancelSent(tab);
  assert.equal(groups.closing(tab, {}), '');
  assert.equal(tab.closeLater, false);
});

test('the HTTP bridge accepts a connection id but never grants run permissions', async t => {
  const { createApp } = await import('../server/app.mjs');
  const calls = [];
  const browser = { run: async (...args) => { calls.push(args); return {}; } };
  const app = await createApp({ browser, dataDir: ':memory:', startScheduler: false, notify() {}, log() {}, detectJobspy: async () => ({ available: false }) });
  t.after(() => app.close());
  const url = await app.listen(0);
  const { csrfToken } = await (await fetch(`${url}/api/bootstrap`)).json();
  for (const session of ['', 'short', 'invalid/id', 'x'.repeat(65), 'valid-123']) {
    const response = await fetch(`${url}/api/browser/read`, { method: 'POST', body: JSON.stringify({ batch: true, by: 'assistant' }),
      headers: { 'Content-Type': 'application/json', 'X-Dayjob-Token': csrfToken, 'X-Dayjob-Session': session } });
    assert.equal(response.status, 200);
    assert.deepEqual(calls.at(-1)[2], session === 'valid-123' ? { group: { id: 'mcp-valid-123', kind: 'external' }, conversation: 'mcp-valid-123' } : undefined);
  }
});

test('links choose only the conversation’s own pages and accessible conversations', async () => {
  const { pagesOf, pageOf, conversationPlace } = await import('../src/dayjob/assistant/pages.js');
  const browser = { activeId: 1, tabs: [{ id: 1, conversation: 'a' }, { id: 2, conversation: 'b' }, { id: 3, conversation: 'a' }] };
  assert.equal(pagesOf(browser, 'a').length, 2);
  assert.equal(pageOf(browser, 'a').id, 1);
  browser.activeId = 2;
  assert.equal(pageOf(browser, 'a').id, 3);
  const state = { conversation: { id: 'current' }, runs: [{ id: 'run' }], check: { last: { conversationId: 'check' } }, info: { kept: [{ id: 'kept' }] } };
  for (const id of ['current', 'run', 'check', 'kept']) assert.equal(conversationPlace(id, state), id);
  assert.equal(conversationPlace('missing', state), '');
});

test('local start time leads the label and only the schedule suffix is hidden', async () => {
  const { groupLabel } = await import('../src/dayjob/assistant/pages.js');
  const now = new Date(2026, 11, 26, 12).getTime();
  const today = new Date(2026, 11, 26, 8, 16).getTime();
  const earlier = new Date(2026, 11, 25, 8, 16).getTime();
  assert.equal(groupLabel({ name: 'Task', startedAt: today }, now).text, '08:16 · Task');
  assert.equal(groupLabel({ startedAt: today }, now, '对话').text, '08:16 · 对话');
  assert.equal(groupLabel({ startedAt: earlier }, now, '外部 Claude').text, '12-25 08:16 · 外部 Claude');
  const item = groups.cleanGroup({ id: 'g', name: 'Morning · 12-25 08:16', scheduleId: 's' }, now, true);
  assert.equal(item.startedAt, earlier);
  assert.equal(groupLabel(item, now).text, '12-25 08:16 · Morning');
  assert.equal(item.name, 'Morning · 12-25 08:16');
  assert.equal(groupLabel({ ...item, kind: 'conversation' }, now).name, item.name);
});

test('only group slots move and ties preserve strip order', async () => {
  const { orderedStrip } = await import('../src/dayjob/assistant/pages.js');
  const first = { group: { startedAt: 1 } }, last = { group: { startedAt: 2 } }, tied = { group: { startedAt: 1 } };
  const plain = { tab: { id: 'user' } };
  const items = [last, plain, first, tied];
  const result = orderedStrip(items);
  assert.deepEqual(result, [first, plain, tied, last]);
  assert.equal(result[0], first);
  assert.equal(items[0], last);
});

test('refresh keeps an unfinished run and takeover keeps only the posting association', () => {
  const applying = { postingId: 'p', batch: true, run: 'r' };
  const tab = { conversation: 'r', group: 'g', applying, sleepy: true, runSentAt: 1 };
  assert.equal(groups.pendingSend(tab), false);
  for (const field of ['sent', 'closeLater', 'confirming']) assert.ok(groups.pendingSend({ ...tab, [field]: true }));
  groups.detachPage(tab);
  assert.equal(tab.applying, applying);
  assert.equal(tab.runSentAt, 0);
  assert.equal(tab.sleepy, false);
  assert.equal(tab.group, null);
  assert.equal(groups.closing({ ...tab, sent: { at: 2 } }, {}), '');
  const restored = groups.restoredOwner({ conversation: tab.conversation, posting: applying.postingId, run: applying.run });
  assert.equal(restored.conversation, '');
  assert.equal(restored.applying.batch, false);
});
