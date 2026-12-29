import { fromJSONSchema } from 'zod';

// Keep the original schema for validation. Only the declaration sent over
// the wire may be narrower (strict) or less expressive (Gemini).
function strictSchema(schema, optional = false) {
  if (!schema || typeof schema.type !== 'string' ||
    ['allOf', 'anyOf', 'oneOf', 'not', 'if', 'then', 'else', 'dependentRequired', 'dependentSchemas', '$ref', 'const', 'patternProperties']
      .some(key => Object.hasOwn(schema, key))) return null;
  const result = { ...schema };
  if (schema.type === 'object') {
    if (schema.additionalProperties && schema.additionalProperties !== false) return null;
    const properties = Object.entries(schema.properties || {}).map(([name, child]) =>
      [name, strictSchema(child, !schema.required?.includes(name))]);
    if (properties.some(([, child]) => !child)) return null;
    result.properties = Object.fromEntries(properties);
    result.additionalProperties = false;
    result.required = Object.keys(result.properties);
  } else if (schema.type === 'array') {
    result.items = strictSchema(schema.items);
    if (!result.items) return null;
  }
  if (optional) {
    result.type = [schema.type, 'null'];
    if (schema.enum) result.enum = [...schema.enum, null];
  }
  return result;
}

// A strict declaration represents absent optional fields as null. Remove
// those placeholders only, leaving the original argument string for replay.
function unpad(value, schema) {
  if (schema?.type === 'array' && Array.isArray(value)) return value.map(item => unpad(item, schema.items));
  if (schema?.type !== 'object' || !value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, item]) => item !== null || !Object.hasOwn(schema.properties || {}, key) || schema.required?.includes(key))
    .map(([key, item]) => [key, unpad(item, schema.properties?.[key])]));
}

// Only drop keywords specifically rejected by the endpoint. Property names
// (even a field called "format") are data, never schema keywords.
export function geminiSchema(schema, refused) {
  const result = { ...schema };
  for (const key of refused) delete result[key];
  if (schema.properties) result.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, geminiSchema(value, refused)]));
  if (schema.items) result.items = geminiSchema(schema.items, refused);
  for (const key of ['anyOf', 'oneOf', 'allOf']) if (schema[key]) result[key] = schema[key].map(value => geminiSchema(value, refused));
  return result;
}

export function functionTools(tools, responses, refused = new Set()) {
  const validators = new Map();
  const declarations = tools.map(({ name, description, input_schema: original }) => {
    const strict = responses && original.type === 'object' && strictSchema(original);
    validators.set(name, args => {
      if (typeof args !== 'string') throw new Error();
      const parsed = JSON.parse(args);
      const input = strict ? unpad(parsed, original) : parsed;
      if (!input || typeof input !== 'object' || Array.isArray(input) || !fromJSONSchema(original).safeParse(input).success) throw new Error();
      return input;
    });
    if (responses) return { type: 'function', name, description, parameters: strict || original, strict: Boolean(strict) };
    return { type: 'function', function: { name, description, parameters: refused.size ? geminiSchema(original, refused) : original } };
  });
  return {
    declarations,
    call(id, fn) {
      try { return { id, name: fn.name, input: validators.get(fn.name)(fn.arguments) }; }
      catch { return { id, invalid: true }; } // Parser diagnostics can include private content.
    },
  };
}
