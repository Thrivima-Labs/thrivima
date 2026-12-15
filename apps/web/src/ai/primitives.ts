/**
 * Parametric primitives the assistant commits as real Component features,
 * so a cube is a sketch + extrude (and an optional chamfer) with stable
 * face names the next tool can pick.
 */
import type { Feature, Op, ParamValue } from "../doc/types";
import type { Sketch } from "../partstudio/sketch/sketchModel";

/** A square centred on the origin; region id is `l1+l2+l3+l4`. */
export function squareSketch(sizeMm: number): Sketch {
  const s = Math.abs(sizeMm) || 20;
  const h = s / 2;
  return {
    points: [
      { id: "p1", x: -h, y: -h },
      { id: "p2", x: h, y: -h },
      { id: "p3", x: h, y: h },
      { id: "p4", x: -h, y: h },
    ],
    entities: [
      { type: "line", id: "l1", p1: "p1", p2: "p2" },
      { type: "line", id: "l2", p1: "p2", p2: "p3" },
      { type: "line", id: "l3", p1: "p3", p2: "p4" },
      { type: "line", id: "l4", p1: "p4", p2: "p1" },
    ],
    constraints: [
      { type: "fix", p: "p1", x: -h, y: -h },
      { type: "horizontal", line: "l1" },
      { type: "vertical", line: "l2" },
      { type: "horizontal", line: "l3" },
      { type: "vertical", line: "l4" },
      { type: "length", line: "l1", d: s },
      { type: "equal", a: "l1", b: "l2" },
      { type: "equal", a: "l2", b: "l3" },
      { type: "equal", a: "l3", b: "l4" },
    ],
  };
}

export const SQUARE_REGION_ID = "l1+l2+l3+l4";
/** Closed rectangle uses the same four line ids as the cube square. */
export const RECT_REGION_ID = SQUARE_REGION_ID;

/** Axis-aligned rectangle. (0, 0) is the sketch origin — on a face, the centroid. */
export function rectSketch(widthMm: number, heightMm: number, cxMm = 0, cyMm = 0): Sketch {
  const w = Math.abs(widthMm) || 10;
  const h = Math.abs(heightMm) || 10;
  const x0 = cxMm - w / 2;
  const x1 = cxMm + w / 2;
  const y0 = cyMm - h / 2;
  const y1 = cyMm + h / 2;
  return {
    points: [
      { id: "p1", x: x0, y: y0 },
      { id: "p2", x: x1, y: y0 },
      { id: "p3", x: x1, y: y1 },
      { id: "p4", x: x0, y: y1 },
    ],
    entities: [
      { type: "line", id: "l1", p1: "p1", p2: "p2" },
      { type: "line", id: "l2", p1: "p2", p2: "p3" },
      { type: "line", id: "l3", p1: "p3", p2: "p4" },
      { type: "line", id: "l4", p1: "p4", p2: "p1" },
    ],
    constraints: [
      { type: "fix", p: "p1", x: x0, y: y0 },
      { type: "horizontal", line: "l1" },
      { type: "vertical", line: "l2" },
      { type: "horizontal", line: "l3" },
      { type: "vertical", line: "l4" },
      { type: "length", line: "l1", d: w },
      { type: "length", line: "l2", d: h },
    ],
  };
}

/** A single sketch point, for a Hole feature (`spoint:<sketch>:h`). */
export function holeSketch(xMm = 0, yMm = 0): Sketch {
  const x = Number.isFinite(xMm) ? xMm : 0;
  const y = Number.isFinite(yMm) ? yMm : 0;
  return {
    points: [{ id: "h", x, y }],
    entities: [],
    constraints: [{ type: "fix", p: "h", x, y }],
  };
}

export const HOLE_POINT_ID = "h";

export type XY = [number, number];

/** Closed polygon vertices. Accepts `[[x,y],…]` or `[{x,y},…]`; drops a repeated closing point. */
export function parsePolygon(v: unknown): XY[] | null {
  const raw = Array.isArray(v)
    ? v
    : v && typeof v === "object" && Array.isArray((v as { points?: unknown }).points)
      ? (v as { points: unknown[] }).points
      : null;
  if (!raw || raw.length < 3) return null;
  const pts: XY[] = [];
  for (const p of raw) {
    let x: number;
    let y: number;
    if (Array.isArray(p) && p.length >= 2) {
      x = Number(p[0]);
      y = Number(p[1]);
    } else if (p && typeof p === "object" && "x" in p && "y" in p) {
      x = Number((p as { x: unknown }).x);
      y = Number((p as { y: unknown }).y);
    } else {
      return null;
    }
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    pts.push([x, y]);
  }
  const a = pts[0];
  const b = pts[pts.length - 1];
  if (Math.hypot(a[0] - b[0], a[1] - b[1]) < 1e-9) pts.pop();
  return pts.length >= 3 ? pts : null;
}

