import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, isAbsolute, join } from "node:path";
import { parse as parseToml } from "smol-toml";
import { expandHome, ID_RE, layout } from "./home.ts";
import { loadRoutines } from "./routines.ts";
import { parseFrontmatter } from "./frontmatter.ts";

export type Problem = { file: string; message: string };

import { BUILTIN_TOOLS, DEFAULT_THINKING, THINKING, WEB_TOOLS } from "./constants.ts";
export { BUILTIN_TOOLS };

export type MyharnessConfig = {
  listen: string;
  tz: string;
  pi: string[];
  claude: string[];
  idle_timeout_ms: number;
  max_processes: number;
  notify?: string[];
  bot_hotkeys: Record<string, string>;
};

export type BotConfig = {
  id: string;
  name: string;
  description: string;
  model?: string;
  thinking: string;
  cwd: string;
  tools?: string[];
  skills: string[];
  mcp: string[];
  extensions: string[];
  claude_settings?: string;
  context_files: boolean;
  max_processes: number;
  idle_timeout_ms: number;
  mark_seed: string;
  command?: string[];
};

export type Team = { id: string; name: string; lead?: string; members: string[] };

export type McpServer = {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  url?: string;
  headers?: Record<string, string>;
  exposure?: string;
  timeout?: number;
};

export function parseDuration(v: unknown): number | undefined {
  if (typeof v === "number") return v * 1000;
  if (typeof v !== "string") return undefined;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)$/.exec(v.trim());
  if (!m) return undefined;
  const n = Number(m[1]);
  return m[2] === "ms" ? n : m[2] === "s" ? n * 1000 : m[2] === "m" ? n * 60000 : n * 3600000;
}

const overlay = new Map<string, string>();

export function readText(file: string): string | undefined {
  if (overlay.has(file)) return overlay.get(file);
  return existsSync(file) ? readFileSync(file, "utf8") : undefined;
}

export function validateText(home: string, rel: string, text: string): Problem[] {
  const abs = join(home, rel);
  overlay.set(abs, text);
  try {
    return loadAll(home).problems.filter((p) => p.file === abs);
  } finally {
    overlay.delete(abs);
  }
}

function readToml(file: string, problems: Problem[]): Record<string, unknown> | undefined {
  const text = readText(file);
  if (text === undefined) return undefined;
  try {
    return parseToml(text) as Record<string, unknown>;
  } catch (err) {
    problems.push({ file, message: `TOML syntax: ${(err as Error).message.split("\n")[0]}` });
    return undefined;
  }
}

function fields(file: string, raw: Record<string, unknown>, known: string[], problems: Problem[]) {
  for (const key of Object.keys(raw)) {
    if (!known.includes(key)) problems.push({ file, message: `unknown field "${key}"` });
  }
  const bad = (key: string, want: string) => problems.push({ file, message: `"${key}" must be ${want}` });
  return {
    str(key: string, required = false): string | undefined {
      const v = raw[key];
      if (v === undefined) { if (required) problems.push({ file, message: `"${key}" is required` }); return undefined; }
      if (typeof v !== "string") { bad(key, "a string"); return undefined; }
      return v;
    },
    strs(key: string): string[] | undefined {
      const v = raw[key];
      if (v === undefined) return undefined;
      if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) { bad(key, "a list of strings"); return undefined; }
      return v as string[];
    },
    bool(key: string): boolean | undefined {
      const v = raw[key];
      if (v === undefined) return undefined;
      if (typeof v !== "boolean") { bad(key, "true or false"); return undefined; }
      return v;
    },
    int(key: string): number | undefined {
      const v = raw[key];
      if (v === undefined) return undefined;
      if (typeof v !== "number" || !Number.isInteger(v) || v < 1) { bad(key, "a positive integer"); return undefined; }
      return v;
    },
    duration(key: string): number | undefined {
      const v = raw[key];
      if (v === undefined) return undefined;
      const ms = parseDuration(v);
      if (ms === undefined) bad(key, 'a duration such as "10m", "30s" or "1h"');
      return ms;
    },
    table(key: string): Record<string, string> | undefined {
      const v = raw[key];
      if (v === undefined) return undefined;
      if (typeof v !== "object" || v === null || Array.isArray(v) || Object.values(v).some((x) => typeof x !== "string")) {
        bad(key, "a table of strings"); return undefined;
      }
      return v as Record<string, string>;
    },
  };
}

const hostTz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

export function isValidTz(tz: string): boolean {
  try { new Intl.DateTimeFormat("en-US", { timeZone: tz }).format(0); return true; } catch { return false; }
}

