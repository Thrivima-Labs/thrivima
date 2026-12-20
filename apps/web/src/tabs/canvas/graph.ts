/** Deterministic stroke recognition, dimension scale calibration & CAD spatial relationship graph. */
import type { Document, Tab } from "../../doc/types";
import {
  canvasBounds,
  distToSegment,
  itemBounds,
  readCanvasTab,
  type Bounds,
  type CanvasItem,
  type CanvasStroke,
  type CanvasViewPlane,
} from "./model";

export type RecognizedKind = "straight_segment" | "circle" | "arc" | "rectangle" | "polygon" | "freeform_curve";

export interface RecognizedStroke {
  recognized: RecognizedKind;
  closed: boolean;
  start?: [number, number];
  end?: [number, number];
  center?: [number, number];
  radius?: number;
  width?: number;
  height?: number;
  angleDeg?: number;
  vertices?: [number, number][];
  points: [number, number][];
}

export interface CanvasGraphItem {
  tag: string;
  id: string;
  kind: string;
  label?: string;
  style?: string;
  bbox_mm: [number, number, number, number];
  center_mm: [number, number];
  geometry: Record<string, unknown>;
  attached_to?: string;
  inside?: string;
  group?: string;
  role_hint?: string;
  dimensions?: string[];
  notes?: string[];
  relations?: string[];
  target?: { id: string; name: string; type: string; exists: boolean };
}

export interface CanvasConnection {
  from: string;
  to: string;
  kind: string;
  label?: string;
  at_mm?: [number, number];
}

export interface CanvasGraph {
  tab_id: string;
  tab_name: string;
  units: "mm";
  view_plane: CanvasViewPlane;
  scale: { px_per_mm: number; source: "dimensions" | "grid"; grid_mm: number };
  bounds_mm: [number, number];
  items: CanvasGraphItem[];
  connections: CanvasConnection[];
  chains: string[][];
  cad_links: { tag: string; tab_id: string; name: string; type: string; exists: boolean }[];
  summary: { total: number; strokes: number; shapes: number; connectors: number; dimensions: number; texts: number; images: number; cad_refs: number };
  /** Internal tag lookups (excluded from JSON prompt serialization via `compactGraph`). */
  tagById: Record<string, string>;
  idByTag: Record<string, string>;
  originPx: [number, number];
}

const r1 = (n: number) => Math.round(n * 10) / 10;
const r2 = (n: number) => Math.round(n * 100) / 100;

export function simplifyPoints(pts: readonly [number, number][], eps: number): [number, number][] {
  if (pts.length <= 2) return pts.map((p) => [p[0], p[1]]);
  let maxD = -1;
  let idx = 0;
  const [x1, y1] = pts[0];
  const [x2, y2] = pts[pts.length - 1];
  for (let i = 1; i < pts.length - 1; i++) {
    const d = distToSegment(pts[i][0], pts[i][1], x1, y1, x2, y2);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > eps) {
    const left = simplifyPoints(pts.slice(0, idx + 1), eps);
    const right = simplifyPoints(pts.slice(idx), eps);
    return [...left.slice(0, -1), ...right];
  }
  return [[x1, y1], [x2, y2]];
}

function pathLength(pts: readonly [number, number][]): number {
  let len = 0;
  for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return len;
}

