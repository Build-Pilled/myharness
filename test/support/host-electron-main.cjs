const assert = require('node:assert/strict');
const Module = require('node:module');
const real = require('electron');
const { app, BrowserWindow } = real;
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'basic');
app.setPath('appData', process.env.HOST_APPDATA);
app.dock?.hide();
const { HOST_DAEMON: daemon, HOST_OTHER: other, HOST_CONTROL: control, HOST_PRELOAD: preload, HOST_RUN: mode } = process.env;
const pause = (n) => new Promise((r) => setTimeout(r, n));
const NAME = 'My Harness', HOME_ON_VM = process.env.HOST_VM_HOME, USER_HOME_ON_VM = process.env.HOST_VM_USER_HOME;

const did = [];
const fakes = {
  shell: {
    openPath: async (p) => { did.push(['openPath', p]); return ''; },
    showItemInFolder: (p) => { did.push(['showItemInFolder', p]); },
    openExternal: async (u) => { did.push(['openExternal', u]); if (u.startsWith('vscode:')) throw new Error('Test intercept: no external launch'); },
  },
  dialog: {
    showOpenDialog: async () => { did.push(['showOpenDialog']); return { canceled: true, filePaths: [] }; },
    showErrorBox: (title, message) => { did.push(['showErrorBox', message]); },
  },
  Notification: class { constructor(o) { did.push(['Notification', o.title]); } on() {} show() {} },
  Tray: class { constructor() { did.push(['Tray']); } setToolTip(t) { did.push(['tooltip', t]); } setContextMenu(m) { trayMenu = m; } on() {} },
  BrowserWindow: class extends BrowserWindow { show() {} maximize() {} },
};
let trayMenu;
const electron = new Proxy(real, { get: (target, prop) => (prop in fakes ? fakes[prop] : Reflect.get(target, prop)) });
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };

const failures = [];
const t0 = Date.now();
const check = async (label, fn) => { try { await fn(); if (process.env.HOST_TRACE) console.error(`${Date.now() - t0} ok ${label}`); } catch (e) { if (process.env.HOST_TRACE) console.error(`${Date.now() - t0} FAIL ${label}`); failures.push(`${label}: ${e.message.split("\n").slice(0, 8).join(" ")}`); } };
const since = (mark) => did.slice(mark);
const step = async (name, cmd) => { const r = await fetch(`${control}/${name}${cmd === undefined ? '' : '?cmd=' + encodeURIComponent(cmd)}`); if (!r.ok) throw new Error(`${name}: ${await r.text()}`); return r.text(); };
const PAIR_LINE = `( umask 077; d="$HOME/Library/Application Support/myharness"; mkdir -p "$d" || exit 1; f="$d/owner-token"; ssh myharness-ssh cat /home/myharness-user/.myharness-home/secrets/owner-token > "$f.new" && mv "$f.new" "$f" || { rm -f "$f.new"; exit 1; } )`;
const until = async (what, fn, ms = 12000) => { for (let t = 0; t < ms; t += 100) { if (await fn()) return; await pause(100); } throw new Error(`timed out waiting for ${what}`); };

