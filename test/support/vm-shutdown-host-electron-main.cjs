const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const Module = require('node:module');
const real = require('electron');
const { app, BrowserWindow } = real;
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'basic');
app.setPath('appData', process.env.HOST_APPDATA);
app.dock?.hide();
const { HOST_DAEMON: daemon, HOST_OTHER: other, HOST_MAIN: mainPath, HOST_PRELOAD: preload, STUB_SCRIPT: stub, STUB_ARGS: argsFile } = process.env;
const pause = (n) => new Promise((r) => setTimeout(r, n));

if (!stub || !stub.includes('myharness-vm-shutdown-host')) { console.error('refusing to run without the test stub'); app.exit(1); }

const did = [];
const notes = [];
let trayMenu;
const fakes = {
  shell: { openExternal: async (u) => { did.push(['openExternal', u]); } },
  dialog: { showErrorBox: (title, message) => { did.push(['showErrorBox', message]); } },
  Notification: class { constructor(o) { this.o = o; notes.push(this); } on(_name, fn) { this.click = fn; } show() {} },
  Tray: class { constructor() {} setToolTip() {} setContextMenu(m) { trayMenu = m; } on() {} },
  BrowserWindow: class extends BrowserWindow { show() {} maximize() {} },
};
const electron = new Proxy(real, { get: (target, prop) => (prop in fakes ? fakes[prop] : Reflect.get(target, prop)) });
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };

const failures = [];
const check = async (label, fn) => { try { await fn(); if (process.env.HOST_TRACE) console.error(`ok ${label}`); } catch (e) { failures.push(`${label}: ${e.message.split('\n').slice(0, 6).join(' ')}`); } };
const entries = (prefix) => readFileSync(argsFile, 'utf8').split('\n').filter((l) => l.startsWith(prefix));
const runs = () => entries('run:');
const ended = () => entries('end:');

