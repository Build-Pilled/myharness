import { spawn } from "node:child_process";
import { accessSync, constants, cpSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { loadAll, loadMyharnessConfig } from "../../shared/src/config.ts";
import { commitPaths, ensureRepo, log as gitLog } from "../../shared/src/git.ts";
import { ID_RE, layout } from "../../shared/src/home.ts";
import { botEngine, transcriptEngine } from "../../shared/src/engines/index.ts";
import { markSvg, type Theme } from "../../shared/src/mark.ts";
import { assemblePrompt } from "../../shared/src/prompt.ts";
import { nowIso, SessionStore } from "../../shared/src/sessions.ts";
import { str, UsageError, type Args } from "./args.ts";

// Resolve existing ancestors too: the target home may not exist yet, or its parent may be a link.
function canonicalPath(path: string): string {
  try { return realpathSync(path); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || dirname(path) === path) throw error;
    return join(canonicalPath(dirname(path)), basename(path));
  }
}
function contains(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return !rel || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`));
}
function readableTree(path: string): void {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink()) return; // Copy links as links, as with ordinary initialization.
  accessSync(path, constants.R_OK | (stat.isDirectory() ? constants.X_OK : 0));
  if (stat.isDirectory()) for (const name of readdirSync(path)) readableTree(join(path, name));
}
function starterSource(path: string, home: string): string {
  const source = realpathSync(resolve(path));
  if (!statSync(source).isDirectory()) throw new Error("not a directory");
  const target = canonicalPath(resolve(home));
  if (contains(source, target) || contains(target, source)) throw new Error("overlaps the harness home");
  readableTree(source);
  return source;
}
function starterError(path: string, error: unknown): number {
  const reason = (error as Error).message.replace(/[\r\n]+/g, " ");
  console.error(`error: starter folder ${JSON.stringify(path)}: ${reason}`);
  return 1;
}

export const DEFAULT_MYHARNESS_TOML = `# Myharness daemon settings. See docs/layout.md.

# API address. Loopback only.
listen = "127.0.0.1:7797"

# Default IANA time zone for routines that do not name one.
tz = "${Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC"}"

# Command that starts Pi. A bot's own \`command\` in bot.toml overrides it.
pi = "pi"

