import { stringify } from "smol-toml";

export type TomlValue = string | number | boolean | string[] | undefined;

export function tomlLiteral(value: Exclude<TomlValue, undefined>): string {
  return stringify({ v: value }).replace(/^v = /, "").trim();
}

export function setTomlKey(text: string, key: string, value: TomlValue): string {
  const lines = text.split("\n");
  const re = new RegExp(`^\\s*${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`);
  let start = -1;
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*\[/.test(lines[i]) && !/=/.test(lines[i])) break;
    if (re.test(lines[i])) { start = i; break; }
  }
  const replacement = value === undefined ? [] : [`${key} = ${tomlLiteral(value)}`];
  if (start === -1) {
    if (value === undefined) return text;
    const trailingNewline = text.endsWith("\n") || text === "";
    const body = text.replace(/\n+$/, "");
    return (body ? body + "\n" : "") + replacement[0] + (trailingNewline ? "\n" : "");
  }
  let end = start;
  const afterEq = lines[start].slice(lines[start].indexOf("=") + 1).replace(/#.*$/, "").trim();
  if (afterEq.startsWith("[") && !balanced(afterEq)) {
    let depth = 0;
    for (let i = start; i < lines.length; i++) {
      for (const ch of lines[i].replace(/"(?:[^"\\]|\\.)*"/g, "").replace(/#.*$/, "")) {
        if (ch === "[") depth++;
        if (ch === "]") depth--;
      }
      if (depth <= 0) { end = i; break; }
    }
  }
  const comment = start === end ? /\s+#.*$/.exec(lines[start].replace(/"(?:[^"\\]|\\.)*"/g, (m) => "x".repeat(m.length))) : null;
  if (comment && replacement.length) replacement[0] += lines[start].slice(comment.index);
  lines.splice(start, end - start + 1, ...replacement);
  return lines.join("\n");
}

function balanced(s: string): boolean {
  let depth = 0;
  for (const ch of s.replace(/"(?:[^"\\]|\\.)*"/g, "")) {
    if (ch === "[") depth++;
    if (ch === "]") depth--;
  }
  return depth === 0;
}
