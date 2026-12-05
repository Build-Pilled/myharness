import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { launchBrowser } from './headless-browser.mjs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-find-browser-'));
await build({ stdin: { contents: `import {render} from 'preact'; import {Chat} from './packages/app/src/chat.tsx'; import {highlightHTML} from './packages/app/src/thread-find.ts'; window.highlightHTML=highlightHTML; window.world={bots:[{id:'sender',name:'OldSender'}],teams:[]}; window.renameSender=()=>{window.world={...window.world,bots:[{id:'sender',name:'NewSender'}]};window.mount('one');}; window.mount=(session)=>render(session ? <Chat key={session} bot="bot" session={session} world={window.world} /> : <div>No thread open</div>,document.getElementById('root')); window.mount('one');`, resolveDir: repo, loader:'tsx' }, outfile:root+'/find-smoke.js', bundle:true, jsx:'automatic', jsxImportSource:'preact', format:'esm' });
const msg = (entry, role, text, extra={}) => ({entry,role,text,toolCalls:[], ...extra});
const messages=[msg('a','user','needle first')];
for(let i=0;i<1500;i++) messages.push(msg('m'+i,'assistant','Long history message '+i));
messages.push(msg('t','assistant','', {toolCalls:[{id:'x',name:'bash',arguments:{command:'x'.repeat(100)+'argsOnly'}}]}),msg('r','toolResult','needle tool result',{toolName:'bash'}),msg('last','assistant','needle **last**'));
messages.push(msg('frame','user','[from sender · remote]\nMessage from another bot.'));
messages.push(
 msg('sent','assistant','',{toolCalls:[{id:'send',name:'send_message',arguments:{to:'otherbot',text:'outgoingOnly'}}]}),
 msg('delivered','toolResult','delivered',{toolName:'send_message'}),
 msg('pending','assistant','',{toolCalls:[{id:'pendingSend',name:'send_message',arguments:{to:'otherbot',text:'pendingOnly'}}]}),
);
const server=createServer((req,res)=>{
 if(req.url.includes('events')) {res.writeHead(200,{'content-type':'text/event-stream'});res.write(': open\n\n');return;}
 if(req.url==='/') {res.setHeader('content-type','text/html');res.end('<link rel="stylesheet" href="/styles.css"><div style="height:700px;display:flex;flex-direction:column"><div id="root" style="height:100%;display:flex;flex-direction:column"></div></div><script type="module" src="/app.js"></script>');return;}
 if(req.url==='/app.js'){res.setHeader('content-type','text/javascript');res.end(readFileSync(root+'/find-smoke.js'));return;}
 if(req.url==='/styles.css'){res.setHeader('content-type','text/css');res.end(readFileSync(repo+'/packages/app/src/styles.css'));return;}
 res.setHeader('content-type','application/json');
 if(req.url==='/bots/bot/skills') res.end('[]');
 else res.end(JSON.stringify({session:{id:'one'},running:false,pending:[],messages:req.url.includes('/two')?[msg('two','user','different thread')]:messages,links:[]}));
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));
const port=server.address().port;
const profile=root+'/brave-smoke-profile-'+Date.now();
const browser=launchBrowser(profile);
const pause=(n=80)=>new Promise(r=>setTimeout(r,n));
let ws;
try {
 const debugPort=await browser.debugPort(12000);
 const target=await (await fetch('http://127.0.0.1:'+debugPort+'/json/new?http://127.0.0.1:'+port,{method:'PUT'})).json();
 ws=new WebSocket(target.webSocketDebuggerUrl);await new Promise(r=>ws.addEventListener('open',r,{once:true}));
 let seq=0;const pending=new Map();
 ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.id){pending.get(m.id)?.(m);pending.delete(m.id);}});
 const cdp=(method,params={})=>new Promise(r=>{const id=++seq;pending.set(id,r);ws.send(JSON.stringify({id,method,params}));});
 const evaluate=async expression=>{const r=await cdp('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});if(r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails));return r.result.result.value;};
 for(let i=0;i<100;i++){if(await evaluate('!!document.querySelector("textarea")'))break;await pause();}
 const key=async(k,opts={})=>{const dispatched=await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:${JSON.stringify(k)},bubbles:true,cancelable:true,...${JSON.stringify(opts)}}))`);await pause();return dispatched;};
 const query=async(q)=>{await evaluate(`(()=>{const i=document.querySelector('.thread-find input');i.value=${JSON.stringify(q)};i.dispatchEvent(new Event('input',{bubbles:true}));})()`);await pause(150);};
 await pause(250);
 await evaluate(`window.panelEscapes=0;window.addEventListener('keydown',e=>{if(e.key==='Escape')window.panelEscapes++;})`);
 await key('f',{metaKey:true});
 assert.equal(await evaluate('document.activeElement.getAttribute("aria-label")'),'Find in this thread');
 await query('needle');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 3');
 assert.equal(await evaluate('document.querySelectorAll("[data-thread-match]").length'),3);
 assert.equal(await evaluate('document.querySelector(".thread-match.active").textContent'),'needle');
 assert.equal(await evaluate('document.querySelectorAll(".steps details[open]").length'),2);
 assert.equal(await evaluate('document.querySelector(".transcript").scrollTop'),0);
 await key('Enter');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'2 of 3');
 assert.ok(await evaluate('document.querySelector(".transcript").scrollTop > 10000'));
 await key('Enter',{shiftKey:true});
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 3');
 await evaluate(`document.querySelector('[aria-label="Previous match"]').click()`);await pause();
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'3 of 3');
 await evaluate(`document.querySelector('[aria-label="Next match"]').click()`);await pause();
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 3');
 await query('needle last');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 1');
 assert.equal(await evaluate('document.querySelectorAll(".thread-match.active").length'),2,'inline markdown match is one occurrence with two highlighted parts');
 await evaluate('document.querySelector(".transcript").scrollTop=0');
 await key('Enter');
 assert.ok(await evaluate('document.querySelector(".transcript").scrollTop > 10000'),'one-match navigation re-centers');
 await query('outgoingOnly');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 1','send_message body contributes one hit, not a duplicate JSON hit');
 assert.equal(await evaluate('document.querySelectorAll("summary .thread-match").length'),0,'send_message summary remains summarized');
 await key('Enter');assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 1');
 await query('pendingOnly');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 1','pending send body is still searchable once');
 await query('argsOnly');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 1','other tools retain full searchable args beyond their normal summary');
 await query('notfound');assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'0 of 0');
 await query('needle');assert.equal(await key('Escape'),false,'find Escape prevents the default');
 assert.equal(await evaluate('window.panelEscapes'),0,'find Escape stops propagation to panel handler');
 assert.equal(await evaluate('document.querySelectorAll(".thread-match, .thread-find").length'),0);
 assert.equal(await evaluate('document.activeElement.tagName'),'TEXTAREA');
 await key('f',{metaKey:true});await query('OldSender');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 1');
 await evaluate('window.renameSender()');await pause(250);
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'0 of 0','sender rename refreshes match collection');
 await key('Enter');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'0 of 0','no detached hit remains navigable');
 await query('NewSender');assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'1 of 1');
 await key('Escape');
 await key('f',{metaKey:true});await query('needle');
 await evaluate('window.mount("two")');await pause(250);
 assert.equal(await evaluate('document.querySelectorAll(".thread-match, .thread-find").length'),0,'session change resets find');
 await key('f',{metaKey:true});await query('needle');
 assert.equal(await evaluate('document.querySelector(".find-counter").textContent'),'0 of 0','only open session searched');
 await key('Escape');
 await evaluate(`(()=>{const field=document.createElement('input');document.body.append(field);field.focus();})()`);
 await key('f',{metaKey:true});assert.equal(await evaluate('!!document.querySelector(".thread-find")'),false,'other text field retains shortcut');
 assert.equal(await evaluate(`(()=>{const s=window.highlightHTML('<p><a href="needle">needle &amp; <strong>last</strong></a></p><div class="code-bar">needle</div>', 'needle & last');const d=new DOMParser().parseFromString(s,'text/html');return d.querySelectorAll('[data-thread-match]').length;})()`),1);
 await evaluate('window.mount(null)');await pause();await key('f',{metaKey:true});
 assert.equal(await evaluate('document.querySelectorAll(".thread-find").length'),0,'no-thread shortcut harmless');
 console.log('PASS: actual Chromium renderer; Cmd+F focus, 1500-message history, folded tool results, highlights including inline Markdown, counter, wrap, Enter/Shift+Enter, buttons, Esc cleanup/focus, session isolation, sender rename, unique send-message body hits, editing-field guard, no thread.');
} finally { ws?.close();server.closeAllConnections();server.close();
 await browser.close();rmSync(root,{recursive:true,force:true}); }
