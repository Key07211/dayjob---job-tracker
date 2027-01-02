import { AssistantError } from './prompt.mjs';

export function environment(source = process.env) {
  // Use the CLI login. An inherited API key must not change the payer.
  const env = { NO_COLOR: '1', NO_BROWSER: 'true' };
  for (const key of [
    'PATH',
    'PATHEXT',
    'SystemRoot',
    'WINDIR',
    'COMSPEC',
    'USER',
    'LOGNAME',
    'HOME',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'TEMP',
    'TMP',
    'TMPDIR',
    'LANG',
    'LC_ALL',
    'CODEX_HOME',
    'HTTPS_PROXY',
    'HTTP_PROXY',
    'NO_PROXY',
    'SSL_CERT_FILE',
  ]) {
    if (source[key]) env[key] = source[key];
  }
  return env;
}

export const invalid = () =>
  new AssistantError('invalid-reply', 'The local agent returned an incomplete or invalid response. No action was run.');
// seen: the type of the record that named the tool, for the log. Never its content.
export const nativeTool = (seen = '') =>
  Object.assign(new AssistantError('agent-tool', 'The model tried to use its own tools twice in a row. Send the message again, or choose a larger model.'), { seen });

// A to-do list, a warning or any other note in the agent's stream does nothing on the computer, so the reply
// goes on. Only a record that names a tool makes it unusable: its answer may rest on something Dayjob never saw.
const TOOL = /tool|mcp|command|exec|shell|terminal|file|patch|edit|search|browser|computer|image|url|web/i;
export const usesTool = type => typeof type === 'string' && TOOL.test(type);

const REMINDERS = {
  'agent-tool': 'Your previous reply was discarded because it used a built-in tool. Built-in tools are off. Reply with the one JSON object only.',
  'invalid-reply': 'Your previous reply was discarded because it was not usable. Reply with exactly one complete JSON object in the required shape, using only the names and arguments declared above.',
};
const slipped = error => Boolean(REMINDERS[error?.code]) && !error.final;
// One slip of the model costs one more request, never the whole reply. attempt gets the reminder to add to its
// input. Nothing of a discarded reply was shown or run; its tokens come back as `discarded`.
export async function askedTwice(attempt, { name, log }) {
  const note = error => log(`[dayjob] ${name}: reply discarded, ${error.code}${/^[\w.-]{1,40}$/.test(error.seen || '') ? ' (' + error.seen + ')' : ''}`);
  try {
    return await attempt('');
  } catch (error) {
    if (!slipped(error)) throw error;
    note(error);
    try {
      return { ...await attempt('\n' + REMINDERS[error.code]), discarded: error.usage || null };
    } catch (again) {
      if (slipped(again)) note(again);
      throw again;
    }
  }
}

export function replyText(text) {
  return /^\s*\x60{3}(?:json)?\s*([\s\S]+?)\s*\x60{3}\s*$/i.exec(text)?.[1] || text;
}
