import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { Team } from "./config.ts";
import { layout } from "./home.ts";

export function rosterOf(botId: string, teams: Team[]): string[] {
  const ids = new Set<string>();
  for (const t of teams) if (t.lead === botId) for (const m of t.members) if (m !== botId) ids.add(m);
  return [...ids].sort();
}

export function teammatesOf(botId: string, teams: Team[]): string[] {
  const ids = new Set<string>();
  for (const t of teams) {
    if (!t.lead || (t.lead !== botId && !t.members.includes(botId))) continue;
    for (const m of [t.lead, ...t.members]) if (m !== botId) ids.add(m);
  }
  return [...ids].sort();
}

export function leadsOf(botId: string, teams: Team[]): string[] {
  return [...new Set(teams.filter((t) => t.lead && t.members.includes(botId)).map((t) => t.lead!))].sort();
}

export function peersOnDisk(home: string, botId: string): string[] {
  const dir = layout(home).bridges;
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => name.split("--").includes(botId) && existsSync(join(dir, name, "link.toml")))
    .map((name) => name.split("--").find((b) => b !== botId)!)
    .filter(Boolean);
}

export const SEND_DESCRIPTION =
  "Send a message to another bot you can reach. Delivery is asynchronous: the reply, if any, arrives later as a message in this session. " +
  "Use `new_session` with a short title to start a new thread with that bot, for work that should run on its own. " +
  "Without `session` or `new_session` the message continues the one thread this session already has with that bot (a reply goes back where the work came from); if there is none, or several, nothing is sent and the result says what to do.";

