import { join } from "node:path";
import { layout } from "../../shared/src/home.ts";
import { scopedIO, scopedIOAsync } from "../../shared/src/scoped-io.ts";
import { randomUUID } from "node:crypto";
import { teammatesOf } from "../../shared/src/roster.ts";
import { SessionStore, type SessionMeta, type SessionRef } from "../../shared/src/sessions.ts";
import { Bridges, type LogEntry } from "./bridges.ts";
import { HttpError } from "./http.ts";
import type { Daemon } from "./daemon.ts";

const MAX_HOPS = 8;

export type SendRequest = { to: string; text: string; session?: string; new_session?: string };

export class Switchboard {
  readonly bridges: Bridges;
  private d: Daemon;

  constructor(d: Daemon) {
    this.d = d;
    this.bridges = new Bridges(d.world.home);
  }

  private store(bot: string): SessionStore {
    return new SessionStore(this.d.world.home, bot);
  }

  reachable(bot: string): string[] {
    return [...new Set([...teammatesOf(bot, this.d.world.teams), ...this.bridges.peers(bot)])].filter((b) => b !== bot).sort();
  }

  label(bot: string, sid: string): string {
    return JSON.stringify(this.store(bot).get(sid)?.title ?? sid);
  }

  private defaultTarget(from: string, fromSid: string, to: string): SessionMeta {
    const toStore = this.store(to);
    const seen = new Set<string>();
    let cur: SessionRef = { bot: from, session: fromSid };
    for (let hop = 0; hop < MAX_HOPS; hop++) {
      const next = this.store(cur.bot).latestOf(cur.session)?.reply_to;
      if (!next || seen.has(`${next.bot}/${next.session}`)) break;
      seen.add(`${next.bot}/${next.session}`);
      if (next.bot === to) {
        const target = toStore.latestOf(next.session);
        if (target && !target.archived) return target;
        break;
      }
      cur = next;
    }
    const selves = this.store(from).lineage(fromSid);
    const answering = toStore.list().filter((m) => !m.archived && !m.continued_as && m.reply_to?.bot === from && selves.has(m.reply_to.session));
    if (answering.length === 1) return answering[0];
    if (answering.length > 1) {
      const list = answering.map((m) => `${m.id} ${JSON.stringify(m.title)}`).join(", ");
      throw new HttpError(409, `Not sent: several sessions of ${to} answer this session (${list}). Name one with \`session\`, or start a new one with \`new_session\`.`);
    }
    throw new HttpError(409, `Not sent: this session has no thread with ${to} yet. Start one with \`new_session\` and a short title, or name an existing session of ${to} with \`session\`.`);
  }

  private ensureBridge(from: string, to: string): void {
    if (this.bridges.connected(from, to)) return;
    this.bridges.connect(from, to, from, "first-message");
    this.d.history.commitQuietly([this.bridges.linkRel(from, to)], { kind: "bot", bot: from }, `${from} connected to ${to} (first message)`);
  }

  async send(from: string, fromSid: string, req: SendRequest): Promise<{ session: SessionMeta }> {
    const to = String(req.to ?? "");
    const text = String(req.text ?? "");
    if (!text.trim()) throw new HttpError(400, "text is required");
    const reachable = this.reachable(from);
    if (to === from) throw new HttpError(400, "a bot cannot message itself. To reach another thread of your own, use bash: find the session id with `myharness sessions \"$MYHARNESS_BOT\"`, then run `myharness say \"$MYHARNESS_BOT\" --session <id> --no-wait \"<text>\"` (see the myharness-config skill).");
    if (!this.d.world.bot(to) || !reachable.includes(to)) {
      throw new HttpError(403, `You cannot message "${to}". You can message: ${reachable.join(", ") || "nobody yet"}.`);
    }
    const toStore = this.store(to);
    let target: SessionMeta;
    if (req.new_session) {
      target = toStore.create({ title: String(req.new_session), origin: "bot", reply_to: { bot: from, session: fromSid } });
    } else if (req.session) {
      const meta = toStore.resolve(String(req.session));
      const runs = meta ? toStore.lineage(meta.id) : new Set<string>();
      const known = meta && (meta.reply_to?.bot === from ||
        this.bridges.log(from, to, Number.MAX_SAFE_INTEGER).some((e) => (e.from.bot === from && runs.has(e.to.session)) || (e.from.bot === to && runs.has(e.from.session))));
      if (!meta || !known) throw new HttpError(403, `"${req.session}" is not a session of ${to} that you have messaged or that has messaged you.`);
      target = meta;
    } else {
      target = this.defaultTarget(from, fromSid, to);
    }
    this.ensureBridge(from, to);
    const framed = `[from ${from} · ${this.label(from, fromSid)}]\n${text}`;
    const sid = this.d.procs.current(to, target.id);
    const entry: LogEntry = { id: `m_${randomUUID()}`, ts: new Date().toISOString(), from: { bot: from, session: fromSid }, to: { bot: to, session: sid }, kind: "message", text: framed, delivered: null };
    const error = await this.deliver(entry);
    if (error) {
      void this.d.incidents.raise({ bot: to, session: sid, kind: "could-not-start", detail: error, skip: from });
      if (!this.d.procs.incoming.read(to, sid).some((i) => i.id === entry.id)) throw new HttpError(502, `Not delivered: ${to} could not start on this message (${error.split("\n")[0]}). Tell the person; nothing was sent to ${to}'s model.`);
      throw new HttpError(502, `Delivery error for ${to} (${error.split("\n")[0]}). Check the recipient: definitely unsent messages remain pending; uncertain pickup is not automatically replayed. Tell the person before intentionally resending.`);
    }
    return { session: toStore.get(sid)! };
  }

  private async deliver(entry: LogEntry): Promise<string | undefined> {
    this.bridges.append(entry);
    const r = await this.d.procs.deliver(entry.to.bot, entry.to.session, { text: entry.text, from: entry.from.bot, bridgeId: entry.id });
    this.bridges.markDelivered(entry, r.error);
    this.d.broadcast({ type: "bridge_message", from: entry.from, to: entry.to, kind: entry.kind, message: { ...entry, ...(r.error ? { error: r.error } : {}) } });
    return r.error;
  }

  async replay(): Promise<void> {
    const links = scopedIO({ path: layout(this.d.world.home).bridges, operation: "list bridge replay" }, () => this.bridges.list()) ?? [];
    for (const link of links) {
      const entries = scopedIO({ bot: link.b, path: join(this.bridges.dir(link.a, link.b), "log.jsonl"), operation: "read bridge replay" }, () => this.bridges.log(link.a, link.b)) ?? [];
      for (const e of entries.filter((e) => !e.delivered && e.kind !== "auto-reply")) {
        await scopedIOAsync({ bot: e.to.bot, session: e.to.session, path: this.store(e.to.bot).dir, operation: "replay bridge message" }, async () => {
          await this.d.procs.deliver(e.to.bot, e.to.session, { text: e.text, from: e.from.bot, bridgeId: e.id });
          this.bridges.markDelivered(e);
        });
      }
    }
  }
}
