/**
 * Moving annotations by hand on the sheet: the whole annotation (its text,
 * frame, balloon or symbol) and, once it is selected, each point a leader
 * passes through and the arrow at its end. The Arrange command clears
 * overlaps automatically; this is for putting things where the drafter wants
 * them.
 *
 * Every annotation has one free point that places it (`text_position` for a
 * dimension, `position` for the rest — or `attach.offset` / `datum.offset`
 * relative to its attached model feature for PMI-transferred and feature-
 * attached notes, GD&T frames and datums). A free note's or GD&T frame's
 * leader is a list of free points, the arrow at the last; a weld symbol's
 * arrow is a free point. Balloons, datums, datum targets, finish symbols, and
 * attached notes/GD&T frames point at model geometry (`attach`): their arrow
 * follows the model, so dragging it re-attaches it to the edge or vertex it is
 * dropped on, or to that spot of the view. Pure, so the tab and its tests
 * share it.
 */
import type { Annotation, DisplayItem, P2, Pick, Sheet, ViewGeometry } from "./model";
import { effectiveViewGeom, localPointToSheet, nearestView, sheetToLocalUnbroken, toSheet, type HitBox } from "./picking";

/** Which point of an annotation a drag moves. */
export type Handle =
  /** The annotation itself. */
  | { kind: "body" }
  /** A note's or GD&T frame's leader point (`index` = its last: the arrow). */
  | { kind: "leader"; index: number }
  /** A weld symbol's arrow tip. */
  | { kind: "arrow" }
  /** The arrow of an annotation attached to model geometry. */
  | { kind: "attach" };

export interface HandlePoint {
  handle: Handle;
  at: P2;
  /** An arrow tip (drawn as a diamond), not a bend or the body. */
  arrow: boolean;
}

export interface AttachRef {
  view: string;
  target: Record<string, unknown>;
  offset?: P2;
}

export interface BodyContext {
  sheet?: Sheet;
  geoms?: Readonly<Record<string, ViewGeometry>>;
  items?: readonly DisplayItem[];
}

const isP2 = (v: unknown): v is P2 => Array.isArray(v) && v.length === 2 && v.every((x) => typeof x === "number" && Number.isFinite(x));
const isAttachRef = (v: unknown): v is AttachRef =>
  !!v && typeof v === "object" && typeof (v as { view?: unknown }).view === "string" && !!(v as { target?: unknown }).target && typeof (v as { target?: unknown }).target === "object";

function polylineLength(pl: readonly P2[]): number {
  let total = 0;
  for (let i = 1; i < pl.length; i++) total += Math.hypot(pl[i][0] - pl[i - 1][0], pl[i][1] - pl[i - 1][1]);
  return total;
}

function polylineMidpoint(pl: readonly P2[]): P2 {
  const total = polylineLength(pl);
  let acc = 0;
  for (let i = 1; i < pl.length; i++) {
    const a = pl[i - 1];
    const b = pl[i];
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (acc + l >= total / 2 && l > 0) {
      const t = (total / 2 - acc) / l;
      return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
    }
    acc += l;
  }
  return pl[0] ?? [0, 0];
}

function isStraight(pl: readonly P2[]): boolean {
  if (pl.length < 2) return false;
  const a = pl[0];
  const b = pl[pl.length - 1];
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
  if (l < 1e-9) return false;
  const dx = (b[0] - a[0]) / l;
  const dy = (b[1] - a[1]) / l;
  const tol = 1e-6 * Math.max(l, 1);
  return pl.every((p) => Math.abs(dx * (p[1] - a[1]) - dy * (p[0] - a[0])) <= tol);
}

function nearestOnPolyline(pl: readonly P2[], p: P2): P2 | null {
  if (!pl.length) return null;
  if (pl.length === 1) return pl[0];
  let best: P2 = pl[0];
  let bestD = Infinity;
  for (let i = 1; i < pl.length; i++) {
    const a = pl[i - 1];
    const b = pl[i];
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const l2 = dx * dx + dy * dy;
    const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
    const q: P2 = [a[0] + dx * t, a[1] + dy * t];
    const d = Math.hypot(q[0] - p[0], q[1] - p[1]);
    if (d < bestD) {
      bestD = d;
      best = q;
    }
  }
  return best;
}

/**
 * Resolves the sheet-mm anchor of an annotation's feature reference
 * (mirrors `Ctx::resolve_target` + `Feat::anchor` in `crates/gc-drawing/src/render/mod.rs`).
 */