# Defaults for bots that do not set their own.
idle_timeout = "10m"
max_processes = 3
`;

export function cmdInit(home: string, args: Args): number {
  const starter = str(args, "starter");
  let source: string | undefined;
  if (starter !== undefined) {
    try { source = starterSource(starter, home); }
    catch (error) { return starterError(starter, error); }
  }
  const L = layout(home);
  const fresh = !existsSync(join(home, ".git"));
  for (const dir of [home, L.bots, L.teams, L.skills, L.mcp]) mkdirSync(dir, { recursive: true });
  if (!existsSync(L.myharnessToml)) writeFileSync(L.myharnessToml, DEFAULT_MYHARNESS_TOML);
  if (source) {
    try {
      for (const entry of readdirSync(source)) {
        if (entry === "README.md" || entry === "myharness.toml") continue;
        cpSync(join(source, entry), join(home, entry), { recursive: true, force: false, errorOnExist: false });
      }
    } catch (error) { return starterError(starter!, error); }
  }
  ensureRepo(home);
  if (!fresh) commitPaths(home, ["."], { kind: "user" }, "myharness init");
  console.log(`${fresh ? "Created" : "Updated"} ${home}${source ? " with the starter crew" : ""}.`);
  return 0;
}

export function cmdBotNew(home: string, args: Args): void {
  const id = args._[0];
  if (!id) throw new UsageError("usage: myharness bot new <id> [--name N] [--description D] [--model M]");
  if (!ID_RE.test(id)) throw new UsageError(`bot id must match ${ID_RE}`);
  const L = layout(home);
  if (existsSync(L.bot(id))) throw new UsageError(`bot "${id}" already exists at ${L.bot(id)}`);
  mkdirSync(L.bot(id), { recursive: true });
  const lines = [
    `name = ${JSON.stringify(str(args, "name") ?? id)}`,
    `description = ${JSON.stringify(str(args, "description") ?? "One sentence: what this bot does. Leads see this line.")}`,
  ];
  if (str(args, "model")) lines.push(`model = ${JSON.stringify(str(args, "model"))}`);
  writeFileSync(L.botToml(id), lines.join("\n") + "\n");
  writeFileSync(L.system(id), "");
  if (existsSync(join(home, ".git"))) commitPaths(home, [`bots/${id}`], { kind: "user" }, `new bot ${id}`);
  console.log(`Created ${L.bot(id)}. Write its SYSTEM.md next.`);
}

export function cmdValidate(home: string): number {
  const { bots, teams, problems } = loadAll(home);
  for (const p of problems) console.log(`${p.file.replace(home + "/", "")}: ${p.message}`);
  if (problems.length) {
    console.log(`\n${problems.length} problem${problems.length === 1 ? "" : "s"}.`);
    return 1;
  }
  console.log(`OK: ${bots.size} bot${bots.size === 1 ? "" : "s"}, ${teams.length} team${teams.length === 1 ? "" : "s"}.`);
  return 0;
}

export function cmdPrompt(home: string, args: Args): void {
  const id = args._[0];
  if (!id) throw new UsageError("usage: myharness prompt <bot>");
  process.stdout.write(assemblePrompt(home, id) + "\n");
}

export function cmdMark(home: string, args: Args): void {
  const id = args._[0];
  if (!id) throw new UsageError("usage: myharness mark <bot> [--light] [--size n]");
  const bot = loadAll(home).bots.get(id);
  const theme: Theme = args.flags.light ? "light" : "dark";
  const size = Number(str(args, "size") ?? 128);
  process.stdout.write(markSvg(bot?.mark_seed ?? id, { theme, size }));
}

export function cmdLog(home: string): void {
  for (const c of gitLog(home, 30)) {
    console.log(`${c.sha.slice(0, 8)}  ${c.date.slice(0, 16).replace("T", " ")}  ${c.author.padEnd(18)} ${c.message}`);
  }
}

export async function cmdPi(home: string, args: Args, api?: { url: string; token?: string }): Promise<number> {
  const id = args._[0];
  if (!id) throw new UsageError("usage: myharness pi <bot> [session]");
  const all = loadAll(home);
  const bot = all.bots.get(id);
  if (!bot) throw new UsageError(`no valid bot "${id}"; run myharness validate`);
  const store = new SessionStore(home, id);
  const ref = args._[1];
  const meta = ref ? store.resolve(ref) : store.create({ title: "Terminal session", origin: "person" });
  if (!meta) throw new UsageError(`no session "${ref}" for ${id}; see myharness sessions ${id}`);
  if (meta.continued_as) throw new UsageError(store.retiredReason(meta));
  let conn = api;
  if (!conn) {
    const { api: call, daemonUrl, NotRunning } = await import("./remote.ts");
    try {
      const url = await daemonUrl(home);
      const data = await call(home, "POST", `/sessions/${id}/${meta.id}/token`);
      conn = { url, token: data.token };
    } catch (err) {
      if (!(err instanceof NotRunning)) throw err;
    }
  }
  const engine = transcriptEngine(meta, bot);
  if (engine.id !== botEngine(bot).id) throw new UsageError(`session ${meta.id.slice(0, 8)} ran on another engine than ${bot.model}; start a new one with myharness pi ${id}`);
  if (!meta.engine) store.update(meta.id, { engine: engine.id });
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(conn!.url + path, {method, headers:{authorization:`Bearer ${conn!.token}`,"content-type":"application/json"}, body:body === undefined ? undefined : JSON.stringify(body)});
    if (!r.ok) throw new Error((await r.json()).error ?? `terminal registration failed: ${r.status}`);
  };
  if (conn?.token) await call("POST","/attach",{pid:process.pid,engine:engine.id});
  try {
    const launch = engine.terminal({ home, config: loadMyharnessConfig(home), bot, store, meta, api: conn?.url, token: conn?.token });
    const child = spawn(launch.command, launch.args, { cwd: launch.cwd, env: launch.env, stdio: "inherit" });
    const forward = (signal: NodeJS.Signals) => child.kill(signal);
    const interrupt = () => forward("SIGINT"), terminate = () => forward("SIGTERM");
    process.on("SIGINT",interrupt);process.on("SIGTERM",terminate);
    try { return await new Promise<number>((resolve,reject) => { child.on("error",reject);child.on("exit",code=>resolve(code??1)); }); }
    finally { process.off("SIGINT",interrupt);process.off("SIGTERM",terminate);settleTerminal(store,engine,meta.id); }
  } finally { if (conn?.token) await call("POST","/detach",{}).catch(error=>console.error(String(error))); }
}

export function settleTerminal(store: SessionStore, engine: Pick<ReturnType<typeof transcriptEngine>, "lastMessage">, id: string): void {
  const after = store.get(id);
  const last = after && engine.lastMessage(store, after);
  if (!after || !last) return;
  const newer = !!after.marked_idle && !!last.at && Date.parse(last.at) > Date.parse(after.marked_idle);
  store.update(id, { last_turn: nowIso(), ...(newer ? { marked_idle: null } : {}) });
}
