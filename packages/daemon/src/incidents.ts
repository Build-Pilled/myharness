import { scopedIOAsync } from "../../shared/src/scoped-io.ts";
import { botBatchItems } from "../../shared/src/bot-delivery.ts";
import type { Team } from "../../shared/src/config.ts";
import { SessionStore, type SessionMeta } from "../../shared/src/sessions.ts";
import type { Msg } from "../../shared/src/engine.ts";

export type IncidentKind = "failed" | "crashed" | "could-not-start";
export type Incident = { bot: string; session: string; kind: IncidentKind; detail?: string; skip?: string };

export const INCIDENTS_TITLE = "Team incidents";
export const INCIDENT_LIMIT = 3;
const WINDOW_MS = 60 * 60_000;

export function leadOf(bot: string, teams: Team[]): string | undefined {
  return teams.find((t) => t.members.includes(bot))?.lead;
}

function fold(text: string, max: number): string {
  const parts: string[] = [];
  let offset = 0;
  while (offset < text.length) {
    const opening = text.indexOf("```", offset);
    const closing = opening < 0 ? -1 : text.indexOf("```", opening + 3);
    if (closing < 0) {
      parts.push(text.substring(offset));
      break;
    }
    parts.push(text.substring(offset, opening), " ");
    offset = closing + 3;
  }
  const summary = (parts.join("").match(/\S+/g) ?? []).join(" ");
  if (summary.length <= max) return summary;
  let end = max - 1;
  while (end > 0 && summary[end - 1] === " ") end--;
  return summary.substring(0, end) + "…";
}

const FRAME = /^\[[^\]\n]*\]\n?/;

export function incidentText(i: Incident, title: string, messages: Msg[], count: number): string {
  const outcome: Record<IncidentKind, string> = {
    failed: "turn returned an error",
    crashed: "process exited before the turn finished",
    "could-not-start": "message could not begin a turn",
  };
  const notice = [
    `[incident · ${i.bot} · ${JSON.stringify(title)}]`,
    `Run failed (${i.bot}, session ${JSON.stringify(title)}): ${outcome[i.kind]}.`,
  ];
  if (i.detail) notice.push(`Error detail: ${fold(i.detail, 300)}`);

  const request = messages.findLast((m) => m.role === "user" && m.text);
  if (request) {
    const body = botBatchItems(request.text)?.at(-1)?.text ?? request.text;
    notice.push(`Request: "${fold(body.replace(FRAME, ""), 300)}"`);
  }
  const reply = messages.findLast((m) => m.role === "assistant" && m.text);
  if (reply) notice.push(`Last reply (${i.bot}): "${fold(reply.text, 300)}"`);
  if (count > 1) notice.push(`Session incidents in the last hour: ${count}.`);
  return notice.join("\n");
}

type Deps = {
  home: string;
  teams: () => Team[];
  messages: (bot: string, meta: SessionMeta) => Msg[];
  deliver: (bot: string, sid: string, text: string, from: string) => Promise<unknown>;
  changed?: (bot: string, sid: string) => void;
};

export class Incidents {
  private recent = new Map<string, number[]>();
  private d: Deps;
  constructor(d: Deps) { this.d = d; }

  private allow(key: string, now = Date.now()): number | false {
    const times = (this.recent.get(key) ?? []).filter((t) => now - t < WINDOW_MS);
    times.push(now);
    this.recent.set(key, times);
    return times.length > INCIDENT_LIMIT ? false : times.length;
  }

  async raise(i: Incident): Promise<Array<{ bot: string; session: string }>> {
    return await scopedIOAsync({ bot: i.bot, session: i.session, path: new SessionStore(this.d.home, i.bot).dir, operation: "raise incident" }, () => this.raiseScoped(i)) ?? [];
  }

  private async raiseScoped(i: Incident): Promise<Array<{ bot: string; session: string }>> {
    const store = new SessionStore(this.d.home, i.bot);
    const found = store.get(i.session);
    if (!found) return [];
    const meta = store.update(i.session, { failed: i.detail ? `${i.kind}: ${i.detail.split("\n")[0].slice(0, 300)}` : i.kind, ...(found.marked_idle ? { marked_idle: null } : {}) });
    this.d.changed?.(i.bot, i.session);
    const lead = leadOf(i.bot, this.d.teams());
    if (!lead || lead === i.bot || lead === i.skip) return [];
    const leads = new SessionStore(this.d.home, lead);
    return await scopedIOAsync({ bot: lead, session: meta.reply_to?.bot === lead ? meta.reply_to.session : "-", path: leads.dir, operation: "deliver incident" }, async () => {
      const waiting = meta.reply_to?.bot === lead ? meta.reply_to : undefined;
      const session = waiting && leads.get(waiting.session)
        ? waiting.session
        : (leads.list().find((s) => s.title === INCIDENTS_TITLE && !s.archived) ?? leads.create({ title: INCIDENTS_TITLE, origin: "bot" })).id;
      const count = this.allow(`${i.bot}/${i.session}`);
      if (count === false) return [];
      const text = incidentText(i, meta.title, this.d.messages(i.bot, meta), count);
      await scopedIOAsync({ bot: lead, session, path: leads.dir, operation: "deliver incident message" }, () => this.d.deliver(lead, session, text, `incident:${i.bot}`));
      return [{ bot: lead, session }];
    }) ?? [];
  }
}
