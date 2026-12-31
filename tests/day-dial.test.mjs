import test from 'node:test';
import assert from 'node:assert/strict';
import { clockOf, daySpan, swing, turned } from '../src/dayjob/settings/dial.js';

const usual = { day: '07:00', night: '19:00' };

test('a handle turns its own time in quarter hours', () => {
  assert.deepEqual(turned(usual, 'day', -37), { day: '06:30', night: '19:00' });
  assert.deepEqual(turned(usual, 'night', 121), { day: '07:00', night: '21:00' });
  assert.deepEqual(turned({ day: '07:05', night: '19:00' }, 'day', 6), { day: '07:15', night: '19:00' });
});

test('past midnight the time goes on from 00:00', () => {
  assert.deepEqual(turned(usual, 'night', 6 * 60), { day: '07:00', night: '01:00' });
  assert.deepEqual(turned(usual, 'day', -8 * 60), { day: '23:00', night: '19:00' });
});

test('the held handle pushes the other, an hour apart, and it comes back', () => {
  assert.deepEqual(turned(usual, 'day', 12 * 60), { day: '19:00', night: '20:00' });
  assert.deepEqual(turned(usual, 'day', 5 * 60), { day: '12:00', night: '19:00' });
  assert.deepEqual(turned(usual, 'night', 13 * 60), { day: '09:00', night: '08:00' });
  assert.deepEqual(turned(usual, 'night', -14 * 60), { day: '04:00', night: '05:00' });
});

test('the disc turns both and the day keeps its length', () => {
  assert.deepEqual(turned({ day: '06:40', night: '18:10' }, 'both', 61), { day: '07:40', night: '19:10' });
  assert.deepEqual(turned(usual, 'both', 1440 * 2 + 30), { day: '07:30', night: '19:30' });
});

test('the same two times are a whole day, and the short way round is taken', () => {
  assert.equal(daySpan({ day: '08:00', night: '08:00' }), 1440);
  assert.equal(daySpan({ day: '22:00', night: '02:00' }), 240);
  assert.equal(swing(1430, 10), 20);
  assert.equal(swing(10, 1430), -20);
  assert.equal(clockOf(-15), '23:45');
});
