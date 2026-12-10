import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { launchBrowser } from './headless-browser.mjs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-team-order-browser-'));
await build({ stdin: { contents: `import {render} from 'preact';
 import {Sidebar} from './packages/app/src/sidebar.tsx'; import {TeamMap} from './packages/app/src/pages.tsx'; import {useRoute} from './packages/app/src/route.ts'; import {api, useLive} from './packages/app/src/api.ts';
 function Host(){ const route=useRoute(); const [world]=useLive(()=>api('GET','/bots'),[]);
  return <div class="app"><Sidebar world={world} route={route} onSettings={()=>{}} /><div class="main"><div class="header"><h1>Team map</h1></div><TeamMap world={world} team={route.v==='teams'?route.team:undefined} /></div></div>; }
 render(<Host />,document.getElementById('root'));`, resolveDir: repo, loader: 'tsx' }, outfile: root + '/team-order-smoke.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' } });

const bot = (id, name) => ({ id, name, description: '', mark_seed: id, model: null, thinking: null, roster: [], leads: [], live: [], unread: 0, problems: [], state: { kind: 'idle' }, active: [], last: null });
const world = {
  bots: [bot('alpha', 'Alpha'), bot('beta', 'Beta'), bot('gamma', 'Gamma'), bot('delta', 'Delta'), bot('eps', 'Eps'), bot('solo', 'Solo')],
  teams: [{ id: 'core', name: 'Core', lead: 'alpha', members: ['beta'] }, { id: 'ops', name: 'Ops', lead: 'gamma', members: ['delta'] }, { id: 'zed', name: 'Zed', members: ['eps'] }],
  problems: [],
};
const files = { core: 'name = "Core"\nlead = "alpha"\nmembers = ["beta"]\n', ops: 'name = "Ops"\nlead = "gamma"\nmembers = ["delta"]\n', zed: 'name = "Zed"\nmembers = ["eps"]\n' };
const puts = [];
const streams = new Set();
const push = event => { for (const res of streams) res.write('data: ' + JSON.stringify(event) + '\n\n'); };
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
  if (url.pathname === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(root + '/team-order-smoke.js')); return; }
  if (url.pathname === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(repo + '/packages/app/src/styles.css')); return; }
  if (url.pathname === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); streams.add(res); return; }
  const file = url.pathname.match(/^\/files\/teams\/([^/]+)\.toml$/);
  if (file && req.method === 'PUT') { let body = ''; req.on('data', d => { body += d; }); req.on('end', () => { puts.push([file[1], body]); files[file[1]] = body; res.setHeader('content-type', 'application/json'); res.end('{}'); }); return; }
  if (file) { res.setHeader('content-type', 'text/plain'); res.end(files[file[1]] ?? ''); return; }
  res.setHeader('content-type', 'application/json');
  if (url.pathname === '/bots') res.end(JSON.stringify(world));
  else if (/^\/bots\/[^/]+\/sessions$/.test(url.pathname)) res.end(JSON.stringify({ index: { folders: [] }, sessions: [] }));
  else if (url.pathname === '/bridges') res.end('[]');
  else res.end('{}');
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const profile = root + '/brave-smoke-profile-' + Date.now();
const browser = launchBrowser(profile, ['--window-size=1900,1300']);
const pause = (n = 60) => new Promise(r => setTimeout(r, n));
let ws;
try {
  const debugPort = await browser.debugPort(12000);
  const target = await (await fetch('http://127.0.0.1:' + debugPort + '/json/new?http://127.0.0.1:' + port + '/%23/teams', { method: 'PUT' })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl); await new Promise(r => ws.addEventListener('open', r, { once: true }));
  let seq = 0; const pending = new Map(); const events = new Set();
  ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id) { pending.get(m.id)?.(m); pending.delete(m.id); } else for (const f of events) f(m); });
  const cdp = (method, params = {}) => new Promise(r => { const id = ++seq; pending.set(id, r); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
  const until = async (expr, what) => { for (let i = 0; i < 100; i++) { if (await evaluate(expr)) return; await pause(); } throw new Error('timed out: ' + what + ' (' + JSON.stringify(await state()) + ')'); };

  const state = () => evaluate(`({
    columns: [...document.querySelectorAll('.board > .column > .column-head > span:first-child')].map(e => e.textContent),
    sections: [...document.querySelectorAll('.sidebar .scroll > .section .section-toggle')].map(e => e.textContent),
    stored: JSON.parse(localStorage.getItem('myharness-sidebar-order') ?? 'null'),
  })`);
  const column = name => `[...document.querySelectorAll('.board > .column')].find(c => c.querySelector('.column-head > span:first-child')?.textContent === ${JSON.stringify(name)})`;
  const head = (name, at = 0.5) => evaluate(`(() => { const r = ${column(name)}.querySelector('.column-head').getBoundingClientRect(); if (r.right > innerWidth || r.left < 0) throw new Error('column not in view'); return { x: r.left + r.width * ${at}, y: r.top + r.height / 2 }; })()`);
  const card = name => evaluate(`(() => { const c = [...document.querySelectorAll('.board .bot-card')].find(c => c.querySelector('.name')?.textContent === ${JSON.stringify(name)}); const r = c.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, bottom: r.top + r.height * 0.8 }; })()`);
  const grip = title => evaluate(`(() => { const s = [...document.querySelectorAll('.sidebar .scroll > .section')].find(s => s.querySelector('.section-toggle')?.textContent === ${JSON.stringify(title)}); s.querySelector('.grip').scrollIntoView({ block: 'center' }); const r = s.querySelector('.grip').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()`);
  const sectionTop = title => evaluate(`(() => { const s = [...document.querySelectorAll('.sidebar .scroll > .section')].find(s => s.querySelector('.section-toggle')?.textContent === ${JSON.stringify(title)}); const r = s.querySelector('.section-title').getBoundingClientRect(); if (r.bottom > innerHeight - 160 || r.top < 0) throw new Error('target not in view'); return { x: r.left + r.width / 3, y: r.top + r.height / 2 }; })()`);
  const columnClass = name => evaluate(`${column(name)}.className`);

  const startDrag = async (from, to) => {
    await cdp('Input.setInterceptDrags', { enabled: true });
    let data; const on = m => { if (m.method === 'Input.dragIntercepted') data = m.params.data; }; events.add(on);
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x, y: from.y });
    await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', x: from.x, y: from.y, button: 'left', clickCount: 1 });
    for (let i = 1; i <= 5; i++) await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x: from.x + (to.x - from.x) * i / 5, y: from.y + (to.y - from.y) * i / 5, button: 'left', buttons: 1 });
    for (let i = 0; i < 20 && !data; i++) await pause(50);
    events.delete(on);
    assert.ok(data, 'pressing and moving starts a drag');
    for (const type of ['dragEnter', 'dragOver']) await cdp('Input.dispatchDragEvent', { type, x: to.x, y: to.y, data });
    await pause(80);
    return { data, to };
  };
  const finishDrag = async ({ data, to }) => {
    await cdp('Input.dispatchDragEvent', { type: 'drop', x: to.x, y: to.y, data });
    await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', x: to.x, y: to.y, button: 'left', clickCount: 1 });
    await cdp('Input.setInterceptDrags', { enabled: false });
    await pause(150);
  };
  const drag = async (from, to) => finishDrag(await startDrag(from, to));

  await until(`document.querySelectorAll('.board > .column').length === 4`, 'the Team map renders');
  await until(`document.querySelectorAll('.sidebar .scroll > .section').length === 5`, 'the sidebar renders');
  await until(`localStorage.getItem('myharness-sidebar-order')`, 'the order is stored');
  assert.deepEqual(await state(), {
    columns: ['Core', 'Ops', 'Zed', 'Bots'],
    sections: ['Core', 'Ops', 'Zed', 'Bots', 'Bot threads'],
    stored: ['team:core', 'team:ops', 'team:zed', 'bots', 'threads'],
  });
  assert.deepEqual(await evaluate(`(() => { const c = ${column('Zed')}; return { names: [...c.querySelectorAll('.bot-card .name')].map(e => e.textContent), leads: c.querySelectorAll('.bot-card.lead').length, count: c.querySelector('.column-head .faint').textContent }; })()`), { names: ['Eps'], leads: 0, count: '1' }, 'the Team map renders a lead-less team with its member and no lead card');
  assert.deepEqual(await evaluate(`(() => { const s = [...document.querySelectorAll('.sidebar .scroll > .section')].find(s => s.querySelector('.section-toggle')?.textContent === 'Zed'); return { names: [...s.querySelectorAll('.bot-row .name')].map(e => e.textContent), leads: s.querySelectorAll('.lead-badge').length }; })()`), { names: ['Eps'], leads: 0 }, 'the sidebar renders a lead-less team with its member and no lead badge');

  const zedOverCore = await startDrag(await head('Zed'), await head('Core', 0.2));
  assert.match(await columnClass('Zed'), /\bdragging\b/, 'the dragged column dims');
  assert.match(await columnClass('Core'), /\bdrop-left\b/, 'insert marker: left of Core');
  assert.doesNotMatch(await columnClass('Core'), /\bdrop\b(?!-)/, 'not the member-drop highlight');
  if (process.env.SMOKE_SHOTS) { const shot = await cdp('Page.captureScreenshot', { format: 'png' }); writeFileSync(join(process.env.SMOKE_SHOTS, 'team-order-marker.png'), Buffer.from(shot.result.data, 'base64')); }
  await finishDrag(zedOverCore);
  assert.deepEqual(await state(), {
    columns: ['Zed', 'Core', 'Ops', 'Bots'],
    sections: ['Zed', 'Core', 'Ops', 'Bots', 'Bot threads'],
    stored: ['team:zed', 'team:core', 'team:ops', 'bots', 'threads'],
  }, 'the map and the sidebar move together');
  assert.doesNotMatch(await columnClass('Zed'), /\bdragging\b|drop-/, 'no marker left behind');

  const coreOverOps = await startDrag(await head('Core'), await head('Ops', 0.8));
  assert.match(await columnClass('Ops'), /\bdrop-right\b/, 'insert marker: right of Ops');
  await finishDrag(coreOverOps);
  assert.deepEqual((await state()).columns, ['Zed', 'Ops', 'Core', 'Bots']);
  assert.deepEqual((await state()).sections, ['Zed', 'Ops', 'Core', 'Bots', 'Bot threads']);

  const opsOverBots = await startDrag(await head('Ops'), await head('Bots', 0.8));
  assert.match(await columnClass('Bots'), /\bdrop-right\b/, 'insert marker: right of Bots');
  await finishDrag(opsOverBots);
  assert.deepEqual((await state()).columns, ['Zed', 'Core', 'Bots', 'Ops'], 'a team dropped on Bots goes beside it');
  assert.deepEqual((await state()).sections, ['Zed', 'Core', 'Bots', 'Ops', 'Bot threads']);
  const botsOverZed = await startDrag(await head('Bots'), await head('Zed', 0.2));
  assert.match(await columnClass('Bots'), /\bdragging\b/, 'the Bots column dims while dragged');
  assert.match(await columnClass('Zed'), /\bdrop-left\b/);
  await finishDrag(botsOverZed);
  assert.deepEqual(await state(), {
    columns: ['Bots', 'Zed', 'Core', 'Ops'],
    sections: ['Bots', 'Zed', 'Core', 'Ops', 'Bot threads'],
    stored: ['bots', 'team:zed', 'team:core', 'team:ops', 'threads'],
  }, 'Bots first on the map, first in the sidebar');
  await drag(await head('Bots'), await head('Ops', 0.8));
  assert.deepEqual((await state()).columns, ['Zed', 'Core', 'Ops', 'Bots']);
  const alpha = await card('Alpha');
  await drag(await head('Zed'), { x: alpha.x + 60, y: alpha.y });
  assert.deepEqual((await state()).columns, ['Core', 'Zed', 'Ops', 'Bots'], 'dropped over a card: the card\'s column takes it');
  assert.deepEqual(puts, [], 'column drags write no team file');

  const delta = await card('Delta');
  await drag(await card('Beta'), { x: delta.x, y: delta.bottom });
  for (let i = 0; i < 40 && puts.length < 2; i++) await pause(50);
  assert.deepEqual(puts.map(([f]) => f), ['core', 'ops'], 'out of Core, into Ops');
  assert.match(puts[0][1], /members = \[\]/);
  assert.match(puts[1][1], /members = \[\s*"delta",\s*"beta"\s*\]/);
  assert.deepEqual(JSON.parse(await evaluate(`localStorage.getItem('myharness-bot-order')`)).filter(b => ['delta', 'beta'].includes(b)), ['delta', 'beta'], 'placed after Delta, as before');
  assert.deepEqual((await state()).columns, ['Core', 'Zed', 'Ops', 'Bots'], 'a member drag moves no column');
  assert.ok(!(await evaluate(`document.querySelector('.board > .column.drop, .board > .column.drop-left, .board > .column.drop-right')`)), 'and leaves no highlight');
  world.teams = [{ id: 'core', name: 'Core', lead: 'alpha', members: [] }, { id: 'ops', name: 'Ops', lead: 'gamma', members: ['delta', 'beta'] }, world.teams[2]];
  push({ type: 'files_changed' });
  await until(`${column('Ops')}.querySelectorAll('.bot-card').length === 3`, 'Beta shows in Ops');
  puts.length = 0;
  await drag(await card('Beta'), await head('Zed', 0.5));
  for (let i = 0; i < 40 && puts.length < 2; i++) await pause(50);
  assert.deepEqual(puts.map(([f]) => f), ['ops', 'zed'], 'a member over a header is still a member drop');
  assert.deepEqual((await state()).columns, ['Core', 'Zed', 'Ops', 'Bots']);
  world.teams = [world.teams[0], { id: 'ops', name: 'Ops', lead: 'gamma', members: ['delta'] }, { id: 'zed', name: 'Zed', members: ['eps', 'beta'] }];
  push({ type: 'files_changed' });
  await until(`${column('Zed')}.querySelectorAll('.bot-card').length === 2`, 'Beta shows in Zed');
  puts.length = 0;
  await drag(await card('Beta'), await head('Bots', 0.5));
  for (let i = 0; i < 40 && !puts.length; i++) await pause(50);
  assert.deepEqual(puts.map(([f]) => f), ['zed'], 'a member over the Bots header leaves its team');
  assert.deepEqual((await state()).columns, ['Core', 'Zed', 'Ops', 'Bots']);

  const zedHead = await head('Zed');
  await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', ...zedHead });
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', ...zedHead, button: 'left', clickCount: 1 });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', ...zedHead, button: 'left', clickCount: 1 });
  await until(`location.hash === '#/teams/zed'`, 'a click on the header opens the team');
  await evaluate(`location.hash = '#/teams'`);
  await pause(150);

  await drag(await grip('Core'), await sectionTop('Ops'));
  assert.deepEqual(await state(), {
    columns: ['Zed', 'Core', 'Ops', 'Bots'],
    sections: ['Zed', 'Core', 'Ops', 'Bots', 'Bot threads'],
    stored: ['team:zed', 'team:core', 'team:ops', 'bots', 'threads'],
  }, 'a sidebar drag reorders the columns');
  await drag(await grip('Bots'), await sectionTop('Zed'));
  assert.deepEqual((await state()).columns, ['Bots', 'Zed', 'Core', 'Ops'], 'Bots moved in the sidebar moves its column');
  await drag(await grip('Bot threads'), await sectionTop('Zed'));
  assert.deepEqual(await state(), {
    columns: ['Bots', 'Zed', 'Core', 'Ops'],
    sections: ['Bots', 'Bot threads', 'Zed', 'Core', 'Ops'],
    stored: ['bots', 'threads', 'team:zed', 'team:core', 'team:ops'],
  });

  world.teams = [{ id: 'aaa', name: 'Aaa', lead: 'solo', members: [] }, ...world.teams];
  push({ type: 'files_changed' });
  await until(`document.querySelectorAll('.board > .column').length === 5`, 'the new team renders');
  assert.deepEqual(await state(), {
    columns: ['Bots', 'Zed', 'Core', 'Ops', 'Aaa'],
    sections: ['Bots', 'Bot threads', 'Zed', 'Core', 'Ops', 'Aaa'],
    stored: ['bots', 'threads', 'team:zed', 'team:core', 'team:ops', 'team:aaa'],
  }, 'right-most column, bottom-most section');

  const ops = world.teams.find(t => t.id === 'ops');
  world.teams = world.teams.filter(t => t !== ops);
  push({ type: 'files_changed' });
  await until(`document.querySelectorAll('.board > .column').length === 4`, 'Ops goes');
  assert.deepEqual((await state()).columns, ['Bots', 'Zed', 'Core', 'Aaa']);
  assert.deepEqual((await state()).sections, ['Bots', 'Bot threads', 'Zed', 'Core', 'Aaa']);
  world.teams = [...world.teams, ops];
  push({ type: 'files_changed' });
  await until(`document.querySelectorAll('.board > .column').length === 5`, 'Ops returns');
  assert.deepEqual((await state()).columns, ['Bots', 'Zed', 'Core', 'Ops', 'Aaa'], 'in its old place');

  await cdp('Page.reload');
  await pause(300);
  await until(`document.querySelectorAll('.board > .column').length === 5 && document.querySelectorAll('.sidebar .scroll > .section').length === 6`, 'the reloaded app renders');
  assert.deepEqual(await state(), {
    columns: ['Bots', 'Zed', 'Core', 'Ops', 'Aaa'],
    sections: ['Bots', 'Bot threads', 'Zed', 'Core', 'Ops', 'Aaa'],
    stored: ['bots', 'threads', 'team:zed', 'team:core', 'team:ops', 'team:aaa'],
  }, 'the order survives a restart');

  await evaluate(`window.__setItem = Storage.prototype.setItem; Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); }`);
  await drag(await head('Aaa'), await head('Core', 0.2));
  assert.deepEqual((await state()).columns, ['Bots', 'Zed', 'Aaa', 'Core', 'Ops'], 'the map moves without storage');
  assert.deepEqual((await state()).sections, ['Bots', 'Bot threads', 'Zed', 'Aaa', 'Core', 'Ops'], 'and so does the sidebar');
  assert.deepEqual((await state()).stored, ['bots', 'threads', 'team:zed', 'team:core', 'team:ops', 'team:aaa'], 'nothing was stored');
  await evaluate(`Storage.prototype.setItem = window.__setItem`);
  console.log('PASS: real Chromium renderer; a lead-less team and its members render in the map and sidebar; column drag by header for teams and Bots (left/right insert marker, Bots a target and movable, drop over a card), map and sidebar in one order, sidebar section drags move the columns (Bot threads moves none), member drag edits team files and moves no column (also over a team or the Bots header), header click opens the team, new team appended last, a team gone and back keeps its place, order kept across a reload, a failed storage write still reorders both views.');
} finally {
  ws?.close(); server.closeAllConnections(); server.close();
  await browser.close(); rmSync(root, { recursive: true, force: true });
}
