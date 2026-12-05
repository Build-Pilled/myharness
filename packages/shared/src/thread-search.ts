import { asTyped, blocksOf, frameView, splitAttached, type Msg } from "./display-text.ts";

export type SearchText = { text: string; lower: string };
export type ThreadHit = { bot: string; session: string; title: string; at: string; snippet: string; titleTerms: number; titleMatch: boolean };
export type ThreadSearchPage = { threads: ThreadHit[]; total: number; offset: number; unreadable: number };

export function searchTerms(query: string): string[] {
  return [...new Set(query.trim().toLowerCase().split(/\s+/).filter(Boolean))];
}

export function searchText(text: string): SearchText {
  const clean = text.replace(/\s+/g, " ").trim();
  return { text: clean, lower: clean.toLowerCase() };
}

export function searchTranscriptTexts(messages: Msg[], names?: ReadonlyMap<string, string>): SearchText[] {
  const nameOf = (id: string) => names?.get(id);
  const texts = blocksOf(messages).flatMap((block) => {
    if (block.kind === "divider") return [block.text];
    if (block.kind === "person") {
      const split = splitAttached(block.m.text);
      return [[asTyped(split.body), ...split.files.map((file) => file.split("/").pop() ?? file)].join("\n")];
    }
    if (block.kind === "error") return [block.m.error ?? ""];
    if (block.kind === "steps") return block.steps.flatMap((step) => {
      if (step.note) return [step.note];
      if (step.result === undefined) return [];
      return [step.result, step.name === "send_message" && step.args?.text ? String(step.args.text) : ""];
    });
    if (block.kind === "framed") return [frameView(block.m.text, nameOf)!.visible];
    return [block.m.text];
  });
  return texts.map(searchText).filter((m) => m.text);
}

function originalIndex(text: string, lowerIndex: number): number {
  let folded = 0;
  let index = 0;
  for (const ch of text) {
    if (folded >= lowerIndex) return index;
    const next = folded + ch.toLowerCase().length;
    if (next > lowerIndex) return index;
    folded = next;
    index += ch.length;
  }
  return index;
}

export function searchSnippet(message: SearchText, terms: string[], length = 160): string {
  const hits = terms.map((term) => message.lower.indexOf(term)).filter((i) => i >= 0);
  if (!hits.length) return "";
  const at = originalIndex(message.text, Math.min(...hits));
  const start = Math.max(0, at - 45);
  const end = Math.min(message.text.length, start + length);
  return `${start ? "…" : ""}${message.text.slice(start, end)}${end < message.text.length ? "…" : ""}`;
}

export function matchThread(thread: { bot: string; session: string; title: string; at: string }, messages: SearchText[], terms: string[]): ThreadHit | undefined {
  if (!terms.length) return;
  const title = thread.title.toLowerCase();
  if (!terms.every((term) => title.includes(term) || messages.some((m) => m.lower.includes(term)))) return;
  const titleTerms = terms.filter((term) => title.includes(term)).length;
  const contentTerms = terms.filter((term) => !title.includes(term));
  const snippetTerms = contentTerms.length ? contentTerms : terms;
  const message = messages.find((m) => snippetTerms.some((term) => m.lower.includes(term)));
  return { ...thread, titleTerms, titleMatch: titleTerms === terms.length, snippet: message ? searchSnippet(message, snippetTerms) : "" };
}

export function rankThreads(a: ThreadHit, b: ThreadHit): number {
  const time = (at: string) => Date.parse(at) || 0;
  return Number(b.titleMatch) - Number(a.titleMatch) || b.titleTerms - a.titleTerms || time(b.at) - time(a.at) || a.bot.localeCompare(b.bot) || a.session.localeCompare(b.session);
}
