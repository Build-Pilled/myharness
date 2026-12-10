import type { CompactResult, CompactionView } from "./compaction.ts";
import type { BotConfig, MyharnessConfig } from "./config.ts";
import type { SessionMeta, SessionStore } from "./sessions.ts";

export type EngineId = "pi" | "claude-code";

export const CLAUDE_CODE_PREFIX = "claude-code/";

export function engineFor(model: string | null | undefined): EngineId {
  return model?.startsWith(CLAUDE_CODE_PREFIX) ? "claude-code" : "pi";
}

export function sessionEngine(meta: SessionMeta): EngineId | undefined {
  return meta.engine ?? (meta.file ? "pi" : undefined);
}

export type EngineEvent = { type: string; [key: string]: any };
export type Outgoing = { text: string; images?: unknown[]; id?: string; source?: "person" | "automation" };

export interface Agent {
  launchState?: { model?: string; thinking: string };
  send(item: Outgoing, followUp: boolean | "steer"): Promise<{ ok: boolean; error?: string; handled?: boolean; unsent?: boolean }>;
  setLaunch?(model: string | undefined, thinking: string): Promise<{ ok: boolean; error?: string }>;
  compact(instructions?: string): Promise<CompactResult>;
  abort(): Promise<void>;
  setName(title: string): Promise<void>;
  close(): Promise<void>;
  onEvent(cb: (e: EngineEvent) => void): void;
  onExit(cb: () => void): void;
  stderrTail(): string;
}

export type StartOptions = {
  home: string;
  config: MyharnessConfig;
  bot: BotConfig;
  store: SessionStore;
  meta: SessionMeta;
  api: string;
  token: string;
  signal?: AbortSignal;
  log?: (dir: "in" | "out", line: string) => void;
};

export type Msg = {
  compaction?: CompactionView; forkable?: boolean;
  entry: string; role: string; text: string; inputId?: string;
  toolCalls: Array<{ id: string; name: string; arguments: any }>;
  images: Array<{ mimeType: string }>;
  toolName?: string; isError?: boolean; error?: string; timestamp?: string;
  model?: string;
  contextTokens?: number;
};

export interface Engine {
  id: EngineId;
  start(o: StartOptions): Promise<Agent>;
  messages(store: SessionStore, meta: SessionMeta): Msg[];
  pickups?(store: SessionStore, meta: SessionMeta): Array<{ id: string; entry?: string }>;
  lastMessage(store: SessionStore, meta: SessionMeta): { role: string; text: string; at: string | undefined } | null;
  image(store: SessionStore, meta: SessionMeta, entry: string, index: number): { mimeType: string; data: string } | undefined;
  fork(o: { home: string; config: MyharnessConfig; bot: BotConfig; store: SessionStore; src: SessionMeta; entry?: string; position: "before" | "at" }): Promise<{ session: SessionMeta; text?: string }>;
  terminal(o: Omit<StartOptions, "token" | "api" | "log"> & { api?: string; token?: string }): { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv };
}
