/**
 * R7-I: a minimal PDF writer for the manufacturability report: A4 pages of
 * Helvetica text (WinAnsi, so °, ×, ² and dashes print), filled rectangles,
 * JPEG pictures (passed through with DCTDecode, no re-encoding) and link
 * annotations. A few hundred bytes of code instead of a PDF library in the
 * bundle. Pure: vitest reads back what it writes.
 */

export const A4 = { w: 595.28, h: 841.89 } as const;

export interface PdfText { x: number; y: number; size: number; text: string; bold?: boolean; /** 0..1 grey, 0 black. */ grey?: number }
export interface PdfImage { jpeg: Uint8Array; w: number; h: number; x: number; y: number; dw: number; dh: number }
export interface PdfRect { x: number; y: number; w: number; h: number; /** 0..1 RGB. */ rgb: [number, number, number] }
export interface PdfLink { x: number; y: number; w: number; h: number; url: string }
export interface PdfPage { texts: PdfText[]; images?: PdfImage[]; rects?: PdfRect[]; links?: PdfLink[] }

// WinAnsi (CP1252) code points above 0x7f that the report can need.
const WIN_ANSI: Record<string, number> = {
  "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99,
};

/** Text as WinAnsi bytes; what Helvetica cannot show becomes "?". */
export function winAnsi(s: string): number[] {
  const out: number[] = [];
  for (const ch of s.normalize("NFC")) {
    const c = ch.codePointAt(0)!;
    if (c >= 0x20 && c < 0x7f) out.push(c);
    else if (WIN_ANSI[ch] != null) out.push(WIN_ANSI[ch]);
    else if (c >= 0xa0 && c <= 0xff) out.push(c);
    else if (ch === "≤") out.push(...winAnsi("<="));
    else if (ch === "≥") out.push(...winAnsi(">="));
    else if (ch === "Ø" || ch === "⌀") out.push(0xd8);
    else if (ch === "\t") out.push(0x20);
    else out.push(0x3f);
  }
  return out;
}

/** A PDF string literal, with the three characters that need it escaped. */
function literal(bytes: number[]): number[] {
  const out = [0x28];
  for (const b of bytes) {
    if (b === 0x28 || b === 0x29 || b === 0x5c) out.push(0x5c);
    out.push(b);
  }
  out.push(0x29);
  return out;
}

// Helvetica advance widths (per 1000 em) for ASCII 32..126; other bytes use 556.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];

/** Width of `s` in points at `size` (bold is about 6% wider). */
export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const b of winAnsi(s)) w += b >= 32 && b <= 126 ? HELV[b - 32] : 556;
  return (w / 1000) * size * (bold ? 1.06 : 1);
}

/** Lines of at most `width` points, broken at spaces (a word longer than a line is cut). */
export function wrap(s: string, size: number, width: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of s.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= width || !line) {
        line = next;
        while (textWidth(line, size, bold) > width && line.length > 1) {
          let cut = line.length - 1;
          while (cut > 1 && textWidth(line.slice(0, cut), size, bold) > width) cut--;
          out.push(line.slice(0, cut));
          line = line.slice(cut);
        }
      } else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

const enc = (s: string) => Array.from(s, (c) => c.charCodeAt(0) & 0xff);
const num = (v: number) => String(Math.round(v * 100) / 100);

/** The PDF file. */
export function writePdf(pages: readonly PdfPage[], info: { title?: string } = {}): Uint8Array {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const offsets: number[] = [];
  const push = (b: number[] | Uint8Array) => {
    const u = b instanceof Uint8Array ? b : new Uint8Array(b);
    chunks.push(u);
    size += u.length;
  };
  const obj = (id: number, body: (number[] | Uint8Array)[]) => {
    offsets[id] = size;
    push(enc(`${id} 0 obj\n`));
    for (const b of body) push(b);
    push(enc("\nendobj\n"));
  };
  push(enc("%PDF-1.4\n"));
  push([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]);

  // 1 catalog, 2 pages, 3 Helvetica, 4 Helvetica-Bold, 5 info; then per page: page, contents, images, links.
  let next = 6;
  const pageIds: number[] = [];
  const plan = pages.map((p) => {
    const page = next++;
    const content = next++;
    const images = (p.images ?? []).map(() => next++);
    const links = (p.links ?? []).map(() => next++);
    pageIds.push(page);
    return { p, page, content, images, links };
  });

  obj(1, [enc("<< /Type /Catalog /Pages 2 0 R >>")]);
  obj(2, [enc(`<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`)]);
  obj(3, [enc("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>")]);
  obj(4, [enc("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>")]);
  obj(5, [enc("<< /Producer (Thrivima) /Title "), literal(winAnsi(info.title ?? "Report")), enc(" >>")]);

  for (const { p, page, content, images, links } of plan) {
    const xo = images.map((id, i) => `/Im${i} ${id} 0 R`).join(" ");
    const annots = links.length ? ` /Annots [${links.map((i) => `${i} 0 R`).join(" ")}]` : "";
    obj(page, [enc(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(A4.w)} ${num(A4.h)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >>${xo ? ` /XObject << ${xo} >>` : ""} >> /Contents ${content} 0 R${annots} >>`)]);
    const ops: number[] = [];
    for (const r of p.rects ?? []) ops.push(...enc(`q ${r.rgb.map(num).join(" ")} rg ${num(r.x)} ${num(r.y)} ${num(r.w)} ${num(r.h)} re f Q\n`));
    (p.images ?? []).forEach((im, i) => ops.push(...enc(`q ${num(im.dw)} 0 0 ${num(im.dh)} ${num(im.x)} ${num(im.y)} cm /Im${i} Do Q\n`)));
    for (const t of p.texts) {
      ops.push(...enc(`BT /${t.bold ? "F2" : "F1"} ${num(t.size)} Tf ${num(t.grey ?? 0)} g ${num(t.x)} ${num(t.y)} Td `), ...literal(winAnsi(t.text)), ...enc(" Tj ET\n"));
    }
    obj(content, [enc(`<< /Length ${ops.length} >>\nstream\n`), new Uint8Array(ops), enc("\nendstream")]);
    (p.images ?? []).forEach((im, i) => {
      obj(images[i], [enc(`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.jpeg.length} >>\nstream\n`), im.jpeg, enc("\nendstream")]);
    });
    (p.links ?? []).forEach((l, i) => {
      obj(links[i], [enc(`<< /Type /Annot /Subtype /Link /Rect [${[l.x, l.y, l.x + l.w, l.y + l.h].map(num).join(" ")}] /Border [0 0 0] /A << /S /URI /URI `), literal(winAnsi(l.url)), enc(" >> >>")]);
    });
  }

  const xref = size;
  const count = next;
  let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
  for (let i = 1; i < count; i++) table += `${String(offsets[i] ?? 0).padStart(10, "0")} 00000 n \n`;
  push(enc(table));
  push(enc(`trailer\n<< /Size ${count} /Root 1 0 R /Info 5 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  const out = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    out.set(c, at);
    at += c.length;
  }
  return out;
}

/** Width and height of a baseline JPEG or progressive JPEG, from its SOF marker. */
export function jpegSize(b: Uint8Array): { w: number; h: number } | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
    i += 2 + len;
  }
  return null;
}
