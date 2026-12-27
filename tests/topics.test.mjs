import test from 'node:test';
import assert from 'node:assert/strict';
import { affects, advance, toolTopic, versionFor, writeTopic } from '../src/requests/topics.js';
import { readQueue } from '../src/requests/read-queue.js';

test('goal edits do not restart pending job and skill requests; unknown writes refresh conservatively', async () => {
  const queue = readQueue();
  const release = Promise.withResolvers();
  const counts = new Map();
  const paths = ['/api/goals?month=2026-11', '/api/skills/top', '/api/postings/lookup?url=test'];
  const pending = paths.map(key => queue.read(key, () => {
    counts.set(key, (counts.get(key) || 0) + 1);
    return release.promise;
  }));
  queue.invalidate(key => affects(writeTopic('/api/goals/a/log'), key));
  release.resolve();
  await Promise.all(pending);
  assert.deepEqual(paths.map(key => counts.get(key)), [2,1,1]);
  assert.equal(affects(writeTopic('/api/new'), '/api/skills/top'), true);
  assert.ok(affects(writeTopic('/api/postings/example/apply'), '/api/goals'));
});

test('home goals and skill summary refresh independently', () => {
  const v = advance({}, toolTopic('set_goal'));
  assert.deepEqual(['goals','skills','browser'].map(key => versionFor(v, key)), [1,0,0]);
  const saved = advance(v, 'score');
  assert.deepEqual(['goals','skills','browser'].map(key => versionFor(saved, key)), [1,1,1]);
  const app = advance(saved, 'applications');
  assert.deepEqual(['goals','skills','browser'].map(key => versionFor(app, key)), [2,2,2]);
  assert.equal(versionFor(advance(app, toolTopic('unknown')), 'applications'), 2);
});
