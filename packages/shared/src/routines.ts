import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { Cron, CronDate } from "croner";
import { isOneShotSchedule, scheduleProblem } from "./routine-schedule.ts";
import { isValidTz, readText, type Problem } from "./config.ts";
import { parseFrontmatter } from "./frontmatter.ts";
import { layout } from "./home.ts";

export type Routine = {
  bot: string;
  name: string;
  title: string;
  description: string;
  schedule: string;
  tz: string;
  enabled: boolean;
  session: string;
  folder: string | null;
  body: string;
  file: string;
};

const FIELDS = ["name", "description", "schedule", "tz", "enabled", "session", "folder"];

export function cronOf(r: Pick<Routine, "schedule" | "tz">): Cron {
  const problem = scheduleProblem(r.schedule);
  if (problem) throw new Error(problem);
  return new Cron(r.schedule, { timezone: r.tz, paused: true, mode: "5-part" } as any);
}

export function oneShotAt(r: Pick<Routine, "schedule" | "tz">): Date | null {
  return isOneShotSchedule(r.schedule) ? new CronDate(r.schedule, r.tz).getDate() : null;
}

export function loadRoutines(home: string, bot: string, defaultTz: string, problems: Problem[] = []): Routine[] {
  const dir = layout(home).routines(bot);
  if (!existsSync(dir)) return [];
  const out: Routine[] = [];
  for (const entry of readdirSync(dir).filter((n) => n.endsWith(".md")).sort()) {
    const file = join(dir, entry);
    const { data, body, error } = parseFrontmatter(readText(file) ?? "");
    if (error) { problems.push({ file, message: error }); continue; }
    for (const k of Object.keys(data)) if (!FIELDS.includes(k)) problems.push({ file, message: `unknown field "${k}"` });
    const schedule = typeof data.schedule === "string" ? data.schedule.trim().replace(/\s+/g, " ") : "";
    const tz = typeof data.tz === "string" ? data.tz : defaultTz;
    if (!schedule) { problems.push({ file, message: '"schedule" is required' }); continue; }
    const problem = scheduleProblem(schedule);
    if (problem) { problems.push({ file, message: problem }); continue; }
    if (!isValidTz(tz)) { problems.push({ file, message: `"tz" is not an IANA time zone: "${tz}"` }); continue; }
    try { cronOf({ schedule, tz }); } catch (err) { problems.push({ file, message: `"schedule": ${(err as Error).message}` }); continue; }
    if (data.enabled !== undefined && typeof data.enabled !== "boolean") problems.push({ file, message: '"enabled" must be true or false' });
    const name = basename(entry, ".md");
    const title = typeof data.name === "string" ? data.name : name;
    out.push({
      bot, name, file,
      title,
      description: typeof data.description === "string" ? data.description : "",
      schedule, tz,
      enabled: data.enabled === true,
      session: typeof data.session === "string" && data.session.trim() ? data.session.trim() : title,
      folder: typeof data.folder === "string" ? data.folder : null,
      body: body.trim(),
    });
  }
  return out;
}

export function nextRuns(r: Pick<Routine, "schedule" | "tz">, count: number, from = new Date()): Date[] {
  return cronOf(r).nextRuns(count, from);
}

export function formatInZone(date: Date, tz: string): string {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZoneName: "longOffset",
  }).formatToParts(date).map((p) => [p.type, p.value]));
  const off = String(parts.timeZoneName ?? "GMT").replace("GMT", "") || "+00:00";
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${off}`;
}
