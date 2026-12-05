const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain } = require('electron');
const { pressPane } = require(process.env.TOOLS_PRESS);
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'basic');
app.setPath('userData', process.env.TOOLS_PROFILE);
app.dock?.hide();
const pause = (n = 80) => new Promise((r) => setTimeout(r, n));

const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const VK = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, '.': 190, '>': 190, '≥': 190, p: 80, '3': 51 };
const CODE = { '.': 'Period', '>': 'Period', '≥': 'Period', p: 'KeyP', '3': 'Digit3' };
const COMMANDS = { ArrowUp: 'moveUp', ArrowDown: 'moveDown', ArrowLeft: 'moveLeft', ArrowRight: 'moveRight', Enter: 'insertNewline', Escape: 'cancelOperation', 'meta+.': 'cancelOperation' };
const TOOLS = [['Team map', '#/teams'], ['Tasks', '#/tasks'], ['Routines', '#/routines'], ['Skills & MCP', '#/library'], ['Changes', '#/changes']];

app.whenReady().then(async () => {
  app.dock?.hide();
  ipcMain.handle('myharness:pressPane', (e, x, y) => pressPane(e.sender, x, y, BrowserWindow.fromWebContents(e.sender).getContentBounds(), { x: -400, y: -400 }));
  const win = new BrowserWindow({ show: process.platform === 'linux', width: 1200, height: 900, webPreferences: { preload: process.env.TOOLS_PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  await wc.loadURL(process.env.TOOLS_URL + '#/bot/alpha/chat/s1');
  wc.debugger.attach('1.3');
  const cdp = (method, params = {}) => wc.debugger.sendCommand(method, params);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  const ev = (expression) => wc.executeJavaScript(expression, true);
  const press = async (key, mods = [], settle = 120) => {
    const command = process.platform === 'darwin' ? COMMANDS[[...mods, key].join('+')] : undefined;
    const base = { key, code: CODE[key] ?? key, windowsVirtualKeyCode: VK[key], modifiers: mods.reduce((n, m) => n | MOD[process.platform === 'linux' && m === 'meta' ? 'ctrl' : m], 0), ...(command ? { commands: [command] } : {}) };
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await pause(settle);
  };
  const clickAt = async (x, y) => {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await pause(200);
  };
  const click = async (selector) => {
    const at = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+Math.min(r.width/2,40),y:r.y+r.height/2}})()`);
    assert.ok(at, `${selector} shows`);
    await clickAt(at.x, at.y);
  };
  const clickTool = (label) => click(`.footer [data-tool]:nth-of-type(${TOOLS.findIndex(([l]) => l === label) + 1})`);
  const state = () => ev(`(()=>{const a=document.activeElement;
    const who=a===document.body?'BODY':a?.closest?.('.composer')?'composer':a?.dataset?.tool!==undefined?'tool:'+a.textContent:a?.dataset?.routineTab?'routine:'+a.textContent:a?.dataset?.navId?a.dataset.navId:a?.closest?.('.cm-editor')?'editor':a?.closest?.('.modal')?'dialog':a?.getAttribute?.('aria-label')||a?.className||a?.tagName;
    const items=[...document.querySelectorAll('.footer [data-tool]')];
    return {hash:location.hash,tools:items.length?'open':'closed',active:who,ring:items.filter(e=>e.matches(':focus-visible')).map(e=>e.textContent)}})()`);
  const until = async (expression, what) => { for (let i = 0; i < 200; i++) { if (await ev(`Boolean(${expression})`)) return; await pause(30); } throw new Error('timed out: ' + what + ' ' + JSON.stringify(await state())); };
  const expect = async (want, label) => {
    const got = await state();
    for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k], v, `${label}: ${k} (${JSON.stringify(got)})`);
  };
  const composerOn = async (hash) => {
    const sid = hash.split('/').pop();
    const ready = `location.hash===${JSON.stringify(hash)}&&document.activeElement?.closest?.('.composer')&&document.querySelector('.chat .transcript')?.textContent.includes('Question 0 in ${sid}')`;
    await until(ready, `${hash} open with the cursor in the message box`);
    await pause(250);
    await until(ready, `${hash} still has the cursor in the message box`);
  };
  const open = async (hash) => {
    if (await ev('location.hash') === hash) await click('.composer textarea');
    else await ev(`location.hash=${JSON.stringify(hash)}`);
    await composerOn(hash);
  };
  const fold = async () => { if ((await state()).tools === 'open') await click('.footer .section-toggle'); await expect({ tools: 'closed' }, 'Tools folded by hand'); };
  const unfold = async () => { if ((await state()).tools === 'closed') await click('.footer .section-toggle'); await expect({ tools: 'open' }, 'Tools opened by hand'); };
  const notes = [];

  await composerOn('#/bot/alpha/chat/s1');
  await fold();

  await click('.composer textarea');
  await press('.', ['meta']);
  await expect({ hash: '#/bot/alpha/chat/s1', tools: 'open', active: 'tool:Team map', ring: ['Team map'] }, '⌘. after a click');
  const ring = await ev(`(()=>{const t=getComputedStyle(document.activeElement);const p=document.createElement('i');p.style.color='var(--accent)';document.body.append(p);const accent=getComputedStyle(p).color;p.remove();
    return {mine:[t.outlineStyle,t.outlineWidth,t.outlineColor,t.outlineOffset].join(),accent}})()`);
  assert.equal(ring.mine, `solid,2px,${ring.accent},-2px`, `the highlight is the sidebar rows' ring: 2px solid accent blue, inset 2px (${JSON.stringify(ring)})`);
  await press('Escape');
  await unfold();
  await click('.composer textarea');

  await press('.', ['meta']);
  await expect({ tools: 'open', active: 'tool:Team map', ring: ['Team map'] }, '⌘. with Tools already open');
  await press('ArrowUp');
  await expect({ hash: '#/bot/alpha/chat/s1', active: 'tool:Team map', ring: ['Team map'] }, '↑ on the first item stays');
  for (const [label] of TOOLS.slice(1)) { await press('ArrowDown'); await expect({ hash: '#/bot/alpha/chat/s1', active: 'tool:' + label, ring: [label] }, '↓ to ' + label); }
  await press('ArrowDown');
  await expect({ hash: '#/bot/alpha/chat/s1', active: 'tool:Changes' }, '↓ on the last item stays');
  await press('ArrowLeft');
  await expect({ hash: '#/bot/alpha/chat/s1', active: 'tool:Changes', ring: ['Changes'] }, '← does nothing');
  await press('ArrowUp');
  await expect({ active: 'tool:Skills & MCP' }, '↑ back up');

  await press('Escape');
  await expect({ hash: '#/bot/alpha/chat/s1', tools: 'closed', active: 'composer' }, 'T3 from the message box');
  const pane = `document.querySelector('.chat .transcript')`;
  await ev(`${pane}.scrollTo({top:400,behavior:'instant'})`); await pause(100);
  const spot = await ev(`(()=>{const r=${pane}.getBoundingClientRect();return {x:r.x+6,y:r.y+r.height/2}})()`);
  await clickAt(spot.x, spot.y);
  await expect({ active: 'BODY' }, 'a click on the conversation');
  await press('.', ['meta']);
  await expect({ tools: 'open', active: 'tool:Team map', ring: ['Team map'] }, '⌘. from the conversation');
  await press('Escape');
  await expect({ tools: 'closed', active: 'BODY', hash: '#/bot/alpha/chat/s1' }, 'T3 from the conversation');
  const top = await ev(`${pane}.scrollTop`);
  await press('ArrowDown', [], 500);
  assert.ok(await ev(`${pane}.scrollTop`) > top, 'T3 from the conversation: ↓ scrolls it again');
  await press('3', ['meta']);
  const row = (await state()).active;
  assert.match(row, /^bot:/, '⌘3 highlights a sidebar row');
  await press('.', ['meta']); await press('ArrowDown');
  await press('Escape');
  await expect({ tools: 'closed', active: row }, 'T3 from a sidebar row');
  await press('.', ['ctrl']);
  await expect({ tools: 'open', active: 'tool:Team map' }, 'Ctrl+.');
  await press('Escape');
  await expect({ tools: 'closed', active: row }, 'T3 after Ctrl+.');

  const threads = ['#/bot/alpha/chat/s1', '#/bot/beta/chat/b1', '#/bot/alpha/chat/s2', '#/bot/beta/chat/b1', '#/bot/alpha/chat/s1'];
  for (const [i, [label, page]] of TOOLS.entries()) {
    await open(threads[i % threads.length]);
    await press('.', ['meta']);
    for (let n = 0; n < i; n++) await press('ArrowDown');
    await press(i % 2 ? 'ArrowRight' : 'Enter', [], 300);
    await expect({ hash: page, tools: 'open', active: ({ Tasks: 'Tasks table', Routines: 'routine:List', 'Skills & MCP': 'Skills & MCP files', Changes: 'Changes' })[label] ?? 'tool:' + label, ring: label === 'Team map' ? [label] : [] }, `${i % 2 ? '→' : 'Enter'} opens ${label}`);
    if (label === 'Tasks') {
      await until(`document.querySelectorAll('[data-task-id]').length===2`, 'Tasks rows loaded');
      const selection = () => ev(`document.querySelector('tr.selected')?.dataset.taskId??null`);
      assert.equal(await selection(), null, 'fresh Tasks entry selects nothing');
      assert.equal(await ev(`!!document.querySelector('.tasks-drawer')`), false, 'fresh entry opens no drawer');
      await press('ArrowDown');
      assert.equal(await selection(), 'FIRST', 'first Down selects the first row immediately');
      await press('.', ['meta']); await press('ArrowDown'); await press('Enter');
      await expect({ hash: page, active: 'Tasks table' }, 'Enter re-enters Tasks');
      assert.equal(await selection(), 'FIRST', 'same-route re-entry preserves selection');
      await press('Escape');
      await press('ArrowUp');
      assert.equal(await selection(), 'LAST', 'first Up selects the last row');
      await press('Escape');
      await clickTool('Tasks');
      await expect({ hash: page, active: 'Tasks table' }, 'mouse re-enters Tasks');
      assert.equal(await selection(), null, 'mouse re-entry selects nothing after closing detail');
      await press('ArrowUp');
      await click('input[aria-label="Search tasks"]');
      await cdp('Input.insertText', { text: 'S' }); await pause();
      await press('ArrowDown'); await press('ArrowUp');
      await expect({ active: 'Search tasks' }, 'search arrows stay native');
      assert.equal(await selection(), 'LAST', 'typing and search arrows preserve prior selection');
      await press('Enter');
      await expect({ active: 'Tasks table' }, 'search Enter hands focus to the table');
      assert.equal(await selection(), null, 'search Enter clears prior selection');
      assert.equal(await ev(`!!document.querySelector('.tasks-drawer')`), false, 'search Enter closes the drawer');
      assert.equal(await ev(`document.querySelector('input[aria-label="Search tasks"]').value`), 'S', 'handoff preserves the query');
      await press('ArrowDown');
      assert.equal(await selection(), 'FIRST', 'Down after search Enter selects the first result');
      assert.equal(await ev(`!!document.querySelector('.tasks-drawer')`), true, 'Down after handoff opens detail');
      await click('input[aria-label="Search tasks"]'); await press('Enter'); await press('ArrowUp');
      assert.equal(await selection(), 'LAST', 'Up after search Enter selects the last result');
      await click('input[aria-label="Search tasks"]'); await press('Enter');
    }
    await press('Escape');
    await composerOn(threads[i % threads.length]);
    await expect({ tools: 'closed' }, `Escape on ${label}`);
  }

  await open('#/bot/beta/chat/b1');
  await press('.', ['meta']); await press('Enter', [], 300);
  await expect({ hash: '#/teams' }, 'Team map');
  await clickTool('Skills & MCP');
  await expect({ hash: '#/library', active: 'Skills & MCP files', ring: [] }, 'a click on Skills & MCP: page takes focus');
  await clickTool('Routines');
  await expect({ hash: '#/routines', ring: [] }, 'a click on Routines');
  await press('.', ['meta']);
  await clickTool('Changes');
  await expect({ hash: '#/changes', ring: [] }, '⌘., then a click on Changes');
  await click('.main .header h1');
  await press('.', ['meta']);
  await expect({ hash: '#/changes', tools: 'open', active: 'tool:Team map' }, '⌘. on a tool page');
  await press('Escape');
  await expect({ hash: '#/changes', tools: 'closed', active: 'BODY' }, 'T3 on a tool page: the menu folds, the page stays');
  await press('Escape');
  await composerOn('#/bot/beta/chat/b1');
  await expect({ tools: 'closed' }, 'Escape after Team map → Skills & MCP → Routines → Changes');

  await open('#/bot/alpha/chat/s2');
  await unfold();
  await click('.sidebar [data-nav-id="bridge:alpha--beta"]');
  await until(`location.hash==='#/bridges/alpha--beta'`, 'the pair view opens');
  await press('Escape');
  await composerOn('#/bot/alpha/chat/s2');
  await expect({ tools: 'closed' }, 'Escape on the pair view');

  await open('#/bot/alpha/chat/s1');
  await press('.', ['meta']);
  for (let n = 0; n < TOOLS.findIndex(([label]) => label === 'Skills & MCP'); n++) await press('ArrowDown');
  await press('Enter', [], 300);
  await expect({ hash: '#/library', tools: 'open' }, 'Skills & MCP');
  await click('[aria-label="New shared skill"]');
  await until(`document.querySelector('.modal input')===document.activeElement`, 'the New shared skill dialog');
  await press('.', ['meta']);
  await expect({ hash: '#/library', active: 'dialog' }, '⌘. under a dialog does nothing');
  await press('Escape', [], 300);
  await expect({ hash: '#/library', tools: 'open' }, 'Escape closes the dialog only');
  assert.equal(await ev(`!!document.querySelector('.modal-bg')`), false, 'the dialog closed');
  await click('.sidebar .top-bar [title="New"]');
  assert.equal(await ev(`!!document.querySelector('.menu')`), true, 'the New menu shows');
  await press('.', ['meta']);
  await press('Escape', [], 300);
  await expect({ hash: '#/library', tools: 'open' }, 'Escape and ⌘. with a menu open do nothing here');
  await click('.main .header h1');
  assert.equal(await ev(`!!document.querySelector('.menu')`), false, 'a click closes the menu');
  await click('.sidebar .top-bar [title="Active sessions"]');
  assert.equal(await ev(`!!document.querySelector('.popover')`), true, 'the Active sessions popover shows');
  await press('Escape', [], 300);
  await expect({ hash: '#/library', tools: 'open' }, 'Escape with a popover open does nothing here');
  await click('.sidebar .top-bar [title="Active sessions"]');
  await click('.cols .side .item');
  await until(`document.querySelector('.cm-content')`, 'the skill opens in the editor');
  await click('.cm-content');
  await expect({ active: 'editor' }, 'the cursor in the editor');
  await press('Escape', [], 300);
  await expect({ hash: '#/library', tools: 'open', active: 'editor' }, 'Escape in an editor stays');
  await press('p', ['meta']);
  await expect({ active: 'Search bots and threads' }, '⌘P');
  await press('Escape', [], 300);
  await expect({ hash: '#/library', tools: 'open' }, 'Escape in a text field stays');
  await click('.main .header h1');
  await expect({ active: 'BODY' }, 'a click off the field');
  await press('Escape');
  await composerOn('#/bot/alpha/chat/s1');

  await fold();
  await click('.composer textarea');
  for (const [key, mods] of [['.', ['meta', 'shift']], ['>', ['meta', 'shift']], ['.', ['meta', 'alt']], ['≥', ['meta', 'alt']]]) {
    await press(key, mods);
    await expect({ hash: '#/bot/alpha/chat/s1', tools: 'closed', active: 'composer' }, `${mods.join('+')}+${key} is unbound`);
  }

  const screen = () => ev(`JSON.stringify({title:document.querySelector('.main .header h1')?.textContent,pane:document.querySelector('.chat .empty')?.textContent??null,
    messages:document.querySelectorAll('.chat .transcript .msg').length,composer:!!document.querySelector('.composer textarea'),cursor:!!document.activeElement?.closest?.('.composer'),
    sidebarBots:[...document.querySelectorAll('.sidebar [data-nav=bot]')].map(e=>e.dataset.navId)})`);
  const usable = async (label) => {
    await press('.', ['meta']);
    await expect({ tools: 'open', active: 'tool:Team map' }, `${label}: ⌘. still works`);
    await press('Escape');
    await expect({ tools: 'closed' }, `${label}: Escape folds Tools`);
    await click('.sidebar [data-nav-id="bot:alpha"]');
    await composerOn('#/bot/alpha/chat/s1');
  };
  await open('#/bot/alpha/chat/s2');
  await press('.', ['meta']); await press('Enter', [], 300);
  await expect({ hash: '#/teams' }, 'Team map from alpha/s2');
  await ev(`fetch('/test/delete/alpha/s2',{method:'POST'})`);
  await pause(300);
  await press('Escape', [], 600);
  await expect({ hash: '#/bot/alpha/chat/s2', tools: 'closed' }, 'deleted thread: Escape opens it as remembered');
  await until(`document.querySelector('.chat .empty')?.textContent==='no session "s2" for alpha'`, 'deleted thread: the daemon\'s error shows');
  const deletedThread = JSON.parse(await screen());
  assert.deepEqual({ ...deletedThread, sidebarBots: undefined }, { title: 'Alpha', pane: 'no session "s2" for alpha', messages: 0, composer: true, cursor: true, sidebarBots: undefined }, 'deleted thread: what shows');
  await usable('deleted thread');
  await open('#/bot/beta/chat/b1');
  await press('.', ['meta']); await press('Enter', [], 300);
  await expect({ hash: '#/teams' }, 'Team map from beta/b1');
  await ev(`fetch('/test/delete/beta',{method:'POST'})`);
  await until(`!document.querySelector('.sidebar [data-nav-id="bot:beta"]')`, 'beta leaves the sidebar');
  await press('Escape', [], 600);
  await expect({ hash: '#/bot/beta/chat/b1', tools: 'closed' }, 'deleted bot: Escape opens the thread as remembered');
  await until(`document.querySelector('.chat .empty')?.textContent==='no bot "beta"'`, 'deleted bot: the daemon\'s error shows');
  const deletedBot = JSON.parse(await screen());
  assert.deepEqual(deletedBot, { title: 'beta', pane: 'no bot "beta"', messages: 0, composer: true, cursor: true, sidebarBots: ['bot:alpha'] }, 'deleted bot: what shows');
  await usable('deleted bot');
  notes.push(`deleted thread shows ${JSON.stringify(deletedThread.pane)} under the bot's header with the message box; deleted bot shows ${JSON.stringify(deletedBot.pane)} under the header "beta"; both stay usable`);

  await ev(`location.hash='#/teams';location.reload()`);
  await until(`location.hash==='#/teams'&&document.querySelector('.footer')`, 'the app restarts on Team map');
  await unfold();
  await click('.main');
  await press('Escape', [], 400);
  await expect({ hash: '#/teams', tools: 'open' }, 'no return target: Escape does nothing');
  notes.push('not covered: a lightbox (none on a tool page; the same overlay guard), a hardware ⌘. press');

  console.log(`PASS: real app in Electron ${process.versions.electron} (Chromium ${process.versions.chrome}): main.tsx with Sidebar (Tools, tree), BotView, Chat (Transcript + Composer) and every tool page; the app's preload and press. `
    + `⌘. and Ctrl+. open Tools with the rows' ring on Team map (also after a click); ↑/↓ stay at the ends, ← nothing, Enter/→ open; Escape before a choice gives focus back (message box, conversation with its keys, sidebar row); `
    + `Escape on Team map, Tasks, Routines, Skills & MCP, Changes and a pair's view folds Tools and opens the thread left for it with the cursor in its message box; tool to tool keeps it; a deleted thread or bot opens as remembered and shows the daemon's error, the app staying usable; no target, a dialog, menu, popover, editor or text field: nothing; ⌘⇧. and ⌥⌘. unbound. ${notes.join('; ')}.`);
  app.exit(0);
}).catch((e) => { process.stdout.write('FAIL: ' + String(e?.stack ?? e) + '\n'); app.exit(1); });
