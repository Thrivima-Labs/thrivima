/**
 * Sketch geometry in words for reviews and merges (usability critic, critical:
 * a conflict read "Edited geometry" three times). A sketch is one JSON
 * parameter (`geometry`), so gc-server reports a whole sketch as one change.
 * This finds what differs inside it: the dimensions, with their values and
 * units ("Width: 50 mm → 60 mm"), else the entities ("2 lines added").
 * Pure, so vitest covers it. Reads gc-sketch's JSON loosely: an unknown
 * shape yields nothing, and callers fall back to their own words.
 */
import { plural } from "../ui/format";

interface SketchPoint { id: string; x: number; y: number }
interface SketchEntity { id: string; type: string }
type SketchConstraint = Record<string, unknown> & { type: string };
interface SketchJson { points: SketchPoint[]; entities: SketchEntity[]; constraints: SketchConstraint[] }

/** A dimension of one version: what it measures, its value and the expression it came from. */
export interface Dimension {
  /** Stable across versions of one sketch: the constraint type and the ids it measures. */
  key: string;
  /** "Width", "Height", "Length", "Horizontal distance", "Radius", "Angle"… */
  name: string;
  value: number;
  /** A dimension driven by a variable keeps its expression ("plate_w"). */
  expr?: string;
  angle: boolean;
}

/** The sketch in a ParamValue (`{t: "json", v}`) or bare; null for anything else. */
export function asSketch(v: unknown): SketchJson | null {
  const raw = v && typeof v === "object" && (v as { t?: unknown }).t === "json" ? (v as { v: unknown }).v : v;
  if (!raw || typeof raw !== "object") return null;
  const s = raw as Partial<SketchJson>;
  if (!Array.isArray(s.points) || !Array.isArray(s.entities) || !Array.isArray(s.constraints)) return null;
  return s as SketchJson;
}

const NAMES: Record<string, string> = {
  length: "Length",
  distance: "Distance",
  h_distance: "Horizontal distance",
  v_distance: "Vertical distance",
  radius: "Radius",
  diameter: "Diameter",
  angle: "Angle",
};

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const id = (v: unknown): string => (typeof v === "string" ? v : "");

/** The dimensions of a sketch, keyed so that one dimension keeps its key from version to version. */
export function dimensionsOf(sketch: SketchJson): Dimension[] {
  const straight = (line: string, kind: "horizontal" | "vertical") => sketch.constraints.some((c) => c.type === kind && c.line === line);
  const out: Dimension[] = [];
  const seen = new Map<string, number>();
  for (const c of sketch.constraints) {
    const base = NAMES[c.type];
    if (!base) continue;
    let value: number | null;
    let refs: string[];
    switch (c.type) {
      case "radius":
        value = num(c.r);
        refs = [id(c.circle)];
        break;
      case "diameter":
        value = num(c.d);
        refs = [id(c.circle)];
        break;
      case "angle":
        value = num(c.deg);
        refs = [id(c.a), id(c.b)];
        break;
      case "length":
        value = num(c.d);
        refs = [id(c.line)];
        break;
      default:
        value = num(c.d);
        refs = [id(c.a), id(c.b)];
    }
    if (value == null) continue;
    // A rectangle's dimensioned sides read as its width and height.
    const name = c.type === "length" && straight(id(c.line), "horizontal") ? "Width" : c.type === "length" && straight(id(c.line), "vertical") ? "Height" : base;
    const k = `${c.type}:${refs.join(",")}`;
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    out.push({ key: n > 1 ? `${k}#${n}` : k, name, value, expr: typeof c.expr === "string" && c.expr.trim() ? c.expr.trim() : undefined, angle: c.type === "angle" });
  }
  return out;
}

/** "55 mm", "12.5 mm", "45°"; a variable's expression with its value ("plate_w = 55 mm"). */
export function dimensionText(d: Dimension | undefined): string {
  if (!d) return "None";
  const n = Math.round(d.value * 100) / 100;
  const v = d.angle ? `${n}°` : `${n} mm`;
  return d.expr && d.expr !== v ? `${d.expr} = ${v}` : v;
}

const same = (a: Dimension | undefined, b: Dimension | undefined) =>
  (!a && !b) || (!!a && !!b && Math.abs(a.value - b.value) < 1e-9 && (a.expr ?? "") === (b.expr ?? ""));

/** Changed dimensions get distinct names: "Width", "Width (2)". */
function nameUnique(dims: Dimension[]): Map<string, string> {
  const count = new Map<string, number>();
  const out = new Map<string, string>();
  for (const d of dims) {
    const n = (count.get(d.name) ?? 0) + 1;
    count.set(d.name, n);
    out.set(d.key, n > 1 ? `${d.name} (${n})` : d.name);
  }
  return out;
}

