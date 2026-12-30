import { fromJSONSchema } from 'zod';

// Copy only confirmed Structured Outputs keywords. The validator always
// sees the original, including constraints the wire format cannot express.
const keywords = {
  string: ['minLength', 'maxLength'],
  number: ['multipleOf', 'maximum', 'exclusiveMaximum', 'minimum', 'exclusiveMinimum'],
  integer: [], boolean: [], object: [], array: ['minItems', 'maxItems'],
};
const formats = new Set(['date-time', 'time', 'date', 'duration', 'email', 'hostname', 'ipv4', 'ipv6', 'uuid']);
const unsupportedPattern = /\(\?(?:[=!]|<[=!])|\\(?:[1-9]|k<)/;
const nullable = schema => schema.type === 'null' || schema.anyOf?.some(nullable);
const length = text => [...text].length;

function strictSchema(root) {
  if (root.type !== 'object' || root.anyOf) return null;
  let properties = 0, chars = 0, enums = 0;
  function copy(schema, depth, optional = false) {
    // Fall back per function when a closed object or its required fields
    // cannot be derived safely (e.g. properties composed with allOf).
    if (!schema || depth > 10 || schema.allOf) return null;
    // Some update tools distinguish "omit" from "clear". Requiring a
    // nullable field would silently turn unrelated edits into clears.
    if (optional && nullable(schema)) return null;
    const result = {};
    if (schema.$ref) {
      if (schema.$ref !== '#' && !schema.$ref.startsWith('#/$defs/')) return null;
      result.$ref = schema.$ref;
      return optional ? { anyOf: [result, { type: 'null' }] } : result;
    }
    if (schema.anyOf) {
      result.anyOf = schema.anyOf.map(item => item.type === 'null' ? { type: 'null' } : copy(item, depth));
      if (!result.anyOf.length || result.anyOf.includes(null)) return null;
      if (optional) result.anyOf.push({ type: 'null' });
      return result;
    }
    const { type } = schema;
    if (typeof type !== 'string' || !Object.hasOwn(keywords, type)) return null;
    result.type = optional ? [type, 'null'] : type;
    if (schema.description) result.description = schema.description;
    for (const key of keywords[type]) if (Object.hasOwn(schema, key)) result[key] = schema[key];
    if (type === 'string') {
      if (formats.has(schema.format)) result.format = schema.format;
      if (schema.pattern && !unsupportedPattern.test(schema.pattern)) result.pattern = schema.pattern;
    }
    if (type === 'integer') {
      const hints = [['minimum', 'at least'], ['maximum', 'at most'], ['exclusiveMinimum', 'greater than'], ['exclusiveMaximum', 'less than']]
        .filter(([key]) => schema[key] != null).map(([key, words]) => words + ' ' + schema[key]);
      if (hints.length) result.description = [schema.description, 'Integer ' + hints.join(' and ') + '.'].filter(Boolean).join(' ');
    }
    if (schema.enum) {
      result.enum = optional && !schema.enum.includes(null) ? [...schema.enum, null] : [...schema.enum];
      enums += result.enum.length;
      for (const item of result.enum) if (typeof item === 'string') chars += length(item);
    }
    if (type === 'object') {
      if (schema.additionalProperties) return null;
      const fields = Object.entries(schema.properties || {});
      properties += fields.length;
      const entries = [];
      for (const [name, child] of fields) {
        chars += length(name);
        const field = copy(child, depth + 1, !schema.required?.includes(name));
        if (!field) return null;
        entries.push([name, field]);
      }
      result.properties = Object.fromEntries(entries);
      result.required = Object.keys(result.properties);
      result.additionalProperties = false;
    }
    if (type === 'array') {
      result.items = copy(schema.items, depth + 1);
      if (!result.items) return null;
    }
    return result;
  }
  const result = copy(root, 1);
  if (!result) return null;
  if (root.$defs) {
    const defs = [];
    for (const [name, child] of Object.entries(root.$defs)) {
      chars += length(name);
      const definition = copy(child, 1);
      if (!definition) return null;
      defs.push([name, definition]);
    }
    result.$defs = Object.fromEntries(defs);
  }
  return properties > 5000 || chars > 120000 || enums > 1000 ? null : result;
}

// Strict mode uses null for an omitted optional field. A real null in the
// original schema can instead mean a request to clear a value.
function unpad(value, schema, root = schema) {
  if (schema?.$ref) schema = schema.$ref === '#' ? root : root.$defs?.[schema.$ref.slice('#/$defs/'.length)];
  if (schema?.anyOf) schema = schema.anyOf.find(item => item.type === (Array.isArray(value) ? 'array' : typeof value));
  if (schema?.type === 'array' && Array.isArray(value)) return value.map(item => unpad(item, schema.items, root));
  if (schema?.type !== 'object' || !value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, item]) => item !== null || !Object.hasOwn(schema.properties || {}, key) || schema.required?.includes(key) || nullable(schema.properties[key]))
    .map(([key, item]) => [key, unpad(item, schema.properties?.[key], root)]));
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

export function functionTools(tools, responses, refused = new Set(), allowStrict = true) {
  const validators = new Map();
  const declarations = tools.map(({ name, description, input_schema: original }) => {
    const strict = responses && allowStrict && strictSchema(original);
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
