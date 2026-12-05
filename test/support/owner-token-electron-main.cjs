const assert = require('node:assert/strict');
const { app, BrowserWindow, session } = require('electron');
app.commandLine.appendSwitch('use-mock-keychain');
app.commandLine.appendSwitch('password-store', 'basic');
app.setPath('userData', process.env.TOKEN_PROFILE);
app.dock?.hide();
const { TOKEN_DAEMON: daemon, TOKEN_OTHER: other, TOKEN_CONTROL: control, TOKEN_HOME: home } = process.env;
const pause = (n) => new Promise((r) => setTimeout(r, n));

app.whenReady().then(async () => {
  app.dock?.hide();
  const win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  const wc = win.webContents;
  const ev = (expression) => wc.executeJavaScript(expression, true);
  const sessions = async () => Number(await (await fetch(control + '/session-count')).text());
  const status = (path, init = '{}') => ev(`fetch(${JSON.stringify(path)}, ${init}).then((r) => r.status)`);
  const eventSource = (path) => ev(`new Promise((resolve) => { const s = new EventSource(${JSON.stringify(path)}); s.onopen = () => { s.close(); resolve('open'); }; s.onerror = () => { s.close(); resolve('error'); }; setTimeout(() => resolve('timeout'), 5000); })`);

  await wc.loadURL(daemon + '/health');
  assert.match(await ev('document.body.innerText'), /unauthorized/, 'without the main process, the page load is refused');

  require(process.env.TOKEN_OWNER_AUTH).addOwnerToken(session.defaultSession, new URL(daemon).origin, home);

  await wc.loadURL(daemon + '/health');
  assert.match(await ev('document.body.innerText'), /"ok":\s*true/, 'the page load carries the token');
  assert.equal(await status('/bots'), 200, 'fetch from the page carries it');
  assert.equal(await eventSource('/events'), 'open', 'EventSource carries it');
  assert.equal(await status('/bots', `{ headers: { authorization: 'Bearer something-the-page-made-up' } }`), 200, 'a header the page sets is replaced, not trusted');
  assert.equal(await ev(`document.cookie + localStorage.length + JSON.stringify(Object.keys(window))`).then((s) => s.includes('owner')), false, 'nothing named for the token in the page');
  assert.equal(await status('/bots/solo/sessions', `{ method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{}' }`), 200);
  assert.equal(await sessions(), 1, 'positive control: the page of the daemon origin can make a session');

  assert.equal(await ev(`fetch(${JSON.stringify(other + '/record')}).then((r) => r.status)`), 200);

  await fetch(control + '/restart-with-new-token');
  await pause(300);
  assert.equal(await status('/bots'), 200, 'after a restart with a new token the page is served again');
  assert.equal(await eventSource('/events'), 'open');

  await wc.loadURL(other + '/page');
  assert.equal(await ev(`document.title`), 'other');
  await ev(`fetch(${JSON.stringify(other + '/record')}).then((r) => r.status)`);
  await ev(`fetch(${JSON.stringify(daemon + '/bots/solo/sessions')}, { method: 'POST', mode: 'no-cors', headers: { 'content-type': 'text/plain' }, body: '{}' }).then(() => 'sent', () => 'blocked')`);
  await pause(300);
  assert.equal(await sessions(), 1, 'a page of another origin cannot make a session: the token was not added to its request');

  console.log('PASS: the main process adds the owner token to the daemon origin\'s page, fetch and EventSource only; a restarted daemon\'s new token is picked up; another origin gets nothing');
  app.exit(0);
}).catch((err) => { console.error(err && err.stack || err); app.exit(1); });
