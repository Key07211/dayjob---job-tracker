// Local HTTP fixtures, real Dayjob browser and assistant. No external model or employer.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { setTimeout: wait } = require('node:timers/promises');
const { app, BrowserWindow, session } = require('electron');
require('../desktop/smoke/quiet.cjs')(app);
const { createBrowser } = require('../desktop/browser.cjs');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dj-preflight-'));
app.setPath('userData', root);
app.commandLine.appendSwitch('disable-background-networking');

async function main() {
  await app.whenReady();
  const { createApp } = await import('../server/app.mjs');
  const { posting } = await import('../server/jobs/normalize.mjs');
  const net = session.fromPartition('persist:dayjob-browser');
  const requests = new Map();
  const messages = [];
  const received = [];
  const alternatives = [
    { ref: 'R-3141', location: 'Austin, TX', matches: true },
    { ref: 'R-6155', location: 'Boston, MA', matches: false },
  ];
  for (const scheme of ['https', 'http']) net.protocol.handle(scheme, req => {
    const { pathname, hostname } = new URL(req.url);
    if (!hostname.endsWith('.example') || req.method !== 'GET') throw Error('Unexpected request');
    const n = (requests.get(pathname) || 0) + 1;
    requests.set(pathname, n);
    const alternate = alternatives.find(item => pathname === '/positions/' + item.ref);
    if (alternate) {
      const [title, company] = alternate.matches ? ['Data Analyst', 'Example'] : ['Accountant', 'Other'];
      return new Response(`<html><title>${title} · ${company}</title><body>
        <h1>${title}</h1><h2>${company}</h2><p>${alternate.location}</p><button>Apply now</button></body></html>`,
        { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    const expired = alternatives.some(item => pathname === '/jobs/' + item.ref);
    const code = expired || pathname === '/dead' || (pathname === '/retry' && n === 1) || pathname === '/live' || pathname === '/gate' ? 404 :
      pathname === '/removed' ? 410 : pathname === '/limited' ? 429 : 200;
    const contents = pathname === '/gate' ? '<h1>Sign in</h1><input type="password">' : code === 200 || pathname === '/live'
      ? '<h1>Analyst at Sample Company</h1><button>Apply now</button>' : '<h1>Not Found</h1>';
    return new Response('<html><title>Sample</title><body>' + contents + '</body></html>',
      {status:code, headers:{'content-type':'text/html; charset=utf-8'}});
  });
  const window = new BrowserWindow({ show:false, width:1024, height:760 });
  const browser = createBrowser({ window, appOrigin:'http://127.0.0.1:4318', settingsFile:path.join(root,'browser.json'),
    copy:()=>({}), getProfile:()=>({}) });
  browser.setBounds({ x:0, y:0, width:980, height:700 });
  const engine = { id:'claude-cli', status:async()=>({available:true}), live:()=>false, close(){}, closeAll(){},
    async send({text,onText,onStep,callTool}) {
      messages.push(text);
      const id = /posting (\S+) \(/.exec(text)?.[1];
      if (id) await callTool('open_application',{id});
      onStep({model:'fake',usage:{inputTokens:10,outputTokens:1}});
      onText('Fixture complete.');
      return {model:'fake',rounds:1};
    } };
  let externalRequests = 0;
  const service = await createApp({ dataDir:':memory:', distDir:root, startScheduler:false, notify(){},
    fetch: async () => { externalRequests++; throw Error('Unexpected server-side network request'); },
    detectJobspy:async()=>({available:false}), assistantEngines:{'claude-cli':engine},
    providers:{'claude-cli':{id:'claude-cli',status:async()=>({available:true})}},
    browser:{...browser, preflight:true, run:async (action,input,ctx)=>{
      assert.ok(['open','read'].includes(action));
      const result=await browser.agent(action,input,ctx);
      received.push([action,result.page?.id,result.status,result.facts?.applyOpen]);
      return result;
    }}});
  try {
    const origin = await service.listen(0);
    const {csrfToken}=await (await fetch(origin+'/api/bootstrap')).json();
    const call=async (name,body)=>{
      const response=await fetch(origin+'/api/assistant/'+name,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-Dayjob-Token':csrfToken},body:body?JSON.stringify(body):undefined});
      assert.ok(response.ok,name+' HTTP '+response.status);
      return response.json();
    };
    const apply = async postingId => {
      const { run } = await call('applications', { postingId });
      for (let i = 0; i < 240; i++) {
        const record = await call('conversations/' + run.id);
        if (record.run.state === 'done') return record;
        await wait(50);
      }
      assert.fail('Application did not finish: ' + postingId);
    };
    for (const key of ['dead','removed','retry','live','gate','limited','normal']) {
      const prior=messages.length;
      received.length=0;
      const jobUrl='https://'+key+'.example/'+key;
      const row=service.repo.upsertPosting(posting({site:'manual',title:'Analyst '+key,company:'Sample Company',externalId:key,jobUrl,description:'Example'}));
      const record = await apply(row.id);
      const { run } = record;
      const gone=key==='dead'||key==='removed';
      const retry=gone||key==='retry';
      console.log(key,record.run.outcome,'model',messages.length-prior,'requests',requests.get('/'+key),JSON.stringify(received));
      assert.equal(record.run.state,'done');
      assert.equal(requests.get('/'+key),retry?2:1);
      if (retry) assert.equal(received[0][1],received[1][1]);
      assert.equal(messages.length-prior,gone?0:1);
      assert.equal(Boolean(service.repo.getPosting(row.id).closedAt),gone);
      if(gone){
        assert.equal(record.run.outcome,'gone');
        assert.equal(record.turns.at(-1).endReason.outcome,'gone');
        assert.equal(record.turns.at(-1).stopped,false);
        assert.equal((await browser.runPages(run.id)).length,0);
        await call('runs/'+run.id+'/reopen',{});
        assert.equal(service.repo.getPosting(row.id).closedAt,null);
      } else if (key==='normal'||key==='retry') assert.match(messages.at(-1),/Analyst at Sample Company/);
    }
    // Identical saved metadata cannot vouch for the actual page the second board serves.
    for (const { ref, location, matches } of alternatives) {
      const prior = messages.length;
      received.length = 0;
      const add = (site, jobUrl) => service.repo.upsertPosting(posting({
        site, externalId: ref, company: 'Example', title: 'Data Analyst', location, jobUrl,
      }));
      const primary = add('manual', 'https://jobs.example/jobs/' + ref);
      const alternate = add('indeed', 'https://careers.example/positions/' + ref);
      assert.equal(service.repo.getPosting(alternate.id).duplicateOf, primary.id);
      const record = await apply(primary.id);
      console.log(ref, record.run.outcome, 'model', messages.length - prior, JSON.stringify(received));
      assert.equal(requests.get('/jobs/' + ref), 2);
      assert.equal(requests.get('/positions/' + ref), 1);
      const actions = ['open', 'open', 'open'];
      if (matches) actions.push('read');
      assert.deepEqual(received.map(([action]) => action), actions);
      assert.ok(received[0][1] && received.every(([, tab]) => tab === received[0][1]));
      assert.equal(messages.length - prior, matches ? 1 : 0);
      assert.equal(service.repo.getPosting(primary.id).closedAt, null);
      assert.equal(service.repo.getPosting(alternate.id).closedAt, null);
      if (matches) {
        assert.match(messages.at(-1), /careers\.example\/positions\/R-3141/);
      } else {
        assert.equal(record.run.outcome, 'needs-user');
        assert.equal(record.turns.at(-1).endReason.outcome, 'needs-user');
      }
    }
    assert.equal(externalRequests, 0);
  } finally {
    await service.close();
    browser.dispose();
    window.destroy();
  }
}
main().then(()=>app.exit(0),e=>{console.error(e.stack);app.exit(1)});
