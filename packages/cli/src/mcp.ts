import { loadAll } from "../../shared/src/config.ts";
import { peersOnDisk, SEND_DESCRIPTION, teammatesOf } from "../../shared/src/roster.ts";

const SEND = {
  name: "send_message",
  description: SEND_DESCRIPTION,
  inputSchema: {
    type: "object",
    properties: {
      to: { type: "string", description: "Bot id of the recipient" },
      text: { type: "string", description: "The message" },
      session: { type: "string", description: "An existing session of the recipient: one you have messaged, or one that has messaged you" },
      new_session: { type: "string", description: "Title for a new session on the recipient, for work that should run on its own" },
    },
    required: ["to", "text"],
  },
};
async function post(path: string, body: unknown): Promise<any> {
  const api = process.env.MYHARNESS_API, token = process.env.MYHARNESS_TOKEN;
  if (!api || !token) throw new Error("The Myharness daemon is not running, so messages cannot be sent. Start it with `myharness daemon`.");
  const r = await fetch(api + path, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error ?? `${r.status}`);
  return data;
}

export async function cmdMcp(home: string): Promise<number> {
  const bot = process.env.MYHARNESS_BOT;
  if (!bot) throw new Error("myharness mcp is started by Claude Code for a Myharness bot (MYHARNESS_BOT is not set)");
  const tools = () => {
    let teams: ReturnType<typeof loadAll>["teams"] = [];
    try { teams = loadAll(home).teams; } catch {   }
    const list: object[] = [];
    if (teammatesOf(bot, teams).length || peersOnDisk(home, bot).length) list.push(SEND);
    return list;
  };
  const out = (m: object) => process.stdout.write(JSON.stringify(m) + "\n");
  let offered = JSON.stringify(tools());
  const watch = setInterval(() => {
    const now = JSON.stringify(tools());
    if (now !== offered) { offered = now; out({ jsonrpc: "2.0", method: "notifications/tools/list_changed" }); }
  }, 2000);

  const handle = async (m: any) => {
    if (m.method === "initialize") return { protocolVersion: m.params?.protocolVersion ?? "2025-06-18", capabilities: { tools: { listChanged: true } }, serverInfo: { name: "myharness", version: "0.1" } };
    if (m.method === "tools/list") { offered = JSON.stringify(tools()); return { tools: JSON.parse(offered) }; }
    if (m.method === "tools/call") {
      const { name, arguments: args = {} } = m.params ?? {};
      try {
        if (name === "send_message") {
          const r = await post("/messages", args);
          return { content: [{ type: "text", text: `Delivered to ${args.to}, session ${JSON.stringify(r.title)}.` }] };
        }
        return { content: [{ type: "text", text: `No tool named ${name}.` }], isError: true };
      } catch (err) {
        return { content: [{ type: "text", text: (err as Error).message }], isError: true };
      }
    }
    return {};
  };

  let buf = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    buf += chunk;
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let m: any;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.id === undefined) continue;
      void handle(m).then((result) => out({ jsonrpc: "2.0", id: m.id, result }));
    }
  });
  await new Promise<void>((resolve) => process.stdin.on("end", resolve));
  clearInterval(watch);
  return 0;
}
