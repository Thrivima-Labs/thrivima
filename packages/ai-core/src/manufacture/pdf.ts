/**
 * A minimal PDF writer for the instruction pages: A4 pages of Helvetica text
 * (WinAnsi, so ×, °, – and the like print), filled rectangles, lines and RGB
 * pictures. A picture is deflated by `deflate` when the caller has one
 * (zlib in Node, fflate in the browser) and run-length coded otherwise, both
 * of which every PDF reader decodes. Pure and deterministic.
 */

export const A4 = { w: 595.28, h: 841.89 } as const;

export interface PdfText { x: number; y: number; size: number; text: string; bold?: boolean; /** 0 black … 1 white. */ grey?: number; rgb?: [number, number, number] }
export interface PdfImage { rgb: Uint8Array; w: number; h: number; x: number; y: number; dw: number; dh: number }
export interface PdfRect { x: number; y: number; w: number; h: number; fill?: [number, number, number]; stroke?: [number, number, number]; line?: number }
export interface PdfPage { texts: PdfText[]; images: PdfImage[]; rects: PdfRect[] }
export const newPage = (): PdfPage => ({ texts: [], images: [], rects: [] });

const WIN_ANSI: Record<string, number> = { "€": 0x80, "‚": 0x82, "„": 0x84, "…": 0x85, "‘": 0x91, "’": 0x92, "“": 0x93, "”": 0x94, "•": 0x95, "–": 0x96, "—": 0x97, "™": 0x99, "−": 0x2d };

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
    else if (ch === "→") out.push(...winAnsi("->"));
    else if (ch === "\t") out.push(0x20);
    else out.push(0x3f);
  }
  return out;
}

// Helvetica advance widths (per 1000 em) for ASCII 32..126; other bytes use 556.
const HELV = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];

export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (const b of winAnsi(s)) w += b >= 32 && b <= 126 ? HELV[b - 32] : 556;
  return (w / 1000) * size * (bold ? 1.06 : 1);
}