export function polygonArea(pts: XY[]): number {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const j = (i + 1) % pts.length;
    a += pts[i][0] * pts[j][1] - pts[j][0] * pts[i][1];
  }
  return a / 2;
}

export function polygonRegionId(n: number): string {
  return Array.from({ length: n }, (_, i) => `l${i + 1}`).join("+");
}

/** Closed polyline with every vertex fixed, so the solver does not reshape it. */
export function polygonSketch(pts: XY[]): Sketch {
  const points = pts.map((p, i) => ({ id: `p${i + 1}`, x: p[0], y: p[1] }));
  const entities = pts.map((_, i) => ({
    type: "line" as const,
    id: `l${i + 1}`,
    p1: `p${i + 1}`,
    p2: `p${(i + 1) % pts.length + 1}`,
  }));
  const constraints = points.map((p) => ({ type: "fix" as const, p: p.id, x: p.x, y: p.y }));
  return { points, entities, constraints };
}

export function boxFaceRefs(extrudeId: string): string[] {
  return [
    `face:${extrudeId}.start`,
    `face:${extrudeId}.end`,
    `face:${extrudeId}.side.l1`,
    `face:${extrudeId}.side.l2`,
    `face:${extrudeId}.side.l3`,
    `face:${extrudeId}.side.l4`,
  ];
}

function json(v: unknown): ParamValue {
  return { t: "json", v };
}
function refs(v: string[]): ParamValue {
  return { t: "refs", v };
}
function expr(v: string): ParamValue {
  return { t: "expr", v };
}
function choice(v: string): ParamValue {
  return { t: "choice", v };
}
function text(v: string): ParamValue {
  return { t: "text", v };
}

export interface BoxSpec {
  tabId: string;
  sketchId: string;
  extrudeId: string;
  chamferId?: string;
  sketchName: string;
  extrudeName: string;
  chamferName?: string;
  sketchOrder: string;
  extrudeOrder: string;
  chamferOrder?: string;
  sizeMm: number;
  chamferMm?: number;
  plane?: string;
  /** On a face: the face centre in its projected-origin frame (faceOrigin.ts). */
  faceShift?: [number, number] | null;
}

export function boxOps(spec: BoxSpec): Op[] {
  const size = Math.abs(spec.sizeMm) || 20;
  const plane = spec.plane ?? "plane:top";
  const sketch: Feature = {
    id: spec.sketchId,
    name: spec.sketchName,
    order: spec.sketchOrder,
    kind: "sketch",
    suppressed: false,
    params: sketchParams(plane, squareSketch(size), spec.faceShift),
  };
  const extrude: Feature = {
    id: spec.extrudeId,
    name: spec.extrudeName,
    order: spec.extrudeOrder,
    kind: "extrude",
    suppressed: false,
    params: {
      profiles: refs([`region:${spec.sketchId}:${SQUARE_REGION_ID}`]),
      operation: choice("new"),
      end: choice("blind"),
      depth: expr(`${size} mm`),
      flip: { t: "bool", v: false },
      draft: expr("0 deg"),
      merge_scope: refs([]),
      up_to: refs([]),
    },
  };
  const ops: Op[] = [
    { op: "add_feature", tab: spec.tabId, feature: sketch },
    { op: "add_feature", tab: spec.tabId, feature: extrude },
  ];
  const d = spec.chamferMm;
  if (d != null && d > 0 && spec.chamferId && spec.chamferOrder && spec.chamferName) {
    ops.push({
      op: "add_feature",
      tab: spec.tabId,
      feature: {
        id: spec.chamferId,
        name: spec.chamferName,
        order: spec.chamferOrder,
        kind: "chamfer",
        suppressed: false,
        params: {
          edges: refs(boxFaceRefs(spec.extrudeId)),
          distance: expr(`${d} mm`),
        },
      },
    });
  }
  return ops;
}

export interface CutoutSpec {
  tabId: string;
  sketchId: string;
  extrudeId: string;
  sketchName: string;
  extrudeName: string;
  sketchOrder: string;
  extrudeOrder: string;
  face: string;
  /** The face centre in its projected-origin frame (faceOrigin.ts). */
  faceShift?: [number, number] | null;
  widthMm: number;
  heightMm: number;
  xMm: number;
  yMm: number;
  end: "through_all" | "blind";
  depthMm?: number;
}

