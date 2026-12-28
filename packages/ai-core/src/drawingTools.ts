/**
 * Release-drawing tools for the document engine (docEngine.ts), so the in-app
 * Assistant and the MCP server share one set:
 *
 * - section views cut on a model plane (hatch per body, material area per body),
 *   detail views anchored on a feature, break views;
 * - GD&T frames, datum feature symbols and leader notes attached to model faces
 *   and edges rather than to page positions, so they follow the geometry;
 * - dimensions of every kind the drawing model has (linear, angle, radius,
 *   diameter, ordinate, arc length, chamfer), with baseline and chain runs;
 * - the title block and revision table;
 * - check_drawing_references and review_drawing, a checker that reads the sheet
 *   the way a drawing checker would and says which tool call fixes each finding.
 *
 * Every edit is drawn by the server's kernel before it is kept: a cutting plane
 * that is not seen edge-on, or a face that is not in the view, is refused with
 * the reason and nothing changes. A sheet is saved as one `set_entry` op.
 */
import type { ToolDef, ToolResult } from "./engine";
import { show, type JsonSchema } from "./schema";
import { characteristics, inspectionBalloons, inspectionCsv, type DisplayListIn } from "./inspection";
import { pmiItemsOf, type PmiItem } from "./pmi";
import type { Document, Op, Tab } from "./types";
import { assemblyPartOf, type AsmInstanceLite } from "./drawingParts";

type P2 = [number, number];
type Json = Record<string, unknown>;

export interface DrawingSheet extends Json {
  id: string;
  name: string;
  order?: string;
  size?: unknown;
  landscape?: boolean;
  title_block?: Record<string, unknown>;
  revision_table?: { rev: string; description?: string; date?: string; author?: string }[];
  views: (Json & { id: string; position: P2; scale?: number; kind: Json & { type: string } })[];
  annotations: (Json & { id: string; type: string })[];
}
export interface DrawingData extends Json {
  sheets: DrawingSheet[];
}

export interface ViewGeo {
  edges?: [string, P2[]][];
  circles?: [string, P2, number][];
  faces?: { id: string; edges?: string[]; point?: P2; circle?: [P2, number] }[];
  visible?: P2[][];
  hidden?: P2[][];
  hatch?: P2[][][];
  bbox?: [P2, P2] | null;
  cut_line?: [P2, P2] | null;
  notes?: string[];
}
export interface SectionArea {
  body: string;
  area: number;
  outer: number;
  holes: number;
  closed: boolean;
}
export interface HoleGroupIn { feature: string; callout: string; count: number; edge: string; center: P2; centers?: P2[] }
export interface DrawingGeometry {
  views: Record<string, unknown>;
  section_areas?: Record<string, SectionArea[]>;
  holes?: Record<string, HoleGroupIn[]>;
}

export type HoleTableOrigin = "lower_left" | "upper_left" | "center";

/**
 * A hole table for one view (ordinate hole charts, ASME Y14.5 / ISO 129-1): a tag
 * per hole (A1, A2… one letter per size) beside it on the sheet, and a table of
 * tag, X and Y from the origin, and size. Pure: the Drawing tab and add_hole_table share it.
 */
export function holeTableAnnotations(
  view: { id: string; position: P2; scale?: number },
  groups: readonly HoleGroupIn[],
  bounds: [P2, P2] | null,
  o: { origin?: HoleTableOrigin; at: P2; tags?: boolean; precision?: number },
): { table: Json & { id: string; type: string }; tags: (Json & { id: string; type: string })[]; rows: string[][]; origin: P2 } | null {
  if (!groups.length) return null;
  const sc = view.scale ?? 1;
  const b = bounds ?? [[0, 0], [0, 0]];
  const origin: P2 = o.origin === "center" ? [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2] : o.origin === "upper_left" ? [b[0][0], b[1][1]] : [b[0][0], b[0][1]];
  const d = o.precision ?? 2;
  const f = (v: number) => (Math.round(v * 10 ** d) / 10 ** d).toFixed(d);
  const rows: string[][] = [];
  const tags: (Json & { id: string; type: string })[] = [];
  const sorted = [...groups].sort((a, c) => a.callout.localeCompare(c.callout, undefined, { numeric: true }));
  sorted.forEach((g, gi) => {
    const letter = LETTERS[gi % LETTERS.length] + (gi >= LETTERS.length ? String(Math.floor(gi / LETTERS.length)) : "");
    const centers = (g.centers?.length ? g.centers : [g.center]).slice().sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    centers.forEach((c, k) => {
      const tag = `${letter}${k + 1}`;
      rows.push([tag, f(c[0] - origin[0]), f(c[1] - origin[1]), g.callout]);
      if (o.tags !== false) tags.push({ type: "note", id: `ht_${view.id}_${tag}`, text: tag, position: [view.position[0] + sc * c[0] + 2, view.position[1] + sc * c[1] + 4.5], height: 2.5, attach: { view: view.id, target: { point: [c[0], c[1]] }, offset: [2, 4.5] } });
    });
  });
  const table = {
    type: "bom_table", id: `ht_${view.id}`, position: o.at, anchor: "top_left",
    columns: ([["tag", "TAG", 14], ["x", "X LOC", 22], ["y", "Y LOC", 22], ["size", "SIZE", 46]] as const).map(([key, header, width]) => ({ key, header, width })),
    rows,
  };
  return { table, tags, rows, origin };
}

export interface DrawingToolsContext {
  doc(): Document;
  drawingTab(key: unknown): { tab?: Tab; drawing?: DrawingData; error?: string };
  /** The server's hidden-line drawing of one sheet; absent without a kernel. */
  drawingViews?(drawing: unknown, sheet: string | null, sources: unknown[]): Promise<DrawingGeometry>;
  commit(op: Op, label: string, extra?: Record<string, unknown>): Promise<ToolResult>;
  newId(prefix: string): string;
  orderKeyBetween?(a: string | null, b: string | null): string;
  /** Title block values the renderer fills in from the part (name, material, part number, mass). */
  titleProps?(sheet: DrawingSheet): Promise<Record<string, string>>;
  /** The drawing kernel's display list of a sheet (printed texts per annotation). */
  displayList?(drawing: unknown, sheet: string, geometry: unknown, props: unknown): DisplayListIn;
  /** Moves a view with its attached annotations (projected children stay aligned). */
  moveView?(drawing: unknown, sheet: string, view: string, x: number, y: number): DrawingData;
  /** Moves overlapping annotations to clear spots. */
  arrange?(drawing: unknown, sheet: string, geometry: unknown, props: unknown, ids?: string[]): { drawing: DrawingData; moved: string[]; crowded: string[] };
  /** Item numbers by BOM part key from the BOM of `assembly` (or the document's first BOM); null without one. */
  bomItems?(assembly: string | null): Promise<Record<string, string> | null>;
  /** The solid parts (body ids) of a Component, to tell which part a single-body view shows. */
  solidsOf?(tab: string): Promise<string[]>;
}

/** Two opposite corners make a rectangle; three or more corners an outline. Null when it encloses nothing. */
export function outlineOf(points: unknown): P2[] | null {
  if (!Array.isArray(points) || points.some((p) => !Array.isArray(p) || p.length !== 2 || !p.every(Number.isFinite))) return null;
  const pts = points as P2[];
  const poly: P2[] = pts.length === 2 ? [[pts[0][0], pts[0][1]], [pts[1][0], pts[0][1]], [pts[1][0], pts[1][1]], [pts[0][0], pts[1][1]]] : pts;
  if (poly.length < 3) return null;
  let a = 0;
  for (let i = 0; i < poly.length; i++) {
    const [x0, y0] = poly[i];
    const [x1, y1] = poly[(i + 1) % poly.length];
    a += x0 * y1 - x1 * y0;
  }
  return Math.abs(a) > 1e-9 ? poly : null;
}

// ------------------------------------------------------------------ schema pieces

const TAB: JsonSchema = { type: "string", minLength: 1, description: "Drawing tab id or name (default the first drawing)" };
const SHEET: JsonSchema = { type: "string", minLength: 1, description: "Sheet id or name (default the first)" };
const VIEW: JsonSchema = { type: "string", minLength: 1, description: "View id on the sheet (get_drawing lists them)" };
const PT: JsonSchema = { type: "array", items: { type: "number" }, minItems: 2, maxItems: 2 };
const V3: JsonSchema = { type: "array", items: { type: "number" }, minItems: 3, maxItems: 3 };
const REF: JsonSchema = {
  type: "string",
  minLength: 1,
  description: "Model feature the annotation belongs to: face:<name>, edge:<name>, vertex:<id>, or datum:<letter> (a datum defined in the model with add_pmi). Not a page position: the annotation follows the feature when the model changes.",
};
const OFFSET: JsonSchema = { ...PT, description: "Where the callout sits relative to the feature, sheet mm [right, up] (default [15, 12])" };
const CAPTION: JsonSchema = { type: "string", enum: ["inline", "stacked"], description: "inline \"DETAIL A (4:1)\" or stacked \"DETAIL A\" over \"SCALE 4:1\" (ASME Y14.3); default inline" };
const SYMBOLS = ["position", "flatness", "straightness", "perpendicularity", "parallelism", "concentricity", "profile_surface", "profile_line", "circularity", "cylindricity", "angularity", "symmetry", "circular_runout", "total_runout"];
const MODIFIER: JsonSchema = { type: "string", enum: ["none", "mmc", "lmc", "rfs"], description: "Material condition: mmc Ⓜ, lmc Ⓛ" };
const HATCH: JsonSchema = {
  type: "object",
  properties: {
    pattern: { type: "string", enum: ["general", "steel", "bronze", "cross"], description: "general (ANSI31, ISO), steel (ANSI32), bronze (ANSI33), cross (ANSI37 plastic/rubber)" },
    angle: { type: "number", description: "Degrees from the sheet's x axis (default 45)" },
    spacing: { type: "number", exclusiveMinimum: 0, description: "Sheet mm between lines (default 2.5)" },
  },
  additionalProperties: false,
};
const TOLERANCE: JsonSchema = {
  type: "object",
  properties: {
    type: { type: "string", enum: ["none", "symmetric", "deviation", "limits", "fit", "basic", "reference"], description: "symmetric ±value; deviation +upper/−lower; limits prints both sizes; fit an ISO 286 class such as H7; basic boxed (GD&T); reference in parentheses" },
    value: { type: "number", minimum: 0, description: "symmetric: the ± value, mm" },
    upper: { type: "number", description: "deviation or limits: upper deviation, mm (signed)" },
    lower: { type: "number", description: "deviation or limits: lower deviation, mm (signed, e.g. -0.05)" },
    fit: { type: "string", minLength: 1, description: "fit: e.g. H7, g6" },
    deviations: { type: "boolean", description: "fit: also print the class's ISO 286 deviations, \"⌀36 H7 (+0.025/0)\" (holes H, JS, D–G; shafts h, js, d–g, k, m, n, p; IT5–IT11; up to 500 mm). Other classes print bare" },
  },
  required: ["type"],
  additionalProperties: false,
};

const obj = (properties: Record<string, JsonSchema>, required: string[] = []): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;
const LETTERS = [..."ABCDEFGHJKLMNPRSTUVWXYZ"];
const REGION: JsonSchema = { type: "array", items: PT, description: "View-local model mm (as add_view_break's extent): two opposite corners for a rectangle, or three or more corners of an outline" };

const ORDER_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
/** Fractional-index key strictly between `a` and `b` (matches gc-core order::key_between). */
function fallbackOrderKeyBetween(a: string | null, b: string | null): string {
  const step = (lo: string, hi: string | null): string => {
    if (hi !== null) {
      let n = 0;
      while (n < hi.length && (n < lo.length ? lo[n] : "0") === hi[n]) n++;
      if (n > 0) return hi.slice(0, n) + step(lo.slice(n), hi.slice(n));
    }
    const da = lo.length ? Math.max(0, ORDER_DIGITS.indexOf(lo[0])) : 0;
    const db = hi && hi.length ? Math.max(0, ORDER_DIGITS.indexOf(hi[0])) : ORDER_DIGITS.length;
    if (db - da > 1) return ORDER_DIGITS[Math.ceil((da + db) / 2)];
    if (hi && hi.length > 1) return hi[0];
    return ORDER_DIGITS[da] + step(lo.slice(1), null);
  };
  return step(a ?? "", b);
}

/** Splits a single ("A") or compound ("A-B", "B-C") GD&T datum reference into its datum letters. */
function datumLettersOf(letter: string): string[] {
  return String(letter).toUpperCase().split("-").map((s) => s.trim()).filter(Boolean);
}

// ------------------------------------------------------------------ balloon geometry helpers

function polylineLength(pts: readonly P2[]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return len;
}

/** Midpoint matching gc-drawing's Feat::anchor for straight segments and curves. */
function polylineMidpoint(pts: readonly P2[]): P2 {
  if (!pts.length) return [0, 0];
  if (pts.length === 1) return pts[0];
  const a = pts[0], b = pts[pts.length - 1];
  const straightLen = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (straightLen > 1e-9) {
    const ux = (b[0] - a[0]) / straightLen, uy = (b[1] - a[1]) / straightLen;
    if (pts.every((p) => Math.abs((p[0] - a[0]) * uy - (p[1] - a[1]) * ux) <= 1e-5 * Math.max(1, straightLen))) {
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
  }
  const half = polylineLength(pts) / 2;
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const seg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (acc + seg >= half && seg > 1e-12) {
      const t = (half - acc) / seg;
      return [pts[i - 1][0] + t * (pts[i][0] - pts[i - 1][0]), pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1])];
    }
    acc += seg;
  }
  return pts[Math.floor(pts.length / 2)];
}

function pointSegDist(p: P2, a: P2, b: P2): number {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1]);
  const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

function nearAnyPolyline(p: P2, lines: readonly P2[][] | undefined, tol: number): boolean {
  if (!lines?.length) return false;
  for (const pl of lines) {
    for (let i = 1; i < pl.length; i++) {
      if (pointSegDist(p, pl[i - 1], pl[i]) <= tol) return true;
    }
  }
  return false;
}

function pointInBox(p: P2, b: Box, eps = 0): boolean {
  return p[0] >= b[0][0] - eps && p[0] <= b[1][0] + eps && p[1] >= b[0][1] - eps && p[1] <= b[1][1] + eps;
}

function pointBoxDist(p: P2, b: Box): number {
  const dx = p[0] < b[0][0] ? b[0][0] - p[0] : p[0] > b[1][0] ? p[0] - b[1][0] : 0;
  const dy = p[1] < b[0][1] ? b[0][1] - p[1] : p[1] > b[1][1] ? p[1] - b[1][1] : 0;
  return Math.hypot(dx, dy);
}

function clampToBox(p: P2, b: Box): P2 {
  return [Math.max(b[0][0], Math.min(b[1][0], p[0])), Math.max(b[0][1], Math.min(b[1][1], p[1]))];
}

function pushOutOfBox(p: P2, b: Box, clear: number): P2 {
  if (pointBoxDist(p, b) >= clear) return p;
  const exp: Box = [[b[0][0] - clear, b[0][1] - clear], [b[1][0] + clear, b[1][1] + clear]];
  const dl = p[0] - exp[0][0], dr = exp[1][0] - p[0], db = p[1] - exp[0][1], dt = exp[1][1] - p[1];
  const m = Math.min(dl, dr, db, dt);
  if (m === dl) return [exp[0][0], p[1]];
  if (m === dr) return [exp[1][0], p[1]];
  if (m === db) return [p[0], exp[0][1]];
  return [p[0], exp[1][1]];
}

