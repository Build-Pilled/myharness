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
  const at = '2026-10-05T09:00:00';
  const session = (id) => ({ id, title: 'Thread ' + id, folder: null, origin: 'person', created: '2026-10-05T00:00:00Z', last_turn: null, archived: false, unread: false, forked_from: null, routine: null });
  const threads = { alpha: ['s1', 's2'], beta: ['b1'] };
  const streams = new Set();
  const missing = (bot, sid) => !world.bots.some((b) => b.id === bot) ? `no bot "${bot}"` : sid && !threads[bot].includes(sid) ? `no session "${sid}" for ${bot}` : undefined;
  const reply = (id, i) => `Reply ${i} in ${id}. ` + (id === 's1' ? 'The conversation scrolls with the keyboard after a click on it. '.repeat(12) : '');
  const messages = (id) => Array.from({ length: id === 's1' ? 40 : 6 }, (_, i) => i % 2
    ? { entry: id + 'r' + i, role: 'assistant', text: reply(id, i), toolCalls: [], timestamp: at }
    : { entry: id + 'u' + i, role: 'user', text: `Question ${i} in ${id}`, toolCalls: [], timestamp: at });
  const clientFiles = new ClientFiles(root);
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname;
    const gone = path.match(/^\/sessions\/(\w+)\/(\w+)\/events$/);
    if (gone && missing(gone[1], gone[2])) { res.writeHead(404, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: missing(gone[1], gone[2]) })); return; }
    if (path === '/events') { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); streams.add(res); req.on('close', () => streams.delete(res)); return; }
    if (path.endsWith('/events')) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(':\n\n'); return; }
    if (path === '/') { res.setHeader('content-type', 'text/html'); res.end('<link rel="stylesheet" href="/styles.css"><div id="root"></div><script type="module" src="/app.js"></script>'); return; }
    if (path === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(readFileSync(root + '/app.js')); return; }
    if (path === '/styles.css') { res.setHeader('content-type', 'text/css'); res.end(readFileSync(repo + 'packages/app/src/styles.css')); return; }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const text = (body) => { res.setHeader('content-type', 'text/plain'); res.end(body); };
    if (path === '/files/skills/demo/SKILL.md') return text('---\nname: demo\ndescription: A demo skill\n---\n# demo\n');
    if (path.startsWith('/files/')) return text('');
    if (path.endsWith('/prompt')) return text('prompt');
    res.setHeader('content-type', 'application/json');
    const json = (v) => res.end(JSON.stringify(v));
    const del = path.match(/^\/test\/delete\/(\w+)(?:\/(\w+))?$/);
    if (del) {
      if (del[2]) threads[del[1]] = threads[del[1]].filter((s) => s !== del[2]);
      else world.bots = world.bots.filter((b) => b.id !== del[1]);
      for (const r of streams) r.write(`data: ${JSON.stringify(del[2] ? { type: 'session_deleted', bot: del[1], session: del[2] } : { type: 'files_changed' })}\n\n`);
      return json({ ok: true });
    }
    const scoped = path.match(/^\/(?:sessions|bots)\/(\w+)(?:\/(\w+))?/);
    const lost = scoped && scoped[1] !== 'latest' && missing(scoped[1], path.startsWith('/sessions/') && scoped[2] !== 'latest' ? scoped[2] : undefined);
    if (lost && path !== '/bots') { res.statusCode = 404; return json({ error: lost }); }
    if (path === '/app-outbox') return json(await clientFiles.request(JSON.parse(raw)));
    if (path === '/tasks') {
      const tasks = ['FIRST', 'LAST'].map((id, i) => {
        const row = { id, kind: 'ship', title: id, prompt: '', status: 'queued', project_id: null, repo: null, branch: null, gate_kind: null, gate_ref: null, result: null, created_at: 100 - i, updated_at: 100 - i };
        return { key: id, row, loaded: row, readOnly: [] };
      });
      return json({ exists: true, tasks, pending: tasks.map((r) => r.key) });
    }
    if (path === '/bots') return json(world);
    if (path === '/models') return json([{ id: 'mock/one', name: 'Mock One', provider: 'mock' }]);
    if (path === '/bridges') return json([{ a: 'alpha', b: 'beta', kind: 'user', by: 'user', created: at, note: '', last: null }]);
    if (path === '/bridges/alpha/beta') return json({ link: { a: 'alpha', b: 'beta', kind: 'user', by: 'user', created: at, note: '' }, log: [{ from: { bot: 'alpha' }, to: { bot: 'beta' }, ts: at, delivered: true, text: 'Hello beta', id: 'l1' }] });
    const list = path.match(/^\/bots\/(\w+)\/sessions$/);
    if (list) return json({ index: { folders: [] }, sessions: (threads[list[1]] ?? []).map(session) });
    const latest = path.match(/^\/sessions\/(\w+)\/latest$/);
    if (latest) { const first = threads[latest[1]]?.[0]; if (!first) { res.statusCode = 404; return json({ error: 'none' }); } return json({ session: { id: first } }); }
    const one = path.match(/^\/sessions\/(\w+)\/(\w+)$/);
    if (one && req.method === 'GET') {
      return json({ session: session(one[2]), running: false, pending: [], messages: messages(one[2]), outbound: [] });
    }
    if (path === '/list/skills') return json([{ path: 'demo/SKILL.md', dir: false }]);
    if (path.startsWith('/list/')) return json([]);
    if (path.endsWith('/skills') || path === '/validate' || path.startsWith('/routines') || path.startsWith('/changes')) return json([]);
    json({});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, server };
}
