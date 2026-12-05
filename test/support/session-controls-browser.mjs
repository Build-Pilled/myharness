import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './headless-browser.mjs';

const mode = process.argv[2]; assert.ok(['finder', 'delete'].includes(mode));
const root = mkdtempSync(join(tmpdir(), 'myharness-session-controls-'));
const repo = fileURLToPath(new URL('../../', import.meta.url));
const ids = ['1', '2', '3', '4'].map((c) => `${c.repeat(8)}-${c.repeat(4)}-4${c.repeat(3)}-8${c.repeat(3)}-${c.repeat(12)}`);
const listing = { index: { folders: [] }, sessions: ids.map((id, i) => ({ id, title: i === 3 ? 'Unstarted direction' : 'Same title', folder: null, origin: i === 1 ? 'bot' : i === 3 ? 'fork' : 'person', created: '2026-01-01T00:00:00Z', last_turn: null, archived: i === 2, unread: false, state: { kind: 'idle' }, file: i === 3 ? null : 'recorded.jsonl', engine: 'claude-code', forked_from: i === 3 ? { session: ids[0], entry: 'cut' } : null })) };
const before = structuredClone(listing), mutations = [], streams = new Set();
await build({ stdin: { contents: `import {render} from 'preact';import {SessionFinder,SessionTree} from './packages/app/src/sessions.tsx';render(${mode === 'finder' ? '<SessionFinder' : '<SessionTree filter=""'} bot="one" current="${ids[0]}"/>,document.getElementById('root'));`, resolveDir: repo, loader: 'tsx' }, outfile: join(root, 'app.js'), bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' } });
let release;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://local').pathname;
  if (path === '/') { res.setHeader('content-type', 'text/html'); res.end('<div id="root"></div><script type="module" src="/app.js"></script>'); return; }
  if (path === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(join(root, 'app.js'))); return; }
  if (path === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); streams.add(res); res.on('close', () => streams.delete(res)); return; }
  if (path === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  res.setHeader('content-type', 'application/json');
  if (req.method === 'GET' && path === '/bots/one/sessions') { res.end(JSON.stringify(listing)); return; }
  mutations.push(`${req.method} ${path}`);
  if (req.method === 'DELETE' && path === `/sessions/one/${ids[0]}`) {
    release = (status) => { if (status === 200) listing.sessions = listing.sessions.filter((s) => s.id !== ids[0]); res.statusCode = status; res.end(JSON.stringify(status === 200 ? { ok: true } : { error: 'session deletion unavailable' })); release = undefined; };
    return;
  }
  res.statusCode = 404; res.end(JSON.stringify({ error: 'unexpected mutation' }));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const browser = launchBrowser(join(root, 'browser'), ['--window-size=1000,900']);
let ws;
try {
  const port = await browser.debugPort();
  const target = await (await fetch(`http://127.0.0.1:${port}/json/new?http://127.0.0.1:${server.address().port}`, { method: 'PUT' })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise((r) => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pending = new Map();
  ws.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } });
  const cdp = (method, params = {}) => new Promise((r) => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => { const r = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (r.error || r.result.exceptionDetails) throw new Error(JSON.stringify(r.error ?? r.result.exceptionDetails)); return r.result.result.value; };
  const until = async (expression) => { for (let i = 0; i < 200; i++) { if (await evaluate(expression)) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`timed out: ${expression}`); };
  const frame = () => evaluate('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');
  const nodes = async () => (await cdp('Accessibility.getFullAXTree')).result.nodes.filter((n) => !n.ignored);
  const has = async (role, name) => (await nodes()).some((n) => n.role?.value === role && n.name?.value === name);
  const menuItem = (name) => `[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
  const row = (id) => `[...document.querySelectorAll('[role=treeitem]')].find(n => n.getAttribute('aria-label') === ${JSON.stringify(`Session one/${id}`)})`;
  const button = (name) => `[...document.querySelectorAll('[role=dialog][aria-label="Delete session"] button')].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
  const escape = async () => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); };
  if (mode === 'finder') {
    await until(`document.querySelector('.finder')?.textContent.includes('3')`);
    assert.equal(await has('button', 'All sessions'), true, 'All sessions accessible name must exclude the separate count');
    assert.equal(await evaluate(`document.querySelector('button[aria-label="All sessions"]').nextElementSibling.textContent`), '3', 'count is beside, not inside the trigger');
    assert.equal(await evaluate(`document.querySelector('button[aria-label="All sessions"]').getAttribute('aria-expanded')`), 'false');
    await evaluate(`document.querySelector('button[aria-label="All sessions"]').click()`); await frame();
    for (const [role, name] of [['dialog', 'All sessions'], ['searchbox', 'Search sessions'], ['combobox', 'Origin'], ['checkbox', 'Include archived'], ['button', 'Close'], ['button', `Open one/${ids[0]}`], ['treeitem', `Session one/${ids[0]}`]]) assert.equal(await has(role, name), true, `${role} ${name} is exposed`);
    assert.equal(await has('treeitem', `Session one/${ids[2]}`), false, 'archives initially absent');
    await evaluate(`document.querySelector('[aria-label="Origin"]').value='bot';document.querySelector('[aria-label="Origin"]').dispatchEvent(new Event('change',{bubbles:true}))`); await frame();
    assert.equal(await has('treeitem', `Session one/${ids[1]}`), true); assert.equal(await has('treeitem', `Session one/${ids[0]}`), false);
    await evaluate(`document.querySelector('[aria-label="Origin"]').value='all';document.querySelector('[aria-label="Origin"]').dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('input[type=checkbox]').click()`); await frame();
    assert.equal(await has('treeitem', `Session one/${ids[2]}`), true);
    await evaluate(`${row(ids[2])}.querySelector('[aria-label="Session actions"]').click()`); await frame();
    assert.equal(await has('menu', 'Session actions'), true); assert.equal(await has('menuitem', 'Unarchive'), true); assert.equal(await has('menuitem', 'Archive'), false);
    await escape(); await evaluate(`document.querySelector('[aria-label="Close"]').click()`); await frame();
    assert.equal(await has('dialog', 'All sessions'), false);
    await evaluate(`document.querySelector('[aria-label="All sessions"]').click()`); await frame();
    await evaluate(`document.querySelector('[aria-label="Open one/${ids[2]}"]').click()`); await frame();
    assert.equal(await evaluate('location.hash'), `#/bot/one/chat/${ids[2]}`, 'duplicate titles still open the exact UUID');
    assert.equal(await has('dialog', 'All sessions'), false);
    await evaluate(`document.querySelector('[aria-label="All sessions"]').click()`); await frame();
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: 950, y: 850, button: 'left', clickCount: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 950, y: 850, button: 'left', clickCount: 1 }); await frame();
    assert.equal(await has('dialog', 'All sessions'), false, 'outside dismisses');
    assert.deepEqual(mutations, []); assert.deepEqual(listing, before);
  } else {
    await until(`!!${row(ids[0])}`); await evaluate(`globalThis.nativePrompts=0;window.confirm=()=>{globalThis.nativePrompts++;return false}`);
    const open = async () => { await evaluate(`${row(ids[0])}.querySelector('[aria-label="Session actions"]').click()`); await until(`!!${menuItem('Delete…')}`); await evaluate(`${menuItem('Delete…')}.click()`); await frame(); assert.equal(await has('dialog', 'Delete session'), true, 'Delete… must open the named in-app Delete session dialog'); };
    await open();
    const text = await evaluate(`document.querySelector('[role=dialog][aria-label="Delete session"]').textContent`);
    assert.match(text, /transcript.*not.*instruction history/is); assert.match(text, /cannot be recovered/i);
    assert.ok(text.includes('Unstarted direction') && text.includes(ids[3]), 'warning names the dependent unstarted branch'); assert.match(text, /lose.*history/is);
    await evaluate(`${button('Cancel')}.click()`); await frame(); assert.deepEqual(mutations, []); assert.deepEqual(listing, before);
    await open(); await evaluate(`${button('Delete')}.click();${button('Delete')}.click()`); await until(`${button('Delete')}.disabled && ${button('Cancel')}.disabled`);
    for (let i = 0; i < 100 && !release; i++) await new Promise((r) => setTimeout(r, 10)); assert.equal(mutations.length, 1);
    await escape(); await frame(); assert.equal(await has('dialog', 'Delete session'), true, 'pending Escape preserves consent');
    release(500); await until(`!!document.querySelector('[role=dialog] [role=alert]')`); assert.match(await evaluate(`document.querySelector('[role=dialog] [role=alert]').textContent`), /session deletion unavailable/);
    await until(`!${button('Delete')}.disabled`); await evaluate(`${button('Delete')}.click()`);
    for (let i = 0; i < 100 && !release; i++) await new Promise((r) => setTimeout(r, 10)); release(200); await until(`!document.querySelector('[role=dialog]')`);
    assert.deepEqual(mutations, [`DELETE /sessions/one/${ids[0]}`, `DELETE /sessions/one/${ids[0]}`]);
    assert.deepEqual(listing.sessions, before.sessions.slice(1));
    assert.equal(await evaluate('location.hash'), '#/bot/one/chat'); assert.equal(await evaluate('globalThis.nativePrompts'), 0);
  }
  console.log(`PASS: ${mode} controls, exact identity and consent`);
} finally { release?.(500); ws?.close(); await browser.close(); for (const stream of streams) stream.end(); await new Promise((r) => server.close(r)); rmSync(root, { recursive: true, force: true }); }
