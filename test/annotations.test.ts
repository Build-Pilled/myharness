import assert from "node:assert/strict";
import { test } from "node:test";
import { ANNOTATION_COLOURS, annotationColour, colourIndex, DELETE_SHORTCUT, deleteKeyRemovesAnnotation, locate, openingWords, PREAMBLE, serializeAnnotations, trimSpan, withAnnotations, type Annotation } from "../packages/app/src/annotations.ts";
import { annotationStore } from "../packages/app/src/annotation-store.ts";
import { PALETTES } from "../packages/shared/src/mark.ts";
import { asTyped, splitAttached } from "../packages/shared/src/display-text.ts";

const channel = (c: number) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const rgb = (hex: string) => [1, 3, 5].map((i) => channel(parseInt(hex.slice(i, i + 2), 16)));
function lab(hex: string) {
  const [r, g, b] = rgb(hex);
  const f = (t: number) => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
  const x = f((r * 0.4124 + g * 0.3576 + b * 0.1805) / 0.95047), y = f(r * 0.2126 + g * 0.7152 + b * 0.0722), z = f((r * 0.0193 + g * 0.1192 + b * 0.9505) / 1.08883);
  return [116 * y - 16, 500 * (x - y), 200 * (y - z)];
}
const deltaE = (a: string, b: string) => { const [p, q] = [lab(a), lab(b)]; return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); };
const luminance = (hex: string) => { const [r, g, b] = rgb(hex); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)]; return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };

test("badge colours are the distinct mark-palette colours", () => {
  const marks = PALETTES.flat();
  assert.equal(ANNOTATION_COLOURS.length, 13);
  for (const c of ANNOTATION_COLOURS) assert.ok(marks.includes(c.bg), `${c.name} comes from docs/marks.md`);
  for (let i = 0; i < ANNOTATION_COLOURS.length; i++) for (let j = i + 1; j < ANNOTATION_COLOURS.length; j++) {
    assert.ok(deltaE(ANNOTATION_COLOURS[i].bg, ANNOTATION_COLOURS[j].bg) >= 15, `${ANNOTATION_COLOURS[i].name} vs ${ANNOTATION_COLOURS[j].name}`);
  }
  for (const m of marks) assert.ok(ANNOTATION_COLOURS.some((c) => deltaE(c.bg, m) < 15), `${m} is represented`);
});

test("neighbouring numbers never get similar colours, including the wrap back to 1", () => {
  const n = ANNOTATION_COLOURS.length;
  for (let i = 0; i < n; i++) {
    const [a, b] = [ANNOTATION_COLOURS[i], ANNOTATION_COLOURS[(i + 1) % n]];
    assert.ok(deltaE(a.bg, b.bg) >= 40, `${a.name} next to ${b.name}: ΔE ${deltaE(a.bg, b.bg).toFixed(1)}`);
  }
});

test("annotation numbers cycle through the colours", () => {
  assert.equal(colourIndex(1), 0);
  assert.equal(colourIndex(13), 12);
  assert.equal(colourIndex(14), 0);
  assert.equal(colourIndex(27), 0);
  assert.deepEqual(annotationColour(15), ANNOTATION_COLOURS[1]);
});

test("badge numbers are legible: the better of white and dark ink, at least 4.5:1", () => {
  for (const c of ANNOTATION_COLOURS) {
    const best = contrast(c.bg, "#ffffff") > contrast(c.bg, "#161b27") ? "#ffffff" : "#161b27";
    assert.equal(c.ink, best, c.name);
    assert.ok(contrast(c.bg, c.ink) >= 4.5, `${c.name}: ${contrast(c.bg, c.ink).toFixed(2)}`);
  }
});

test("a unique selection is quoted alone", () => {
  const plain = "Pakistan news — latest available reports\nPTI–government standoff: talks stalled.";
  const start = plain.indexOf("PTI–government standoff");
  assert.deepEqual(locate(plain, start, start + "PTI–government standoff".length), { text: "PTI–government standoff", occurrence: { index: 1, count: 1 } });
});

