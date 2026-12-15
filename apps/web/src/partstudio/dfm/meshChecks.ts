/**
 * R7-I: the manufacturability checks a browser can run without the server's
 * kernel, on the mesh the viewport shows: build-volume fit and overhang for
 * the print processes. They follow the server's checks (gc-features
 * regen/dfm/checks.rs `fit` and `overhangs`) line for line, and read their
 * limits from the same rule packs, imported as text so the JSON in the repo
 * stays the one source of the numbers.
 */
import type { DfmCheckRow, DfmIssue } from "@graphicad/ai-core/src/dfm";
import fdmPack from "../../../../../crates/gc-features/src/regen/dfm/packs/fdm.json?raw";
import slaPack from "../../../../../crates/gc-features/src/regen/dfm/packs/sla.json?raw";
import slsPack from "../../../../../crates/gc-features/src/regen/dfm/packs/sls.json?raw";
import sourcesJson from "../../../../../crates/gc-features/src/regen/dfm/packs/sources.json?raw";

interface PackRule { value: number; unit: string; severity: "error" | "warning"; label: string; source: string; guideline: string }
interface Pack { id: string; version: number; label: string; rules: Record<string, PackRule> }
interface Source { publisher?: string; title?: string; url?: string; says?: string; typical?: boolean }

const PACKS: Record<string, Pack> = Object.fromEntries([fdmPack, slaPack, slsPack].map((t) => JSON.parse(t) as Pack).map((p) => [p.id, p]));
const SOURCES = JSON.parse(sourcesJson) as Record<string, Source>;

/** The processes the browser can check, and what it checks for each. */
export const MESH_PROCESSES = Object.keys(PACKS);
export const meshChecksOf = (process: string): { id: string; label: string }[] => {
  const r = PACKS[process]?.rules ?? {};
  return [...(r.build_x ? [{ id: `${process}.fit`, label: "Build volume" }] : []), ...(r.overhang_max_deg ? [{ id: `${process}.overhang`, label: "Overhangs" }] : [])];
};
/** Every rule of a pack, for saying which checks need the server. */
export const packRules = (process: string): string[] => Object.values(PACKS[process]?.rules ?? {}).map((r) => r.label);

export interface MeshBody {
  id: string;
  name?: string;
  positions: Float32Array;
  indices: Uint32Array;
  normals?: Float32Array;
  faces?: { ref: string; start: number; count: number }[];
}

/** An issue found on a mesh: no B-rep face refs when the mesh has none, so the triangles to tint ride along. */
export type MeshIssue = DfmIssue & { triangles?: number[]; body?: string };

type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: V, b: V) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len = (a: V) => Math.hypot(a[0], a[1], a[2]);
const fmt = (v: number) => String(Math.round(v * 1000) / 1000);

function sourceOf(rule: PackRule) {
  const s = SOURCES[rule.source] ?? {};
  return { id: rule.source, publisher: s.publisher, title: s.title, url: s.url, says: s.says, typical: !!s.typical };
}

/** A stable id per check, part and region, like the server's (not the same hash: these never reach a waiver). */
function idOf(...parts: string[]): string {
  let h = 2166136261;
  for (const ch of parts.join("|")) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return `mesh-${h.toString(16).padStart(8, "0")}`;
}

function bbox(b: MeshBody): { min: V; max: V } | null {
  const p = b.positions;
  if (p.length < 3) return null;
  const min: V = [Infinity, Infinity, Infinity], max: V = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < p.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (p[i + k] < min[k]) min[k] = p[i + k];
      if (p[i + k] > max[k]) max[k] = p[i + k];
    }
  }
  return { min, max };
}

function base(process: string, check: string, label: string, b: MeshBody, rule: string, r: PackRule): Omit<MeshIssue, "id" | "title" | "message" | "measured" | "severity"> {
  const pack = PACKS[process];
  return {
    check: `${process.split("_")[0]}.${check}`, check_label: label, process, part: b.id, part_name: b.name ?? b.id,
    limit: r.value, unit: r.unit, bound: "max", faces: [], edges: [], at: null, features: [], rule, rule_label: r.label,
    rule_pack: `${pack.id}@${pack.version}`, material: "any", guideline: r.guideline || pack.rules.build_x?.guideline || "", source: sourceOf(r), fix: null, waived: false, body: b.id,
  };
}