/** One dimension that changed between two versions. */
export interface DimensionChange {
  name: string;
  before: string;
  after: string;
}

/** What else changed: "2 lines added, 1 point moved". Null when nothing did. */
export function geometrySummary(before: SketchJson, after: SketchJson): string | null {
  const parts: string[] = [];
  const kinds = (es: SketchEntity[]) => new Map(es.map((e) => [e.id, e.type]));
  const was = kinds(before.entities);
  const now = kinds(after.entities);
  const count = (ids: string[], from: Map<string, string>, verb: string) => {
    const byType = new Map<string, number>();
    for (const i of ids) byType.set(from.get(i) ?? "entity", (byType.get(from.get(i) ?? "entity") ?? 0) + 1);
    for (const [t, n] of byType) parts.push(`${plural(n, t, t === "entity" ? "entities" : `${t}s`)} ${verb}`);
  };
  count([...now.keys()].filter((i) => !was.has(i)), now, "added");
  count([...was.keys()].filter((i) => !now.has(i)), was, "removed");
  const at = new Map(before.points.map((p) => [p.id, p]));
  const moved = after.points.filter((p) => {
    const q = at.get(p.id);
    return q && (Math.abs(q.x - p.x) > 1e-6 || Math.abs(q.y - p.y) > 1e-6);
  }).length;
  if (moved) parts.push(`${plural(moved, "point", "points")} moved`);
  const isDim = (c: SketchConstraint) => !!NAMES[c.type];
  const rel = (s: SketchJson) => s.constraints.filter((c) => !isDim(c)).map((c) => JSON.stringify(c));
  const relBefore = new Set(rel(before));
  const relAfter = new Set(rel(after));
  const added = [...relAfter].filter((c) => !relBefore.has(c)).length;
  const removed = [...relBefore].filter((c) => !relAfter.has(c)).length;
  if (added) parts.push(`${plural(added, "constraint", "constraints")} added`);
  if (removed) parts.push(`${plural(removed, "constraint", "constraints")} removed`);
  return parts.length ? parts.join(", ") : null;
}

/**
 * A sketch's change between two versions: the dimensions that changed, and a
 * summary of everything else. Null when either side is not a sketch.
 */
export function sketchChange(before: unknown, after: unknown): { dimensions: DimensionChange[]; other: string | null } | null {
  const a = asSketch(before);
  const b = asSketch(after);
  if (!a || !b) return null;
  const da = new Map(dimensionsOf(a).map((d) => [d.key, d]));
  const db = new Map(dimensionsOf(b).map((d) => [d.key, d]));
  const keys = [...new Set([...da.keys(), ...db.keys()])].filter((k) => !same(da.get(k), db.get(k)));
  const dims = keys.map((k) => (db.get(k) ?? da.get(k))!);
  const names = nameUnique(dims);
  const dimensions = keys.map((k) => ({ name: names.get(k)!, before: dimensionText(da.get(k)), after: dimensionText(db.get(k)) }));
  return { dimensions, other: geometrySummary(a, b) };
}

/**
 * A three-way sketch conflict in words: the dimensions either branch changed
 * with each side's value, else what each side did to the geometry. Null when
 * a side is not a sketch (a deletion is a different kind of conflict).
 */
export function sketchConflict(base: unknown, ours: unknown, theirs: unknown): {
  /** "Width", or "2 dimensions" when several changed, or null when only the geometry did. */
  title: string | null;
  ours: string;
  theirs: string;
  base: string;
} | null {
  const b = asSketch(base);
  const o = asSketch(ours);
  const t = asSketch(theirs);
  if (!b || !o || !t) return null;
  const db = new Map(dimensionsOf(b).map((d) => [d.key, d]));
  const dO = new Map(dimensionsOf(o).map((d) => [d.key, d]));
  const dT = new Map(dimensionsOf(t).map((d) => [d.key, d]));
  const keys = [...new Set([...db.keys(), ...dO.keys(), ...dT.keys()])].filter(
    (k) => !same(dO.get(k), db.get(k)) || !same(dT.get(k), db.get(k)),
  );
  if (keys.length) {
    const dims = keys.map((k) => (dT.get(k) ?? dO.get(k) ?? db.get(k))!);
    const names = nameUnique(dims);
    const side = (m: Map<string, Dimension>) =>
      keys.length === 1 ? dimensionText(m.get(keys[0])) : keys.map((k) => `${names.get(k)} ${dimensionText(m.get(k))}`).join(" · ");
    return { title: keys.length === 1 ? names.get(keys[0])! : plural(keys.length, "dimension", "dimensions"), ours: side(dO), theirs: side(dT), base: side(db) };
  }
  const did = (s: typeof o) => geometrySummary(b, s) ?? "No change";
  return { title: null, ours: did(o), theirs: did(t), base: "As it was" };
}