function segmentsProperlyIntersect(a: P2, b: P2, c: P2, d: P2): boolean {
  const orient = (p: P2, q: P2, r: P2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const o1 = orient(a, b, c), o2 = orient(a, b, d), o3 = orient(c, d, a), o4 = orient(c, d, b);
  return ((o1 > 1e-6 && o2 < -1e-6) || (o1 < -1e-6 && o2 > 1e-6)) && ((o3 > 1e-6 && o4 < -1e-6) || (o3 < -1e-6 && o4 > 1e-6));
}

function segmentIntersectsBox(a: P2, b: P2, box: Box): boolean {
  if (pointInBox(a, box) || pointInBox(b, box)) return true;
  const corners: P2[] = [[box[0][0], box[0][1]], [box[1][0], box[0][1]], [box[1][0], box[1][1]], [box[0][0], box[1][1]]];
  for (let i = 0; i < 4; i++) {
    if (segmentsProperlyIntersect(a, b, corners[i], corners[(i + 1) % 4])) return true;
  }
  return false;
}

// ------------------------------------------------------------------ geometry helpers

/** `face:x` → `{face: "x"}` (a model datum is a face target named `datum:A`). */
export function targetOf(ref: string): { target: Json } | { error: string } {
  const m = /^(face|edge|vertex|datum):(.+)$/.exec(ref.trim());
  if (!m) return { error: `ref ${show(ref)}: expected face:<name>, edge:<name>, vertex:<id> or datum:<letter>` };
  const [, kind, name] = m;
  if (kind === "datum") return { target: { face: `datum:${name}` } };
  return { target: { [kind]: name } };
}

/** Whether a target is in a view's geometry (as drawn by the kernel). */
export function findTarget(g: ViewGeo | undefined, target: Json): boolean {
  if (!g) return false;
  if (typeof target.face === "string") return (g.faces ?? []).some((f) => f.id === target.face);
  if (typeof target.edge === "string") return (g.edges ?? []).some(([id]) => id === target.edge) || (g.circles ?? []).some(([id]) => id === target.edge);
  return true;
}

/** Nearest names to suggest when a ref is not in the view. */
function suggestions(g: ViewGeo | undefined, target: Json): string[] {
  const want = String(target.face ?? target.edge ?? "").toLowerCase();
  const pool = typeof target.face === "string" ? (g?.faces ?? []).map((f) => `face:${f.id}`) : [...(g?.edges ?? []).map(([id]) => `edge:${id}`), ...(g?.circles ?? []).map(([id]) => `edge:${id}`)];
  const stem = want.split(/[./]/)[0];
  const near = pool.filter((n) => stem && n.toLowerCase().includes(stem));
  return [...new Set(near.length ? near : pool)].slice(0, 12).map((n) => n.replace(/^face:datum:/, "datum:"));
}

export function viewBounds(g: ViewGeo | undefined): [P2, P2] | null {
  if (!g) return null;
  if (g.bbox) return g.bbox;
  const pts = [...(g.visible ?? []).flat(), ...(g.edges ?? []).flatMap(([, p]) => p)];
  for (const [, c, r] of g.circles ?? []) pts.push([c[0] - r, c[1] - r], [c[0] + r, c[1] + r]);
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  return [[Math.min(...xs), Math.min(...ys)], [Math.max(...xs), Math.max(...ys)]];
}

/** A model edge's points in view-local mm: its polyline, or a circle's centre and a point on it. */
function edgeGeom(g: ViewGeo | undefined, name: string): { pts: P2[]; circle?: { c: P2; r: number } } | null {
  const e = g?.edges?.find(([id]) => id === name);
  if (e) return { pts: e[1] };
  const c = g?.circles?.find(([id]) => id === name);
  if (c) return { pts: [c[1]], circle: { c: c[1], r: c[2] } };
  return null;
}

const ISO_SIZES: Record<string, P2> = { a4: [297, 210], a3: [420, 297], a2: [594, 420], a1: [841, 594], a0: [1189, 841], ansi_a: [279.4, 215.9], ansi_b: [431.8, 279.4], ansi_c: [558.8, 431.8], ansi_d: [863.6, 558.8], ansi_e: [1117.6, 863.6] };

/** A sheet's width and height in mm, as the Drawing tab sizes it (model.ts sizeMm): landscape unless it says otherwise. */
export function sheetSize(s: DrawingSheet): P2 {
  const size = s.size as unknown;
  if (size && typeof size === "object") {
    const c = (size as { custom?: { w?: number; h?: number } }).custom;
    if (c && typeof c.w === "number" && typeof c.h === "number") return [c.w, c.h];
  }
  const wh: P2 = (typeof size === "string" && ISO_SIZES[size.toLowerCase()]) || [420, 297];
  return s.landscape === false ? [wh[1], wh[0]] : wh;
}

/** ISO 5455 preferred scales, largest first. */
export const PREFERRED_SCALES = [50, 20, 10, 5, 2, 1, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001];
/** 0.5 → "1:2", 2 → "2:1". */
export const scaleText = (s: number) => (s < 1 ? `1:${Math.round((1 / s) * 1000) / 1000}` : `${Math.round(s * 1000) / 1000}:1`);

/** ISO 5455 recommended scales (and their × 10ⁿ multiples). */
export function preferredScale(scale: number): boolean {
  if (!(scale > 0)) return false;
  const base = [1, 2, 5];
  for (let e = -4; e <= 3; e++) for (const b of base) if (Math.abs(scale - b * 10 ** e) < 1e-6 * Math.max(1, scale)) return true;
  return false;
}

// ------------------------------------------------------------------ sheet layout

type Box = [P2, P2];

/** A view's box on the sheet (mm from the lower left), from its drawn geometry. */
export function sheetBox(v: { position: P2; scale?: number }, g: ViewGeo | undefined): Box | null {
  const vb = viewBounds(g);
  if (!vb) return null;
  const sc = v.scale ?? 1;
  return [[v.position[0] + sc * vb[0][0], v.position[1] + sc * vb[0][1]], [v.position[0] + sc * vb[1][0], v.position[1] + sc * vb[1][1]]];
}

/** Every drawn view's box on a sheet. */
export function sheetBoxes(s: DrawingSheet, geo: DrawingGeometry): { id: string; b: Box }[] {
  return s.views.flatMap((v) => {
    const b = sheetBox(v, geo.views[v.id] as ViewGeo | undefined);
    return b ? [{ id: v.id, b }] : [];
  });
}

/** The drawing frame (inside the border) and the title block in its lower right, as the drawing kernel draws them (render/frame.rs). */
export function frameAndTitle(s: DrawingSheet, standard: unknown): { frame: Box; title: Box } {
  const [W, H] = sheetSize(s);
  const left = ["a4", "a3", "a2", "a1", "a0"].includes(String(s.size).toLowerCase()) ? 20 : 10;
  const frame: Box = [[left, 10], [W - 10, H - 10]];
  const rawCustom = (s.title_block as { custom?: unknown } | undefined)?.custom;
  const custom = Array.isArray(rawCustom) ? rawCustom.length : rawCustom && typeof rawCustom === "object" ? Object.keys(rawCustom).length : 0;
  const rows = Math.ceil(custom / 2) * 8;
  const [tw, th] = standard === "ansi" ? [178, 60 + rows] : [180, 46 + rows];
  return { frame, title: [[frame[1][0] - tw, frame[0][1]], [frame[1][0], frame[0][1] + th]] };
}

/** Bounding box of the sheet's revision table in the top-right corner when non-empty (matches render/frame.rs). */
export function revisionBox(s: DrawingSheet, standard: unknown): Box | null {
  const rows = s.revision_table;
  if (!rows?.length) return null;
  const { frame } = frameAndTitle(s, standard);
  const revW = 130; // widths [15, 70, 25, 20]
  const revH = 6 * (rows.length + 2);
  return [[frame[1][0] - revW, frame[1][1] - revH], [frame[1][0], frame[1][1]]];
}

/** Bounding box of a sheet table (`bom_table`: BOM, hole table, bend table, cut list). */
export function tableBox(a: Json): Box | null {
  if (a.type !== "bom_table" || !Array.isArray(a.position)) return null;
  const cols = Array.isArray(a.columns) ? (a.columns as { width?: number }[]) : [];
  const totalW = cols.reduce((sum, c) => sum + (typeof c.width === "number" ? c.width : 20), 0);
  const rows = Array.isArray(a.rows) ? a.rows.length : 0;
  const totalH = 6 * (rows + 1);
  if (totalW <= 0 || totalH <= 0) return null;
  const [px, py] = a.position as P2;
  const anchor = String(a.anchor ?? "top_left");
  const left = anchor.endsWith("right") ? px - totalW : px;
  const top = anchor.startsWith("bottom") ? py + totalH : py;
  return [[left, top - totalH], [left + totalW, top]];
}

export function tableBoxes(s: DrawingSheet, skipId?: string): { id: string; b: Box }[] {
  const out: { id: string; b: Box }[] = [];
  for (const a of (s.annotations ?? []) as Json[]) {
    if (skipId && a.id === skipId) continue;
    const b = tableBox(a);
    if (b) out.push({ id: String(a.id ?? "table"), b });
  }
  return out;
}

const boxesOverlap = (a: Box, b: Box, gap = 0) => a[0][0] < b[1][0] + gap && b[0][0] < a[1][0] + gap && a[0][1] < b[1][1] + gap && b[0][1] < a[1][1] + gap;

export type LayoutProblem = { code: string; views: string[]; annotations?: string[]; message: string };

type DisplayListLike = {
  items: { type: string; text?: string; pos?: P2; height?: number; a?: P2; b?: P2 }[];
  groups: { id: string; start: number; end: number }[];
};

const TABLE_OR_STATIC_ANN = new Set(["bom_table", "center_mark", "centerline", "bolt_circle"]);

/** A hole table's tag (note `ht_<view>_<tag>` beside its hole): meant to sit on its view, never moved off it. */
function holeTagView(s: DrawingSheet, a: { id: string; type: string }): string | null {
  if (a.type !== "note" || !a.id.startsWith("ht_")) return null;
  const table = s.annotations.find((t) => t.type === "bom_table" && t.id.startsWith("ht_") && a.id.startsWith(`${t.id}_`));
  return table ? table.id.slice(3) : null;
}

function annotationBoxes(s: DrawingSheet, dl?: DisplayListLike): { id: string; b: Box }[] {
  if (!dl) return [];
  const anns = new Map((s.annotations ?? []).map((a) => [a.id, a]));
  const out: { id: string; b: Box }[] = [];
  // Ordinate dimensions from one origin each print its "0" (and any shared feature's value) on the same spot:
  // one label on the sheet, so only the first that prints it counts it.
  const ordinateLabels = new Set<string>();
  for (const g of dl.groups) {
    const a = anns.get(g.id);
    if (!a || TABLE_OR_STATIC_ANN.has(a.type)) continue;
    const ordinate = a.type === "dimension" && (a.kind as { type?: string } | undefined)?.type === "ordinate";
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = g.start; i < g.end; i++) {
      const it = dl.items[i];
      if (!it || it.type !== "text" || !it.pos || !it.text) continue;
      if (ordinate) {
        const key = `${it.text}@${it.pos[0].toFixed(2)},${it.pos[1].toFixed(2)}`;
        if (ordinateLabels.has(key)) continue;
        ordinateLabels.add(key);
      }
      const h = it.height ?? 3.5;
      const w = it.text.length * h * 0.62;
      x0 = Math.min(x0, it.pos[0] - w * 0.1);
      x1 = Math.max(x1, it.pos[0] + w * 0.95);
      y0 = Math.min(y0, it.pos[1] - h * 0.6);
      y1 = Math.max(y1, it.pos[1] + h * 0.6);
    }
    if (Number.isFinite(x0)) out.push({ id: g.id, b: [[x0, y0], [x1, y1]] });
  }
  return out;
}

/**
 * Overlaps and off-frame items on a sheet: views, tables (BOM/bend/cut-list/hole),
 * revision table, title block, and (when a display list is supplied) annotations.
 * Each finding names the views/annotations so callers can move or arrange them.
 */
export function layoutProblems(s: DrawingSheet, geo: DrawingGeometry, standard: unknown, dl?: DisplayListLike): LayoutProblem[] {
  const out: LayoutProblem[] = [];
  const boxes = sheetBoxes(s, geo);
  const { frame, title } = frameAndTitle(s, standard);
  const rev = revisionBox(s, standard);
  const tables = tableBoxes(s);
  for (const { id, b } of boxes) {
    if (b[0][0] < frame[0][0] - 0.5 || b[0][1] < frame[0][1] - 0.5 || b[1][0] > frame[1][0] + 0.5 || b[1][1] > frame[1][1] + 0.5) out.push({ code: "view_off_frame", views: [id], message: `${id} runs past the drawing frame.` });
    if (boxesOverlap(b, title, -1)) out.push({ code: "view_on_title_block", views: [id], message: `${id} overlaps the title block.` });
    if (rev && boxesOverlap(b, rev, -1)) out.push({ code: "view_on_revision_table", views: [id], message: `${id} overlaps the revision table.` });
    for (const t of tables) {
      if (boxesOverlap(b, t.b, -1)) out.push({ code: "view_on_table", views: [id], annotations: [t.id], message: `${id} overlaps table ${t.id}.` });
    }
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      if (boxesOverlap(boxes[i].b, boxes[j].b, -2)) out.push({ code: "views_overlap", views: [boxes[i].id, boxes[j].id], message: `${boxes[i].id} and ${boxes[j].id} overlap.` });
    }
  }
  for (let i = 0; i < tables.length; i++) {
    const t = tables[i];
    if (t.b[0][0] < frame[0][0] - 0.5 || t.b[0][1] < frame[0][1] - 0.5 || t.b[1][0] > frame[1][0] + 0.5 || t.b[1][1] > frame[1][1] + 0.5) out.push({ code: "table_off_frame", views: [], annotations: [t.id], message: `Table ${t.id} runs past the drawing frame.` });
    if (boxesOverlap(t.b, title, -0.5)) out.push({ code: "table_on_title_block", views: [], annotations: [t.id], message: `Table ${t.id} overlaps the title block.` });
    if (rev && boxesOverlap(t.b, rev, -0.5)) out.push({ code: "table_on_revision_table", views: [], annotations: [t.id], message: `Table ${t.id} overlaps the revision table.` });
    for (let j = i + 1; j < tables.length; j++) {
      if (boxesOverlap(t.b, tables[j].b, -0.5)) out.push({ code: "tables_overlap", views: [], annotations: [t.id, tables[j].id], message: `Tables ${t.id} and ${tables[j].id} overlap.` });
    }
  }
  const annBoxes = annotationBoxes(s, dl);
  for (let i = 0; i < annBoxes.length; i++) {
    const a = annBoxes[i];
    if (boxesOverlap(a.b, title, -0.2)) out.push({ code: "annotation_on_title_block", views: [], annotations: [a.id], message: `${a.id} overlaps the title block.` });
    if (rev && boxesOverlap(a.b, rev, -0.2)) out.push({ code: "annotation_on_revision_table", views: [], annotations: [a.id], message: `${a.id} overlaps the revision table.` });
    const tagOf = holeTagView(s, { id: a.id, type: s.annotations.find((x) => x.id === a.id)?.type ?? "" });
    for (const v of boxes) {
      if (v.id === tagOf) continue;
      if (boxesOverlap(a.b, v.b, -0.5)) out.push({ code: "annotation_on_view", views: [v.id], annotations: [a.id], message: `${a.id} overlaps view ${v.id}.` });
    }
    for (const t of tables) {
      if (boxesOverlap(a.b, t.b, -0.2)) out.push({ code: "annotation_on_table", views: [], annotations: [a.id, t.id], message: `${a.id} overlaps table ${t.id}.` });
    }
    for (let j = i + 1; j < annBoxes.length; j++) {
      if (boxesOverlap(a.b, annBoxes[j].b, -0.2)) out.push({ code: "annotations_overlap", views: [], annotations: [a.id, annBoxes[j].id], message: `${a.id} and ${annBoxes[j].id} overlap.` });
    }
  }
  return out;
}

/**
 * Where a view whose drawn bounds (view-local model mm) are `vb` can go at
 * `scale`: a centre inside the frame, clear of the title block, revision table,
 * tables and every other view by `gap` mm (room for dimensions and captions),
 * as near `prefer` as there is room. Null when it fits nowhere.
 */
export function freePosition(s: DrawingSheet, geo: DrawingGeometry, standard: unknown, skip: string, vb: Box, scale: number, prefer: P2, gap = 12): P2 | null {
  const { frame, title } = frameAndTitle(s, standard);
  const rev = revisionBox(s, standard);
  const tables = tableBoxes(s, skip).map((t) => t.b);
  const others = [...sheetBoxes(s, geo).filter((x) => x.id !== skip).map((x) => x.b), ...tables];
  const [lo, hi] = [[vb[0][0] * scale, vb[0][1] * scale], [vb[1][0] * scale, vb[1][1] * scale]];
  const inset = 6;
  const STEP = 2.5;
  let best: { d: number; p: P2 } | null = null;
  for (let y = frame[0][1] + inset - lo[1]; y + hi[1] <= frame[1][1] - inset; y += STEP) {
    for (let x = frame[0][0] + inset - lo[0]; x + hi[0] <= frame[1][0] - inset; x += STEP) {
      const r: Box = [[x + lo[0], y + lo[1]], [x + hi[0], y + lo[1]]];
      r[1][1] = y + hi[1];
      // A caption sits under the view: keep its line clear too.
      const withCaption: Box = [[r[0][0], r[0][1] - 10], r[1]];
      if (boxesOverlap(withCaption, title, 3) || (rev && boxesOverlap(withCaption, rev, 3)) || others.some((b) => boxesOverlap(withCaption, b, gap))) continue;
      const d = Math.hypot(x - prefer[0], y - prefer[1]);
      if (!best || d < best.d) best = { d, p: [round(x, 2), round(y, 2)] };
    }
  }
  return best?.p ?? null;
}

/** Clear position + anchor for a sheet table (`bom_table`), avoiding views, title block, revision table and other tables. */
export function freeTablePosition(
  s: DrawingSheet,
  geo: DrawingGeometry,
  standard: unknown,
  size: P2,
  skipId?: string,
): { position: P2; anchor: "top_left" | "top_right" | "bottom_left" | "bottom_right" } | null {
  const { frame, title } = frameAndTitle(s, standard);
  const rev = revisionBox(s, standard);
  const obstacles = [title, ...(rev ? [rev] : []), ...sheetBoxes(s, geo).map((x) => x.b), ...tableBoxes(s, skipId).map((t) => t.b)];
  const [w, h] = size;
  const fits = (box: Box) =>
    box[0][0] >= frame[0][0] - 0.1 && box[0][1] >= frame[0][1] - 0.1 && box[1][0] <= frame[1][0] + 0.1 && box[1][1] <= frame[1][1] + 0.1 &&
    !obstacles.some((o) => boxesOverlap(box, o, 3));
  const revY = rev ? rev[0][1] - 4 : frame[1][1];
  const candidates: { position: P2; anchor: "top_left" | "top_right" | "bottom_left" | "bottom_right"; box: Box }[] = [
    { position: [frame[1][0], revY], anchor: "top_right", box: [[frame[1][0] - w, revY - h], [frame[1][0], revY]] },
    { position: [frame[0][0] + 4, frame[1][1] - 4], anchor: "top_left", box: [[frame[0][0] + 4, frame[1][1] - 4 - h], [frame[0][0] + 4 + w, frame[1][1] - 4]] },
    { position: [frame[0][0] + 4, frame[0][1] + 4], anchor: "bottom_left", box: [[frame[0][0] + 4, frame[0][1] + 4], [frame[0][0] + 4 + w, frame[0][1] + 4 + h]] },
    { position: [frame[1][0] - w, title[1][1] + 4], anchor: "bottom_left", box: [[frame[1][0] - w, title[1][1] + 4], [frame[1][0], title[1][1] + 4 + h]] },
  ];
  for (const c of candidates) if (fits(c.box)) return { position: [round(c.position[0], 2), round(c.position[1], 2)], anchor: c.anchor };
  const p = freePosition(s, geo, standard, skipId ?? "", [[0, -h], [w, 0]], 1, [frame[1][0] - w, revY], 4);
  return p ? { position: p, anchor: "top_left" } : null;
}

// ------------------------------------------------------------------ the tools

