import {build} from 'esbuild';
import {createServer} from 'node:http';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {launchBrowser} from './headless-browser.mjs';
const repo=fileURLToPath(new URL('../../',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'myharness-disconnect-'));
await build({stdin:{contents:`import {render} from 'preact';import {BridgePage} from './packages/app/src/pages.tsx';render(<BridgePage pair="one--two"/>,document.getElementById('root'));`,resolveDir:repo,loader:'tsx'},outfile:join(root,'app.js'),bundle:true,jsx:'automatic',jsxImportSource:'preact',format:'esm',loader:{'.mp3':'base64'}});
let deletes=0,releaseDelete;
const streams=new Set();
const server=createServer((req,res)=>{
 const url=new URL(req.url,'http://x');
 if(url.pathname==='/'){res.setHeader('content-type','text/html');res.end('<div id="root"></div><script type="module" src="/app.js"></script>');return;}
 if(url.pathname==='/app.js'){res.setHeader('content-type','text/javascript');res.end(readFileSync(join(root,'app.js')));return;}
 if(url.pathname==='/events'){res.writeHead(200,{'content-type':'text/event-stream'});res.write(':\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;}
 res.setHeader('content-type','application/json');
 if(req.method==='DELETE'){deletes++;releaseDelete=()=>{res.statusCode=500;res.end(JSON.stringify({error:'disconnect unavailable'}));};return;}
 res.end(JSON.stringify({link:{a:'one',b:'two',created:new Date().toISOString(),by:'user',kind:'user',note:''},log:[]}));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=launchBrowser(join(root,'browser'),['--window-size=1000,900']);
let ws;
try{
 const port=await browser.debugPort();
 const target=await(await fetch(`http://127.0.0.1:${port}/json/new?http://127.0.0.1:${server.address().port}`,{method:'PUT'})).json();
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
 let seq=0;const pending=new Map();ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}});
 const cdp=(method,params={})=>new Promise(r=>{const id=++seq;pending.set(id,r);ws.send(JSON.stringify({id,method,params}));});
 const ev=async(expression)=>{const r=await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.result.exceptionDetails)throw new Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value;};
 const until=async(expression)=>{for(let i=0;i<200;i++){if(await ev(expression))return;await new Promise(r=>setTimeout(r,25));}throw new Error('timed out: '+expression);};
 const button=(name)=>`[...document.querySelectorAll('[role=dialog] button')].find(b=>b.textContent.trim()===${JSON.stringify(name)})`;
 const escape=async()=>{await cdp('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});};
 await until(`!!document.querySelector('[aria-label="Bridge actions"]')`);
 await ev(`document.querySelector('[aria-label="Bridge actions"]').click()`);
 await until(`!![...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent.trim()==='Disconnect')`);
 await ev(`[...document.querySelectorAll('[role=menuitem]')].find(b=>b.textContent.trim()==='Disconnect').click()`);
 await until(`${button('Disconnect')}&&!${button('Disconnect')}.disabled`);
 await ev(`${button('Disconnect')}.click()`);
 await until(`${button('Disconnect')}.disabled&&${button('Cancel')}.disabled`);
 for(let i=0;i<100&&!deletes;i++)await new Promise(r=>setTimeout(r,10));
 assert.equal(deletes,1,'confirmation sends exactly one delete');
 await escape();
 // Flush a render opportunity: old Modal Escape callback closes the pending dialog.
 await ev(`new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))`);
 assert.equal(await ev(`!!document.querySelector('[role=dialog]')`),true,'Escape must not dismiss an in-flight Disconnect confirmation');
 releaseDelete();releaseDelete=undefined;
 await until(`!!document.querySelector('[role=dialog] [role=alert]')`);
 assert.match(await ev(`document.querySelector('[role=dialog] [role=alert]').textContent`),/disconnect unavailable/,'failure remains visible inside confirmation');
 await until(`${button('Disconnect')}&&!${button('Disconnect')}.disabled`);
 await escape();await until(`!document.querySelector('[role=dialog]')`);
 assert.equal(deletes,1,'idle Escape dismisses without another delete');
 console.log('PASS: pending Escape preserves confirmation, failed delete stays visible, idle Escape dismisses');
} finally {releaseDelete?.();ws?.close();await browser.close();for(const res of streams)res.end();await new Promise(r=>server.close(r));rmSync(root,{recursive:true,force:true});}
