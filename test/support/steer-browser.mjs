import { build } from 'esbuild';
import { randomUUID } from 'node:crypto';
import { Incoming } from '../../packages/daemon/src/incoming.ts';
import { createServer } from 'node:http';
import { readFileSync, existsSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { launchBrowser } from './headless-browser.mjs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClientFiles } from '../../packages/shared/src/client-files.ts';
import { SessionStore } from '../../packages/shared/src/sessions.ts';
import { Outbox } from '../../packages/daemon/src/outbound.ts';
import { NO_RECEIPT_ERROR } from '../../packages/shared/src/outbound.ts';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-steer-browser-'));
mkdirSync(join(root,'bots','bot','sessions'),{recursive:true});
await build({ stdin: { contents: `window.myharness={clientFiles:async(r)=>{const response=await fetch('/native-files',{method:'POST',body:JSON.stringify(r)});const data=await response.json();if(!response.ok)throw new Error(data.error);return data;}}; import {render} from 'preact'; import {Chat} from './packages/app/src/chat.tsx'; import {storeEdit,retryLocal,localInputs} from './packages/app/src/client-outbox.ts'; window.storeEdit=storeEdit;window.retryLocal=retryLocal;window.localInputs=localInputs; window.mount=(session)=>render(<Chat key={session} bot="bot" session={session} />,document.getElementById('root')); window.mount('one');`, resolveDir:repo, loader:'tsx' }, outfile:root+'/app.js', bundle:true, minify:true, jsx:'automatic', jsxImportSource:'preact', format:'esm' });
const streams=new Set(); let running=false, delay=0, says=0, retries=0, failGets=false, failSays=false, dropPromotion=false, dropCancel=false, uploadDelay=0, failAfterRetry=false, dismisses=0, failAfterPromotion=false, dropRetry=false;
const messages=[];
const staleMessages=[];let holdCleanup=false;const cleanupReplies=[];
const notify=()=>{for(const res of streams) res.write('data: '+JSON.stringify({type:'outbound_changed'})+'\n\n');};
const sessions=new SessionStore(root,"bot");const box=new Outbox(root,notify);const incoming=new Incoming(root,notify);const clientFiles=new ClientFiles(root);
const server=createServer(async(req,res)=>{
 if(req.url.includes('events')) {res.writeHead(200,{'content-type':'text/event-stream'});res.write(': open\n\n');streams.add(res);res.on('close',()=>streams.delete(res));return;}
 if(req.url==='/') {res.setHeader('content-type','text/html');res.end('<link rel="stylesheet" href="/styles.css"><div style="height:700px;display:flex;flex-direction:column"><div id="root" style="height:100%;display:flex;flex-direction:column"></div></div><script type="module" src="/app.js"></script>');return;}
 if(req.url==='/app.js'){res.setHeader('content-type','text/javascript');res.end(readFileSync(root+'/app.js'));return;}
 if(req.url==='/styles.css'){res.setHeader('content-type','text/css');res.end(readFileSync(repo+'/packages/app/src/styles.css'));return;}
 let raw='';for await(const chunk of req)raw+=chunk;
 const body=raw?JSON.parse(raw):{};
 res.setHeader('content-type','application/json');
 try{
  let out={};
  if(req.url==='/native-files'||req.url==='/app-outbox'){if(req.url==='/app-outbox'&&failGets)throw new Error('Daemon unreachable');out=await clientFiles.request(body);
   if(holdCleanup&&body.scope==='bot/staleorder'&&body.action==='remove')await new Promise(resolve=>cleanupReplies.push(resolve));
  }
  else if(req.url==='/test'){
   if(body.delay!==undefined)delay=body.delay;
   if(body.running!==undefined)running=body.running;
   if(body.failGets!==undefined)failGets=body.failGets;
   if(body.failSays!==undefined)failSays=body.failSays;
   if(body.dropPromotion!==undefined)dropPromotion=body.dropPromotion;
   if(body.dropCancel!==undefined)dropCancel=body.dropCancel;
   if(body.failAfterRetry!==undefined)failAfterRetry=body.failAfterRetry;
   if(body.failAfterPromotion!==undefined)failAfterPromotion=body.failAfterPromotion;
   if(body.dropRetry!==undefined)dropRetry=body.dropRetry;
   if(body.uploadDelay!==undefined)uploadDelay=body.uploadDelay;
   if(body.migrate){
    const from=body.migrate.from,to=body.migrate.to;
    if(!sessions.get(from))sessions.create({id:from,title:'held attachment',origin:'person'});
    sessions.create({id:to,title:'held attachment',origin:'person',continues:[from]});sessions.update(from,{continued_as:to});sessions.update(to,{continues:[from]});
    box.pause('bot',from);box.migrate('bot',from,to);running=false;
    if(body.migrate.deleteSource){await clientFiles.request({scope:`bot/${from}`,action:'delete'});sessions.delete(from);}
   }
   if(body.echo){const i=box.read('bot','one').items.find(i=>i.id===body.echo);messages.push({entry:i.id,inputId:i.id,role:'user',text:i.text,toolCalls:[]});}
   if(body.pickup)box.state('bot','one',body.pickup,'picked_up');
   if(body.fail)box.state('bot',body.sid??'one',body.fail,'delivery_unknown',body.error??'Engine died; may already have been picked up.');
  }else if(req.url.endsWith('/skills'))out=[];
  else if(req.url.endsWith('/attachments')){if(uploadDelay)await new Promise(r=>setTimeout(r,uploadDelay));const dir=join(sessions.dir,'attachments',req.url.split('/')[3]);mkdirSync(dir,{recursive:true});const path=join(dir,body.name);writeFileSync(path,Buffer.from(body.data,'base64'));out={path};}
  else if(req.method==='GET'){if(failGets)throw new Error("Daemon unreachable");out={session:{id:req.url.split('/').pop()},running,pending:[],incoming:incoming.read('bot',req.url.split('/').pop()),messages:req.url.endsWith('/staleorder')?staleMessages:req.url.includes('/one')?messages:[],outbound:box.read('bot',req.url.split('/').pop()).items};}
  else if(req.url.endsWith('/say')){
   says++;if(delay)await new Promise(r=>setTimeout(r,delay));if(failSays)throw new Error("Daemon unreachable");
   const sid=req.url.split('/')[3];out={item:box.accept('bot',sid,body,running)};
   if(out.item?.state==='accepted'){running=true;box.claim('bot',sid,true);}
  }else if(req.url.includes('/queue/')){
   out={item:box.queueAction('bot',req.url.split('/')[3],req.url.split('/').pop(),body.action,body.edit,body.text===undefined?undefined:body)};
   if(failAfterPromotion&&body.action==='steer'){failGets=true;failAfterPromotion=false;}
   if(dropCancel&&body.action==='cancel'){dropCancel=false;notify();res.destroy();return;}
   if(dropPromotion&&body.action==='steer'){dropPromotion=false;notify();res.destroy();return;}
  }
  else if(req.url.includes('/incoming/')&&req.url.endsWith('/dismiss')){out={item:incoming.cancel('bot',req.url.split('/')[3],req.url.split('/').at(-2))};}
  else if(req.url.endsWith('/dismiss')){out={item:box.dismiss('bot',req.url.split('/')[3],req.url.split('/').at(-2))};dismisses++;}
  else if(req.url.endsWith('/retry')){
   const sid=req.url.split('/')[3];
   const recovery=await clientFiles.request({scope:`bot/${sid}`,action:'read'});
   assert.ok(recovery.inputs.some(i=>i.id===body.id&&i.retryOf===req.url.split('/').at(-2)),'Retry payload and fresh ID persisted BEFORE dispatch');
   retries++;out={item:box.retry('bot',sid,req.url.split('/').at(-2),body.id,body.confirmed)};box.claim('bot',sid,false);
   if(failAfterRetry)failGets=true;
   if(dropRetry){dropRetry=false;notify();res.statusCode=503;res.end(JSON.stringify({error:'Retry accepted but response unavailable'}));return;}
  }
  else if(req.url.endsWith('/abort')){running=false;box.pause('bot','one');box.failOutstanding('bot','one','Stopped; may already have been picked up.');}
  if(req.method!=="GET"&&!body.silent&&!req.url.includes("files")&&req.url!=="/app-outbox")notify();res.end(JSON.stringify(out));
 }catch(e){res.statusCode=409;res.end(JSON.stringify({error:e.message}));}
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port=server.address().port;
const profile=root+'/profile';
const browser=launchBrowser(profile);
const pause=(n=80)=>new Promise(r=>setTimeout(r,n));const sockets=[];
try{
 const debugPort=await browser.debugPort(12000);
 const connect=async()=>{
  const target=await(await fetch('http://127.0.0.1:'+debugPort+'/json/new?http://127.0.0.1:'+port,{method:'PUT'})).json();
  const ws=new WebSocket(target.webSocketDebuggerUrl);sockets.push(ws);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
  let seq=0;const pending=new Map();ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}});
  const cdp=(method,params={})=>new Promise(r=>{const id=++seq;pending.set(id,r);ws.send(JSON.stringify({id,method,params}));});
  const evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.result.exceptionDetails)throw new Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value;};
  const wait=async expression=>{for(let i=0;i<100;i++){if(await evaluate(expression))return;await pause(30);}throw new Error('Timed out: '+expression);};
  const key=async(key,code=key,extra={})=>{const result=await evaluate(`document.querySelector('textarea').dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(key)},code:${JSON.stringify(code)},bubbles:true,cancelable:true,...${JSON.stringify(extra)}}))`);await pause();return result;};
  const type=async text=>{await evaluate(`(()=>{const t=document.querySelector('textarea');t.focus();t.value=${JSON.stringify(text)};t.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause();};
  return {cdp,evaluate,wait,key,type};
 };
 const {cdp,evaluate,wait,key,type}=await connect();
 const control=async body=>{await evaluate(`fetch('/test',{method:'POST',body:JSON.stringify(${JSON.stringify(body)})})`);await pause();};
 const cards=()=>box.read('bot','one').items.filter(i=>i.state==='queued');
 await wait('!!document.querySelector("textarea")');await pause(200);
 await type('idle draft');const before=says;
 assert.equal(await key('Insert','Insert'),false);assert.equal(says,before);assert.equal(await evaluate('document.querySelector("textarea").value'),'idle draft');
 await control({delay:400});await key('Enter','Enter');
 await wait('document.querySelectorAll(".ghost").length===1');assert.equal(box.read('bot','one').items.length,0,'ghost appears before daemon acceptance');
 await pause(450);const first=box.read('bot','one').items[0];assert.equal(first.state,'dispatching');
 await control({delay:0,echo:first.id});
 assert.equal(await evaluate('document.querySelectorAll(".ghost").length'),1,'native transcript echo is NOT pickup');
 await cdp('Page.reload');await wait('!!document.querySelector("textarea")');await pause(200);
 assert.equal(says,before+1,'reload never replays');assert.equal(await evaluate('document.querySelectorAll(".ghost").length'),1);
 await control({pickup:first.id});await wait('document.querySelectorAll(".ghost").length===0');
 assert.equal(await evaluate('document.querySelectorAll(".msg.user").length'),1,'receipt reconciles without duplicate bubble');
 {
  const sid='staleorder',scope=`bot/${sid}`,items=[];
  for(let n=1;n<=3;n++){
   const accepted=box.accept('bot',sid,{id:randomUUID(),text:`ordered input ${n}`,mode:'steer'},true);
   box.claim('bot',sid,true);
   const local={...accepted,id:n===1?accepted.id:randomUUID(),scope,files:[],state:'dispatching',accepted:{...accepted,state:'dispatching'}};
   await clientFiles.request({scope,action:'put',item:local});items.push(accepted);
   staleMessages.push({entry:accepted.id,inputId:accepted.id,role:'user',text:accepted.text,timestamp:accepted.at,toolCalls:[]},
    {entry:`answer-${n}`,role:'assistant',text:`ordered answer ${n}`,toolCalls:[]});
  }
  holdCleanup=true;
  try{
   await evaluate(`window.mount(${JSON.stringify(sid)})`);
   await wait('document.querySelectorAll(".ghost").length===3');
   assert.equal(await evaluate('document.querySelectorAll(".msg.user .actions").length'),0,'echo alone keeps all three ghosts, including aliases');
   for(const item of items)box.state('bot',sid,item.id,'picked_up');
   await wait('document.querySelectorAll(".ghost").length===0');
   for(let n=0;n<100&&!cleanupReplies.length;n++)await pause(30);
   assert.ok(cleanupReplies.length,'cleanup acknowledgement is still held during placement assertions');
   assert.equal((await clientFiles.request({scope,action:'read'})).inputs.length,2,'first recovery removal completed before acknowledgement');
   assert.equal((await evaluate(`window.localInputs(${JSON.stringify(scope)})`)).length,3,'all three stale receipts remain cached');
   const rows=await evaluate('[...document.querySelectorAll(".transcript .msg")].map(m=>({text:m.querySelector(".bubble")?.textContent.trim(),actions:!!m.querySelector(".actions"),time:!!m.querySelector(".message-time")})).filter(m=>m.text)');
   assert.deepEqual(rows.map(m=>m.text),items.flatMap((item,n)=>[item.text,`ordered answer ${n+1}`]),'native users stay before their answers while local cleanup is delayed');
   assert.equal(rows.filter(m=>m.text.startsWith('ordered input')).length,3,'one bubble per input');
   assert.ok(rows.filter(m=>m.text.startsWith('ordered input')).every(m=>m.actions&&m.time),'each native user keeps its action/timestamp row');
  }finally{holdCleanup=false;cleanupReplies.splice(0).forEach(resolve=>resolve());}
  await wait(`window.localInputs(${JSON.stringify(scope)}).then(items=>items.length===0)`);
  await evaluate('window.mount("one")');await wait('!!document.querySelector("textarea")');
  console.log('Stale receipts: three native user/answer pairs retain order and actions during delayed cleanup (direct and accepted-ID aliases).');
 }
 for(const text of ['one queued','two queued','three queued']){await type(text);await key('Insert','Insert');await wait('document.querySelector("textarea").value===""');}
 assert.equal(cards().length,3);
 await type('fourth kept');await key('Insert','Insert');await pause(150);
 assert.equal(cards().length,3);assert.equal(await evaluate('document.querySelector("textarea").value'),'fourth kept');
 assert.ok(await evaluate('document.querySelector(".composer").textContent.includes("Queue full")'));
 const q=cards()[0];
 const second=await connect();await second.wait('!!document.querySelector("textarea")');await pause(200);await second.type('other window draft');
 await cdp("Page.bringToFront");await pause(200);await evaluate("document.querySelector(\"textarea\").focus()");await key('Insert','Insert',{shiftKey:true});await key('1','Digit1',{shiftKey:true});
 await wait('document.querySelector("textarea").value==="one queued"');assert.ok(cards()[0].edit);
 const owner=cards()[0].edit;
 await second.evaluate('[...document.querySelectorAll(".queue-card button")].find(b=>b.textContent==="Edit").click()');
 await second.wait('document.querySelector(".composer").textContent.includes("Another window owns")');
 assert.equal(await second.evaluate('document.querySelector("textarea").value'),'other window draft');
 const saved=()=>evaluate(`window.myharness.clientFiles({scope:'bot/one',action:'read'}).then(v=>v.edit)`);
 assert.equal((await saved()).token,owner,'refused competing edit never overwrites the successful backup');
 await second.evaluate(`window.storeEdit('bot/one',undefined,'not-the-owner')`);
 assert.equal((await saved()).token,owner,'wrong-owner cleanup cannot delete the successful backup');
 await cdp('Page.reload');await wait('document.querySelector("textarea")?.value==="one queued"');
 assert.equal((await saved()).previousText,'fourth kept');
 await control({dropCancel:true});await type('changed but cancelled');await key('Escape','Escape');
 await wait('document.querySelector("textarea").value==="fourth kept"');assert.equal(cards()[0].text,'one queued');assert.equal(cards()[0].edit,undefined);
 await key('Insert','Insert',{shiftKey:true});await key('1','Numpad1',{shiftKey:true});await wait('document.querySelector("textarea").value==="one queued"');
 await type('held edit survives reload');await pause(100);await cdp('Page.reload');await wait('document.querySelector("textarea")?.value==="held edit survives reload"');
 await control({running:false});await key('Insert','Insert');await wait('document.querySelector("textarea").value==="fourth kept"');
 assert.equal(cards()[0].text,'held edit survives reload','idle Insert saves existing edit');
 await key('Insert','Insert',{shiftKey:true});await key('1','Digit1',{shiftKey:true});await wait('document.querySelector("textarea").value==="held edit survives reload"');
 await control({dropPromotion:true});await type('promoted text');await key('Enter','Enter');await wait('document.querySelector("textarea").value==="fourth kept"');
 assert.equal(cards().length,2);assert.equal(box.read('bot','one').items.find(i=>i.id===q.id).state,'accepted');
 const different=await evaluate(`(async()=>{const id=crypto.randomUUID();await window.myharness.clientFiles({scope:'bot/one',action:'put',item:{scope:'bot/one',id,queueId:${JSON.stringify(q.id)},edit:${JSON.stringify(owner)},mode:'steer',state:'failed',error:'Other window won',text:'different unsent edit',files:[],at:new Date().toISOString()}});window.dispatchEvent(new CustomEvent('myharness:outbound',{detail:'bot/one'}));return id;})()`);
 await wait('document.querySelector(".transcript").textContent.includes("different unsent edit")');
 assert.ok(await evaluate('[...document.querySelectorAll(".msg.user")].find(c=>c.textContent.includes("different unsent edit")).textContent.includes("Retry")'),'another promotion cannot hide a different failed payload');
 await evaluate('[...document.querySelectorAll(".msg.user")].find(c=>c.textContent.includes("different unsent edit")).querySelector("button").click()');await pause(150);
 assert.equal(box.read('bot','one').items.find(i=>i.id===different).text,'different unsent edit','manual retry preserves the losing edit as a new steer');
 await control({running:true,fail:q.id});await wait('document.querySelector(".transcript").textContent.includes("Engine died")');
 await evaluate('window.confirm=()=>true;[...document.querySelectorAll(".transcript button")].find(b=>b.textContent==="Retry").click()');await pause(150);
 assert.equal(retries,1);assert.equal(box.read('bot','one').items.find(i=>i.id===q.id).state,'cancelled');
 const confirmedCard=cards()[0];
 await type('draft before confirmed edit');await key('Insert','Insert',{shiftKey:true});await key('1','Digit1',{shiftKey:true});
 await wait('document.querySelector(".composer").textContent.includes("Editing queued")');
 await type('confirmed edit through refresh failure');await control({failAfterPromotion:true});await key('Enter','Enter');
 await wait('document.querySelector("textarea").value==="draft before confirmed edit"');
 assert.ok(!await evaluate('document.querySelector(".composer").textContent.includes("Editing queued")'));
 const confirmedRecovery=(await clientFiles.request({scope:'bot/one',action:'read'})).inputs.find(i=>i.text==='confirmed edit through refresh failure');
 assert.equal(confirmedRecovery.accepted.id,confirmedCard.id,'known accepted queue-ID association not overwritten by stale attempt');
 assert.notEqual(confirmedRecovery.error?.includes('Queue reservation ended'),true);
 await control({failGets:false});await pause(200);
 assert.equal(await evaluate('[...document.querySelectorAll(".msg.user")].filter(m=>m.textContent.includes("confirmed edit through refresh failure")).length'),1);
 await type('fourth kept');
 const sayCount=says;await evaluate('window.mount("two")');await wait('document.querySelector("textarea")?.value===""');await pause(100);
 assert.equal(await evaluate('document.querySelectorAll(".ghost").length'),0,'session switch does not leak ghosts');
 await evaluate('window.mount("one")');await wait('document.querySelector("textarea")?.value==="fourth kept"');assert.equal(says,sayCount);
 await control({running:true});await type('idle race kept');
 await evaluate(`(()=>{const input=document.querySelector('input[type="file"]');const dt=new DataTransfer();dt.items.add(new File([new Uint8Array([1,2,3])],'kept.png',{type:'image/png'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await wait(`!!document.querySelector('.attachments img[alt="kept.png"]')`);
 await control({running:false,silent:true});await key('Insert','Insert');await pause(150);
 assert.equal(await evaluate('document.querySelector("textarea").value'),'idle race kept');
 assert.ok(await evaluate(`!!document.querySelector('.attachments img[alt="kept.png"]')`),'no-item response retains attachment and draft');
 await evaluate('[...document.querySelectorAll(".attachments button")].find(b=>b.getAttribute("aria-label")==="Remove kept.png").click()');
 await control({running:true,uploadDelay:400});await type('upload race kept');
 await evaluate(`(()=>{const input=document.querySelector('input[type="file"]');const dt=new DataTransfer();dt.items.add(new File(['attachment'],'kept.txt',{type:'text/plain'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await wait('document.querySelector(".composer").textContent.includes("kept.txt")');
 await key('Insert','Insert');await control({running:false,silent:true});await pause(450);
 assert.equal(await evaluate('document.querySelector("textarea").value'),'upload race kept');
 assert.ok(await evaluate('document.querySelector(".composer").textContent.includes("kept.txt")'));
 await control({uploadDelay:0});await type('idle race kept');
 await control({failGets:true,failSays:true,delay:400});await key('Enter','Enter');
 await wait('[...document.querySelectorAll(".ghost")].some(g=>g.textContent.includes("idle race kept"))');
 await wait('document.querySelector(".transcript").textContent.includes("Daemon unreachable")');
 assert.ok(await evaluate('[...document.querySelectorAll(".transcript button")].some(b=>b.textContent==="Retry")'));
 await cdp('Page.reload');await wait('document.querySelector(".transcript")?.textContent.includes("idle race kept")');
 assert.ok(await evaluate('[...document.querySelectorAll(".transcript button")].some(b=>b.textContent==="Retry")'),'local failure visible without any successful GET');
 await control({failGets:false,failSays:false,delay:0,running:true});await pause(150);
 await type('offline queue kept');await control({failGets:true,failSays:true,delay:400});await key('Insert','Insert');
 await wait('document.querySelector(".composer").textContent.includes("offline queue kept · Daemon unreachable")');
 assert.equal(await evaluate('document.querySelector("textarea").value'),'offline queue kept');
 await control({failGets:false,failSays:false,delay:0,running:false});
 await evaluate('[...document.querySelectorAll(".queue-card.error")].find(c=>c.textContent.includes("offline queue kept")).querySelector("button").click()');await pause(150);
 assert.ok(await evaluate('document.querySelector(".composer").textContent.includes("offline queue kept · Daemon unreachable")'),'idle no-item Retry preserves the failed unsent record');
 await control({failGets:false,failSays:false,running:false});
 await evaluate('window.mount("handoff")');await wait('!!document.querySelector("textarea")');await pause(150);
 await control({failGets:true,failSays:false});await type('accepted handoff survives');await key('Enter','Enter');
 await wait('document.querySelector(".transcript")?.textContent.includes("accepted handoff survives")');await pause(200);
 assert.ok(box.read('bot','handoff').items.some(i=>i.text==='accepted handoff survives'),'POST accepted without GET takeover');
 assert.ok(await evaluate('document.querySelector(".transcript").textContent.includes("Retry")'),'accepted cache becomes explicit unknown/error while disconnected');
 await cdp('Page.reload');await wait('typeof window.mount==="function"');await evaluate('window.mount("handoff")');
 await wait('document.querySelector(".transcript")?.textContent.includes("accepted handoff survives")');
 await control({failGets:false,failSays:false});await pause(150);
 assert.equal(await evaluate('[...document.querySelectorAll(".msg.user")].filter(m=>m.textContent.includes("accepted handoff survives")).length'),1,'authoritative snapshot takes over without a duplicate');
 for(const kind of ['authoritative','local','lost']){
  const local=kind!=='authoritative',lost=kind==='lost',sid='retry'+kind,text=kind+' Retry handoff';
  await control({failGets:false,failSays:false,running:false,failAfterRetry:false});
  await evaluate(`window.mount(${JSON.stringify(sid)})`);await wait('!!document.querySelector("textarea")');await pause(150);
  await type(text);await key('Enter','Enter');await pause(150);
  const original=box.read('bot',sid).items[0];await control({fail:original.id,sid});
  await wait(`document.querySelector('.transcript').textContent.includes('Engine died')`);
  await evaluate("window.confirm=()=>true");await control({failAfterRetry:true,dropRetry:lost});const retryCount=retries;
  if(local) await evaluate(`window.localInputs('bot/${sid}').then(items=>window.retryLocal(items.find(i=>i.id===${JSON.stringify(original.id)}))).catch(e=>e.message)`);
  else await evaluate(`[...document.querySelectorAll('.transcript .msg.user')].find(m=>m.textContent.includes(${JSON.stringify(text)})).querySelector('button').click()`);
  await pause(250);assert.equal(retries,retryCount+1);
  const fresh=box.read('bot',sid).items.find(i=>i.id!==original.id);assert.equal(original.state,'dispatching');
  const recovery=(await clientFiles.request({scope:`bot/${sid}`,action:'read'})).inputs.find(i=>i.id===fresh.id);
  if(lost) {assert.equal(recovery.accepted,undefined);assert.equal(recovery.state,'delivery_unknown');}
  else assert.equal(recovery.accepted.id,fresh.id);
  assert.equal(recovery.text,text);
  await cdp('Page.reload');await wait('typeof window.mount==="function"');await evaluate(`window.mount(${JSON.stringify(sid)})`);
  await wait(`document.querySelector('.transcript')?.textContent.includes(${JSON.stringify(text)})`);
  assert.equal(retries,retryCount+1,'reload never replays accepted Retry');
  await control({failGets:false,failAfterRetry:false});await pause(150);
  if(lost){
   await evaluate(`window.localInputs('bot/${sid}').then(items=>window.retryLocal(items.find(i=>i.id===${JSON.stringify(fresh.id)})))`);
   assert.equal(retries,retryCount+1,'manual check adopts known Retry acceptance without resending');
   assert.ok((await clientFiles.request({scope:`bot/${sid}`,action:'read'})).inputs.some(i=>i.id===fresh.id&&i.accepted?.id===fresh.id),'pending accepted Retry remains durable until pickup');
  }
  assert.equal(await evaluate(`[...document.querySelectorAll('.msg.user')].filter(m=>m.textContent.includes(${JSON.stringify(text)})).length`),1);
 }
 {
  const sid='dismiss',gone=`!document.querySelector('.transcript').textContent.includes('unreceipted steer')`;
  await control({failGets:false,failSays:false,running:false,failAfterRetry:false});
  await evaluate(`window.mount(${JSON.stringify(sid)})`);await wait('!!document.querySelector("textarea")');await pause(150);
  await type('other warning');await key('Enter','Enter');await pause(150);
  await type('unreceipted steer');await key('Enter','Enter');await pause(150);
  const [other,steer]=box.read('bot',sid).items;
  await control({fail:other.id,sid});await control({fail:steer.id,sid,error:NO_RECEIPT_ERROR});
  await wait(`document.querySelector('.transcript').textContent.includes('ended without a pickup receipt')`);
  const deleteButtons=()=>evaluate(`[...document.querySelectorAll('.transcript .msg.user')].map(m=>[m.textContent.includes('unreceipted steer')?'receipt':'other',!!m.querySelector('[aria-label="Delete notice"]'),[...m.querySelectorAll('button')].some(b=>b.textContent==='Retry')])`);
  assert.deepEqual(await deleteButtons(),[['other',true,true],['receipt',true,true]],'delete icon beside Retry regardless of error text; Retry unchanged');
  const sent=says,retried=retries;
  await evaluate(`[...document.querySelectorAll('.msg.user')].find(m=>m.textContent.includes('unreceipted steer')).querySelector('[aria-label="Delete notice"]').click()`);await wait(gone);
  assert.equal(dismisses,1);assert.equal(says,sent);assert.equal(retries,retried,'delete never resends');
  assert.equal(box.read('bot',sid).items.find(i=>i.id===steer.id).state,'cancelled');
  for(let n=0;n<100;n++){
   if(!(await clientFiles.request({scope:`bot/${sid}`,action:'read'})).inputs.some(i=>i.id===steer.id))break;
   await pause(30);
  }
  assert.ok(!(await clientFiles.request({scope:`bot/${sid}`,action:'read'})).inputs.some(i=>i.id===steer.id),'local recovery copy dropped with it');
  assert.ok(await evaluate(`document.querySelector('.transcript').textContent.includes('other warning')`),'other notices untouched');
  await cdp('Page.reload');await wait('typeof window.mount==="function"');await evaluate(`window.mount(${JSON.stringify(sid)})`);
  await wait(`document.querySelector('.transcript')?.textContent.includes('other warning')`);
  assert.ok(await evaluate(gone),'stays gone after reload');
 }
 {
  const sid='botnotices';sessions.create({id:sid,title:'Bot notices',origin:'person'});
  const uncertain={id:`m_${randomUUID()}`,from:'teammate',at:new Date().toISOString(),text:'[from teammate · "Task"]\nUncertain bot notice'};
  incoming.accept('bot',sid,uncertain);incoming.claim('bot',sid,true);incoming.unknown('bot',sid,'Pickup unknown');
  const retained={...uncertain,id:`m_${randomUUID()}`,text:'[from teammate · "Task"]\nRetained bot notice'};
  incoming.accept('bot',sid,retained);incoming.pendingError('bot',sid,'Engine unavailable');
  await control({failGets:false,failSays:false,running:false});
  await evaluate(`window.mount(${JSON.stringify(sid)})`);await wait('!!document.querySelector("textarea")');
  await wait(`document.querySelector('.transcript')?.textContent.includes('Uncertain bot notice')`);
  assert.ok(await evaluate(`[...document.querySelectorAll('.transcript .status-line')].some(n=>n.textContent==='May already have been read.')`),'unknown bot notice reuses the existing small-font status-line presentation');
  assert.equal(await evaluate(`document.querySelectorAll('.transcript [aria-label="Delete notice"]').length`),2,'both indefinite bot notices have a trash icon in place');
  assert.ok(await evaluate(`[...document.querySelectorAll('.transcript [aria-label="Delete notice"]')].every(b=>b.textContent==='')`),'trash icons stay plain, with no elaborate wording on them');
  assert.equal(await evaluate(`document.querySelectorAll('.transcript .thinking').length`),0,'errored retained work alone does not show Thinking');
  const sent=says,retried=retries;
  await evaluate(`[...document.querySelectorAll('.transcript .msg.bot')].find(m=>m.textContent.includes('Retained bot notice')).querySelector('[aria-label="Delete notice"]').click()`);
  await wait(`!document.querySelector('.transcript').textContent.includes('Retained bot notice')`);
  assert.ok(await evaluate(`document.querySelector('.transcript').textContent.includes('Uncertain bot notice')`),'per-item delete leaves the other notice alone');
  await evaluate(`document.querySelector('.transcript [aria-label="Delete notice"]').click()`);
  await wait(`!document.querySelector('.transcript').textContent.includes('Uncertain bot notice')`);
  assert.equal(says,sent);assert.equal(retries,retried,'bot trash does not resend or issue person Retry');
  assert.ok(incoming.read('bot',sid).every(i=>i.state==='cancelled'&&i.cancellation.by==='person'));
  await cdp('Page.reload');await wait('typeof window.mount==="function"');await evaluate(`window.mount(${JSON.stringify(sid)})`);
  await wait('!!document.querySelector("textarea")');await pause(150);
  await wait(`!!document.querySelector('.transcript')`);
  assert.ok(await evaluate(`!document.querySelector('.transcript').textContent.includes('bot notice')`),'deleted bot notices stay gone after reload');
 }
 await control({failGets:false,failSays:false,running:true});await evaluate('window.mount("heldsource")');await pause(150);
 await type('attachment original');
 await evaluate(`(()=>{const input=document.querySelector('input[type="file"]');const dt=new DataTransfer();dt.items.add(new File(['HELD_FILE_BYTES'],'held.txt',{type:'text/plain'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await wait('document.querySelector(".composer").textContent.includes("held.txt")');await key('Insert','Insert');await wait('document.querySelector("textarea").value===""');
 const heldCard=box.read('bot','heldsource').items[0],oldPath=heldCard.text.split('- ').at(-1);
 await type('previous held draft');await evaluate('[...document.querySelectorAll(".queue-card button")].find(b=>b.textContent==="Edit").click()');
 await wait('document.querySelector(".composer").textContent.includes("Editing queued")');
 const oldEdit='person edits preserved\n'+heldCard.text;await type(oldEdit);await pause(100);
 assert.equal((await clientFiles.request({scope:'bot/heldsource',action:'read'})).edit.files.length,0);
 await control({migrate:{from:'heldsource',to:'heldtarget',deleteSource:true}});
 assert.equal(existsSync(oldPath),false);
 const newPath=box.read('bot','heldtarget').items[0].text.split('- ').at(-1);
 assert.equal(readFileSync(newPath,'utf8'),'HELD_FILE_BYTES');
 await cdp('Page.reload');await wait('typeof window.mount==="function"');await evaluate('window.mount("heldtarget")');
 await wait('document.querySelector("textarea")?.value.includes("person edits preserved")');
 assert.ok(await evaluate(`document.querySelector('textarea').value.includes(${JSON.stringify(newPath)})`));
 assert.ok(!await evaluate(`document.querySelector('textarea').value.includes(${JSON.stringify(oldPath)})`));
 await key('Insert','Insert');await wait('document.querySelector("textarea").value==="previous held draft"');
 assert.ok(box.read('bot','heldtarget').items[0].text.includes(newPath),'restored edit save preserves dependency');
 await evaluate('[...document.querySelectorAll(".queue-card button")].find(b=>b.textContent==="Edit").click()');await wait('document.querySelector(".composer").textContent.includes("Editing queued")');
 await type(oldEdit+'\nstill-open edit additions');
 await evaluate(`(()=>{const input=document.querySelector('input[type="file"]');const dt=new DataTransfer();dt.items.add(new File([new Uint8Array([9,8,7])],'refused-kept.png',{type:'image/png'}));input.files=dt.files;input.dispatchEvent(new Event('change',{bubbles:true}));})()`);
 await wait(`!!document.querySelector('.attachments img[alt="refused-kept.png"]')`);await key('Enter','Enter');
 await wait('document.querySelector(".composer").textContent.includes("Session moved")');
 assert.equal(box.read('bot','heldtarget').items[0].state,'queued');assert.ok(box.read('bot','heldtarget').items[0].edit);
 assert.ok(await evaluate('document.querySelector("textarea").value.includes("still-open edit additions")'));
 assert.ok(await evaluate(`document.querySelector('textarea').value.includes(${JSON.stringify(newPath)})`));
 await cdp('Page.reload');await wait('typeof window.mount==="function"');await evaluate('window.mount("heldtarget")');
 await wait('document.querySelector("textarea")?.value.includes("still-open edit additions")');
 assert.ok(await evaluate('document.querySelector(".composer").textContent.includes("refused-kept.png")'),'refused attachment survives reload');
 assert.equal((await clientFiles.request({scope:"bot/heldtarget",action:"read"})).edit.files[0].data,"CQgH");
 await key('Enter','Enter');await wait('document.querySelector("textarea").value==="previous held draft"');
 const promotedHeld=box.read('bot','heldtarget').items[0];assert.equal(promotedHeld.id,heldCard.id);assert.equal(promotedHeld.state,'accepted');assert.equal(promotedHeld.images[0].data,'CQgH','explicit resave retains image bytes');
 assert.ok(promotedHeld.text.includes('still-open edit additions'));assert.ok(promotedHeld.text.includes(newPath));assert.ok(!promotedHeld.text.includes(oldPath));
 assert.equal(readFileSync(newPath,'utf8'),'HELD_FILE_BYTES');
 await evaluate('window.mount("handoff")');await pause(150);
 await evaluate('window.myharness=undefined');await type('browser online files');await key('Enter','Enter');
 await wait('document.querySelector("textarea").value===""');
 assert.ok(box.read('bot','handoff').items.some(i=>i.text==='browser online files'),'browser uses daemon file API while reachable');
 await type('browser offline kept');
 const noDispatch=says;await control({failGets:true,failSays:true});await key('Enter','Enter');
 assert.equal(says,noDispatch,'browser without file transport refuses before dispatch');
 assert.equal(await evaluate('document.querySelector("textarea").value'),'browser offline kept');
 assert.ok(await evaluate('document.querySelector(".composer").textContent.includes("Cannot persist")'));
 assert.equal(await evaluate('indexedDB.databases().then(v=>v.length)'),0,'no browser database created');
 console.log('Renderer/files: immediate ghosts, pickup-only solidity, cap/draft, edit/Esc/save/promote/reload, Retry, and session isolation passed.');
}finally{sockets.forEach(ws=>ws.close());server.closeAllConnections();await new Promise(r=>server.close(r));await browser.close();rmSync(root,{recursive:true,force:true});}