export function drawingTools(ctx: DrawingToolsContext): ToolDef[] {
  const need = (): string | null => (ctx.drawingViews ? null : "Drawings need a Thrivima server with a geometry kernel.");

  /** A drawing tab and one of its sheets. */
  function open(args: Json): { tab: Tab; drawing: DrawingData; sheet: DrawingSheet } | { error: string } {
    const { tab, drawing, error } = ctx.drawingTab(args.tab);
    if (!tab || !drawing) return { error: `tab: ${error ?? "no drawing"}` };
    const sk = typeof args.sheet === "string" ? args.sheet.toLowerCase() : null;
    const sheet = sk ? drawing.sheets.find((s) => s.id.toLowerCase() === sk || (s.name ?? "").toLowerCase() === sk) : drawing.sheets[0];
    if (!sheet) return { error: `sheet: ${sk ? `no sheet ${show(args.sheet)}` : `${tab.name} has no sheet`}; sheets: ${drawing.sheets.map((s) => s.name || s.id).join(", ") || "none"}` };
    return { tab, drawing, sheet: { ...sheet, views: sheet.views ?? [], annotations: sheet.annotations ?? [] } };
  }
  const withSheet = (d: DrawingData, next: DrawingSheet): DrawingData => ({ ...d, sheets: d.sheets.map((s) => (s.id === next.id ? next : s)) });
  async function geometry(d: DrawingData, next: DrawingSheet): Promise<DrawingGeometry> {
    return ctx.drawingViews!(withSheet(d, next), next.id, []);
  }
  const save = (tab: Tab, next: DrawingSheet, label: string, extra: Record<string, unknown> = {}) =>
    ctx.commit({ op: "set_entry", tab: tab.id, collection: "sheets", id: next.id, value: next } as Op, label, extra);
  const viewIds = (s: DrawingSheet) => s.views.map((v) => v.id).join(", ") || "none";
  const nextLabel = (s: DrawingSheet) => {
    const used = new Set(s.views.map((v) => String(v.kind.label ?? "")));
    return LETTERS.find((c) => !used.has(c)) ?? "Z";
  };
  async function guarded(f: () => Promise<ToolResult>): Promise<ToolResult> {
    const reason = need();
    if (reason) return { ok: false, error: reason };
    try {
      return await f();
    } catch (e) {
      return { ok: false, error: `Nothing was saved: ${e instanceof Error ? e.message : String(e)}` };
    }
  }
  /** A new view's place: the free spot nearest where it was put, or a warning when there is none. */
  function place(sheet: DrawingSheet, geo: DrawingGeometry, d: DrawingData, id: string, g: ViewGeo | undefined, scale: number, prefer: P2): { position?: P2; warning?: string } {
    const vb = viewBounds(g);
    if (!vb) return {};
    const p = freePosition(sheet, geo, d.standard, id, vb, scale, prefer);
    return p ? { position: p } : { warning: "No free space on the sheet for this view at this scale; it may overlap others. Lower its scale, move views with edit_drawing_view, or add a sheet." };
  }
  /** The base view a view is drawn from: its own source, or its parent's, all the way up. */
  function baseOf(sheet: DrawingSheet, viewId: string): (Json & { tab: string; part?: string | null; configuration?: string | null }) | null {
    const seen = new Set<string>();
    let v = sheet.views.find((x) => x.id === viewId);
    while (v && !seen.has(v.id)) {
      seen.add(v.id);
      if (v.kind.type === "base") return (v.kind.source as Json & { tab: string }) ?? null;
      const parent = v.kind.parent;
      v = sheet.views.find((x) => x.id === parent);
    }
    return null;
  }
  const isAssemblyView = (sheet: DrawingSheet, viewId: string) => {
    const src = baseOf(sheet, viewId);
    return !!src && ctx.doc().tabs[src.tab]?.kind.type === "assembly";
  };
  const instancesOf = (tab: string) => ((ctx.doc().tabs[tab]?.kind as { collections?: Record<string, Json> } | undefined)?.collections?.instances as Record<string, AsmInstanceLite> | undefined);
  const areasOut = (a: SectionArea[] | undefined) => (a ?? []).map((x) => ({ body: x.body || null, area_mm2: round(x.area, 2), outer_loops: x.outer, holes: x.holes, closed: x.closed }));

  /** Draws the sheet with an annotation added and checks its model reference resolved in its view. */
  async function addAttached(
    o: { tab: Tab; drawing: DrawingData; sheet: DrawingSheet },
    viewId: string,
    target: Json,
    ann: Json & { id: string; type: string },
    label: string,
    autoArrange = false,
  ): Promise<ToolResult> {
    let next: DrawingSheet = { ...o.sheet, annotations: [...o.sheet.annotations, ann] };
    const geo = await geometry(o.drawing, next);
    const g = geo.views[viewId] as ViewGeo | undefined;
    if (!findTarget(g, target)) {
      const near = suggestions(g, target);
      return { ok: false, error: `${show(target.face ?? target.edge)} is not visible in view ${viewId}. Nothing was saved.${near.length ? ` In this view: ${near.join(", ")}` : ""}` };
    }
    const props = (ctx.arrange || ctx.displayList) ? ((await ctx.titleProps?.(next).catch(() => ({} as Record<string, string>))) ?? {}) : {};
    if (autoArrange && ctx.arrange) {
      const arr = ctx.arrange(withSheet(o.drawing, next), next.id, geo.views, props, [ann.id]);
      const arranged = arr.drawing.sheets.find((s) => s.id === next.id);
      if (arranged) next = { ...arranged, ...(next.order && !arranged.order ? { order: next.order } : {}), views: arranged.views ?? [], annotations: arranged.annotations ?? [] };
    }
    const dl = ctx.displayList?.(withSheet(o.drawing, next), next.id, geo.views, props);
    const probs = layoutProblems(next, geo, o.drawing.standard, dl);
    return save(o.tab, next, label, {
      annotation: { id: ann.id, type: ann.type, view: viewId, target },
      ...(probs.length ? { layout_warnings: probs.map((p) => p.message) } : {}),
    });
  }

  return [
    {
      name: "add_section_view",
      description:
        "Add a section view cut by a model plane (point + normal or named plane) OR by a cutting line / stepped / aligned path on the parent view (path: 2+ view-local [x, y] mm points; 3+ for stepped offset or aligned sections). The cut faces are capped per body and hatched. Returns each body's material area.",
      parameters: obj({
        tab: TAB, sheet: SHEET,
        parent: { ...VIEW, description: "The view the cutting-plane line is drawn on" },
        point: { ...V3, description: "A point on the cutting plane, model mm" },
        normal: { ...V3, description: "The plane's normal: the direction of sight" },
        plane: { type: "string", minLength: 1, description: "Or a named plane: a plane feature's name or id, or a datum letter" },
        path: { type: "array", items: PT, minItems: 2, maxItems: 24, description: "Or cutting path corners in parent view-local model mm ([x, y][]): 2 points for straight, 3+ for stepped/offset, or aligned section" },
        aligned: { type: "boolean", description: "With 3+ path points: revolve the angled arm into the main section plane (ISO/ASME aligned section)" },
        half: { type: "boolean", description: "Half section view" },
        depth: { type: "number", exclusiveMinimum: 0, description: "Optional section depth behind the cutting plane (model mm)" },
        flip: { type: "boolean", description: "Look against the normal (or reverse path direction)" },
        label: { type: "string", minLength: 1, maxLength: 2, description: "Section letter (default the next free one)" },
        position: { ...PT, description: "Centre on the sheet, mm from the lower left (default: the free space nearest the right of the parent, clear of other views and the title block)" },
        scale: { type: "number", exclusiveMinimum: 0, description: "Default the parent's" },
        hatch: { ...HATCH, description: "Hatch for every body" },
        hatches: { type: "object", additionalProperties: HATCH, description: "Hatch per body id (\"*\" for the rest)" },
        uncut: { type: "array", items: { type: "string", minLength: 1 }, maxItems: 200, description: "Assembly sections: instances drawn whole, not cut or hatched (shafts, pins, screws, nuts, bearings cut along their length, by drawing convention). Instance ids from get_assembly; a sub-assembly's id leaves all its parts whole" },
        shaded: { type: "boolean", description: "Shaded with edges (faces filled in the part colours under the lines; default false)" },
        caption: CAPTION,
        caption_text: { type: "string", minLength: 1, maxLength: 80, description: "The caption under the view, in place of \"SECTION A-A\": e.g. \"A-A ( 2 : 1 )\"" },
      }, ["parent"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const parent = o.sheet.views.find((v) => v.id === args.parent);
        if (!parent) return { ok: false, error: `parent: no view ${show(args.parent)}; views: ${viewIds(o.sheet)}` };
        const hasPoint = Array.isArray(args.point) && Array.isArray(args.normal);
        const rawPath = Array.isArray(args.path) ? (args.path as P2[]) : null;
        if (!hasPoint && typeof args.plane !== "string" && !(rawPath && rawPath.length >= 2)) {
          return { ok: false, error: "Give the cutting plane (point and normal, or plane) or a 2+ point path in parent view-local model mm." };
        }
        const path = rawPath && args.flip ? [...rawPath].reverse() : rawPath;
        const used = new Set(o.sheet.views.map((v) => String(v.kind.label ?? "")));
        const label = typeof args.label === "string" ? args.label.toUpperCase() : nextLabel(o.sheet);
        if (used.has(label)) return { ok: false, error: `label: ${label} is already used on this sheet` };
        const hatches: Json = { ...((args.hatches as Json | undefined) ?? {}) };
        if (args.hatch) hatches["*"] = args.hatch;
        const id = ctx.newId("sec_");
        const scale = (args.scale as number | undefined) ?? parent.scale ?? 1;
        const planeSpec = hasPoint
          ? { point: args.point, normal: args.normal, ...(args.flip ? { flip: true } : {}) }
          : typeof args.plane === "string"
            ? { datum: args.plane, ...(args.flip ? { flip: true } : {}) }
            : undefined;
        const line: [P2, P2] = path ? [path[0], path[1]] : [[0, -1], [0, 1]];
        const view = {
          id,
          position: (args.position as P2 | undefined) ?? ([parent.position[0] + 130 * scale, parent.position[1]] as P2),
          scale,
          show_hidden: false,
          ...(args.shaded === true ? { shaded: true } : {}),
          ...(args.caption === "stacked" ? { caption: "stacked" } : {}),
          ...(typeof args.caption_text === "string" ? { label: args.caption_text } : {}),
          kind: {
            type: "section", parent: parent.id, line, depth: (args.depth as number | undefined) ?? null, label,
            ...(args.half ? { half: true } : {}),
            ...(path && path.length >= 3 ? { path } : {}),
            ...(args.aligned ? { aligned: true } : {}),
            ...(planeSpec ? { plane: planeSpec } : {}),
            ...(Object.keys(hatches).length ? { hatches } : {}),
            ...(Array.isArray(args.uncut) && args.uncut.length ? { uncut: args.uncut } : {}),
          },
        };
        const next: DrawingSheet = { ...o.sheet, views: [...o.sheet.views, view] };
        const geo = await geometry(o.drawing, next);
        const g = geo.views[id] as ViewGeo | undefined;
        if (!g?.hatch?.length) return { ok: false, error: "The plane does not cut the part: no material in the section. Nothing was saved." };
        let placed = args.position ? null : place(next, geo, o.drawing, id, g, scale, view.position);
        let note: string | undefined;
        // No room at the parent's scale, and no scale asked for: the next smaller preferred scale that fits.
        const vb = viewBounds(g);
        if (placed?.warning && args.scale === undefined && vb) {
          for (const s2 of PREFERRED_SCALES.filter((x) => x < scale - 1e-12 && x >= scale / 10 - 1e-12)) {
            const p = freePosition(next, geo, o.drawing.standard, id, vb, s2, view.position);
            if (p) {
              view.scale = s2;
              placed = { position: p };
              note = `Drawn at ${scaleText(s2)}, not the parent's ${scaleText(scale)}: there is no room for it at that scale. Its caption shows the scale.`;
              break;
            }
          }
        }
        if (placed?.position) view.position = placed.position;
        return save(o.tab, next, `Added section ${label}-${label} to ${o.tab.name}`, {
          view: { id, label, position: view.position, scale: view.scale, ...(args.shaded === true ? { shaded: true } : {}) },
          ...(note ? { note } : {}),
          ...(placed?.warning ? { layout_warning: placed.warning } : {}),
          cutting_line: g.cut_line ?? null,
          section_areas: areasOut(geo.section_areas?.[id]),
          ...(g.notes?.length ? { warnings: g.notes } : {}),
        });
      }),
    },
    {
      name: "add_detail_view",
      description:
        "Add a detail view: a circular (radius) or rectangular (shape rectangle, width and height) region of a parent view enlarged (scale 2 for 2:1, 4 for 4:1), with the circle or rectangle and letter drawn on the parent and the caption \"DETAIL A\" with its scale. Centre it on a model feature with on (face:, edge:, vertex:) so it follows the feature when the model changes; center is then an offset from it.",
      parameters: obj({
        tab: TAB, sheet: SHEET,
        parent: VIEW,
        on: { ...REF, description: "Feature to centre on: face:<name> (a hole's circle or the face centroid), edge:<name>, vertex:<id>" },
        center: { ...PT, description: "View-local model mm: the centre, or the offset from on" },
        shape: { type: "string", enum: ["circle", "rectangle"], description: "Region shape (default circle)" },
        radius: { type: "number", exclusiveMinimum: 0, description: "Circle radius, model mm" },
        width: { type: "number", exclusiveMinimum: 0, description: "Rectangle width, model mm" },
        height: { type: "number", exclusiveMinimum: 0, description: "Rectangle height, model mm" },
        scale: { type: "number", exclusiveMinimum: 0, description: "Sheet scale of the detail (4 = 4:1)" },
        label: { type: "string", minLength: 1, maxLength: 2 },
        boundary: { type: "boolean", description: "Draw the circular/rectangular boundary outline around the detail view (default true)" },
        shaded: { type: "boolean", description: "Shaded with edges (faces filled in the part colours under the lines; default false)" },
        position: { ...PT, description: "Centre on the sheet, mm from the lower left (default: free space near the parent)" },
        caption: CAPTION,
        caption_text: { type: "string", minLength: 1, maxLength: 80, description: "Optional caption under the detail view, in place of \"DETAIL A (4:1)\"" },
      }, ["parent", "scale"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const parent = o.sheet.views.find((v) => v.id === args.parent);
        if (!parent) return { ok: false, error: `parent: no view ${show(args.parent)}; views: ${viewIds(o.sheet)}` };
        let on: Json | undefined;
        if (typeof args.on === "string") {
          const t = targetOf(args.on);
          if ("error" in t) return { ok: false, error: `on: ${t.error}` };
          on = t.target;
        } else if (!Array.isArray(args.center)) return { ok: false, error: "Give on (a model feature) or center." };
        const rect = args.shape === "rectangle";
        if (rect && !(typeof args.width === "number" && typeof args.height === "number")) return { ok: false, error: "A rectangular detail needs width and height (model mm)." };
        if (!rect && typeof args.radius !== "number") return { ok: false, error: "radius: give the circle's radius (model mm), or shape rectangle with width and height." };
        const radius = rect ? Math.max(args.width as number, args.height as number) / 2 : (args.radius as number);
        const label = typeof args.label === "string" ? args.label.toUpperCase() : nextLabel(o.sheet);
        const id = ctx.newId("det_");
        const view = {
          id, position: (args.position as P2 | undefined) ?? ([parent.position[0] + 100, parent.position[1]] as P2), scale: args.scale as number, show_hidden: false,
          boundary: args.boundary !== false,
          ...(args.shaded === true ? { shaded: true } : {}),
          ...(args.caption === "stacked" ? { caption: "stacked" } : {}),
          ...(typeof args.caption_text === "string" ? { label: args.caption_text } : {}),
          kind: { type: "detail", parent: parent.id, center: (args.center as P2 | undefined) ?? [0, 0], radius, scale: args.scale, label, ...(on ? { on } : {}), ...(rect ? { rect: [args.width, args.height] } : {}) },
        };
        const next: DrawingSheet = { ...o.sheet, views: [...o.sheet.views, view] };
        const geo = await geometry(o.drawing, next);
        const parentGeo = geo.views[parent.id] as ViewGeo | undefined;
        if (on && !findTarget(parentGeo, on)) {
          const near = suggestions(parentGeo, on);
          return { ok: false, error: `on: ${show(args.on)} is not visible in ${parent.id}. Nothing was saved.${near.length ? ` In this view: ${near.join(", ")}` : ""}` };
        }
        if (!on) {
          const pb = viewBounds(parentGeo);
          const [cx, cy] = (args.center as P2 | undefined) ?? [0, 0];
          const [hw, hh] = rect ? [(args.width as number) / 2, (args.height as number) / 2] : [radius, radius];
          const region: Box = [[cx - hw, cy - hh], [cx + hw, cy + hh]];
          if (pb && !boxesOverlap(region, pb, 0)) {
            return { ok: false, error: `Detail region at [${cx}, ${cy}] lies outside parent view ${parent.id} bounds ([${round(pb[0][0], 1)}..${round(pb[1][0], 1)}, ${round(pb[0][1], 1)}..${round(pb[1][1], 1)}] model mm). Nothing was saved.` };
          }
        }
        const detailGeo = geo.views[id] as ViewGeo | undefined;
        if (detailGeo && !viewBounds(detailGeo)) {
          return { ok: false, error: `Detail region produced an empty view inside ${parent.id}; move center or increase radius/width/height. Nothing was saved.` };
        }
        const placed = args.position ? null : place(next, geo, o.drawing, id, detailGeo, args.scale as number, view.position);
        if (placed?.position) view.position = placed.position;
        return save(o.tab, next, `Added detail ${label} to ${o.tab.name}`, { view: { id, label, scale: args.scale, position: view.position, ...(args.shaded === true ? { shaded: true } : {}) }, ...(placed?.warning ? { layout_warning: placed.warning } : {}) });
      }),
    },
    {
      name: "edit_drawing_view",
      description:
        "Change a view on a drawing sheet: move it (position, or move_by), rescale it, show or hide its hidden lines, shade it (faces in the part colours under the lines) or draw it with lines only, crop it to a region (lines and annotations outside are left off; an empty crop removes it), explode an assembly view, or delete it. Moving takes the annotations attached to the view with it, and views projected from it stay aligned. A new scale also applies to the views projected from it unless with_children is false. delete needs confirmed: true, after the user agreed; a view that others are projected or cut from cannot be deleted before them. The result lists what still overlaps on the sheet (views on views, on the title block, past the frame).",
      parameters: obj({
        tab: TAB, sheet: SHEET, view: VIEW,
        position: { ...PT, description: "New centre on the sheet, mm from the lower left" },
        move_by: { ...PT, description: "Or move by [right, up] sheet mm" },
        scale: { type: "number", exclusiveMinimum: 0, description: "New scale (0.5 = 1:2)" },
        with_children: { type: "boolean", description: "Apply a new scale to the views projected from this one too (default true)" },
        show_hidden: { type: "boolean", description: "Draw hidden lines (dashed)" },
        shaded: { type: "boolean", description: "Shaded with edges (faces filled in the part colours under the lines), or false for lines only; setting shaded: true turns hidden lines off unless show_hidden is also given" },
        label: { type: "string", maxLength: 80, description: "Optional view title drawn below the view, e.g. 'FRONT VIEW', 'ISOMETRIC VIEW', 'EXPLODED VIEW', 'FORK' (pass \"\" to clear)" },
        crop: { ...REGION, description: "Keep only this region of the view, view-local model mm: two opposite corners for a rectangle, or three or more corners; [] removes the crop" },
        exploded: { type: "string", minLength: 1, description: "An assembly view (and the views drawn from it): \"all\" for every explode step, a number of steps (\"1.5\" plays half of the second), a step id (up to and including it), or \"none\" to show it assembled" },
        delete: { type: "boolean", description: "Delete the view and the annotations attached to it" },
        confirmed: { type: "boolean", description: "Required with delete: the user agreed" },
      }, ["view"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)} on ${o.sheet.name}; views: ${viewIds(o.sheet)}` };
        const onView = (a: Json) => {
          const att = a.attach as Json | undefined;
          const refs = Array.isArray(a.refs) ? (a.refs as Json[]) : [];
          return a.view === v.id || att?.view === v.id || refs.some((r) => r.view === v.id);
        };
        if (args.delete) {
          const kids = o.sheet.views.filter((x) => x.kind.parent === v.id).map((x) => x.id);
          if (kids.length) return { ok: false, error: `${kids.join(", ")} ${kids.length > 1 ? "are" : "is"} drawn from ${v.id}; delete ${kids.length > 1 ? "them" : "it"} first. Nothing was changed.` };
          const anns = o.sheet.annotations.filter(onView);
          if (args.confirmed !== true) return { ok: false, error: `This deletes view ${v.id}${anns.length ? ` and its ${anns.length} annotation${anns.length > 1 ? "s" : ""}` : ""}. Ask the user, then call again with confirmed: true.` };
          const next: DrawingSheet = { ...o.sheet, views: o.sheet.views.filter((x) => x.id !== v.id), annotations: o.sheet.annotations.filter((a) => !onView(a)) };
          return save(o.tab, next, `Deleted view ${v.id} from ${o.tab.name}`, { deleted: { view: v.id, annotations: anns.length } });
        }
        const hasMove = Array.isArray(args.position) || Array.isArray(args.move_by);
        const hasCrop = Array.isArray(args.crop);
        const hasExplode = typeof args.exploded === "string";
        const hasShade = typeof args.shaded === "boolean";
        const hasLabel = typeof args.label === "string";
        if (!hasMove && args.scale === undefined && typeof args.show_hidden !== "boolean" && !hasShade && !hasLabel && !hasCrop && !hasExplode) return { ok: false, error: "Say what to change: position, move_by, scale, show_hidden, shaded, label, crop, exploded or delete." };
        let d: DrawingData = o.drawing;
        let sheet: DrawingSheet = o.sheet;
        const changed: string[] = [];
        if (hasCrop || hasExplode || hasLabel) {
          const crop = hasCrop && (args.crop as unknown[]).length ? outlineOf(args.crop) : null;
          if (hasCrop && (args.crop as unknown[]).length && !crop) return { ok: false, error: "crop: give two opposite corners or three or more corners that enclose an area ([x, y] view-local model mm)." };
          if (hasExplode && !isAssemblyView(sheet, v.id)) return { ok: false, error: `exploded: ${v.id} does not show an assembly.` };
          const none = args.exploded === "none" || args.exploded === "assembled";
          const lbl = hasLabel ? (args.label as string).trim() : null;
          sheet = {
            ...sheet,
            views: sheet.views.map((x) => {
              if (x.id !== v.id) return x;
              const y: typeof x = { ...x };
              if (hasCrop) {
                if (crop) y.crop = crop;
                else delete y.crop;
              }
              if (hasExplode) {
                if (none) delete y.exploded;
                else y.exploded = args.exploded;
              }
              if (hasLabel) {
                if (lbl) y.label = lbl;
                else delete y.label;
              }
              return y;
            }),
          };
          if (hasCrop) changed.push(crop ? `cropped to ${crop.length === 4 && (args.crop as unknown[]).length === 2 ? "a rectangle" : `a ${crop.length}-corner outline`}` : "crop removed");
          if (hasExplode) changed.push(none ? "assembled" : `exploded ${args.exploded}`);
          if (hasLabel) changed.push(lbl ? `label ${show(lbl)}` : "label cleared");
          d = withSheet(d, sheet);
        }
        if (hasShade) {
          const turnOffHidden = args.shaded === true && args.show_hidden === undefined;
          sheet = {
            ...sheet,
            views: sheet.views.map((x) => {
              if (x.id !== v.id) return x;
              const y: typeof x = { ...x, shaded: args.shaded === true };
              if (turnOffHidden) y.show_hidden = false;
              return y;
            }),
          };
          changed.push(args.shaded ? "shaded" : "lines only");
          if (turnOffHidden) changed.push("hidden lines off");
          d = withSheet(d, sheet);
        }
        if (args.scale !== undefined || typeof args.show_hidden === "boolean") {
          const sc = args.scale as number | undefined;
          const ids = new Set([v.id, ...(sc !== undefined && args.with_children !== false ? sheet.views.filter((x) => x.kind.type === "projected" && x.kind.parent === v.id).map((x) => x.id) : [])]);
          sheet = {
            ...sheet,
            views: sheet.views.map((x) => {
              if (!ids.has(x.id)) return x;
              const y = { ...x };
              if (sc !== undefined) y.scale = sc;
              if (x.id === v.id && typeof args.show_hidden === "boolean") y.show_hidden = args.show_hidden;
              return y;
            }),
          };
          if (sc !== undefined) changed.push(`scale ${sc < 1 ? `1:${round(1 / sc, 3)}` : `${round(sc, 3)}:1`}${ids.size > 1 ? ` (with ${[...ids].filter((i) => i !== v.id).join(", ")})` : ""}`);
          if (typeof args.show_hidden === "boolean") changed.push(args.show_hidden ? "hidden lines shown" : "hidden lines off");
          d = withSheet(d, sheet);
        }
        if (hasMove) {
          const cur = sheet.views.find((x) => x.id === v.id)!.position;
          const to: P2 = Array.isArray(args.position) ? (args.position as P2) : [cur[0] + (args.move_by as P2)[0], cur[1] + (args.move_by as P2)[1]];
          if (ctx.moveView) {
            const origOrder = sheet.order;
            d = ctx.moveView(d, sheet.id, v.id, to[0], to[1]);
            sheet = { ...d.sheets.find((x) => x.id === sheet.id)! };
            sheet = { ...sheet, ...(origOrder && !sheet.order ? { order: origOrder } : {}), views: sheet.views ?? [], annotations: sheet.annotations ?? [] };
          } else {
            sheet = { ...sheet, views: sheet.views.map((x) => (x.id === v.id ? { ...x, position: to } : x)) };
            d = withSheet(d, sheet);
          }
          changed.push(`moved to [${round(to[0], 1)}, ${round(to[1], 1)}]`);
        }
        const geo = await geometry(d, sheet);
        if (!geo.views[v.id]) return { ok: false, error: `The kernel drew nothing for ${v.id} at this scale. Nothing was saved.` };
        const after = sheet.views.find((x) => x.id === v.id)!;
        const props = ctx.displayList ? (await ctx.titleProps?.(sheet)) ?? {} : {};
        const dl = ctx.displayList?.({ ...d, sheets: [sheet] }, sheet.id, geo.views, props);
        return save(o.tab, sheet, `Changed view ${v.id} on ${o.tab.name}: ${changed.join(", ")}`, {
          view: { id: v.id, position: after.position, scale: after.scale, show_hidden: after.show_hidden ?? null, shaded: !!after.shaded, ...(typeof after.label === "string" && after.label ? { label: after.label } : {}) },
          layout: layoutProblems(sheet, geo, d.standard, dl),
        });
      }),
    },
    {
      name: "get_drawing_layout",
      description:
        "Where everything sits on a drawing sheet, in sheet mm from the lower left: each view's box (as drawn, at its scale), the drawing frame, the title block, and what overlaps (views on views, on the title block, past the frame). Use it before placing or moving views with edit_drawing_view.",
      parameters: obj({ tab: TAB, sheet: SHEET }),
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const geo = await geometry(o.drawing, o.sheet);
        const { frame, title } = frameAndTitle(o.sheet, o.drawing.standard);
        const rev = revisionBox(o.sheet, o.drawing.standard);
        const r2 = (b: Box) => b.map((p) => p.map((x) => round(x, 1)));
        const boxes = new Map(sheetBoxes(o.sheet, geo).map((x) => [x.id, x.b]));
        const props = ctx.displayList ? (await ctx.titleProps?.(o.sheet)) ?? {} : {};
        const dl = ctx.displayList?.(o.drawing, o.sheet.id, geo.views, props);
        const problems = layoutProblems(o.sheet, geo, o.drawing.standard, dl);
        return {
          ok: true,
          sheet: {
            id: o.sheet.id,
            name: o.sheet.name,
            size: sheetSize(o.sheet),
            frame: r2(frame),
            title_block: r2(title),
            ...(rev ? { revision_table: r2(rev) } : {}),
          },
          views: o.sheet.views.map((v) => ({ id: v.id, kind: v.kind.type, ...(v.kind.label ? { label: v.kind.label } : {}), ...(v.kind.parent ? { parent: v.kind.parent } : {}), position: v.position, scale: v.scale ?? 1, box: boxes.has(v.id) ? r2(boxes.get(v.id)!) : null })),
          tables: tableBoxes(o.sheet).map((t) => ({ id: t.id, box: r2(t.b) })),
          annotations: o.sheet.annotations.length,
          problems,
          overlaps: problems,
        };
      }),
    },
    {
      name: "arrange_annotations",
      description:
        "Tidy a sheet's annotations, as the Drawing tab's Arrange does: dimensions, notes, balloons and tables that overlap each other, the views or the title block move to the nearest clear spot. Views do not move (edit_drawing_view moves them). Reports what moved and what is still crowded.",
      parameters: obj({ tab: TAB, sheet: SHEET }),
      mutates: true,
      run: (args) => guarded(async () => {
        if (!ctx.arrange) return { ok: false, error: "Arranging annotations needs a newer drawing kernel." };
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        if (!o.sheet.annotations.length) return { ok: true, summary: "No annotations to arrange", moved: [], crowded: [] };
        const geo = await geometry(o.drawing, o.sheet);
        const props = (await ctx.titleProps?.(o.sheet)) ?? {};
        // Tables the kernel leaves alone (a revision table grown into a bend or hole table, say) go first: each that
        // overlaps the title block, the revision table, a view or another table moves to a free spot (as
        // get_drawing_layout sees them), then the kernel clears the dimensions and notes around it.
        let pre: DrawingSheet = o.sheet;
        const tablesMoved: string[] = [];
        {
          const { title } = frameAndTitle(pre, o.drawing.standard);
          const rev = revisionBox(pre, o.drawing.standard);
          for (const t of tableBoxes(pre)) {
            const others = [title, ...(rev ? [rev] : []), ...sheetBoxes(pre, geo).map((x) => x.b), ...tableBoxes(pre, t.id).map((x) => x.b)];
            if (!others.some((b) => boxesOverlap(t.b, b, 0))) continue;
            const size: P2 = [t.b[1][0] - t.b[0][0], t.b[1][1] - t.b[0][1]];
            const spot = freeTablePosition(pre, geo, o.drawing.standard, size, t.id);
            if (!spot) continue;
            pre = { ...pre, annotations: pre.annotations.map((a) => (a.id === t.id ? { ...a, position: spot.position, anchor: spot.anchor } : a)) };
            tablesMoved.push(t.id);
          }
        }
        const r = ctx.arrange(withSheet(o.drawing, pre), o.sheet.id, geo.views, props);
        const arranged = r.drawing.sheets.find((x) => x.id === o.sheet.id);
        if (!arranged) return { ok: false, error: "The drawing kernel returned no sheet. Nothing was saved." };
        let next: DrawingSheet = { ...pre, ...arranged, views: arranged.views ?? [], annotations: arranged.annotations ?? [] };
        // Hole-table tags stay beside their holes: the kernel takes them for notes in the way.
        const before = new Map(o.sheet.annotations.map((a) => [a.id, a]));
        const tags = new Set(o.sheet.annotations.filter((a) => holeTagView(o.sheet, a)).map((a) => a.id));
        if (tags.size) {
          next = { ...next, annotations: next.annotations.map((a) => (tags.has(a.id) ? (before.get(a.id) ?? a) : a)) };
          r.moved = r.moved.filter((m) => !tags.has(m));
          r.crowded = r.crowded.filter((m) => !tags.has(m));
        }
        for (const t of tablesMoved) if (!r.moved.includes(t)) r.moved.push(t);
        if (!r.moved.length) return { ok: true, summary: "Nothing overlapped", moved: [], crowded: r.crowded };
        return save(o.tab, { ...next, ...(o.sheet.order && !next.order ? { order: o.sheet.order } : {}), views: next.views ?? [], annotations: next.annotations ?? [] }, `Arranged ${r.moved.length} annotation${r.moved.length > 1 ? "s" : ""} on ${o.tab.name}`, { moved: r.moved, crowded: r.crowded });
      }),
    },
    {
      name: "add_view_break",
      description:
        "Shorten a view of a long part: the band from..to (view-local model mm along the axis: horizontal = view x, vertical = view y) is cut out and both sides close up to a gap. Geometry is genuinely clipped, and dimensions across the break still read the true length. Run without from/to to get the view's extent first.",
      parameters: obj({
        tab: TAB, sheet: SHEET, view: VIEW,
        axis: { type: "string", enum: ["horizontal", "vertical"], description: "horizontal removes a band of x (default), vertical a band of y" },
        from: { type: "number" },
        to: { type: "number" },
        gap: { type: "number", minimum: 0, description: "Gap left on the sheet, mm (default 6)" },
        style: { type: "string", enum: ["zigzag", "straight", "curve"], description: "Break lines: zigzag (default), straight, curve (round bars)" },
      }, ["view"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const ext = viewBounds((await geometry(o.drawing, o.sheet)).views[v.id] as ViewGeo | undefined);
        const extent = ext && { x: [round(ext[0][0]), round(ext[1][0])], y: [round(ext[0][1]), round(ext[1][1])] };
        if (typeof args.from !== "number" || typeof args.to !== "number") return { ok: false, error: "Give from and to (view-local model mm).", view_extent: extent };
        const brk = { axis: (args.axis as string | undefined) ?? "horizontal", from: args.from, to: args.to, gap: (args.gap as number | undefined) ?? 6, style: (args.style as string | undefined) ?? "zigzag" };
        const next: DrawingSheet = { ...o.sheet, views: o.sheet.views.map((x) => (x.id === v.id ? { ...x, breaks: [...((x.breaks as Json[] | undefined) ?? []), brk] } : x)) };
        await geometry(o.drawing, next);
        return save(o.tab, next, `Broke view ${v.id} from ${args.from} to ${args.to}`, { break: brk, view_extent: extent });
      }),
    },
    {
      name: "add_broken_out_section",
      description:
        "Cut away a region of a view to show the inside: material inside the region is removed from the viewer's side down to a depth, and the faces the cut leaves are hatched. Give the depth in mm behind the part's nearest face, or depth_to a model feature (or point) in another view that sees the part from the side, so the cut follows it when the model changes; neither cuts half way through. Run without region to get the view's extent first.",
      parameters: obj({
        tab: TAB, sheet: SHEET, view: VIEW,
        region: REGION,
        depth: { type: "number", minimum: 0, description: "mm behind the part's nearest face (0 or absent: half way through)" },
        depth_to: {
          type: "object",
          properties: {
            view: { ...VIEW, description: "Another view, seeing the cut from the side" },
            ref: { ...REF, description: "A feature in that view the cut reaches: edge:<name> (a hole's circle, an edge) or vertex:<id>" },
            point: { ...PT, description: "Or a point in that view, view-local model mm" },
          },
          required: ["view"],
          additionalProperties: false,
          description: "The depth from a feature or point in another view",
        },
      }, ["view"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        if (v.kind.type !== "base" && v.kind.type !== "projected" && v.kind.type !== "auxiliary") return { ok: false, error: `${v.id} is a ${v.kind.type} view: a broken-out section goes on a base, projected or auxiliary view.` };
        const ext = viewBounds((await geometry(o.drawing, o.sheet)).views[v.id] as ViewGeo | undefined);
        const extent = ext && { x: [round(ext[0][0]), round(ext[1][0])], y: [round(ext[0][1]), round(ext[1][1])] };
        if (args.region === undefined) return { ok: false, error: "Give region (view-local model mm).", view_extent: extent };
        const region = outlineOf(args.region);
        if (!region) return { ok: false, error: "region: give two opposite corners or three or more corners that enclose an area.", view_extent: extent };
        let to: Json | null = null;
        const dt = args.depth_to as Json | undefined;
        if (dt) {
          const other = o.sheet.views.find((x) => x.id === dt.view);
          if (!other || other.id === v.id) return { ok: false, error: `depth_to.view: give another view on the sheet; views: ${viewIds(o.sheet)}` };
          if (typeof dt.ref === "string") {
            const t = targetOf(dt.ref);
            if ("error" in t) return { ok: false, error: `depth_to.ref: ${t.error}` };
            if (typeof t.target.face === "string") return { ok: false, error: "depth_to.ref: use an edge or a vertex (a face has no single depth)." };
            to = { view: other.id, target: t.target };
          } else if (Array.isArray(dt.point)) to = { view: other.id, target: { point: dt.point } };
          else return { ok: false, error: "depth_to: give ref or point." };
        }
        const cut: Json = { region, depth: typeof args.depth === "number" ? args.depth : 0, ...(to ? { to } : {}) };
        const next: DrawingSheet = { ...o.sheet, views: o.sheet.views.map((x) => (x.id === v.id ? { ...x, broken_out: [...((x.broken_out as Json[] | undefined) ?? []), cut] } : x)) };
        const geo = await geometry(o.drawing, next);
        const g = geo.views[v.id] as ViewGeo | undefined;
        if (to && !findTarget(geo.views[String(to.view)] as ViewGeo | undefined, to.target as Json)) {
          const near = suggestions(geo.views[String(to.view)] as ViewGeo | undefined, to.target as Json);
          return { ok: false, error: `depth_to.ref: ${show(dt?.ref)} is not visible in ${String(to.view)}. Nothing was saved.${near.length ? ` In that view: ${near.join(", ")}` : ""}` };
        }
        if (!g?.hatch?.length) return { ok: false, error: "The region cuts no material at that depth: nothing would show. Check the region against view_extent. Nothing was saved.", view_extent: extent };
        return save(o.tab, next, `Added a broken-out section to ${v.id}`, {
          broken_out: cut,
          section_areas: areasOut(geo.section_areas?.[v.id]),
          ...(g.notes?.length ? { warnings: g.notes } : {}),
        });
      }),
    },
    {
      name: "add_balloons",
      description:
        "Put a numbered balloon on every part a view shows (an assembly view, or a view of a Component with several parts), on its outermost edge so the leaders stay short. Numbers come from the assembly's BOM tab when there is one, so the drawing and the parts list agree; parts that already have a balloon on the sheet are skipped.",
      parameters: obj({ tab: TAB, sheet: SHEET, view: VIEW }, ["view"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const src = baseOf(o.sheet, v.id);
        if (!src) return { ok: false, error: `${v.id} is not drawn from a part or an assembly.` };
        const asm = ctx.doc().tabs[src.tab]?.kind.type === "assembly" ? src.tab : null;
        const solids = !asm && !src.part && ctx.solidsOf ? await ctx.solidsOf(src.tab) : [];
        const partOf = (viewId: string, target: Json): { key: string; name: string; instance: string } | null => {
          const s = baseOf(o.sheet, viewId);
          if (!s) return null;
          if (ctx.doc().tabs[s.tab]?.kind.type === "assembly") return assemblyPartOf(instancesOf, s.tab, target);
          const edge = typeof target.edge === "string" ? target.edge : null;
          const part = s.part ?? (edge?.includes("/") ? edge.slice(0, edge.indexOf("/")) : s.tab === src.tab && solids.length === 1 ? solids[0] : null);
          return part ? { key: `${s.tab}:${part}${s.configuration ? `@${s.configuration}` : ""}`, name: part, instance: part } : null;
        };
        const geo = await geometry(o.drawing, o.sheet);
        const g = geo.views[v.id] as ViewGeo | undefined;
        const vb = viewBounds(g);
        if ((!g?.edges?.length && !g?.circles?.length) || !vb) return { ok: false, error: `The kernel drew no edges in ${v.id}.` };
        const sc = v.scale ?? 1;
        const toSheet = (p: P2): P2 => [v.position[0] + sc * p[0], v.position[1] + sc * p[1]];
        const c: P2 = [(vb[0][0] + vb[1][0]) / 2, (vb[0][1] + vb[1][1]) / 2];
        const reach = Math.max(1e-3, Math.hypot(vb[1][0] - vb[0][0], vb[1][1] - vb[0][1]) / 2);

        // 1. Collect per-instance geometry & bounding boxes (first occurrence per edge id matches gc-drawing's resolve).
        type EdgeCand = { edge: string; key: string; name: string; instance: string; mid: P2; len: number; hidden: boolean };
        const circleById = new Map<string, [P2, number]>();
        for (const [cid, center, r] of g.circles ?? []) if (!circleById.has(cid)) circleById.set(cid, [center, r]);
        const seenEdges = new Set<string>();
        const candidates: EdgeCand[] = [];
        const instBoxes = new Map<string, Box>();
        const expandBox = (inst: string, p: P2) => {
          const cur = instBoxes.get(inst);
          if (!cur) instBoxes.set(inst, [[p[0], p[1]], [p[0], p[1]]]);
          else {
            if (p[0] < cur[0][0]) cur[0][0] = p[0];
            if (p[1] < cur[0][1]) cur[0][1] = p[1];
            if (p[0] > cur[1][0]) cur[1][0] = p[0];
            if (p[1] > cur[1][1]) cur[1][1] = p[1];
          }
        };
        const visTol = Math.max(0.05, reach * 1e-3);
        const hasVisibilityLists = Boolean(g.visible?.length || g.hidden?.length);
        for (const [edge, pts] of g.edges ?? []) {
          if (!pts.length || seenEdges.has(edge)) continue;
          seenEdges.add(edge);
          const part = partOf(v.id, { edge });
          if (!part) continue;
          for (const p of pts) expandBox(part.instance, p);
          const circ = circleById.get(edge);
          const mid: P2 = circ ? circ[0] : polylineMidpoint(pts);
          const len = circ ? 2 * Math.PI * circ[1] : polylineLength(pts);
          const onHidden = hasVisibilityLists && !circ && nearAnyPolyline(mid, g.hidden, visTol);
          const onVisible = hasVisibilityLists && !circ && nearAnyPolyline(mid, g.visible, visTol);
          candidates.push({ edge, key: part.key, name: part.name, instance: part.instance, mid, len, hidden: onHidden && !onVisible });
        }
        for (const [edge, center, r] of g.circles ?? []) {
          if (seenEdges.has(edge)) continue;
          seenEdges.add(edge);
          const part = partOf(v.id, { edge });
          if (!part) continue;
          expandBox(part.instance, [center[0] - r, center[1] - r]);
          expandBox(part.instance, [center[0] + r, center[1] + r]);
          candidates.push({ edge, key: part.key, name: part.name, instance: part.instance, mid: center, len: 2 * Math.PI * r, hidden: false });
        }

        // Pick the best non-occluded, visible silhouette edge per distinct part (strictly belonging to that part's instance).
        const instEntries = [...instBoxes.entries()];
        const best = new Map<string, { edge: string; name: string; mid: P2; score: number }>();
        for (const cand of candidates) {
          const myBox = instBoxes.get(cand.instance)!;
          const myCenter: P2 = [(myBox[0][0] + myBox[1][0]) / 2, (myBox[0][1] + myBox[1][1]) / 2];
          const mySpan = Math.max(myBox[1][0] - myBox[0][0], myBox[1][1] - myBox[0][1], 1);
          let occludedBy = 0;
          for (const [otherInst, otherBox] of instEntries) {
            if (otherInst !== cand.instance && pointInBox(cand.mid, otherBox, -1e-4)) occludedBy++;
          }
          const dCenter = Math.hypot(cand.mid[0] - c[0], cand.mid[1] - c[1]);
          const dInst = Math.hypot(cand.mid[0] - myCenter[0], cand.mid[1] - myCenter[1]);
          // Prefer edges facing outward along the part's displacement from view center.
          const icDx = myCenter[0] - c[0], icDy = myCenter[1] - c[1];
          const icLen = Math.hypot(icDx, icDy);
          const outwardProj = icLen > 1e-3 ? ((cand.mid[0] - myCenter[0]) * icDx + (cand.mid[1] - myCenter[1]) * icDy) / icLen : 0;
          const lenBonus = Math.min(1, cand.len / 5) * 0.15 * reach;
          const score = (cand.hidden ? -1e6 : 0) - occludedBy * 1e4 + dCenter + outwardProj * 0.6 + (dInst / mySpan) * 0.25 * reach + lenBonus;
          const prev = best.get(cand.key);
          if (!prev || score > prev.score) best.set(cand.key, { edge: cand.edge, name: cand.name, mid: cand.mid, score });
        }
        if (!best.size) return { ok: false, error: `${v.id} shows one part only, or parts that cannot be told apart: balloon a view of an assembly or of a Component with several parts.` };

        const balloonKey = (a: Json): string | null => {
          const at = a.attach as { view?: string; target?: Json } | undefined;
          return at?.view && at.target ? (partOf(at.view, at.target)?.key ?? null) : null;
        };
        const existing = o.sheet.annotations.filter((a) => a.type === "balloon");
        const done = new Set(existing.map(balloonKey).filter((k): k is string => !!k));
        const items = (await ctx.bomItems?.(asm)) ?? null;
        const itemOf = (key: string) => items?.[key] ?? Object.entries(items ?? {}).find(([k]) => k.startsWith(`${key}@`))?.[1];
        let next = Math.max(0, ...existing.map((a) => Number.parseInt(String(a.item), 10)).filter(Number.isFinite), ...Object.values(items ?? {}).map((x) => Number.parseInt(x, 10)).filter(Number.isFinite));

        const toAdd = [...best.entries()]
          .filter(([k]) => !done.has(k))
          .sort((x, y) => Math.atan2(x[1].mid[1] - c[1], x[1].mid[0] - c[0]) - Math.atan2(y[1].mid[1] - c[1], y[1].mid[0] - c[0]));
        if (!toAdd.length) return { ok: true, summary: "Every part in this view already has a balloon", added: [] };

        // 2. Collect sheet obstacles: title block, revision table, BOM/hole/bend/cut-list tables, other views, and sheet border.
        const [sheetW, sheetH] = sheetSize(o.sheet);
        const { frame, title } = frameAndTitle(o.sheet, o.drawing.standard);
        const rev = revisionBox(o.sheet, o.drawing.standard);
        const tables = tableBoxes(o.sheet).map((t) => t.b);
        const otherViews = sheetBoxes(o.sheet, geo).filter((x) => x.id !== v.id).map((x) => x.b);
        const viewSheetBox: Box = [[v.position[0] + sc * vb[0][0], v.position[1] + sc * vb[0][1]], [v.position[0] + sc * vb[1][0], v.position[1] + sc * vb[1][1]]];
        const vcSheet: P2 = [(viewSheetBox[0][0] + viewSheetBox[1][0]) / 2, (viewSheetBox[0][1] + viewSheetBox[1][1]) / 2];
        const nonSelfObstacles: Box[] = [title, ...(rev ? [rev] : []), ...tables, ...otherViews];

        const BALLOON_R = 5.0; // Ø9-10 mm balloon circle (radius ~4.5-5.6 mm)
        const MIN_DIST = 13.5; // >= 12 mm center-to-center separation guaranteed
        const OBS_CLEAR = 7.6; // balloon circle + 2 mm margin outside tables/title block/other views
        const VIEW_CLEAR = 10.5; // keep balloons comfortably outside the view itself
        const safeMinX = Math.max(frame[0][0] + 6, 14 + BALLOON_R);
        const safeMinY = Math.max(frame[0][1] + 6, 14 + BALLOON_R);
        const safeMaxX = Math.min(frame[1][0] - 6, sheetW - 14 - BALLOON_R);
        const safeMaxY = Math.min(frame[1][1] - 6, sheetH - 14 - BALLOON_R);
        const safeBounds: Box = [
          [Math.min(safeMinX, safeMaxX), Math.min(safeMinY, safeMaxY)],
          [Math.max(safeMinX, safeMaxX), Math.max(safeMinY, safeMaxY)],
        ];

        const fixedBalloons: P2[] = existing
          .map((a) => a.position as P2)
          .filter((p) => Array.isArray(p) && p.length === 2 && Number.isFinite(p[0]) && Number.isFinite(p[1]));

        const isClear = (p: P2, obsClear = OBS_CLEAR, viewClear = VIEW_CLEAR) =>
          pointInBox(p, safeBounds) &&
          pointBoxDist(p, viewSheetBox) >= viewClear &&
          nonSelfObstacles.every((b) => pointBoxDist(p, b) >= obsClear);

        // 3. Generate deterministic perimeter rail candidates around the view bounding box (14 mm primary rail + outer fallback rails).
        type RailCand = { p: P2; ring: number };
        const pool: RailCand[] = [];
        const addRing = (margin: number, ring: number, step = 4) => {
          const x0 = viewSheetBox[0][0] - margin, x1 = viewSheetBox[1][0] + margin;
          const y0 = viewSheetBox[0][1] - margin, y1 = viewSheetBox[1][1] + margin;
          const push = (x: number, y: number) => {
            const p: P2 = [x, y];
            if (isClear(p)) pool.push({ p, ring });
          };
          for (let x = x0; x <= x1; x += step) push(x, y0);
          for (let y = y0; y <= y1; y += step) push(x1, y);
          for (let x = x1; x >= x0; x -= step) push(x, y1);
          for (let y = y1; y >= y0; y -= step) push(x0, y);
        };
        const margins = [14, 24, 36, 50, 66, 84];
        margins.forEach((m, idx) => addRing(m, idx));
        // Sheet-wide fallback grid in case the view is boxed in by tables/title block.
        for (let y = safeBounds[0][1]; y <= safeBounds[1][1]; y += 13) {
          for (let x = safeBounds[0][0]; x <= safeBounds[1][0]; x += 13) {
            const p: P2 = [x, y];
            if (isClear(p)) pool.push({ p, ring: margins.length + 1 });
          }
        }

        const anchors: P2[] = toAdd.map(([, b]) => toSheet(b.mid));
        const placed: P2[] = [];
        for (let i = 0; i < toAdd.length; i++) {
          const anc = anchors[i];
          const adx = anc[0] - vcSheet[0], ady = anc[1] - vcSheet[1];
          const alen = Math.hypot(adx, ady);
          const outDir: P2 = alen > 1e-3 ? [adx / alen, ady / alen] : [0, 1];
          const peers = [...fixedBalloons, ...placed];
          let bestCand: P2 | null = null;
          let bestCost = Infinity;
          for (const cand of pool) {
            if (peers.some((q) => Math.hypot(cand.p[0] - q[0], cand.p[1] - q[1]) < MIN_DIST)) continue;
            const dLeader = Math.hypot(cand.p[0] - anc[0], cand.p[1] - anc[1]);
            const ldx = cand.p[0] - anc[0], ldy = cand.p[1] - anc[1];
            const dotOut = dLeader > 1e-3 ? (ldx * outDir[0] + ldy * outDir[1]) / dLeader : 1;
            const oppPenalty = dotOut < -0.25 ? 35 : 0;
            const crossObs = nonSelfObstacles.some((b) => segmentIntersectsBox(anc, cand.p, b)) ? 90 : 0;
            const cost = dLeader + cand.ring * 5 + oppPenalty + crossObs;
            if (cost < bestCost) {
              bestCost = cost;
              bestCand = cand.p;
            }
          }
          if (!bestCand) {
            // Crowded fallback: pick the clear candidate maximizing minimum separation from peers.
            let bestSep = -1;
            for (const cand of pool) {
              const sep = peers.length ? Math.min(...peers.map((q) => Math.hypot(cand.p[0] - q[0], cand.p[1] - q[1]))) : Infinity;
              if (sep > bestSep) {
                bestSep = sep;
                bestCand = cand.p;
              }
            }
          }
          if (!bestCand) {
            // Last resort (extremely small sheet): project outside view bbox along outward ray, clamped to safeBounds.
            const fallback: P2 = [
              vcSheet[0] + outDir[0] * (Math.hypot(viewSheetBox[1][0] - viewSheetBox[0][0], viewSheetBox[1][1] - viewSheetBox[0][1]) / 2 + 14),
              vcSheet[1] + outDir[1] * (Math.hypot(viewSheetBox[1][0] - viewSheetBox[0][0], viewSheetBox[1][1] - viewSheetBox[0][1]) / 2 + 14),
            ];
            bestCand = clampToBox(fallback, safeBounds);
          }
          placed.push([bestCand[0], bestCand[1]]);
        }

        // 4. 2-opt leader uncrossing pass (preserves all obstacle & peer clearances!).
        const uncross = () => {
          const totalCrossings = (pts: readonly P2[]) => {
            let count = 0;
            for (let i = 0; i < pts.length; i++) {
              for (let j = i + 1; j < pts.length; j++) {
                if (segmentsProperlyIntersect(anchors[i], pts[i], anchors[j], pts[j])) count++;
              }
            }
            return count;
          };
          const obsCross = (i: number, p: P2) => (nonSelfObstacles.some((b) => segmentIntersectsBox(anchors[i], p, b)) ? 1 : 0);
          for (let pass = 0; pass < Math.min(40, placed.length * 3); pass++) {
            let swapped = false;
            for (let i = 0; i < placed.length; i++) {
              for (let j = i + 1; j < placed.length; j++) {
                if (!segmentsProperlyIntersect(anchors[i], placed[i], anchors[j], placed[j])) continue;
                const beforeCross = totalCrossings(placed);
                const beforeObs = obsCross(i, placed[i]) + obsCross(j, placed[j]);
                const beforeLen = Math.hypot(placed[i][0] - anchors[i][0], placed[i][1] - anchors[i][1]) + Math.hypot(placed[j][0] - anchors[j][0], placed[j][1] - anchors[j][1]);
                const tmp = placed[i];
                placed[i] = placed[j];
                placed[j] = tmp;
                const afterCross = totalCrossings(placed);
                const afterObs = obsCross(i, placed[i]) + obsCross(j, placed[j]);
                const afterLen = Math.hypot(placed[i][0] - anchors[i][0], placed[i][1] - anchors[i][1]) + Math.hypot(placed[j][0] - anchors[j][0], placed[j][1] - anchors[j][1]);
                if (afterObs <= beforeObs && (afterCross < beforeCross || (afterCross === beforeCross && afterLen < beforeLen - 0.5))) {
                  swapped = true;
                } else {
                  placed[j] = placed[i];
                  placed[i] = tmp;
                }
              }
            }
            if (!swapped) break;
          }
        };
        uncross();

        // 5. Multi-pass relaxation safety net if any balloon still violates separation or obstacles.
        const needsRelax = () => {
          for (let i = 0; i < placed.length; i++) {
            if (!isClear(placed[i])) return true;
            for (const q of fixedBalloons) if (Math.hypot(placed[i][0] - q[0], placed[i][1] - q[1]) < MIN_DIST - 0.05) return true;
            for (let j = i + 1; j < placed.length; j++) if (Math.hypot(placed[i][0] - placed[j][0], placed[i][1] - placed[j][1]) < MIN_DIST - 0.05) return true;
          }
          return false;
        };
        if (needsRelax()) {
          for (let iter = 0; iter < 40; iter++) {
            let moved = false;
            for (let i = 0; i < placed.length; i++) {
              for (const q of fixedBalloons) {
                const dx = placed[i][0] - q[0], dy = placed[i][1] - q[1];
                const d = Math.hypot(dx, dy);
                if (d < MIN_DIST) {
                  const ux = d > 1e-6 ? dx / d : 1, uy = d > 1e-6 ? dy / d : 0;
                  const push = MIN_DIST - d + 0.15;
                  placed[i] = [placed[i][0] + ux * push, placed[i][1] + uy * push];
                  moved = true;
                }
              }
              for (let j = i + 1; j < placed.length; j++) {
                const dx = placed[j][0] - placed[i][0], dy = placed[j][1] - placed[i][1];
                const d = Math.hypot(dx, dy);
                if (d < MIN_DIST) {
                  const ux = d > 1e-6 ? dx / d : Math.cos((i + j) * 1.1), uy = d > 1e-6 ? dy / d : Math.sin((i + j) * 1.1);
                  const half = (MIN_DIST - d + 0.15) / 2;
                  placed[i] = [placed[i][0] - ux * half, placed[i][1] - uy * half];
                  placed[j] = [placed[j][0] + ux * half, placed[j][1] + uy * half];
                  moved = true;
                }
              }
            }
            for (let i = 0; i < placed.length; i++) {
              let p = placed[i];
              for (const b of nonSelfObstacles) {
                const nextP = pushOutOfBox(p, b, OBS_CLEAR);
                if (nextP[0] !== p[0] || nextP[1] !== p[1]) { p = nextP; moved = true; }
              }
              const nextV = pushOutOfBox(p, viewSheetBox, VIEW_CLEAR);
              if (nextV[0] !== p[0] || nextV[1] !== p[1]) { p = nextV; moved = true; }
              const clamped = clampToBox(p, safeBounds);
              if (clamped[0] !== p[0] || clamped[1] !== p[1]) { p = clamped; moved = true; }
              placed[i] = p;
            }
            if (!moved) break;
          }
          uncross();
        }

        const added: { item: string; part: string; name: string; from: "bom" | "next" }[] = [];
        const anns = [...o.sheet.annotations];
        for (let i = 0; i < toAdd.length; i++) {
          const [key, b] = toAdd[i];
          const fromBom = itemOf(key);
          const item = fromBom ?? String(++next);
          anns.push({
            type: "balloon",
            id: ctx.newId("b_"),
            item,
            position: [round(placed[i][0], 2), round(placed[i][1], 2)],
            attach: { view: v.id, target: { edge: b.edge } },
          });
          added.push({ item, part: key, name: b.name, from: fromBom ? "bom" : "next" });
        }
        return save(o.tab, { ...o.sheet, annotations: anns }, `Added ${added.length} balloon${added.length > 1 ? "s" : ""} to ${v.id}`, {
          added,
          ...(items ? {} : { note: "Numbered in order: there is no BOM tab for this assembly yet (create_bom), so the numbers are not the parts list's." }),
        });
      }),
    },
    {
      name: "add_gdt",
      description:
        "Add a feature control frame attached to a model feature (face:, edge:, or datum:): the frame sits next to the feature and its leader ends on it, and both follow the feature when the model changes. Symbols: position ⌖, flatness ⏥, straightness ⏤, perpendicularity ⊥, parallelism ∥, concentricity ◎, profile_surface ⌓ and the rest of ISO 1101 / ASME Y14.5. diameter_zone adds Ø, material_modifier Ⓜ/Ⓛ, up to three datum references (each with its own modifier). Several frames stack into a composite frame.",
      parameters: obj({
        tab: TAB, sheet: SHEET, view: VIEW, ref: REF, offset: OFFSET,
        frames: {
          type: "array", minItems: 1, maxItems: 3,
          items: obj({
            symbol: { type: "string", enum: SYMBOLS },
            tolerance: { type: "number", minimum: 0, description: "Tolerance zone, mm" },
            diameter_zone: { type: "boolean", description: "Cylindrical zone (Ø)" },
            material_modifier: MODIFIER,
            datums: { type: "array", maxItems: 3, items: obj({ letter: { type: "string", minLength: 1, maxLength: 7, description: "Single datum (A, B) or compound datum (A-B, B-C)" }, modifier: MODIFIER }, ["letter"]), description: "Primary, secondary, tertiary (single like A or compound like A-B, B-C)" },
          }, ["symbol", "tolerance"]),
        },
        note: { type: "string", description: "Text above the frame, e.g. \"4X ⌀2.7\"" },
      }, ["view", "ref", "frames"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        if (!o.sheet.views.some((v) => v.id === args.view)) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const t = targetOf(String(args.ref));
        if ("error" in t) return { ok: false, error: t.error };
        const frames = (args.frames as Json[]).map((f) => ({
          symbol: f.symbol, tolerance: f.tolerance, diameter_zone: !!f.diameter_zone, material_modifier: (f.material_modifier as string | undefined) ?? "none",
          datums: ((f.datums as Json[] | undefined) ?? []).map((d) => ({ letter: String(d.letter).trim().toUpperCase(), modifier: (d.modifier as string | undefined) ?? "none" })),
        }));
        // A datum reference with no datum feature symbol on the sheet is a checker's first finding.
        const letters = new Set(o.sheet.annotations.filter((a) => a.type === "datum").map((a) => String(a.letter).toUpperCase()));
        const missing = [...new Set(frames.flatMap((f) => f.datums.flatMap((d) => datumLettersOf(d.letter))))].filter((l) => !letters.has(l));
        const ann = { type: "gdt", id: ctx.newId("gdt_"), frames, position: [0, 0], attach: { view: args.view, target: t.target, offset: (args.offset as P2 | undefined) ?? [15, 12] }, ...(typeof args.note === "string" ? { note: args.note } : {}) };
        const r = await addAttached(o, String(args.view), t.target, ann, `Added ${String(frames[0].symbol)} tolerance on ${String(args.ref)}`, args.offset == null);
        return r.ok && missing.length ? { ...r, warnings: [`datum ${missing.join(", ")} is referenced but has no datum feature symbol on this sheet (add_datum_symbol)`] } : r;
      }),
    },
    {
      name: "add_datum_symbol",
      description: "Add a datum feature symbol (letter in a box, filled triangle on the feature) attached to a model face or edge, or to a datum defined in the model (ref datum:A). It follows the feature when the model changes.",
      parameters: obj({ tab: TAB, sheet: SHEET, view: VIEW, ref: REF, letter: { type: "string", minLength: 1, maxLength: 2, description: "Default the letter of a datum:<letter> ref" }, offset: { ...OFFSET, description: "Box centre relative to the feature, sheet mm (default [0, -12])" } }, ["view", "ref"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        if (!o.sheet.views.some((v) => v.id === args.view)) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const ref = String(args.ref);
        const t = targetOf(ref);
        if ("error" in t) return { ok: false, error: t.error };
        const letter = String(args.letter ?? (ref.startsWith("datum:") ? ref.slice(6) : "")).toUpperCase();
        if (!letter) return { ok: false, error: "letter: which datum letter?" };
        if (/[IOQ]/.test(letter)) return { ok: false, error: "letter: datum letters are not I, O or Q (ASME Y14.5)" };
        if (o.sheet.annotations.some((a) => a.type === "datum" && a.letter === letter)) return { ok: false, error: `datum ${letter} already has a symbol on this sheet` };
        const ann = { type: "datum", id: ctx.newId("dat_"), letter, position: [0, 0], attach: { view: args.view, target: t.target }, offset: (args.offset as P2 | undefined) ?? [0, -12] };
        return addAttached(o, String(args.view), t.target, ann, `Added datum ${letter} on ${ref}`, args.offset == null);
      }),
    },
    {
      name: "add_leader_note",
      description: "Add a note with a leader to a model face or edge (e.g. \"2X M3 HEAT-SET INSERT\"); it follows the feature when the model changes.",
      parameters: obj({ tab: TAB, sheet: SHEET, view: VIEW, ref: REF, text: { type: "string", minLength: 1 }, offset: OFFSET }, ["view", "ref", "text"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        if (!o.sheet.views.some((v) => v.id === args.view)) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const t = targetOf(String(args.ref));
        if ("error" in t) return { ok: false, error: t.error };
        const ann = { type: "note", id: ctx.newId("note_"), text: args.text, position: [0, 0], attach: { view: args.view, target: t.target, offset: (args.offset as P2 | undefined) ?? [15, 12] } };
        return addAttached(o, String(args.view), t.target, ann, `Added a note on ${String(args.ref)}`, args.offset == null);
      }),
    },
    {
      name: "add_dimension",
      description:
        "Add dimensions between model edges and vertices of one view, of any kind: linear (horizontal, vertical or aligned; 1 straight edge or 2 features), radius or diameter (1 arc or circle), angle (2 straight edges), arc_length (1 arc), chamfer (the chamfer edge), ordinate (origin + features). With 3 or more refs and mode baseline every dimension runs from the first ref; mode chain dimensions each neighbour pair. Refs must be visible in the view (get_view_edges lists them). Tolerances: symmetric, deviation, limits, ISO 286 fit, basic, reference.",
      parameters: obj({
        tab: TAB, sheet: SHEET, view: VIEW,
        kind: { type: "string", enum: ["horizontal", "vertical", "aligned", "radius", "diameter", "angle", "arc_length", "chamfer", "ordinate_x", "ordinate_y"], description: "What to measure" },
        refs: { type: "array", minItems: 1, maxItems: 24, items: { type: "string", minLength: 1 }, description: "edge:<name> or vertex:<id> in this view; for ordinate the first is the origin" },
        mode: { type: "string", enum: ["single", "baseline", "chain"], description: "With 3+ refs on a linear kind: baseline (all from the first) or chain (neighbour to neighbour); default single (the first two)" },
        offset: { type: "number", description: "Sheet mm from the geometry to the dimension line (default 10; negative for the other side)" },
        spacing: { type: "number", exclusiveMinimum: 0, description: "Sheet mm between stacked baseline dimensions (default 7)" },
        tolerance: TOLERANCE,
        precision: { type: "integer", minimum: 0, maximum: 6, description: "Decimal places (default the drawing's)" },
        prefix: { type: "string", description: "Before the value, e.g. \"2X \"" },
        suffix: { type: "string", description: "After the value, e.g. \" THRU\"" },
        text: { type: "string", description: "Replaces the measured text; <> stands for the value" },
      }, ["view", "kind", "refs"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const geo = (await geometry(o.drawing, o.sheet)).views[v.id] as ViewGeo | undefined;
        if (!geo) return { ok: false, error: `View ${v.id} has no geometry to dimension.` };
        const kind = String(args.kind);
        const refs: { view: string; target: Json; ref: string }[] = [];
        for (const r of args.refs as string[]) {
          const m = /^(edge|vertex):(.+)$/.exec(r.trim());
          if (!m) return { ok: false, error: `refs: ${show(r)} is not edge:<name> or vertex:<id>` };
          const target = { [m[1]]: m[2] };
          if (m[1] === "edge" && !findTarget(geo, target)) {
            const near = suggestions(geo, target);
            return { ok: false, error: `${show(r)} is not visible in view ${v.id}. Nothing was saved.${near.length ? ` In this view: ${near.join(", ")}` : ""}` };
          }
          refs.push({ view: v.id, target, ref: r });
        }
        const one = ["radius", "diameter", "arc_length"].includes(kind);
        if (one) {
          const e = refs[0].target.edge ? edgeGeom(geo, String(refs[0].target.edge)) : null;
          if (!e?.circle && kind !== "arc_length") {
            const arcs = (geo.circles ?? []).map(([id]) => `edge:${id}`).slice(0, 12);
            return { ok: false, error: `${kind}: ${refs[0].ref} is not a circle or arc in this view.${arcs.length ? ` Circles here: ${arcs.join(", ")}` : ""}` };
          }
        }
        if (kind === "angle" && refs.length < 2) return { ok: false, error: "angle: give two straight edges." };
        if (kind.startsWith("ordinate") && refs.length < 2) return { ok: false, error: "ordinate: give the origin first, then the features." };
        const sc = v.scale ?? 1;
        const toSheet = (p: P2): P2 => [v.position[0] + sc * p[0], v.position[1] + sc * p[1]];
        const pointOf = (r: { target: Json }): P2 | null => {
          if (typeof r.target.edge === "string") {
            const e = edgeGeom(geo, r.target.edge);
            if (!e) return null;
            const ps = e.pts;
            return [ps.reduce((s, p) => s + p[0], 0) / ps.length, ps.reduce((s, p) => s + p[1], 0) / ps.length];
          }
          return null;
        };
        const b = viewBounds(geo);
        const off = typeof args.offset === "number" ? args.offset : 10;
        const tol = (args.tolerance as Json | undefined) ?? { type: "none" };
        const style = {
          tolerance: tol,
          ...(typeof args.precision === "number" ? { precision: args.precision } : {}),
          prefix: typeof args.prefix === "string" ? args.prefix : "",
          suffix: typeof args.suffix === "string" ? args.suffix : "",
          ...(typeof args.text === "string" ? { override_text: args.text } : {}),
        };
        /** Text position: beside the measured features, outside the view's box on the measured side. */
        const place = (pts: P2[], k: string, level = 0): P2 => {
          const known = pts.filter(Boolean);
          const mid: P2 = known.length ? [known.reduce((s, p) => s + p[0], 0) / known.length, known.reduce((s, p) => s + p[1], 0) / known.length] : [0, 0];
          const lift = (off + level * ((args.spacing as number | undefined) ?? 7)) / sc;
          if (k === "horizontal" && b) return toSheet([mid[0], (off >= 0 ? b[1][1] : b[0][1]) + Math.sign(off || 1) * lift]);
          if (k === "vertical" && b) return toSheet([(off >= 0 ? b[1][0] : b[0][0]) + Math.sign(off || 1) * lift, mid[1]]);
          return toSheet([mid[0] + lift * 0.7, mid[1] + lift * 0.7]);
        };
        const dims: Json[] = [];
        const linear = ["horizontal", "vertical", "aligned"].includes(kind);
        const mode = linear && refs.length >= 3 ? String(args.mode ?? "single") : "single";
        if (mode === "baseline" || mode === "chain") {
          for (let i = 1; i < refs.length; i++) {
            const a = mode === "baseline" ? refs[0] : refs[i - 1];
            const bb = refs[i];
            dims.push({ type: "dimension", id: ctx.newId("dim_"), kind: { type: "linear", orientation: kind }, refs: [a, bb].map(({ view, target }) => ({ view, target })), text_position: place([pointOf(a)!, pointOf(bb)!], kind, mode === "baseline" ? i - 1 : 0), ...style });
          }
        } else if (kind.startsWith("ordinate")) {
          const origin = refs[0];
          for (const r of refs.slice(1)) {
            dims.push({ type: "dimension", id: ctx.newId("dim_"), kind: { type: "ordinate", origin: { view: origin.view, target: origin.target }, vertical: kind === "ordinate_y" }, refs: [{ view: r.view, target: r.target }], text_position: place([pointOf(r)!], kind === "ordinate_x" ? "horizontal" : "vertical"), ...style });
          }
        } else {
          const use = one || kind === "chamfer" ? refs.slice(0, 1) : refs.slice(0, 2);
          const k = linear ? { type: "linear", orientation: kind } : { type: kind };
          dims.push({ type: "dimension", id: ctx.newId("dim_"), kind: k, refs: use.map(({ view, target }) => ({ view, target })), text_position: place(use.map(pointOf).filter((p): p is P2 => !!p), kind), ...style });
        }
        const next: DrawingSheet = { ...o.sheet, annotations: [...o.sheet.annotations, ...(dims as DrawingSheet["annotations"])] };
        await geometry(o.drawing, next);
        return save(o.tab, next, `Added ${dims.length} ${kind.replace("_", " ")} dimension${dims.length === 1 ? "" : "s"} to ${v.id}`, { dimensions: dims.map((d) => d.id) });
      }),
    },
    {
      name: "get_view_edges",
      description: "The model edges, circles and faces one drawing view shows, by the names add_dimension, add_gdt and add_leader_note take, with their positions (view-local model mm) and the view's extent. Circles carry their diameter.",
      parameters: obj({ tab: TAB, sheet: SHEET, view: VIEW, limit: { type: "integer", minimum: 1, maximum: 400, description: "Most of each kind to list (default 80)" } }, ["view"]),
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const g = (await geometry(o.drawing, o.sheet)).views[v.id] as ViewGeo | undefined;
        if (!g) return { ok: false, error: `View ${v.id} has no geometry.` };
        const n = (args.limit as number | undefined) ?? 80;
        const p = (q: P2): P2 => [round(q[0], 2), round(q[1], 2)];
        const edges = (g.edges ?? []).filter(([id]) => id).slice(0, n).map(([id, pts]) => ({ ref: `edge:${id}`, from: p(pts[0]), to: p(pts[pts.length - 1]), straight: pts.length === 2 }));
        const circles = (g.circles ?? []).slice(0, n).map(([id, c, r]) => ({ ref: `edge:${id}`, center: p(c), diameter: round(2 * r, 3) }));
        const faces = (g.faces ?? []).slice(0, n).map((f) => ({ ref: f.id.startsWith("datum:") ? f.id : `face:${f.id}`, ...(f.point ? { at: p(f.point) } : {}) }));
        const ext = viewBounds(g);
        return { ok: true, view: v.id, scale: v.scale ?? 1, extent: ext && { min: p(ext[0]), max: p(ext[1]) }, edges, circles, faces, truncated: (g.edges?.length ?? 0) > n || (g.circles?.length ?? 0) > n || (g.faces?.length ?? 0) > n };
      }),
    },
    {
      name: "set_title_block",
      description: "Fill a sheet's title block (fields left out keep their value; an empty string clears one so the part's property shows again) and optionally add a revision row (a rev already in the table is updated, not added twice; delete_revisions removes rows). Fields: title, part_number, revision, material, finish, mass, drawn_by, checked_by, approved_by, date, company, general_tolerances (e.g. \"ISO 2768-mK\").",
      parameters: obj({
        tab: TAB, sheet: SHEET,
        fields: { type: "object", additionalProperties: { type: "string" }, description: "Field → value" },
        revision: obj({ rev: { type: "string", minLength: 1 }, description: { type: "string" }, date: { type: "string" }, author: { type: "string" } }, ["rev"]),
        delete_revisions: { type: "array", items: { type: "string", minLength: 1 }, minItems: 1, description: "Revision rows to remove from the revision table, by rev (\"A\", \"B\")" },
        all_sheets: { type: "boolean", description: "Apply to every sheet of the drawing" },
      }),
      mutates: true,
      async run(args) {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const fields = (args.fields as Record<string, string> | undefined) ?? {};
        const known = new Set(["title", "part_number", "revision", "material", "finish", "mass", "scale", "drawn_by", "checked_by", "approved_by", "date", "company", "general_tolerances"]);
        const targets = args.all_sheets ? o.drawing.sheets : [o.sheet];
        const ops: Op[] = [];
        for (const s of targets) {
          const tb: Record<string, unknown> = { ...(s.title_block ?? {}) };
          const custom: Record<string, string> = { ...((tb.custom as Record<string, string> | undefined) ?? {}) };
          for (const [k, val] of Object.entries(fields)) {
            if (known.has(k)) tb[k] = val;
            else if (val) custom[k] = val;
            else delete custom[k];
          }
          if (Object.keys(custom).length) tb.custom = custom;
          const rev = args.revision as { rev: string; description?: string; date?: string; author?: string } | undefined;
          const drop = new Set((args.delete_revisions as string[] | undefined) ?? []);
          const rows = (s.revision_table ?? []).filter((r) => !drop.has(r.rev));
          if (rev) {
            // A revision already in the table is updated in place (fields left out keep their value), not added twice.
            const at = rows.findIndex((r) => r.rev === rev.rev);
            const old = at >= 0 ? rows[at] : undefined;
            const row = { rev: rev.rev, description: rev.description ?? old?.description ?? "", date: rev.date ?? old?.date ?? "", author: rev.author ?? old?.author ?? "" };
            if (at >= 0) rows[at] = row;
            else rows.push(row);
            if (!("revision" in fields)) tb.revision = rev.rev;
          } else if (drop.size && !("revision" in fields) && typeof tb.revision === "string" && drop.has(tb.revision)) {
            // The title block showed a revision just removed: it shows the latest one left.
            tb.revision = rows.at(-1)?.rev ?? "";
          }
          ops.push({ op: "set_entry", tab: o.tab.id, collection: "sheets", id: s.id, value: { ...s, title_block: tb, revision_table: rows } } as Op);
        }
        return ctx.commit(ops.length === 1 ? ops[0] : ({ op: "batch", ops } as Op), `Updated the title block of ${o.tab.name}`, { sheets: targets.map((s) => s.id) });
      },
    },
    {
      name: "list_annotations",
      description: "Every annotation on a drawing sheet with its id (what delete_annotation, arrange_annotations and the other edits take), type, view, position and the text the sheet prints: a dimension's measured value with its tolerance, a note, a hole callout, a GD&T frame, a balloon's number, a table's cells (shortened). Filter by view or type. get_drawing gives only counts.",
      parameters: obj({
        tab: TAB, sheet: SHEET,
        view: { type: "string", minLength: 1, description: "Only this view's annotations (view id)" },
        type: { type: "string", minLength: 1, description: "Only this type: dimension, note, leader_note, gdt, datum, datum_target, surface_finish, balloon, hole_callout, bom_table (also hole, bend and cut-list tables), center_mark, centerline, bolt_circle, weld" },
        limit: { type: "integer", minimum: 1, maximum: 1000, description: "At most this many (default 300)" },
      }),
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const texts = new Map<string, string>();
        if (ctx.displayList) {
          const geo = await geometry(o.drawing, o.sheet);
          const props = ctx.titleProps ? await ctx.titleProps(o.sheet).catch(() => ({} as Record<string, string>)) : {};
          const dl = ctx.displayList(withSheet(o.drawing, o.sheet), o.sheet.id, geo.views, props);
          for (const g of dl.groups) {
            const t = dl.items.slice(g.start, g.end).filter((i) => i.type === "text" && i.text).map((i) => i.text!).join(" ").replace(/\s+/g, " ").trim();
            if (t) texts.set(g.id, t.length > 160 ? `${t.slice(0, 157)}…` : t);
          }
        }
        const viewOf = (a: DrawingSheet["annotations"][number]): string | undefined => {
          if (typeof a.view === "string") return a.view;
          const r = (a.refs as { view?: string }[] | undefined)?.[0]?.view;
          return r ?? (a.attach as { view?: string } | undefined)?.view;
        };
        const all = o.sheet.annotations.filter((a) => (!args.view || viewOf(a) === args.view) && (!args.type || a.type === args.type));
        const limit = (args.limit as number | undefined) ?? 300;
        const rows = all.slice(0, limit).map((a) => {
          const view = viewOf(a);
          const at = (a.text_position ?? a.position) as P2 | undefined;
          const text = texts.get(a.id) ?? (typeof a.text === "string" ? a.text : undefined);
          return { id: a.id, type: a.type, ...(view ? { view } : {}), ...(Array.isArray(at) ? { position: at.map((v) => Math.round(v * 10) / 10) } : {}), ...(text ? { text } : {}) };
        });
        return {
          ok: true,
          sheet: o.sheet.id,
          total: all.length,
          annotations: rows,
          ...(all.length > limit ? { more: `${all.length - limit} more: raise limit or filter by view or type` } : {}),
        };
      }),
    },
    {
      name: "move_annotation",
      description: "Move one annotation on a drawing sheet to a position in sheet mm (origin bottom left): a dimension's text, a note, a balloon, a GD&T frame or a table (a bend, hole, BOM or cut-list table; anchor says which of its corners position is). The id comes from list_annotations or get_drawing_layout. Returns any layout problems the move leaves.",
      parameters: obj({
        tab: TAB, sheet: SHEET,
        id: { type: "string", minLength: 1, description: "Annotation id (list_annotations)" },
        position: { ...PT, description: "Where it goes, sheet mm" },
        anchor: { type: "string", enum: ["top_left", "top_right", "bottom_left", "bottom_right"], description: "Tables only: the corner at position (default the table's own)" },
      }, ["id", "position"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const a = o.sheet.annotations.find((x) => x.id === args.id);
        if (!a) return { ok: false, error: `id: no annotation ${show(args.id)} on ${o.sheet.name || o.sheet.id}; list_annotations lists them.` };
        const p = args.position as P2;
        const [W, H] = sheetSize(o.sheet);
        if (p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) return { ok: false, error: `position ${JSON.stringify(p)} is off the ${W} × ${H} mm sheet.` };
        const isTable = a.type === "bom_table";
        if (args.anchor && !isTable) return { ok: false, error: "anchor is for tables only." };
        // A dimension keeps its value where its text sits; everything else has a position.
        const key = "text_position" in a ? "text_position" : "position";
        if (!(key in a)) return { ok: false, error: `${a.type} ${a.id} has no position of its own (it follows its view).` };
        const moved = { ...a, [key]: p, ...(isTable && args.anchor ? { anchor: args.anchor } : {}) };
        const next: DrawingSheet = { ...o.sheet, annotations: o.sheet.annotations.map((x) => (x.id === a.id ? moved : x)) };
        const geo = await geometry(o.drawing, next);
        const probs = layoutProblems(next, geo, o.drawing.standard);
        return save(o.tab, next, `Moved ${a.id} on ${o.sheet.name || o.sheet.id}`, { id: a.id, position: p, ...(probs.length ? { layout_warnings: probs.map((x) => x.message) } : {}) });
      }),
    },
    {
      name: "add_hole_table",
      description: "Add a hole table to a view that looks down its holes: each hole tagged (A1, A2…, one letter per size) beside it, and a table of tag, X and Y from an origin corner of the part, and size (the hole callout: diameter, depth, thread, counterbore). Replaces the view's previous hole table. Use it instead of many location dimensions on a plate full of holes.",
      parameters: obj({
        tab: TAB, sheet: SHEET, view: VIEW,
        origin: { type: "string", enum: ["lower_left", "upper_left", "center"], description: "Where X 0, Y 0 is on the part as the view shows it (default lower_left)" },
        position: { ...PT, description: "Top-left corner of the table on the sheet, mm (default near the top left)" },
        tags: { type: "boolean", description: "Write each hole's tag beside it (default true)" },
        precision: { type: "integer", minimum: 0, maximum: 4, description: "Decimals of X and Y (default 2)" },
      }, ["view"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const geo = await geometry(o.drawing, o.sheet);
        const groups = geo.holes?.[v.id] ?? [];
        if (!groups.length) {
          const looking = Object.entries(geo.holes ?? {}).filter(([, g]) => g.length).map(([id]) => id);
          return { ok: false, error: `No holes face view ${v.id}.${looking.length ? ` Views that look down holes: ${looking.join(", ")}.` : ""}` };
        }
        const made0 = holeTableAnnotations(v, groups, viewBounds(geo.views[v.id] as ViewGeo | undefined), { origin: args.origin as HoleTableOrigin | undefined, at: (args.position as P2 | undefined) ?? [0, 0], tags: args.tags as boolean | undefined, precision: args.precision as number | undefined })!;
        const tableW = (made0.table.columns as { width: number }[]).reduce((s, c) => s + c.width, 0);
        const tableH = 6 * (made0.rows.length + 1);
        const [, H] = sheetSize(o.sheet);
        const picked = args.position ? null : freeTablePosition(o.sheet, geo, o.drawing.standard, [tableW, tableH], made0.table.id);
        const at = (args.position as P2 | undefined) ?? (picked?.anchor === "top_left" ? picked.position : undefined) ?? [20, H - 20];
        const made = args.position || !picked
          ? holeTableAnnotations(v, groups, viewBounds(geo.views[v.id] as ViewGeo | undefined), { origin: args.origin as HoleTableOrigin | undefined, at, tags: args.tags as boolean | undefined, precision: args.precision as number | undefined })!
          : { ...made0, table: { ...made0.table, position: picked.position, anchor: picked.anchor } };
        const keep = o.sheet.annotations.filter((a) => a.id !== made.table.id && !a.id.startsWith(`${made.table.id}_`));
        const next: DrawingSheet = { ...o.sheet, annotations: [...keep, made.table, ...made.tags] };
        const geoAfter = await geometry(o.drawing, next);
        const probs = layoutProblems(next, geoAfter, o.drawing.standard);
        return save(o.tab, next, `Added a hole table of ${made.rows.length} holes to ${v.id}`, {
          table: made.table.id,
          holes: made.rows.length,
          origin: made.origin,
          rows: made.rows.slice(0, 40),
          ...(probs.length ? { layout_warnings: probs.map((p) => p.message) } : {}),
        });
      }),
    },
    {
      name: "add_inspection_balloons",
      description: "Number every characteristic an inspector measures (dimensions, hole callouts, GD&T frames, surface finish) in reading order, put a numbered balloon beside each, and return the inspection report (first-article inspection, AS9102 style) as CSV: number, view, type, the printed characteristic, nominal, upper and lower limits, and blank Measured and Result columns. Running it again renumbers and replaces the inspection balloons.",
      parameters: obj({ tab: TAB, sheet: SHEET, balloons: { type: "boolean", description: "Put the balloons on the sheet (default true); false only returns the report" } }),
      mutates: true,
      run: (args) => guarded(async () => {
        if (!ctx.displayList) return { ok: false, error: "Inspection reports need the drawing renderer, which is not available here." };
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        // Numbered without the old balloons, so a rerun starts again from 1.
        const clean: DrawingSheet = { ...o.sheet, annotations: o.sheet.annotations.filter((a) => !a.id.startsWith("ib_")) };
        const geo = await geometry(o.drawing, clean);
        const props = ctx.titleProps ? await ctx.titleProps(clean).catch(() => ({} as Record<string, string>)) : {};
        const dl = ctx.displayList(withSheet(o.drawing, clean), clean.id, geo.views, props);
        const chars = characteristics(clean, dl);
        if (!chars.length) return { ok: false, error: "The sheet has no dimensions, hole callouts, GD&T or surface finish to inspect yet (auto_dimension adds dimensions)." };
        const csv = inspectionCsv(chars, { part: props.name, drawing: o.tab.name, sheet: clean.name || clean.id });
        const rows = chars.map((c) => ({ n: c.n, type: c.kind, text: c.text, nominal: c.nominal, upper: c.upper, lower: c.lower, view: c.view }));
        if (args.balloons === false) return { ok: true, characteristics: rows, csv };
        const balloons = inspectionBalloons(clean, chars) as DrawingSheet["annotations"];
        let next: DrawingSheet = { ...clean, annotations: [...clean.annotations, ...balloons] };
        if (ctx.arrange && balloons.length) {
          const arr = ctx.arrange(withSheet(o.drawing, next), clean.id, geo.views, props, balloons.map((b) => b.id));
          const arrangedSheet = arr.drawing.sheets.find((x) => x.id === clean.id);
          if (arrangedSheet) next = { ...arrangedSheet, ...(clean.order && !arrangedSheet.order ? { order: clean.order } : {}), views: arrangedSheet.views ?? [], annotations: arrangedSheet.annotations ?? [] };
        }
        const dlAfter = ctx.displayList(withSheet(o.drawing, next), next.id, geo.views, props);
        const probs = layoutProblems(next, geo, o.drawing.standard, dlAfter);
        return save(o.tab, next, `Numbered ${chars.length} characteristics on ${clean.name || clean.id}`, {
          characteristics: rows,
          csv,
          ...(probs.length ? { layout_warnings: probs.map((p) => p.message) } : {}),
        });
      }),
    },
    {
      name: "pmi_to_drawing",
      description: "Bring the part's 3D annotations (PMI: dimensions, GD&T, datums, surface finish, notes made with add_pmi) onto a drawing sheet: each goes on the first view that shows its faces (dimensions need their faces edge-on, as lines, or a hole looked down), attached to the model so it follows the part. Items no view can show are listed with the reason (add a view or section that shows them). Running it again replaces what it placed before. Drawings from model-based definition (MBD).",
      parameters: obj({ tab: TAB, sheet: SHEET }),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const base = o.sheet.views.find((v) => v.kind.type === "base");
        const src = (base?.kind as { source?: { tab?: string } } | undefined)?.source?.tab;
        if (!src) return { ok: false, error: "The sheet has no base view of a part yet (add_drawing_view)." };
        const items = Object.entries(pmiItemsOf(ctx.doc().tabs[src]));
        if (!items.length) return { ok: false, error: "The part has no 3D annotations (PMI) yet: add them with add_pmi or auto_pmi, or dimension the drawing with auto_dimension." };
        const clean: DrawingSheet = { ...o.sheet, annotations: o.sheet.annotations.filter((a) => !a.id.startsWith("pmi_")) };
        const geo = await geometry(o.drawing, clean);
        // Orthographic views, base views first: where a reader looks for a size.
        const views = clean.views.filter((v) => !pictorial(v)).sort((a, b) => (a.kind.type === "base" ? 0 : 1) - (b.kind.type === "base" ? 0 : 1));
        const placed: { item: string; type: string; view: string }[] = [];
        const unplaced: { item: string; type: string; reason: string }[] = [];
        const anns: (Json & { id: string; type: string })[] = [];
        for (const [id, it] of items) {
          const ann = pmiAnnotation(id, it, views, geo);
          if ("reason" in ann) unplaced.push({ item: it.name ?? id, type: it.type, reason: ann.reason });
          else {
            anns.push(ann.annotation);
            placed.push({ item: it.name ?? id, type: it.type, view: ann.view });
          }
        }
        if (!anns.length) return { ok: false, error: "No view shows the faces the 3D annotations are on.", unplaced };
        const next: DrawingSheet = { ...clean, annotations: [...clean.annotations, ...anns] };
        await geometry(o.drawing, next);
        return save(o.tab, next, `Placed ${anns.length} 3D annotations on ${clean.name || clean.id}`, { placed, ...(unplaced.length ? { unplaced } : {}) });
      }),
    },
    {
      name: "check_drawing_references",
      description: "Re-project a drawing sheet against the current model and report: each section view's material area per body (and whether every cut loop closed), and every annotation attached to a model feature whose feature is no longer in its view (it would be drawn where it was, flagged). Run after a model change before releasing.",
      parameters: obj({ tab: TAB, sheet: SHEET }),
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const geo = await geometry(o.drawing, o.sheet);
        const dangling = danglingOf(o.sheet, geo);
        const sections = o.sheet.views.filter((v) => v.kind.type === "section").map((v) => ({
          view: v.id, label: v.kind.label, areas: areasOut(geo.section_areas?.[v.id]), warnings: (geo.views[v.id] as ViewGeo | undefined)?.notes ?? [],
        }));
        const clean = !dangling.length && sections.every((s) => s.areas.every((a) => a.closed) && !s.warnings.length);
        return { ok: true, summary: clean ? "Every reference resolves and every section is closed" : `${dangling.length} dangling annotation(s)`, sections, dangling };
      }),
    },
    {
      name: "review_drawing",
      description:
        "Check a drawing the way a drawing checker would before release, against ISO 128/129/5455/7200 and ASME Y14.5 practice: views that carry no dimensions, holes with no size or callout, dimensions or attached annotations whose model feature is gone, duplicated dimensions, datum references with no datum feature symbol, sections that did not close, views off the sheet or overlapping, non-preferred scales, an empty title block (part number, material, drawn by, date), no general tolerance, no revision. Every finding says how to fix it, usually as a tool call. Run it after building a drawing and fix what it finds.",
      parameters: obj({ tab: TAB, sheet: SHEET, all_sheets: { type: "boolean", description: "Every sheet (default the one given, or the first)" } }),
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const sheets = args.all_sheets ? o.drawing.sheets : [o.sheet];
        const findings: Finding[] = [];
        const isAssemblyTab = (t: string) => (ctx.doc().tabs as Record<string, { kind?: { type?: string } } | undefined>)[t]?.kind?.type === "assembly";
        for (const s of sheets) {
          const geo = s.views.length ? await ctx.drawingViews!(withSheet(o.drawing, s), s.id, []) : { views: {} };
          const props = ctx.titleProps ? await ctx.titleProps(s).catch(() => ({} as Record<string, string>)) : {};
          const dl = ctx.displayList?.(withSheet(o.drawing, s), s.id, geo.views, props);
          findings.push(...reviewSheet(s, geo, props, o.tab.name, { isAssemblyTab, standard: o.drawing.standard, dl }));
        }
        const by = (sev: string) => findings.filter((f) => f.severity === sev).length;
        const errors = by("error");
        const warnings = by("warning");
        const score = Math.max(0, 100 - 12 * errors - 4 * warnings - by("info"));
        return {
          ok: true,
          summary: !findings.length ? "Ready for release: no findings" : `${errors} error(s), ${warnings} warning(s), ${by("info")} note(s); score ${score}/100`,
          ready: errors === 0,
          score,
          findings,
        };
      }),
    },
    {
      name: "add_drawing_sheet",
      description: "Add another sheet to an existing Drawing tab (for multi-sheet part/assembly packs). Pass its id or name as sheet in subsequent view/annotation calls.",
      parameters: obj({
        tab: TAB,
        name: { type: "string", minLength: 1, description: "Sheet name (default \"Sheet <n>\")" },
        size: { type: "string", enum: ["a4", "a3", "a2", "a1", "a0", "ansi_a", "ansi_b", "ansi_c", "ansi_d", "ansi_e"], description: "Sheet size (default same as first sheet or a3)" },
        landscape: { type: "boolean", description: "Landscape orientation (default true)" },
        projection: { type: "string", enum: ["first_angle", "third_angle"], description: "Projection (default from drawing standard)" },
      }),
      mutates: true,
      run: (args) => guarded(async () => {
        const { tab, drawing, error } = ctx.drawingTab(args.tab);
        if (!tab || !drawing) return { ok: false, error: `tab: ${error ?? "no drawing"}` };
        const sheets = drawing.sheets ?? [];
        const keyBetween = (a: string | null, b: string | null) => {
          if (ctx.orderKeyBetween) {
            try { return ctx.orderKeyBetween(a, b); } catch { /* fall back if legacy key is non-standard */ }
          }
          return fallbackOrderKeyBetween(a, b);
        };
        const hasOrder = (s: DrawingSheet) => typeof s.order === "string" && s.order.trim().length > 0;
        const missing = sheets.filter((s) => !hasOrder(s));
        const ordered = sheets.filter(hasOrder).sort((a, b) => (a.order! < b.order! ? -1 : a.order! > b.order! ? 1 : 0));
        const ops: Op[] = [];
        let lastOrder: string | null = ordered.length ? ordered[ordered.length - 1].order! : null;
        if (missing.length) {
          const canPrepend = ordered.length > 0 && ordered[0].order! > "0" && !ordered[0].order!.endsWith("0");
          if (canPrepend) {
            // Legacy drawing where Sheet 1 lacked an order key while later sheets had one: place missing sheets before the earliest keyed sheet.
            const firstKey = ordered[0].order!;
            let prev: string | null = null;
            for (const s of missing) {
              const k = keyBetween(prev, firstKey);
              prev = k;
              ops.push({ op: "set_entry", tab: tab.id, collection: "sheets", id: s.id, value: { ...s, order: k } } as Op);
            }
          } else {
            let prev: string | null = null;
            for (const s of [...missing, ...ordered]) {
              const k = keyBetween(prev, null);
              prev = k;
              ops.push({ op: "set_entry", tab: tab.id, collection: "sheets", id: s.id, value: { ...s, order: k } } as Op);
            }
            lastOrder = prev;
          }
        }
        const order = keyBetween(lastOrder, null);
        let id = ctx.newId("s");
        while (sheets.some((s) => s.id === id)) id = ctx.newId("s");
        const name = typeof args.name === "string" && args.name.trim() ? args.name.trim() : `Sheet ${sheets.length + 1}`;
        const size = (args.size as string | undefined) ?? (typeof sheets[0]?.size === "string" ? sheets[0].size : "a3");
        const projection = typeof args.projection === "string" ? args.projection : (drawing.standard === "ansi" ? "third_angle" : "first_angle");
        const sheet: DrawingSheet = { id, name, order, size, landscape: args.landscape !== false, projection, title_block: {}, views: [], annotations: [] };
        ops.push({ op: "set_entry", tab: tab.id, collection: "sheets", id, value: sheet } as Op);
        return ctx.commit(ops.length === 1 ? ops[0] : ({ op: "batch", ops } as Op), `Added ${name} to ${tab.name}`, {
          sheet: { id, name, size, projection },
        });
      }),
    },
    {
      name: "add_center_mark",
      description: "Place a crosshair center mark on a circular edge in a drawing view (ISO/ASME center mark).",
      parameters: obj({
        tab: TAB, sheet: SHEET, view: VIEW,
        circle: { type: "string", minLength: 1, description: "Circular edge ref (\"edge:<name>\") visible in the view" },
      }, ["view", "circle"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const g = (await geometry(o.drawing, o.sheet)).views[v.id] as ViewGeo | undefined;
        const edgeName = String(args.circle).replace(/^edge:/, "");
        const hit = (g?.circles ?? []).find(([id]) => id === edgeName);
        if (!hit) {
          const arcs = (g?.circles ?? []).map(([id]) => `edge:${id}`).slice(0, 12);
          return { ok: false, error: `${show(args.circle)} is not a circle in view ${v.id}.${arcs.length ? ` Circles here: ${arcs.join(", ")}` : ""}` };
        }
        const id = ctx.newId("cm_");
        const next: DrawingSheet = { ...o.sheet, annotations: [...o.sheet.annotations, { type: "center_mark", id, view: v.id, circle: edgeName }] };
        return save(o.tab, next, `Added center mark on edge:${edgeName}`, { annotation: { id, type: "center_mark", view: v.id, circle: `edge:${edgeName}` } });
      }),
    },
    {
      name: "add_centerline",
      description: "Place a chain centerline bisecting two parallel edges or cylindrical faces in a drawing view.",
      parameters: obj({
        tab: TAB, sheet: SHEET, view: VIEW,
        a: { ...REF, description: "First edge, face, or vertex ref (edge:..., face:..., vertex:...)" },
        b: { ...REF, description: "Opposite edge, face, or vertex ref" },
      }, ["view", "a", "b"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const ta = targetOf(String(args.a));
        if ("error" in ta) return { ok: false, error: `a: ${ta.error}` };
        const tb = targetOf(String(args.b));
        if ("error" in tb) return { ok: false, error: `b: ${tb.error}` };
        const g = (await geometry(o.drawing, o.sheet)).views[v.id] as ViewGeo | undefined;
        if (!findTarget(g, ta.target)) return { ok: false, error: `a: ${show(args.a)} is not visible in ${v.id}.` };
        if (!findTarget(g, tb.target)) return { ok: false, error: `b: ${show(args.b)} is not visible in ${v.id}.` };
        const id = ctx.newId("cl_");
        const next: DrawingSheet = { ...o.sheet, annotations: [...o.sheet.annotations, { type: "centerline", id, view: v.id, a: ta.target, b: tb.target }] };
        return save(o.tab, next, `Added centerline in ${v.id}`, { annotation: { id, type: "centerline", view: v.id } });
      }),
    },
    {
      name: "add_bolt_circle",
      description: "Draw a bolt-circle pitch centerline and radial tick lines through circular holes on a pattern in a drawing view.",
      parameters: obj({
        tab: TAB, sheet: SHEET, view: VIEW,
        circles: { type: "array", items: { type: "string", minLength: 1 }, minItems: 2, maxItems: 64, description: "Circular edge refs (\"edge:<name>\") of the holes on the pitch circle" },
        center: { ...PT, description: "Optional pitch circle center in view-local model mm (computed from hole circle or centroid when omitted)" },
      }, ["view", "circles"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const v = o.sheet.views.find((x) => x.id === args.view);
        if (!v) return { ok: false, error: `view: no view ${show(args.view)}; views: ${viewIds(o.sheet)}` };
        const g = (await geometry(o.drawing, o.sheet)).views[v.id] as ViewGeo | undefined;
        const holes: P2[] = [];
        for (const r of args.circles as string[]) {
          const edgeName = r.replace(/^edge:/, "");
          const c = (g?.circles ?? []).find(([id]) => id === edgeName);
          if (!c) return { ok: false, error: `${show(r)} is not a circle in view ${v.id}.` };
          holes.push(c[1]);
        }
        const center: P2 = Array.isArray(args.center)
          ? (args.center as P2)
          : [holes.reduce((s, p) => s + p[0], 0) / holes.length, holes.reduce((s, p) => s + p[1], 0) / holes.length];
        const id = ctx.newId("bc_");
        const next: DrawingSheet = { ...o.sheet, annotations: [...o.sheet.annotations, { type: "bolt_circle", id, view: v.id, center, holes }] };
        return save(o.tab, next, `Added bolt circle centerline in ${v.id}`, { annotation: { id, type: "bolt_circle", view: v.id, center, holes: holes.length } });
      }),
    },
    {
      name: "add_note",
      description: "Place a general sheet note on a drawing (e.g. manufacturing notes, thread notes, tolerance notes). Places automatically in free space when position is omitted.",
      parameters: obj({
        tab: TAB, sheet: SHEET,
        text: { type: "string", minLength: 1, description: "Note text (supports multiple lines with \\n and {{field}} substitutions)" },
        position: { ...PT, description: "Anchor on the sheet, mm from the lower left (optional)" },
        height: { type: "number", exclusiveMinimum: 0, description: "Text height in sheet mm (default drawing font height)" },
      }, ["text"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const geo = o.sheet.views.length ? await geometry(o.drawing, o.sheet) : { views: {} };
        const text = String(args.text);
        const h = typeof args.height === "number" ? args.height : 3.5;
        const lines = text.split("\n");
        const w = Math.max(...lines.map((l) => l.length * h * 0.65), 20);
        const th = lines.length * h * 1.6;
        let pos = args.position as P2 | undefined;
        if (!pos) {
          const { frame } = frameAndTitle(o.sheet, o.drawing.standard);
          const p = freePosition(o.sheet, geo, o.drawing.standard, "", [[0, -th], [w, 0]], 1, [frame[0][0] + 6, frame[1][1] - 6], 4);
          pos = p ?? [frame[0][0] + 6, frame[1][1] - 6];
        }
        const id = ctx.newId("note_");
        const ann: Json & { id: string; type: string } = { type: "note", id, text, position: pos, ...(typeof args.height === "number" ? { height: args.height } : {}) };
        const next: DrawingSheet = { ...o.sheet, annotations: [...o.sheet.annotations, ann] };
        return save(o.tab, next, `Added note to ${o.tab.name}`, { annotation: { id, type: "note", position: pos } });
      }),
    },
    {
      name: "delete_annotation",
      description: "Remove an annotation (dimension, note, balloon, center mark, centerline, etc.) from a drawing sheet by id.",
      parameters: obj({
        tab: TAB, sheet: SHEET,
        annotation_id: { type: "string", minLength: 1, description: "Annotation id to remove" },
      }, ["annotation_id"]),
      mutates: true,
      run: (args) => guarded(async () => {
        const o = open(args);
        if ("error" in o) return { ok: false, error: o.error };
        const want = String(args.annotation_id);
        if (!o.sheet.annotations.some((a) => a.id === want)) {
          return { ok: false, error: `annotation_id: no annotation ${show(want)} on ${o.sheet.name}.` };
        }
        const next: DrawingSheet = { ...o.sheet, annotations: o.sheet.annotations.filter((a) => a.id !== want) };
        return save(o.tab, next, `Deleted annotation ${want} from ${o.tab.name}`, { deleted: want });
      }),
    },
  ];
}

// ------------------------------------------------------------------ PMI → drawing

/** A model ref ("face:x", "edge:y") as the edges a view draws it with: a face seen edge-on is a line, a hole looked down is its circle. */
function viewEdgesOf(g: ViewGeo | undefined, ref: string): string[] {
  if (!g) return [];
  const m = /^(face|edge):(.+)$/.exec(ref);
  if (!m) return [];
  if (m[1] === "edge") return findTarget(g, { edge: m[2] }) ? [m[2]] : [];
  return g.faces?.find((f) => f.id === m[2])?.edges?.filter((e) => findTarget(g, { edge: e })) ?? [];
}

function midOf(g: ViewGeo | undefined, edge: string): P2 | null {
  const e = g?.edges?.find(([id]) => id === edge);
  if (e) return [e[1].reduce((s, p) => s + p[0], 0) / e[1].length, e[1].reduce((s, p) => s + p[1], 0) / e[1].length];
  const c = g?.circles?.find(([id]) => id === edge);
  return c ? c[1] : null;
}

/** Pure: the drawing annotation for one PMI item, on the first view that can show it, or why none can. */
export function pmiAnnotation(id: string, it: PmiItem, views: readonly DrawingSheet["views"][number][], geo: DrawingGeometry): { annotation: Json & { id: string; type: string }; view: string } | { reason: string } {
  const aid = `pmi_${id}`;
  const refs = it.refs ?? [];
  const refs2 = it.refs2 ?? [];
  if (!refs.length && it.type !== "note") return { reason: "it is on no model face" };
  for (const v of views) {
    const g = geo.views[v.id] as ViewGeo | undefined;
    if (!g) continue;
    const sc = v.scale ?? 1;
    const toSheet = (p: P2): P2 => [v.position[0] + sc * p[0], v.position[1] + sc * p[1]];
    if (it.type === "gdt" || it.type === "datum" || it.type === "note") {
      const t = refs[0] ? targetOf(refs[0]) : null;
      if (t && "error" in t) return { reason: t.error };
      const target = t && "target" in t ? t.target : null;
      if (target && !findTarget(g, target)) continue;
      if (!target) return { reason: "a note on no feature: place it with add_leader_note" };
      if (it.type === "datum") return { view: v.id, annotation: { type: "datum", id: aid, letter: it.letter ?? "A", position: [0, 0], attach: { view: v.id, target }, offset: [0, -12] } };
      if (it.type === "note") return { view: v.id, annotation: { type: "note", id: aid, text: it.text ?? "", position: [0, 0], attach: { view: v.id, target, offset: [15, 12] } } };
      const frames = (it.frames ?? []).map((f) => ({ symbol: f.symbol, tolerance: f.tolerance, diameter_zone: !!f.diameter_zone, material_modifier: f.material_modifier ?? "none", datums: (f.datums ?? []).map((d) => ({ letter: d.letter, modifier: d.modifier ?? "none" })) }));
      return { view: v.id, annotation: { type: "gdt", id: aid, frames, position: [0, 0], attach: { view: v.id, target, offset: [15, 12] } } };
    }
    if (it.type === "surface_finish") {
      const e = viewEdgesOf(g, refs[0])[0];
      const at = e ? midOf(g, e) : null;
      if (!at) continue;
      const p = toSheet(at);
      // The symbol's tip sits on the surface's line, attached so it follows the model.
      return { view: v.id, annotation: { type: "surface_finish", id: aid, position: p, attach: { view: v.id, target: { edge: e } }, ra: it.ra ?? 3.2, ...(it.process ? { process: it.process } : {}), ...(it.lay ? { lay: it.lay } : {}) } };
    }
    // Dimensions.
    const style = { tolerance: it.tolerance ?? { type: "none" }, ...(it.precision != null ? { precision: it.precision } : {}), prefix: "", suffix: "" };
    if (it.dim === "diameter" || it.dim === "radius") {
      const circle = viewEdgesOf(g, refs[0]).find((e) => g.circles?.some(([cid]) => cid === e));
      if (!circle) continue;
      const c = g.circles!.find(([cid]) => cid === circle)!;
      const p = toSheet([c[1][0] + c[2] * 0.7, c[1][1] + c[2] * 0.7]);
      return { view: v.id, annotation: { type: "dimension", id: aid, kind: { type: it.dim }, refs: [{ view: v.id, target: { edge: circle } }], text_position: [p[0] + 8, p[1] + 8], ...style } };
    }
    if (it.dim === "angle") {
      const a = viewEdgesOf(g, refs[0])[0], b = viewEdgesOf(g, refs2[0] ?? refs[1] ?? "")[0];
      if (!a || !b) continue;
      const pa = midOf(g, a)!, pb = midOf(g, b)!;
      const p = toSheet([(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2]);
      return { view: v.id, annotation: { type: "dimension", id: aid, kind: { type: "angle" }, refs: [{ view: v.id, target: { edge: a } }, { view: v.id, target: { edge: b } }], text_position: [p[0] + 8, p[1] + 8], ...style } };
    }
    // Linear (and length): two features seen as lines, or one edge.
    const a = viewEdgesOf(g, refs[0]).find((e) => g.edges?.some(([eid]) => eid === e));
    const second = refs2[0] ?? refs[1];
    const b = second ? viewEdgesOf(g, second).find((e) => g.edges?.some(([eid]) => eid === e)) : undefined;
    if (!a || (second && !b)) continue;
    const ea = g.edges!.find(([eid]) => eid === a)![1];
    const dir: P2 = [ea[ea.length - 1][0] - ea[0][0], ea[ea.length - 1][1] - ea[0][1]];
    // Two lines: measured across them, so the dimension runs at right angles to their direction; one edge: along it.
    const across = !!b;
    const vertical = Math.abs(dir[1]) > Math.abs(dir[0]);
    const orientation = across ? (vertical ? "horizontal" : "vertical") : vertical ? "vertical" : "horizontal";
    const pa = midOf(g, a)!, pb = b ? midOf(g, b)! : pa;
    const bb = viewBounds(g);
    const mid: P2 = [(pa[0] + pb[0]) / 2, (pa[1] + pb[1]) / 2];
    const local: P2 = orientation === "horizontal" ? [mid[0], (bb ? bb[1][1] : mid[1]) + 10 / sc] : [(bb ? bb[1][0] : mid[0]) + 10 / sc, mid[1]];
    return { view: v.id, annotation: { type: "dimension", id: aid, kind: { type: "linear", orientation }, refs: [a, ...(b ? [b] : [])].map((e) => ({ view: v.id, target: { edge: e } })), text_position: toSheet(local), ...style } };
  }
  return { reason: it.type === "dimension" ? "no view shows its faces edge-on (as lines) or its hole end-on: add a projected or section view that does" : "no view shows its face" };
}

// ------------------------------------------------------------------ checker

export interface Finding {
  severity: "error" | "warning" | "info";
  code: string;
  message: string;
  sheet: string;
  view?: string;
  annotation?: string;
  /** How to fix it: a tool and its arguments, or words when no tool does it. */
  fix?: { tool: string; args: Record<string, unknown> } | string;
}

function danglingOf(sheet: DrawingSheet, geo: DrawingGeometry): { id: string; type: string; view: string; ref: unknown }[] {
  const out: { id: string; type: string; view: string; ref: unknown }[] = [];
  for (const a of sheet.annotations) {
    const at = a.attach as { view?: string; target?: Json } | undefined;
    if (!at?.view || !at.target) continue;
    if (!findTarget(geo.views[at.view] as ViewGeo | undefined, at.target)) out.push({ id: a.id, type: a.type, view: at.view, ref: at.target });
  }
  return out;
}

const pictorial = (v: DrawingSheet["views"][number]) =>
  (v.kind.type === "projected" && String(v.kind.direction ?? "").includes("_")) || (v.kind.type === "base" && (v.kind.orientation === "isometric" || v.kind.orientation === "dimetric"));

/** The view a dimension or annotation belongs to. */
function viewOfAnnotation(a: Json & { type: string }): string | null {
  if (typeof a.view === "string") return a.view;
  const refs = a.refs as { view?: string }[] | undefined;
  if (refs?.length && typeof refs[0].view === "string") return refs[0].view;
  const at = a.attach as { view?: string } | undefined;
  return at?.view ?? null;
}

/** Pure: the checker's findings for one sheet, from its kernel geometry and the part's title-block values. */
export function reviewSheet(
  s: DrawingSheet,
  geo: DrawingGeometry,
  props: Record<string, string>,
  tabName = "Drawing",
  opts: { isAssemblyTab?: (tabId: string) => boolean; standard?: unknown; dl?: DisplayListLike } = {},
): Finding[] {
  const out: Finding[] = [];
  const add = (f: Omit<Finding, "sheet">) => out.push({ sheet: s.id, ...f });
  const sheetName = s.name || s.id;
  if (!s.views.length) {
    add({ severity: "error", code: "no_views", message: `${sheetName} has no views.`, fix: { tool: "add_drawing_view", args: { tab: tabName, sheet: s.id } } });
    return out;
  }
  const anns = s.annotations;
  const dims = anns.filter((a) => a.type === "dimension");
  const hasBomTable = anns.some((a) => a.type === "bom_table" && !String(a.id).startsWith("ht_") && !String(a.id).startsWith("bt_"));
  const perView = new Map<string, number>();
  for (const a of anns) {
    if (!["dimension", "hole_callout"].includes(a.type)) continue;
    const v = viewOfAnnotation(a);
    if (v) perView.set(v, (perView.get(v) ?? 0) + 1);
  }
  for (const a of anns) if (a.type === "bom_table" && String(a.id).startsWith("ht_")) perView.set(String(a.id).slice(3), (perView.get(String(a.id).slice(3)) ?? 0) + 1);
  const viewHasBalloon = (vid: string) => anns.some((a) => a.type === "balloon" && viewOfAnnotation(a) === vid);
  const baseSourceOf = (viewId: string): string | null => {
    const seen = new Set<string>();
    let cur = s.views.find((x) => x.id === viewId);
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id);
      if (cur.kind.type === "base") return (cur.kind.source as { tab?: string } | undefined)?.tab ?? null;
      cur = s.views.find((x) => x.id === cur!.kind.parent);
    }
    return null;
  };
  // 1. Orthographic views that carry no size at all (assembly/exploded/section/detail views need not be dimensioned).
  for (const v of s.views) {
    if (pictorial(v) || v.kind.type === "detail") continue;
    const g = geo.views[v.id] as ViewGeo | undefined;
    if (!g) continue;
    if (!perView.get(v.id)) {
      const srcTab = baseSourceOf(v.id);
      const isAsm = Boolean(srcTab && opts.isAssemblyTab?.(srcTab)) ||
        (Array.isArray(g.edges) && g.edges.some(([e]) => String(e).includes("/"))) ||
        (hasBomTable && viewHasBalloon(v.id));
      const primary = v.kind.type === "base" && !isAsm;
      add({
        severity: primary ? "error" : "info",
        code: "view_undimensioned",
        view: v.id,
        message: isAsm
          ? `View ${v.id} is an assembly view without dimensions (use balloons/BOM or add_dimension for key overall/fit dimensions).`
          : `View ${v.id} carries no dimensions.`,
        fix: { tool: isAsm ? "add_balloons" : "auto_dimension", args: { tab: tabName, sheet: s.id, ...(isAsm ? {} : { view: v.id }) } },
      });
    }
  }
  // 2. Holes the kernel sees end-on with no callout and no diameter on any view.
  const holesCalled = new Set(anns.filter((a) => a.type === "hole_callout").map((a) => String(a.edge ?? "")));
  // A view with a hole table specifies every hole it looks down.
  const tabled = new Set(anns.filter((a) => a.type === "bom_table" && String(a.id).startsWith("ht_")).map((a) => String(a.id).slice(3)));
  for (const [vid, groups] of Object.entries(geo.holes ?? {})) if (tabled.has(vid)) for (const h of groups) holesCalled.add(h.edge);
  const diaEdges = new Set(dims.filter((d) => ["diameter", "radius"].includes(String((d.kind as Json | undefined)?.type))).flatMap((d) => ((d.refs as { target?: Json }[] | undefined) ?? []).map((r) => String(r.target?.edge ?? ""))));
  const featuresSized = new Set<string>();
  for (const groups of Object.values(geo.holes ?? {})) for (const h of groups) if (holesCalled.has(h.edge) || diaEdges.has(h.edge)) featuresSized.add(h.feature || h.edge);
  for (const [vid, groups] of Object.entries(geo.holes ?? {})) {
    for (const h of groups) {
      if (featuresSized.has(h.feature || h.edge)) continue;
      featuresSized.add(h.feature || h.edge);
      add({ severity: "error", code: "hole_unspecified", view: vid, message: `${h.count > 1 ? `${h.count}× ` : ""}hole ${h.callout || h.feature} has no size or callout.`, fix: { tool: "auto_dimension", args: { tab: tabName, sheet: s.id, view: vid } } });
    }
  }
  // 3. Dimensions whose model edge is no longer in its view.
  for (const d of dims) {
    for (const r of (d.refs as { view?: string; target?: Json }[] | undefined) ?? []) {
      if (!r.view || !r.target || typeof r.target.edge !== "string") continue;
      const g = geo.views[r.view] as ViewGeo | undefined;
      if (g && !findTarget(g, r.target)) {
        add({ severity: "error", code: "dimension_dangling", view: r.view, annotation: d.id, message: `Dimension ${d.id} measures edge ${r.target.edge}, which is no longer in view ${r.view}.`, fix: "Delete it and dimension the feature again (add_dimension), or run auto_dimension on the view." });
        break;
      }
    }
  }
  // 4. Attached GD&T, datums and notes whose feature is gone.
  for (const x of danglingOf(s, geo)) add({ severity: "error", code: "annotation_dangling", view: x.view, annotation: x.id, message: `${x.type} ${x.id} is attached to ${show(x.ref)}, which is no longer in view ${x.view}.`, fix: "Attach it to the feature again (add_gdt / add_datum_symbol / add_leader_note) and delete the old one." });
  // 5. The same size twice: identical kind and refs.
  const seen = new Map<string, string>();
  for (const d of dims) {
    const refs = ((d.refs as { view?: string; target?: Json }[] | undefined) ?? []).map((r) => `${r.view}:${JSON.stringify(r.target)}`).sort();
    if (!refs.length) continue;
    const key = `${JSON.stringify(d.kind)}|${refs.join(",")}`;
    const first = seen.get(key);
    if (first) add({ severity: "warning", code: "dimension_duplicate", annotation: d.id, view: viewOfAnnotation(d) ?? undefined, message: `Dimension ${d.id} repeats ${first} (ISO 129-1: each feature is dimensioned once).`, fix: `Delete ${d.id}, or mark it a reference dimension (tolerance type reference).` });
    else seen.set(key, d.id);
  }
  // 6. Datum references with no datum feature symbol.
  const letters = new Set(anns.filter((a) => a.type === "datum").map((a) => String(a.letter).toUpperCase()));
  const referenced = new Set<string>();
  for (const g of anns.filter((a) => a.type === "gdt")) {
    for (const f of (g.frames as { datums?: { letter: string }[] }[] | undefined) ?? []) {
      for (const d of f.datums ?? []) {
        for (const l of datumLettersOf(d.letter)) referenced.add(l);
      }
    }
  }
  for (const l of referenced) if (!letters.has(l)) add({ severity: "error", code: "datum_missing", message: `GD&T refers to datum ${l}, which has no datum feature symbol on ${sheetName}.`, fix: { tool: "add_datum_symbol", args: { tab: tabName, sheet: s.id, letter: l } } });
  // 7. Sections whose cut did not close, and the kernel's own notes on a view.
  for (const v of s.views) {
    const areas = geo.section_areas?.[v.id] ?? [];
    if (areas.some((a) => !a.closed)) add({ severity: "warning", code: "section_open", view: v.id, message: `Section ${String(v.kind.label ?? v.id)} has a cut loop that did not close; its hatch may be missing.`, fix: "Move the cutting plane off a tangent face or edge." });
    for (const n of (geo.views[v.id] as ViewGeo | undefined)?.notes ?? []) add({ severity: "warning", code: "view_note", view: v.id, message: `${v.id}: ${n}` });
  }
  // 8. Views off the sheet or overlapping each other.
  const [W, H] = sheetSize(s);
  const boxes: { id: string; b: [P2, P2] }[] = [];
  for (const v of s.views) {
    const vb = viewBounds(geo.views[v.id] as ViewGeo | undefined);
    if (!vb) continue;
    const sc = v.scale ?? 1;
    const b: [P2, P2] = [[v.position[0] + sc * vb[0][0], v.position[1] + sc * vb[0][1]], [v.position[0] + sc * vb[1][0], v.position[1] + sc * vb[1][1]]];
    boxes.push({ id: v.id, b });
    if (b[0][0] < 5 || b[0][1] < 5 || b[1][0] > W - 5 || b[1][1] > H - 5) add({ severity: "error", code: "view_off_sheet", view: v.id, message: `View ${v.id} runs past the sheet border.`, fix: "Move it, lower its scale, or use a larger sheet." });
  }
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].b;
      const c = boxes[j].b;
      const ox = Math.min(a[1][0], c[1][0]) - Math.max(a[0][0], c[0][0]);
      const oy = Math.min(a[1][1], c[1][1]) - Math.max(a[0][1], c[0][1]);
      if (ox > 2 && oy > 2) add({ severity: "warning", code: "views_overlap", view: boxes[j].id, message: `Views ${boxes[i].id} and ${boxes[j].id} overlap on the sheet.`, fix: "Move one with edit_drawing_view (get_drawing_layout shows each view's box and the title block)." });
    }
  }
  const std = opts.standard ?? (s.projection === "third_angle" ? "ansi" : "iso");
  const { title } = frameAndTitle(s, std);
  for (const { id, b } of boxes) {
    if (boxesOverlap(b, title, -1)) add({ severity: "warning", code: "view_on_title_block", view: id, message: `View ${id} overlaps the title block.`, fix: "Move it with edit_drawing_view, or lower its scale." });
  }
  const extraProbs = layoutProblems(s, geo, std, opts.dl);
  for (const p of extraProbs) {
    if (["view_off_frame", "views_overlap", "view_on_title_block"].includes(p.code)) continue;
    const isAnn = p.code.startsWith("annotation");
    add({
      severity: p.code === "table_off_frame" ? "error" : "warning",
      code: p.code,
      ...(p.views[0] ? { view: p.views[0] } : {}),
      ...(p.annotations?.[0] ? { annotation: p.annotations[0] } : {}),
      message: p.message,
      fix: isAnn
        ? { tool: "arrange_annotations", args: { tab: tabName, sheet: s.id } }
        : "Reposition the table or move overlapping views with edit_drawing_view.",
    });
  }
  // 9. Scales outside ISO 5455's series.
  for (const v of s.views) {
    const sc = v.scale ?? 1;
    if (!preferredScale(sc)) add({ severity: "info", code: "scale_nonstandard", view: v.id, message: `View ${v.id} is at ${sc < 1 ? `1:${round(1 / sc, 3)}` : `${round(sc, 3)}:1`}, not a preferred scale (ISO 5455: 1, 2, 5 × 10ⁿ).` });
  }
  // 10. Title block and general tolerance.
  const tb = (s.title_block ?? {}) as Record<string, unknown>;
  const val = (k: string, p?: string) => String(tb[k] ?? "").trim() || (p ? String(props[p] ?? "").trim() : "");
  const missing: string[] = [];
  if (!val("title", "name")) missing.push("title");
  if (!val("part_number", "part_number")) missing.push("part_number");
  if (!val("material", "material")) missing.push("material");
  if (!val("drawn_by")) missing.push("drawn_by");
  if (!val("date")) missing.push("date");
  if (missing.length) add({ severity: missing.some((m) => m === "part_number" || m === "material") ? "error" : "warning", code: "title_block_incomplete", message: `Title block has no ${missing.join(", ")} (ISO 7200).`, fix: { tool: "set_title_block", args: { tab: tabName, sheet: s.id, fields: Object.fromEntries(missing.map((m) => [m, "…"])) } } });
  const tolNote = anns.some((a) => a.type === "note" && /2768|UNLESS OTHERWISE|GENERAL TOL|ISO 22081/i.test(String(a.text ?? "")));
  if (!val("general_tolerances") && !tolNote) add({ severity: "warning", code: "no_general_tolerance", message: "No general tolerance: untoleranced sizes have no limits (ISO 22081 / ISO 2768, or an ASME title-block tolerance).", fix: { tool: "set_title_block", args: { tab: tabName, sheet: s.id, fields: { general_tolerances: "ISO 2768-mK" } } } });
  if (!(s.revision_table ?? []).length && !val("revision")) add({ severity: "info", code: "no_revision", message: "No revision recorded.", fix: { tool: "set_title_block", args: { tab: tabName, sheet: s.id, revision: { rev: "A", description: "Initial release" } } } });
  return out;
}
