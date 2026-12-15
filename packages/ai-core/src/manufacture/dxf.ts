/**
 * DXF (AutoCAD R12, millimetres) and SVG for nested sheets and single flat
 * parts, as a laser or waterjet shop reads them: the sheet's edge, then each
 * contour on a layer of its own kind so the cut order can be set per layer
 * (holes before outlines), bend lines apart, labels apart. Same writer
 * conventions as the kernel's flat-pattern DXF (gc-features sheet/export.rs):
 * $INSUNITS 4, LINE / ARC / CIRCLE / POLYLINE, colours by layer.
 */
import type { FlatPart, FlatLoop } from "./flat";
import { loopPolygon, moveSeg, rotatePt, type FlatSeg, type P2 } from "./geom";
import { placementShift, type Placement } from "./nest";

export const LAYERS = {
  SHEET: { color: 8, lt: "CONTINUOUS", about: "stock sheet edge (do not cut)" },
  CUT_INNER: { color: 1, lt: "CONTINUOUS", about: "holes and cut-outs: cut first" },
  CUT_OUTER: { color: 5, lt: "CONTINUOUS", about: "part outlines: cut last" },
  BEND_UP: { color: 3, lt: "DASHED", about: "bend lines, bend up (mark, do not cut)" },
  BEND_DOWN: { color: 4, lt: "DASHED", about: "bend lines, bend down (mark, do not cut)" },
  LABEL: { color: 7, lt: "CONTINUOUS", about: "part names (engrave or switch off)" },
} as const;
export type LayerName = keyof typeof LAYERS;

export type LayerMode = "kind" | "part";

const n = (v: number) => String(Math.round(v * 1e4) / 1e4);

/** A DXF layer name: upper case letters, digits and underscores. */
export const layerSafe = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24) || "PART";

interface Layer { name: string; color: number; lt: string }

class Dxf {
  private body: string[] = [];
  private layers = new Map<string, Layer>();
  private min: P2 = [Infinity, Infinity];
  private max: P2 = [-Infinity, -Infinity];

