export function annotationRanges(text: string) {
  const ranges: { start: number; end: number; cls: string }[] = [];
  for (const block of text.matchAll(/^<annotations>\n[\s\S]*?^<\/annotations>/gm)) {
    let at = block.index;
    const modern = /^Selected:\n"/m.test(block[0]);
    const content = modern
      ? /^(\d+\.)(?= In )|^Selected:\n"(.*?)"(?: \(occurrence \d+ of \d+; context: ".*"\))?$|^Comment:\n([\s\S]*?)(?=\n\n\d+\. In (?:your reply|the X post)|\n<\/annotations>$)/gm
      : /^(\d+\.)(?= In )|^ {3}Selected: "(.*?)"(?: \(occurrence \d+ of \d+; context: ".*"\))?$|^ {3}Comment: (.*(?:\n {12}.*)*)/gm;
    for (const part of block[0].matchAll(content)) {
      const value = part[1] ?? part[2] ?? part[3];
      if (!modern && part[3] === "(none)") continue;
      const selected = part[2] !== undefined;
      const prefix = part[1] !== undefined ? "" : selected ? (modern ? "Selected:\n" : "   Selected: ") : (modern ? "Comment:\n" : "   Comment: ");
      const start = block.index + part.index + prefix.length;
      ranges.push({ start: at, end: start, cls: "annotation-scaffold" });
      at = start + value.length + (selected ? 2 : 0);
      if (selected) ranges.push({ start, end: at, cls: "annotation-selected" });
    }
    ranges.push({ start: at, end: block.index + block[0].length, cls: "annotation-scaffold" });
  }
  return ranges;
}

const escapeHTML = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function annotationHTML(text: string): string {
  let at = 0;
  const parts: string[] = [];
  for (const range of annotationRanges(text)) {
    parts.push(escapeHTML(text.slice(at, range.start)), `<span class="${range.cls}">${escapeHTML(text.slice(range.start, range.end))}</span>`);
    at = range.end;
  }
  parts.push(escapeHTML(text.slice(at)));
  return parts.join("");
}
