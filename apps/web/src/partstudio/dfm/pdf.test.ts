import { describe, expect, it } from "vitest";
import { jpegSize, textWidth, winAnsi, wrap, writePdf } from "./pdf";
import { reportPdf } from "./report";
import { groupIssues } from "./rows";

const text = (b: Uint8Array) => new TextDecoder("latin1").decode(b);
// A 1 × 1 baseline JPEG (SOF0 says 1 × 1).
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x0b, 0x08, 0x00, 0x01, 0x00, 0x01, 0x01, 0x01, 0x11, 0x00, 0xff, 0xd9]);

describe("pdf", () => {
  it("encodes the report's symbols in WinAnsi", () => {
    expect(winAnsi("0.5° × 2 mm² — Ø3")).toEqual([0x30, 0x2e, 0x35, 0xb0, 0x20, 0xd7, 0x20, 0x32, 0x20, 0x6d, 0x6d, 0xb2, 0x20, 0x97, 0x20, 0xd8, 0x33]);
    expect(winAnsi("≥")).toEqual([0x3e, 0x3d]);
    expect(winAnsi("漢")).toEqual([0x3f]);
  });

  it("measures and wraps Helvetica text", () => {
    expect(textWidth("ii", 10)).toBeCloseTo(4.44, 2);
    const lines = wrap("a fairly long sentence that has to wrap onto several lines", 10, 80);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(textWidth(l, 10)).toBeLessThanOrEqual(80);
  });

  it("writes a valid file: header, objects, an xref whose offsets point at them, and a trailer", () => {
    const pdf = writePdf([{ texts: [{ x: 50, y: 700, size: 12, text: "Draft 0° (min) \\ ok" }], images: [{ jpeg: JPEG, w: 1, h: 1, x: 50, y: 500, dw: 100, dh: 100 }], links: [{ x: 50, y: 480, w: 100, h: 10, url: "https://example.com/a" }] }], { title: "T" });
    const s = text(pdf);
    expect(s.startsWith("%PDF-1.4\n")).toBe(true);
    expect(s.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(s).toContain("/Filter /DCTDecode");
    expect(s).toContain("(Draft 0\xb0 \\(min\\) \\\\ ok) Tj");
    expect(s).toContain("/URI (https://example.com/a)");
    const xref = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(xref, xref + 4)).toBe("xref");
    const entries = s.slice(xref).split("\n").slice(3).filter((l) => / 00000 n $/.test(l)).map((l) => Number(l.slice(0, 10)));
    entries.forEach((off, i) => expect(s.slice(off, off + `${i + 1} 0 obj`.length)).toBe(`${i + 1} 0 obj`));
  });

  it("reads a JPEG's size", () => {
    expect(jpegSize(JPEG)).toEqual({ w: 1, h: 1 });
    expect(jpegSize(new Uint8Array([1, 2, 3]))).toBeNull();
  });

  it("lays out a report with a page per few issues", () => {
    const rows = groupIssues(Array.from({ length: 6 }, (_, k) => ({
      id: `d${k}`, check: `c${k}`, check_label: "Draft", process: "injection_molding", part: "p", part_name: "Housing", severity: "error" as const, title: `Issue ${k}`,
      message: "A long message ".repeat(20), measured: 0, limit: 0.5, unit: "deg", bound: "min" as const, faces: [], edges: [], at: null, features: [], rule: `r${k}`, rule_label: "", rule_pack: "",
      material: "", guideline: "Draft at least 0.5°", source: { id: "s", publisher: "Protolabs", title: "Guide", url: "https://protolabs.com" }, fix: null, waived: false,
    })));
    const pdf = text(reportPdf({ title: "Manufacturability report", document: "Doc", studio: "Studio", date: "today", summary: "6 errors", gate: "warn", parts: [{ name: "Housing", process: "Injection moulding" }], rows: rows.map((row) => ({ row, measured: "0°", message: row.issues[0].message, where: [], shot: { jpeg: JPEG, w: 960, h: 600 } })), passed: ["Wall"] }));
    const pages = Number(/\/Count (\d+)/.exec(pdf)![1]);
    expect(pages).toBeGreaterThan(1);
    expect(pdf).toContain(`page ${pages} of ${pages}`);
  });
});
