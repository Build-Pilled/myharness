import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { launchBrowser } from './headless-browser.mjs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-active-sessions-browser-'));
await build({ stdin: { contents: `import {render} from 'preact';
 import {Sidebar} from './packages/app/src/sidebar.tsx'; import {Chat} from './packages/app/src/chat.tsx';
 import {useRoute} from './packages/app/src/route.ts'; import {api,useLive} from './packages/app/src/api.ts';
 function Host(){const route=useRoute();const [world]=useLive(()=>api('GET','/bots'),[]);
 return <div class="app"><Sidebar world={world} route={route} onSettings={()=>{}} />
 {route.v==='bot'&&<Chat key={route.bot} bot={route.bot} session={route.session} world={world}/>}</div>;}
 render(<Host/>,document.getElementById('root'));`, resolveDir: repo, loader: 'tsx' }, outfile: root+'/app.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' } });
const bot = id => ({id,name:id,description:'',mark_seed:id,model:null,thinking:null,roster:[],leads:[],live:[],unread:0,problems:[],state:{kind:'idle'},active:[],last:null});
const world = {bots:[bot('alpha'),bot('beta')],teams:[],problems:[]};
world.bots[0].active=[{session:'a1',kind:'working'},{session:'a2',kind:'waiting',waiting:[{bot:'beta',session:'b1'}]}];
world.bots[1].active=[{session:'b1',kind:'working'}];
const streams=new Set();let titleProbe=true;const titleReads={};let worldReads=0;
const push=()=>{for(const res of streams)res.write('data: '+JSON.stringify({type:'agent_start',bot:'alpha'})+'\n\n');};
const server=createServer((req,res)=>{
 const path=new URL(req.url,'http://x').pathname;
 if(path==='/'){res.setHeader('content-type','text/html');res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>');return;}
 if(path==='/app.js'||path==='/styles.css'){res.setHeader('content-type',path.endsWith('.js')?'text/javascript':'text/css');res.end(readFileSync(path.endsWith('.js')?root+'/app.js':repo+'/packages/app/src/styles.css'));return;}
 if(path.endsWith('/events')){res.writeHead(200,{'content-type':'text/event-stream'});res.write(':\n\n');if(path==='/events')streams.add(res);res.on('close',()=>streams.delete(res));return;}
 res.setHeader('content-type','application/json');
 if(path==='/bots'){worldReads++;res.end(JSON.stringify(world));}
 else if(/^\/bots\/[^/]+\/sessions$/.test(path)){
  const id=path.split('/')[2];titleReads[id]=(titleReads[id]??0)+1;
  if(titleProbe&&id==='beta'){res.statusCode=500;res.end(JSON.stringify({error:'title unavailable'}));}
  else res.end(JSON.stringify({index:{folders:[]},sessions:titleProbe?(world.bots.find(b=>b.id===id)?.active??[]).map(s=>({id:s.session,title:'Active title '+id+'/'+s.session,folder:null,archived:false,unread:false})):[]}));
 }
 else if(['/bridges','/models'].includes(path)||path.endsWith('/skills'))res.end('[]');
 else if(/^\/sessions\/[^/]+\/[^/]+$/.test(path))res.end(JSON.stringify({messages:[],entries:[],running:false,outbound:[]}));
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
  const codes = { '6': 54, ' ': 32, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, Tab: 9, '/': 191, a: 65, '3': 51, p: 80 };
  const keyCode = k => (k === '/' ? 'Slash' : k === ' ' ? 'Space' : k.length === 1 ? (/\d/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase()) : k);
  const key = async (k, modifiers = 0) => {
    if (process.env.TRACE) console.error('key', k, modifiers);
    const base = { key: k, code: keyCode(k), windowsVirtualKeyCode: codes[k], modifiers };
    const text = !modifiers && (k === 'Enter' ? '\r' : k.length === 1 ? k : undefined);
    await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await pause(80);
  };
  const hash = () => evaluate('location.hash');
  const until = async (expr, what) => { for (let i = 0; i < 100; i++) { if (await evaluate(expr)) return; await pause(); } throw new Error('timed out: ' + what); };

  const click = async selector => {
    const point = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()`);
    await cdp('Input.dispatchMouseEvent',{type:'mousePressed',...point,button:'left',clickCount:1});
    await cdp('Input.dispatchMouseEvent',{type:'mouseReleased',...point,button:'left',clickCount:1});
    await pause(80);
  };
  const open = () => evaluate(`!!document.querySelector('.active-pop')`);
  const active = () => evaluate(`document.activeElement?.dataset.activeSession || document.activeElement?.getAttribute('aria-label') || document.activeElement?.tagName`);
  const list = () => evaluate(`[...document.querySelectorAll('[data-active-session]')].map(e=>e.dataset.activeSession)`);
  const ring = () => evaluate(`getComputedStyle(document.activeElement).outlineStyle`);
  const synthetic = (k, extra={}) => evaluate(`(()=>{const e=new KeyboardEvent('keydown',{key:${JSON.stringify(k)},bubbles:true,cancelable:true,...${JSON.stringify(extra)}});document.activeElement.dispatchEvent(e);return e.defaultPrevented;})()`);
  await until(`document.querySelectorAll('[data-nav=bot]').length===2`, 'Sidebar ready');
  await key('p',4);
  const search='Search bots and threads';
  assert.equal(await active(),search);
  for(const modifiers of [12,5]){await key('6',modifiers);assert.equal(await open(),false);}
  for(const extra of [{isComposing:true},{keyCode:229}]){await synthetic('6',{metaKey:true,...extra});assert.equal(await open(),false);}
  await evaluate(`window.handled=e=>e.preventDefault();document.querySelector('.side-search input').addEventListener('keydown',window.handled)`);
  await key('6',4);assert.equal(await open(),false);
  await evaluate(`document.querySelector('.side-search input').removeEventListener('keydown',window.handled)`);
  for(const cls of ['modal-bg','lightbox','menu']){
    await evaluate(`(()=>{const el=document.createElement('div');el.className=${JSON.stringify(cls)};el.id='overlay';document.body.append(el)})()`);
    await key('6',4);assert.equal(await open(),false,cls+' blocks shortcut');
    await evaluate(`document.getElementById('overlay').remove()`);
  }
  await key('6',4);assert.equal(await open(),true);assert.equal(await active(),'alpha/a1');assert.equal(await ring(),'solid');
  assert.deepEqual(await list(),['alpha/a1','alpha/a2','beta/b1']);
  assert.equal(await evaluate(`document.querySelector('.active-pop').getAttribute('aria-label')`),'Active sessions','the empty/focused surface keeps its dialog identity');
  await until(`!!document.querySelector('.active-pop [role="alert"]')`,'one bot title failure visible');
  assert.ok(await evaluate(`document.querySelector('.active-pop').textContent.includes('Active title alpha/a1')`),'one failed title read retains other bot titles');
  const readsBefore={...titleReads},worldBefore=worldReads;push();
  for(let i=0;i<100&&worldReads===worldBefore;i++)await pause(20);
  assert.ok(worldReads>worldBefore,'parent world refresh completed');await pause(100);
  assert.deepEqual(titleReads,readsBefore,'unchanged active ids do not refetch titles on a parent render');titleProbe=false;

  await key('ArrowUp');assert.equal(await active(),'alpha/a1','no wrap above');
  for(const k of ['ArrowDown','Enter','Escape']){
    for(const extra of [{metaKey:true},{ctrlKey:true},{altKey:true},{shiftKey:true},{isComposing:true},{keyCode:229}])await synthetic(k,extra);
  }
  assert.equal(await open(),true);assert.equal(await active(),'alpha/a1');assert.equal(await hash(),'');
  await evaluate(`window.handled=e=>e.preventDefault();document.querySelector('.active-pop').addEventListener('keydown',window.handled,true)`);
  await key('ArrowDown');await key('Escape');assert.equal(await open(),true);assert.equal(await active(),'alpha/a1');
  await evaluate(`document.querySelector('.active-pop').removeEventListener('keydown',window.handled,true)`);
  await key('ArrowDown');assert.equal(await active(),'alpha/a2');
  await key('ArrowDown');await key('ArrowDown');assert.equal(await active(),'beta/b1','no wrap below');
  await key('6',4);assert.equal(await active(),'alpha/a1','repeated shortcut resets to first');
  await key('Escape');assert.equal(await open(),false);assert.equal(await active(),search,'returns to original focus after repeated shortcut');
  await key('6',2);assert.equal(await active(),'alpha/a1','Ctrl+6');await key('ArrowDown');
  world.bots[0].active.reverse();push();
  await until(`[...document.querySelectorAll('[data-active-session]')][0]?.dataset.activeSession==='alpha/a2'`,'live reorder');
  assert.equal(await active(),'alpha/a2');
  world.bots[0].active.unshift({session:'a0',kind:'working'});push();
  await until(`document.querySelectorAll('[data-active-session]').length===4`,'insertion');assert.equal(await active(),'alpha/a2');
  world.bots[0].active=world.bots[0].active.filter(x=>x.session!=='a2');push();
  await until(`document.querySelectorAll('[data-active-session]').length===3`,'removal');assert.equal(await active(),'alpha/a0','nearest above, not item now at old index');
  world.bots[0].active=world.bots[0].active.filter(x=>x.session!=='a0');push();
  await until(`document.querySelectorAll('[data-active-session]').length===2`,'first removed');assert.equal(await active(),'alpha/a1','no preceding survivor: first');
  await key('ArrowDown');
  world.bots[0].active=[];world.bots[1].active=[];push();
  await until(`document.querySelectorAll('[data-active-session]').length===0`,'empty live list');
  assert.equal(await active(),'Active sessions');assert.match(await evaluate(`document.querySelector('.active-pop').textContent`),/No session is working/);
  await key('ArrowDown');await key('ArrowUp');await key('Enter');assert.equal(await open(),true);assert.equal(await hash(),'');
  await key('Escape');assert.equal(await active(),search);
  await key('6',4);assert.equal(await open(),true);await key('Enter');await key('Escape');assert.equal(await active(),search,'empty on opening');
  world.bots[0].active=[{session:'a1',kind:'working'}];world.bots[1].active=[{session:'b1',kind:'working'}];push();await pause(300);
  await key('6',4);await key('ArrowDown');await key('Enter');
  await until(`location.hash==='#/bot/beta/chat/b1' && document.activeElement?.matches('.composer textarea')`,'Enter opens Chat with Composer focus');
  assert.equal(await open(),false);
  await key('6',4);await key('ArrowDown');await key('Escape');assert.equal(await evaluate(`document.activeElement.matches('.composer textarea')`),true,'Escape returns to real Composer');
  await key('6',4);await key('ArrowDown');await key('Enter');await until(`document.activeElement?.matches('.composer textarea')`,'same-session Enter focuses Composer');assert.equal(await open(),false);
  await evaluate(`document.querySelector('[title="Active sessions"]').click()`);assert.equal(await open(),true);
  await key('6',4);assert.equal(await active(),'alpha/a1');await key('Escape');assert.equal(await evaluate(`document.activeElement.matches('.composer textarea')`),true);
  await click('[title="Active sessions"]');await click('[data-active-session="alpha/a1"]');
  await until(`location.hash==='#/bot/alpha/chat/a1'`,'mouse item opens same route');assert.equal(await open(),false);
  await key('6',4);await click('.composer textarea');assert.equal(await open(),false,'click away');
  console.log('PASS: Active sessions real Sidebar + Chat: Cmd/Ctrl+6, ring, repeat reset, plain keys, no wrap, Enter (new and same session) into real Composer, Escape focus return, empty list, live identity/reorder/removal/nearest-above, guards and mouse paths.');
} finally {
  ws?.close();server.closeAllConnections();server.close();await browser.close();rmSync(root,{recursive:true,force:true});
}
