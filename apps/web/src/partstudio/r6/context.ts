/**
 * In-context design (R6), the pure part: the snapshot a Component keeps of
 * the assembly it was edited in (`collections.contexts`), the ghosts of the
 * other instances, and capturing a picked face, edge or vertex of a ghost as
 * numbers in this studio's coordinates.
 *
 * References are captured into the
 * Component, regeneration reads only the captured numbers (gc-features
 * regen/context.rs), and "Update context" re-captures them from the assembly
 * as it is now. Nothing ever rebuilds the Component from the assembly by itself,
 * so there is no loop and no surprise.
 */
import type { Document, Op } from "../../doc/types";
import type { ViewBody } from "../../viewport/types";
import type { RegenBody } from "../regen";
import { kernelAxes } from "../../ai/faceOrigin";
import type { Frame } from "../sketch/sketchModel";

export type V3 = [number, number, number];
/** Row-major 4x4 rigid transform (the assembly's convention). */
export type M16 = number[];

export const CONTEXTS = "contexts";
export const IDENTITY: M16 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

export type Geom =
  | { type: "plane"; origin: V3; normal: V3 }
  | { type: "line"; start: V3; end: V3; mid: V3 }
  | { type: "circle"; center: V3; axis: V3; radius: number; start?: V3; mid?: V3; end?: V3 }
  | { type: "point"; origin: V3 };

export interface CtxInstance {
  id: string;
  name: string;
  source: { tab: string; part: string; configuration?: string | null };
  /** This Component ← the instance's part (row-major). */
  transform: M16;
}

export interface CtxRef {
  instance: string;
  /** The ref in the instance's own Component ("edge:…", "face:…", "vertex:…"). */
  ref: string;
  label: string;
  geom: Geom;
}

export interface StudioContext {
  name: string;
  /** The assembly tab. */
  assembly: string;
  /** The instance of this studio's part being edited, or null for a new part placed at the assembly origin. */
  instance: string | null;
  /** ISO time of the last capture. */
  captured: string;
  instances: CtxInstance[];
  refs: Record<string, CtxRef>;
}

// ------------------------------------------------------------------ math

export const apply = (m: M16, p: readonly number[]): V3 => [0, 1, 2].map((i) => m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3]) as V3;
export const rotate = (m: M16, v: readonly number[]): V3 => [0, 1, 2].map((i) => m[i * 4] * v[0] + m[i * 4 + 1] * v[1] + m[i * 4 + 2] * v[2]) as V3;

export function invert(m: M16): M16 {
  const r = [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]];
  const t = [m[3], m[7], m[11]];
  const ti = [0, 1, 2].map((i) => -(r[i * 3] * t[0] + r[i * 3 + 1] * t[1] + r[i * 3 + 2] * t[2]));
  return [r[0], r[1], r[2], ti[0], r[3], r[4], r[5], ti[1], r[6], r[7], r[8], ti[2], 0, 0, 0, 1];
}

export function multiply(a: M16, b: M16): M16 {
  const out = new Array<number>(16).fill(0);
  for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let k = 0; k < 4; k++) out[i * 4 + j] += a[i * 4 + k] * b[k * 4 + j];
  return out;
}

/** Column-major Float32Array for the viewport (C1 `ViewBody.matrix`). */
export function viewMatrix(m: M16): Float32Array {
  const out = new Float32Array(16);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) out[c * 4 + r] = m[r * 4 + c];
  return out;
}

const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const len = (a: V3) => Math.hypot(a[0], a[1], a[2]);
const scale = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const add = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const unit = (a: V3): V3 => scale(a, 1 / (len(a) || 1));
const round = (v: number) => Math.round(v * 1e6) / 1e6;
const r3 = (v: V3): V3 => [round(v[0]), round(v[1]), round(v[2])];

// ------------------------------------------------------------------ the document

/** The contexts a Component keeps. */
export function contextsOf(doc: Document, tab: string): Record<string, StudioContext> {
  const k = doc.tabs[tab]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined;
  return (k?.collections?.[CONTEXTS] ?? {}) as Record<string, StudioContext>;
}

export const setContextOp = (tab: string, id: string, value: StudioContext | null): Op => ({ op: "set_entry", tab, collection: CONTEXTS, id, value });

interface AsmInstance { id: string; name: string; kind?: string; source: { tab: string; part: string; configuration?: string | null }; transform: M16; suppressed?: boolean }

/** An assembly's instances, as stored. */
export function assemblyInstances(doc: Document, assembly: string): AsmInstance[] {
  const k = doc.tabs[assembly]?.kind as { collections?: Record<string, Record<string, unknown>> } | undefined;
  return Object.values((k?.collections?.instances ?? {}) as Record<string, AsmInstance>);
}

