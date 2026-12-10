import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const ID_RE = /^[a-z0-9][a-z0-9-]*$/;

export function myharnessHome(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(expandHome(env.MYHARNESS_HOME ?? join(homedir(), ".myharness-home")));
}

export function expandHome(p: string): string {
  if (p === "~") return homedir();
  if (p.startsWith("~/")) return join(homedir(), p.slice(2));
  return p;
}

export function layout(home: string) {
  return {
    home,
    myharnessToml: join(home, "myharness.toml"),
    bots: join(home, "bots"),
    bot: (id: string) => join(home, "bots", id),
    botToml: (id: string) => join(home, "bots", id, "bot.toml"),
    system: (id: string) => join(home, "bots", id, "SYSTEM.md"),
    botSkills: (id: string) => join(home, "bots", id, "skills"),
    routines: (id: string) => join(home, "bots", id, "routines"),
    notes: (id: string) => join(home, "bots", id, "notes"),
    sessions: (id: string) => join(home, "bots", id, "sessions"),
    workspace: (id: string, sid: string) => join(home, "bots", id, "sessions", sid, "work"),
    teams: join(home, "teams"),
    team: (id: string) => join(home, "teams", `${id}.toml`),
    skills: join(home, "skills"),
    skill: (name: string) => join(home, "skills", name),
    mcp: join(home, "mcp"),
    mcpServer: (name: string) => join(home, "mcp", `${name}.toml`),
    bridges: join(home, "bridges"),
    bridge: (a: string, b: string) => join(home, "bridges", bridgeKey(a, b)),
    log: join(home, "log"),
    bin: join(home, "bin"),
  };
}

export type Layout = ReturnType<typeof layout>;

export function bridgeKey(a: string, b: string): string {
  return [a, b].sort().join("--");
}

export const GITIGNORE = ["bots/*/sessions/", "bridges/*/log.jsonl", "log/", "bin/", "companion/", "session-archive/", "secrets/", "tasks/", ""].join("\n");

export const DAEMON_OWNED = [/^bots\/[^/]+\/sessions(\/|$)/, /^bridges\/[^/]+\/log\.jsonl$/, /^log(\/|$)/, /^bin(\/|$)/, /^companion(\/|$)/, /^secrets(\/|$)/];
