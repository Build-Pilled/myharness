import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { installMessaging } from "../packages/pi-extension/src/messaging.ts";
import { loadAll } from "../packages/shared/src/config.ts";
import { SEND_DESCRIPTION } from "../packages/shared/src/roster.ts";
import { makeHome, REPO, waitUntil } from "./support/fixture.ts";
import { MockLLM } from "./support/mock-llm.ts";

test("Pi and MCP expose no auto_reply parameter and still forward a leftover one unchanged", async () => {
  const { home, env } = makeHome(new MockLLM(), [{ id: "asker" }, { id: "child" }], { teams: { crew: { lead: "asker", members: ["child"] } } });
  const received: unknown[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (data) => { body += data; });
    req.on("end", () => {
      received.push(JSON.parse(body));
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ title: "Task" }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const api = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const oldApi = process.env.MYHARNESS_API, oldToken = process.env.MYHARNESS_TOKEN;
  const mcp = spawn(process.execPath, [join(REPO, "packages/cli/bin/myharness.ts"), "mcp"], {
    cwd: REPO, env: { ...env, MYHARNESS_BOT: "asker", MYHARNESS_API: api, MYHARNESS_TOKEN: "test" }, stdio: ["pipe", "pipe", "pipe"],
  });
  const replies = new Map<number, any>();
  const lines = createInterface({ input: mcp.stdout });
  lines.on("line", (line) => { const r = JSON.parse(line); if (r.id !== undefined) replies.set(r.id, r.result); });
  let seq = 0;
  const request = async (method: string, params?: object) => {
    const id = ++seq;
    mcp.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    await waitUntil(() => replies.has(id));
    return replies.get(id);
  };
  try {
    process.env.MYHARNESS_API = api; process.env.MYHARNESS_TOKEN = "test";
    let piTool: any;
    installMessaging({ registerTool(t: any) { piTool = t; }, on() {} }, { home, botId: "asker", getState: () => loadAll(home) });
    const tools = await request("tools/list");
    const mcpTool = tools.tools.find((t: any) => t.name === "send_message");
    assert.equal(piTool.description, SEND_DESCRIPTION);
    assert.equal(mcpTool.description, SEND_DESCRIPTION);
    assert.doesNotMatch(SEND_DESCRIPTION, /auto[-_ ]?repl/i);
    for (const schema of [piTool.parameters, mcpTool.inputSchema]) {
      assert.equal("auto_reply" in schema.properties, false);
      assert.equal(schema.required.includes("auto_reply"), false);
      assert.equal(schema.additionalProperties, undefined, "no strict schema: a session that still sends the flag is not refused");
    }
    for (const option of [{ auto_reply: false }, { auto_reply: true }, {}]) {
      const args = { to: "child", text: "FYI", new_session: "Task", ...option };
      const piResult = await piTool.execute("id", args);
      const mcpResult = await request("tools/call", { name: "send_message", arguments: args });
      assert.deepEqual(received.slice(-2), [args, args]);
      assert.equal(piResult.content[0].text, 'Delivered to child, session "Task".');
      assert.equal(mcpResult.content[0].text, piResult.content[0].text);
    }
  } finally {
    if (oldApi === undefined) delete process.env.MYHARNESS_API; else process.env.MYHARNESS_API = oldApi;
    if (oldToken === undefined) delete process.env.MYHARNESS_TOKEN; else process.env.MYHARNESS_TOKEN = oldToken;
    lines.close();
    mcp.kill();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
