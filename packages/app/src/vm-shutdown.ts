export type ShutdownOutcome =
  | { kind: "stopped" }
  | { kind: "already" }
  | { kind: "refused"; busy: string[] }
  | { kind: "failed"; reason: string }
  | { kind: "error"; message: string };

const SAID = "reason: ";

const BUSY_LINE = /^ {4}[A-Za-z0-9_][A-Za-z0-9_.\/-]*\/[A-Za-z0-9_.-]+$/;

export function readOutcome(
  code: number | null | undefined,
  lines: Array<{ stream: string; text: string }>,
  run: { error?: string } = {},
): ShutdownOutcome {
  if (code === 0) return lines.some((l) => l.text === "result: already-stopped") ? { kind: "already" } : { kind: "stopped" };
  if (code === 3) {
    const busy = lines.filter((l) => l.stream === "err" && l.text.startsWith("busy: ")).map((l) => l.text.slice(6).trim());
    return { kind: "refused", busy: busy.length ? busy : ["the daemon reported running turns; see the output"] };
  }
  if (code === 1) {
    const errs = lines.filter((l) => l.stream === "err");
    const said = errs.find((l) => l.text.startsWith(SAID)) ?? errs[0];
    const reason = said?.text.startsWith(SAID) ? said.text.slice(SAID.length) : said?.text;
    return { kind: "failed", reason: reason || "the script did not say why; see the output" };
  }
  if (code === 2) return { kind: "error", message: "The shutdown script rejected the arguments Myharness passed it (exit 2). That is a Myharness bug; please report it." };
  return { kind: "error", message: run.error || "The shutdown script could not be run. See the output." };
}

export function shutdownResultText(o: ShutdownOutcome): string {
  switch (o.kind) {
    case "stopped": return "Stopped.";
    case "already": return "Already stopped.";
    case "refused": return "Refused — bot turns are running on the VM daemon:";
    case "failed": return `Failed — ${o.reason}`;
    case "error": return o.message;
  }
}
