/**
 * The geometry helpers a library recipe calls, mirroring GraphiScript's
 * prelude (crates/gc-features/src/script.rs) node for node. A recipe is the
 * source of a `script` feature: on the server it runs in QuickJS and becomes
 * exact B-rep; here the same source runs against these helpers, so the
 * browser can preview it (as OpenSCAD, through the local kernel worker) and
 * tests can check it, with no second copy of any part's geometry.
 */

export type CsgNode =
  | { type: "cube"; size: number | [number, number, number]; center: boolean }
  | { type: "sphere"; r: number }
  | { type: "cylinder"; h: number; r1: number; r2: number; center: boolean }
  | { type: "square"; size: number | [number, number]; center: boolean }
  | { type: "circle"; r: number }
  | { type: "polygon"; points: [number, number][]; paths?: number[][] }
  | { type: "union" | "difference" | "intersection" | "hull"; children: CsgNode[] }
  | { type: "translate" | "scale" | "mirror"; v: number[]; children: CsgNode[] }
  | { type: "rotate"; a: number[]; children: CsgNode[] }
  | { type: "extrude"; height: number; center: boolean; twist: number; scale: number; children: CsgNode[] }
  | { type: "revolve"; angle: number; children: CsgNode[] }
  | { type: "offset"; r?: number; delta?: number; chamfer: boolean; children: CsgNode[] };

type Kid = CsgNode | Kid[] | null | undefined | false;
const kids = (args: Kid[]): CsgNode[] => (args.flat(Infinity as 1) as unknown[]).filter((x): x is CsgNode => !!x && typeof x === "object");
type Opts = Record<string, unknown>;
const num = (v: unknown, d: number) => (typeof v === "number" ? v : d);

/** The prelude's functions, by the names recipes use. */
export const HELPERS = {
  cube(o: unknown): CsgNode {
    const x = (typeof o === "number" || Array.isArray(o) ? { size: o } : (o ?? {})) as Opts;
    return { type: "cube", size: (x.size as number) ?? 1, center: !!x.center };
  },
  box(x: number, y: number, z: number, center?: boolean): CsgNode {
    return { type: "cube", size: [x, y, z], center: !!center };
  },
  sphere(o: unknown): CsgNode {
    const x = (typeof o === "number" ? { r: o } : (o ?? {})) as Opts;
    return { type: "sphere", r: num(x.r, x.d != null ? (x.d as number) / 2 : 1) };
  },
  cylinder(o: Opts = {}): CsgNode {
    const r = num(o.r, o.d != null ? (o.d as number) / 2 : 1);
    return {
      type: "cylinder", h: num(o.h, 1),
      r1: num(o.r1, o.d1 != null ? (o.d1 as number) / 2 : r), r2: num(o.r2, o.d2 != null ? (o.d2 as number) / 2 : r), center: !!o.center,
    };
  },
  square(o: unknown): CsgNode {
    const x = (typeof o === "number" || Array.isArray(o) ? { size: o } : (o ?? {})) as Opts;
    return { type: "square", size: (x.size as number) ?? 1, center: !!x.center };
  },
  circle(o: unknown): CsgNode {
    const x = (typeof o === "number" ? { r: o } : (o ?? {})) as Opts;
    return { type: "circle", r: num(x.r, x.d != null ? (x.d as number) / 2 : 1) };
  },
  polygon(points: [number, number][], paths?: number[][]): CsgNode {
    return { type: "polygon", points, ...(paths ? { paths } : {}) };
  },
  union: (...c: Kid[]): CsgNode => ({ type: "union", children: kids(c) }),
  difference: (...c: Kid[]): CsgNode => ({ type: "difference", children: kids(c) }),
  intersection: (...c: Kid[]): CsgNode => ({ type: "intersection", children: kids(c) }),
  hull: (...c: Kid[]): CsgNode => ({ type: "hull", children: kids(c) }),
  translate: (v: number[], ...c: Kid[]): CsgNode => ({ type: "translate", v, children: kids(c) }),
  rotate: (a: number | number[], ...c: Kid[]): CsgNode => ({ type: "rotate", a: typeof a === "number" ? [0, 0, a] : a, children: kids(c) }),
  scale: (v: number | number[], ...c: Kid[]): CsgNode => ({ type: "scale", v: typeof v === "number" ? [v, v, v] : v, children: kids(c) }),
  mirror: (v: number[], ...c: Kid[]): CsgNode => ({ type: "mirror", v, children: kids(c) }),
  extrude(o: unknown, ...c: Kid[]): CsgNode {
    const x = (typeof o === "number" ? { height: o } : o) as Opts;
    return { type: "extrude", height: x.height as number, center: !!x.center, twist: num(x.twist, 0), scale: num(x.scale, 1), children: kids(c) };
  },
  revolve(o: unknown, ...c: Kid[]): CsgNode {
    const x = (typeof o === "number" ? { angle: o } : (o ?? {})) as Opts;
    return { type: "revolve", angle: num(x.angle, 360), children: kids(c) };
  },
  offset(o: Opts, ...c: Kid[]): CsgNode {
    return { type: "offset", r: o.r as number | undefined, delta: o.delta as number | undefined, chamfer: !!o.chamfer, children: kids(c) };
  },
  range: (n: number) => Array.from({ length: n }, (_, i) => i),
  deg: (x: number) => (x * Math.PI) / 180,
};

