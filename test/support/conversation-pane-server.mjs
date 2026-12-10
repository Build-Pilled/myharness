import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ClientFiles } from '../../packages/shared/src/client-files.ts';
const repo = fileURLToPath(new URL('../../', import.meta.url));

export async function serveApp(root) {
  await build({ entryPoints: [repo + 'packages/app/src/main.tsx'], outfile: root + '/app.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' }, logLevel: 'error' });
  const bot = (id, name) => ({ id, name, description: '', mark_seed: id, model: 'mock/one', thinking: null, roster: [], leads: [], live: [], unread: 0, problems: [], state: { kind: 'idle' }, active: [], last: null });
  const world = { bots: [bot('alpha', 'Alpha'), bot('beta', 'Beta')], teams: [], problems: [] };
  const session = (id) => ({ id, title: 'Thread ' + id, folder: null, origin: 'person', created: '2026-10-05T00:00:00Z', last_turn: null, archived: false, unread: false, forked_from: null, routine: null });
  const at = '2026-10-05T09:00:00';
  const paragraph = (n) => `Reply ${n}. ` + 'The conversation pane scrolls with the keyboard after ⌘2 or a click on it. '.repeat(6);
  const messages = Array.from({ length: 60 }, (_, i) => i % 2
    ? { entry: 'r' + i, role: 'assistant', text: paragraph(i) + '\n\n' + paragraph(i), toolCalls: [], timestamp: at }
    : { entry: 'u' + i, role: 'user', text: 'Question ' + i, toolCalls: [], timestamp: at });
  const clientFiles = new ClientFiles(root);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.endsWith('/events')) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); return; }
    if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
    if (url.pathname === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(root + '/app.js')); return; }
    if (url.pathname === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(repo + 'packages/app/src/styles.css')); return; }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const text = (body) => { res.setHeader('content-type', 'text/plain'); res.end(body); };
    if (url.pathname === '/files/bots/alpha/bot.toml') return text('name = "Alpha"\nmodel = "mock/one"\n');
    if (url.pathname.startsWith('/files/')) return text('');
    if (url.pathname.endsWith('/prompt')) return text('prompt');
    res.setHeader('content-type', 'application/json');
    const json = (v) => res.end(JSON.stringify(v));
    if (url.pathname === '/app-outbox') return json(await clientFiles.request(JSON.parse(raw)));
    if (url.pathname === '/bots') return json(world);
    if (url.pathname === '/models') return json([{ id: 'mock/one', name: 'Mock One', provider: 'mock' }, { id: 'mock/two', name: 'Mock Two', provider: 'mock' }]);
    if (url.pathname === '/bridges') return json([{ a: 'alpha', b: 'beta', kind: 'user', by: 'user', created: at, note: '', last: null }]);
    if (url.pathname === '/bridges/alpha/beta') return json({ link: { a: 'alpha', b: 'beta', kind: 'user', by: 'user', created: at, note: '' }, log: messages.map((m, i) => ({ from: { bot: 'alpha' }, to: { bot: 'beta' }, ts: at, delivered: true, text: m.text, id: 'l' + i })) });
    if (/^\/bots\/\w+\/sessions$/.test(url.pathname)) return json({ index: { folders: [] }, sessions: [session(url.pathname.includes('alpha') ? 's1' : 'b1')] });
    if (url.pathname === '/sessions/beta/latest') { res.statusCode = 500; return json({ error: 'no' }); }
    if (url.pathname === '/sessions/alpha/latest') return json({ session: { id: 's1' } });
    if (url.pathname === '/sessions/alpha/s1') return json({ session: session('s1'), running: false, pending: [], messages, outbound: [] });
    if (url.pathname.endsWith('/skills') || url.pathname === '/validate' || url.pathname.startsWith('/routines') || url.pathname.startsWith('/changes')) return json([]);
    json({});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, server };
}
