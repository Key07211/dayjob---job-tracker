// Test-only, no production entry point. Never accept a database path or a
// desktop operation. All fixtures disappear with the utility process.
import { createApp } from '../../server/app.mjs';
import { posting } from '../../server/jobs/normalize.mjs';

const channel = process.parentPort;
let instance, app;
channel.on('message', async ({ data }) => {
  const { version, epoch, requestId, op, port, deadline } = data;
  if (version !== 1 || !epoch || !requestId || deadline < Date.now() || (instance && instance !== epoch)) return;
  const reply = result => channel.postMessage({ version, epoch, requestId, ...result });
  try {
    if (op === 'boot' && !instance && Number.isInteger(port)) {
      instance = epoch;
      app = await createApp({ dataDir: ':memory:', startScheduler: false, notify() {},
        fetch: async () => { throw new Error('Offline'); }, jobspyDir: '' });
      const origin = await app.listen(port);
      reply({ origin, rss: process.memoryUsage().rss });
    } else if (op === 'load' && app) {
      for (let i = 0; i < 10000; i++) app.repo.upsertPosting(posting({ site: 'manual', externalId: String(i),
        title: 'Analyst ' + i, jobUrl: 'https://example.invalid/' + i, description: 'SQL design analysis '.repeat(25) }));
      app.repo.addResume({ name: 'sample', text: 'SQL', size: 3, mime: 'text/plain' });
      reply({ count: app.repo.listPostings().total, rss: process.memoryUsage().rss });
    } else if (op === 'close' && app) {
      await app.close();
      reply({ closed: true });
      process.exit(0);
    } else reply({ error: 'unsupported' });
  } catch (error) { reply({ error: error.code || 'failed' }); }
});