function readHotkeys(file: string, raw: unknown, problems: Problem[]): Record<string, string> {
  const out: Record<string, string> = {};
  if (raw === undefined) return out;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    problems.push({ file, message: '"bot_hotkeys" must be a table of digit keys to bot ids, like { 1 = "firstmate" }' });
    return out;
  }
  for (const [key, value] of Object.entries(raw)) {
    if (!/^[1-9]$/.test(key)) { problems.push({ file, message: `"bot_hotkeys" key "${key}" must be a digit from 1 to 9` }); continue; }
    if (typeof value !== "string") { problems.push({ file, message: `"bot_hotkeys" value for "${key}" must be a bot id string` }); continue; }
    out[key] = value;
  }
  return out;
}

export function isLoopbackListen(listen: string): boolean {
  const host = listen.slice(0, listen.lastIndexOf(":"));
  return ["127.0.0.1", "localhost", "[::1]", "::1"].includes(host);
}

export function loadMyharnessConfig(home: string, problems: Problem[] = []): MyharnessConfig {
  const file = layout(home).myharnessToml;
  const raw = readToml(file, problems) ?? {};
  const f = fields(file, raw, ["listen", "tz", "pi", "claude", "idle_timeout", "max_processes", "notify", "bot_hotkeys"], problems);
  const listen = f.str("listen") ?? "127.0.0.1:7797";
  if (!isLoopbackListen(listen)) {
    problems.push({ file, message: `"listen" must be a loopback address, got "${listen}"` });
  }
  const tz = f.str("tz") ?? hostTz();
  if (!isValidTz(tz)) problems.push({ file, message: `"tz" is not an IANA time zone: "${tz}"` });
  const piRaw = raw.pi;
  let pi = ["pi"];
  if (typeof piRaw === "string") pi = [piRaw];
  else if (Array.isArray(piRaw) && piRaw.every((x) => typeof x === "string") && piRaw.length) pi = piRaw as string[];
  else if (piRaw !== undefined) problems.push({ file, message: '"pi" must be a command string or a list of strings' });
  const claudeRaw = raw.claude;
  let claude = ["claude"];
  if (typeof claudeRaw === "string") claude = [claudeRaw];
  else if (Array.isArray(claudeRaw) && claudeRaw.every((x) => typeof x === "string") && claudeRaw.length) claude = claudeRaw as string[];
  else if (claudeRaw !== undefined) problems.push({ file, message: '"claude" must be a command string or a list of strings' });
  const botHotkeys = readHotkeys(file, raw.bot_hotkeys, problems);
  return {
    listen,
    tz,
    pi,
    claude,
    idle_timeout_ms: f.duration("idle_timeout") ?? 600000,
    max_processes: f.int("max_processes") ?? 3,
    notify: f.strs("notify"),
    bot_hotkeys: botHotkeys,
  };
}

export function loadBot(home: string, id: string, defaults: MyharnessConfig, problems: Problem[] = []): BotConfig | undefined {
  const L = layout(home);
  const file = L.botToml(id);
  if (!ID_RE.test(id)) problems.push({ file, message: `bot id "${id}" must match ${ID_RE}` });
  const before = problems.length;
  const raw = readToml(file, problems);
  if (!raw) {
    if (problems.length === before) problems.push({ file, message: "bot.toml is missing" });
    return undefined;
  }
  const f = fields(file, raw, ["name", "description", "model", "thinking", "cwd", "tools", "skills", "mcp", "extensions", "claude_settings",
    "context_files", "max_processes", "idle_timeout", "mark_seed", "command"], problems);
  const settings = f.str("claude_settings");
  const claude_settings = settings === undefined ? undefined : expandHome(settings);
  if (raw.claude_settings !== undefined && (claude_settings === undefined || !isAbsolute(claude_settings))) {
    if (settings !== undefined) problems.push({ file, message: '"claude_settings" must be an absolute path or a path starting with ~/' });
    return undefined;
  }
  const thinking = f.str("thinking");
  if (thinking && !THINKING.includes(thinking)) problems.push({ file, message: `"thinking" must be one of ${THINKING.join(", ")}` });
  const tools = f.strs("tools");
  for (const t of tools ?? []) if (!BUILTIN_TOOLS.includes(t) && !WEB_TOOLS.includes(t)) problems.push({ file, message: `"tools" lists "${t}", which is not a built-in tool (${[...BUILTIN_TOOLS, ...WEB_TOOLS].join(", ")})` });
  const skills = f.strs("skills") ?? [];
  for (const s of skills) if (!existsSync(join(L.skill(s), "SKILL.md"))) problems.push({ file, message: `skill "${s}" not found in ${L.skills}` });
  const mcp = f.strs("mcp") ?? [];
  for (const m of mcp) if (!existsSync(L.mcpServer(m))) problems.push({ file, message: `MCP server "${m}" not found in ${L.mcp}` });
  const description = f.str("description", true) ?? "";
  const command = f.strs("command");
  if (command && command.length === 0) problems.push({ file, message: '"command" must not be empty' });
  return {
    id,
    name: f.str("name", true) ?? id,
    description,
    model: f.str("model"),
    thinking: thinking ?? DEFAULT_THINKING,
    cwd: expandHome(f.str("cwd") ?? "~"),
    tools,
    skills,
    mcp,
    extensions: f.strs("extensions") ?? [],
    claude_settings,
    context_files: f.bool("context_files") ?? false,
    max_processes: f.int("max_processes") ?? defaults.max_processes,
    idle_timeout_ms: f.duration("idle_timeout") ?? defaults.idle_timeout_ms,
    mark_seed: f.str("mark_seed") ?? id,
    command,
  };
}

