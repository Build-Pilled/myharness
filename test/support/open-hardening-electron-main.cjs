const assert = require('node:assert/strict');
const Module = require('node:module');
const { realpathSync } = require('node:fs');
const { pathToFileURL } = require('node:url');
const { join } = require('node:path');
const real = require('electron');
const { app, BrowserWindow } = real;
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'basic');
app.setPath('appData', process.env.OPEN_PROFILE);
app.dock?.hide();
const { OPEN_DAEMON: daemon, OPEN_OTHER: other, OPEN_CONTROL: control, OPEN_HOME: home, OPEN_OUTSIDE: outside, OPEN_PRELOAD: preload } = process.env;
const realHome = realpathSync(home);
const pause = (n) => new Promise((r) => setTimeout(r, n));

const did = [];
const fakes = {
  shell: {
    openPath: async (p) => { did.push(['openPath', p]); return ''; },
    showItemInFolder: (p) => { did.push(['showItemInFolder', p]); },
    openExternal: async (u) => { did.push(['openExternal', u]); },
  },
  dialog: {
    showOpenDialog: async () => { did.push(['showOpenDialog']); return { canceled: true, filePaths: [] }; },
    showErrorBox: (title, message) => { did.push(['showErrorBox', message]); },
  },
  Notification: class { constructor(o) { did.push(['Notification', o.title]); } on() {} show() {} },
  Tray: class { setToolTip() {} setContextMenu() {} on() {} },
  BrowserWindow: class extends BrowserWindow { show() {} maximize() {} },
};
const electron = new Proxy(real, { get: (target, prop) => (prop in fakes ? fakes[prop] : Reflect.get(target, prop)) });
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };

const failures = [];
const check = async (label, fn) => { try { await fn(); } catch (e) { failures.push(`${label}: ${e.message.split("\n").slice(0, 8).join(" ")}`); } };
const since = (mark) => did.slice(mark);

