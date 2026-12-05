import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureRepo } from "../../packages/shared/src/git.ts";
import type { MockLLM } from "./mock-llm.ts";

export const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const PI_BIN = join(REPO, "node_modules", ".bin", "pi");

export type BotSpec = { id: string; system?: string; description?: string; extra?: string; model?: string };

export function makeHome(mock: MockLLM, bots: BotSpec[], opts: { teams?: Record<string, { lead?: string; members: string[] }>; port?: number; claude?: string } = {}) {
  const root = mkdtempSync(join(tmpdir(), "myharness-test-"));
  const home = join(root, "home");
  mkdirSync(join(home, "bots"), { recursive: true });
  mkdirSync(join(home, "teams"), { recursive: true });
  writeFileSync(join(home, "myharness.toml"), [
    `listen = "127.0.0.1:${opts.port ?? 0}"`,
    `tz = "UTC"`,
    `pi = ${JSON.stringify(PI_BIN)}`,
    `idle_timeout = "2s"`,
    ...(opts.claude ? [`claude = ${JSON.stringify(opts.claude)}`] : []),
    "",
  ].join("\n"));
  for (const b of bots) addBot(home, b);
  for (const [id, t] of Object.entries(opts.teams ?? {})) {
    writeFileSync(join(home, "teams", `${id}.toml`), `name = "${id}"\n${t.lead ? `lead = "${t.lead}"\n` : ""}members = ${JSON.stringify(t.members)}\n`);
  }
  ensureRepo(home);
  const agentDir = mock.makeAgentDir();
  const env = { ...process.env, MYHARNESS_HOME: home, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1" };
  return { root, home, agentDir, env };
}

export function addBot(home: string, b: BotSpec): void {
  const dir = join(home, "bots", b.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "bot.toml"), [
    `name = "${b.id[0].toUpperCase()}${b.id.slice(1)}"`,
    `description = ${JSON.stringify(b.description ?? `The ${b.id} bot.`)}`,
    `model = ${JSON.stringify(b.model ?? "mock/mock-1")}`,
    b.extra ?? "",
    "",
  ].join("\n"));
  writeFileSync(join(dir, "SYSTEM.md"), b.system ?? `You are ${b.id}.\n`);
}

export async function waitUntil(pred: () => boolean | Promise<boolean>, timeoutMs = 20000, stepMs = 50): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await pred()) return;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error("waitUntil: timed out");
}
