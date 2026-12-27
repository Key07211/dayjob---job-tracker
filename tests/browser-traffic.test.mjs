import test from 'node:test';
import assert from 'node:assert/strict';
import { measureTraffic } from '../desktop/browser-traffic.cjs';

test('traffic diagnostics never capture URLs or replace CSP, respond once and finish redirected hops', () => {
  const handlers = {};
  const webRequest = Object.fromEntries(['onBeforeRequest','onBeforeRedirect','onCompleted','onErrorOccurred'].map(key => [key, fn => { handlers[key] = fn; }]));
  const monitor = measureTraffic({ webRequest });
  let resumed = 0;
  const hop = { id: 1, resourceType: 'mainFrame', url: 'https://example.invalid/private' };
  handlers.onBeforeRequest(hop, () => resumed++);
  handlers.onBeforeRedirect(hop);
  handlers.onBeforeRequest(hop, () => resumed++);
  handlers.onCompleted({ ...hop, fromCache: true });
  handlers.onErrorOccurred(hop);
  assert.equal(resumed, 2);
  assert.ok(!JSON.stringify(monitor.snapshot()).includes('private'));
  const main = monitor.snapshot().groups.mainFrame;
  assert.deepEqual([main.started, main.redirected, main.cached, main.active, main.failed], [2,1,1,0,0]);
  monitor.dispose();
  assert.ok(Object.values(handlers).every(fn => fn === null));
});
