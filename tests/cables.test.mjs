import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { registerHooks } from 'node:module';
import { transformSync } from 'esbuild';
import { hang, jointAt, pathOf, reach, rope, swing, within } from '../src/dayjob/settings/rope.js';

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

test('every agent that was found has a cable, plugged in where Dayjob is connected', () => {
  const claude = { state: 'ready', clients: [{ id: 'code', label: 'Claude Code', state: 'ready' }, { id: 'desktop', label: 'Claude Desktop', state: 'missing' }] };
  assert.deepEqual(endsOf('claude', claude, true).map(end => [end.name, end.on]), [['Claude Code', true], ['Claude Desktop', false]]);
  assert.deepEqual(endsOf('claude', claude, false).map(end => [end.agent, end.client, end.plugged, end.loose]), [['claude', 'code', true, true], ['claude', 'desktop', false, true]]);
  assert.deepEqual(endsOf('codex', { state: 'missing', clients: [{ id: 'codex', label: 'Codex', state: 'missing' }] }, false).map(end => [end.name, end.plugged, end.loose]), [['Codex', false, true]]);
  assert.deepEqual(endsOf('codex', undefined, false), []);
  assert.deepEqual(endsOf('codex', { state: 'unavailable', clients: [{ id: 'codex', label: 'Codex', state: 'unavailable' }] }, false), []);
  // Written in its settings but not answering: the plug is in and can be drawn out. Another's connection is not ours.
  const end = (state, registered) => endsOf('codex', { state, clients: [{ id: 'codex', label: 'Codex', state, registered }] }, true)[0];
  assert.deepEqual([end('error', true).plugged, end('error', true).on, end('error', false).plugged, end('conflict', true).plugged], [true, false, false, false]);
  assert.deepEqual(endsOf('codex', undefined, true).map(end => [end.name, end.on, end.state, end.loose]), [['Codex', false, undefined, false]]);
  assert.deepEqual(endsOf('antigravity', { state: 'unavailable', clients: [{ id: 'antigravity', label: 'Antigravity', state: 'unavailable' }] }, true).map(end => end.state), ['unavailable']);
});

test('the plug glides to where it is put, and no further than the cable goes', () => {
  const line = hang({ ...rope(from, to), end: { ...to, pull: 1 } });
  const out = { x: to.x - 62, y: to.y + 12 };
  line.end = { ...out, pull: .12 };
  let frames = 0;
  while (swing(line, 1 / 60) && frames < 1200) frames += 1;
  assert.ok(frames > 5 && frames < 900, `moved for ${frames} frames`);
  const tip = line.at.at(-1);
  assert.ok(Math.hypot(tip.x - out.x, tip.y - out.y) < 1);
  assert.deepEqual(within(line, out), out);
  const far = within(line, { x: 2000, y: 2000 });
  assert.ok(Math.hypot(far.x - from.x, far.y - from.y) < reach(line));
});

test('what an agent\'s app answers is said in Chinese for every agent', async () => {
  // server-text.js reads the language from the window's i18n module; here it is Chinese.
  const source = fs.readFileSync(new URL('../src/dayjob/server-text.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^/, "const currentLanguage = () => 'zh';");
  const { serverText } = await import('data:text/javascript,' + encodeURIComponent(source));
  for (const name of ['Codex', 'Gemini CLI', 'Antigravity']) {
    for (const line of [`${name} was not found.`, `Dayjob has not been registered in ${name}.`, `A different Dayjob connection already exists in ${name}. It was not changed.`,
      `Unable to update the ${name} configuration. Existing settings were not changed.`]) assert.match(serverText(line), new RegExp(`[一-龥].*${name}|${name}.*[一-龥]`), line);
  }
});
