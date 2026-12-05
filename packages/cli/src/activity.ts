import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { readLogFile, type LogEntry } from "../../daemon/src/bridges.ts";
import { layout } from "../../shared/src/home.ts";
import { SessionStore } from "../../shared/src/sessions.ts";
import { UsageError, type Args } from "./args.ts";

export type ActivityOptions = { since?: string; bot?: string; grep?: string; limit?: number; full?: boolean };

const PREVIEW = 100;
export { ACTIVITY_HELP } from "./contracts.ts";
import { ACTIVITY_HELP, schemas, ACTIVITY_DEFAULT_SINCE as DEFAULT_SINCE, ACTIVITY_DEFAULT_LIMIT as DEFAULT_LIMIT } from "./contracts.ts";
import { parseSince } from "./since.ts";
export { parseSince } from "./since.ts";
const VALUE_FLAGS = Object.keys(schemas.activity.flags).filter((f) => schemas.activity.flags[f].type !== "boolean");
const FLAGS = [...Object.keys(schemas.activity.flags), "help"];

function allEntries(home: string): LogEntry[] {
  const dir = layout(home).bridges;
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .map((name) => join(dir, name, "log.jsonl"))
    .filter((file) => existsSync(file))
    .flatMap((file) => readLogFile(file))
    .filter((e) => typeof e.ts === "string" && typeof e.text === "string" && e.from?.bot && e.to?.bot)
    .sort((x, y) => x.ts.localeCompare(y.ts));
}

function body(text: string): string {
  return /^\[(from |introduction · |auto-reply · )/.test(text) ? text.slice(text.indexOf("\n") + 1 || text.length) : text;
}

const pad = (n: number) => String(n).padStart(2, "0");
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
const sid8 = (sid: string) => sid.slice(0, 8);
export const shq = (v: string) => (/^[A-Za-z0-9_.:\/@%+=,-]+$/.test(v) ? v : `'${v.replace(/'/g, `'\\''`)}'`);
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

export function activity(home: string, opts: ActivityOptions = {}, now = new Date()): string[] {
  const since = opts.since ?? DEFAULT_SINCE;
  const cutoff = parseSince(since, now);
  const limit = opts.limit ?? DEFAULT_LIMIT;
  const titles = new Map<string, string>();
  const title = (bot: string, sid: string) => {
    const k = `${bot}/${sid}`;
    if (!titles.has(k)) titles.set(k, new SessionStore(home, bot).get(sid)?.title ?? "(no session record)");
    return titles.get(k)!;
  };
  const needle = opts.grep?.toLowerCase();
  const matched = allEntries(home).filter((e) => {
    if (new Date(e.ts) < cutoff) return false;
    if (opts.bot && e.from.bot !== opts.bot && e.to.bot !== opts.bot) return false;
    if (needle && ![e.text, e.from.session, e.to.session, title(e.from.bot, e.from.session), title(e.to.bot, e.to.session)]
      .some((t) => t.toLowerCase().includes(needle))) return false;
    return true;
  });
  const shown = matched.slice(-limit);

  const filters = [`since ${since}`, ...(opts.bot ? [`bot ${opts.bot}`] : []), ...(opts.grep ? [`grep ${JSON.stringify(opts.grep)}`] : [])].join(", ");
  const flag = (name: string, v: string | undefined) => (v === undefined ? [] : [v.startsWith("-") ? `--${name}=${shq(v)}` : `--${name} ${shq(v)}`]);
  if (!matched.length) {
    const out = [`count: 0 messages between bots (${filters})`];
    const wider = ["7d", "30d"].find((w) => parseSince(w, now) < cutoff);
    if (wider) out.push("help:", `  Run \`myharness activity ${[...flag("since", wider), ...flag("bot", opts.bot), ...flag("grep", opts.grep)].join(" ")}\` to widen the window`);
    return out;
  }
  const out = [`count: ${shown.length < matched.length ? `${shown.length} of ` : ""}${plural(matched.length, "message")} (${filters})`];

  let lastDay = "";
  let truncated = false;
  for (const e of shown) {
    const at = new Date(e.ts);
    if (day(at) !== lastDay) { lastDay = day(at); out.push(`-- ${lastDay}`); }
    const text = body(e.text);
    const kind = e.kind === "introduction" ? "[introduction] " : "";
    const state = e.error ? `  [not delivered: ${e.error.split("\n")[0]}]` : e.delivered ? "" : "  [queued]";
    const head = `${clock(at)}  ${e.from.bot} ${sid8(e.from.session)} -> ${e.to.bot} ${sid8(e.to.session)}`;
    if (opts.full) {
      out.push(`${head}${state}`, ...`${kind}${text}`.split("\n").map((l) => `    ${l}`));
      continue;
    }
    const flat = text.replace(/\s+/g, " ").trim();
    const cut = flat.length > PREVIEW;
    truncated ||= cut;
    out.push(`${head}  ${kind}${cut ? `${flat.slice(0, PREVIEW).trimEnd()}… (+${flat.length - PREVIEW} chars)` : flat}${state}`);
  }

  const sessions = new Map<string, Map<string, number>>();
  for (const e of matched) for (const r of [e.from, e.to]) {
    const m = sessions.get(r.bot) ?? new Map<string, number>();
    m.set(r.session, (m.get(r.session) ?? 0) + 1);
    sessions.set(r.bot, m);
  }
  out.push("", `sessions (across all ${plural(matched.length, "matching message")}):`);
  for (const bot of [...sessions.keys()].sort()) {
    const list = [...sessions.get(bot)!.entries()];
    out.push(`  ${bot}: ${plural(list.length, "session")}`);
    for (const [sid, n] of list) out.push(`    ${sid8(sid)}  ${JSON.stringify(title(bot, sid))}  ${n} msg${n === 1 ? "" : "s"}`);
  }

  const help: string[] = [];
  if (shown.length < matched.length) help.push(`  Run \`myharness activity ${[...flag("since", opts.since), ...flag("bot", opts.bot), ...flag("grep", opts.grep), `--limit ${matched.length}`].join(" ")}\` to see all ${matched.length}`);
  if (truncated) help.push(`  Run \`myharness activity ${[...flag("since", opts.since), ...flag("bot", opts.bot), "--grep <session id>", "--full"].join(" ")}\` to read one session's messages in full`);
  if (help.length) out.push("help:", ...help);
  return out;
}

export function cmdActivity(home: string, args: Args): void {
  const unknown = Object.keys(args.flags).filter((f) => !FLAGS.includes(f));
  if (unknown.length) throw new UsageError(`error: unknown flag ${unknown.map((f) => `--${f}`).join(", ")} for \`activity\`\nhelp: valid flags: ${FLAGS.map((f) => `--${f}`).join(", ")}`);
  if (args.flags.help) { console.log(ACTIVITY_HELP); return; }
  if (args._.length) throw new UsageError(`error: unexpected argument ${JSON.stringify(args._[0])}\n${ACTIVITY_HELP.split("\n")[0]}`);
  const missing = VALUE_FLAGS.filter((f) => args.flags[f] === true);
  if (missing.length) throw new UsageError(`error: ${missing.map((f) => `--${f}`).join(", ")} needs a value\n${ACTIVITY_HELP.split("\n")[0]}`);
  const v = (f: string) => args.flags[f] as string | undefined;
  const limit = v("limit") === undefined ? undefined : Number(v("limit"));
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new UsageError("error: --limit needs a whole number of at least 1");
  for (const line of activity(home, { since: v("since"), bot: v("bot"), grep: v("grep"), limit, full: args.flags.full === true })) console.log(line);
}
