/**
 * The control cage's editing state, pure so it is tested without a browser:
 * the moves the feature stores, the selection and focus, and the one drag in
 * flight. A drag changes only this state (the viewport draws the draft
 * surface from it); `endDrag` hands back the one parameter change to save,
 * so a gesture is one undo step, and `cancelDrag` (Esc) puts everything back.
 *
 * Moves are kept per node, keyed `face:u:v` (face = index into the feature's
 * faces); each is a normal offset `dn` or a free vector `xyz` (mm), exactly
 * the `moves` parameter of gc-core's `deform`.
 */
import { evalGrid, nodeAt, type Axis, type V3 } from "./field";

export interface NodeMove {
  dn?: number;
  xyz?: V3;
}

/** What the state needs to know about each cage (from the rebuild's `cages`). */
export interface CageGeom {
  grid: [number, number];
  closed: [boolean, boolean];
  orders?: [number, number];
  nodes: V3[];
  normals: V3[];
  locked: boolean[];
}

export type DragMode = "free" | "normal" | "tangent";

export interface CageEdit {
  grid: [number, number];
  moves: Map<string, NodeMove>;
  selection: Set<string>;
  focus: string | null;
  /** The moves before the drag, and the handles it moves. */
  drag: { before: Map<string, NodeMove>; keys: string[] } | null;
  /** Snap drags and typed values to 0.1 mm. */
  snap: boolean;
  lockBorder: boolean;
}

export const SNAP_MM = 0.1;
export const key = (face: number, u: number, v: number) => `${face}:${u}:${v}`;
export function parseKey(k: string): { face: number; u: number; v: number } {
  const [face, u, v] = k.split(":").map(Number);
  return { face, u, v };
}

const r3 = (x: number) => Math.round(x * 1000) / 1000;
const snapTo = (x: number, on: boolean) => (on ? Math.round(x / SNAP_MM) * SNAP_MM : x);
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const isZero = (m: NodeMove) => (m.dn == null || Math.abs(m.dn) < 1e-9) && (!m.xyz || m.xyz.every((x) => Math.abs(x) < 1e-9));

/** The edit state of a feature's `moves` parameter. */
export function fromParams(moves: unknown, grid: [number, number], lockBorder = true): CageEdit {
  const map = new Map<string, NodeMove>();
  if (Array.isArray(moves)) {
    for (const m of moves as Record<string, unknown>[]) {
      if (typeof m?.u !== "number" || typeof m?.v !== "number") continue;
      const k = key(typeof m.face === "number" ? m.face : 0, m.u, m.v);
      if (Array.isArray(m.xyz)) map.set(k, { xyz: [Number(m.xyz[0]), Number(m.xyz[1]), Number(m.xyz[2])] });
      else if (typeof m.dn === "number") map.set(k, { dn: m.dn });
    }
  }
  return { grid, moves: map, selection: new Set(), focus: null, drag: null, snap: true, lockBorder };
}

/** The `moves` parameter, in a stable order (face, v, u). */
export function toParams(e: Pick<CageEdit, "moves">): Record<string, unknown>[] {
  return [...e.moves.entries()]
    .filter(([, m]) => !isZero(m))
    .map(([k, m]) => ({ ...parseKey(k), m }))
    .sort((a, b) => a.face - b.face || a.v - b.v || a.u - b.u)
    .map(({ face, u, v, m }) => ({ ...(face ? { face } : {}), u, v, ...(m.xyz ? { xyz: m.xyz.map(r3) } : { dn: r3(m.dn ?? 0) }) }));
}

export function isLocked(cage: CageGeom, u: number, v: number, lockBorder: boolean): boolean {
  if (!lockBorder) return false;
  const [nu, nv] = cage.grid;
  return (!cage.closed[0] && (u === 0 || u === nu - 1)) || (!cage.closed[1] && (v === 0 || v === nv - 1));
}

/** A node's offset vector in mm (world). */
export function offsetOf(cage: CageGeom, m: NodeMove | undefined, q: number): V3 {
  if (!m) return [0, 0, 0];
  if (m.xyz) return m.xyz;
  const n = cage.normals[q] ?? [0, 0, 1];
  const d = m.dn ?? 0;
  return [n[0] * d, n[1] * d, n[2] * d];
}

