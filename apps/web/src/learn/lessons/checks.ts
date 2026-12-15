/**
 * What lessons ask of a document, and what their demos need from it: the
 * Component, its features of a kind, a sketch's geometry, regions and how
 * defined it is, a variable's value. Checks never throw on a document they
 * do not expect (a missing tab reads as "not done").
 */
import type { Document, Feature } from "../../doc/types";
import { orderedFeatures } from "../../doc/types";
import { local } from "../../kernel/local";
import type { DemoCall, DemoContext } from "./types";

type Studio = { features: Record<string, Feature>; variables: Record<string, string> };

export const partStudio = (doc: Document): Studio | undefined => Object.values(doc.tabs).find((t) => t.kind.type === "part_studio")?.kind as Studio | undefined;

/** The Component's features of `kind`, in tree order. */
export function feats(doc: Document, kind: string): Feature[] {
  const p = partStudio(doc);
  return p ? orderedFeatures(p as never).filter((f) => f.kind === kind) : [];
}
export const last = (doc: Document, kind: string): Feature | undefined => feats(doc, kind).at(-1);
export const count = (doc: Document, kind: string) => feats(doc, kind).length;

export interface SketchGeom {
  points: { id: string; x: number; y: number }[];
  entities: { type: string; id: string; [k: string]: unknown }[];
  constraints: { type: string; [k: string]: unknown }[];
}

export function sketchGeom(f: Feature | undefined): SketchGeom | null {
  return f?.params.geometry?.t === "json" ? (f.params.geometry.v as SketchGeom) : null;
}
export const construction = (f: Feature): string[] => (f.params.construction?.t === "json" && Array.isArray(f.params.construction.v) ? (f.params.construction.v as string[]) : []);

/** Entities of `type` in any sketch (construction ones only when `withConstruction`). */
export function sketchEntities(doc: Document, type: string, withConstruction = false): number {
  let n = 0;
  for (const f of feats(doc, "sketch")) {
    const g = sketchGeom(f);
    const c = new Set(construction(f));
    n += g?.entities.filter((e) => e.type === type && (withConstruction || !c.has(e.id))).length ?? 0;
  }
  return n;
}

/** Constraints of these types in any sketch (stored names: h_distance, point_on_line…). */
export function sketchConstraints(doc: Document, ...types: string[]): number {
  let n = 0;
  for (const f of feats(doc, "sketch")) n += sketchGeom(f)?.constraints.filter((c) => types.includes(c.type)).length ?? 0;
  return n;
}

/** Closed profiles of a sketch, as the sketcher finds them. */
export function regionCount(f: Feature | undefined): number {
  const g = sketchGeom(f);
  if (!g) return 0;
  try {
    return local.sketchRegions<unknown[]>(g, construction(f!)).length;
  } catch {
    return 0;
  }
}
export const anyRegions = (doc: Document) => feats(doc, "sketch").some((f) => regionCount(f) > 0);

/** The solver's verdict on a sketch: its status and remaining degrees of freedom, or null. */
export function solveOf(f: Feature | undefined): { status: string; dof: number } | null {
  const g = sketchGeom(f);
  if (!g) return null;
  try {
    return local.sketchSolve<{ status: string; dof: number }>(g);
  } catch {
    return null;
  }
}
export const fullyDefined = (f: Feature | undefined) => {
  const s = solveOf(f);
  return !!s && s.dof === 0 && !/conflict|over/i.test(s.status);
};

export const variableExpr = (doc: Document, name: string): string | undefined => partStudio(doc)?.variables?.[name];

/** A feature parameter as written: an expression's text, a choice's value, refs' count. */
export function param(f: Feature | undefined, key: string): string | undefined {
  const p = f?.params[key];
  if (!p) return undefined;
  if (p.t === "expr" || p.t === "choice") return String(p.v);
  if (p.t === "refs") return String(p.v.length);
  if (p.t === "bool") return String(p.v);
  return undefined;
}

/** "10 mm", "1 cm", "10": millimetres, roughly; null for anything else (a variable). */
export function mm(expr: string | undefined): number | null {
  const m = /^\s*(-?[\d.]+)\s*(mm|cm|m|in)?\s*$/.exec(expr ?? "");
  if (!m) return null;
  return Number(m[1]) * { mm: 1, cm: 10, m: 1000, in: 25.4 }[(m[2] ?? "mm") as "mm" | "cm" | "m" | "in"];
}

// ---------------------------------------------------------------- demo helpers

/** The id of the newest feature of `kind` (the one the learner just made), for demo arguments. */
export const lastId = (c: DemoContext, kind: string) => last(c.doc, kind)?.id ?? kind;

/** Extrude the newest sketch's first region: works on the learner's own sketch as well as the demo's. */
export const extrudeLastSketch = (args: Record<string, unknown>): DemoCall[] => [
  { tool: "get_feature", args: (c: DemoContext) => ({ feature: lastId(c, "sketch") }) },
  { tool: "add_extrude", args: { profiles: ["${0.regions.0.ref}"], ...args } },
];

/** The first line of the newest sketch, by id, for constraints on a sketch the learner drew. */
export function firstLineOf(c: DemoContext): string {
  const g = sketchGeom(last(c.doc, "sketch"));
  return g?.entities.find((e) => e.type === "line")?.id ?? "e1";
}

/**
 * The Add element button's name. The navigator and the header switcher say
 * "Add element"; the classic strip (a layout preference) still says "Add tab".
 */
export const ADD_ELEMENT = /^Add (element|tab)$/;
