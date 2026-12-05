import { useEffect, useState } from "preact/hooks";

export type BotTab = "chat" | "config" | "routines" | "files";
export type Route =
  | { v: "home" }
  | { v: "bot"; bot: string; tab: BotTab; session?: string; msg?: string }
  | { v: "teams"; team?: string }
  | { v: "tasks" }
  | { v: "routines" }
  | { v: "bridges"; pair: string }
  | { v: "library"; path?: string }
  | { v: "changes"; sha?: string }
  | { v: "settings" };

export function parse(hash: string): Route {
  const [kind, a, b, c, d] = hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  switch (kind) {
    case "bot": return a ? { v: "bot", bot: a, tab: (b as BotTab) || "chat", session: c || undefined, msg: (c && d) || undefined } : { v: "home" };
    case "teams": return { v: "teams", team: a };
    case "tasks": return { v: "tasks" };
    case "routines": return { v: "routines" };
    case "bridges": return a ? { v: "bridges", pair: a } : { v: "home" };
    case "library": return { v: "library", path: [a, b, c].filter(Boolean).join("/") || undefined };
    case "changes": return { v: "changes", sha: a };
    case "settings": return { v: "settings" };
    default: return { v: "home" };
  }
}

export function href(r: Route): string {
  switch (r.v) {
    case "bot": return `#/bot/${r.bot}/${r.tab}${r.session ? `/${r.session}${r.msg ? `/${r.msg}` : ""}` : ""}`;
    case "teams": return `#/teams${r.team ? `/${r.team}` : ""}`;
    case "tasks": return "#/tasks";
    case "routines": return "#/routines";
    case "bridges": return `#/bridges/${r.pair}`;
    case "library": return `#/library${r.path ? `/${r.path}` : ""}`;
    case "changes": return `#/changes${r.sha ? `/${r.sha}` : ""}`;
    case "settings": return "#/settings";
    default: return "#/";
  }
}

export const REFOCUS_MESSAGE = "myharness-refocus-message";
export function go(r: Route): void {
  const target = href(r);
  if (location.hash === target && r.v === "bot" && r.msg) window.dispatchEvent(new CustomEvent(REFOCUS_MESSAGE, { detail: r }));
  else location.hash = target;
}

export function useRoute(): Route {
  const [route, setRoute] = useState(parse(location.hash));
  useEffect(() => {
    const on = () => setRoute(parse(location.hash));
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}
