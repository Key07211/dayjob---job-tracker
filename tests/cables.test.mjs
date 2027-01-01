import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { transformSync } from 'esbuild';
import { hang, jointAt, pathOf, rope, swing } from '../src/dayjob/settings/rope.js';

registerHooks({
  load(url, context, next) {
    if (!url.endsWith('.jsx')) return next(url, context);
    return { format: 'module', shortCircuit: true, source: transformSync(fs.readFileSync(new URL(url), 'utf8'), { loader: 'jsx', jsx: 'automatic', format: 'esm' }).code };
  },
});
const { endsOf } = await import('../src/dayjob/settings/Connection.jsx');

const from = { x: 238, y: 120 };
const to = { x: 484, y: 57 };

test('the cable hangs between its jacks, follows the hand and comes back to rest', () => {
  const line = hang(rope(from, to));
  const low = Math.max(...line.at.map(p => p.y));
  assert.ok(low > from.y + 15 && low < 240, `hangs to ${low}`);
  const rest = pathOf(line);

  const joint = jointAt(line, 360, 150);
  const hold = { joint, x: 380, y: 20 };
  for (let i = 0; i < 60; i++) assert.equal(swing(line, 1 / 60, hold), true);
  assert.ok(Math.hypot(line.at[joint].x - hold.x, line.at[joint].y - hold.y) < 12);

  let frames = 0;
  while (swing(line, 1 / 60) && frames < 1200) frames += 1;
  assert.ok(frames > 30 && frames < 900, `swung for ${frames} frames`);
  const [a, b] = [line.at[0], line.at.at(-1)];
  assert.deepEqual([a.x, a.y, b.x, b.y], [from.x, from.y, to.x, to.y]);
  const now = line.at.map((p, i) => Math.hypot(p.x - hang(rope(from, to)).at[i].x, p.y - hang(rope(from, to)).at[i].y));
  assert.ok(Math.max(...now) < 4, `off by ${Math.max(...now)}`);
  assert.match(rest, /^M238\.0 120\.0Q.* 484\.0 57\.0$/);
});

test('every connected agent is at the end of the cable, and one nobody uses shows only then', () => {
  const claude = { state: 'ready', clients: [{ id: 'code', label: 'Claude Code', state: 'ready' }, { id: 'desktop', label: 'Claude Desktop', state: 'missing' }] };
  assert.deepEqual(endsOf('claude', claude, true).map(end => [end.name, end.on]), [['Claude Code', true], ['Claude Desktop', false]]);
  assert.deepEqual(endsOf('claude', claude, false).map(end => end.name), ['Claude Code']);
  assert.deepEqual(endsOf('codex', { state: 'missing', clients: [{ id: 'codex', label: 'Codex', state: 'missing' }] }, false), []);
  assert.deepEqual(endsOf('codex', undefined, true).map(end => [end.name, end.on, end.state]), [['Codex', false, undefined]]);
  assert.deepEqual(endsOf('antigravity', { state: 'unavailable', clients: [{ id: 'antigravity', label: 'Antigravity', state: 'unavailable' }] }, true).map(end => end.state), ['unavailable']);
});
