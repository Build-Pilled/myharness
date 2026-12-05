import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launchBrowser } from './headless-browser.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const root = mkdtempSync(join(tmpdir(), 'myharness-save-key-browser-'));
const BOT = 'bots/alpha/bot.toml';
const SYSTEM = 'bots/alpha/SYSTEM.md';
const ROUTINE = 'bots/alpha/routines/daily.md';
const TEAM = 'teams/one.toml';
const files = new Map([
  [BOT, 'name = "Alpha"\ndescription = "Original"\nmodel = "mock/one"\nthinking = "off"\nmark_seed = "alpha-seed"\n'],
  [SYSTEM, 'You are Alpha.\n'],
  ['bots/alpha/skills/local/SKILL.md', '---\nname: local\ndescription: Local skill.\n---\n# Local\n'],
  ['bots/alpha/notes/n.md', 'Original note.\n'],
  [ROUTINE, '---\nname: Daily\ndescription: Original routine\nschedule: 0 9 * * *\ntz: UTC\nenabled: false\nsession: daily\nfolder: Ops\n---\nOriginal routine message.\n'],
  [TEAM, 'name = "One"\nlead = "alpha"\nmembers = ["beta"]\n'],
  ['skills/shared-one/SKILL.md', '---\nname: shared-one\ndescription: Shared skill.\n---\n# Shared\n'],
  ['mcp/server.toml', 'command = "node"\nargs = []\n'],
  ['myharness.toml', 'timezone = "UTC"\n'],
]);
const writes = [];
const fail = new Set();
const source = `
import { render } from 'preact';
import { EditorView } from '@codemirror/view';
import { BotPanel } from './packages/app/src/panel.tsx';
import { RoutineEditor } from './packages/app/src/routines.tsx';
import { SettingsDialog } from './packages/app/src/pages.tsx';
import { FileEditor, TeamEditor } from './packages/app/src/views.tsx';
window.myharness = { openVmPath: async () => '', copyVmPath: async () => {} };
const bot = (id, name) => ({ id, name, description: '', mark_seed: id, model: 'mock/one', thinking: null, roster: [], leads: [], live: [], unread: 0, problems: [], state: { kind: 'idle' }, active: [], last: null });
const world = { bots: [bot('alpha', 'Alpha'), bot('beta', 'Beta'), bot('gamma', 'Gamma')], teams: [{ id: 'one', name: 'One', lead: 'alpha', members: ['beta'] }], problems: [] };
const sections = ['identity', 'system', 'toml', 'skills', 'tools', 'model', 'limits', 'notes'];
function App() {
  return <>
    <div id="bot-panel"><BotPanel bot="alpha" world={world} open={sections} onClose={() => {}} /></div>
    <div id="routine"><RoutineEditor bot="alpha" name="daily" /></div>
    <div id="team"><TeamEditor id="one" world={world} /></div>
    <div id="library-skill"><FileEditor path="skills/shared-one/SKILL.md" /></div>
    <div id="library-mcp"><FileEditor path="mcp/server.toml" /></div>
    <div id="settings"><SettingsDialog onClose={() => {}} /></div>
  </>;
}
window.testUI = {
  section(id) { return document.querySelector('#bot-panel [data-section="' + id + '"]').parentElement; },
  byText(root, selector, text) { return [...root.querySelectorAll(selector)].find((e) => e.textContent.trim() === text); },
  field(root, label) { return [...root.querySelectorAll('label.field')].find((e) => e.firstElementChild?.textContent.trim() === label)?.querySelector('input,select,textarea'); },
  input(element, value) { element.value = value; element.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value })); },
  select(element, value) { element.value = value; element.dispatchEvent(new Event('change', { bubbles: true })); },
  editorText(root) { const editor = root?.querySelector('.cm-editor'); return editor ? EditorView.findFromDOM(editor)?.state.doc.toString() : undefined; },
  replaceEditor(root, text) { const view = EditorView.findFromDOM(root.querySelector('.cm-editor')); view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } }); },
};
render(<App />, document.getElementById('root'));
`;
await build({ stdin: { contents: source, resolveDir: repo, loader: 'tsx' }, outfile: join(root, 'app.js'), bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', logLevel: 'error' });

const lists = {
  mcp: [{ path: 'server.toml', dir: false }],
  skills: [{ path: 'shared-one', dir: true }],
  'bots/alpha/skills': [{ path: 'local/SKILL.md', dir: false }],
  'bots/alpha/notes': [{ path: 'n.md', dir: false }],
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
  if (url.pathname === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(join(root, 'app.js'))); return; }
  if (url.pathname === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(join(repo, 'packages/app/src/styles.css'))); return; }
  if (url.pathname === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); return; }
  let raw = ''; for await (const chunk of req) raw += chunk;
  const text = (value, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'text/plain'); res.end(value); };
  const json = (value, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(value)); };
  if (url.pathname.startsWith('/files/')) {
    const path = decodeURIComponent(url.pathname.slice('/files/'.length));
    if (req.method === 'PUT') {
      if (fail.has(path)) return json({ error: 'write refused' }, 500);
      files.set(path, raw); writes.push({ path, text: raw }); return json({});
    }
    if (!files.has(path)) return text('', 404);
    return text(files.get(path));
  }
  if (url.pathname.startsWith('/list/')) return json(lists[decodeURIComponent(url.pathname.slice('/list/'.length))] ?? []);
  if (url.pathname === '/models') return json([
    { id: 'mock/one', name: 'Mock One', provider: 'mock' },
    { id: 'claude-code/sonnet', name: 'Claude Sonnet', provider: 'claude-code' },
  ]);
  if (url.pathname === '/validate') return json([]);
  if (url.pathname === '/routines/preview') return json({ next: [] });
  if (url.pathname.endsWith('/prompt/preview')) return text('assembled prompt');
  if (url.pathname === '/health') return json({ pid: 1, home: '/isolated', url: 'http://isolated' });
  return json([]);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;
