import { BRAND } from "../../shared/src/brand.ts";

export const ANNOTATION_COLOURS: ReadonlyArray<{ name: string; bg: string; ink: string }> = [
  { name: "coral", bg: BRAND.coral, ink: "#161b27" },
  { name: "teal", bg: BRAND.teal, ink: "#161b27" },
  { name: "yellow", bg: BRAND.yellow, ink: "#161b27" },
  { name: "lilac", bg: BRAND.lilac, ink: "#161b27" },
  { name: "apricot", bg: BRAND.apricot, ink: "#161b27" },
  { name: "blue", bg: BRAND.blue, ink: "#161b27" },
  { name: "rose", bg: BRAND.rose, ink: "#161b27" },
  { name: "verdigris", bg: BRAND.verdigris, ink: "#161b27" },
  { name: "orchid", bg: BRAND.orchid, ink: "#161b27" },
  { name: "mint", bg: BRAND.mint, ink: "#161b27" },
  { name: "blossom", bg: BRAND.blossom, ink: "#161b27" },
  { name: "leaf", bg: BRAND.leaf, ink: "#161b27" },
  { name: "cornflower", bg: BRAND.cornflower, ink: "#161b27" },
];

export const colourIndex = (n: number) => (((n - 1) % ANNOTATION_COLOURS.length) + ANNOTATION_COLOURS.length) % ANNOTATION_COLOURS.length;
export const annotationColour = (n: number) => ANNOTATION_COLOURS[colourIndex(n)];

export type Annotation = {
  id: string;
  start: number;
  end: number;
  text: string;
  comment: string;
  occurrence: { index: number; count: number };
  context?: string;
} & (
  | { source: "reply"; entry: string; reply: { time?: string; opening: string } }
  | { source: "post"; post: { id: string; handle: string; url: string; text: string } }
);

export const annotationAnchor = (a: Annotation) => a.source === "reply" ? `reply:${a.entry}` : `post:${a.post.id}`;

const squash = (s: string) => s.replace(/\s+/g, " ");
const CONTEXT = 40;

function occurrences(hay: string, needle: string): number[] {
  const out: number[] = [];
  if (!needle) return out;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + 1)) out.push(at);
  return out;
}

export function locate(plain: string, start: number, end: number): Pick<Annotation, "text" | "occurrence" | "context"> {
  const text = plain.slice(start, end);
  const all = occurrences(plain, text);
  const index = Math.max(1, all.filter((at) => at < start).length + 1);
  const count = Math.max(all.length, 1);
  if (count === 1) return { text, occurrence: { index: 1, count: 1 } };
  const from = Math.max(0, start - CONTEXT), to = Math.min(plain.length, end + CONTEXT);
  const before = squash(plain.slice(from, start)).trimStart(), after = squash(plain.slice(end, to)).trimEnd();
  const context = `${from > 0 ? "…" : ""}${before}[${squash(text)}]${after}${to < plain.length ? "…" : ""}`;
  return { text, occurrence: { index, count }, context };
}

export function openingWords(plain: string, words = 4): string {
  const all = squash(plain).trim().split(" ").filter(Boolean);
  const head = all.slice(0, words).join(" ");
  return all.length > words ? `${head}…` : head;
}

export function trimSpan(plain: string, start: number, end: number): [number, number] {
  while (start < end && /\s/.test(plain[start])) start++;
  while (end > start && /\s/.test(plain[end - 1])) end--;
  return [start, end];
}

export const PREAMBLE = "The user annotated text shown in this chat. Each item gives the exact text they selected, then their comment about it. An item with no comment still means the user is pointing at that text.";
export function serializeAnnotations(list: Annotation[]): string {
  const items = list.map((a, i) => {
    const where = a.source === "reply"
      ? `In your reply${a.reply.time ? ` at ${a.reply.time}` : ""} starting "${a.reply.opening}":`
      : `In the X post by @${a.post.handle} (${a.post.url}):
Post: "${squash(a.post.text).trim()}"`;
    const which = a.occurrence.count > 1 ? ` (occurrence ${a.occurrence.index} of ${a.occurrence.count}; context: "${a.context ?? ""}")` : "";
    const comment = a.comment.trim() ? `\n\nComment:\n${a.comment}` : "";
    return `${i + 1}. ${where}\nSelected:\n"${squash(a.text).trim()}"${which}${comment}`;
  });
  return `<annotations>\n${PREAMBLE}\n${items.join("\n\n")}\n</annotations>`;
}

export function withAnnotations(prompt: string, list: Annotation[]): string {
  if (!list.length) return prompt;
  const block = serializeAnnotations(list);
  return prompt.trim() ? `${prompt.trimEnd()}\n\n${block}` : block;
}

export function deleteKeyRemovesAnnotation(e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; repeat: boolean }): boolean {
  return (e.key === "Backspace" || e.key === "Delete") && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey && !e.repeat;
}
export const DELETE_SHORTCUT = "Shift+Delete";

export const annotationCount = (n: number) => `${n} annotation${n === 1 ? "" : "s"}`;
