import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ClientFiles } from '../../packages/shared/src/client-files.ts';
const repo = fileURLToPath(new URL('../../', import.meta.url));

export async function serveApp(root) {
  await build({ entryPoints: [repo + 'packages/app/src/main.tsx'], outfile: root + '/app.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' }, logLevel: 'error' });
  const bot = (id, name) => ({ id, name, description: '', mark_seed: id, model: 'mock/one', thinking: null, roster: [], leads: [], live: [], unread: 0, problems: [], state: { kind: 'idle' }, active: [], last: null });
  const world = { bots: [bot('alpha', 'Alpha'), bot('beta', 'Beta'), bot('gamma', 'Gamma')], teams: [{ id: 'core', name: 'Core', lead: 'alpha', members: ['beta'] }], problems: [] };
  const at = '2026-10-05T09:00:00';
  const session = (id, folder = null) => ({ id, title: 'Thread ' + id, folder, origin: 'person', created: '2026-10-05T00:00:00Z', last_turn: null, archived: false, unread: false, forked_from: null, routine: null });
  const listings = {
    alpha: { index: { folders: ['Work', 'Empty'] }, sessions: [session('w1', 'Work'), session('w2', 'Work'), ...Array.from({ length: 8 }, (_, i) => session('u' + (i + 1)))] },
    beta: { index: { folders: [] }, sessions: [session('b1')] },
    gamma: { index: { folders: [] }, sessions: [] },
  };
  const all = () => Object.values(listings).flatMap((l) => l.sessions);
  let posts = [], made = 0;
  const streams = new Set();
  const messages = (id) => Array.from({ length: 40 }, (_, i) => i % 2
    ? { entry: id + 'r' + i, role: 'assistant', text: `Reply ${i} in ${id}. ` + 'The conversation scrolls with the keyboard after a click on it. '.repeat(12), toolCalls: [], timestamp: at }
    : { entry: id + 'u' + i, role: 'user', text: `Question ${i} in ${id}`, toolCalls: [], timestamp: at });
  const clientFiles = new ClientFiles(root);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;
    if (path === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return; }
    if (path.endsWith('/events')) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); return; }
    if (path === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
    if (path === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(root + '/app.js')); return; }
    if (path === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(repo + 'packages/app/src/styles.css')); return; }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const text = (body) => { res.setHeader('content-type', 'text/plain'); res.end(body); };
    if (path.startsWith('/files/')) return text('');
    if (path.endsWith('/prompt')) return text('prompt');
    res.setHeader('content-type', 'application/json');
    const json = (v) => res.end(JSON.stringify(v));
    if (path === '/test/posts') return json(posts);
    if (path === '/test/reset') { posts = []; return json({ ok: true }); }
    const hit = (b, id) => ({ bot: b, session: id, title: 'Thread ' + id, at: at, snippet: '', titleTerms: 1, titleMatch: true });
    if (path === '/threads/search') return json({ threads: [hit('alpha', 'w1'), hit('alpha', 'u1')], total: 2, offset: 0, unreadable: 0 });
    if (path === '/app-outbox') return json(await clientFiles.request(JSON.parse(raw)));
    if (path === '/bots') return json(world);
    if (path === '/models') return json([{ id: 'mock/one', name: 'Mock One', provider: 'mock' }]);
    if (path === '/bridges') return json([{ a: 'alpha', b: 'beta', kind: 'user', by: 'user', created: at, note: '', last: null }]);
    const list = path.match(/^\/bots\/(\w+)\/sessions$/);
    if (list && req.method === 'POST') {
      const body = raw ? JSON.parse(raw) : {};
      posts.push({ bot: list[1], body });
      await new Promise((r) => setTimeout(r, 300));
      const meta = session('n' + ++made, body.folder ?? null);
      listings[list[1]].sessions.unshift(meta);
      for (const r of streams) r.write(`data: ${JSON.stringify({ type: 'session_created', bot: list[1], session: meta.id })}\n\n`);
      return json(meta);
    }
    if (list) return json(listings[list[1]]);
    const one = path.match(/^\/sessions\/(\w+)\/(\w+)$/);
    if (one && req.method === 'GET') return json({ session: all().find((s) => s.id === one[2]) ?? session(one[2]), running: false, pending: [], messages: messages(one[2]), outbound: [] });
    if (path.startsWith('/list/')) return json([]);
    if (path.endsWith('/skills') || path === '/validate' || path.startsWith('/routines') || path.startsWith('/changes')) return json([]);
    json({});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, server };
}