/** Classify a raw hand-drawn stroke into a clean geometric primitive when confident. */
export function classifyStroke(stroke: CanvasStroke): RecognizedStroke {
  const raw: [number, number][] = stroke.points.map((p) => [p[0], p[1]]);
  if (raw.length < 2) {
    const p = raw[0] ?? [0, 0];
    return { recognized: "freeform_curve", closed: false, points: [p] };
  }
  const len = pathLength(raw);
  const first = raw[0];
  const last = raw[raw.length - 1];
  const chord = Math.hypot(last[0] - first[0], last[1] - first[1]);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of raw) {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  }
  const diag = Math.hypot(maxX - minX, maxY - minY);
  const closed = !!stroke.closed || (len > 24 && chord < Math.max(16, diag * 0.22));

  // 1) Straight line segment
  if (!closed && len > 8 && chord / len > 0.92) {
    return {
      recognized: "straight_segment",
      closed: false,
      start: first,
      end: last,
      angleDeg: r1((Math.atan2(-(last[1] - first[1]), last[0] - first[0]) * 180) / Math.PI),
      points: [first, last],
    };
  }

  // 2) Closed rectangle or polygon via Douglas-Peucker (before circle test so boxes with low radial CV aren't misread)
  const simp = simplifyPoints(closed ? [...raw, first] : raw, Math.max(3, diag * 0.06));
  if (closed) {
    const verts = simp.slice(0, -1);
    if (verts.length === 4) {
      let rightAngles = 0;
      for (let i = 0; i < 4; i++) {
        const prev = verts[(i + 3) % 4];
        const cur = verts[i];
        const next = verts[(i + 1) % 4];
        const a = [prev[0] - cur[0], prev[1] - cur[1]];
        const b = [next[0] - cur[0], next[1] - cur[1]];
        const la = Math.hypot(a[0], a[1]);
        const lb = Math.hypot(b[0], b[1]);
        if (la > 1 && lb > 1 && Math.abs((a[0] * b[0] + a[1] * b[1]) / (la * lb)) < 0.32) rightAngles++;
      }
      if (rightAngles >= 3) {
        return {
          recognized: "rectangle",
          closed: true,
          center: [(minX + maxX) * 0.5, (minY + maxY) * 0.5],
          width: maxX - minX,
          height: maxY - minY,
          vertices: verts,
          points: verts,
        };
      }
    }
    if (verts.length >= 3 && verts.length <= 8 && verts.length <= 5) {
      return { recognized: "polygon", closed: true, vertices: verts, points: verts };
    }
  }

  // 3) Circle or large arc (radial variance test)
  const cx = raw.reduce((s, p) => s + p[0], 0) / raw.length;
  const cy = raw.reduce((s, p) => s + p[1], 0) / raw.length;
  const radii = raw.map((p) => Math.hypot(p[0] - cx, p[1] - cy));
  const meanR = radii.reduce((s, v) => s + v, 0) / radii.length;
  const stdR = Math.sqrt(radii.reduce((s, v) => s + (v - meanR) ** 2, 0) / radii.length);
  const cv = meanR > 1e-3 ? stdR / meanR : 1;

  if (meanR > 6 && cv < 0.22) {
    let sweep = 0;
    for (let i = 1; i < raw.length; i++) {
      let da = Math.atan2(raw[i][1] - cy, raw[i][0] - cx) - Math.atan2(raw[i - 1][1] - cy, raw[i - 1][0] - cx);
      while (da > Math.PI) da -= 2 * Math.PI;
      while (da < -Math.PI) da += 2 * Math.PI;
      sweep += da;
    }
    if (closed || Math.abs(sweep) > (240 * Math.PI) / 180) {
      const boxCx = (minX + maxX) * 0.5;
      const boxCy = (minY + maxY) * 0.5;
      return {
        recognized: closed || Math.abs(sweep) > (300 * Math.PI) / 180 ? "circle" : "arc",
        closed: closed || Math.abs(sweep) > (300 * Math.PI) / 180,
        center: [boxCx, boxCy],
        radius: ((maxX - minX) + (maxY - minY)) * 0.25,
        points: simplifyPoints(raw, Math.max(2, diag * 0.04)).slice(0, 24),
      };
    }
  }

  if (closed) {
    const verts = simp.slice(0, -1);
    if (verts.length >= 6 && verts.length <= 8) {
      return { recognized: "polygon", closed: true, vertices: verts, points: verts };
    }
  }

  // 4) Freeform curve (cap vertices to keep prompt compact)
  let pts = simp;
  if (pts.length > 24) {
    const step = (pts.length - 1) / 23;
    pts = Array.from({ length: 24 }, (_, i) => pts[Math.round(i * step)]);
  }
  return { recognized: "freeform_curve", closed, points: pts };
}

const UNIT_TO_MM: Record<string, number> = { mm: 1, cm: 10, m: 1000, in: 25.4, inch: 25.4, inches: 25.4 };