  layer(name: string, color: number, lt: string): string {
    if (!this.layers.has(name)) this.layers.set(name, { name, color, lt });
    return name;
  }
  private ext(p: P2) {
    this.min = [Math.min(this.min[0], p[0]), Math.min(this.min[1], p[1])];
    this.max = [Math.max(this.max[0], p[0]), Math.max(this.max[1], p[1])];
  }
  line(layer: string, a: P2, b: P2) {
    this.ext(a); this.ext(b);
    this.body.push(`0\nLINE\n8\n${layer}\n10\n${n(a[0])}\n20\n${n(a[1])}\n30\n0\n11\n${n(b[0])}\n21\n${n(b[1])}\n31\n0\n`);
  }
  seg(layer: string, s: FlatSeg) {
    if (s.type === "line") this.line(layer, s.a, s.b);
    else if (s.type === "circle") {
      this.ext([s.center[0] - s.radius, s.center[1] - s.radius]); this.ext([s.center[0] + s.radius, s.center[1] + s.radius]);
      this.body.push(`0\nCIRCLE\n8\n${layer}\n10\n${n(s.center[0])}\n20\n${n(s.center[1])}\n30\n0\n40\n${n(s.radius)}\n`);
    } else if (s.type === "arc") {
      this.ext([s.center[0] - s.radius, s.center[1] - s.radius]); this.ext([s.center[0] + s.radius, s.center[1] + s.radius]);
      const m = (v: number) => ((v % 360) + 360) % 360;
      this.body.push(`0\nARC\n8\n${layer}\n10\n${n(s.center[0])}\n20\n${n(s.center[1])}\n30\n0\n40\n${n(s.radius)}\n50\n${n(m(s.start_deg))}\n51\n${n(m(s.end_deg))}\n`);
    } else {
      const pts = s.points;
      if (pts.length < 2) return;
      // A polyline that ends where it began is closed: one entity per contour, as a CAM package imports it.
      const closed = pts.length > 2 && Math.hypot(pts[0][0] - pts[pts.length - 1][0], pts[0][1] - pts[pts.length - 1][1]) < 1e-6;
      const use = closed ? pts.slice(0, -1) : pts;
      this.body.push(`0\nPOLYLINE\n8\n${layer}\n66\n1\n70\n${closed ? 1 : 0}\n10\n0\n20\n0\n30\n0\n`);
      for (const p of use) {
        this.ext(p);
        this.body.push(`0\nVERTEX\n8\n${layer}\n10\n${n(p[0])}\n20\n${n(p[1])}\n30\n0\n`);
      }
      this.body.push(`0\nSEQEND\n8\n${layer}\n`);
    }
  }
  text(layer: string, at: P2, height: number, text: string, rotation = 0) {
    this.ext(at);
    this.body.push(`0\nTEXT\n8\n${layer}\n10\n${n(at[0])}\n20\n${n(at[1])}\n30\n0\n40\n${n(height)}\n1\n${text.replace(/[\r\n]+/g, " ")}\n50\n${n(rotation)}\n72\n1\n11\n${n(at[0])}\n21\n${n(at[1])}\n31\n0\n73\n2\n`);
  }
  toString(): string {
    const e = Number.isFinite(this.min[0]) ? { min: this.min, max: this.max } : { min: [0, 0], max: [0, 0] };
    let s = `0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$INSUNITS\n70\n4\n9\n$MEASUREMENT\n70\n1\n9\n$EXTMIN\n10\n${n(e.min[0])}\n20\n${n(e.min[1])}\n30\n0\n9\n$EXTMAX\n10\n${n(e.max[0])}\n20\n${n(e.max[1])}\n30\n0\n0\nENDSEC\n`;
    s += "0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLTYPE\n70\n2\n";
    s += "0\nLTYPE\n2\nCONTINUOUS\n70\n0\n3\nSolid line\n72\n65\n73\n0\n40\n0.0\n";
    s += "0\nLTYPE\n2\nDASHED\n70\n0\n3\n__ __ __\n72\n65\n73\n2\n40\n6.0\n49\n4.0\n49\n-2.0\n0\nENDTAB\n";
    s += `0\nTABLE\n2\nLAYER\n70\n${this.layers.size}\n`;
    for (const l of this.layers.values()) s += `0\nLAYER\n2\n${l.name}\n70\n0\n62\n${l.color}\n6\n${l.lt}\n`;
    s += "0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n";
    return `${s}${this.body.join("")}0\nENDSEC\n0\nEOF\n`;
  }
}

const base = (mode: LayerMode, part: string | null, name: LayerName): { layer: string; color: number; lt: string } => {
  const def = LAYERS[name];
  // Per-part layers keep the kind in the name (P01_CUT_INNER), so a CAM package can still sort by it.
  const layer = mode === "part" && part && (name === "CUT_INNER" || name === "CUT_OUTER" || name === "LABEL") ? `${layerSafe(part)}_${name}` : name;
  return { layer, color: def.color, lt: def.lt };
};

function loopsOf(p: FlatPart, move: (s: FlatSeg) => FlatSeg, d: Dxf, mode: LayerMode, tag: string | null) {
  // Holes are written before outlines: the order a laser should cut them in.
  const ordered: FlatLoop[] = [...p.loops.filter((l) => !l.outer), ...p.loops.filter((l) => l.outer)];
  for (const l of ordered) {
    const b = base(mode, tag, l.outer ? "CUT_OUTER" : "CUT_INNER");
    const layer = d.layer(b.layer, b.color, b.lt);
    for (const e of l.edges) d.seg(layer, move(e));
  }
}

/** Text height that reads on the part: a tenth of its short side, between 3 and 12 mm. */
const labelHeight = (p: FlatPart) => Math.max(3, Math.min(12, Math.min(p.size[0], p.size[1]) / 10));

/** One flat part for hand cutting or a CAM import: its own coordinates (corner at the origin), bends marked. */
export function partDxf(p: FlatPart, mode: LayerMode = "kind"): string {
  const d = new Dxf();
  loopsOf(p, (s) => s, d, mode, p.name);
  for (const b of p.bends) {
    const k = base(mode, null, b.direction === "up" ? "BEND_UP" : "BEND_DOWN");
    d.line(d.layer(k.layer, k.color, k.lt), b.line[0], b.line[1]);
  }
  const lb = base(mode, p.name, "LABEL");
  d.text(d.layer(lb.layer, lb.color, lb.lt), [p.size[0] / 2, p.size[1] / 2], labelHeight(p), `${p.name} ${p.thickness} mm`);
  return d.toString();
}

