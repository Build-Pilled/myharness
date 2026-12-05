export type NewSessionTarget = { bot: string; folder: string | null } | { bot: string; like: string };

export function rowOf(target: EventTarget | null): HTMLElement | undefined {
  return (target as Element | null)?.closest?.<HTMLElement>("[data-nav]") ?? undefined;
}

export function rowTarget(row: { dataset: Record<string, string | undefined> } | undefined): NewSessionTarget | undefined {
  const { nav, navBot, navFolder, navSession } = row?.dataset ?? {};
  if (!navBot) return undefined;
  if (nav === "bot" || nav === "more") return { bot: navBot, folder: null };
  if (nav === "folder") return navFolder ? { bot: navBot, folder: navFolder } : undefined;
  if (nav === "thread" && navSession) {
    return navFolder === undefined ? { bot: navBot, like: navSession } : { bot: navBot, folder: navFolder || null };
  }
  return undefined;
}

export function folderOf(listing: { index: { folders: string[] }; sessions: Array<{ id: string; folder: string | null }> }, sid: string): string | null | undefined {
  const s = listing.sessions.find((x) => x.id === sid);
  if (!s) return undefined;
  return s.folder && listing.index.folders.includes(s.folder) ? s.folder : null;
}