/** A node's offset along its normal (what the numeric grid shows). */
export function normalOffset(cage: CageGeom, m: NodeMove | undefined, q: number): number {
  if (!m) return 0;
  return m.xyz ? dot(m.xyz, cage.normals[q] ?? [0, 0, 1]) : (m.dn ?? 0);
}

// ---------------------------------------------------------------- drag

export function startDrag(e: CageEdit, cages: CageGeom[], k: string): CageEdit {
  // Dragging a selected handle drags the whole selection; otherwise just this one.
  const keys = (e.selection.has(k) ? [...e.selection] : [k]).filter((x) => {
    const { face, u, v } = parseKey(x);
    return cages[face] && !isLocked(cages[face], u, v, e.lockBorder);
  });
  if (!keys.length) return e;
  return { ...e, focus: k, drag: { before: new Map(e.moves), keys } };
}

/**
 * The handles moved by `delta` (world mm) from where the drag started.
 * `normal`: along each handle's own normal only (Shift); `tangent`: in its
 * tangent plane only (Alt). `mirror` returns the handle across the symmetry
 * plane (Ctrl), which gets the reflected move.
 */
export function dragTo(e: CageEdit, cages: CageGeom[], delta: V3, mode: DragMode, mirror?: (k: string, d: V3) => { key: string; d: V3 } | null): CageEdit {
  if (!e.drag) return e;
  const moves = new Map(e.drag.before);
  const apply = (k: string, d: V3, base: Map<string, NodeMove>) => {
    const { face, u, v } = parseKey(k);
    const c = cages[face];
    if (!c || isLocked(c, u, v, e.lockBorder)) return;
    const q = v * c.grid[0] + u;
    const n = c.normals[q] ?? [0, 0, 1];
    const prev = base.get(k);
    if (mode === "normal") {
      const along = snapTo(dot(d, n), e.snap);
      if (prev?.xyz) {
        moves.set(k, { xyz: prev.xyz.map((x, i) => r3(x + n[i] * along)) as V3 });
      } else {
        moves.set(k, { dn: r3((prev?.dn ?? 0) + along) });
      }
      return;
    }
    let step = d;
    if (mode === "tangent") {
      const a = dot(d, n);
      step = [d[0] - n[0] * a, d[1] - n[1] * a, d[2] - n[2] * a];
    }
    const s = step.map((x) => snapTo(x, e.snap)) as V3;
    const was = offsetOf(c, prev, q);
    moves.set(k, { xyz: [r3(was[0] + s[0]), r3(was[1] + s[1]), r3(was[2] + s[2])] });
  };
  for (const k of e.drag.keys) {
    apply(k, delta, e.drag.before);
    const m = mirror?.(k, delta);
    if (m && !e.drag.keys.includes(m.key)) apply(m.key, m.d, e.drag.before);
  }
  return { ...e, moves };
}

/** Release: the state, and the `moves` to save when anything changed (one undo step). */
export function endDrag(e: CageEdit): { edit: CageEdit; commit: Record<string, unknown>[] | null } {
  if (!e.drag) return { edit: e, commit: null };
  const changed = JSON.stringify(toParams({ moves: e.drag.before })) !== JSON.stringify(toParams(e));
  return { edit: { ...e, drag: null }, commit: changed ? toParams(e) : null };
}

/** Esc: everything as it was before the drag, nothing saved. */
export function cancelDrag(e: CageEdit): CageEdit {
  return e.drag ? { ...e, moves: e.drag.before, drag: null } : e;
}

// ---------------------------------------------------------------- edits