/** Lines of at most `width` points, broken at spaces. */
export function wrap(s: string, size: number, width: number, bold = false): string[] {
  const out: string[] = [];
  for (const para of s.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${word}` : word;
      if (textWidth(next, size, bold) <= width || !line) line = next;
      else {
        out.push(line);
        line = word;
      }
    }
    out.push(line);
  }
  return out;
}

/** The text cut to `width` points with an ellipsis. */
export function clip(s: string, size: number, width: number, bold = false): string {
  if (textWidth(s, size, bold) <= width) return s;
  let t = s;
  while (t.length > 1 && textWidth(`${t}…`, size, bold) > width) t = t.slice(0, -1);
  return `${t}…`;
}

const num = (v: number) => (Math.round(v * 100) / 100).toString();
const bytes = (s: string) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);

function runLength(data: Uint8Array): Uint8Array {
  const out: number[] = [];
  let i = 0;
  while (i < data.length) {
    let run = 1;
    while (i + run < data.length && run < 128 && data[i + run] === data[i]) run++;
    if (run >= 2) {
      out.push(257 - run, data[i]);
      i += run;
    } else {
      let lit = 1;
      while (i + lit < data.length && lit < 128 && !(i + lit + 1 < data.length && data[i + lit] === data[i + lit + 1])) lit++;
      out.push(lit - 1);
      for (let k = 0; k < lit; k++) out.push(data[i + k]);
      i += lit;
    }
  }
  out.push(128);
  return Uint8Array.from(out);
}

export interface PdfInfo { title?: string; author?: string; subject?: string; created?: Date }

/** The document: one content stream per page, Helvetica and Helvetica-Bold, pictures as XObjects. */
export function writePdf(pages: PdfPage[], info: PdfInfo = {}, deflate?: (b: Uint8Array) => Uint8Array): Uint8Array {
  const chunks: Uint8Array[] = [];
  const offsets: number[] = [];
  let length = 0;
  const push = (b: Uint8Array) => (chunks.push(b), (length += b.length));
  const objs: { id: number; body: () => (string | Uint8Array)[] }[] = [];
  let next = 1;
  const alloc = () => next++;
  const catalog = alloc(), tree = alloc(), fRegular = alloc(), fBold = alloc(), infoId = alloc();
  const pageIds: number[] = [];
  const contentOf = (p: PdfPage, imageNames: string[]) => {
    const s: string[] = [];
    for (const r of p.rects) {
      if (r.fill) s.push(`${r.fill.map((c) => num(c / 255)).join(" ")} rg ${num(r.x)} ${num(r.y)} ${num(r.w)} ${num(r.h)} re f`);
      if (r.stroke) s.push(`${r.stroke.map((c) => num(c / 255)).join(" ")} RG ${num(r.line ?? 0.6)} w ${num(r.x)} ${num(r.y)} ${num(r.w)} ${num(r.h)} re S`);
    }
    p.images.forEach((im, i) => s.push(`q ${num(im.dw)} 0 0 ${num(im.dh)} ${num(im.x)} ${num(im.y)} cm /${imageNames[i]} Do Q`));
    for (const t of p.texts) {
      const col = t.rgb ? `${t.rgb.map((c) => num(c / 255)).join(" ")} rg` : `${num(t.grey ?? 0)} g`;
      const hex = winAnsi(t.text).map((b) => b.toString(16).padStart(2, "0")).join("");
      s.push(`BT ${col} /${t.bold ? "F2" : "F1"} ${num(t.size)} Tf ${num(t.x)} ${num(t.y)} Td <${hex}> Tj ET`);
    }
    return s.join("\n");
  };
  for (const p of pages) {
    const pageId = alloc(), contentId = alloc();
    pageIds.push(pageId);
    const imageIds = p.images.map(() => alloc());
    const names = p.images.map((_, i) => `Im${i + 1}`);
    objs.push({
      id: pageId,
      body: () => [`<< /Type /Page /Parent ${tree} 0 R /MediaBox [0 0 ${num(A4.w)} ${num(A4.h)}] /Resources << /Font << /F1 ${fRegular} 0 R /F2 ${fBold} 0 R >>${p.images.length ? ` /XObject << ${names.map((n, i) => `/${n} ${imageIds[i]} 0 R`).join(" ")} >>` : ""} >> /Contents ${contentId} 0 R >>`],
    });
    objs.push({ id: contentId, body: () => { const c = bytes(contentOf(p, names)); return [`<< /Length ${c.length} >>\nstream\n`, c, "\nendstream"]; } });
    p.images.forEach((im, i) => objs.push({
      id: imageIds[i],
      body: () => {
        const data = deflate ? deflate(im.rgb) : runLength(im.rgb);
        return [`<< /Type /XObject /Subtype /Image /Width ${im.w} /Height ${im.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${deflate ? "FlateDecode" : "RunLengthDecode"} /Length ${data.length} >>\nstream\n`, data, "\nendstream"];
      },
    }));
  }
  const date = (info.created ?? new Date(0)).toISOString().replace(/[-:]|\.\d+/g, "").replace("T", "").slice(0, 14);
  const esc = (s: string) => `(${s.replace(/[\\()]/g, "\\$&").replace(/[^\x20-\x7e]/g, "?")})`;
  objs.push({ id: catalog, body: () => [`<< /Type /Catalog /Pages ${tree} 0 R >>`] });
  objs.push({ id: tree, body: () => [`<< /Type /Pages /Kids [${pageIds.map((i) => `${i} 0 R`).join(" ")}] /Count ${pageIds.length} >>`] });
  objs.push({ id: fRegular, body: () => ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"] });
  objs.push({ id: fBold, body: () => ["<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"] });
  objs.push({ id: infoId, body: () => [`<< /Producer (Thrivima) ${info.title ? `/Title ${esc(info.title)}` : ""} ${info.author ? `/Author ${esc(info.author)}` : ""} ${info.subject ? `/Subject ${esc(info.subject)}` : ""} /CreationDate (D:${date}Z) >>`] });
  objs.sort((a, b) => a.id - b.id);
  push(bytes("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n"));
  for (const o of objs) {
    offsets[o.id] = length;
    push(bytes(`${o.id} 0 obj\n`));
    for (const part of o.body()) push(typeof part === "string" ? bytes(part) : part);
    push(bytes("\nendobj\n"));
  }
  const xref = length;
  push(bytes(`xref\n0 ${next}\n0000000000 65535 f \n${objs.map((o) => `${String(offsets[o.id]).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${next} /Root ${catalog} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xref}\n%%EOF\n`));
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) (out.set(c, at), (at += c.length));
  return out;
}

/** How many pages a PDF made here has. */
export function pageCount(pdf: Uint8Array): number {
  const text = Array.from(pdf, (b) => String.fromCharCode(b)).join("");
  return (text.match(/\/Type \/Page(?!s)/g) ?? []).length;
}