const profile = join(root, 'profile');
const browser = launchBrowser(profile, ['--window-size=1400,1100']);
const pause = (ms = 50) => new Promise((resolve) => setTimeout(resolve, ms));
let ws;
try {
  const debugPort = await browser.debugPort(12000);
  const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?http://127.0.0.1:${port}`, { method: 'PUT' })).json();
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve) => ws.addEventListener('open', resolve, { once: true }));
  let seq = 0;
  const pending = new Map();
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.id) { pending.get(message.id)?.(message); pending.delete(message.id); }
  });
  const cdp = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async (expression) => {
    const reply = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (reply.result.exceptionDetails) throw new Error(JSON.stringify(reply.result.exceptionDetails));
    return reply.result.result.value;
  };
  const until = async (fn, message, ms = 5000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await fn()) return; await pause(); }
    assert.fail(message);
  };
  await until(() => evaluate(`!!window.testUI && testUI.section('identity')?.querySelector('input[type=text]')?.value === 'Alpha'`), 'real components loaded their files');

  const botPrompt = `!!document.querySelector('#bot-panel .panel-savebar .prompt')`;
  const key = async (targetExpression, modifiers = 'metaKey:true') => {
    const init = modifiers ? `${modifiers},` : '';
    const prevented = await evaluate(`(()=>{const target=${targetExpression};const e=new KeyboardEvent('keydown',{key:'s',code:'KeyS',${init}bubbles:true,cancelable:true});target.dispatchEvent(e);return e.defaultPrevented;})()`);
    await pause();
    return prevented;
  };
  const writeCount = (path) => writes.filter((w) => w.path === path).length;
  const formCase = async ({ name, path, prompt = botPrompt, target, change, check }) => {
    const before = writeCount(path);
    await evaluate(change);
    await until(() => evaluate(prompt), `${name}: edit shows pending Save`);
    assert.equal(await key(target), true, `${name}: Cmd+S is consumed`);
    await until(() => Promise.resolve(writeCount(path) === before + 1), `${name}: file write`);
    await until(async () => !(await evaluate(prompt)), `${name}: prompt clears`);
    check(files.get(path));
  };
  const botSection = (id) => `testUI.section(${JSON.stringify(id)})`;
  const editorReady = (rootExpression, path) => until(
    () => evaluate(`testUI.editorText(${rootExpression}) === ${JSON.stringify(files.get(path))}`),
    `${path}: CodeMirror loaded the current file text`,
  );

  await formCase({ name: 'identity reroll mark', path: BOT, target: `testUI.byText(${botSection('identity')},'button','Reroll mark')`, change: `testUI.byText(${botSection('identity')},'button','Reroll mark').click()`, check: (text) => assert.match(text, /mark_seed = "alpha-/) });
  const resetSystemWrites = writeCount(SYSTEM);
  const resetSystemText = files.get(SYSTEM) + 'System draft beside Reset.\n';
  await editorReady(botSection('system'), SYSTEM);
  await evaluate(`testUI.replaceEditor(${botSection('system')},${JSON.stringify(resetSystemText)})`);
  await until(() => evaluate(`!!${botSection('system')}.querySelector('.prompt')`), 'SYSTEM.md is independently pending before Reset');
  await formCase({
    name: 'identity focused reset mark with another dirty file', path: BOT, target: `document.activeElement`,
    change: `(()=>{const reset=testUI.byText(${botSection('identity')},'button','Reset');reset.focus();reset.click();})()`,
    check: (text) => assert.doesNotMatch(text, /mark_seed/),
  });
  assert.equal(await evaluate(`document.activeElement === testUI.byText(${botSection('identity')},'button','Reroll mark')`), true, 'Reset leaves focus on Reroll mark');
  assert.equal(writeCount(SYSTEM), resetSystemWrites, 'Reset Cmd+S leaves the independent SYSTEM.md draft untouched');
  assert.equal(await evaluate(`!!${botSection('system')}.querySelector('.prompt')`), true);
  assert.equal(await key(`${botSection('system')}.querySelector('.cm-content')`), true);
  await until(() => Promise.resolve(writeCount(SYSTEM) === resetSystemWrites + 1), 'SYSTEM.md saves only from its own editor');
  await until(() => evaluate(`!${botSection('system')}.querySelector('.prompt')`), 'SYSTEM.md prompt clears from its own Cmd+S');
  assert.equal(files.get(SYSTEM), resetSystemText);
  await formCase({ name: 'identity name', path: BOT, target: `${botSection('identity')}.querySelector('input[type=text]')`, change: `testUI.input(${botSection('identity')}.querySelector('input[type=text]'),'Renamed Alpha')`, check: (text) => assert.match(text, /name = "Renamed Alpha"/) });
  await formCase({ name: 'identity description', path: BOT, target: `${botSection('identity')}.querySelector('textarea')`, change: `testUI.input(${botSection('identity')}.querySelector('textarea'),'Changed description')`, check: (text) => assert.match(text, /description = "Changed description"/) });

  const modelBefore = writeCount(BOT);
  await evaluate(`document.querySelector('#bot-panel .model-current').click()`);
  await until(() => evaluate(`!![...${botSection('model')}.querySelectorAll('.model-opt')].find((e)=>e.textContent.includes('claude-code/sonnet'))`), 'model options load');
  await evaluate(`(()=>{const o=[...${botSection('model')}.querySelectorAll('.model-opt')].find((e)=>e.textContent.includes('claude-code/sonnet'));o.focus();o.click();})()`);
  await until(() => Promise.resolve(writeCount(BOT) === modelBefore + 1), 'model autosave writes once');
  assert.match(files.get(BOT), /model = "claude-code\/sonnet"/);
  assert.match(files.get(BOT), /thinking = "off"/, 'induced effort fallback is not part of model autosave');
  await until(() => evaluate(botPrompt), 'model-induced thinking fallback shows pending Save');
  assert.equal(await key(`document.activeElement`), true);
  await until(() => Promise.resolve(writeCount(BOT) === modelBefore + 2), 'Cmd+S writes induced thinking fallback');
  await until(async () => !(await evaluate(botPrompt)), 'model fallback prompt clears');
  assert.match(files.get(BOT), /thinking = "low"/);

  await formCase({ name: 'thinking effort', path: BOT, target: `testUI.byText(${botSection('model')},'button','max')`, change: `testUI.byText(${botSection('model')},'button','max').click()`, check: (text) => assert.match(text, /thinking = "max"/) });
  await formCase({ name: 'shared skill', path: BOT, target: `${botSection('skills')}.querySelector('[role=switch][aria-label="shared-one"]')`, change: `${botSection('skills')}.querySelector('[role=switch][aria-label="shared-one"]').click()`, check: (text) => assert.match(text, /skills = \[\s*"shared-one"\s*\]/) });
  await formCase({ name: 'tool defaults', path: BOT, target: `${botSection('tools')}.querySelector('[role=switch][aria-label="Defaults"]')`, change: `${botSection('tools')}.querySelector('[role=switch][aria-label="Defaults"]').click()`, check: (text) => assert.match(text, /tools = \[/) });
  await formCase({ name: 'built-in tool', path: BOT, target: `${botSection('tools')}.querySelector('[role=switch][aria-label="bash"]')`, change: `${botSection('tools')}.querySelector('[role=switch][aria-label="bash"]').click()`, check: (text) => assert.doesNotMatch(text, /"bash"/) });
  await formCase({ name: 'web tool', path: BOT, target: `${botSection('tools')}.querySelector('[role=switch][aria-label="web_search"]')`, change: `${botSection('tools')}.querySelector('[role=switch][aria-label="web_search"]').click()`, check: (text) => assert.doesNotMatch(text, /"web_search"/) });
  await formCase({ name: 'MCP server', path: BOT, target: `${botSection('tools')}.querySelector('[role=switch][aria-label="server"]')`, change: `${botSection('tools')}.querySelector('[role=switch][aria-label="server"]').click()`, check: (text) => assert.match(text, /mcp = \[\s*"server"\s*\]/) });
  await formCase({ name: 'working directory text', path: BOT, target: `${botSection('tools')}.querySelector('input[placeholder="home directory"]')`, change: `testUI.input(${botSection('tools')}.querySelector('input[placeholder="home directory"]'),'/typed/work')`, check: (text) => assert.match(text, /cwd = "\/typed\/work"/) });
  assert.equal(await evaluate(`!!testUI.byText(${botSection('tools')},'button','Choose…')`),false,'paired app has no local directory chooser');
  await formCase({ name: 'context files', path: BOT, target: `${botSection('tools')}.querySelector('[role=switch][aria-label="Context files"]')`, change: `${botSection('tools')}.querySelector('[role=switch][aria-label="Context files"]').click()`, check: (text) => assert.match(text, /context_files = true/) });
  await formCase({ name: 'live process limit', path: BOT, target: `${botSection('limits')}.querySelector('input[type=number]')`, change: `testUI.input(${botSection('limits')}.querySelector('input[type=number]'),'3')`, check: (text) => assert.match(text, /max_processes = 3/) });
  await formCase({ name: 'idle timeout', path: BOT, target: `${botSection('limits')}.querySelector('input[type=text]')`, change: `testUI.input(${botSection('limits')}.querySelector('input[type=text]'),'15m')`, check: (text) => assert.match(text, /idle_timeout = "15m"/) });

  const codeMirrorCase = async ({ name, path, rootExpression, marker, promptExpression }) => {
    const before = writeCount(path);
    const next = files.get(path) + marker + '\n';
    await editorReady(rootExpression, path);
    await evaluate(`testUI.replaceEditor(${rootExpression},${JSON.stringify(next)})`);
    await until(() => evaluate(promptExpression), `${name}: CodeMirror edit is pending`);
    assert.equal(await key(`${rootExpression}.querySelector('.cm-content')`), true, `${name}: existing Mod-s is consumed`);
    await until(() => Promise.resolve(writeCount(path) === before + 1), `${name}: CodeMirror writes its file`);
    await until(async () => !(await evaluate(promptExpression)), `${name}: prompt clears`);
    assert.ok(files.get(path).includes(marker));
  };
  await codeMirrorCase({ name: 'raw bot.toml', path: BOT, rootExpression: botSection('toml'), marker: '# raw bot editor', promptExpression: botPrompt });
  await codeMirrorCase({ name: 'SYSTEM.md', path: SYSTEM, rootExpression: botSection('system'), marker: 'System editor saved.', promptExpression: `!!${botSection('system')}.querySelector('.prompt')` });

  const identityInput = `${botSection('identity')}.querySelector('input[type=text]')`;
  await evaluate(`testUI.input(${identityInput},'Outer still pending')`);
  await until(() => evaluate(botPrompt), 'outer bot.toml is pending');
  const botWritesBeforeNested = writeCount(BOT);
  await evaluate(`testUI.byText(${botSection('skills')},'button.file-row','local/SKILL.md').click()`);
  await until(() => evaluate(`!!${botSection('skills')}.querySelector('.file-row.open + .panel-editor .cm-editor')`), 'bot-local skill editor opens');
  const skillRoot = `${botSection('skills')}.querySelector('.file-row.open + .panel-editor')`;
  await codeMirrorCase({ name: 'bot-local skill', path: 'bots/alpha/skills/local/SKILL.md', rootExpression: skillRoot, marker: 'Nested skill saved.', promptExpression: `!!${skillRoot}.querySelector('.prompt')` });
  assert.equal(writeCount(BOT), botWritesBeforeNested, 'nested skill Mod-s does not save outer bot.toml');
  assert.equal(await evaluate(botPrompt), true, 'outer bot.toml remains pending');
  assert.equal(await key(identityInput), true);
  await until(() => Promise.resolve(writeCount(BOT) === botWritesBeforeNested + 1), 'outer bot.toml saves when its own control has focus');

  await evaluate(`testUI.byText(${botSection('notes')},'button.file-row','n.md').click()`);
  await until(() => evaluate(`!!${botSection('notes')}.querySelector('.file-row.open + .panel-editor .cm-editor')`), 'note editor opens');
  const noteRoot = `${botSection('notes')}.querySelector('.file-row.open + .panel-editor')`;
  await codeMirrorCase({ name: 'bot-local note', path: 'bots/alpha/notes/n.md', rootExpression: noteRoot, marker: 'Note editor saved.', promptExpression: `!!${noteRoot}.querySelector('.prompt')` });

  const routinePrompt = `!!document.querySelector('#routine .prompt')`;
  const routineField = (label) => `testUI.field(document.querySelector('#routine'),${JSON.stringify(label)})`;
  await formCase({ name: 'routine enabled', path: ROUTINE, prompt: routinePrompt, target: routineField('Enabled'), change: `${routineField('Enabled')}.click()`, check: (text) => assert.match(text, /enabled: true/) });
  for (const [label, value, pattern] of [
    ['Name', 'Morning', /name: Morning/], ['Description', 'Morning run', /description: Morning run/],
    ['Schedule', '5 10 * * *', /schedule: 5 10 \* \* \*/], ['Time zone', 'Europe/London', /tz: Europe\/London/],
    ['Session', 'morning-session', /session: morning-session/], ['Folder', 'Reports', /folder: Reports/],
  ]) await formCase({ name: `routine ${label}`, path: ROUTINE, prompt: routinePrompt, target: routineField(label), change: `testUI.input(${routineField(label)},${JSON.stringify(value)})`, check: (text) => assert.match(text, pattern) });
  await formCase({ name: 'routine message', path: ROUTINE, prompt: routinePrompt, target: `document.querySelector('#routine .pane > textarea')`, change: `testUI.input(document.querySelector('#routine .pane > textarea'),'Changed routine message.')`, check: (text) => assert.match(text, /Changed routine message\./) });
  await evaluate(`testUI.byText(document.querySelector('#routine'),'button','Text').click()`);
  await until(() => evaluate(`!!document.querySelector('#routine .cm-editor')`), 'routine text editor opens');
  await codeMirrorCase({ name: 'routine raw text', path: ROUTINE, rootExpression: `document.querySelector('#routine')`, marker: '# routine raw editor', promptExpression: routinePrompt });

  const teamPrompt = `!!document.querySelector('#team .prompt')`;
  const teamField = (label) => `testUI.field(document.querySelector('#team'),${JSON.stringify(label)})`;
  await formCase({ name: 'team name', path: TEAM, prompt: teamPrompt, target: teamField('Name'), change: `testUI.input(${teamField('Name')},'Renamed Team')`, check: (text) => assert.match(text, /name = "Renamed Team"/) });
  await formCase({ name: 'team lead', path: TEAM, prompt: teamPrompt, target: teamField('Lead'), change: `testUI.select(${teamField('Lead')},'gamma')`, check: (text) => assert.match(text, /lead = "gamma"/) });
  await formCase({ name: 'team no lead', path: TEAM, prompt: teamPrompt, target: teamField('Lead'), change: `testUI.select(${teamField('Lead')},'')`, check: (text) => assert.doesNotMatch(text, /^lead\s*=/m) });
  await formCase({ name: 'team members', path: TEAM, prompt: teamPrompt, target: `document.querySelector('#team .checks input')`, change: `document.querySelector('#team .checks input').click()`, check: (text) => assert.match(text, /members = \[/) });
  await evaluate(`testUI.byText(document.querySelector('#team'),'button','Text').click()`);
  await until(() => evaluate(`!!document.querySelector('#team .cm-editor')`), 'team text editor opens');
  await codeMirrorCase({ name: 'team raw text', path: TEAM, rootExpression: `document.querySelector('#team')`, marker: '# team raw editor', promptExpression: teamPrompt });

  await codeMirrorCase({ name: 'Library shared skill', path: 'skills/shared-one/SKILL.md', rootExpression: `document.querySelector('#library-skill')`, marker: 'Shared library editor saved.', promptExpression: `!!document.querySelector('#library-skill .prompt')` });
  await codeMirrorCase({ name: 'Library MCP', path: 'mcp/server.toml', rootExpression: `document.querySelector('#library-mcp')`, marker: '# MCP library editor', promptExpression: `!!document.querySelector('#library-mcp .prompt')` });
  await evaluate(`testUI.byText(document.querySelector('#settings'),'button','Daemon').click()`);
  await until(() => evaluate(`!!document.querySelector('#settings .cm-editor')`), 'Settings Daemon editor opens');
  await codeMirrorCase({ name: 'Settings Daemon myharness.toml', path: 'myharness.toml', rootExpression: `document.querySelector('#settings .system-md')`, marker: '# daemon settings editor', promptExpression: `!!document.querySelector('#settings .prompt')` });

  await evaluate(`testUI.input(${identityInput},'Will fail')`);
  await until(() => evaluate(botPrompt), 'failed save starts dirty');
  fail.add(BOT);
  const failedBefore = writeCount(BOT);
  assert.equal(await key(identityInput), true);
  await until(() => evaluate(`document.querySelector('#bot-panel .panel-savebar .problems')?.textContent === 'write refused'`), 'Cmd+S shows Save error');
  assert.equal(writeCount(BOT), failedBefore);
  fail.delete(BOT);
  await evaluate(`document.querySelector('#bot-panel .panel-savebar button[title="Cmd/Ctrl+S"]').click()`);
  await until(() => Promise.resolve(writeCount(BOT) === failedBefore + 1), 'Save button retries');
  await until(() => evaluate(`!document.querySelector('#bot-panel .panel-savebar .problems')`), 'button and key share error clearing');

  const cleanWrites = writes.length;
  assert.equal(await key(identityInput), false, 'Cmd+S with nothing pending is a no-op');
  assert.equal(writes.length, cleanWrites);
  await evaluate(`testUI.input(${identityInput},'Guarded')`);
  for (const modifiers of ['metaKey:true,shiftKey:true', 'metaKey:true,altKey:true', 'isComposing:true,metaKey:true', '']) assert.equal(await key(identityInput, modifiers), false, modifiers || 'no modifier');
  assert.equal(writes.length, cleanWrites, 'modified, composing and unmodified S do not write');
  console.log('PASS: actual bot settings, model fallback, routine/team forms and every CodeMirror file surface use their existing Save path; nested ownership, errors and no-ops hold.');
} finally {
  ws?.close();
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
