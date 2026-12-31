// Electron-only isolation rehearsal, never starts the desktop app or scheduler.
const { app, utilityProcess } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'dayjob-probe-'));
app.setPath('userData', dir);
let live;
function launch() {
  assert.ok(!live);
  const child = utilityProcess.fork(path.join(__dirname, 'perf/backend-probe.mjs'), [], {
    env: { TEMP: dir, TMP: dir, HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, SystemRoot: process.env.SystemRoot } });
  const epoch = randomUUID(), pending = new Map();
  live = child;
  const exited = once(child, 'exit').then(() => {
    live = null;
    for (const entry of pending.values()) entry.reject(new Error('disconnected'));
  });
  child.on('message', msg => {
    if (msg.version !== 1 || msg.epoch !== epoch || child !== live) return;
    pending.get(msg.requestId)?.resolve(msg);
  });
  function ask(op, port = 0) {
    const requestId = randomUUID();
    let timer;
    return new Promise((resolve, reject) => {
      if (child !== live) return reject(new Error('disconnected'));
      pending.set(requestId, { resolve, reject });
      timer = setTimeout(() => reject(new Error('timeout')), 15000);
      child.postMessage({ version: 1, epoch, requestId, op, port, deadline: Date.now() + 15000 });
    }).finally(() => { clearTimeout(timer); pending.delete(requestId); });
  }
  return { ask, exited, kill: () => child.kill() };
}
app.whenReady().then(async () => {
  const busy = net.createServer();
  busy.listen(0, '127.0.0.1');
  await once(busy, 'listening');
  const blocked = launch();
  assert.equal((await blocked.ask('boot', busy.address().port)).error, 'EADDRINUSE');
  blocked.kill();
  await blocked.exited;
  busy.close();
  const start = performance.now();
  const first = launch();
  const ready = await first.ask('boot');
  const startupMs = Math.round(performance.now() - start);
  assert.ok(ready.origin?.startsWith('http://127.0.0.1:'));
  const token = async origin => (await (await fetch(origin + '/api/bootstrap')).json()).csrfToken;
  const oldToken = await token(ready.origin);
  assert.ok(oldToken);
  let clock = performance.now(), maxGap = 0;
  const timer = setInterval(() => { const at = performance.now(); maxGap = Math.max(maxGap, at - clock); clock = at; }, 1);
  const loaded = await first.ask('load');
  clearInterval(timer);
  assert.equal(loaded.count, 10000);
  const interrupted = first.ask('load');
  first.kill();
  await assert.rejects(interrupted, /disconnected/);
  await first.exited;
  const next = launch();
  const again = await next.ask('boot', Number(new URL(ready.origin).port));
  assert.equal(again.origin, ready.origin);
  assert.notEqual(await token(again.origin), oldToken);
  await next.ask('close').catch(error => { if (error.message !== 'disconnected') throw error; });
  await next.exited;
  console.log(JSON.stringify({ startupMs, maxGap: Math.round(maxGap), startupMiB: Math.round(ready.rss/1048576), loadedMiB: Math.round(loaded.rss/1048576) }));
  app.exit(0);
}).catch(error => { live?.kill(); console.error(error.message); app.exit(1); });
