import { execFileSync } from "node:child_process";
import { existsSync, globSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { schemas } from "../../packages/cli/src/contracts.ts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const source = (file: string) => readFileSync(resolve(root, file), "utf8");
const commands = new Set(Object.keys(schemas));
const help = source("packages/cli/src/main.ts").match(/(\[[^\]\n]+\])\.includes\(argv\[0\]\)/)?.[1];
if (!help) throw new Error("docs check: cannot read CLI help aliases from main.ts");
for (const m of help.matchAll(/"([a-z][a-z-]*)"/g)) commands.add(m[1]);

const config = source("packages/shared/src/config.ts");
function fields(loader: string): Set<string> {
  const body = config.split(`export function ${loader}(`)[1]?.split("export function ")[0];
  const list = body?.match(/fields\(file, raw, \[([^\]]+)\], problems\)/)?.[1];
  if (!list) throw new Error(`docs check: cannot read config fields from ${loader}`);
  return new Set([...list.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]));
}
const routineList = source("packages/shared/src/routines.ts").match(/const FIELDS = \[([^\]]+)\]/)?.[1];
if (!routineList) throw new Error("docs check: cannot read routine FIELDS");
const keys = {
  bot: fields("loadBot"),
  team: fields("loadTeams"),
  routine: new Set([...routineList.matchAll(/"([a-z_]+)"/g)].map((m) => m[1])),
};
type ConfigKind = keyof typeof keys;

const historicalSections: Record<string, string> = {
  "Rejected": "Rejected ideas, not claims about existing Myharness entry points.",
  "Reversed in 0.5": "Records removed auto-replies and introductions.",
  "Reversed in 0.4": "Records the former loopback-only/phone-out-of-scope decision.",
  "Resolved since 0.1": "Dated before/after decisions; old names are legitimate history.",
  "Settled by the implementation (0.1, against Pi 0.99.1)": "Explicitly versioned implementation evidence.",
};
const nonRepoPaths: Record<string, string> = {
};

const files = process.argv.slice(2);
if (!files.length) files.push(...execFileSync("git", ["ls-files", "-z", "--", "*.md"], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean));
let failures = 0;
for (const file of files) {
  const abs = isAbsolute(file) ? file : resolve(root, file);
  const label = relative(root, abs);
  let historical = false;
  let kind: ConfigKind | undefined;
  let fence = "";
  let frontmatter = false;
  const lines = readFileSync(abs, "utf8").split(/\r?\n/);
  for (const [index, line] of lines.entries()) {
    const fail = (message: string) => { console.error(`${label}:${index + 1}: ${message}`); failures++; };
    const heading = !fence ? line.match(/^#{1,6} (.+)$/)?.[1] : undefined;
    if (heading) {
      if (relative(root, abs) === "docs/layout.md" && line.startsWith("## ")) historical = Object.hasOwn(historicalSections, heading);
      kind = /bot\.toml/.test(heading) ? "bot" : /teams\/|\bTeams, leads/.test(heading) ? "team"
        : /routines\/|\bRoutines$/.test(heading) ? "routine" : undefined;
    }
    if (/^\s*```/.test(line)) { fence = fence ? "" : line.trim().slice(3) || "plain"; frontmatter = false; continue; }
    if (historical) continue;
    const current = relative(root, abs) === "docs/layout.md" && line.startsWith("| ") ? line.split("|").slice(3).join("|") : line;
    const paths = new Map<string, string>();
    for (const m of current.matchAll(/!?\[[^\]]*\]\(([^\s)]+)(?:\s+"[^"]*")?\)/g)) {
      const target = m[1].split(/[?#]/)[0];
      if (target && !/^[a-z][a-z\d+.-]*:/i.test(target) && !target.startsWith("/")) paths.set(target, resolve(dirname(abs), decodeURIComponent(target)));
    }
    for (const m of current.matchAll(/(?<![\w./~@-])(?:packages|docs|scripts|test|companion|examples|marks)\/[a-zA-Z\d_./{}*?,@+-]*/g)) {
      const target = m[0].replace(/[.,]+$/, "");
      if (!nonRepoPaths[target]) paths.set(target, existsSync(resolve(dirname(abs),target)) ? resolve(dirname(abs),target) : resolve(root,target));
    }
    for (const [target, path] of paths) {
      if (target.includes("<") || target.includes("...")) continue;
      const brace = path.match(/\{([^{}]+)\}/);
      const variants = brace ? brace[1].split(",").map((part) => path.replace(brace[0], part)) : [path];
      for (const variant of variants) {
        const exists = /[*?{]/.test(variant) ? globSync(variant).length > 0 : existsSync(variant);
        if (!exists) fail(`missing repo path ${JSON.stringify(target)}${brace ? ` (${relative(root, variant)})` : ""}`);
      }
    }
    const code = fence ? [line.replace(/\s+#.*$/, "")] : [...current.matchAll(/`([^`]+)`/g)].map((m) => m[1]);
    for (const text of code) for (const m of text.matchAll(/(?<![\w.<\/~@-])myharness[ \t]+([a-z][a-z-]*)(?:[ \t]([a-z][a-z-]*))?/g)) {
      const parent = m[1];
      const nested = Object.keys(schemas).some((name) => name.startsWith(`${parent} `));
      const name = nested && m[2] ? `${parent} ${m[2]}` : parent;
      if (!commands.has(name)) fail(`unknown CLI command ${JSON.stringify(`myharness ${name}`)}`);
    }
    if (kind) {
      if (kind === "routine" && fence === "markdown" && line === "---") frontmatter = !frontmatter;
      const key = !fence ? line.match(/^\|\s*`([a-z_]+)`\s*\|/)?.[1]
        : fence === "toml" ? line.match(/^\s*(?:#\s*)?([a-z_]+)\s*=/)?.[1]
        : frontmatter ? line.match(/^([a-z_]+):/)?.[1] : undefined;
      if (key && !keys[kind].has(key)) fail(`unknown ${kind} config key ${JSON.stringify(key)}`);
    }
  }
}
if (failures) process.exitCode = 1;
else console.log(`docs check: ${files.length} Markdown files passed (paths, CLI commands, bot/team/routine field tables and examples)`);
