/**
 * Chat markdown: the model writes lists, **bold**, `refs` and $TeX$;
 * the panel must not dump that as a single pre-wrapped paragraph.
 */
export type MdInline =
  | { t: "text"; v: string }
  | { t: "strong"; c: MdInline[] }
  | { t: "em"; c: MdInline[] }
  | { t: "code"; v: string }
  | { t: "math"; v: string };

export type MdItem = { c: MdInline[]; nested?: MdList };

export type MdList = { t: "ul" | "ol"; items: MdItem[] };

export type MdBlock =
  | { t: "p"; c: MdInline[] }
  | { t: "h"; n: 1 | 2 | 3; c: MdInline[] }
  | MdList
  | { t: "pre"; v: string }
  | { t: "table"; head: MdInline[][]; rows: MdInline[][][] }
  | { t: "math"; v: string };

const BULLET = /^(\s*)([-*+])\s+(.*)$/;
const ORDERED = /^(\s*)(\d+)\.\s+(.*)$/;

export function parseMarkdown(src: string): MdBlock[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const body: string[] = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) body.push(lines[i++]);
      if (i < lines.length) i++;
      blocks.push({ t: "pre", v: body.join("\n") });
      continue;
    }
    if (line.trim() === "$$" || (line.trim().startsWith("$$") && line.trim().endsWith("$$") && line.trim().length > 4)) {
      const trimmed = line.trim();
      if (trimmed.length > 4 && trimmed.endsWith("$$")) {
        blocks.push({ t: "math", v: trimmed.slice(2, -2).trim() });
        i++;
        continue;
      }
      const body: string[] = [];
      i++;
      while (i < lines.length && lines[i].trim() !== "$$") body.push(lines[i++]);
      if (i < lines.length) i++;
      blocks.push({ t: "math", v: body.join("\n").trim() });
      continue;
    }
    const heading = line.match(/^(#{1,3})\s+(.*)$/);
    if (heading) {
      blocks.push({ t: "h", n: heading[1].length as 1 | 2 | 3, c: parseInline(heading[2]) });
      i++;
      continue;
    }
    if (line.trimStart().startsWith("|") && line.includes("|", 1)) {
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trimStart().startsWith("|")) {
        const raw = lines[i];
        i++;
        if (/^\s*\|[-:\s|]+\|\s*$/.test(raw)) continue;
        rows.push(raw.split("|").slice(1, -1).map((c) => c.trim()));
      }
      if (rows.length) {
        blocks.push({
          t: "table",
          head: (rows[0] ?? []).map(parseInline),
          rows: rows.slice(1).map((r) => r.map(parseInline)),
        });
      }
      continue;
    }
    const marker = listMarker(line);
    if (marker) {
      const { list, next } = parseList(lines, i, marker.indent);
      blocks.push(list);
      i = next;
      continue;
    }
    const para: string[] = [line];
    i++;
    while (i < lines.length) {
      const nxt = lines[i];
      if (!nxt.trim()) break;
      if (nxt.startsWith("```") || nxt.trim() === "$$" || /^#{1,3}\s/.test(nxt)) break;
      if (listMarker(nxt) && (listMarker(nxt)?.indent ?? 0) === 0) break;
      if (nxt.trimStart().startsWith("|")) break;
      para.push(nxt);
      i++;
    }
    blocks.push({ t: "p", c: parseInline(para.join("\n")) });
  }
  return blocks;
}

function listMarker(line: string): { indent: number; ordered: boolean; rest: string } | null {
  const start = line.trimStart();
  if (start.startsWith("**")) return null;
  const ordered = ORDERED.exec(line);
  if (ordered) return { indent: ordered[1].length, ordered: true, rest: ordered[3] };
  const bullet = BULLET.exec(line);
  if (!bullet) return null;
  return { indent: bullet[1].length, ordered: false, rest: bullet[3] };
}

function parseList(lines: string[], start: number, indent: number): { list: MdList; next: number } {
  const first = listMarker(lines[start]);
  const ordered = first?.ordered ?? false;
  const items: MdItem[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      if (i < lines.length && listMarker(lines[i]) && (listMarker(lines[i])?.indent ?? 0) >= indent) continue;
      break;
    }
    const mark = listMarker(line);
    if (!mark) break;
    if (mark.indent < indent) break;
    if (mark.indent > indent) {
      const nested = parseList(lines, i, mark.indent);
      const prev = items[items.length - 1];
      if (prev) prev.nested = nested.list;
      i = nested.next;
      continue;
    }
    if (mark.ordered !== ordered) break;
    items.push({ c: parseInline(mark.rest) });
    i++;
  }
  return { list: { t: ordered ? "ol" : "ul", items }, next: i };
}

export function parseInline(src: string): MdInline[] {
  const out: MdInline[] = [];
  let i = 0;
  let text = "";
  const flush = () => {
    if (text) {
      out.push({ t: "text", v: text });
      text = "";
    }
  };

  while (i < src.length) {
    if (src.startsWith("$$", i)) {
      const end = src.indexOf("$$", i + 2);
      if (end >= 0) {
        flush();
        out.push({ t: "math", v: src.slice(i + 2, end).trim() });
        i = end + 2;
        continue;
      }
    }
    if (src[i] === "$") {
      const end = src.indexOf("$", i + 1);
      if (end > i + 1 && !src.slice(i + 1, end).includes("\n")) {
        flush();
        out.push({ t: "math", v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (src.startsWith("\\(", i)) {
      const end = src.indexOf("\\)", i + 2);
      if (end >= 0) {
        flush();
        out.push({ t: "math", v: src.slice(i + 2, end).trim() });
        i = end + 2;
        continue;
      }
    }
    if (src.startsWith("\\[", i)) {
      const end = src.indexOf("\\]", i + 2);
      if (end >= 0) {
        flush();
        out.push({ t: "math", v: src.slice(i + 2, end).trim() });
        i = end + 2;
        continue;
      }
    }
    if (src[i] === "`") {
      const end = src.indexOf("`", i + 1);
      if (end >= 0) {
        flush();
        out.push({ t: "code", v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (src.startsWith("**", i)) {
      const end = src.indexOf("**", i + 2);
      if (end >= 0) {
        flush();
        out.push({ t: "strong", c: parseInline(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (src[i] === "*" && src[i + 1] !== "*" && src[i + 1] !== " ") {
      const end = src.indexOf("*", i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: "em", c: parseInline(src.slice(i + 1, end)) });
        i = end + 1;
        continue;
      }
    }
    text += src[i++];
  }
  flush();
  return out;
}

/** True when a composer draft would look different as markdown (lists, bold, math). A lone `ref` seed does not. */
export function looksFormatted(src: string): boolean {
  return /(?:^|\n)\s*(?:[-*+]|\d+\.)\s+|```|\*\*[^*]|\$\$|\$[^$\n]+\$/.test(src);
}