export function parseDimensionMm(raw: string, unitHint?: string): number | null {
  const m = raw.trim().match(/^([0-9]+(?:\.[0-9]+)?)\s*(mm|cm|m|in|inch|inches)?$/i);
  if (!m) return null;
  const v = Number(m[1]);
  if (!Number.isFinite(v) || v <= 0) return null;
  const u = (m[2] ?? unitHint ?? "mm").toLowerCase();
  return v * (UNIT_TO_MM[u] ?? 1);
}

export function calibrateScale(items: readonly CanvasItem[], fallbackPxPerMm: number): { pxPerMm: number; source: "dimensions" | "grid" } {
  const ratios: number[] = [];
  for (const it of items) {
    if (it.kind !== "dimension") continue;
    const mm = parseDimensionMm(it.value, it.unit);
    const px = Math.hypot(it.x2 - it.x1, it.y2 - it.y1);
    if (mm && mm > 0 && px > 6) ratios.push(px / mm);
  }
  if (!ratios.length) return { pxPerMm: fallbackPxPerMm > 0 ? fallbackPxPerMm : 4, source: "grid" };
  ratios.sort((a, b) => a - b);
  const mid = ratios.length >> 1;
  const pxPerMm = ratios.length % 2 ? ratios[mid] : (ratios[mid - 1] + ratios[mid]) * 0.5;
  return { pxPerMm: Math.max(0.05, r2(pxPerMm)), source: "dimensions" };
}

const isGeom = (it: CanvasItem) => (it.kind === "shape" && it.shape !== "frame") || (it.kind === "stroke" && !it.highlighter);
const centerOf = (b: Bounds): [number, number] => [(b.minX + b.maxX) * 0.5, (b.minY + b.maxY) * 0.5];
const areaOf = (b: Bounds) => Math.max(0, (b.maxX - b.minX) * (b.maxY - b.minY));
const contains = (outer: Bounds, inner: Bounds, pad = 2) =>
  inner.minX >= outer.minX - pad && inner.maxX <= outer.maxX + pad && inner.minY >= outer.minY - pad && inner.maxY <= outer.maxY + pad;

function boxDist(a: Bounds, b: Bounds): number {
  const dx = Math.max(0, a.minX - b.maxX, b.minX - a.maxX);
  const dy = Math.max(0, a.minY - b.maxY, b.minY - a.maxY);
  return Math.hypot(dx, dy);
}

