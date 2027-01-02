import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createCodexEngine } from '../server/assistant/engine-codex.mjs';

export function standIn(t, { flags = [], turns = [], signedIn = true, names = ['dayjob', 'other server'], ...options } = {}) {
  const children = [], lines = [], calls = [], messages = [], logs = [];
  const starts = () => lines.filter(event => event.method === 'thread/start').map(event => event.params);
  const prompts = () => lines.filter(event => event.method === 'turn/start').map(event => event.params.input[0].text);
  const engine = createCodexEngine({
    getSettings: () => ({ ai: { codexCommand: 'stand-in' } }), mcpUrl: () => 'fixture',
    log: line => logs.push(line),
    run(command, args, opts, done) {
      calls.push({ command, args, opts });
      if (args[0] === '--version') return done(null, 'test version');
      if (args[0] === 'login') return done(null, signedIn ? 'ChatGPT' : 'Logged out');
      if (args[0] === 'mcp') return !names || (flags.includes('list-once') && calls.filter(c => c.args[0] === 'mcp').length === 1) ? done(Error('no list')) : done(null, JSON.stringify(names.map(name => ({ name, env: { secret: 'private' } }))));
      done(Error('unexpected CLI command'));
    },
    spawn(command, args, opts) {
      calls.push({ command, args, opts });
      const child = spawn(process.execPath, [fileURLToPath(new URL('./codex-server.mjs', import.meta.url)), ...flags],
        { ...opts, shell: false, stdio: ['pipe', 'pipe', 'pipe', 'ipc'] });
      children.push(child);
      const write = child.stdin.write.bind(child.stdin);
      child.stdin.write = line => { lines.push(JSON.parse(line)); return write(line); };
      child.on('message', message => {
        messages.push(message);
        if (message.told && child.connected) child.send({ told: message.told });
        if (message.start) child.send({ threadId: message.threadId, actions: turns.shift() || ['wait'] });
      });
      return child;
    },
    stop: child => child.kill(), ...options,
  });
  t.after(() => engine.closeAll());
  return { engine, children, calls, starts, prompts, lines, logs, messages };
}
