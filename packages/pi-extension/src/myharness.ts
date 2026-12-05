import { installInputReceipts } from "./input-receipts.ts";
import { PI_COMPACTION } from "../../shared/src/compaction.ts";
import { SettingsManager, shouldCompact, estimateTokens } from "@earendil-works/pi-coding-agent";
import { basename, resolve } from "node:path";
import { BUILTIN_TOOLS, loadAll, loadMcpServer, type BotConfig } from "../../shared/src/config.ts";
import { renderPrompt, promptInput, skillPaths, type PromptSkill } from "../../shared/src/prompt.ts";
import { engineFor } from "../../shared/src/engine.ts";
import { SessionStore } from "../../shared/src/sessions.ts";
import { installMessaging } from "./messaging.ts";

type Pi = any;

function interpolate(values?: Record<string, string>): Record<string, string> | undefined {
  if (!values) return undefined;
  return Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.replace(/\$([A-Za-z_][A-Za-z0-9_]*)/g, "${$1}")]));
}

export default function myharness(pi: Pi): void {
  const home = process.env.MYHARNESS_HOME;
  const botId = process.env.MYHARNESS_BOT;
  if (!home || !botId) return;

  const load = () => {
    const all = loadAll(home);
    const bot = all.bots.get(botId);
    if (!bot) throw new Error(`Myharness: bot "${botId}" has no valid bot.toml`);
    return { ...all, bot };
  };
  let state = load();
  installInputReceipts(pi);
  let compactInput: { instructions: string | null; reason: string } | undefined;
  pi.on("session_before_compact", (e: any) => {
    compactInput = { instructions: e.customInstructions ?? null, reason: e.reason };
  });
  pi.on("session_compact", (e: any, ctx: any) => {
    const entry = [...ctx.sessionManager.getBranch()].reverse().find((x: any) => x.type === "compaction");
    if (!entry) return;
    const tokens = ctx.sessionManager.buildSessionProjection().messages.reduce((n: number, m: any) => n + estimateTokens(m), 0);
    pi.appendEntry(PI_COMPACTION, { compactionEntryId: entry.id,
      instructions: compactInput?.instructions ?? null, reason: compactInput?.reason ?? e.reason,
      tokensAfter: { value: tokens, source: "pi-estimate" } });
    compactInput = undefined;
  });
  pi.on("session_compact_failed", () => { compactInput = undefined; });

  pi.on("resources_discover", () => ({ skillPaths: skillPaths(home, state.bot) }));

  for (const name of state.bot.mcp) {
    const server = loadMcpServer(home, name);
    if (!server) continue;
    const config: Record<string, unknown> = { exposure: server.exposure ?? "direct" };
    if (server.command) Object.assign(config, { command: server.command, args: server.args ?? [], env: interpolate(server.env), cwd: server.cwd });
    if (server.url) Object.assign(config, { url: server.url, headers: interpolate(server.headers) });
    if (server.timeout) config.timeout = server.timeout;
    pi.registerMcpServer(name, config);
  }

  const applyTools = (bot: BotConfig) => {
    if (!bot.tools) return;
    const others = pi.getActiveTools().filter((n: string) => !BUILTIN_TOOLS.includes(n));
    pi.setActiveTools([...others, ...bot.tools.filter((t) => BUILTIN_TOOLS.includes(t))]);
  };
  pi.on("session_start", () => applyTools(state.bot));

  pi.on("before_agent_start", (event: any) => {
    try { state = load(); } catch {   }
    const skills: PromptSkill[] = (event.systemPromptOptions?.skills ?? [])
      .filter((s: any) => !s.disableModelInvocation)
      .map((s: any) => ({ name: s.name, description: s.description ?? "", filePath: s.filePath }));
    return { systemPrompt: renderPrompt(promptInput(home, state.bot, state.bots, state.teams, skills)) };
  });

  const guardLaunch = async (requested: string | undefined, thinking: string, ctx: any) => {
    const old = ctx.model;
    const oldThinking = pi.getThinkingLevel();
    const model = requested
      ? ctx.modelRegistry.getAvailable().find((m: any) => `${m.provider}/${m.id}` === requested)
      : old;
    if (!model) throw new Error(`Unknown or unavailable model: ${requested}`);
    if (!["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(thinking)) {
      throw new Error(`Unknown thinking level: ${thinking}`);
    }
    const changingModel = !old || model.id !== old.id || model.provider !== old.provider;
    if (old && changingModel) {
      const usage = ctx.getContextUsage();
      const settings = SettingsManager.inMemory(pi.getSettings()).getCompactionSettings(model);
      if (usage?.tokens == null || !(model.contextWindow > 0)) {
        throw new Error("Current context size or requested model capacity is unavailable");
      }
      if (shouldCompact(usage.tokens, model.contextWindow, { ...settings, enabled: true })) {
        throw new Error(`Current context (${usage.tokens} tokens) exceeds ${model.contextWindow} minus Pi reserve ${settings.reserveTokens}`);
      }
    }
    let switched = false;
    try {
      if (changingModel) {
        if (!await pi.setModel(model)) throw new Error(`No login/API key for ${requested}`);
        switched = true;
      }
      pi.setThinkingLevel(thinking);
    } catch (err) {
      if (old && switched) await pi.setModel(old);
      pi.setThinkingLevel(oldThinking);
      throw err;
    }
    return { model: `${model.provider}/${model.id}`, thinking: pi.getThinkingLevel() };
  };
  pi.registerCommand("myharness-launch", {
    description: "Apply a Myharness launch without losing the current context",
    handler: async (args: string, ctx: any) => {
      if (!ctx.isIdle()) throw new Error("Wait for the current reply to finish before switching launch");
      const { model, thinking } = JSON.parse(args);
      await guardLaunch(model, thinking, ctx);
    },
  });

  let terminalLock = Promise.resolve();
  const syncTerminal = (ctx: any) => {
    if (ctx.mode === "rpc") return Promise.resolve();
    const run = terminalLock.then(async () => {
      const bot = load().bot;
      if (engineFor(bot.model) !== "pi") return;
      const store = new SessionStore(home, botId);
      const sid = ctx.sessionManager.getSessionId();
      const meta = store.get(sid);
      if (!meta) return;
      const oldModel = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined;
      const oldThinking = pi.getThinkingLevel();
      const previous = meta.launch;
      if (previous && previous.requestedModel === bot.model && previous.requestedThinking === bot.thinking &&
          (previous.notice || (previous.model === oldModel && previous.thinking === oldThinking))) return;
      let actual = { model: oldModel, thinking: oldThinking };
      let notice: string | undefined;
      try {
        if (oldModel !== bot.model || oldThinking !== bot.thinking) actual = await guardLaunch(bot.model, bot.thinking, ctx);
      } catch (err) {
        notice = `Requested ${bot.model ?? "default model"} (thinking ${bot.thinking}); using ${oldModel ?? "default model"} (thinking ${oldThinking}): ${err instanceof Error ? err.message : String(err)}`;
      }
      const file = ctx.sessionManager.getSessionFile();
      store.update(sid, { engine: "pi", ...(file ? { file: basename(file) } : {}), launch: {
        requestedModel: bot.model, requestedThinking: bot.thinking, ...actual, notice,
      } });
      if (notice) {
        ctx.ui.notify(notice, "warning");
        if (process.env.MYHARNESS_API && process.env.MYHARNESS_TOKEN) {
          await fetch(`${process.env.MYHARNESS_API}/attach`, {
            method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${process.env.MYHARNESS_TOKEN}` },
            body: JSON.stringify({ notice }),
          }).catch(() => {});
        } else console.warn(`[launch ${botId}/${sid}] ${notice}`);
      }
    });
    terminalLock = run.catch(() => {});
    return run;
  };
  pi.on("session_start", (_event: any, ctx: any) => syncTerminal(ctx));
  pi.on("before_agent_start", (_event: any, ctx: any) => syncTerminal(ctx));
  pi.on("before_agent_start", (_event: any, ctx: any) => {
    if (ctx.mode === "rpc") return;
    const store = new SessionStore(home, botId);
    const sid = ctx.sessionManager.getSessionId();
    if (store.get(sid)?.marked_idle) store.update(sid, { marked_idle: null });
  });
  pi.on("turn_end", (event: any, ctx: any) => {
    if (event.message.stopReason !== "error" && event.message.stopReason !== "aborted" &&
        !event.message.content?.some((c: any) => c.type === "toolCall")) return syncTerminal(ctx);
  });

  pi.registerCommand("myharness-fork", {
    description: "Fork this session at an entry (used by the Myharness daemon)",
    handler: async (args: string, ctx: any) => {
      const [entryId, position = "at"] = args.trim().split(/\s+/);
      await ctx.fork(entryId, { position: position === "before" ? "before" : "at" });
    },
  });

  const touched = new Set<string>();
  const root = resolve(home) + "/";
  pi.on("tool_call", (event: any, ctx: any) => {
    if (event.toolName !== "write" && event.toolName !== "edit") return;
    const raw = String(event.input?.path ?? "").replace(/^@/, "");
    if (!raw) return;
    const abs = resolve(ctx.cwd ?? process.cwd(), raw.replace(/^~(?=\/)/, process.env.HOME ?? "~"));
    if (abs.startsWith(root)) touched.add(abs.slice(root.length));
  });
  pi.on("agent_settled", async () => {
    if (!touched.size || !process.env.MYHARNESS_API || !process.env.MYHARNESS_TOKEN) return;
    const paths = [...touched];
    touched.clear();
    try {
      await fetch(`${process.env.MYHARNESS_API}/touched`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${process.env.MYHARNESS_TOKEN}` },
        body: JSON.stringify({ paths }),
      });
    } catch {   }
  });

  installMessaging(pi, { home, botId, getState: () => state });
}