/**
 * The context of editing `instance` (or a new part at the assembly origin,
 * `instance` = null) in `assembly`: every other part instance, placed in the
 * edited part's coordinates. Instances of the edited Component itself are left
 * out, so a part never references itself.
 */
export function captureInstances(doc: Document, assembly: string, studio: string, instance: string | null): CtxInstance[] {
  const all = assemblyInstances(doc, assembly);
  const anchor = instance ? all.find((i) => i.id === instance) : undefined;
  const back = anchor ? invert(anchor.transform) : IDENTITY;
  return all
    .filter((i) => i.id !== instance && (i.kind ?? "part") === "part" && !i.suppressed && i.source.tab !== studio && !!doc.tabs[i.source.tab])
    .map((i) => ({ id: i.id, name: i.name, source: { ...i.source }, transform: multiply(back, i.transform).map(round) }));
}

/** A new context, keeping the references of `previous` (their numbers are re-captured separately). */
export function newContext(doc: Document, assembly: string, studio: string, instance: string | null, previous?: StudioContext | null, now = new Date()): StudioContext {
  return {
    name: doc.tabs[assembly]?.name ?? "Assembly",
    assembly,
    instance,
    captured: now.toISOString(),
    instances: captureInstances(doc, assembly, studio, instance),
    refs: previous?.refs ?? {},
  };
}

// ------------------------------------------------------------------ ghosts

/** Ghost refs: `ctxsrc:<instance>:<ref in the instance's Component>`. */
export const ghostRef = (instance: string, ref: string) => `ctxsrc:${instance}:${ref}`;
export function parseGhostRef(ref: string): { instance: string; ref: string } | null {
  const m = /^ctxsrc:([^:]+):(.+)$/.exec(ref);
  return m ? { instance: m[1], ref: m[2] } : null;
}
export const ghostBodyId = (ctx: string, instance: string) => `ctxi:${ctx}:${instance}`;
export const isGhostBody = (id: string) => id.startsWith("ctxi:");

/** The other instances as translucent, pickable context bodies in this Component. */
export function ghostBodies(ctxId: string, ctx: StudioContext, partOf: (inst: CtxInstance) => RegenBody | undefined): ViewBody[] {
  const out: ViewBody[] = [];
  for (const inst of ctx.instances) {
    const b = partOf(inst);
    if (!b) continue;
    out.push({
      id: ghostBodyId(ctxId, inst.id),
      name: inst.name,
      positions: b.positions,
      indices: b.indices,
      normals: b.normals,
      faces: (b.faces ?? []).map((f) => ({ ...f, ref: ghostRef(inst.id, f.ref) })),
      edges: (b.edges ?? []).map((e) => ({ ...e, ref: ghostRef(inst.id, e.ref) })),
      matrix: viewMatrix(inst.transform),
      geometryKey: `ctx:${inst.source.tab}:${inst.source.configuration ?? ""}:${inst.source.part}`,
      role: "context",
      kind: b.kind,
    });
  }
  return out;
}

// ------------------------------------------------------------------ capture

/** A polyline (flat xyz) as a line, an arc or circle, or null when it is neither. */
export function classifyPolyline(flat: ArrayLike<number>, tol = 1e-3): Geom | null {
  const pts: V3[] = [];
  for (let i = 0; i + 2 < flat.length; i += 3) pts.push([flat[i], flat[i + 1], flat[i + 2]]);
  if (pts.length < 2) return null;
  const a = pts[0], b = pts[pts.length - 1];
  const closed = len(sub(a, b)) < tol;
  if (!closed) {
    const d = unit(sub(b, a));
    if (pts.every((p) => len(cross(sub(p, a), d)) < tol)) return { type: "line", start: a, end: b, mid: scale(add(a, b), 0.5) };
  }
  if (pts.length < 3) return null;
  const m = pts[Math.floor(pts.length / 2)];
  const q = closed ? pts[Math.floor(pts.length / 4)] : m;
  const c = circumcircle(a, q, closed ? pts[Math.floor((3 * pts.length) / 4)] : b);
  if (!c) return null;
  if (!pts.every((p) => Math.abs(len(sub(p, c.center)) - c.radius) < tol * Math.max(1, c.radius / 10))) return null;
  return closed ? { type: "circle", center: c.center, axis: c.axis, radius: c.radius } : { type: "circle", center: c.center, axis: c.axis, radius: c.radius, start: a, mid: m, end: b };
}

