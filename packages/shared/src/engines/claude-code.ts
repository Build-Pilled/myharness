import { mkdirBelow, mkdirBotCwd, scopedIO, isFileIOError, reportIOError } from "../scoped-io.ts";
import { compactionText, type CompactResult } from "../compaction.ts";
import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, existsSync, fstatSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { fileURLToPath } from "node:url";
import { loadAll, loadMcpServer, type BotConfig, type MyharnessConfig } from "../config.ts";
import { PI_DEFAULT_TOOLS, WEB_TOOLS } from "../constants.ts";
import { CLAUDE_CODE_PREFIX, type Agent, type Engine, type EngineEvent, type Msg, type Outgoing, type StartOptions } from "../engine.ts";
import { layout } from "../home.ts";
import { NO_RECEIPT_ERROR } from "../outbound.ts";
import { pathWithCli } from "../launch.ts";
import { expandSkillCommand, findSkills, promptInput, renderPrompt, skillPaths } from "../prompt.ts";
import type { SessionMeta, SessionStore } from "../sessions.ts";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "cli", "bin", "myharness.ts");

export const CLAUDE_CODE_MODELS = [
  { id: "claude-fable-5-1", name: "Fable 5.1" },
  { id: "claude-opus-5-5", name: "Opus 5.5" },
  { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
  { id: "claude-haiku-4-5", name: "Haiku 4.5" },
];

const TOOL_NAMES: Record<string, string> = {
  read: "Read", write: "Write", edit: "Edit", bash: "Bash", grep: "Grep", find: "Glob", ls: "Glob",
  web_search: "WebSearch", web_fetch: "WebFetch",
};
const EFFORT: Record<string, string> = { off: "low", minimal: "low", low: "low", medium: "medium", high: "high", xhigh: "xhigh", max: "max" };
const LAUNCH_CONTROL_TIMEOUT_MS = 3000;
const ACCOUNT_ENV = [
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS",
  "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY",
];

export function claudeModel(model: string | null | undefined): string | undefined {
  return model?.startsWith(CLAUDE_CODE_PREFIX) ? model.slice(CLAUDE_CODE_PREFIX.length) : undefined;
}

export function claudeTools(bot: BotConfig): string {
  const names = bot.tools ?? [...PI_DEFAULT_TOOLS, ...WEB_TOOLS];
  return [...new Set(names.map((t) => TOOL_NAMES[t]).filter(Boolean))].join(",");
}

export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
}

function interpolate(values?: Record<string, string>): Record<string, string> | undefined {
  if (!values) return undefined;
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, "${$1}")]));
}

function mcpConfig(home: string, bot: BotConfig, myharnessEnv: Record<string, string>): string {
  const servers: Record<string, unknown> = {
    myharness: { type: "stdio", command: process.execPath, args: [CLI, "mcp"], env: myharnessEnv },
  };
  for (const name of bot.mcp) {
    const s = loadMcpServer(home, name);
    if (!s || name === "myharness") continue;
    if (s.command) servers[name] = { type: "stdio", command: s.command, args: s.args ?? [], env: interpolate(s.env) };
    else if (s.url) servers[name] = { type: "http", url: s.url, headers: interpolate(s.headers) };
  }
  return JSON.stringify({ mcpServers: servers });
}

function assembled(home: string, botId: string): { prompt: string; bot: BotConfig } {
  const all = loadAll(home);
  const bot = all.bots.get(botId);
  if (!bot) throw new Error(`bot "${botId}" has no valid bot.toml`);
  return { prompt: renderPrompt(promptInput(home, bot, all.bots, all.teams)), bot };
}

type LaunchInput = { home: string; config: MyharnessConfig; bot: BotConfig; store: SessionStore; meta: SessionMeta; api?: string; token?: string; prompt: string; interactive?: boolean };