/** Set (or add to) the normal offset of some handles. */
export function setNormal(e: CageEdit, cages: CageGeom[], keys: string[], value: number, add = false): CageEdit {
  const moves = new Map(e.moves);
  for (const k of keys) {
    const { face, u, v } = parseKey(k);
    const c = cages[face];
    if (!c || isLocked(c, u, v, e.lockBorder)) continue;
    const q = v * c.grid[0] + u;
    const prev = moves.get(k);
    const now = add ? normalOffset(c, prev, q) + value : value;
    const target = r3(snapTo(now, e.snap && !add ? false : e.snap));
    if (prev?.xyz) {
      // Keep the sideways part of a free move; change only its normal part.
      const n = c.normals[q] ?? [0, 0, 1];
      const delta = target - normalOffset(c, prev, q);
      moves.set(k, { xyz: prev.xyz.map((x, i) => r3(x + n[i] * delta)) as V3 });
    } else {
      moves.set(k, { dn: target });
    }
  }
  return { ...e, moves };
}

/** Offset a whole row (v = index) or column (u = index) of a face's cage at once. */
export function offsetLine(e: CageEdit, cages: CageGeom[], face: number, along: "u" | "v", index: number, delta: number): CageEdit {
  const c = cages[face];
  if (!c) return e;
  const [nu, nv] = c.grid;
  const keys = along === "u" ? Array.from({ length: nv }, (_, v) => key(face, index, v)) : Array.from({ length: nu }, (_, u) => key(face, u, index));
  return setNormal(e, cages, keys, delta, true);
}

/** Laplacian smoothing of the normal offsets over the grid (half a step towards the neighbours' mean). */
export function smooth(e: CageEdit, cages: CageGeom[]): CageEdit {
  const moves = new Map(e.moves);
  cages.forEach((c, face) => {
    const [nu, nv] = c.grid;
    const val = (u: number, v: number) => {
      const uu = c.closed[0] ? (u + nu) % nu : u;
      const vv = c.closed[1] ? (v + nv) % nv : v;
      if (uu < 0 || uu >= nu || vv < 0 || vv >= nv) return null;
      return normalOffset(c, e.moves.get(key(face, uu, vv)), vv * nu + uu);
    };
    for (let v = 0; v < nv; v++) {
      for (let u = 0; u < nu; u++) {
        if (isLocked(c, u, v, e.lockBorder)) continue;
        const around = [val(u - 1, v), val(u + 1, v), val(u, v - 1), val(u, v + 1)].filter((x): x is number => x != null);
        if (!around.length) continue;
        const here = val(u, v) ?? 0;
        const mean = around.reduce((a, b) => a + b, 0) / around.length;
        const next = r3(here + 0.5 * (mean - here));
        if (Math.abs(next) < 1e-9) moves.delete(key(face, u, v));
        else moves.set(key(face, u, v), { dn: next });
      }
    }
  });
  return { ...e, moves };
}

/** Every moved handle (or the selection) to the mean of their normal offsets: a flat plateau. */
export function flatten(e: CageEdit, cages: CageGeom[]): CageEdit {
  const keys = e.selection.size ? [...e.selection] : [...e.moves.keys()];
  if (!keys.length) return e;
  const vals = keys.map((k) => {
    const { face, u, v } = parseKey(k);
    const c = cages[face];
    return c ? normalOffset(c, e.moves.get(k), v * c.grid[0] + u) : 0;
  });
  const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
  const moves = new Map(e.moves);
  for (const k of keys) {
    const { face, u, v } = parseKey(k);
    if (cages[face] && !isLocked(cages[face], u, v, e.lockBorder)) moves.set(k, { dn: r3(mean) });
  }
  return { ...e, moves };
}

/** Copy the low half onto the high half across the cage's middle line in u (or v). */
export function mirror(e: CageEdit, cages: CageGeom[], along: "u" | "v" = "u"): CageEdit {
  const moves = new Map(e.moves);
  cages.forEach((c, face) => {
    const [nu, nv] = c.grid;
    for (let v = 0; v < nv; v++) {
      for (let u = 0; u < nu; u++) {
        const [su, sv] = along === "u" ? [nu - 1 - u, v] : [u, nv - 1 - v];
        const low = along === "u" ? u < su : v < sv;
        if (!low) continue;
        const m = e.moves.get(key(face, u, v));
        const val = m ? normalOffset(c, m, v * nu + u) : 0;
        if (Math.abs(val) < 1e-9) moves.delete(key(face, su, sv));
        else moves.set(key(face, su, sv), { dn: r3(val) });
      }
    }
  });
  return { ...e, moves };
}

