import test from 'node:test';
import assert from 'node:assert/strict';
import { followHeading } from '../src/dayjob/settings-screens.js';

test('a late account card can move the target back into view, never after a user scroll or blur', t => {
  const original = { ResizeObserver: globalThis.ResizeObserver, document: globalThis.document };
  t.after(() => Object.assign(globalThis, original));
  const events = new Map(), observed = [];
  let resized, jumps = 0, top = 14;
  const page = { scrollTop: 500, clientHeight: 300, scrollHeight: 1300, getBoundingClientRect: () => ({ top: 0 }) };
  const group = { previousElementSibling: {}, scrollIntoView: () => { jumps++; } };
  const head = { parentElement: group, isConnected: true, closest: () => page,
    getBoundingClientRect: () => ({ top }), addEventListener: (k,v) => events.set(k,v), removeEventListener: k => events.delete(k) };
  globalThis.document = { activeElement: head, addEventListener: head.addEventListener, removeEventListener: head.removeEventListener };
  globalThis.ResizeObserver = class {
    constructor(notify) { resized = notify; }
    observe(node) { observed.push(node); }
    disconnect() { observed.length = 0; }
  };
  for (const event of ['wheel','pointerdown','blur','keydown','touchstart']) {
    top = 14;
    const stop = followHeading(head);
    assert.deepEqual(observed, [group.previousElementSibling]);
    const before = jumps;
    resized();
    assert.equal(jumps, before);
    top = 166;
    resized();
    assert.equal(jumps, before + 1);
    events.get(event)();
    resized();
    assert.equal(jumps, before + 1);
    stop();
    assert.equal(events.size + observed.length, 0);
  }
});
