/**
 * R7-I: the manufacturability report as PDF pages: a summary page (parts,
 * processes, counts, the release gate), then each issue row with its picture
 * from the viewport, what was measured against which limit, the guideline
 * and its source, and any waiver. Pure layout over pdf.ts.
 */
import { A4, type PdfPage, type PdfText, wrap, writePdf } from "./pdf";
import type { IssueRow } from "./rows";

export interface ReportShot { jpeg: Uint8Array; w: number; h: number }
export interface ReportInput {
  title: string;
  document: string;
  studio: string;
  date: string;
  summary: string;
  gate: string;
  parts: { name: string; process: string }[];
  rows: { row: IssueRow; measured: string; message: string; where: string[]; shot: ReportShot | null }[];
  passed: string[];
  note?: string;
}

const M = 48;
const W = A4.w - 2 * M;

export function reportPdf(r: ReportInput): Uint8Array {
  const pages: PdfPage[] = [];
  let page: PdfPage = { texts: [], images: [], rects: [], links: [] };
  let y = A4.h - M;
  const newPage = () => {
    pages.push(page);
    page = { texts: [], images: [], rects: [], links: [] };
    y = A4.h - M;
  };
  const need = (h: number) => {
    if (y - h < M) newPage();
  };
  const text = (s: string, size = 10, o: Partial<PdfText> & { indent?: number; gap?: number } = {}) => {
    const lines = wrap(s, size, W - (o.indent ?? 0), o.bold);
    for (const line of lines) {
      need(size * 1.35);
      y -= size * 1.35;
      page.texts.push({ x: M + (o.indent ?? 0), y, size, text: line, bold: o.bold, grey: o.grey });
    }
    y -= o.gap ?? 0;
  };
  const footer = (p: PdfPage, i: number, n: number) => p.texts.push({ x: M, y: M / 2, size: 8, grey: 0.45, text: `${r.document} · ${r.studio} · Manufacturability report · page ${i + 1} of ${n}` });

  text(r.title, 18, { bold: true, gap: 4 });
  text(`${r.document} · ${r.studio} · ${r.date}`, 10, { grey: 0.35, gap: 12 });
  text(r.summary, 12, { bold: true, gap: 4 });
  text(`Release gate: ${r.gate}`, 10, { gap: 10 });
  if (r.note) text(r.note, 9, { grey: 0.35, gap: 10 });
  text("Parts", 11, { bold: true, gap: 2 });
  for (const p of r.parts) text(`${p.name}: ${p.process}`, 10, { indent: 12 });
  y -= 10;
  if (r.passed.length) {
    text("Passed", 11, { bold: true, gap: 2 });
    text(r.passed.join(" · "), 9, { indent: 12, grey: 0.3, gap: 10 });
  }

  r.rows.forEach(({ row, measured, message, where, shot }, i) => {
    const imgH = shot ? Math.min(220, (W * shot.h) / shot.w) : 0;
    need(70 + imgH);
    y -= 8;
    const tone: [number, number, number] = row.waived ? [0.6, 0.6, 0.6] : row.severity === "error" ? [0.8, 0.1, 0.1] : [0.85, 0.5, 0.05];
    page.rects!.push({ x: M, y: y - 16, w: 3, h: 16, rgb: tone });
    text(`${i + 1}. ${row.waived ? "Waived" : row.severity === "error" ? "Error" : "Warning"}: ${row.title}`, 12, { bold: true, indent: 8 });
    text(`${row.part_name} · ${row.check_label}${measured ? ` · ${measured}` : ""}`, 10, { indent: 8, grey: 0.3, gap: 2 });
    if (shot) {
      y -= imgH + 4;
      const dw = (imgH * shot.w) / shot.h;
      page.images!.push({ jpeg: shot.jpeg, w: shot.w, h: shot.h, x: M + 8, y, dw, dh: imgH });
    }
    text(message, 9, { indent: 8 });
    if (where.length) text(`Where: ${where.join("; ")}`, 9, { indent: 8, grey: 0.3 });
    text(`Guideline: ${row.guideline}`, 9, { indent: 8 });
    const src = [row.source.publisher, row.source.title].filter(Boolean).join(", ") + (row.source.typical ? " (typical value, not from a published table)" : "");
    if (src) {
      text(`Source: ${src}`, 9, { indent: 8, grey: 0.3 });
      if (row.source.url) {
        text(row.source.url, 8, { indent: 8, grey: 0.2 });
        page.links!.push({ x: M + 8, y: y - 2, w: W - 8, h: 11, url: row.source.url });
      }
    }
    if (row.waived && row.reasons.length) text(`Accepted: ${row.reasons.join("; ")}`, 9, { indent: 8, grey: 0.3 });
    y -= 6;
  });
  if (!r.rows.length) text("No open issues.", 11, { gap: 6 });
  pages.push(page);
  pages.forEach((p, i) => footer(p, i, pages.length));
  return writePdf(pages, { title: `${r.document}: manufacturability report` });
}
