import { api } from "./api.ts";
import { folderOf, type NewSessionTarget } from "./new-session-key.ts";
import { newSession, type Listing } from "./sessions.tsx";

export async function newSessionAt(t: NewSessionTarget) {
  try {
    if ("like" in t) {
      const folder = folderOf(await api<Listing>("GET", `/bots/${t.bot}/sessions`), t.like);
      if (folder !== undefined) await newSession(t.bot, folder);
    } else await newSession(t.bot, t.folder);
  } catch (error) { console.error("Could not start a new session", error); }
}