/** A script's parameter declaration, as GraphiScript reads it. */
export interface ScriptParam {
  key: string;
  label?: string;
  type: "length" | "angle" | "count" | "number" | "bool" | "choice" | "text";
  default: string;
  help?: string;
}

const compiled = new Map<string, { params: ScriptParam[]; feature: (p: Record<string, unknown>) => unknown }>();

/** Compiles a recipe once (its declared params and its `feature` function). */
export function compileRecipe(source: string): { params: ScriptParam[]; feature: (p: Record<string, unknown>) => unknown } {
  const hit = compiled.get(source);
  if (hit) return hit;
  const names = Object.keys(HELPERS);
  // Our own recipe sources only, never user input: the same text the server runs in its sandbox.
  // eslint-disable-next-line @typescript-eslint/no-implied-eval
  const make = new Function(...names, `"use strict";\n${source}\nreturn { params: typeof params === "undefined" ? [] : params, feature };`) as (...h: unknown[]) => {
    params: ScriptParam[];
    feature: (p: Record<string, unknown>) => unknown;
  };
  const out = make(...names.map((n) => HELPERS[n as keyof typeof HELPERS]));
  compiled.set(source, out);
  return out;
}

/** Runs a recipe with numeric parameter values (mm, degrees, counts). */
export function runRecipe(source: string, values: Record<string, number | boolean | string>): CsgNode {
  const r = compileRecipe(source);
  const tree = r.feature(values);
  if (!tree || typeof tree !== "object") throw new Error("the recipe returned no geometry");
  return tree as CsgNode;
}

// ------------------------------------------------------------------ OpenSCAD

const f = (n: number) => {
  const r = Math.round(n * 1e6) / 1e6;
  return Object.is(r, -0) ? "0" : String(r);
};
const v = (a: number[] | number) => (Array.isArray(a) ? `[${a.map(f).join(", ")}]` : f(a));

/**
 * The tree as OpenSCAD source, for the browser's preview kernel and for an
 * OpenSCAD tab in local mode. `fn` sets the facets on round leaves.
 */
export function toScad(node: CsgNode, fn = 64, depth = 0): string {
  const ind = "  ".repeat(depth);
  const block = (head: string, children: CsgNode[]) =>
    children.length ? `${ind}${head} {\n${children.map((c) => toScad(c, fn, depth + 1)).join("\n")}\n${ind}}` : `${ind}// empty ${head}`;
  switch (node.type) {
    case "cube": return `${ind}cube(${v(node.size)}, center = ${node.center});`;
    case "sphere": return `${ind}sphere(r = ${f(node.r)}, $fn = ${fn});`;
    case "cylinder": return `${ind}cylinder(h = ${f(node.h)}, r1 = ${f(node.r1)}, r2 = ${f(node.r2)}, center = ${node.center}, $fn = ${fn});`;
    case "square": return `${ind}square(${v(node.size)}, center = ${node.center});`;
    case "circle": return `${ind}circle(r = ${f(node.r)}, $fn = ${fn});`;
    case "polygon":
      return `${ind}polygon(points = [${node.points.map((p) => v(p)).join(", ")}]${node.paths ? `, paths = [${node.paths.map((p) => `[${p.join(", ")}]`).join(", ")}]` : ""});`;
    case "union": case "difference": case "intersection": case "hull": return block(`${node.type}()`, node.children);
    case "translate": case "scale": case "mirror": return block(`${node.type}(${v(node.v)})`, node.children);
    case "rotate": return block(`rotate(${v(node.a)})`, node.children);
    case "extrude":
      return block(`linear_extrude(height = ${f(node.height)}, center = ${node.center}${node.twist ? `, twist = ${f(node.twist)}` : ""}${node.scale !== 1 ? `, scale = ${f(node.scale)}` : ""})`, node.children);
    case "revolve": return block(`rotate_extrude(angle = ${f(node.angle)}, $fn = ${fn})`, node.children);
    case "offset":
      return block(node.r != null ? `offset(r = ${f(node.r)}, $fn = ${fn})` : `offset(delta = ${f(node.delta ?? 0)}, chamfer = ${node.chamfer})`, node.children);
  }
}

/** Shoelace area of a closed polygon (positive when counter-clockwise). */
export function polygonArea(points: readonly (readonly [number, number])[]): number {
  let a = 0;
  for (let i = 0; i < points.length; i++) {
    const [x0, y0] = points[i];
    const [x1, y1] = points[(i + 1) % points.length];
    a += x0 * y1 - x1 * y0;
  }
  return a / 2;
}

/** The first polygon in a tree (depth first): the outlines tests measure. */
export function findPolygons(node: CsgNode, out: [number, number][][] = []): [number, number][][] {
  if (node.type === "polygon") out.push(node.points);
  if ("children" in node) for (const c of node.children) findPolygons(c, out);
  return out;
}
