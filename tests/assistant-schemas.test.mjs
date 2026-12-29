import test from 'node:test';
import assert from 'node:assert/strict';
import { functionTools } from '../server/assistant/function-tools.mjs';
import { start } from './assistant-stand-ins.mjs';

const allowed = {
  object: ['properties', 'required', 'additionalProperties'],
  array: ['items', 'minItems', 'maxItems'],
  string: ['minLength', 'maxLength', 'pattern', 'format'],
  number: ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'],
  integer: [], boolean: [], null: [],
};

function checkWire(schema, depth = 1) {
  assert.ok(depth <= 10);
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type;
  const keys = new Set(['description', 'type', 'enum', 'anyOf', '$defs', '$ref', ...(allowed[type] || [])]);
  for (const key of Object.keys(schema)) assert.ok(keys.has(key), 'Unexpected keyword ' + key);
  if (schema.anyOf) schema.anyOf.forEach(item => checkWire(item, depth));
  else if (!schema.$ref) assert.ok(Object.hasOwn(allowed, type));
  if (schema.$defs) Object.values(schema.$defs).forEach(item => checkWire(item));
  if (Array.isArray(schema.type)) {
    assert.deepEqual(schema.type, [type, 'null']);
    if (schema.enum) assert.ok(schema.enum.includes(null));
  }
  if (schema.format) assert.ok(['date-time', 'time', 'date', 'duration', 'email', 'hostname', 'ipv4', 'ipv6', 'uuid'].includes(schema.format));
  if (schema.pattern) assert.doesNotMatch(schema.pattern, /\(\?[!=<]|\\[1-9]|\\k</);
  if (type === 'object') {
    assert.equal(schema.additionalProperties, false);
    assert.deepEqual(schema.required, Object.keys(schema.properties));
    Object.values(schema.properties).forEach(child => checkWire(child, depth + 1));
  }
  if (type === 'array') checkWire(schema.items, depth + 1);
}

test('every strict declaration in the full Dayjob tool list meets the wire rules', async t => {
  const { app } = await start({ settings: { helper: 'claude-haiku-5-5' } });
  t.after(() => app.close());
  const tools = app.assistant.tools.definitions();
  const { declarations } = functionTools(tools, true);
  assert.ok(tools.length >= 64);
  assert.deepEqual(declarations.map(fn => fn.name), tools.map(tool => tool.name));
  const strict = declarations.filter(fn => fn.strict);
  assert.ok(strict.length >= 60);
  for (const fn of strict) {
    assert.equal(fn.parameters.type, 'object');
    assert.equal(fn.parameters.anyOf, undefined);
    checkWire(fn.parameters);
  }
  for (const name of ['save_search', 'update_application']) {
    assert.equal(declarations.find(fn => fn.name === name).strict, false, 'omission and clearing must remain distinct');
  }
});

function prepare(properties, extra = {}) {
  const original = { type: 'object', properties, additionalProperties: false, ...extra };
  const before = structuredClone(original);
  const { declarations: [fn], call } = functionTools([{ name: 'check', description: 'Example', input_schema: original }], true);
  assert.deepEqual(original, before);
  return { ...fn, validate: input => call('example', { name: 'check', arguments: JSON.stringify(input) }) };
}

test('wire limits are allow-listed per type and stripping a limit never permits the call locally', () => {
  const { parameters, strict, validate } = prepare({
    number: { type: 'number', minimum: 1, maximum: 10, multipleOf: 0.5 },
    integer: { type: 'integer', minimum: 3, maximum: 8, exclusiveMaximum: 9, default: 4, examples: [5] },
    text: { type: 'string', minLength: 2, maxLength: 20, pattern: '^(?=A).*', title: 'Example' },
    list: { type: 'array', minItems: 1, maxItems: 2, items: { type: 'string', pattern: '^[A-Z]+$' } },
  }, { $schema: 'https://json-schema.org/draft/2020-12/schema', title: 'Example', required: ['integer', 'text'] });
  assert.ok(strict);
  checkWire(parameters);
  assert.equal(parameters.properties.integer.minimum, undefined);
  assert.equal(parameters.properties.number.multipleOf, 0.5);
  assert.equal(parameters.properties.list.items.pattern, '^[A-Z]+$');
  assert.equal(parameters.properties.text.pattern, undefined);
  assert.ok(validate({ integer: 2, text: 'AB' }).invalid);
  assert.ok(validate({ integer: 4, text: 'BC' }).invalid);
  assert.deepEqual(validate({ integer: 4, text: 'AB', number: null, list: null }).input, { integer: 4, text: 'AB' });
});

test('unsupported keywords, formats, lookarounds and backreferences stay off strict declarations', () => {
  const { parameters, strict } = prepare({
    good: { type: 'string', format: 'uuid' },
    bad: { type: 'string', format: 'uri', const: 'a', arbitrary: true },
    list: { type: 'array', items: { type: 'string' }, uniqueItems: true },
    ...Object.fromEntries(['(?=a)', '(?!a)', '(?<=a)', '(?<!a)', '(a)\\1', '(?<group>a)\\k<group>'].map((pattern, i) => ['s' + i, { type: 'string', pattern }])),
  }, { patternProperties: {}, not: {}, dependentSchemas: {}, if: {}, then: {}, else: {} });
  assert.ok(strict);
  checkWire(parameters);
  assert.equal(parameters.properties.good.format, 'uuid');
  assert.ok(Object.values(parameters.properties).every(item => !Object.hasOwn(item, 'pattern')));
});

test('oversized schemas fall back independently, counting Unicode code points and nullable enum entries', () => {
  const fields = n => Object.fromEntries(Array.from({ length: n }, (_, i) => ['p' + i, { type: 'boolean' }]));
  const choices = n => ({ type: 'string', enum: Array.from({ length: n }, (_, i) => String(i)) });
  assert.equal(prepare(fields(5001)).strict, false);
  assert.equal(prepare({ options: choices(1000) }).strict, false);
  assert.equal(prepare({ options: choices(999) }).strict, true);
  assert.equal(prepare({ x: { type: 'string', enum: ['😀'.repeat(119999)] } }).strict, true);
  assert.equal(prepare({ x: { type: 'string', enum: ['😀'.repeat(120000)] } }).strict, false);
  let nested = { type: 'string' };
  for (let n = 0; n < 11; n++) nested = { type: 'object', properties: { nested } };
  assert.equal(prepare({ nested }).strict, false);
});