function circumcircle(a: V3, b: V3, c: V3): { center: V3; radius: number; axis: V3 } | null {
  const ab = sub(b, a), ac = sub(c, a);
  const n = cross(ab, ac);
  const nn = dot(n, n);
  if (nn < 1e-18) return null;
  const center = add(a, scale(add(scale(cross(n, ab), dot(ac, ac)), scale(cross(ac, n), dot(ab, ab))), 0.5 / nn));
  return { center, radius: len(sub(a, center)), axis: unit(n) };
}

/** Faces of an edge ref ("edge:A|B#2" → ["A", "B"]). */
const facesOfEdge = (ref: string) => ref.replace(/^edge:/, "").split("#")[0].split("|");

/**
 * The numbers of `ref` on `body` (the instance's part in its own Component),
 * moved by `m` into this Component. Circular edges take their exact radius and
 * axis from the round face beside them when there is one.
 */
export function captureGeom(body: RegenBody, ref: string, m: M16): Geom | null {
  const kind = ref.split(":")[0];
  if (kind === "face") {
    const f = body.faceInfo.find((x) => x.ref === ref);
    if (!f?.origin) return null;
    if (f.type.startsWith("plan") && f.normal) return { type: "plane", origin: r3(apply(m, f.origin)), normal: r3(unit(rotate(m, f.normal))) };
    if (f.axis && f.radius) {
      // A round face: its axis and radius, at the middle of the face.
      const o = f.axis.origin, d = unit(f.axis.dir as V3);
      const center = add(o as V3, scale(d, dot(sub(f.origin as V3, o as V3), d)));
      return { type: "circle", center: r3(apply(m, center)), axis: r3(unit(rotate(m, d))), radius: round(f.radius) };
    }
    return null;
  }
  if (kind === "edge") {
    const e = body.edges?.find((x) => x.ref === ref);
    if (!e) return null;
    const g = classifyPolyline(e.points);
    if (!g) return null;
    if (g.type === "line") return { type: "line", start: r3(apply(m, g.start)), end: r3(apply(m, g.end)), mid: r3(apply(m, g.mid)) };
    if (g.type === "circle") {
      let { center, axis, radius } = g;
      const round_ = body.faceInfo.find((f) => facesOfEdge(ref).includes(f.ref.replace(/^face:/, "")) && f.axis && f.radius);
      if (round_?.axis && round_.radius && Math.abs(round_.radius - radius) < 1e-2) {
        const o = round_.axis.origin as V3, d = unit(round_.axis.dir as V3);
        radius = round_.radius;
        axis = Math.sign(dot(d, axis)) >= 0 ? d : scale(d, -1);
        center = add(o, scale(d, dot(sub(center, o), d)));
      }
      const out: Geom = { type: "circle", center: r3(apply(m, center)), axis: r3(unit(rotate(m, axis))), radius: round(radius) };
      if (g.start && g.mid && g.end) Object.assign(out, { start: r3(apply(m, g.start)), mid: r3(apply(m, g.mid)), end: r3(apply(m, g.end)) });
      return out;
    }
    return null;
  }
  return null;
}

/** A point: a vertex of the instance (its world point, found by the viewport) moved into this Component. */
export const pointGeom = (worldInStudio: V3): Geom => ({ type: "point", origin: r3(worldInStudio) });

/** What a captured reference is called on chips: "NEMA 17 · circle Ø3", "NEMA 17 · face". */
export function geomLabel(instanceName: string, g: Geom): string {
  switch (g.type) {
    case "plane": return `${instanceName} · face`;
    case "line": return `${instanceName} · edge ${fmt(len(sub(g.end, g.start)))} mm`;
    case "circle": return `${instanceName} · ${g.start ? "arc" : "circle"} Ø${fmt(2 * g.radius)} at (${g.center.map(fmt).join(", ")})`;
    case "point": return `${instanceName} · point`;
  }
}
const fmt = (v: number) => String(Math.round(v * 100) / 100);

/** A key for a captured ref, unique in its context and stable for the same pick. */
export function refKey(ctx: StudioContext, instance: string, ref: string): string {
  for (const [k, r] of Object.entries(ctx.refs)) if (r.instance === instance && r.ref === ref) return k;
  let n = Object.keys(ctx.refs).length + 1;
  while (ctx.refs[`r${n}`]) n++;
  return `r${n}`;
}

/** True when two captures differ by more than `tol` mm (or in kind). */
export function geomChanged(a: Geom, b: Geom, tol = 1e-4): boolean {
  if (a.type !== b.type) return true;
  // Stored geometry comes back with its keys sorted (canonical JSON): compare key by key.
  const nums = (g: Geom) => JSON.stringify(Object.keys(g).sort().map((k) => [k, (g as Record<string, unknown>)[k]]), (_, v) => (typeof v === "number" ? Math.round(v / tol) : v));
  return nums(a) !== nums(b);
}