/** A nested sheet: the stock's edge and every placed part, rotated and moved to where the nest put it. */
export function sheetDxf(sheet: { width: number; height: number; placements: Placement[]; label: string }, parts: Map<string, FlatPart>, mode: LayerMode = "kind"): string {
  const d = new Dxf();
  const sh = base(mode, null, "SHEET");
  const sl = d.layer(sh.layer, sh.color, sh.lt);
  const c: P2[] = [[0, 0], [sheet.width, 0], [sheet.width, sheet.height], [0, sheet.height]];
  c.forEach((p, i) => d.line(sl, p, c[(i + 1) % 4]));
  for (const pl of sheet.placements) {
    const p = parts.get(pl.id);
    if (!p) continue;
    const outer = p.loops.find((l) => l.outer) ?? p.loops[0];
    const [dx, dy] = placementShift(loopPolygon(outer.edges, 0.05), pl);
    const tag = `${p.name}_${pl.copy}`;
    loopsOf(p, (s) => moveSeg(s, pl.rotation, dx, dy), d, mode, tag);
    // Bend marks are not cut: they go on their own layers, and only when the part has bends.
    for (const b of p.bends) {
      const k = base(mode, null, b.direction === "up" ? "BEND_UP" : "BEND_DOWN");
      const [a, e] = b.line.map((q) => { const r = rotatePt(q, pl.rotation); return [r[0] + dx, r[1] + dy] as P2; });
      d.line(d.layer(k.layer, k.color, k.lt), a, e);
    }
    const lb = base(mode, tag, "LABEL");
    d.text(d.layer(lb.layer, lb.color, lb.lt), [pl.x + pl.w / 2, pl.y + pl.h / 2], labelHeight(p), pl.copy > 1 ? `${p.name} #${pl.copy}` : p.name);
  }
  return d.toString();
}

// ------------------------------------------------------------------ SVG (the picture of a nest)

const COLORS = ["#4f8cff", "#f59e0b", "#10b981", "#ef4444", "#a855f7", "#14b8a6", "#eab308", "#ec4899"];
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The nested sheet as SVG (millimetres; y flipped so the machine's origin is at the lower left). Parts coloured by part. */
export function sheetSvg(sheet: { width: number; height: number; placements: Placement[]; label: string }, parts: Map<string, FlatPart>, maxPx = 720): string {
  const k = maxPx / Math.max(sheet.width, sheet.height);
  const H = sheet.height;
  const ids = [...new Set(sheet.placements.map((p) => p.id))];
  let body = "";
  for (const pl of sheet.placements) {
    const p = parts.get(pl.id);
    if (!p) continue;
    const outer = p.loops.find((l) => l.outer) ?? p.loops[0];
    const [dx, dy] = placementShift(loopPolygon(outer.edges, 0.05), pl);
    const color = COLORS[ids.indexOf(pl.id) % COLORS.length];
    const d = p.loops
      .map((l) => `M${loopPolygon(l.edges.map((s) => moveSeg(s, pl.rotation, dx, dy)), 0.1).map((q) => `${n(q[0])} ${n(H - q[1])}`).join("L")}z`)
      .join("");
    const label = pl.copy > 1 ? `${p.name} #${pl.copy}` : p.name;
    body += `<path d="${d}" fill="${color}" fill-opacity="0.35" fill-rule="evenodd" stroke="${color}" stroke-width="${n(1.2 / k)}"><title>${esc(label)}</title></path>`;
    body += `<text x="${n(pl.x + pl.w / 2)}" y="${n(H - (pl.y + pl.h / 2))}" font-size="${n(Math.max(6, Math.min(pl.w, pl.h) / 6))}" text-anchor="middle" fill="#222" font-family="sans-serif">${esc(label)}</text>`;
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(sheet.width)} ${n(H)}" width="${Math.round(sheet.width * k)}" height="${Math.round(H * k)}" data-sheet="${esc(sheet.label)}"><rect x="0" y="0" width="${n(sheet.width)}" height="${n(H)}" fill="#fff" stroke="#666" stroke-width="${n(1.5 / k)}"/>${body}</svg>`;
}
