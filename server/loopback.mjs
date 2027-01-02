import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';

// Fetch rejects these TCP ports before making a request. A system-assigned
// port can be in this set even though listen(0) succeeded.
// https://fetch.spec.whatwg.org/#port-blocking
const blocked = new Set([
  0,1,7,9,11,13,15,17,19,20,21,22,23,25,37,42,43,53,69,77,79,87,95,101,102,103,104,
  109,110,111,113,115,117,119,123,135,137,139,143,161,179,389,427,465,512,513,514,515,
  526,530,531,532,540,548,554,556,563,587,601,636,989,990,993,995,1719,1720,1723,2049,
  3659,4045,4190,5060,5061,6000,6566,6665,6666,6667,6668,6669,6679,6697,10080
]);

// patience: how long (ms) to keep asking for a port that is taken or that Windows withholds. A program that has just
// ended may still hold it, and Windows lends whole ranges of ports to WSL and virtual networks for a while (EACCES).
export async function listenLoopback(server, port = 0, { patience = 0, signal, pause = 500 } = {}) {
  const until = Date.now() + patience;
  for (let attempt = 0; attempt < 8; attempt++) {
    for (;;) {
      server.listen(port, '127.0.0.1');
      try { await once(server, 'listening'); break; }
      catch (error) {
        if (!['EACCES', 'EADDRINUSE'].includes(error.code) || Date.now() + pause > until) throw error;
        await sleep(pause, undefined, { signal });
      }
    }
    const bound = server.address().port;
    if (port !== 0 || !blocked.has(bound)) return bound;
    await new Promise(resolve => server.close(resolve));
  }
  throw new Error('No browser-compatible local port was available.');
}