app.whenReady().then(async () => {
  app.dock?.hide();
  require(process.env.HOST_MAIN);
  let win;
  for (let i = 0; i < 200 && !win; i++) { await pause(50); win = BrowserWindow.getAllWindows()[0]; }
  assert.ok(win, 'the app window did not open');
  const wc = win.webContents;
  const ev = (w, expression) => w.executeJavaScript(expression, true);
  const text = () => ev(wc, 'document.body && document.body.innerText').catch(() => '');
  const showing = (re) => until(`the window to say ${re}`, async () => re.test(await text()));
  const call = (w, fn, ...args) => ev(w, `Promise.resolve().then(() => window.myharness.${fn}(...${JSON.stringify(args)})).then((v) => ({ ok: true, v }), (e) => ({ ok: false, message: String((e && e.message) || e) }))`);
  const refuses = async (w, fn, ...args) => {
    const mark = did.length;
    const before = await real.clipboard.readText();
    const r = await call(w, fn, ...args);
    assert.equal(r.ok, false, `${fn}(${JSON.stringify(args)}) was accepted: ${JSON.stringify(did.slice(mark))}`);
    assert.deepEqual(since(mark), [], `${fn}(${JSON.stringify(args)}) reached the system`);
    assert.equal(await real.clipboard.readText(), before, 'refused call leaves clipboard unchanged');
  };
  const onApp = () => wc.getURL().startsWith(daemon) && !wc.isLoading();

  if (mode === 'states') {
    await check('nothing answers: "host is not running"', async () => {
      await showing(/host is not running/);
      assert.match(await text(), /does not start it/);
      assert.equal(win.getTitle(), NAME);
      await pause(1500);
      assert.equal(await step('port-open'), 'closed', 'the app started something on the daemon\'s port');
      assert.doesNotMatch(await text(), /\bstart\b.*button/i);
      assert.equal(await ev(wc, `document.querySelectorAll('button, a[href], input').length`), 0, 'the notice has nothing to click');
    });
    await check('the notice page cannot make the main process do anything', async () => {
      for (const fn of ['copyVmPath', 'openVmPath', 'notify', 'saveConversation', 'pressPane', 'hostShutdownCheck']) await refuses(wc, fn, ...(fn === 'notify' ? ['t', 'b', '#x'] : fn === 'saveConversation' ? ['a.html', '<!doctype html>'] : fn === 'pressPane' ? [5, 5] : fn === 'hostShutdownCheck' ? [] : [HOME_ON_VM]));
    });
    assert.equal(await step('start-daemon'), 'started');
    await check('answers, no token yet: "not paired", with the one line to run', async () => {
      await showing(/is not paired/);
      assert.match(await text(), /there is no owner token file yet/);
      assert.equal(await ev(wc, `document.querySelector('code[data-pair]').textContent`), PAIR_LINE);
    });
    await step('wrong-token');
    await check('answers but refuses the token: says so, with the same line', async () => { await showing(/refused the owner token/); assert.equal(await ev(wc, `document.querySelector('code[data-pair]').textContent`), PAIR_LINE); });
    await step('loose-token');
    await check('a token file broader than 0600 is not used and not repaired; the window says how to fix it', async () => {
      await showing(/is not paired/);
      const fix = /chmod 600 "[^"]+"/.exec(await text());
      assert.ok(fix, 'the window gives the chmod command: ' + await text());
      await pause(3500);
      assert.match(await text(), /is not paired/, 'still not repaired by the app');
      await step('sh', fix[0]);
      await showing(/refused the owner token/);
    });
  } else {
    await check('with the Mac myharness home within reach and no token of its own: "not paired"', async () => { await showing(/is not paired/); });
  }
  await step('sh', await ev(wc, `document.querySelector('code[data-pair]').textContent`));
  await until('the app page', async () => onApp(), 12000);
  assert.deepEqual(did.filter((d) => d[0] === 'showErrorBox'), [], 'the app showed an error');

  if (mode === 'decoy') {
    await check('the page is the daemon\'s, with the token it was paired with', async () => {
      assert.match(await ev(wc, `fetch('/bots').then((r) => r.status).then(String)`), /200/);
      assert.deepEqual(JSON.parse(await step('decoy-hits')), [], 'the decoy Mac daemon was asked');
    });
    if (failures.length) { console.log('FAILED:\n' + failures.map((f) => '  - ' + f).join('\n')); app.exit(1); return; }
    console.log('PASS: with a Mac myharness home (daemon.json, owner token, a server) in reach, myharness asked only its own daemon, with its own token');
    app.exit(0);
    return;
  }

  await check('the pair line run while ssh fails (the VM is stopped) leaves a working token alone, and no stray file', async () => {
    const r = JSON.parse(await step('sh-failing', PAIR_LINE));
    assert.deepEqual({ kept: r.kept, leftovers: r.leftovers }, { kept: true, leftovers: [] });
    assert.notEqual(r.status, 0, 'the line reports the failure');
    assert.match(await ev(wc, `fetch('/bots').then((r) => r.status).then(String)`), /200/, 'the app still has its token');
  });
  await check('the page is served by the VM daemon with the paired token (fetch, EventSource)', async () => {
    assert.match(await ev(wc, `fetch('/bots').then((r) => r.status).then(String)`), /200/);
    assert.equal(await ev(wc, `new Promise((resolve) => { const s = new EventSource('/events'); s.onopen = () => { s.close(); resolve('open'); }; s.onerror = () => { s.close(); resolve('error'); }; setTimeout(() => resolve('timeout'), 5000); })`), 'open');
    assert.equal(await ev(wc, `fetch('/bots', { headers: { authorization: 'Bearer something-the-page-made-up' } }).then((r) => r.status)`), 200, 'a header the page sets is replaced');
  });
  await check('the window\'s title stays the app\'s', async () => {
    await ev(wc, `document.title = 'something else'; undefined`);
    await pause(200);
    assert.equal(win.getTitle(), NAME);
  });
  await check('window.myharness has exactly the functions of this app: no reveal, no pickDirectory, no clientFiles', async () => {
    assert.deepEqual(JSON.parse(await ev(wc, `JSON.stringify(Object.keys(window.myharness).sort())`)), ['copyImageAt', 'copyVmPath', 'hostShutdown', 'hostShutdownCheck', 'notify', 'onHostShutdownLine', 'onPathOpenResult', 'openVmPath', 'pressPane', 'retryTunnel', 'saveConversation', 'zoomFactor']);
    assert.equal(await ev(wc, `typeof window.myharness.clientFiles + typeof window.myharness.reveal + typeof window.myharness.pickDirectory + typeof window.myharness.openInEditor`), 'undefinedundefinedundefinedundefined');
    assert.equal(await ev(wc, `document.body.innerText.includes('Choose…') || [...document.querySelectorAll('button')].some((b) => /^(Reveal|Choose…)$/.test(b.textContent))`), false);
  });
  await check('recovery files go to the daemon over POST /app-outbox', async () => {
    const r = await ev(wc, `(async () => {
      const scope = 'solo/s1', id = crypto.randomUUID();
      const post = (body) => fetch('/app-outbox', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
      await post({ scope, action: 'put', item: { id, scope, text: 'hello', files: [] } });
      return JSON.stringify((await post({ scope, action: 'read' })).inputs.map((i) => i.text));
    })()`);
    assert.equal(r, '["hello"]');
    assert.deepEqual(JSON.parse(await step('outbox')), ['solo%2Fs1.json']);
  });
  await check('the tray menu has no Reveal; the tray and notifications carry the name', async () => {
    assert.ok(trayMenu, 'there is a tray menu');
    const labels = trayMenu.items.map((i) => i.label).filter(Boolean);
    assert.deepEqual(labels, [`Open ${NAME}`, `Run ${NAME} at login`, 'Quit (the host keeps running)']);
    assert.ok(did.some((d) => d[0] === 'tooltip' && d[1] === NAME));
  });

  await check('Host Shared skills and file open failures show only the notice, never inline IPC errors', async () => {
    await ev(wc, `document.querySelector('button[title="Configuration"]').click()`);
    await until('the bot panel', async () => ev(wc, `!!document.querySelector('aside.panel [data-section=skills]')`));
    await ev(wc, `document.querySelector('aside.panel [data-section=skills]').click()`);
    await until('the Shared skills open button', async () => ev(wc, `[...document.querySelectorAll('aside.panel .card button')].some(b => b.textContent === 'Open in VS Code')`));
    await ev(wc, `[...document.querySelectorAll('aside.panel .card button')].find(b => b.textContent === 'Open in VS Code').click()`);
    await until('the Shared skills failure notice', async () => ev(wc, `!!document.querySelector('.path-open-notice.is-error')`));
    await pause(100);
    assert.equal(await ev(wc, `document.querySelectorAll('aside.panel .card .problems').length`), 0, 'Shared skills must not duplicate the failure inline');
    assert.doesNotMatch(await text(), /Error invoking remote method|myharness:openVmPath/);
    await until('the Shared skills notice to clear', async () => ev(wc, `!document.querySelector('.path-open-notice')`), 6000);
    await ev(wc, `document.querySelector('aside.panel [data-section=system]').click()`);
    await until('the file open button', async () => ev(wc, `!!document.querySelector('aside.panel .toolbar button[title="Open in the connected VS Code window"]')`));
    await ev(wc, `document.querySelector('aside.panel .toolbar button[title="Open in the connected VS Code window"]').click()`);
    await until('the file failure notice', async () => ev(wc, `!!document.querySelector('.path-open-notice.is-error')`));
    await pause(100);
    assert.equal(await ev(wc, `document.querySelectorAll('aside.panel .problems').length`), 0, 'file view must not duplicate the failure inline');
    assert.doesNotMatch(await text(), /Error invoking remote method|myharness:openVmPath/);
    await ev(wc, `document.querySelector('button[title="Configuration"]').click()`);
  });

  const outsideHarness = `${USER_HOME_ON_VM}/projects/Outside note.md`;
  const cases = [
    ['the VM user home', USER_HOME_ON_VM, USER_HOME_ON_VM],
    ['a file outside harness data but inside VM user home', outsideHarness, outsideHarness],
    ['a sibling of the harness data directory', `${HOME_ON_VM}x/y`, `${HOME_ON_VM}x/y`],
    ['a folder of the home', 'skills', `${HOME_ON_VM}/skills`],
    ['a file of the home', 'bots/solo/bot.toml', `${HOME_ON_VM}/bots/solo/bot.toml`],
    ['the home itself', '.', `${HOME_ON_VM}`],
    ['an absolute path under the home', `${HOME_ON_VM}/bots/solo/bot.toml`, `${HOME_ON_VM}/bots/solo/bot.toml`],
    ['an absolute path, trailing slash', `${HOME_ON_VM}/skills/`, `${HOME_ON_VM}/skills`],
    ['a name with a space and a hash', 'skills/a b#c.md', `${HOME_ON_VM}/skills/a b#c.md`],
    ['a name with ? and %', 'skills/q?x%y.md', `${HOME_ON_VM}/skills/q?x%y.md`],
    ['a file: URL', `file://${HOME_ON_VM}/skills/a%20b.md`, `${HOME_ON_VM}/skills/a b.md`],
    ['a file: URL on localhost', `file://localhost${HOME_ON_VM}/skills`, `${HOME_ON_VM}/skills`],
    ['a file: URL, upper case scheme', `FILE://${HOME_ON_VM}/skills`, `${HOME_ON_VM}/skills`],
    ['a name with a space', ' ', `${HOME_ON_VM}/ `],
    ['a file name with a colon', 'notes:2024.md', `${HOME_ON_VM}/notes:2024.md`],
    ['an absolute path whose later part has a colon', `${HOME_ON_VM}/skills/a:b.md`, `${HOME_ON_VM}/skills/a:b.md`],
  ];
  for (const [what, input, path] of cases) {
    await check(`copyVmPath: ${what}`, async () => {
      const mark = did.length;
      const r = await call(wc, 'copyVmPath', input);
      assert.equal(r.ok, true, r.message);
      assert.equal(r.v, undefined);
      assert.deepEqual(since(mark), [], 'copy opens nothing');
      assert.equal(await real.clipboard.readText(), path);
    });
  }
  for(const input of [`${USER_HOME_ON_VM}-other/file`,`file://${USER_HOME_ON_VM}/%2e%2e/outside`]) await check('outside VM-user-home copy is refused',()=>refuses(wc,'copyVmPath',input));
  const bad = ['', 'a\0b', 'a\nb', 'a\\b', '..', '../x', 'skills/../../etc/passwd', 'skills/..', '/', '/etc/hosts', '/home/myharness-user-other/file',
    `${HOME_ON_VM}/../.ssh/x`, `${HOME_ON_VM}/skills/../../.ssh`, '/Users/person/.myharness/skills', 'C:\\x',
    'file:///etc/hosts', `file:///etc${HOME_ON_VM}/skills`, `file://evil.example${HOME_ON_VM}/skills`, `file://${HOME_ON_VM}/a%2Fb`, `file://${HOME_ON_VM}/a%2fb`, `file://${HOME_ON_VM}/a%00b`, `file://${HOME_ON_VM}/%5c..`,
    'file:', 'file://', 'x'.repeat(5000), 123, null, undefined, {}, { toString: 'x' }, ['skills'], true];
  for (const b of bad) await check(`openVmPath(${JSON.stringify(b)?.slice(0, 60)}) is refused`, () => refuses(wc, 'openVmPath', b));

  const link = async (w, href, target = true) => {
    await ev(w, `(() => { const a = document.createElement('a'); a.href = ${JSON.stringify(href)}; ${target ? `a.setAttribute('target', '_blank');` : ''} document.body.append(a); a.click(); a.remove(); })()`);
    await pause(200);
  };
  await check('a file URL outside harness data requests the VM editor and never a Mac handler', async () => {
    const mark = did.length;
    const before = await real.clipboard.readText();
    const result = await call(wc, 'openVmPath', `file://${outsideHarness.replaceAll(' ', '%20')}`);
    assert.equal(result.ok, false, 'the launch interceptor refuses the real OS handoff');
    assert.match(result.message, /Test intercept: no external launch/, 'the file URL must reach only the launch interceptor: '+result.message);
    assert.deepEqual(since(mark), [['openExternal', `vscode://vscode-remote/ssh-remote+myharness-ssh${outsideHarness.replaceAll(' ', '%20')}`]], 'the VM user-home file link must reach the editor target');
    const requests = JSON.parse(await step('editor-requests'));
    assert.deepEqual(requests.filter(({path}) => path === outsideHarness), [{path:outsideHarness, waitForWindow:false}], 'the real daemon validates the user-home path before the stub editor boundary');
    assert.equal(await real.clipboard.readText(), before, 'opening does not copy');
    assert.ok(onApp(), 'opening never navigates the app');
  });
  for (const href of ['https://example.com/a?b=1', 'http://example.com/', 'HTTPS://EXAMPLE.COM/upper']) {
    await check(`link ${href} opens in the browser`, async () => {
      const mark = did.length;
      await link(wc, href);
      assert.deepEqual(since(mark), [['openExternal', new URL(href).href]]);
    });
  }
  for (const href of ['mailto:a@example.com', 'vscode://file/etc/hosts:3', `vscode-remote://ssh-remote+myharness-ssh${HOME_ON_VM}/x`, `vscode://vscode-remote/ssh-remote+myharness-ssh${HOME_ON_VM}/skills`, 'slack://channel?team=T1&id=C1', 'x-apple.systempreferences:com.apple.preference.security',
    'ftp://example.com/', 'smb://host/share', 'tel:+15551234', 'data:text/html,<b>x</b>', 'blob:https://example.com/x', 'about:blank', 'javascript:alert(1)', ' javascript:alert(1)', 'java\tscript:alert(1)', 'JaVaScRiPt:alert(1)',
    'file:///etc/hosts', 'file:///Applications/Calculator.app', `file://evil.example${HOME_ON_VM}/skills`]) {
    for (const target of /^javascript:/i.test(href.trim()) || href.includes('java\tscript') ? [true] : [true, false]) await check(`link ${JSON.stringify(href)}${target ? '' : ' (no target)'} opens nothing`, async () => {
      const mark = did.length;
      const before = await real.clipboard.readText();
      await link(wc, href, target);
      assert.deepEqual(since(mark), []);
      assert.equal(await real.clipboard.readText(), before, 'blocked link leaves clipboard unchanged');
      assert.ok(onApp(), 'the window stayed on the app');
    });
  }
  for (const target of [true, false]) await check(`a file: link under the VM home never copies its path${target ? '' : ' (no target)'}`, async () => {
    const mark = did.length;
    const before = await real.clipboard.readText();
    await link(wc, `file://${HOME_ON_VM}/skills/My%20Note.md`, target);
    const launches = since(mark);
    assert.ok(launches.length <= 1);
    if (launches.length) assert.deepEqual(launches, [['openExternal', `vscode://vscode-remote/ssh-remote+myharness-ssh${HOME_ON_VM}/skills/My%20Note.md`]]);
    assert.equal(await real.clipboard.readText(), before);
    assert.ok(onApp());
  });
  await check('window.open of non-web urls from script opens nothing; of an https url opens the browser, never a second window', async () => {
    const mark = did.length;
    await ev(wc, `window.open('file:///Applications/Calculator.app'); window.open('vscode://file/etc/hosts'); window.open('mailto:a@b.c'); undefined`);
    await pause(250);
    assert.deepEqual(since(mark), []);
    await ev(wc, `window.open('https://example.com/w'); undefined`);
    await pause(200);
    assert.deepEqual(since(mark), [['openExternal', 'https://example.com/w']]);
    assert.equal(BrowserWindow.getAllWindows().length, 1, 'no second window');
  });

  const pagesBefore = Number(await step('other-hits'));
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
  await check('the foreign origin was never asked for a page', async () => { assert.equal(Number(await step('other-hits')), pagesBefore); });
  await check('a page of the daemon\'s origin can still be opened (positive control)', async () => {
    await ev(wc, `location.href = ${JSON.stringify(daemon + '/health')}; undefined`);
    await pause(700);
    assert.equal(wc.getURL(), daemon + '/health');
    assert.equal((await call(wc, 'copyVmPath', 'skills')).ok, true, 'the preload is there after the navigation');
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
    for (const [fn, args] of [['copyVmPath', ['skills']], ['openVmPath', ['skills']], ['notify', ['t', 'b', '#x']], ['saveConversation', ['a.html', '<!doctype html>']], ['pressPane', [10, 10]], ['hostShutdownCheck', []], ['hostShutdown', [true]]]) {
      await check(`${fn} from ${name} is refused`, () => refuses(w, fn, ...args));
    }
  }
  await check('notify from the app window shows the notification, with the name', async () => {
    const mark = did.length;
    assert.equal((await call(wc, 'notify', 'Hi', 'there', '#/bot/solo')).ok, true);
    assert.deepEqual(since(mark), [['Notification', `${NAME}: Hi`]]);
  });
  assert.deepEqual(did.filter((d) => d[0] === 'showErrorBox'), [], 'the app showed an error');
  assert.deepEqual(did.filter((d) => d[0] === 'openPath' || d[0] === 'showItemInFolder' || d[0] === 'showOpenDialog'), [], 'the app opened, revealed or picked something on the Mac');

  if (failures.length) { console.log('FAILED:\n' + failures.map((f) => '  - ' + f).join('\n')); app.exit(1); return; }
  console.log('PASS: myharness with HOME empty: it starts nothing, says "not running" / "not paired" / "refused", gives the one line that pairs it (and the chmod line for a loose token) and picks the result up by itself, serves the VM daemon\'s page with its own token, offers no reveal, directory picker or Mac files, opens web links and asks the VM to open validated home paths, copying only on explicit request, and every handler refuses a sender that is not the app window on the daemon origin');
  app.exit(0);
}).catch((err) => { console.error(err && err.stack || err); app.exit(1); });
