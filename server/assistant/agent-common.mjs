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
export const nativeTool = () =>
  Object.assign(new AssistantError('agent-tool', 'The local agent attempted to use a built-in tool. Dayjob stopped the reply.'), { reason: 'unsafe-tools' });

export function replyText(text) {
  return /^\s*\x60{3}(?:json)?\s*([\s\S]+?)\s*\x60{3}\s*$/i.exec(text)?.[1] || text;
}
