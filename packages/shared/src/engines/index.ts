import { engineFor, sessionEngine, type Engine, type EngineId } from "../engine.ts";
import type { BotConfig } from "../config.ts";
import type { SessionMeta } from "../sessions.ts";
import { claudeCodeEngine } from "./claude-code.ts";
import { piEngine } from "./pi.ts";

const ENGINES: Record<EngineId, Engine> = { "pi": piEngine, "claude-code": claudeCodeEngine };

export function getEngine(id: EngineId): Engine {
  return ENGINES[id];
}

export function botEngine(bot: BotConfig): Engine {
  return getEngine(engineFor(bot.model));
}

export function transcriptEngine(meta: SessionMeta, bot: BotConfig | undefined): Engine {
  return getEngine(sessionEngine(meta) ?? engineFor(bot?.model));
}
