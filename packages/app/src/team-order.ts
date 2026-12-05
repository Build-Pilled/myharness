export const teamSection = (team: string) => `team:${team}`;

export const reconcile = (stored: string[], ids: string[]): string[] => [...stored, ...ids.filter((id) => !stored.includes(id))];

export const shown = (stored: string[], ids: string[]) => stored.filter((id) => ids.includes(id));

export function moveSection(stored: string[], id: string, target: string, after = false): string[] {
  if (id === target || !stored.includes(id) || !stored.includes(target)) return stored;
  const out = stored.filter((x) => x !== id);
  out.splice(out.indexOf(target) + (after ? 1 : 0), 0, id);
  return out;
}

export const sameOrder = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
