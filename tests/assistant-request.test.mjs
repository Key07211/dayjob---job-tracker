import test from 'node:test';
import assert from 'node:assert/strict';
import { createApiEngine } from '../server/assistant/engine-api.mjs';
import { fakeClaude, say, use } from './assistant-stand-ins.mjs';

// Wire snapshots from 0.84.0. Check JSON bytes, including the order of properties.
test('Claude requests keep the original bytes through tools, thinking and a second turn', async () => {
  const fake = fakeClaude((_, { index }) => index === 1
    ? { content: [{ type: 'thinking', thinking: '', signature: 'example' }, ...use('a', 'check').content] }
    : say('Done'));
  const engine = createApiEngine({ getSettings: () => ({ ai: { apiKey: 'example' } }), createClient: fake.createClient });
  const send = text => engine.send({ id: 'example', text, system: 'Example', tools: [
    { name: 'check', description: 'Check', input_schema: { type: 'object', properties: {}, additionalProperties: false } },
  ], onRound() {}, onText() {}, onThinking() {}, onDiscard() {}, callTool: () => ({ ok: true, content: 'OK' }) });
  await send('Start');
  await send('Continue');
  const prefix = '{"model":"claude-opus-5-6","max_tokens":16000,"cache_control":{"type":"ephemeral"},"system":"Example","tools":[{"name":"check","description":"Check","input_schema":{"type":"object","properties":{},"additionalProperties":false},"eager_input_streaming":true}],"thinking":{"type":"adaptive"},"messages":[';
  const first = '{"role":"user","content":"Start"}';
  const second = first + ',{"role":"assistant","content":[{"type":"thinking","thinking":"","signature":"example"},{"type":"tool_use","id":"a","name":"check","input":{}}]},{"role":"user","content":[{"type":"tool_result","tool_use_id":"a","content":"OK"}]}';
  const third = second + ',{"role":"assistant","content":[{"type":"text","text":"Done"}]},{"role":"user","content":"Continue"}';
  assert.deepEqual(fake.requests.map(body => JSON.stringify(body)), [first, second, third].map(items => prefix + items + ']}'));
});