/** Rectangle on a planar face, extruded as a remove (port, slot, window). */
export function cutoutOps(spec: CutoutSpec): Op[] {
  const width = Math.abs(spec.widthMm) || 10;
  const height = Math.abs(spec.heightMm) || 10;
  const end = spec.end === "blind" ? "blind" : "through_all";
  const depth = Math.abs(spec.depthMm ?? 10) || 10;
  const sketch: Feature = {
    id: spec.sketchId,
    name: spec.sketchName,
    order: spec.sketchOrder,
    kind: "sketch",
    suppressed: false,
    params: sketchParams(spec.face, rectSketch(width, height, spec.xMm, spec.yMm), spec.faceShift),
  };
  const extrude: Feature = {
    id: spec.extrudeId,
    name: spec.extrudeName,
    order: spec.extrudeOrder,
    kind: "extrude",
    suppressed: false,
    params: {
      profiles: refs([`region:${spec.sketchId}:${RECT_REGION_ID}`]),
      operation: choice("remove"),
      end: choice(end),
      depth: expr(`${depth} mm`),
      flip: { t: "bool", v: false },
      draft: expr("0 deg"),
      merge_scope: refs([]),
      up_to: refs([]),
    },
  };
  return [
    { op: "add_feature", tab: spec.tabId, feature: sketch },
    { op: "add_feature", tab: spec.tabId, feature: extrude },
  ];
}

export interface ProfileSpec {
  tabId: string;
  sketchId: string;
  extrudeId: string;
  sketchName: string;
  extrudeName: string;
  sketchOrder: string;
  extrudeOrder: string;
  plane: string;
  /** On a face: the face centre in its projected-origin frame (faceOrigin.ts). */
  faceShift?: [number, number] | null;
  points: XY[];
  depthMm: number;
  draftDeg?: number;
  operation?: "new" | "add" | "remove";
  flip?: boolean;
}

/** Closed polygon on a plane or face, then a blind extrude (hulls, fins, bosses). */
export function extrudeProfileOps(spec: ProfileSpec): Op[] {
  const pts = spec.points;
  const depth = Math.abs(spec.depthMm) || 10;
  const draft = Number.isFinite(spec.draftDeg) ? spec.draftDeg! : 0;
  const operation = spec.operation === "add" || spec.operation === "remove" ? spec.operation : "new";
  const sketch: Feature = {
    id: spec.sketchId,
    name: spec.sketchName,
    order: spec.sketchOrder,
    kind: "sketch",
    suppressed: false,
    params: sketchParams(spec.plane, polygonSketch(pts), spec.faceShift),
  };
  const extrude: Feature = {
    id: spec.extrudeId,
    name: spec.extrudeName,
    order: spec.extrudeOrder,
    kind: "extrude",
    suppressed: false,
    params: {
      profiles: refs([`region:${spec.sketchId}:${polygonRegionId(pts.length)}`]),
      operation: choice(operation),
      end: choice("blind"),
      depth: expr(`${depth} mm`),
      flip: { t: "bool", v: !!spec.flip },
      draft: expr(`${draft} deg`),
      merge_scope: refs([]),
      up_to: refs([]),
    },
  };
  return [
    { op: "add_feature", tab: spec.tabId, feature: sketch },
    { op: "add_feature", tab: spec.tabId, feature: extrude },
  ];
}

/** OpenSCAD cube as a single feature, for when a sketch is not needed. */
export function scadCubeFeature(o: { id: string; name: string; order: string; sizeMm: number; centered?: boolean }): Feature {
  const size = Math.abs(o.sizeMm) || 20;
  const centered = o.centered !== false;
  return {
    id: o.id,
    name: o.name,
    order: o.order,
    kind: "scad",
    suppressed: false,
    params: {
      source: text(`cube(${size}, center = ${centered});`),
      overrides: json({}),
      operation: choice("new"),
    },
  };
}

/** A sketch moved by (dx, dy): face sketches drawn about the face centre, stored in the projected-origin frame (faceOrigin.ts). */
export function shiftSketch(sk: Sketch, d: [number, number] | null | undefined): Sketch {
  if (!d || (d[0] === 0 && d[1] === 0)) return sk;
  const r = (v: number) => Math.round(v * 1e6) / 1e6;
  return {
    ...sk,
    points: sk.points.map((p) => ({ ...p, x: r(p.x + d[0]), y: r(p.y + d[1]) })),
    constraints: sk.constraints.map((c) => (c.type === "fix" ? { ...c, x: r(c.x + d[0]), y: r(c.y + d[1]) } : c)),
  } as Sketch;
}

/** The sketch params for a plane or face; `shift` set means a face in the projected-origin frame. */
function sketchParams(plane: string, sk: Sketch, shift?: [number, number] | null): Record<string, ParamValue> {
  return {
    plane: refs([plane]),
    geometry: json(shiftSketch(sk, shift)),
    construction: json([]),
    ...(shift ? { origin: choice("projected") } : {}),
  };
}