/** Build-volume fit: the bounding box against the printer's, turned when that is the only way it fits. */
export function fitIssues(b: MeshBody, process: string): MeshIssue[] {
  const pack = PACKS[process];
  const box = bbox(b);
  if (!pack?.rules.build_x || !box) return [];
  const s: V = sub(box.max, box.min);
  const keys = ["build_x", "build_y", "build_z"] as const;
  const v = keys.map((k) => pack.rules[k]?.value ?? Number.MAX_VALUE) as V;
  if ([0, 1, 2].every((i) => s[i] <= v[i] + 1e-6)) return [];
  const ss = [...s].sort((a, c) => a - c), vs = [...v].sort((a, c) => a - c);
  const turned = [0, 1, 2].every((i) => ss[i] <= vs[i] + 1e-6);
  let i = 0;
  for (let k = 1; k < 3; k++) if (s[k] - v[k] > s[i] - v[i]) i = k;
  const axis = "XYZ"[i];
  const rule = pack.rules[keys[i]];
  return [{
    ...base(process, "fit", "Build volume", b, keys[i], rule),
    guideline: pack.rules.build_x.guideline,
    id: idOf(process, "fit", b.id),
    severity: turned ? "warning" : rule.severity,
    title: turned ? `Fits only turned: ${axis} ${fmt(s[i])} > ${fmt(v[i])} mm` : `Too big: ${axis} ${fmt(s[i])} > ${fmt(v[i])} mm`,
    message: `The part is ${fmt(s[0])} × ${fmt(s[1])} × ${fmt(s[2])} mm; the build volume is ${fmt(v[0])} × ${fmt(v[1])} × ${fmt(v[2])} mm. ${turned ? "It fits when turned on its side." : "It does not fit in any orientation: split it or use a bigger printer."}`,
    measured: s[i],
    limit: v[i],
    fix: { kind: "advice", text: turned ? "Turn the part in the slicer so its longest side lies along the longest axis." : "Split the part, or set your printer's build volume." },
  }];
}

/**
 * Overhangs past the limit from vertical, build direction +Z, per B-rep face
 * when the mesh has faces (else the whole mesh is one region). Triangles on
 * the bed are held by the plate; regions under 0.5 mm² are ignored, as on
 * the server.
 */
export function overhangIssues(b: MeshBody, process: string, bd: V = [0, 0, 1]): MeshIssue[] {
  const pack = PACKS[process];
  const rule = pack?.rules.overhang_max_deg;
  if (!rule) return [];
  const lim = rule.value;
  const P = b.positions, I = b.indices, N = b.normals;
  const p = (i: number): V => [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
  let bed = Infinity;
  for (let i = 0; i < P.length / 3; i++) bed = Math.min(bed, dot(p(i), bd));
  const regions = b.faces?.length ? b.faces.map((f) => ({ ref: f.ref as string | null, start: f.start, count: f.count })) : [{ ref: null, start: 0, count: I.length }];
  const out: MeshIssue[] = [];
  for (const g of regions) {
    let bad = 0, worst = 0;
    const tris: number[] = [];
    for (let t = g.start; t + 2 < g.start + g.count; t += 3) {
      const ia = I[t], ib = I[t + 1], ic = I[t + 2];
      const a = p(ia), bb = p(ib), c = p(ic);
      let n = cross(sub(bb, a), sub(c, a));
      const area = len(n) / 2;
      if (N) {
        const avg: V = [0, 1, 2].map((k) => N[ia * 3 + k] + N[ib * 3 + k] + N[ic * 3 + k]) as V;
        if (dot(n, avg) < 0) n = [-n[0], -n[1], -n[2]];
      }
      const l = len(n);
      if (l < 1e-12) continue;
      n = [n[0] / l, n[1] / l, n[2] / l];
      if ((dot(a, bd) + dot(bb, bd) + dot(c, bd)) / 3 - bed < 0.01) continue;
      const down = -dot(n, bd);
      if (down <= 0) continue;
      const phi = (Math.asin(Math.min(1, Math.max(0, down))) * 180) / Math.PI;
      if (phi > lim + 1e-3) {
        bad += area;
        worst = Math.max(worst, phi);
        tris.push(t / 3);
      }
    }
    if (bad < 0.5) continue;
    const where = g.ref ?? (b.name ?? "the part");
    out.push({
      ...base(process, "overhang", "Overhangs", b, "overhang_max_deg", rule),
      id: idOf(process, "overhang", b.id, g.ref ?? ""),
      severity: rule.severity,
      title: `Overhang ${fmt(Math.round(worst))}° > ${fmt(lim)}°`,
      message: `${where} overhangs ${fmt(Math.round(worst))}° from vertical over ${bad.toFixed(1)} mm² (build direction +Z): it needs support.`,
      measured: Math.round(worst),
      faces: g.ref ? [g.ref] : [],
      triangles: g.ref ? undefined : tris,
      fix: { kind: "advice", text: "Turn the part, chamfer the overhang to 45°, or print with supports." },
    });
  }
  return out;
}

/** Every mesh check for the processes, with check rows like the server's report. */
export function runMeshChecks(bodies: readonly MeshBody[], processes: readonly string[]): { issues: MeshIssue[]; checks: DfmCheckRow[] } {
  const issues: MeshIssue[] = [];
  const checks: DfmCheckRow[] = [];
  for (const b of bodies) {
    for (const process of processes) {
      for (const c of meshChecksOf(process)) {
        const t0 = performance.now();
        const found = c.id.endsWith(".fit") ? fitIssues(b, process) : overhangIssues(b, process);
        issues.push(...found);
        checks.push({
          part: b.id, part_name: b.name ?? b.id, process, check: `${process}.${c.id.split(".")[1]}`, label: c.label, tier: "cheap",
          status: found.length ? "fail" : "pass", count: found.length, waived: 0, ms: performance.now() - t0, cached: false, note: "from the displayed mesh",
        });
      }
    }
  }
  return { issues, checks };
}
