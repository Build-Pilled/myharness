import { Type } from "typebox";
import type { Team } from "../../shared/src/config.ts";
import { peersOnDisk, SEND_DESCRIPTION, teammatesOf } from "../../shared/src/roster.ts";

type Pi = any;
type Ctx = { home: string; botId: string; getState: () => { teams: Team[] } };

class ResponseError extends Error {}

async function post(path: string, body: unknown): Promise<any> {
  const api = process.env.MYHARNESS_API, token = process.env.MYHARNESS_TOKEN;
  if (!api || !token) throw new Error("The Myharness daemon is not running, so messages cannot be sent. Start it with `myharness daemon`.");
  const r = await fetch(api + path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ResponseError(data.error ?? `${r.status}`);
  return data;
}

export function installMessaging(pi: Pi, ctx: Ctx): void {
  let sendRegistered = false;

  const ensureTools = (reconcileActive = true) => {
    const teams = ctx.getState().teams;
    const eligible = teammatesOf(ctx.botId, teams).length > 0 || peersOnDisk(ctx.home, ctx.botId).length > 0;
    if (!sendRegistered && eligible) {
      sendRegistered = true;
      pi.registerTool({
        name: "send_message",
        label: "Send message",
        description: SEND_DESCRIPTION,
        parameters: Type.Object({
          to: Type.String({ description: "Bot id of the recipient" }),
          text: Type.String({ description: "The message" }),
          session: Type.Optional(Type.String({ description: "An existing session of the recipient: one you have messaged, or one that has messaged you" })),
          new_session: Type.Optional(Type.String({ description: "Title for a new session on the recipient, for work that should run on its own" })),
        }),
        async execute(_id: string, params: any) {
          const out = await post("/messages", params);
          return { content: [{ type: "text", text: `Delivered to ${params.to}, session ${JSON.stringify(out.title)}.` }], details: undefined };
        },
      });
    }
    if (!reconcileActive || !sendRegistered) return;
    const active: string[] = pi.getActiveTools();
    const isActive = active.includes("send_message");
    if (eligible !== isActive) pi.setActiveTools(eligible ? [...active, "send_message"] : active.filter((name) => name !== "send_message"));
  };

  ensureTools(false);
  pi.on("input", () => { ensureTools(); });
  pi.on("before_agent_start", () => { ensureTools(); });

  let polling = false;
  pi.on("session_start", (_event: any, sctx: any) => {
    if (sctx.mode === "rpc" || !process.env.MYHARNESS_API || !process.env.MYHARNESS_TOKEN) return;
    polling = true;
    void (async () => {
      const register = async () => {
        while (polling) {
          try { await post("/attach", { pid: process.pid }); return polling; }
          catch (error) {
            if (error instanceof ResponseError) {
              polling = false;
              console.error(`Mailbox listening stopped: ${String(error)}`);
              return false;
            }
            // A daemon restart can interrupt registration; a transport error is
            // not an ownership or authentication refusal. Retry without a busy loop.
            await new Promise((r) => setTimeout(r, 2000));
          }
        }
        return false;
      };
      if (!await register()) return;
      while (polling) {
        try {
          const r = await fetch(`${process.env.MYHARNESS_API}/mailbox?wait=25`, { headers: { authorization: `Bearer ${process.env.MYHARNESS_TOKEN}` } });
          const { messages = [], error } = await r.json();
          if (r.status === 409 && error === "not attached") { if (!await register()) return; continue; }
          if (!r.ok) throw new Error(error ?? `mailbox ${r.status}`);
          if (!messages.length) await new Promise(r=>setTimeout(r,250));
          for (const m of messages) {
            ensureTools();
            try { pi.sendUserMessage(m.text, { deliverAs: "followUp" }); } catch { pi.sendUserMessage(m.text); }
          }
        } catch {
          await new Promise((r) => setTimeout(r, 2000));
        }
      }
    })();
  });
  pi.on("session_shutdown", async () => {
    if (!polling) return;
    polling = false;
    await post("/detach", {}).catch(() => {});
  });
}
