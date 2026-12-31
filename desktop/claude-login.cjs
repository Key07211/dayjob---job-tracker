// Claude Code 登录过期 -> 去终端登录: opens a terminal window of its own on `claude auth login` (or on `claude`, for a
// Claude Code with no `auth login`, where the user types /login). Only on the user's press, through the desktop bridge;
// the command is built here from the path Dayjob found, never from anything a page sends. Dayjob never types into the
// terminal or the sign-in page, and no model sees either.
const fs = require('node:fs');
const { spawn: nodeSpawn } = require('node:child_process');

// Characters cmd.exe would read as its own, even inside quotes. A path holding one is not launched: the popup shows
// the command to copy instead.
const UNSAFE = /[&^%!"\r\n]/;
const needsCall = command => /\.(cmd|bat)$/i.test(command);

// The command as the user would type it, for copying.
function commandText({ command, args = [] }, platform = process.platform) {
  const quoted = /\s/.test(command) ? (platform === 'win32' ? `"${command}"` : `'${command.replace(/'/g, `'\\''`)}'`) : command;
  return [quoted, ...args].join(' ');
}

// The batch file the new window runs, and the line that starts that window. file: where the batch file goes (Dayjob's
// data folder). stay: the window stays open afterwards (false only in the Windows test, which closes it).
// -> { script, args } for cmd.exe with verbatim arguments, or { refused: true } when a path holds an unsafe character.
function windowsLaunch({ command, args = [], typeLogin = false, file, stay = true, minimized = false }) {
  if (!command || !file || UNSAFE.test(command) || UNSAFE.test(file)) return { refused: true };
  const line = `${needsCall(command) ? 'call ' : ''}"${command}"${args.length ? ` ${args.join(' ')}` : ''}`;
  // The file is UTF-8 and cmd.exe reads it in the console's code page: 65001 first, for a user name in Chinese.
  const script = ['@echo off', 'chcp 65001 >nul', 'title Claude Code',
    typeLogin ? 'echo Type /login and press Enter, then finish signing in in the browser.' : 'echo Finish signing in to Claude Code in the browser that opens.',
    'echo Dayjob sees the new sign-in by itself. You can close this window afterwards.', 'echo.', line, ''].join('\r\n');
  // /s takes off only the outermost pair of quotes and keeps the rest as it is, at both levels, so a folder with
  // spaces or brackets in its name still works; start's first quoted word is the window's title.
  return { script, args: ['/d', '/s', '/c', `"start "Claude Code"${minimized ? ' /min' : ''} cmd.exe /d /s ${stay ? '/k' : '/c'} ""${file}"""`] };
}

// -> { launched: true } or { launched: false, refused?, failed?, copy }: launched only once cmd.exe has started.
async function launchSignIn(plan, { platform = process.platform, file, stay = true, minimized = false, spawn = nodeSpawn, write = fs.writeFileSync } = {}) {
  const copy = commandText(plan, platform);
  if (platform !== 'win32') return { launched: false, copy };
  const built = windowsLaunch({ ...plan, file, stay, minimized });
  if (built.refused) return { launched: false, refused: true, copy };
  try {
    write(file, built.script);
    const child = spawn(process.env.ComSpec || 'cmd.exe', built.args, { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: false });
    const started = await new Promise(resolve => {
      child.once('spawn', () => resolve(true));
      child.once('error', () => resolve(false));
    });
    child.unref?.();
    return started ? { launched: true, copy } : { launched: false, failed: true, copy };
  } catch { return { launched: false, failed: true, copy }; }
}

module.exports = { UNSAFE, commandText, windowsLaunch, launchSignIn };
