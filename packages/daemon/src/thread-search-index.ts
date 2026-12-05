import { statSync } from "node:fs";
import { join } from "node:path";
import type { BotConfig } from "../../shared/src/config.ts";
import { transcriptFile } from "../../shared/src/engines/claude-code.ts";
import { transcriptEngine } from "../../shared/src/engines/index.ts";
import { SessionStore, type SessionMeta } from "../../shared/src/sessions.ts";
import { matchThread, rankThreads, searchTerms, searchTranscriptTexts, type SearchText, type ThreadHit, type ThreadSearchPage } from "../../shared/src/thread-search.ts";
import { activeBranch, messagesOf, readEntries } from "../../shared/src/transcript.ts";

type Cached = { signature: string; messages: SearchText[]; bytes: number };
export class ThreadSearchIndex {
  private cache = new Map<string, Cached>();
  private bytes = 0;
  private home: string;
  private maxBytes: number;
  constructor(home: string, maxBytes = 32 * 1024 * 1024) { this.home = home; this.maxBytes = maxBytes; }

  private signature(store: SessionStore, meta: SessionMeta, bot: BotConfig, namesKey: string): string {
    const engine = transcriptEngine(meta, bot).id;
    let file: string | undefined;
    if (engine === "claude-code") {
      file = transcriptFile(meta);
      if (!file && meta.fork_at !== undefined && meta.forked_from) {
        const src = store.get(meta.forked_from.session);
        if (src) file = transcriptFile(src);
      }
    } else {
      const name = meta.file ?? store.findPiFile(meta.id);
      if (name) file = join(store.dir, name);
    }
    let sig = "missing";
    if (file) {
      try { const s = statSync(file); sig = `${file}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`; } catch {   }
    }
    return JSON.stringify([engine, meta.forked_from, meta.fork_at, sig, namesKey]);
  }

  private forget(key: string) {
    const old = this.cache.get(key);
    if (old) this.bytes -= old.bytes;
    this.cache.delete(key);
  }

  search(bots: BotConfig[], query: string, offset = 0): ThreadSearchPage {
    const terms = searchTerms(query);
    if (!terms.length) return { threads: [], total: 0, offset: 0, unreadable: 0 };
    const names = new Map(bots.map((b) => [b.id, b.name]));
    const namesKey = JSON.stringify([...names].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    const hits: ThreadHit[] = [];
    const seen = new Set<string>();
    let unreadable = 0;
    for (const bot of bots) {
      const store = new SessionStore(this.home, bot.id);
      for (const meta of store.list()) {
        const key = `${bot.id}/${meta.id}`;
        seen.add(key);
        let messages: SearchText[] = [];
        try {
          const signature = this.signature(store, meta, bot, namesKey);
          const old = this.cache.get(key);
          if (old?.signature === signature) messages = old.messages;
          else {
            const engine = transcriptEngine(meta, bot);
            if (engine.id === "pi") {
              const name = meta.file ?? store.findPiFile(meta.id);
              const { entries, leafId } = name ? readEntries(join(store.dir, name)) : { entries: [], leafId: null };
              messages = searchTranscriptTexts(messagesOf(activeBranch(entries, leafId)), names);
            } else {
              messages = searchTranscriptTexts(engine.messages(store, meta), names);
            }
            this.forget(key);
            const bytes = 128 + 2 * (key.length + signature.length) + messages.reduce((n, m) => n + 2 * (m.text.length + m.lower.length) + 64, 0);
            if (bytes <= this.maxBytes) {
              while (this.bytes + bytes > this.maxBytes && this.cache.size) this.forget(this.cache.keys().next().value!);
              this.cache.set(key, { signature, messages, bytes });
              this.bytes += bytes;
            }
          }
        } catch { unreadable++; this.forget(key); }
        const hit = matchThread({ bot: bot.id, session: meta.id, title: meta.title || "Untitled session", at: meta.last_turn ?? meta.created }, messages, terms);
        if (hit) hits.push(hit);
      }
    }
    for (const key of this.cache.keys()) if (!seen.has(key)) this.forget(key);
    hits.sort(rankThreads);
    return { threads: hits.slice(offset, offset + 100), total: hits.length, offset, unreadable };
  }
}
