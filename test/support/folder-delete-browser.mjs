import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './headless-browser.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-folder-delete-'));
await build({ stdin: { contents: `import {render} from 'preact'; import {SessionTree} from './packages/app/src/sessions.tsx'; render(<SessionTree bot="one" current="a" filter=""/>, document.getElementById('root'));`, resolveDir: repo, loader: 'tsx' }, outfile: join(root, 'app.js'), bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' } });
const listing = { index: { folders: ['Work items'] }, sessions: ['a', 'b'].map((id) => ({ id, title: `Conversation ${id}`, folder: 'Work items', origin: 'person', created: new Date().toISOString(), last_turn: null, archived: false, unread: false, state: { kind: 'idle' } })) };
const requests = [], streams = new Set();
let release;
const server = createServer((req, res) => {
  const path = new URL(req.url, 'http://local').pathname;
  if (path === '/') { res.setHeader('content-type', 'text/html'); res.end('<div id="root"></div><script type="module" src="/app.js"></script>'); return; }
  if (path === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(join(root, 'app.js'))); return; }
  if (path === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); streams.add(res); res.on('close', () => streams.delete(res)); return; }
  res.setHeader('content-type', 'application/json');
  if (req.method === 'GET' && path === '/bots/one/sessions') { res.end(JSON.stringify(listing)); return; }
  if (req.method === 'GET' && path === '/favicon.ico') { res.statusCode = 204; res.end(); return; }
  requests.push(`${req.method} ${path}`);
  if (req.method === 'DELETE' && path === '/bots/one/folders/Work%20items') {
    release = (status) => {
      if (status === 200) { listing.index.folders = []; for (const session of listing.sessions) session.folder = null; }
      res.statusCode = status; res.end(JSON.stringify(status === 200 ? { ok: true } : { error: 'folder deletion unavailable' })); release = undefined;
    };
    return;
  }
  res.statusCode = 404; res.end(JSON.stringify({ error: 'unexpected endpoint' }));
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
  const evaluate = async (expression) => {
    const m = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (m.error || m.result.exceptionDetails) throw new Error(JSON.stringify(m.error ?? m.result.exceptionDetails));
    return m.result.result.value;
  };
  const until = async (expression) => { for (let i = 0; i < 200; i++) { if (await evaluate(expression)) return; await new Promise((r) => setTimeout(r, 25)); } throw new Error(`timed out: ${expression}`); };
  const menuItem = (name) => `[...document.querySelectorAll('[role=menuitem]')].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
  const button = (name) => `[...document.querySelectorAll('[role=dialog] button')].find(b => b.textContent.trim() === ${JSON.stringify(name)})`;
  const escape = async () => { for (const type of ['keyDown', 'keyUp']) await cdp('Input.dispatchKeyEvent', { type, key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 }); };
  const open = async () => {
    await evaluate(`document.querySelector('[aria-label="Folder actions"]').click()`); await until(`!!${menuItem('Rename')}`);
    assert.equal(await evaluate(`!!document.querySelector('[role=menu][aria-label="Folder actions"]')`), true, 'Folder actions menu is named');
    assert.equal(await evaluate(`!!${menuItem('Delete…')}`), true, 'Folder actions must name the confirmation-opening item Delete…');
    await evaluate(`${menuItem('Delete…')}.click()`); await until(`!!document.querySelector('[role=dialog][aria-label="Delete folder"]')`);
  };
  await until(`!!document.querySelector('[aria-label="Folder actions"]')`);
  await evaluate(`globalThis.nativePrompts = 0; window.confirm = () => { globalThis.nativePrompts++; return false; }`);
  await open();
  const warning = await evaluate(`document.querySelector('[role=dialog]').textContent`);
  assert.match(warning, /sessions.*unfiled/is); assert.match(warning, /not deleted/i);
  assert.equal(await evaluate(`!!${button('Delete')} && !!${button('Cancel')}`), true);
  await evaluate(`${button('Cancel')}.click()`); await until(`!document.querySelector('[role=dialog]')`);
  assert.deepEqual(requests, [], 'Cancel sends no mutation');
  await open(); await evaluate(`${button('Delete')}.click(); ${button('Delete')}.click()`);
  await until(`${button('Delete')}.disabled && ${button('Cancel')}.disabled`);
  for (let i = 0; i < 100 && !release; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(requests.length, 1, 'double click sends only one folder deletion');
  await escape(); await evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  assert.equal(await evaluate(`!!document.querySelector('[role=dialog]')`), true, 'pending Escape must keep confirmation open');
  release(500); await until(`!!document.querySelector('[role=dialog] [role=alert]')`);
  assert.match(await evaluate(`document.querySelector('[role=dialog] [role=alert]').textContent`), /folder deletion unavailable/);
  assert.equal(listing.index.folders.length, 1, 'failed deletion retains the folder');
  await until(`!${button('Delete')}.disabled`); await escape(); await until(`!document.querySelector('[role=dialog]')`);
  await open(); await evaluate(`${button('Delete')}.click()`);
  for (let i = 0; i < 100 && !release; i++) await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(requests, ['DELETE /bots/one/folders/Work%20items', 'DELETE /bots/one/folders/Work%20items']);
  release(200); await until(`!document.querySelector('[role=dialog]') && !document.querySelector('[aria-label="Folder one/Work items"]')`);
  assert.deepEqual(listing.sessions.map((s) => s.id), ['a', 'b']);
  assert.equal(await evaluate('globalThis.nativePrompts'), 0, 'no native confirmation is used');
  console.log('PASS: named folder confirmation warns, cancels, guards pending deletion and shows failure/retry without native prompts');
} finally {
  release?.(500); ws?.close(); await browser.close(); for (const stream of streams) stream.end(); await new Promise((r) => server.close(r)); rmSync(root, { recursive: true, force: true });
}
