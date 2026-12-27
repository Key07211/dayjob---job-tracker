import test from 'node:test';
import assert from 'node:assert/strict';
import { imageQueue } from '../src/requests/image-queue.js';

test('image slots respect host limits, priority, offscreen cancellation and duplicate events', () => {
  const enqueue = imageQueue();
  const calls = [];
  const add = (path, priority = 0) => enqueue('https://' + path, priority, () => calls.push(path));
  const a = add('one.invalid/a'), b = add('one.invalid/b');
  const off = add('one.invalid/c');
  const other = add('two.invalid/d');
  off();
  add('three.invalid/e');
  add('one.invalid/a', 1);
  assert.equal(calls.length, 3);
  a();
  a();
  assert.deepEqual(calls.slice(3), ['one.invalid/a']);
  b();
  other();
  assert.deepEqual(calls.slice(4), ['three.invalid/e']);
});
