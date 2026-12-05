const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain } = require('electron');
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'basic');
app.setPath('userData', process.env.SETTINGS_PROFILE);
app.dock?.hide();
const pause = (n = 80) => new Promise((r) => setTimeout(r, n));

const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
const VK = { ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, Enter: 13, Escape: 27, Backspace: 8, Home: 36, ',': 188, a: 65 };
const CODE = { ',': 'Comma', a: 'KeyA' };
const COMMANDS = { ArrowUp: 'moveUp', ArrowDown: 'moveDown', ArrowLeft: 'moveLeft', ArrowRight: 'moveRight', Enter: 'insertNewline', Escape: 'cancelOperation', Backspace: 'deleteBackward', 'meta+a': 'selectAll' };
const ROWS = ['appearance', 'connections', 'daemon', 'about', 'vm'];
const TITLE = { appearance: 'Appearance', connections: 'Connections', daemon: 'Daemon', about: 'About', vm: 'Shutdown VM' };

app.whenReady().then(async () => {
  app.dock?.hide();
  ipcMain.handle("myharness:hostShutdownCheck",()=>({ok:false,reason:"No shutdown program in this keyboard test",script:"/test/none"}));
  const win = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { preload: process.env.SETTINGS_PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  await wc.loadURL(process.env.SETTINGS_URL + '#/bot/alpha/chat/s1');
  wc.debugger.attach('1.3');
  const cdp = (method, params = {}) => wc.debugger.sendCommand(method, params);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  const ev = (expression) => wc.executeJavaScript(expression, true);
  const press = async (key, mods = [], settle = 120) => {
    const command = process.platform === 'darwin' ? COMMANDS[[...mods, key].join('+')] : undefined;
    const base = { key, code: CODE[key] ?? key, windowsVirtualKeyCode: VK[key], modifiers: mods.reduce((n, m) => n | MOD[process.platform === 'linux' && m === 'meta' ? 'ctrl' : m], 0), ...(command ? { commands: [command] } : {}) };
    await cdp('Input.dispatchKeyEvent', { type: key === 'Enter' ? 'keyDown' : 'rawKeyDown', ...base, ...(key === 'Enter' ? { text: '\r' } : {}) });
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await pause(settle);
  };
  const type = async (text) => { await cdp('Input.insertText', { text }); await pause(150); };
  const clickAt = async (x, y) => {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const t of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type: t, x, y, button: 'left', clickCount: 1 });
    await pause(250);
  };
  const clickEmpty = async () => {
    const at = await ev(`(()=>{const r=document.querySelector('.settings-body').getBoundingClientRect();return {x:r.right-8,y:r.bottom-8}})()`);
    await clickAt(at.x, at.y);
  };
  const click = async (selector) => {
    const at = await ev(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+Math.min(r.width/2,40),y:r.y+r.height/2}})()`);
    assert.ok(at, `${selector} shows`);
    await clickAt(at.x, at.y);
  };
  const state = () => ev(`(()=>{
    const who=(e)=>!e?'none':e===document.body?'BODY':e.dataset?.settingsRow?'row:'+e.dataset.settingsRow:e.matches('.settings-nav input')?'search':e.closest('.cm-editor')?'editor':e.closest('.composer')?'composer':e.classList.contains('theme-opt')?'theme:'+e.querySelector('strong').textContent:e.closest('.settings-head')?'close':e.matches('.nav-item.settings')?'sidebar-settings':e.tagName==='BUTTON'?'btn:'+e.textContent.trim():e.tagName;
    const a=document.activeElement;
    return {open:!!document.querySelector('.settings-dialog'),dialogs:document.querySelectorAll('.modal-bg').length,active:who(a),ring:a&&a.matches(':focus-visible')?who(a):null,
      section:document.querySelector('.settings-head strong')?.textContent??null,rows:[...document.querySelectorAll('[data-settings-row]')].map((e)=>e.dataset.settingsRow),q:document.querySelector('.settings-nav input')?.value??null}})()`);
  const until = async (expression, what) => { for (let i = 0; i < 200; i++) { if (await ev(`Boolean(${expression})`).catch(() => false)) return; await pause(30); } throw new Error('timed out: ' + what + ' ' + JSON.stringify(await state().catch(() => null))); };
  const expect = async (want, label) => {
    const got = await state();
    for (const [k, v] of Object.entries(want)) assert.deepEqual(got[k], v, `${label}: ${k} (${JSON.stringify(got)})`);
  };
  const composerOn = () => until(`document.activeElement?.closest?.('.composer')&&document.querySelector('.chat .transcript')?.textContent.includes('Question 0 in s1')`, 'the thread open with the cursor in its message box');
  const caret = () => ev(`getSelection().anchorOffset`);
  const editorText = () => ev(`document.querySelector('.settings-dialog .cm-content')?.textContent`);
  const connectionHits = () => ev(`fetch('/test/connections').then((r)=>r.json()).then((j)=>j.hits)`);
  const rowEx = (id, label, extra = {}) => expect({ open: true, active: 'row:' + id, ring: 'row:' + id, section: TITLE[id], ...extra }, label);
  const closeDialog = async (label) => { await press('Escape'); await expect({ open: false }, label); };

  await composerOn();
  const notes = [];

  await click('.composer textarea');
  await press(',', ['meta']);
  await rowEx('appearance', '⌘, opens Settings on the Appearance row', { rows: ROWS, q: '' });
  const ring = await ev(`(()=>{const t=getComputedStyle(document.activeElement);const p=document.createElement('i');p.style.color='var(--accent)';document.body.append(p);const accent=getComputedStyle(p).color;p.remove();
    const side=document.querySelector('.sidebar [data-nav]');side.focus({focusVisible:true});const sideRing=getComputedStyle(side);const s=[sideRing.outlineStyle,sideRing.outlineWidth,sideRing.outlineColor,sideRing.outlineOffset].join();document.querySelector('[data-settings-row=appearance]').focus({focusVisible:true});
    return {mine:[t.outlineStyle,t.outlineWidth,t.outlineColor,t.outlineOffset].join(),side:s,accent}})()`);
  assert.equal(ring.mine, `solid,2px,${ring.accent},-2px`, `the highlight is 2px solid accent blue, inset 2px (${JSON.stringify(ring)})`);
  assert.equal(ring.mine, ring.side, `the highlight is the left panel's own style (${JSON.stringify(ring)})`);
  await expect({ active: 'row:appearance', ring: 'row:appearance' }, 'ring probe left the highlight where it was');

  await press('ArrowUp');
  await expect({ active: 'search', section: 'Appearance' }, '↑ on the top row goes to the search box');
  await press('Enter', [], 300);
  await expect({ open: true, dialogs: 1, active: 'search', ring: 'search', section: 'Appearance', q: '', rows: ROWS }, 'Enter in the empty search box does nothing');
  await press('ArrowDown');
  await rowEx('appearance', '↓ from the search box goes to the first row');
  for (const id of ROWS.slice(1)) { await press('ArrowDown'); await rowEx(id, '↓ to ' + id + ' shows its section'); }
  await press('ArrowDown');
  await rowEx('vm', '↓ on the last row stays');
  await press('ArrowLeft');
  await rowEx('vm', '← on a row does nothing');
  await press('Enter', [], 1300);
  await rowEx('vm', 'Enter on Shutdown VM does nothing while its only control is disabled: the highlight stays on the row', { dialogs: 1 });
  await press('ArrowUp'); await press('ArrowUp'); await press('ArrowUp');
  await rowEx('connections', '↑ back up shows Connections');
  await press('ArrowUp');
  await rowEx('appearance', '↑ back to the top');

  await until(`document.querySelector('[data-settings-row=appearance]')`, 'rows');
  for (const [id, first] of [['appearance', 'theme:System'], ['connections', 'btn:Switch account…'], ['daemon', 'btn:Open in VS Code']]) {
    if (id !== 'appearance') { await press('ArrowDown'); await rowEx(id, 'row'); }
    if (id === 'connections') await until(`[...document.querySelectorAll('.settings-body button')].some((b)=>b.textContent==='Sign out')`, 'Connections loaded');
    await press('Enter');
    await expect({ active: first, ring: first, section: TITLE[id], dialogs: 1 }, 'Enter on the ' + id + ' row enters its body');
    await press('ArrowLeft');
    await rowEx(id, '← back to the ' + id + ' row');
  }
  await press('ArrowUp'); await press('ArrowUp');
  await rowEx('appearance', 'back to the top row');

  await press('ArrowRight');
  await expect({ active: 'theme:System', ring: 'theme:System', section: 'Appearance' }, '→ into Appearance');
  await press('ArrowUp');
  await expect({ active: 'theme:System' }, '↑ on the first control stays');
  await press('ArrowDown'); await expect({ active: 'theme:Midnight', ring: 'theme:Midnight' }, '↓');
  await press('ArrowDown'); await expect({ active: 'theme:Daylight', ring: 'theme:Daylight' }, '↓');
  await press('ArrowDown'); await expect({ active: 'theme:Daylight' }, '↓ on the last control stays');
  await press('ArrowRight'); await expect({ active: 'theme:Daylight' }, '→ on a control is the control\'s own: nothing');
  await press('ArrowUp'); await expect({ active: 'theme:Midnight' }, '↑');
  await press('ArrowLeft');
  await rowEx('appearance', '← on a control returns to the section row');
  await press('ArrowRight'); await press('ArrowDown');
  await expect({ active: 'theme:Midnight' }, 'on a theme option');
  await press('Escape');
  await rowEx('appearance', 'Escape on a theme option returns to the row', { dialogs: 1 });

  await press('ArrowDown');
  await rowEx('connections', 'row');
  await until(`[...document.querySelectorAll('.settings-body button')].some((b)=>b.textContent==='Sign out')`, 'Connections loaded');
  await press('ArrowRight');
  await expect({ active: 'btn:Switch account…', ring: 'btn:Switch account…', section: 'Connections' }, '→ into Connections');
  await press('ArrowUp'); await expect({ active: 'btn:Switch account…' }, '↑ on the first control stays (the Close button above is no stop)');
  await press('ArrowDown'); await expect({ active: 'btn:Sign out' }, '↓');
  await press('ArrowDown'); await expect({ active: 'btn:Check again' }, '↓');
  await press('ArrowDown'); await expect({ active: 'btn:Check again' }, '↓ on the last control stays');
  const hits = await connectionHits();
  await press('Enter', [], 400);
  assert.equal(await connectionHits(), hits + 1, 'Enter on Check again clicked it (the status was asked for again)');
  await expect({ open: true, active: 'btn:Check again' }, 'still on the button after its click');
  await press('ArrowLeft');
  await rowEx('connections', '← back to the Connections row');
  await press('ArrowRight'); await press('ArrowDown');
  await expect({ active: 'btn:Sign out' }, 'on a Connections button');
  await press('Escape');
  await rowEx('connections', 'Escape on a Connections button returns to the row', { dialogs: 1 });

  await press('ArrowDown'); await press('ArrowDown');
  await rowEx('about', 'row');
  await press('ArrowRight', [], 1300);
  await rowEx('about', '→ on About does nothing');

  await press('ArrowUp');
  await rowEx('daemon', 'row');
  await press('ArrowRight');
  await expect({ active: 'btn:Open in VS Code', ring: 'btn:Open in VS Code', section: 'Daemon' }, '→ into Daemon');
  await press('ArrowDown'); await expect({ active: 'btn:Copy path' }, '↓');
  await press('ArrowDown'); await expect({ active: 'editor' }, '↓ onto the editor');
  await until(`document.querySelector('.settings-dialog .cm-content')?.textContent.includes('listen')`, 'myharness.toml loaded');
  await press('Home');
  const home = await caret();
  await press('ArrowRight'); await press('ArrowRight');
  assert.equal(await caret(), home + 2, '→ in the editor moves the caret');
  await press('ArrowLeft');
  assert.equal(await caret(), home + 1, '← in the editor moves the caret');
  await press('ArrowDown'); await press('ArrowUp');
  await expect({ active: 'editor', section: 'Daemon' }, '↑/↓ in the editor stay in it');
  await press('Home');
  await type('X');
  assert.match(await editorText(), /^Xlisten/, 'typing in the editor');
  await until(`[...document.querySelectorAll('.settings-dialog .pill')].some((p)=>p.textContent==='unsaved')`, 'unsaved shows');
  await press('Escape');
  await rowEx('daemon', 'Escape in the editor returns to the Daemon row');
  assert.match(await editorText(), /^Xlisten/, 'the buffer is kept');
  await press('ArrowRight');
  for (const label of ['btn:Copy path', 'btn:Save', 'editor']) { await press('ArrowDown'); await expect({ active: label }, 'back through the controls to ' + label); }
  assert.match(await editorText(), /^Xlisten/, 'the buffer is still there');
  await press('a', ['meta']);
  assert.ok(await ev(`getSelection().toString().length>0`), 'text is selected');
  await press('Escape');
  await expect({ open: true, active: 'editor', section: 'Daemon' }, 'Escape with a selection is the editor\'s: the selection collapses, nothing closes or moves');
  assert.equal(await ev(`getSelection().toString().length`), 0, 'the selection collapsed');
  await press('Escape');
  await rowEx('daemon', 'the next Escape returns to the row');
  await press('ArrowRight');
  for (let i = 0; i < 4 && (await state()).active !== 'editor'; i++) await press('ArrowDown');
  await expect({ active: 'editor' }, 'in the editor again');
  await press(',', ['meta']);
  await rowEx('daemon', '⌘, from the editor goes back to the row', { dialogs: 1 });
  await press('ArrowRight'); await press('ArrowDown');
  await expect({ active: 'btn:Copy path' }, 'into the body');
  await press(',', ['ctrl']);
  await rowEx('daemon', 'Ctrl+, does the same', { dialogs: 1 });
  assert.match(await editorText(), /^Xlisten/, 'the buffer survives ⌘,');

  await press('ArrowUp'); await press('ArrowUp');
  await press('ArrowUp'); await press('ArrowUp');
  await expect({ active: 'search' }, 'up to the search box');
  await type('conn');
  await expect({ rows: ['connections'], active: 'search', q: 'conn', section: 'Appearance' }, 'a filter');
  await press('Enter', [], 300);
  await expect({ open: true, dialogs: 1, rows: ['connections'], active: 'search', ring: 'search', q: 'conn', section: 'Appearance' }, 'Enter in a non-empty search box does nothing');
  await press('ArrowLeft'); await press('ArrowRight');
  await expect({ active: 'search', q: 'conn' }, '←/→ edit text in the search box');
  await press('ArrowDown');
  await rowEx('connections', '↓ goes to the only shown row and shows its section', { rows: ['connections'], q: 'conn' });
  await press('ArrowDown');
  await rowEx('connections', 'the only shown row is also the last');
  await press('ArrowUp');
  await expect({ active: 'search' }, '↑ goes to the search box');
  await press('a', ['meta']); await type('zzz');
  await expect({ rows: [], q: 'zzz' }, 'a filter with no match');
  await press('ArrowDown');
  await expect({ active: 'search', q: 'zzz' }, '↓ with no row shown stays');
  await press('a', ['meta']); await type('app');
  await expect({ rows: ['appearance'], section: 'Connections' }, 'a filter that hides the section shown');
  await press(',', ['meta']);
  await rowEx('connections', '⌘, with the filter hiding the section clears it and lands on the row', { rows: ROWS, q: '', dialogs: 1 });

  await closeDialog('Escape on a row closes');
  await press(',', ['meta']);
  await rowEx('appearance', 'reopened');
  await ev(`document.querySelector('.settings-head .icon-btn').focus()`);
  await expect({ active: 'close' }, 'focus on the header Close button');
  await press('Escape');
  await expect({ open: false }, 'Escape on the header Close button closes');
  await press(',', ['meta']);
  await rowEx('appearance', 'a new dialog starts on Appearance');
  await press('ArrowUp');
  await expect({ active: 'search' }, 'search box');
  await closeDialog('Escape in the search box closes');
  await press(',', ['ctrl']);
  await rowEx('appearance', 'Ctrl+, opens');
  await clickEmpty();
  await expect({ open: true, active: 'BODY', ring: null }, 'a click on empty dialog space leaves nothing focused');
  await press('Escape');
  await expect({ open: false }, 'Escape with nothing focused closes');

  await click('.composer textarea');
  await click('.nav-item.settings');
  await expect({ open: true, active: 'sidebar-settings', ring: null, section: 'Appearance' }, 'the sidebar Settings button opens it with no highlight');
  await press('ArrowDown');
  await rowEx('appearance', 'the first ↓ highlights the section\'s row');
  await click('[data-settings-row=connections]');
  await expect({ active: 'row:connections', ring: null, section: 'Connections' }, 'a click on a row leaves no highlight');
  await clickEmpty();
  await expect({ active: 'BODY', ring: null }, 'a click on empty space');
  await press('ArrowUp');
  await rowEx('connections', 'the first ↑ after it highlights the section\'s row');
  await click('[data-settings-row=daemon]');
  await expect({ active: 'row:daemon', ring: null, section: 'Daemon' }, 'a click on a row leaves no highlight');
  await press('ArrowDown');
  await rowEx('about', 'arrows after a click show the highlight and move on');
  await ev(`document.querySelector('.composer textarea').focus()`);
  await press('ArrowDown');
  await expect({ active: 'composer', section: 'About' }, '↓ in the message box behind the dialog is its own');
  await clickAt(5, 5);
  await expect({ open: false }, 'a click outside the dialog closes it');

  await press(',', ['meta']);
  await press('ArrowRight');
  await expect({ active: 'theme:System' }, 'into Appearance');
  await press('ArrowDown');
  await expect({ active: 'theme:Midnight' }, 'Midnight');
  await ev(`window.__beforeReload=true`);
  await press('Enter', [], 100);
  await until(`window.__beforeReload!==true&&document.querySelector('.sidebar')&&localStorage.getItem('myharness-theme')==='dark'`, 'the theme is picked and the app reloads');
  notes.push('Enter on a theme option picks it and reloads');
  notes.push('not covered: a hardware ⌘, press');

  console.log(`PASS: real app in Electron ${process.versions.electron} (Chromium ${process.versions.chrome}): main.tsx with Sidebar, BotView (Chat, Composer) and the real SettingsDialog (real Connections, real CodeMirror editor); the app's preload. `
    + `⌘, and Ctrl+, open Settings with the left panel's ring on the Appearance row (also after a click), and with it open move the ring back to the shown section's row without closing it (also from the editor, keeping the buffer; a filter hiding the section is cleared); `
    + `Enter on a row enters its body like → (About: nothing), Enter in the search box (empty or not) does nothing; ↑/↓ between rows show each section at once, stop at the ends, ↑ on the top row to the search box and ↓ back; a filter leaves only its rows; → into Appearance, Connections, Daemon (file bar, editor), ↑/↓ inside without wrap, ← back, About → nothing; Close (×) is no stop; `
    + `arrows edit text in the editor and the search box; Escape in the editor (after its own selection Escape) returns to the row with the buffer kept; Escape on any control of a section (theme option, Connections button, editor) returns to the row; Escape on a row, in the search box, on the header's Close ×, with nothing focused and a click outside close; a mouse opening and a mouse click leave no ring and the first ↑/↓ lands on the row; a text field behind keeps its arrows. ${notes.join('; ')}.`);
  app.exit(0);
}).catch((e) => { process.stdout.write('FAIL: ' + String(e?.stack ?? e) + '\n'); app.exit(1); });