function launch(o: LaunchInput): { command: string; args: string[]; cwd: string; env: NodeJS.ProcessEnv } {
  if (o.bot.claude_settings) {
    try { JSON.parse(readFileSync(o.bot.claude_settings, "utf8")); }
    catch { throw new Error(`Cannot launch bot "${o.bot.id}": claude_settings file "${o.bot.claude_settings}" must be readable, valid JSON`); }
  }
  mkdirBelow(join(o.store.dir, ".."), o.store.dir);
  mkdirBotCwd(join(o.store.dir, ".."), o.bot.cwd);
  const workspace = layout(o.home).workspace(o.bot.id, o.meta.id);
  mkdirBelow(join(o.store.dir, ".."), workspace);
  const promptFile = join(o.store.dir, `${o.meta.id}.system.md`);
  writeFileSync(promptFile, o.prompt, { mode: 0o600 });
  const myharnessEnv: Record<string, string> = { MYHARNESS_HOME: o.home, MYHARNESS_BOT: o.bot.id, MYHARNESS_SESSION: o.meta.id, MYHARNESS_WORKSPACE: workspace };
  if (o.api) myharnessEnv.MYHARNESS_API = o.api;
  if (o.token) myharnessEnv.MYHARNESS_TOKEN = o.token;
  const [command, ...pre] = o.config.claude;
  const args = [...pre];
  if (!o.interactive) args.push("-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages");
  const model = claudeModel(o.bot.model);
  if (model) args.push("--model", model);
  if (o.bot.thinking && EFFORT[o.bot.thinking]) args.push("--effort", EFFORT[o.bot.thinking]);
  args.push(
    "--system-prompt-file", promptFile, "--system-prompt-snapshot", "off",
    "--tools", claudeTools(o.bot),
    "--strict-mcp-config", "--mcp-config", mcpConfig(o.home, o.bot, myharnessEnv),
    "--setting-sources", "",
    "--permission-mode", "bypassPermissions",
  );
  if (o.bot.claude_settings) args.push("--settings", o.bot.claude_settings);
  if (transcriptFile(o.meta)) args.push("--resume", o.meta.id);
  else if (o.meta.fork_at !== undefined && o.meta.forked_from) {
    args.push("--resume", o.meta.forked_from.session, "--fork-session", "--session-id", o.meta.id);
    if (o.meta.fork_at) args.push("--resume-session-at", o.meta.fork_at);
  } else args.push("--session-id", o.meta.id);
  if (o.meta.title) args.push("--name", o.meta.title);
  const env: NodeJS.ProcessEnv = { ...process.env, ...myharnessEnv, PATH: pathWithCli(o.home) };
  for (const k of ACCOUNT_ENV) delete env[k];
  if (!o.bot.context_files) env.CLAUDE_CODE_DISABLE_CLAUDE_MDS = "1";
  env.DISABLE_AUTOUPDATER = "1";
  env.CLAUDE_CODE_DISABLE_ATTACHMENTS = "1";
  env.CLAUDE_CODE_DISABLE_AUTO_MEMORY = "1";
  env.CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS = "1";
  return { command, args, cwd: o.bot.cwd, env };
}

const fileCache = new Map<string, string>();

export function transcriptFile(meta: SessionMeta): string | undefined {
  if (meta.file && isAbsolute(meta.file) && existsSync(meta.file)) return meta.file;
  const cached = fileCache.get(meta.id);
  if (cached && existsSync(cached)) return cached;
  const projects = join(claudeConfigDir(), "projects");
  if (!existsSync(projects)) return undefined;
  for (const dir of readdirSync(projects)) {
    const f = join(projects, dir, `${meta.id}.jsonl`);
    if (existsSync(f)) { fileCache.set(meta.id, f); return f; }
  }
  return undefined;
}

type Entry = { recoveredCompaction?: boolean; subtype?: string; logicalParentUuid?: string; compactMetadata?: any; isCompactSummary?: boolean; version?: string; type: string; uuid?: string; parentUuid?: string | null; timestamp?: string; isMeta?: boolean; isSidechain?: boolean; isApiErrorMessage?: boolean; message?: any; attachment?: any };

function readTranscript(file: string): Entry[] {
  const out: Entry[] = [];
  const seen = new Set<string>();
  for (const line of readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const entry: Entry = JSON.parse(line);
      if (entry.uuid) {
        if (seen.has(entry.uuid)) continue;
        seen.add(entry.uuid);
      }
      out.push(entry);
    } catch {   }
  }
  return out;
}

function branch(entries: Entry[], leaf?: string | null, display = false): Entry[] {
  const byId = new Map(entries.filter((e) => e.uuid).map((e) => [e.uuid!, e]));
  const last = leaf ?? [...entries].reverse().find((e) => e.uuid && (e.type === "user" || e.type === "assistant"))?.uuid;
  const path: Entry[] = [];
  let cur = last ? byId.get(last) : undefined;
  const seen = new Set<string>();
  while (cur && !seen.has(cur.uuid!)) {
    seen.add(cur.uuid!); path.push(cur);
    const parent: string | null | undefined = cur.parentUuid ?? (display && cur.subtype === "compact_boundary" ? cur.logicalParentUuid : undefined);
    cur = parent ? byId.get(parent) : undefined;
  }
  const ordered = path.reverse();
  return display ? recoverCompactions(leaf ? entries.slice(0, entries.findIndex((e) => e.uuid === leaf) + 1) : entries, ordered) : ordered;
}

