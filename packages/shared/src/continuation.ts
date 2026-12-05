export type ContinuationMeta = { id: string; continued_as?: string | null; continues?: string[] };
export function latestContinuation<T extends ContinuationMeta>(id: string, get: (id: string) => T | undefined, list: () => T[]): T | undefined {
  const meta = get(id);
  if (!meta?.continued_as) return meta;
  return list().find((m) => !m.continued_as && m.continues?.includes(id));
}