export function resolveAttachAnchor(
  sheet: Sheet | undefined,
  geoms: Readonly<Record<string, ViewGeometry>> | undefined,
  viewId: string,
  target: Record<string, unknown>,
): P2 | null {
  if (!sheet) return null;
  const v = sheet.views.find((x) => x.id === viewId);
  if (!v) return null;
  if (isP2(target.point)) return localPointToSheet(v, target.point);
  const g = effectiveViewGeom(v, geoms?.[viewId]);
  if (!g) return null;
  if (typeof target.vertex === "string") {
    const pt = g.vertices?.find(([id]) => id === target.vertex)?.[1];
    return pt ? toSheet(v, pt) : null;
  }
  if (typeof target.edge === "string") {
    const c = g.circles?.find(([id]) => id === target.edge);
    if (c) return toSheet(v, c[1]);
    const pieces = (g.edges ?? []).filter(([id]) => id === target.edge).map(([, pl]) => pl);
    const pl = pieces.flat().map((q) => toSheet(v, q));
    if (!pl.length) return null;
    if (pl.length === 1) return pl[0];
    if (isStraight(pl)) {
      const a = pl[0];
      const b = pl[pl.length - 1];
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
    return polylineMidpoint(pl);
  }
  if (typeof target.face === "string") {
    const f = g.faces?.find((x) => x.id === target.face);
    if (!f) return null;
    if (f.circle) return toSheet(v, f.circle[0]);
    const rawLines: P2[][] = [
      ...(f.lines ?? []),
      ...(g.edges ?? []).filter(([id]) => (f.edges ?? []).includes(id)).map(([, pl]) => pl),
    ];
    const lines = rawLines.filter((l) => l.length > 0).map((l) => l.map((q) => toSheet(v, q)));
    const anchor = f.point ? toSheet(v, f.point) : null;
    if (!lines.length) return anchor;
    if (lines.length === 1 && lines[0].length >= 2 && isStraight(lines[0])) {
      const a = lines[0][0];
      const b = lines[0][lines[0].length - 1];
      return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
    }
    let a = anchor;
    if (!a) {
      let longest = lines[0];
      let maxLen = polylineLength(longest);
      for (let i = 1; i < lines.length; i++) {
        const l = polylineLength(lines[i]);
        if (l > maxLen) {
          maxLen = l;
          longest = lines[i];
        }
      }
      a = polylineMidpoint(longest);
    }
    let best: P2 | null = null;
    let bestD = Infinity;
    for (const l of lines) {
      const q = nearestOnPolyline(l, a);
      if (!q) continue;
      const d = Math.hypot(q[0] - a[0], q[1] - a[1]);
      if (d < bestD) {
        bestD = d;
        best = q;
      }
    }
    return best ?? a;
  }
  return null;
}

/** Fallback rendered body position read from display-list items when geometry is unavailable. */
function renderedBodyFromItems(a: Annotation, items: readonly DisplayItem[] | undefined): P2 | null {
  if (!items?.length) return null;
  if (a.type === "datum") {
    const txt = items.find((it) => it.type === "text" && it.pos);
    return txt?.pos ?? null;
  }
  if (a.type === "note") {
    const txt = items.find((it) => it.type === "text" && it.pos);
    if (!txt?.pos) return null;
    const h = typeof a.height === "number" ? a.height : txt.height ?? 3.5;
    return [txt.pos[0], txt.pos[1] + h];
  }
  if (a.type === "gdt") {
    const rect = items.find((it) => it.type === "polyline" && it.closed && (it.pts?.length ?? 0) >= 4);
    if (!rect?.pts?.length) return null;
    let minX = Infinity;
    let maxY = -Infinity;
    for (const pt of rect.pts) {
      if (pt[0] < minX) minX = pt[0];
      if (pt[1] > maxY) maxY = pt[1];
    }
    return Number.isFinite(minX) && Number.isFinite(maxY) ? [minX, maxY] : null;
  }
  return null;
}

/** True when `a` is placed via `attach.offset` (note/gdt) or `datum.offset` (datum). */
export function usesAttachOffset(a: Annotation): boolean {
  if ((a.type === "note" || a.type === "gdt") && isAttachRef(a.attach)) return true;
  if (a.type === "datum" && isP2(a.offset) && isAttachRef(a.attach)) return true;
  return false;
}

/** The field that places `a` on the sheet, if it has one. */
export function bodyKey(a: Annotation): "text_position" | "position" | null {
  if (isP2(a.text_position)) return "text_position";
  if (isP2(a.position)) return "position";
  return null;
}

/** Where `a` sits (its placing point on the sheet), if it can be moved. */
export function bodyPoint(a: Annotation, ctx?: BodyContext): P2 | null {
  if ((a.type === "note" || a.type === "gdt") && isAttachRef(a.attach)) {
    const off: P2 = isP2(a.attach.offset) ? a.attach.offset : [0, 0];
    const anchor = resolveAttachAnchor(ctx?.sheet, ctx?.geoms, a.attach.view, a.attach.target);
    if (anchor) return [anchor[0] + off[0], anchor[1] + off[1]];
    const drawn = renderedBodyFromItems(a, ctx?.items);
    if (drawn) return drawn;
  }
  if (a.type === "datum" && isP2(a.offset) && isAttachRef(a.attach)) {
    const anchor = resolveAttachAnchor(ctx?.sheet, ctx?.geoms, a.attach.view, a.attach.target);
    if (anchor) return [anchor[0] + a.offset[0], anchor[1] + a.offset[1]];
    const drawn = renderedBodyFromItems(a, ctx?.items);
    if (drawn) return drawn;
  }
  const k = bodyKey(a);
  return k ? (a[k] as P2) : null;
}

/** Annotations whose arrow points at model geometry through `attach`. */
const ATTACHED = new Set(["balloon", "datum", "datum_target", "surface_finish"]);

/**
 * The tip of an attached annotation's leader as drawn: of the ends of its
 * lines and polylines, the one farthest from where the annotation sits.
 */
export function drawnTip(a: Annotation, items: readonly DisplayItem[], ctx?: BodyContext): P2 | null {
  const at = bodyPoint(a, { ...ctx, items });
  if (!at) return null;
  let best: { p: P2; d: number } | null = null;
  const consider = (p: P2 | undefined) => {
    if (!p) return;
    const d = Math.hypot(p[0] - at[0], p[1] - at[1]);
    if (!best || d > best.d) best = { p, d };
  };
  for (const it of items) {
    if (it.type === "line") {
      consider(it.a);
      consider(it.b);
    } else if (it.type === "polyline" && it.pts?.length && !it.closed) {
      consider(it.pts[0]);
      consider(it.pts[it.pts.length - 1]);
    }
  }
  return (best as { p: P2; d: number } | null)?.p ?? null;
}

/** The handles a selected annotation shows: its body, then its leader points or arrow. */
export function handlesOf(a: Annotation, items: readonly DisplayItem[], ctx?: BodyContext): HandlePoint[] {
  const out: HandlePoint[] = [];
  const fullCtx: BodyContext = { ...ctx, items };
  const body = bodyPoint(a, fullCtx);
  if (body) out.push({ handle: { kind: "body" }, at: body, arrow: false });
  const attachedNoteOrGdt = (a.type === "note" || a.type === "gdt") && isAttachRef(a.attach);
  if ((a.type === "note" || a.type === "gdt") && !attachedNoteOrGdt && Array.isArray(a.leader)) {
    const pts = (a.leader as unknown[]).filter(isP2);
    pts.forEach((p, index) => out.push({ handle: { kind: "leader", index }, at: p, arrow: index === pts.length - 1 }));
  }
  if (a.type === "weld_symbol" && isP2(a.arrow)) out.push({ handle: { kind: "arrow" }, at: a.arrow, arrow: true });
  if ((ATTACHED.has(a.type) || attachedNoteOrGdt) && isAttachRef(a.attach)) {
    const tip = drawnTip(a, items, fullCtx);
    if (tip) out.push({ handle: { kind: "attach" }, at: tip, arrow: true });
  }
  return out;
}

/** The handle of `handles` within `tol` mm of `p`, nearest first; arrows win a tie with the body they sit on. */
export function handleAt(handles: readonly HandlePoint[], p: P2, tol: number): HandlePoint | null {
  let best: { h: HandlePoint; d: number } | null = null;
  for (const h of handles) {
    const d = Math.hypot(h.at[0] - p[0], h.at[1] - p[1]) - (h.arrow ? 1e-6 : 0);
    if (d <= tol && (!best || d < best.d)) best = { h, d };
  }
  return best?.h ?? null;
}

const round = (p: P2): P2 => [Math.round(p[0] * 100) / 100, Math.round(p[1] * 100) / 100];

/**
 * `a` with the point `handle` moved to `p` (sheet mm). An attached arrow
 * goes to `pick` (the edge or vertex under the pointer) when there is one,
 * else to the spot `p` in the view it was attached to (or the nearest view).
 */
export function moveHandle(
  a: Annotation,
  handle: Handle,
  p: P2,
  ctx: { sheet: Sheet; boxes: readonly HitBox[]; pick?: Pick | null; geoms?: Readonly<Record<string, ViewGeometry>>; orig?: P2 },
): Annotation {
  const q = round(p);
  switch (handle.kind) {
    case "body": {
      if ((a.type === "note" || a.type === "gdt") && isAttachRef(a.attach)) {
        const anchor = resolveAttachAnchor(ctx.sheet, ctx.geoms, a.attach.view, a.attach.target);
        if (anchor) {
          const offset = round([q[0] - anchor[0], q[1] - anchor[1]]);
          return { ...a, position: q, attach: { ...a.attach, offset } };
        }
        if (ctx.orig) {
          const prev = isP2(a.attach.offset) ? a.attach.offset : [0, 0];
          const offset = round([prev[0] + (q[0] - ctx.orig[0]), prev[1] + (q[1] - ctx.orig[1])]);
          return { ...a, position: q, attach: { ...a.attach, offset } };
        }
        return { ...a, position: q };
      }
      if (a.type === "datum" && isP2(a.offset) && isAttachRef(a.attach)) {
        const anchor = resolveAttachAnchor(ctx.sheet, ctx.geoms, a.attach.view, a.attach.target);
        if (anchor) {
          const offset = round([q[0] - anchor[0], q[1] - anchor[1]]);
          return { ...a, position: q, offset };
        }
        if (ctx.orig) {
          const offset = round([a.offset[0] + (q[0] - ctx.orig[0]), a.offset[1] + (q[1] - ctx.orig[1])]);
          return { ...a, position: q, offset };
        }
        return { ...a, position: q };
      }
      const k = bodyKey(a);
      return k ? { ...a, [k]: q } : a;
    }
    case "leader": {
      if (!Array.isArray(a.leader)) return a;
      const leader = (a.leader as P2[]).map((x, i) => (i === handle.index ? q : x));
      return { ...a, leader };
    }
    case "arrow":
      return { ...a, arrow: q };
    case "attach": {
      let nextRef: { view: string; target: Record<string, unknown> } | null = null;
      if (ctx.pick) {
        nextRef = { view: ctx.pick.view, target: ctx.pick.target as Record<string, unknown> };
      } else {
        const was = isAttachRef(a.attach) ? a.attach.view : undefined;
        const v = ctx.sheet.views.find((x) => x.id === was) ?? nearestView(ctx.sheet, ctx.boxes, q);
        if (!v) return a;
        const local = sheetToLocalUnbroken(v, q);
        nextRef = { view: v.id, target: { point: [Math.round(local[0] * 1000) / 1000, Math.round(local[1] * 1000) / 1000] } };
      }
      if ((a.type === "note" || a.type === "gdt") && isAttachRef(a.attach)) {
        const oldBody = bodyPoint(a, { sheet: ctx.sheet, geoms: ctx.geoms });
        const newAnchor = resolveAttachAnchor(ctx.sheet, ctx.geoms, nextRef.view, nextRef.target);
        const offset: P2 = oldBody && newAnchor
          ? round([oldBody[0] - newAnchor[0], oldBody[1] - newAnchor[1]])
          : isP2(a.attach.offset) ? a.attach.offset : [0, 0];
        return { ...a, attach: { ...nextRef, offset } };
      }
      if (a.type === "datum" && isP2(a.offset) && isAttachRef(a.attach)) {
        const oldBody = bodyPoint(a, { sheet: ctx.sheet, geoms: ctx.geoms });
        const newAnchor = resolveAttachAnchor(ctx.sheet, ctx.geoms, nextRef.view, nextRef.target);
        const offset: P2 = oldBody && newAnchor
          ? round([oldBody[0] - newAnchor[0], oldBody[1] - newAnchor[1]])
          : a.offset;
        return { ...a, attach: nextRef, offset };
      }
      return { ...a, attach: nextRef };
    }
  }
}

/** Shifts an annotation by `d` mm on the paper (arrow keys), updating `offset` for feature-attached annotations. */
export function nudgeAnnotation(a: Annotation, d: P2): Annotation {
  if ((a.type === "note" || a.type === "gdt") && isAttachRef(a.attach)) {
    const off: P2 = isP2(a.attach.offset) ? a.attach.offset : [0, 0];
    const nextOff: P2 = [off[0] + d[0], off[1] + d[1]];
    const nextPos = isP2(a.position) ? ([a.position[0] + d[0], a.position[1] + d[1]] as P2) : undefined;
    return { ...a, ...(nextPos ? { position: nextPos } : {}), attach: { ...a.attach, offset: nextOff } };
  }
  if (a.type === "datum" && isP2(a.offset) && isAttachRef(a.attach)) {
    const nextOff: P2 = [a.offset[0] + d[0], a.offset[1] + d[1]];
    const nextPos = isP2(a.position) ? ([a.position[0] + d[0], a.position[1] + d[1]] as P2) : undefined;
    return { ...a, ...(nextPos ? { position: nextPos } : {}), offset: nextOff };
  }
  const key = bodyKey(a);
  if (!key) return a;
  const p = a[key] as P2;
  return { ...a, [key]: [p[0] + d[0], p[1] + d[1]] };
}

/** A short name for what a handle moves, for the status line and the undo toast. */
export function handleLabel(a: Annotation, handle: Handle): string {
  if (handle.kind === "body") return a.type === "dimension" ? "dimension" : "annotation";
  if (handle.kind === "leader") return Array.isArray(a.leader) && handle.index === (a.leader as unknown[]).length - 1 ? "arrow" : "leader point";
  return "arrow";
}
