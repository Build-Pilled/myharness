import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { launchBrowser } from './headless-browser.mjs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClientFiles } from '../../packages/shared/src/client-files.ts';
import { Outbox } from '../../packages/daemon/src/outbound.ts';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-annotate-browser-'));
mkdirSync(join(root, 'bots', 'bot', 'sessions'), { recursive: true });
const shots = process.env.ANNOTATE_SHOTS;
await build({ stdin: { contents: `
const RealDate = Date;
const now = new RealDate(2026, 9, 5, 12).getTime();
globalThis.Date = class extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(now); }
  static now() { return now; }
};
window.myharness={clientFiles:async(r)=>{const response=await fetch('/native-files',{method:'POST',body:JSON.stringify(r)});const data=await response.json();if(!response.ok)throw new Error(data.error);return data;}}; import {render} from 'preact'; import {Chat} from './packages/app/src/chat.tsx'; window.mount=(session)=>render(<Chat key={session} bot="bot" session={session} />,document.getElementById('root')); window.mount('one');`, resolveDir: repo, loader: 'tsx' }, outfile: root + '/app.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm' });

const reply = [
  '## Pakistan news — latest available reports',
  '',
  '- **PTI–government standoff:** PTI’s planned march remains the main political story. Talks between the government and opposition produced no breakthrough.',
  '- **Economy and tax:** the Federal Board of Revenue extended the income-tax filing deadline to **October 15**. The government is also pushing regulatory reforms aimed at improving business performance.',
  '- **Reminder:** returns are due October 15.',
].join('\n');
const at = '2026-10-04T13:23:00';
const messages = [
  { entry: 'u1', role: 'user', text: 'What is the news?', toolCalls: [], timestamp: at },
  { entry: 'r1', role: 'assistant', text: reply, toolCalls: [], timestamp: at },
  { entry: 'u2', role: 'user', text: 'my own words here', toolCalls: [], timestamp: at },
  { entry: 'r2', role: 'assistant', text: 'Paste this in a Mac terminal:\n\n```sh\nprintf hello\n```', toolCalls: [], timestamp: at },
];
const streams = new Set();
const notify = () => { for (const res of streams) res.write('data: ' + JSON.stringify({ type: 'outbound_changed' }) + '\n\n'); };
const box = new Outbox(root, notify); const clientFiles = new ClientFiles(root);
const said = []; let running = false;
const server = createServer(async (req, res) => {
  if (req.url.includes('events')) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(': open\n\n'); streams.add(res); res.on('close', () => streams.delete(res)); return; }
  if (req.url === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div style="height:100vh;display:flex;flex-direction:column"><div id="root" style="height:100%;display:flex;flex-direction:column"></div></div><script type="module" src="/app.js"></script>'); return; }
  if (req.url === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(root + '/app.js')); return; }
  if (req.url === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(repo + '/packages/app/src/styles.css')); return; }
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  res.setHeader('content-type', 'application/json');
  try {
    let out = {};
    if (req.url === '/native-files' || req.url === '/app-outbox') out = await clientFiles.request(body);
    else if (req.url === '/test') {
      if (body.echo) { const i = box.read('bot', 'one').items.find((i) => i.id === body.echo); messages.push({ entry: i.id, inputId: i.id, role: 'user', text: i.text, toolCalls: [] }); box.state('bot', 'one', i.id, 'picked_up'); }
      if (body.running !== undefined) running = body.running;
      if (body.delta) for (const s of streams) s.write('data: ' + JSON.stringify({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: body.delta } }) + '\n\n');
    } else if (req.url.endsWith('/skills')) out = [];
    else if (req.method === 'GET') { const sid = req.url.split('/').pop(); out = { session: { id: sid }, running, pending: [], messages: sid === 'one' ? messages : [{ entry: 'x1', role: 'assistant', text: 'Another thread entirely.', toolCalls: [] }], outbound: box.read('bot', sid).items }; }
    else if (req.url.endsWith('/say')) { said.push(body.text); out = { item: box.accept('bot', req.url.split('/')[3], body, running) }; if (out.item?.state === 'accepted') box.claim('bot', req.url.split('/')[3], true); }
    if (req.method !== 'GET' && req.url !== '/native-files' && req.url !== '/app-outbox') notify();
    res.end(JSON.stringify(out));
  } catch (e) { res.statusCode = 409; res.end(JSON.stringify({ error: e.message })); }
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const profile = root + '/profile';
const browser = launchBrowser(profile, ['--window-size=1000,900']);
const pause = (n = 80) => new Promise((r) => setTimeout(r, n));
let ws;
try {
  const debugPort = await browser.debugPort(12000);
  const target = await (await fetch('http://127.0.0.1:' + debugPort + '/json/new?http://127.0.0.1:' + port, { method: 'PUT' })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } });
  const cdp = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
  const wait = async (expression) => { for (let i = 0; i < 100; i++) { if (await evaluate(expression)) return; await pause(30); } throw new Error('Timed out: ' + expression); };
  const shot = async (name) => { if (!shots) return; mkdirSync(shots, { recursive: true }); const r = await cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(shots, name + '.png'), Buffer.from(r.result.data, 'base64')); };
  const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
  const press = async (key, code, vk, mods = [], commands) => {
    const modifiers = mods.reduce((n, m) => n | MOD[m], 0);
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: vk, modifiers, commands });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers });
    await pause();
  };
  const ctrlC = () => press('c', 'KeyC', 67, ['ctrl']);
  const typeText = async (text) => { await cdp('Input.insertText', { text }); await pause(); };
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false });
  await wait('!!document.querySelector("[data-annotate-entry=r1] .bubble")'); await pause(200);
  await evaluate(`window.selectText=(sel,text,nth=1,endSel,endText)=>{
    const node=(s,t,n)=>{const w=document.createTreeWalker(document.querySelector(s),NodeFilter.SHOW_TEXT);let k=0;for(let x;(x=w.nextNode());){let i=-1;while((i=x.data.indexOf(t,i+1))>=0){if(++k===n)return[x,i];}}throw new Error('no '+t);};
    const [a,i]=node(sel,text,nth);const r=document.createRange();r.setStart(a,i);
    if(endSel){const [b,j]=node(endSel,endText,1);r.setEnd(b,j+endText.length);}else r.setEnd(a,i+text.length);
    const s=getSelection();s.removeAllRanges();s.addRange(r);}`);
  await evaluate(`window.anchored=()=>[...document.querySelectorAll('.annot-badge')].map((b,i)=>{
    const h=[...CSS.highlights.entries()].flatMap(([,h])=>[...h]);const n=+b.textContent;
    const badge=b.getBoundingClientRect();return {n,left:badge.left,top:badge.top,bg:getComputedStyle(b).backgroundColor};})`);
  const count = () => evaluate('document.querySelectorAll(".annot-badge").length');
  const chip = () => evaluate('document.querySelector(".composer .annot-chip")?.textContent ?? ""');
  const highlighted = () => evaluate('[...CSS.highlights.values()].reduce((n,h)=>n+h.size,0)');
  const anchoredTo = async (n, text) => evaluate(`(()=>{const b=[...document.querySelectorAll('.annot-badge')].find(b=>b.textContent==='${n}').getBoundingClientRect();
    const r=[...CSS.highlights.values()].flatMap(h=>[...h]).find(r=>r.toString()===${JSON.stringify(text)});
    const last=[...r.getClientRects()].filter(q=>q.width>0).at(-1);return Math.abs(b.left-(last.right-6))<1.5&&Math.abs(b.top-(last.top-12))<1.5;})()`);

  const paragraph = await evaluate(`(() => {
    const p = document.querySelector('[data-annotate-entry=r2] .bubble > p');
    p.scrollIntoView({ block: 'center' });
    const r = document.createRange(); r.selectNodeContents(p);
    const b = r.getClientRects()[0]; return { x: b.left + 25, y: b.top + b.height / 2 };
  })()`);
  for (let clickCount = 1; clickCount <= 3; clickCount++) {
    for (const type of ['mousePressed', 'mouseReleased']) {
      await cdp('Input.dispatchMouseEvent', { type, ...paragraph, button: 'left', clickCount });
    }
  }
  assert.equal(await evaluate(`getSelection().getRangeAt(0).endContainer.parentElement.closest('.code-bar')?.className`), 'code-bar');
  await ctrlC();
  assert.equal(await count(), 1, 'whole-paragraph selection above code creates an annotation');
  assert.equal(await evaluate('document.querySelector(".composer .annot-quote").textContent'), 'Paste this in a Mac terminal:', 'no code-bar text or trailing whitespace');
  await press('Delete', 'Delete', 46, ['shift']);
  assert.equal(await count(), 0);
  await evaluate('document.querySelector(".transcript").scrollTop=0');

  await evaluate('selectText("[data-annotate-entry=r1] .bubble","PTI–government standoff")');
  await ctrlC();
  assert.equal(await count(), 1);
  assert.equal(await chip(), '1 annotation');
  assert.equal(await highlighted(), 1);
  assert.equal(await evaluate('document.activeElement.placeholder'), 'Add an optional comment…');
  assert.equal(await evaluate('[...document.querySelectorAll(".annot-box button")].map(b=>b.textContent||b.getAttribute("aria-label")).join("|")'), 'Delete annotation|Cancel|Save', 'trash, Cancel, Save; no microphone');
  assert.equal(await evaluate('getSelection().isCollapsed'), true);
  assert.ok(await anchoredTo(1, 'PTI–government standoff'));
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".annot-badge")).backgroundColor'), 'rgb(239, 138, 126)', 'number 1 is coral');
  await typeText('Explain this');
  await shot('1-comment-box');
  await press('Enter', 'Enter', 13);
  assert.equal(await evaluate('!!document.querySelector(".annot-box")'), false, 'Enter saves and closes');

  await evaluate('selectText("[data-annotate-entry=r1] .bubble","October 15",2)');
  await ctrlC();
  assert.equal(await count(), 2); assert.equal(await chip(), '2 annotations');
  await press('Escape', 'Escape', 27);
  assert.equal(await evaluate('!!document.querySelector(".annot-box")'), false); assert.equal(await count(), 2);

  await evaluate('selectText("[data-annotate-entry=r1] ~ .msg.user .bubble","own words")'); await ctrlC();
  await evaluate('selectText("[data-annotate-entry=r1] .bubble","Reminder",1,"[data-annotate-entry=r1] + .msg.user .bubble","own")'); await ctrlC();
  await evaluate('selectText("[data-annotate-entry=r1] .bubble","Talks between")'); await press('c', 'KeyC', 67, ['meta']);
  assert.equal(await count(), 2, 'user messages, cross-message selections and Cmd+C never annotate');

  await evaluate('selectText("[data-annotate-entry=r1] .bubble","Talks between")'); await ctrlC();
  assert.equal(await count(), 3);
  assert.equal(await evaluate('document.querySelector(".annot-box [aria-label=\'Delete annotation\']").title'), 'Delete annotation (Shift+Delete)', 'shortcut shown as the trash tooltip');
  await typeText('xy'); await press('Backspace', 'Backspace', 8);
  assert.equal(await count(), 3, 'Backspace with text edits it');
  assert.equal(await evaluate('document.activeElement.value'), 'x');
  await press('Backspace', 'Backspace', 8); await press('Backspace', 'Backspace', 8); await press('Delete', 'Delete', 46);
  assert.equal(await count(), 3, 'plain Backspace/Delete on an empty comment never delete the annotation');
  assert.equal(await evaluate('document.activeElement.value'), '');
  await typeText('keep'); await press('Backspace', 'Backspace', 8, ['shift']);
  assert.equal(await count(), 2, 'Shift+Backspace (Mac Delete) deletes the annotation, with or without text');
  assert.equal(await evaluate('!!document.querySelector(".annot-box")'), false);
  await evaluate('selectText("[data-annotate-entry=r1] .bubble","Talks between")'); await ctrlC();
  await press('Delete', 'Delete', 46, ['shift']);
  assert.equal(await count(), 2, 'Shift+forward-delete deletes too');

  await evaluate('selectText("[data-annotate-entry=r1] .bubble","October 15",2)'); await ctrlC();
  assert.equal(await count(), 2, 'the same range reopens rather than duplicates');
  await typeText('Which deadline?');
  await evaluate('[...document.querySelectorAll(".annot-box button")].find(b=>b.textContent==="Save").click()'); await pause();
  await evaluate('[...document.querySelectorAll(".annot-badge")].find(b=>b.textContent==="2").click()'); await pause();
  assert.equal(await evaluate('document.activeElement.value'), 'Which deadline?');
  await evaluate('[...document.querySelectorAll(".annot-box button")].find(b=>b.textContent==="Cancel").click()'); await pause();

  await evaluate('selectText("[data-annotate-entry=r1] .bubble","regulatory reforms")'); await ctrlC();
  await press('Escape', 'Escape', 27);
  const chipBox = await evaluate('(()=>{const r=document.querySelector(".composer .annot-chip").getBoundingClientRect();return {x:r.left+20,y:r.top+r.height/2};})()');
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: chipBox.x, y: chipBox.y }); await pause(150);
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".composer .annot-pop")).display'), 'block', 'hover reveals the list');
  assert.match(await evaluate('document.querySelector(".composer .annot-pop").innerText'), /1\s+Selected text:\s+PTI–government standoff\s+User comment:\s+Explain this[\s\S]*2\s+Selected text:\s+October 15\s+User comment:\s+Which deadline\?[\s\S]*3\s+Selected text:\s+regulatory reforms\s+User comment:\s+\(none\)/);
  await shot('2-chip-hover');
  await evaluate('document.querySelectorAll(".composer .annot-item")[1].querySelector("[aria-label^=Edit]").click()'); await pause();
  assert.equal(await evaluate('document.activeElement.value'), 'Which deadline?', 'pencil reopens the comment box');
  await press('Escape', 'Escape', 27);
  await evaluate('document.querySelectorAll(".composer .annot-item")[0].querySelector("[aria-label^=Delete]").click()'); await pause();
  assert.equal(await count(), 2);
  assert.deepEqual(await evaluate('[...document.querySelectorAll(".annot-badge")].map(b=>b.textContent+":"+getComputedStyle(b).backgroundColor)'), ['1:rgb(239, 138, 126)', '2:rgb(88, 183, 201)'], 'renumbered; colour follows number');
  assert.ok(await anchoredTo(1, 'October 15')); assert.ok(await anchoredTo(2, 'regulatory reforms'));
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 5 }); await pause();

  await cdp('Emulation.setDeviceMetricsOverride', { width: 560, height: 700, deviceScaleFactor: 1, mobile: false }); await pause(250);
  assert.ok(await anchoredTo(1, 'October 15'), 'after resize'); assert.ok(await anchoredTo(2, 'regulatory reforms'));
  await evaluate('document.querySelector(".transcript").scrollTop=60'); await pause(100);
  assert.ok(await anchoredTo(2, 'regulatory reforms'), 'after scroll');
  await press('f', 'KeyF', 70, ['meta']);
  await evaluate(`(()=>{const i=document.querySelector('.thread-find input');i.value='government';i.dispatchEvent(new Event('input',{bubbles:true}));})()`); await pause(250);
  assert.ok(await evaluate('document.querySelectorAll("[data-annotate-entry=r1] mark.thread-match").length>0'));
  assert.equal(await highlighted(), 2); assert.ok(await anchoredTo(2, 'regulatory reforms'), 'after Find re-renders the HTML');
  await press('Escape', 'Escape', 27);
  await evaluate(`fetch('/test',{method:'POST',body:JSON.stringify({delta:'Streaming a later reply that grows. '.repeat(30)})})`); await pause(250);
  assert.ok(await anchoredTo(1, 'October 15'), 'while a later message streams'); assert.ok(await anchoredTo(2, 'regulatory reforms'));
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1000, height: 900, deviceScaleFactor: 1, mobile: false }); await pause(250);

  await evaluate('mount("two")'); await wait('!!document.querySelector(".composer textarea")'); await pause(200);
  assert.equal(await chip(), ''); assert.equal(await count(), 0); assert.equal(await highlighted(), 0);
  await evaluate('mount("one")'); await wait('!!document.querySelector("[data-annotate-entry=r1] .bubble")'); await pause(250);
  assert.equal(await chip(), '2 annotations'); assert.equal(await count(), 2);

  await evaluate('document.querySelector(".composer textarea").focus()');
  await evaluate('[...document.querySelectorAll(".annot-badge")].find(b=>b.textContent==="1").click()'); await pause();
  await press('a', 'KeyA', 65, ['ctrl'], ['selectAll']); await typeText('Which deadline?\n\nKeep both paragraphs.');
  await evaluate('[...document.querySelectorAll(".annot-box button")].find(b=>b.textContent==="Save").click()'); await pause();
  await evaluate('document.querySelector(".composer textarea").focus()');
  await typeText('Why?'); await press('Enter', 'Enter', 13);
  await wait('document.querySelectorAll(".annot-badge").length===0');
  assert.equal(await chip(), ''); assert.equal(await highlighted(), 0);
  assert.equal(said.length, 1);
  assert.match(said[0], /^Why\?\n\n<annotations>\n/);
  assert.match(said[0], /\n1\. In your reply at Oct 04, 1:23 PM starting "Pakistan news — latest…":\nSelected:\n"October 15" \(occurrence 2 of 2; context: "…erformance\. Reminder: returns are due \[October 15\]\."\)\n\nComment:\nWhich deadline\?\n\nKeep both paragraphs\.\n\n/);
  assert.match(said[0], /\n2\. In your reply at Oct 04, 1:23 PM starting "Pakistan news — latest…":\nSelected:\n"regulatory reforms"\n<\/annotations>$/);
  assert.doesNotMatch(said[0], /\d+px|left|top/);
  const userText = '[...document.querySelectorAll(".msg.user .bubble")].at(-1).textContent';
  await wait('document.querySelectorAll(".msg.user.ghost").length===1');
  assert.equal(await evaluate(userText), said[0], 'the "Sending…" message shows exactly what was sent');
  const checkAnnotationColours = async () => {
    for (const light of [false, true]) {
      await evaluate(`document.documentElement.classList.toggle('light', ${light})`);
      assert.deepEqual(await evaluate(`(() => {
      const bubble = [...document.querySelectorAll('.msg.user .bubble')].at(-1);
      const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
      const colours = {};
      for (let node; (node = walker.nextNode());) {
        for (const text of ['<annotations>', '1.', '2.', 'Selected:', 'Comment:', '"October 15"', '"regulatory reforms"', 'Which deadline?', 'Keep both paragraphs.']) {
          if (['1.', '2.', '"October 15"', '"regulatory reforms"'].includes(text) ? node.data === text : node.data.includes(text)) colours[text] = getComputedStyle(node.parentElement).color === getComputedStyle(bubble).color;
        }
      }
      return colours;
      })()`), { '<annotations>': false, '1.': true, '2.': true, 'Selected:': false, 'Comment:': false, '"October 15"': true, '"regulatory reforms"': true, 'Which deadline?': true, 'Keep both paragraphs.': true }, `only item numbers, quoted selected text and user comments retain normal prominence (${light ? 'light' : 'dark'})`);
    }
    await evaluate("document.documentElement.classList.remove('light')");
  };
  await checkAnnotationColours();
  const sent = box.read('bot', 'one').items[0];
  await evaluate(`fetch('/test',{method:'POST',body:JSON.stringify({echo:${JSON.stringify(sent.id)}})})`);
  await wait('document.querySelectorAll(".msg.user.ghost").length===0');
  assert.equal(await evaluate(userText), said[0], 'the transcript message shows exactly what was sent');
  assert.ok(await evaluate('[...document.querySelectorAll(".msg.user .bubble")].at(-1).innerText.includes("Why?\\n\\n<annotations>\\nThe user annotated")'), 'tags and line breaks render literally');
  await checkAnnotationColours();
  assert.equal(await evaluate('[...document.querySelectorAll(".msg.user .bubble")].at(-1).querySelectorAll(":not(span)").length'), 0, 'only colour spans, no annotation text parsed as markup');
  assert.equal(await evaluate('document.querySelectorAll(".msg.user .annot-chip").length'), 0, 'no folding into a chip after send');
  await shot('3-sent');
  await evaluate('selectText("[data-annotate-entry=r1] .bubble","Reminder")'); await ctrlC(); await press('Escape', 'Escape', 27);
  await evaluate('document.querySelector(".composer textarea").focus()'); await press('Enter', 'Enter', 13);
  await wait('document.querySelectorAll(".annot-badge").length===0');
  assert.equal(said.length, 2); assert.match(said[1], /^<annotations>\n[\s\S]*Selected:\n"Reminder"/);
  await evaluate('selectText("[data-annotate-entry=r1] .bubble","Reminder")'); await ctrlC(); await press('Escape', 'Escape', 27);
  await evaluate('document.querySelector(".composer .annot-clear").click()'); await pause();
  assert.equal(await count(), 0); assert.equal(await chip(), '');
  await evaluate(`fetch('/test',{method:'POST',body:JSON.stringify({running:true})})`); await pause(200);
  await evaluate('selectText("[data-annotate-entry=r1] .bubble","Reminder")'); await ctrlC(); await press('Escape', 'Escape', 27);
  await evaluate('document.querySelector(".composer textarea").focus()'); await typeText('Later');
  await press('Insert', 'Insert', 45);
  await wait('document.querySelectorAll(".queue-card").length===1');
  assert.equal(said.length, 3); assert.match(said[2], /^Later\n\n<annotations>\n/);
  assert.equal(await evaluate('document.querySelector(".queue-card span").textContent'), '1. ' + said[2]);
  assert.equal(await count(), 0, 'a queued send clears the annotations too');
  await shot('4-queued');
  console.log('Annotations: Ctrl+C create, comment keys, Delete rule, chip list/edit/delete, renumbering, re-anchoring, per-session state and send passed.');
} finally { ws?.close(); server.closeAllConnections(); await new Promise((r) => server.close(r)); await browser.close(); rmSync(root, { recursive: true, force: true }); }