app.whenReady().then(async () => {
  app.dock?.hide();
  require(mainPath);
  let win;
  for (let i = 0; i < 400 && !win; i++) { await pause(50); win = BrowserWindow.getAllWindows()[0]; }
  assert.ok(win, 'the app window did not open');
  const wc = win.webContents;
  const ev = (expression) => wc.executeJavaScript(expression, true);
  const until = async (what, fn, ms = 20000) => { for (let t = 0; t < ms; t += 100) { if (await Promise.resolve(fn()).catch(() => false)) return; await pause(100); } throw new Error('timed out: ' + what + ' :: ' + String(await body().catch(() => '')) + ' :: url ' + wc.getURL()); };
  const callOn = (w, fn, ...args) => w.executeJavaScript(`Promise.resolve().then(() => window.myharness.${fn}(...${JSON.stringify(args)})).then((v) => ({ ok: true, v }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`, true);
  const body = () => ev(`document.querySelector('.settings-body')?.innerText ?? ''`).catch(() => '');
  const output = () => ev(`document.querySelector('.shutdown-output')?.innerText ?? ''`).catch(() => '');
  const button = (text) => ev(`[...document.querySelectorAll('.settings-body button')].some(b=>b.textContent.trim()===${JSON.stringify(text)})`);
  const onApp = () => wc.getURL().startsWith(daemon) && !wc.isLoading();

  await until('the app page', () => onApp());
  assert.deepEqual(did.filter((d) => d[0] === 'showErrorBox'), [], 'the app showed an error');

  await ev(`window.dispatchEvent(new KeyboardEvent('keydown', { key: ',', metaKey: true, bubbles: true })); 'ok'`);
  await until('Settings opens', async () => !!(await ev(`!!document.querySelector('.settings-dialog')`)));
  await check('the Shutdown VM section and its check are the Host app\'s own', async () => {
    assert.deepEqual(await ev(`[...document.querySelectorAll('[data-settings-row]')].map(e=>e.dataset.settingsRow)`), ['appearance', 'connections', 'daemon', 'about', 'vm'], 'the nav rows');
    assert.deepEqual(JSON.parse(await ev(`JSON.stringify(Object.keys(window.myharness).sort())`)), ['copyImageAt', 'copyVmPath', 'hostShutdown', 'hostShutdownCheck', 'notify', 'onHostShutdownLine', 'onPathOpenResult', 'openVmPath', 'pressPane', 'retryTunnel', 'saveConversation', 'zoomFactor'], 'the preload bridge');
    const r = await callOn(wc, 'hostShutdownCheck');
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(r.v, { ok: true, script: stub });
  });
  await ev(`document.querySelector('[data-settings-row="vm"]').click(); 'ok'`);
  await until('the Shutdown VM page opens', async () => (await ev(`document.querySelector('.settings-head strong')?.textContent`)) === 'Shutdown VM');
  await until('the power button is enabled', async () => !!(await button('Shut down VM')) && !(await ev(`[...document.querySelectorAll('.settings-body button')].some(b=>b.textContent.trim()==='Shut down VM'&&b.disabled)`)));

  await check('notify reaches the Host shell\'s notification handler', async () => {
    const r = await callOn(wc, 'notify', 'Hi', 'there', '#/bot/solo');
    assert.equal(r.ok, true, r.message);
  });
  assert.equal(notes.length, 1, 'one notification was made');
  assert.equal(notes[0].o.title, 'My Harness: Hi');

  await ev(`[...document.querySelectorAll('.settings-body button')].find(b=>b.textContent.trim()==='Shut down VM').click(); 'ok'`);
  await until('Stopping… while the script runs', async () => (await body()).includes('Stopping…'));
  await until('the refusal shows', async () => (await body()).includes('Refused'));
  await check('the refusal names the busy turn and offers Stop anyway', async () => {
    assert.ok((await output()).includes('busy: first-bot/sess-one'), 'the script refusal text streamed');
    assert.ok((await body()).includes('first-bot/sess-one'), 'the busy turn is listed');
    await until('Stop anyway appears', async () => !!(await button('Stop anyway')));
    assert.deepEqual(runs(), ['run:plain'], 'the plain press ran the stub once, with no --force');
  });

  await ev(`[...document.querySelectorAll('.settings-body button')].find(b=>b.textContent.trim()==='Stop anyway').click(); 'ok'`);
  await until('the forced run shows Stopping…', async () => (await body()).includes('Stopping…'));
  await until('Stopped shows', async () => (await body()).includes('Stopped.'));
  await check('the forced run settled on the page', async () => {
    const order = await output();
    assert.ok(order.indexOf('host is Running.') < order.indexOf('stopping host'), 'output kept its order');
    assert.ok(order.includes('host is Stopped (the stop took 3 s).'), 'the final line streamed');
    assert.ok((await body()).includes('The Mac can be shut down now.'), 'the Mac-can-shut-down line shows');
    assert.equal(!!(await button('Stop anyway')), false, 'Stop anyway is gone after the stop');
    assert.deepEqual(runs(), ['run:plain', 'run:--force'], 'only Stop anyway passed --force');
  });

  const navs = [];
  wc.on('did-navigate', (_e, url) => navs.push(url));
  wc.on('did-navigate-in-page', (_e, url) => navs.push(url));
  void callOn(wc, 'hostShutdown', true).catch(() => {});
  await until('the second forced run streams', async () => (((await output()) || '').match(/stopping host/g) || []).length >= 2);
  const urlMidRun = wc.getURL();
  navs.length = 0;
  notes[0].click();
  await check('a notification click mid-run does not navigate the window away', async () => {
    await pause(1200);
    assert.deepEqual(navs, [], 'the window navigated mid-run: ' + navs.join(', '));
    assert.equal(wc.getURL(), urlMidRun, 'the window stayed on the run page');
    assert.ok((((await output()) || '').match(/stopping host/g) || []).length >= 2, 'the streamed output survived the click');
  });
  await check('a second run while one is going is refused', async () => {
    const r = await callOn(wc, 'hostShutdown', false);
    assert.equal(r.ok, false, 'the second run was accepted');
    assert.match(r.message, /already in progress/);
  });
  await until('the forced run settles', () => ended().length === 3);
  await until('the held connect runs after the settle', () => navs.some((u) => u === daemon + '/#/bot/solo'));
  await until('the app routes on to the bot session', () => /\/#\/bot\/solo\/chat\/[0-9a-f-]{36}/.test(wc.getURL()));
  assert.deepEqual(runs(), ['run:plain', 'run:--force', 'run:--force'], 'the busy refusal ran nothing');

  navs.length = 0;
  void callOn(wc, 'hostShutdown', true).catch(() => {});
  await until('the third forced run starts', () => runs().length === 4);
  await wc.loadURL(other + '/page');
  await check('a no-hash connect mid-run is held, not dropped', async () => {
    await pause(1200);
    assert.equal(wc.getURL(), other + '/page', 'still off-origin while the run is in flight (not pulled back, not stranded by a dropped connect)');
    assert.deepEqual(navs, [other + '/page'], 'nothing but the forced load happened: ' + navs.join(', '));
  });
  await until('the third forced run settles', () => ended().length === 4);
  await until('the held no-hash connect brings the window home after the settle', () => wc.getURL().startsWith(daemon));

  const stranger = async (name, url) => {
    const w = new BrowserWindow({ show: false, webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await w.loadURL(url);
    assert.equal(await w.webContents.executeJavaScript(`typeof window.myharness`), 'object', name + ' has the preload');
    return w.webContents;
  };
  const foreign = await stranger('a foreign page', other + '/page');
  const second = await stranger('a second window on the daemon\'s origin', daemon + '/health');
  for (const [name, w] of [['a foreign page', foreign], ['a second window on the daemon\'s origin', second]]) {
    for (const [fn, args] of [['hostShutdownCheck', []], ['hostShutdown', [true]], ['hostShutdown', ['--force']]]) {
      await check(`${fn}(${JSON.stringify(args)}) from ${name} is refused`, async () => {
        const r = await callOn(w, fn, ...args);
        assert.equal(r.ok, false, `${fn} from ${name} was accepted`);
        assert.match(r.message, /Untrusted .* sender/);
      });
    }
  }
  assert.deepEqual(runs(), ['run:plain', 'run:--force', 'run:--force', 'run:--force'], 'no stranger ran the script');
  assert.deepEqual(ended().map((l) => l.slice(4)), runs().map((l) => l.slice(4)), 'every run the stub started also settled');
  assert.deepEqual(did.filter((d) => d[0] === 'showErrorBox' || d[0] === 'openExternal'), [], 'the app showed an error or opened something');

  if (failures.length) { console.log('FAILED:\n' + failures.map((f) => '  - ' + f).join('\n')); app.exit(1); return; }
  console.log('PASS: myharness runs the Shutdown VM section with its own bridge (row, check, press, refusal, Stop anyway), holds mid-run connects (with a hash or without) until the run settles, refuses a second run and any sender but its own window on the daemon origin, and only ever ran the stub');
  app.exit(0);
}).catch((err) => { console.error(err && err.stack || err); app.exit(1); });