export function listBotIds(home: string): string[] {
  const dir = layout(home).bots;
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith("."))
    .map((d) => d.name)
    .sort();
}

export function loadTeams(home: string, botIds: string[], problems: Problem[] = []): Team[] {
  const dir = layout(home).teams;
  if (!existsSync(dir)) return [];
  const teams: Team[] = [];
  const teamOf = new Map<string, string>();
  const claim = (bot: string, team: string, file: string): boolean => {
    const other = teamOf.get(bot);
    if (other && other !== team) { problems.push({ file, message: `"${bot}" is already in team "${other}"; a bot belongs to one team` }); return false; }
    teamOf.set(bot, team);
    return true;
  };
  for (const name of readdirSync(dir).filter((n) => n.endsWith(".toml")).sort()) {
    const file = join(dir, name);
    const id = basename(name, ".toml");
    const raw = readToml(file, problems);
    if (!raw) continue;
    const f = fields(file, raw, ["name", "lead", "members"], problems);
    const displayName = f.str("name") ?? id;
    const lead = f.str("lead");
    const members = f.strs("members") ?? [];
    if (lead === "") problems.push({ file, message: `"lead" must be a non-empty string` });
    if (lead && !botIds.includes(lead)) problems.push({ file, message: `lead "${lead}" is not a bot` });
    for (const m of members) if (!botIds.includes(m)) problems.push({ file, message: `member "${m}" is not a bot` });
    if (lead && members.includes(lead)) problems.push({ file, message: `the lead "${lead}" must not be listed in members` });
    if (raw.lead !== undefined && !lead) continue;
    if (lead && !claim(lead, id, file)) continue;
    teams.push({ id, name: displayName, ...(lead ? { lead } : {}), members: members.filter((m) => m !== lead && claim(m, id, file)) });
  }
  return teams;
}

export function loadMcpServer(home: string, name: string, problems: Problem[] = []): McpServer | undefined {
  const file = layout(home).mcpServer(name);
  const raw = readToml(file, problems);
  if (!raw) return undefined;
  const f = fields(file, raw, ["command", "args", "env", "cwd", "url", "headers", "exposure", "timeout"], problems);
  const server: McpServer = {
    name,
    command: f.str("command"),
    args: f.strs("args"),
    env: f.table("env"),
    cwd: f.str("cwd"),
    url: f.str("url"),
    headers: f.table("headers"),
    exposure: f.str("exposure"),
  };
  if (!server.command && !server.url) problems.push({ file, message: 'needs "command" (stdio) or "url" (HTTP)' });
  if (typeof raw.timeout === "number") server.timeout = raw.timeout;
  return server;
}

function validateSkills(dir: string, problems: Problem[]): void {
  if (!existsSync(dir)) return;
  const check = (file: string) => {
    const text = readText(file);
    if (text === undefined) return;
    const { error } = parseFrontmatter(text);
    if (error) problems.push({ file, message: error });
  };
  const direct = join(dir, "SKILL.md");
  if (existsSync(direct)) { check(direct); return; }
  for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.isDirectory() || entry.isSymbolicLink()) check(join(dir, entry.name, "SKILL.md"));
  }
}

export function loadAll(home: string) {
  const problems: Problem[] = [];
  const config = loadMyharnessConfig(home, problems);
  const botIds = listBotIds(home);
  const bots = new Map<string, BotConfig>();
  for (const id of botIds) {
    const bot = loadBot(home, id, config, problems);
    if (bot) bots.set(id, bot);
  }
  for (const [key, id] of Object.entries(config.bot_hotkeys)) {
    if (!botIds.includes(id)) problems.push({ file: layout(home).myharnessToml, message: `"bot_hotkeys" key "${key}": no bot "${id}"` });
  }
  const teams = loadTeams(home, botIds, problems);
  for (const id of botIds) {
    loadRoutines(home, id, config.tz, problems);
    validateSkills(layout(home).botSkills(id), problems);
  }
  validateSkills(layout(home).skills, problems);
  return { config, bots, teams, problems };
}