const displayName = (name: string) => name.replace(/^mcp__myharness__/, "");
const textOfBlocks = (content: unknown): string =>
  typeof content === "string" ? content : Array.isArray(content) ? content.filter((b: any) => b?.type === "text").map((b: any) => b.text).join("") : "";

function recoverCompactions(entries: Entry[], path: Entry[]): Entry[] {
  const onPath = new Set(path);
  const byId = new Map(entries.filter((e) => e.uuid).map((e) => [e.uuid, e]));
  const groups: { boundary: Entry; records: Entry[] }[] = [];
  for (const [index, boundary] of entries.entries()) {
    if (boundary.subtype !== "compact_boundary" || boundary.isSidechain || onPath.has(boundary)) continue;
    const parent = byId.get(boundary.logicalParentUuid);
    if (parent && !onPath.has(parent)) continue;
    const records = [boundary];
    for (const e of entries.slice(index + 1)) {
      if (e.subtype === "compact_boundary") break;
      if (e.isSidechain) continue;
      const text = textOfBlocks(e.message?.content);
      if ((e.isCompactSummary && e.parentUuid === boundary.uuid)
        || /^<local-command-caveat>|^<command-name>\/compact<|^<local-command-stdout>/.test(text)) records.push(e);
      else if ((e.type === "user" || e.type === "assistant") && !e.isMeta) break;
    }
    groups.push({ boundary, records });
  }
  if (!groups.length) return path;
  const grouped = new Set(groups.flatMap((g) => g.records));
  const base = path.filter((e) => !grouped.has(e));
  const slots = new Map<number, Entry[]>();
  for (const { boundary, records } of groups) {
    const anchor = base.findIndex((e) => e.uuid === boundary.logicalParentUuid);
    const next = boundary.timestamp ? base.findIndex((e) => e.timestamp && e.timestamp > boundary.timestamp!) : 0;
    const slot = anchor >= 0 ? anchor + 1 : next < 0 ? base.length : next;
    slots.set(slot, [...(slots.get(slot) ?? []), ...records.map((e) => e === boundary ? { ...e, recoveredCompaction: true } : e)]);
  }
  return base.flatMap((e, index) => [...(slots.get(index) ?? []), e]).concat(slots.get(base.length) ?? []);
}

function contextOfUsage(u: any): number | undefined {
  const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : 0);
  if (!u || typeof u !== "object") return undefined;
  const n = num(u.input_tokens) + num(u.cache_read_input_tokens) + num(u.cache_creation_input_tokens);
  return n > 0 ? n : undefined;
}