export function reset(e: CageEdit): CageEdit {
  return { ...e, moves: new Map(), selection: new Set() };
}

/**
 * A new grid size that keeps the shape: the old offsets (normal and free
 * parts) are interpolated by the cage's own field at the new handles.
 */
export function regrid(e: CageEdit, cages: CageGeom[], grid: [number, number]): CageEdit {
  const g: [number, number] = [Math.min(12, Math.max(2, grid[0])), Math.min(12, Math.max(2, grid[1]))];
  const moves = new Map<string, NodeMove>();
  cages.forEach((c, face) => {
    // The moves are on the edit's grid (it may be ahead of the last rebuild's).
    const [nu, nv] = e.grid;
    const ord = c.orders ?? [1, 1];
    const u: Axis = { n: nu, closed: c.closed[0], order: ord[0] };
    const v: Axis = { n: nv, closed: c.closed[1], order: ord[1] };
    // Normal moves only: the offsets resample as a scalar (they stay normal moves).
    // Any free move: the whole offset resamples as a vector (normal parts folded in).
    let anyFree = false;
    const vals: V3[] = [];
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const m = e.moves.get(key(face, i, j));
        if (m?.xyz) anyFree = true;
        vals.push([m?.dn ?? 0, 0, 0]);
      }
    }
    // Old normals are only known on the rebuilt grid; elsewhere a free move keeps its vector as it is.
    if (anyFree) for (let q = 0; q < nu * nv; q++) vals[q] = offsetOf(c.grid[0] === nu && c.grid[1] === nv ? c : { ...c, normals: [] }, e.moves.get(key(face, q % nu, Math.floor(q / nu))), q);
    const nu2 = g[0];
    const nv2 = g[1];
    const ss = Array.from({ length: nu2 }, (_, i) => nodeAt({ n: nu2, closed: c.closed[0], order: 0 }, i));
    const ts = Array.from({ length: nv2 }, (_, j) => nodeAt({ n: nv2, closed: c.closed[1], order: 0 }, j));
    const field = evalGrid(u, v, vals, ss, ts);
    const geom: CageGeom = { ...c, grid: g };
    for (let j = 0; j < nv2; j++) {
      for (let i = 0; i < nu2; i++) {
        if (isLocked(geom, i, j, e.lockBorder)) continue;
        const f = field[j * nu2 + i].map(r3) as V3;
        if (anyFree) {
          if (f.some((y) => Math.abs(y) > 1e-6)) moves.set(key(face, i, j), { xyz: f });
        } else if (Math.abs(f[0]) > 1e-6) {
          moves.set(key(face, i, j), { dn: f[0] });
        }
      }
    }
  });
  return { ...e, grid: g, moves, selection: new Set(), focus: null };
}

// ---------------------------------------------------------------- selection and keyboard

/** Handles inside a screen rectangle (rubber band): `screen(k)` projects a handle, null when hidden. */
export function selectInRect(e: CageEdit, keys: string[], screen: (k: string) => [number, number] | null, rect: { x0: number; y0: number; x1: number; y1: number }, add: boolean): CageEdit {
  const [x0, x1] = [Math.min(rect.x0, rect.x1), Math.max(rect.x0, rect.x1)];
  const [y0, y1] = [Math.min(rect.y0, rect.y1), Math.max(rect.y0, rect.y1)];
  const inside = keys.filter((k) => {
    const p = screen(k);
    return !!p && p[0] >= x0 && p[0] <= x1 && p[1] >= y0 && p[1] <= y1;
  });
  const selection = new Set(add ? [...e.selection, ...inside] : inside);
  return { ...e, selection, focus: inside[0] ?? e.focus };
}

