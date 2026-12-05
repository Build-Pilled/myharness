const assert = require('node:assert/strict');
const { app, BrowserWindow, ipcMain } = require('electron');
const { pressPane } = require(process.env.PANE_PRESS);
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'basic');
app.setPath('userData', process.env.PANE_PROFILE);
app.dock?.hide();
const pause = (n = 80) => new Promise((r) => setTimeout(r, n));
const MOD_CTRL = 2;

async function open(preload) {
  const win = new BrowserWindow({ show: process.platform === 'linux', width: 1200, height: 900, webPreferences: { ...(preload ? { preload } : {}), contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  await wc.loadURL(process.env.PANE_URL);
  wc.debugger.attach('1.3');
  const cdp = (method, params = {}) => wc.debugger.sendCommand(method, params);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  const ev = (expression) => wc.executeJavaScript(expression, true);
  const until = async (expression, what) => { for (let i = 0; i < 200; i++) { if (await ev(`Boolean(${expression})`)) return; await pause(30); } throw new Error('timed out: ' + what); };
  const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 };
  const VK = { ArrowUp: 38, ArrowDown: 40, PageUp: 33, PageDown: 34, Home: 36, End: 35, Escape: 27, '1': 49, '2': 50, '3': 51, '4': 52, '5': 53, ',': 188 };
  const COMMANDS = { ArrowUp: 'moveUp', ArrowDown: 'moveDown', 'shift+ArrowUp': 'moveUpAndModifySelection', 'shift+ArrowDown': 'moveDownAndModifySelection',
    'meta+ArrowUp': 'moveToBeginningOfDocument', 'meta+ArrowDown': 'moveToEndOfDocument', PageUp: 'scrollPageUp', PageDown: 'scrollPageDown',
    Home: 'scrollToBeginningOfDocument', End: 'scrollToEndOfDocument', Escape: 'cancelOperation' };
  const press = async (key, mods = [], { repeat = 0, settle = 80 } = {}) => {
    const command = process.platform === 'darwin' ? COMMANDS[[...mods, key].join('+')] : undefined;
    const base = { key, code: /^\d$/.test(key) ? 'Digit' + key : key === ',' ? 'Comma' : key, windowsVirtualKeyCode: VK[key], modifiers: mods.reduce((n, m) => n | MOD[process.platform === 'linux' && m === 'meta' ? 'ctrl' : m], 0), ...(command ? { commands: [command] } : {}) };
    await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', ...base });
    for (let i = 0; i < repeat; i++) { await pause(33); await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', autoRepeat: true, ...base }); }
    await cdp('Input.dispatchKeyEvent', { type: 'keyUp', ...base });
    await pause(settle);
  };
  const click = async ({ x, y }) => {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const type of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type, x, y, button: 'left', clickCount: 1 });
    await pause(150);
  };
  return { win, wc, cdp, ev, until, press, click };
}

app.whenReady().then(async () => {
  app.dock?.hide();
  let cursor = { x: -400, y: -400 }, refused = 0;
  ipcMain.handle('myharness:pressPane', (e, x, y) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const ok = pressPane(e.sender, x, y, win.getContentBounds(), cursor);
    if (!ok) refused++;
    return ok;
  });

  const { wc, cdp, ev, until, press, click } = await open(process.env.PANE_PRELOAD);
  const pane = `document.querySelector('.chat .transcript')`;
  const top = () => ev(`${pane}.scrollTop`);
  const max = () => ev(`${pane}.scrollHeight-${pane}.clientHeight`);
  const scrollTo = async (y) => { await ev(`${pane}.scrollTo({top:${y},behavior:'instant'})`); await pause(150); };
  const motion = async (key, mods = [], opts = {}) => {
    await ev(`window.__samples=[${pane}.scrollTop];window.__sampling=true;(function f(){if(!window.__sampling)return;window.__samples.push(${pane}.scrollTop);requestAnimationFrame(f)})()`);
    await press(key, mods, { ...opts, settle: 0 });
    let last = await top(), still = 0;
    while (still < 300) { await pause(50); const now = await top(); still = now === last ? still + 50 : 0; last = now; }
    const samples = await ev('window.__sampling=false;window.__samples');
    return { from: samples[0], to: last, distance: Math.round(Math.abs(last - samples[0]) * 100) / 100, frames: new Set(samples.map((v) => Math.round(v * 100))).size - 1 };
  };
  const snapshot = () => ev(`(()=>{const p=${pane};const a=document.activeElement;const s=getSelection();const n=s.anchorNode;const el=n&&(n.nodeType===1?n:n.parentElement);
    return JSON.stringify({active:a===document.body?'BODY':a===p?'pane':a?.closest?.('.composer')?'composer':a?.tagName,focusVisible:document.querySelectorAll(':focus-visible').length,
      focusInPane:p.matches(':focus-within'),selection:s.type,selectionInPane:!!el&&p.contains(el),paneOutline:getComputedStyle(p).outlineStyle,paneTabindex:p.getAttribute('tabindex')})})()`);
  const focused = () => ev(`(()=>{const a=document.activeElement;if(a===document.body)return 'BODY';if(a===${pane})return 'pane';if(a?.closest?.('.composer'))return 'composer';if(a?.dataset?.navId)return a.dataset.navId;return a?.tagName})()`);
  await ev(`window.__presses=0;window.addEventListener('mousedown',()=>window.__presses++,true);window.addEventListener('keydown',(e)=>{window.__prevented=e.defaultPrevented})`);
  const presses = () => ev('window.__presses');
  const gutter = async () => {
    const spot = await ev(`(()=>{const r=${pane}.getBoundingClientRect();const x=r.x+6,y=r.y+r.height/2;const e=document.elementFromPoint(x,y);return {x,y,ok:${pane}.contains(e)&&!e.closest('a,button,input,textarea,summary,[tabindex]')}})()`);
    assert.ok(spot.ok, 'the gutter spot is an empty part of the pane');
    return spot;
  };
  const composerBox = () => ev(`(()=>{const r=document.querySelector('.composer textarea').getBoundingClientRect();return {x:r.x+10,y:r.y+r.height/2}})()`);
  const notes = [];

  const keysWork = async (label, step = 40) => {
    await scrollTo(1000);
    const down = await motion('ArrowDown'); const up = await motion('ArrowUp');
    assert.ok(down.to > down.from, `${label}: ↓ scrolls the conversation (${JSON.stringify(down)})`);
    assert.equal(down.distance, step, `${label}: ↓ is the native arrow step`);
    assert.equal(up.distance, step, `${label}: ↑ is the native arrow step`);
    const fastDown = await motion('ArrowDown', ['shift']); const fastUp = await motion('ArrowUp', ['shift']);
    assert.ok(fastDown.to > fastDown.from && fastUp.to < fastUp.from, `${label}: Shift+↓ goes down, Shift+↑ up`);
    assert.equal(fastDown.distance, 3 * step, `${label}: Shift+↓ is three arrow steps (${JSON.stringify(fastDown)})`);
    assert.equal(fastUp.distance, 3 * step, `${label}: Shift+↑ is three arrow steps (${JSON.stringify(fastUp)})`);
    assert.equal(fastDown.frames > 1, down.frames > 1, `${label}: Shift+↓ animates exactly when ↓ does (↓ ${down.frames} frames, Shift+↓ ${fastDown.frames})`);
    await scrollTo(400); const held = await motion('ArrowDown', [], { repeat: 9 });
    await scrollTo(400); const fastHeld = await motion('ArrowDown', ['shift'], { repeat: 9 });
    assert.ok(held.distance >= 4 * step, `${label}: a held ↓ repeats (${JSON.stringify(held)})`);
    assert.ok(Math.abs(fastHeld.distance - 3 * held.distance) <= 1, `${label}: a held Shift+↓ repeats at three times the distance (↓ ${held.distance}, Shift+↓ ${fastHeld.distance})`);
    await scrollTo(1000);
    await motion('ArrowUp', ['meta']);
    if (process.platform === 'darwin') assert.equal(await top(), 0, `${label}: ⌘↑ jumps to the top`);
    await motion('ArrowDown', ['meta']);
    if (process.platform === 'darwin') assert.ok(Math.abs(await top() - await max()) <= 1, `${label}: ⌘↓ jumps to the bottom`);
    assert.equal(await ev('window.__prevented'), false, `${label}: ⌘↑/⌘↓ are Chromium's own, the app takes neither`);
    if (process.platform !== 'darwin') await scrollTo(await max());
    await motion('ArrowDown', ['shift']); assert.ok(Math.abs(await top() - await max()) <= 1, `${label}: Shift+↓ at the bottom stays`);
    await scrollTo(1000);
    const page = await motion('PageDown'); assert.ok(page.distance > 3 * step, `${label}: Page Down pages`);
    await motion('PageUp'); assert.equal(await top(), 1000, `${label}: Page Up pages back`);
    await motion('Home'); assert.equal(await top(), 0, `${label}: Home`);
    await motion('ArrowUp', ['shift']); assert.equal(await top(), 0, `${label}: Shift+↑ at the top stays`);
    await motion('End'); assert.ok(Math.abs(await top() - await max()) <= 1, `${label}: End`);
    return { down, fastDown, held, fastHeld };
  };

  await until(`document.querySelectorAll('.chat .transcript .msg').length===60`, 'the conversation renders');
  await until(`document.activeElement?.closest?.('.composer')`, 'the message box takes the cursor on mount (chat.tsx focus-on-mount, unchanged)');
  assert.ok(await max() > 2000, 'the conversation is long enough to scroll');

  await scrollTo(1000);
  const spot = await gutter();
  await click(spot);
  const clicked = await snapshot();
  assert.deepEqual(JSON.parse(clicked), { active: 'BODY', focusVisible: 0, focusInPane: false, selection: 'Caret', selectionInPane: true, paneOutline: 'none', paneTabindex: null },
    'a click on the pane: nothing focused, no focus ring, a caret in the conversation');
  const byClick = await keysWork('after a click');
  assert.equal(await snapshot(), clicked, 'the keys leave the click state as it was');
  await ev(`window.dispatchEvent(new Event('focus'))`); await pause();
  assert.equal(await focused(), 'composer', 'after a click, the window coming back gives the message box the cursor (unchanged)');

  await click(await composerBox()); assert.equal(await focused(), 'composer');
  await scrollTo(1000);
  let before = await presses();
  await press('2', ['meta'], { settle: 250 });
  assert.equal(await presses(), before + 1, '⌘2 presses once');
  assert.equal(await snapshot(), clicked, '⌘2: the same state as a click on the pane (focus, no ring, caret in the conversation)');
  assert.equal(await top(), 1000, '⌘2 scrolls nothing');
  assert.equal(await ev(`document.querySelectorAll('.msg:hover').length`), 0, '⌘2: hover follows the real pointer (off the window here), not the press');
  const byCmd2 = await keysWork('after ⌘2');
  assert.equal(await snapshot(), clicked);
  await ev(`window.dispatchEvent(new Event('focus'))`); await pause();
  assert.equal(await focused(), 'composer', 'after ⌘2, the window coming back gives the message box the cursor, as after a click');
  await press('3', ['meta']); assert.match(await focused(), /^(bot|thread):/, '⌘3: the panel (unchanged)');
  await press('2', ['ctrl'], { settle: 200 }); await press('2', ['ctrl'], { settle: 250 });
  assert.equal(await snapshot(), clicked, 'Ctrl+2 (twice) from a panel row: the click state');
  await scrollTo(1000); assert.equal((await motion('ArrowDown', ['shift'])).distance, 120, 'and Shift+↓ pans');

  await press('1', ['meta']); assert.equal(await focused(), 'composer', '⌘1: the message box (unchanged)');
  await cdp('Input.insertText', { text: 'first line\nsecond line' }); await pause();
  await scrollTo(1000);
  await press('ArrowUp', ['shift']);
  assert.equal(await ev(`(()=>{const t=document.activeElement;return t.tagName==='TEXTAREA'&&t.selectionStart<t.selectionEnd})()`), true, 'Shift+↑ in the message box selects text');
  await press('ArrowDown', ['shift']); await pause(250);
  assert.equal(await top(), 1000, '…and Shift+↑/↓ there do not pan the conversation');
  await ev(`document.activeElement.select()`); await cdp('Input.insertText', { text: '' }); await pause();

  await press('2', ['meta'], { settle: 250 });
  await scrollTo(1000);
  await ev(`(()=>{const p=${pane};const r=p.getBoundingClientRect();const t=[...p.querySelectorAll('.msg.bot .bubble p')].find(e=>{const b=e.getBoundingClientRect();return b.top>r.top+40&&b.bottom<r.bottom-120});const g=document.createRange();g.setStart(t.firstChild,0);g.setEnd(t.firstChild,10);getSelection().removeAllRanges();getSelection().addRange(g)})()`);
  await press('ArrowDown', ['shift'], { settle: 300 });
  assert.ok(await ev(`getSelection().toString().length`) > 10, 'Shift+↓ with a dragged selection extends it');
  assert.equal(await ev('window.__prevented'), false, '…natively: the app does not take it');
  assert.equal(await top(), 1000, '…and does not pan');
  await click(spot);

  wc.setZoomFactor(1.25); await pause(400);
  await click(await composerBox()); assert.equal(await focused(), 'composer');
  await press('2', ['meta'], { settle: 250 });
  assert.equal(refused, 0, 'main took every press');
  assert.equal(await snapshot(), clicked, '⌘2 at 125%: the click state');
  const zoomed = await keysWork('after ⌘2 at 125%', 32);
  wc.setZoomFactor(1); await pause(400);

  await press('1', ['meta']);
  await press('2', ['meta'], { settle: 250 });
  assert.equal(await ev(`!!document.querySelector('[role=listbox], .panel')`), false, '⌘2: no model picker');
  await press('5', ['meta']);
  await until(`location.hash==='#/bot/alpha/config/s1'`, '⌘5 opens the panel');
  await until(`document.activeElement?.tagName==='INPUT'&&document.activeElement.closest('.panel')&&document.querySelector('[role=listbox]')`, '⌘5: the model picker is open with its search focused');
  await press('Escape'); await pause();
  await press('2', ['meta'], { settle: 250 });
  assert.equal(await snapshot(), clicked, '⌘2 with the panel open: the click state on the conversation');
  assert.equal(await ev(`!!document.querySelector('[role=listbox]')`), false, '⌘2 does not reopen the model picker');
  await press('5', ['ctrl']);
  await until(`document.querySelector('[role=listbox]')`, 'Ctrl+5 opens the picker too');
  await press('Escape'); await pause(); await press('Escape'); await pause(); await press('Escape'); await pause();
  await until(`location.hash==='#/bot/alpha/chat/s1'`, 'Escape closes the panel');

  const inert = async (label) => {
    const was = await focused(), count = await presses();
    await press('2', ['meta'], { settle: 250 });
    assert.equal(await presses(), count, `${label}: no press`);
    assert.equal(await focused(), was, `${label}: focus untouched`);
  };
  await press('1', ['meta']);
  await press(',', ['meta']); await until(`document.querySelector('.modal-bg')`, '⌘, opens settings');
  await inert('F3, settings open');
  await press('Escape'); await until(`!document.querySelector('.modal-bg')`, 'settings close');
  await press('1', ['meta']);
  await ev(`document.querySelector('.sidebar button[title="New"]').click()`);
  await until(`document.querySelector('.menu')`, 'the New menu opens');
  await inert('F3, a menu open');
  await ev(`document.querySelector('.header').click()`);
  await until(`!document.querySelector('.menu')`, 'the menu closes');
  await ev(`document.querySelector('.header-tools button[title^="Prompt"]').click()`);
  await until(`document.querySelector('.modal-bg')`, 'the Prompt dialog opens');
  await inert('F3, the Prompt dialog open');
  await press('Escape'); await until(`!document.querySelector('.modal-bg')`, 'the Prompt dialog closes');
  await ev(`(()=>{const p=${pane};const t=[...p.querySelectorAll('.msg.bot .bubble p')].find(e=>{const b=e.getBoundingClientRect(),r=p.getBoundingClientRect();return b.top>r.top+40&&b.bottom<r.bottom-160});const g=document.createRange();g.setStart(t.firstChild,0);g.setEnd(t.firstChild,12);getSelection().removeAllRanges();getSelection().addRange(g)})()`);
  await cdp('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: MOD_CTRL });
  await cdp('Input.dispatchKeyEvent', { type: 'keyUp', key: 'c', code: 'KeyC', windowsVirtualKeyCode: 67, modifiers: MOD_CTRL });
  await until(`document.activeElement?.closest?.('.annot-box')`, 'Ctrl+C opens the annotation comment box');
  await cdp('Input.insertText', { text: 'unsaved comment' }); await pause();
  await inert('F3, an annotation comment box open');
  assert.equal(await ev(`document.querySelector('.annot-box textarea')?.value`), 'unsaved comment', 'F3: the unsaved comment survives ⌘2');
  await press('Escape'); await until(`!document.querySelector('.annot-box')`, 'Escape cancels the comment box');
  await press('1', ['meta']);
  for (const mods of [['meta', 'shift'], ['meta', 'alt']]) {
    const count = await presses();
    await press('2', mods, { settle: 250 });
    assert.equal(await presses(), count, `${mods.join('+')}+2: unbound`); assert.equal(await focused(), 'composer', `${mods.join('+')}+2: unbound`);
  }
  await ev(`location.hash='#/bridges/alpha--beta'`);
  await until(`document.querySelectorAll('.transcript .msg').length===60&&!document.querySelector('.composer')`, 'the Bot threads view renders');
  await ev(`document.activeElement?.blur()`);
  await inert('F3, the Bot threads view');
  await ev(`location.hash='#/bot/beta/chat'`);
  await until(`[...document.querySelectorAll('.empty')].some(e=>e.textContent==='Choose a session.')`, 'beta shows its empty state');
  await inert('F3, no session open');

  const tab = await open(undefined);
  await tab.until(`document.querySelectorAll('.chat .transcript .msg').length===60&&document.activeElement?.closest?.('.composer')`, 'the browser tab renders');
  await tab.press('2', ['meta'], { settle: 250 });
  assert.equal(await tab.ev(`document.activeElement===document.body&&getSelection().type==='Caret'&&document.querySelector('.chat .transcript').contains(getSelection().anchorNode)`), true, 'browser tab ⌘2: nothing focused, caret in the conversation');
  await tab.ev(`document.querySelector('.chat .transcript').scrollTo({top:1000,behavior:'instant'})`); await pause(150);
  await tab.press('ArrowDown', ['shift'], { settle: 500 });
  assert.equal(await tab.ev(`document.querySelector('.chat .transcript').scrollTop`), 1000, 'browser tab, last click elsewhere: Shift+↓ follows the plain arrows, which do not reach the conversation');
  notes.push('browser tab: ⌘2 gives focus and caret only; keys reach the conversation after a click there');

  console.log(`PASS: real app in Electron ${process.versions.electron} (Chromium ${process.versions.chrome}): main.tsx with Sidebar, BotView, Chat (Transcript + Composer), BotPanel, ModelPicker; the app's preload and press. `
    + `A click on the pane leaves ${clicked}; ⌘2 and Ctrl+2 (from the message box, a panel row, twice) leave exactly that. `
    + `After a click: ↓ ${byClick.down.distance} px (${byClick.down.frames} frames), Shift+↓ ${byClick.fastDown.distance} px (${byClick.fastDown.frames} frames), held ×10 ${byClick.held.distance}/${byClick.fastHeld.distance} px. `
    + `After ⌘2: ↓ ${byCmd2.down.distance} px, Shift+↓ ${byCmd2.fastDown.distance} px, held ×10 ${byCmd2.held.distance}/${byCmd2.fastHeld.distance} px. At 125%: ↓ ${zoomed.down.distance} px, Shift+↓ ${zoomed.fastDown.distance} px. `
    + `⌘↑/⌘↓ (moveToBeginning/EndOfDocument), Page Up/Down, Home/End native after both; Shift+↑/↓ select in the message box and extend a dragged selection; ⌘5/Ctrl+5 open the model picker, ⌘2 does not; ⌘2 inert with settings, a menu, the Prompt dialog, an annotation comment box, the Bot threads view and no session; ⌘⇧2/⌥⌘2 unbound. ${notes.join('; ')}.`);
  app.exit(0);
}).catch((e) => { process.stdout.write('FAIL: ' + String(e?.stack ?? e) + '\n'); app.exit(1); });