function messagesOfBranch(path: Entry[]): Msg[] {
  const out: Msg[] = [];
  const toolNames = new Map<string, string>();
  let current: (Msg & { _mid?: string }) | undefined;
  let compactScaffold = false;
  let marker: Msg | undefined;
  let markerInput: Parameters<typeof compactionText>[0] | undefined;
  const newest = path.findLastIndex((e) => e.subtype === "compact_boundary" && !e.recoveredCompaction);
  for (const [index, e] of path.entries()) {
    if (e.isSidechain) continue;
    if (e.subtype === "compact_boundary") {
      current = undefined;
      const md = e.compactMetadata ?? {};
      markerInput = { engine: "Claude Code", version: e.version, summary: "", reason: md.trigger,
        before: md.preTokens, after: md.postTokens, durationMs: md.durationMs, records: [] };
      marker = { entry: e.uuid!, role: "compaction", text: compactionText(markerInput), toolCalls: [], images: [], timestamp: e.timestamp,
        compaction: { engine: "claude-code", missingHistory: !!e.logicalParentUuid && !path.some((x) => x.uuid === e.logicalParentUuid) } };
      out.push(marker); continue;
    }
    const nativeText = textOfBlocks(e.message?.content);
    if (/^<command-name>\/compact</.test(nativeText)) compactScaffold = true;
    if (e.isCompactSummary || (marker && /^<local-command-caveat>/.test(nativeText)) || /^<command-name>\/compact</.test(nativeText) || ((marker || compactScaffold) && /^<local-command-stdout>/.test(nativeText))) {
      current = undefined;
      if (marker && markerInput) {
        if (e.isCompactSummary) markerInput.summary = nativeText;
        else {
          markerInput.records!.push(nativeText);
          const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(nativeText);
          if (args) markerInput.instructions = args[1];
        }
        marker.text = compactionText(markerInput);
      }
      continue;
    }
    if (e.isMeta) continue;
    marker = undefined; markerInput = undefined; compactScaffold = false;
    if (e.type === "attachment" && e.attachment?.type === "queued_command") {
      current = undefined;
      const a = e.attachment;
      const content = a.prompt;
      out.push({ entry: e.uuid!, inputId: a.source_uuid, forkable: index >= newest, role: "user", text: textOfBlocks(content), toolCalls: [],
        images: Array.isArray(content) ? content.filter((b: any) => b?.type === "image").map((b: any) => ({ mimeType: b.source?.media_type ?? "image/png" })) : [], timestamp: e.timestamp });
      continue;
    }
    const m = e.message;
    if (e.type === "assistant" && m) {
      const mid = m.id ?? e.uuid;
      if (!current || current._mid !== mid) {
        current = { entry: e.uuid!, role: "assistant", text: "", toolCalls: [], images: [], timestamp: e.timestamp, forkable: index >= newest, _mid: mid };
        out.push(current);
      }
      current.entry = e.uuid!;
      if (!current.model && typeof m.model === "string" && m.model && m.model !== "<synthetic>") current.model = `${CLAUDE_CODE_PREFIX}${m.model}`;
      const context = contextOfUsage(m.usage);
      if (context) current.contextTokens = context;
      for (const b of Array.isArray(m.content) ? m.content : []) {
        if (b?.type === "text") current.text += b.text;
        if (b?.type === "tool_use") { toolNames.set(b.id, displayName(b.name)); current.toolCalls.push({ id: b.id, name: displayName(b.name), arguments: b.input }); }
      }
      if (e.isApiErrorMessage) { current.error = current.text || "The model returned an error."; current.text = ""; }
      continue;
    }
    current = undefined;
    if (e.type !== "user" || !m) continue;
    const content = m.content;
    const results = Array.isArray(content) ? content.filter((b: any) => b?.type === "tool_result") : [];
    if (results.length) {
      for (const r of results) {
        out.push({ entry: e.uuid!, role: "toolResult", text: textOfBlocks(r.content) || (typeof r.content === "string" ? r.content : ""), toolCalls: [], images: [], toolName: toolNames.get(r.tool_use_id), isError: !!r.is_error, timestamp: e.timestamp });
      }
      continue;
    }
    const images = Array.isArray(content) ? content.filter((b: any) => b?.type === "image").map((b: any) => ({ mimeType: String(b.source?.media_type ?? "image/png") })) : [];
    out.push({ entry: e.uuid!, inputId: e.uuid, forkable: index >= newest, role: "user", text: textOfBlocks(content), toolCalls: [], images, timestamp: e.timestamp });
  }
  return out.map(({ _mid, ...m }: any) => m);
}

function sourceView(store: SessionStore, meta: SessionMeta, display = true): Entry[] {
  const src = meta.forked_from ? store.get(meta.forked_from.session) : undefined;
  const file = src ? transcriptFile(src) : undefined;
  if (!file) return [];
  const entries = readTranscript(file);
  return meta.fork_at === null ? branch(entries, undefined, display) : branch(entries, meta.fork_at, display);
}

function pathOf(store: SessionStore, meta: SessionMeta, display = true): Entry[] {
  const file = transcriptFile(meta);
  if (file) return branch(readTranscript(file), undefined, display);
  return meta.fork_at !== undefined ? sourceView(store, meta, display) : [];
}

function tailMessage(file: string, tailBytes = 64 * 1024): { role: string; text: string; at: string | undefined } | null {
  const fd = openSync(file, "r");
  try {
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - tailBytes);
    const buf = Buffer.alloc(size - start);
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    if (start > 0) lines.shift();
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const e: Entry = JSON.parse(lines[i]);
        if ((e.type !== "user" && e.type !== "assistant") || e.isMeta || e.isSidechain || e.isCompactSummary || /^<command-name>\/compact</.test(textOfBlocks(e.message?.content))
          || (textOfBlocks(e.message?.content).startsWith("<local-command-stdout>") && /^<command-name>\/compact</.test(lines.slice(0, i).reverse().map((line) => {
            try { return textOfBlocks(JSON.parse(line).message?.content); } catch { return ""; }
          }).find((text) => text.startsWith("<command-name>")) ?? ""))) continue;
        const content = e.message?.content;
        if (Array.isArray(content) && content.some((b: any) => b?.type === "tool_result")) continue;
        const text = textOfBlocks(content).trim();
        if (text) return { role: e.type, text, at: e.timestamp };
      } catch {   }
    }
    return null;
  } finally {
    closeSync(fd);
  }
}

