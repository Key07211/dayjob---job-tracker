import test from 'node:test';
import assert from 'node:assert/strict';
import { EFFORT_LABELS } from '../src/dayjob/effort-labels.js';
import { EFFORTS, PROVIDERS, effortsFor } from '../server/jobs/scoring/models.mjs';

test('every effort a service offers has a word in both languages', () => {
  const offered = Object.entries(PROVIDERS).flatMap(([id, { models }]) => ['', ...models.map(item => item.id)].flatMap(model => effortsFor(id, model)));
  for (const effort of new Set([...EFFORTS, ...offered])) assert.ok(EFFORT_LABELS[effort]?.every(Boolean) && EFFORT_LABELS[effort].length === 2, effort);
});
