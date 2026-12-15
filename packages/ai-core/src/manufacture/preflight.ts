/**
 * Preflight of flat parts for a cutting service, the checks laser, waterjet
 * and plasma shops run on an uploaded DXF before they accept it: every
 * contour closed, holes no smaller than the process can pierce cleanly for
 * the thickness, webs between cut-outs and edges at least as wide as the
 * material, and parts small enough to tip through the slats flagged for tabs.
 * Rules after published shop guidelines (e.g. SendCutSend's design guides);
 * thresholds are listed in the result.
 */
import { flatParts, type CutListOptions, type FlatPart, type ManufactureDoc } from "./flat";
import { asCircle, bboxOf, edgesClose, loopPolygon, type P2 } from "./geom";
import { familyOf, type Family } from "./quote";

export type CutProcess = "laser" | "waterjet" | "plasma";

export interface PreflightFinding {
  severity: "error" | "warning";
  code: "open_contour" | "hole_too_small" | "web_too_thin" | "too_small" | "too_big" | "not_cuttable";
  message: string;
  /** Flat coordinates, mm, where it is. */
  at?: P2;
}

export interface PreflightPart {
  key: string;
  part: string;
  material: string;
  thickness: number;
  findings: PreflightFinding[];
}

export interface PreflightResult {
  process: CutProcess;
  parts: PreflightPart[];
  totals: { parts: number; ready: number; errors: number; warnings: number };
  rules: Record<string, string>;
  skipped: { name: string; reason: string }[];
}

/** Smallest hole a process cuts cleanly in this material and thickness, mm (diameter). */
export function minHole(process: CutProcess, family: Family, t: number): number {
  if (process === "waterjet") return Math.max(1.8, 0.3 * t);
  if (process === "plasma") return Math.max(3.2, 1.5 * t);
  // Fibre laser: half the thickness in mild steel and aluminium, the full thickness in stainless and thicker copper alloys.
  const k = family === "stainless" || family === "copper" || family === "titanium" ? 1 : 0.5;
  return Math.max(0.5, k * t);
}

/** Narrowest web (between cut-outs, or a cut-out and the edge) that holds its shape, mm. */
export const minWeb = (process: CutProcess, t: number): number => Math.max(process === "plasma" ? 2 * t : t, process === "waterjet" ? 1.5 : 0.8);

/** Smallest part outline (bounding box, either side) that does not tip through a cutting bed's slats, mm. */
export const MIN_PART = 12;

const NOT_CUT: Partial<Record<CutProcess, Family[]>> = { plasma: ["plastic", "nylon", "wood"] };

function openGap(l: FlatPart["loops"][number]): number {
  // A loop of segments is closed when each segment starts where the last ended.
  const ends = (s: (typeof l.edges)[number]): [P2, P2] | null => {
    const any = s as unknown as { type: string; a?: P2; b?: P2; points?: P2[] };
    if (any.type === "line" && any.a && any.b) return [any.a, any.b];
    if (any.type === "polyline" && any.points?.length) return [any.points[0], any.points[any.points.length - 1]];
    return null;
  };
  const segs = l.edges.map(ends);
  if (segs.some((s) => s == null) || segs.length < 2) return 0;
  let worst = 0;
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i]![1];
    const b = segs[(i + 1) % segs.length]![0];
    worst = Math.max(worst, Math.hypot(a[0] - b[0], a[1] - b[1]));
  }
  return worst;
}

