// Offline check of Dayjob's local page structures. Never send a recorded
// label or URL to a model. Only counts leave this process. Use a separate
// temporary Electron profile, with every connection intercepted.
const assert = require('node:assert/strict');
const { app, BrowserWindow, session } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const { mkdtempSync, readdirSync, readFileSync, statSync } = require('node:fs');
const { join } = require('node:path');
const { tmpdir } = require('node:os');
const { pageOf } = require('../desktop/form-replay.cjs');
const { PAGE_SOURCE } = require('../desktop/browser-page.cjs');
const { applicationFrames } = require('../desktop/application-frames.cjs');
const { autofillScript, planFill } = require('../desktop/autofill.cjs');

app.setPath('userData', mkdtempSync(join(tmpdir(), 'dayjob-template-')));
app.commandLine.appendSwitch('disable-background-networking');
const family = host =>
  ['workday', 'greenhouse', 'icims', 'oraclecloud', 'jobvite', 'ashby', 'joinhandshake', 'tiktok', 'linkedin'].find(key =>
    host.includes(key)
  ) || 'other';
const names = {
  greenhouse: 'https://job-boards.greenhouse.io/embed/job_app',
  icims: 'https://careers-example.icims.com/jobs/123/apply',
  ashby: 'https://jobs.ashbyhq.com/example/sample/application',
  jobvite: 'https://jobs.jobvite.com/example/job/example',
};
const profile = {
  firstName: 'Pat',
  lastName: 'Example',
  email: 'case@example.invalid',
  phone: '+1 416 555 0111',
  city: 'Toronto',
  address: '42 Test Street',
  country: 'Canada',
  state: 'Ontario',
  zip: 'A1A 1A1',
};
const allowed = "default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'; frame-src https: about:";
const root = 'https://fixture.example';
async function run() {
  const source = process.env.DAYJOB_FORM_FIXTURES;
  if (!source) throw new Error('Pass the Dayjob form-records folder in DAYJOB_FORM_FIXTURES.');
  await app.whenReady();
  const ses = session.fromPartition('offline-replay');
  const pages = new Map(),
    counts = {};
  ses.setPermissionRequestHandler((_c, _p, cb) => cb(false));
  ses.setPermissionCheckHandler(() => false);
  ses.webRequest.onBeforeRequest((details, done) => done({ cancel: !pages.has(details.url) || details.method !== 'GET' }));
  ses.protocol.handle(
    'https',
    r =>
      new Response(pages.get(r.url) || '', {
        headers: {
          'Content-Security-Policy': allowed,
          'Content-Type': 'text/html;charset=utf-8',
          'Cache-Control': 'no-store',
        },
      })
  );
  const w = new BrowserWindow({
    show: false,
    width: 1100,
    height: 820,
    webPreferences: { partition: 'offline-replay', sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  const wc = w.webContents;
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));
  const isolated = code => wc.executeJavaScriptInIsolatedWorld(1077, [{ code }]);
  let n = 0;
  const agent = applicationFrames(wc);
  const load = async html => {
    const url = root + '/' + ++n;
    pages.set(url, html);
    await wc.loadURL(url);
  };
  for (const dir of readdirSync(source, { withFileTypes: true })) {
    if (!dir.isDirectory() || dir.isSymbolicLink()) continue;
    const group = family(dir.name.toLowerCase());
    const area = join(source, dir.name);
    const stat = (counts[group] ??= {
      visits: 0,
      pages: 0,
      controls: 0,
      fields: 0,
      plans: 0,
      populated: 0,
      repeated: 0,
      withFields: 0,
      segments: 0,
      wrapped: 0,
      verified: 0,
    });
    stat.visits++;
    for (const f of readdirSync(area, { withFileTypes: true })) {
      if (!f.isFile() || f.isSymbolicLink() || !/^skeleton-\d+\.json$/.test(f.name)) continue;
      const file = join(area, f.name);
      if (statSync(file).size > 524288) continue;
      const data = JSON.parse(readFileSync(file, 'utf8'));
      if (!data.tree || data.version !== 1) continue;
      const html = pageOf(data, { otherSite: () => 'about:blank' });
      pages.clear();
      await load(html);
      const snap = await isolated(PAGE_SOURCE + '.snapshot({})');
      const values = await isolated(PAGE_SOURCE + '.values({})');
      const fields = await isolated(autofillScript('replayScan', 'scan'));
      const plan = planFill(fields, profile);
      stat.pages++;
      stat.controls += snap.elements.length;
      stat.segments += snap.elements.filter(item => item.role === 'spinbutton').length;
      stat.fields += values.fields.length;
      stat.plans += plan.fills.length;
      if (plan.fills.length) {
        // These pages have no scripts, form actions or network. Exercise
        // only the synthetic profile in the ephemeral replay and rescan.
        await isolated(autofillScript('replayScan', 'fill', plan.fills));
        const again = await isolated(autofillScript('replayScan', 'scan'));
        const filled = new Set(again.filter(item => item.filled).map(item => item.index));
        stat.populated += plan.fills.filter(item => filled.has(item.index)).length;
        stat.repeated += planFill(again, profile).fills.filter(item => filled.has(item.index)).length;
      }
      if (values.fields.length) stat.withFields++;
      if (!names[group]) continue;
      pages.clear();
      const address = names[group] + '?fixture=' + n;
      pages.set(address, html);
      await load('<iframe width="1070" height="780" src="' + address + '"></iframe>');
      const read = method => agent.invoke(method, {}, () => isolated(PAGE_SOURCE + '.' + method + '({})'));
      const embedded = await read('snapshot');
      const inside = await read('values');
      const fieldsOf = v => v.fields.map(e => [e.kind, e.label, !!e.required]);
      stat.wrapped++;
      if (
        JSON.stringify(fieldsOf(inside)) === JSON.stringify(fieldsOf(values)) &&
        embedded.elementCount === snap.elementCount &&
        inside.fields.every(e => /^e0\d{3,6}$/.test(e.ref))
      )
        stat.verified++;
    }
  }
  console.log(JSON.stringify(counts));
  for (const group of Object.values(counts)) {
    assert.equal(group.wrapped, group.verified);
    assert.equal(group.repeated, 0);
  }
  assert.ok(n > 0, 'No saved structures found.');
  w.destroy();
}
run().then(
  () => app.exit(0),
  error => {
    console.error('Replay failed', error.name, error.code || '', error.stack?.match(/[\w-]+\.cjs:\d+:\d+/g)?.slice(0, 2));
    app.exit(1);
  }
);
