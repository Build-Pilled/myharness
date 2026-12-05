import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { launchBrowser } from './headless-browser.mjs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-model-picker-browser-'));
await build({ stdin: { contents: `import {render} from 'preact'; import {useState} from 'preact/hooks'; import {ModelPicker} from './packages/app/src/models.tsx';
 window.picked=[]; function Host(){const [v,setV]=useState('anthropic/claude-sonnet');return <ModelPicker value={v} onChange={(id)=>{window.picked.push(id);setV(id);}} />;}
 render(<div style="width:460px;margin:16px;position:relative"><Host /></div>,document.getElementById('root'));`, resolveDir: repo, loader: 'tsx' }, outfile: root + '/picker-smoke.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm' });
const models = [
  { id: 'claude-code/opus', name: 'Opus', provider: 'claude-code' },
  { id: 'claude-code/sonnet', name: 'Sonnet', provider: 'claude-code' },
  { id: 'anthropic/claude-sonnet', name: 'Sonnet', provider: 'anthropic' },
  ...Array.from({ length: 30 }, (_, i) => ({ id: `openai/model-${String(i).padStart(2, '0')}`, name: `Model ${i}`, provider: 'openai' })),
];
const server = createServer((req, res) => {
  if (req.url === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
  if (req.url === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(root + '/picker-smoke.js')); return; }
  if (req.url === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(repo + '/packages/app/src/styles.css')); return; }
  res.setHeader('content-type', 'application/json');
  res.end(req.url === '/models' ? JSON.stringify(models) : '{}');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const profile = root + '/brave-smoke-profile-' + Date.now();
const browser = launchBrowser(profile, ['--window-size=600,700']);
const pause = (n = 60) => new Promise(r => setTimeout(r, n));
let ws;
try {
  const debugPort = await browser.debugPort(12000);
  const target = await (await fetch('http://127.0.0.1:' + debugPort + '/json/new?http://127.0.0.1:' + port, { method: 'PUT' })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pending = new Map();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } });
  const cdp = (method, params = {}) => new Promise(r => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
  const codes = { ArrowDown: 40, ArrowUp: 38, Enter: 13, Escape: 27 };
  const key = async k => {
    await cdp('Input.dispatchKeyEvent', { type: k === 'Enter' ? 'keyDown' : 'rawKeyDown', key: k, code: k, windowsVirtualKeyCode: codes[k], ...(k === 'Enter' ? { text: '\r' } : {}) });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: k, code: k, windowsVirtualKeyCode: codes[k] });
    await pause();
  };
  const type = async text => { await cdp('Input.insertText', { text }); await pause(); };
  const mouse = async (x, y) => { await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y }); await pause(); };
  const hi = () => evaluate(`(()=>{const i=document.querySelector('.model-pop input');const a=i.getAttribute('aria-activedescendant');const o=document.getElementById(a);
    const sel=[...document.querySelectorAll('[role=option][aria-selected=true]')];const hs=[...document.querySelectorAll('.model-opt.hi')];
    if(sel.length!==1||hs.length!==1||sel[0]!==o||hs[0]!==o) throw new Error('highlight markup disagrees');
    const l=document.querySelector('.model-list').getBoundingClientRect(),r=o.getBoundingClientRect();
    return {text:o.firstChild.textContent,id:o.lastChild.textContent,index:[...document.querySelectorAll('[role=option]')].indexOf(o),visible:r.top>=l.top-1&&r.bottom<=l.bottom+1,focus:document.activeElement===i};})()`);
  const open = async () => { await evaluate(`document.querySelector('.model-current').click()`); await pause(150); };
  for (let i = 0; i < 100; i++) { if (await evaluate('!!document.querySelector(".model-current")')) break; await pause(); }
  await pause(200);
  await open();
  assert.equal(await evaluate('document.querySelector(".model-pop input").getAttribute("role")'), 'combobox');
  assert.equal(await evaluate('document.querySelector(".model-list").getAttribute("role")'), 'listbox');
  assert.equal(await evaluate('document.querySelectorAll("[role=option]").length'), models.length + 1, 'headings are not options');
  assert.equal(await evaluate('document.querySelector(".model-pop [role=option][aria-selected=false]")?.getAttribute("aria-selected")'), 'false');
  let h = await hi();
  assert.deepEqual([h.id, h.index, h.visible, h.focus], ['anthropic/claude-sonnet', 2, true, true], 'current model highlighted, cursor in search');
  await key('ArrowUp'); await key('ArrowUp'); await key('ArrowUp');
  h = await hi(); assert.deepEqual([h.id, h.index, h.focus], ['claude-code/opus', 0, true], '↑ stops at the first option');
  const box = await evaluate(`(()=>{const r=document.querySelector('.model-list').getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  await mouse(box.x, box.y);
  const hovered = (await hi()).index;
  assert.ok(hovered > 0, 'a real mouse move highlights the option under the pointer');
  await key('ArrowUp');
  assert.equal((await hi()).index, hovered - 1);
  for (let i = 0; i < models.length + 3; i++) await key('ArrowDown');
  h = await hi();
  assert.deepEqual([h.text, h.index, h.visible], ["Pi's default model", models.length, true], '↓ walks the scrolled list to the last option, scrolled into view, and stops');
  assert.ok(await evaluate('document.querySelector(".model-list").scrollTop > 0'));
  for (let i = 0; i < 12; i++) await key('ArrowUp');
  h = await hi(); assert.deepEqual([h.index, h.visible], [models.length - 12, true]);
  if (process.env.SMOKE_SHOTS) {
    for (const theme of ['dark', 'light']) {
      await evaluate(`document.documentElement.classList.toggle('light', ${theme === 'light'})`); await pause(100);
      const clip = await evaluate(`(()=>{const r=document.querySelector('.model-pop').getBoundingClientRect();return {x:r.left-8,y:r.top-70,width:r.width+16,height:r.height+80,scale:1};})()`);
      const shot = await cdp('Page.captureScreenshot', { format: 'png', clip });
      writeFileSync(join(process.env.SMOKE_SHOTS, `model-picker-${theme}.png`), Buffer.from(shot.result.data, 'base64'));
    }
    await evaluate(`document.documentElement.classList.remove('light')`);
  }
  await type('model-1');
  h = await hi(); assert.deepEqual([h.id, h.index, h.visible], ['openai/model-10', 0, true], 'typing resets to the first shown option');
  await key('ArrowDown'); await key('Enter');
  assert.deepEqual(await evaluate('window.picked'), ['openai/model-11']);
  assert.equal(await evaluate('!!document.querySelector(".model-pop")'), false, 'Enter closes');
  assert.ok(await evaluate('document.activeElement.classList.contains("model-current")'), 'focus returns to the picker button');
  await open();
  h = await hi(); assert.equal(h.id, 'openai/model-11', 'reopening highlights the new current model');
  await type('acme/new');
  h = await hi(); assert.deepEqual([h.text, h.index], ['Use "acme/new"', 0]);
  await key('ArrowDown');
  h = await hi(); assert.equal(h.text, "Pi's default model");
  await key('ArrowUp'); await key('Enter');
  assert.deepEqual(await evaluate('window.picked'), ['openai/model-11', 'acme/new']);
  await open();
  assert.deepEqual(await evaluate(`[document.querySelector('.model-pop input').getAttribute('aria-activedescendant'),document.querySelectorAll('.model-opt.hi,[aria-selected=true]').length]`), [null, 0], 'C2: an unlisted current model highlights nothing on open');
  await key('Enter');
  assert.ok(await evaluate('!!document.querySelector(".model-pop")'), 'C2: Enter on open with nothing highlighted does nothing');
  assert.deepEqual(await evaluate('window.picked'), ['openai/model-11', 'acme/new']);
  await type('opsu');
  assert.deepEqual(await evaluate(`[document.querySelector('.model-pop input').getAttribute('aria-activedescendant'),document.querySelectorAll('.model-opt.hi,[aria-selected=true]').length]`), [null, 0], 'no match: nothing highlighted');
  await key('Enter');
  assert.ok(await evaluate('!!document.querySelector(".model-pop")'), 'Enter with nothing highlighted does nothing');
  assert.deepEqual(await evaluate('window.picked'), ['openai/model-11', 'acme/new']);
  await key('ArrowDown');
  h = await hi(); assert.equal(h.text, "Pi's default model");
  await key('Enter');
  assert.deepEqual(await evaluate('window.picked'), ['openai/model-11', 'acme/new', '']);
  await open();
  h = await hi(); assert.equal(h.text, "Pi's default model", 'Pi default as the current model is highlighted on open');
  await key('ArrowUp'); await key('Escape');
  assert.equal(await evaluate('!!document.querySelector(".model-pop")'), false, 'Escape closes');
  assert.deepEqual(await evaluate('window.picked'), ['openai/model-11', 'acme/new', ''], 'Escape picks nothing');
  console.log('PASS: real Chromium renderer; combobox/listbox markup, initial highlight, heading skip, no wrap, scroll into view, resting pointer vs keyboard scroll, mouse highlight, filter reset, Enter pick + focus, "Use" option, no-match no highlight (C1), unlisted current model no highlight (C2), Escape.');
} finally {
  ws?.close(); server.closeAllConnections(); server.close();
  await browser.close(); rmSync(root, { recursive: true, force: true });
}
