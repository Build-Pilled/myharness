const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain, Menu } = require('electron');
const { pressPane } = require(process.env.NEWSESSION_PRESS);
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'basic');
app.setPath('userData', process.env.NEWSESSION_PROFILE);
app.dock?.hide();
const pause = (n = 80) => new Promise((r) => setTimeout(r, n));

const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const VK = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, n: 78, p: 80, ',': 188, '1': 49, '2': 50, '3': 51, '4': 52 };
const CODE = { n: 'KeyN', p: 'KeyP', ',': 'Comma', '1': 'Digit1', '2': 'Digit2', '3': 'Digit3', '4': 'Digit4' };
const COMMANDS = { ArrowUp: 'moveUp', ArrowDown: 'moveDown', ArrowLeft: 'moveLeft', ArrowRight: 'moveRight', Enter: 'insertNewline', Escape: 'cancelOperation' };

app.whenReady().then(async () => {
  app.dock?.hide();
  const menuItems = [];
  const walk = (menu) => menu?.items.forEach((i) => { menuItems.push(`${i.label}${i.accelerator ? ` [${i.accelerator}]` : ''}`); if (i.submenu) walk(i.submenu); });
  walk(Menu.getApplicationMenu());
  assert.ok(menuItems.length > 0, 'the default menu exists');
  const claimsN = menuItems.filter((l) => /\[[^\]]*\+N\]/i.test(l) || /\bnew (window|tab)\b/i.test(l));
  assert.deepEqual(claimsN, [], 'no application menu item claims ⌘N: ' + menuItems.join(' | '));

  ipcMain.handle('myharness:pressPane', (e, x, y) => pressPane(e.sender, x, y, BrowserWindow.fromWebContents(e.sender).getContentBounds(), { x: -400, y: -400 }));
  const win = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { preload: process.env.NEWSESSION_PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  await wc.loadURL(process.env.NEWSESSION_URL + '#/bot/alpha/chat/u1');
  wc.debugger.attach('1.3');
  const cdp = (method, params = {}) => wc.debugger.sendCommand(method, params);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  const ev = (expression) => wc.executeJavaScript(expression, true);
  const press = async (key, mods = [], settle = 120, repeat = 0) => {
    const command = process.platform === 'darwin' ? COMMANDS[[...mods, key].join('+')] : undefined;
    const base = { key, code: CODE[key] ?? key, windowsVirtualKeyCode: VK[key], modifiers: mods.reduce((n, m) => n | MOD[process.platform === 'linux' && m === 'meta' ? 'ctrl' : m], 0), ...(command ? { commands: [command] } : {}) };
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    for (let i = 0; i < repeat; i++) { await pause(33); await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', autoRepeat: true, ...base }); }
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await pause(settle);
  };
  const mouse = async (x, y, press = true) => {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    if (press) for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await pause(200);
  };
  const centre = (selector) => ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+Math.min(r.width/2,40),y:r.y+r.height/2}})()`);
  const click = async (selector) => { const at = await centre(selector); assert.ok(at, `${selector} shows`); await mouse(at.x, at.y); };
  const clickPlus = async (row, button) => {
    const r = await centre(row); assert.ok(r, `${row} shows`);
    await mouse(r.x, r.y, false);
    await click(button);
  };
  const who = () => ev(`(()=>{const a=document.activeElement;return a===document.body?'BODY':a?.closest?.('.composer')?'composer':a?.dataset?.navId?a.dataset.navId:a?.getAttribute?.('aria-label')||a?.tagName})()`);
  const hash = () => ev('location.hash');
  const posts = () => ev(`fetch('/test/posts').then(r=>r.json())`);
  const reset = () => ev(`fetch('/test/reset',{method:'POST'})`);
  const until = async (expression, what) => { for (let i = 0; i < 200; i++) { if (await ev(`Boolean(${expression})`)) return; await pause(30); } throw new Error('timed out: ' + what + ` (${await hash()}, ${await who()})`); };
  const composerOn = async (target) => {
    const sid = target.split('/').pop();
    const ready = `location.hash===${JSON.stringify(target)}&&document.activeElement?.closest?.('.composer')&&document.querySelector('.chat .transcript')?.textContent.includes('Question 0 in ${sid}')`;
    await until(ready, `${target} open with the cursor in the message box`);
    await pause(250);
    await until(ready, `${target} still has the cursor in the message box`);
  };
  const open = async (target) => {
    if (await hash() === target) await click('.composer textarea'); else await ev(`location.hash=${JSON.stringify(target)}`);
    await composerOn(target);
  };
  const highlight = async (id) => {
    assert.equal(await ev(`(()=>{const e=document.querySelector('[data-nav-id="${id}"]');if(!e)return false;e.focus();return document.activeElement===e})()`), true, `${id} takes focus`);
    await pause(60);
  };
  const made = async (label) => {
    await until(`/^#\\/bot\\/\\w+\\/chat\\/n\\d+$/.test(location.hash)&&document.activeElement?.closest?.('.composer')`, `${label}: the new session opens with the cursor in its message box`);
    await pause(300);
    const sent = await posts();
    assert.equal(sent.length, 1, `${label}: one session made (${JSON.stringify(sent)})`);
    const route = (await hash()).replace(/n\d+$/, 'N');
    await until(`document.querySelector('.chat .transcript')?.textContent.includes('Question 0 in n')`, `${label}: the new session's conversation shows`);
    const out = { post: sent[0], route, focus: await who() };
    assert.equal(out.focus, 'composer', `${label}: the new message box has the cursor`);
    await reset();
    return out;
  };
  const nothing = async (label, mods = ['meta']) => {
    const before = { hash: await hash(), focus: await who() };
    await press('n', mods, 400);
    assert.deepEqual(await posts(), [], `${label}: no session made`);
    assert.deepEqual({ hash: await hash(), focus: await who() }, before, `${label}: nothing moved`);
  };
  const same = (got, want, label) => assert.deepEqual(got, want, label);
  const notes = [];
  await composerOn('#/bot/alpha/chat/u1');
  await reset();

  await press('3', ['meta']);
  assert.match(await who(), /^bot:/, '⌘3 lands on a bot row');
  await highlight('bot:alpha');
  await press('ArrowRight'); assert.equal(await who(), 'folder:alpha/Work', '→ on the open bot moves to its first child');
  await press('n', ['meta']);
  const viaFolderKey = await made('⌘N on the folder row Work (reached with ⌘3 and →)');
  same(viaFolderKey, { post: { bot: 'alpha', body: { folder: 'Work' } }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'folder row Work: a session in Work');
  await open('#/bot/alpha/chat/u1');
  await clickPlus('[data-nav-id="folder:alpha/Work"]', '[aria-label="New session in Work"]');
  same(viaFolderKey, await made('the folder + button'), 'folder row ⌘N is the folder + button');

  await open('#/bot/alpha/chat/u1');
  await highlight('bot:alpha'); await press('n', ['meta']);
  const viaBotKey = await made('⌘N on the bot row');
  same(viaBotKey, { post: { bot: 'alpha', body: {} }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'bot row: a session without folder');
  await open('#/bot/alpha/chat/u1');
  await clickPlus('[data-nav-id="bot:alpha"]', '[data-nav-id="bot:alpha"] .hover-actions [title="New session"]');
  same(viaBotKey, await made('the bot + button'), 'bot row ⌘N is the bot + button');

  await open('#/bot/alpha/chat/u1');
  await highlight('folder:alpha/Empty'); await press('n', ['meta']);
  same(await made('empty folder row'), { post: { bot: 'alpha', body: { folder: 'Empty' } }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'an empty folder: a session in it');
  await open('#/bot/alpha/chat/u1');
  await highlight('thread:alpha/w2'); await press('n', ['meta']);
  same(await made('session in a folder'), { post: { bot: 'alpha', body: { folder: 'Work' } }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'a session in Work: a session in Work');
  await open('#/bot/alpha/chat/u1');
  await highlight('thread:alpha/u1'); await press('n', ['ctrl']);
  same(await made('folderless session (Ctrl+N)'), { post: { bot: 'alpha', body: {} }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'an unfiled session: a session without folder');
  await open('#/bot/alpha/chat/u1');
  await highlight('bot:beta'); await press('n', ['meta']);
  same(await made('another bot row'), { post: { bot: 'beta', body: {} }, route: '#/bot/beta/chat/N', focus: 'composer' }, 'the bot row of another bot');
  await open('#/bot/alpha/chat/u1');
  await highlight('bot:gamma'); await press('n', ['meta']);
  same(await made('a bot with no sessions'), { post: { bot: 'gamma', body: {} }, route: '#/bot/gamma/chat/N', focus: 'composer' }, 'a bot with no sessions yet');
  await open('#/bot/alpha/chat/u1');
  await ev(`document.querySelector('[data-nav-id="bot:alpha"] [data-nav-toggle]').focus()`); await pause(60);
  await press('n', ['meta']);
  same(await made('the twisty inside a bot row'), { post: { bot: 'alpha', body: {} }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'a control inside a bot row counts as the row');

  await open('#/bot/alpha/chat/u1');
  await highlight('more:alpha'); await press('n', ['meta']);
  same(await made('"Show all" row'), { post: { bot: 'alpha', body: {} }, route: '#/bot/alpha/chat/N', focus: 'composer' }, '"Show all N sessions" sits among the unfiled sessions: a session without folder');

  await open('#/bot/alpha/chat/u1');
  await press('p', ['meta']); assert.equal(await who(), 'Search bots and threads');
  await nothing('⌘N in the search box');
  await cdp('Input.insertText', { text: 'Thread' });
  await until(`document.querySelector('[data-nav-id="thread:alpha/w1"]')`, 'search hits show');
  await highlight('thread:alpha/w1'); await press('n', ['meta']);
  same(await made('a search hit in a folder'), { post: { bot: 'alpha', body: { folder: 'Work' } }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'a search hit in Work');
  await ev(`document.querySelector('[aria-label="Search bots and threads"]')?.focus()`);
  await until(`document.querySelector('[data-nav-id="thread:alpha/u1"]')`, 'search hits still show');
  await highlight('thread:alpha/u1'); await press('n', ['meta']);
  same(await made('an unfiled search hit'), { post: { bot: 'alpha', body: {} }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'an unfiled search hit');
  await ev(`(()=>{const i=document.querySelector('[aria-label="Search bots and threads"]');i.focus();i.select()})()`);
  await cdp('Input.insertText', { text: '' }); await pause(200);
  await ev(`(()=>{const i=document.querySelector('[aria-label="Search bots and threads"]');const s=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;s.call(i,'');i.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  await pause(300);

  const conv = [['#/bot/alpha/chat/w1', 'alpha', { folder: 'Work' }], ['#/bot/alpha/chat/u1', 'alpha', {}], ['#/bot/beta/chat/b1', 'beta', {}]];
  for (const [target, b, body] of conv) {
    const sid = target.split('/').pop();
    await open(target);
    await press('3', ['meta']); await press('1', ['meta']);
    assert.equal(await who(), 'composer', `${sid}: ⌘1`);
    await press('n', ['meta']);
    same(await made(`${sid}: ⌘1 then ⌘N`), { post: { bot: b, body }, route: `#/bot/${b}/chat/N`, focus: 'composer' }, `${sid}: from the message box`);
    await open(target);
    await press('2', ['meta'], 250);
    assert.equal(await who(), 'BODY', `${sid}: ⌘2 leaves nothing focused`);
    await press('n', ['ctrl']);
    same(await made(`${sid}: ⌘2 then Ctrl+N`), { post: { bot: b, body }, route: `#/bot/${b}/chat/N`, focus: 'composer' }, `${sid}: from the conversation, ⌘2 state`);
    await open(target);
    const spot = await ev(`(()=>{const r=document.querySelector('.chat .transcript').getBoundingClientRect();return {x:r.x+6,y:r.y+r.height/2}})()`);
    await mouse(spot.x, spot.y);
    assert.equal(await who(), 'BODY', `${sid}: a click on the conversation leaves nothing focused`);
    await press('n', ['meta']);
    same(await made(`${sid}: a click on the conversation, then ⌘N`), { post: { bot: b, body }, route: `#/bot/${b}/chat/N`, focus: 'composer' }, `${sid}: from the conversation, click state`);
  }
  await open('#/bot/alpha/chat/w1');
  await cdp('Input.insertText', { text: 'a draft' }); await pause();
  await press('n', ['meta']);
  same(await made('with a draft in the message box'), { post: { bot: 'alpha', body: { folder: 'Work' } }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'a draft in the message box');
  await open('#/bot/alpha/chat/w1');
  await press('2', ['meta'], 250);
  await ev(`(()=>{const p=document.querySelector('.chat .transcript');const t=[...p.querySelectorAll('.msg .bubble p')].find(e=>e.firstChild);const g=document.createRange();g.setStart(t.firstChild,0);g.setEnd(t.firstChild,5);getSelection().removeAllRanges();getSelection().addRange(g)})()`);
  await press('n', ['meta']);
  same(await made('a range selected in the conversation'), { post: { bot: 'alpha', body: { folder: 'Work' } }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'a selected range keeps the conversation state');

  await open('#/bot/alpha/chat/u1');
  await highlight('folder:alpha/Work'); await press('n', ['meta'], 120, 8);
  same(await made('a held ⌘N on a folder row'), { post: { bot: 'alpha', body: { folder: 'Work' } }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'held ⌘N from a row: one session');
  await open('#/bot/alpha/chat/w1');
  await press('n', ['meta'], 120, 8);
  same(await made('a held ⌘N in the message box'), { post: { bot: 'alpha', body: { folder: 'Work' } }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'held ⌘N from the message box: one session');
  await open('#/bot/alpha/chat/w1');
  await press('2', ['meta'], 250); await press('n', ['meta'], 120, 8);
  same(await made('a held ⌘N in the conversation'), { post: { bot: 'alpha', body: { folder: 'Work' } }, route: '#/bot/alpha/chat/N', focus: 'composer' }, 'held ⌘N from the conversation: one session');

  await open('#/bot/alpha/chat/u1');
  await click('.main .header h1');
  assert.equal(await who(), 'BODY');
  await nothing('nothing focused, last click on the header');
  assert.equal(await ev(`(()=>{const e=document.querySelector('.sidebar .section-toggle');e?.focus();return document.activeElement===e})()`), true, 'a section heading takes focus');
  await nothing('a team heading (section toggle)');
  await highlight('bridge:alpha--beta'); await nothing('a bot thread (bridge) row');
  await click('.composer textarea'); await press('4', ['meta']);
  await until(`document.activeElement?.closest?.('.panel')`, '⌘4 puts the keys on the panel');
  await nothing('the bot panel (⌘4)');
  const panelSpot = await centre('.panel');
  await mouse(panelSpot.x, panelSpot.y + 150);
  await nothing('a click in the bot panel');
  await ev(`location.hash='#/bot/alpha/chat/u1'`); await until(`!document.querySelector('.panel')`, 'the panel closes');
  await click('.composer textarea'); await composerOn('#/bot/alpha/chat/u1');
  await press(',', ['meta']);
  await until(`document.querySelector('.modal-bg')`, 'Settings opens');
  await nothing('Settings');
  await press('Escape', [], 300);
  await ev(`location.hash='#/teams'`); await until(`document.querySelector('.footer')&&!document.querySelector('.chat .transcript')`, 'a tool page');
  await nothing('a tool page (Team map)');
  await highlight('bot:alpha'); await press('n', ['meta']);
  await until(`/^#\\/bot\\/alpha\\/chat\\/n\\d+$/.test(location.hash)`, 'a bot row still works from a tool page');
  assert.equal((await posts()).length, 1, 'a bot row on a tool page makes a session, like its + button');
  await reset();
  await open('#/bot/alpha/chat/u1');
  await click('.sidebar .top-bar [title="New"]');
  assert.equal(await ev(`!!document.querySelector('.menu')`), true, 'the New menu shows');
  await highlight('bot:alpha'); await nothing('a menu open on top');
  await click('.main .header h1');
  assert.equal(await ev(`!!document.querySelector('.menu')`), false, 'a click closes the menu');
  await open('#/bot/alpha/chat/u1');
  await nothing('⌘⇧N', ['meta', 'shift']);
  await nothing('⌥⌘N', ['meta', 'alt']);
  await nothing('plain N types', []);

  notes.push(`default app menu: ${menuItems.length} items, none on ⌘N or New Window/Tab`);
  console.log(`PASS: real app in Electron ${process.versions.electron} (Chromium ${process.versions.chrome}): main.tsx with Sidebar (tree, search), BotView with Chat (Transcript + Composer), the bot panel, Settings and the tool pages. `
    + `⌘N and Ctrl+N make a session as the + buttons do (same POST, same route, the new message box has the cursor) from a bot row, a folder row (also empty), a session in a folder, an unfiled session, a control inside a row, "Show all", search hits, the message box (⌘1, with a draft) and the conversation (⌘2, a click, a selected range) of a session in a folder and of one without, a held key making one session only; `
    + `nothing on a team heading, a bot thread row, the search box, nothing focused, the bot panel, Settings, a tool page, with a menu open, ⌘⇧N, ⌥⌘N. ${notes.join('; ')}.`);
  app.exit(0);
}).catch((e) => { process.stdout.write('FAIL: ' + String(e?.stack ?? e) + '\n'); app.exit(1); });