/** Pure: findings per flat part for one process. */
export function preflight(parts: readonly FlatPart[], process: CutProcess, sheet?: [number, number]): Omit<PreflightResult, "skipped"> {
  const out: PreflightPart[] = [];
  for (const p of parts) {
    const fam = familyOf(p.material ?? "steel");
    const t = p.thickness;
    const findings: PreflightFinding[] = [];
    if (NOT_CUT[process]?.includes(fam)) findings.push({ severity: "error", code: "not_cuttable", message: `${process} does not cut ${fam}: use a laser or waterjet.` });
    const polys = p.loops.map((l) => ({ outer: l.outer, poly: loopPolygon(l.edges, 0.05) as P2[], loop: l }));
    for (const x of polys) {
      const gap = openGap(x.loop);
      if (gap > 0.05) findings.push({ severity: "error", code: "open_contour", message: `A ${x.outer ? "outline" : "cut-out"} does not close (gap ${gap.toFixed(2)} mm): the machine cannot follow it.`, at: x.poly[0] });
    }
    const min = minHole(process, fam, t);
    for (const x of polys.filter((q) => !q.outer)) {
      const e0 = x.loop.edges[0] as unknown as { type: string; center?: P2; radius?: number };
      const c = x.loop.edges.length === 1 && e0.type === "circle" && e0.center && e0.radius ? { center: e0.center, radius: e0.radius } : asCircle(x.poly);
      const b = bboxOf(x.poly);
      const size = c ? 2 * c.radius : Math.min(b.max[0] - b.min[0], b.max[1] - b.min[1]);
      if (size < min - 1e-6) {
        findings.push({ severity: "error", code: "hole_too_small", message: `${c ? `⌀${size.toFixed(2)} hole` : `${size.toFixed(2)} mm wide cut-out`} is under the ${min.toFixed(2)} mm the ${process} cuts cleanly in ${t} mm ${fam}: drill it afterwards, or enlarge it.`, at: c ? c.center : b.min });
      }
    }
    const web = minWeb(process, t);
    // Each cut-out against the outline and against the other cut-outs: a web narrower than this warps or burns away.
    const holes = polys.filter((q) => !q.outer);
    const outer = polys.find((q) => q.outer);
    let thin = 0;
    for (let i = 0; i < holes.length && thin < 5; i++) {
      if (outer && edgesClose(holes[i].poly, outer.poly, web)) {
        thin++;
        findings.push({ severity: "warning", code: "web_too_thin", message: `A cut-out comes within ${web} mm of the edge: the web may warp or burn through.`, at: holes[i].poly[0] });
        continue;
      }
      for (let j = i + 1; j < holes.length && thin < 5; j++) {
        const a = bboxOf(holes[i].poly), b = bboxOf(holes[j].poly);
        if (a.max[0] + web < b.min[0] || b.max[0] + web < a.min[0] || a.max[1] + web < b.min[1] || b.max[1] + web < a.min[1]) continue;
        if (edgesClose(holes[i].poly, holes[j].poly, web)) {
          thin++;
          findings.push({ severity: "warning", code: "web_too_thin", message: `Two cut-outs are closer than ${web} mm: the web between them may warp or burn through.`, at: holes[i].poly[0] });
        }
      }
    }
    if (Math.min(p.size[0], p.size[1]) < MIN_PART) findings.push({ severity: "warning", code: "too_small", message: `${p.size[0].toFixed(1)} × ${p.size[1].toFixed(1)} mm may tip through the slats: ask for micro-joints (tabs) or cut it in a skeleton.` });
    if (sheet && !((p.size[0] <= sheet[0] && p.size[1] <= sheet[1]) || (p.size[1] <= sheet[0] && p.size[0] <= sheet[1]))) {
      findings.push({ severity: "error", code: "too_big", message: `${p.size[0].toFixed(0)} × ${p.size[1].toFixed(0)} mm does not fit a ${sheet[0]} × ${sheet[1]} mm sheet.` });
    }
    out.push({ key: p.key, part: p.name, material: p.material ?? "unspecified", thickness: t, findings });
  }
  const count = (s: string) => out.reduce((n, p) => n + p.findings.filter((f) => f.severity === s).length, 0);
  return {
    process,
    parts: out,
    totals: { parts: out.length, ready: out.filter((p) => !p.findings.some((f) => f.severity === "error")).length, errors: count("error"), warnings: count("warning") },
    rules: {
      min_hole: process === "laser" ? "≥ 0.5 × thickness (≥ 1 × in stainless, copper alloys, titanium), at least 0.5 mm" : process === "waterjet" ? "≥ 1.8 mm and ≥ 0.3 × thickness" : "≥ 1.5 × thickness, at least 3.2 mm",
      min_web: process === "plasma" ? "≥ 2 × thickness" : `≥ thickness, at least ${process === "waterjet" ? 1.5 : 0.8} mm`,
      min_part: `${MIN_PART} mm across, else tabs`,
    },
  };
}

export function preflightDoc(doc: ManufactureDoc, process: CutProcess, o: CutListOptions & { sheet?: [number, number] } = {}): PreflightResult {
  const { parts, skipped } = flatParts(doc, o);
  return { ...preflight(parts, process, o.sheet), skipped: skipped.map((s) => ({ name: s.name, reason: s.reason })) };
}