/**
 * Re-captures every reference of a context from the instances as they are
 * now: what Update context writes. Returns the new context and which refs
 * moved or are gone.
 */
export function recapture(ctx: StudioContext, fresh: CtxInstance[], partOf: (inst: CtxInstance) => RegenBody | undefined, now = new Date()): { context: StudioContext; moved: string[]; lost: string[] } {
  const moved: string[] = [], lost: string[] = [];
  const refs: Record<string, CtxRef> = {};
  for (const [k, r] of Object.entries(ctx.refs)) {
    const inst = fresh.find((i) => i.id === r.instance);
    const body = inst ? partOf(inst) : undefined;
    const g = inst && body ? (r.geom.type === "point" ? pointOf(body, r, ctx, inst) : captureGeom(body, r.ref, inst.transform)) : null;
    if (!g) {
      lost.push(k);
      refs[k] = r;
      continue;
    }
    if (geomChanged(g, r.geom)) moved.push(k);
    refs[k] = { ...r, geom: g, label: geomLabel(inst!.name, g) };
  }
  return { context: { ...ctx, instances: fresh, captured: now.toISOString(), refs }, moved, lost };
}

/** A captured point re-placed: the same point of the part, moved with the instance. */
function pointOf(_body: RegenBody, r: CtxRef, ctx: StudioContext, inst: CtxInstance): Geom | null {
  const before = ctx.instances.find((i) => i.id === inst.id);
  if (!before || r.geom.type !== "point") return null;
  const local = apply(invert(before.transform), r.geom.origin);
  return pointGeom(apply(inst.transform, local));
}

/** True when the instances moved or changed configuration since the capture. */
export function instancesChanged(a: CtxInstance[], b: CtxInstance[]): boolean {
  if (a.length !== b.length) return true;
  return a.some((x) => {
    const y = b.find((i) => i.id === x.id);
    return !y || (x.source.configuration ?? "") !== (y.source.configuration ?? "") || x.source.part !== y.source.part || x.transform.some((v, k) => Math.abs(v - y.transform[k]) > 1e-6);
  });
}

/** Frames of every captured flat face (`ctx:<context>:<key>`), so a sketch on one opens on its plane at once. */
export function contextPlanes(doc: Document, tab: string): Record<string, Frame> {
  const out: Record<string, Frame> = {};
  for (const [id, c] of Object.entries(contextsOf(doc, tab))) {
    for (const [k, r] of Object.entries(c.refs ?? {})) {
      // The kernel's axes (gc-features Frame::from_normal), so the sketch opens as it will be solved.
      if (r.geom.type === "plane") out[`ctx:${id}:${k}`] = { origin: r.geom.origin, ...kernelAxes(r.geom.normal), n: unit(r.geom.normal) };
    }
  }
  return out;
}

/** Polylines of the captured edges (`ctx:<context>:<key>` → flat xyz), so the sketcher can project them linked. */
export function capturedPolylines(ctxId: string, ctx: StudioContext): { ref: string; points: Float32Array }[] {
  const out: { ref: string; points: Float32Array }[] = [];
  for (const [k, r] of Object.entries(ctx.refs ?? {})) {
    const g = r.geom;
    const ref = `ctx:${ctxId}:${k}`;
    if (g.type === "line") out.push({ ref, points: new Float32Array([...g.start, ...g.end]) });
    if (g.type !== "circle") continue;
    const ax = unit(g.axis);
    const u = unit(cross(ax, Math.abs(ax[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]));
    const v = cross(ax, u);
    const angle = (p: V3) => Math.atan2(dot(sub(p, g.center), v), dot(sub(p, g.center), u));
    let a0 = 0, sweep = 2 * Math.PI;
    if (g.start && g.end && g.mid) {
      a0 = angle(g.start);
      const tau = 2 * Math.PI;
      const ccw = (x: number) => ((x - a0) % tau + tau) % tau;
      const e = ccw(angle(g.end));
      sweep = ccw(angle(g.mid)) < e ? e : e - tau;
    }
    const pts: number[] = [];
    for (let i = 0; i <= 64; i++) {
      const t = a0 + (sweep * i) / 64;
      pts.push(...add(g.center, add(scale(u, g.radius * Math.cos(t)), scale(v, g.radius * Math.sin(t)))));
    }
    out.push({ ref, points: new Float32Array(pts) });
  }
  return out;
}
