import { build } from 'esbuild';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ClientFiles } from '../../packages/shared/src/client-files.ts';
const repo = fileURLToPath(new URL('../../', import.meta.url));

export const TOML = 'listen = "127.0.0.1:7797"\n';

export async function serveApp(root) {
  await build({ entryPoints: [repo + 'packages/app/src/main.tsx'], outfile: root + '/app.js', bundle: true, jsx: 'automatic', jsxImportSource: 'preact', format: 'esm', loader: { '.mp3': 'base64' }, logLevel: 'error' });
  const at = '2026-10-06T09:00:00';
  const bot = { id: 'alpha', name: 'Alpha', description: '', mark_seed: 'alpha', model: 'mock/one', thinking: null, roster: [], leads: [], live: [], unread: 0, problems: [], state: { kind: 'idle' }, active: [], last: null };
  const world = { bots: [bot], teams: [], problems: [] };
  const session = { id: 's1', title: 'Thread s1', folder: null, origin: 'person', created: '2026-10-06T00:00:00Z', last_turn: null, archived: false, unread: false, forked_from: null, routine: null };
  const messages = Array.from({ length: 6 }, (_, i) => i % 2
    ? { entry: 's1r' + i, role: 'assistant', text: `Reply ${i} in s1`, toolCalls: [], timestamp: at }
    : { entry: 's1u' + i, role: 'user', text: `Question ${i} in s1`, toolCalls: [], timestamp: at });
  let connectionHits = 0;
  const clientFiles = new ClientFiles(root);
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://x').pathname;
    if (path.endsWith('/events')) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); return; }
    if (path === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
    if (path === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(root + '/app.js')); return; }
    if (path === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(repo + 'packages/app/src/styles.css')); return; }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const text = (body) => { res.setHeader('content-type', 'text/plain'); res.end(body); };
    if (path === '/files/myharness.toml') return text(TOML);
    if (path.startsWith('/files/')) return text('');
    res.setHeader('content-type', 'application/json');
    const json = (v) => res.end(JSON.stringify(v));
    if (path === '/app-outbox') return json(await clientFiles.request(JSON.parse(raw)));
    if (path === '/test/connections') return json({ hits: connectionHits });
    if (path === '/connections') { connectionHits++; return json({ claude: { installed: true, version: '2.1.300', supported: true, loggedIn: true, authMethod: 'claude.ai', email: 'a@b.c', subscriptionType: 'max' }, anthropicApi: { envKey: false } }); }
    if (path === '/health') return json({ pid: 4242, home: '/tmp/myharness-home', url: 'http://127.0.0.1:7797' });
    if (path === '/bots') return json(world);
    if (path === '/models') return json([{ id: 'mock/one', name: 'Mock One', provider: 'mock' }]);
    if (path === '/bridges') return json([]);
    if (path === '/bots/alpha/sessions') return json({ index: { folders: [] }, sessions: [session] });
    if (path === '/sessions/alpha/latest') return json({ session: { id: 's1' } });
    if (path === '/sessions/alpha/s1' && req.method === 'GET') return json({ session, running: false, pending: [], messages, outbound: [] });
    if (path === '/list/skills') return json([]);
    if (path.startsWith('/list/')) return json([]);
    if (path.endsWith('/skills') || path === '/validate' || path.startsWith('/routines') || path.startsWith('/changes')) return json([]);
    json({});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, server };
}
