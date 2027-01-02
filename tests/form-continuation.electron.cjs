// All navigation and form endpoints are local fixtures, including the reload.
const { app, BrowserWindow, session, webContents } = require('electron');
const assert = require('node:assert/strict');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
require('../desktop/smoke/quiet.cjs')(app);
const dir = mkdtempSync(path.join(tmpdir(), 'form-continuation-'));
app.setPath('userData', dir);
app.commandLine.appendSwitch('disable-background-networking');

async function main() {
  await app.whenReady();
  const pages = new Map(), errors = [];
  const network = session.fromPartition('persist:dayjob-browser');
  let posts = 0;
  for (const scheme of ['http', 'https']) network.protocol.handle(scheme, request => {
    if (request.method === 'POST') posts++;
    return new Response(pages.get(request.url) || '', { headers: { 'Content-Type':'text/html; charset=utf-8', 'Cache-Control':'no-store' } });
  });
  const window = new BrowserWindow({ show:false, opacity:0, focusable:false, skipTaskbar:true, width:1100, height:800 });
  let version = 1, changeProfile = false;
  const browser = require('../desktop/browser.cjs').createBrowser({
    window, appOrigin:'http://127.0.0.1:4318', settingsFile:path.join(dir,'browser.json'), copy:()=>({}), getProfile:()=>({
      firstName: version === 1 ? 'Original' : 'Current', reviewEnabled: true, reviewMode: 'smart', epoch:'session', revision:version
    }),
    review: async request => {
      if (changeProfile && request.op === 'before') { version++; changeProfile = false; }
      return {local:true,ready:true,issues:[],deferred:[],warnings:[]};
    },
  });
  browser.setBounds({x:0,y:0,width:1024,height:700});
  browser.setAutoTrack(false);
  const test = async (key, body, verify) => {
    const url = 'https://example.test/jobs/'+key;
    pages.set(url, '<h1>Apply</h1><form onsubmit="event.preventDefault();fetch(\'/submit\',{method:\'POST\'})">'+body+'</form>');
    const action = (name,input={}) => browser.agent(name,input,{by:'assistant',run:{key,own:true,job:'Test'},batch:{home:'example.test'}});
    await action('open',{url});
    const page = webContents.getAllWebContents().find(c=>c.getURL()===url);
    const js = code => page.executeJavaScript(code);
    const read = async () => (await action('read')).elements;
    try { await verify({action, page, js, read, refs:await read()}); console.log('PASS',key); }
    catch(e) { errors.push([key,e.stack]); }
    finally { browser.endRun(key,{all:true}); }
  };
  try {
    const field = '<label>Town<input id="town"></label>';
    await test('self-refresh', field+'<label>State<input id="state"></label><script>if(sessionStorage.refresh) document.querySelector("form").insertAdjacentHTML("afterbegin","<label>County<input id=county></label>");</script>', async ({action,js,refs,page}) => {
      const next = new Promise(resolve => page.once('did-finish-load', resolve));
      await js('sessionStorage.refresh=1;setTimeout(()=>location.reload(),0);true');
      await next;
      await action('type',{ref:refs[0].ref,text:'Irvine'});
      assert.deepEqual(await js('[town.value, county.value]'), ['Irvine','']);
      await action('type',{ref:refs[1].ref,text:'CA'});
      assert.deepEqual(await js('[town.value, state.value, county.value]'), ['Irvine','CA','']);
    });
    const groups = '<fieldset id="work"><legend>Work</legend>'+field+'</fieldset><fieldset><legend>Home</legend><label>Town<input id="other"></label></fieldset>';
    await test('profile-revision',field,async ({action,js,refs})=>{
      changeProfile = true;
      const result = await action('type',{ref: refs[0].ref,text:'Irvine'});
      assert.equal(version, 2);
      assert.equal(result.typed.value,'Irvine');
      assert.equal(await js('town.value'),'Irvine');
    });
    await test('autofill-profile','<label>First name<input id="first"></label>',async ({action,js})=>{
      version = 1;
      changeProfile = true;
      await action('autofill',{resume:false});
      assert.equal(version, 2);
      assert.equal(await js('first.value'), 'Current');
    });
    await test('same-letter-after-refresh','<label>Cover letter<textarea id="letter"></textarea></label>',async ({action,js,page})=>{
      const original = await action('read');
      const next = new Promise(resolve=>page.once('did-finish-load',resolve));
      page.reload();
      await next;
      const text='Sample letter for an application. '.repeat(6);
      const result=await action('letter',{expectedPage:original.page,text});
      assert.equal(result.letter.as,'text');
      assert.equal(await js('letter.value'),text);
    });
    await test('replacement',groups,async ({action,js,refs}) => {
      await js('work.outerHTML=work.outerHTML; true');
      await action('type',{ref:refs[0].ref,text:'Irvine'});
      assert.deepEqual(await js('[town.value, other.value]'), ['Irvine','']);
    });
    await test('replacement-mid-batch',field+'<label>Country<input id="country"></label><label>Country<input id="other"></label>', async ({action,js,refs})=>{
      await js("town.oninput=()=>{country.outerHTML=country.outerHTML};true");
      const result = await action('answers',{answers:[{ref:refs[0].ref,value:'Irvine'},{ref:refs[1].ref,value:'US'}]});
      assert.equal(result.answered,1);
      assert.equal(result.failed,1);
      assert.equal(result.reading.elements.filter(e=>e.name==='Country').length,2);
      assert.deepEqual(await js('[town.value,country.value,other.value]'),['Irvine','','']);
    });
    await test('manual-edit',field,async ({action,js,refs}) => {
      await js("town.value='Entered by user';true");
      const result=await action('type',{ref:refs[0].ref,text:'Do not overwrite'});
      assert.equal(await js('town.value'),'Entered by user');
      assert.equal(result.skipped,true);
    });
    await test('ambiguous',field,async ({action,js,refs}) => {
      await js(`town.outerHTML='<input aria-label="Town"><input aria-label="Town"><input type="password" value="private-password"><input autocomplete="one-time-code" aria-label="Verification code" value="421987">';true`);
      const result=await action('type',{ref:refs[0].ref,text:'Irvine'});
      assert.equal(result.skipped,true);
      assert.equal(result.reading.elements.filter(e=>e.name==='Town').length,2);
      assert.doesNotMatch(JSON.stringify(result),/private-password|421987/);
      assert.deepEqual(await js('Array.from(document.querySelectorAll("input")).slice(0,2).map(i=>i.value)'),['','']);
    });
    const cover = '<div style="position:fixed;z-index:99;inset:0;background:white">Locked</div>';
    await test('covered-button', '<button type="button" onclick="window.pressed=true">Add detail</button>'+field+cover, async ({action,js,refs}) => {
      const ref=refs.find(e=>e.name==='Add detail').ref;
      await assert.rejects(action('click',{ref}),/covered by/);
      const result=await action('click',{ref});
      assert.equal(result.skipped,true);
      assert.match(result.note,/Add detail/);
      assert.equal(await js('!!window.pressed'),false);
      await js('document.querySelector("div").remove();true');
      await action('type',{ref:refs.find(e=>e.name==='Town').ref,text:'Irvine'});
      assert.equal(await js('town.value'),'Irvine');
    });
    await test('covered-forward','<button type="submit">Submit application</button>'+cover,async ({action,refs,js})=>{
      const ref = refs[0].ref;
      await assert.rejects(action('click',{ref}),/covered by/);
      const skipped = await action('click',{ref});
      assert.equal(skipped.skipped,true);
      assert.match(skipped.note,/Submit application/);
      assert.equal(posts,0);
    });
    await test('hidden-required','<label>University<input required id="school"></label>'+field+'<button>Submit application</button>',async({action,refs,js})=>{
      const ref = refs.find(e=>e.name==='University').ref;
      await js('school.hidden=true;true');
      await assert.rejects(action('type',{ref,text:'University'}),/hidden|view/i);
      const result=await action('type',{ref,text:'University'});
      assert.equal(result.skipped,true);
      await action('type',{ref:refs.find(e=>e.name==='Town').ref,text:'Irvine'});
      assert.equal(await js('town.value'),'Irvine');
      await assert.rejects(action('click',{ref:refs.find(e=>e.name==='Submit application').ref}), e =>
        e.parked?.kind==='missing' && e.parked.missing[0].label==='University');
      assert.equal(posts,0);
    });
  } finally {
    browser.dispose();
    window.destroy();
  }
  assert.deepEqual(errors,[]);
}
app.on('window-all-closed',()=>{});
main().then(()=>app.exit(0),error=>{console.error(error.stack);app.exit(1)});
