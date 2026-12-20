/** Free-space ideation Canvas data model stored under `tab.kind.collections.{settings,items}`. */
import type { Op, Tab } from "../../doc/types";

export type CanvasGrid = "dots" | "lines" | "iso" | "none";
export type CanvasBg = "theme" | "paper" | "blueprint";
export type CanvasViewPlane = "front" | "top" | "right" | "iso" | "free";
export type CanvasColorToken = "ink" | "blue" | "red" | "green" | "amber" | "violet";
export type CanvasShapeKind = "rect" | "circle" | "ellipse" | "line" | "frame";
export type CanvasConnectorStyle = "arrow" | "revolute" | "slider" | "fixed" | "callout";

export interface CanvasSettings {
  grid: CanvasGrid;
  grid_mm: number;
  scale_px_per_mm: number;
  bg: CanvasBg;
  view_plane: CanvasViewPlane;
}

export const DEFAULT_CANVAS_SETTINGS: CanvasSettings = {
  grid: "dots",
  grid_mm: 10,
  scale_px_per_mm: 4,
  bg: "theme",
  view_plane: "front",
};

export interface CanvasBase {
  id: string;
  z: number;
}

export interface CanvasStroke extends CanvasBase {
  kind: "stroke";
  /** World px `[x, y, pressure?]`. */
  points: [number, number, number?][];
  color: CanvasColorToken;
  width: number;
  highlighter?: boolean;
  closed?: boolean;
}

export interface CanvasShape extends CanvasBase {
  kind: "shape";
  shape: CanvasShapeKind;
  x: number;
  y: number;
  w: number;
  h: number;
  color: CanvasColorToken;
  width: number;
  fill?: boolean;
  label?: string;
}

export interface CanvasConnector extends CanvasBase {
  kind: "connector";
  style: CanvasConnectorStyle;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  fromId?: string;
  toId?: string;
  label?: string;
  color: CanvasColorToken;
}

export interface CanvasDimension extends CanvasBase {
  kind: "dimension";
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  value: string;
  unit?: string;
  offset?: number;
  color: CanvasColorToken;
}

export interface CanvasText extends CanvasBase {
  kind: "text";
  style: "label" | "note";
  x: number;
  y: number;
  w?: number;
  text: string;
  color: CanvasColorToken;
  size?: number;
}

export interface CanvasImage extends CanvasBase {
  kind: "image";
  x: number;
  y: number;
  w: number;
  h: number;
  src: string;
  hash?: string;
  name?: string;
  opacity?: number;
  locked?: boolean;
}

export interface CanvasCadRef extends CanvasBase {
  kind: "cad_ref";
  x: number;
  y: number;
  targetTabId: string;
  targetName: string;
  targetKind: string;
  note?: string;
}

export type CanvasItem =
  | CanvasStroke
  | CanvasShape
  | CanvasConnector
  | CanvasDimension
  | CanvasText
  | CanvasImage
  | CanvasCadRef;

export interface Bounds {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

export const CANVAS_COLORS: readonly CanvasColorToken[] = ["ink", "blue", "red", "green", "amber", "violet"];

export function canvasCollections(tab: Tab | undefined): Record<string, Record<string, unknown>> {
  return tab && tab.kind.type === "canvas" ? tab.kind.collections : {};
}

export function readCanvasTab(tab: Tab | undefined): { settings: CanvasSettings; items: CanvasItem[] } {
  const colls = canvasCollections(tab);
  const rawSet = (colls.settings?.main ?? {}) as Partial<CanvasSettings>;
  const settings: CanvasSettings = {
    grid: rawSet.grid ?? DEFAULT_CANVAS_SETTINGS.grid,
    grid_mm: typeof rawSet.grid_mm === "number" && rawSet.grid_mm > 0 ? rawSet.grid_mm : DEFAULT_CANVAS_SETTINGS.grid_mm,
    scale_px_per_mm: typeof rawSet.scale_px_per_mm === "number" && rawSet.scale_px_per_mm > 0 ? rawSet.scale_px_per_mm : DEFAULT_CANVAS_SETTINGS.scale_px_per_mm,
    bg: rawSet.bg ?? DEFAULT_CANVAS_SETTINGS.bg,
    view_plane: rawSet.view_plane ?? DEFAULT_CANVAS_SETTINGS.view_plane,
  };
  const items = Object.values(colls.items ?? {})
    .filter((v): v is CanvasItem => !!v && typeof v === "object" && typeof (v as CanvasItem).id === "string" && typeof (v as CanvasItem).kind === "string")
    .sort((a, b) => (a.z ?? 0) - (b.z ?? 0) || a.id.localeCompare(b.id));
  return { settings, items };
}

export function nextZ(items: readonly CanvasItem[]): number {
  let max = 0;
  for (const it of items) if ((it.z ?? 0) > max) max = it.z;
  return max + 1;
}

export const setCanvasItemOp = (tabId: string, item: CanvasItem): Op => ({
  op: "set_entry",
  tab: tabId,
  collection: "items",
  id: item.id,
  value: item,
});

export const deleteCanvasItemOp = (tabId: string, id: string): Op => ({
  op: "set_entry",
  tab: tabId,
  collection: "items",
  id,
  value: null,
});

export const setCanvasSettingsOp = (tabId: string, settings: CanvasSettings): Op => ({
  op: "set_entry",
  tab: tabId,
  collection: "settings",
  id: "main",
  value: settings,
});

export function itemBounds(it: CanvasItem): Bounds {
  switch (it.kind) {
    case "stroke": {
      if (!it.points.length) return { minX: 0, minY: 0, maxX: 0, maxY: 0 };
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const [x, y] of it.points) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      const p = it.width * 0.5;
      return { minX: minX - p, minY: minY - p, maxX: maxX + p, maxY: maxY + p };
    }
    case "shape":
    case "image": {
      const minX = Math.min(it.x, it.x + it.w);
      const maxX = Math.max(it.x, it.x + it.w);
      const minY = Math.min(it.y, it.y + it.h);
      const maxY = Math.max(it.y, it.y + it.h);
      return { minX, minY, maxX, maxY };
    }
    case "connector":
    case "dimension":
      return { minX: Math.min(it.x1, it.x2), minY: Math.min(it.y1, it.y2), maxX: Math.max(it.x1, it.x2), maxY: Math.max(it.y1, it.y2) };
    case "text": {
      const s = it.size ?? 14;
      const lines = it.text.split("\n");
      const maxLen = Math.max(4, ...lines.map((l) => l.length));
      const w = it.w ?? (it.style === "note" ? 170 : Math.min(360, maxLen * s * 0.62 + 12));
      const h = it.style === "note" ? Math.max(54, lines.length * s * 1.4 + 24) : lines.length * s * 1.35 + 8;
      return { minX: it.x, minY: it.y, maxX: it.x + w, maxY: it.y + h };
    }
    case "cad_ref":
      return { minX: it.x, minY: it.y, maxX: it.x + Math.max(120, it.targetName.length * 7.5 + 48), maxY: it.y + 30 };
  }
}