class ClaudeAgent implements Agent {
  launchState: { model?: string; thinking: string };
  private child?: ChildProcess;
  private prompt: string;
  private events: Array<(e: EngineEvent) => void> = [];
  private exits: Array<() => void> = [];
  private stderr = "";
  private closed = false;
  private restarting = false;
  private busy = false;
  private compactReply?: { resolve: (r: CompactResult) => void; before?: number; after?: number; error?: string; boundary?: boolean };
  private awaitingPickup = new Set<string>();
  private generation = 0;
  private stopping = false;
  private touched = new Set<string>();
  private fileRecorded = false;
  private changingLaunch = false;
  private launchReply?: { requestId: string; resolve: (response: any) => void; reject: (error: Error) => void };
  private o: StartOptions;

  constructor(o: StartOptions, prompt: string) {
    this.o = o;
    this.prompt = prompt;
    this.launchState = { model: o.bot.model, thinking: o.bot.thinking };
  }

  spawn(): Promise<void> {
    const meta = this.o.store.get(this.o.meta.id) ?? this.o.meta;
    const l = launch({ ...this.o, meta, prompt: this.prompt });
    const child = spawn(l.command, l.args, { cwd: l.cwd, env: l.env, stdio: ["pipe", "pipe", "pipe"] });
    this.child = child;
    const decoder = new StringDecoder("utf8");
    let buf = "";
    child.stdout!.on("data", (chunk: Buffer) => {
      buf += decoder.write(chunk);
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        this.o.log?.("in", line);
        let frame: any;
        try { frame = JSON.parse(line); } catch { continue; }
        scopedIO({ bot: this.o.bot.id, session: this.o.meta.id, path: this.o.store.dir, operation: "Claude Code frame" }, () => this.onLine(frame));
      }
    });
    child.stderr!.on("data", (d: Buffer) => { this.stderr = (this.stderr + d.toString()).slice(-8000); });
    child.on("exit", () => {
      if (this.child !== child) return;
      this.child = undefined;
      this.finishCompact({ ok: false, error: "Compaction status unknown; reload the thread before retrying" });
      this.launchReply?.reject(new Error("Claude Code exited while changing model or thinking"));
      if (this.restarting || this.changingLaunch) return;
      this.awaitingPickup.clear();
      if (this.busy) { this.busy = false; this.emit({ type: "agent_settled", failed: true }); }
      this.closed = true;
      for (const cb of this.exits) cb();
    });
    child.on("error", (err) => { this.stderr += `\n${err.message}`; });
    return new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  }

  private emit(e: EngineEvent): void { for (const cb of this.events) cb(e); }

  private onLine(e: any): void {
    if (e.type === "control_response") {
      const response = e.response ?? e;
      const pending = this.launchReply;
      if (pending && response.request_id === pending.requestId) pending.resolve(response);
      return;
    }
    if (e.type === "command_lifecycle" && this.awaitingPickup.has(e.command_uuid)) {
      if (e.state === "started") {
        this.awaitingPickup.delete(e.command_uuid);
        this.emit({ type: "input_state", id: e.command_uuid, state: "picked_up" });
      } else if (["refused", "discarded", "cancelled"].includes(e.state)) {
        this.awaitingPickup.delete(e.command_uuid);
        this.emit({ type: "input_state", id: e.command_uuid, state: "delivery_unknown", error: `Claude Code ${e.state} input. Retry manually; it may already have been picked up.` });
      }
      return;
    }
    if (e.type === "system" && e.subtype === "init") {
      if (!this.busy) { this.busy = true; this.emit({ type: "agent_start" }); }
      return;
    }
    if (e.type === "system" && e.subtype === "compact_boundary" && this.compactReply) {
      const m = e.compact_metadata ?? {};
      Object.assign(this.compactReply, { boundary: true, before: m.pre_tokens, after: m.post_tokens });
      return;
    }
    if (e.type === "system" && e.subtype === "status" && (e.compact_error || e.compact_result?.error) && this.compactReply) this.compactReply.error = String(e.compact_error ?? e.compact_result.error);
    if (e.type === "stream_event") {
      const ev = e.event;
      if (ev?.type === "content_block_delta" && ev.delta?.type === "text_delta") this.emit({ type: "message_update", assistantMessageEvent: { type: "text_delta", delta: ev.delta.text } });
      return;
    }
    if (e.type === "assistant") {
      if (this.compactReply && e.local_command_run?.command === "compact") {
        if (e.local_command_outcome?.kind !== "success") this.compactReply.error = textOfBlocks(e.message?.content);
        return;
      }
      for (const b of e.message?.content ?? []) {
        if (b?.type !== "tool_use") continue;
        this.emit({ type: "tool_execution_start", toolName: displayName(b.name), args: b.input });
        const path = b.input?.file_path ?? b.input?.notebook_path;
        if (["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(b.name) && typeof path === "string") this.noteTouched(path);
      }
      this.emit({ type: "message_end", message: { ...e.message, isApiErrorMessage: e.isApiErrorMessage } });
      return;
    }
    if (e.type === "user") {
      if (this.compactReply) {
        const text = textOfBlocks(e.message?.content);
        if (text.startsWith("<local-command-stdout>") && !this.compactReply.boundary) this.compactReply.error = text.replace(/<\/?local-command-stdout>/g, "");
      }
      this.emit({ type: "message_end" }); return;
    }
    if (e.type === "result") {
      if (!this.fileRecorded) {
        scopedIO({ bot: this.o.bot.id, session: this.o.meta.id, path: this.o.store.dir, operation: "record transcript" }, () => {
          const meta = this.o.store.get(this.o.meta.id);
          const file = meta && transcriptFile(meta);
          if (meta && file) {
            if (meta.file !== file) this.o.store.update(meta.id, { file });
            this.fileRecorded = true;
          }
        });
      }
      if (e.is_error && e.subtype !== "error_during_execution") this.emit({ type: "myharness_error", error: String(e.result ?? e.errors?.[0] ?? e.subtype) });
      if (this.compactReply) {
        const r = this.compactReply;
        this.busy = false;
        this.finishCompact({ ok: !!r.boundary && !e.is_error, before: r.before, after: r.after,
          error: r.boundary && !e.is_error ? undefined : r.error ?? String(e.result || e.errors?.[0] || "Compaction status unknown; reload the thread before retrying") });
        return;
      }
      this.emit({ type: "turn_end", failed: !!e.is_error });
      for (const id of this.awaitingPickup) this.emit({ type: "input_state", id, state: "delivery_unknown", error: NO_RECEIPT_ERROR });
      this.awaitingPickup.clear();
      if (this.busy) { this.busy = false; this.emit({ type: "agent_settled" }); void this.flushTouched(); }
    }
  }

  private noteTouched(path: string): void {
    const root = resolve(this.o.home) + "/";
    const abs = resolve(this.o.bot.cwd, path.replace(/^~(?=\/)/, homedir()));
    if (abs.startsWith(root)) this.touched.add(abs.slice(root.length));
  }

  private async flushTouched(): Promise<void> {
    if (!this.touched.size) return;
    const paths = [...this.touched];
    this.touched.clear();
    try {
      await fetch(`${this.o.api}/touched`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${this.o.token}` }, body: JSON.stringify({ paths }) });
    } catch {   }
  }

  async send(item: Outgoing, followUp: boolean | "steer") {
    const generation = this.generation;
    if (this.stopping) return { ok: false, unsent: true, error: "Stopping Claude Code before dispatch. Retry manually." };
    if (this.closed) return { ok: false, unsent: true, error: "the Claude Code process has exited" };
    if (!followUp && !this.busy) {
      try {
        const now = assembled(this.o.home, this.o.bot.id).prompt;
        if (now !== this.prompt) {
          this.prompt = now;
          try { await this.restart(); }
          catch (err) { return { ok: false, unsent: true, error: err instanceof Error ? err.message : String(err) }; }
        }
      } catch {   }
    }
    let text = item.text;
    try { text = expandSkillCommand(text, findSkills(skillPaths(this.o.home, this.o.bot))); } catch {   }
    const content = item.images?.length
      ? [...(item.images as any[]).map((i) => ({ type: "image", source: { type: "base64", media_type: i.mimeType ?? "image/png", data: i.data } })), { type: "text", text }]
      : text;
    if (this.busy && followUp !== "steer") return { ok: false, unsent: true, error: "Follow-ups must remain in the daemon queue until settlement" };
    if (this.stopping || generation !== this.generation) return { ok: false, unsent: true, error: "Stopped before dispatch. Retry manually." };
    if (!this.child?.stdin?.writable) return { ok: false, unsent: true, error: "the Claude Code process is not writable" };
    const uuid = item.id ?? randomUUID();
    const line = JSON.stringify({ type: "user", uuid, ...(item.source === "person" ? { origin: { kind: "human" } } : {}), message: { role: "user", content } });
    if (item.id) this.awaitingPickup.add(item.id);
    if (!this.busy) { this.busy = true; this.emit({ type: "agent_start" }); }
    await new Promise<void>((resolve, reject) => this.child!.stdin!.write(line + "\n", (err) => err ? reject(err) : resolve()));
    return { ok: true };
  }

  private finishCompact(result: CompactResult) {
    const reply = this.compactReply; this.compactReply = undefined; reply?.resolve(result);
  }
  async compact(instructions?: string): Promise<CompactResult> {
    if (this.busy || this.compactReply) return { ok: false, error: "Claude Code is busy" };
    const result = new Promise<CompactResult>((resolve) => { this.compactReply = { resolve }; });
    try {
      const sent = await this.send({ text: `/compact${instructions ? ` ${instructions}` : ""}`, source: "person" }, false);
      if (!sent.ok) this.finishCompact({ ok: false, error: sent.error });
    } catch (e) { this.finishCompact({ ok: false, error: (e as Error).message }); }
    return result;
  }

  private async restart(): Promise<void> {
    if (this.closed) throw new Error("Claude Code is closing");
    const old = this.child;
    if (!old) { await this.spawnRestart(); return; }
    this.restarting = true;
    old.stdin?.end();
    old.kill("SIGTERM");
    await new Promise<void>((r) => { if (old.exitCode !== null) r(); else old.once("exit", () => r()); });
    this.restarting = false;
    if (this.closed) throw new Error("Claude Code is closing");
    await this.spawnRestart();
  }

  private async spawnRestart(): Promise<void> {
    try { await this.spawn(); }
    catch (err) {
      this.closed = true;
      if (isFileIOError(err)) reportIOError({ bot: this.o.bot.id, session: this.o.meta.id, path: this.o.store.dir, operation: "restart Claude Code" }, err);
      this.stderr = err instanceof Error ? err.message : String(err);
      this.emit({ type: "myharness_error", error: this.stderr });
      for (const cb of this.exits) cb();
      throw err;
    }
  }

  private launchControl(request: { subtype: string; [key: string]: unknown }): Promise<any> {
    const stdin = this.child?.stdin;
    if (!stdin?.writable) return Promise.reject(new Error("the Claude Code process is not writable"));
    if (this.launchReply) return Promise.reject(new Error("another Claude Code launch change is pending"));
    const requestId = randomUUID();
    return new Promise((resolve, reject) => {
      const finish = (response?: any, error?: Error) => {
        if (this.launchReply?.requestId !== requestId) return;
        this.launchReply = undefined;
        clearTimeout(timer);
        if (error) reject(error); else resolve(response);
      };
      const timer = setTimeout(() => finish(undefined, new Error(`Claude Code ${request.subtype} timed out`)), LAUNCH_CONTROL_TIMEOUT_MS);
      this.launchReply = { requestId, resolve: (response) => finish(response), reject: (error) => finish(undefined, error) };
      stdin.write(JSON.stringify({ type: "control_request", request_id: requestId, request }) + "\n", (err) => {
        if (err) finish(undefined, err);
      });
    });
  }

  async setLaunch(model: string | undefined, thinking: string) {
    const previous = this.launchState;
    this.o.bot = { ...this.o.bot, model, thinking };
    this.changingLaunch = true;
    try {
      const modelChanged = previous.model !== model;
      if (modelChanged) {
        const next = claudeModel(model);
        if (!next) throw new Error(`invalid Claude Code model ${model ?? "default model"}`);
        const response = await this.launchControl({ subtype: "set_model", model: next });
        if (response.subtype !== "success") throw new Error(String(response.error ?? response.message ?? "Claude Code refused set_model"));
      }
      if (modelChanged || previous.thinking !== thinking) {
        const effort = EFFORT[thinking];
        if (!effort) throw new Error(`unknown Claude Code effort for thinking ${thinking}`);
        const response = await this.launchControl({ subtype: "apply_flag_settings", settings: { effortLevel: effort } });
        if (response.subtype !== "success") throw new Error(String(response.error ?? response.message ?? "Claude Code refused apply_flag_settings"));
      }
      if (!this.child) throw new Error("Claude Code exited after changing model or thinking");
      this.launchState = { model, thinking };
      return { ok: true };
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      if (this.closed) return { ok: false, error };
      console.error(`[claude-code ${this.o.bot.id}/${this.o.meta.id}] live launch change failed (${error}); restarting with updated launch flags`);
      try {
        await this.restart();
        this.launchState = { model, thinking };
        return { ok: true };
      } catch (fallback) {
        return { ok: false, error: `${error}; restart failed: ${fallback instanceof Error ? fallback.message : String(fallback)}` };
      }
    } finally {
      this.changingLaunch = false;
    }
  }

  async abort() {
    ++this.generation;
    const child = this.child;
    if (!child) return;
    if (this.awaitingPickup.size) {
      this.stopping = true;
      for (const id of this.awaitingPickup) this.emit({ type: "input_state", id, state: "delivery_unknown", error: "Stopped before Claude Code confirmed pickup. Retry manually; it may already have been picked up." });
      this.awaitingPickup.clear();
      child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 1000);
      try {
        await new Promise<void>((resolve) => { if (child.exitCode !== null || child.signalCode !== null) resolve(); else child.once("exit", () => resolve()); });
      } finally { clearTimeout(force); this.stopping = false; }
    } else child.stdin?.write(JSON.stringify({ type: "control_request", request_id: randomUUID(), request: { subtype: "interrupt" } }) + "\n");
  }

  async setName(_title: string) {   }

  async close() {
    this.closed = true;
    this.launchReply?.reject(new Error("Claude Code closed while changing model or thinking"));
    const c = this.child;
    if (!c) return;
    c.stdin?.end();
    const t = setTimeout(() => c.kill("SIGTERM"), 3000);
    const hard = setTimeout(() => c.kill("SIGKILL"), 6000);
    await new Promise<void>((r) => { if (c.exitCode !== null || c.signalCode !== null) r(); else c.once("exit", () => r()); });
    clearTimeout(t);
    clearTimeout(hard);
  }

  onEvent(cb: (e: EngineEvent) => void) { this.events.push(cb); }
  onExit(cb: () => void) { this.exits.push(cb); }
  stderrTail() { return this.stderr; }
}

export const claudeCodeEngine: Engine = {
  id: "claude-code",

  async start(o: StartOptions) {
    const agent = new ClaudeAgent(o, assembled(o.home, o.bot.id).prompt);
    await agent.spawn();
    return agent;
  },

  messages(store, meta) {
    return messagesOfBranch(pathOf(store, meta));
  },

  lastMessage(store, meta) {
    const file = transcriptFile(meta);
    if (file) return tailMessage(file);
    const last = messagesOfBranch(pathOf(store, meta)).filter((m) => (m.role === "user" || m.role === "assistant") && m.text).at(-1);
    return last ? { role: last.role, text: last.text, at: last.timestamp } : null;
  },

  image(store, meta, entry, index) {
    const e = pathOf(store, meta).find((x) => x.uuid === entry);
    const content = e?.attachment?.type === "queued_command" ? e.attachment.prompt : e?.message?.content;
    const blocks = Array.isArray(content) ? content.filter((b: any) => b?.type === "image") : [];
    const b = blocks[index];
    return b ? { mimeType: String(b.source?.media_type ?? "image/png"), data: String(b.source?.data ?? "") } : undefined;
  },

  async fork({ store, src, entry, position }) {
    if (!transcriptFile(src) && src.fork_at === undefined) throw new Error("this session has no transcript yet");
    const base = transcriptFile(src) ? src : store.get(src.forked_from!.session)!;
    if (entry && messagesOfBranch(pathOf(store, src)).find((m) => m.entry === entry)?.forkable === false) throw new Error("Fork before the newest Claude Code compaction is unavailable");
    const path = pathOf(store, src, false);
    if (!entry || !path.some(e=>e.uuid === entry)) throw new Error(`no entry ${entry} in this session`);
    let at: string | null = entry;
    let text: string | undefined;
    if (entry && position === "before") {
      const i = path.findIndex((e) => e.uuid === entry);
      if (i < 0) throw new Error(`no entry ${entry} in this session`);
      if (path[i].type !== "user") throw new Error("there is no person text to return");
      text = textOfBlocks(path[i].attachment?.type === "queued_command" ? path[i].attachment.prompt : path[i].message?.content);
      at = [...path.slice(0, i)].reverse().find((e) => e.type === "assistant" || e.type === "user")?.uuid ?? null;
      if (!at) throw new Error("there is nothing before the first message to fork from");
    }
    const session = store.create({
      title: `${src.title} (fork)`, origin: "fork", folder: src.folder,
      forked_from: { session: base.id, entry: entry ?? null }, engine: "claude-code", fork_at: at,
    });
    return { session, text };
  },

  terminal(o) {
    return launch({ ...o, prompt: assembled(o.home, o.bot.id).prompt, interactive: true });
  },
};
