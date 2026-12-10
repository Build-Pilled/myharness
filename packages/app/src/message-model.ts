import type { Block, Msg } from "../../shared/src/display-text.ts";

export function replyModels(blocks: Block[]): Set<Msg> {
  const shown = new Set<Msg>();
  let previous: string | undefined;
  for (const b of blocks) {
    if (b.kind !== "reply" || !b.m.model) continue;
    if (b.m.model !== previous) shown.add(b.m);
    previous = b.m.model;
  }
  return shown;
}

export function replyDeltas(blocks: Block[]): Map<Msg, number> {
  const deltas = new Map<Msg, number>();
  let previous: number | undefined;
  for (const b of blocks) {
    if (b.kind !== "reply" || !b.m.contextTokens) continue;
    if (previous !== undefined) deltas.set(b.m, b.m.contextTokens - previous);
    previous = b.m.contextTokens;
  }
  return deltas;
}

export function tokenLabel(n: number): string {
  return Math.abs(n) >= 10000 ? `${Math.round(n / 1000)}k` : `${(n / 1000).toFixed(1)}k`;
}

export function deltaLabel(n: number): string {
  return `${n < 0 ? "−" : "+"}${tokenLabel(Math.abs(n))}`;
}
