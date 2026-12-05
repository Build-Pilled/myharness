import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ClientFiles } from '../../packages/shared/src/client-files.ts';
const repo = fileURLToPath(new URL('../../', import.meta.url));

export const BOT_TOML = 'name = "Alpha"\nmodel = "mock/one"\nmark_seed = "alpha-1"\n';

export async function serveApp(root) {
  await build({ entryPoints: [repo + 'packages/app/src/main.tsx'], outfile: root + '/app.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' }, logLevel: 'error' });
  const bot = (id, name) => ({ id, name, description: '', mark_seed: id, model: 'mock/one', thinking: null, roster: [], leads: [], live: [], unread: 0, problems: [], state: { kind: 'idle' }, active: [], last: null });
  const world = { bots: [bot('alpha', 'Alpha'), bot('beta', 'Beta')], teams: [], problems: [] };
  const session = (id) => ({ id, title: 'Thread ' + id, folder: null, origin: 'person', created: '2026-10-05T00:00:00Z', last_turn: null, archived: false, unread: false, forked_from: null, routine: null });
  const at = '2026-10-05T09:00:00';
  const messages = Array.from({ length: 6 }, (_, i) => i % 2
    ? { entry: 'r' + i, role: 'assistant', text: `Reply ${i}.`, toolCalls: [], timestamp: at }
    : { entry: 'u' + i, role: 'user', text: `Question ${i}`, toolCalls: [], timestamp: at });
  const files = new Map([
    ['bots/alpha/bot.toml', BOT_TOML],
    ['bots/alpha/SYSTEM.md', 'You are Alpha.\nLine two.\n'],
    ['bots/alpha/skills/tidy/SKILL.md', '---\nname: tidy\ndescription: Use when tidying.\n---\n'],
    ['bots/alpha/notes/n.md', 'A note.\n'],
  ]);
  const lists = {
    skills: [{ path: 'shared-one', dir: true }],
    'bots/alpha/skills': [{ path: 'tidy', dir: true }, { path: 'tidy/SKILL.md', dir: false }],
    'bots/alpha/notes': [{ path: 'n.md', dir: false }],
  };
  const clientFiles = new ClientFiles(root);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname.endsWith('/events')) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); return; }
    if (url.pathname === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
    if (url.pathname === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(root + '/app.js')); return; }
    if (url.pathname === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(repo + 'packages/app/src/styles.css')); return; }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const text = (body) => { res.setHeader('content-type', 'text/plain'); res.end(body); };
    if (url.pathname.startsWith('/files/')) {
      const path = decodeURIComponent(url.pathname.slice('/files/'.length));
      if (req.method === 'PUT') { files.set(path, raw); res.setHeader('content-type', 'application/json'); return res.end('{}'); }
      if (!files.has(path)) { res.statusCode = 404; return text(''); }
      return text(files.get(path));
    }
    if (url.pathname.endsWith('/prompt') || url.pathname.endsWith('/prompt/preview')) return text('prompt');
    res.setHeader('content-type', 'application/json');
    const json = (v) => res.end(JSON.stringify(v));
    if (url.pathname === '/app-outbox') return json(await clientFiles.request(JSON.parse(raw)));
    if (url.pathname === '/bots') return json(world);
    if (url.pathname.startsWith('/list/')) return json(lists[decodeURIComponent(url.pathname.slice('/list/'.length))] ?? []);
    if (url.pathname === '/models') return json([{ id: 'mock/one', name: 'Mock One', provider: 'mock' }, { id: 'mock/two', name: 'Mock Two', provider: 'mock' }]);
    if (url.pathname === '/bridges') return json([]);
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
