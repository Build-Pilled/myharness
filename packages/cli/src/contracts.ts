import { UsageError, type Args } from "./args.ts";
import { ID_RE } from "../../shared/src/home.ts";
import { parseSince } from "./since.ts";

export const ACTIVITY_DEFAULT_SINCE = "24h";
export const ACTIVITY_DEFAULT_LIMIT = 50;

type Flag = { type: "boolean" | "string" | "number"; label?: string; defaultValue?: string; description?: string; check?: (v: string) => void };
export type Schema = { args: string; min: number; max: number; flags: Record<string, Flag>; description?: string; check?: (args: Args) => void };
const bool: Flag = { type: "boolean" };
const text: Flag = { type: "string" };
const entry: Flag = { type: "string", check(v) { if (!v.trim()) throw new Error("needs a nonempty entry id"); } };
const number = (min: number, max = Infinity, integer = false): Flag => ({ type: "number", check(v) {
  const n = Number(v);
  if (!v.trim() || !Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n)))
    throw new Error(`needs ${integer ? "a whole number" : "a finite number"} from ${min} to ${max === Infinity ? "Infinity" : max}`);
} });
const botId = (a: Args) => { if (!ID_RE.test(a._[0])) throw new Error(`bot id must match ${ID_RE}`); };
export const schemas: Record<string, Schema> = {
  init: { args: "", min: 0, max: 0, flags: { starter: { ...text, label: "<path>", check(v) { if (!v.trim()) throw new Error("needs a nonempty path"); } } }, description: "Create ~/.myharness-home; --starter copies a starter folder without replacing existing files." },
  bot: { args: "new <id>", min: 1, max: 1, flags: {}, description: "Subcommands: new" },
  "bot new": { args: "<id>", min: 1, max: 1, flags: { name: text, description: text, model: text }, check: botId },
  validate: { args: "", min: 0, max: 0, flags: {}, description: "Check every configuration file." },
  prompt: { args: "<bot>", min: 1, max: 1, flags: {}, description: "Print the exact system prompt." },
  mark: { args: "<bot>", min: 1, max: 1, flags: { light: bool, size: { ...number(Number.MIN_VALUE), description: "SVG size (default 128)" } } },
  log: { args: "", min: 0, max: 0, flags: {}, description: "Configuration history." },
  pi: { args: "<bot> [session]", min: 1, max: 2, flags: {}, description: "Open the engine's terminal UI on a bot session." },
  mcp: { args: "", min: 0, max: 0, flags: {}, description: "Serve MCP over stdin/stdout (JSON-RPC)." },
  daemon: { args: "", min: 0, max: 0, flags: { port: { ...number(0, 65535, true), description: "Listen port; 0 selects an available port" } }, description: "Run myharnessd in the foreground." },
  bots: { args: "", min: 0, max: 0, flags: {}, description: "Bots, rosters, live sessions and unread counts." },
  new: { args: "<bot>", min: 1, max: 1, flags: { folder: text, title: text } },
  sessions: { args: "<bot>", min: 1, max: 1, flags: { folder: text, all: { ...bool, description: "Include archived sessions" } } },
  tidy: { args: "", min: 0, max: 0, flags: { days: { ...number(Number.MIN_VALUE), description: "Idle days (default 15)" }, list: bool, "put-back": text }, description: "Archive idle sessions permanently inside the harness home (work/ scratch deleted); --list, --put-back <id>." },
  say: { args: "<bot|team> <text...>", min: 2, max: Infinity, flags: { session: text, "no-wait": bool }, description: "Send text (variadic); use -- before literal flags. Default session: latest; a team means its lead. Waits for the result: model/engine failure prints a diagnostic to stderr and exits 1, keeping streamed stdout. --no-wait prints the session UUID and exits 0 on delivery acknowledgement, not turn success.", check(a) { if (!a._.slice(1).join(" ")) throw new Error("text is required"); } },
  fork: { args: "<bot> <session>", min: 2, max: 2, flags: { at: entry, before: entry }, check(a) { if ((a.flags.at === undefined) === (a.flags.before === undefined)) throw new Error("exactly one of --at and --before is required"); } },
  bridges: { args: "[bot]", min: 0, max: 1, flags: {} },
  activity: { args: "", min: 0, max: 0, flags: {
    since: { type: "string", defaultValue: ACTIVITY_DEFAULT_SINCE, label: "<30m|2h|1d|ISO date>", description: `window start (default ${ACTIVITY_DEFAULT_SINCE})`, check(v) { parseSince(v, new Date()); } },
    bot: { ...text, label: "<id>", description: "only messages to or from this bot" },
    grep: { ...text, label: "<text>", description: "case-insensitive match on message text, session titles and session ids" },
    limit: { ...number(1, Infinity, true), defaultValue: String(ACTIVITY_DEFAULT_LIMIT), label: "<n>", description: `show the most recent n matches (default ${ACTIVITY_DEFAULT_LIMIT}); the footer still counts all` },
    full: { ...bool, description: "whole messages instead of a one-line preview" },
  } },
  connect: { args: "<a> <b>", min: 2, max: 2, flags: { note: text } },
  disconnect: { args: "<a> <b>", min: 2, max: 2, flags: {} },
  routines: { args: "[bot]", min: 0, max: 1, flags: {} },
  routine: { args: "run <bot>/<name>", min: 1, max: 1, flags: {}, description: "Subcommands: run" },
  "routine run": { args: "<bot>/<name>", min: 1, max: 1, flags: {}, check(a) { const parts = a._[0].split("/"); if (parts.length !== 2 || !ID_RE.test(parts[0]) || !parts[1]) throw new Error("expected <bot>/<name>"); } },
};

