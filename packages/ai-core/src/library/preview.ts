/**
 * A pick's geometry as a CSG tree, from the very recipe the server runs: the
 * browser shows it (as OpenSCAD in the local kernel) before anything is
 * inserted, in local mode too, and an OpenSCAD tab can hold it there.
 */
import type { ParamValue } from "../types";
import { HELPERS, runRecipe, toScad, type CsgNode } from "./csg";
import type { LibraryPick } from "./types";

/** Tap drills for the tapped holes recipes use (ISO 261 coarse, as gc-core's standards table). */
const TAP_DRILL: Record<string, number> = { M2: 1.6, "M2.5": 2.05, M3: 2.5, M4: 3.3, M5: 4.2, M6: 5, M8: 6.8 };

/** A plain value of a variable ("48 mm", "20", "180 deg") as a number. */
export function plainValue(expr: string): number {
  const m = /^\s*(-?[\d.]+(?:e-?\d+)?)\s*(mm|deg)?\s*$/.exec(expr);
  if (!m) throw new Error(`"${expr}" is not a plain value`);
  return Number(m[1]);
}

const exprOf = (v: ParamValue | undefined) => (v && v.t === "expr" ? v.v : "");
const textOf = (v: ParamValue | undefined) => (v && (v.t === "text" || v.t === "choice") ? v.v : "");

/**
 * A recipe expression's value: numbers in mm or deg, variables, + - * / and
 * brackets ("-case_h - base_h"). Recipes only, so no functions or units
 * beyond the plain ones.
 */
export function recipeValue(expr: string, vars: Record<string, string>, depth = 0): number {
  if (depth > 8) throw new Error(`"${expr}" refers to itself`);
  const toks = expr.match(/\d+(?:\.\d+)?(?:e-?\d+)?|[A-Za-z_][A-Za-z0-9_]*|[-+*/()]/g) ?? [];
  let i = 0;
  const atom = (): number => {
    const t = toks[i++];
    if (t === "-") return -atom();
    if (t === "+") return atom();
    if (t === "(") {
      const v = sum();
      i++;
      return v;
    }
    if (t == null) throw new Error(`"${expr}" ends too soon`);
    if (/^\d/.test(t)) {
      if (toks[i] === "mm" || toks[i] === "deg") i++;
      return Number(t);
    }
    if (!Object.prototype.hasOwnProperty.call(vars, t)) throw new Error(`"${expr}": no variable ${t}`);
    return recipeValue(vars[t], vars, depth + 1);
  };
  const prod = (): number => {
    let v = atom();
    while (toks[i] === "*" || toks[i] === "/") v = toks[i++] === "*" ? v * atom() : v / atom();
    return v;
  };
  const sum = (): number => {
    let v = prod();
    while (toks[i] === "+" || toks[i] === "-") v = toks[i++] === "+" ? v + prod() : v - prod();
    return v;
  };
  return sum();
}

/** The pick's part as one CSG tree in its local frame. */
export function previewTree(pick: LibraryPick): CsgNode {
  const vars = { ...pick.variant.variables, ...pick.item.vars };
  const value = (e: string) => recipeValue(e, vars);
  let acc: CsgNode | null = null;
  for (const f of pick.variant.features) {
    if (f.kind === "script") {
      const values = Object.fromEntries(Object.entries(f.values).map(([k, e]) => [k, value(e)]));
      const t = runRecipe(f.source, values);
      acc = !acc || f.operation === "new" || f.operation === "add" ? (acc ? HELPERS.union(acc, t) : t) : HELPERS.difference(acc, t);
    } else if (f.kind === "feature" && f.feature === "spring") {
      // R7-E: a spring previews as a twisted extrude of its wire (the exact sweep is the server's).
      acc = springPreview(f.params, value);
    } else if (f.kind === "hole" && acc) {
      const pts = pick.variant.features.find((s) => s.key === f.sketch);
      if (pts?.kind !== "points") continue;
      const plane = pts.plane === "plane:top" ? { z: 0, flip: false } : (() => {
        const pl = pick.variant.features.find((s) => pts.plane === `@${s.key}`);
        return pl?.kind === "plane" ? { z: value(pl.offset), flip: !!pl.flip } : null;
      })();
      if (!plane) continue;
      const d = textOf(f.params.type) === "tapped" ? TAP_DRILL[textOf(f.params.size)] ?? 3 : value(exprOf(f.params.diameter) || "5 mm");
      const depth = value(exprOf(f.params.depth) || "10 mm");
      // A flipped plane is turned over about X: its Y runs the other way, and the hole drills up.
      acc = HELPERS.difference(acc, pts.points.map(([x, y]) => (plane.flip
        ? HELPERS.translate([x, -y, plane.z], HELPERS.cylinder({ d, h: depth + 0.01 }))
        : HELPERS.translate([x, y, plane.z - depth], HELPERS.cylinder({ d, h: depth + 0.01 })))));
    }
  }
  if (!acc) throw new Error(`${pick.family.name} has no geometry`);
  return acc;
}

/** The pick as OpenSCAD source: what the browser previews and what an OpenSCAD tab holds in local mode. */
export function previewScad(pick: LibraryPick, fn = 48): string {
  const head = `// ${pick.item.designation}: ${pick.family.name}${pick.family.standard ? ` (${pick.family.standard})` : ""}, from the Thrivima standard parts library.\n// ${pick.item.description}\n// Frame: ${pick.family.frame}\n`;
  return `${head}${toScad(previewTree(pick), fn)}\n`;
}

/** A spring's look for the browser: its coils as a twisted extrude, its legs or loops as hulls of spheres. */
function springPreview(params: Record<string, ParamValue>, value: (e: string) => number): CsgNode {
  const type = textOf(params.type) || "compression";
  const d = value(exprOf(params.wire_d) || "1"), dm = value(exprOf(params.mean_d) || "8"), na = value(exprOf(params.active_coils) || "8");
  const r = dm / 2;
  let turns = na, height = d * 1.02 * na;
  if (type === "compression") {
    const l0 = value(exprOf(params.free_length) || "25");
    turns = na + 2;
    height = l0;
  }
  const coil = HELPERS.extrude({ height, twist: -360 * turns }, HELPERS.translate([r, 0, 0], HELPERS.circle({ d })));
  if (type === "compression") return coil;
  const bead = (p: number[]) => HELPERS.translate(p, HELPERS.sphere({ d }));
  const tail = (z: number, s: number, dir: number) => {
    if (type === "torsion") {
      const leg = value(exprOf(params.leg_length) || "20");
      return HELPERS.hull(bead([r, 0, z]), bead([r, dir * leg, z]));
    }
    // A side loop: a ring of beads standing on the end.
    const pts = Array.from({ length: 13 }, (_, i) => (i * Math.PI * 2 * 0.85) / 12);
    return HELPERS.union(pts.slice(1).map((a, i) => HELPERS.hull(bead([r, s * r * Math.sin(pts[i]), z + dir * r * (1 - Math.cos(pts[i]))]), bead([r, s * r * Math.sin(a), z + dir * r * (1 - Math.cos(a))]))));
  };
  return HELPERS.union(coil, tail(0, -1, -1), tail(height, 1, 1));
}