test("a repeated selection gets its occurrence and a context excerpt with the selection marked", () => {
  const plain = "Deadline: October 15.\nThe Federal Board of Revenue extended the income-tax filing deadline to October 15. The government is also pushing reforms aimed at business.";
  const start = plain.lastIndexOf("October 15");
  const got = locate(plain, start, start + 10);
  assert.deepEqual(got.occurrence, { index: 2, count: 2 });
  assert.equal(got.context, "…ended the income-tax filing deadline to [October 15]. The government is also pushing reforms…");
  const first = locate(plain, plain.indexOf("October 15"), plain.indexOf("October 15") + 10);
  assert.deepEqual(first.occurrence, { index: 1, count: 2 });
  assert.equal(first.context, "Deadline: [October 15]. The Federal Board of Revenue extended…");
});

test("overlapping repeats count, and context collapses line breaks", () => {
  const plain = "aaa\nb";
  assert.deepEqual(locate(plain, 1, 3).occurrence, { index: 2, count: 2 });
  assert.equal(locate(plain, 1, 3).context, "a[aa] b");
});

test("reply naming and whitespace trimming", () => {
  assert.equal(openingWords("Pakistan news — latest available reports"), "Pakistan news — latest…");
  assert.equal(openingWords("  Short\nreply "), "Short reply");
  assert.deepEqual(trimSpan("  word \n", 0, 8), [2, 6]);
  assert.deepEqual(trimSpan("   ", 0, 3), [3, 3]);
});

const note = (over: Partial<Extract<Annotation, { source: "reply" }>>): Annotation => ({
  source: "reply", id: "x", entry: "e1", start: 0, end: 1, text: "PTI–government standoff", comment: "",
  reply: { time: "1:23 PM", opening: "Pakistan news — latest…" }, occurrence: { index: 1, count: 1 }, ...over,
});

test("the annotations block is plain text in the documented shape", () => {
  const block = serializeAnnotations([
    note({ comment: "Explain this" }),
    { ...note({ text: "October 15", occurrence: { index: 2, count: 2 }, context: "…filing deadline to [October 15]. The government…" }), source: "post", post: { id: "1234567890", handle: "handle", url: "https://x.com/handle/status/1234567890", text: "October 15\nThe filing deadline to October 15. The government…" } },
  ]);
  assert.equal(block, [
    "<annotations>",
    PREAMBLE,
    "1. In your reply at 1:23 PM starting \"Pakistan news — latest…\":",
    "Selected:",
    "\"PTI–government standoff\"",
    "",
    "Comment:",
    "Explain this",
    "",
    "2. In the X post by @handle (https://x.com/handle/status/1234567890):",
    'Post: "October 15 The filing deadline to October 15. The government…"',
    "Selected:",
    "\"October 15\" (occurrence 2 of 2; context: \"…filing deadline to [October 15]. The government…\")",
    "</annotations>",
  ].join("\n"));
  assert.match(PREAMBLE, /no comment still means the user is pointing at that text/);
  assert.doesNotMatch(block, /px|\bx\s*=|\by\s*=/, "no pixel positions");
});

test("multi-line comments stay inside their item; undated replies omit the time", () => {
  const block = serializeAnnotations([note({ comment: "first line\n\nthird line  ", reply: { opening: "Hi" }, text: "a\n  b" })]);
  assert.match(block, /^1\. In your reply starting "Hi":$/m);
  assert.match(block, /^Selected:\n"a b"$/m);
  assert.match(block, /^Comment:\nfirst line\n\nthird line  \n<\/annotations>$/m);
});

test("the prompt carries the block after what was typed; annotations alone are a prompt", () => {
  const list = [note({ comment: "Explain this" })];
  assert.equal(withAnnotations("Why?  \n", list), `Why?\n\n${serializeAnnotations(list)}`);
  assert.equal(withAnnotations("   ", list), serializeAnnotations(list));
  assert.equal(withAnnotations("Why?", []), "Why?");
});

