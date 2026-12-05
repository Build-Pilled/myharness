export function queryWords(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function matchesEveryWord(text: string, query: string): boolean {
  const hay = text.toLowerCase();
  return queryWords(query).every((w) => hay.includes(w));
}

export function modelMatches(m: { id: string; name: string; provider: string }, group: string, query: string): boolean {
  return matchesEveryWord(`${m.name} ${m.id} ${group} ${m.provider}`, query);
}
