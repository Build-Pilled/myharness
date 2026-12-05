import { compactCommand } from "../../shared/src/compaction.ts";
import { sessionIdPrefixes } from "../../shared/src/sessions.ts";

import { Daemon, daemonInfo } from "../../daemon/src/daemon.ts";
import { bearerHeader, probeDaemon, readOwnerToken, tokenRejectedMessage } from "../../shared/src/owner-token.ts";
import { str, UsageError, type Args } from "./args.ts";
import { isOneShotSchedule } from "../../shared/src/routine-schedule.ts";

export class NotRunning extends Error {}

export class TokenRejected extends Error {}

export function ownerAuth(home: string): { authorization: string } {
  try { return { authorization: bearerHeader(readOwnerToken(home)) }; } catch (err) { throw new TokenRejected((err as Error).message); }
}

const rejected = (home: string) => new TokenRejected(tokenRejectedMessage(home));

export async function daemonUrl(home: string): Promise<string> {
  const info = daemonInfo(home);
  if (info) {
    const probe = await probeDaemon(info.url, home);
    if (probe.state === "up") return info.url;
    if (probe.state === "rejected") throw new TokenRejected(probe.why);
  }
  throw new NotRunning("the daemon is not running; start it with `myharness daemon`");
}

export async function api(home: string, method: string, path: string, body?: unknown): Promise<any> {
  const url = await daemonUrl(home);
  const r = await fetch(url + path, {
    method,
    headers: { ...ownerAuth(home), ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (r.status === 401) throw rejected(home);
  const text = await r.text();
  const data = text && (r.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text) : text;
  if (!r.ok) throw new Error(typeof data === "object" && data?.error ? data.error : `${r.status} ${text}`);
  return data;
}

export async function cmdDaemon(home: string, args: Args): Promise<number> {
  const port = str(args, "port");
  const d = new Daemon({ home, port: port ? Number(port) : undefined });
  const url = await d.start();
  console.log(`myharnessd listening on ${url} for ${home}`);
  await new Promise<void>((resolve) => {
    const stop = () => { process.off("SIGINT", stop); process.off("SIGTERM", stop); resolve(); };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
  });
  await d.stop();
  return 0;
}

export async function cmdBots(home: string): Promise<void> {
  const data = await api(home, "GET", "/bots");
  if (!data.bots.length) console.log("count: 0 bots");
  for (const b of data.bots) {
    const live = b.live.length ? ` · ${b.live.length} live${b.live.some((l: any) => l.running) ? ", running" : ""}` : "";
    const lead = b.roster.length ? ` · leads ${b.roster.join(", ")}` : "";
    const unread = b.unread ? ` · ${b.unread} unread` : "";
    const bad = b.problems.length ? ` · ${b.problems.length} problem(s)` : "";
    const status = b.state?.kind === "attention"
      ? ` · ${b.state.count} attention${b.state.detail?.startsWith("Last run failed (") ? ", failed" : ""}`
      : b.state?.kind === "waiting" ? ` · ${b.state.count} waiting` : "";
    console.log(`${b.id.padEnd(16)} ${b.name}${lead}${live}${unread}${bad}${status}`);
  }
  for (const p of data.problems.filter((p: any) => !/\/bots\//.test(p.file))) console.log(`problem: ${p.file}: ${p.message}`);
}

export async function cmdNew(home: string, args: Args): Promise<void> {
  const bot = args._[0];
  if (!bot) throw new UsageError("usage: myharness new <bot> [--folder f] [--title t]");
  const meta = await api(home, "POST", `/bots/${bot}/sessions`, { title: str(args, "title"), folder: str(args, "folder") });
  console.log(meta.id);
}

export async function cmdSessions(home: string, args: Args): Promise<void> {
  const bot = args._[0];
  if (!bot) throw new UsageError("usage: myharness sessions <bot> [--folder f]");
  const data = await api(home, "GET", `/bots/${bot}/sessions`);
  const live = new Map<string, boolean>((await api(home, "GET", "/bots")).bots.find((b: any) => b.id === bot)?.live.map((l: any) => [l.session, l.running]) ?? []);
  const folder = str(args, "folder");
  const prefixes = sessionIdPrefixes(data.sessions);
  const sessions = data.sessions.filter((s: any) => (folder === undefined || s.folder === folder) && (!s.archived || args.flags.all));
  if (!sessions.length) console.log(`count: 0 sessions (bot ${bot}${folder !== undefined ? `, folder ${JSON.stringify(folder)}` : ""}, archived ${args.flags.all ? "included" : "excluded"})`);
  for (const s of sessions) {
    const flags = [
      live.has(s.id) ? (live.get(s.id) ? "running" : "live") : "",
      s.unread ? "unread" : "",
      s.origin !== "person" ? s.origin : "",
    ].filter(Boolean).join(",");
    const when = (s.last_turn ?? s.created).slice(0, 16).replace("T", " ");
    const status = s.state?.kind === "attention"
      ? (s.state.detail?.startsWith("Last run failed (") ? "failed" : "attention")
      : s.state?.kind === "waiting" ? "waiting" : "";
    console.log(`${prefixes.get(s.id)}  ${when}  ${(s.folder ?? "-").padEnd(12)} ${s.title}${flags ? `  [${flags}]` : ""}${status ? `  [${status}]` : ""}`);
  }
}

export async function cmdFork(home: string, args: Args): Promise<void> {
  const [bot, session] = args._;
  if (!bot || !session) throw new UsageError("usage: myharness fork <bot> <session> (--at entry | --before entry)");
  const at = str(args, "at"), before = str(args, "before");
  const out = await api(home, "POST", `/sessions/${bot}/${session}/fork`, before ? { entry: before, position: "before" } : at ? { entry: at, position: "at" } : {});
  console.log(out.session.id);
  if (out.text) console.log(`\nText to edit and send:\n${out.text}`);
}

export async function cmdConnect(home: string, args: Args): Promise<void> {
  const [a, b] = args._;
  if (!a || !b) throw new UsageError("usage: myharness connect <a> <b> [--note text]");
  const result = await api(home, "POST", "/bridges", { a, b, note: str(args, "note") });
  console.log(result.changed === false ? `Already connected ${a} and ${b}; note unchanged.` : `Connected ${a} and ${b}.`);
}

export async function cmdDisconnect(home: string, args: Args): Promise<void> {
  const [a, b] = args._;
  if (!a || !b) throw new UsageError("usage: myharness disconnect <a> <b>");
  await api(home, "DELETE", `/bridges/${a}/${b}`);
  console.log(`Disconnected ${a} and ${b}.`);
}

export async function cmdBridges(home: string, args: Args): Promise<void> {
  const bot = args._[0];
  if (bot) await api(home, "GET", `/bots/${encodeURIComponent(bot)}`);
  const links = (await api(home, "GET", "/bridges")).filter((l: any) => !bot || l.a === bot || l.b === bot);
  if (!links.length) console.log(`count: 0 bridges (${bot ? `bot ${bot}` : "all bots"})`);
  for (const l of links) {
    const how = l.kind === "introduction" ? `introduced by ${l.by}` : l.kind === "user" ? "connected by you" : `first message from ${l.by}`;
    console.log(`${`${l.a} -- ${l.b}`.padEnd(32)} ${how}${l.note ? `: ${l.note}` : ""}`);
  }
}

export async function cmdRoutines(home: string, args: Args): Promise<void> {
  const bot = args._[0];
  if (bot) await api(home, "GET", `/bots/${encodeURIComponent(bot)}`);
  const list = await api(home, "GET", `/routines${bot ? `?bot=${encodeURIComponent(bot)}` : ""}`);
  if (!list.length) console.log(`count: 0 routines (${bot ? `bot ${bot}` : "all bots"})`);
  for (const r of list) {
    const state = r.enabled ? "enabled " : "disabled";
    const next = r.enabled && r.next.length ? r.next.slice(0, 3).map((d: string) => d.slice(0, 16).replace("T", " ")).join(", ") + " UTC" : "-";
    const schedule = isOneShotSchedule(r.schedule) ? r.schedule.replace("T", " ") : r.schedule;
    console.log(`${`${r.bot}/${r.name}`.padEnd(28)} ${state}  ${schedule.padEnd(16)} ${r.tz.padEnd(16)} next: ${next}`);
  }
}

export async function cmdRoutineRun(home: string, args: Args): Promise<void> {
  const ref = args._[0] ?? "";
  const [bot, name] = ref.split("/");
  if (!bot || !name) throw new UsageError("usage: myharness routine run <bot>/<name>");
  const rec = await api(home, "POST", `/routines/${bot}/${name}/run`);
  console.log(`${rec.status}: session ${rec.session}`);
}

export async function cmdSay(home: string, args: Args): Promise<void> {
  const [target, ...words] = args._;
  const text = words.join(" ");
  if (!target || !text) throw new UsageError("usage: myharness say <bot|team> [--session s] [--no-wait] <text>");
  const world = await api(home, "GET", "/bots");
  const bot = world.bots.some((b: any) => b.id === target) ? target : world.teams.find((t: any) => t.id === target)?.lead ?? target;
  const session = str(args, "session") ?? "latest";
  if (compactCommand(text)) {
    const out = await api(home, "POST", `/sessions/${bot}/${session}/say`, { text });
    const c = out.compact;
    console.log(`Compaction done: before ${c.before ?? "not reported"}; after ${c.after ?? "not reported"}${c.afterSource ? ` (${c.afterSource})` : ""}`);
    return;
  }
  if (args.flags["no-wait"]) {
    const out = await api(home, "POST", `/sessions/${bot}/${session}/say`, { text });
    console.log(out.session);
    return;
  }
  const url = await daemonUrl(home);
  const { session: dest } = await api(home, "POST", `/sessions/${bot}/${session}/resolve`);
  const meta = await api(home, "GET", `/sessions/${bot}/${dest}`);
  const controller = new AbortController();
  const res = await fetch(`${url}/sessions/${bot}/${meta.session.id}/events`, { headers: ownerAuth(home), signal: controller.signal });
  if (res.status === 401) throw rejected(home);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let sent = false;
  let started = false;
  let terminalError: string | undefined;
  let stopped=false;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let i: number;
      while ((i = buffer.indexOf("\n\n")) !== -1) {
        const frame = buffer.slice(0, i);
        buffer = buffer.slice(i + 2);
        if (!frame.startsWith("data: ")) continue;
        const e = JSON.parse(frame.slice(6));
        if (e.type === "myharness_hello" && !sent) {
          sent = true;
          await api(home, "POST", `/sessions/${bot}/${meta.session.id}/say`, { text });
        } else if (e.type === "agent_start") {
          started = true;
        } else if (e.type === "message_update" && e.assistantMessageEvent?.type === "text_delta") {
          process.stdout.write(e.assistantMessageEvent.delta);
        } else if (e.type === "tool_execution_start") {
          process.stdout.write(`\n[${e.toolName}]\n`);
        } else if (e.type === "myharness_error") {
          if(e.notice && e.error === "stopped") stopped=true;
          if (e.notice) process.stderr.write(`\n${e.error}\n`);
          else throw new Error(e.error);
        } else if (started && (e.type === "message_end" || e.type === "turn_end")) {
          const message = e.message;
          if (message?.role === "assistant") {
            terminalError = message.stopReason === "error" ? message.errorMessage || "Model turn failed" : undefined;
          }
          if (e.type === "turn_end" && e.failed) terminalError ??= "Model turn failed";
        } else if (e.type === "agent_settled" && started) {
          if(stopped) terminalError="stopped";
          if (e.failed) terminalError ??= "Model turn failed";
          process.stdout.write("\n");
          if (terminalError) throw new Error(terminalError);
          return;
        }
      }
    }
  } finally {
    controller.abort();
  }
}