/** Every movable handle, in reading order (face, v, u): the Tab order. */
export function movableKeys(cages: CageGeom[], lockBorder: boolean): string[] {
  const out: string[] = [];
  cages.forEach((c, face) => {
    for (let v = 0; v < c.grid[1]; v++) for (let u = 0; u < c.grid[0]; u++) if (!isLocked(c, u, v, lockBorder)) out.push(key(face, u, v));
  });
  return out;
}

const fmt = (x: number) => `${x >= 0 ? "+" : "−"}${Math.abs(x).toFixed(1)} mm`;

/** What a screen reader says for a handle: "u 2 of 4, v 3 of 4, offset +5.0 mm". */
export function announce(e: CageEdit, cages: CageGeom[], k: string): string {
  const { face, u, v } = parseKey(k);
  const c = cages[face];
  if (!c) return "";
  const q = v * c.grid[0] + u;
  const locked = isLocked(c, u, v, e.lockBorder);
  const m = e.moves.get(k);
  const side = m?.xyz ? `, moved ${m.xyz.map((x) => x.toFixed(1)).join(", ")} mm` : "";
  const prefix = cages.length > 1 ? `face ${face + 1}, ` : "";
  return `${prefix}u ${u + 1} of ${c.grid[0]}, v ${v + 1} of ${c.grid[1]}, offset ${fmt(normalOffset(c, m, q))}${side}${locked ? ", border (locked)" : ""}`;
}

export interface KeyInput {
  key: string;
  shift?: boolean;
  alt?: boolean;
  ctrl?: boolean;
}

/** `commit`: save now ("now") or when the key presses settle ("soon": a held arrow is one undo step). */
export interface KeyResult {
  edit: CageEdit;
  handled: boolean;
  commit?: "now" | "soon";
  announce?: string;
}

/** The keyboard path through the cage: Tab cycles handles, arrows nudge, Space selects, Delete clears, Esc cancels. */
export function cageKey(e: CageEdit, cages: CageGeom[], k: KeyInput): KeyResult {
  const order = movableKeys(cages, e.lockBorder);
  const at = e.focus ? order.indexOf(e.focus) : -1;
  if (k.key === "Escape") {
    if (e.drag) return { edit: cancelDrag(e), handled: true, announce: "Move cancelled" };
    if (e.selection.size) return { edit: { ...e, selection: new Set() }, handled: true, announce: "Selection cleared" };
    return { edit: e, handled: false };
  }
  if (k.key === "Tab") {
    if (!order.length) return { edit: e, handled: false };
    const next = order[(at + (k.shift ? -1 : 1) + order.length) % order.length] ?? order[0];
    // Tab past the last handle (or Shift+Tab before the first) leaves the cage.
    if ((at === order.length - 1 && !k.shift) || (at === 0 && k.shift)) return { edit: { ...e, focus: null }, handled: false };
    return { edit: { ...e, focus: next }, handled: true, announce: announce(e, cages, next) };
  }
  if (!e.focus) return { edit: e, handled: false };
  const targets = e.selection.has(e.focus) ? [...e.selection] : [e.focus];
  const step = k.shift ? 1 : SNAP_MM;
  if (k.key === "ArrowUp" || k.key === "ArrowRight" || k.key === "ArrowDown" || k.key === "ArrowLeft") {
    const sign = k.key === "ArrowUp" || k.key === "ArrowRight" ? 1 : -1;
    const edit = setNormal(e, cages, targets, sign * step, true);
    return { edit, handled: true, commit: "soon", announce: announce(edit, cages, e.focus) };
  }
  if (k.key === " " || k.key === "Enter") {
    const selection = new Set(e.selection);
    if (selection.has(e.focus)) selection.delete(e.focus);
    else selection.add(e.focus);
    return { edit: { ...e, selection }, handled: true, announce: `${selection.has(e.focus) ? "Selected" : "Deselected"}: ${announce(e, cages, e.focus)}` };
  }
  if (k.key === "Delete" || k.key === "Backspace") {
    const moves = new Map(e.moves);
    for (const t of targets) moves.delete(t);
    const edit = { ...e, moves };
    return { edit, handled: true, commit: "now", announce: announce(edit, cages, e.focus) };
  }
  return { edit: e, handled: false };
}