test("the transcript shows the block as sent: attached files and skills do not disturb it", () => {
  const list = [note({ comment: "Explain this\nand cite" })];
  const typed = withAnnotations("Why?", list);
  const files = splitAttached(`${typed}\n\nAttached files:\n- /tmp/a.txt`);
  assert.deepEqual(files.files, ["/tmp/a.txt"]);
  assert.equal(asTyped(files.body), typed, "the person message body is the block verbatim");
});

test("Shift+Delete deletes the annotation; plain Delete/Backspace always edits text", () => {
  const k = (key: string, mods: Partial<{ shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; repeat: boolean }> = {}) =>
    deleteKeyRemovesAnnotation({ key, shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, repeat: false, ...mods });
  assert.equal(k("Backspace", { shiftKey: true }), true, "Mac Delete key (Backspace) with Shift");
  assert.equal(k("Delete", { shiftKey: true }), true, "forward-delete with Shift");
  assert.equal(k("Backspace"), false, "plain Backspace edits, even in an empty box");
  assert.equal(k("Delete"), false, "plain forward-delete edits");
  assert.equal(k("Backspace", { shiftKey: true, repeat: true }), false, "a held key never deletes");
  for (const m of ["metaKey", "ctrlKey", "altKey"] as const) assert.equal(k("Backspace", { shiftKey: true, [m]: true }), false, `Shift+${m} is not the shortcut`);
  assert.equal(k("a", { shiftKey: true }), false);
  assert.equal(DELETE_SHORTCUT, "Shift+Delete", "the trash button's tooltip names it");
});

test("annotations are per session; deleting renumbers the rest and closes its box", () => {
  const [s1, s2] = ["bot/one", "bot/two"];
  annotationStore.clear(s1); annotationStore.clear(s2);
  let calls = 0;
  const off = annotationStore.subscribe(() => calls++);
  for (const id of ["a", "b", "c"]) annotationStore.add(s1, note({ id }));
  assert.equal(annotationStore.get(s1).open, "c", "a new annotation opens its comment box");
  assert.deepEqual(annotationStore.get(s2).list, [], "no leak across sessions");
  annotationStore.save(s1, "c", "hi");
  assert.equal(annotationStore.get(s1).open, undefined);
  annotationStore.open(s1, "b");
  annotationStore.remove(s1, ["b"]);
  assert.deepEqual(annotationStore.get(s1).list.map((a) => a.id), ["a", "c"], "c is now number 2");
  assert.equal(annotationStore.get(s1).list[1].comment, "hi");
  assert.equal(annotationStore.get(s1).open, undefined);
  annotationStore.open(s1, "missing");
  assert.equal(annotationStore.get(s1).open, undefined);
  annotationStore.clear(s1);
  assert.deepEqual(annotationStore.get(s1).list, []);
  off();
  assert.ok(calls >= 7);
});

test("the prompt contract lists the annotations block as sent (contract 14)", async () => {
  const { readFileSync } = await import("node:fs");
  const { CONTRACT_VERSION } = await import("../packages/shared/src/prompt.ts");
  const doc = readFileSync(new URL("../docs/prompt-contract.md", import.meta.url), "utf8");
  assert.ok(CONTRACT_VERSION >= 14, "the annotations block arrived in contract 14");
  assert.match(doc, new RegExp(`Contract version ${CONTRACT_VERSION}\\.`));
  const template = /```\n(<annotations>\n[\s\S]*?\n<\/annotations>)\n```/.exec(doc)?.[1];
  assert.ok(template, "the block template is in the contract");
  const lines = template.split("\n");
  assert.equal(lines[1], PREAMBLE, "the preamble is listed verbatim");
  const sent = serializeAnnotations([note({ comment: "c", occurrence: { index: 2, count: 2 }, context: "…a[b]c…" })]).split("\n");
  assert.equal(lines.length, sent.length);
  lines.forEach((line, i) => {
    const pattern = new RegExp(`^${line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\\\{[^}]*\\\}/g, ".*")}$`);
    assert.match(sent[i], pattern, `line ${i + 1}`);
  });
});
