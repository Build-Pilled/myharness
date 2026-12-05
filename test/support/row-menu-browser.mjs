import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { launchBrowser } from './headless-browser.mjs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-row-menu-browser-'));
await build({ stdin: { contents: `import {render} from 'preact'; import {useEffect} from 'preact/hooks';
 import {Sidebar} from './packages/app/src/sidebar.tsx'; import {useRoute} from './packages/app/src/route.ts'; import {api, useLive} from './packages/app/src/api.ts';
 import {onComposerFocus} from './packages/app/src/keyboard.ts';
 function Composer({bot,sid}){ useEffect(()=>onComposerFocus(bot,sid,()=>document.getElementById('composer').focus()),[bot,sid]); return <textarea id="composer" class="composer" />; }
 function Host(){ const route=useRoute(); const [world]=useLive(()=>api('GET','/bots'),[]);
  return <div class="app"><Sidebar world={world} route={route} onSettings={()=>{}} />{route.v==='bot'&&route.session&&<Composer key={route.bot+'/'+route.session} bot={route.bot} sid={route.session} />}</div>; }
 render(<Host />,document.getElementById('root'));`, resolveDir: repo, loader: 'tsx' }, outfile: root + '/sidebar-smoke.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' } });

const bot = (id, name) => ({ id, name, description: '', mark_seed: id, model: null, thinking: null, roster: [], leads: [], live: [], unread: 0, problems: [], state: { kind: 'idle' }, active: [], last: null });
const world = { bots: [bot('alpha', 'Alpha'), bot('beta', 'Beta'), bot('gamma', 'Gamma'), bot('delta', 'Delta')], teams: [{ id: 'core', name: 'Core', lead: 'alpha', members: ['beta'] }], problems: [] };
const session = (id, folder = null) => ({ id, title: 'Thread ' + id, folder, origin: 'person', created: '2026-10-05T00:00:00Z', last_turn: null, archived: false, unread: false, forked_from: null, routine: null });
const listings = {
  alpha: { index: { folders: ['Work', 'Empty'] }, sessions: [session('w1', 'Work'), session('w2', 'Work'), ...Array.from({ length: 8 }, (_, i) => session('a' + (i + 1)))] },
  beta: { index: { folders: [] }, sessions: [session('b1')] },
  gamma: { index: { folders: [] }, sessions: [] },
  delta: { index: { folders: [] }, sessions: [session('d1')] },
};
const withState = (id, kind, extra = {}) => ({ ...session(id), state: { kind }, ...extra });
listings.delta.sessions = [withState('d1', 'attention'), withState('d2', 'unread'), withState('d3', 'working'), withState('d4', 'idle'), withState('d5', 'attention', { archived: true }), withState('d6', 'unread', { refuseOnce: true })];
const hit = (bot, s) => ({ bot, session: s, title: 'Thread ' + s, at: '2026-10-05T00:00:00Z', snippet: '', titleTerms: 1, titleMatch: true });
const streams = new Set();
const patches = [];
const deletes = [];
const push = event => { for (const res of streams) res.write('data: ' + JSON.stringify(event) + '\n\n'); };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
  if (url.pathname === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(root + '/sidebar-smoke.js')); return; }
  if (url.pathname === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(repo + '/packages/app/src/styles.css')); return; }
  if (url.pathname === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); streams.add(res); return; }
  res.setHeader('content-type', 'application/json');
  if (req.method === 'PATCH') { let body = ''; req.on('data', d => { body += d; }); req.on('end', () => {
    patches.push([url.pathname, JSON.parse(body)]);
    const [, , bot, id] = url.pathname.split('/');
    const s = listings[bot]?.sessions.find(x => x.id === id);
    if (s?.refuseOnce) { delete s.refuseOnce; res.statusCode = 409; res.end(JSON.stringify({ error: 'the session is working' })); return; }
    if (s) Object.assign(s, JSON.parse(body));
    if (s && JSON.parse(body).idle) { s.state = { kind: 'idle' }; s.unread = false; }
    res.end('{}'); }); return; }
  if (req.method === 'DELETE') {
    deletes.push(url.pathname);
    const [, kind, bot, id] = url.pathname.split('/');
    if (kind === 'sessions') listings[bot].sessions = listings[bot].sessions.filter(x => x.id !== id);
    if (kind === 'bots') { const f = decodeURIComponent(url.pathname.split('/').pop()); listings[bot].index.folders = listings[bot].index.folders.filter(x => x !== f); listings[bot].sessions.forEach(x => { if (x.folder === f) x.folder = null; }); }
    res.end('{}'); push({ type: 'session_deleted', bot: url.pathname.split('/')[2] }); return;
  }
  const m = url.pathname.match(/^\/bots\/([^/]+)\/sessions$/);
  if (url.pathname === '/bots') res.end(JSON.stringify(world));
  else if (m) res.end(JSON.stringify(listings[m[1]]));
  else if (url.pathname === '/bridges') res.end(JSON.stringify([{ a: 'alpha', b: 'beta', last: null }, { a: 'gamma', b: 'delta', last: null }]));
  else if (url.pathname === '/threads/search') res.end(JSON.stringify({ threads: [hit('alpha', 'a1'), hit('beta', 'b1')], total: 30, offset: 0, unreadable: 0 }));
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
  const codes = { ' ': 32, ArrowDown: 40, ArrowUp: 38, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, Tab: 9, '/': 191, a: 65, '3': 51, p: 80 };
  const keyCode = k => (k === '/' ? 'Slash' : k === ' ' ? 'Space' : k.length === 1 ? (/\d/.test(k) ? 'Digit' + k : 'Key' + k.toUpperCase()) : k);
  const key = async (k, meta = false) => {
    if (process.env.TRACE) console.error('key', k, meta ? '+meta' : '');
    const base = { key: k, code: keyCode(k), windowsVirtualKeyCode: codes[k], modifiers: meta ? 4 : 0 };
    const text = !meta && (k === 'Enter' ? '\r' : k.length === 1 ? k : undefined);
    await cdp('Input.dispatchKeyEvent', { type: text ? 'keyDown' : 'rawKeyDown', ...base, ...(text ? { text } : {}) });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await pause(80);
  };
  const type = async text => { await cdp('Input.insertText', { text }); await pause(); };
  const focused = () => evaluate(`(()=>{const a=document.activeElement;if(a?.dataset?.navId)return a.dataset.navId;if(a?.getAttribute('aria-label')==='Search bots and threads')return 'search';if(a?.classList?.contains('menu'))return 'menu';if(a?.closest?.('.menu'))return 'item:'+a.textContent;return a?.id||a?.tagName;})()`);
  const hash = () => evaluate('location.hash');
  const until = async (expr, what) => { for (let i = 0; i < 100; i++) { if (await evaluate(expr)) return; await pause(); } throw new Error('timed out: ' + what); };

  const menuItems = () => evaluate(`[...document.querySelectorAll('.menu button')].map(b=>b.textContent)`);
  const menuOpen = () => evaluate(`!!document.querySelector('.menu')`);
  const centre = sel => evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();return {x:r.left+r.width/2,y:r.top+r.height/2};})()`);
  const mouse = async ({ x, y }, type = 'click') => {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    if (type === 'move') return;
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
    await pause(150);
  };
  const activeRows = () => evaluate(`[...document.querySelectorAll('.active')].map(e=>e.dataset.navId||e.className)`);
  const toItem = async text => { const items = await menuItems(); for (let i = items.indexOf(text) - (await focused() === 'item:' + items[0] ? 0 : -1); i > 0; i--) await key('ArrowDown'); };
  await until(`document.querySelectorAll('[data-nav=bot]').length===4`, 'the bots render');
  await evaluate(`window.confirm = () => true`);
  await evaluate(`window.addEventListener('click', e => { if (!e.target.closest('.menu')) window.__clickFocus = document.activeElement; }, true)`);
  const backAtClick = () => evaluate(`document.activeElement === window.__clickFocus`);

  await key('p', true); await key('ArrowDown'); assert.equal(await focused(), 'bot:alpha');

  await key('/'); await until(`!!document.querySelector('.menu')`, '"/" opens the bot menu');
  const botItems = await menuItems();
  assert.deepEqual(botItems, ['New session', 'Edit configuration', 'Routines', 'Skills & notes', 'Move to team…', 'Copy bot id']);
  assert.equal(await focused(), 'item:New session', 'the first item is highlighted');
  assert.equal(await evaluate(`getComputedStyle(document.activeElement).outlineStyle`), 'solid', 'the highlighted item shows the ring');
  assert.equal(await hash(), '', 'opening the menu opened nothing');
  await key('ArrowUp'); assert.equal(await focused(), 'item:New session', '↑ on the first item stays (no wrap)');
  await key('ArrowDown'); assert.equal(await focused(), 'item:Edit configuration');
  for (let i = 0; i < 9; i++) await key('ArrowDown');
  assert.equal(await focused(), 'item:Copy bot id', '↓ on the last item stays (no wrap)');
  await key('ArrowUp'); assert.equal(await focused(), 'item:Move to team…');
  await key('Escape');
  assert.equal(await menuOpen(), false, 'Escape closes the menu');
  assert.equal(await focused(), 'bot:alpha', 'and gives the highlight back to the row');
  assert.equal(await evaluate(`getComputedStyle(document.activeElement).outlineStyle`), 'solid', 'with its ring');
  assert.equal(await hash(), '');
  await mouse(await centre('[data-nav-id="bot:alpha"]'), 'move');
  await mouse(await centre('[data-nav-id="bot:alpha"] [data-nav-menu]'));
  assert.deepEqual(await menuItems(), botItems, 'the mouse opens the same items');
  assert.equal(await focused(), 'menu', 'a mouse-opened menu takes focus without a highlighted item');
  assert.equal(await evaluate(`getComputedStyle(document.activeElement).outlineStyle`), 'none', 'and shows no ring');
  await key('ArrowDown'); assert.equal(await focused(), 'item:New session', '↓ highlights the first item');
  await key('Escape'); assert.equal(await menuOpen(), false, 'Escape closes a mouse-opened menu too');
  assert.ok(await backAtClick(), 'focus ends where the click had left it: ' + await evaluate(`document.activeElement.outerHTML.slice(0,120)+' vs '+(window.__clickFocus?.outerHTML.slice(0,120))`));
  await key('3', true); assert.equal(await focused(), 'bot:alpha');

  await key('/'); await key('ArrowDown'); await key('Enter');
  assert.equal(await hash(), '#/bot/alpha/config', 'Enter ran "Edit configuration"');
  await until(`!document.querySelector('.menu')`, 'the menu closes');
  await until(`document.activeElement?.dataset?.navId==='bot:alpha'`, 'the highlight is back on the row');
  await key('/', true); assert.equal(await menuOpen(), false, '⌘/ does not open a row menu');
  await until(`!!document.querySelector('[role="dialog"][aria-label="Recent activity"]')`, '⌘/ opens Recent activity instead');
  await key('Escape');
  await until(`!document.querySelector('[role="dialog"][aria-label="Recent activity"]')`, 'Escape closes Recent activity');
  assert.equal(await focused(), 'bot:alpha', 'Recent activity returns focus to the row before tree navigation resumes');
  await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown'); await key('ArrowDown');
  assert.equal(await focused(), 'bridge:alpha--beta');
  await key('/'); assert.equal(await menuOpen(), false, '"/" on a bot thread row (no menu) does nothing');
  assert.equal(await focused(), 'bridge:alpha--beta');

  await evaluate(`document.querySelector('[data-nav-id="bot:alpha"]').focus()`); await key('ArrowRight');
  await until(`document.activeElement?.dataset?.navId==='folder:alpha/Work'`, 'alpha opens on its first folder');
  await key('/'); await until(`!!document.querySelector('.menu')`, '"/" opens the folder menu');
  assert.deepEqual(await menuItems(), ['Rename', 'Delete…']);
  assert.equal(await focused(), 'item:Rename');
  await key('ArrowDown'); assert.equal(await focused(), 'item:Delete…'); await key('ArrowDown'); assert.equal(await focused(), 'item:Delete…');
  await key('Escape'); assert.equal(await focused(), 'folder:alpha/Work', 'Escape: back on the folder');
  assert.equal(await evaluate(`document.querySelector('[data-nav-id="folder:alpha/Work"]').getAttribute('aria-expanded')`), 'true', 'the folder did not toggle');
  await key('/'); await key('Enter');
  await until(`!!document.querySelector('.modal-bg input')`, 'the Rename dialog opens');
  await pause(200);
  assert.equal(await evaluate(`document.activeElement?.tagName`), 'INPUT', 'focus is in the dialog');
  await key('Escape'); await until(`!document.querySelector('.modal-bg')`, 'the dialog closes');
  await until(`document.activeElement?.dataset?.navId==='folder:alpha/Work'`, 'the highlight returns to the folder');

  await key('ArrowRight'); assert.equal(await focused(), 'thread:alpha/w1');
  const activeBefore = await activeRows();
  await key('/'); await until(`!!document.querySelector('.menu')`, '"/" opens the session menu');
  const sessionItems = await menuItems();
  assert.deepEqual(sessionItems.slice(0, 2), ['Copy thread ID', 'Rename']);
  assert.ok(sessionItems.includes('Remove from folder') && sessionItems.includes('Archive') && sessionItems.includes('Delete…'));
  await key('ArrowDown'); await key('Escape');
  assert.equal(await focused(), 'thread:alpha/w1', 'Escape: back on the thread');
  assert.deepEqual(await activeRows(), activeBefore, 'the selection is as it was');
  assert.equal(await hash(), '#/bot/alpha/config', 'nothing opened');
  await key('/'); await key('Enter');
  await until(`!document.querySelector('.menu')`, 'the menu closes');
  await pause(200);
  assert.equal(await focused(), 'thread:alpha/w1', 'after an item that changes nothing the highlight is on the row');
  await key('/'); for (let i = 0; i < sessionItems.indexOf('Archive'); i++) await key('ArrowDown');
  assert.equal(await focused(), 'item:Archive'); await key('Enter');
  await until(`!document.querySelector('[data-nav-id="thread:alpha/w1"]')`, 'the archived row goes');
  await pause(200);
  assert.deepEqual(patches.at(-1), ['/sessions/alpha/w1', { archived: true }]);
  assert.equal(await focused(), 'folder:alpha/Work', 'the row is gone: the nearest row above');
  await key('ArrowDown'); assert.equal(await focused(), 'folder:alpha/Empty');
  await key('ArrowDown'); assert.equal(await focused(), 'more:alpha', 'the unfiled threads sit under Show all');
  await key('Enter'); for (let i = 0; i < 8; i++) await key('ArrowUp'); assert.equal(await focused(), 'thread:alpha/a1', 'Show all opened the list above its button');
  await key('ArrowDown'); await key('ArrowDown'); assert.equal(await focused(), 'thread:alpha/a3');
  await key('/'); const items3 = await menuItems(); for (let i = 0; i < items3.indexOf('Delete…'); i++) await key('ArrowDown');
  await key('Enter');
  await evaluate(`new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  assert.equal(await evaluate(`!!document.querySelector('[role="dialog"][aria-label="Delete session"]')`), true, 'Session Delete opens the named in-app confirmation');
  await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Delete').focus()`);
  await key('Enter');
  await until(`!document.querySelector('[data-nav-id="thread:alpha/a3"]')`, 'the deleted row goes');
  await pause(200);
  assert.deepEqual(deletes, ['/sessions/alpha/a3']);
  assert.equal(await focused(), 'thread:alpha/a2', 'Delete: the nearest row above');
  await key('ArrowDown'); assert.equal(await focused(), 'thread:alpha/a4');
  await key('/'); await key('Tab'); assert.equal(await menuOpen(), true, 'Tab leaves the menu open, as on main');
  await mouse({ x: 700, y: 600 }); assert.equal(await menuOpen(), false); await key('3', true); assert.equal(await focused(), 'thread:alpha/a4');
  await key('3', true); await key('ArrowUp'); await key('ArrowUp'); await key('ArrowUp');
  await evaluate(`document.querySelector('[data-nav-id="folder:alpha/Work"]').focus()`);
  await key('/'); await key('ArrowDown'); await key('Enter');
  await until(`!!document.querySelector('[role="dialog"][aria-label="Delete folder"]')`, 'the in-app folder confirmation opens');
  await evaluate(`[...document.querySelectorAll('[role="dialog"] button')].find(b => b.textContent.trim() === 'Delete').focus()`);
  await key('Enter');
  await until(`!document.querySelector('[data-nav-id="folder:alpha/Work"]')`, 'the deleted folder goes');
  await pause(200);
  assert.equal(await focused(), 'bot:alpha', 'the folder is gone: the highlight goes to the row above');

  await evaluate(`document.querySelector('[data-nav-id="bot:alpha"]').focus()`);
  await key('ArrowRight'); await pause(200);
  const firstThread = await evaluate(`document.querySelector('[data-nav="thread"]')?.dataset.navId`);
  await evaluate(`document.querySelector('[data-nav-id="${firstThread}"]').focus()`);
  await key('/'); await key(' ');
  await until(`!document.querySelector('.menu')`, 'Space runs the item and closes the menu');
  await pause(200);
  assert.equal(await focused(), firstThread, 'after Space the highlight is on the row, as after Enter');
  await evaluate(`document.querySelector('[data-nav-id="bot:delta"]').focus()`);
  const markPatches = () => patches.filter(([path]) => path.startsWith('/sessions/delta/')).map(([path]) => path.split('/').pop());
  const deltaMenu = async () => { await key('/'); await until(`!!document.querySelector('.menu')`, 'the delta menu opens'); return menuItems(); };
  const hashBefore = await hash();
  assert.deepEqual((await deltaMenu()).slice(0, 3), ['New session', 'Mark as read', 'Edit configuration'], 'Mark as read is second, directly under New session');
  await key('ArrowDown'); assert.equal(await focused(), 'item:Mark as read'); await key('Enter');
  await until(`!document.querySelector('.menu')`, 'Enter runs the item and closes the menu');
  await until(`document.activeElement?.dataset?.navId==='bot:delta'`, 'the highlight stays on the bot row');
  assert.deepEqual(markPatches().sort(), ['d1', 'd2', 'd6'], 'red and green get the mark; yellow, no dot and archived are left alone');
  assert.equal(await hash(), hashBefore, 'nothing opened');
  await until(`!!document.querySelector('[data-nav-id="bot:delta"] [data-nav-menu]')`, 'row rendered');
  assert.equal((await deltaMenu())[1], 'Mark as read', 'a refused session keeps its dot, so the item stays');
  await key('ArrowDown'); await key('Enter'); await until(`!document.querySelector('.menu')`, 'closed');
  assert.deepEqual(markPatches().sort(), ['d1', 'd2', 'd6', 'd6'], 'only the refused session is tried again');
  await pause(300);
  assert.deepEqual((await deltaMenu()).slice(0, 2), ['New session', 'Edit configuration'], 'nothing left to clear: no Mark as read');
  await key('Escape');
  await evaluate(`document.querySelector('[data-nav-id="bot:alpha"]').focus()`);
  await evaluate(`document.querySelector('[data-nav-id="bot:gamma"]').focus()`);
  await key('/'); for (let i = 0; i < 4; i++) await key('ArrowDown');
  assert.equal(await focused(), 'item:Move to team…'); await key('Enter');
  await until(`!!document.querySelector('.modal-bg')`, 'the Move to team dialog opens');
  await key('Escape'); await until(`!document.querySelector('.modal-bg')`, 'the dialog closes');
  await until(`document.activeElement?.dataset?.navId==='bot:gamma'`, 'the highlight is back on the bot row');
  await key('/'); await key('ArrowDown'); await key('ArrowDown'); await key('Enter');
  await until(`!document.querySelector('.menu')`, 'the menu closes');
  await pause(300);
  assert.equal(await focused(), 'bot:gamma');
  await mouse({ x: 700, y: 600 });
  await evaluate(`document.activeElement?.blur?.()`);
  push({ type: 'session_created', bot: 'alpha' }); await pause(300);
  assert.equal(await focused(), 'BODY', 'a refresh after a click elsewhere leaves focus alone');

  await key('p', true); await type('x'); await key('Backspace').catch(() => {});
  await evaluate(`(()=>{const i=document.querySelector('input[type=search]');i.value='';i.dispatchEvent(new Event('input',{bubbles:true}));i.focus();})()`);
  await key('/'); assert.equal(await menuOpen(), false, '"/" in the search box opens no menu');
  assert.equal(await evaluate(`document.querySelector('input[type=search]').value`), '/', 'and types the character');
  await evaluate(`(()=>{const i=document.querySelector('input[type=search]');i.value='';i.dispatchEvent(new Event('input',{bubbles:true}));})()`);
  await pause(200);
  await key('3', true);
  await key('ArrowRight').catch(() => {});
  await evaluate(`location.hash='#/bot/alpha/chat/a5'`);
  await until(`!!document.getElementById('composer')`, 'a composer shows');
  await evaluate(`document.getElementById('composer').focus()`);
  await key('/'); assert.equal(await menuOpen(), false, '"/" in the message box opens no menu');
  assert.equal(await evaluate(`document.getElementById('composer').value`), '/', 'and types the character');

  await evaluate(`document.getElementById('composer').blur()`);
  await mouse(await centre('button[title="New"]'));
  assert.equal(await menuOpen(), true, 'the + menu opens by mouse');
  assert.deepEqual((await menuItems()).slice(-3), ['New bot…', 'New team…', 'Connect two bots…']);
  await mouse(await evaluate(`(()=>{const b=[...document.querySelectorAll('.menu button')].find(b=>b.textContent==='New team…').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2};})()`));
  assert.equal(await hash(), '#/teams', 'a mouse click on an item runs it');
  assert.equal(await menuOpen(), false, 'and closes the menu');
  assert.equal(await focused(), 'BODY', 'a mouse click on an item leaves focus on nothing, as on main (the item takes it and goes)');
  await mouse(await centre('button[title="New"]'));
  await key('ArrowDown'); assert.match(await focused(), /^item:/); await key('Escape'); assert.equal(await menuOpen(), false);
  await mouse(await centre('button[title="New"]')); await mouse({ x: 600, y: 500 }); assert.equal(await menuOpen(), false, 'a click away still closes it');
  await evaluate(`location.hash=''`); await pause(150);
  await mouse(await centre('[data-nav-id="bot:beta"]'), 'move');
  await mouse(await centre('[data-nav-id="bot:beta"] [data-nav-menu]'));
  await mouse(await evaluate(`(()=>{const b=[...document.querySelectorAll('.menu button')].find(b=>b.textContent==='Copy bot id').getBoundingClientRect();return {x:b.left+b.width/2,y:b.top+b.height/2};})()`));
  await pause(200);
  assert.equal(await menuOpen(), false);
  assert.equal(await focused(), 'BODY', 'a mouse-run item leaves focus on nothing and never goes back to the row');
  console.log('PASS: real Chromium renderer; "/" opens the highlighted bot, folder and session row\'s menu (same items as the mouse), ring on the first item, ↑/↓ without wrap, Enter runs the item and returns the highlight to the row (dialogs keep it; a removed row hands it to the nearest above), Escape restores the row and selection, "/" ignored in inputs, with ⌘ and on rows without a menu; mouse-opened menus take the keys, and a mouse click on an item still leaves focus as before.');
} finally {
  ws?.close(); server.closeAllConnections(); server.close();
  await browser.close(); rmSync(root, { recursive: true, force: true });
}
