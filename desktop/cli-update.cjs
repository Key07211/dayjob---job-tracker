const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { launchWindow } = require('./claude-login.cjs');

// A long-lived desktop process may predate the Node installation. Read
// both registry values on the press and pass them as data, never batch text.
async function terminalEnvironment(env = process.env, run = execFile) {
  const shell = path.win32.join(env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const script = [
    '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
    "[Environment]::GetEnvironmentVariable('Path', 'Machine')",
    "[Environment]::GetEnvironmentVariable('Path', 'User')",
  ].join('\n');
  const output = await new Promise((resolve, reject) => {
    run(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 5000 },
      (error, stdout) => error ? reject(error) : resolve(stdout));
  });
  const entries = output.trim().split(/\r?\n/).filter(Boolean);
  if (!entries.length) throw new Error('Windows PATH was unavailable.');
  const result = { ...env };
  for (const key of Object.keys(result)) if (key.toLowerCase() === 'path') delete result[key];
  result.Path = entries.join(';');
  return result;
}

function writeUpdate(file, script) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, script);
}

function launchCliUpdate(plan, options) {
  const { command, args, copy } = plan;
  return launchWindow({ command, args, recordExit: true, title: `Update ${plan.name}`, lines: [
    `Updating ${plan.name}.`,
    'Dayjob reads the new version by itself. You can close this window when the update finishes.',
  ] }, { environment: terminalEnvironment, write: writeUpdate, ...options, copy });
}

function registerCliUpdate({ ipcMain, verifiedSender, dataDir, plan, record, processEnv = process.env, launch = launchCliUpdate }) {
  ipcMain.handle('dayjob:update-cli', async (event, id) => {
    verifiedSender(event);
    if (processEnv.PORTABLE_EXECUTABLE_DIR) throw new Error('Install Dayjob before updating a CLI.');
    const update = typeof id === 'string' && await plan(id);
    if (!update) return { launched: false, refused: true, copy: '' };
    if (record) {
      record(update);
      return { launched: true, copy: update.copy };
    }
    // Each tool owns its batch and exit-code file, even when two terminals overlap.
    return launch(update, { file: path.join(dataDir, 'cli-updates', update.id, 'cli-update.cmd') });
  });
}

module.exports = { registerCliUpdate, launchCliUpdate, terminalEnvironment };
