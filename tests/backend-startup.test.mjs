import test from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';

test('opening a local feed does not load the MCP server, HTML parser or model client', async t => {
  const eager = new Set();
  const hook = registerHooks({ resolve(name, context, next) {
    if (name.startsWith('@modelcontextprotocol/sdk/') || name === '@anthropic-ai/sdk' || name === 'node-html-parser') eager.add(name);
    return next(name, context);
  } });
  t.after(() => hook.deregister());
  const { createApp } = await import('../server/app.mjs');
  const app = await createApp({ dataDir: ':memory:', startScheduler: false });
  t.after(() => app.close());
  const url = await app.listen(0);
  const page = await fetch(url + '/api/postings');
  assert.equal(page.status, 200);
  assert.equal((await page.json()).total, 0);
  assert.deepEqual([...eager], []);
  const { htmlToText } = await import('../server/jobs/normalize.mjs');
  assert.equal(htmlToText('<p>SQL</p>'), 'SQL');
});
