const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { app, BrowserWindow, ipcMain } = require('electron');
const { checkShutdownScript, runShutdownScript } = require(process.env.SHUTDOWN_MODULE);
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'basic');
app.setPath('userData', process.env.SETTINGS_PROFILE);
app.dock?.hide();
const pause = (n = 80) => new Promise((r) => setTimeout(r, n));

const stub = process.env.STUB_SCRIPT;
if (!stub || !stub.includes('myharness-vm-shutdown-electron') ) { console.error('refusing to run without the test stub'); app.exit(1); }
const stubArgs = process.env.STUB_ARGS;
let win;

app.whenReady().then(async () => {
  app.dock?.hide();
  let busy = false;
  ipcMain.handle('myharness:hostShutdownCheck', () => checkShutdownScript(stub));
  ipcMain.handle('myharness:hostShutdownRun', (_e, force) => {
    if (busy) throw new Error('A shutdown run is already in progress');
    busy = true;
    return runShutdownScript({ force: force === true, script: stub, onLine: (l) => win?.webContents.send('myharness:hostShutdownLine', l) })
      .finally(() => { busy = false; });
  });
  win = new BrowserWindow({ show: false, width: 1200, height: 900, webPreferences: { preload: process.env.SETTINGS_PRELOAD, contextIsolation: true, nodeIntegration: false, sandbox: true, backgroundThrottling: false } });
  const wc = win.webContents;
  await wc.loadURL(process.env.SETTINGS_URL + '#/settings');
  wc.debugger.attach('1.3');
  const cdp = (method, params = {}) => wc.debugger.sendCommand(method, params);
  await cdp('Emulation.setFocusEmulationEnabled', { enabled: true });
  const ev = (expression) => wc.executeJavaScript(expression, true);
  const clickAt = async (x, y) => {
    await cdp('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    for (const t of ['mousePressed', 'mouseReleased']) await cdp('Input.dispatchMouseEvent', { type: t, x, y, button: 'left', clickCount: 1 });
    await pause(250);
  };
  const clickButton = async (text) => {
    const at = await ev(`(()=>{const e=[...document.querySelectorAll('.settings-body button')].find(b=>b.textContent.trim()===${JSON.stringify(text)});if(!e)return null;const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    assert.ok(at, `the ${text} button shows`);
    await clickAt(at.x, at.y);
  };
  const until = async (expression, what) => { for (let i = 0; i < 300; i++) { if (await ev(expression).catch(() => false)) return; await pause(40); } throw new Error('timed out: ' + what + ' :: ' + String(await ev(`document.querySelector('.settings-body')?.innerText`).catch(() => null))); };
  const body = () => ev(`document.querySelector('.settings-body')?.innerText ?? ''`);
  const output = () => ev(`document.querySelector('.shutdown-output')?.innerText ?? ''`);
  const buttons = () => ev(`[...document.querySelectorAll('.settings-body button')].map(b=>({t:b.textContent.trim(),d:b.disabled}))`);

  await until(`!!document.querySelector('.settings-dialog')`, 'Settings opens');
  assert.deepEqual(await ev(`[...document.querySelectorAll('[data-settings-row]')].map(e=>e.dataset.settingsRow)`),
    ['appearance', 'connections', 'daemon', 'about', 'vm'], 'the nav rows');
  await ev(`document.querySelector('[data-settings-row="vm"]').click()`);
  await until(`document.querySelector('.settings-head strong')?.textContent==='Shutdown VM'`, 'the Shutdown VM page opens');
  await until(`[...document.querySelectorAll('.settings-body button')].some(b=>b.textContent.trim()==='Shut down VM'&&!b.disabled)`, 'the power button is enabled');
  assert.ok(!(await body()).includes('Stop anyway'), 'no Stop anyway from idle');

  await clickButton('Shut down VM');
  await until(`[...document.querySelectorAll('.settings-body button')].some(b=>b.textContent.trim()==='Stopping…'&&b.disabled)`, 'Stopping… while the script runs');
  await until(`(document.querySelector('.shutdown-output')?.innerText??'').includes('host is Running.')`, 'streamed output shows');

  await until(`(document.querySelector('.settings-body')?.innerText??'').includes('Refused')`, 'the refusal shows');
  assert.ok((await output()).includes('busy: first-bot/sess-one'), 'the script refusal text streamed');
  await until(`(document.querySelector('.shutdown-busy')?.innerText??'').includes('first-bot/sess-one')`, 'the busy turn is listed');
  await until(`[...document.querySelectorAll('.settings-body button')].some(b=>b.textContent.trim()==='Stop anyway')`, 'Stop anyway appears after a refusal');
  assert.equal(readFileSync(stubArgs, 'utf8').split('\n').filter(Boolean).join('\n'), '', 'the plain press never passed --force');

  await clickButton('Stop anyway');
  await until(`[...document.querySelectorAll('.settings-body button')].some(b=>b.textContent.trim()==='Stopping…'&&b.disabled)`, 'the forced run shows Stopping…');
  await until(`(document.querySelector('.settings-body')?.innerText??'').includes('Stopped.')`, 'Stopped shows');
  assert.ok((await body()).includes('The Mac can be shut down now.'), 'the Mac-can-shut-down line shows');
  const order = await output();
  assert.ok(order.indexOf('host is Running.') < order.indexOf('daemon: up, no turn is running.'), 'output kept its order');
  assert.ok(order.includes('host is Stopped (the stop took 3 s).'), 'the final line streamed');
  assert.equal(readFileSync(stubArgs, 'utf8').split('\n').filter(Boolean).join('\n'), '--force', 'only Stop anyway passed --force');
  await until(`![...document.querySelectorAll('.settings-body button')].some(b=>b.textContent.trim()==='Stop anyway')`, 'Stop anyway is gone after the stop');
  assert.ok((await body()).includes('not reachable'), 'the page says losing the daemon is expected');

  console.log('PASS: Shutdown VM ran only on a press, streamed output, refused with the busy turns, and only Stop anyway forced');
  app.exit(0);
}).catch((e) => { console.error(e); app.exit(1); });
