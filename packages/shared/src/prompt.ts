import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadAll, type BotConfig, type Team } from "./config.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { DESCRIPTION_LIMIT } from "./constants.ts";
import { layout } from "./home.ts";
import { rosterOf } from "./roster.ts";

export const CONTRACT_VERSION = 24;

export type PromptSkill = { name: string; description: string; filePath: string; manual?: boolean };
export type PromptInput = {
  id: string;
  name: string;
  botDir: string;
  system: string;
  roster: Array<{ id: string; description: string }>;
  skills: PromptSkill[];
};

export function truncate(text: string, limit = DESCRIPTION_LIMIT): string {
  const oneLine = text.replace(/\s+/g, " ").trim();
  return oneLine.length <= limit ? oneLine : oneLine.slice(0, limit - 1).trimEnd() + "…";
}

export function myharnessBlock(i: PromptInput): string {
  const lines = [
    "## Myharness",
    "",
    `You are the bot \`${i.id}\` (${i.name}). Your files are in ${i.botDir}. Notes you keep for yourself belong in ${i.botDir}/notes/; nothing there is loaded into your context. Temporary files belong in $MYHARNESS_WORKSPACE, a directory of this session's own that is not kept in git.`,
  ];
  if (i.roster.length) {
    lines.push("", "Bots you lead, reachable with send_message:");
    for (const r of i.roster) lines.push(`- ${r.id}: ${truncate(r.description)}`);
  }
  lines.push(
    "",
    "A user message that begins with a line in square brackets was not written by the person you work for: " +
      "`[from <bot> · <session>]` is another bot, " +
      "`[routine <name> · <time>]` is one of your routines" +
      (i.roster.length ? ", `[incident · <bot> · <session>]` reports that a bot's run failed" : "") +
      ". Messages without such a line are from the person. Your plain text reaches only your own transcript; another bot hears from you only through send_message.",
  );
  return lines.join("\n");
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function skillsBlock(skills: PromptSkill[]): string {
  if (!skills.length) return "";
  const items = skills.map((s) =>
    `  <skill>\n    <name>${xml(s.name)}</name>\n    <description>${xml(s.description)}</description>\n    <location>${xml(s.filePath)}</location>\n  </skill>`,
  );
  return [
    "<skills>",
    "The following skills provide specialized instructions for specific tasks.",
    "Use the read tool to load a skill's file when the task matches its description.",
    "When a skill file references a relative path, resolve it against the skill directory (parent of SKILL.md / dirname of the path) and use that absolute path in tool commands.",
    "",
    "<available_skills>",
    ...items,
    "</available_skills>",
    "</skills>",
  ].join("\n");
}

export function renderPrompt(i: PromptInput): string {
  return [i.system.trimEnd(), myharnessBlock(i), skillsBlock(i.skills)].filter((p) => p.length > 0).join("\n\n");
}

export function skillPaths(home: string, bot: BotConfig): string[] {
  const L = layout(home);
  const paths: string[] = [];
  if (existsSync(L.botSkills(bot.id))) paths.push(L.botSkills(bot.id));
  for (const name of bot.skills) if (existsSync(L.skill(name))) paths.push(L.skill(name));
  return paths;
}

export function findSkills(paths: string[]): PromptSkill[] {
  const found: PromptSkill[] = [];
  const seen = new Set<string>();
  const add = (file: string, fallbackName: string) => {
    const { data } = parseFrontmatter(readFileSync(file, "utf8"));
    const name = typeof data.name === "string" ? data.name : fallbackName;
    if (seen.has(name)) return;
    seen.add(name);
    found.push({ name, description: typeof data.description === "string" ? data.description : "", filePath: file, manual: data["disable-model-invocation"] === true });
  };
  for (const p of paths) {
    const direct = join(p, "SKILL.md");
    if (existsSync(direct)) { add(direct, p.split("/").pop()!); continue; }
    for (const entry of readdirSync(p).sort()) {
      const file = join(p, entry, "SKILL.md");
      if (statSync(join(p, entry)).isDirectory() && existsSync(file)) add(file, entry);
    }
  }
  return found;
}

export function discoverSkills(paths: string[]): PromptSkill[] {
  return findSkills(paths).filter((s) => !s.manual);
}

export function expandSkillCommand(text: string, skills: PromptSkill[]): string {
  if (!text.startsWith("/skill:")) return text;
  const space = text.indexOf(" ");
  const name = space === -1 ? text.slice(7) : text.slice(7, space);
  const args = space === -1 ? "" : text.slice(space + 1).trim();
  const skill = skills.find((s) => s.name === name);
  if (!skill) return text;
  const body = parseFrontmatter(readFileSync(skill.filePath, "utf8")).body.trim();
  const block = `<skill name="${skill.name}" location="${skill.filePath}">\nReferences are relative to ${dirname(skill.filePath)}.\n\n${body}\n</skill>`;
  return args ? `${block}\n\n${args}` : block;
}

export function promptInput(home: string, bot: BotConfig, bots: Map<string, BotConfig>, teams: Team[], skills?: PromptSkill[]): PromptInput {
  const L = layout(home);
  const systemFile = L.system(bot.id);
  return {
    id: bot.id,
    name: bot.name,
    botDir: L.bot(bot.id),
    system: existsSync(systemFile) ? readFileSync(systemFile, "utf8") : "",
    roster: rosterOf(bot.id, teams).map((id) => ({ id, description: bots.get(id)?.description ?? "" })),
    skills: skills ?? discoverSkills(skillPaths(home, bot)),
  };
}

export function assemblePrompt(home: string, botId: string, skills?: PromptSkill[]): string {
  const { bots, teams } = loadAll(home);
  const bot = bots.get(botId);
  if (!bot) throw new Error(`no valid bot "${botId}"`);
  return renderPrompt(promptInput(home, bot, bots, teams, skills));
}
