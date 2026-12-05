import { parse as parseYaml } from "yaml";

export function parseFrontmatter(text: string): { data: Record<string, unknown>; body: string; error?: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text };
  try {
    const data = parseYaml(m[1]) ?? {};
    if (typeof data !== "object" || Array.isArray(data)) return { data: {}, body: m[2], error: "front matter is not a mapping" };
    return { data: data as Record<string, unknown>, body: m[2] };
  } catch (err) {
    return { data: {}, body: m[2], error: `front matter: ${(err as Error).message.split("\n")[0]}` };
  }
}
