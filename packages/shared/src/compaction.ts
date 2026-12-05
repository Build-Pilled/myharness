export function compactCommand(text: string): { instructions?: string } | undefined {
  const m = /^\/compact(?:\s+([\s\S]*))?$/.exec(text.trimStart());
  if (!m) return;
  return { instructions: m[1]?.trim() || undefined };
}
export const PI_COMPACTION = "myharness-compaction";
export type CompactResult = { ok: boolean; error?: string; before?: number; after?: number; afterSource?: string };
export type CompactionView = { engine: "pi" | "claude-code"; keptEntry?: string; missingHistory?: boolean };
export function compactionText(o: { engine: "Pi" | "Claude Code"; version?: string; summary: string; instructions?: string | null; reason?: string; before?: number; after?: number; durationMs?: number; records?: string[] }): string {
  return [
    `Context compacted · ${o.engine}${o.version ? ` ${o.version}` : ""}`,
    `[Compaction Request (Not exposed by ${o.engine})]`,
    `Instructions: ${o.instructions === undefined ? "not recorded" : o.instructions === null || o.instructions === "" ? "none" : o.instructions}`,
    `Trigger: ${o.reason ?? "not recorded"}`,
    `before (${o.engine}): ${o.before ?? `not reported by ${o.engine}`}`,
    `after (${o.engine === "Pi" ? "Pi estimate" : "Claude Code"}): ${o.after ?? `not reported by ${o.engine}`}`,
    ...(o.engine === "Claude Code" ? [`durationMs (Claude Code): ${o.durationMs ?? "not reported by Claude Code"}`] : []),
    o.engine === "Pi"
      ? "Model reading order: system prompt (unchanged by compaction) → this summary → the kept messages from the ‘Kept in context’ divider → the messages that follow. A later summary covers the earlier summary."
      : "Model reading order: system prompt (unchanged by compaction) → this summary and its command records → the messages that follow. Claude Code may also clear old tool results from the model's context without a marker.",
    "Summary (as the model reads it):", o.summary || `Summary: not recorded by ${o.engine}`,
    ...(o.records?.length ? ["Command records (native file order):", ...o.records] : []),
  ].join("\n\n");
}
