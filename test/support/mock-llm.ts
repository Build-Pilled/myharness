import { createServer, type Server } from "node:http";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type RecordedRequest = {
  model: string;
  system: string;
  rawMessages?: Array<{ role: string; content: unknown }>;
  messages: Array<{ role: string; content: unknown; tool_calls?: unknown }>;
  tools: string[];
};

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((p: any) => (typeof p === "string" ? p : p?.text ?? "")).join("");
  return "";
}

export class MockLLM {
  server: Server;
  port = 0;
  requests: RecordedRequest[] = [];
  private callSeq = 0;

  constructor() {
    this.server = createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => this.handle(req.method ?? "GET", req.url ?? "/", body, res));
    });
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
    this.port = (this.server.address() as { port: number }).port;
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.port}/v1`;
  }

  makeAgentDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "myharness-pi-agent-"));
    writeFileSync(join(dir, "models.json"), JSON.stringify({
      providers: {
        mock: {
          baseUrl: this.baseUrl,
          api: "openai-completions",
          apiKey: "mock",
          models: [{ id: "mock-1", name: "Mock 1", contextWindow: 128000, maxTokens: 4096 }],
        },
      },
    }, null, 2));
    writeFileSync(join(dir, "settings.json"), JSON.stringify({
      defaultProvider: "mock",
      defaultModel: "mock-1",
      enableInstallTelemetry: false,
    }, null, 2));
    return dir;
  }

  lastSystem(): string {
    return this.requests.at(-1)?.system ?? "";
  }

  private async handle(method: string, url: string, body: string, res: any): Promise<void> {
    if (method === "GET" && url === "/requests") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(this.requests));
      return;
    }
    if (method === "POST" && url === "/reset") {
      this.requests = [];
      res.writeHead(204).end();
      return;
    }
    if (method === "GET" && url.endsWith("/models")) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "mock-1" }] }));
      return;
    }
    if (method === "POST" && /\/v1\/messages(\?|$)/.test(url)) {
      await this.anthropic(body, res);
      return;
    }
    if (method !== "POST" || !url.endsWith("/chat/completions")) {
      res.writeHead(404).end();
      return;
    }
    const payload = JSON.parse(body || "{}");
    const messages = payload.messages ?? [];
    const system = messages.filter((m: any) => m.role === "system" || m.role === "developer").map((m: any) => textOf(m.content)).join("\n");
    this.requests.push({
      model: payload.model,
      system,
      messages: messages.filter((m: any) => m.role !== "system" && m.role !== "developer"),
      tools: (payload.tools ?? []).map((t: any) => t.function?.name ?? t.name),
    });

    const last = messages.at(-1) ?? {};
    const lastText = textOf(last.content);
    const slow = /MOCK_SLOW (\d+)/.exec(lastText);
    if (slow && last.role === "user") await new Promise((r) => setTimeout(r, Number(slow[1])));
    const slowTools = last.role === "tool" ? Number(/MOCK_SLOW_TOOLS (\d+)/.exec(messages.map((m: any) => textOf(m.content)).join("\n"))?.[1] ?? 0) : 0;
    if (slowTools) await new Promise((r) => setTimeout(r, slowTools));
    if (last.role === "user" && lastText.split("\n").some((l) => /MOCK_FAIL/.test(l) && !/^\s*MOCK_TOOL /.test(l))) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "mock failure: the model refused this request", type: "invalid_request_error" } }));
      return;
    }

    const toolCalls: Array<{ name: string; args: string }> = [];
    if (last.role === "user") {
      for (const line of lastText.split("\n")) {
        const m = /^\s*MOCK_TOOL (\S+) (.*)$/.exec(line);
        if (m) toolCalls.push({ name: m[1], args: m[2] });
      }
    }

    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const chunk = (delta: object, finish: string | null = null, usage?: object) => {
      const data: any = { id: "mock", object: "chat.completion.chunk", created: 0, model: payload.model, choices: [{ index: 0, delta, finish_reason: finish }] };
      if (usage) data.usage = usage;
      res.write(`data: ${JSON.stringify(data)}\n\n`);
    };
    const promptTokens = Number(/MOCK_USAGE (\d+)/.exec(lastText)?.[1] ?? 10);
    const usage = { prompt_tokens: promptTokens, completion_tokens: 5, total_tokens: promptTokens + 5 };

    if (toolCalls.length) {
      chunk({ role: "assistant", content: null });
      toolCalls.forEach((call, index) => {
        const id = `call_${++this.callSeq}`;
        chunk({ tool_calls: [{ index, id, type: "function", function: { name: call.name, arguments: call.args } }] });
      });
      chunk({}, "tool_calls", usage);
    } else {
      let reply: string;
      if (last.role === "tool") reply = "done: " + textOf(last.content).split("\n")[0];
      else reply = "echo: " + (lastText.split("\n").find((l) => l.trim() && !l.startsWith("[")) ?? "").trim();
      chunk({ role: "assistant", content: "" });
      chunk({ content: reply });
      chunk({}, "stop", usage);
    }
    res.write("data: [DONE]\n\n");
    res.end();
  }

  private async anthropic(body: string, res: any): Promise<void> {
    const payload = JSON.parse(body || "{}");
    const toolNames: string[] = (payload.tools ?? []).map((t: any) => t.name);
    const userText = (content: unknown): string => typeof content === "string" ? content
      : Array.isArray(content) ? content.filter((b: any) => b?.type === "text" && !String(b.text).startsWith("<system-reminder>")).map((b: any) => b.text).join("\n") : "";
    if (!payload.stream) {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "msg_mock", type: "message", role: "assistant", model: payload.model, content: [{ type: "text", text: "ok" }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } }));
      return;
    }
    const system = typeof payload.system === "string" ? payload.system : (payload.system ?? []).map((b: any) => b.text ?? "").join("\n");
    const messages = (payload.messages ?? []).filter((m: any) => m.role !== "system");
    this.requests.push({ model: payload.model, system, messages, rawMessages: payload.messages, tools: toolNames });
    const last = messages.at(-1) ?? {};
    const results = Array.isArray(last.content) ? last.content.filter((b: any) => b?.type === "tool_result") : [];
    const text = userText(last.content);
    const slow = /MOCK_SLOW (\d+)/.exec(text);
    if (slow && !results.length) await new Promise((r) => setTimeout(r, Number(slow[1])));
    const slowTools = results.length ? Number(/MOCK_SLOW_TOOLS (\d+)/.exec(messages.filter((m: any) => m.role === "user").map((m: any) => userText(m.content)).join("\n"))?.[1] ?? 0) : 0;
    if (slowTools) await new Promise((r) => setTimeout(r, slowTools));
    const calls: Array<{ name: string; args: string }> = [];
    if (!results.length) {
      for (const line of text.split("\n")) {
        const m = /^\s*MOCK_TOOL (\S+) (.*)$/.exec(line);
        if (m) calls.push({ name: toolNames.includes(m[1]) ? m[1] : toolNames.includes(`mcp__myharness__${m[1]}`) ? `mcp__myharness__${m[1]}` : m[1], args: m[2] });
      }
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache", connection: "keep-alive" });
    const send = (event: string, data: object) => res.write(`event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`);
    send("message_start", { message: { id: `msg_${++this.callSeq}`, type: "message", role: "assistant", model: payload.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
    if (calls.length) {
      calls.forEach((c, index) => {
        send("content_block_start", { index, content_block: { type: "tool_use", id: `toolu_mock_${++this.callSeq}`, name: c.name, input: {} } });
        send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: c.args } });
        send("content_block_stop", { index });
      });
      send("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: 5 } });
    } else {
      const firstResult = results[0] ? (typeof results[0].content === "string" ? results[0].content : userText(results[0].content)) : "";
      const reply = results.length ? "done: " + firstResult.split("\n")[0] : "echo: " + (text.split("\n").find((l) => l.trim() && !l.startsWith("[")) ?? "").trim();
      send("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      send("content_block_delta", { index: 0, delta: { type: "text_delta", text: reply } });
      send("content_block_stop", { index: 0 });
      send("message_delta", { delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } });
    }
    send("message_stop", {});
    res.end();
  }
}
