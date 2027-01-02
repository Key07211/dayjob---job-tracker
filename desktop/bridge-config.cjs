// Read just enough of a settings file to locate the bridge. Record source
// ranges so unrelated keys, comments, whitespace and number spellings survive.
// Unknown TOML syntax is refused. JSON must first pass the strict JSON parser.
function unreadable() { throw new Error('Unreadable configuration.'); }

function readBridgeConfig(text, serverName, toml) {
  const rootKey = toml ? 'mcp_servers' : 'mcpServers';
  const newline = text.includes('\r\n') ? '\r\n' : '\n';
  const start = text.startsWith('\uFEFF') ? 1 : 0;
  let at = start;
  const take = s => {
    if (!text.startsWith(s, at)) return false;
    at += s.length;
    return true;
  };
  function expect(s) { if (!take(s)) unreadable(); }
  function space() { while (text[at] === ' ' || text[at] === '\t') at++; }
  function comment() {
    if (toml && take('#')) while (at < text.length && !/[\r\n]/.test(text[at])) at++;
  }
  function trivia() {
    do { space(); comment(); } while (take('\r\n') || take('\n') || (!toml && take('\r')));
  }

  function quoted(allowMulti = false) {
    const begin = at;
    const q = text[at++];
    const multi = toml && allowMulti && take(q + q);
    if (multi) take('\r\n') || take('\n');
    let value = '';
    while (at < text.length) {
      if (take(multi ? q.repeat(3) : q)) {
        if (!toml) return JSON.parse(text.slice(begin, at));
        if (multi && take(q)) value += take(q) ? q + q : q;
        return value;
      }
      if (multi && (take('\r\n') || take('\n'))) { value += '\n'; continue; }
      const c = text[at++];
      if (c === '\n' || c === '\r') unreadable();
      if (c !== '\\' || q === "'") { value += c; continue; }
      if (!toml) { at++; continue; } // JSON.parse validates escapes.
      if (multi && /[ \t\r\n]/.test(text[at])) {
        space();
        if (!take('\n') && !take('\r\n')) unreadable();
        do { space(); } while (take('\n') || take('\r\n'));
        continue;
      }
      const esc = text[at++];
      const escapes = { b: '\b', t: '\t', n: '\n', f: '\f', r: '\r', '"': '"', '\\': '\\' };
      if (Object.hasOwn(escapes, esc)) { value += escapes[esc]; continue; }
      const length = esc === 'u' ? 4 : esc === 'U' ? 8 : 0;
      const hex = text.slice(at, at + length);
      if (hex.length !== length || !/^[a-f\d]+$/i.test(hex)) unreadable();
      const point = parseInt(hex, 16);
      if (point >= 0xd800 && point <= 0xdfff) unreadable();
      value += String.fromCodePoint(point);
      at += length;
    }
    unreadable();
  }
  function keys() {
    const parts = [];
    do {
      space();
      if (text[at] === '"' || (toml && text[at] === "'")) parts.push(quoted());
      else {
        const begin = at;
        while (at < text.length && /[\w-]/.test(text[at])) at++;
        if (at === begin || !toml) unreadable();
        parts.push(text.slice(begin, at));
      }
      if (toml) space(); else trivia();
    } while (toml && take('.'));
    return parts;
  }

  // A header can open an implicit parent (e.g. [a] after [a.b]).
  // Dotted keys and inline tables cannot be redefined that way.
  const metadata = new WeakMap();
  const tableArrays = new WeakSet();
  function table(kind, parent, key) {
    const object = Object.create(null);
    metadata.set(object, { kind, parent, key, fields: new Map() });
    return object;
  }
  function descend(parent, parts, header) {
    for (const key of parts) {
      if (!(key in parent)) parent[key] = table('implicit');
      let next = parent[key];
      if (header && tableArrays.has(next)) next = next.at(-1);
      const info = metadata.get(next);
      if (!info || info.kind === 'inline' || (!header && info.kind === 'header')) unreadable();
      if (!header && info.kind === 'implicit') Object.assign(info, { kind: 'dotted', parent, key });
      parent = next;
    }
    return parent;
  }
  function header(root, array, parts) {
    expect(array ? ']]' : ']');
    const key = parts.at(-1);
    const parent = descend(root, parts.slice(0, -1), true);
    if (array) {
      if (!(key in parent)) tableArrays.add(parent[key] = []);
      if (!tableArrays.has(parent[key])) unreadable();
      const item = table('header');
      parent[key].push(item);
      return item;
    }
    if (!(key in parent)) return parent[key] = table('header');
    const info = metadata.get(parent[key]);
    if (info?.kind !== 'implicit') unreadable();
    info.kind = 'header';
    return parent[key];
  }

  const items = new WeakMap();
  function assignment(scope) {
    const from = at;
    const parts = keys();
    const key = parts.at(-1);
    const parent = descend(scope, parts.slice(0, -1), false);
    if (key in parent) unreadable();
    expect(toml ? '=' : ':');
    if (toml) space(); else trivia();
    const begin = at;
    parent[key] = value();
    metadata.get(parent).fields.set(key, { from, begin, end: at });
    metadata.get(scope).members?.push({ key: parts[0], from, end: at });
    return parts;
  }
  function value() {
    if (text[at] === '"' || (toml && text[at] === "'")) return quoted(true);
    if (take('[')) {
      const array = [];
      const spans = [];
      items.set(array, spans);
      trivia();
      while (!take(']')) {
        const begin = at;
        array.push(value());
        spans.push({ begin, end: at });
        trivia();
        if (!take(',')) { expect(']'); break; }
        trivia();
      }
      return array;
    }
    if (take('{')) {
      const object = table('inline');
      const info = metadata.get(object);
      info.members = [];
      info.end = at;
      if (toml) space(); else trivia();
      if (!take('}')) {
        do {
          if (toml) space(); else trivia();
          assignment(object);
          info.end = at;
          if (toml) space(); else trivia();
        } while (take(','));
        expect('}');
      }
      return object;
    }
    const begin = at;
    while (at < text.length && !/[\s,#\]}]/.test(text[at])) at++;
    const literal = text.slice(begin, at);
    if (!toml) return JSON.parse(literal);
    // Non-string scalars cannot identify a bridge. Validate their syntax
    // without converting numbers or losing precision.
    if (!/^(?:true|false|[+-]?(?:inf|nan)|0x[\da-fA-F](?:_?[\da-fA-F])*|0o[0-7](?:_?[0-7])*|0b[01](?:_?[01])*)$/.test(literal)
        && !/^[+-]?(?:0|[1-9](?:_?\d)*)(?:\.\d(?:_?\d)*)?(?:[eE][+-]?\d(?:_?\d)*)?$/.test(literal)) unreadable();
    return null;
  }

  // A TOML server may be spread across non-adjacent sections or dotted keys.
  // Record complete statements while parsing, never scan inside strings for headers.
  const statements = [];
  function document() {
    if (!toml) {
      if (/^[\r\n\t ]*$/.test(text.slice(start))) return null;
      JSON.parse(text.slice(start));
      trivia();
      if (text[at] !== '{') unreadable();
      return value();
    }
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|\r(?!\n)/.test(text)) unreadable();
    const root = table('header');
    let scope = root;
    let section = [];
    trivia();
    while (at < text.length) {
      const from = Math.max(start, text.lastIndexOf('\n', at - 1) + 1);
      let path;
      if (take('[')) {
        const array = take('[');
        section = keys();
        scope = header(root, array, section);
        path = section;
      } else path = section.concat(assignment(scope));
      space();
      comment();
      metadata.get(scope).end = at;
      if (at < text.length && !take('\r\n') && !take('\n')) unreadable();
      if (path[0] === rootKey && path[1] === serverName) statements.push({ from, end: at });
      trivia();
    }
    return root;
  }

  const root = document();
  const servers = root?.[rootKey];
  if (servers !== undefined && !metadata.has(servers)) unreadable();
  const entry = servers?.[serverName];
  const quote = s => JSON.stringify(s).replaceAll('\x7f', '\\u007f');
  const keyText = key => toml && /^[\w-]+$/.test(key) ? key : quote(key);
  function encode(v) {
    if (!toml || typeof v === 'string') return quote(v);
    if (Array.isArray(v)) return '[' + v.map(encode).join(', ') + ']';
    return '{ ' + fields(v).join(', ') + ' }';
  }
  function fields(object, prefix = '') {
    return Object.entries(object).map(([key, v]) => prefix + keyText(key) + (toml ? ' = ' : ': ') + encode(v));
  }
  function update(desired, { removeType = false } = {}) {
    const edits = [];
    function insert(object, values) {
      let info = metadata.get(object);
      let prefix = '';
      while (info.kind === 'dotted') {
        prefix = keyText(info.key) + '.' + prefix;
        object = info.parent;
        info = metadata.get(object);
      }
      const additions = fields(values, prefix);
      const { end, kind } = info;
      if (kind === 'inline') {
        const separator = Object.keys(object).length ? ', ' : '';
        edits.push({ begin: end, end, content: separator + additions.join(', ') });
      } else if (kind === 'header') {
        edits.push({ begin: end, end, content: newline + additions.join(newline) });
      } else unreadable();
    }
    function patch(object, values) {
      const missing = Object.create(null);
      for (const [key, replacement] of Object.entries(values)) {
        if (!(key in object)) { missing[key] = replacement; continue; }
        if (object[key] === replacement) continue;
        const span = metadata.get(object).fields.get(key);
        if (!span) unreadable();
        edits.push({ ...span, content: encode(replacement) });
      }
      if (Object.keys(missing).length) insert(object, missing);
    }

    if (entry === undefined) {
      if (toml && metadata.get(servers)?.kind !== 'inline') {
        const separator = text.length === start || text.endsWith('\n') ? '' : newline;
        return text + separator + '[' + rootKey + '.' + keyText(serverName) + ']' + newline + fields(desired).join(newline) + newline;
      }
      if (servers) insert(servers, { [serverName]: desired });
      else {
        const config = { [rootKey]: { [serverName]: desired } };
        if (!root) return text + JSON.stringify(config, null, 2).replaceAll('\n', newline) + newline;
        insert(root, config);
      }
    } else {
      // The caller has verified the old bridge. Preserve extra fields and
      // even comments between command arguments in a multiline array.
      const { args, env, ...rest } = desired;
      patch(entry, rest);
      if (args.length !== entry.args.length) patch(entry, { args });
      else args.forEach((arg, i) => {
        if (arg !== entry.args[i]) edits.push({ ...items.get(entry.args)[i], content: quote(arg) });
      });
      patch(entry.env, env);
      if (removeType && !toml && 'type' in entry) {
        const { from, end } = metadata.get(entry).fields.get('type');
        const comma = text.slice(end).match(/^\s*,/);
        edits.push({ begin: comma ? from : text.lastIndexOf(',', from), end: end + (comma?.[0].length || 0), content: '' });
      }
    }
    let result = text;
    for (const { begin, end, content } of edits.sort((a, b) => b.begin - a.begin)) {
      result = result.slice(0, begin) + content + result.slice(end);
    }
    return result;
  }
  function remove() {
    if (entry === undefined) return text;
    const { members } = metadata.get(servers);
    if (!members) {
      let kept = '', cursor = 0;
      for (const { from, end } of statements) {
        kept += text.slice(cursor, from);
        cursor = end;
      }
      return kept + text.slice(cursor);
    }
    // Keep each surviving member with its original separator, except for the first.
    let kept = '';
    for (const [i, member] of members.entries()) {
      if (member.key === serverName) continue;
      kept += text.slice(kept ? members[i - 1].end : member.from, member.end);
    }
    return text.slice(0, members[0].from) + kept + text.slice(members.at(-1).end);
  }
  return { entry, update, remove };
}

module.exports = { readBridgeConfig };