export function canvasBounds(items: readonly CanvasItem[]): Bounds | null {
  if (!items.length) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const it of items) {
    const b = itemBounds(it);
    if (b.minX < minX) minX = b.minX;
    if (b.minY < minY) minY = b.minY;
    if (b.maxX > maxX) maxX = b.maxX;
    if (b.maxY > maxY) maxY = b.maxY;
  }
  return { minX, minY, maxX, maxY };
}

export function distToSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-9) return Math.hypot(px - x1, py - y1);
  const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / len2));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitTestItem(items: readonly CanvasItem[], x: number, y: number, tol = 8): CanvasItem | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it.kind === "stroke") {
      const r = tol + it.width * 0.5;
      for (let k = 1; k < it.points.length; k++) {
        const a = it.points[k - 1];
        const b = it.points[k];
        if (distToSegment(x, y, a[0], a[1], b[0], b[1]) <= r) return it;
      }
      if (it.points.length === 1 && Math.hypot(x - it.points[0][0], y - it.points[0][1]) <= r) return it;
      continue;
    }
    if (it.kind === "shape" && it.shape === "line") {
      if (distToSegment(x, y, it.x, it.y, it.x + it.w, it.y + it.h) <= tol + it.width * 0.5) return it;
      continue;
    }
    if (it.kind === "connector" || it.kind === "dimension") {
      if (distToSegment(x, y, it.x1, it.y1, it.x2, it.y2) <= tol + 4) return it;
      if (Math.hypot(x - it.x1, y - it.y1) <= tol + 4 || Math.hypot(x - it.x2, y - it.y2) <= tol + 4) return it;
      continue;
    }
    const b = itemBounds(it);
    if (it.kind === "shape" && it.shape === "frame") {
      // Hit frame border or top label strip so items inside remain clickable.
      const onStrip = y >= b.minY - 22 && y <= b.minY + 12 && x >= b.minX && x <= b.maxX;
      const nearEdge =
        x >= b.minX - tol && x <= b.maxX + tol && y >= b.minY - tol && y <= b.maxY + tol &&
        (Math.abs(x - b.minX) <= tol || Math.abs(x - b.maxX) <= tol || Math.abs(y - b.minY) <= tol || Math.abs(y - b.maxY) <= tol);
      if (onStrip || nearEdge) return it;
      continue;
    }
    if (x >= b.minX - tol && x <= b.maxX + tol && y >= b.minY - tol && y <= b.maxY + tol) return it;
  }
  return null;
}

export function translateItem(it: CanvasItem, dx: number, dy: number): CanvasItem {
  switch (it.kind) {
    case "stroke":
      return { ...it, points: it.points.map(([x, y, p]) => (p !== undefined ? [x + dx, y + dy, p] : [x + dx, y + dy])) };
    case "connector":
    case "dimension":
      return { ...it, x1: it.x1 + dx, y1: it.y1 + dy, x2: it.x2 + dx, y2: it.y2 + dy };
    default:
      return { ...it, x: it.x + dx, y: it.y + dy };
  }
}

export function newCanvasId(prefix = "ci"): string {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}
