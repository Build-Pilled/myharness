import { UsageError } from "./args.ts";

export function parseSince(since: string, now: Date): Date {
  const s = since.trim();
  const rel = /^(\d+)([mhd])$/.exec(s);
  if (rel) return new Date(now.getTime() - Number(rel[1]) * { m: 60_000, h: 3_600_000, d: 86_400_000 }[rel[2] as "m" | "h" | "d"]);
  const m = /^(\d{4})-(\d{2})-(\d{2})(T(\d{2}):(\d{2})(:(\d{2})(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?)?$/.exec(s);
  const real = !!m && new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])).getUTCDate() === +m[3] && +m[2] >= 1 && +m[2] <= 12 &&
    (m[5] === undefined || (+m[5] < 24 && +m[6] < 60 && (m[8] === undefined || +m[8] < 60)));
  const at = new Date(s);
  if (!real || Number.isNaN(at.getTime())) throw new UsageError(`error: --since "${since}" is not a duration (30m, 2h, 1d) or an ISO date (2026-10-02, 2026-10-02T13:00)`);
  return at;
}