export function usage(name: string): string {
  const s = schemas[name];
  return `usage: myharness ${name}${s.args ? ` ${s.args}` : ""}${Object.entries(s.flags).map(([k, f]) => ` [--${k}${f.type === "boolean" ? "" : ` ${f.defaultValue ?? f.label ?? (f.type === "number" ? "<n>" : "<text>")}`}]`).join("")}`;
}

export const ACTIVITY_HELP = `${usage("activity")}

Every message between bots as one timeline, oldest first, in local time. Reads the bridge logs
from disk; the daemon need not run; nothing is written.

${Object.entries(schemas.activity.flags).map(([k, f]) => `  ${(`--${k}${f.label ? ` ${f.label}` : ""}`).padEnd(31)}${f.description}`).join("\n")}

Rows show session ids; the footer gives each session's title once, with message counts per bot.

examples:
  myharness activity --grep T12                 everything about task T12, and which sessions took part
  myharness activity --bot reviewer --since 2h
  myharness activity --grep 6d5b6656 --full     one session's exchanges in full`;

export function commandHelp(name: string): string {
  if (name === "activity") return ACTIVITY_HELP;
  const s = schemas[name];
  return [usage(name), ...(s.description ? ["", s.description] : []), "", ...Object.entries(s.flags).map(([k, f]) => `  --${k}${f.type === "boolean" ? "" : ` ${f.label ?? `<${f.type}>`}`}${f.description ? `  ${f.description}` : ""}`), "  --help  Show this help without running the command"].join("\n");
}

export function input(argv: string[]): { name: string; args: Args; help: boolean } {
  let name = argv[0];
  let tokens = argv.slice(1);
  if (!Object.hasOwn(schemas, name)) throw new UsageError(`error: unknown command "${name}". Run myharness help.`);
  if (["bot", "routine"].includes(name) && tokens[0] && !tokens[0].startsWith("-")) {
    name += ` ${tokens[0]}`;
    tokens = tokens.slice(1);
    if (!Object.hasOwn(schemas, name)) throw new UsageError(`error: unknown subcommand "${name}"\n${commandHelp(argv[0])}`);
  }
  const s = schemas[name];
  const args: Args = { _: [], flags: {} };
  const fail = (message: string): never => { throw new UsageError(`error: ${message.replace(/^error: /, "")}\nhelp: valid flags: ${[...Object.keys(s.flags), "help"].map((f) => `--${f}`).join(", ")}\n${usage(name)}`); };
  const end = tokens.indexOf("--");
  if (tokens.slice(0, end < 0 ? tokens.length : end).includes("--help")) return { name, args, help: true };
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "--") { args._.push(...tokens.slice(i + 1)); break; }
    if (!t.startsWith("-") || t === "-") { args._.push(t); continue; }
    const [key, ...value] = t.replace(/^--/, "").split("=");
    if (!t.startsWith("--") || !Object.hasOwn(s.flags, key)) fail(`unknown flag ${t} for \`${name}\``);
    const flag = s.flags[key];
    if (flag.type === "boolean") {
      if (value.length) fail(`--${key} is boolean; use it without a value`);
      args.flags[key] = true;
      continue;
    }
    const v = value.length ? value.join("=") : tokens[++i];
    if (v === undefined || (!value.length && v.startsWith("--"))) fail(`--${key} needs a value`);
    try { flag.check?.(v); } catch (e) { const message = (e as Error).message; fail(message.startsWith("error:") ? message : `--${key} ${message}`); }
    args.flags[key] = v;
  }
  if (args._.length < s.min || args._.slice(0, s.min).some((v) => !v)) fail("missing required argument");
  if (args._.length > s.max) fail(`unexpected argument ${JSON.stringify(args._[s.max])}`);
  if (name === "bot" || name === "routine") fail("missing subcommand");
  try { s.check?.(args); } catch (e) { fail((e as Error).message); }
  return { name, args, help: false };
}
