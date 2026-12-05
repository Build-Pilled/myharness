import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { launchBrowser } from './headless-browser.mjs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-recent-activity-browser-'));
await build({ stdin: { contents: `import {render} from 'preact';
 import {Sidebar} from './packages/app/src/sidebar.tsx'; import {Chat} from './packages/app/src/chat.tsx';
 import {useRoute} from './packages/app/src/route.ts'; import {api,useLive} from './packages/app/src/api.ts';
 function Host(){const route=useRoute();const [world]=useLive(()=>api('GET','/bots'),[]);
 return <div class="app"><Sidebar world={world} route={route} onSettings={()=>{}} />
 {route.v==='bot'&&<Chat key={route.bot} bot={route.bot} session={route.session} msg={route.msg} world={world}/>}</div>;}
 render(<Host/>,document.getElementById('root'));`, resolveDir: repo, loader: 'tsx' }, outfile: root+'/app.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' } });
const bot = id => ({id,name:id,description:'',mark_seed:id,model:null,thinking:null,roster:[],leads:[],live:[],unread:0,problems:[],state:{kind:'idle'},active:[],last:null});
const world = {bots:[bot('alpha'),bot('beta')],teams:[],problems:[]};
world.bots[0].active=[{session:'a1',kind:'working'},{session:'a2',kind:'working'}];
const message = (id, ts, text) => ({id,ts,from:{bot:'alpha',session:'a1'},to:{bot:'beta',session:'b1'},kind:'message',text,delivered:ts});
const skew = Number(process.env.ACTIVITY_CLOCK_SKEW ?? 90000);
const now = Date.now()+skew;
const rows = Array.from({length:105},(_,i)=>message('m_'+String(105-i).padStart(4,'0'),new Date(now-60000-i*1000).toISOString(),'[from alpha · "Envelope TASK-999"]\n\n START-TASK-1 preview first line\nsecond line must not show'));
const previewCases = [
 {text:'START-TASK-1 '+ 'long preview '.repeat(30)+'SECOND-TASK-4', task:'START-TASK-1', chip:null},
 {text:'  Status: MID-TASK-2 ready; SECOND-TASK-4 follows  ', task:'MID-TASK-2', chip:null},
 {text:'Ready for review', below:'FALLBACK-TASK-3 details', task:null, chip:'FALLBACK-TASK-3'},
 {text:'No identifier here', task:null, chip:null},
];
for (const [i,c] of previewCases.entries()) rows[i].text='[from alpha · "Envelope TASK-999"]\n\n'+c.text+'\n'+(c.below??'second line must not show');
rows[10].text='[from alpha · raw]\nPEEK-TASK-4  raw **not markdown**\nhttps://example.com/peek\n'+('Long line  with spaces\n'.repeat(200))+'FINAL LINE';
const streams=new Set();
const push=(message)=>{rows.unshift(message);for(const res of streams)res.write('data: '+JSON.stringify({type:'bridge_message',from:message.from,to:message.to,kind:message.kind,message})+'\n\n');};
let pageLoads=0;
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://x'),path=url.pathname;
 if(path==='/'){res.setHeader('content-type','text/html');res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>');return;}
 if(path==='/app.js'||path==='/styles.css'){res.setHeader('content-type',path.endsWith('.js')?'text/javascript':'text/css');res.end(readFileSync(path.endsWith('.js')?root+'/app.js':repo+'/packages/app/src/styles.css'));return;}
 if(path.endsWith('/events')){res.writeHead(200,{'content-type':'text/event-stream'});res.write(':\n\n');if(path==='/events')streams.add(res);res.on('close',()=>streams.delete(res));return;}
 res.setHeader('content-type','application/json');
 if(path==='/bridge-messages'){pageLoads++;const offset=url.searchParams.get('before')?rows.findIndex(r=>r.id===url.searchParams.get('before'))+1:0;const items=rows.slice(offset,offset+100);res.end(JSON.stringify({items,total:rows.length,next:offset+100<rows.length?items.at(-1).id:null}));return;}
 if(path==='/bots')res.end(JSON.stringify(world));
 else if(/^\/bots\/[^/]+\/sessions$/.test(path))res.end(JSON.stringify({index:{folders:[]},sessions:[{id:'b1',title:'Receiver',created:rows[0].ts}]}));
 else if(['/bridges','/models'].includes(path)||path.endsWith('/skills'))res.end('[]');
 else if(/^\/sessions\/[^/]+\/[^/]+$/.test(path))res.end(JSON.stringify({session:{id:'b1'},messages:[{entry:'frame',role:'user',text:rows[0].text,toolCalls:[],timestamp:rows[0].ts}],links:[rows[0]],incoming:[],pending:[],entries:[],running:false,outbound:[]}));
 else res.end('{}');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const profile = root + '/brave-smoke-profile-' + Date.now();
const browser = launchBrowser(profile, ['--window-size=900,1000']);
const pause = (n = 60) => new Promise(r => setTimeout(r, n));
let ws;
try {
  const debugPort = await browser.debugPort(12000);
  const target = await (await fetch('http://127.0.0.1:' + debugPort + '/json/new?http://127.0.0.1:' + port, { method: 'PUT' })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pending = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } });
  const cdp = (method, params = {}) => new Promise(r => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  await cdp('Page.enable');
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.method === 'Page.javascriptDialogOpening') { console.error('DIALOG', m.params.type, m.params.message); void cdp('Page.handleJavaScriptDialog', { accept: true }); } });
  const evaluate = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
  const codes = { '6': 54, ' ': 32, Home:36,End:35,PageDown:34,PageUp:33,ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, Tab: 9, '/': 191, a: 65, '3': 51, p: 80 };
  const keyCode = k => (k === '/' ? 'Slash' : k === ' ' ? 'Space' : k.length === 1 ? (/\d/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase()) : k);
  const key = async (k, modifiers = 0) => {
    if (process.env.TRACE) console.error('key', k, modifiers);
    const base = { key: k, code: keyCode(k), windowsVirtualKeyCode: codes[k], modifiers };
    const text = !modifiers && (k === 'Enter' ? '\r' : k.length === 1 ? k : undefined);
    await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await pause(80);
  };
  const until = async (expr, what) => { for (let i = 0; i < 100; i++) { if (await evaluate(expr)) return; await pause(); } throw new Error('timed out: ' + what); };

  const click = async selector => {
    const point = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
    await pause(80);
  };
  await until(`document.querySelectorAll('[data-nav=bot]').length===2`, 'Sidebar ready');
  assert.equal(await evaluate(`!!document.querySelector('[title="Recent activity (⌘/)"]')`),true,'Recent activity button is present');
  await pause(150);
  const popupState = () => evaluate(`({active:!!document.querySelector('.active-pop'),recent:!!document.querySelector('.ra-modal'),focus:document.activeElement.dataset.activeSession||document.activeElement.getAttribute('aria-label')||document.activeElement.className})`);
  await key('p',4);
  await key('6',4);await key('ArrowDown');
  assert.equal((await popupState()).focus,'alpha/a2');
  await key('/',4);
  await until(`document.querySelectorAll('.ra-row').length===100`, 'layered activity loaded');
  await key('ArrowRight');
  assert.equal(await evaluate(`!!document.querySelector('.ra-message')`),true,'Right opens in-place message');
  await key('Escape');
  assert.equal((await popupState()).recent,true,'peek Escape returns only to list');
  const beforeEscape=await popupState();
  assert.equal(beforeEscape.active&&beforeEscape.recent,true,'both popups stay open');
  await key('Escape');
  assert.deepEqual(await popupState(),{active:true,recent:false,focus:'alpha/a2'},`first Escape closes Recent activity, returning to its Active sessions opener; before Escape: ${JSON.stringify(beforeEscape)}`);
  await key('Escape');
  assert.deepEqual(await popupState(),{active:false,recent:false,focus:'Search bots and threads'},'second Escape closes Active sessions and restores its original opener');
  const firstLoads=pageLoads;
  await key('/',4);
  await until(`document.querySelectorAll('.ra-row').length===100`, 'first page');
  assert.equal(await evaluate(`document.querySelectorAll('.ra-row.unread').length`),0,'first-use baseline comes from daemon, not host clock');
  assert.equal(pageLoads,firstLoads+1,'opening refreshes page one');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.ra-row')).slice(0,4).map(row=>({
    text:row.querySelector('.ra-text').textContent,
    tasks:Array.from(row.querySelectorAll('.ra-inline-task'),el=>el.textContent),
    chip:row.querySelector('.ra-task')?.textContent??null
  }))`),previewCases.map(c=>({text:c.text,tasks:c.task?[c.task]:[],chip:c.chip})),
  'start/mid-line ids highlighted once in place, below-line chip retained, no-id unchanged; preview whitespace preserved');
  assert.equal(await evaluate(`document.activeElement.dataset.activityId`),rows[0].id,'newest row focused');
  assert.equal(await evaluate(`Math.round(document.querySelector('.ra-modal').getBoundingClientRect().width)`),560);
  await key('ArrowDown'); const selected=await evaluate(`document.activeElement.dataset.activityId`);
  await key('/',4);assert.equal(await evaluate(`document.activeElement.dataset.activityId`),selected,'shortcut does not toggle or refocus');
  await key('Home');assert.equal(await evaluate(`document.activeElement.dataset.activityId`),rows[0].id);
  for(let i=0;i<10;i++)await key('ArrowDown');
  const peekId=rows[10].id;
  const savedTop=await evaluate(`document.querySelector('.ra-list').scrollTop`);
  assert.ok(savedTop>0,'selected message is scrolled down');
  const listRestored=async()=>{
    assert.equal(await evaluate(`document.activeElement.dataset.activityId`),peekId,'same row focused on return/reopen');
    assert.equal(await evaluate(`document.querySelector('.ra-list').scrollTop`),savedTop,'exact list scroll restored');
  };
  await key('ArrowRight');
  assert.equal(await evaluate(`document.querySelector('.ra-message-text').textContent`),rows[10].text,'full raw text including envelope, whitespace and tail');
  assert.equal(await evaluate(`document.querySelector('.ra-message .ra-task').textContent`),'PEEK-TASK-4');
  assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.ra-message .ra-name'),n=>n.textContent)`),['alpha','beta']);
  assert.equal(await evaluate(`document.querySelector('.ra-message time').dateTime`),rows[10].ts);
  assert.equal(await evaluate(`document.querySelector('.ra-message-text a').href`),'https://example.com/peek');
  for(const light of [false,true]){
    await evaluate(`document.documentElement.classList.toggle('light',${light})`);
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0});
    const openStyle=()=>evaluate(`(()=>{const el=document.querySelector('.ra-open'),s=getComputedStyle(el);return {
      background:s.backgroundColor,border:s.borderWidth,decoration:s.textDecorationLine,cursor:s.cursor,
      lineHeight:parseFloat(s.lineHeight),fontSize:parseFloat(s.fontSize),height:el.getBoundingClientRect().height,
      padding:s.padding,shadow:s.boxShadow,transform:s.transform,color:s.color};})()`);
    const idle=await openStyle();
    assert.ok(idle.lineHeight>=idle.fontSize,'Open text has a full line box, not icon-only zero line-height');
    assert.ok(idle.height>=idle.lineHeight,'Open text fits inside its control');
    assert.equal(idle.background,'rgba(0, 0, 0, 0)');assert.equal(idle.border,'0px');
    assert.equal(idle.decoration,'none');assert.equal(idle.cursor,'pointer');
    const point=await evaluate(`(()=>{const r=document.querySelector('.ra-open').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
    const hover=await openStyle();
    assert.deepEqual({...hover,color:idle.color},idle,'Open hover changes colour at most, never adds a pill');
    const back=await evaluate(`(()=>{const el=document.querySelector('[aria-label="Back to activity list"]'),s=getComputedStyle(el);return {lineHeight:parseFloat(s.lineHeight),fontSize:parseFloat(s.fontSize),height:el.getBoundingClientRect().height,act:el.classList.contains('act')};})()`);
    assert.equal(back.act,false,'back arrow does not inherit .act');
    assert.ok(back.lineHeight>=back.fontSize&&back.height>=back.lineHeight,'back arrow has a full-height line box');
    await key('Tab',8);
    assert.equal(await evaluate(`document.activeElement.matches('.ra-open')`),true,'Open is keyboard reachable from message');
    assert.equal(await evaluate(`document.activeElement.matches(':focus-visible')&&getComputedStyle(document.activeElement).outlineStyle==='solid'&&parseFloat(getComputedStyle(document.activeElement).outlineWidth)>=2`),true,'Open has a visible keyboard focus ring');
    await key('Tab');
    assert.equal(await evaluate(`document.activeElement.matches('.ra-message')`),true);
  }
  await evaluate(`document.documentElement.classList.remove('light')`);
  await cdp('Input.dispatchMouseEvent',{type:'mouseMoved',x:0,y:0});
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.ra-message-view')).animationDuration`),'0.15s');
  await cdp('Emulation.setEmulatedMedia',{features:[{name:'prefers-reduced-motion',value:'reduce'}]});
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.ra-message-view')).animationName`),'none','reduced motion disables transition');
  await cdp('Emulation.setEmulatedMedia',{features:[]});
  await click('.ra-message-text a');
  const linkTargets=(await cdp('Target.getTargets')).result.targetInfos;
  assert.ok(linkTargets.some(t=>t.url==='https://example.com/peek'),'raw link opens browser target');
  for(const t of linkTargets.filter(t=>t.targetId!==target.id))await cdp('Target.closeTarget',{targetId:t.targetId});
  await evaluate(`(()=>{const r=document.createRange();r.selectNodeContents(document.querySelector('.ra-message-text'));getSelection().removeAllRanges();getSelection().addRange(r)})()`);
  assert.equal(await evaluate(`getSelection().toString()`),rows[10].text,'raw text selectable for copying');
  await evaluate(`getSelection().removeAllRanges()`);
  for(const k of ['ArrowDown','PageDown','End']){await key(k);assert.ok(await evaluate(`document.querySelector('.ra-message').scrollTop`)>0,k+' scrolls message');}
  await key('Home');await until(`document.querySelector('.ra-message').scrollTop===0`,'Home scrolls to start');
  await key('End');await key('PageUp');await key('ArrowUp');
  await key('ArrowLeft');await listRestored();
  await click('[data-activity-id="'+peekId+'"]');
  assert.equal(await evaluate(`!!document.querySelector('.ra-message')`),true,'row click peeks rather than jumps');
  await click('[aria-label="Back to activity list"]');await listRestored();
  await key('ArrowRight');await key('Escape');await listRestored();
  await key('Escape');await key('/',4);await listRestored();
  await key('Enter');await until(`!document.querySelector('.ra-modal')`,'list Enter opens conversation');
  await key('/',4);await listRestored();
  await key('ArrowRight');await key('Enter');await until(`!document.querySelector('.ra-modal')`,'peek Enter opens conversation');
  await key('/',4);await listRestored();
  await key('ArrowRight');await click('.ra-open');await until(`!document.querySelector('.ra-modal')`,'Open button opens conversation');
  await key('/',4);await listRestored();
  await key('Home');
  const beforeNewOffset=await evaluate(`document.activeElement.getBoundingClientRect().top-document.querySelector('.ra-list').getBoundingClientRect().top`);
  await key('Escape');assert.equal(await evaluate(`!!document.querySelector('.ra-modal')`),false);
  await click('[title="Recent activity (⌘/)"]');
  await key('Escape');assert.equal(await evaluate(`document.activeElement.title`),'Recent activity (⌘/)','focus returns to opener');
  const live=message('m_live',new Date(Date.now()+skew).toISOString(),'[from alpha · live]\nLIVE-TASK-2 fresh message');
  live.error='Example failed delivery';
  const beforeLive=pageLoads;
  push(live);await until(`!!document.querySelector('.ra-badge')`,'closed badge');
  assert.equal(pageLoads,beforeLive,'live prepend does not fetch pages');
  await key('/',4);await until(`document.querySelector('.ra-row')?.dataset.activityId==='m_live'`,'live prepend without reload');
  assert.equal(pageLoads,beforeLive+1);
  assert.equal(await evaluate(`document.activeElement.dataset.activityId`),'m_0105','new arrival preserves selected identity');
  assert.ok(Math.abs(await evaluate(`document.activeElement.getBoundingClientRect().top-document.querySelector('.ra-list').getBoundingClientRect().top`)-beforeNewOffset)<1,'new arrival preserves selected row visual offset');
  assert.equal(await evaluate(`!!document.querySelector('.ra-badge')`),false);
  assert.equal(await evaluate(`document.querySelector('.ra-text').textContent`),'LIVE-TASK-2 fresh message');
  assert.equal(await evaluate(`document.querySelector('.ra-inline-task').textContent`),'LIVE-TASK-2');
  assert.equal(await evaluate(`document.querySelector('.ra-failed').title`),'Example failed delivery');
  assert.equal(await evaluate(`document.querySelectorAll('.ra-row.unread').length`),1);
  assert.equal(await evaluate(`!!document.querySelector('.ra-new-rule')`),true);
  const beforePaging=pageLoads;
  await key('End');await until(`document.querySelectorAll('.ra-row').length===106`, 'scroll end pages');
  assert.equal(pageLoads,beforePaging+1);await key('Home');
  for(const light of [false,true]){
    await evaluate(`document.documentElement.classList.toggle('light',${light})`);
    const layout=await evaluate(`(()=>{const row=document.querySelector('[data-activity-id="${rows[1].id}"]');
      const text=row.querySelector('.ra-text'),id=row.querySelector('.ra-inline-task'),tail=text.lastElementChild;
      const r=id.getBoundingClientRect(),p=text.getBoundingClientRect();
      return {ellipsis:getComputedStyle(tail).textOverflow,overflows:tail.scrollWidth>tail.clientWidth,
        wholeId:r.left>=p.left&&r.right<=p.right,nowrap:getComputedStyle(id).whiteSpace,
        colour:getComputedStyle(id).color,background:getComputedStyle(id).backgroundColor};})()`);
    assert.equal(layout.ellipsis,'ellipsis');assert.equal(layout.overflows,true,'long tail is truncated');
    assert.equal(layout.wholeId,true,'starting highlighted id is fully visible');assert.equal(layout.nowrap,'pre');
    assert.notEqual(layout.colour,layout.background,'highlight uses theme colours');
    assert.equal(await evaluate(`getComputedStyle(document.querySelector('.ra-day')).position`),'sticky');
  }
  await key('Home');await key('Enter');await until(`location.hash.includes('/bot/beta/chat/b1/m_live')&&!!document.querySelector('[data-link="m_live"].flash')`,'receiver jump flashes real Chat message');
  await evaluate(`document.querySelector('[data-link="m_live"]').classList.remove('flash')`);
  await key('/',4);await key('ArrowRight');await key('Enter');await until(`!!document.querySelector('[data-link="m_live"].flash')`,'peek Enter same-route jump flashes again');
  await evaluate(`document.querySelector('[data-link="m_live"]').classList.remove('flash')`);
  await key('/',4);await key('ArrowRight');await click('.ra-open');await until(`!!document.querySelector('[data-link="m_live"].flash')`,'Open button targets the same real Chat message');
  await key('/',4); await key('End'); await key('Enter');
  await until(`location.hash==='#/bridges/alpha--beta'`,'unrenderable historical message falls back to bridge pair');
  await key('/',4);
  const whileOpen=message('m_open',new Date(Date.now()+skew).toISOString(),'[from alpha · open]\nOPEN-TASK-3 seen while open');
  push(whileOpen);await until(`document.querySelector('.ra-row')?.dataset.activityId==='m_open'`,'prepend while open');
  assert.equal(await evaluate(`!!document.querySelector('.ra-badge')`),false);
  await key('Escape');assert.equal(await evaluate(`!!document.querySelector('.ra-badge')`),false,'arrivals while open are seen on close');
  assert.equal(await evaluate(`localStorage.getItem('myharness-recent-activity-seen')`),whileOpen.ts,'checkpoint follows daemon time even with clock skew');
  const missed=message('m_missed',new Date(Date.now()+skew).toISOString(),'[from alpha · missed]\nMISSED-4 recovered after reconnect');rows.unshift(missed);
  await key('/',4);await until(`document.querySelector('.ra-row')?.dataset.activityId==='m_missed'`,'opening recovers a missed event');
  assert.equal(await evaluate(`!!document.querySelector('[data-activity-id="m_0001"]')`),true,'refresh preserves older pages');
  const afterRefresh=pageLoads;await key('End');assert.equal(pageLoads,afterRefresh,'refresh keeps the exhausted older-page cursor');await key('Escape');
  await key('/',4); await click('.ra-top [aria-label="Close"]');
  assert.equal(await evaluate(`!!document.querySelector('.ra-modal')`),false,'close button');
  await key('/',4);
  await evaluate(`document.querySelector('.ra-bg').dispatchEvent(new MouseEvent('click',{bubbles:true}))`);
  assert.equal(await evaluate(`!!document.querySelector('.ra-modal')`),false,'backdrop close');
  console.log('PASS: real Sidebar + Chat layered Escape order and focus return, preview, inline task highlights and fallback chip, peek/back/Escape/Enter/Open controls, raw selectable linked text and scrolling, reduced motion, reopen identity/position, modal keyboard/focus, paging, live prepend, badge, themes and message jump.');
} finally {
  ws?.close();server.closeAllConnections();server.close();await browser.close();rmSync(root,{recursive:true,force:true});
}
