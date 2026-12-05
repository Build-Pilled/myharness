import {build} from 'esbuild';
import {createServer} from 'node:http';
import {readFileSync,writeFileSync,mkdtempSync,rmSync,mkdirSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {launchBrowser} from './headless-browser.mjs';
const repo=fileURLToPath(new URL('../../',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'myharness-consent-'));
await build({stdin:{contents:`import {render} from 'preact';import {Changes} from './packages/app/src/views.tsx';render(<Changes/>,document.getElementById('root'));`,resolveDir:repo,loader:'tsx'},outfile:join(root,'app.js'),bundle:true,jsx:'automatic',jsxImportSource:'preact',format:'esm',loader:{'.mp3':'base64'}});
const sha='a'.repeat(40),files=Array.from({length:203},(_,i)=>`skills/item-${i}.md`);
const commit={sha,author:'user',date:new Date().toISOString(),message:'Many instruction files',files:files.slice(0,100),filesOmitted:103};
let fail=true,hold=true,posts=0;const streams=new Set();
const server=createServer(async(req,res)=>{
 const url=new URL(req.url,'http://x');
 if(url.pathname==='/'){res.setHeader('content-type','text/html');res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>');return;}
 if(url.pathname==='/app.js'||url.pathname==='/styles.css'){res.setHeader('content-type',url.pathname.endsWith('.js')?'text/javascript':'text/css');res.end(readFileSync(url.pathname.endsWith('.js')?join(root,'app.js'):join(repo,'packages/app/src/styles.css')));return;}
 if(url.pathname==='/events'){res.writeHead(200,{'content-type':'text/event-stream'});res.write(':\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;}
 res.setHeader('content-type','application/json');
 if(req.method==='POST'){posts++;res.end(JSON.stringify({commit:'b'.repeat(40)}));return;}
 if(url.pathname==='/changes'){res.end(JSON.stringify([commit]));return;}
 if(url.pathname===`/changes/${sha}/files`){
  const offset=Number(url.searchParams.get('offset'));
  if(offset===100&&fail){res.statusCode=500;res.end(JSON.stringify({error:'path page failed'}));return;}
  if(offset===100)while(hold&&!res.destroyed)await new Promise(r=>setTimeout(r,20));
  res.end(JSON.stringify({files:files.slice(offset,offset+100),...(offset+100<files.length?{next:offset+100}:{})}));return;
 }
 res.end(JSON.stringify('diff --git a/skills/item-0.md b/skills/item-0.md'));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=launchBrowser(join(root,'browser'),['--window-size=1000,900']);
let ws;
try{
 const port=await browser.debugPort(12000);
 const target=await(await fetch(`http://127.0.0.1:${port}/json/new?http://127.0.0.1:${server.address().port}`,{method:'PUT'})).json();
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
 let seq=0;const pending=new Map();ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}});
 const cdp=(method,params={})=>new Promise(r=>{const id=++seq;pending.set(id,r);ws.send(JSON.stringify({id,method,params}));});
 const ev=async(expression)=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.result.exceptionDetails)throw new Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value;};
 const until=async(expression)=>{for(let i=0;i<200;i++){if(await ev(expression))return;await new Promise(r=>setTimeout(r,25));}throw new Error('timed out: '+expression);};
 const button=(name)=>`[...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent.trim()===${JSON.stringify(name)})`;
 await until(`!!document.querySelector('.toolbar .danger')`);
 await ev(`document.querySelector('.toolbar .danger').click()`);
 await until(`!!document.querySelector('[role=dialog]')`);
 assert.equal(await ev(`${button('Revert')}.disabled`),true,'consent starts disabled until every path is disclosed');
 await until(`!!document.querySelector('[role=dialog] [role=alert]')`);
 assert.equal(await ev(`${button('Revert')}.disabled`),true,'failed path page cannot authorize revert');assert.equal(posts,0);
 fail=false;
 await ev(`${button('Reload')}.click()`);
 await until(`!!document.querySelector('[role=dialog] [role=status]')`);
 assert.equal(await ev(`${button('Revert')}.disabled`),true,'partial list cannot authorize revert');assert.equal(posts,0);
 hold=false;
 await until(`${button('Revert')}&&!${button('Revert')}.disabled`);
 assert.deepEqual(await ev(`[...document.querySelectorAll('[role=dialog] li')].map(e=>e.textContent)`),files,'complete exact path list, not the preview');
 assert.ok((await ev(`document.querySelector('[role=dialog]').textContent`)).includes('aaaaaaa · Many instruction files · user'));
 if(process.env.MYHARNESS_TEST_EVIDENCE){
  const out=process.env.MYHARNESS_TEST_EVIDENCE;mkdirSync(out,{recursive:true});
  const image=await cdp('Page.captureScreenshot',{format:'png'});writeFileSync(join(out,'changes-consent.png'),Buffer.from(image.result.data,'base64'));
  const ax=await cdp('Accessibility.getFullAXTree');writeFileSync(join(out,'changes-consent-ax.json'),JSON.stringify(ax.result,null,2));
  writeFileSync(join(out,'changes-consent-side-effects.json'),JSON.stringify({pathCount:files.length,posts,failedPageBlocked:true,partialPageBlocked:true},null,2));
 }
 await ev(`${button('Cancel')}.click()`);await until(`!document.querySelector('[role=dialog]')`);assert.equal(posts,0,'Cancel never posts revert');
 await ev(`document.querySelector('.toolbar .danger').click()`);await until(`${button('Revert')}&&!${button('Revert')}.disabled`);
 await ev(`${button('Revert')}.click()`);await until(`!document.querySelector('[role=dialog]')`);assert.equal(posts,1,'one completed consent sends one request');
 console.log('PASS: complete paginated consent; failed/partial pages block; reload, cancel and single confirmation');
} finally {ws?.close();await browser.close();for(const res of streams)res.end();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});}
