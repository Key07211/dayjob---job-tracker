// End-to-end attachment checks. Chromium uses its real file and request APIs,
// but the entire partition has local, synthetic HTTP and HTTPS endpoints.
const { app, BrowserWindow, session, webContents } = require('electron');
const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
require('../desktop/smoke/quiet.cjs')(app);
const dir = mkdtempSync(path.join(tmpdir(), 'evidence-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-networking');

async function run() {
  await app.whenReady();
  const host = 'https://careers.example.test';
  const file = { id:'resume',name:'Training-Resume-2026.txt',data:Buffer.from('sample-content-for-upload-evidence'),mime:'text/plain' };
  const pages = new Map(), received = [];
  const network = session.fromPartition('persist:dayjob-browser');
  for (const scheme of ['http','https']) network.protocol.handle(scheme, async request => {
    if (request.method === 'POST') {
      received.push({ url: request.url, file: Buffer.from(await request.arrayBuffer()).includes(file.data) });
      return new Response('', {status:200});
    }
    return new Response(pages.get(request.url) || '', {headers:{'Content-Type':'text/html;charset=utf-8'}});
  });
  const { openDatabase }=await import('../server/jobs/db.mjs');
  const { createRepository }=await import('../server/jobs/repository.mjs');
  const { createProtection }=await import('../server/protection.mjs');
  const { db }=openDatabase(':memory:');
  const repo=createRepository(db);
  const service=createProtection({db,repo,now:()=>new Date(),options:{
    reviewTransport:async()=>{ throw new Error('no remote transport'); },
  }});
  const win = new BrowserWindow({show:false,opacity:0,focusable:false,skipTaskbar:true,width:1100,height:800});
  const browser = require('../desktop/browser.cjs').createBrowser({
    window:win, appOrigin:'http://127.0.0.1:4318', settingsFile:path.join(dir,'prefs.json'),
    copy:()=>({}), getProfile:()=>({...service.profile(),firstName:'Pat'}),review:service.review,resumes:{pick:()=>({resume:file}),file:()=>file},
  });
  browser.setBounds({x:0,y:0,width:1024,height:700});
  browser.setAutoTrack(false);
  const agent = (key, action, input={}) => browser.agent(action, input, {by:'assistant',run:{key,own:true}});
  const test = async (key, handler, expected, attempts=1) => {
    const mode = service.profile().reviewMode;
    const url=host+'/job/'+mode+'-'+key;
    pages.set(url, `<form><label>Resume<input type="file" id="resume" accept=".txt"></label>
      <output id="receipt"></output><label>First name<input id="name"></label></form><script>
      window.changes=0;resume.onchange=async e=>{const file=e.target.files[0];changes++; ${handler}};
      </script>`);
    const before=received.length;
    await agent(key,'open',{url});
    const tab=webContents.getAllWebContents().find(c=>c.getURL()===url);
    if (key==='existing') await tab.executeJavaScript("receipt.innerText='Training-Resume-2026';true");
    if (key==='manual') await tab.executeJavaScript("const dt=new DataTransfer();dt.items.add(new File(['sample-content-for-upload-evidence'],'Training-Resume-2026.txt'));resume.files=dt.files;true");
    const result=await agent(key,'upload',{resumeId:file.id});
    assert.equal(result.attachmentStatus,expected);
    const second=await agent(key,'upload',{resumeId:file.id});
    assert.equal(second.attachmentStatus,expected);
    assert.equal(await tab.executeJavaScript('changes'),attempts);
    assert.equal(received.slice(before).filter(r=>r.file).length, key==='post' || key==='multipart' ? 1 : 0);
    if(key==='late') {
      await tab.executeJavaScript("receipt.innerText='Resume upload failed'; true");
      assert.equal((await agent(key,'upload',{resumeId:file.id})).attachmentStatus,'confirmed');
      assert.equal(await tab.executeJavaScript('changes'),2);
    }
    if(expected==='uncertain') {
      assert.ok(result.check);
      assert.ok(!second.check);
    }
    console.log('PASS',mode,key,expected);
  };
  // A file the user chose stays, and the form around it is still filled in.
  const own = async () => {
    const mode = service.profile().reviewMode, url = host + '/job/' + mode + '-own';
    pages.set(url, `<form><label>Resume<input type="file" id="resume" accept=".txt,.pdf"></label>
      <label>First name<input id="name" autocomplete="given-name"></label><button>Submit application</button></form>`);
    await agent('own','open',{url});
    const tab = webContents.getAllWebContents().find(c => c.getURL() === url);
    await tab.executeJavaScript("const dt=new DataTransfer();dt.items.add(new File(['mine'],'Own-File-Chosen.pdf'));resume.files=dt.files;true");
    const result = await agent('own','autofill',{});
    assert.equal(result.resume.reason, 'already');
    assert.equal(result.filled.length, 1);
    await assert.rejects(agent('own','upload',{resumeId:file.id}), /already has a file/);
    assert.equal(await tab.executeJavaScript("resume.files[0].name + '|' + document.getElementById('name').value"), 'Own-File-Chosen.pdf|Pat');
    console.log('PASS', mode, 'own file kept');
  };
  try {
    await test('post', "e.target.value='';await fetch('/upload',{method:'POST',body:file});", 'confirmed');
    await test('multipart', "e.target.value='';const form=new FormData();form.append('resume',file);await fetch('/upload',{method:'POST',body:form});", 'confirmed');
    await test('unrelated', "e.target.value='';await fetch('/analytics',{method:'POST',body:'irrelevant'});", 'uncertain');
    await test('picker', '', 'confirmed');
    await test('truncated', "e.target.value='';receipt.innerText='Training-Res…2026.txt';", 'confirmed');
    await test('stem', "e.target.value='';receipt.innerText='Training-Resume-2026';", 'confirmed');
    await test('retry', "e.target.value='';receipt.innerText=changes===1?'Resume upload failed':file.name;", 'confirmed',2);
    await test('existing', '', 'confirmed',0);
    await test('manual', '', 'confirmed',0);
    await test('late', "e.target.value=''; if(changes===2) receipt.innerText=file.name;", 'uncertain');
    await own();
    const state=await service.manage({type:'view'});
    await service.manage({type:'policy',nonce:state.nonce,baseRevision:state.profile.revision,settings:{...state.review,mode:'smart'}});
    await test('post', "e.target.value='';await fetch('/upload',{method:'POST',body:file});", 'confirmed');
    await test('retry', "receipt.innerText=changes===1?'Resume upload failed':file.name;", 'confirmed',2);
    await own();
    await test('failed', "e.target.value='';receipt.innerText='Resume upload failed';", 'failed',2);
  } finally { browser.dispose(); win.destroy(); await service.close(); db.close(); }
}
app.on('window-all-closed',()=>{});
run().then(()=>app.exit(0),err=>{console.error(err.stack);app.exit(1)});
