import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { launchBrowser } from './headless-browser.mjs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo=fileURLToPath(new URL('../../',import.meta.url));
const root=mkdtempSync(join(tmpdir(),'myharness-compact-browser-'));
await build({stdin:{contents:`import {render} from 'preact'; import {Chat} from './packages/app/src/chat.tsx'; render(<Chat bot="bot" session="one" />,document.getElementById('root'));`,resolveDir:repo,loader:'tsx'},outfile:root+'/app.js',bundle:true,jsx:'automatic',jsxImportSource:'preact',format:'esm'});
const msg=(entry,role,text,extra={})=>({entry,role,text,toolCalls:[],images:[],...extra});
let running=false, compacting=false, response='refuse', finishCompact;
const outbound=[];
const streams=new Set();
const emit=event=>{for(const res of streams)res.write(`data: ${JSON.stringify(event)}\n\n`);};
let messages=[msg('old','user','Old history',{timestamp:new Date(Date.now()-125*60000).toISOString()}),msg('reply','assistant','Original reply',{forkable:false}),msg('boundary','compaction','Context compacted · Claude Code 2.1.287\n\n[Compaction Request (Not exposed by Claude Code)]\n\nbefore (Claude Code): 73400\n\nafter (Claude Code): 2600\n\nSummary (as the model reads it):\nFULL SUMMARY END',{compaction:{engine:'claude-code'},timestamp:'2026-10-12T00:00:00Z'}),msg('piboundary','compaction','Context compacted · Pi\n\n[Compaction Request (Not exposed by Pi)]\n\nInstructions: none\n\nTrigger: manual\n\nbefore (Pi): 31200\n\nafter (Pi estimate): 2900\n\nSummary (as the model reads it):\nPI SUMMARY END',{compaction:{engine:'pi'},timestamp:'2026-10-12T01:00:00Z'})];
const requests=[], writes=[];
const server=createServer(async(req,res)=>{
 if(req.url.includes('events')){res.writeHead(200,{'content-type':'text/event-stream'});res.write(`data: ${JSON.stringify({type:'myharness_hello',running,compacting})}\n\n`);streams.add(res);req.on('close',()=>streams.delete(res));return;}
 if(req.url==='/'){res.setHeader('content-type','text/html');res.end('<link rel="stylesheet" href="/styles.css"><div id="root" style="height:700px;display:flex;flex-direction:column"></div><script type="module" src="/app.js"></script>');return;}
 if(req.url==='/app.js'){res.setHeader('content-type','text/javascript');res.end(readFileSync(root+'/app.js'));return;}
 if(req.url==='/styles.css'){res.setHeader('content-type','text/css');res.end(readFileSync(repo+'/packages/app/src/styles.css'));return;}
 let raw='';for await(const chunk of req)raw+=chunk;const body=raw?JSON.parse(raw):undefined;
 res.setHeader('content-type','application/json');
 if(req.url==='/app-outbox'){if(body.action==='put')writes.push(body);res.end(JSON.stringify({inputs:[]}));return;}
 if(req.url==='/sessions/bot/one/say'){
  requests.push(body);
  if(body.mode){const item={...body,state:'queued',at:new Date().toISOString()};outbound.push(item);emit({type:'outbound_changed'});res.end(JSON.stringify({session:'one',item}));return;}
  if(response==='hold'){
   running=true;compacting=true;emit({type:'compaction_start'});
   const ok=await new Promise(resolve=>{finishCompact=resolve;});
   running=false;compacting=false;emit({type:'compaction_end',running:false});
   if(!ok){res.writeHead(409);res.end(JSON.stringify({error:'Compaction cancelled'}));return;}
  }
  if(response==='disconnect'){res.writeHead(200);res.write('{"session":');setTimeout(()=>req.socket.destroy(),20);return;}
  if(response==='refuse'){res.writeHead(409);res.end(JSON.stringify({error:'Session is busy; draft kept.'}));return;}
  res.end(JSON.stringify({session:'one',compact:{ok:true,before:100,after:50}}));return;
 }
 if(req.url==='/bots/bot/skills'){res.end('[]');return;}
 res.end(JSON.stringify({session:{id:'one',title:'Probe'},running,compacting,attached:false,pending:[],outbound,messages,links:[]}));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=launchBrowser(root+'/profile');let ws;
const pause=(n=100)=>new Promise(r=>setTimeout(r,n));
try{
 const port=await browser.debugPort(15000);
 const target=await(await fetch(`http://127.0.0.1:${port}/json/new?http://127.0.0.1:${server.address().port}`,{method:'PUT'})).json();
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
 let seq=0;const pending=new Map();ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}});
 const evaluate=expression=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,m=>m.result.exceptionDetails?reject(new Error(JSON.stringify(m.result.exceptionDetails))):resolve(m.result.result.value));ws.send(JSON.stringify({id,method:'Runtime.evaluate',params:{expression,awaitPromise:true,returnByValue:true}}));});
 const cdp=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;pending.set(id,m=>m.error?reject(new Error(JSON.stringify(m.error))):resolve(m.result));ws.send(JSON.stringify({id,method,params}));});
 const pressKey=async(key,code=key)=>{const windows=key===' '?32:13;const text=key===' '?' ':'\r';await cdp('Input.dispatchKeyEvent',{type:'keyDown',key,code,windows,text});await cdp('Input.dispatchKeyEvent',{type:'keyUp',key,code,windows});};
 for(let i=0;i<100;i++){if(await evaluate('!!document.querySelector("textarea")'))break;await pause();}
 await pause(300);
 assert.equal(await evaluate('document.querySelectorAll(".compaction-block").length'),2,'one collapsed block per engine (Claude Code, Pi)');
 assert.equal(await evaluate('document.querySelectorAll(".compaction-block details, .compaction-block summary").length'),0,'disclosure is a native button, not details/summary');
 const expanded=()=>evaluate('document.querySelector(".compaction-toggle").getAttribute("aria-expanded")');
 const blockText=()=>evaluate('document.querySelector(".compaction-block").textContent');
 assert.equal(await expanded(),'false','collapsed by default');
 assert.match(await evaluate('document.querySelector(".compaction-toggle").textContent'),/Context compacted/);
 assert.match(await evaluate('document.querySelector(".compaction-toggle").textContent'),/Claude Code 2\.1\.287/);
 assert.match(await evaluate('document.querySelector(".compaction-toggle").textContent'),/73\.4k \u2192 2\.6k/);
 assert.doesNotMatch(await blockText(),/FULL SUMMARY END/,'summary hidden while collapsed');
 await evaluate('document.querySelector(".compaction-toggle").click()');await pause();
 assert.equal(await expanded(),'true','click expands');
 assert.match(await blockText(),/FULL SUMMARY END/);
 await evaluate('document.querySelector(".compaction-toggle").click()');await pause();
 assert.equal(await expanded(),'false','second click collapses');
 await evaluate('document.querySelector(".compaction-toggle").focus()');
 await pressKey('Enter');await pause();
 assert.equal(await expanded(),'true','Enter toggles the real button');
 await pressKey(' ');await pause();
 assert.equal(await expanded(),'false','Space toggles the real button');
 await evaluate('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"f",metaKey:true,bubbles:true,cancelable:true}))');await pause();
 assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'),'Find in this thread','find bar focused');
 await evaluate(`(()=>{const i=document.querySelector('.thread-find input');i.value='FULL SUMMARY';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause(300);
 assert.equal(await expanded(),'true','query matching only compaction text auto-expands the block');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 1');
 assert.equal(await evaluate('document.querySelectorAll(".compaction-block mark.thread-match").length'),1,'match is highlighted inside the block');
 assert.equal(await evaluate('document.querySelector(".compaction-toggle").getAttribute("aria-disabled")'),'true','search owns the block: header disabled');
 assert.equal(await evaluate('document.querySelector(".compaction-toggle").getAttribute("title")'),'Opened by search \u2013 clear search to fold');
 await evaluate('document.querySelector(".compaction-toggle").click()');await pause();
 assert.equal(await expanded(),'true','click while search owns the block is a no-op');
 await evaluate(`(()=>{const i=document.querySelector('.thread-find input');i.value='';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause(300);
 assert.equal(await expanded(),'false','clearing the query folds the block again');
 assert.doesNotMatch(await blockText(),/FULL SUMMARY END/);
 assert.equal(await evaluate('document.querySelector(".compaction-toggle").getAttribute("aria-disabled")'),'false','header enabled again once the query cleared');
 await evaluate('document.querySelector(".compaction-toggle").click()');await pause();
 assert.equal(await expanded(),'true','manual open before the next search');
 await evaluate(`(()=>{const i=document.querySelector('.thread-find input');i.value='FULL SUMMARY';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause(300);
 assert.equal(await evaluate('document.querySelector(".compaction-toggle").getAttribute("aria-disabled")'),'true','search owns the block again');
 await evaluate(`(()=>{const i=document.querySelector('.thread-find input');i.value='';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause(300);
 assert.equal(await expanded(),'true','manual open from before the search survives the cleared query');
 await evaluate('document.querySelector(".compaction-toggle").click()');await pause();
 assert.equal(await expanded(),'false','collapse works again after the search');
 await evaluate('document.activeElement.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))');await pause();
 assert.equal(await evaluate('document.querySelectorAll(".thread-find").length'),0,'find bar closed');
 const piHeader=await evaluate('document.querySelectorAll(".compaction-toggle")[1].textContent');
 assert.match(piHeader,/Context compacted/);
 assert.match(piHeader,/· Pi/);
 assert.match(piHeader,/31\.2k \u2192 2\.9k/,'Pi header carries before\u2192after tokens');
 assert.equal(await evaluate('document.querySelectorAll(".compaction-toggle")[1].getAttribute("aria-expanded")'),'false','Pi block stays collapsed independently');
 assert.doesNotMatch(await evaluate('document.querySelectorAll(".compaction-block")[1].textContent'),/PI SUMMARY END/);
 assert.equal(await evaluate('document.querySelectorAll("[aria-label=Fork]").length'),0,'V2 fallback hides pre-boundary Fork');
 const type=async text=>{await evaluate(`(()=>{const i=document.querySelector('textarea');i.value=${JSON.stringify(text)};i.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause();};
 const send=async()=>{await evaluate(`document.querySelector('[aria-label="Send"]').click()`);await pause(300);};
 const draft='/compact Keep EMBER\nsecond line';await type(draft);await send();
 assert.deepEqual(requests,[{text:draft}],'composer uses {text} alone, no delivery id/mode');
 assert.equal(await evaluate('document.querySelector("textarea").value'),draft,'409 keeps the draft');
 assert.equal(writes.length,0,'no durable outbox item');
 assert.equal(await evaluate('document.querySelectorAll(".ghost").length'),0,'no ghost');
 assert.equal(await evaluate('Array.from(document.querySelectorAll("button")).some(b=>b.textContent.includes("Retry"))'),false,'no Retry card');
 response='disconnect';await send();
 assert.match(await evaluate('document.body.textContent'),/Compaction status unknown; reload the thread before retrying/);
 assert.equal(requests.length,2,'no automatic retry');
 response='success';await send();
 assert.equal(await evaluate('document.querySelector("textarea").value'),'');
 assert.equal(writes.length,0);
 response='hold';await type('/compact same-window');await send();
 assert.equal(await evaluate('document.querySelector("textarea").value'),'','confirmed start clears the initiating composer before completion');
 await type('follow-up from same window');await evaluate('document.querySelector("textarea").focus()');await pressKey('Enter');await pause(300);
 assert.equal(requests.at(-1).mode,'followUp','same-window Enter queues while /compact POST is still pending');
 assert.equal(await evaluate('document.querySelectorAll(".queue-card").length'),1);
 assert.equal(await evaluate('document.querySelector("textarea").value'),'');
 finishCompact(false);await pause(300);
 assert.equal(await evaluate('document.querySelector("textarea").value'),'','failed compaction cannot restore over a newer send');
 await type('/compact untouched');await send();
 assert.equal(await evaluate('document.querySelector("textarea").value'),'');
 finishCompact(false);await pause(300);
 assert.equal(await evaluate('document.querySelector("textarea").value'),'/compact untouched','untouched failed command is restored');
 await type('/compact newer-draft');await send();await type('new draft');
 finishCompact(false);await pause(300);
 assert.equal(await evaluate('document.querySelector("textarea").value'),'new draft','failed compaction never overwrites newer typing');
 running=true;compacting=true;emit({type:'compaction_start'});await pause(300);
 const liveLine=()=>evaluate('document.querySelector(".thinking")?.textContent');
 assert.match(await liveLine(),/Compacting…/);
 assert.equal(await evaluate('document.querySelector(".thinking .faint")'),null,'no compaction timer');
 await evaluate('location.reload()');await pause(700);
 assert.match(await liveLine(),/Compacting…/);
 assert.equal(await evaluate('document.querySelector(".thinking .faint")'),null,'reload has no aged timer either');
 compacting=false;running=false;emit({type:'compaction_end'});await pause(300);
 assert.equal(await liveLine(),undefined);
 running=true;emit({type:'agent_start'});await pause(300);
 assert.match(await liveLine(),/Thinking…/);
 assert.match(await evaluate('document.querySelector(".thinking .faint")?.textContent'),/125m/);
 running=false;emit({type:'agent_settled'});await pause(300);
 await type('/compact');
 await evaluate(`(()=>{const transfer=new DataTransfer();transfer.items.add(new File(['hello'],'note.txt',{type:'text/plain'}));document.querySelector('.composer').dispatchEvent(new DragEvent('drop',{bubbles:true,dataTransfer:transfer}));})()`);await pause();
 const before=requests.length;await send();assert.equal(requests.length,before);assert.match(await evaluate('document.body.textContent'),/does not accept images or annotations/);
 assert.equal(await evaluate('document.querySelector("textarea").value'),'/compact');
 console.log('PASS: live/reloaded Compacting with no timer, normal Thinking timer unchanged; real Chat/Composer; open summary/divider and native role, hidden pre-boundary Fork, plain {text}, no ghost/outbox/Retry, refusal and lost-connection draft preservation, no resubmit, success clearing, file refusal before uploads.');
}finally{ws?.close();server.closeAllConnections();await new Promise(r=>server.close(r));await browser.close();rmSync(root,{recursive:true,force:true});}