app.whenReady().then(async () => {
  app.dock?.hide();
  require(process.env.OPEN_MAIN);
  let win;
  for (let i = 0; i < 200 && !win; i++) {
    await pause(50);
    win = BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().startsWith(daemon) && !w.webContents.isLoading());
  }
  assert.ok(win, 'the app window did not open on the daemon');
  app.dock?.hide();
  const wc = win.webContents;
  const ev = (w, expression) => w.executeJavaScript(expression, true);
  const call = (w, fn, ...args) => ev(w, `Promise.resolve().then(() => window.myharness.${fn}(...${JSON.stringify(args)})).then((v) => ({ ok: true, v }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`);
  const refuses = async (w, fn, ...args) => {
    const mark = did.length;
    const r = await call(w, fn, ...args);
    assert.equal(r.ok, false, `${fn}(${JSON.stringify(args)}) was accepted: ${JSON.stringify(did.slice(mark))}`);
    assert.deepEqual(since(mark), [], `${fn}(${JSON.stringify(args)}) reached the system`);
  };

  await check('paired app has no local filesystem or directory-picker APIs',async()=>{
    for(const name of ['openInEditor','reveal','pickDirectory','clientFiles']) assert.equal(await ev(wc,`typeof window.myharness.${name}`),'undefined');
  });
  for (const bad of ['', 'a\0b', 'file:///a%00b', 'file://evil.example/etc/hosts', '../outside/notes.txt', outside, 123, null, {}, ['skills']]) {
    for(const fn of ['openVmPath','copyVmPath']) await check(`${fn} refuses ${JSON.stringify(bad)}`,()=>refuses(wc,fn,bad));
  }
  const link = async (w, href) => {
    await ev(w, `(() => { const a = document.createElement('a'); a.href = ${JSON.stringify(href)}; a.setAttribute('target', '_blank'); document.body.append(a); a.click(); a.remove(); })()`);
    await pause(150);
  };
  for (const href of ['https://example.com/a?b=1','http://example.com/','HTTPS://EXAMPLE.COM/upper']) {
    await check(`link ${href} goes to the system`, async () => {
      const mark = did.length;
      await link(wc, href);
      assert.deepEqual(since(mark), [['openExternal', new URL(href).href]]);
    });
  }
  for (const href of ['mailto:a@example.com','vscode://file/etc/hosts:3','slack://channel?team=T1&id=C1','ftp://example.com/','javascript:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'JaVaScRiPt:alert(1)', 'javascript:void(document.title=1)']) {
    await check(`link ${JSON.stringify(href)} runs nothing`, async () => {
      const mark = did.length;
      await link(wc, href);
      assert.deepEqual(since(mark), []);
      assert.notEqual(await ev(wc, 'document.title'), '1');
    });
  }
  for(const href of ['file:///etc/hosts',pathToFileURL(join(outside,'notes.txt')).href]) await check('outside file link never opens on the Mac',async()=>{
    const mark=did.length;await link(wc,href);assert.deepEqual(since(mark),[]);
  });
  await check('file: link to another host is not opened', async () => {
    const mark = did.length;
    await link(wc, 'file://evil.example' + join(outside, 'notes.txt'));
    await pause(150);
    assert.deepEqual(since(mark), []);
  });
  await check('window.open of a file: url from script opens nothing the main process was not asked for', async () => {
    const mark = did.length;
    await ev(wc, `window.open('file:///Applications/Calculator.app'); undefined`);
    await pause(200);
    assert.ok(since(mark).every(([sys]) => sys !== 'openPath' && sys !== 'openExternal'), JSON.stringify(since(mark)));
  });
  await check('window.open of an https url opens in the browser, never in the app', async () => {
    const mark = did.length;
    await ev(wc, `window.open('https://example.com/w'); undefined`);
    await pause(150);
    assert.deepEqual(since(mark), [['openExternal', 'https://example.com/w']]);
    assert.equal(BrowserWindow.getAllWindows().length, 1, 'no second window');
  });

  const pagesBefore = Number(await (await fetch(control)).text());
  const stays = async (what, expression) => {
    await check(`${what} does not leave the daemon's origin`, async () => {
      await ev(wc, expression).catch(() => {});
      await pause(500);
      assert.ok(wc.getURL().startsWith(daemon), `the window is on ${wc.getURL()}`);
    });
  };
  await stays('location.href = a foreign page', `location.href = ${JSON.stringify(other + '/page')}; undefined`);
  await stays('a link without a target', `(() => { const a = document.createElement('a'); a.href = ${JSON.stringify(other + '/page')}; document.body.append(a); a.click(); })()`);
  await stays('location.assign(file:)', `location.assign('file:///etc/hosts'); undefined`);
  await stays('a form post', `(() => { const f = document.createElement('form'); f.method = 'post'; f.action = ${JSON.stringify(other + '/page')}; document.body.append(f); f.submit(); })()`);
  await check('a redirect from the daemon\'s origin to a foreign page is not followed', async () => {
    real.session.defaultSession.webRequest.onBeforeRequest({ urls: [daemon + '/redirect-away'] }, (details, cb) => cb({ redirectURL: other + '/page' }));
    await ev(wc, `location.href = '/redirect-away'; undefined`).catch(() => {});
    await pause(700);
    assert.ok(wc.getURL().startsWith(daemon), `the window is on ${wc.getURL()}`);
  });
  await check('the foreign origin was never asked for a page', async () => {
    assert.equal(Number(await (await fetch(control)).text()), pagesBefore);
  });
  await check('a page of the daemon\'s origin can still be opened (positive control)', async () => {
    await ev(wc, `location.href = ${JSON.stringify(daemon + '/health')}; undefined`);
    await pause(700);
    assert.equal(wc.getURL(), daemon + '/health');
    assert.equal(await ev(wc, 'typeof window.myharness.openVmPath'), 'function', 'paired preload survives navigation');
  });

  const stranger = async (name, url) => {
    const w = new BrowserWindow({ show: false, webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true } });
    await w.loadURL(url);
    assert.equal(await ev(w.webContents, `typeof window.myharness`), 'object', name + ' has the preload');
    return w.webContents;
  };
  const foreign = await stranger('a foreign page', other + '/page');
  const second = await stranger('a second window on the daemon\'s origin', daemon + '/health');
  for (const [name, w] of [['a foreign page', foreign], ['a second window on the daemon\'s origin', second]]) {
    for (const [fn, args] of [['openVmPath', ['skills']], ['copyVmPath', ['skills']], ['notify', ['t', 'b', '#x']],
      ['clientFiles', [{}]], ['saveConversation', ['a.html', '<!doctype html>']], ['pressPane', [10, 10]]]) {
      await check(`${fn} from ${name} is refused`, () => refuses(w, fn, ...args));
    }
  }
  await check('notify from the app window shows the notification', async () => {
    const mark = did.length;
    assert.equal((await call(wc, 'notify', 'Hi', 'there', '#x')).ok, true);
    assert.deepEqual(since(mark), [['Notification', 'My Harness: Hi']]);
  });
  assert.deepEqual(did.filter((d) => d[0] === 'showErrorBox'), [], 'the app showed an error');

  if (failures.length) { console.log('FAILED:\n' + failures.map((f) => '  - ' + f).join('\n')); app.exit(1); return; }
  console.log('PASS: links open in the Mac\'s handler for their scheme, javascript: excepted; no local filesystem API is exposed and outside-home file links are refused; the window cannot leave the daemon origin; every handler refuses a sender that is not the app window on that origin');
  app.exit(0);
}).catch((err) => { console.error(err && err.stack || err); app.exit(1); });