export function buildCanvasGraph(tab: Tab | undefined, doc?: Document | null): CanvasGraph {
  const { settings, items } = readCanvasTab(tab);
  const scale = calibrateScale(items, settings.scale_px_per_mm);
  const bounds = canvasBounds(items) ?? { minX: 0, minY: 0, maxX: 0, maxY: 0 };
  const originPx: [number, number] = [bounds.minX, bounds.maxY]; // bottom-left of content = (0, 0) mm (+Y up)
  const toMm = (px: number, py: number): [number, number] => [r1((px - originPx[0]) / scale.pxPerMm), r1((originPx[1] - py) / scale.pxPerMm)];
  const lenMm = (px: number) => r1(px / scale.pxPerMm);

  const tagById: Record<string, string> = {};
  const idByTag: Record<string, string> = {};
  const bMap = new Map<string, Bounds>();
  const recMap = new Map<string, RecognizedStroke>();
  items.forEach((it, idx) => {
    const tag = `#${idx + 1}`;
    tagById[it.id] = tag;
    idByTag[tag] = it.id;
    bMap.set(it.id, itemBounds(it));
    if (it.kind === "stroke") recMap.set(it.id, classifyStroke(it));
  });

  const graphItems = new Map<string, CanvasGraphItem>();
  const summary = { total: items.length, strokes: 0, shapes: 0, connectors: 0, dimensions: 0, texts: 0, images: 0, cad_refs: 0 };
  const cadLinks: CanvasGraph["cad_links"] = [];

  for (const it of items) {
    const tag = tagById[it.id];
    const b = bMap.get(it.id)!;
    const bl = toMm(b.minX, b.maxY);
    const tr = toMm(b.maxX, b.minY);
    const c = centerOf(b);
    const base: CanvasGraphItem = {
      tag,
      id: it.id,
      kind: it.kind,
      bbox_mm: [bl[0], bl[1], tr[0], tr[1]],
      center_mm: toMm(c[0], c[1]),
      geometry: {},
    };
    if (it.kind === "stroke") {
      summary.strokes++;
      const rec = recMap.get(it.id)!;
      base.kind = `stroke:${rec.recognized}`;
      if (it.highlighter) base.style = "highlighter";
      if (rec.recognized === "straight_segment" && rec.start && rec.end) {
        base.geometry = { start_mm: toMm(rec.start[0], rec.start[1]), end_mm: toMm(rec.end[0], rec.end[1]), length_mm: lenMm(Math.hypot(rec.end[0] - rec.start[0], rec.end[1] - rec.start[1])), angle_deg: rec.angleDeg };
      } else if ((rec.recognized === "circle" || rec.recognized === "arc") && rec.center && rec.radius) {
        base.geometry = { center_mm: toMm(rec.center[0], rec.center[1]), diameter_mm: lenMm(rec.radius * 2), closed: rec.closed };
      } else if (rec.recognized === "rectangle" && rec.width !== undefined && rec.height !== undefined) {
        base.geometry = { width_mm: lenMm(rec.width), height_mm: lenMm(rec.height), closed: true };
      } else {
        base.geometry = { closed: rec.closed, points_mm: rec.points.map(([x, y]) => toMm(x, y)) };
      }
    } else if (it.kind === "shape") {
      summary.shapes++;
      base.kind = it.shape;
      if (it.label) base.label = it.label;
      if (it.shape === "line") {
        base.geometry = { start_mm: toMm(it.x, it.y), end_mm: toMm(it.x + it.w, it.y + it.h), length_mm: lenMm(Math.hypot(it.w, it.h)) };
      } else if (it.shape === "circle" || it.shape === "ellipse") {
        base.geometry = { width_mm: lenMm(Math.abs(it.w)), height_mm: lenMm(Math.abs(it.h)), ...(it.shape === "circle" ? { diameter_mm: lenMm((Math.abs(it.w) + Math.abs(it.h)) * 0.5) } : {}) };
      } else {
        base.geometry = { width_mm: lenMm(Math.abs(it.w)), height_mm: lenMm(Math.abs(it.h)) };
      }
    } else if (it.kind === "connector") {
      summary.connectors++;
      base.style = it.style;
      if (it.label) base.label = it.label;
      base.geometry = { from_mm: toMm(it.x1, it.y1), to_mm: toMm(it.x2, it.y2) };
    } else if (it.kind === "dimension") {
      summary.dimensions++;
      base.label = it.unit && !it.value.toLowerCase().includes(it.unit.toLowerCase()) ? `${it.value} ${it.unit}` : it.value;
      base.geometry = { p1_mm: toMm(it.x1, it.y1), p2_mm: toMm(it.x2, it.y2), measured_mm: lenMm(Math.hypot(it.x2 - it.x1, it.y2 - it.y1)) };
    } else if (it.kind === "text") {
      summary.texts++;
      base.style = it.style;
      base.label = it.text;
    } else if (it.kind === "image") {
      summary.images++;
      if (it.name) base.label = it.name;
      base.geometry = { width_mm: lenMm(Math.abs(it.w)), height_mm: lenMm(Math.abs(it.h)) };
    } else if (it.kind === "cad_ref") {
      summary.cad_refs++;
      const exists = doc ? !!doc.tabs[it.targetTabId] : true;
      base.label = it.targetName;
      base.target = { id: it.targetTabId, name: it.targetName, type: it.targetKind, exists };
      if (it.note) base.notes = [it.note];
      cadLinks.push({ tag, tab_id: it.targetTabId, name: it.targetName, type: it.targetKind, exists });
    }
    graphItems.set(it.id, base);
  }

  const geomItems = items.filter(isGeom);
  const frames = items.filter((it) => it.kind === "shape" && it.shape === "frame");

  // Frame grouping + nested containment (circles/rects inside larger shapes = holes/features)
  for (const it of items) {
    const g = graphItems.get(it.id)!;
    const b = bMap.get(it.id)!;
    if (!(it.kind === "shape" && it.shape === "frame")) {
      const f = frames
        .filter((fr) => contains(bMap.get(fr.id)!, b, 8))
        .sort((a, c) => areaOf(bMap.get(a.id)!) - areaOf(bMap.get(c.id)!))[0];
      if (f && f.kind === "shape") {
        g.inside = tagById[f.id];
        if (f.label) g.group = f.label;
      }
    }
    if (isGeom(it)) {
      const container = geomItems
        .filter((other) => other.id !== it.id && areaOf(bMap.get(other.id)!) > areaOf(b) * 1.4 && contains(bMap.get(other.id)!, b, 4))
        .sort((a, c) => areaOf(bMap.get(a.id)!) - areaOf(bMap.get(c.id)!))[0];
      if (container) {
        g.inside = tagById[container.id];
        const rec = it.kind === "stroke" ? recMap.get(it.id)?.recognized : it.kind === "shape" ? it.shape : undefined;
        if (rec === "circle" || rec === "ellipse" || rec === "rect" || rec === "rectangle") g.role_hint = "interior_feature_or_hole";
      }
    }
  }

  // Bind text & dimension labels to closest geometry/frame/connector within proximity threshold
  // (prefer actual geometry over frames when both are nearby)
  const attachTargets = items.filter((it) => isGeom(it) || it.kind === "connector" || (it.kind === "shape" && it.shape === "frame"));
  const maxAttachPx = Math.max(90, 28 * scale.pxPerMm);
  for (const it of items) {
    if (it.kind !== "text" && it.kind !== "dimension") continue;
    const b = bMap.get(it.id)!;
    const g = graphItems.get(it.id)!;
    let best: CanvasItem | null = null;
    let bestD = maxAttachPx;
    for (const target of attachTargets) {
      const tb = bMap.get(target.id)!;
      const raw = it.kind === "dimension"
        ? Math.min(boxDist({ minX: it.x1, minY: it.y1, maxX: it.x1, maxY: it.y1 }, tb), boxDist({ minX: it.x2, minY: it.y2, maxX: it.x2, maxY: it.y2 }, tb), boxDist(b, tb))
        : boxDist(b, tb);
      const d = target.kind === "shape" && target.shape === "frame" ? raw + 24 : raw;
      if (d < bestD) {
        bestD = d;
        best = target;
      }
    }
    if (best) {
      g.attached_to = tagById[best.id];
      const tg = graphItems.get(best.id)!;
      if (it.kind === "dimension") (tg.dimensions ??= []).push(g.label ?? it.value);
      else (tg.notes ??= []).push(it.text);
    }
  }

  // Connections: explicit connectors + near-touching geometry endpoints
  const connections: CanvasConnection[] = [];
  const adj = new Map<string, Set<string>>();
  const addEdge = (a: string, b: string, kind: string, label?: string, atPx?: [number, number]) => {
    if (a === b) return;
    connections.push({ from: a, to: b, kind, ...(label ? { label } : {}), ...(atPx ? { at_mm: toMm(atPx[0], atPx[1]) } : {}) });
    if (!adj.has(a)) adj.set(a, new Set());
    if (!adj.has(b)) adj.set(b, new Set());
    adj.get(a)!.add(b);
    adj.get(b)!.add(a);
  };
  const nearestItem = (px: number, py: number, excludeId: string): CanvasItem | null => {
    let best: CanvasItem | null = null;
    let bestD = 36;
    for (const target of items) {
      if (target.id === excludeId || target.kind === "text" || target.kind === "dimension" || target.kind === "connector" || target.kind === "cad_ref") continue;
      const d = boxDist({ minX: px, minY: py, maxX: px, maxY: py }, bMap.get(target.id)!);
      if (d < bestD) {
        bestD = d;
        best = target;
      }
    }
    return best;
  };
  for (const it of items) {
    if (it.kind !== "connector") continue;
    const fromIt = (it.fromId && items.find((x) => x.id === it.fromId)) || nearestItem(it.x1, it.y1, it.id);
    const toIt = (it.toId && items.find((x) => x.id === it.toId)) || nearestItem(it.x2, it.y2, it.id);
    if (fromIt && toIt) addEdge(tagById[fromIt.id], tagById[toIt.id], it.style, it.label, [(it.x1 + it.x2) * 0.5, (it.y1 + it.y2) * 0.5]);
  }
  const touchTol = Math.max(10, 2.5 * scale.pxPerMm);
  for (let i = 0; i < geomItems.length; i++) {
    for (let j = i + 1; j < geomItems.length; j++) {
      const a = geomItems[i];
      const b = geomItems[j];
      const ga = graphItems.get(a.id)!;
      const gb = graphItems.get(b.id)!;
      if (ga.inside === gb.tag || gb.inside === ga.tag) continue;
      const ba = bMap.get(a.id)!;
      const bb = bMap.get(b.id)!;
      if (boxDist(ba, bb) <= touchTol) {
        const already = connections.some((c) => (c.from === ga.tag && c.to === gb.tag) || (c.from === gb.tag && c.to === ga.tag));
        if (!already) addEdge(ga.tag, gb.tag, "touches");
      }
    }
  }

  // Ordered connected chains (e.g. Base -> Link 1 -> Link 2 -> Gripper)
  const chains: string[][] = [];
  const seen = new Set<string>();
  for (const node of adj.keys()) {
    if (seen.has(node)) continue;
    const comp: string[] = [];
    const stack = [node];
    seen.add(node);
    while (stack.length) {
      const cur = stack.pop()!;
      comp.push(cur);
      for (const nxt of adj.get(cur) ?? []) {
        if (!seen.has(nxt)) {
          seen.add(nxt);
          stack.push(nxt);
        }
      }
    }
    if (comp.length >= 2) {
      comp.sort((a, b) => {
        const ia = graphItems.get(idByTag[a])!;
        const ib = graphItems.get(idByTag[b])!;
        return ia.center_mm[1] - ib.center_mm[1] || ia.center_mm[0] - ib.center_mm[0];
      });
      chains.push(comp);
    }
  }

  // Lightweight pairwise relative positions (only for primary geometry items, cap noise)
  const primaries = geomItems.filter((it) => !graphItems.get(it.id)?.inside).slice(0, 12);
  for (let i = 0; i < primaries.length; i++) {
    const a = graphItems.get(primaries[i].id)!;
    const rels: string[] = [];
    for (let j = 0; j < primaries.length && rels.length < 3; j++) {
      if (i === j) continue;
      const b = graphItems.get(primaries[j].id)!;
      const dx = b.center_mm[0] - a.center_mm[0];
      const dy = b.center_mm[1] - a.center_mm[1];
      if (Math.abs(dx) < 3 && Math.abs(dy) < 3) rels.push(`coaxial_with ${b.tag}`);
      else if (Math.abs(dx) < 3) rels.push(`aligned_x_with ${b.tag}`);
      else if (Math.abs(dy) < 3) rels.push(`aligned_y_with ${b.tag}`);
      else if (Math.abs(dy) >= Math.abs(dx)) rels.push(`${dy > 0 ? "below" : "above"} ${b.tag}`);
      else rels.push(`${dx > 0 ? "left_of" : "right_of"} ${b.tag}`);
    }
    if (rels.length) a.relations = rels;
  }

  return {
    tab_id: tab?.id ?? "",
    tab_name: tab?.name ?? "Canvas",
    units: "mm",
    view_plane: settings.view_plane,
    scale: { px_per_mm: scale.pxPerMm, source: scale.source, grid_mm: settings.grid_mm },
    bounds_mm: [lenMm(bounds.maxX - bounds.minX), lenMm(bounds.maxY - bounds.minY)],
    items: items.map((it) => graphItems.get(it.id)!),
    connections,
    chains,
    cad_links: cadLinks,
    summary,
    tagById,
    idByTag,
    originPx,
  };
}

/** Compact serializable view of the graph sent inside `<canvas_context>`. */
export function compactCanvasGraph(g: CanvasGraph): Record<string, unknown> {
  return {
    tab_id: g.tab_id,
    tab_name: g.tab_name,
    units: g.units,
    view_plane: g.view_plane,
    scale: g.scale,
    bounds_mm: g.bounds_mm,
    summary: g.summary,
    items: g.items,
    connections: g.connections,
    chains: g.chains,
    ...(g.cad_links.length ? { cad_links: g.cad_links } : {}),
  };
}
