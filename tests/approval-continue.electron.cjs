// A real browser card and form, only an in-memory protocol handler.
const assert = require('node:assert/strict');
const { app, BrowserWindow, session } = require('electron');
const { mkdtempSync } = require('node:fs');
const path = require('node:path');
const { tmpdir } = require('node:os');
const dir = mkdtempSync(path.join(tmpdir(), 'approval-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-networking');
require('../desktop/smoke/quiet.cjs')(app);
const delay = ms => new Promise(resolve => setTimeout(resolve,ms));
async function test() {
  await app.whenReady();
  const network = session.fromPartition('persist:dayjob-browser');
  let posts = 0;
  network.protocol.handle('https', req => {
    if (req.method === 'POST') posts++;
    return new Response(`<form onsubmit="event.preventDefault();fetch('/sent',{method:'POST'})"><label>City<input></label><button>Submit application</button></form>`,{headers:{'Content-Type':'text/html'}});
  });
  const window = new BrowserWindow({show:false,opacity:0,focusable:false,skipTaskbar:true,width:1100,height:800});
  let listener;
  const cards = [];
  const browser = require('../desktop/browser.cjs').createBrowser({window, appOrigin:'http://127.0.0.1:4318',
    settingsFile:path.join(dir,'settings.json'),copy:()=>({}),onApproval:card=>cards.push(card),sendingMs:200});
  browser.setBounds({x:0,y:0,width:1024,height:700});
  browser.setAutoTrack(false);
  const ctx = { by:'assistant', run:{key:'run1',own:true,job:'Sample role'},
    heed(callback) { listener=callback;return ()=>{listener=null;}; } };
  const run=(action,input={})=>browser.agent(action,input,ctx);
  async function card(count){
    for(let i=0;i<150 && cards.length<count;i++) await delay(20);
    assert.equal(cards.length,count);
    return cards.at(-1);
  }
  try {
    await run('open',{url:'https://example.test/jobs/1'});
    const controls = (await run('read')).elements;
    const submit = () => run('click',{ref:controls.find(e=>e.name==='Submit application').ref});
    const first = submit().catch(error=>error);
    const initial = await card(1);
    listener('message');
    const waiting = await first;
    assert.equal(browser.state().approval?.id,initial.id);
    assert.equal(waiting.pendingApproval,true);
    assert.equal(posts,0);
    await run('type',{ref:controls.find(e=>e.name==='City').ref,text:'Boston'});
    const second=submit();
    assert.equal((await card(2)).id,initial.id);
    listener('approve');
    await second;
    assert.equal(posts,1);
    assert.equal(browser.state().approval,null);
    console.log('PASS message, edit and approval use the same card with one POST');
    await run('read');
    const stopped=submit().catch(error=>error);
    await card(3);
    listener('stop');
    assert.equal((await stopped).status,409);
    assert.equal(posts,1);
    assert.equal(browser.state().approval,null);
    console.log('PASS stop dismisses the waiting card without sending');
  } finally { browser.dispose();window.destroy(); }
}
app.on('window-all-closed',()=>{});
test().then(()=>app.exit(0),e=>{console.error(e.stack);app.exit(1);});
