import { mkdirBelow, mkdirBotCwd } from "./scoped-io.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { BotConfig, MyharnessConfig } from "./config.ts";
import { layout } from "./home.ts";

const CLI_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "cli", "bin", "myharness.ts");

export function cliShimDir(home: string): string {
  const dir = join(layout(home).log, "bin");
  const file = join(dir, "myharness");
  const script = `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(CLI_PATH)} "$@"\n`;
  if (!existsSync(file) || readFileSync(file, "utf8") !== script) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, script);
    chmodSync(file, 0o755);
  }
  return dir;
}

export function pathWithCli(home: string, path = process.env.PATH ?? ""): string {
  return [cliShimDir(home), ...path.split(":").filter(Boolean)].join(":");
}

export const EXTENSION_PATH = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "pi-extension", "src", "myharness.ts");

export type LaunchOptions = {
  home: string;
  config: MyharnessConfig;
  bot: BotConfig;
  mode: "rpc" | "interactive";
  sessionId: string;
  sessionFile?: string;
  api?: string;
  token?: string;
  env?: NodeJS.ProcessEnv;
};

export type Launch = { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv };

export function piLaunch(o: LaunchOptions): Launch {
  const L = layout(o.home);
  const sessions = L.sessions(o.bot.id);
  mkdirBelow(join(sessions, ".."), sessions);
  mkdirBotCwd(join(sessions, ".."), o.bot.cwd);
  const workspace = L.workspace(o.bot.id, o.sessionId);
  mkdirBelow(join(sessions, ".."), workspace);
  const base = o.bot.command ?? o.config.pi;
  const args = [...base.slice(1)];
  if (o.mode === "rpc") args.push("--mode", "rpc");
  args.push("--session-dir", sessions);
  if (o.sessionFile) args.push("--session", o.sessionFile);
  else args.push("--session-id", o.sessionId);
  args.push("--no-extensions", "-e", EXTENSION_PATH);
  if (o.bot.mcp.length) args.push("-e", "builtin:mcp");
  for (const ext of o.bot.extensions) args.push("-e", ext);
  args.push("--no-skills", "--no-prompt-templates", "--no-themes", "--no-approve");
  if (!o.bot.context_files) args.push("--no-context-files");
  if (o.bot.model) args.push("--model", o.bot.model);
  if (o.bot.thinking) args.push("--thinking", o.bot.thinking);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ...o.env,
    MYHARNESS_HOME: o.home,
    MYHARNESS_BOT: o.bot.id,
    MYHARNESS_SESSION: o.sessionId,
    MYHARNESS_WORKSPACE: workspace,
  };
  env.PATH = pathWithCli(o.home, env.PATH);
  if (o.api) env.MYHARNESS_API = o.api;
  if (o.token) env.MYHARNESS_TOKEN = o.token;
  return { command: base[0], args, cwd: o.bot.cwd, env };
}
